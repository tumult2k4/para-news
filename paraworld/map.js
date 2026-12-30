// The world map: circles sized by requests, coloured by what kind of visitor, with zoom, replay and live pulses.
import { svg, el, showTip, hideTip, num, country } from './ui.js';

const GROUPS = ['people', 'machine', 'ai']; // drawn in this order, AI on top
const reduced = matchMedia('(prefers-reduced-motion: reduce)');

export function createMap(world, { groupOf, speciesName, onPick }) {
  const { w: W, h: H, k: K, tx, ty, places } = world;
  /** Natural Earth projection; the country shapes in world.json were drawn with the same one. */
  const project = (lat, lon) => {
    const [l, p] = [(lon * Math.PI) / 180, (lat * Math.PI) / 180];
    const [p2, p4] = [p * p, p ** 4];
    return [tx + K * l * (0.8707 - 0.131979 * p2 + p4 * (-0.013791 + p4 * (0.003971 * p2 - 0.001529 * p4))), ty - K * p * (1.007226 + p2 * (0.015085 + p4 * (-0.044475 + 0.028874 * p2 - 0.005916 * p4)))];
  };
  const where = (r) => (r.lat === null || r.lat === undefined ? places[r.cc] && project(places[r.cc][1], places[r.cc][2]) : project(r.lat, r.lon));

  const layer = { land: svg('g'), arcs: svg('g'), dots: svg('g'), pulses: svg('g') };
  const view = svg('g', {}, layer.land, layer.arcs, layer.dots, layer.pulses);
  const root = svg('svg.map', { viewBox: `0 0 ${W} ${H}`, tabindex: 0, role: 'img', 'aria-label': 'World map with one circle per place, sized by number of requests. The same figures are listed under Origins. Plus and minus zoom, arrow keys move.' }, view);
  const drawLand = (shapes) => layer.land.replaceChildren(...shapes.map((s) => svg('path.land', { d: s.d, 'data-cc': s.cc })));
  drawLand(world.shapes);
  let fine = false; // detailed borders, fetched the first time somebody zooms in
  async function sharpen() {
    if (fine || cam.k < 2.5) return;
    fine = true;
    try {
      drawLand((await (await fetch('worldfine.json')).json()).shapes);
    } catch {
      fine = false;
    }
  }

  // ---- Zoom and pan
  const cam = { k: 1, x: 0, y: 0 };
  function place() {
    cam.k = Math.max(1, Math.min(24, cam.k));
    cam.x = Math.min(0, Math.max(W * (1 - cam.k), cam.x));
    cam.y = Math.min(0, Math.max(H * (1 - cam.k), cam.y));
    view.setAttribute('transform', `translate(${cam.x} ${cam.y}) scale(${cam.k})`);
    root.classList.toggle('zoomed', cam.k > 1);
    out.disabled = home.disabled = cam.k <= 1;
    size();
    sharpen();
  }
  function zoom(factor, cx = W / 2, cy = H / 2) {
    const k = Math.max(1, Math.min(24, cam.k * factor));
    cam.x = cx - ((cx - cam.x) * k) / cam.k;
    cam.y = cy - ((cy - cam.y) * k) / cam.k;
    cam.k = k;
    place();
  }
  const at = (e) => {
    const r = root.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * W, ((e.clientY - r.top) / r.height) * H];
  };
  const button = (label, text, onclick) => el('button', { type: 'button', 'aria-label': label, title: label, text, onclick });
  const out = button('Zoom out', '−', () => zoom(1 / 1.7));
  const home = button('Show the whole world', '⤢', () => Object.assign(cam, { k: 1, x: 0, y: 0 }) && place());
  const controls = el('div.map-controls', {}, button('Zoom in', '+', () => zoom(1.7)), out, home);
  const hint = el('p.map-hint', { hidden: true, text: 'Hold Ctrl and scroll to zoom the map' });
  let hintTimer;
  root.addEventListener('wheel', (e) => {
    if (!e.ctrlKey && !e.metaKey) {
      hint.hidden = false;
      clearTimeout(hintTimer);
      hintTimer = setTimeout(() => (hint.hidden = true), 1200);
      return;
    }
    e.preventDefault();
    zoom(Math.exp(-e.deltaY * 0.004), ...at(e));
  }, { passive: false });
  root.addEventListener('dblclick', (e) => zoom(2, ...at(e)));
  root.addEventListener('keydown', (e) => {
    const move = { ArrowLeft: [60, 0], ArrowRight: [-60, 0], ArrowUp: [0, 60], ArrowDown: [0, -60] }[e.key];
    if (e.key === '+' || e.key === '=') zoom(1.7);
    else if (e.key === '-') zoom(1 / 1.7);
    else if (e.key === '0') home.click();
    else if (move && cam.k > 1) {
      cam.x += move[0];
      cam.y += move[1];
      place();
    } else return;
    e.preventDefault();
  });
  const fingers = new Map();
  let travelled = 0;
  root.addEventListener('pointerdown', (e) => {
    fingers.set(e.pointerId, at(e));
    travelled = 0;
  });
  root.addEventListener('pointermove', (e) => {
    const was = fingers.get(e.pointerId);
    if (!was) return tip(e);
    const now = at(e);
    const others = [...fingers].filter(([id]) => id !== e.pointerId);
    if (others.length) {
      const [, other] = others[0];
      const span = (p) => Math.hypot(p[0] - other[0], p[1] - other[1]);
      zoom(span(now) / Math.max(1, span(was)), other[0], other[1]);
      travelled += 20;
    } else if (cam.k > 1) {
      cam.x += now[0] - was[0];
      cam.y += now[1] - was[1];
      travelled += Math.abs(now[0] - was[0]) + Math.abs(now[1] - was[1]);
      if (travelled > 6 && !root.hasPointerCapture(e.pointerId)) root.setPointerCapture(e.pointerId);
      place();
    }
    fingers.set(e.pointerId, now);
    hideTip();
  });
  for (const type of ['pointerup', 'pointercancel', 'pointerleave']) root.addEventListener(type, (e) => {
    fingers.delete(e.pointerId);
    if (type === 'pointerleave') hideTip();
  });

  // ---- Dots
  let spots = new Map(); // place -> { x, y, name, cc, city, times: Map, total }
  let circles = new Map(); // place|group -> { node, n }
  let max = 1;
  let selected = null; // Set of species, or null for all
  let until = Infinity;
  let stepNow = null;

  const radius = (n) => (n ? Math.max(2.4, 34 * Math.sqrt(n / max)) : 0);
  function size() {
    const small = root.clientWidth && root.clientWidth < 620 ? 1.7 : 1;
    const grow = (cam.k ** 0.3 * small) / cam.k; // circles grow far less than the land when zooming in
    for (const c of circles.values()) c.node.setAttribute('r', (radius(c.n) * grow).toFixed(2));
    layer.pulses.style.setProperty('--k', String(small / cam.k));
  }

  function setData(data) {
    spots = new Map();
    for (const p of data.points) {
      const key = p.lat === null ? p.cc : `${p.lat.toFixed(1)}|${p.lon.toFixed(1)}`;
      let s = spots.get(key);
      if (!s) {
        const xy = where(p);
        if (!xy) continue;
        spots.set(key, (s = { key, x: xy[0], y: xy[1], cc: p.cc, city: p.lat === null ? null : p.city, points: [], sum: 0 }));
      }
      s.city ||= p.lat === null ? null : p.city;
      s.points.push(p);
      s.sum += p.n;
    }
    const byPlace = new Map();
    for (const r of data.names) {
      const key = `${r.cc}|${r.city || ''}`;
      if (!byPlace.has(key)) byPlace.set(key, []);
      byPlace.get(key).push(r);
    }
    for (const s of spots.values()) s.names = byPlace.get(`${s.cc}|${s.city || ''}`) || [];
    max = Math.max(1, ...[...spots.values()].map((s) => s.sum));
    layer.dots.replaceChildren();
    circles = new Map();
    const list = [...spots.values()].sort((a, b) => b.sum - a.sum);
    for (const g of GROUPS) {
      for (const s of list) {
        if (!s.points.some((p) => groupOf(p.kind) === g)) continue;
        const node = svg(`circle.dot.${g}`, { cx: s.x.toFixed(1), cy: s.y.toFixed(1), 'data-spot': s.key });
        circles.set(`${s.key}#${g}`, { node, spot: s, group: g, n: 0 });
        layer.dots.append(node);
      }
    }
    update();
  }

  /** Recount for the chosen species and moment. Returns what the map now shows. */
  function update() {
    const shown = { requests: 0, places: new Set(), countries: new Set() };
    for (const c of circles.values()) {
      let [on, off, fresh] = [0, 0, 0];
      for (const p of c.spot.points) {
        if (p.t > until || groupOf(p.kind) !== c.group) continue;
        if (selected && !selected.has(p.kind)) off += p.n;
        else {
          on += p.n;
          if (p.t === stepNow) fresh += p.n;
        }
      }
      c.n = on || off;
      c.node.classList.toggle('dim', !on);
      c.node.classList.toggle('fresh', fresh > 0);
      if (on) {
        shown.requests += on;
        shown.places.add(c.spot.key); // a place has up to three circles
        shown.countries.add(c.spot.cc);
      }
    }
    size();
    return { ...shown, places: shown.places.size, countries: shown.countries.size };
  }

  // ---- Reading the map
  function tip(e) {
    const dot = e.target.closest?.('.dot');
    const arc = e.target.closest?.('.arc');
    const land = e.target.closest?.('.land');
    if (arc) return showTip(e.clientX, e.clientY, arc.tipTitle, arc.tipLines);
    if (dot) {
      const s = spots.get(dot.dataset.spot);
      const sums = {};
      for (const p of s.points) if (p.t <= until) sums[p.kind] = (sums[p.kind] || 0) + p.n;
      const names = new Map();
      for (const r of s.names) {
        const n = r.bot || r.org;
        if (n) names.set(n, (names.get(n) || 0) + r.n);
      }
      const top = [...names].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([n]) => n);
      return showTip(e.clientX, e.clientY, s.city ? `${s.city}, ${country(s.cc)}` : country(s.cc), [
        ...Object.entries(sums).sort((a, b) => b[1] - a[1]).map(([kind, n]) => [speciesName(kind), num(n), groupOf(kind)]), top.length ? `Mostly ${top.join(', ')}` : null, s.city ? null : 'Placed at the centre of the country']);
    }
    if (land?.dataset.cc) {
      const sum = [...spots.values()].filter((s) => s.cc === land.dataset.cc).reduce((a, s) => a + s.points.reduce((b, p) => b + (p.t <= until ? p.n : 0), 0), 0);
      return showTip(e.clientX, e.clientY, country(land.dataset.cc), [sum ? ['requests', num(sum)] : 'No sightings']);
    }
    hideTip();
  }
  root.addEventListener('click', (e) => {
    if (travelled > 6) return;
    const dot = e.target.closest('.dot');
    const land = e.target.closest('.land');
    if (dot) {
      const s = spots.get(dot.dataset.spot);
      onPick({ cc: s.cc, city: s.city });
    } else if (land?.dataset.cc && [...spots.values()].some((s) => s.cc === land.dataset.cc)) onPick({ cc: land.dataset.cc });
  });

  function pulse(hit) {
    const xy = where(hit);
    if (!xy) return;
    const node = svg(`circle.pulse.${groupOf(hit.kind)}`, { cx: xy[0].toFixed(1), cy: xy[1].toFixed(1), r: 7 });
    layer.pulses.append(node);
    setTimeout(() => node.remove(), reduced.matches ? 1500 : 2400);
    while (layer.pulses.childElementCount > 80) layer.pulses.firstChild.remove();
  }

  /** Curved lines from who was handed a bait to who followed it. */
  function setArcs(list) {
    layer.arcs.replaceChildren();
    for (const a of list) {
      const [from, to] = [where(a.from), where(a.to)];
      if (!from || !to) continue;
      const dist = Math.hypot(to[0] - from[0], to[1] - from[1]);
      if (dist < 3) continue;
      const path = svg('path.arc', { d: `M${from[0].toFixed(1)},${from[1].toFixed(1)}Q${((from[0] + to[0]) / 2).toFixed(1)},${((from[1] + to[1]) / 2 - dist * 0.22).toFixed(1)} ${to[0].toFixed(1)},${to[1].toFixed(1)}` });
      path.tipTitle = a.title;
      path.tipLines = a.lines;
      layer.arcs.append(path, svg('circle.arc-end', { cx: to[0].toFixed(1), cy: to[1].toFixed(1), r: 2.6 }));
    }
  }

  function focusOn(cc) {
    const mine = [...spots.values()].filter((s) => s.cc === cc);
    if (!mine.length) return;
    const [xs, ys] = [mine.map((s) => s.x), mine.map((s) => s.y)];
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    cam.k = Math.max(1.6, Math.min(7, 0.55 * Math.min(W / Math.max(30, x1 - x0), H / Math.max(30, y1 - y0))));
    cam.x = W / 2 - ((x0 + x1) / 2) * cam.k;
    cam.y = H / 2 - ((y0 + y1) / 2) * cam.k;
    place();
  }

  new ResizeObserver(size).observe(root);
  const node = el('div.map-frame', {}, root, controls, hint);
  place();
  return {
    node, setData, pulse, setArcs, focusOn, home: () => home.click(),
    select: (kinds) => ((selected = kinds), update()),
    moment: (t, now = null) => ((until = t), (stepNow = now), update()),
  };
}
