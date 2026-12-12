'use strict';
const test = require('node:test');
const assert = require('node:assert');
const {
  ogTags, slugQuery, assertPublicUrl, decodeEntities, fmtNum
} = require('../lib/freeProviders');

test('ogTags parses both attribute orders and decodes entities', () => {
  const html = '<meta property="og:title" content="A &#064; B">' +
    '<meta content="https://x/y.jpg" property="og:image">';
  const og = ogTags(html);
  assert.strictEqual(og.title, 'A @ B');
  assert.strictEqual(og.image, 'https://x/y.jpg');
});

test('assertPublicUrl rejects private and non-http targets', () => {
  assert.throws(() => assertPublicUrl('http://127.0.0.1/admin'));
  assert.throws(() => assertPublicUrl('http://192.168.1.1/'));
  assert.throws(() => assertPublicUrl('file:///etc/passwd'));
  assert.strictEqual(assertPublicUrl('https://example.com/x').hostname, 'example.com');
});

test('slugQuery derives a search term from a stock URL', () => {
  assert.strictEqual(
    slugQuery('https://www.alamy.com/golden-retriever-puppy-image1234567.html'),
    'golden retriever puppy image');
});

test('decodeEntities and fmtNum', () => {
  assert.strictEqual(decodeEntities('a &amp; b &#x2022; c'), 'a & b • c');
  assert.strictEqual(fmtNum('97800000'), '97,800,000');
  assert.strictEqual(fmtNum(null), 'N/A');
});

test('rescued plugins load with preserved names', () => {
  const expect = {
    ttstalk: 'ttstalk', xstalk: 'xstalk', tgstalk: 'tgstalk',
    tstalk: 'thrstalk', pstalk: 'pinstalk', pies: 'pies', seo: 'seo',
    scloud: 'scloud', sora: 'sora', alamy: 'alamy', getty: 'getty',
    istock: 'istock', vidsplay: 'vidsplay', sharechat: 'sharechat',
    snackvideo: 'snack', snapchat: 'snapchat'
  };
  for (const [file, cmd] of Object.entries(expect)) {
    const p = require(`../plugins/${file}.js`);
    assert.strictEqual(p.command, cmd, file);
    assert.strictEqual(typeof p.handler, 'function', file);
  }
});
