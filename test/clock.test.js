// The charts of /paraworld around the days on which the clocks change: every request belongs to exactly one column.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paper-'));
Object.assign(process.env, { DB_HOST: '', DATA_DIR: dir });
globalThis.addEventListener ??= () => {}; // the page's files expect a browser
const HOUR = 3600e3;
const DAY = 24 * HOUR;
let db, analytics, page;
const zones = { 'Europe/Zurich': ['2026-10-25T01:00Z', '2027-03-28T01:00Z', '2027-10-31T01:00Z'], 'Australia/Lord_Howe': ['2027-04-03T15:00Z', '2027-10-02T15:30Z'], 'America/St_Johns': ['2027-03-14T05:30Z', '2027-11-07T04:30Z'], 'Asia/Kolkata': ['2027-01-10T00:00Z'] };

before(async () => {
  db = await import('../src/traffic/db.js');
  analytics = await import('../src/traffic/analytics.js');
  page = await import('../paraworld/views.js');
  let n = 0;
  for (const change of new Set(Object.values(zones).flat())) {
    await db.insertRows('pn_hits', db.NAMES, Array.from({ length: 5 * 24 * 6 }, (_, i) => {
      const ts = Date.parse(change) - 2.5 * DAY + i * 10 * 60e3 + 1000;
      return { id: ts * 1000 + (n++ % 1000), ts, vid: 'v', kind: 'ai', path: '/', page: 'article', score: 50, meth: 'GET', st: 200, ms: 1, bytes: 1, host: 0, caps: 0 };
    }));
  }
});
after(async () => {
  await db.closeTraffic();
  fs.rmSync(dir, { recursive: true, force: true });
});

for (const [zone, changes] of Object.entries(zones)) {
  test(zone, async () => {
    process.env.TZ = zone;
    const offset = (ts) => -new Date(ts).getTimezoneOffset();
    for (const change of changes.map((c) => Date.parse(c))) {
      for (const span of [HOUR, 6 * HOUR, DAY, 2 * DAY, 7 * DAY, 80 * DAY, 500 * DAY]) {
        for (const end of [-30, 10, 30, 50, 90, 150, 600, 1500]) {
          const to = change + end * 60e3;
          const from = to - span;
          // What the page sends: today's offset, and until when an earlier one was in force.
          const clock = [];
          for (let t = from - (from % (30 * 60e3)); t < to; t += 30 * 60e3) if (offset(t) !== offset(t + 30 * 60e3)) clock.push([t + 30 * 60e3, offset(t)]);
          const d = await analytics.overview({ from, to, tz: offset(to), clock: clock.filter(([until]) => until > from && until < to).slice(-4) }, 'live');
          const columns = page.columnsOf(d);
          const what = `${new Date(from).toISOString()} to ${new Date(to).toISOString()}, step ${d.step / HOUR} h`;
          const found = new Map(d.timeline.map((r) => [r.t, r.hits]));
          assert.equal(columns.reduce((a, c) => a + (found.get(c.key) || 0), 0), d.total.hits || 0, what);
          columns.forEach((c, i) => {
            assert.ok(c.end > c.t, what);
            if (i) assert.equal(c.t, columns[i - 1].end, what);
          });
          for (const c of columns.filter((c) => found.has(c.key)).slice(0, 3)) {
            const [inside] = await db.query('SELECT COUNT(*) AS n FROM pn_hits WHERE ts >= ? AND ts < ?', [Math.max(c.t, from), Math.min(c.end, to)]);
            assert.equal(inside.n, found.get(c.key), `${what}, column ${new Date(c.t).toISOString()}`);
          }
        }
      }
    }
  });
}
