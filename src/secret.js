// One random server secret, created on first use and kept in the store, so signed cookies and honeypot
// tokens stay valid across restarts (Hostinger puts idle apps to sleep). It never leaves the server.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { getKv, setKv } from './store.js';
import { log } from './util.js';

let secret = null;
let loading = null;
let retryAt = 0;

/** Load (or create) the secret. If the store is down, use a temporary one and try again next time. */
export async function ensureSecret() {
  if (secret) return secret;
  if (Date.now() < retryAt) return (fallback ||= randomBytes(32).toString('hex')); // don't make every visitor wait for a dead database
  loading ||= (async () => {
    try {
      const saved = await getKv('secret');
      if (saved?.key) return (secret = saved.key);
      const key = randomBytes(32).toString('hex');
      await setKv('secret', { key });
      return (secret = key);
    } catch (err) {
      log(`Server secret unavailable (${err.message}); using a temporary one.`);
      retryAt = Date.now() + 20e3;
      return (fallback ||= randomBytes(32).toString('hex'));
    }
  })().finally(() => (loading = null));
  return loading;
}
let fallback = null;

/** Keyed hash, base64url. Works before the secret has loaded (with the temporary key). */
export function mac(text, length = 43) {
  const key = secret || (fallback ||= randomBytes(32).toString('hex'));
  return createHmac('sha256', key).update(String(text)).digest('base64url').slice(0, length);
}

export function macMatches(text, given) {
  const want = Buffer.from(mac(text, String(given).length));
  const got = Buffer.from(String(given));
  return got.length >= 6 && want.length === got.length && timingSafeEqual(want, got);
}
