// The app sleeps most of the day. These tests start it as its own process, with a store that answers slowly.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { CHROME, IP, bot, visitor } from './actors.js';

const root = path.resolve(import.meta.dirname, '..');
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'paper-'));
const running = new Set();
after(async () => {
  for (const p of running) p.kill();
  await new Promise((r) => setTimeout(r, 200));
  fs.rmSync(base, { recursive: true, force: true, maxRetries: 5 });
});

// No request leaves this computer. Address lists arrive after SLOW_LIST milliseconds, the store answers after SLOW_STORE.
const preload = path.join(base, 'preload.mjs');
fs.writeFileSync(preload, `
import { registerHooks } from 'node:module';
registerHooks({ load(url, context, next) {
  const loaded = next(url, context);
  if (!url.endsWith('/store-files.js')) return loaded;
  const source = String(loaded.source).replace('getKv = async (name) => ', 'getKv = async (name) => (await new Promise((r) => setTimeout(r, Number(process.env.SLOW_STORE || 0))), 0) || ');
  return { ...loaded, source };
} });
globalThis.fetch = (url) => new Promise((resolve, reject) => setTimeout(() => (/gptbot/.test(url) && process.env.SLOW_LIST ? resolve(new Response('{"prefixes":[{"ipv4Prefix":"20.171.206.0/24"}]}')) : reject(new Error('offline'))), Number(process.env.SLOW_LIST || 0)));
`);
let port = 3930;
async function start(dir, env = {}) {
  const at = ++port;
  const child = spawn(process.execPath, ['--import', pathToFileURL(preload).href, 'server.js'], { cwd: root, env: { ...process.env, DB_HOST: '', DATA_DIR: dir, PORT: String(at), ADMIN_PASSWORD: 'only-for-this-test', BEHIND_PROXY: 'true', NO_PRINTING: 'true', CATCH_UP_ON_START: 'false', SITE_URL: '', ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: '', ...env } });
  running.add(child);
  let said = '';
  const heard = async (pattern) => {
    for (let i = 0; i < 150 && !pattern.test(said); i++) await new Promise((r) => setTimeout(r, 50));
    return said;
  };
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (d) => { said += d; });
  await heard(/newsstand/);
  return { base: `http://localhost:${at}`, heard, stop: () => new Promise((r) => { running.delete(child); child.once('exit', r); child.kill(); }) };
}
/** Ask the log directly, in a process of its own. */
const ask = async (dir, sql) => {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(path.join(dir, 'traffic.db'));
  try {
    return db.prepare(sql).all();
  } finally {
    db.close();
  }
};
const until = async (get, right) => {
  let found;
  for (let i = 0; i < 80; i++) {
    found = await get();
    if (right(found)) break;
    await new Promise((r) => setTimeout(r, 150));
  }
  return found;
};

test('after waking up', { concurrency: true }, async (t) => {
  const all = [];
  all.push(t.test('the page is read to its end while the app sleeps', async () => {
    const dir = path.join(base, 'wake');
    const one = await start(dir);
    const reader = (to) => visitor(to, '213.55.241.9', { ...CHROME, referer: 'https://example.org/private/page' });
    const { text } = await reader(one.base).go('/about?from=letter');
    await until(() => ask(dir, 'SELECT * FROM pn_hits').catch(() => []), (r) => r.length === 1);
    await one.stop();
    const two = await start(dir, { SLOW_STORE: '400' });
    await reader(two.base).signal(text, { i: true, d: 1200, s: 90 });
    const [r] = await until(() => ask(dir, 'SELECT * FROM pn_hits'), ([h]) => h.kind === 'human');
    await two.stop();
    assert.deepEqual([r.kind, r.dwell, r.scroll, r.qs, r.fp, r.ref], ['human', 1200, 90, null, null, 'example.org']);
  }));

  all.push(t.test('a slow address check is entered although nobody else comes', async () => {
    const dir = path.join(base, 'quiet');
    const app = await start(dir, { SLOW_LIST: '6000' });
    await visitor(app.base, IP.gptbot, bot('Mozilla/5.0 (compatible; GPTBot/1.3; +https://openai.com/gptbot)')).go('/about');
    const [r] = await until(() => ask(dir, 'SELECT * FROM pn_hits').catch(() => []), ([h]) => h?.vfy === 'verified');
    await app.stop();
    assert.equal(r.vfy, 'verified');
  }));

  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zurich' }).format(new Date());
  const id = (key) => createHash('sha256').update(key).digest('hex').slice(0, 10);
  for (const [name, lastRunKey, expected] of [['the same key', id('key-b'), /not reprinting yet/], ['a new key', id('key-a'), /reprinting with Claude/]]) {
    all.push(t.test(`after a failed attempt, ${name}`, async () => {
      const dir = path.join(base, `key-${lastRunKey}`);
      fs.mkdirSync(path.join(dir, 'editions'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'editions', `${today}.json`), JSON.stringify({ date: today, issue: 1, ai: { used: false }, articles: [], briefs: [], notes: [], sections: {} }));
      fs.writeFileSync(path.join(dir, 'status.json'), JSON.stringify({ lastRunOk: false, lastRunAt: new Date().toISOString(), lastRunKey }));
      const app = await start(dir, { NO_PRINTING: '', CATCH_UP_ON_START: 'true', TZ_NAME: 'Europe/Zurich', ANTHROPIC_API_KEY: 'key-b' });
      const said = await app.heard(/reprinting/);
      await app.stop();
      assert.match(said, expected);
    }));
  }
  await Promise.all(all);
});
