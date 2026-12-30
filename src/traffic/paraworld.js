// /paraworld: the traffic log's reading room. Same sign-in as /admin; nothing on the public site links here.
import express from 'express';
import path from 'node:path';
import { config, ROOT } from '../config.js';
import { articleIndex } from '../archive.js';
import { login, logout, requireAdmin } from '../session.js';
import { addressChain, clientIp } from './client.js';
import { EXPORT_COLUMNS, csvCell, dossier, hits, honeypot, overview, parseFilter, sightings, visitorList } from './analytics.js';
import { geoStatus, network, place } from './geo.js';
import { storageInfo } from './db.js';
import { BAITS, flush, health, trackerState } from './tracker.js';
import { CAPS, SPECIES, bots } from './species.js';

const CSP = "default-src 'none'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

// The same question within a few seconds gets the same answer: several open tabs shouldn't multiply the work.
const answers = new Map();
async function remembered(key, ms, compute) {
  const known = answers.get(key);
  if (known && Date.now() - known.at < ms) return known.value;
  const value = compute();
  answers.set(key, { at: Date.now(), value });
  if (answers.size > 60) answers.delete(answers.keys().next().value);
  value.catch(() => answers.delete(key));
  return value;
}

export function createParaworldRouter() {
  const router = express.Router();
  router.use((req, res, next) => {
    res.set({ 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex, nofollow', 'Content-Security-Policy': CSP, 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' });
    next();
  });
  router.use(express.static(path.join(ROOT, 'paraworld'), { cacheControl: false }));
  router.post('/login', express.json({ limit: '2kb' }), login);
  router.post('/logout', logout);

  router.use('/api', requireAdmin);
  // Presets like "last 24 hours" move with the clock; rounding lets close requests share an answer.
  const ask = (name, least, compute) => async (req, res) => {
    const f = parseFilter(req.query);
    const { from, to, ...rest } = f;
    const ms = Math.max(least, Math.min(10 * 60e3, (to - from) / 5000)); // a day: 17 seconds, a month: 9 minutes
    const view = String(req.query.view || '').slice(0, 20);
    res.json(await remembered(`${name}|${view}|${Math.round(from / ms)}|${Math.round(to / ms)}|${JSON.stringify(rest)}`, ms, async () => ({ at: Date.now(), ...(await compute(f, view)) })));
  };
  router.get('/api/overview', ask('overview', 8000, async (f, view) => {
    const [result, stories] = await Promise.all([overview(f, view), articleIndex().catch(() => [])]);
    // Show headlines instead of addresses wherever we know them.
    const titles = new Map(stories.map((a) => [a.path, a.headline]));
    for (const list of [result.paths, result.asked, result.missing].filter(Boolean)) for (const r of list) r.title = titles.get(r.k.replace(/\.md$/, '')) || null;
    return result;
  }));
  router.get('/api/map', ask('map', 8000, (f) => sightings(f)));
  router.get('/api/honeypot', ask('honeypot', 8000, (f) => honeypot(f)));
  router.get('/api/visitors', async (req, res) => res.json(await visitorList(parseFilter(req.query), { sort: req.query.sort, limit: Number(req.query.limit) || 100 })));
  router.get('/api/hits', async (req, res) => res.json(await hits(parseFilter(req.query), { before: Number(req.query.before) || 0, limit: Number(req.query.limit) || 100 })));
  router.get('/api/visitor/:vid', async (req, res) => {
    const d = /^[\w-]{12}$/.test(req.params.vid) ? await dossier(req.params.vid) : null;
    if (!d) return res.status(404).json({ error: 'No file on this visitor. People are never followed individually, and old entries are deleted.' });
    res.json(d);
  });
  // The live view asks every two seconds. It overlaps by a few seconds because entries are written in batches.
  router.get('/api/live', async (req, res) => {
    const since = Number(req.query.since) || 0;
    const f = { ...parseFilter(req.query), from: Date.now() - 3600e3, to: Date.now() + 60e3 };
    res.json({ now: Date.now(), hits: await hits(f, { after: since ? since - 12_000_000 : 0, limit: since ? 400 : 60 }) });
  });
  router.get('/api/export.:format', async (req, res) => {
    const list = await hits(parseFilter(req.query), { limit: 5000 });
    const name = `paraworld-${new Date().toISOString().slice(0, 10)}`;
    if (req.params.format === 'json') return res.attachment(`${name}.json`).json(list);
    const line = (r) => EXPORT_COLUMNS.map((c) => csvCell(c === 'time' ? new Date(r.ts).toISOString() : r[c])).join(',');
    res.attachment(`${name}.csv`).type('text/csv').send(`\uFEFF${EXPORT_COLUMNS.join(',')}\n${list.map(line).join('\n')}\n`);
  });
  router.get('/api/field-guide', (req, res) => res.json({ species: SPECIES, caps: CAPS, baits: BAITS, known: bots().length, checkable: bots().filter((b) => b.ranges || b.rdns).length }));
  router.get('/api/system', async (req, res) => {
    await flush();
    const ip = clientIp(req);
    res.json({
      health, tracker: trackerState(), storage: await remembered('storage', 30000, storageInfo), databases: geoStatus(), keep: { bots: config.traffic.botDays, humans: config.traffic.humanDays, addresses: config.traffic.ipDays, maxRows: config.traffic.maxRows, maxMb: config.traffic.maxMb },
      enabled: config.traffic.enabled, uptime: Math.round(process.uptime()), memory: process.memoryUsage().rss, node: process.version,
      // How the server sees the person signed in right now: the quickest way to check the address handling.
      you: { ip, doubtful: Boolean(req.addressDoubtful), chain: addressChain(req), network: network(ip), place: place(ip), behindProxy: config.traffic.behindProxy, headers: Object.fromEntries(Object.entries(req.headers).filter(([k]) => k !== 'cookie')) },
    });
  });
  router.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));
  return router;
}
