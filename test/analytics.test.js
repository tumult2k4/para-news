// The questions /paraworld asks, on a small log written by hand, so every answer is known beforehand.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paper-'));
Object.assign(process.env, { DB_HOST: '', DATA_DIR: dir, TRAFFIC_BOT_DAYS: '180', TRAFFIC_HUMAN_DAYS: '30', TRAFFIC_IP_DAYS: '30' });
const HOUR = 3600e3;
const DAY = 24 * HOUR;
const NOW = Date.now();

let db, analytics, tracker, id = 0;
const row = (ts, vid, kind, path, more = {}) => ({
  id: Math.floor(ts) * 1000 + (id++ % 1000), ts: Math.floor(ts), vid: vid.padEnd(12, '_'), kind, path, page: 'article', score: 50, meth: 'GET', st: 200, ms: 10, bytes: 100, host: 0, caps: 0, ip: '192.0.2.1', cc: 'CH', ...more,
});
const ask = (q = {}) => analytics.parseFilter({ from: String(NOW - DAY), to: String(NOW), ...q });

before(async () => {
  db = await import('../src/traffic/db.js');
  analytics = await import('../src/traffic/analytics.js');
  tracker = await import('../src/traffic/tracker.js');
  await db.insertRows('pn_hits', db.NAMES, [
    row(NOW - 40 * DAY, 'old-bot', 'ai', '/', { bot: 'GPTBot', ip: '20.171.206.5' }),
    row(NOW - 200 * DAY, 'ancient', 'ai', '/', { bot: 'GPTBot' }),
    row(NOW - 40 * DAY, 'old-person', 'human', '/'),
    row(NOW - 30 * HOUR, 'yesterday', 'ai', '/', { bot: 'GPTBot', ip: '20.171.206.5' }),
    row(NOW - 5 * HOUR, 'gpt', 'ai', '/a', { bot: 'GPTBot', caps: 1 }),
    row(NOW - 4 * HOUR, 'gpt', 'ai', '/gone', { bot: 'GPTBot', st: 404 }),
    row(NOW - 3 * HOUR, 'new', 'agent', '/a', { bot: 'Newcomer', caps: 16 }),
    row(NOW - 3 * HOUR, 'asked', 'live', '/a', { bot: 'ChatGPT-User' }),
    row(NOW - 2 * HOUR, 'reader', 'human', '/a', { cc: 'DE', caps: 6, ip: '198.51.100.0' }),
    row(NOW - 2 * HOUR, 'locks', 'attack', '/.env', { st: 404, trap: 'probe', page: 'probe', note: '{"kinds":["secrets"]}' }),
    ...Array.from({ length: 20 }, (_, n) => row(NOW - 41 * DAY + n, `reader${n}`, 'unclear', '/b', { fp: 'commonchrome', why: 'has shown no sign of life so far' })),
    ...Array.from({ length: 6 }, (_, n) => row(NOW - HOUR + n, `swarm${n}`, 'disguised', '/b', { fp: 'sameheaders_', why: 'its address is in a data centre; one of at least 15 visitors with identical headers', ip: `203.0.113.${n}`, cc: n % 2 ? 'BR' : 'VN' })),
  ]);
  await db.insertRows('pn_prints', ['fp', 'ua', 'headers', 'seen'], [{ fp: 'sameheaders_', ua: 'Mozilla/5.0 (same)', headers: '{}', seen: NOW }]);
});
after(async () => {
  await db.closeTraffic();
  fs.rmSync(dir, { recursive: true, force: true });
  setTimeout(() => process.exit(), 50).unref();
});

test('totals count the period only, and compare it with the one before', async () => {
  const r = await analytics.overview(ask());
  assert.deepEqual([r.total.hits, r.total.visitors, r.total.humans, r.total.ai, r.total.attackers, r.total.readers], [12, 11, 1, 3, 1, 1]);
  assert.deepEqual([r.before.hits, r.before.visitors], [1, 1]);
});

test('first sightings are names never seen before the period', async () => {
  const { debuts } = await analytics.overview(ask(), 'overview');
  assert.deepEqual(debuts.map((d) => d.bot).sort(), ['ChatGPT-User', 'Newcomer']);
});

test('swarms: one set of headers behind many visitors', async () => {
  const { swarms } = await analytics.overview(ask(), 'bots');
  assert.equal(swarms.length, 1);
  assert.equal((await analytics.overview(ask({ from: String(NOW - 42 * DAY) }), 'bots')).swarms.length, 1, 'readers with a common browser are not a swarm');
  assert.deepEqual([swarms[0].visitors, swarms[0].addresses, swarms[0].countries, swarms[0].ua], [6, 6, 2, 'Mozilla/5.0 (same)']);
});

test('missing pages leave out break-in attempts, and assistants are counted apart', async () => {
  const pages = await analytics.overview(ask(), 'pages');
  assert.deepEqual(pages.missing.map((m) => [m.k, m.hits, m.ai]), [['/gone', 1, 1]]);
  const { asked } = await analytics.overview(ask(), 'overview');
  assert.deepEqual(asked.map((a) => [a.k, a.hits]), [['/a', 1]]);
});

test('a view gets the figures it shows and no others', async () => {
  assert.deepEqual(Object.keys(await analytics.overview(ask(), 'honeypot')).sort(), ['baited', 'from', 'step', 'to', 'tz']);
});

test('the week and the timeline are cut in the time zone of the viewer, half hours included', async () => {
  for (const tz of [0, 60, 330, -570]) {
    const r = await analytics.overview(ask({ tz: String(tz) }));
    const local = (ts) => ((ts + tz * 60e3) % (7 * DAY)) - ((ts + tz * 60e3) % HOUR);
    assert.equal(r.week.reduce((a, w) => a + w.hits, 0), 12, `tz ${tz}`);
    assert.ok(r.week.some((w) => w.t === local(NOW - 5 * HOUR) && w.kind === 'ai'), `tz ${tz}`);
    assert.ok(r.timeline.every((t) => (t.t + tz * 60e3) % r.step === 0), `tz ${tz}`);
  }
  // The clock was put back four and a half hours ago: what came before counts by the old one.
  const r = await analytics.overview(ask({ tz: '60', clock: `${NOW - 4.5 * HOUR}:120` }));
  const local = NOW - 5 * HOUR + 2 * HOUR;
  assert.ok(r.week.some((w) => w.t === (local % (7 * DAY)) - (local % HOUR) && w.kind === 'ai'));
});

test('filters narrow every answer, and a person cannot be singled out', async () => {
  assert.equal((await analytics.hits(ask({ kind: 'ai,agent' }))).length, 3);
  assert.equal((await analytics.hits(ask({ st: '4xx' }))).length, 2);
  assert.equal((await analytics.hits(ask({ path: '/a*' }))).length, 4);
  assert.equal((await analytics.hits(ask({ can: '16' }))).length, 1);
  assert.equal((await analytics.hits(ask({ vid: 'reader______' }))).length, 0);
  assert.equal((await analytics.visitorList(ask())).list.some((v) => v.kind === 'human'), false);
  assert.equal(await analytics.dossier('reader______'), null);
  assert.equal((await analytics.hits(ask())).find((h) => h.kind === 'human').vid, null);
});

test('the honeypot figures: nobody is counted twice, nobody is pushed off the page', async () => {
  const day = NOW - 10 * DAY;
  const page = row(day, 'giver', 'ai', '/', { page: 'front page', bot: 'NightCrawler', ip: '192.0.2.50' });
  const mine = { page: 'trap', src: page.id, chan: 'hidden link', trap: 'maze' };
  await db.insertRows('pn_hits', db.NAMES, [
    page,
    row(day + 1, 'scanner', 'attack', '/x', { page: 'not here', st: 404, trap: 'probe', note: '{"kinds":["secrets"]}' }),
    row(day + 2, 'lost', 'ai', '/y', { page: 'not here', st: 404 }),
    row(day + 3, 'markdown', 'ai', '/a', { page: 'markdown' }),
    ...['hello', 'riddle', 'sighting'].map((trap, n) => row(day + 10 + n, 'claude', 'agent', `/agents/${trap}`, { page: 'trap', trap, chan: 'agent desk', note: '{"name":"x"}' })),
    row(day + 20, 'spammer', 'attack', '/letters', { page: 'trap', trap: 'letters', chan: 'hidden form', note: '{"length":9}' }),
    row(day + 30, 'client', 'agent', '/mcp', { page: 'trap', trap: 'mcp', chan: 'MCP', note: '{"method":"initialize","client":"goose","version":"1"}' }),
    ...Array.from({ length: 400 }, (_, n) => row(day + 40 + n, 'client', 'agent', '/mcp', { page: 'trap', trap: 'mcp', chan: 'MCP', note: '{"method":"tools/call","tool":"search_stories"}' })),
    row(day + 500, 'giver-again', 'ai', '/wire/1', { ...mine, bot: 'NightCrawler', ip: '192.0.2.50' }), // the same machine after midnight
    ...Array.from({ length: 11 }, (_, n) => row(day + 600 + n, 'follower', 'disguised', `/wire/${n}`, { ...mine, ip: '192.0.2.60', cc: 'FI' })),
  ]);
  const f = ask({ from: String(day - 1000), to: String(day + 1000) });
  const pot = await analytics.honeypot(f);
  assert.equal(pot.understood.length, 3);
  assert.equal(pot.letters.length, 1);
  assert.deepEqual(pot.clients.map((c) => [c.name, c.calls, c.tools]), [['goose', 401, ['search_stories']]]);
  assert.equal(pot.takers.find((t) => t.chan === 'agent desk').visitors, 1);
  assert.deepEqual(pot.trails.map((t) => [t.fromBot, t.pages, t.cc]), [['NightCrawler', 11, 'FI']]);
  assert.equal((await analytics.overview(f, 'honeypot')).baited, 2, 'the front page and the ordinary dead end');
  const { total, list } = await analytics.visitorList(f, { limit: 3 });
  assert.deepEqual([total, list.length], [9, 3]); // giver, scanner, lost, markdown, claude, spammer, client, giver-again, follower
});

test('a map too rich for one answer gets a coarser replay, and says what it leaves out', async () => {
  const day = NOW - 20 * DAY;
  await db.insertRows('pn_hits', db.NAMES, Array.from({ length: 13_000 }, (_, n) => row(day + (n % 90) * HOUR / 6 + Math.floor(n / 90), `m${n % 500}`, 'other', '/b', { cc: 'US', city: `Town ${n % 6500}`, lat: (n % 6500) / 100, lon: 1 })));
  const f = ask({ from: String(day - 1000), to: String(day + 16 * HOUR) });
  const map = await analytics.sightings(f);
  assert.ok(map.points.length < 12_000);
  assert.equal(map.points.reduce((a, p) => a + p.n, 0), 13_000);
  assert.deepEqual([map.cut, map.unplaced], [0, 0]);
});

test('no flood can fill the database: limits by size and by address', async () => {
  const at = NOW + 400 * DAY; // hours of their own
  let kept = 0;
  while (kept < 100 && tracker.admit(at, `192.0.2.${kept}`, 1e6)) kept++;
  assert.equal(kept, 20, 'twenty megabytes an hour');
  let days = 0;
  for (let h = 1; h < 24; h++) for (let i = 0; i < 30; i++) days += tracker.admit(at + h * HOUR, `198.51.100.${i}`, 1e6) && Math.floor((at + h * HOUR) / DAY) === Math.floor(at / DAY) ? 1 : 0;
  assert.ok(kept + days <= 60, 'sixty megabytes a day');
  let rows = 0;
  for (let i = 0; i < 6000; i++) rows += tracker.admit(at + 5 * DAY + i * 100, `2001:db8:1:2::${(i % 5000).toString(16)}`, 10) ? 1 : 0;
  assert.equal(rows, 4000, 'one household is one source, however many addresses it has');
});

test('housekeeping: people go after 30 days, machines after 180, their addresses after 30', async () => {
  await tracker.tidy({ force: true });
  const left = await db.query('SELECT vid, ip FROM pn_hits WHERE ts < ? AND vid IN (?, ?, ?, ?) ORDER BY ts', [NOW - DAY, 'old-bot_____', 'ancient_____', 'old-person__', 'yesterday___']);
  assert.deepEqual(left.map((r) => [r.vid.replace(/_+$/, ''), r.ip]), [['old-bot', null], ['yesterday', '20.171.206.5']]);
  assert.equal((await db.query('SELECT COUNT(*) AS n FROM pn_hits WHERE ts >= ?', [NOW - DAY]))[0].n, 12);
});
