import test from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../src/config.js';
import { ipBytes, isPrivate, truncateIp, cidrMatcher } from '../src/traffic/ip.js';
import { clientIp } from '../src/traffic/client.js';

const req = (headers, remoteAddress = '127.0.0.1') => ({ headers, socket: { remoteAddress } });

test('takes the visitor from X-Real-IP or the last forwarded entry, never from a forged first one', () => {
  config.traffic.behindProxy = true;
  assert.equal(clientIp(req({ 'x-real-ip': '213.55.1.2', 'x-forwarded-for': '6.6.6.6, 213.55.1.2' })), '213.55.1.2');
  assert.equal(clientIp(req({ 'x-forwarded-for': '6.6.6.6, 213.55.1.2' })), '213.55.1.2');
  assert.equal(clientIp(req({ 'x-forwarded-for': '6.6.6.6, 10.0.0.4' })), '127.0.0.1', 'a forged entry is not used even if ours is useless');
  assert.equal(clientIp(req({ 'x-real-ip': '145.223.80.1', 'x-forwarded-for': '6.6.6.6, 145.223.80.1' })), '145.223.80.1', 'a rented Hostinger server is a visitor like any other');
  assert.equal(clientIp(req({ 'x-real-ip': 'junk<script>', 'x-forwarded-for': 'x, 2a02:1210::1' })), '2a02:1210::1');
  assert.equal(clientIp(req({})), '127.0.0.1');
});

test('notices requests that may have gone around the CDN', () => {
  config.traffic.behindProxy = true;
  const doubtful = (headers) => { const r = req(headers); clientIp(r); return r.addressDoubtful; };
  assert.equal(doubtful({ 'x-real-ip': '213.55.1.2', 'x-forwarded-for': '6.6.6.6, 213.55.1.2' }), false);
  assert.equal(doubtful({ 'x-real-ip': '213.55.1.2', 'x-forwarded-for': '6.6.6.6' }), true);
  assert.equal(doubtful({ 'x-forwarded-for': '6.6.6.6' }), true);
  assert.equal(doubtful({}), true);
});

test('ignores proxy headers when nothing sits in front', () => {
  config.traffic.behindProxy = false;
  assert.equal(clientIp(req({ 'x-real-ip': '6.6.6.6' }, '::ffff:127.0.0.1')), '127.0.0.1');
});

test('address arithmetic', () => {
  assert.deepEqual(ipBytes('::ffff:1.2.3.4'), [1, 2, 3, 4]);
  assert.equal(ipBytes('2a02:1210::1').length, 16);
  assert.equal(truncateIp('213.55.242.67'), '213.55.242.0');
  assert.equal(truncateIp('2a02:1210:aaaa:bbbb::1'), '2a02:1210:aaaa::');
  assert.ok(['10.1.1.1', '192.168.0.1', '::1', 'fe80::1', 'fd00::1', '172.20.0.1', ''].every(isPrivate));
  assert.ok(!isPrivate('172.32.0.1') && !isPrivate('8.8.8.8') && !isPrivate('2a02:1210::1'));
  const m = cidrMatcher(['66.249.64.0/19', '2001:4860:4801::/48', '1.2.3.4/32', '10.0.0.0/9']);
  assert.ok(m('66.249.66.1') && m('2001:4860:4801:10::5') && m('1.2.3.4') && m('10.127.0.1'));
  assert.ok(!m('66.249.96.1') && !m('2001:4860:4802::1') && !m('1.2.3.5') && !m('10.128.0.1') && !m('junk'));
});
