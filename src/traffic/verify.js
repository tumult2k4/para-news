// Is a bot who it says it is? Operators publish the address ranges or host names their crawlers use.
import dns from 'node:dns/promises';
import { cidrMatcher } from './ip.js';

const DAY = 864e5;
const ranges = new Map(); // url -> { at, match, pending }

/** Collect every CIDR in a published list, whatever its exact shape. */
function cidrsIn(value, out = []) {
  if (typeof value === 'string') {
    if (/^[0-9a-f:.]+(\/\d{1,3})?$/i.test(value) && /[.:]/.test(value)) out.push(value);
  } else if (value && typeof value === 'object') for (const v of Object.values(value)) cidrsIn(v, out);
  return out;
}

async function matcher(url) {
  const known = ranges.get(url);
  if (known?.match && Date.now() - known.at < DAY) return known.match;
  if (known?.pending) return known.pending;
  if (known && Date.now() - known.at < 10 * 60e3) return known.match || null; // failed recently
  const pending = (async () => {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(8000), headers: { 'User-Agent': 'ParanormalDaily/1.0 (+https://paranormaldaily.com/about)' } });
      if (!res.ok) throw new Error(String(res.status));
      const text = await res.text();
      const list = /^\s*[[{]/.test(text) ? cidrsIn(JSON.parse(text)) : text.split(/\s+/).filter((l) => /^[0-9a-f:.]+(\/\d{1,3})?$/i.test(l) && /[.:]/.test(l));
      if (!list.length) throw new Error('empty');
      const match = cidrMatcher(list);
      ranges.set(url, { at: Date.now(), match });
      return match;
    } catch {
      ranges.set(url, { at: Date.now() - (known?.match ? DAY - 3600e3 : 0), match: known?.match || null });
      return known?.match || null;
    }
  })();
  ranges.set(url, { ...known, at: known?.at || Date.now(), pending });
  return pending;
}

const timeout = (promise, ms) => Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms).unref())]);

/** Does the address carry one of these host names, confirmed in both directions? undefined: DNS gave no clear answer. */
async function namedLike(ip, hosts) {
  let names;
  try {
    names = await timeout(dns.reverse(ip), 3000);
  } catch (err) {
    return err.code === 'ENOTFOUND' || err.code === 'ENODATA' ? false : undefined;
  }
  let answer = false;
  for (const name of names.map((n) => n.toLowerCase()).filter((n) => hosts.some((h) => n.endsWith(h))).slice(0, 3)) {
    try {
      const back = await timeout(ip.includes(':') ? dns.resolve6(name) : dns.resolve4(name), 3000);
      if (back.includes(ip)) return true;
    } catch {
      answer = undefined; // the right name, but nothing behind it: some genuine Baidu addresses are like that
    }
  }
  return answer;
}

const verdicts = new Map();
/** true: confirmed, false: refuted, null: cannot tell (nothing published, a list known to be incomplete, or no answer). */
export async function verifyBot(entry, ip) {
  const lists = [].concat(entry.ranges || []);
  const hosts = entry.rdns || [];
  if (!lists.length && !hosts.length) return null;
  const key = `${entry.name}|${ip}`;
  if (verdicts.has(key)) return verdicts.get(key);
  let checked = false;
  let result = null;
  for (const url of lists) {
    const match = await matcher(url);
    if (match) checked = true;
    if (match?.(ip)) result = true;
  }
  if (result !== true && hosts.length) {
    const named = await namedLike(ip, hosts);
    if (named !== undefined) checked = true;
    if (named) result = true;
  }
  if (result !== true) result = checked && entry.strict ? false : null;
  if (verdicts.size > 20000) verdicts.clear();
  if (result !== null) verdicts.set(key, result);
  return result;
}
