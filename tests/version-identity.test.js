'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { WaVersionResolver, parseVersion } = require('../lib/baileys/version');
const { LidAliasStore, sameUser, normalizeJid } = require('../lib/baileys/identity');

const latest = (v) => async () => ({ version: v, isLatest: true });
const stale = (v) => async () => ({ version: v, isLatest: false, error: new Error('fetch failed') });

test('parseVersion accepts arrays and dotted/comma strings', () => {
    assert.deepStrictEqual(parseVersion([2, 3000, 123]), [2, 3000, 123]);
    assert.deepStrictEqual(parseVersion('2.3000.123'), [2, 3000, 123]);
    assert.deepStrictEqual(parseVersion('2,3000,123'), [2, 3000, 123]);
    assert.strictEqual(parseVersion('nope'), null);
    assert.strictEqual(parseVersion(null), null);
});

test('resolver prefers Baileys-recommended when isLatest', async () => {
    const r = new WaVersionResolver({
        fetchLatestBaileysVersion: latest([2, 3000, 100]),
        fetchLatestWaWebVersion: latest([2, 3000, 200]),
        envOverride: ''
    });
    const res = await r.resolve();
    assert.deepStrictEqual(res.version, [2, 3000, 100]);
    assert.strictEqual(res.source, 'baileys-recommended');
    assert.strictEqual(res.stale, false);
});

test('stale bundled version is detected via isLatest=false, live wins', async () => {
    const r = new WaVersionResolver({
        fetchLatestBaileysVersion: stale([2, 3000, 50]),
        fetchLatestWaWebVersion: latest([2, 3000, 200]),
        envOverride: ''
    });
    const res = await r.resolve();
    assert.deepStrictEqual(res.version, [2, 3000, 200]);
    assert.strictEqual(res.source, 'wa-web-live');
});

test('both stale: last-known-good beats bundled; bundled flagged stale', async () => {
    const r = new WaVersionResolver({
        fetchLatestBaileysVersion: latest([2, 3000, 100]),
        fetchLatestWaWebVersion: stale([2, 3000, 50]),
        envOverride: ''
    });
    await r.resolve();
    r.fetchBaileys = stale([2, 3000, 50]);
    const res = await r.resolve();
    assert.deepStrictEqual(res.version, [2, 3000, 100]);
    assert.strictEqual(res.source, 'last-known-good');
    assert.strictEqual(res.stale, true);

    const fresh = new WaVersionResolver({
        fetchLatestBaileysVersion: stale([2, 3000, 50]),
        fetchLatestWaWebVersion: stale([2, 3000, 50]),
        envOverride: ''
    });
    const res2 = await fresh.resolve();
    assert.strictEqual(res2.source, 'bundled-stale');
    assert.strictEqual(res2.stale, true);
});

test('forceLive prefers live WA Web version (recommended being rejected)', async () => {
    const r = new WaVersionResolver({
        fetchLatestBaileysVersion: latest([2, 3000, 100]),
        fetchLatestWaWebVersion: latest([2, 3000, 200]),
        envOverride: ''
    });
    const res = await r.resolve({ forceLive: true });
    assert.deepStrictEqual(res.version, [2, 3000, 200]);
});

test('env override wins over everything', async () => {
    const r = new WaVersionResolver({
        fetchLatestBaileysVersion: latest([2, 3000, 100]),
        fetchLatestWaWebVersion: latest([2, 3000, 200]),
        envOverride: '2.3000.999'
    });
    const res = await r.resolve();
    assert.deepStrictEqual(res.version, [2, 3000, 999]);
    assert.strictEqual(res.source, 'env-override');
});

// ---- identity ----

test('normalizeJid strips device/agent suffixes', () => {
    assert.strictEqual(normalizeJid('254700000001:12@s.whatsapp.net'), '254700000001@s.whatsapp.net');
    assert.strictEqual(normalizeJid('123456789@lid'), '123456789@lid');
    assert.strictEqual(normalizeJid('garbage'), null);
    assert.strictEqual(normalizeJid(null), null);
});

test('sameUser resolves PN<->LID via harvested aliases', () => {
    const store = new LidAliasStore({ filePath: null });
    const pn = '254700000001@s.whatsapp.net';
    const lid = '123456789012345@lid';
    assert.strictEqual(sameUser(pn, lid, store), false); // unknown yet
    store.learnFromMessageKey({ remoteJid: lid, remoteJidAlt: pn });
    assert.strictEqual(sameUser(pn, lid, store), true);
    assert.strictEqual(sameUser('254700000001', lid, store), true); // bare number
    assert.strictEqual(sameUser('254700000001:3@s.whatsapp.net', lid, store), true); // device suffix
    assert.strictEqual(sameUser(pn, '254700000002@s.whatsapp.net', store), false);
    assert.strictEqual(store.canonicalId(pn), lid); // canonical = LID
});

test('alias harvesting from group metadata, contacts, lid-mapping.update', () => {
    const store = new LidAliasStore({ filePath: null });
    store.learnFromGroupMetadata({
        owner: '111@lid', ownerPn: '254700000009@s.whatsapp.net',
        participants: [{ id: '222@lid', phoneNumber: '254700000010@s.whatsapp.net' }]
    });
    store.learnFromContact({ id: '254700000011@s.whatsapp.net', lid: '333@lid' });
    store.learnFromLidMappingUpdate({ lid: '444@lid', pn: '254700000012@s.whatsapp.net' });
    store.learnFromMessageKey({ participant: '555@lid', participantAlt: '254700000013@s.whatsapp.net' });
    assert.strictEqual(store.size, 5);
    assert.strictEqual(sameUser('111@lid', '254700000009', store), true);
    assert.strictEqual(sameUser('555@lid', '254700000013', store), true);
});

test('alias table persists atomically and reloads', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lid-test-'));
    const file = path.join(dir, 'aliases.json');
    const a = new LidAliasStore({ filePath: file });
    a.learn('254700000001@s.whatsapp.net', '123@lid');
    a.flush();
    const b = new LidAliasStore({ filePath: file });
    assert.strictEqual(sameUser('254700000001@s.whatsapp.net', '123@lid', b), true);
    fs.rmSync(dir, { recursive: true, force: true });
});
