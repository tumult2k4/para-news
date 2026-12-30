// Where an address is and whose network it belongs to. Everything comes from offline databases shipped as
// npm packages (DB-IP City Lite, CC BY 4.0; RouteViews/DB-IP ASN), so no address ever leaves the server.
import { createRequire } from 'node:module';
import path from 'node:path';
import { ROOT } from '../config.js';
import { log } from '../util.js';
import { ipBytes } from './ip.js';
import { Mmdb } from './mmdb.js';

const FILES = {
  asn4: '@ip-location-db/asn-mmdb/asn-ipv4.mmdb',
  asn6: '@ip-location-db/asn-mmdb/asn-ipv6.mmdb',
  city4: '@ip-location-db/dbip-city-mmdb/dbip-city-ipv4.mmdb',
  city6: '@ip-location-db/dbip-city-mmdb/dbip-city-ipv6.mmdb',
};
const open = {};
const require = createRequire(import.meta.url);

/** The packages are optional: if the host skipped them, the site works and places are simply unknown. */
function database(name) {
  if (name in open) return open[name];
  const [scope, pkg, file] = FILES[name].split('/');
  const candidates = [path.join(ROOT, 'node_modules', scope, pkg, file)];
  try {
    candidates.push(path.join(path.dirname(require.resolve(`${scope}/${pkg}/package.json`)), file));
  } catch {}
  for (const candidate of candidates) {
    try {
      return (open[name] = new Mmdb(candidate));
    } catch {}
  }
  log(`Location database ${pkg} is not installed; visitors will have no ${name.startsWith('asn') ? 'network' : 'place'}.`);
  return (open[name] = null);
}

const cache = new Map();
function lookup(kind, ip) {
  const bytes = ipBytes(ip);
  if (!bytes) return null;
  const key = `${kind}|${ip}`;
  if (cache.has(key)) return cache.get(key);
  let record = null;
  try {
    record = database(`${kind}${bytes.length === 4 ? 4 : 6}`)?.get(bytes) ?? null;
  } catch {}
  if (cache.size > 20000) cache.clear();
  cache.set(key, record);
  return record;
}

/** { asn, org } or null. */
export function network(ip) {
  const r = lookup('asn', ip);
  return r ? { asn: r.autonomous_system_number, org: r.autonomous_system_organization || '' } : null;
}

/** { cc, region, city, lat, lon } or null. */
export function place(ip) {
  const r = lookup('city', ip);
  if (!r?.country_code) return null;
  return { cc: r.country_code, region: r.state1 || '', city: (r.city || '').replace(/\s*\(.*\)$/, ''), lat: Math.round(r.latitude * 10) / 10, lon: Math.round(r.longitude * 10) / 10 };
}

export const geoStatus = () => Object.fromEntries(Object.keys(FILES).map((k) => [k, database(k) ? new Date(Number(database(k).meta.build_epoch) * 1000).toISOString().slice(0, 10) : null]));

// Networks that rent out machines. People browse from access providers, so a "browser" here is suspicious.
const HOSTING_ASN = new Set([
  16509, 14618, 8987, 15169, 396982, 19527, 8075, 8068, 14061, 24940, 213230, 16276, 45102, 37963, 45090, 132203, 51167, 63949, 20940, 20473, 31898,
  9009, 60068, 212238, 60781, 28753, 30633, 59253, 12876, 197540, 47583, 136907, 55990, 135377, 13335, 54113, 36352, 53667, 62904, 40676, 46562, 8100,
  29802, 32097, 33070, 19994, 27357, 26496, 398101, 398324, 398722, 398705, 10439, 6939, 174, 202425, 204428, 208091, 210558, 211298, 48090, 57523,
  60729, 200651, 209588, 53813, 22612, 44477, 49392, 50340, 50673, 58061, 262287, 35916, 64267, 55286, 25820, 18978, 138915, 142125, 149440, 400377,
]);
const HOSTING_RE = /\b(hosting|host(ed|er|inger)?|cloud|datacenter|data ?cent(er|re)|server(s|\.)|vps|colo(cation)?|amazon|aws|google llc|microsoft|digitalocean|hetzner|ovh|linode|akamai|vultr|choopa|constant company|oracle|alibaba|tencent|huawei cloud|contabo|leaseweb|scaleway|online s\.a\.s|m247|datacamp|cdn77|cloudflare|fastly|rackspace|equinix|softlayer|ibm|ionos|1&1|godaddy|namecheap|dedipath|psychz|quadranet|colocrossing|buyvm|frantech|censys|shodan|stark industries|aeza|proton66|servers\.com|zscaler|packethub|latitude\.sh|ucloud|kamatera|upcloud|gcore|g-core|bytedance|byteplus|meta platforms|facebook|openai|anthropic|perplexity|apple inc|limestone networks|alsycon|hivelocity|worldstream|nforce|serverius|sharktech|hostwinds|interserver|dreamhost|liquid web|gthost|tzulo|netcup|fdcservers|zenlayer|clouvider|servermania)\b/i;
export const isHosting = (net) => Boolean(net) && (HOSTING_ASN.has(net.asn) || HOSTING_RE.test(net.org));
