// A cast of visitors for the tests: each sends the headers its real counterpart sends.
export const CHROME = {
  'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36',
  accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8', 'accept-language': 'de-CH,de;q=0.9,en;q=0.8', 'accept-encoding': 'gzip, deflate, br, zstd',
  'sec-ch-ua': '"Chromium";v="156", "Google Chrome";v="156", "Not?A_Brand";v="24"', 'sec-ch-ua-mobile': '?0', 'sec-ch-ua-platform': '"Windows"',
  'sec-fetch-site': 'none', 'sec-fetch-mode': 'navigate', 'sec-fetch-user': '?1', 'sec-fetch-dest': 'document', 'upgrade-insecure-requests': '1',
};
export const bot = (ua, more = {}) => ({ 'user-agent': ua, accept: '*/*', ...more });
export const IP = { swisscom: '213.55.242.10', gptbot: '20.171.206.5', aws: '3.88.1.9', hetzner: '95.216.1.20', comcast: (n) => `73.${100 + n}.12.${n + 1}` };

/**
 * What Hostinger's CDN makes of a request, as measured on the live site on 2026-12-30: it names the visitor twice,
 * adds a port that is different every time, and replaces Accept-Encoding with its own.
 */
let port = 50000;
export const throughCdn = (ip, headers) => ({
  ...headers, 'accept-encoding': /br/.test(headers['accept-encoding'] || '') ? 'gzip,br' : 'gzip', 'x-forwarded-proto': 'https', 'x-real-ip': ip, 'x-real-port': String(port++),
  'x-forwarded-for': `6.6.6.6, ${ip},${ip}`, 'x-forwarded-port': '443', 'x-port': '443', 'x-lscache': '1',
});

/** A client bound to one address. */
export function visitor(base, ip, headers) {
  const go = async (path, init = {}) => {
    const res = await fetch(base + path, { redirect: 'manual', ...init, headers: throughCdn(ip, { ...headers, ...init.headers }) });
    return { status: res.status, text: await res.text(), headers: res.headers };
  };
  const pageOf = (html) => /data-page="([^"]+)"/.exec(html)?.[1];
  return {
    go, pageOf,
    signal: (html, extra = {}) => go('/signal', { method: 'POST', body: JSON.stringify({ t: pageOf(html), w: false, ...extra }) }),
    post: (path, body, type = 'application/json') => go(path, { method: 'POST', body, headers: { 'content-type': type } }),
  };
}
