import express from 'express';
import compression from 'compression';
import cron from 'node-cron';
import path from 'node:path';
import { config, ROOT, apiKeyId } from './config.js';
import { runEdition } from './pipeline.js';
import { describe, listEditions, loadEdition, loadStatus } from './store.js';
import { getSettings, timeToCron } from './settings.js';
import { createAdminRouter } from './admin.js';
import { createSiteRouter, notFound, context, paper } from './web.js';
import { ensureSecret } from './secret.js';
import { startTracker, track } from './traffic/tracker.js';
import { createTrapRouter, probes } from './traffic/traps.js';
import { createMcpRouter } from './traffic/mcp.js';
import { createParaworldRouter } from './traffic/paraworld.js';
import { localDate, log } from './util.js';

// ---------------------------------------------------------------- Daily scheduler

let task = null;
const scheduler = {
  nextRun: () => task?.getNextRun() ?? null,
  /** (Re)create the daily job from the current settings. */
  async apply() {
    if (process.env.NO_PRINTING === 'true') return log('Automatic printing is disabled for this process.');
    const { autoGenerate, printTime } = await getSettings();
    task?.destroy();
    task = null;
    if (!autoGenerate) return log('Auto-print is OFF; editions are only printed from /admin.');
    task = cron.schedule(
      timeToCron(printTime),
      () => {
        log('Scheduled run starting.');
        runEdition().catch(() => {}); // skips if today's paper already exists (e.g. printed by the scheduled task)
      },
      { timezone: config.timezone, noOverlap: true, name: 'daily-edition' },
    );
    log(`Auto-print is ON: daily at ${printTime} (${config.timezone}); next at ${task.getNextRun()?.toLocaleString()}`);
  },
};

// ---------------------------------------------------------------- HTTP

const app = express();
app.disable('x-powered-by');
// Behind Hostinger's proxy: honor X-Forwarded-Proto so derived URLs are https (SITE_URL overrides this).
// One hop only: earlier X-Forwarded-For entries are whatever the client typed.
app.set('trust proxy', 1);
app.use(track);
app.use(compression());

// One canonical host: www.example.com -> example.com
app.use((req, res, next) => {
  const host = req.get('host') || '';
  if (!host.startsWith('www.')) return next();
  const target = config.siteUrl || `${req.protocol}://${host.slice(4)}`;
  res.redirect(301, target + req.originalUrl);
});

app.use('/admin', createAdminRouter(scheduler));
app.use('/paraworld', createParaworldRouter());
app.use(express.static(path.join(ROOT, 'public'), { index: false, maxAge: '1d' }));
app.use(createTrapRouter(context));
app.use(createMcpRouter(paper));
app.use(createSiteRouter());

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// JSON API (kept for scripts and integrations; not meant for search engines).
app.use('/api', (req, res, next) => {
  res.set('X-Robots-Tag', 'noindex');
  next();
});

app.get('/api/editions', async (req, res) => {
  res.json((await listEditions()).map(({ date, issue, articles, lead }) => ({ date, issue, articles, lead })));
});

app.get('/api/editions/:date', async (req, res) => {
  const date = req.params.date === 'latest' ? (await listEditions())[0]?.date : req.params.date;
  if (!date || !DATE_RE.test(date)) return res.status(404).json({ error: 'No editions yet.' });
  const edition = await loadEdition(date);
  if (!edition) return res.status(404).json({ error: `No edition for ${date}.` });
  res.json(edition);
});

app.use(probes());
app.use(notFound);

// Express 5 routes rejected promises here, e.g. when the database is unreachable.
app.use((err, req, res, next) => {
  log(`Request failed (${req.method} ${req.path}): ${err.message}`);
  if (res.headersSent) return next(err);
  res.status(500).set('Cache-Control', 'no-store');
  if (req.path.startsWith('/api/') || req.path.startsWith('/admin/')) {
    return res.json({ error: 'The newsroom is having trouble reaching its archive. Try again shortly.' });
  }
  res.type('html').send('<!doctype html><meta charset="utf-8"><meta name="robots" content="noindex"><title>Temporarily unavailable</title><p style="font-family:Georgia,serif;margin:3em auto;max-width:32em">The newsroom is having trouble reaching its archive. Please try again in a moment.</p>');
});

// ---------------------------------------------------------------- Startup

async function startup() {
  log(`Storage: ${describe()}`);
  await scheduler.apply();

  // Catch up if the machine was off at print time: make sure today's paper exists.
  if (!(await getSettings()).autoGenerate || process.env.CATCH_UP_ON_START === 'false') return;
  const today = await loadEdition(localDate());
  const hasKey = config.aiEnabled && Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
  if (!today) {
    log('No edition for today yet; printing one now.');
    runEdition().catch(() => {});
  } else if (!today.ai?.used && hasKey) {
    // The host restarts the app many times a day. Don't scrape and retry each time with a key Claude just rejected.
    const status = await loadStatus();
    const hours = (Date.now() - Date.parse(status.lastRunAt)) / 3600e3;
    if (status.lastRunOk === false && hours < 1 && status.lastRunKey === apiKeyId()) return log("Today's edition is raw wire copy and the last attempt failed less than an hour ago; not reprinting yet.");
    if (status.aiRejectedKey === apiKeyId() && hours < 6) {
      return log("Today's edition is raw wire copy and Claude rejected this API key recently; not reprinting.");
    }
    log("Today's edition is raw wire copy and an API key is now set; reprinting with Claude.");
    runEdition({ force: true }).catch(() => {});
  } else {
    log(`Today's edition (No. ${today.issue}) is already in the archive.`);
  }
}

export const server = app.listen(config.port, () => {
  log(`${config.paperName} is on the newsstand at http://localhost:${config.port}`);
  if (!config.adminPassword) log('Admin page disabled: set ADMIN_PASSWORD in .env to enable /admin.');
  ensureSecret().then(startTracker);
  startup().catch((err) => log(`Startup check failed (${err.message}). Is the database reachable? Auto-print is NOT scheduled.`));
});
