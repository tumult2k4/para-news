// Public, server-rendered site: pages, legacy redirects, sitemaps and feeds.
import express from 'express';
import { listEditions, loadEdition } from './store.js';
import { SECTIONS, prepareEdition, editionPath, sectionBySlug, sectionPath, siteOrigin } from './site.js';
import { frontPage, editionPage, articlePage, sectionPage, archivePage, archiveUrl, aboutPage, notFoundPage, emptyPage } from './render.js';
import { robotsTxt, sitemapXml, newsSitemapXml, rssXml } from './feeds.js';
import { articleIndex, filterArticles, facets, SORTS } from './archive.js';
import { articleMarkdown, editionMarkdown, llmsTxt } from './markdown.js';
import { wantsMarkdown } from './traffic/species.js';
import { token } from './traffic/tracker.js';
import { bait, caught, pageToken } from './traffic/traps.js';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
// Private, so Hostinger's CDN keeps no copies: a page served from its cache never reaches this app, and the
// visit would be missing from the traffic log. Every page also carries its own marks for the honeypot.
const FRESH = 'private, no-store';
const ARCHIVE_PAGE_SIZE = 25;

// The store caches raw editions, so memoizing on the object keeps slugs computed once per load.
const prepared = new WeakMap();
async function getEdition(date) {
  const raw = await loadEdition(date);
  if (!raw) return null;
  if (!prepared.has(raw)) prepared.set(raw, prepareEdition(raw));
  return prepared.get(raw);
}

export async function context(req) {
  const editions = await listEditions();
  return {
    origin: siteOrigin(req),
    editions,
    latest: editions[0] ? await getEdition(editions[0].date) : null,
    bait: bait(req.hit),
    pageToken: pageToken(req.hit),
  };
}

/** Look up a published story by its path. */
async function findStory(path) {
  const m = /^\/(\d{4})\/(\d{2})\/(\d{2})\/([a-z0-9-]+)$/.exec(path);
  const edition = m && (await getEdition(`${m[1]}-${m[2]}-${m[3]}`));
  const found = edition && (edition.articles.find((a) => a.slug === m[4]) || edition.retired.find((a) => a.slug === m[4]));
  if (!found) return null;
  // Printed again under a new headline: the current version counts.
  return { edition, article: edition.articles.find((a) => a.original.url === found.original.url) || found };
}

/** What the MCP server may see: published stories, nothing else. */
export const paper = {
  origin: siteOrigin,
  latest: async () => {
    const [first] = await listEditions();
    return first ? getEdition(first.date) : null;
  },
  find: findStory,
  search: async (filters) => filterArticles(await articleIndex(), filters),
};

function sendHtml(res, page, status = 200) {
  res.status(status).set('Cache-Control', FRESH).type('html').send(String(page));
}

function sendMarkdown(res, text, canonical) {
  // The canonical link alone: adding noindex on top would send search engines two different messages.
  res.set({ 'Cache-Control': FRESH, Link: `<${canonical}>; rel="canonical"` }).type('text/markdown').send(text);
}
const deskUrl = (req, name) => `${siteOrigin(req)}/agents/${token(req.hit, name)}`;

function sendXml(res, body, type = 'application/xml') {
  res.set('Cache-Control', FRESH).type(type).send(body);
}

/** Validate archive query parameters; anything unrecognized is simply ignored. */
function parseArchiveQuery(query) {
  const str = (v) => (typeof v === 'string' ? v.trim() : '');
  const strangeness = Number(str(query.strangeness));
  const page = Number(str(query.page));
  const sort = str(query.sort);
  const month = str(query.month);
  return {
    q: str(query.q).slice(0, 100),
    section: sectionBySlug(str(query.section)),
    strangeness: Number.isInteger(strangeness) && strangeness >= 1 && strangeness <= 5 ? strangeness : null,
    source: str(query.source).slice(0, 200) || null,
    month: /^\d{4}-\d{2}$/.test(month) ? month : null,
    sort: SORTS[sort] ? sort : 'newest',
    page: Number.isInteger(page) && page >= 1 ? page : 1,
  };
}

export function createSiteRouter() {
  const router = express.Router({ strict: true });

  // Redirects and errors too: the CDN would otherwise remember them.
  router.use((req, res, next) => {
    res.set('Cache-Control', FRESH);
    next();
  });

  router.get('/', async (req, res) => {
    // Old client-side URLs: /?date=2026-10-08
    if (DATE_RE.test(String(req.query.date || ''))) return res.redirect(301, editionPath(req.query.date));
    const ctx = await context(req);
    if (!ctx.latest) return sendHtml(res.set('Retry-After', '600'), emptyPage(ctx), 503);
    res.vary('Accept');
    if (wantsMarkdown(req.headers.accept)) return sendMarkdown(res, editionMarkdown(ctx.origin, ctx.latest, deskUrl(req, 'm')), `${ctx.origin}/`);
    sendHtml(res, frontPage(ctx, ctx.latest));
  });

  router.get('/index.html', (req, res) => res.redirect(301, '/'));

  // The same pages as Markdown: /index.md, /2026/10/12/index.md, /2026/10/12/some-headline-slug.md
  router.get('/index.md', async (req, res, next) => {
    const { origin, latest } = await context(req);
    if (!latest) return next();
    sendMarkdown(res, editionMarkdown(origin, latest, deskUrl(req, 'm')), `${origin}/`);
  });
  router.get(/^(\/(\d{4})\/(\d{2})\/(\d{2}))\/([a-z0-9-]+)\.md$/, async (req, res, next) => {
    const origin = siteOrigin(req);
    if (req.params[4] === 'index') {
      const edition = await getEdition(`${req.params[1]}-${req.params[2]}-${req.params[3]}`);
      return edition ? sendMarkdown(res, editionMarkdown(origin, edition, deskUrl(req, 'm')), origin + edition.path) : next();
    }
    const story = await findStory(`${req.params[0]}/${req.params[4]}`);
    if (!story) return next();
    if (story.article.slug !== req.params[4]) return res.redirect(301, `${story.article.path}.md`);
    sendMarkdown(res, articleMarkdown(origin, story.edition, story.article, deskUrl(req, 'm')), origin + story.article.path);
  });
  router.get(['/llms.txt', '/llms-full.txt'], async (req, res) => {
    caught(req, 'llms.txt', { bait: 'llms.txt' });
    const origin = siteOrigin(req);
    res.set('Cache-Control', FRESH).type('text/plain').send(llmsTxt(origin, await listEditions(), deskUrl(req, 't')));
  });

  // Editions: /2026/10/12/  and articles: /2026/10/12/some-headline-slug
  // Groups: year, month, day, slash after the day, article slug, trailing slash.
  router.get(/^\/(\d{4})\/(\d{2})\/(\d{2})(?:(\/)([a-z0-9-]+)?(\/)?)?$/, async (req, res, next) => {
    const [y, m, d, daySlash, slug, trailing] = [0, 1, 2, 3, 4, 5].map((i) => req.params[i]);
    const date = `${y}-${m}-${d}`;
    if (!daySlash || (!slug && trailing)) return res.redirect(301, editionPath(date)); // /2026/10/12 -> /2026/10/12/
    if (slug && trailing) return res.redirect(301, `${editionPath(date)}${slug}`); // articles have no trailing slash
    const ctx = await context(req);
    const edition = await getEdition(date);
    if (!edition) return next();
    res.vary('Accept');
    const markdown = wantsMarkdown(req.headers.accept);
    if (!slug) return markdown ? sendMarkdown(res, editionMarkdown(ctx.origin, edition, deskUrl(req, 'm')), ctx.origin + edition.path) : sendHtml(res, editionPage(ctx, edition));
    let article = edition.articles.find((a) => a.slug === slug);
    if (!article) {
      article = edition.retired.find((a) => a.slug === slug);
      if (!article) return next();
      const current = edition.articles.find((a) => a.original.url === article.original.url);
      if (current) return res.redirect(301, current.path); // same story, new headline
    }
    if (markdown) return sendMarkdown(res, articleMarkdown(ctx.origin, edition, article, deskUrl(req, 'm')), ctx.origin + article.path);
    sendHtml(res, articlePage(ctx, edition, article));
  });

  router.get('/section/:slug', async (req, res, next) => {
    const id = sectionBySlug(req.params.slug);
    if (!id) return next();
    const ctx = await context(req);
    const articles = (await articleIndex()).filter((a) => a.section === id).slice(0, 60);
    sendHtml(res, sectionPage(ctx, id, articles));
  });
  // Section ids from older links (e.g. /section/skies) -> keyword slug
  router.get('/section/:id', (req, res, next) => (SECTIONS[req.params.id] ? res.redirect(301, sectionPath(req.params.id)) : next()));

  router.get('/archive', async (req, res) => {
    const filters = parseArchiveQuery(req.query);
    const [ctx, all] = await Promise.all([context(req), articleIndex()]);
    const matches = filterArticles(all, filters);
    const pages = Math.max(1, Math.ceil(matches.length / ARCHIVE_PAGE_SIZE));
    if (filters.page > pages) return res.redirect(302, archiveUrl({ ...filters, page: pages }));
    const results = matches.slice((filters.page - 1) * ARCHIVE_PAGE_SIZE, filters.page * ARCHIVE_PAGE_SIZE);
    sendHtml(
      res,
      archivePage(ctx, { results, total: matches.length, totalAll: all.length, filters, page: filters.page, pages, facets: facets(all), sorts: SORTS }),
    );
  });
  router.get('/about', async (req, res) => sendHtml(res, aboutPage(await context(req))));

  router.get('/robots.txt', (req, res) => res.type('text/plain').send(robotsTxt(siteOrigin(req))));

  router.get('/sitemap.xml', async (req, res) => {
    sendXml(res, sitemapXml(siteOrigin(req), await listEditions(), await articleIndex()));
  });

  router.get('/news-sitemap.xml', async (req, res) => sendXml(res, newsSitemapXml(siteOrigin(req), await articleIndex())));

  router.get('/feed.xml', async (req, res) => sendXml(res, rssXml(siteOrigin(req), await articleIndex()), 'application/rss+xml'));

  return router;
}

/** Last stop for GET requests: a real 404 page (with a 404 status, so it never gets indexed). */
export async function notFound(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return res.status(404).set('Cache-Control', FRESH).end();
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'Not found.' });
  sendHtml(res, notFoundPage(await context(req)), 404);
}
