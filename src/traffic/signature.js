// Web Bot Auth: some agents (ChatGPT's browser, Google-Agent, Exa, Ahrefs, Browserbase) sign their requests
// (RFC 9421 HTTP Message Signatures, tag "web-bot-auth"). A valid signature proves who runs the agent.
// Spec: https://datatracker.ietf.org/doc/draft-ietf-webbotauth-httpsig-protocol/
import { createHash, createPublicKey, verify } from 'node:crypto';

// Keys are only fetched from operators we know; anything else is shown as signed but unchecked, so nobody
// can make this server call addresses of their choosing.
export const SIGNERS = {
  'https://chatgpt.com': 'OpenAI',
  'https://agent.bot.goog': 'Google',
  'https://crawler.exa.ai': 'Exa',
  'https://ahrefs.com': 'Ahrefs',
  'https://www.browserbase.com': 'Browserbase',
};
const DIRECTORY = '/.well-known/http-message-signatures-directory';

/** Split a structured-field dictionary at top-level commas: label=value, label=value. */
function dictionary(text) {
  const out = Object.create(null); // labels are chosen by the visitor: "constructor" must not find anything
  let depth = 0;
  let quoted = false;
  let start = 0;
  const push = (end) => {
    const m = /^\s*([a-z*][a-z0-9_\-.*]*)=([\s\S]*)$/.exec(text.slice(start, end));
    if (m) out[m[1]] = m[2].trim();
    start = end + 1;
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '\\') i++;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === ',' && !depth) push(i);
  }
  push(text.length);
  return out;
}

/** Parse one Signature-Input member: ("a" "b";key="x");created=1;tag="web-bot-auth" */
function parseInput(value) {
  const m = /^\(([^)]*)\)((?:;[a-z0-9*_\-.]+(?:=(?:"(?:[^"\\]|\\.)*"|[^;"]*))?)*)$/i.exec(value); // the two alternatives must not overlap, or a short header can block the server
  if (!m) return null;
  const components = [...m[1].matchAll(/"([^"]+)"((?:;[a-z]+(?:="[^"]*")?)*)/g)].map((c) => ({ name: c[1], params: c[2] }));
  const params = Object.fromEntries([...m[2].matchAll(/;([a-z0-9*_\-.]+)=("(?:[^"\\]|\\.)*"|[^;]*)/gi)].map((p) => [p[1], p[2].replace(/^"|"$/g, '')]));
  return { components, params, raw: value };
}

const header = (headers, name) => {
  const v = headers[name];
  return v === undefined ? null : (Array.isArray(v) ? v.join(', ') : String(v)).trim();
};

/** Look at the signature headers without checking anything. Returns null when the request isn't signed. */
export function readSignature(headers) {
  const input = header(headers, 'signature-input');
  const sig = header(headers, 'signature');
  if (!input || !sig || input.length > 4000 || sig.length > 4000) return null;
  const inputs = dictionary(input);
  const sigs = dictionary(sig);
  const agentHeader = header(headers, 'signature-agent') || '';
  for (const [label, value] of Object.entries(inputs)) {
    const parsed = parseInput(value);
    if (!parsed || parsed.params.tag !== 'web-bot-auth' || !sigs[label]) continue;
    // Two formats are in use: a bare quoted string (OpenAI) and a dictionary (Google, current draft).
    const members = agentHeader.startsWith('"') ? {} : dictionary(agentHeader);
    const covered = parsed.components.find((c) => c.name === 'signature-agent');
    const key = /;key="([^"]+)"/.exec(covered?.params || '')?.[1] || label;
    const agent = (agentHeader.startsWith('"') ? agentHeader : members[key] || '').replace(/^"|"$/g, '');
    return { label, ...parsed, signature: sigs[label], agent, members, covered: Boolean(covered) };
  }
  return null;
}

function signatureBase(sig, request) {
  const lines = sig.components.map(({ name, params }) => {
    let value;
    if (name === '@authority') value = request.authority.toLowerCase();
    else if (name === '@method') value = request.method;
    else if (name === '@path') value = request.path || '/';
    else if (name === '@query') value = `?${request.query || ''}`;
    else if (name === '@scheme') value = 'https';
    else if (name === '@request-target') value = request.target;
    else if (name === '@target-uri') value = `https://${request.authority.toLowerCase()}${request.target}`;
    else if (name.startsWith('@')) return null;
    else {
      const key = /;key="([^"]+)"/.exec(params)?.[1];
      value = key ? (name === 'signature-agent' ? sig.members[key] : dictionary(header(request.headers, name) || '')[key]) : header(request.headers, name);
    }
    return value == null ? null : `"${name}"${params}: ${value}`;
  });
  if (lines.includes(null)) return null;
  return [...lines, `"@signature-params": ${sig.raw}`].join('\n');
}

const seconds = (t) => (t > 1e11 ? t / 1000 : t); // some directories publish milliseconds
const thumbprint = (jwk) => createHash('sha256').update(JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x })).digest('base64url');

const MISMATCH = 'signature does not match';

/** Check a parsed signature against a key set. Returns null when valid, otherwise the reason it failed. */
export function checkSignature(sig, request, jwks, now = Date.now() / 1000) {
  const created = Number(sig.params.created);
  const expires = Number(sig.params.expires);
  if (!created || created > now + 60) return 'created in the future';
  if (!expires || expires < now) return 'expired';
  if (!sig.components.some((c) => c.name === '@authority' || c.name === '@target-uri')) return 'does not cover the host';
  if (sig.params.alg && sig.params.alg !== 'ed25519') return `algorithm ${sig.params.alg} not supported`;
  const keys = jwks.filter((k) => k.kty === 'OKP' && k.crv === 'Ed25519' && k.x);
  const jwk = keys.find((k) => k.kid === sig.params.keyid) || keys.find((k) => thumbprint(k) === sig.params.keyid);
  if (!jwk) return 'unknown key';
  if ((jwk.nbf && seconds(jwk.nbf) > now + 60) || (jwk.exp && seconds(jwk.exp) < now)) return 'key not valid at this time';
  const base = signatureBase(sig, request);
  if (!base) return 'covers a part of the request we cannot see';
  const bytes = /^:([A-Za-z0-9+/=]+):/.exec(sig.signature);
  if (!bytes) return 'malformed signature';
  try {
    const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: jwk.x }, format: 'jwk' });
    return verify(null, Buffer.from(base), key, Buffer.from(bytes[1], 'base64')) ? null : MISMATCH;
  } catch {
    return 'unusable key';
  }
}

const directories = new Map(); // origin -> { at, keys }
/** The operator's published keys, or null when they cannot be fetched and none are remembered. */
async function keysOf(origin, force = false) {
  const known = directories.get(origin);
  if (known && !force && Date.now() - known.at < 3600e3) return known.keys;
  if (known && force && Date.now() - known.at < 60e3) return known.keys; // unknown key: ask again, but not all the time
  try {
    const res = await fetch(origin + DIRECTORY, { signal: AbortSignal.timeout(5000), redirect: 'error' });
    if (!res.ok) throw new Error(String(res.status));
    const body = await res.text();
    if (body.length > 100_000) throw new Error('too large');
    const keys = JSON.parse(body).keys || [];
    directories.set(origin, { at: Date.now(), keys });
    return keys;
  } catch {
    directories.set(origin, { at: Date.now() - 3300e3, keys: known?.keys ?? null }); // keep the old keys, try again in five minutes
    return known?.keys ?? null;
  }
}

/**
 * Full verification. Returns { status: 'signed' | 'fake' | 'unproven', signer, reason }.
 * Only a signature that fails against the operator's own key is called fake. An unreachable key list, an
 * unknown key or an expired signature says nothing about who is asking.
 */
export async function verifySignature(sig, request) {
  let origin = '';
  try {
    origin = new URL(sig.agent).origin;
  } catch {}
  const signer = SIGNERS[origin];
  if (!signer) return { status: 'unproven', signer: null, reason: `signed by ${origin || 'an unnamed key'}, which we do not know` };
  if (!sig.covered) return { status: 'unproven', signer: null, reason: `names ${signer} as signer, but the signature does not cover that claim` };
  let keys = await keysOf(origin);
  let reason = keys ? checkSignature(sig, request, keys) : 'key list unavailable';
  if (reason === 'unknown key') reason = checkSignature(sig, request, (keys = await keysOf(origin, true)) || []);
  if (!reason) return { status: 'signed', signer, reason: `signed with a key published by ${signer}` };
  return { status: reason === MISMATCH ? 'fake' : 'unproven', signer, reason: `signature claims ${signer}: ${reason}` };
}
