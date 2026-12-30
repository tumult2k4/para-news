// Sign-in shared by /admin and /paraworld: a signed cookie, so it survives restarts, plus login throttling.
import { createHash, timingSafeEqual } from 'node:crypto';
import { config } from './config.js';
import { ensureSecret, mac, macMatches } from './secret.js';
import { getKv, setKv } from './store.js';
import { clientIp } from './traffic/client.js';
import { networkOf } from './traffic/ip.js';
import { log } from './util.js';

const COOKIE = 'pn_admin';
const SESSION_MS = 12 * 3600e3;
const MAX_FAILS = 5;
const FAIL_WINDOW_MS = 15 * 60e3;
const MAX_FAILS_OVERALL = 30; // beyond that, networks that have never signed in are answered one by one, a second apart
const failures = new Map(); // network -> { count, since }
let strangers = { count: 0, since: 0 };

let line = Promise.resolve();
let waiting = 0;
async function inLine() {
  waiting++;
  line = line.then(() => new Promise((r) => setTimeout(r, 1000)));
  await line;
  waiting--;
}

// Kept in the store: "epoch" rises when somebody signs out and ends every session; "networks" have signed in before (hashed).
let state = null;
let loading = null;
let retryAt = 0;
export async function sessionsReady() {
  await ensureSecret();
  if (state || Date.now() < retryAt) return;
  loading ||= getKv('sign-in')
    .then((saved) => { state = { epoch: 0, networks: [], ...saved }; })
    .catch(() => { retryAt = Date.now() + 20e3; }) // the store is down: nobody is signed in until it is back
    .finally(() => (loading = null));
  await loading;
}
const save = () => setKv('sign-in', state).catch((err) => log(`Admin: sign-in state not saved (${err.message}).`));

const digest = (s) => createHash('sha256').update(String(s)).digest();
const passwordMatches = (given) => config.adminPassword !== '' && timingSafeEqual(digest(given), digest(config.adminPassword));
// Changing ADMIN_PASSWORD signs everyone out, because the password is part of what is signed.
const payload = (expiry) => `session|${state?.epoch ?? '-'}|${expiry}|${digest(config.adminPassword).toString('hex')}`;

/** Every value of our cookie: a browser may also hold an outdated one for another path. */
const sessionCookies = (req) => (req.headers.cookie || '').split(';').map((part) => part.trim().split('=')).filter(([k]) => k === COOKIE).map(([, ...v]) => v.join('='));

/** True when the request carries a valid, unexpired session cookie. Callers await sessionsReady() first. */
export function isAuthed(req) {
  if (!config.adminPassword || !state) return false;
  return sessionCookies(req).some((value) => {
    const [expiry, sig] = value.split('.');
    return Boolean(sig) && sig.length === 43 && Number(expiry) > Date.now() && macMatches(payload(expiry), sig);
  });
}

export async function requireAdmin(req, res, next) {
  await sessionsReady();
  if (!isAuthed(req)) return res.status(401).json({ error: 'Not signed in.' });
  next();
}

export async function login(req, res) {
  if (!config.adminPassword) return res.status(503).json({ error: 'Admin is disabled: set ADMIN_PASSWORD in .env.' });
  await sessionsReady();
  if (!state) return res.status(503).json({ error: 'The database is not answering. Try again in a moment.' });
  const network = networkOf(clientIp(req));
  const id = mac(`network|${network}`, 16);
  const known = state.networks.includes(id);
  const now = Date.now();
  const recent = (f) => (f && now - f.since < FAIL_WINDOW_MS ? f : { count: 0, since: now });
  const own = recent(failures.get(network));
  strangers = recent(strangers);
  if (own.count >= MAX_FAILS) return res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes.' });
  if (!known && waiting >= 20) return res.status(429).json({ error: 'Too many people are trying to sign in. Try again in a moment.' });
  // Counted before the answer, or attempts at the same moment would all pass as the first one.
  if (failures.size >= 5000) for (const old of [...failures.keys()].slice(0, 1000)) failures.delete(old);
  failures.set(network, { ...own, count: own.count + 1 });
  if (!known && strangers.count >= MAX_FAILS_OVERALL) await inLine(); // slower, never closed: a lock would let anybody shut the owner out
  if (typeof req.body?.password !== 'string' || !passwordMatches(req.body.password)) {
    if (!known) strangers.count++;
    log('Admin: failed sign-in.');
    return res.status(401).json({ error: 'Wrong password.' });
  }
  failures.delete(network);
  if (!known) {
    state.networks = [id, ...state.networks].slice(0, 20);
    await save();
  }
  const expiry = now + SESSION_MS;
  // Path "/" (not /admin): /paraworld shares the session, and the traffic log can leave the owner out.
  res.cookie(COOKIE, `${expiry}.${mac(payload(expiry))}`, { httpOnly: true, sameSite: 'strict', secure: req.secure, path: '/', maxAge: SESSION_MS });
  res.json({ ok: true });
}

/** Ends the session everywhere, not just in this browser. */
export async function logout(req, res) {
  await sessionsReady();
  if (isAuthed(req)) {
    state.epoch++;
    await save();
  }
  res.clearCookie(COOKIE, { path: '/' });
  res.clearCookie(COOKIE, { path: '/admin' }); // cookies set before the session was shared
  res.json({ ok: true });
}
