// Printing with a made-up wire and a made-up Claude: a good edition is never replaced by a worse one.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paper-'));
Object.assign(process.env, { DB_HOST: '', DATA_DIR: dir, ANTHROPIC_API_KEY: 'made-up-key', ANTHROPIC_AUTH_TOKEN: '' });
let claude;
const answer = (json) => new Response(JSON.stringify({ id: 'm', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5', stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: 'text', text: JSON.stringify(json) }] }), { status: 200, headers: { 'content-type': 'application/json' } });
const refuse = (status, type, message) => new Response(JSON.stringify({ type: 'error', error: { type, message } }), { status, headers: { 'content-type': 'application/json', 'x-should-retry': 'false' } });
globalThis.fetch = async (input, init) => {
  const url = String(input?.url || input);
  if (url.startsWith('https://api.anthropic.com')) {
    const editor = /"briefs"/.test(String(init.body));
    return claude(editor);
  }
  const host = new URL(url).host;
  const items = [1, 2].map((n) => `<item><title>Lights over ${host} ${n}</title><link>https://${host}/story-${n}</link><pubDate>${new Date(Date.now() - n * 3600e3).toUTCString()}</pubDate><description>${'Witnesses saw a light above the lake and nobody can say what it was. '.repeat(6)}</description></item>`).join('');
  return new Response(`<?xml version="1.0"?><rss version="2.0"><channel><title>x</title>${items}</channel></rss>`, { status: 200, headers: { 'content-type': 'application/rss+xml' } });
};
const editor = () => answer({ lead: 0, articles: [0, 1, 2, 3].map((index) => ({ index, section: 'skies' })), briefs: [], weather: 'Fog.', omen: 'Crows.' });
let headline = 0;
const writer = () => answer({ skip: false, skip_reason: '', kicker: 'SIGHTING', headline: `Written Story ${++headline}`, deck: 'Deck.', dateline: 'Basel', paragraphs: ['One.', 'Two.'], weirdness: 3 });

const { runEdition } = await import('../src/pipeline.js');
const { loadStatus, loadEdition } = await import('../src/store.js');
after(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  setTimeout(() => process.exit(), 50).unref();
});

test('no credit, or writers that fail: the good edition stays', async () => {
  claude = (isEditor) => (isEditor ? editor() : writer());
  const good = await runEdition({ force: true });
  assert.ok(good.ai.used && good.articles.every((a) => a.aiWritten));

  for (const [name, reply] of [
    ['no credit', () => refuse(400, 'invalid_request_error', 'Your credit balance is too low to access the Anthropic API.')],
    ['writers refused', (isEditor) => (isEditor ? editor() : refuse(401, 'authentication_error', 'invalid x-api-key'))],
    ['writers overloaded', (isEditor) => (isEditor ? editor() : refuse(529, 'overloaded_error', 'Overloaded'))],
  ]) {
    claude = reply;
    await runEdition({ force: true });
    const now = await loadEdition(good.date);
    assert.deepEqual(now.articles.map((a) => a.headline), good.articles.map((a) => a.headline), name);
    const status = await loadStatus();
    assert.equal(status.lastRunOk, false, name);
    assert.equal(Boolean(status.aiRejectedKey), name !== 'writers overloaded', name);
    assert.match(status.lastError, /Kept the edition already printed/, name);
  }
});

test('a smaller edition is fine as long as Claude wrote it', async () => {
  claude = (isEditor) => (isEditor ? answer({ lead: 0, articles: [{ index: 0, section: 'skies' }], briefs: [], weather: 'Fog.', omen: 'Crows.' }) : writer());
  const small = await runEdition({ force: true });
  assert.deepEqual([small.articles.length, (await loadStatus()).lastRunOk], [1, true]);
});

test('reprints keep one entry per old address', async () => {
  claude = (isEditor) => (isEditor ? editor() : writer());
  for (let i = 0; i < 3; i++) await runEdition({ force: true });
  claude = (isEditor) => (isEditor ? editor() : answer({ skip: false, skip_reason: '', kicker: 'K', headline: 'Always the Same', deck: '', dateline: '', paragraphs: ['One.'], weirdness: 1 }));
  for (let i = 0; i < 3; i++) await runEdition({ force: true });
  const { retired } = await loadEdition((await loadStatus()).lastEdition);
  assert.ok(retired.length >= 12);
  assert.equal(new Set(retired.map((a) => a.slug)).size, retired.length);
});
