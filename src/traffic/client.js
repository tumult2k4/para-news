// The visitor's real address behind Hostinger's CDN.
import net from 'node:net';
import { config } from '../config.js';
import { isPrivate } from './ip.js';

const clean = (v) => String(v || '').trim().replace(/^\[|\]$/g, '').replace(/^::ffff:(?=\d+\.)/i, '');
const forwarded = (req) => String(req.headers['x-forwarded-for'] || '').split(',').map(clean);

/** Every address the request claims to have passed through, nearest to us last. */
export function addressChain(req) {
  return [...forwarded(req), clean(req.headers['x-real-ip']), clean(req.socket?.remoteAddress)].filter((ip) => net.isIP(ip));
}

/**
 * Hostinger's CDN names the visitor in X-Real-IP and appends the same address as the last X-Forwarded-For
 * entry. Earlier entries are whatever the client typed and are never used. Without a proxy in front (local
 * development) the socket address is the truth and headers are ignored.
 */
export function clientIp(req) {
  if (req.clientAddress) return req.clientAddress;
  const socket = clean(req.socket?.remoteAddress);
  let ip = socket;
  if (config.traffic.behindProxy) {
    const usable = (h) => net.isIP(h) && !isPrivate(h);
    const real = clean(req.headers['x-real-ip']);
    const last = forwarded(req).at(-1);
    ip = usable(real) ? real : usable(last) ? last : socket;
    // The CDN sets both alike. If they differ or are missing, the request may have gone around it with made-up headers.
    req.addressDoubtful = !usable(real) || real !== last;
  }
  return (req.clientAddress = ip || 'unknown');
}
