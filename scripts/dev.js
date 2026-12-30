#!/usr/bin/env node
// Local development: files in data/ instead of the database from .env, no automatic printing, so trying
// things out can never touch the live newspaper.  npm run dev
process.env.DB_HOST = '';
process.env.CATCH_UP_ON_START = 'false';
process.env.NO_PRINTING = 'true';
process.env.SITE_URL = '';
await import('../server.js');
