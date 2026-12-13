'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { atomicWriteFileSync, authScopeId, scopedCredsDocId, scopedKeyDocId, scopedClearFilter } = require('../lib/baileys/atomic');
const health = require('../lib/baileys/health');

test('atomicWriteFileSync writes complete content, no tmp left behind', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atomic-test-'));
    const file = path.join(dir, 'creds.json');
    atomicWriteFileSync(file, '{"a":1}');
    assert.strictEqual(fs.readFileSync(file, 'utf8'), '{"a":1}');
    atomicWriteFileSync(file, '{"a":2}');
    assert.strictEqual(fs.readFileSync(file, 'utf8'), '{"a":2}');
    assert.deepStrictEqual(fs.readdirSync(dir), ['creds.json']);
    fs.rmSync(dir, { recursive: true, force: true });
});

test('mongo auth docs are scoped per account; clear filter never unscoped', () => {
    const scopeA = authScopeId('254700000001:1@s.whatsapp.net');
    const scopeB = authScopeId('254700000002:1@s.whatsapp.net');
    assert.notStrictEqual(scopeA, scopeB);
    assert.ok(!scopeA.includes('254700000001')); // phone not stored as doc id
    assert.strictEqual(scopedCredsDocId(scopeA), `${scopeA}:creds`);
    assert.strictEqual(scopedKeyDocId(scopeA, 'lid-mapping', 'x'), `${scopeA}:key:lid-mapping:x`);
    assert.deepStrictEqual(scopedClearFilter(scopeA), { scope: scopeA });
});

test('scoped clear deletes only own scope (mock collection)', async () => {
    const docs = [
        { _id: 'acct-a:creds', scope: 'acct-a' },
        { _id: 'acct-a:key:session:1', scope: 'acct-a' },
        { _id: 'acct-b:creds', scope: 'acct-b' },
        { _id: 'creds' } // legacy unscoped: must survive scoped clears
    ];
    const col = {
        deleteMany: async (filter) => {
            const before = docs.length;
            for (let i = docs.length - 1; i >= 0; i--) {
                if (Object.entries(filter).every(([k, v]) => docs[i][k] === v)) docs.splice(i, 1);
            }
            return { deletedCount: before - docs.length };
        }
    };
    await col.deleteMany(scopedClearFilter('acct-a'));
    assert.deepStrictEqual(docs.map(d => d._id), ['acct-b:creds', 'creds']);
});

test('health reflects WA state: open=200, terminal=503, grace for reconnecting', () => {
    health.setWaState('open');
    assert.strictEqual(health.getHealth().healthy, true);
    assert.strictEqual(health.getHealth().botConnected, true);

    health.setWaState('terminal', { terminalAlert: 'x', lastCloseCode: 440 });
    const term = health.getHealth();
    assert.strictEqual(term.healthy, true); // liveness: 503 caused platform restart loop
    assert.strictEqual(term.status, 'DEGRADED');
    assert.strictEqual(term.botConnected, false);
    assert.strictEqual(term.lastCloseCode, 440);

    health.setWaState('reconnecting');
    assert.strictEqual(health.getHealth().healthy, true); // within grace
    const later = health.getHealth(Date.now() + health.GRACE_MS + 1000);
    assert.strictEqual(later.healthy, false); // beyond grace
    health.setWaState('booting');
});

// ---- enhance layer with a mocked socket ----

function mockSock() {
    const sent = [];
    const relayed = [];
    const sock = {
        user: { id: '254700000001:1@s.whatsapp.net', lid: '999@lid' },
        ws: { isOpen: true, on: () => {} },
        ev: { on: () => {} },
        sendMessage: async (jid, content, opts) => { sent.push({ jid, content, opts }); return { key: { id: 'M1', remoteJid: jid }, message: content }; },
        relayMessage: async (jid, message, opts) => { relayed.push({ jid, message, opts }); return opts.messageId; },
        query: async () => ({}),
        sendPresenceUpdate: async () => {},
        newsletterCreate: async () => 'upstream-newsletter' // upstream exists: must not be overridden
    };
    return { sock, sent, relayed };
}

test('decorateSocket: status shield forces status@broadcast + statusJidList', async () => {
    const { decorateSocket } = require('../lib/baileys/enhance');
    const { sock, sent } = mockSock();
    decorateSocket(sock, {});
    await sock.sendMessage('254700000002@s.whatsapp.net', {
        react: { text: '🔥', key: { remoteJid: 'status@broadcast', participant: '254700000002@s.whatsapp.net', id: 'S1' } }
    }, {});
    assert.strictEqual(sent[0].jid, 'status@broadcast');
    assert.ok(sent[0].opts.statusJidList.includes('254700000002@s.whatsapp.net'));
    assert.ok(!sent[0].opts.statusJidList.includes('254700000001@s.whatsapp.net'), 'self excluded from reaction statusJidList');
});

test('decorateSocket: plain text gets channel button; AUTO_CHANNEL_BUTTON=false disables', async () => {
    const { decorateSocket } = require('../lib/baileys/enhance');
    const a = mockSock();
    decorateSocket(a.sock, {});
    await a.sock.sendMessage('254700000002@s.whatsapp.net', { text: 'hello' }, {});
    assert.strictEqual(a.relayed.length, 1); // went through native-flow relay
    assert.ok(JSON.stringify(a.relayed[0].message).includes('Open Channel'));

    process.env.AUTO_CHANNEL_BUTTON = 'false';
    try {
        const b = mockSock();
        decorateSocket(b.sock, {});
        await b.sock.sendMessage('254700000002@s.whatsapp.net', { text: 'hello' }, {});
        assert.strictEqual(b.sent.length, 1); // plain sendMessage, no button relay
        assert.strictEqual(b.relayed.length, 0);
    } finally {
        delete process.env.AUTO_CHANNEL_BUTTON;
    }
});

test('decorateSocket: upstream newsletter methods are not overridden', async () => {
    const { decorateSocket } = require('../lib/baileys/enhance');
    const { sock } = mockSock();
    decorateSocket(sock, {});
    assert.strictEqual(await sock.newsletterCreate(), 'upstream-newsletter');
    assert.strictEqual(typeof sock.newsletterFollow, 'function'); // gap-filled
    assert.strictEqual(typeof sock.sendButtons, 'function');
    assert.strictEqual(typeof sock.startKeepAlive, 'function');
    assert.strictEqual(typeof sock.startPreKeyMaintenance, 'function');
    assert.strictEqual(typeof sock.healSession, 'function');
});

test('loader loads pinned Baileys 7.2.1 with expected exports', () => {
    const baileys = require('../lib/baileys/loader');
    assert.strictEqual(baileys.baileysVersion(), '7.2.1');
    assert.strictEqual(typeof baileys.default, 'function');
    assert.strictEqual(baileys.DisconnectReason.connectionReplaced, 440);
    assert.strictEqual(typeof baileys.fetchLatestBaileysVersion, 'function');
    assert.strictEqual(typeof baileys.fetchLatestWaWebVersion, 'function');
    assert.strictEqual(typeof baileys.makeCacheableSignalKeyStore, 'function');
});
