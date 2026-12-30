// Records every request that reaches the app and keeps a running file on each visitor.
// It must never slow down or break the newspaper: everything happens after the response, in memory first,
// and is written in small batches. If the database is down, the log has a gap and the site doesn't.
import { config } from '../config.js';
import { log } from '../util.js';
import { mac } from '../secret.js';
import { isAuthed, sessionsReady } from '../session.js';
import { getKv, setKv } from '../store.js';
import { clientIp } from './client.js';
import { networkOf, truncateIp } from './ip.js';
import { network, place, isHosting } from './geo.js';
import { NAMES, insertRows, query, storageInfo } from './db.js';
import { CAPS, MAYBE_HUMAN, UNNAMED, attacksIn, headerTells, identify, judge, recall, pageType, wantsMarkdown } from './species.js';
import { readSignature, verifySignature } from './signature.js';
import { verifyBot } from './verify.js';

const HOUR = 3600e3;
const DAY = 24 * HOUR;
const FLUSH_MS = 2000; // the host stops idle apps with three seconds' notice
const MAX_QUEUE = 5000;
const MAX_VISITORS = 8000;
const MAX_PER_MINUTE = 1500; // stored rows; a flood beyond this is counted, not kept
const MAX_PER_NETWORK = 4000; // stored rows per address and day, whatever names it uses
const MAX_HOUR = 20e6; // bytes: a flood of long requests must not fill the database before the next clean-up
const MAX_DAY = 60e6;
const MAX_PRINTS = 5000;
const MAX_SETS = 400; // new header sets per hour

const visitors = new Map(); // vid -> file
const handed = new Map(); // hit id -> the visitor who was given that page
const prints = new Map(); // header fingerprint -> { now, past: { day, visitors, alive }, saved }
let queue = [];
const changes = new Map(); // hit id -> what the page reported later
export const health = { since: Date.now(), stored: 0, dropped: 0, errors: 0, lastError: null, lastWrite: null, paused: null };

// ---------------------------------------------------------------- Ids and tokens

let lastMs = 0;
let n = 0;
/** Milliseconds * 1000 + a counter with a random start: unique, sorts by time, fits a JavaScript number. */
function newId(now) {
  if (now > lastMs) {
    lastMs = now;
    n = Math.floor(Math.random() * 500);
  } else if (++n > 999) {
    lastMs++;
    n = 0;
  }
  return lastMs * 1000 + n;
}

// A token names the request that was handed the bait and which bait it was: "l" + id + signature.
export const BAITS = { l: 'hidden link', c: 'comment', f: 'hidden form', r: 'robots.txt', m: 'markdown', t: 'llms.txt', a: 'agent desk', p: 'page', x: '404 page', g: 'MCP' };
export const token = (hit, bait) => (hit ? `${bait}${hit.id.toString(36)}${mac(`t|${bait}|${hit.id}`, 6).toLowerCase().replace(/[^a-z0-9]/g, '0')}` : '');

/** { id, bait } for a token we issued, or null. */
export function readToken(text) {
  const m = /^([a-z])([0-9a-z]{9,11})([a-z0-9]{6})$/.exec(String(text || ''));
  if (!m || !BAITS[m[1]]) return null;
  const id = parseInt(m[2], 36);
  if (mac(`t|${m[1]}|${id}`, 6).toLowerCase().replace(/[^a-z0-9]/g, '0') !== m[3]) return null;
  return { id, bait: BAITS[m[1]] };
}

// ---------------------------------------------------------------- Visitors

const today = (ts) => new Date(ts).toISOString().slice(0, 10);

/** How many visitors sent this set of headers on a day, and how many of them ran a script. */
function countsOf(print, day) {
  if (!print) return null;
  if (!print.now || day > print.now.day) [print.past, print.now] = [print.now, { day, visitors: 0, alive: 0 }];
  return [print.now, print.past].find((c) => c?.day === day) || null;
}
function count(v, what, by) {
  const print = prints.get(v.fp);
  const counts = countsOf(print, v.day);
  if (!counts) return;
  counts[what] = Math.max(0, counts[what] + by);
  print.changed = true;
}
let restless = false; // a verdict may have changed although nobody asked for anything

// Which headers a visitor sends is evidence. Their values are kept only for those below, which describe the browser;
// others can hold addresses or credentials. Per-request noise and what the CDN adds are left out altogether.
const TELLING = /^(accept(-[a-z-]+)?|sec-(ch|fetch|purpose|gpc)[a-z-]*|dnt|upgrade-insecure-requests|priority|te|from|purpose|save-data|device-memory|viewport-width|x-requested-with|signature-agent|mcp-(protocol-version|method))$/;
const VOLATILE = /^(cookie|authorization|proxy-authorization|x-forwarded-for|x-real-(ip|port)|x-port|x-lscache|connection|forwarded|cf-connecting-ip|true-client-ip|x-client-ip|x-forwarded-(host|proto|port)|x-hcdn.*|x-request-id|x-amzn-trace-id|traceparent|tracestate|x-b3-.*|b3|signature|signature-input|if-none-match|if-modified-since|content-length|content-type|referer|user-agent|range|cache-control|pragma|host|via|x-api-key|api-key|.*token.*|.*secret.*)$/i;

function printOf(req, ua) {
  const names = [];
  for (let i = 0; i < req.rawHeaders.length; i += 2) names.push(req.rawHeaders[i]);
  const kept = Object.create(null);
  let room = 2000;
  for (const name of names) {
    const key = name.toLowerCase();
    if (VOLATILE.test(key) || key in kept || room <= 0) continue;
    kept[key.slice(0, 60)] = TELLING.test(key) ? String(req.headers[key] ?? '').slice(0, 300) : '(value not kept)';
    room -= key.length + kept[key.slice(0, 60)].length;
  }
  const headers = JSON.stringify(kept); // a new string: a piece cut from a long header would keep all of it in memory
  return { fp: mac(`p|${ua}|${headers}`, 12), headers };
}

// Cut texts keep the whole original in memory, so long ones are copied.
const uaOf = (req) => {
  const ua = String(req.headers['user-agent'] || '');
  return ua.length > 600 ? Buffer.from(ua.slice(0, 600)).toString() : ua;
};
/** A different id every day: people cannot be followed from one day to the next. */
const idOf = (req, now) => mac(`v|${today(now)}|${clientIp(req)}|${uaOf(req)}`, 12);

/** Browsers may fetch a page before anybody asks for it, Google Search even through servers of Google's. */
const isPrefetch = (req) => /prefetch|prerender/i.test(`${req.headers['sec-purpose'] || ''} ${req.headers.purpose || ''}`);
const GOOGLE = 15169;

/** Browsers can ask not to be measured. Then the page's own reports are ignored, and their absence means nothing. */
const optedOut = (req) => req.headers['sec-gpc'] === '1' || req.headers.dnt === '1';

// Private relays and VPNs of Apple, Cloudflare and others leave the internet here, with real people behind them.
const RELAYS = new Set([13335, 36183, 54113]);
function visitorFor(req, now, { report = false } = {}) {
  const ua = uaOf(req);
  const ip = clientIp(req);
  const vid = idOf(req, now);
  let v = visitors.get(vid);
  if (v) return v;
  const net = network(ip);
  v = {
    vid, ip, ua, day: today(now), net, hosting: isHosting(net), place: place(ip), entry: ua ? identify(ua) : null, tells: ua ? headerTells(report ? { ...req.headers, accept: 'text/html' } : req.headers, ua, now) : [],
    first: now, last: now, n: 0, pages: 0, times: [], perMinute: 0, caps: 0, attacks: new Set(), baits: new Set(), robots: false, disobeyed: false, markdown: false,
    client: null, sig: null, verified: null, doubtful: Boolean(req.addressDoubtful), optedOut: optedOut(req), prefetched: isPrefetch(req), relayed: isPrefetch(req) && net?.asn === GOOGLE, relay: RELAYS.has(net?.asn), swarm: 0, fp: null, stored: null, resumed: false,
  };
  if (visitors.size >= MAX_VISITORS) for (const old of [...visitors.keys()].slice(0, MAX_VISITORS / 4)) visitors.delete(old);
  visitors.set(vid, v);
  if (v.entry && !v.entry.unlisted) {
    // An address that may be made up can't prove anything, for or against.
    if (!v.doubtful) v.checking = verifyBot(v.entry, ip).then((r) => { v.verified = r ?? v.verified; }, () => {}).finally(() => { v.checking = null; restless = true; });
  }
  return v;
}

/** Everything a page or trap needs to know about who is asking, before the answer is sent. */
export const visitorOf = (req) => req.hit?.v ?? null;

// ---------------------------------------------------------------- Middleware

// The files our own pages load, by name: guesses at other addresses there are worth recording.
const PIXEL = /^\/signal\/[a-z0-9]{8,24}\.gif$/;
const NOT_LOGGED = /^\/admin\/admin\.js$|^\/paraworld\/((main|map|theme|ui|views|words)\.js|paraworld\.css|world(fine)?\.json)$|^\/(style\.css|app\.js|logo\.png|og-default\.png|favicon(-32)?\.(svg|png)|apple-touch-icon\.png)$/;
const isReport = (req) => req.method === 'POST' && req.path === '/signal';
const CLOSED = /^\/(api|wire|vault|letters|signal)(\/|$)/; // what robots.txt disallows

const ready = (ms) => Promise.race([sessionsReady(), new Promise((r) => setTimeout(r, ms).unref())]);

export async function track(req, res, next) {
  try {
    if (config.traffic.enabled && isReport(req)) await ready(8000); // often the request that wakes the app; its token can't be read without the secret, and nobody waits for the answer
    else if (config.traffic.enabled && PIXEL.test(req.path)) await ready(1500);
    else if (config.traffic.enabled && !NOT_LOGGED.test(req.path)) {
      await ready(1500); // a slow database must not hold up the page
      // The owner reading the paper is not a sighting, nor were the visits just before signing in.
      if (isAuthed(req)) forget(req);
      else begin(req, res);
    }
  } catch (err) {
    fail(err);
  }
  next();
}

const owners = new Set(); // visitor ids that turned out to be the owner, today
function forget(req) {
  const vid = idOf(req, Date.now());
  if (owners.has(vid)) return;
  owners.add(vid);
  visitors.delete(vid);
  for (const [id, v] of handed) if (v.vid === vid) handed.delete(id);
  queue = queue.filter((q) => q.row.vid !== vid);
  Promise.resolve(flushing).then(() => query('DELETE FROM pn_hits WHERE vid = ?', [vid])).catch(fail);
}

function begin(req, res) {
  const now = Date.now();
  const clock = performance.now();
  if (owners.has(idOf(req, now))) return;
  const v = visitorFor(req, now);
  const url = req.originalUrl;
  const cut = url.indexOf('?');
  const hit = (req.hit = { id: newId(now), ts: now, v, trap: null, chan: null, depth: null, src: null, note: null });
  const p = cut < 0 ? url : url.slice(0, cut);
  const qs = cut < 0 ? '' : url.slice(cut + 1);

  let bytes = 0;
  for (const method of ['write', 'end']) {
    const original = res[method];
    res[method] = function (chunk, encoding, ...rest) {
      if (chunk && typeof chunk !== 'function') bytes += typeof chunk === 'string' ? Buffer.byteLength(chunk, typeof encoding === 'string' ? encoding : 'utf8') : chunk.length;
      return original.call(this, chunk, encoding, ...rest);
    };
  }

  if (!v.fp) {
    const { fp, headers } = printOf(req, v.ua);
    v.fp = fp;
    if (!prints.has(fp)) {
      if (prints.size >= MAX_PRINTS) for (const [old, p] of [...prints].slice(0, MAX_PRINTS / 2)) if (!(p.now?.visitors >= 5) || prints.size > MAX_PRINTS * 2) prints.delete(old); // swarms are remembered longer
      prints.set(fp, { now: null, past: null, saved: false });
    }
    const print = prints.get(fp);
    if (!v.prefetched && !v.known) {
      count(v, 'visitors', 1);
      v.tallied = true;
    }
    if (!print.saved) {
      print.headers ??= headers;
      print.ua ??= v.ua;
    }
  }
  res.once('close', () => {
    try {
      finish(req, res, hit, { p, qs, clock, bytes: () => bytes });
    } catch (err) {
      fail(err);
    }
  });

  const signature = readSignature(req.headers);
  if (signature && !v.sig) {
    const host = (req.get('host') || '').toLowerCase();
    const own = config.siteUrl ? new URL(config.siteUrl).host : host;
    const request = { authority: host === `www.${own}` ? host : own, method: req.method, path: p, query: qs, target: url, headers: { ...req.headers } };
    v.sig = { status: 'unproven', signer: null, reason: 'signed, check pending' };
    v.checking = Promise.all([v.checking, verifySignature(signature, request).then((s) => { v.sig = s; }, () => {})]).finally(() => { v.checking = null; restless = true; });
  }
  if (wantsMarkdown(req.headers.accept)) v.markdown = true;
}

function finish(req, res, hit, { p, qs, clock, bytes }) {
  const { v } = hit;
  const status = res.writableFinished ? res.statusCode : 499; // left before the answer was complete
  const type = /markdown/.test(res.getHeader('Content-Type')) && status < 300 ? 'markdown' : pageType(p, status);
  const prefetch = isPrefetch(req);

  v.last = hit.ts;
  v.n++;
  while (v.times.length > 250 || hit.ts - v.times[0] >= 60e3) v.times.shift(); // enough to know that nobody reads that fast
  v.times.push(hit.ts);
  if (status < 300 && !['feed', 'sitemap', 'robots.txt', 'API'].includes(type)) v.pages++;
  v.perMinute = Math.max(v.perMinute, v.times.length);
  if (type === 'robots.txt') v.robots = true;
  if (CLOSED.test(p) && !prefetch) v.disobeyed ||= v.robots;
  const attacks = attacksIn(`${p}${qs ? `?${qs}` : ''}`, hit.body, res.statusCode);
  // Anybody can post a link to a bait, or embed an "image" that looks like a break-in, and send people here with it.
  // Such a request is recorded, but says nothing about the visitor.
  const site = req.headers['sec-fetch-site'];
  const ownBait = handed.get(hit.src) === v;
  if (!v.hosting && (site === 'cross-site' || site === 'none') && hit.src && !ownBait) v.led = true;
  // That excuse works three times, or always for somebody who has moved: a scanner can claim to come from elsewhere, too.
  const excused = site === 'cross-site' && !v.hosting && (v.caps & CAPS.input || !attacks.length || (v.excuses = (v.excuses || 0) + 1) <= 3);
  if (!excused) for (const a of attacks) v.attacks.add(a);
  if (attacks.length && !hit.trap) [hit.trap, hit.note] = ['probe', { kinds: attacks }];
  if (hit.chan && !prefetch && (ownBait || !v.led) && ['hidden link', 'comment', 'hidden form'].includes(hit.chan)) v.baits.add(hit.chan);

  if (queue.length >= MAX_QUEUE) {
    queue.shift();
    health.dropped++;
  }
  const print = prints.get(v.fp);
  const size = 400 + Math.min(p.length, 500) + Math.min(qs.length, 500) + (hit.note ? 300 : 0) + (print && !print.saved ? 1500 : 0);
  if (!admit(hit.ts, v.ip, size)) {
    health.dropped++;
    return;
  }
  if (handed.size >= 4000) for (const old of [...handed.keys()].slice(0, 1000)) handed.delete(old);
  handed.set(hit.id, v);
  queue.push({
    hit,
    row: {
      id: hit.id, ts: hit.ts, vid: v.vid, fp: v.fp, meth: req.method.slice(0, 10), path: p.slice(0, 500), qs: qs ? qs.slice(0, 500) : null, page: type, st: status,
      ms: Math.round(performance.now() - clock), bytes: bytes(), ref: cleanReferrer(req.headers.referer, req.get('host')), trap: hit.trap, chan: hit.chan, depth: hit.depth, src: hit.src,
      caps: 0, dwell: null, scroll: null, note: hit.note ? JSON.stringify(hit.note).slice(0, 4000) : null,
    },
  });
}

/** Other sites only, without their query strings, which can hold personal data. */
function cleanReferrer(referrer, host) {
  try {
    const url = new URL(referrer);
    return /^https?:$/.test(url.protocol) && url.host !== host ? `${url.host}${url.pathname === '/' ? '' : url.pathname}`.slice(0, 300) : null;
  } catch {
    return null;
  }
}

const spent = { minute: [0, 0], hour: [0, 0], day: [0, 0], sets: [0, 0] }; // which one it is, and how much of it is used
let perNetwork = new Map();
function use(name, length, now, amount) {
  const which = Math.floor(now / length);
  if (spent[name][0] !== which) {
    spent[name] = [which, 0];
    if (name === 'day') perNetwork = new Map();
  }
  return (spent[name][1] += amount);
}
/** May this request be stored? Limits by number, by size and by address, so that no flood can push out the history. */
export function admit(now, ip, size) {
  if (health.paused) return false;
  // Nothing is charged for what is refused: one flooding address must not use up everybody's share.
  if (use('minute', 60e3, now, 0) >= MAX_PER_MINUTE || use('hour', HOUR, now, 0) + size > MAX_HOUR || use('day', DAY, now, 0) + size > MAX_DAY) return false;
  const network = networkOf(ip);
  const n = (perNetwork.get(network) || 0) + 1;
  if (n > MAX_PER_NETWORK) return false;
  if (perNetwork.size < 50_000 || n > 1) perNetwork.set(network, n);
  use('minute', 60e3, now, 1);
  use('hour', HOUR, now, size);
  use('day', DAY, now, size);
  return true;
}

// ---------------------------------------------------------------- What pages report back

/** The page (scripts) or its image tells us what this visitor's browser can do. */
export const signal = (req, report) => credit(req, report).catch(fail);

async function credit(req, { id, caps = 0, dwell = null, scroll = null }) {
  if (!config.traffic.enabled || isAuthed(req) || optedOut(req) || owners.has(idOf(req, Date.now()))) return;
  // The report counts for whoever was given that page: the phone may have moved from Wi-Fi to mobile data since,
  // and nobody can pass for alive with somebody else's page.
  let v = handed.get(id);
  if (!v) {
    // After a restart the memory is empty, but the log still knows whose page it was, by the day it was opened.
    const [row] = await query('SELECT vid, fp FROM pn_hits WHERE id = ?', [id]);
    const opened = Math.floor(id / 1000);
    if (row?.vid !== idOf(req, opened)) {
      // From another address: no proof of who it is, but reason enough to keep nothing finer about that page view.
      if (caps & CAPS.input) await query(`UPDATE pn_hits SET caps = caps | ?${COARSE} WHERE id = ? AND kind = 'unclear'`, [caps, id]);
      return;
    }
    const sender = visitorFor(req, opened, { report: true });
    sender.fp ||= row.fp;
    if (!sender.resumed) await resume([sender]);
    handed.set(id, (v = sender));
  }
  if (caps & CAPS.scripts && !(v.caps & CAPS.scripts) && !v.prefetched) {
    count(v, 'alive', 1);
    v.counted = true;
  }
  v.caps |= caps;
  v.last = Math.max(v.last, Date.now()); // so that the verdict is looked at again
  const known = changes.get(id) || { caps: 0, dwell: null, scroll: null };
  if (changes.size < 5000) changes.set(id, { caps: known.caps | caps, dwell: dwell ?? known.dwell, scroll: scroll ?? known.scroll });
}

/** Traps note abilities (understands text) and MCP names directly. */
export function observe(req, { caps = 0, client = null, name = null } = {}) {
  const v = visitorOf(req);
  if (!v) return;
  v.caps |= caps;
  if (name) v.name = name; // most clients say it only once, when they connect
  if (client) v.client = name || v.name || v.client || UNNAMED;
}

// ---------------------------------------------------------------- Writing

/** Pick up where an earlier process left off: restarts must not make visitors forget what they did. */
async function resume(list) {
  for (let i = 0; i < list.length; i += 200) {
    const part = list.slice(i, i + 200);
    const rows = await query(
      `SELECT vid, COUNT(*) AS n, MIN(ts) AS first, MAX(id) AS latest, SUM(CASE WHEN st < 300 AND page NOT IN ('feed','sitemap','robots.txt','API') THEN 1 ELSE 0 END) AS pages,
         MAX(caps & 1) AS c1, MAX(caps & 2) AS c2, MAX(caps & 4) AS c4, MAX(caps & 8) AS c8, MAX(caps & 16) AS c16,
         MAX(CASE WHEN page = 'robots.txt' THEN 1 ELSE 0 END) AS robots, MAX(CASE WHEN kind NOT IN ('human','unclear') AND chan IN ('hidden link','comment','hidden form') THEN chan ELSE NULL END) AS bait,
         MAX(CASE WHEN kind = 'attack' THEN 1 ELSE 0 END) AS attacked
       FROM pn_hits WHERE vid IN (${part.map(() => '?').join(',')}) GROUP BY vid`,
      part.map((v) => v.vid),
    );
    const byId = new Map(rows.map((r) => [r.vid, r]));
    const latest = rows.length ? await query(`SELECT vid, op, vfy, why FROM pn_hits WHERE id IN (${rows.map(() => '?').join(',')})`, rows.map((r) => r.latest)) : [];
    for (const v of part) {
      v.resumed = true;
      const r = byId.get(v.vid);
      if (!r) continue;
      v.n += r.n;
      v.pages += r.pages || 0;
      v.first = Math.min(v.first, r.first);
      v.caps |= r.c1 | r.c2 | r.c4 | r.c8 | r.c16;
      v.robots ||= Boolean(r.robots);
      if (r.bait) v.baits.add(r.bait);
      const verdict = latest.find((l) => l.vid === v.vid);
      if (verdict) recall(v, verdict);
      if (r.attacked && !v.attacks.size) v.attacks.add('earlier break-in attempts');
      // Already counted before the restart: take back what this process has added.
      v.known = true;
      if (v.tallied && countsOf(prints.get(v.fp), v.day)?.visitors > 1) count(v, 'visitors', -1);
      if (v.counted && r.c2) count(v, 'alive', -1);
      v.tallied = v.counted = false;
      v.stored = 'stale'; // rewrite the earlier rows if the verdict differs now
    }
  }
}

const SWARM_STEPS = [10000, 3000, 1000, 300, 100, 30, 15];
function identityOf(v) {
  // A swarm: many visitors with exactly the same headers, hardly any of which ever run a script.
  const counts = countsOf(prints.get(v.fp), v.day);
  // In steps, so that one more member does not change what is stored about all the others.
  if (v.optedOut || v.prefetched) v.swarm = 0;
  else if (counts) v.swarm = (counts.alive / counts.visitors < 0.1 && SWARM_STEPS.find((s) => counts.visitors >= s)) || 0;
  const j = judge(v);
  const person = MAYBE_HUMAN.has(j.kind);
  return {
    kind: j.kind, bot: j.bot?.slice(0, 60) ?? null, op: j.op?.slice(0, 60) ?? null, cat: j.cat, vfy: j.vfy, score: j.score, why: j.why.join('; ').slice(0, 400),
    // Whoever may be a person is stored without a full address and without a town.
    ip: person ? truncateIp(v.ip) : v.ip.slice(0, 45), asn: v.net?.asn ?? null, org: v.net?.org?.slice(0, 120) ?? null, host: v.hosting ? 1 : 0,
    cc: v.place?.cc ?? null, city: person ? null : v.place?.city?.slice(0, 80) || null, lat: person ? null : v.place?.lat ?? null, lon: person ? null : v.place?.lon ?? null,
  };
}
const IDENTITY = ['kind', 'bot', 'op', 'cat', 'vfy', 'score', 'why', 'ip', 'asn', 'org', 'host', 'cc', 'city', 'lat', 'lon'];

let flushing = null;
let stopping = false;
/** Write what has gathered. Safe to call at any time; runs one at a time. */
export function flush({ final = false } = {}) {
  flushing ||= write(final)
    .catch((err) => fail(err))
    .finally(() => (flushing = null));
  return flushing;
}

async function write(final) {
  if (!queue.length && !changes.size && !restless && !final) return;
  const now = Date.now();
  await recallCounts();
  // Give identity checks a moment to finish, so most rows are right the first time.
  const ready = final ? queue : queue.filter((q) => !q.hit.v.checking || now - q.hit.ts > 5000);
  if (ready.length) {
    const taken = new Set(ready);
    const batch = ready;
    try {
      const fresh = [...new Set(batch.map((q) => q.hit.v))].filter((v) => !v.resumed);
      if (fresh.length) await resume(fresh);
      const identities = new Map();
      for (const { hit } of batch) {
        if (!identities.has(hit.v)) identities.set(hit.v, identityOf(hit.v));
      }
      const used = [];
      await insertRows('pn_hits', NAMES, batch.map(({ row, hit }) => {
        const later = changes.get(row.id);
        if (later) used.push([row.id, later]);
        const reads = hit.reads ? CAPS.reads : 0;
        const who = identities.get(hit.v);
        // People leave the page they read and the site they came from, nothing finer.
        if (who.kind === 'human') Object.assign(row, { qs: null, fp: null, ref: row.ref?.split('/')[0] ?? null });
        return { ...row, ...who, caps: (later?.caps || 0) | reads, dwell: later?.dwell ?? null, scroll: later?.scroll ?? null };
      }));
      queue = queue.filter((q) => !taken.has(q));
      for (const [id, later] of used) if (changes.get(id) === later) changes.delete(id); // only now: a failed insert is repeated
      health.stored += batch.length;
      health.lastWrite = Date.now();
      const differ = [...identities].filter(([v, identity]) => v.stored && v.stored !== JSON.stringify(identity));
      for (const [v, identity] of identities) v.stored ||= JSON.stringify(identity);
      await rewrite(differ);
      // Header sets are big and easy to invent: a flood gets no more than a few hundred an hour into the log.
      const unsaved = [...new Set(batch.map((q) => q.row.fp))].filter((fp) => prints.get(fp) && !prints.get(fp).saved && use('sets', HOUR, now, 1) <= MAX_SETS);
      if (unsaved.length) {
        await insertRows('pn_prints', ['fp', 'ua', 'headers', 'seen'], unsaved.map((fp) => ({ fp, ua: prints.get(fp).ua, headers: prints.get(fp).headers, seen: now })));
        for (const fp of unsaved) {
          const print = prints.get(fp);
          if (print) [print.saved, print.headers, print.ua] = [true, undefined, undefined]; // only the counts are needed from here on
        }
      }
    } catch (err) {
      if (final) queue = [];
      throw err;
    }
  }
  // Reports that arrived after their page view was written.
  for (const [id, c] of [...changes].slice(0, 200)) {
    if (queue.some((q) => q.row.id === id)) continue;
    await query('UPDATE pn_hits SET caps = caps | ?, dwell = COALESCE(?, dwell), scroll = COALESCE(?, scroll) WHERE id = ?', [c.caps, c.dwell, c.scroll, id]);
    if (changes.get(id) === c) changes.delete(id);
  }
  if (!final && !stopping) await revise(now);
  await saveCounts(now, final || stopping);
}

// Someone who turns out to be a person loses the finer details of earlier requests too.
const COARSE = ", qs = NULL, fp = NULL, ref = CASE WHEN INSTR(ref, '/') > 0 THEN SUBSTR(ref, 1, INSTR(ref, '/') - 1) ELSE ref END";
/** Apply new verdicts to what is already stored: [visitor, identity][]. One statement for all who change alike. */
async function rewrite(list) {
  const groups = new Map();
  for (const [v, identity] of list) {
    const was = v.stored && v.stored !== 'stale' ? JSON.parse(v.stored) : {};
    const columns = IDENTITY.filter((c) => (was[c] ?? null) !== (identity[c] ?? null) || v.stored === 'stale');
    const coarse = identity.kind === 'human' && was.kind !== 'human';
    const key = JSON.stringify([columns, columns.map((c) => identity[c] ?? null), coarse]);
    if (!groups.has(key)) groups.set(key, { columns, values: columns.map((c) => identity[c] ?? null), coarse, members: [] });
    groups.get(key).members.push([v, identity]);
  }
  // Until the database has confirmed it, nobody knows what is stored: then every column is written again next time.
  for (const [v] of list) v.stored = 'stale';
  let failed = 0;
  for (const { columns, values, coarse, members } of groups.values()) {
    for (let i = 0; i < members.length; i += 500) {
      if (stopping) return; // new visits first; the next process corrects old ones when their visitor returns
      const part = members.slice(i, i + 500);
      try {
        if (columns.length) await query(`UPDATE pn_hits SET ${columns.map((c) => `${c} = ?`).join(', ')}${coarse ? COARSE : ''} WHERE vid IN (${part.map(() => '?').join(',')})`, [...values, ...part.map(([v]) => v.vid)]);
        for (const [v, identity] of part) v.stored = JSON.stringify(identity);
      } catch (err) {
        restless = true;
        for (const [v] of part) v.troubled = true;
        if (++failed >= 3) throw err;
        fail(err); // one verdict the database does not accept must not hold up the others
      }
    }
  }
}

/** Visitors whose verdict changed without a new request (a check finished, a script ran, a swarm emerged). */
async function revise(now) {
  restless = false;
  const due = [];
  for (const v of visitors.values()) {
    if (now - v.last > 15 * 60e3 || !v.stored || v.checking) continue;
    const identity = identityOf(v);
    if (JSON.stringify(identity) !== v.stored) due.push([v, identity]);
    if (due.length >= 1000) {
      restless = true; // the rest next time
      break;
    }
  }
  await rewrite(due.sort(([a], [b]) => Boolean(a.troubled) - Boolean(b.troubled)));
}

/** Swarms must be recognized after a restart, too, and the rows of people no longer say which headers they sent. So the counts are kept with the header set. */
async function saveCounts(now, all) {
  const day = today(now);
  // Before a stop all of them: a swarm may come a few at a time, between one nap of the app and the next.
  const changed = [...prints].filter(([, p]) => p.changed && p.saved && p.now.day === day && (all || (p.now.visitors >= 5 && now - (p.noted || 0) > 60e3))).sort(([, a], [, b]) => b.now.visitors - a.now.visitors);
  for (let i = 0; i < changed.length; i += 200) await saveSome(changed.slice(i, i + 200), day, now);
}
async function saveSome(due, day, now) {
  const cases = (what) => [`CASE fp ${due.map(() => 'WHEN ? THEN ?').join(' ')} ELSE ${what} END`, due.flatMap(([fp, p]) => [fp, p.now[what]])];
  const [visitors, alive] = [cases('visitors'), cases('alive')];
  for (const [, p] of due) [p.changed, p.noted] = [false, now];
  await query(`UPDATE pn_prints SET counted = ?, visitors = ${visitors[0]}, alive = ${alive[0]} WHERE fp IN (${due.map(() => '?').join(',')})`, [day, ...visitors[1], ...alive[1], ...due.map(([fp]) => fp)]).catch((err) => {
    for (const [, p] of due) p.changed = true;
    throw err;
  });
}

let recalling = null;
/** The counts of today and yesterday, as an earlier process left them. */
function recallCounts() {
  recalling ||= (async () => {
    for (const r of await query('SELECT fp, counted, visitors, alive FROM pn_prints WHERE counted >= ? ORDER BY visitors DESC LIMIT 3000', [today(Date.now() - DAY)])) {
      const p = prints.get(r.fp) || { now: null, past: null };
      if (!p.now) p.now = { day: r.counted, visitors: 0, alive: 0 };
      const counts = countsOf(p, r.counted) || (p.past = { day: r.counted, visitors: 0, alive: 0 });
      counts.visitors += r.visitors;
      counts.alive += r.alive;
      p.saved = true;
      prints.set(r.fp, p);
    }
  })().catch((err) => {
    recalling = null;
    throw err;
  });
  return recalling;
}

function fail(err) {
  health.errors++;
  if (err.message !== health.lastError?.message) log(`Traffic log: ${err.message}`);
  health.lastError = { message: err.message, at: Date.now() };
}

// ---------------------------------------------------------------- Housekeeping

/** A few hundred at a time, so that no statement runs for long. */
async function dropPrints(before) {
  for (let i = 0; i < 40; i++) {
    const old = await query('SELECT fp FROM pn_prints WHERE seen < ? AND (counted IS NULL OR counted < ? OR visitors < 5) AND NOT EXISTS (SELECT 1 FROM pn_hits WHERE pn_hits.fp = pn_prints.fp) LIMIT 300', [before, today(Date.now() - DAY)]);
    if (old.length) await query(`DELETE FROM pn_prints WHERE fp IN (${old.map(() => '?').join(',')})`, old.map((r) => r.fp));
    for (const { fp } of old) prints.delete(fp); // to be written anew when it comes back
    if (old.length < 300) return;
  }
}

async function expire(now) {
  await query(`DELETE FROM pn_hits WHERE kind IN ('human','unclear') AND ts < ?`, [now - config.traffic.humanDays * DAY]);
  await query('DELETE FROM pn_hits WHERE ts < ?', [now - config.traffic.botDays * DAY]);
  await query('UPDATE pn_hits SET ip = NULL WHERE ts < ? AND ip IS NOT NULL', [now - config.traffic.ipDays * DAY]);
}

/**
 * Delete what is past its keeping time, and keep the log from outgrowing the database plan: Hostinger stops
 * all writes to a database that does, which would also stop the newspaper.
 */
export async function tidy({ force = false } = {}) {
  const now = Date.now();
  // The host restarts the app many times a day: look at the size once an hour, at the age of rows every few hours.
  const last = await getKv('traffic-tidy').catch(() => null);
  if (!force && last?.at > now - 50 * 60e3) {
    health.paused = last.paused || null;
    return;
  }
  const full = force || !(last?.full > now - 5 * 3600e3);
  if (full) await expire(now);
  let info = await storageInfo();
  const maxBytes = config.traffic.maxMb * 1048576;
  const excess = () => Math.max(info.rows / config.traffic.maxRows, (info.used || 0) / maxBytes);
  let over = excess();
  // Header sets nobody uses any more go first, so that they never cost a visit.
  if (full || over > 1) await dropPrints(now - (over > 1 ? HOUR / 6 : 2 * DAY));
  if (over > 1) {
    info = await storageInfo({ recount: true });
    over = excess();
  }
  if (over > 1 && info.rows > 1000) {
    // Drop the oldest tenth beyond the limit. The room is reused by new rows, so the file stops growing.
    const [edge] = await query(`SELECT ts FROM pn_hits ORDER BY ts LIMIT 1 OFFSET ${Math.min(info.rows - 1, Math.floor(info.rows * (1 - 0.9 / over)))}`);
    if (edge) await query('DELETE FROM pn_hits WHERE ts < ?', [edge.ts]);
    log(`Traffic log: over its limit, deleted entries from before ${new Date(edge?.ts || now).toISOString().slice(0, 10)}.`);
    info = await storageInfo({ recount: true });
  }
  if (over > 1) await dropPrints(now - HOUR / 6); // those of the visits just deleted
  // The last resort if deleting did not help: leave a gap in the log rather than risk the newspaper.
  // Room inside the file counts as free: files never shrink, and new rows fill it first.
  health.paused = (info.used || 0) > maxBytes * 1.5 ? `The log has outgrown its limit of ${config.traffic.maxMb} MB` : null;
  await setKv('traffic-tidy', { at: now, full: full ? now : last.full, paused: health.paused }).catch(() => {});
  return info;
}

let started = false;
export function startTracker() {
  if (started || !config.traffic.enabled) return;
  started = true;
  setInterval(() => flush(), FLUSH_MS).unref();
  setInterval(() => tidy().catch(fail), HOUR).unref();
  recallCounts().then(() => tidy()).catch(fail);
  for (const signalName of ['SIGTERM', 'SIGINT']) {
    process.once(signalName, () => {
      stopping = true;
      const end = () => process.exit(0);
      setTimeout(end, 2500).unref();
      Promise.resolve(flushing).then(() => flush({ final: true })).then(end, end);
    });
  }
}

/** For the tests and the system panel. */
export const trackerState = () => ({ visitors: visitors.size, queued: queue.length, prints: prints.size });

/** For the tests: what a restart of the process does to the memory. */
export async function restart() {
  await flush();
  await saveCounts(Date.now(), true);
  for (const map of [visitors, handed, prints, changes]) map.clear();
  recalling = null;
  await recallCounts();
}
