'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const market = require('../lib/marketplace');
const mediaAi = require('../lib/mediaAi');
const { sessionRows } = require('../lib/multi/dashboard');

function tmpPlugins() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pgwiz-market-'));
  const pluginsDir = path.join(root, 'plugins');
  fs.mkdirSync(pluginsDir);
  fs.mkdirSync(path.join(root, 'data'));
  return pluginsDir;
}
function fakeCatalogueFetch(code, { corrupt = false } = {}) {
  const buf = Buffer.from(code);
  const sha = market.gitBlobSha(buf);
  return async (url) => {
    if (String(url).includes('api.github.com')) {
      return { ok: true, json: async () => [{
        type: 'file', name: 'demo.js', size: buf.length, sha,
        download_url: 'https://raw.example/demo.js'
      }] };
    }
    const body = corrupt ? Buffer.from(code + '//tampered') : buf;
    return { ok: true, arrayBuffer: async () =>
      body.buffer.slice(body.byteOffset, body.byteOffset + body.length) };
  };
}

test('marketplace install verifies checksum, writes manifest, uninstall removes', async () => {
  const pluginsDir = tmpPlugins();
  market._setFetch(fakeCatalogueFetch("module.exports={command:'demo',handler(){}};"));
  const r = await market.installPlugin('demo', { pluginsDir, force: true });
  assert.equal(r.file, 'demo.js');
  assert.ok(fs.existsSync(path.join(pluginsDir, 'demo.js')));
  assert.ok(market.readManifest(pluginsDir).installed['demo.js'].sha256);
  market.uninstallPlugin('demo', { pluginsDir });
  assert.ok(!fs.existsSync(path.join(pluginsDir, 'demo.js')));
  market._setFetch(null);
});

test('marketplace refuses checksum mismatch and core-plugin uninstall', async () => {
  const pluginsDir = tmpPlugins();
  market._setFetch(fakeCatalogueFetch("module.exports={};", { corrupt: true }));
  await assert.rejects(
    market.installPlugin('demo', { pluginsDir, force: true }), /Checksum mismatch/);
  assert.ok(!fs.existsSync(path.join(pluginsDir, 'demo.js')));
  market._setFetch(null);
  assert.throws(() => market.uninstallPlugin('ai', { pluginsDir }), /core plugin/);
  assert.throws(() => market.uninstallPlugin('../evil', { pluginsDir }), /Unsafe/);
});

test('transcribe without free key fails with setup instructions', async () => {
  const saved = { ...process.env };
  delete process.env.POLLINATIONS_API_KEY; delete process.env.GROQ_API_KEY;
  try {
    await assert.rejects(mediaAi.transcribeAudio(Buffer.from('x')), /free API key/);
  } finally { Object.assign(process.env, saved); }
});

test('transcribe uses Pollinations free-key endpoint', async () => {
  process.env.POLLINATIONS_API_KEY = 'test-free-key';
  mediaAi._setFetch(async (url, opts) => {
    assert.match(String(url), /gen\.pollinations\.ai/);
    assert.equal(opts.headers.Authorization, 'Bearer test-free-key');
    return { ok: true, json: async () => ({ text: 'habari yako' }) };
  });
  try {
    const r = await mediaAi.transcribeAudio(Buffer.from('audio'));
    assert.equal(r.text, 'habari yako');
    assert.match(r.provider, /Pollinations/);
  } finally {
    mediaAi._setFetch(null); delete process.env.POLLINATIONS_API_KEY;
  }
});

test('describe falls back to AI Horde caption', async () => {
  let calls = 0;
  mediaAi._setFetch(async (url) => {
    calls++;
    if (String(url).includes('pollinations')) return { ok: false, status: 429 };
    if (String(url).includes('interrogate/async')) {
      return { ok: true, json: async () => ({ id: 'job1' }) };
    }
    return { ok: true, json: async () => ({
      state: 'done',
      forms: [{ result: { caption: 'a dog by a door' } }]
    }) };
  });
  try {
    const r = await mediaAi.describeImage(Buffer.from('img'));
    assert.equal(r.text, 'a dog by a door');
    assert.match(r.provider, /AI Horde/);
    assert.ok(calls >= 3);
  } finally { mediaAi._setFetch(null); }
});

test('dashboard rows mask numbers', () => {
  const manager = { health: () => ({
    mode: 'multi-session', healthy: true, status: 'OK',
    counts: { total: 1, open: 1 }, maxSessions: 5, rssMb: 90,
    sessions: [{
      id: 'main', displayName: 'Main', state: 'open', connected: true,
      enabled: true, pairingNumber: '254712345678',
      reconnectAttempts: 2, lastOpenAt: '2026-12-12T00:00:00Z'
    }]
  }) };
  const rows = sessionRows(manager);
  assert.equal(rows.sessions[0].number, '***678');
  assert.ok(!JSON.stringify(rows).includes('254712345678'));
});
