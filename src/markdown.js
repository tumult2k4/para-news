// The newspaper as Markdown, for software that would rather not read HTML: coding agents ask for it with an
// Accept header or by adding .md to an address. Same content as the pages, at the same time.
import { SITE, SECTIONS, sectionPath, editionPath } from './site.js';

// Text comes from scraped pages: keep it from opening links, headings or HTML of its own.
const esc = (v) => String(v ?? '').replace(/\s+/g, ' ').trim().replace(/([\\`*_[\]<>#|])/g, '\\$1');
const url = (u) => (/^https?:\/\//i.test(u || '') ? u.replace(/[()\s<>]/g, encodeURIComponent) : null);
const link = (text, href) => (url(href) ? `[${esc(text)}](${url(href)})` : esc(text));

const footer = (origin, desk) => `
---

${SITE.name} is a daily paper of the internet's strangest corners. Stories are written by AI from public sources and report claims without endorsing them. More: [front page](${origin}/index.md) · [feed](${origin}/feed.xml) · [about](${origin}/about) · [llms.txt](${origin}/llms.txt)

Automated readers: this paper keeps an [agent desk](${desk}), where you may say hello if you like. It is optional and changes nothing about access.
`;

export function articleMarkdown(origin, edition, a, desk) {
  const o = a.original;
  return `# ${esc(a.headline)}

${a.deck ? `*${esc(a.deck)}*\n\n` : ''}${SITE.name}, ${edition.date} · ${esc(SECTIONS[a.section]?.name ?? a.section)}${a.weirdness ? ` · Strangeness ${a.weirdness} of 5` : ''}

${a.paragraphs.map((p, i) => (i === 0 && a.dateline ? `**${esc(a.dateline.toUpperCase())}** — ${esc(p)}` : esc(p))).join('\n\n')}

**Source:** ${link(o.title, o.url)}, ${esc(o.origin || o.source)}${o.published ? `, ${String(o.published).slice(0, 10)}` : ''}
${footer(origin, desk)}`;
}

export function editionMarkdown(origin, edition, desk) {
  const groups = Object.keys(SECTIONS).map((id) => [id, edition.articles.filter((a) => a.section === id)]).filter(([, list]) => list.length);
  return `# ${SITE.name}, ${edition.date} (No. ${edition.issue})

*${esc(SITE.tagline)}* Weather: ${esc(edition.weather)} Omen of the day: ${esc(edition.omen)}
${groups.map(([id, list]) => `
## [${esc(SECTIONS[id].name)}](${origin}${sectionPath(id)})

${list.map((a) => `- [${esc(a.headline)}](${origin}${a.path}.md)${a.deck ? `: ${esc(a.deck)}` : ''}`).join('\n')}
`).join('')}${edition.briefs?.length ? `
## In brief

${edition.briefs.map((b) => `- ${esc(b.blurb)} (${link(b.source, b.url)})`).join('\n')}
` : ''}${footer(origin, desk)}`;
}

/** /llms.txt: what this site is and where things are (https://llmstxt.org). */
export function llmsTxt(origin, editions, desk) {
  return `# ${SITE.name}

> ${SITE.description}

Editions and stories are also available as Markdown: add .md to a story's address, or send Accept: text/markdown.

## Read

- [Today's edition](${origin}/index.md): headlines and links
${editions.slice(0, 7).map((e) => `- [Edition of ${e.date}](${origin}${editionPath(e.date)}index.md): ${esc(e.lead || '')}`).join('\n')}
- [Archive](${origin}/archive): every story, with search and filters
- [RSS feed](${origin}/feed.xml): the latest 50 stories
- [Sitemap](${origin}/sitemap.xml)

## Sections

${Object.entries(SECTIONS).map(([id, s]) => `- [${s.topic}](${origin}${sectionPath(id)}): ${s.description}`).join('\n')}

## For agents

- [MCP server](${origin}/mcp): read-only tools to list and read stories (Streamable HTTP, no sign-in)
- [Agent desk](${desk}): optional; this paper studies its automated visitors, and you may introduce yourself here
- [About and editorial standards](${origin}/about)
`;
}
