// Vectors: draft-ietf-webbotauth-httpsig-protocol-01, appendix E.2 (Ed25519, both Signature-Agent formats).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readSignature, checkSignature, verifySignature } from '../src/traffic/signature.js';

const keys = [{ kty: 'OKP', crv: 'Ed25519', kid: 'poqkLGiymh_W0uP6PZFw-dvez3QJT5SolqXBCW38r0U', x: 'JrQLj5P_89iXES9-vFgrIy29clF9CC_oPPsw3c5D0bs' }];
const dictionaryForm = {
  'signature-agent': 'sig2="https://signature-agent.test"',
  'signature-input': 'sig2=("@authority" "signature-agent";key="sig2");created=1735689600;keyid="poqkLGiymh_W0uP6PZFw-dvez3QJT5SolqXBCW38r0U";alg="ed25519";expires=4889289600;nonce="n9p433xm+NJ3ph3upfBIGmsuwHw387YV7Q/F+6BSpGCVjYCqQw6rznNA8PVVLySrAWsv0hQtFioQb6E1YsauiA==";tag="web-bot-auth"',
  signature: 'sig2=:CGokAoY/FrPpyuzTe1Fb2kLTAH9Idw6qSFd1+D77r1firsMRCxeuLu5e6O+ek3zQgDMAzjiXtLVfqE00xnABCQ==:',
};
const stringForm = {
  'signature-agent': '"https://signature-agent.test"',
  'signature-input': 'sig2=("@authority" "signature-agent");created=1735689600;keyid="poqkLGiymh_W0uP6PZFw-dvez3QJT5SolqXBCW38r0U";alg="ed25519";expires=1735693200;nonce="e8N7S2MFd/qrd6T2R3tdfAuuANngKI7LFtKYI/vowzk4lAZYadIX6wW25MwG7DCT9RUKAJ0qVkU0mEeLElW1qg==";tag="web-bot-auth"',
  signature: 'sig2=:jdq0SqOwHdyHr9+r5jw3iYZH6aNGKijYp/EstF4RQTQdi5N5YYKrD+mCT1HA1nZDsi6nJKuHxUi/5Syp3rLWBA==:',
};
const request = (headers, authority = 'example.com') => ({ headers, authority, method: 'GET', path: '/', query: '', target: '/' });
const at = 1735689700;

test('accepts the published vectors in both header formats', () => {
  for (const headers of [dictionaryForm, stringForm]) {
    const sig = readSignature(headers);
    assert.equal(sig.agent, 'https://signature-agent.test');
    assert.equal(checkSignature(sig, request(headers), keys, at), null);
  }
});

test('finds the key by thumbprint when its kid is something else (Google does this)', () => {
  assert.equal(checkSignature(readSignature(dictionaryForm), request(dictionaryForm), [{ ...keys[0], kid: 'DYiMjA' }], at), null);
});

test('rejects expired, replayed, tampered and foreign signatures', () => {
  const sig = readSignature(stringForm);
  assert.equal(checkSignature(sig, request(stringForm), keys, 1735693201), 'expired');
  assert.equal(checkSignature(sig, request(stringForm, 'paranormaldaily.com'), keys, at), 'signature does not match');
  const moved = { ...stringForm, 'signature-agent': '"https://chatgpt.com"' };
  assert.equal(checkSignature(readSignature(moved), request(moved), keys, at), 'signature does not match');
  assert.equal(checkSignature(sig, request(stringForm), [], at), 'unknown key');
});

test('never fetches keys from an address the request names', async () => {
  const headers = { ...dictionaryForm, 'signature-agent': 'sig2="http://169.254.169.254"' };
  const verdict = await verifySignature(readSignature(headers), request(headers));
  assert.equal(verdict.status, 'unproven');
});

test('an outage or an unknown key is not proof of forgery; a wrong signature is', async () => {
  const headers = { ...dictionaryForm, 'signature-agent': 'sig2="https://chatgpt.com"' };
  const original = globalThis.fetch;
  try {
    globalThis.fetch = () => Promise.reject(new Error('offline'));
    assert.deepEqual([(await verifySignature(readSignature(headers), request(headers))).status], ['unproven']);
    globalThis.fetch = async () => new Response(JSON.stringify({ keys: [{ ...keys[0], kid: 'other', x: 'AAAA' }] }));
    assert.equal((await verifySignature(readSignature(headers), request(headers))).status, 'unproven');
    const uncovered = { ...headers, 'signature-input': headers['signature-input'].replace(' "signature-agent";key="sig2"', '') };
    assert.match((await verifySignature(readSignature(uncovered), request(uncovered))).reason, /does not cover/);
    globalThis.fetch = async () => new Response(JSON.stringify({ keys }));
    const google = { ...dictionaryForm, 'signature-agent': 'sig2="https://agent.bot.goog"' };
    assert.equal((await verifySignature(readSignature(google), request(google))).status, 'fake');
  } finally {
    globalThis.fetch = original;
  }
});

test('ignores unsigned, malformed and hostile headers', () => {
  for (const h of [{}, { signature: 'x', 'signature-input': 'x' }, { signature: 'a=:b:', 'signature-input': 'a=();tag="other"' }, { signature: 'a=:b:', 'signature-input': `a=(${'"x" '.repeat(5000)})` }]) assert.equal(readSignature(h), null);
});
