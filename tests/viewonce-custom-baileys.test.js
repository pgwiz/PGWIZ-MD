'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');

const KEY = Buffer.from('k'.repeat(32));
const stream = (txt) => (async function* () { yield Buffer.from(txt); })();

function fakeSock(loader, logs) {
  const sock = {
    ev: new EventEmitter(),
    user: { id: '254700000000:1@s.whatsapp.net' },
    sent: [],
    readCalls: [],
    receiptCalls: [],
    async sendMessage(jid, payload) { sock.sent.push({ jid, payload }); return {}; },
    async readMessages(keys) { sock.readCalls.push(keys.map(k => k.id)); },
    async sendReceipt(jid, participant, ids, type) { sock.receiptCalls.push({ ids, type }); },
  };
  const { installViewOnceCapture } = require('../lib/customBaileys');
  installViewOnceCapture(sock, {
    viewOnceLoader: loader,
    viewOnceLogger: (l) => logs.push(l),
    viewOnceRetryDelayMs: 1,
    viewOnceReceiptHoldMs: 5000,
  });
  return sock;
}

const msg = (id, remoteJid, content, extra = {}) => ({
  key: { remoteJid, id, fromMe: false, ...extra },
  message: content,
});

test('extractViewOnce unwraps V1/V2/V2Extension/ephemeral/deviceSent/documentWithCaption + flag', () => {
  const { extractViewOnce } = require('../lib/customBaileys');
  const img = { imageMessage: { url: 'https://x', mediaKey: KEY, viewOnce: true } };
  assert.equal(extractViewOnce(msg('A', '1@lid', { viewOnceMessage: { message: img } })).wrapper, 'viewOnceMessage');
  assert.equal(extractViewOnce(msg('A', '1@lid', { viewOnceMessageV2: { message: img } })).type, 'image');
  assert.equal(extractViewOnce(msg('A', '1@lid', { viewOnceMessageV2Extension: { message: { videoMessage: { directPath: '/v', mediaKey: KEY } } } })).type, 'video');
  assert.equal(extractViewOnce(msg('A', '1@lid', { ephemeralMessage: { message: { viewOnceMessageV2: { message: img } } } })).type, 'image');
  assert.equal(extractViewOnce(msg('A', '1@lid', { deviceSentMessage: { message: { viewOnceMessage: { message: { audioMessage: { url: 'https://x', mediaKey: KEY } } } } } })).type, 'audio');
  assert.equal(extractViewOnce(msg('A', '1@lid', { documentWithCaptionMessage: { message: { viewOnceMessageV2: { message: img } } } })).type, 'image');
  assert.equal(extractViewOnce(msg('A', '1@lid', img)).wrapper, 'flag');
  assert.equal(extractViewOnce(msg('A', '1@lid', { imageMessage: { url: 'https://x', mediaKey: KEY } })), null);
  assert.equal(extractViewOnce(msg('A', '1@lid', { conversation: 'hi' })), null);
});

test('early upsert capture: LID + fromMe + group, direct download first, masked logs', async () => {
  const logs = [];
  let directCalls = 0; let reuploadCalls = 0;
  const loader = {
    downloadContentFromMessage: async (media, type) => { directCalls++; assert.ok(Buffer.isBuffer(media.mediaKey)); return stream('img-' + type); },
    downloadMediaMessage: async () => { reuploadCalls++; throw new Error('must not be called'); },
  };
  const sock = fakeSock(loader, logs);
  const lid = msg('LIDVV1', '123456@lid', { viewOnceMessageV2: { message: { imageMessage: { url: 'https://secret.example/x', mediaKey: KEY.toString('base64') } } } });
  const self = msg('SELFVV1', '254700000000@s.whatsapp.net', { viewOnceMessage: { message: { videoMessage: { directPath: '/v', mediaKey: KEY } } } }, { fromMe: true });
  const group = msg('GRPVV1', '120363@g.us', { viewOnceMessageV2Extension: { message: { audioMessage: { url: 'https://x', mediaKey: KEY } } } }, { participant: '999@lid' });
  sock.ev.emit('messages.upsert', { type: 'notify', messages: [lid, self, group] });
  const a = await sock.getViewOnceMedia('LIDVV1', '123456@lid');
  const b = await sock.getViewOnceMedia('SELFVV1');
  const c = await sock.getViewOnceMedia('GRPVV1', '120363@g.us');
  assert.equal(a.buffer.toString(), 'img-image');
  assert.equal(b.buffer.toString(), 'img-video');
  assert.equal(c.buffer.toString(), 'img-audio');
  assert.equal(directCalls, 3);
  assert.equal(reuploadCalls, 0);
  assert.ok(logs.some(l => l.includes('stage=seen') && l.includes('chat=lid') && l.includes('url=true') && l.includes('mediaKey=true')));
  assert.ok(logs.some(l => l.includes('fromMe=true')));
  assert.ok(logs.some(l => l.includes('stage=downloaded') && l.includes('bytes=9')));
  assert.ok(!logs.join('\n').includes('secret.example'), 'logs must not contain media urls');
});

test('read receipt held until pending capture settles; delivery receipt not held', async () => {
  const logs = [];
  let release;
  const gate = new Promise(r => { release = r; });
  const loader = { downloadContentFromMessage: async () => { await gate; return stream('slow'); } };
  const sock = fakeSock(loader, logs);
  sock.ev.emit('messages.upsert', { type: 'notify', messages: [
    msg('HOLD1', '1@s.whatsapp.net', { viewOnceMessageV2: { message: { imageMessage: { url: 'https://x', mediaKey: KEY } } } })
  ] });
  let readDone = false;
  const readP = sock.readMessages([{ remoteJid: '1@s.whatsapp.net', id: 'HOLD1' }]).then(() => { readDone = true; });
  await sock.sendReceipt('1@s.whatsapp.net', null, ['HOLD1'], 'inactive'); // delivery: immediate
  await new Promise(r => setTimeout(r, 30));
  assert.equal(readDone, false, 'read receipt must wait for capture');
  assert.deepEqual(sock.receiptCalls, [{ ids: ['HOLD1'], type: 'inactive' }]);
  release();
  await readP;
  assert.equal(readDone, true);
  assert.deepEqual(sock.readCalls, [['HOLD1']]);
  assert.equal((await sock.getViewOnceMedia('HOLD1')).buffer.toString(), 'slow');
});

test('404 direct -> reupload via updateMediaMessage; transient error retries direct', async () => {
  const logs = [];
  let calls = 0;
  const loader = {
    downloadContentFromMessage: async (media) => {
      calls++;
      if (String(media.url).includes('expired')) { const e = new Error('gone'); e.output = { statusCode: 410 }; throw e; }
      return stream('fresh');
    },
  };
  const sock = fakeSock(loader, logs);
  sock.updateMediaMessage = async (m) => ({
    key: m.key,
    message: { viewOnceMessageV2: { message: { imageMessage: { url: 'https://x/fresh', mediaKey: KEY } } } },
  });
  const entry = await sock.captureViewOnce(
    msg('EXP1', '1@lid', { viewOnceMessageV2: { message: { imageMessage: { url: 'https://x/expired', mediaKey: KEY } } } }));
  assert.equal(entry.buffer.toString(), 'fresh');
  assert.ok(logs.some(l => l.includes('stage=reupload')));

  let n = 0;
  const sock2 = fakeSock({
    downloadContentFromMessage: async () => { n++; if (n === 1) throw new Error('socket hangup'); return stream('retry-ok'); },
  }, []);
  const e2 = await sock2.captureViewOnce(
    msg('RET1', '1@lid', { viewOnceMessage: { message: { imageMessage: { url: 'https://x', mediaKey: KEY } } } }));
  assert.equal(e2.buffer.toString(), 'retry-ok');
  assert.equal(n, 2);
});

test('history.set capture + cache bounds prune oldest', async () => {
  const logs = [];
  const loader = { downloadContentFromMessage: async () => stream('x'.repeat(10)) };
  const sock = fakeSock(loader, logs);
  sock.ev.emit('messaging-history.set', { messages: [
    msg('HIST1', '1@lid', { viewOnceMessageV2: { message: { imageMessage: { url: 'https://x', mediaKey: KEY } } } })
  ] });
  assert.equal((await sock.getViewOnceMedia('HIST1')).buffer.length, 10);
  for (let i = 0; i < 105; i++) {
    await sock.captureViewOnce(msg('B' + i, '1@lid',
      { viewOnceMessageV2: { message: { imageMessage: { url: 'https://x', mediaKey: KEY } } } }));
  }
  const stats = sock.viewOnceCacheStats();
  assert.ok(stats.entries <= 100, `entries ${stats.entries} <= 100`);
  assert.equal(await sock.getViewOnceMedia('HIST1'), null, 'oldest pruned');
});

test('antivv saves fromMe view-once via capture cache; .vv quoted hits cache', async () => {
  const logs = [];
  const loader = { downloadContentFromMessage: async () => stream('selfimg') };
  const sock = fakeSock(loader, logs);
  const selfMsg = msg('ANTIVVSELF1', '254700000000@s.whatsapp.net',
    { viewOnceMessageV2: { message: { imageMessage: { url: 'https://x', mediaKey: KEY, caption: 'me' } } } },
    { fromMe: true });
  sock.ev.emit('messages.upsert', { type: 'notify', messages: [selfMsg] });
  const antivv = require('../plugins/antivv');
  assert.equal(await antivv.saveViewOnce(sock, selfMsg), true);
  assert.equal(sock.sent.length, 1);
  assert.equal(sock.sent[0].payload.image.toString(), 'selfimg');
  // second call: seen, no duplicate send
  assert.equal(await antivv.saveViewOnce(sock, selfMsg), false);
  assert.equal(sock.sent.length, 1);

  // .vv reply with stripped quoted copy resolves from capture cache
  const vv = require('../plugins/viewonce');
  const cmd = {
    key: { remoteJid: '254700000000@s.whatsapp.net', id: 'CMD9', fromMe: true },
    message: { extendedTextMessage: { text: '.vv', contextInfo: {
      stanzaId: 'ANTIVVSELF1', participant: '254700000000@s.whatsapp.net',
      quotedMessage: { imageMessage: { viewOnce: true } },
    } } },
  };
  await vv.handler(sock, cmd, [], { chatId: '254700000000@s.whatsapp.net', invokedCmd: 'vv' });
  assert.equal(sock.sent.length, 2);
  assert.equal(sock.sent[1].payload.image.toString(), 'selfimg');
});

test('decorateSocket installs capture + receipt hold (all sessions)', async () => {
  const { EventEmitter: EE } = require('events');
  const logs = [];
  const sock = {
    ev: new EE(),
    user: { id: '254700000000:1@s.whatsapp.net' },
    async sendMessage() { return {}; },
    async readMessages() { sock._read = true; },
  };
  const { decorateSocket } = require('../lib/customBaileys');
  decorateSocket(sock, {
    viewOnceLoader: { downloadContentFromMessage: async () => stream('decorated') },
    viewOnceLogger: (l) => logs.push(l),
    viewOnceRetryDelayMs: 1,
  });
  assert.equal(typeof sock.captureViewOnce, 'function');
  assert.equal(typeof sock.getViewOnceMedia, 'function');
  sock.ev.emit('messages.upsert', { type: 'notify', messages: [
    msg('DEC1', '777@lid', { viewOnceMessageV2: { message: { imageMessage: { url: 'https://x', mediaKey: KEY } } } })
  ] });
  assert.equal((await sock.getViewOnceMedia('DEC1', '777@lid')).buffer.toString(), 'decorated');
});
