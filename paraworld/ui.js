// Small building blocks for the page. Everything visitors send is only ever written as text, never as HTML.

/** el('a.name', { href, onclick, text }, ...children) */
export function el(spec, props = {}, ...children) {
  const [tag, ...classes] = spec.split('.');
  const node = document.createElement(tag || 'div');
  if (classes.length) node.className = classes.join(' ');
  return fill(node, props, children);
}
const SVG = 'http://www.w3.org/2000/svg';
export function svg(spec, props = {}, ...children) {
  const [tag, ...classes] = spec.split('.');
  const node = document.createElementNS(SVG, tag);
  if (classes.length) node.setAttribute('class', classes.join(' '));
  return fill(node, props, children);
}
function fill(node, props, children) {
  for (const [k, v] of Object.entries(props || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'text') node.textContent = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k === 'width%') node.style.width = `${v}%`;
    else node.setAttribute(k, v === true ? '' : v);
  }
  node.append(...children.flat(9).filter((c) => c !== null && c !== undefined && c !== false && c !== ''));
  return node;
}
export const $ = (selector, root = document) => root.querySelector(selector);

// ---------------------------------------------------------------- Figures and words

export const num = (n) => Math.round(Number(n) || 0).toLocaleString('en-US');
export const compact = (n) => ((n = Number(n) || 0) < 10000 ? num(n) : new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(n));
export const plural = (n, one, many = `${one}s`) => `${num(n)} ${Number(n) === 1 ? one : many}`;
export const percent = (part, whole) => {
  if (!whole) return '0%';
  const p = (100 * part) / whole;
  return p > 0 && p < 1 ? '<1%' : p > 99 && p < 100 ? '>99%' : `${Math.round(p)}%`;
};
/** Difference between the viewer's clock and UTC at a moment, and back from a wall clock reading to the moment. */
export const offsetAt = (ts) => -new Date(ts).getTimezoneOffset() * 60e3;
export const fromWall = (wall) => wall - offsetAt(wall - offsetAt(wall));
export const bytes = (b) => {
  b = Number(b) || 0;
  for (const [unit, size] of [['GB', 1e9], ['MB', 1e6], ['KB', 1e3]]) if (b >= size) return `${(b / size).toFixed(b / size < 10 ? 1 : 0)} ${unit}`;
  return `${b} B`;
};
export const lasting = (ms) => {
  const s = Math.max(0, ms / 1000);
  if (s < 1) return `${Math.round(s * 1000)} ms`;
  if (s < 90) return `${Math.round(s)} s`;
  if (s < 5400) return `${Math.round(s / 60)} min`;
  if (s < 129600) return `${Math.round(s / 3600)} h`;
  return `${Math.round(s / 86400)} days`;
};
export const ago = (ts) => (Date.now() - ts < 5000 ? 'just now' : `${lasting(Date.now() - ts)} ago`);
const format = (options) => {
  const f = new Intl.DateTimeFormat('en-GB', options);
  return (ts) => f.format(ts);
};
export const clock = format({ hour: '2-digit', minute: '2-digit', second: '2-digit' });
export const hourMinute = format({ hour: '2-digit', minute: '2-digit' });
export const dayTime = format({ day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
export const day = format({ weekday: 'short', day: 'numeric', month: 'short' });
export const shortDay = format({ day: 'numeric', month: 'short' });
export const fullTime = format({ day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
const regions = new Intl.DisplayNames(['en'], { type: 'region' });
export const country = (cc) => {
  try {
    return cc ? regions.of(cc) : 'Unknown place';
  } catch {
    return cc;
  }
};

// ---------------------------------------------------------------- Tooltip

let tip = null;
const tipBox = () => (tip ||= document.getElementById('tip')); // kept, because it moves in and out of the dialog
let owner = null; // what the tip explains
/** Show lines ([name, value, group?] or plain strings) next to a point on screen. */
export function showTip(x, y, title, lines = [], by = null) {
  const box = tipBox();
  owner = by;
  box.replaceChildren(el('b', { text: title }), ...lines.filter(Boolean).map((l) => (Array.isArray(l) ? el('div.tip-line', {}, l[2] ? el(`i.key.${l[2]}`) : null, el('span', { text: l[0] }), el('strong', { text: l[1] })) : el('div', { text: l }))));
  // Inside an open dialog the page behind it can't show anything on top.
  const host = document.querySelector('dialog[open]') || document.body;
  if (box.parentElement !== host) host.append(box);
  box.hidden = false;
  const { offsetWidth: w, offsetHeight: h } = box;
  box.style.left = `${Math.max(8, Math.min(x + 14, innerWidth - w - 8))}px`;
  box.style.top = `${y - h - 14 < 8 ? Math.min(y + 18, innerHeight - h - 8) : y - h - 14}px`;
}
/** Hide the tip; with `by` only if it belongs to that element. */
export function hideTip(by = null) {
  if (by && owner !== by) return;
  owner = null;
  tipBox().hidden = true;
}
/** Before a part of the page is replaced: its tip would stay behind. */
export const hideTipIn = (node) => owner && node.contains(owner) && hideTip();
addEventListener('pointerdown', () => hideTip(), true); // after a tap there is no pointer that could leave
export function withTip(node, title, lines) {
  const at = (e) => showTip(e.clientX, e.clientY, title, lines, node);
  const hide = () => hideTip(node);
  node.addEventListener('pointerenter', at);
  node.addEventListener('pointermove', at);
  // A finger touches and is gone: its tip stays until the next touch, or until the touch turns into scrolling.
  node.addEventListener('pointerdown', (e) => e.pointerType === 'touch' && at(e));
  node.addEventListener('pointercancel', hide);
  node.addEventListener('pointerleave', (e) => e.pointerType !== 'touch' && hide());
  node.addEventListener('focus', () => {
    const r = node.getBoundingClientRect();
    if (node.matches(':focus-visible')) showTip(r.left + r.width / 2, r.top, title, lines, node);
  });
  node.addEventListener('blur', hide);
  return node;
}

// ---------------------------------------------------------------- Tables and lists

/**
 * A sortable table. columns: { label, value(row), show(row) -> text or node, num, wide, help }
 * fixed: the list is only the top of a longer one, so sorting it here would mislead.
 * onRow makes rows open something; the first column then holds a real button for the keyboard.
 */
export function table(columns, rows, { sort = null, onRow = null, empty = 'Nothing here in this period.', limit = 25, caption = '', fixed = false } = {}) {
  if (!rows.length) return el('p.empty', { text: empty });
  const state = { by: sort?.by ?? null, up: sort?.up ?? false, shown: limit };
  const box = el('div.table-box', { tabindex: 0, role: 'region', 'aria-label': caption || 'Table' });
  const draw = () => {
    const key = columns[state.by];
    const list = key ? [...rows].sort((a, b) => {
      const [x, y] = [key.value(a), key.value(b)];
      const order = x === y ? 0 : x === null || x === undefined ? 1 : y === null || y === undefined ? -1 : typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y));
      return state.up ? order : -order;
    }) : rows;
    const head = columns.map((c, i) => el(c.num ? 'th.num' : 'th', { scope: 'col', 'aria-sort': state.by === i ? (state.up ? 'ascending' : 'descending') : null },
      c.value && !fixed ? el('button', { type: 'button', title: c.help || null, onclick: () => {
        state.up = state.by === i ? !state.up : !c.num;
        state.by = i;
        draw();
      } }, c.label, el('span.arrow', { 'aria-hidden': 'true', text: state.by === i ? (state.up ? ' ▲' : ' ▼') : '' })) : c.label));
    const body = list.slice(0, state.shown).map((r) => el(onRow ? 'tr.open' : 'tr', onRow ? { onclick: (e) => !e.target.closest('a,button') && !(e.pointerType === 'touch' && e.target.closest('.claim')) && !getSelection().toString() && onRow(r) } : {},
      columns.map((c, i) => {
        const content = c.show ? c.show(r) : String(c.value(r) ?? '');
        return el(`td${c.num ? '.num' : ''}${c.wide ? '.wide' : ''}`, {}, i === 0 && onRow ? el('button.link', { type: 'button', onclick: () => onRow(r) }, content) : content);
      })));
    const focus = box.contains(document.activeElement) ? [...box.querySelectorAll('th button')].indexOf(document.activeElement) : -1;
    box.replaceChildren(el('table', {}, caption ? el('caption.hush', { text: caption }) : null, el('thead', {}, el('tr', {}, head)), el('tbody', {}, body)));
    if (focus >= 0) box.querySelectorAll('th button')[focus]?.focus();
    more.hidden = list.length <= state.shown;
    more.textContent = `Show all ${num(list.length)}`;
  };
  const more = el('button.more', { type: 'button', onclick: () => {
    state.shown = Infinity;
    draw();
  } });
  draw();
  return el('div', {}, box, more);
}

/** Horizontal bars: rows of { label, value, sub, group, tip, pick, on }. One measure per list. */
export function bars(rows, { limit = 12, empty = 'Nothing here in this period.', unit = 'requests' } = {}) {
  if (!rows.length) return el('p.empty', { text: empty });
  const max = Math.max(...rows.map((r) => r.value), 1);
  const list = el('ol.bars');
  const line = (r) => {
    const inside = [
      el('span.label', {}, r.mark ? el(`i.key.${r.mark}`) : null, r.label),
      el('span.track', { 'aria-hidden': 'true' }, el(`i.bar${r.group ? `.${r.group}` : ''}`, { 'width%': Math.max(0.6, (100 * r.value) / max) })),
      el('span.value', { text: compact(r.value) }),
      r.sub ? el('span.sub', {}, r.sub) : null,
    ];
    const node = r.pick ? el('button', { type: 'button', onclick: r.pick, 'aria-pressed': r.on === undefined ? null : String(r.on) }, inside) : el('div', {}, inside);
    if (r.tip) withTip(node, r.tip[0], r.tip.slice(1));
    else withTip(node, typeof r.label === 'string' ? r.label : '', [[unit, num(r.value)]]);
    return el('li', {}, node);
  };
  list.append(...rows.slice(0, limit).map(line));
  if (rows.length <= limit) return list;
  const more = el('button.more', { type: 'button', text: `Show all ${num(rows.length)}`, onclick: () => {
    list.append(...rows.slice(limit).map(line));
    more.remove();
  } });
  return el('div', {}, list, more);
}

/** A chart with a switch to the same figures as a table. */
export function figure(title, note, chart, asTable, { legend = null } = {}) {
  const area = el('div.figure-area', {}, chart);
  const view = el('button.more', { type: 'button', 'aria-pressed': 'false', text: 'Show as table', onclick: () => {
    const on = view.getAttribute('aria-pressed') !== 'true';
    view.setAttribute('aria-pressed', String(on));
    view.textContent = on ? 'Show as chart' : 'Show as table';
    area.replaceChildren(on ? asTable() : chart);
  } });
  return el('section.figure', {}, el('div.figure-head', {}, el('h3', { text: title }), view), note ? el('p.note', { text: note }) : null, legend, area);
}

export const legend = (items) => el('ul.legend', {}, items.map(([group, name]) => el('li', {}, el(`i.key.${group}`), name)));

// ---------------------------------------------------------------- Column charts

const nice = (max) => {
  const steps = [1, 2, 5];
  for (let p = 1; ; p *= 10) for (const s of steps) if (max <= s * p * 4) return s * p;
};

/**
 * Stacked columns. columns: [{ label, tick, parts: [{ name, group, value, dim }] }]
 * One axis, one unit; arrow keys walk through the columns.
 */
export function columnChart(columns, { height = 210, label = 'Chart', unit = 'requests', onPick = null } = {}) {
  const W = 1000;
  const left = 46;
  const bottom = 24;
  const top = 10;
  const totals = columns.map((c) => c.parts.reduce((a, p) => a + p.value, 0));
  const step = nice(Math.max(...totals, 1));
  const max = step * Math.max(1, Math.ceil(Math.max(...totals, 1) / step));
  const box = el('div.chart', {});
  const draw = () => {
    const width = Math.max(280, box.clientWidth || W);
    const y = (v) => top + (height - top - bottom) * (1 - v / max);
    const slot = (width - left) / columns.length;
    const bar = Math.min(24, Math.max(1.5, slot > 6 ? slot - 2 : slot * 0.8));
    const root = svg('svg', { viewBox: `0 0 ${width} ${height}`, width, height, role: 'img', tabindex: 0, 'aria-label': `${label}. Use the arrow keys to read single columns, or show the figures as a table.` });
    for (let v = 0; v <= max; v += step) root.append(svg('line.grid', { x1: left, x2: width, y1: y(v), y2: y(v) }), svg('text.tick', { x: left - 8, y: y(v) + 4, 'text-anchor': 'end' }, compact(v)));
    const cursor = svg('rect.cursor', { y: top, height: height - top - bottom, width: slot, visibility: 'hidden' });
    root.append(cursor);
    const ticks = columns.map((c, i) => i).filter((i) => columns[i].tick);
    const every = Math.ceil(ticks.length / Math.max(2, Math.floor((width - left) / 84)));
    const ticked = new Set(ticks.filter((_, k) => k % every === 0));
    columns.forEach((c, i) => {
      const x = left + slot * i + (slot - bar) / 2;
      let sum = 0;
      const parts = c.parts.filter((p) => p.value > 0);
      parts.forEach((p, k) => {
        const y1 = y(sum + p.value);
        const h = Math.max(0.8, y(sum) - y1 - (k ? 2 : 0));
        const last = k === parts.length - 1;
        const r = last ? Math.min(4, bar / 2, h) : 0; // only the data end is rounded
        root.append(svg(`path.fill.${p.group}${p.dim ? '.dim' : ''}`, { d: `M${x},${y1 + h}V${y1 + r}Q${x},${y1} ${x + r},${y1}H${x + bar - r}Q${x + bar},${y1} ${x + bar},${y1 + r}V${y1 + h}Z` }));
        sum += p.value;
      });
      if (ticked.has(i)) {
        const mid = left + slot * i + slot / 2;
        root.append(svg('text.tick', { x: mid > width - 24 ? width : mid, y: height - 6, 'text-anchor': mid > width - 24 ? 'end' : i === 0 && slot < 40 ? 'start' : 'middle' }, c.tick));
      }
    });
    let at = -1;
    const point = (i, x, py, hint = null) => {
      at = Math.max(0, Math.min(columns.length - 1, i));
      const c = columns[at];
      cursor.setAttribute('x', left + slot * at);
      cursor.setAttribute('visibility', 'visible');
      const r = root.getBoundingClientRect();
      showTip(x ?? r.left + ((left + slot * (at + 0.5)) / width) * r.width, py ?? r.top + 30, c.label, [...c.parts.filter((p) => p.value).map((p) => [p.name, num(p.value), p.group]), c.parts.length > 1 ? ['Total', num(totals[at])] : null, ...(c.extra || []), !totals[at] ? `No ${unit}` : null, hint], root);
    };
    const leave = () => {
      hideTip(root);
      cursor.setAttribute('visibility', 'hidden');
    };
    const columnAt = (e) => {
      const r = root.getBoundingClientRect();
      const x = ((e.clientX - r.left) / r.width) * width;
      return x < left ? -1 : Math.min(columns.length - 1, Math.floor((x - left) / slot));
    };
    root.addEventListener('pointermove', (e) => (columnAt(e) < 0 ? leave() : point(columnAt(e), e.clientX, e.clientY)));
    root.addEventListener('pointerleave', leave);
    root.addEventListener('blur', leave);
    root.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault();
        point(at + (e.key === 'ArrowRight' ? 1 : -1));
      } else if (e.key === 'Escape') leave();
      else if (e.key === 'Enter' && onPick && at >= 0) onPick(columns[at]);
    });
    if (onPick) root.classList.add('pickable');
    // A finger has no hover: the first tap reads a column, the second one opens it.
    let tapped = -1;
    root.addEventListener('click', (e) => {
      const i = columnAt(e);
      if (i < 0) return;
      if (e.pointerType === 'touch' && tapped !== i) {
        tapped = i;
        point(i, e.clientX, e.clientY, onPick ? 'Tap again to look at this time alone' : null);
      } else onPick?.(columns[i]);
    });
    box.replaceChildren(root);
  };
  let known = 0;
  new ResizeObserver(() => {
    if (box.clientWidth && box.clientWidth !== known) {
      known = box.clientWidth;
      draw();
    }
  }).observe(box);
  return box;
}

/** Weekday by hour: darker means more, from the quietest hour to the busiest. value(day, hour) */
export function weekChart(value, { label, group = 'ink' }) {
  const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const all = days.flatMap((_, d) => Array.from({ length: 24 }, (_, h) => value(d, h))).filter(Boolean);
  const [min, max] = [Math.min(...all), Math.max(1, ...all)];
  const grid = el('div.week', { role: 'img', 'aria-label': label });
  grid.append(el('span'), ...Array.from({ length: 24 }, (_, h) => el('span.hour', { text: h % 3 ? '' : String(h).padStart(2, '0') })));
  days.forEach((name, d) => {
    grid.append(el('span.day', { text: name }));
    for (let h = 0; h < 24; h++) {
      const v = value(d, h);
      const cell = el(`i.cell.${group}`);
      cell.style.setProperty('--v', v ? (0.1 + (0.9 * (v - min)) / Math.max(1, max - min)).toFixed(3) : 0);
      withTip(cell, `${name}, ${String(h).padStart(2, '0')}:00 to ${String((h + 1) % 24).padStart(2, '0')}:00`, [['requests', num(v)]]);
      grid.append(cell);
    }
  });
  return el('div', {}, grid, el('p.week-key', {}, `Quietest hour ${num(all.length ? min : 0)}`, el('i', { 'aria-hidden': 'true' }), `busiest ${num(max)} requests`));
}

/** A tiny column line for a list row; the full chart sits elsewhere, so it needs no axis. */
export function spark(values, group) {
  const max = Math.max(...values, 1);
  const w = 120;
  const slot = w / values.length;
  return svg('svg.spark', { viewBox: `0 0 ${w} 26`, preserveAspectRatio: 'none', 'aria-hidden': 'true' }, values.map((v, i) => (v ? svg(`rect.fill.${group}`, { x: (i * slot).toFixed(2), width: Math.max(0.8, slot - (slot > 3 ? 1 : 0.2)).toFixed(2), y: (26 - Math.max(1.2, (25 * v) / max)).toFixed(2), height: Math.max(1.2, (25 * v) / max).toFixed(2) }) : null)));
}
