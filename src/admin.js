import express from 'express';
import path from 'node:path';
import { config, ROOT, loadSources } from './config.js';
import { runEdition, isRunning } from './pipeline.js';
import { describe, listEditions, loadStatus } from './store.js';
import { getSettings, updateSettings, SettingsError } from './settings.js';
import { login, logout, requireAdmin } from './session.js';
import { recentLog, log } from './util.js';

/**
 * The hidden admin page at /admin. Nothing on the public site links here.
 * scheduler: { nextRun(): Date|null, apply(): void } so settings changes take effect immediately.
 */
export function createAdminRouter(scheduler) {
  const router = express.Router();

  router.use((req, res, next) => {
    res.set('X-Robots-Tag', 'noindex, nofollow');
    res.set('Cache-Control', 'no-store');
    next();
  });
  router.use(express.json({ limit: '10kb' }));
  router.use(express.static(path.join(ROOT, 'admin')));

  router.post('/login', login);
  router.post('/logout', logout);

  router.get('/api/status', requireAdmin, async (req, res) => {
    const [editions, status, settings] = await Promise.all([listEditions(), loadStatus(), getSettings()]);
    res.json({
      ...status,
      running: isRunning(),
      settings,
      storage: describe(),
      nextRun: scheduler.nextRun(),
      timezone: config.timezone,
      model: config.model,
      aiEnabled: config.aiEnabled,
      hasApiKey: Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN),
      sources: loadSources().sources.length,
      editions: editions.slice(0, 30),
      log: recentLog(),
    });
  });

  router.post('/api/run', requireAdmin, (req, res) => {
    if (isRunning()) return res.status(409).json({ error: 'The presses are already running.' });
    log('Admin: print run requested.');
    runEdition({ force: true }).catch(() => {});
    res.status(202).json({ started: true });
  });

  router.put('/api/settings', requireAdmin, async (req, res) => {
    let settings;
    try {
      settings = await updateSettings(req.body || {});
    } catch (err) {
      if (err instanceof SettingsError) return res.status(400).json({ error: err.message });
      throw err;
    }
    await scheduler.apply();
    log(`Admin: auto-print ${settings.autoGenerate ? `ON at ${settings.printTime}` : 'OFF'}.`);
    res.json({ settings, nextRun: scheduler.nextRun() });
  });

  return router;
}
