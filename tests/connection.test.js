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

test('440 duplicate instance: stands down, no reconnect, stays up degraded, auth kept', async () => {
    const { mgr, calls, timers } = harness();
    const d = await mgr.onClose({ statusCode: 440, message: 'conflict' });
    assert.strictEqual(d.action, 'terminal');
    // Default is stay: exit(0) on Koyeb/Render resurrects the dead session.
    assert.deepStrictEqual(calls.exit, []);
    assert.strictEqual(calls.clearAuth, 0);
    assert.strictEqual(timers.filter(t => !t.cancelled).length, 0);
    assert.ok(calls.logs.some(l => l.includes('ANOTHER instance')));
});

test('401 logged out: clears ALL auth, stays up, never retries same SESSION_ID', async () => {
    const { mgr, calls } = harness();
    await mgr.onClose({ statusCode: 401, message: 'logged out' });
    assert.strictEqual(calls.clearAuth, 1);
    assert.deepStrictEqual(calls.exit, []);
    assert.strictEqual(calls.reconnect, 0);
});

test('WA_TERMINAL_ACTION=exit is explicit opt-in', async () => {
    const { mgr, calls } = harness({ terminalAction: 'exit' });
    await mgr.onClose({ statusCode: 401 });
    assert.deepStrictEqual(calls.exit, [0]);
});

test('403 forbidden: stops without clearing auth', async () => {
    const { mgr, calls } = harness();
    await mgr.onClose({ statusCode: 403 });
    assert.strictEqual(calls.clearAuth, 0);
    assert.deepStrictEqual(calls.exit, []);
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

test('encryption recovery: All encryptions failed resets session, retries once', async () => {
    const { sendWithEncryptionRecovery, isEncryptionError } = require('../lib/baileys/encryption-recovery');
    assert.ok(isEncryptionError(new Error('All encryptions failed')));
    assert.ok(!isEncryptionError(new Error('rate limited')));
    const calls = [];
    const sock = {
        signalRepository: { deleteSession: async (jids) => calls.push(['delete', jids]) },
        assertSessions: async (jids, force) => calls.push(['assert', jids, force]),
    };
    let attempts = 0;
    const out = await sendWithEncryptionRecovery(sock, '254700000000@s.whatsapp.net', async () => {
        attempts += 1;
        if (attempts === 1) throw new Error('All encryptions failed');
        return 'sent';
    });
    assert.strictEqual(out, 'sent');
    assert.strictEqual(attempts, 2);
    assert.deepStrictEqual(calls, [
        ['delete', ['254700000000@s.whatsapp.net']],
        ['assert', ['254700000000@s.whatsapp.net'], true],
    ]);
    // Second failure propagates; non-encryption errors never retry.
    await assert.rejects(
        sendWithEncryptionRecovery(sock, 'x@s.whatsapp.net', async () => { throw new Error('All encryptions failed'); }),
        /All encryptions failed/);
    let n = 0;
    await assert.rejects(
        sendWithEncryptionRecovery(sock, 'x@s.whatsapp.net', async () => { n += 1; throw new Error('boom'); }),
        /boom/);
    assert.strictEqual(n, 1);
});
