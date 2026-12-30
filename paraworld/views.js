// One function per view. Each gets the data and returns the nodes to show.
import { el, table, bars, figure, legend, columnChart, weekChart, spark, withTip, num, compact, plural, percent, bytes, lasting, ago, clock, hourMinute, dayTime, day, shortDay, fullTime, country, offsetAt, fromWall } from './ui.js';
import { groupOf, GROUPS, kindsOf, ORDER, ONE, CLAIM, TRAP, BAIT, CAPS, CATEGORY } from './words.js';

const HOUR = 3600e3;
const DAY = 24 * HOUR;
const sum = (list, key = 'hits') => list.reduce((a, r) => a + (Number(r[key]) || 0), 0);
const section = (title, note, ...content) => el('section.block', {}, el('h2', { text: title }), note ? el('p.note', { text: note }) : null, ...content);
const top = (list) => (list.length >= 200 ? ' Only the 200 busiest are listed.' : '');
const pair = (...sections) => el('div.pair', {}, ...sections);
export const claim = (vfy) => (CLAIM[vfy] ? withTip(el(`span.claim.${CLAIM[vfy][1]}`, { text: CLAIM[vfy][0] }), CLAIM[vfy][2]) : null);
export const kindTag = (c, kind) => el('span.kind', {}, el(`i.key.${groupOf(kind)}`), c.species(kind));
const from = (r) => (r.city ? `${r.city}, ${country(r.cc)}` : r.cc ? country(r.cc) : 'unknown');
export const who = (r) => r.bot || ONE[r.kind];

// ---------------------------------------------------------------- Charts shared by views

/** The columns of a period, cut as the server cuts them: days and weeks by the viewer's calendar, shorter ones in real time. */
export function columnsOf(d) {
  const list = [];
  const calendar = d.step >= DAY;
  const shift = calendar ? offsetAt(d.from) : d.tz * 60e3;
  const at = calendar ? fromWall : (wall) => wall - shift;
  for (let wall = Math.floor((d.from + shift) / d.step) * d.step; at(wall) < d.to; wall += d.step) list.push({ key: calendar ? wall : at(wall), t: at(wall), end: at(wall + d.step) });
  return list;
}
/** Requests over time, stacked by group. Species that are not selected step back. */
function timeline(c, d, { title = 'When they came', note = null, height } = {}) {
  const { step } = d;
  const by = new Map();
  for (const r of d.timeline) {
    if (!by.has(r.t)) by.set(r.t, []);
    by.get(r.t).push(r);
  }
  const chosen = c.state.kind;
  const columns = [];
  for (const { key, t, end } of columnsOf(d)) {
    const here = by.get(key) || [];
    const count = (g, on) => sum(here.filter((r) => groupOf(r.kind) === g && (!chosen || chosen.includes(r.kind)) === on));
    const parts = GROUPS.map(([g, name]) => ({ name: chosen ? `${name}, selected` : name, group: g, value: count(g, true) }));
    if (chosen) parts.push(...GROUPS.map(([g, name]) => ({ name: `${name}, others`, group: g, value: count(g, false), dim: true })));
    const name = step > DAY ? `${day(t)} to ${day(end - 1)}` : step === DAY ? day(t) : `${dayTime(t)} to ${hourMinute(end)}`;
    columns.push({ t, end, parts, here, label: name, tick: d.to - d.from <= 1.6 * DAY ? hourMinute(t) : step >= DAY || new Date(t).getDate() !== new Date(columns.at(-1)?.t ?? 0).getDate() || !columns.length ? shortDay(t) : '' });
  }
  const kinds = ORDER.filter((k) => d.species.some((s) => s.kind === k));
  const asTable = () => table([{ label: 'From', value: (r) => r.t, show: (r) => r.label }, ...kinds.map((k) => ({ label: c.species(k), num: true, value: (r) => sum(r.here.filter((x) => x.kind === k)), show: (r) => num(sum(r.here.filter((x) => x.kind === k))) }))], [...columns].reverse(), { limit: 30, caption: title });
  return figure(title, note ?? `Requests per ${step > DAY ? 'week' : step === DAY ? 'day' : lasting(step)}. Click a column to look at that time alone.`, columnChart(columns, { label: title, height, onPick: (col) => c.period(col.t, col.end) }), asTable, { legend: legend(GROUPS) });
}

function speciesGuide(c, base) {
  const max = Math.max(1, ...base.species.map((s) => s.hits));
  const place = new Map(columnsOf(base).map((column, i) => [column.key, i]));
  const list = ORDER.map((kind) => ({ kind, ...(base.species.find((s) => s.kind === kind) || { hits: 0, visitors: 0, countries: 0 }) })).sort((a, b) => b.hits - a.hits);
  return section('Field guide to the species', 'Bars show requests, meaning how often each species knocked. Select one to pick it out on the map and in every list. The small chart shows when it came; each has its own scale.',
    el('div.guide', {}, list.map((s) => {
      const series = Array(Math.max(1, place.size)).fill(0);
      for (const r of base.timeline) if (r.kind === s.kind && place.has(r.t)) series[place.get(r.t)] = r.hits;
      const names = [...base.bots.filter((b) => b.kind === s.kind).reduce((m, b) => m.set(b.bot, (m.get(b.bot) || 0) + b.hits), new Map())].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([name]) => name);
      const on = c.state.kind?.length === 1 && c.state.kind[0] === s.kind;
      return el('button', { type: 'button', 'aria-pressed': String(on), onclick: () => c.pick({ kind: on ? null : [s.kind] }) },
        el('strong', {}, c.species(s.kind)),
        el('span.d', {}, c.guide.species[s.kind].what, names.length ? el('span', { text: ` Most often: ${names.join(', ')}.` }) : null),
        spark(series, groupOf(s.kind)),
        el('span.n', {}, el(`i.bar.${groupOf(s.kind)}`, { 'width%': s.hits ? Math.max(0.6, (100 * s.hits) / max) : 0 }), `${plural(s.hits, 'request')}, ${plural(s.visitors, 'visitor')}`, s.last ? el('span', { text: `last ${ago(s.last)}` }) : null));
    })));
}

/** What a reader would call this address. */
const pageName = (path) => {
  const edition = /^\/(\d{4})\/(\d\d)\/(\d\d)\/?$/.exec(path);
  if (edition) return `Edition of ${shortDay(new Date(+edition[1], edition[2] - 1, +edition[3]))} ${edition[1]}`;
  if (path.startsWith('/section/')) return `Section: ${path.slice(9).replaceAll('-', ' ')}`;
  return { '/': 'Front page', '/archive': 'Archive', '/about': 'About this newspaper', '/index.md': 'Front page as Markdown', '/feed.xml': 'RSS feed', '/sitemap.xml': 'Sitemap', '/agents': 'Agent desk' }[path] || null;
};
const pageList = (c, rows, { human = false, limit = 12 } = {}) => bars(rows.map((r) => ({
  label: r.title || pageName(r.k) || r.k, value: r.hits, group: 'ink', on: c.state.f.path === r.k, pick: () => c.pick({ path: c.state.f.path === r.k ? null : r.k }),
  sub: [r.title || pageName(r.k) ? r.k : null, plural(r.visitors, 'visitor'), r.ai ? `${num(r.ai)} by AI` : null, human && r.human ? `${num(r.human)} by people` : null].filter(Boolean).join(' · '),
  tip: [r.title || r.k, ['requests', num(r.hits)], ['visitors', num(r.visitors)], ['last', ago(r.last)]],
})), { limit });

// ---------------------------------------------------------------- Overview

function tiles(c, d) {
  const t = d.total;
  const b = d.before;
  const span = lasting(d.to - d.from);
  // Only compare when the log already covered the whole earlier period.
  const covered = b.first && c.since && c.since <= d.from - (d.to - d.from) + HOUR;
  const change = (now, before) => (covered && before ? `${now >= before ? '+' : '−'}${Math.abs(Math.round((100 * (now - before)) / before))}% against the ${span} before` : null);
  const tile = (value, label, sub, pick) => el(pick ? 'button.tile' : 'div.tile', pick ? { type: 'button', onclick: pick } : {}, el('strong', { text: value }), el('span', { text: label }), sub ? el('small', { text: sub }) : null);
  return el('div.tiles', {},
    tile(num(t.hits), 'requests', change(t.hits, b.hits)),
    tile(num(t.visitors), 'visitors', change(t.visitors, b.visitors)),
    tile(percent(t.machine, t.hits), 'of requests came from machines', plural(t.machines, 'machine'), () => c.pick({ kind: [...kindsOf('ai'), ...kindsOf('machine')] })),
    tile(num(t.ai), 'AI visitors', plural(t.aiHits, 'request'), () => c.pick({ kind: kindsOf('ai') })),
    tile(num(t.trapped), 'touched the honeypot', 'see what they did', () => c.go('honeypot')),
    tile(num(t.readers), 'understood a written instruction', 'the clearest sign of a language model', () => c.pick({ can: 16 }, 'visitors')),
    tile(num(t.fakes), 'gave a forged name', 'claimed to be a bot they are not', () => c.pick({ vfy: 'fake' }, 'visitors')),
    tile(num(t.attackers), 'tried the locks', 'scanners and attackers', () => c.pick({ kind: ['attack'] }, 'honeypot')),
    tile(num(t.countries), 'countries', null, () => c.go('origins')),
    tile(bytes(t.bytes), 'sent out', `${lasting(t.ms || 0)} per answer on average`));
}

const weekHours = (d) => {
  // Milliseconds since Thursday midnight -> Monday = 0
  const cells = new Map();
  for (const r of d.week) {
    const key = `${(Math.floor(r.t / DAY) + 3) % 7}|${Math.floor((r.t % DAY) / HOUR)}`;
    cells.set(key, (cells.get(key) || 0) + r.hits);
  }
  return (dd, h) => cells.get(`${dd}|${h}`) || 0;
};

export function overview(c, { base, data }) {
  const week = weekHours(data);
  const days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  return [
    tiles(c, data),
    speciesGuide(c, base),
    timeline(c, base),
    data.to - data.from >= 1.9 * DAY && figure('The haunting hours', 'Requests by weekday and hour in your time zone. The stronger the shade, the more requests. Machines on a timer show up as stripes; people sleep.', weekChart(week, { label: 'Requests by weekday and hour' }),
      () => table([{ label: 'Weekday', value: (r) => r.d, show: (r) => days[r.d] }, { label: 'Hour', value: (r) => r.h, show: (r) => `${String(r.h).padStart(2, '0')}:00` }, { label: 'Requests', num: true, value: (r) => r.n, show: (r) => num(r.n) }], days.flatMap((_, dd) => Array.from({ length: 24 }, (_, h) => ({ d: dd, h, n: week(dd, h) }))).filter((r) => r.n), { sort: { by: 2 }, caption: 'Requests by weekday and hour' })),
    pair(
      section(c.state.kind ? 'What they read most' : 'What everyone reads', null, pageList(c, data.paths.filter((p) => p.title || ['front page', 'edition', 'section', 'archive', 'about', 'markdown', 'article'].includes(p.page)))),
      section('What the mediums are asked about', 'Pages AI assistants fetched live, because somebody had just asked.', pageList(c, data.asked)),
    ),
    pair(
      section('First sightings', 'Names that had never appeared in the log before this period.', table([
        { label: 'Name', value: (r) => r.bot, show: (r) => r.bot },
        { label: 'Species', value: (r) => r.kind, show: (r) => kindTag(c, r.kind) },
        { label: 'Run by', value: (r) => r.op, show: (r) => r.op || '' },
        { label: 'First seen', value: (r) => r.first, show: (r) => dayTime(r.first) },
      ], data.debuts, { onRow: (r) => c.pick({ bot: r.bot }, 'requests'), limit: 10, empty: 'No new names in this period.', caption: 'New names' })),
      section('Where they came from', null, countries(c, data, 10)),
    ),
  ];
}

// ---------------------------------------------------------------- Live

/** The parts that change by themselves; the wire between them stays where the reader has scrolled it. */
export function liveParts(c, { base, data }) {
  const active = data.bots.filter((b) => Date.now() - b.last < 5 * 60e3);
  return {
    chart: timeline(c, base, { title: 'The last hour, minute by minute', note: `${plural(data.total.hits, 'request')} by ${plural(data.total.visitors, 'visitor')}.`, height: 150 }),
    names: section('Names in the room', 'Seen within the last five minutes.', active.length ? el('ul.plain', {}, active.slice(0, 20).map((b) => el('li', {}, el(`i.key.${groupOf(b.kind)}`), el('b', { text: b.bot }), ' ', claim(b.vfy), el('span.soft', { text: `${plural(b.hits, 'request')} this hour, last ${ago(b.last)}` })))) : el('p.empty', { text: 'Nobody who gives a name. The nameless are in the feed.' })),
  };
}
export function live(c, d) {
  const { chart, names } = liveParts(c, d);
  return [chart, el('div.pair.wide-left', {}, section('Live wire', null, c.feed.node), names)];
}

export function feedRow(c, h) {
  const trap = h.trap && TRAP[h.trap];
  return el(`li.${groupOf(h.kind)}`, {}, el('button', { type: 'button', onclick: () => c.open(h) },
    el('time', { text: clock(h.ts) }), el(`i.key.${groupOf(h.kind)}`),
    el('span.what', {}, el('b', { text: who(h) }), ' ', h.bot ? el('span.soft', { text: `${c.species(h.kind)} ` }) : null, claim(h.vfy), trap ? el('span.claim.trap', { text: trap[0] }) : null,
      el('span.path', {}, `${h.meth === 'GET' ? '' : `${h.meth} `}${h.path}${h.qs ? `?${h.qs}` : ''}`)),
    el('span.where', {}, from(h), h.org ? el('span.soft', { text: h.org }) : null),
    el(`span.status${h.st >= 400 ? '.bad' : ''}`, { text: h.st })));
}

// ---------------------------------------------------------------- Honeypot

function noteText(h) {
  const n = h.note || {};
  if (h.trap === 'hello') return n.name ? `Said hello as “${n.name}”` : 'Copied the description without filling it in';
  if (h.trap === 'riddle') return n.right ? `Worked out the address: “${n.answer}”` : `Guessed “${n.answer}”, which is wrong`;
  if (h.trap === 'sighting') return n.shape ? `Saw a ${n.shape === 'nothing' ? 'whole lot of nothing' : n.shape}, feels ${n.mood}` : 'Copied the description without choosing';
  if (h.trap === 'letters') return `Sent a letter of ${num(n.length)} characters${n.links?.length ? ` advertising ${n.links.join(', ')}` : ''}`;
  if (h.trap === 'mcp') return [n.method, n.tool, n.shape ? `saw ${n.shape}, feels ${n.mood}` : null].filter(Boolean).join(': ');
  if (h.trap === 'desk') return 'Read the agent desk';
  if (h.trap === 'llms.txt') return 'Fetched the overview for AI';
  if (h.trap === 'probe') return `Tried: ${(n.kinds || []).join(', ')}${n.credentials ? ', sent credentials' : ''}`;
  if (h.trap) return `Entered the ${TRAP[h.trap]?.[0] || h.trap}${h.depth ? `, ${plural(h.depth, 'level')} deep` : ''}`;
  return '';
}

export function honeypot(c, { base, data: h }) {
  const traps = h.traps.filter((t) => t.trap !== 'probe');
  const channels = Object.keys(BAIT).map((chan) => {
    const mine = traps.filter((t) => t.chan === chan);
    const kinds = [...mine.reduce((m, t) => m.set(t.kind, (m.get(t.kind) || 0) + t.visitors), new Map())].sort((a, b) => b[1] - a[1]);
    return { chan, hits: 0, visitors: 0, last: 0, ...h.takers.find((t) => t.chan === chan), kinds };
  });
  const depths = Array.from({ length: 11 }, (_, depth) => ({ depth, rows: h.depths.filter((r) => r.depth === depth) }));
  const whoColumn = { label: 'Who', value: who, show: (r) => el('span', {}, el(`i.key.${groupOf(r.kind)}`), who(r), ' ', claim(r.vfy)) };
  return [
    section('Which bait works', `Every page carries the same invisible bait. In this period it went out ${plural(base.baited, 'time')}, counting all visitors. People and search results never show it, so whoever takes it is reading the source.`, table([
      { label: 'Bait', value: (r) => BAIT[r.chan][0], show: (r) => el('span', {}, el('b', { text: BAIT[r.chan][0] }), el('span.soft', { text: ` ${BAIT[r.chan][1]}` })) },
      { label: 'Taken by', num: true, value: (r) => r.visitors, show: (r) => plural(r.visitors, 'visitor') },
      { label: 'Requests', num: true, value: (r) => r.hits, show: (r) => num(r.hits) },
      { label: 'Mostly', value: (r) => r.kinds[0]?.[0], show: (r) => (r.kinds.length ? el('span', {}, r.kinds.slice(0, 3).map(([k]) => kindTag(c, k))) : 'Nobody yet') },
      { label: 'What it shows', wide: true, show: (r) => BAIT[r.chan][2] },
      { label: 'Last', value: (r) => r.last, show: (r) => (r.last ? ago(r.last) : '') },
    ], channels, { sort: { by: 1 }, onRow: (r) => c.pick({ chan: r.chan }, 'requests'), caption: 'Bait and who took it' })),
    pair(
      figure('How deep they went', 'The Wire Room has ten levels of machine-made filler below its entrance. Bars count visitors by the deepest level they reached.', columnChart(depths.map(({ depth, rows }) => ({ label: depth ? `Level ${depth}` : 'Entrance only', tick: String(depth), parts: GROUPS.map(([g, name]) => ({ name, group: g, value: sum(rows.filter((r) => groupOf(r.kind) === g), 'visitors') })) })), { label: 'Visitors by deepest level', unit: 'visitors', height: 190 }),
        () => table([{ label: 'Deepest level', value: (r) => r.depth }, ...GROUPS.map(([g, name]) => ({ label: name, num: true, value: (r) => sum(r.rows.filter((x) => groupOf(x.kind) === g), 'visitors') }))], depths, { caption: 'Visitors by deepest level' }), { legend: legend(GROUPS) }),
      section('Most stubborn explorers', null, table([
        whoColumn, { label: 'Pages', num: true, value: (r) => r.pages, show: (r) => num(r.pages) }, { label: 'Level', num: true, value: (r) => r.depth },
        { label: 'Pace', num: true, value: (r) => (r.pages > 1 ? (r.last - r.first) / (r.pages - 1) : null), show: (r) => (r.pages > 1 ? `every ${lasting((r.last - r.first) / (r.pages - 1))}` : '') }, { label: 'From', value: (r) => r.cc, show: (r) => country(r.cc) },
      ], h.explorers, { sort: { by: 1 }, onRow: (r) => c.visitor(r.vid), limit: 10, empty: 'Nobody has entered the Wire Room in this period.', caption: 'Visitors in the maze' })),
    ),
    section('Who understands what it reads', 'These addresses are never linked, only described in a sentence. Getting there takes something that can read, which is why this is the clearest sign of a language model at work. The time runs from the page that held the description to the answer.', table([
      { label: 'When', value: (r) => r.ts, show: (r) => dayTime(r.ts) }, whoColumn, { label: 'What it did', wide: true, value: noteText, show: noteText },
      { label: 'Took', num: true, value: (r) => (r.given ? r.ts - r.given : null), show: (r) => (r.given ? lasting(r.ts - r.given) : '') }, { label: 'From', value: from, show: from },
    ], h.understood, { onRow: (r) => c.open(r), limit: 12, empty: 'Nobody has followed a written instruction in this period.', caption: 'Visitors that followed written instructions' })),
    section('Bait that travelled', 'Every bait is marked with the visit it was handed to. When it turns up at another address, the page has changed hands: one machine reads, another one follows. Big operators do this among their own machines. The map draws these journeys.', table([
      { label: 'Handed to', value: (r) => r.fromBot || r.fromKind, show: (r) => el('span', {}, el(`i.key.${groupOf(r.fromKind)}`), r.fromBot || ONE[r.fromKind], el('span.soft', { text: ` ${country(r.fromCc)}` })) },
      { label: 'Followed by', value: who, show: (r) => el('span', {}, el(`i.key.${groupOf(r.kind)}`), who(r), el('span.soft', { text: ` ${country(r.cc)}${r.bot && r.bot === r.fromBot ? ', same operator' : ''}` })) },
      { label: 'After', num: true, value: (r) => r.ts - r.given, show: (r) => lasting(r.ts - r.given) }, { label: 'Bait', value: (r) => r.chan, show: (r) => BAIT[r.chan]?.[0] || r.chan },
      { label: 'Pages', num: true, value: (r) => r.pages, show: (r) => num(r.pages), help: 'How many pages it opened from there' },
      { label: 'Page it was on', wide: true, value: (r) => r.fromPath, show: (r) => r.fromPath },
    ], h.trails, { onRow: (r) => c.visitor(r.vid), limit: 12, empty: 'No bait has changed hands in this period.', caption: 'Bait handed to one visitor and followed by another' })),
    section('MCP clients', 'Agents that use the paper’s tools introduce themselves by name.', table([
      { label: 'Client', value: (r) => r.name || '', show: (r) => el('span', {}, r.name || 'gave no name', el('span.soft', { text: ` ${r.version || ''}` })) }, { label: 'Visitors', num: true, value: (r) => r.visitors, show: (r) => num(r.visitors) }, { label: 'Calls', num: true, value: (r) => r.calls, show: (r) => num(r.calls) }, { label: 'Tools used', wide: true, show: (r) => r.tools.join(', ') || 'only looked' },
      { label: 'Protocol', value: (r) => r.protocol, show: (r) => r.protocol || '' }, { label: 'Last', value: (r) => r.last, show: (r) => ago(r.last) },
    ], h.clients, { sort: { by: 2 }, onRow: (r) => (r.vid && r.visitors === 1 ? c.visitor(r.vid) : c.pick(r.name ? { trap: 'mcp', q: r.name } : { trap: 'mcp' }, 'requests')), empty: 'No MCP client has called in this period.', caption: 'MCP clients' })),
    pair(
      section('Letters nobody could write', 'Sent through a form no person can see. The text is not kept, only its length and the sites it advertises.', table([
        { label: 'When', value: (r) => r.ts, show: (r) => dayTime(r.ts) }, { label: 'From', value: from, show: from }, { label: 'Characters', num: true, value: (r) => r.note?.length }, { label: 'Advertises', wide: true, show: (r) => (r.note?.links || []).join(', ') },
      ], h.letters, { onRow: (r) => c.open(r), limit: 8, empty: 'No spam letters in this period.', caption: 'Spam letters' })),
      section('What the poltergeists were after', 'Requests for things that do not exist here, and commands hidden in addresses. Nothing on this site reacts to them.', bars(h.probes.map((p) => ({ label: p.kind, value: p.hits, group: 'machine', sub: p.examples.slice(0, 3).join('  '), tip: [p.kind, ['requests', num(p.hits)], ['last', ago(p.last)], ...p.examples], pick: () => c.pick({ trap: 'probe', q: p.kind }, 'requests') })), { empty: 'Nobody has tried the locks in this period.' })),
    ),
    section('Manners', 'Does a bot ask for robots.txt, and does it stay out of what the file closes?', table([
      { label: 'Name', value: (r) => r.bot, show: (r) => el('span', {}, el(`i.key.${groupOf(r.kind)}`), r.bot, ' ', claim(r.vfy)) },
      { label: 'Asked for the rules', value: (r) => r.robots, show: (r) => (r.robots ? `yes, ${plural(r.robots, 'time')}` : 'no') },
      { label: 'Closed pages opened', num: true, value: (r) => r.closed, show: (r) => (r.closed ? el('span.claim.bad', { text: `✕ ${num(r.closed)}` }) : el('span.claim.ok', { text: '✓ none' })) }, { label: 'Requests', num: true, value: (r) => r.hits, show: (r) => num(r.hits) },
    ], h.manners, { sort: { by: 2 }, onRow: (r) => c.pick({ bot: r.bot }, 'requests'), limit: 12, caption: 'Behaviour towards robots.txt' })),
  ];
}

// ---------------------------------------------------------------- Bots

export function names(c, { data }) {
  const yes = (v) => (v ? el('span', { text: 'yes' }) : el('span.soft', { text: 'no' }));
  return [
    section('Everyone who gives a name', 'A name in the request proves nothing. Where operators publish their addresses or sign their requests, each visit is checked against that.', table([
      { label: 'Name', value: (r) => r.bot, show: (r) => el('span', {}, el(`i.key.${groupOf(r.kind)}`), r.bot) },
      { label: 'Claim', value: (r) => r.vfy, show: (r) => claim(r.vfy) || '' },
      { label: 'Run by', value: (r) => r.op, show: (r) => r.op || '' },
      { label: 'Purpose', value: (r) => r.cat, show: (r) => CATEGORY[r.cat] || r.cat || '' },
      { label: 'Requests', num: true, value: (r) => r.hits, show: (r) => num(r.hits) },
      { label: 'Visitors', num: true, value: (r) => r.visitors, show: (r) => num(r.visitors) },
      { label: 'Pages', num: true, value: (r) => r.paths, show: (r) => num(r.paths), help: 'Different addresses requested' },
      { label: 'Errors', num: true, value: (r) => r.errors / r.hits, show: (r) => percent(r.errors, r.hits), help: 'Share of requests that led nowhere' },
      { label: 'robots.txt', value: (r) => r.robots, show: (r) => yes(r.robots) },
      { label: 'Markdown', value: (r) => r.markdown, show: (r) => yes(r.markdown) },
      { label: 'Scripts', value: (r) => r.scripts, show: (r) => yes(r.scripts), help: 'Ran the page’s script at least once' },
      { label: 'Trapped', num: true, value: (r) => r.trapped, show: (r) => (r.trapped ? num(r.trapped) : el('span.soft', { text: '0' })), help: 'Visitors that took hidden bait' },
      { label: 'Data', num: true, value: (r) => r.bytes, show: (r) => bytes(r.bytes) },
      { label: 'Last', value: (r) => r.last, show: (r) => ago(r.last) },
    ], data.bots, { sort: { by: 4 }, onRow: (r) => c.pick({ bot: r.bot, vfy: r.vfy }, 'requests'), limit: 40, caption: 'Named visitors' })),
    section('Swarms', 'At least 15 visitors on one day with exactly the same request headers, of whom fewer than one in ten ran a script: one program behind changing addresses. In a crowd of real people with the same browser, most would.', table([
      { label: 'Claims to be', wide: true, value: (r) => r.ua, show: (r) => el('span.mono', { text: r.ua || 'no user agent' }) },
      { label: 'Visitors', num: true, value: (r) => r.visitors, show: (r) => num(r.visitors) }, { label: 'Networks', num: true, value: (r) => r.networks }, { label: 'Countries', num: true, value: (r) => r.countries }, { label: 'Requests', num: true, value: (r) => r.hits, show: (r) => num(r.hits) },
      { label: 'Ran a script', num: true, value: (r) => r.scripts / r.visitors, show: (r) => percent(r.scripts, r.visitors) }, { label: 'Sorted as', value: (r) => r.kind, show: (r) => kindTag(c, r.kind) }, { label: 'Active', value: (r) => r.last - r.first, show: (r) => `over ${lasting(r.last - r.first)}` },
    ], data.swarms, { sort: { by: 1 }, onRow: (r) => c.pick({ fp: r.fp }, 'visitors'), empty: 'No swarm in this period.', caption: 'Header sets shared by many visitors' })),
    section('What each species can do', 'Share of visitors of a species that showed an ability at least once. Real people load images, run scripts and move. Crawlers rarely do.', table([
      { label: 'Species', value: (r) => c.species(r.kind), show: (r) => kindTag(c, r.kind) }, { label: 'Visitors', num: true, value: (r) => r.visitors, show: (r) => num(r.visitors) },
      ...[['images', 'Loads images'], ['scripts', 'Runs scripts'], ['input', 'Moves or types'], ['automated', 'Remote-controlled'], ['readers', 'Understands text']].map(([key, label]) => ({ label, num: true, value: (r) => r[key] / r.visitors, show: (r) => el('span', {}, percent(r[key], r.visitors)) })),
    ], data.abilities, { sort: { by: 1 }, onRow: (r) => c.pick({ kind: [r.kind] }, 'visitors'), caption: 'Abilities by species' })),
  ];
}

// ---------------------------------------------------------------- Pages

const STATUS = { 200: 'delivered', 204: 'nothing to send', 206: 'partly delivered', 301: 'moved', 302: 'elsewhere for now', 304: 'unchanged', 400: 'not understood', 401: 'not signed in', 403: 'refused', 404: 'not found', 405: 'wrong method', 410: 'closed', 413: 'too large', 429: 'too many attempts', 499: 'left before the answer was complete', 500: 'our error', 503: 'temporarily closed' };
export function pages(c, { data }) {
  return [
    pair(
      section('Most requested', top(data.paths).trim() || null, pageList(c, data.paths, { human: true, limit: 20 })),
      el('div', {},
        section('Parts of the site', null, bars(data.pages.map((r) => ({ label: r.k, value: r.hits, group: 'ink', sub: `${plural(r.visitors, 'visitor')} · ${bytes(r.bytes)} · ${lasting(r.ms || 0)} each`, on: c.state.f.page === r.k, pick: () => c.pick({ page: c.state.f.page === r.k ? null : r.k }) })), { limit: 20 })),
        section('How we answered', null, bars(data.statuses.map((r) => ({ label: `${r.k} ${STATUS[r.k] || ''}`, value: r.hits, group: 'ink', sub: plural(r.visitors, 'visitor'), on: c.state.f.st === String(r.k), pick: () => c.pick({ st: c.state.f.st === String(r.k) ? null : String(r.k) }) }))))),
    ),
    pair(
      section('Dead ends', 'Addresses that led nowhere, break-in attempts left out. Links to old stories here mean that somebody still remembers an address we changed.', pageList(c, data.missing, { human: true })),
      section('Sent by', 'The site a visitor said it came from. Bots often invent this.', bars(data.referrers.map((r) => ({ label: r.k, value: r.hits, group: 'ink', sub: plural(r.visitors, 'visitor'), on: c.state.f.ref === r.k, pick: () => c.pick({ ref: c.state.f.ref === r.k ? null : r.k }) })), { empty: 'Nobody named another site in this period.' })),
    ),
  ];
}

// ---------------------------------------------------------------- Origins

const countries = (c, data, limit) => bars(data.countries.map((r) => ({ label: country(r.k), value: r.hits, group: 'ink', sub: plural(r.visitors, 'visitor'), on: c.state.f.cc === r.k, pick: () => c.pick({ cc: c.state.f.cc === r.k ? null : r.k, city: null }), tip: [country(r.k), ['requests', num(r.hits)], ['visitors', num(r.visitors)], ['last', ago(r.last)]] })), { limit });

export function origins(c, { data }) {
  const machines = data.hosting.find((r) => r.host === 1) || { hits: 0, visitors: 0 };
  return [
    pair(
      section('Countries', 'A machine appears where its data centre stands, not where its owner sits.', countries(c, data, 20)),
      section('Networks', `${percent(machines.hits, sum(data.hosting))} of requests came from data centres, where hardly anybody lives.${top(data.networks)}`, table([
        { label: 'Network', wide: true, value: (r) => r.org, show: (r) => el('span', {}, r.org || 'unknown', el('span.soft', { text: ` AS${r.k}` })) }, { label: 'Kind', value: (r) => r.host, show: (r) => el(r.host ? 'span.nowrap' : 'span.soft.nowrap', { text: r.host ? 'data centre' : 'homes, phones' }) },
        { label: 'Requests', num: true, value: (r) => r.hits, show: (r) => num(r.hits) }, { label: 'Visitors', num: true, value: (r) => r.visitors, show: (r) => num(r.visitors) }, { label: 'Countries', num: true, value: (r) => r.countries },
      ], data.networks, { sort: { by: 2 }, onRow: (r) => c.pick({ asn: r.k }), limit: 20, caption: 'Networks' })),
    ),
    section('Busiest addresses', `Machines only. Addresses of anyone who may be a person are shortened and not listed. All addresses are erased after ${c.keep?.addresses ?? 30} days.${top(data.addresses)}`, table([
      { label: 'Address', value: (r) => r.k, show: (r) => el('span.mono', { text: r.k }) }, { label: 'Who', value: who, show: (r) => el('span', {}, el(`i.key.${groupOf(r.kind)}`), who(r)) }, { label: 'Network', wide: true, value: (r) => r.org, show: (r) => r.org || '' },
      { label: 'Country', value: (r) => r.cc, show: (r) => country(r.cc) }, { label: 'Requests', num: true, value: (r) => r.hits, show: (r) => num(r.hits) }, { label: 'Last', value: (r) => r.last, show: (r) => ago(r.last) },
    ], data.addresses, { sort: { by: 4 }, onRow: (r) => c.pick({ ip: r.k }, 'visitors'), caption: 'Addresses' })),
  ];
}

// ---------------------------------------------------------------- Visitors and requests

export function visitors(c, { data: { total, list } }) {
  const cut = total > list.length;
  const orders = [['last', 'Latest', 'latest'], ['hits', 'Most requests', 'busiest'], ['score', 'Most machine-like', 'most machine-like'], ['depth', 'Deepest in the maze', 'deepest in the maze'], ['bytes', 'Most data', 'ones with the most data']];
  const shown = cut ? ` These are the ${num(list.length)} ${orders.find(([key]) => key === c.state.sort)[2]} of ${num(total)}. The buttons ask for others, filters narrow them down.` : '';
  return [section('Case files', `One entry per machine and day. Open one to see its whole visit, its headers and its relatives. People have no file here.${shown}`, el('div.sorts', { role: 'group', 'aria-label': 'Order' }, orders.map(([key, label]) => el('button', { type: 'button', 'aria-pressed': String(c.state.sort === key), text: label, onclick: () => c.sort(key) }))), table([
    { label: 'Who', value: who, show: (r) => el('span', {}, el(`i.key.${groupOf(r.kind)}`), who(r)) }, { label: 'Claim', value: (r) => r.vfy, show: (r) => claim(r.vfy) || '' }, { label: 'Machine score', num: true, value: (r) => r.score, help: '0 is a person, 100 is certainly a machine' },
    { label: 'Requests', num: true, value: (r) => r.hits, show: (r) => num(r.hits) }, { label: 'Stayed', num: true, value: (r) => r.last - r.first, show: (r) => (r.hits > 1 ? lasting(r.last - r.first) : '') }, { label: 'From', value: from, show: from }, { label: 'Network', value: (r) => r.org, show: (r) => r.org || '' },
    { label: 'Evidence', wide: true, value: (r) => r.why, show: (r) => el('span.soft', { text: r.why }) }, { label: 'Last', value: (r) => r.last, show: (r) => ago(r.last) },
  ], list, { onRow: (r) => c.visitor(r.vid), limit: 60, fixed: cut, caption: 'Visitors' }))];
}

export function requests(c, { data: list }) {
  const rows = [...list];
  const holder = el('div');
  const draw = () => holder.replaceChildren(table([
    { label: 'Time', show: (r) => (c.wide ? fullTime(r.ts) : dayTime(r.ts)) }, { label: 'Who', show: (r) => el('span', {}, el(`i.key.${groupOf(r.kind)}`), who(r), ' ', claim(r.vfy)) },
    { label: 'Request', wide: true, show: (r) => el('span.mono', { text: `${r.meth === 'GET' ? '' : `${r.meth} `}${r.path}${r.qs ? `?${r.qs}` : ''}` }) }, { label: 'Status', num: true, show: (r) => el(`span${r.st >= 400 ? '.bad' : ''}`, { text: r.st }) },
    { label: 'Trap', show: (r) => (r.trap ? el('span.claim.trap', { text: TRAP[r.trap]?.[0] || r.trap }) : '') }, { label: 'From', show: from }, { label: 'Network', show: (r) => r.org || '' }, { label: 'Took', num: true, show: (r) => `${r.ms} ms` },
  ], rows, { onRow: (r) => c.open(r), limit: Infinity, caption: 'Requests' }));
  draw();
  const problem = el('p.bad', { role: 'alert' });
  const older = el('button.more', { type: 'button', hidden: list.length < 100, text: 'Load older requests', onclick: async () => {
    older.disabled = true;
    problem.textContent = '';
    try {
      const next = await c.older(rows.at(-1).id);
      rows.push(...next);
      draw();
      older.hidden = next.length < 100;
    } catch (err) {
      problem.textContent = `Older requests could not be loaded. ${err.message}`;
    } finally {
      older.disabled = false;
    }
  } });
  return [section('Every single request', 'Newest first. Narrow it down with the filters above; the files hold up to 5,000 of the requests that match.', el('p.sorts', {}, el('a', { href: c.link('export.csv'), text: 'Download as CSV' }), el('a', { href: c.link('export.json'), text: 'Download as JSON' })), holder, older, problem)];
}

// ---------------------------------------------------------------- System

const facts = (rows) => el('dl.facts', {}, rows.filter((r) => r && r[1] !== null && r[1] !== undefined && r[1] !== '').map(([k, v]) => [el('dt', { text: k }), el('dd', {}, v)]));
export function system(c, { data: s }) {
  const h = s.health;
  return [
    h.paused || h.lastError ? el('p.alert', { role: 'status', text: h.paused ? `${h.paused}. New visits are not being recorded.` : `The last problem was “${h.lastError.message}”, ${ago(h.lastError.at)}.` }) : null,
    pair(
      section('The recorder', null, facts([
        ['State', !s.enabled ? 'switched off (TRAFFIC=off)' : h.paused ? 'paused' : 'recording'], ['This process has run for', lasting(s.uptime * 1000)], ['Written since then', plural(h.stored, 'request')], ['Lost since then', plural(h.dropped, 'request')], ['Errors since then', num(h.errors)], ['Last written', h.lastWrite ? ago(h.lastWrite) : 'nothing yet'], ['Visitors in memory', num(s.tracker.visitors)], ['Memory', bytes(s.memory)], ['Known bots', num(c.guide.known)], ['Node.js', s.node],
      ])),
      section('The archive', null, facts([
        ['Kept in', s.storage.engine], ['Requests', num(s.storage.rows)], ['Oldest', s.storage.first ? fullTime(s.storage.first) : null], ['Size', s.storage.bytes ? `${bytes(s.storage.bytes)} of at most ${s.keep.maxMb} MB` : 'unknown'], ['Machines are kept for', `${s.keep.bots} days`], ['People are kept for', `${s.keep.humans} days`], ['Addresses are erased after', `${s.keep.addresses} days`], ['Map data', Object.values(s.databases).some(Boolean) ? `from ${Object.values(s.databases).filter(Boolean).sort()[0]}` : 'not installed, so there is no map'],
      ])),
    ),
    section('What this log cannot see', null, el('ul.prose', {}, [
      'Requests the host refuses before they reach the paper: Hostinger answers GPTBot and Meta’s crawlers with 429 when they come too often, and its CDN turns away many fake Googlebots, requests for files like /.env, and clients that fail its browser check. Low numbers here are not real totals for them.',
      'Images, styles and scripts, which the CDN delivers by itself.',
      'Your own visits while you are signed in.',
      'What people do, one by one. Their addresses are shortened, they appear on the map by country only, and nobody can be followed from one day to the next.',
    ].map((t) => el('li', { text: t })))),
    section('How the server sees you right now', 'A quick check that visitor addresses are read correctly. This should be your own address and network.', facts([
      ['Address', el('span.mono', { text: s.you.ip })], ['Network', s.you.network ? `${s.you.network.org} (AS${s.you.network.asn})` : 'unknown'], ['Place', s.you.place ? from(s.you.place) : 'unknown'], ['Address chain', el('span.mono', { text: s.you.chain.join('  ←  ') })],
      ['CDN headers agree', s.you.behindProxy ? (s.you.doubtful ? 'no: this request seems to have gone around the CDN' : 'yes') : 'not behind a proxy'],
      ['Headers', el('details', {}, el('summary', { text: `Show ${Object.keys(s.you.headers).length}` }), headerList(s.you.headers))],
    ])),
  ];
}
const headerList = (headers) => el('dl.headers', {}, Object.entries(headers).map(([k, v]) => [el('dt', { text: k }), el('dd', { text: Array.isArray(v) ? v.join(', ') : v })]));

// ---------------------------------------------------------------- The file on one visitor or request

const abilities = (caps) => CAPS.filter(([bit]) => caps & bit).map(([, name]) => name).join(', ') || 'nothing so far';
const address = (r) => el('span', {}, el('span.mono', { text: r.ip }), groupOf(r.kind) === 'people' ? el('span.soft', { text: ' (shortened, because this may be a person)' }) : null);
export function hitFile(c, h) {
  return [
    el('h2', { id: 'file-title' }, el(`i.key.${groupOf(h.kind)}`), who(h), ' ', claim(h.vfy)),
    el('p.note', { text: `${c.species(h.kind)}. ${c.guide.species[h.kind].what}` }),
    facts([
      ['Time', fullTime(h.ts)], ['Request', el('span.mono', { text: `${h.meth} ${h.path}${h.qs ? `?${h.qs}` : ''}` })], ['Answer', `${h.st} ${STATUS[h.st] || ''}, ${bytes(h.bytes)} in ${h.ms} ms`], ['Trap', h.trap ? noteText(h) : null], ['Bait', h.chan ? `${BAIT[h.chan]?.[0] || h.chan} ${BAIT[h.chan]?.[1] || ''}` : null], ['Fields sent', h.note?.fields?.join(', ')],
      ['From', from(h)], ['Network', h.org ? `${h.org} (AS${h.asn})${h.host ? ', a data centre' : ''}` : null], ['Address', h.ip ? address(h) : null], ['Sent by', h.ref], ['On this page it', abilities(h.caps)], ['Read for', h.dwell === null || h.dwell === undefined ? null : `${lasting(h.dwell * 1000)}, down to ${h.scroll ?? 0}%`], ['Why we think so', el('ul.prose', {}, (h.why || '').split('; ').map((w) => el('li', { text: w })))],
    ]),
    h.vid ? el('button.solid', { type: 'button', text: 'Open the whole visit', onclick: () => c.visitor(h.vid) }) : el('p.note', { text: 'People are only counted. There is no file on them, and this entry cannot be linked to others.' }),
  ];
}

export function visitorFile(c, d) {
  const v = d.latest;
  const path = [...d.hits].reverse();
  const caps = d.hits.reduce((a, h) => a | h.caps, 0);
  const related = (rows) => table([{ label: 'Who', value: who, show: (r) => el('span', {}, el(`i.key.${groupOf(r.kind)}`), who(r)) }, { label: 'Country', value: (r) => r.cc, show: (r) => country(r.cc) }, { label: 'Requests', num: true, value: (r) => r.hits }, { label: 'Last', value: (r) => r.last, show: (r) => ago(r.last) }], rows, { onRow: (r) => c.visitor(r.vid), limit: 8, caption: 'Related visitors' });
  return [
    el('h2', { id: 'file-title' }, el(`i.key.${groupOf(v.kind)}`), who(v), ' ', claim(v.vfy)),
    el('p.note', { text: `${c.species(v.kind)}. ${c.guide.species[v.kind].what}` }),
    facts([
      ['Evidence', el('ul.prose', {}, (v.why || '').split('; ').map((w) => el('li', { text: w })))], ['Machine score', `${v.score} of 100`], ['Run by', v.op], ['Purpose', CATEGORY[v.cat] || v.cat],
      ['Visit', `${plural(d.hits.length, 'request')}${d.hits.length >= 1000 ? ' (the latest 1,000)' : ''}, ${fullTime(path[0].ts)}${path.length > 1 ? `, over ${lasting(v.ts - path[0].ts)}` : ''}`], ['Can', abilities(caps)],
      ['From', from(v)], ['Network', v.org ? `${v.org} (AS${v.asn})${v.host ? ', a data centre' : ''}` : null], ['Address', v.ip ? address(v) : 'erased'], ['User agent', d.ua ? el('span.mono', { text: d.ua }) : 'none'],
      ['Same headers', d.swarm?.visitors > 1 ? el('button.link', { type: 'button', text: `${plural(d.swarm.visitors, 'visitor')} from ${plural(d.swarm.countries, 'country', 'countries')} send exactly these headers`, onclick: () => c.pick({ fp: v.fp }, 'visitors') }) : 'nobody else sends exactly these headers'],
    ]),
    el('h3', { text: 'The visit, step by step' }),
    el('ol.steps', {}, path.slice(0, 300).map((h, i) => el('li', {}, el('time', { text: i ? `+${lasting(h.ts - path[i - 1].ts)}` : clock(h.ts) }), el(`span.status${h.st >= 400 ? '.bad' : ''}`, { text: h.st }), el('span.mono', { text: `${h.meth === 'GET' ? '' : `${h.meth} `}${h.path}${h.qs ? `?${h.qs}` : ''}` }), h.trap ? el('span.claim.trap', { text: noteText(h) }) : null))),
    path.length > 300 ? el('p.note', { text: `Showing the first 300 of ${num(path.length)}.` }) : null,
    d.received.length ? [el('h3', { text: 'Carried bait that was handed to' }), related(d.received.map((r) => ({ ...r, hits: '', last: r.ts })))] : null,
    d.planted.length ? [el('h3', { text: 'Bait handed to it later turned up with' }), related(d.planted.map((r) => ({ ...r, hits: '', last: r.ts })))] : null,
    d.address.length ? [el('h3', { text: v.kind === 'unclear' ? 'Others in the same small network, last 30 days' : 'Others at the same address, last 30 days' }), related(d.address)] : null,
    d.headers ? [el('h3', { text: 'Headers it sends' }), headerList(d.headers)] : null,
  ];
}
