import dotenv from 'dotenv';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

dotenv.config({ path: path.join(ROOT, '.env'), quiet: true });

const int = (v, d) => (v === undefined || v === '' || isNaN(Number(v)) ? d : Number(v));

export const config = {
  paperName: process.env.PAPER_NAME || 'Paranormal Daily',
  port: int(process.env.PORT, 3000),
  // Public origin for canonical URLs, sitemaps and feeds, e.g. https://paranormaldaily.com
  siteUrl: (process.env.SITE_URL || '').replace(/\/+$/, ''),
  // Daily print time and on/off live in data/settings.json (edited from /admin); see settings.js.
  timezone: process.env.TZ_NAME || Intl.DateTimeFormat().resolvedOptions().timeZone,
  // Password for the hidden /admin page. Admin is disabled when unset.
  adminPassword: process.env.ADMIN_PASSWORD || '',
  // Only consider posts newer than this many hours.
  lookbackHours: int(process.env.LOOKBACK_HOURS, 36),
  // Full articles per edition (the rest of the good candidates become one-line briefs).
  maxArticles: int(process.env.MAX_ARTICLES, 18),
  maxBriefs: int(process.env.MAX_BRIEFS, 12),
  model: process.env.CLAUDE_MODEL || 'claude-sonnet-5-5',
  editorEffort: process.env.EDITOR_EFFORT || 'medium',
  writerEffort: process.env.WRITER_EFFORT || 'low',
  writerConcurrency: int(process.env.WRITER_CONCURRENCY, 4),
  // AI_MODE=off forces the no-AI "raw wire copy" mode.
  aiEnabled: (process.env.AI_MODE || 'on').toLowerCase() !== 'off',
  userAgent:
    process.env.USER_AGENT ||
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36',
  // MySQL/MariaDB (e.g. a Hostinger database). When DB_HOST is unset, everything is stored in data/ instead.
  db: process.env.DB_HOST
    ? {
        host: process.env.DB_HOST,
        port: int(process.env.DB_PORT, 3306),
        user: process.env.DB_USER,
        password: process.env.DB_PASSWORD,
        database: process.env.DB_NAME,
      }
    : null,
  // Traffic log and honeypot behind /paraworld.
  traffic: {
    enabled: (process.env.TRAFFIC || 'on').toLowerCase() !== 'off',
    // Machines are kept longer than people. After these many days rows are deleted.
    botDays: int(process.env.TRAFFIC_BOT_DAYS, 180),
    humanDays: int(process.env.TRAFFIC_HUMAN_DAYS, 30),
    ipDays: int(process.env.TRAFFIC_IP_DAYS, 30), // then even a machine's address is erased; network and place stay
    maxRows: int(process.env.TRAFFIC_MAX_ROWS, 1_500_000),
    maxMb: int(process.env.TRAFFIC_MAX_MB, 900), // Hostinger blocks writes to a database that outgrows its plan
    // Optional: a database of its own, so the log can never get in the newspaper's way.
    db: process.env.DB_HOST
      ? {
          host: process.env.DB_HOST,
          port: int(process.env.DB_PORT, 3306),
          user: process.env.TRAFFIC_DB_USER || process.env.DB_USER,
          password: process.env.TRAFFIC_DB_PASSWORD || process.env.DB_PASSWORD,
          database: process.env.TRAFFIC_DB_NAME || process.env.DB_NAME,
        }
      : null,
    // Read the visitor's address from the proxy headers. Off only when nothing sits in front of the app.
    behindProxy: process.env.BEHIND_PROXY ? process.env.BEHIND_PROXY === 'true' : Boolean(process.env.DB_HOST),
  },
  dataDir: path.resolve(ROOT, process.env.DATA_DIR || 'data'),
  editionsDir: path.resolve(ROOT, process.env.DATA_DIR || 'data', 'editions'),
};

/** Short fingerprint of the API key in use, to notice when it has been replaced. Not reversible. */
export function apiKeyId() {
  const key = process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN;
  return key ? createHash('sha256').update(key).digest('hex').slice(0, 10) : null;
}

export function loadSources({ includeDisabled = false } = {}) {
  const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'sources.json'), 'utf8'));
  return { sections: raw.sections, sources: includeDisabled ? raw.sources : raw.sources.filter((s) => s.enabled !== false) };
}
