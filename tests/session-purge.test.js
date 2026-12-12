'use strict';
const test = require('node:test');
const assert = require('node:assert');
const {
    shouldPurgeOldStores, mongoPurgeFilter, purgeScopedSessionStores,
    forceFreshSessionLogValue
} = require('../lib/sqliteAuthState');
const { authScopeId } = require('../lib/baileys/atomic');

const creds = (id, seed) => ({
    me: { id },
    signedIdentityKey: { public: Buffer.alloc(32, seed) },
    noiseKey: { public: Buffer.alloc(32, seed + 1) }
});
const ME = '254700000001:63@s.whatsapp.net';
const OTHER = '254700000002:1@s.whatsapp.net';

test('purge decision: force-fresh, pairing changed, unknown stored/mongo pairing', () => {
    const fresh = creds(ME, 10);
    assert.deepStrictEqual(
        shouldPurgeOldStores({ forceFresh: true, fileCreds: fresh, storedCreds: fresh }),
        { purge: true, reason: 'force-fresh' });
    assert.strictEqual(
        shouldPurgeOldStores({ fileCreds: fresh, storedCreds: creds(ME, 20) }).reason,
        'pairing-changed');
    assert.strictEqual(
        shouldPurgeOldStores({ fileCreds: fresh, storedCreds: { me: { id: ME } } }).reason,
        'stored-pairing-unknown');
    assert.strictEqual(
        shouldPurgeOldStores({ fileCreds: fresh, storedCreds: fresh, mongoCreds: { me: { id: ME } } }).reason,
        'mongo-pairing-unknown');
    assert.strictEqual(
        shouldPurgeOldStores({ fileCreds: fresh, storedCreds: fresh, mongoCreds: creds(ME, 30) }).reason,
        'mongo-pairing-changed');
    assert.strictEqual(
        shouldPurgeOldStores({ fileCreds: creds(OTHER, 10), storedCreds: fresh }).reason,
        'account-changed');
});

test('purge decision: normal restart same pairing everywhere does NOT purge', () => {
    const c = creds(ME, 10);
    assert.deepStrictEqual(
        shouldPurgeOldStores({ fileCreds: c, storedCreds: c, mongoCreds: c }),
        { purge: false, reason: null });
    assert.deepStrictEqual(shouldPurgeOldStores({}), { purge: false, reason: null });
});

test('FORCE_FRESH_SESSION log value is explicit 1 or 0/unset', () => {
    const prev = process.env.FORCE_FRESH_SESSION;
    try {
        process.env.FORCE_FRESH_SESSION = '1';
        assert.strictEqual(forceFreshSessionLogValue(), '1');
        delete process.env.FORCE_FRESH_SESSION;
        assert.strictEqual(forceFreshSessionLogValue(), '0/unset');
        process.env.FORCE_FRESH_SESSION = '0';
        assert.strictEqual(forceFreshSessionLogValue(), '0/unset');
    } finally {
        if (prev === undefined) delete process.env.FORCE_FRESH_SESSION;
        else process.env.FORCE_FRESH_SESSION = prev;
    }
});

// Minimal Mongo-filter matcher for the shapes mongoPurgeFilter produces.
function matches(doc, filter) {
    return Object.entries(filter).every(([k, v]) => {
        if (k === '$or') return v.some((sub) => matches(doc, sub));
        if (v && typeof v === 'object' && '$exists' in v) return (k in doc) === v.$exists;
        return doc[k] === v;
    });
}

function fakeMongo(docs) {
    return {
        docs,
        deleteMany: async (filter) => {
            const before = docs.length;
            for (let i = docs.length - 1; i >= 0; i--) {
                if (matches(docs[i], filter)) docs.splice(i, 1);
            }
            return { deletedCount: before - docs.length };
        }
    };
}

function fakeSqlite(keyCount, credsCount) {
    const state = { keys: keyCount, creds: credsCount };
    return {
        state,
        prepare: (sql) => ({
            get: () => ({ cnt: sql.includes('auth_keys') ? state.keys : state.creds }),
            run: () => {
                if (sql.includes('DELETE FROM auth_keys')) state.keys = 0;
                if (sql.includes('DELETE FROM auth_creds')) state.creds = 0;
            }
        })
    };
}

test('purge deletes only this number Mongo docs + SQLite rows, with counts', async () => {
    const scope = authScopeId(ME);
    const otherScope = authScopeId(OTHER);
    const col = fakeMongo([
        { _id: `${scope}:creds`, kind: 'creds', scope, meId: ME },
        { _id: `${scope}:key:session:1`, kind: 'key', scope, meId: ME },
        { _id: 'creds', kind: 'creds', meId: ME }, // legacy unscoped, this number
        { _id: `${scope}:key:session:legacy`, kind: 'key', scope }, // scoped, no meId
        { _id: `${otherScope}:creds`, kind: 'creds', scope: otherScope, meId: OTHER },
        { _id: `${otherScope}:key:session:1`, kind: 'key', scope: otherScope, meId: OTHER },
        { _id: 'unattributed', kind: 'key' } // cannot attribute: must survive
    ]);
    const sqlite = fakeSqlite(42, 1);
    const logs = [];
    const counts = await purgeScopedSessionStores({
        mongoCollection: col, sqlite, meId: ME, scope, reason: 'force-fresh',
        log: { warn: (m) => logs.push(m) }
    });
    assert.deepStrictEqual(counts, { mongo: 4, sqlite: 43 });
    assert.deepStrictEqual(col.docs.map((d) => d._id).sort(),
        [`${otherScope}:creds`, `${otherScope}:key:session:1`, 'unattributed'].sort());
    assert.deepStrictEqual(sqlite.state, { keys: 0, creds: 0 });
    assert.ok(logs.some((l) => l.includes('[AUTH] purged mongo=4 sqlite=43')));
});

test('purge filter is never unscoped', () => {
    assert.strictEqual(mongoPurgeFilter(null, null), null);
    assert.deepStrictEqual(mongoPurgeFilter(ME, null), { meId: ME });
    assert.deepStrictEqual(mongoPurgeFilter(null, 'acct-x'), { scope: 'acct-x' });
});
