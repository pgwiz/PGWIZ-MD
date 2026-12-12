'use strict';
const test = require('node:test');
const assert = require('node:assert');
const ai = require('../lib/aiProviders');

function jsonRes(obj, status = 200) {
  return {
    ok: status >= 200 && status < 300, status,
    headers: { get: () => 'application/json' },
    json: async () => obj,
    arrayBuffer: async () => new ArrayBuffer(0)
  };
}

test('chatText uses Pollinations first', async () => {
  ai._setFetch(async (url) => {
    assert.match(url, /text\.pollinations\.ai/);
    return jsonRes({ choices: [{ message: { content: 'hello there' } }] });
  });
  const r = await ai.chatText('hi');
  assert.strictEqual(r.text, 'hello there');
  assert.match(r.provider, /Pollinations/);
  ai._setFetch(null);
});

test('chatText falls back to AI Horde when Pollinations free limit hits', async () => {
  const seen = [];
  ai._setFetch(async (url) => {
    seen.push(url);
    if (url.includes('pollinations')) return jsonRes({ error: 'FREE_LIMIT' }, 402);
    if (url.endsWith('/generate/text/async')) return jsonRes({ id: 'job1' });
    if (url.includes('/generate/text/status/job1')) {
      return jsonRes({ done: true, generations: [{ text: 'horde reply' }] });
    }
    throw new Error('unexpected ' + url);
  });
  const r = await ai.chatText('hi', { history: [{ role: 'user', content: 'earlier' }] });
  assert.strictEqual(r.text, 'horde reply');
  assert.match(r.provider, /AI Horde/);
  assert.strictEqual(seen.length, 3);
  ai._setFetch(null);
});

test('chatText throws a friendly error when all providers fail', async () => {
  ai._setFetch(async () => jsonRes({}, 503));
  await assert.rejects(() => ai.chatText('hi'), /Free AI providers busy/);
  ai._setFetch(null);
});

test('generateImage falls back Pollinations -> AI Horde', async () => {
  const png = Buffer.alloc(2000, 7);
  ai._setFetch(async (url) => {
    if (url.includes('pollinations')) return jsonRes({}, 429);
    if (url.endsWith('/generate/async')) return jsonRes({ id: 'img1' });
    if (url.includes('/generate/status/img1')) {
      return jsonRes({ done: true, generations: [{ img: png.toString('base64') }] });
    }
    throw new Error('unexpected ' + url);
  });
  const r = await ai.generateImage('a cat');
  assert.strictEqual(r.buffer.length, 2000);
  assert.match(r.provider, /AI Horde/);
  ai._setFetch(null);
});

test('ttsChunks respects the 180-char Google limit and caps total', () => {
  const chunks = ai.ttsChunks('Hello world, this is a test. '.repeat(100));
  assert.ok(chunks.length > 1);
  for (const c of chunks) assert.ok(c.length <= 180, `chunk ${c.length}`);
  assert.ok(chunks.join(' ').length <= ai.MAX_TTS_CHARS + chunks.length);
  assert.deepStrictEqual(ai.ttsChunks(''), []);
  assert.deepStrictEqual(ai.ttsChunks('short'), ['short']);
});

test('fetchTts concatenates chunk audio', async () => {
  let calls = 0;
  ai._setFetch(async (url) => {
    calls++;
    assert.match(url, /translate_tts/);
    const q = decodeURIComponent(new URL(url).searchParams.get('q'));
    assert.ok(q.length <= 180);
    return {
      ok: true, status: 200, headers: { get: () => 'audio/mpeg' },
      arrayBuffer: async () => Buffer.alloc(500, calls).buffer
    };
  });
  const buf = await ai.fetchTts('Sentence one is here. '.repeat(30), 'en');
  assert.ok(calls >= 3);
  assert.strictEqual(buf.length, calls * 500);
  ai._setFetch(null);
});

test('ChatMemory TTL, turn cap and entry cap', () => {
  const m = new ai.ChatMemory({ ttlMs: 1000, maxTurns: 4, maxEntries: 2 });
  m.push('a', 'q1', 'r1', 0);
  m.push('a', 'q2', 'r2', 100);
  m.push('a', 'q3', 'r3', 200);
  assert.strictEqual(m.get('a', 300).length, 4); // capped, oldest dropped
  assert.strictEqual(m.get('a', 300)[0].content, 'q2');
  assert.deepStrictEqual(m.get('a', 5000), []); // TTL expired
  m.push('x', 'q', 'r', 0); m.push('y', 'q', 'r', 0); m.push('z', 'q', 'r', 0);
  assert.deepStrictEqual(m.get('x', 0), []); // evicted over entry cap
  assert.strictEqual(m.get('z', 0).length, 2);
});

test('checkCooldown blocks repeat use then allows', () => {
  assert.strictEqual(ai.checkCooldown('t:u1', 8000, 100000), 0);
  assert.strictEqual(ai.checkCooldown('t:u1', 8000, 101000), 7);
  assert.strictEqual(ai.checkCooldown('t:u1', 8000, 109000), 0);
});

test('AI plugins load with preserved names, no paid providers wired', () => {
  const fs = require('fs');
  const expect = { ai: 'ai', imagine: 'imagine', tts: 'tts', translate: 'translate', summarize: 'summarize' };
  for (const [file, cmd] of Object.entries(expect)) {
    const p = require(`../plugins/${file}.js`);
    assert.strictEqual(p.command, cmd, file);
    assert.strictEqual(typeof p.handler, 'function', file);
    const src = fs.readFileSync(require.resolve(`../plugins/${file}.js`), 'utf8');
    assert.doesNotMatch(src, /api\.openai\.com|api\.deepseek\.com|generativelanguage/, file);
  }
  const aiPlugin = require('../plugins/ai.js');
  for (const a of ['gpt', 'gemini', 'deepseek', 'claude', 'copilot', 'chat', 'ask']) {
    assert.ok(aiPlugin.aliases.includes(a), a);
  }
});
