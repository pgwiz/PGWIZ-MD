'use strict';
/** Autostatus audit regressions: fake socket, no live WhatsApp. */
const test = require('node:test');
const assert = require('node:assert');

process.env.AUTO_STATUS_VIEW_DELAY_MIN = '0';
process.env.AUTO_STATUS_VIEW_DELAY_MAX = '0';
process.env.AUTO_STATUS_REACT_DELAY_MIN = '0';
process.env.AUTO_STATUS_REACT_DELAY_MAX = '0';

const autostatus = require('../plugins/autostatus');

const key = {
    remoteJid: 'status@broadcast',
    id: 'STATUS1',
    participant: '12345678901234@lid',
    participantPn: '254700000001@s.whatsapp.net',
    fromMe: false
};

test('strategy 10 surfaces failure when both vectors fail (encryption errors)', async () => {
    const sock = {
        user: { id: '254700000009:1@s.whatsapp.net' },
        relayMessage: async () => { throw new Error('All encryptions failed'); },
        sendMessage: async () => { throw new Error('All encryptions failed'); }
    };
    await assert.rejects(() => autostatus.executeReactionStrategy(sock, 10, key, '🔥'), /encryptions/);
});

test('strategy 10 succeeds when one vector succeeds', async () => {
    const sock = {
        user: { id: '254700000009:1@s.whatsapp.net' },
        relayMessage: async () => true,
        sendMessage: async () => { throw new Error('All encryptions failed'); }
    };
    assert.strictEqual(await autostatus.executeReactionStrategy(sock, 10, key, '🔥'), true);
});

test('ignore list matches LID author via participantPn', () => {
    assert.strictEqual(autostatus.isIgnoredStatusAuthor(key, ['254700000001']), true);
    assert.strictEqual(autostatus.isIgnoredStatusAuthor(key, ['254700000002']), false);
    assert.strictEqual(autostatus.isIgnoredStatusAuthor({ participant: '254700000001:3@s.whatsapp.net' }, ['254700000001']), true);
});

test('invalid strategy from env is clamped to 1', async () => {
    process.env.AUTO_STATUS_STRATEGY = '99';
    autostatus.invalidateConfigCache();
    const cfg = await autostatus.readConfig();
    assert.strictEqual(cfg.strategy, 1);
    delete process.env.AUTO_STATUS_STRATEGY;
    autostatus.invalidateConfigCache();
});

test('history-sync append backlog is skipped, fresh notify is processed', async () => {
    const calls = { read: 0, relay: 0 };
    const sock = {
        user: { id: '254700000009:1@s.whatsapp.net', lid: '99999999999999@lid' },
        readMessages: async () => { calls.read += 1; },
        relayMessage: async () => { calls.relay += 1; return true; },
        sendMessage: async () => true
    };
    const old = {
        key: { ...key, id: 'OLD1' },
        message: { imageMessage: { caption: 'old' } },
        messageTimestamp: Math.floor(Date.now() / 1000) - 3600
    };
    await autostatus.handleStatusUpdate(sock, { type: 'append', messages: [old] });
    assert.deepStrictEqual(calls, { read: 0, relay: 0 });

    const fresh = {
        key: { ...key, id: 'FRESH1' },
        message: { imageMessage: { caption: 'new' } },
        messageTimestamp: Math.floor(Date.now() / 1000)
    };
    await autostatus.handleStatusUpdate(sock, { type: 'notify', messages: [fresh] });
    assert.strictEqual(calls.relay, 1);
});

test('own status recognised via participantPn even when participant is LID', () => {
    const sock = { user: { id: '254700000009:1@s.whatsapp.net' } };
    const msg = {
        key: { remoteJid: 'status@broadcast', id: 'OWN1', participant: '111@lid', participantPn: '254700000009@s.whatsapp.net', fromMe: false },
        message: { imageMessage: {} },
        messageTimestamp: Math.floor(Date.now() / 1000)
    };
    assert.strictEqual(autostatus.getStatusSkipReason(msg, sock, 'notify'), 'own-lid');
});

test('normalizeJid strips device suffix', () => {
    assert.strictEqual(autostatus.normalizeJid('254700000001:4@s.whatsapp.net'), '254700000001@s.whatsapp.net');
});
