// The host stops the app after five idle minutes, many times a day. None of that may change what the log says.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CHROME, IP, bot, visitor } from './actors.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paper-'));
Object.assign(process.env, { DB_HOST: '', DATA_DIR: dir, PORT: '3918', ADMIN_PASSWORD: 'only-for-this-test', BEHIND_PROXY: 'true', NO_PRINTING: 'true', CATCH_UP_ON_START: 'false', SITE_URL: '', ANTHROPIC_API_KEY: '' });
const B = 'http://localhost:3918';
const realFetch = globalThis.fetch;
globalThis.fetch = (url, init) => (String(url).startsWith(B) ? realFetch(url, init) : Promise.reject(new Error('offline')));

let server, tracker, db;
before(async () => {
  ({ server } = await import('../src/server.js'));
  tracker = await import('../src/traffic/tracker.js');
  db = await import('../src/traffic/db.js');
  await new Promise((r) => (server.listening ? r() : server.once('listening', r)));
});
after(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  await db.closeTraffic();
  fs.rmSync(dir, { recursive: true, force: true });
  setTimeout(() => process.exit(), 50).unref();
});
const settle = (ms = 60) => new Promise((r) => setTimeout(r, ms));
const rows = async (where, ...params) => {
  await settle();
  await tracker.flush();
  await tracker.flush();
  return db.query(`SELECT * FROM pn_hits WHERE ${where} ORDER BY id`, params);
};
const mcp = (method, params = {}) => JSON.stringify({ jsonrpc: '2.0', id: 1, method, params });

test('an agent that gave its name over MCP keeps it, with its address and town', async () => {
  const v = visitor(B, '73.1.1.1', CHROME);
  await v.post('/mcp', mcp('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'agent-x', version: '1' } }));
  await v.post('/mcp', mcp('tools/call', { name: 'latest_edition', arguments: {} }));
  const [first] = await rows("path = '/mcp'");
  assert.deepEqual([first.kind, first.bot], ['agent', 'agent-x']);
  await tracker.restart();
  await v.go('/about');
  const all = await rows('vid = ?', first.vid);
  assert.equal(all.length, 3);
  for (const r of all) assert.deepEqual([r.kind, r.bot, r.score, r.ip, r.city], [first.kind, first.bot, first.score, '73.1.1.1', first.city], r.why);
});

test('a frantic pace is remembered', async () => {
  const v = visitor(B, IP.hetzner, CHROME);
  await Promise.all(Array.from({ length: 25 }, () => v.go('/archive')));
  const [first] = await rows("path = '/archive'");
  assert.match(first.why, /more than 20 pages in a minute/);
  await tracker.restart();
  await v.go('/section/occult-esoteric');
  const [later] = await rows("path = '/section/occult-esoteric'");
  assert.deepEqual([later.kind, later.score, later.why], [first.kind, first.score, first.why]);
});

test('what an attacker tried is remembered by name', async () => {
  const v = visitor(B, '45.9.1.77', CHROME);
  await v.go('/archive?id=1+union+select+1,2,3');
  const [first] = await rows("qs LIKE '%union%'");
  assert.equal(first.kind, 'attack');
  await tracker.restart();
  await v.go('/section/oddities-curiosities');
  for (const r of await rows('vid = ?', first.vid)) assert.deepEqual([r.kind, r.why], ['attack', first.why]);
});

test('a page left open across a restart, or read on past midnight, still finds its reader', async () => {
  const v = visitor(B, '213.55.241.9', { ...CHROME, referer: 'https://example.org/private/page' });
  const { text } = await v.go('/section/weird-news?from=letter');
  await tracker.restart();
  await v.signal(text, { i: true, d: 12, s: 40 });
  const [read] = await rows("path = '/section/weird-news'");
  assert.deepEqual([read.kind, read.qs, read.fp, read.ref, read.dwell], ['human', null, null, 'example.org', 12]);

  const clock = Date.now;
  const midnight = Math.ceil(clock() / 864e5) * 864e5;
  try {
    Date.now = () => midnight - 5000;
    const late = visitor(B, '213.55.241.77', { ...CHROME, referer: 'https://example.org/private/page' });
    const page = await late.go('/section/ancient-mysteries?from=letter');
    await rows('1 = 0');
    Date.now = () => midnight + 5000;
    await tracker.restart();
    await late.signal(page.text, { i: true, d: 9, s: 40 });
    const [night] = await rows("path = '/section/ancient-mysteries'");
    assert.deepEqual([night.kind, night.qs, night.ref], ['human', null, 'example.org']);
  } finally {
    Date.now = clock;
  }
});

test('a reader who comes back from another address leaves nothing finer behind', async () => {
  const v = visitor(B, '213.55.240.5', CHROME);
  const { text } = await v.go('/about?from=letter');
  await rows('1 = 0');
  await tracker.restart();
  await visitor(B, '84.74.1.1', CHROME).signal(text, { i: true, d: 9, s: 40 });
  const [r] = await rows("path = '/about' AND qs IS NULL AND caps > 0");
  assert.deepEqual([r?.kind, r?.fp], ['unclear', null]);
});

test('the same headers from many people and some silent visitors: no swarm, before or after a restart', async () => {
  const crowd = { ...CHROME, 'accept-language': 'de-CH,de;q=0.7,rm;q=0.3' };
  const come = async (n, alive) => {
    const v = visitor(B, `178.197.${n}.20`, crowd);
    const { text } = await v.go('/about');
    if (alive) await v.signal(text, { i: true, d: 5, s: 10 });
  };
  await Promise.all(Array.from({ length: 60 }, (_, n) => come(n, n >= 20)));
  const [before] = await rows("ip = '178.197.0.0'");
  assert.deepEqual([before.kind, before.score], ['unclear', 0]);
  await tracker.restart();
  await come(200, false);
  const [after] = await rows("ip LIKE '178.197.200.%'");
  assert.deepEqual([after.kind, after.score, after.ip, after.city], ['unclear', 0, '178.197.200.0', null], after.why);
});

test('a swarm is still one after a restart', async () => {
  const same = { ...CHROME, 'accept-language': 'xx-YY' };
  await Promise.all(Array.from({ length: 31 }, (_, n) => visitor(B, `186.10.${n}.7`, same).go('/about')));
  await rows('1 = 0');
  await tracker.restart();
  await visitor(B, '186.10.77.7', same).go('/about');
  const all = await rows("ip LIKE '186.10.%'");
  assert.equal(all.length, 32);
  for (const r of all) assert.match(r.why, /one of at least 30 visitors/);
});

test('a swarm that comes a few at a time, between one nap of the app and the next', async () => {
  const same = { ...CHROME, 'accept-language': 'yy-ZZ' };
  for (let life = 0; life < 5; life++) {
    await Promise.all(Array.from({ length: 4 }, (_, n) => visitor(B, `187.20.${life * 4 + n}.7`, same).go('/about')));
    await rows('1 = 0');
    await tracker.restart();
  }
  const all = await rows("ip LIKE '187.20.%' OR ip LIKE '187.20.%.0'");
  assert.equal(all.length, 20);
  assert.match(all.at(-1).why, /one of at least 15 visitors/);
});

test('readers who come back after every nap are counted once', async () => {
  const same = { ...CHROME, 'accept-language': 'de-CH,de;q=0.6,it;q=0.2' };
  const readers = Array.from({ length: 6 }, (_, n) => visitor(B, `178.198.${n}.9`, same));
  let pages = await Promise.all(readers.map((v) => v.go('/about')));
  const { fp } = (await rows("ip = '178.198.0.0'"))[0];
  for (let life = 0; life < 4; life++) {
    await tracker.restart();
    await Promise.all(readers.map((v, i) => v.signal(pages[i].text, { i: true, d: 9, s: 40 })));
    await settle();
    pages = await Promise.all(readers.map((v) => v.go('/about')));
    await rows('1 = 0');
  }
  await tracker.restart();
  const [counts] = await db.query('SELECT visitors, alive FROM pn_prints WHERE fp = ?', [fp]);
  assert.deepEqual({ ...counts }, { visitors: 6, alive: 6 });
});

test('an agent whose next call is a tool call keeps its name, too', async () => {
  const v = visitor(B, '73.1.1.2', CHROME);
  await v.post('/mcp', mcp('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'agent-y', version: '1' } }));
  await v.post('/mcp', mcp('tools/call', { name: 'latest_edition', arguments: {} }));
  await rows('1 = 0');
  await tracker.restart();
  await v.post('/mcp', mcp('tools/call', { name: 'latest_edition', arguments: {} }));
  assert.deepEqual((await rows("ip = '73.1.1.2'")).map((r) => r.bot), ['agent-y', 'agent-y', 'agent-y']);
});

test('many pages without a script are remembered, whatever pages they were', async () => {
  const v = visitor(B, '73.2.2.2', { ...CHROME, 'sec-ch-ua': '"Chromium";v="150", "Google Chrome";v="150"' });
  for (let i = 0; i < 5; i++) await v.go('/llms.txt');
  const [first] = await rows("ip = '73.2.2.2'");
  assert.match(first.why, /opened 4 pages or more/);
  await tracker.restart();
  await v.go('/about');
  const all = await rows("ip LIKE '73.2.2.%'");
  assert.equal(all.length, 6);
  for (const r of all) assert.deepEqual([r.kind, r.ip], [first.kind, '73.2.2.2'], r.why);
});

test('the answer of an address check outlives a list that does not load', async () => {
  const { recall } = await import('../src/traffic/species.js');
  const told = (vfy, why, verified = null) => {
    const v = { client: null, attacks: new Set(), perMinute: 0, pages: 0, sig: null, verified };
    recall(v, { op: 'OpenAI', vfy, why });
    return v.verified;
  };
  assert.equal(told('verified', 'address belongs to OpenAI'), true);
  assert.equal(told('fake', 'calls itself GPTBot, but the address does not belong to OpenAI'), false);
  assert.equal(told('unproven', 'calls itself GPTBot'), null);
  assert.equal(told('fake', 'calls itself GPTBot, but the address does not belong to OpenAI', true), true, 'a new certain answer counts');
});

test('a reader whose correction the database refuses once is corrected later', async () => {
  const v = visitor(B, '213.55.244.5', { ...CHROME, referer: 'https://example.org/private/page' });
  const { text } = await v.go('/section/cryptids-monsters?from=letter');
  const [first] = await rows("path = '/section/cryptids-monsters'");
  assert.deepEqual([first.kind, first.qs], ['unclear', 'from=letter']);
  await db.query("CREATE TRIGGER refuse BEFORE UPDATE OF kind ON pn_hits BEGIN SELECT RAISE(ABORT, 'lock wait timeout'); END");
  await v.signal(text, { i: true, d: 3, s: 5 });
  await settle();
  await tracker.flush();
  await db.query('DROP TRIGGER refuse');
  const [later] = await rows("path = '/section/cryptids-monsters'");
  assert.deepEqual([later.kind, later.qs, later.fp, later.ref], ['human', null, null, 'example.org']);
});

test('a report on a page already written survives a database that is down for a moment', async () => {
  const v = visitor(B, '213.55.243.9', CHROME);
  const { text } = await v.go('/section/fringe-science');
  await rows('1 = 0');
  await v.signal(text, { i: true, d: 42, s: 80 });
  await settle();
  await db.query('ALTER TABLE pn_hits RENAME TO away');
  await tracker.flush();
  await db.query('ALTER TABLE away RENAME TO pn_hits');
  const [r] = await rows("path = '/section/fringe-science'");
  assert.deepEqual([r.kind, r.dwell, r.scroll, r.fp], ['human', 42, 80, null]);
});

test('one flooding address does not use up the log of everybody else', () => {
  const start = Math.ceil((Date.now() + 40 * 864e5) / 864e5) * 864e5;
  let kept = 0;
  let others = 0;
  for (let s = 0; s < 3 * 3600; s++) {
    for (let i = 0; i < 20; i++) kept += tracker.admit(start + s * 1000, '45.9.9.9', 420);
    if (s % 60 === 0) others += tracker.admit(start + s * 1000 + 500, `91.10.${s / 60}.1`, 420);
  }
  assert.deepEqual([kept, others], [4000, 180]);
});

test('what a page reported survives a database that is down for a moment', async () => {
  const v = visitor(B, '213.55.243.5', CHROME);
  const { text } = await v.go('/section/ghosts-hauntings');
  await v.signal(text, { i: true, d: 42, s: 80 });
  await settle();
  await db.query('ALTER TABLE pn_hits RENAME TO away');
  await tracker.flush();
  await db.query('ALTER TABLE away RENAME TO pn_hits');
  const [r] = await rows("path = '/section/ghosts-hauntings'");
  assert.deepEqual([r.dwell, r.scroll, r.caps & 6], [42, 80, 6]);
});
