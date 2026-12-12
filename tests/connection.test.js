'use strict';
/** Stream-error simulation: fake scheduler/exit, no real socket. */
const test = require('node:test');
const assert = require('node:assert');
const { ConnectionManager } = require('../lib/baileys/connection');

function harness(opts = {}) {
    const timers = [];
    const calls = { reconnect: 0, exit: [], clearAuth: 0, logs: [] };
    const mgr = new ConnectionManager({
        reconnect: () => { calls.reconnect += 1; },
        clearAuth: async () => { calls.clearAuth += 1; },
        exit: (code) => { calls.exit.push(code); },
        log: (level, msg) => { calls.logs.push(msg); },
        schedule: (fn, ms) => { const t = { fn, ms, cancelled: false }; timers.push(t); return t; },
        cancel: (t) => { if (t) t.cancelled = true; },
        rng: () => 1,
        ...opts
    });
    const fireTimers = () => { for (const t of timers.splice(0)) if (!t.cancelled) t.fn(); };
    return { mgr, calls, timers, fireTimers };
}

test('440 duplicate instance: stands down, stays alive, no reconnect, auth kept', async () => {
    const { mgr, calls, timers } = harness();
    const d = await mgr.onClose({ statusCode: 440, message: 'conflict' });
    assert.strictEqual(d.action, 'terminal');
    assert.deepStrictEqual(calls.exit, []); // stay-up default: exit+restart loop kills session
    assert.strictEqual(calls.clearAuth, 0);
    assert.strictEqual(timers.filter(t => !t.cancelled).length, 0);
    assert.ok(calls.logs.some(l => l.includes('ANOTHER instance')));
});

test('401 logged out: clears LOCAL auth only, stays alive, never retries same SESSION_ID', async () => {
    const { mgr, calls } = harness();
    await mgr.onClose({ statusCode: 401, message: 'logged out' });
    assert.strictEqual(calls.clearAuth, 1);
    assert.deepStrictEqual(calls.exit, []); // stay-up default: exit+restart loop kills session
    assert.strictEqual(calls.reconnect, 0);
});

test('403 forbidden: stops without clearing auth', async () => {
    const { mgr, calls } = harness();
    await mgr.onClose({ statusCode: 403 });
    assert.strictEqual(calls.clearAuth, 0);
    assert.deepStrictEqual(calls.exit, []); // stay-up default: exit+restart loop kills session
});

test('WA_TERMINAL_ACTION=stay keeps process up, still no reconnect', async () => {
    const { mgr, calls, timers } = harness({ terminalAction: 'stay' });
    await mgr.onClose({ statusCode: 401 });
    assert.deepStrictEqual(calls.exit, []);
    assert.strictEqual(calls.clearAuth, 1);
    assert.strictEqual(timers.filter(t => !t.cancelled).length, 0);
});

test('515 reconnects quickly via timer', async () => {
    const { mgr, calls, timers, fireTimers } = harness();
    await mgr.onClose({ statusCode: 515 });
    assert.strictEqual(timers[0].ms, 2000);
    fireTimers();
    assert.strictEqual(calls.reconnect, 1);
});

test('500 stream-error storm no longer hammers: 500 is terminal on 7.2+', async () => {
    const { mgr, calls } = harness();
    for (let i = 0; i < 5; i++) await mgr.onClose({ statusCode: 500, message: 'stream errored' });
    assert.strictEqual(calls.reconnect, 0);
});

test('transient closes back off exponentially; attempts always increment', async () => {
    const { mgr, timers } = harness();
    const delays = [];
    for (let i = 0; i < 4; i++) {
        const before = timers.length;
        await mgr.onClose({ statusCode: 408 });
        delays.push(timers[before].ms);
    }
    assert.deepStrictEqual(delays, [2000, 4000, 8000, 16000]);
    assert.strictEqual(mgr.attempts, 4);
});

test('attempt counter resets only after 60s stable open, not on flap', async () => {
    const { mgr, timers, fireTimers } = harness();
    await mgr.onClose({ statusCode: 408 });
    await mgr.onClose({ statusCode: 408 });
    assert.strictEqual(mgr.attempts, 2);
    mgr.onOpen(); // flap: closes again before stable timer fires
    await mgr.onClose({ statusCode: 428 });
    assert.strictEqual(mgr.attempts, 3);
    mgr.onOpen();
    fireTimers(); // stable timer (60s) fires
    assert.strictEqual(mgr.attempts, 0);
});

test('instant 428 three times sets forceLiveVersion for next connect', async () => {
    const { mgr } = harness();
    for (let i = 0; i < 3; i++) {
        mgr.onOpen();
        mgr.openAt = Date.now() - 200; // instant close
        await mgr.onClose({ statusCode: 428 });
    }
    assert.strictEqual(mgr.forceLiveVersion, true);
});

test('startup errors use the same backoff (no tight loop)', async () => {
    const { mgr, timers } = harness();
    await mgr.onStartupError(new Error('boom'));
    await mgr.onStartupError(new Error('boom'));
    assert.deepStrictEqual(timers.map(t => t.ms), [2000, 4000]);
});

test('440 then 401: conflict preceded, so NO auth is cleared at all', async () => {
    const { mgr, calls } = harness();
    await mgr.onClose({ statusCode: 440, message: 'conflict' });
    mgr.terminal = false; // simulate a later close on same manager
    await mgr.onClose({ statusCode: 401, message: 'logged out' });
    assert.strictEqual(calls.clearAuth, 0);
    assert.deepStrictEqual(calls.exit, []);
    assert.ok(calls.logs.some(l => l.includes('NOT clearing any auth')));
});

test('encryption recovery: reset + retry once, then propagate', async () => {
    const { sendWithEncryptionRecovery } = require('../lib/baileys/encryption-recovery');
    let attempts = 0, deleted = 0, asserted = 0;
    const sock = { signalRepository: { deleteSession: async () => { deleted++; } },
                   assertSessions: async () => { asserted++; } };
    const ok = await sendWithEncryptionRecovery(sock, '2547@s.whatsapp.net', async () => {
        attempts++; if (attempts === 1) throw new Error('All encryptions failed'); return 'sent';
    });
    assert.strictEqual(ok, 'sent'); assert.strictEqual(attempts, 2);
    assert.strictEqual(deleted, 1); assert.strictEqual(asserted, 1);
    await assert.rejects(sendWithEncryptionRecovery(sock, '2547@s.whatsapp.net',
        async () => { throw new Error('All encryptions failed'); }), /encryptions/);
});

test('encryption recovery: self-send resets PN and LID sessions', async () => {
    const { sendWithEncryptionRecovery } = require('../lib/baileys/encryption-recovery');
    let deletedJids = null, assertedJids = null, attempts = 0;
    const sock = {
        user: { id: '254700000000:12@s.whatsapp.net', lid: '123456789:12@lid' },
        signalRepository: { deleteSession: async (jids) => { deletedJids = jids; } },
        assertSessions: async (jids) => { assertedJids = jids; }
    };
    const ok = await sendWithEncryptionRecovery(sock, '254700000000@s.whatsapp.net', async () => {
        attempts++; if (attempts === 1) throw new Error('All encryptions failed'); return 'sent';
    });
    assert.strictEqual(ok, 'sent');
    assert.deepStrictEqual(deletedJids.sort(), ['123456789@lid', '254700000000@s.whatsapp.net']);
    assert.deepStrictEqual(assertedJids.sort(), ['123456789@lid', '254700000000@s.whatsapp.net']);
});

test('encryption recovery: device-level reset + pairing fingerprint', async () => {
    const { sendWithEncryptionRecovery } = require('../lib/baileys/encryption-recovery');
    const { samePairing } = require('../lib/sqliteAuthState');
    let deletedJids = null, attempts = 0;
    const sock = {
        user: { id: '254700000000:12@s.whatsapp.net', lid: '123456789:12@lid' },
        getUSyncDevices: async () => [{ jid: '254700000000:0@s.whatsapp.net' }, { jid: '123456789:0@lid' }],
        signalRepository: { deleteSession: async (jids) => { deletedJids = jids; } },
        assertSessions: async () => {}
    };
    const ok = await sendWithEncryptionRecovery(sock, '254700000000@s.whatsapp.net', async () => {
        attempts++; if (attempts === 1) { const e = new Error('All encryptions failed'); e.data = { firstCause: new Error('no session') }; throw e; } return 'sent';
    });
    assert.strictEqual(ok, 'sent');
    assert.ok(deletedJids.includes('254700000000:0@s.whatsapp.net'));
    assert.ok(deletedJids.includes('123456789:0@lid'));
    const a = { signedIdentityKey: { public: Buffer.from('a'.repeat(32)) }, noiseKey: { public: Buffer.from('b'.repeat(32)) } };
    const b = { signedIdentityKey: { public: Buffer.from('c'.repeat(32)) }, noiseKey: { public: Buffer.from('b'.repeat(32)) } };
    assert.strictEqual(samePairing(a, a), true);
    assert.strictEqual(samePairing(a, b), false);
});

test('encryption recovery: second stage succeeds after stale-store resurrection', async () => {
    const { sendWithEncryptionRecovery } = require('../lib/baileys/encryption-recovery');
    let attempts = 0, deleted = 0; const logs = [];
    const sock = { signalRepository: { deleteSession: async () => { deleted++; } },
                   assertSessions: async () => {} };
    const ok = await sendWithEncryptionRecovery(sock, '254700000000@s.whatsapp.net', async () => {
        attempts++;
        if (attempts < 3) { const e = new Error('All encryptions failed'); e.data = { firstCause: 'no session', failed: [{ jid: '254700000000:44@s.whatsapp.net', error: 'no session' }] }; throw e; }
        return 'sent';
    }, (level, msg) => logs.push(msg));
    assert.strictEqual(ok, 'sent'); assert.strictEqual(attempts, 3); assert.strictEqual(deleted, 2);
    assert.ok(logs.some(l => l.includes('stage 2/2')));
    assert.ok(!logs.join(' ').includes('254700000000'), 'phone digits masked in recovery logs');
});

test('pairingTag distinguishes re-pairings; FORCE_FRESH_SESSION parsing', () => {
    const { pairingTag, forceFreshSession } = require('../lib/sqliteAuthState');
    const mk = (n) => ({ signedIdentityKey: { public: Buffer.alloc(32, n) }, noiseKey: { public: Buffer.alloc(32, n + 1) } });
    assert.strictEqual(pairingTag(mk(1)), pairingTag(mk(1)));
    assert.notStrictEqual(pairingTag(mk(1)), pairingTag(mk(9))); // same number, new pairing
    assert.strictEqual(pairingTag({}), null);
    const prev = process.env.FORCE_FRESH_SESSION;
    try {
        process.env.FORCE_FRESH_SESSION = '1'; assert.strictEqual(forceFreshSession(), true);
        process.env.FORCE_FRESH_SESSION = 'true'; assert.strictEqual(forceFreshSession(), true);
        process.env.FORCE_FRESH_SESSION = '0'; assert.strictEqual(forceFreshSession(), false);
        delete process.env.FORCE_FRESH_SESSION; assert.strictEqual(forceFreshSession(), false);
    } finally { if (prev === undefined) delete process.env.FORCE_FRESH_SESSION; else process.env.FORCE_FRESH_SESSION = prev; }
});

test('encryption recovery: user.id is LID — resolve true PN, reset both (stale store)', async () => {
    const { sendWithEncryptionRecovery, resolveSelfJids } = require('../lib/baileys/encryption-recovery');
    const deleted = [];
    const sock = {
        user: { id: '123456789:63@lid', lid: '123456789:63@lid' },
        signalRepository: {
            lidMapping: { getPNForLID: async () => '254700000000@s.whatsapp.net' },
            deleteSession: async (jids) => { deleted.push(...jids); }
        },
        getUSyncDevices: async () => [
            { jid: '254700000000:0@s.whatsapp.net' }, { jid: '254700000000:44@s.whatsapp.net' },
            { jid: '123456789:0@lid' }
        ],
        assertSessions: async () => {}
    };
    assert.deepStrictEqual(await resolveSelfJids(sock),
        { pn: '254700000000@s.whatsapp.net', lid: '123456789@lid' });
    // Legacy caller passes LID-digits-as-PN; stale sessions fail until the
    // REAL PN+LID device sessions are deleted.
    let attempts = 0;
    const ok = await sendWithEncryptionRecovery(sock, '123456789@s.whatsapp.net', async () => {
        attempts++;
        if (!deleted.includes('254700000000@s.whatsapp.net') || !deleted.includes('123456789@lid')) {
            throw new Error('All encryptions failed');
        }
        return 'sent';
    });
    assert.strictEqual(ok, 'sent');
    assert.strictEqual(attempts, 2);
    assert.ok(deleted.includes('254700000000:44@s.whatsapp.net'));
});
