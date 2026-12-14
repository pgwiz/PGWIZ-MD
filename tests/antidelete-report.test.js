'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

process.env.ANTIDELETE = 'true';
const antidelete = require('../plugins/antidelete');
const { extractContent, unwrapMessage, identityLabel, messageStore } = antidelete._internals;

function mockSock(sent) {
  return {
    user: { id: '254700000001:5@s.whatsapp.net', lid: '111222333@lid' },
    authState: { creds: { me: { id: '254700000001:5@s.whatsapp.net' } } },
    signalRepository: { lidMapping: { getPNForLID: async (lid) => lid === '33071399215245@lid' ? '254712345678@s.whatsapp.net' : null } },
    groupMetadata: async () => ({ subject: 'Test Group', participants: [{ id: '33071399215245@lid', lid: '33071399215245@lid', phoneNumber: '254712345678@s.whatsapp.net' }] }),
    sendMessage: async (jid, payload) => { sent.push({ jid, payload }); }
  };
}
const revoke = (id, chat, participant) => ({
  key: { remoteJid: chat, participant, id: 'REV' + id },
  message: { protocolMessage: { type: 0, key: { id, remoteJid: chat, participant } } }
});

test('extracts text from wrappers and non-text shapes', () => {
  assert.equal(extractContent(unwrapMessage({ message: { ephemeralMessage: { message: { conversation: 'hi there' } } } }).inner).content, 'hi there');
  assert.equal(extractContent({ documentMessage: { fileName: 'a.pdf', caption: 'read' } }).content, 'a.pdf — read');
  assert.equal(extractContent({ pollCreationMessage: { name: 'Lunch?', options: [{ optionName: 'Rice' }] } }).content, 'Lunch?\n• Rice');
  assert.equal(extractContent({ locationMessage: { name: 'Office', degreesLatitude: -1.2, degreesLongitude: 36.8 } }).typeLabel, 'location');
  assert.equal(unwrapMessage({ message: { viewOnceMessageV2: { message: { imageMessage: {} } } } }).isViewOnce, true);
});

test('identity label never repeats a raw LID as a number', () => {
  assert.equal(identityLabel({ name: 'Amina', pnJid: '254712345678@s.whatsapp.net', jid: '33071399215245@lid' }), 'Amina (+254712345678)');
  assert.equal(identityLabel({ name: '', pnJid: null, jid: '33071399215245@lid' }), 'Unknown (hidden number)');
});

test('deleted text is quoted once, LID resolved to phone, no repetition', async () => {
  const sent = [];
  const sock = mockSock(sent);
  await antidelete.storeMessage(sock, {
    key: { id: 'MSG1', remoteJid: '120363@g.us', participant: '33071399215245@lid' },
    pushName: 'Amina', messageTimestamp: 1765700000,
    message: { ephemeralMessage: { message: { conversation: 'secret plan' } } }
  });
  await antidelete.handleMessageRevocation(sock, revoke('MSG1', '120363@g.us', '33071399215245@lid'));
  assert.equal(sent.length, 1);
  const text = sent[0].payload.text;
  assert.match(text, /From:\* Amina \(\+254712345678\)/);
  assert.match(text, /> secret plan/);
  assert.match(text, /Group:\* Test Group/);
  assert.doesNotMatch(text, /33071399215245/);
  assert.doesNotMatch(text, /Deleted By|Number:/);
  assert.deepEqual(sent[0].payload.mentions, ['254712345678@s.whatsapp.net']);
});

test('deleted document is attached with report as caption', async () => {
  const sent = [];
  const sock = mockSock(sent);
  const file = path.join(__dirname, '..', 'tmp', 'MSG2.pdf');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '%PDF-test');
  messageStore.set('254712345678@s.whatsapp.net:MSG2', {
    content: 'report.pdf — Q4', mediaType: 'document', mediaPath: file, typeLabel: 'document',
    mimetype: 'application/pdf', fileName: 'report.pdf', sender: '254712345678@s.whatsapp.net',
    senderAltJids: [], pushName: 'Amina', chatJid: '254712345678@s.whatsapp.net', group: null, sentAt: Date.now()
  });
  await antidelete.handleMessageRevocation(sock, revoke('MSG2', '254712345678@s.whatsapp.net', '254712345678@s.whatsapp.net'));
  assert.equal(sent.length, 1);
  assert.ok(sent[0].payload.document);
  assert.equal(sent[0].payload.fileName, 'report.pdf');
  assert.match(sent[0].payload.caption, /> report\.pdf — Q4/);
  assert.equal(fs.existsSync(file), false);
});

test('admin deleting another member shows both, once each', async () => {
  const sent = [];
  const sock = mockSock(sent);
  messageStore.set('120363@g.us:MSG3', {
    content: 'spam link', mediaType: '', mediaPath: '', typeLabel: 'text',
    sender: '254712345678@s.whatsapp.net', senderAltJids: [], pushName: 'Amina',
    chatJid: '120363@g.us', group: '120363@g.us', sentAt: Date.now()
  });
  await antidelete.handleMessageRevocation(sock, revoke('MSG3', '120363@g.us', '254799999999@s.whatsapp.net'));
  const text = sent[0].payload.text;
  assert.match(text, /From:\* Amina \(\+254712345678\)/);
  assert.match(text, /Deleted by:\* @254799999999/);
  assert.match(text, /> spam link/);
});
