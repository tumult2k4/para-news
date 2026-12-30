// The Wire Room: a small maze of generated pages behind links that only software sees. How deep a visitor
// goes, and how fast, says a lot about what it is. Pages are tiny, always the same for the same address,
// openly labelled as fiction, and end after a few levels: it watches crawlers, it doesn't trap or slow them.
import { createHash } from 'node:crypto';

export const MAX_DEPTH = 10;
const PLACES = ['harbour', 'lighthouse', 'orchard', 'quarry', 'observatory', 'viaduct', 'reservoir', 'chapel', 'aerodrome', 'tannery', 'saltworks', 'signal-box', 'boathouse', 'cinema', 'greenhouse', 'weighbridge'];
const THINGS = ['lights', 'footprints', 'humming', 'letters', 'shadows', 'clocks', 'bells', 'doors', 'mirrors', 'radios', 'lanterns', 'whistling', 'ladders', 'maps', 'gulls', 'keys'];
const TIMES = ['before-dawn', 'at-noon', 'after-midnight', 'on-sunday', 'in-the-fog', 'at-low-tide', 'in-november', 'at-dusk'];
const SENTENCES = [
  (r) => `The caretaker of the ${r(PLACES)} counted the ${r(THINGS)} twice and wrote down a different number each time.`,
  (r) => `Nobody at the ${r(PLACES)} would say who had moved the ${r(THINGS)}, only that it had been done politely.`,
  (r) => `A telegram arrived about ${r(THINGS)} near the ${r(PLACES)}; the telegraph office has no record of sending it.`,
  (r) => `Our correspondent waited at the ${r(PLACES)} until the ${r(THINGS)} stopped, and then for some time afterwards.`,
  (r) => `The ${r(PLACES)} was found locked from the inside, with the ${r(THINGS)} arranged by size.`,
  (r) => `Two witnesses described the ${r(THINGS)} in identical words, although they have never met.`,
  (r) => `The parish newsletter mentions ${r(THINGS)} at the ${r(PLACES)} every eleven years, and then apologizes.`,
];

/** A picker that always makes the same choices for the same seed. */
function chooser(seed) {
  let bytes = createHash('sha256').update(seed).digest();
  let i = 0;
  return (list) => {
    if (i >= bytes.length) [bytes, i] = [createHash('sha256').update(bytes).digest(), 0];
    return list[bytes[i++] % list.length];
  };
}

/** The page at a position in the maze: { title, sentences, links }. */
export function wirePage(steps) {
  const pick = chooser(`wire|${steps.join('/')}`);
  const title = steps.length ? steps.at(-1).replaceAll('-', ' ') : 'unfiled dispatches';
  const sentences = Array.from({ length: 4 }, () => pick(SENTENCES)(pick).replaceAll('-', ' '));
  const links = steps.length >= MAX_DEPTH ? [] : [...new Set(Array.from({ length: 6 }, () => `${pick(THINGS)}-${pick(['at', 'near', 'under', 'behind'])}-the-${pick(PLACES)}-${pick(TIMES)}`))];
  return { title: title[0].toUpperCase() + title.slice(1), sentences, links };
}
