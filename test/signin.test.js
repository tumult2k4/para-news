// Many guesses at the same moment: none may slip through uncounted, and the owner still gets in.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paper-'));
Object.assign(process.env, { DB_HOST: '', DATA_DIR: dir, ADMIN_PASSWORD: 'only-for-this-test', BEHIND_PROXY: 'true' });
const { login } = await import('../src/session.js');
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const guess = async (ip, password) => {
  let status = 200;
  const res = { status: (s) => ((status = s), res), json: () => res, cookie: () => res };
  const headers = { 'x-real-ip': ip, 'x-forwarded-for': `${ip},${ip}`, 'x-real-port': '1', 'x-port': '443' };
  await login({ headers, body: { password }, secure: true, socket: { remoteAddress: '127.0.0.1' }, get: (n) => headers[n.toLowerCase()], ip, ips: [ip] }, res);
  return status;
};
const tally = (list) => list.reduce((a, s) => ({ ...a, [s]: (a[s] || 0) + 1 }), {});

test('five tries per network, however many at once', async () => {
  assert.equal(await guess('213.55.242.10', 'only-for-this-test'), 200);
  assert.deepEqual(tally(await Promise.all(Array.from({ length: 20 }, () => guess('45.9.1.1', 'wrong')))), { 401: 5, 429: 15 });
});

test('a crowd of guessers slows down strangers, never the owner', async () => {
  await Promise.all(Array.from({ length: 30 }, (_, n) => guess(`2001:db8:${n}::1`, 'wrong')));
  // Those who wait in line are counted before they get their answer.
  let refused = 0;
  for (let i = 0; i < 12; i++) guess('45.9.2.2', 'wrong').then((s) => { refused += s === 429; });
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(refused, 7);
  const line = Array.from({ length: 24 }, (_, n) => guess(`2001:db8:ff${n}::1`, 'wrong'));
  const start = Date.now();
  assert.equal(await guess('213.55.242.10', 'only-for-this-test'), 200);
  assert.ok(Date.now() - start < 500);
  assert.equal(tally(await Promise.all(line.slice(-4)))[429], 4);
  setTimeout(() => process.exit(), 100).unref(); // the line itself would take twenty seconds
});
