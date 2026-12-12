'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { classifyDisconnect, backoffDelayMs } = require('../lib/baileys/taxonomy');

test('terminal codes stop, never reconnect', () => {
    for (const code of [401, 402, 403, 406, 411, 440, 500]) {
        const d = classifyDisconnect({ statusCode: code, message: 'x' });
        assert.strictEqual(d.action, 'terminal', `code ${code}`);
        assert.strictEqual(d.delayMs, 0);
        assert.ok(d.alert, `code ${code} alerts`);
    }
});

test('401 and 500 clear auth; 403/440 do not', () => {
    assert.strictEqual(classifyDisconnect({ statusCode: 401 }).clearAuth, false); // shared auth never cleared
    assert.strictEqual(classifyDisconnect({ statusCode: 500 }).clearAuth, false);
    assert.strictEqual(classifyDisconnect({ statusCode: 401 }).clearLocalAuth, true);
    assert.strictEqual(classifyDisconnect({ statusCode: 440 }).clearLocalAuth, false);
    assert.strictEqual(classifyDisconnect({ statusCode: 403 }).clearAuth, false);
    assert.strictEqual(classifyDisconnect({ statusCode: 440 }).clearAuth, false);
});

test('conflict message maps to 440 terminal even without code', () => {
    const d = classifyDisconnect({ statusCode: null, message: 'Stream Errored (conflict)' });
    assert.strictEqual(d.action, 'terminal');
    assert.strictEqual(d.code, 440);
});

test('515 is a quick reconnect', () => {
    const d = classifyDisconnect({ statusCode: 515 });
    assert.strictEqual(d.action, 'reconnect');
    assert.strictEqual(d.delayMs, 2000);
});

test('transient codes reconnect with backoff that grows and caps', () => {
    const rng = () => 1; // max jitter end
    const delays = [0, 1, 2, 3, 4, 5, 10].map(attempt =>
        classifyDisconnect({ statusCode: 408, attempt, rng }).delayMs);
    assert.deepStrictEqual(delays.slice(0, 6), [2000, 4000, 8000, 16000, 32000, 60000]);
    assert.strictEqual(delays[6], 60000);
});

test('backoff jitter stays within [50%,100%] of exponential', () => {
    for (let i = 0; i < 200; i++) {
        const d = backoffDelayMs(3); // exp = 8000
        assert.ok(d >= 4000 && d <= 8000, `delay ${d}`);
    }
    assert.ok(backoffDelayMs(100, {}, () => 1) <= 60000);
});

test('unknown / missing code is transient, not terminal', () => {
    assert.strictEqual(classifyDisconnect({ statusCode: null, message: 'socket hang up' }).action, 'reconnect');
    assert.strictEqual(classifyDisconnect({ statusCode: 503 }).action, 'reconnect');
    assert.strictEqual(classifyDisconnect({ statusCode: 428, openDurationMs: 30000 }).action, 'reconnect');
});

test('instant 428 x3 forces WA version refresh; slow 428 does not', () => {
    const first = classifyDisconnect({ statusCode: 428, openDurationMs: 300, consecutiveInstantCloses: 0 });
    assert.strictEqual(first.instantClose, true);
    assert.strictEqual(first.refreshVersion, false);
    const third = classifyDisconnect({ statusCode: 428, openDurationMs: 300, consecutiveInstantCloses: 2 });
    assert.strictEqual(third.refreshVersion, true);
    assert.ok(third.alert);
    const slow = classifyDisconnect({ statusCode: 428, openDurationMs: 60000, consecutiveInstantCloses: 5 });
    assert.strictEqual(slow.refreshVersion, false);
    const v405 = classifyDisconnect({ statusCode: 405, openDurationMs: 100, consecutiveInstantCloses: 2 });
    assert.strictEqual(v405.refreshVersion, true);
});
