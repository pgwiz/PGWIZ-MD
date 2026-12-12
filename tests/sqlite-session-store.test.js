'use strict';
// Regression: normalizeBinaryFields converted legacy session pubKey/privKey
// base64 strings to Buffers (mutating the cached object in place), so every
// encrypt failed SessionNotFound on the SQLite store while a file store sent
// fine (live 2026-12-12). Session/sender-key values must round-trip verbatim.
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.DB_URL = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pgwiz-sqlite-')), 'auth.db');
delete process.env.MONGO_URL; delete process.env.MONGODB_URI;
delete process.env.MONGO_URI; delete process.env.MONGODB_URL;
delete process.env.FORCE_FRESH_SESSION;

const test = require('node:test');
const assert = require('node:assert');
const pino = require('pino');
const logger = pino({ level: 'silent' });
const loader = require('../lib/baileys/loader');
const { useSQLiteAuthState, repairLegacyRecordBuffers, RAW_KEY_TYPES } = require('../lib/sqliteAuthState');

const JID = '254700000018@s.whatsapp.net';

async function makeRepo(state) {
    const { makeLibSignalRepository } = await import('@whiskeysockets/baileys/lib/Signal/libsignal.js');
    const keys = loader.addTransactionCapability(
        loader.makeCacheableSignalKeyStore(state.keys, logger), logger,
        { maxCommitRetries: 10, delayBetweenTriesMs: 3000 });
    return makeLibSignalRepository({ creds: state.creds, keys }, logger, async () => null);
}

test('session/sender-key are raw (never normalized)', () => {
    assert.ok(RAW_KEY_TYPES.has('session'));
    assert.ok(RAW_KEY_TYPES.has('sender-key'));
});

test('repair converts corrupted Buffer pubKey/privKey back to base64 strings', () => {
    const rec = { _sessions: { abc: { currentRatchet: { ephemeralKeyPair: {
        pubKey: Buffer.alloc(33, 1), privKey: Buffer.alloc(32, 2) } } } }, version: 'v1' };
    repairLegacyRecordBuffers(rec);
    const kp = rec._sessions.abc.currentRatchet.ephemeralKeyPair;
    assert.strictEqual(typeof kp.pubKey, 'string');
    assert.strictEqual(typeof kp.privKey, 'string');
});

test('inject + encrypt through SQLite store (bot chain) succeeds', async () => {
    const { state } = await useSQLiteAuthState();
    state.creds.me = { id: '254700000018:64@s.whatsapp.net' };
    const repo = await makeRepo(state);
    const identity = loader.Curve.generateKeyPair();
    const preKey = loader.Curve.generateKeyPair();
    const signedPreKey = loader.Curve.generateKeyPair();
    await repo.injectE2ESession({ jid: JID, session: {
        registrationId: 1234,
        identityKey: loader.generateSignalPubKey(identity.public),
        preKey: { keyId: 1, publicKey: loader.generateSignalPubKey(preKey.public) },
        signedPreKey: {
            keyId: 1,
            publicKey: loader.generateSignalPubKey(signedPreKey.public),
            signature: loader.Curve.sign(identity.private, loader.generateSignalPubKey(signedPreKey.public))
        }
    }});
    assert.deepStrictEqual(await repo.validateSession(JID), { exists: true });
    const enc = await repo.encryptMessage({ jid: JID, data: Buffer.from('hello') });
    assert.strictEqual(enc.type, 'pkmsg');
    // stored legacy record keeps base64 string key fields, like the file store
    const stored = (await state.keys.get('session', ['254700000018.0']))['254700000018.0'];
    const sess = Object.values(stored._sessions)[0];
    assert.strictEqual(typeof sess.currentRatchet.ephemeralKeyPair.pubKey, 'string');
    assert.strictEqual(typeof sess.currentRatchet.ephemeralKeyPair.privKey, 'string');
});
