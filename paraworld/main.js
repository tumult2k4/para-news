// The page itself: sign-in, filters, loading, and which view is open. All state that matters is in the address.
import { $, el, num, plural, percent, lasting, clock, dayTime, hourMinute, fullTime, country, hideTip, hideTipIn, legend, offsetAt } from './ui.js';
import { createMap } from './map.js';
import { groupOf, GROUPS, kindsOf, ORDER, FILTER, TRAP, BAIT, CLAIM, CAPS } from './words.js';
import * as views from './views.js';

const HOUR = 3600e3;
const DAY = 24 * HOUR;
const TABS = [['overview', 'Overview'], ['live', 'Live'], ['honeypot', 'Honeypot'], ['bots', 'Bots'], ['pages', 'Pages'], ['origins', 'Origins'], ['visitors', 'Visitors'], ['requests', 'Requests'], ['system', 'System']];
const RANGES = [['today', 'Today'], ['yesterday', 'Yesterday'], ['24h', 'Last 24 hours'], ['3d', 'Last 3 days'], ['7d', 'Last 7 days'], ['30d', 'Last 30 days'], ['90d', 'Last 90 days'], ['all', 'Everything']];
const WITH_MAP = new Set(['overview', 'live', 'honeypot', 'origins']);

const state = { tab: 'overview', range: '24h', from: null, to: null, kind: null, f: {}, sort: 'last' };
let guide = null;
let system = null;
let map = null;
let mapData = null;

// ---------------------------------------------------------------- Address and state

function readAddress() {
  const [tab, search] = location.hash.replace(/^#/, '').split('?');
  const q = new URLSearchParams(search || '');
  state.tab = TABS.some(([id]) => id === tab) ? tab : 'overview';
  state.from = Number(q.get('from')) || null;
  state.to = Number(q.get('to')) || null;
  state.range = state.from && state.to ? 'custom' : RANGES.some(([id]) => id === q.get('range')) ? q.get('range') : '24h';
  state.kind = q.get('kind')?.split(',').filter((k) => ORDER.includes(k)) || null;
  if (!state.kind?.length) state.kind = null;
  state.f = Object.fromEntries(Object.keys(FILTER).filter((k) => q.get(k)).map((k) => [k, q.get(k)]));
}
function writeAddress(replace = false) {
  const q = new URLSearchParams();
  if (state.range === 'custom') {
    q.set('from', state.from);
    q.set('to', state.to);
  } else if (state.range !== '24h') q.set('range', state.range);
  if (state.kind) q.set('kind', state.kind.join(','));
  for (const [k, v] of Object.entries(state.f)) q.set(k, v);
  const text = q.toString();
  history[replace ? 'replaceState' : 'pushState'](null, '', `#${state.tab}${text ? `?${text}` : ''}`);
}

function span() {
  const now = Date.now();
  const midnight = new Date().setHours(0, 0, 0, 0);
  if (state.tab === 'live') return [now - HOUR, now];
  if (state.range === 'custom') return [state.from, Math.min(state.to, now)];
  if (state.range === 'today') return [midnight, now];
  if (state.range === 'yesterday') return [new Date(midnight - HOUR).setHours(0, 0, 0, 0), midnight];
  if (state.range === 'all') return [Math.max(system?.storage.first ? system.storage.first - 60e3 : now - 400 * DAY, now - 400 * DAY), now];
  const [, n, unit] = /(\d+)([hd])/.exec(state.range);
  return [now - n * (unit === 'h' ? HOUR : DAY), now];
}
/** Summer time begins or ends within the period: until when which offset was valid. */
function clockChanges(from, to) {
  const list = [];
  for (let a = from; a < to; a += DAY) {
    let [low, high] = [a, Math.min(a + DAY, to)];
    if (offsetAt(low) === offsetAt(high)) continue;
    while (high - low > 1) {
      const mid = Math.floor((low + high) / 2);
      if (offsetAt(mid) === offsetAt(a)) low = mid;
      else high = mid;
    }
    list.push(`${Math.round(high)}:${offsetAt(a) / 60e3}`);
  }
  return list.join(',');
}
function params({ kind = true, ...more } = {}) {
  const [from, to] = span();
  const q = new URLSearchParams({ from: Math.round(from), to: Math.round(to), tz: offsetAt(to) / 60e3, ...state.f });
  const clock = clockChanges(from, to);
  if (clock) q.set('clock', clock);
  if (kind && state.kind) q.set('kind', state.kind.join(','));
  for (const [k, v] of Object.entries(more)) q.set(k, v);
  return q;
}

/** Change filters (null removes one) and, if given, switch the view. */
function pick(change, tab = null) {
  hideTip();
  file.close();
  if ('kind' in change) state.kind = change.kind;
  for (const [k, v] of Object.entries(change)) {
    if (k === 'kind') continue;
    if (v === null || v === undefined || v === '') delete state.f[k];
    else state.f[k] = String(v);
  }
  if (tab) state.tab = tab;
  writeAddress();
  load();
}

// ---------------------------------------------------------------- Server

class SignedOut extends Error {}
async function api(path) {
  const res = await fetch(`api/${path}`);
  if (res.status === 401) throw new SignedOut();
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || `The server answered ${res.status}.`);
  return res.json();
}

function showGate() {
  clearInterval(timers.live);
  file.close();
  $('#desk').hidden = $('#signout').hidden = true;
  $('#gate').hidden = false;
  $('#password').focus();
}
$('#login').addEventListener('submit', async (e) => {
  e.preventDefault();
  const error = $('#login-error');
  error.textContent = '';
  const res = await fetch('login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: $('#password').value }) }).catch(() => null);
  if (!res?.ok) {
    error.textContent = (await res?.json().catch(() => null))?.error || 'The server did not answer. Please try again.';
    return;
  }
  $('#password').value = '';
  start();
});
$('#signout').addEventListener('click', async () => {
  await fetch('logout', { method: 'POST' });
  showGate();
});
$('#theme').addEventListener('click', () => {
  const root = document.documentElement;
  const dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  root.dataset.theme = dark ? 'light' : 'dark';
  try {
    localStorage.setItem('paranews-theme', root.dataset.theme);
  } catch {}
});

// ---------------------------------------------------------------- What views may use

const species = (kind) => guide.species[kind]?.name || kind;
const c = {
  state, species, pick,
  get guide() { return guide; },
  get since() { return system?.storage.first; },
  get keep() { return system?.keep; },
  go: (tab) => pick({}, tab),
  period(from, to) {
    if (state.tab === 'live') return;
    Object.assign(state, { range: 'custom', from, to: Math.min(to, Date.now()) });
    writeAddress();
    load();
  },
  sort(key) {
    state.sort = key;
    load();
  },
  open: (h) => show(views.hitFile(c, h)),
  async visitor(vid) {
    show([el('h2', { id: 'file-title', text: 'Opening the file…' })]);
    const mine = ++opened;
    const wanted = () => file.open && mine === opened; // closed or replaced while the answer was on its way
    try {
      const d = await api(`visitor/${encodeURIComponent(vid)}`);
      if (wanted()) show(views.visitorFile(c, d));
    } catch (err) {
      if (err instanceof SignedOut) return showGate();
      if (wanted()) show([el('h2', { id: 'file-title', text: 'No file' }), el('p', { text: err.message })]);
    }
  },
  async older(before) {
    try {
      return await api(`hits?${params({ before, limit: 100 })}`);
    } catch (err) {
      if (err instanceof SignedOut) showGate();
      throw err;
    }
  },
  link: (name) => `api/${name}?${params()}`,
  feed: null,
};

// ---------------------------------------------------------------- The file (dialog)

const file = $('#file');
let opened = 0;
function show(content) {
  opened++;
  hideTip();
  if (file.contains($('#tip'))) document.body.append($('#tip')); // or it would be thrown away with the old content
  file.replaceChildren(el('button.close', { type: 'button', 'aria-label': 'Close', text: '✕', onclick: () => file.close() }), el('div.file-body', {}, content));
  if (!file.open) file.showModal();
  file.scrollTop = 0;
}
file.addEventListener('click', (e) => e.target === file && file.close());
file.addEventListener('close', () => {
  hideTip();
  document.body.append($('#tip'));
});

// ---------------------------------------------------------------- Filters

const same = (a, b) => a?.length === b?.length && a.every((k) => b.includes(k));
const KINDS = () => [
  ['', 'All visitors', null], ['ai', 'All AI', kindsOf('ai')], ['machine', 'Other machines', kindsOf('machine')], ['nonhuman', 'Everything non-human', [...kindsOf('ai'), ...kindsOf('machine')]], ['people', 'Possibly human', kindsOf('people')],
  ...ORDER.map((k) => [k, species(k), [k]]),
];
const dateValue = (ts) => {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const option = (value, text) => el('option', { value, text });
/** A day field reports every digit; it only counts once the reader leaves it, presses Enter or picks from the calendar. */
function dayField(end) {
  let typing = false;
  const apply = () => {
    typing = false;
    const t = new Date(`${field.value}T00:00:00`).getTime();
    if (!t || new Date(t).getFullYear() < 2000 || field.value === field.shown) return;
    const next = new Date(t);
    next.setDate(next.getDate() + 1);
    if (end === 'from') Object.assign(state, { from: t, to: Math.max(state.to, next.getTime()) });
    else Object.assign(state, { to: next.getTime(), from: Math.min(state.from, t) });
    writeAddress();
    load();
  };
  const field = el('input', {
    type: 'date', 'aria-label': end === 'from' ? 'First day' : 'Last day', onblur: apply, onchange: () => typing || apply(),
    onkeydown: (e) => {
      if (e.key === 'Enter') apply();
      else if (e.key !== 'Tab') typing = true;
    },
  });
  return field;
}

// Built once and only updated afterwards, so nobody loses the control they are using.
let bar = null;
function buildFilters() {
  bar = {
    tabs: TABS.map(([id, label]) => el('button', { type: 'button', text: label, onclick: () => c.go(id) })),
    live: el('span.live-now', { role: 'status' }, el('i.beat'), el('span', { text: 'Last hour, live' })),
    range: el('select', { 'aria-label': 'Period', onchange: (e) => {
      const [from, to] = span();
      Object.assign(state, e.target.value === 'custom' ? { range: 'custom', from, to } : { range: e.target.value, from: null, to: null });
      writeAddress();
      load();
    } }, ...[...RANGES, ['custom', '']].map((r) => option(...r))),
    from: dayField('from'), to: dayField('to'),
    kind: el('select', { 'aria-label': 'Species', onchange: (e) => pick({ kind: KINDS().find(([id]) => id === e.target.value)?.[2] ?? null }) }, ...KINDS().map(([id, label]) => option(id, label))),
    mix: option('mix', ''),
    search: el('input', { type: 'search', placeholder: 'Search page, name, network, town…', 'aria-label': 'Search', onchange: (e) => pick({ q: e.target.value.trim() || null }) }),
  };
  $('#tabs').replaceChildren(...bar.tabs);
  $('#filters').replaceChildren(bar.live, bar.range, bar.from, bar.to, bar.kind, bar.search);
}
const dropped = (change) => {
  pick(change);
  ($('#chips button') || bar.search).focus(); // the chip that was pressed is gone
};
function drawFilters() {
  if (!bar) buildFilters();
  bar.tabs.forEach((b, i) => (TABS[i][0] === state.tab ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current')));
  $('#filters').hidden = $('#chips').hidden = state.tab === 'system'; // nothing there to filter
  const live = state.tab === 'live';
  const custom = state.range === 'custom';
  bar.live.hidden = !live;
  bar.range.hidden = live;
  bar.range.lastChild.textContent = custom && state.to - state.from < DAY - HOUR ? `${dayTime(state.from)} to ${hourMinute(state.to)}` : 'Chosen days';
  bar.range.value = state.range;
  for (const end of ['from', 'to']) {
    bar[end].hidden = live || !custom;
    if (custom) bar[end].value = bar[end].shown = dateValue(end === 'from' ? state.from : state.to - 1);
    bar[end].max = dateValue(Date.now());
  }
  const chosen = KINDS().find(([, , list]) => (list ? state.kind && same(list, state.kind) : !state.kind));
  if (chosen) bar.mix.remove();
  else {
    bar.mix.textContent = state.kind.map(species).join(', ');
    bar.kind.prepend(bar.mix);
  }
  bar.kind.value = chosen ? chosen[0] : 'mix';
  if (document.activeElement !== bar.search || bar.search.value.trim() === (state.f.q || '')) bar.search.value = state.f.q || '';
  const words = (k, v) => (k === 'cc' ? country(v) : k === 'trap' ? (v === 'any' ? 'any' : TRAP[v]?.[0] || v) : k === 'chan' ? BAIT[v]?.[0] || v : k === 'vfy' ? CLAIM[v]?.[0].slice(2) || v : k === 'asn' ? `AS${v}` : k === 'can' ? CAPS.find(([bit]) => String(bit) === v)?.[1] || v : v);
  const chips = Object.entries(state.f).map(([k, v]) => el('button.chip', { type: 'button', 'aria-label': `Remove filter ${FILTER[k]}: ${words(k, v)}`, onclick: () => dropped({ [k]: null }) }, `${FILTER[k]}: `, el('b', { text: words(k, v) }), ' ✕'));
  if (state.kind) chips.unshift(el('button.chip', { type: 'button', 'aria-label': 'Show all species', onclick: () => dropped({ kind: null }) }, 'Species: ', el('b', { text: chosen?.[1] || state.kind.map(species).join(', ') }), ' ✕'));
  if (chips.length > 1) chips.push(el('button.chip.clear', { type: 'button', text: 'Clear all', onclick: () => dropped({ kind: null, ...Object.fromEntries(Object.keys(state.f).map((k) => [k, null])) }) }));
  $('#chips').replaceChildren(...chips);
}

// ---------------------------------------------------------------- Headline

const period = () => {
  const [from, to] = span();
  return state.tab === 'live' ? 'in the last hour' : { today: 'today', yesterday: 'yesterday', all: `since ${dayTime(Math.max(from, system?.storage.first || 0))}` }[state.range] || (state.range === 'custom' ? `between ${dayTime(from)} and ${dayTime(to)}` : `in the last ${RANGES.find(([id]) => id === state.range)[1].replace('Last ', '')}`);
};
const LEADS = {
  live: ['Who is here right now', 'New visits appear within a few seconds, on the map and in the wire. Open one to see everything it gave away.'],
  honeypot: ['The honeypot', 'Bait no person ever sees: links without a place on the page, a form nobody can fill in, an address that only robots.txt mentions, and an open desk for AI agents. Who takes which bait says what it is.'],
  bots: ['Names and claims', 'Who says what about itself, and what of it is true.'],
  pages: ['What they came for', 'Pages, answers and dead ends.'],
  origins: ['Where they come from', 'Countries, networks and addresses.'],
  visitors: ['Visitors', 'One file per machine and day.'],
  requests: ['The raw log', 'Everything, line by line.'],
  system: ['How the log is doing', 'Storage, limits, blind spots, and a check of your own connection.'],
};
function drawLead(own) {
  let [title, text] = LEADS[state.tab] || [];
  if (state.tab === 'overview') {
    const t = own.total;
    const narrowed = state.kind || Object.keys(state.f).length > 0;
    title = !t.hits ? `Nobody has come by ${period()}.` : narrowed ? `${plural(t.visitors, 'visitor')} ${t.visitors === 1 ? 'fits' : 'fit'} your filters, ${t.humans ? num(t.humans) : 'none'} of them certainly alive.`
      : `${plural(t.visitors, 'visitor')} came to this newspaper. We can vouch for ${t.humans ? num(t.humans) : 'none'} of them being alive.`;
    text = !t.hits ? 'New visits appear here within a few seconds.' : `That was ${period()}. ${percent(t.machine, t.hits)} of ${narrowed ? 'these' : 'all'} requests came from machines, ${num(t.ai)} visitors were some kind of AI, and ${num(t.unclear)} we could not explain.`;
  }
  $('#lead').replaceChildren(el('h1', { text: title }), el('p', { text }));
}

// ---------------------------------------------------------------- Map and replay

const replay = { steps: [], at: 0, timer: null };
function stopReplay() {
  clearInterval(replay.timer);
  replay.timer = null;
  $('#play').textContent = 'Replay';
}
function caption(shown, until = null) {
  const names = !state.kind ? 'Everyone' : KINDS().find(([, , list]) => list && same(list, state.kind))?.[1] || state.kind.map(species).join(', ');
  const lost = mapData && !until && !state.kind && mapData.unplaced ? `. ${num(mapData.unplaced)} more could not be placed` : '';
  const cut = mapData?.cut && !until ? (state.kind ? '. Some of the rarest places are not drawn' : `. ${num(mapData.cut)} from the rarest places are not drawn`) : '';
  $('#map-caption').replaceChildren(el('b', { text: names }), `: ${plural(shown.requests, 'request')} from ${plural(shown.places, 'place')} in ${plural(shown.countries, 'country', 'countries')}${until ? ' so far' : ''}${lost}${cut}`);
}
function moment(i) {
  const last = replay.steps.length;
  replay.at = Math.max(0, Math.min(last, i));
  $('#moment').value = replay.at;
  const whole = replay.at >= last;
  const t = whole ? Infinity : replay.steps[replay.at];
  caption(map.moment(t, replay.timer ? t : null), whole ? null : t);
  $('#when').textContent = whole ? 'The whole period' : `Until ${dayTime(t + mapData.step)}`;
}
$('#moment').addEventListener('input', (e) => {
  stopReplay();
  moment(Number(e.target.value));
});
$('#play').addEventListener('click', () => {
  if (replay.timer) {
    stopReplay();
    return moment(replay.steps.length);
  }
  $('#play').textContent = 'Stop';
  let i = 0;
  replay.timer = setInterval(() => {
    if (i >= replay.steps.length) {
      stopReplay();
      return moment(replay.steps.length);
    }
    moment(i++);
  }, Math.max(60, Math.min(220, 14000 / Math.max(1, replay.steps.length))));
});

let focused = null;
function drawMap(data) {
  mapData = data;
  map.setData(data);
  const off = offsetAt(data.to); // the server cuts the replay with one offset for the whole period
  const start = Math.floor((data.from + off) / data.step) * data.step - off;
  replay.steps = [];
  for (let t = start; t < data.to; t += data.step) replay.steps.push(t);
  $('#moment').max = replay.steps.length;
  map.select(state.kind ? new Set(state.kind) : null);
  $('#replay').hidden = state.tab === 'live';
  moment(replay.steps.length);
  if (focused !== (state.f.cc || null)) {
    focused = state.f.cc || null;
    if (focused) map.focusOn(focused);
    else map.home();
  }
}

// ---------------------------------------------------------------- Live feed

const timers = {};
const feed = { newest: 0, seen: new Set(), paused: false, waiting: [], list: el('ol.feed', { 'aria-live': 'off' }), stop: null, node: null };
feed.stop = el('button.more', { type: 'button', text: 'Pause', onclick: () => {
  feed.paused = !feed.paused;
  if (!feed.paused) add(feed.waiting.splice(0));
  label();
} });
feed.node = el('div', {}, el('div.feed-head', {}, feed.stop), feed.list, el('p.empty', { text: 'Listening for footsteps…' }));
c.feed = feed;
const label = () => (feed.stop.textContent = feed.paused ? `Resume${feed.waiting.length ? ` (${num(feed.waiting.length)} waiting)` : ''}` : 'Pause');
function add(hits) {
  for (const h of hits) {
    const row = views.feedRow(c, h);
    if (feed.ready) row.classList.add('new');
    feed.list.prepend(row);
  }
  while (feed.list.childElementCount > 250) feed.list.lastChild.remove();
  feed.node.lastChild.hidden = feed.list.childElementCount > 0;
}
/** One missed answer can happen; after the second one the page says that it no longer hears anything. */
const line = { missed: 0, last: Date.now() };
function connection(ok) {
  if (ok) Object.assign(line, { missed: 0, last: Date.now() });
  else line.missed++;
  const lost = line.missed >= 2;
  bar.live.classList.toggle('lost', lost);
  const text = lost ? `Connection lost, last heard at ${clock(line.last)}` : 'Last hour, live';
  if (bar.live.lastChild.textContent !== text) bar.live.lastChild.textContent = text;
}
async function listen() {
  if (document.hidden || state.tab !== 'live' || feed.busy) return;
  feed.busy = true;
  const asked = feed.key;
  try {
    const { hits } = await api(`live?${params({ since: feed.newest })}`);
    connection(true);
    if (asked !== feed.key) return;
    const fresh = hits.filter((h) => !feed.seen.has(h.id)).reverse(); // oldest first
    for (const h of fresh) {
      feed.seen.add(h.id);
      feed.newest = Math.max(feed.newest, h.id);
    }
    if (feed.seen.size > 5000) feed.seen = new Set([...feed.seen].slice(-1500));
    if (feed.paused) {
      feed.waiting.push(...fresh);
      feed.waiting.splice(0, feed.waiting.length - 250);
      label();
    } else add(fresh);
    if (feed.ready) fresh.forEach((h, i) => setTimeout(() => map?.pulse(h), Math.min(1800, i * 120)));
    feed.ready = true;
  } catch (err) {
    if (err instanceof SignedOut) showGate();
    else connection(false);
  } finally {
    feed.busy = false;
  }
}
function restartFeed() {
  const key = JSON.stringify([state.kind, state.f]);
  if (feed.key === key) return;
  Object.assign(feed, { key, newest: 0, seen: new Set(), waiting: [], ready: false });
  feed.list.replaceChildren();
  label();
}

// ---------------------------------------------------------------- Loading

let turn = 0;
let drawn = 0; // when the figures on the page arrived
let refreshed = 0;
const VIEW = { overview: 'overview', live: 'live', honeypot: 'honeypot', bots: 'names', pages: 'pages', origins: 'origins', visitors: 'visitors', requests: 'requests', system: 'system' };

/** Fetch what the open view needs and draw it. `quiet` is the automatic refresh: same view, newer figures. */
async function load({ quiet = false } = {}) {
  const mine = ++turn;
  const { tab } = state;
  refreshed = Date.now();
  stopReplay();
  if (!quiet) {
    hideTip();
    delete $('#view').dataset.touched;
    drawFilters();
    $('#map-band').hidden = !WITH_MAP.has(tab);
    if (tab !== 'overview') drawLead();
    if (tab === 'live') restartFeed();
  }
  const view = $('#view');
  view.classList.add('loading');
  view.setAttribute('aria-busy', 'true');
  try {
    if (tab === 'system' || !system) system = await api('system');
    // Overview and live compare the chosen species with everyone; the other views only show the choice.
    const compares = tab === 'overview' || tab === 'live';
    const everyone = tab === 'honeypot' ? api(`overview?${params({ kind: false, view: 'honeypot' })}`) : compares ? api(`overview?${params({ kind: false, view: state.kind ? 'base' : tab })}`) : null;
    const data = tab === 'honeypot' ? api(`honeypot?${params()}`) : tab === 'visitors' ? api(`visitors?${params({ sort: state.sort, limit: 300 })}`) : tab === 'requests' ? api(`hits?${params({ limit: 100 })}`) : tab === 'system' ? system
      : compares && !state.kind ? everyone : api(`overview?${params({ view: tab })}`);
    const world = WITH_MAP.has(tab) ? api(`map?${params({ kind: false, ...(tab === 'honeypot' && !state.f.trap ? { trap: 'any' } : {}) })}`) : null;
    const [base, own, places] = await Promise.all([everyone, data, world]);
    if (mine !== turn) return; // something newer was asked for meanwhile
    $('#map-band').hidden = !WITH_MAP.has(tab); // it may have been hidden after a failure
    if (tab === 'overview') drawLead(own);
    if (places) {
      drawMap(places);
      map.setArcs(tab === 'honeypot' ? own.trails.map((t) => ({ from: { cc: t.fromCc, lat: t.fromLat, lon: t.fromLon }, to: t, title: `${t.fromBot || species(t.fromKind)} → ${t.bot || species(t.kind)}`, lines: [`${country(t.fromCc)} to ${country(t.cc)}`, ['picked up after', lasting(t.ts - t.given)], BAIT[t.chan]?.[0]] })) : []);
    }
    if (quiet && tab === 'live' && view.contains(feed.node)) {
      const { chart, names } = views.liveParts(c, { base, data: own });
      for (const [old, now] of [[view.firstElementChild, chart], [view.lastElementChild.lastElementChild, names]]) {
        if (old.contains(document.activeElement)) continue;
        hideTipIn(old);
        old.replaceWith(now);
      }
    } else {
      const held = view.contains(document.activeElement);
      hideTipIn(view);
      view.replaceChildren(...views[VIEW[tab]](c, { base, data: own }).filter(Boolean));
      if (held && !view.contains(document.activeElement)) view.focus({ preventScroll: true }); // keyboard readers go on from here
    }
    drawn = Date.now();
    $('#updated').textContent = `Figures from ${fullTime(Number.isFinite(own.at) ? own.at : drawn)}. `;
    if (tab === 'live') listen();
  } catch (err) {
    if (mine !== turn) return;
    if (err instanceof SignedOut) return showGate();
    if (quiet) return void (drawn && ($('#updated').textContent = `The server has not answered since ${clock(drawn)}, these figures are older. `));
    drawn = 0;
    // Nothing of the previous period may stay under the new one.
    hideTipIn(view);
    $('#updated').textContent = '';
    $('#map-band').hidden = true;
    if (tab === 'overview') $('#lead').replaceChildren(el('h1', { text: 'No answer from the log' }));
    view.replaceChildren(el('p.alert', { role: 'alert', text: `This could not be loaded. ${err.message}` }), el('button.more', { type: 'button', text: 'Try again', onclick: (e) => {
      e.stopPropagation(); // not a sign that somebody is reading here
      load();
    } }));
  } finally {
    if (mine === turn) {
      view.classList.remove('loading');
      view.removeAttribute('aria-busy');
    }
  }
}

function drawFoot() {
  $('#foot').replaceChildren(
    el('h2', { text: 'How we know' }),
    el('p', { text: `A visitor is one network address with one browser on one day. Species are sorted by how a visitor introduces itself, by contradictions in what it sends, and by what it does here. Of the ${num(guide.known)} bots this paper knows by name, ${num(guide.checkable)} can be checked against their operators’ address lists or host names, a few more by signature. The living are counted strictly, so some real readers are probably listed as unexplained.` }),
    el('p', { text: 'Requests that the host or its CDN refuse never reach this log, so the true numbers are higher, above all for GPTBot, Meta and forged Googlebots. People are only counted: their addresses are shortened, they appear by country, and nobody is followed from one day to the next.' }),
    el('p', {}, el('span', { id: 'updated' }), 'Places are estimates. ', el('a', { href: 'https://db-ip.com', rel: 'noreferrer', text: 'IP geolocation by DB-IP' }), '.'),
  );
}

async function start() {
  try {
    [guide, system] = await Promise.all([api('field-guide'), api('system')]);
    if (!map) {
      const world = await (await fetch('world.json')).json();
      map = createMap(world, { groupOf, speciesName: species, onPick: ({ cc, city }) => pick({ cc, city: city || null }) });
      $('#map').append(map.node);
      $('#map-legend').append(legend(GROUPS));
    }
  } catch (err) {
    if (err instanceof SignedOut) return showGate();
    $('#gate').hidden = false;
    $('#login-error').textContent = `The log could not be opened. ${err.message}`;
    return;
  }
  $('#gate').hidden = true;
  $('#desk').hidden = $('#signout').hidden = false;
  drawFoot();
  readAddress();
  feed.key = null;
  await load();
  clearInterval(timers.live);
  timers.live = setInterval(listen, 2500);
}

addEventListener('popstate', () => {
  if (!guide) return;
  file.close();
  readAddress();
  load();
});
// Keep the figures current while somebody is looking, but never under their hands.
$('#view').addEventListener('click', (e) => {
  if (e.target.closest('.more, th button') && !e.target.closest('.feed-head')) $('#view').dataset.touched = '1';
});
setInterval(() => {
  const due = state.tab === 'live' ? 20e3 : 60e3;
  const open = state.range === 'custom' || state.range === 'yesterday' ? state.tab === 'live' : true;
  const reading = state.tab !== 'live' && $('#view') !== document.activeElement && $('#view').contains(document.activeElement);
  const busy = $('#view').classList.contains('loading') || file.open || reading || replay.timer || document.hidden || $('#desk').hidden || Number($('#moment').value) < replay.steps.length || $('#view').dataset.touched || getSelection().toString();
  if (Date.now() - refreshed < due || !open || busy || !['overview', 'live', 'honeypot', 'origins'].includes(state.tab)) return;
  load({ quiet: true });
}, 2000);

start();
