// Questions the Paraworld page can ask of the traffic log. All SQL here runs unchanged on MariaDB and SQLite.
import { query } from './db.js';
import { SPECIES } from './species.js';

const DAY = 864e5;
const PEOPLE = "('human','unclear')";
const NOW = () => Date.now();

// ---------------------------------------------------------------- Filters

const EXACT = { bot: 'bot', op: 'op', cat: 'cat', vfy: 'vfy', chan: 'chan', cc: 'cc', city: 'city', ip: 'ip', page: 'page', meth: 'meth', fp: 'fp', ref: 'ref' };
const text = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const like = (v) => `%${v.toLowerCase().replace(/[!%_]/g, '!$&')}%`;

/** Turn query parameters into a validated filter. Unknown or malformed values are ignored. */
export function parseFilter(q) {
  const now = NOW();
  const to = Math.min(Number(q.to) || now, now);
  const from = Math.max(Number(q.from) || to - DAY, to - 400 * DAY);
  const f = { from: Math.min(from, to - 1000), to, tz: Math.max(-840, Math.min(840, Math.round(Number(q.tz) || 0))) };
  // Clock changes within the period: "until this moment the offset was that many minutes".
  f.clock = text(q.clock).split(',').map((c) => c.split(':').map(Number)).filter(([until, tz]) => Number.isSafeInteger(until) && Number.isInteger(tz) && Math.abs(tz) <= 840).slice(0, 4);
  const kinds = text(q.kind).split(',').filter((k) => SPECIES[k]);
  if (kinds.length) f.kind = kinds;
  if (q.machines === '1') f.machines = true;
  for (const key of Object.keys(EXACT)) if (text(q[key])) f[key] = text(q[key]);
  if (/^\d{1,10}$/.test(text(q.asn))) f.asn = Number(q.asn);
  if (/^[\w-]{12}$/.test(text(q.vid))) f.vid = q.vid;
  if (text(q.trap)) f.trap = text(q.trap, 20);
  if (/^[1-5]xx$|^\d{3}$/.test(text(q.st))) f.st = q.st;
  if (text(q.path, 500).startsWith('/')) f.path = text(q.path, 500);
  if (/^(1|2|4|8|16)$/.test(text(q.can))) f.can = Number(q.can);
  if (text(q.q)) f.q = text(q.q, 100);
  return f;
}

function where(f, { from = f.from, to = f.to, prefix = '' } = {}) {
  const p = prefix;
  // Ids start with the time, so a period is one stretch of the table itself, without a detour through an index.
  const sql = [`${p}id >= ?`, `${p}id < ?`];
  const params = [Math.floor(from) * 1000, Math.floor(to) * 1000];
  const add = (clause, ...values) => {
    sql.push(clause);
    params.push(...values);
  };
  if (f.kind) add(`${p}kind IN (${f.kind.map(() => '?').join(',')})`, ...f.kind);
  if (f.machines) add(`${p}kind NOT IN ${PEOPLE}`);
  for (const [key, column] of Object.entries(EXACT)) if (f[key]) add(`${p}${column} = ?`, f[key]);
  if (f.asn) add(`${p}asn = ?`, f.asn);
  if (f.vid) add(`${p}vid = ? AND ${p}kind <> 'human'`, f.vid); // people are never followed individually
  if (f.trap === 'any') add(`${p}trap IS NOT NULL`);
  else if (f.trap) add(`${p}trap = ?`, f.trap);
  if (f.st) f.st.endsWith('xx') ? add(`${p}st >= ? AND ${p}st < ?`, Number(f.st[0]) * 100, Number(f.st[0]) * 100 + 100) : add(`${p}st = ?`, Number(f.st));
  if (f.path) f.path.endsWith('*') ? add(`${p}path LIKE ? ESCAPE '!'`, `${f.path.slice(0, -1).replace(/[!%_]/g, '!$&')}%`) : add(`${p}path = ?`, f.path);
  if (f.can) add(`(${p}caps & ?) > 0`, f.can);
  if (f.q) {
    const columns = ['path', 'qs', 'bot', 'op', 'org', 'city', 'ref', 'note'];
    add(`(${columns.map((c) => `LOWER(${p}${c}) LIKE ? ESCAPE '!'`).join(' OR ')} OR ${p}ip = ? OR (${p}vid = ? AND ${p}kind <> 'human'))`, ...columns.map(() => like(f.q)), f.q, f.q);
  }
  return { sql: sql.join(' AND '), params };
}

const rows = (sql, f, options) => {
  const w = where(f, options);
  return query(sql.replaceAll('$W', w.sql), w.params);
};

// ---------------------------------------------------------------- Overview

const STEPS = [60e3, 5 * 60e3, 15 * 60e3, 30 * 60e3, 3600e3, 3 * 3600e3, 6 * 3600e3, DAY, 7 * DAY];
/** Bucket size that gives a readable number of columns. */
export const stepFor = (span, columns = 60) => STEPS.find((s) => span / s <= columns) || STEPS.at(-1);
/** SQL: the viewer's wall clock at the time of a request, in milliseconds. */
const wall = (f) => (f.clock?.length ? `(ts + CASE ${f.clock.map(([until, tz]) => `WHEN ts < ${until} THEN ${tz * 60e3}`).join(' ')} ELSE ${f.tz * 60e3} END)` : `(ts + ${f.tz * 60e3})`);
// Buckets are cut in the viewer's time zone, so days start at their midnight.
const bucket = (step, tz, column = 'ts') => {
  const off = tz * 60e3;
  return `(${column} + ${off}) - ((${column} + ${off}) % ${step}) - ${off}`;
};

const TOTALS = `SELECT COUNT(*) AS hits, COUNT(DISTINCT vid) AS visitors,
  SUM(CASE WHEN kind NOT IN ${PEOPLE} THEN 1 ELSE 0 END) AS machine, COUNT(DISTINCT CASE WHEN kind NOT IN ${PEOPLE} THEN vid ELSE NULL END) AS machines,
  COUNT(DISTINCT CASE WHEN kind = 'human' THEN vid ELSE NULL END) AS humans, COUNT(DISTINCT CASE WHEN kind = 'unclear' THEN vid ELSE NULL END) AS unclear,
  COUNT(DISTINCT CASE WHEN kind IN ('ai','live','agent') THEN vid ELSE NULL END) AS ai, SUM(CASE WHEN kind IN ('ai','live','agent') THEN 1 ELSE 0 END) AS aiHits,
  COUNT(DISTINCT CASE WHEN trap IS NOT NULL AND trap <> 'probe' THEN vid ELSE NULL END) AS trapped, COUNT(DISTINCT CASE WHEN caps & 16 THEN vid ELSE NULL END) AS readers,
  COUNT(DISTINCT CASE WHEN vfy = 'fake' THEN vid ELSE NULL END) AS fakes, COUNT(DISTINCT CASE WHEN kind = 'attack' THEN vid ELSE NULL END) AS attackers,
  COUNT(DISTINCT bot) AS bots, COUNT(DISTINCT cc) AS countries, SUM(bytes) AS bytes, AVG(ms) AS ms, SUM(CASE WHEN st >= 400 THEN 1 ELSE 0 END) AS errors
  FROM pn_hits WHERE $W`;

export const TOP = 200; // how long the longest lists get
// What each view shows. Every figure is a pass over the period, so nothing is counted that nobody looks at.
const VIEWS = {
  base: ['total', 'species', 'timeline', 'bots'],
  overview: ['total', 'before', 'species', 'timeline', 'week', 'bots', 'debuts', 'paths', 'asked', 'countries'],
  live: ['total', 'species', 'timeline', 'bots'],
  honeypot: ['baited'],
  bots: ['bots', 'swarms', 'abilities'],
  pages: ['paths', 'pages', 'statuses', 'missing', 'referrers'],
  origins: ['countries', 'networks', 'addresses', 'hosting'],
};

export async function overview(f, view = null) {
  const span = f.to - f.from;
  const step = stepFor(span);
  const top = (column, extra = '', limit = 40, more = '') => rows(`SELECT ${column} AS k${extra}, COUNT(*) AS hits, COUNT(DISTINCT vid) AS visitors, MAX(ts) AS last FROM pn_hits WHERE $W AND ${column} IS NOT NULL${more} GROUP BY ${column} ORDER BY hits DESC LIMIT ${limit}`, f);
  const local = wall(f);
  // Days and weeks follow the viewer's calendar. Shorter columns are cut in real time: around a clock change an hour on the wall is missing or comes twice.
  const column = step >= DAY ? `${local} - (${local} % ${step})` : bucket(step, f.tz);
  const weekHour = `(${local} % ${7 * DAY}) - (${local} % 3600000)`; // milliseconds since Thursday midnight, the weekday of day zero
  const asks = {
    total: () => rows(TOTALS, f).then((r) => r[0]),
    before: () => rows('SELECT COUNT(*) AS hits, COUNT(DISTINCT vid) AS visitors, MIN(ts) AS first FROM pn_hits WHERE $W', f, { from: f.from - span, to: f.from }).then((r) => r[0]),
    species: () => rows('SELECT kind, COUNT(*) AS hits, COUNT(DISTINCT vid) AS visitors, COUNT(DISTINCT cc) AS countries, MAX(ts) AS last FROM pn_hits WHERE $W GROUP BY kind', f),
    timeline: () => rows(`SELECT ${column} AS t, kind, COUNT(*) AS hits, COUNT(DISTINCT vid) AS visitors FROM pn_hits WHERE $W GROUP BY ${column}, kind`, f),
    week: () => rows(`SELECT ${weekHour} AS t, kind, COUNT(*) AS hits FROM pn_hits WHERE $W GROUP BY ${weekHour}, kind`, f),
    bots: () => rows(`SELECT bot, kind, MAX(op) AS op, MAX(cat) AS cat, vfy, COUNT(*) AS hits, COUNT(DISTINCT vid) AS visitors, COUNT(DISTINCT path) AS paths,
      SUM(CASE WHEN st >= 400 THEN 1 ELSE 0 END) AS errors, MAX(CASE WHEN page = 'robots.txt' THEN 1 ELSE 0 END) AS robots,
      COUNT(DISTINCT CASE WHEN trap IN ('maze','vault','letters') THEN vid ELSE NULL END) AS trapped, MAX(CASE WHEN caps & 2 THEN 1 ELSE 0 END) AS scripts,
      MAX(CASE WHEN page = 'markdown' THEN 1 ELSE 0 END) AS markdown, SUM(bytes) AS bytes, MIN(ts) AS first, MAX(ts) AS last
      FROM pn_hits WHERE $W AND bot IS NOT NULL GROUP BY bot, kind, vfy ORDER BY hits DESC LIMIT 200`, f),
    // Names never seen before this period.
    debuts: async () => {
      // An index answers this for the whole log; the rest is only looked up for the few new names.
      const fresh = await query('SELECT bot, MIN(ts) AS first FROM pn_hits WHERE bot IS NOT NULL GROUP BY bot HAVING MIN(ts) >= ? AND MIN(ts) < ? ORDER BY first DESC LIMIT 30', [f.from, f.to]);
      if (!fresh.length) return [];
      const more = await query(`SELECT bot, MAX(op) AS op, MAX(kind) AS kind, COUNT(*) AS hits FROM pn_hits WHERE bot IN (${fresh.map(() => '?').join(',')}) GROUP BY bot`, fresh.map((r) => r.bot));
      return fresh.map((r) => ({ ...more.find((m) => m.bot === r.bot), ...r }));
    },
    // Pages that carried the invisible bait: everything with a layout, in full. Counted for everybody, because the filters describe who took it.
    baited: () => rows("SELECT COUNT(*) AS n FROM pn_hits WHERE $W AND meth = 'GET' AND st IN (200, 404) AND trap IS NULL AND page IN ('front page','edition','article','section','archive','about','not here')", { from: f.from, to: f.to }).then((r) => r[0].n),
    abilities: () => rows(`SELECT kind, COUNT(DISTINCT vid) AS visitors, COUNT(DISTINCT CASE WHEN caps & 1 THEN vid ELSE NULL END) AS images, COUNT(DISTINCT CASE WHEN caps & 2 THEN vid ELSE NULL END) AS scripts,
      COUNT(DISTINCT CASE WHEN caps & 4 THEN vid ELSE NULL END) AS input, COUNT(DISTINCT CASE WHEN caps & 8 THEN vid ELSE NULL END) AS automated, COUNT(DISTINCT CASE WHEN caps & 16 THEN vid ELSE NULL END) AS readers FROM pn_hits WHERE $W GROUP BY kind`, f),
    // One set of headers, many visitors, no sign of life: the recorder has already judged them (it also sees the living).
    swarms: () => rows(`SELECT fp, MAX(kind) AS kind, COUNT(DISTINCT vid) AS visitors, COUNT(DISTINCT ip) AS addresses, COUNT(DISTINCT cc) AS countries, COUNT(DISTINCT asn) AS networks, COUNT(*) AS hits,
      COUNT(DISTINCT CASE WHEN caps & 2 THEN vid ELSE NULL END) AS scripts, MIN(ts) AS first, MAX(ts) AS last
      FROM pn_hits WHERE $W AND fp IS NOT NULL AND why LIKE '%visitors with identical headers%' GROUP BY fp ORDER BY visitors DESC LIMIT 25`, f),
    paths: () => top('path', ", MAX(page) AS page, SUM(CASE WHEN kind = 'human' THEN 1 ELSE 0 END) AS human, SUM(CASE WHEN kind IN ('ai','live','agent') THEN 1 ELSE 0 END) AS ai, MAX(st) AS st", TOP),
    asked: () => top('path', '', 25, " AND kind = 'live' AND page IN ('article','markdown','edition','section') AND st < 400"),
    missing: () => top('path', ", MAX(page) AS page, SUM(CASE WHEN kind IN ('ai','live','agent') THEN 1 ELSE 0 END) AS ai, SUM(CASE WHEN kind = 'human' THEN 1 ELSE 0 END) AS human", 40, ' AND st = 404 AND trap IS NULL'),
    pages: () => top('page', ', AVG(ms) AS ms, SUM(bytes) AS bytes'),
    statuses: () => top('st'),
    countries: () => top('cc', '', 300),
    networks: () => top('asn', ', MAX(org) AS org, MAX(host) AS host, COUNT(DISTINCT cc) AS countries', TOP),
    referrers: () => top('ref', '', 60),
    addresses: () => top('ip', ', MAX(org) AS org, MAX(kind) AS kind, MAX(bot) AS bot, MAX(cc) AS cc', TOP, " AND kind NOT IN ('human','unclear')"),
    hosting: () => rows('SELECT host, COUNT(*) AS hits, COUNT(DISTINCT vid) AS visitors FROM pn_hits WHERE $W GROUP BY host', f),
  };
  const names = VIEWS[view] || Object.keys(asks);
  const values = await Promise.all(names.map((n) => asks[n]()));
  const result = { from: f.from, to: f.to, step, tz: f.tz, ...Object.fromEntries(names.map((n, i) => [n, values[i]])) };
  if (result.swarms?.length) {
    const agents = await query(`SELECT fp, ua FROM pn_prints WHERE fp IN (${result.swarms.map(() => '?').join(',')})`, result.swarms.map((r) => r.fp));
    const byPrint = new Map(agents.map((a) => [a.fp, a.ua]));
    for (const r of result.swarms) r.ua = byPrint.get(r.fp) || null;
  }
  return result;
}

// ---------------------------------------------------------------- Map

export async function sightings(f) {
  const span = f.to - f.from;
  const LIMIT = 12_000;
  let step;
  let points;
  // When the period is too rich for one answer, the replay gets coarser before any place is left out.
  for (const columns of [96, 24, 6, 1]) {
    step = columns === 1 ? 400 * DAY : stepFor(span, columns);
    points = await rows(`SELECT ${bucket(step, f.tz)} AS t, kind, cc, city, lat, lon, COUNT(*) AS n, MAX(id) AS id FROM pn_hits WHERE $W AND cc IS NOT NULL GROUP BY ${bucket(step, f.tz)}, kind, cc, city, lat, lon ORDER BY n DESC LIMIT ${LIMIT}`, f);
    if (points.length < LIMIT) break;
  }
  const names = await rows('SELECT kind, cc, city, bot, org, COUNT(*) AS n, COUNT(DISTINCT vid) AS visitors FROM pn_hits WHERE $W AND cc IS NOT NULL GROUP BY kind, cc, city, bot, org ORDER BY n DESC LIMIT 4000', f);
  const [all] = await rows('SELECT COUNT(*) AS n, SUM(CASE WHEN cc IS NULL THEN 1 ELSE 0 END) AS lost FROM pn_hits WHERE $W', f);
  const unplaced = all.lost || 0;
  // New requests may arrive between two questions; only a full answer can have left something out.
  const cut = points.length < LIMIT ? 0 : Math.max(0, all.n - unplaced - points.reduce((a, p) => a + p.n, 0));
  return { from: f.from, to: f.to, step, points, names, unplaced, cut };
}

// ---------------------------------------------------------------- Lists

const FIELDS = 'id, ts, vid, fp, kind, bot, op, cat, vfy, score, why, meth, path, qs, page, st, ms, bytes, ip, asn, org, host, cc, city, lat, lon, ref, trap, chan, depth, src, caps, dwell, scroll, note';
/** Prepare a row for the page: parse notes, and leave out what would let one person be followed. */
const present = (r) => {
  let note = null;
  try {
    note = r.note ? JSON.parse(r.note) : null;
  } catch {}
  return { ...r, note, vid: r.kind === 'human' ? null : r.vid };
};

/** Newest first. `after`: only newer ids (live view); `before`: only older ids (paging). */
export async function hits(f, { after = 0, before = 0, limit = 100 } = {}) {
  const w = where(f);
  const bound = after ? ' AND id > ?' : before ? ' AND id < ?' : '';
  const list = await query(`SELECT ${FIELDS} FROM pn_hits WHERE ${w.sql}${bound} ORDER BY id DESC LIMIT ${Math.max(1, Math.min(5000, Math.floor(limit)))}`, bound ? [...w.params, after || before] : w.params);
  return list.map(present);
}

export async function visitorList(f, { sort = 'last', limit = 100 } = {}) {
  const order = { last: 'last', hits: 'hits', score: 'score', depth: 'depth', bytes: 'bytes' }[sort] || 'last';
  const [{ total }] = await rows("SELECT COUNT(DISTINCT vid) AS total FROM pn_hits WHERE $W AND kind <> 'human'", f);
  const list = await rows(`SELECT vid, MAX(kind) AS kind, MAX(bot) AS bot, MAX(op) AS op, MAX(vfy) AS vfy, MAX(score) AS score, MAX(why) AS why, MAX(ip) AS ip, MAX(asn) AS asn, MAX(org) AS org, MAX(cc) AS cc, MAX(city) AS city,
      COUNT(*) AS hits, COUNT(DISTINCT path) AS paths, MIN(ts) AS first, MAX(ts) AS last, SUM(bytes) AS bytes, MAX(COALESCE(depth, 0)) AS depth, COUNT(DISTINCT trap) AS traps,
      MAX(caps & 1) + MAX(caps & 2) + MAX(caps & 4) + MAX(caps & 8) + MAX(caps & 16) AS caps
      FROM pn_hits WHERE $W AND kind <> 'human' GROUP BY vid ORDER BY ${order} DESC LIMIT ${Math.max(1, Math.min(500, Math.floor(limit)))}`, f);
  return { total, list };
}

const parsed = (json) => {
  try {
    return json ? JSON.parse(json) : null;
  } catch {
    return null;
  }
};

/** Everything about one machine: its requests, what it sends, who shares its address, network or headers. */
export async function dossier(vid) {
  const list = (await query(`SELECT ${FIELDS} FROM pn_hits WHERE vid = ? AND kind <> 'human' ORDER BY id DESC LIMIT 1000`, [vid])).map(present);
  if (!list.length) return null;
  const v = list[0];
  const day = NOW() - 30 * DAY;
  const [print] = v.fp ? await query('SELECT ua, headers FROM pn_prints WHERE fp = ?', [v.fp]) : [];
  const same = (column, value) => (value ? query(`SELECT vid, MAX(kind) AS kind, MAX(bot) AS bot, MAX(cc) AS cc, COUNT(*) AS hits, MAX(ts) AS last FROM pn_hits WHERE ${column} = ? AND vid <> ? AND ts > ? AND kind <> 'human' GROUP BY vid ORDER BY last DESC LIMIT 20`, [value, vid, day]) : []);
  const [swarm] = v.fp ? await query('SELECT COUNT(DISTINCT vid) AS visitors, COUNT(DISTINCT ip) AS addresses, COUNT(DISTINCT cc) AS countries, MIN(ts) AS first FROM pn_hits WHERE fp = ?', [v.fp]) : [];
  const ids = list.map((h) => h.id);
  const planted = ids.length ? await query(`SELECT id, ts, vid, kind, bot, trap, chan, src FROM pn_hits WHERE src IN (${ids.slice(0, 500).map(() => '?').join(',')}) AND vid <> ? AND kind <> 'human' ORDER BY id LIMIT 50`, [...ids.slice(0, 500), vid]) : [];
  const sources = [...new Set(list.map((h) => h.src).filter(Boolean))].slice(0, 100);
  const received = sources.length ? await query(`SELECT id, ts, vid, kind, bot, path FROM pn_hits WHERE id IN (${sources.map(() => '?').join(',')}) AND vid <> ?`, [...sources, vid]) : [];
  return {
    vid, latest: v, hits: list, ua: print?.ua ?? null, headers: parsed(print?.headers), swarm: swarm || null,
    address: await same('ip', v.ip), planted, received: received.filter((r) => r.kind !== 'human'),
  };
}

// ---------------------------------------------------------------- Honeypot

/** Programs that spoke MCP. Only some calls carry the name; the others belong to it all the same. */
function mcpClients(calls) {
  const visits = new Map();
  for (const c of calls) {
    const note = parsed(c.note) || {};
    const v = visits.get(c.vid) || { vid: c.kind === 'human' ? null : c.vid, kind: c.kind, name: null, version: null, protocol: null, calls: 0, tools: [], last: 0 };
    v.name ||= note.client || null;
    v.version ||= note.version || null;
    v.protocol ||= note.protocol || null;
    v.calls += c.calls;
    v.last = Math.max(v.last, c.last);
    if (note.tool && !v.tools.includes(note.tool)) v.tools.push(note.tool);
    visits.set(c.vid, v);
  }
  const clients = new Map();
  for (const v of visits.values()) {
    const key = `${v.name} ${v.version}`;
    const x = clients.get(key);
    if (!x) clients.set(key, { ...v, visitors: 1 });
    else Object.assign(x, { visitors: x.visitors + 1, calls: x.calls + v.calls, tools: [...new Set([...x.tools, ...v.tools])], ...(v.last > x.last ? { last: v.last, vid: v.vid, kind: v.kind } : {}) });
  }
  return [...clients.values()].sort((a, b) => b.calls - a.calls).slice(0, 60);
}

export async function honeypot(f) {
  const traps = await rows('SELECT trap, chan, kind, COUNT(*) AS hits, COUNT(DISTINCT vid) AS visitors, MAX(ts) AS last FROM pn_hits WHERE $W AND trap IS NOT NULL GROUP BY trap, chan, kind', f);
  // Whoever follows several offers of the same kind is still one visitor.
  const takers = await rows("SELECT chan, COUNT(*) AS hits, COUNT(DISTINCT vid) AS visitors, MAX(ts) AS last FROM pn_hits WHERE $W AND trap IS NOT NULL AND trap <> 'probe' AND chan IS NOT NULL GROUP BY chan", f);
  const depths = await rows("SELECT d AS depth, kind, COUNT(*) AS visitors FROM (SELECT vid, MAX(kind) AS kind, MAX(depth) AS d FROM pn_hits WHERE $W AND trap IN ('maze','vault') GROUP BY vid) AS deepest GROUP BY d, kind", f);
  const explorers = await rows(`SELECT vid, MAX(kind) AS kind, MAX(bot) AS bot, MAX(org) AS org, MAX(cc) AS cc, MAX(chan) AS chan, COUNT(*) AS pages, MAX(depth) AS depth, MIN(ts) AS first, MAX(ts) AS last
      FROM pn_hits WHERE $W AND trap IN ('maze','vault') AND kind <> 'human' GROUP BY vid ORDER BY pages DESC LIMIT 40`, f);
  const w = where(f, { prefix: 'h.' });
  // Each table asks for itself, so that a busy guest at one never pushes the others off the page.
  const notes = async (list, limit) => (await query(`SELECT h.id, h.ts, h.vid, h.kind, h.bot, h.op, h.vfy, h.trap, h.chan, h.note, h.org, h.cc, h.src, s.ts AS given, CASE WHEN s.kind = 'human' THEN NULL ELSE s.vid END AS givenTo, s.bot AS givenBot, CASE WHEN s.kind = 'human' THEN NULL ELSE s.path END AS givenOn
      FROM pn_hits h LEFT JOIN pn_hits s ON s.id = h.src WHERE ${w.sql} AND h.trap IN (${list}) ORDER BY h.id DESC LIMIT ${limit}`, w.params)).map(present);
  const understood = await notes("'hello','riddle','sighting'", 300);
  const letters = await notes("'letters'", 100);
  const clients = mcpClients(await rows("SELECT vid, kind, note, COUNT(*) AS calls, MAX(ts) AS last FROM pn_hits WHERE $W AND trap = 'mcp' GROUP BY vid, kind, note ORDER BY last DESC LIMIT 2000", f));
  // A bait handed to one visitor and picked up by another shows how pages travel between machines. One walk is one row,
  // and the same address on the next day (when everybody gets a new id) is not somebody else.
  const trails = await query(`SELECT MIN(h.ts) AS ts, COUNT(*) AS pages, h.vid, MAX(h.kind) AS kind, MAX(h.bot) AS bot, MAX(h.org) AS org, MAX(h.cc) AS cc, MAX(h.lat) AS lat, MAX(h.lon) AS lon, MAX(h.trap) AS trap, MAX(h.chan) AS chan,
      MAX(s.lat) AS fromLat, MAX(s.lon) AS fromLon, MAX(s.ts) AS given, MAX(s.vid) AS fromVid, MAX(s.kind) AS fromKind, MAX(s.bot) AS fromBot, MAX(s.org) AS fromOrg, MAX(s.cc) AS fromCc, MAX(s.path) AS fromPath
      FROM pn_hits h JOIN pn_hits s ON s.id = h.src WHERE ${w.sql} AND h.vid <> s.vid AND (h.ip <> s.ip OR ((h.ip IS NULL OR s.ip IS NULL) AND (h.asn <> s.asn OR h.cc <> s.cc))) AND h.kind <> 'human' AND s.kind <> 'human' GROUP BY h.src, h.vid ORDER BY ts DESC LIMIT 200`, w.params);
  const probes = await rows("SELECT path, meth, note, COUNT(*) AS hits, COUNT(DISTINCT vid) AS visitors, MAX(ts) AS last FROM pn_hits WHERE $W AND trap = 'probe' GROUP BY path, meth, note ORDER BY hits DESC LIMIT 1500", f);
  const wanted = new Map();
  for (const p of probes) {
    let kinds = [];
    try {
      kinds = JSON.parse(p.note)?.kinds || [];
    } catch {}
    for (const kind of kinds) {
      const k = wanted.get(kind) || { kind, hits: 0, examples: [], last: 0 };
      k.hits += p.hits;
      k.last = Math.max(k.last, p.last);
      if (k.examples.length < 6 && !k.examples.includes(p.path)) k.examples.push(p.path);
      wanted.set(kind, k);
    }
  }
  const manners = await rows(`SELECT bot, MAX(kind) AS kind, vfy, COUNT(DISTINCT vid) AS visitors, SUM(CASE WHEN page = 'robots.txt' THEN 1 ELSE 0 END) AS robots,
      SUM(CASE WHEN trap IN ('maze','vault','letters') OR page = 'API' THEN 1 ELSE 0 END) AS closed, COUNT(*) AS hits
      FROM pn_hits WHERE $W AND bot IS NOT NULL AND kind IN ('ai','live','agent','search','other') GROUP BY bot, vfy ORDER BY closed DESC, hits DESC LIMIT 60`, f);
  return { traps, takers, depths, explorers, understood, letters, clients, trails, probes: [...wanted.values()].sort((a, b) => b.hits - a.hits), manners };
}

// ---------------------------------------------------------------- Export

export const EXPORT_COLUMNS = ['time', 'kind', 'bot', 'op', 'vfy', 'score', 'why', 'meth', 'path', 'qs', 'page', 'st', 'ms', 'bytes', 'ip', 'asn', 'org', 'cc', 'city', 'ref', 'trap', 'chan', 'depth', 'caps', 'dwell', 'scroll', 'vid'];
/** One CSV cell. A leading = + - @ would be run as a formula by spreadsheets, and visitors choose these texts. */
export function csvCell(v) {
  if (v === null || v === undefined) return '';
  let s = String(v);
  if (typeof v !== 'number' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}
