// The traffic log's own small SQL layer. Production uses MariaDB (the same database as the editions),
// local development uses the SQLite that ships with Node. Queries elsewhere stick to SQL both understand,
// so what is tested locally is what runs live. Table names start with pn_ like the rest.
import fs from 'node:fs';
import path from 'node:path';
import mysql from 'mysql2/promise';
import { config } from '../config.js';
import { log } from '../util.js';

const BIG = config.traffic.db ? 'BIGINT' : 'INTEGER';
const TAIL = config.traffic.db ? ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin' : '';

export const COLUMNS = [
  ['id', `${BIG} NOT NULL PRIMARY KEY`], // milliseconds * 1000 + n: sorts by time, and is the token in honeypot links
  ['ts', `${BIG} NOT NULL`],
  ['vid', 'CHAR(12) NOT NULL'], // visitor of the day: keyed hash of address + browser, different every day
  ['fp', 'CHAR(12) NULL'], // which set of request headers (pn_prints)
  ['kind', 'VARCHAR(12) NOT NULL'], // species, see species.js
  ['bot', 'VARCHAR(60) NULL'],
  ['op', 'VARCHAR(60) NULL'], // who runs it
  ['cat', 'VARCHAR(20) NULL'],
  ['vfy', 'VARCHAR(12) NULL'], // verified | fake | unproven | signed
  ['score', 'SMALLINT NOT NULL'], // how machine-like, 0-100
  ['why', 'VARCHAR(400) NULL'],
  ['meth', 'VARCHAR(10) NOT NULL'],
  ['path', 'VARCHAR(500) NOT NULL'],
  ['qs', 'VARCHAR(500) NULL'],
  ['page', 'VARCHAR(20) NOT NULL'], // article, edition, section, ... trap
  ['st', 'SMALLINT NOT NULL'],
  ['ms', 'INT NOT NULL'],
  ['bytes', 'INT NOT NULL'],
  ['ip', 'VARCHAR(45) NULL'], // full for machines, shortened to the network for anyone who may be human
  ['asn', `${BIG} NULL`], // some networks have numbers above two billion
  ['org', 'VARCHAR(120) NULL'],
  ['host', 'SMALLINT NOT NULL'], // 1 = data centre
  ['cc', 'CHAR(2) NULL'],
  ['city', 'VARCHAR(80) NULL'],
  ['lat', 'DOUBLE NULL'],
  ['lon', 'DOUBLE NULL'],
  ['ref', 'VARCHAR(300) NULL'],
  ['trap', 'VARCHAR(20) NULL'],
  ['chan', 'VARCHAR(12) NULL'], // which bait led here
  ['depth', 'SMALLINT NULL'],
  ['src', `${BIG} NULL`], // the request that was handed the bait
  ['caps', 'SMALLINT NOT NULL'], // 1 loads images, 2 runs scripts, 4 real input, 8 automated browser, 16 understands text
  ['dwell', 'INT NULL'],
  ['scroll', 'SMALLINT NULL'],
  ['note', 'TEXT NULL'], // JSON: what a trap recorded
];
export const NAMES = COLUMNS.map(([n]) => n);

// How many visitors sent these headers on the day "counted", and how many of them ran a script.
const COUNTS = [['counted', 'CHAR(10) NULL'], ['visitors', 'INT NULL'], ['alive', 'INT NULL']];

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS pn_hits (${COLUMNS.map((c) => c.join(' ')).join(', ')}${config.traffic.db ? ', KEY k_ts (ts), KEY k_vid (vid, ts), KEY k_kind (kind, ts), KEY k_trap (trap, ts), KEY k_bot (bot, ts), KEY k_src (src), KEY k_fp (fp), KEY k_ip (ip, ts)' : ''})${TAIL}`,
  `CREATE TABLE IF NOT EXISTS pn_prints (fp CHAR(12) NOT NULL PRIMARY KEY, ua VARCHAR(600) NULL, headers TEXT NOT NULL, seen ${BIG} NOT NULL, ${COUNTS.map((c) => c.join(' ')).join(', ')})${TAIL}`,
  ...(config.traffic.db ? [] : ['ts', 'vid', 'kind', 'trap', 'bot', 'src', 'fp', 'ip'].map((c) => `CREATE INDEX IF NOT EXISTS k_${c} ON pn_hits (${c}${c === 'ts' ? '' : ', ts'})`)),
];

let pool = null;
let sqlite = null;
let ready = null;

function connect() {
  if (config.traffic.db) {
    // Separate from the editions' pool, so a heavy analysis can never hold up the newspaper.
    pool ||= mysql.createPool({ ...config.traffic.db, charset: 'utf8mb4', connectionLimit: 3, connectTimeout: 15000, enableKeepAlive: true, decimalNumbers: true });
    return;
  }
  if (sqlite) return;
  const builtin = process.getBuiltinModule?.('node:sqlite');
  if (!builtin) throw new Error('Set DB_HOST, or use a Node version with node:sqlite');
  fs.mkdirSync(config.dataDir, { recursive: true });
  sqlite = new builtin.DatabaseSync(path.join(config.dataDir, 'traffic.db'));
  sqlite.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL');
}

async function run(sql, params) {
  if (pool) return (await pool.query(sql, params))[0];
  const values = params.map((v) => (v === undefined ? null : typeof v === 'boolean' ? Number(v) : v));
  const statement = sqlite.prepare(sql);
  return /^\s*(select|with|pragma)/i.test(sql) ? statement.all(...values) : statement.run(...values);
}

export function initTraffic() {
  ready ||= (async () => {
    connect();
    for (const sql of SCHEMA) await run(sql, []);
    // Columns added after the table was first created.
    for (const [table, columns] of [['pn_hits', COLUMNS], ['pn_prints', COUNTS]]) {
      const have = new Set((await run(config.traffic.db ? `SHOW COLUMNS FROM ${table}` : `PRAGMA table_info(${table})`, [])).map((c) => c.Field || c.name));
      for (const [name, type] of columns) if (!have.has(name)) await run(`ALTER TABLE ${table} ADD COLUMN ${name} ${type.replace('NOT NULL', 'NOT NULL DEFAULT 0')}`, []);
    }
  })().catch((err) => {
    ready = null;
    throw err;
  });
  return ready;
}

export async function query(sql, params = []) {
  await initTraffic();
  return run(sql, params);
}

const IGNORE = config.traffic.db ? 'INSERT IGNORE' : 'INSERT OR IGNORE';

/** Insert many rows at once; rows whose primary key exists are left alone. */
export async function insertRows(table, names, rows) {
  const CHUNK = config.traffic.db ? 200 : 25; // SQLite limits the number of parameters
  for (let i = 0; i < rows.length; i += CHUNK) {
    const part = rows.slice(i, i + CHUNK);
    const one = `(${names.map(() => '?').join(',')})`;
    await query(`${IGNORE} INTO ${table} (${names.join(',')}) VALUES ${part.map(() => one).join(',')}`, part.flatMap((r) => names.map((n) => r[n] ?? null)));
  }
}

/** Row count and size: `used` is what the rows need, `bytes` is what the host counts, free space included. */
export async function storageInfo({ recount = false } = {}) {
  const [n] = await query('SELECT COUNT(*) AS n, MIN(ts) AS first, MAX(ts) AS last FROM pn_hits');
  let bytes = null;
  let used = null;
  try {
    if (config.traffic.db) {
      if (recount) await query('ANALYZE TABLE pn_hits, pn_prints');
      const [size] = await query("SELECT SUM(data_length + index_length) AS used, SUM(data_length + index_length + data_free) AS bytes FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name IN ('pn_hits', 'pn_prints')");
      ({ used, bytes } = size);
    } else {
      bytes = fs.statSync(path.join(config.dataDir, 'traffic.db')).size;
      const [page] = await query('PRAGMA page_size');
      const [free] = await query('PRAGMA freelist_count');
      used = bytes - page.page_size * free.freelist_count;
    }
  } catch (err) {
    log(`Traffic storage size unknown: ${err.message}`);
  }
  return { engine: config.traffic.db ? 'MariaDB' : 'SQLite (local)', rows: n.n, first: n.first, last: n.last, bytes, used };
}

export async function closeTraffic() {
  await pool?.end();
  sqlite?.close();
  pool = sqlite = ready = null;
}
