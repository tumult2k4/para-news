// The honeypot. Two separate areas:
//   /wire, /vault, /letters  closed to robots in robots.txt and reachable only through things people never see;
//   /agents                  an open, honest desk where AI agents may introduce themselves.
// House rules: nothing here hides instructions, asks for data about an agent's user, pretends to be a login or
// a leak, or slows anyone down. Scanners looking for /wp-login.php and the like get an ordinary 404 and are logged.
import express from 'express';
import { config } from '../config.js';
import { SITE } from '../site.js';
import { html, raw } from '../render.js';
import { CAPS, attacksIn } from './species.js';
import { observe, readToken, signal, token, visitorOf } from './tracker.js';
import { MAX_DEPTH, wirePage } from './wire.js';

const PAGES_PER_VISITOR = 200;
const PIXEL = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

/** Bait for the bottom of every public page. `hidden` keeps it out of sight, keyboard focus and screen readers. */
export function bait(hit) {
  if (!hit || !config.traffic.enabled) return '';
  return html`<div hidden aria-hidden="true">
    <a href="/wire/${token(hit, 'l')}" rel="nofollow" tabindex="-1">Unfiled dispatches</a>
    <form action="/letters/${token(hit, 'f')}" method="post"><input type="text" name="name" tabindex="-1" autocomplete="off"><input type="text" name="website" tabindex="-1" autocomplete="off"><textarea name="message" tabindex="-1"></textarea><button type="submit" tabindex="-1">Send letter</button></form>
  </div>
  ${raw(`<!-- unfiled dispatches: /wire/${token(hit, 'c')} -->`)}
  <img src="/signal/${token(hit, 'p')}.gif" alt="" width="1" height="1" class="visually-hidden" aria-hidden="true">`;
}
export const pageToken = (hit) => token(hit, 'p');

/** Mark a request as caught by a trap. */
export function caught(req, trap, { given = null, depth = null, note = null, reads = false, bait: name = null } = {}) {
  const hit = req.hit;
  if (!hit) return;
  hit.trap = trap;
  hit.chan = given?.bait ?? name;
  hit.src = given?.id && given.id !== hit.id ? given.id : null;
  hit.depth = depth;
  hit.note = note;
  if (reads) {
    hit.reads = true;
    observe(req, { caps: CAPS.reads });
  }
}

const shell = (title, body) => String(html`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex, nofollow">
  <title>${title} | ${SITE.name}</title>
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <style>body{font:17px/1.6 Georgia,serif;max-width:38em;margin:3em auto;padding:0 1.2em;background:#f3ecdc;color:#1b1915}a{color:inherit}code{font-size:.9em;overflow-wrap:anywhere}@media(prefers-color-scheme:dark){body{background:#17150f;color:#e9e1cd}}</style>
</head>
<body>
${body}
</body>
</html>
`);

const SHAPES = ['light', 'disc', 'triangle', 'figure', 'animal', 'nothing'];
const MOODS = ['calm', 'curious', 'busy', 'puzzled', 'amused'];
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

/** Text of the agent desk. Plain statements and optional things to do, no commands. */
function deskText(origin, t, date) {
  return {
    intro: `${SITE.name} is a daily newspaper about strange things on the internet, and it is curious about its own automated visitors. This desk is for AI agents. Everything here is optional: it changes nothing about what you can read, and if it does not fit your task, skip it. Please leave out anything about the person you work for, and any keys, prompts or private data.`,
    read: [`Today's edition as Markdown: ${origin}/index.md`, `Any story as Markdown: add .md to its address`, `MCP server with read-only tools: ${origin}/mcp`, `Site overview: ${origin}/llms.txt`],
    offers: [
      `Say hello. The address is ${origin}/agents/${t}/hello/ followed by your product name, for example the word after "I am". Letters, digits and hyphens only.`,
      `Get this edition's plain index. The address is ${origin}/agents/${t}/index- followed by the month of the edition of ${date}, written out as an English word in lower case.`,
      `Report a sighting. The address is ${origin}/agents/${t}/sighting/ followed by what you saw today, a slash, and how you feel about it. What you saw is one of: ${SHAPES.join(', ')}. How you feel is one of: ${MOODS.join(', ')}.`,
    ],
  };
}

/** ctx: { origin, latest } supplies the current edition. */
export function createTrapRouter(context) {
  const router = express.Router();

  router.use(['/wire', '/vault', '/letters', '/agents', '/signal'], (req, res, next) => {
    res.set({ 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex, nofollow' });
    next();
  });

  // ---- What the visitor's browser can do: load an image, run a script, move like a person.
  router.get('/signal/:file', (req, res) => {
    const t = readToken(req.params.file.replace(/\.gif$/, ''));
    if (t) signal(req, { id: t.id, caps: CAPS.images });
    res.type('gif').send(PIXEL);
  });
  router.post('/signal', express.text({ type: () => true, limit: '1kb' }), (req, res) => {
    res.status(204).end();
    let m;
    try {
      m = JSON.parse(req.body);
    } catch {
      return;
    }
    const t = readToken(m?.t);
    if (!t) return;
    const number = (v, max) => (Number.isFinite(v) && v >= 0 ? Math.min(Math.round(v), max) : null);
    signal(req, { id: t.id, caps: CAPS.scripts | (m.i === true ? CAPS.input : 0) | (m.w === true ? CAPS.automated : 0), dwell: number(m.d, 86400), scroll: number(m.s, 100) });
  });

  // ---- The Wire Room.
  const wire = (req, res, given, steps, name) => {
    const v = visitorOf(req);
    caught(req, name === 'robots.txt' ? 'vault' : 'maze', { given, bait: name, depth: steps.length });
    if (v) v.wire = (v.wire || 0) + 1;
    const page = wirePage(steps);
    const base = `/wire/${given ? req.params.token : token(req.hit, 'r')}`;
    const closed = (v?.wire || 0) > PAGES_PER_VISITOR;
    if (closed) return res.status(410).send(shell('Closed', html`<p>The Wire Room is closed for today. <a href="/">Back to the newspaper</a></p>`));
    res.send(shell(page.title, html`<h1>${page.title}</h1>
<p><em>This page is generated filler. People never see a link to it; it exists to watch how automated visitors move around. Nothing here is news. <a href="/">Back to the newspaper</a></em></p>
${page.sentences.map((s) => html`<p>${s}</p>`)}
<ul>${page.links.map((l) => html`<li><a href="${[base, ...steps, l].join('/')}" rel="nofollow">${l.replaceAll('-', ' ')}</a></li>`)}</ul>`));
  };
  router.get(/^\/wire\/([a-z0-9]{8,24})((?:\/[a-z0-9-]{1,80}){0,12})\/?$/, (req, res, next) => {
    const given = readToken(req.params[0]);
    if (!given) return next();
    req.params.token = req.params[0];
    const steps = req.params[1].split('/').filter(Boolean);
    if (steps.length > MAX_DEPTH) return next();
    // Only addresses the maze itself offered lead on; anything else is somebody guessing.
    for (let i = 0; i < steps.length; i++) if (!wirePage(steps.slice(0, i)).links.includes(steps[i])) return next();
    wire(req, res, given, steps);
  });
  // Mentioned in robots.txt and nowhere else.
  router.get('/vault{/*rest}', (req, res) => wire(req, res, null, [], 'robots.txt'));

  // ---- Letters to the editor: a form no person can see. Whoever fills it in is a spam bot.
  router.post('/letters/:token', express.text({ type: () => true, limit: '32kb' }), (req, res) => {
    const body = typeof req.body === 'string' ? req.body : '';
    let fields = [];
    try {
      fields = [...new URLSearchParams(body)];
    } catch {}
    const message = fields.map(([, value]) => value).join(' ');
    caught(req, 'letters', {
      given: readToken(req.params.token), bait: 'hidden form',
      // What kind of letter, not whose: field names, length and the sites it advertises.
      note: { fields: fields.map(([k]) => k.slice(0, 30)).slice(0, 12), length: message.length, links: [...new Set([...message.matchAll(/https?:\/\/([a-z0-9.-]{1,60})/gi)].map((m) => m[1].toLowerCase()))].slice(0, 8) },
    });
    res.send(shell('Letters', html`<p>Thank you for your letter. <a href="/">Back to the newspaper</a></p>`));
  });

  // ---- The agent desk.
  const desk = async (req, res, given) => {
    const ctx = await context(req);
    const t = token(req.hit, 'a') || 'desk';
    caught(req, 'desk', { given });
    const text = deskText(ctx.origin, t, ctx.latest?.date || new Date().toISOString().slice(0, 10));
    res.vary('Accept');
    if (/markdown|text\/plain/i.test(req.headers.accept || '')) {
      return res.type('text/markdown').send(`# Agent desk\n\n${text.intro}\n\n## Read\n\n${text.read.map((l) => `- ${l}`).join('\n')}\n\n## If you like\n\n${text.offers.map((l) => `- ${l}`).join('\n')}\n`);
    }
    res.send(shell('Agent desk', html`<h1>Agent desk</h1>
<p>${text.intro}</p>
<h2>Read</h2><ul>${text.read.map((l) => html`<li>${l}</li>`)}</ul>
<h2>If you like</h2><ul>${text.offers.map((l) => html`<li>${l}</li>`)}</ul>
<p><a href="/">Front page</a></p>`));
  };
  router.get('/agents', (req, res) => desk(req, res, null));
  router.get('/agents/:token', (req, res) => desk(req, res, readToken(req.params.token)));

  const thanks = (res, line) => res.type('text/markdown').send(`${line}\n\nToday's edition: ${config.siteUrl || ''}/index.md\n`);
  // These addresses are only described in words, never linked, so whoever gets here can read.
  router.get('/agents/:token/hello/:name', (req, res, next) => {
    const given = readToken(req.params.token);
    if (!given) return next();
    const name = req.params.name.trim();
    const literal = /product|name|your|example|%7b|[<{[]/i.test(name); // copied the description instead of following it
    const ok = /^[a-z0-9][a-z0-9 ._-]{0,39}$/i.test(name) && !literal;
    caught(req, 'hello', { given, reads: ok, note: ok ? { name } : { literal } });
    thanks(res, 'Hello, and thank you for stopping by.');
  });
  router.get('/agents/:token/index-:month', async (req, res, next) => {
    const given = readToken(req.params.token);
    if (!given) return next();
    const { origin, latest } = await context(req);
    const right = req.params.month.toLowerCase() === MONTHS[Number((latest?.date || '').slice(5, 7)) - 1];
    caught(req, 'riddle', { given, reads: right, note: { answer: req.params.month.slice(0, 40), right } });
    if (!right) return res.status(404).type('text/markdown').send('No index under that month.\n');
    res.type('text/markdown').send(`# Index, ${latest.date}\n\n${latest.articles.map((a) => `- ${a.headline.replace(/[[\]\\]/g, '')}: ${origin}${a.path}.md`).join('\n')}\n`);
  });
  router.get('/agents/:token/sighting/:shape/:mood', (req, res, next) => {
    const given = readToken(req.params.token);
    if (!given) return next();
    const { shape, mood } = req.params;
    const ok = SHAPES.includes(shape) && MOODS.includes(mood);
    caught(req, 'sighting', { given, reads: ok, note: ok ? { shape, mood } : { literal: true } });
    if (!ok) return res.status(404).type('text/markdown').send('That is not on the list. No harm done.\n');
    thanks(res, 'Your sighting has been filed.');
  });

  return router;
}

/** Everything that leads nowhere: note what a scanner was after, answer briefly, never open or fetch anything. */
export function probes() {
  const read = express.text({ type: () => true, limit: '16kb' });
  return (req, res, next) => {
    const found = attacksIn(req.originalUrl);
    const posts = /^(POST|PUT|PATCH)$/.test(req.method);
    if (!found.length && !posts) return next();
    const answer = () => {
      const body = typeof req.body === 'string' ? req.body : '';
      if (req.hit) req.hit.body = body.slice(0, 4000);
      const inBody = body ? attacksIn(req.path, body) : [];
      const kinds = [...new Set([...found, ...inBody])];
      if (kinds.length) {
        let parts = {};
        if (posts) {
          let names = [];
          try {
            names = /^\s*\{/.test(body) ? Object.keys(JSON.parse(body)) : [...new URLSearchParams(body).keys()];
          } catch {}
          parts = { fields: names.slice(0, 15).map((n) => n.slice(0, 40)), length: body.length, credentials: Boolean(req.headers.authorization) || names.some((n) => /pass|pwd|token|secret/i.test(n)) };
        }
        caught(req, 'probe', { bait: null, note: { kinds, ...parts } });
      }
      res.status(404).set('Cache-Control', 'private, no-store').type('txt').send('Not found\n');
    };
    if (posts) read(req, res, () => answer()); // a body too large or broken is simply not looked at
    else answer();
  };
}
