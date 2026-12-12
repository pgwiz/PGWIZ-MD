'use strict';
/**
 * Multi-session manager simulation: mock sockets only — no live WhatsApp,
 * no real pairing, no real credentials. Covers isolation (one session dying
 * on 440/401/403 while others continue), registry CRUD + restore, auth-store
 * isolation with scoped clear, admin commands, limits, HTTP surface, and
 * graceful shutdown of all sessions.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');

const { MultiSessionManager } = require('../lib/multi/manager');
const { SessionAuthStore } = require('../lib/multi/authStore');
const { SessionRegistry } = require('../lib/multi/registry');
const { TokenBucket, BoundedQueue } = require('../lib/multi/limits');
const { normalizeSessionConfig, commandAllowed, multiSessionEnv } = require('../lib/multi/config');
const { mountMultiSessionRoutes } = require('../lib/multi/http');

function tmpdir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'pgwiz-multi-')); }

function mockSocket(id) {
    const ev = new EventEmitter();
    return {
        id, ev,
        user: { id: '254700000001:1@s.whatsapp.net' },
        ws: { terminated: false, terminate() { this.terminated = true; } },
        sent: [],
        async sendMessage(jid, content) { this.sent.push({ jid, content }); return { key: { id: 'M1' } }; },
        async requestPairingCode(number) { this.pairingFor = number; return 'ABCD1234'; },
        emitOpen() { ev.emit('connection.update', { connection: 'open' }); },
        emitClose(code, message = '') {
            ev.emit('connection.update', {
                connection: 'close',
                lastDisconnect: { error: { output: { statusCode: code }, message } }
            });
        }
    };
}

function harness(opts = {}) {
    const dir = tmpdir();
    const sockets = new Map(); // sessionId -> [socks created]
    const timers = [];
    const alerts = [];
    const manager = new MultiSessionManager({
        maxSessions: opts.maxSessions ?? 3,
        sessionsDir: path.join(dir, 'sessions'),
        registryFile: path.join(dir, 'registry.json'),
        defaults: { prefixes: ['.'], ownerNumbers: ['254700000009'] },
        staggerMs: 0,
        log: () => {},
        onAlert: (session, alert) => alerts.push({ id: session.id, alert }),
        onMessage: opts.onMessage || (async () => {}),
        schedule: (fn, ms) => { const t = { fn, ms, cancelled: false }; timers.push(t); return t; },
        cancel: (t) => { if (t) t.cancelled = true; },
        rng: () => 1,
        socketFactory: async (session) => {
            // Seed fake creds so hasAuth/pairing paths behave; values are dummy.
            const { state, saveCreds } = session.authStore.createAuthState({
                initCreds: () => ({ registered: false, me: null, noiseKey: { private: Buffer.from([1, 2, 3]) } })
            });
            session._saveCreds = saveCreds;
            session._testCreds = state.creds;
            const sock = mockSocket(session.id);
            if (!sockets.has(session.id)) sockets.set(session.id, []);
            sockets.get(session.id).push(sock);
            return sock;
        }
    });
    const fireTimers = async () => {
        for (const t of timers.splice(0)) if (!t.cancelled) await t.fn();
        await new Promise(r => setImmediate(r));
    };
    const latest = (id) => sockets.get(id)[sockets.get(id).length - 1];
    return { manager, sockets, timers, alerts, fireTimers, latest, dir };
}

async function bootThree(h) {
    await h.manager.startAll({
        envSessions: [
            { id: 'alpha', displayName: 'Alpha', pairingNumber: '254700000001' },
            { id: 'beta', displayName: 'Beta', prefixes: ['!'], ownerNumbers: ['254700000002'] },
            { id: 'gamma', displayName: 'Gamma', enabledCommands: ['menu', 'ping'] }
        ]
    });
    for (const id of ['alpha', 'beta', 'gamma']) h.latest(id).emitOpen();
}

test('config: ids are path-safe, secrets dropped, per-session fields normalised', () => {
    assert.throws(() => normalizeSessionConfig({ id: '../escape' }), /Invalid session id/);
    assert.throws(() => normalizeSessionConfig({ id: 'a/b' }), /Invalid session id/);
    const cfg = normalizeSessionConfig(
        { id: 'Shop-1', prefix: '!', owners: ['+254 700 000 002'], sessionId: 'SECRET', creds: {} },
        { prefixes: ['.'], ownerNumbers: ['254700000009'] });
    assert.strictEqual(cfg.id, 'shop-1');
    assert.deepStrictEqual(cfg.prefixes, ['!']);
    assert.deepStrictEqual(cfg.ownerNumbers, ['254700000002']);
    assert.strictEqual(cfg.sessionId, undefined);
    assert.strictEqual(cfg.creds, undefined);
    assert.strictEqual(commandAllowed(cfg, 'menu'), true);
    const gated = normalizeSessionConfig({ id: 'x', enabledCommands: ['menu'], disabledCommands: ['ping'] });
    assert.strictEqual(commandAllowed(gated, 'menu'), true);
    assert.strictEqual(commandAllowed(gated, 'ping'), false);
    assert.strictEqual(commandAllowed(gated, 'ai'), false);
    const env = multiSessionEnv({ MULTI_SESSION: 'true', MAX_SESSIONS: '4', SESSIONS_JSON: '[{"id":"a"}]' });
    assert.strictEqual(env.enabled, true);
    assert.strictEqual(env.maxSessions, 4);
    assert.strictEqual(env.envSessions[0].id, 'a');
    assert.strictEqual(multiSessionEnv({}).enabled, false); // single-session default
});

test('auth stores are isolated; scoped clear deletes only its own directory', async () => {
    const base = path.join(tmpdir(), 'sessions');
    const a = new SessionAuthStore({ baseDir: base, sessionId: 'alpha' });
    const b = new SessionAuthStore({ baseDir: base, sessionId: 'beta' });
    const authA = a.createAuthState({ initCreds: () => ({ registered: true, me: { id: '1@s.whatsapp.net' }, k: Buffer.from([9]) }) });
    const authB = b.createAuthState({ initCreds: () => ({ registered: true, me: { id: '2@s.whatsapp.net' } }) });
    await authA.state.keys.set({ 'pre-key': { 1: { public: Buffer.from([1]) } } });
    await authB.state.keys.set({ 'pre-key': { 1: { public: Buffer.from([2]) } } });
    assert.notStrictEqual(a.dir, b.dir);
    assert.deepStrictEqual((await authA.state.keys.get('pre-key', ['1']))['1'].public, Buffer.from([1]));
    assert.deepStrictEqual((await authB.state.keys.get('pre-key', ['1']))['1'].public, Buffer.from([2]));
    // atomic writes leave no tmp files behind
    assert.deepStrictEqual(fs.readdirSync(a.dir).filter(f => f.endsWith('.tmp')), []);
    // creds round-trip with buffers intact
    const reread = a.createAuthState({});
    assert.deepStrictEqual(reread.state.creds.k, Buffer.from([9]));
    a.clear();
    assert.strictEqual(a.hasCreds(), false);
    assert.strictEqual(b.hasCreds(), true);
    assert.deepStrictEqual((await authB.state.keys.get('pre-key', ['1']))['1'].public, Buffer.from([2]));
});

test('registry CRUD persists config only and restores on reload', () => {
    const file = path.join(tmpdir(), 'registry.json');
    const reg = new SessionRegistry({ file, defaults: { prefixes: ['.'] } });
    reg.load();
    reg.upsert({ id: 'alpha', displayName: 'Alpha', pairingNumber: '254700000001', sessionId: 'SECRET' });
    reg.upsert({ id: 'beta', prefixes: ['#'] });
    assert.strictEqual(reg.size, 2);
    const raw = fs.readFileSync(file, 'utf8');
    assert.ok(!raw.includes('SECRET'));
    const reg2 = new SessionRegistry({ file, defaults: { prefixes: ['.'] } });
    reg2.load();
    assert.deepStrictEqual(reg2.list().map(s => s.id), ['alpha', 'beta']);
    assert.deepStrictEqual(reg2.get('beta').prefixes, ['#']);
    assert.strictEqual(reg2.remove('alpha'), true);
    assert.strictEqual(reg2.size, 1);
});

test('startup restore brings back registered sessions; health aggregates', async () => {
    const h = harness();
    await bootThree(h);
    const health = h.manager.health();
    assert.strictEqual(health.healthy, true);
    assert.deepStrictEqual(health.counts, { total: 3, enabled: 3, open: 3, recovering: 0, terminal: 0 });
    const beta = h.manager.get('beta').status();
    assert.deepStrictEqual(beta.prefixes, ['!']);
    assert.deepStrictEqual(beta.ownerNumbers, ['***002']); // masked in status
    assert.deepStrictEqual(h.manager.get('gamma').status().enabledCommands, ['menu', 'ping']);
    await h.manager.stopAll();
});

test('440 on one session: it stands down, others keep running, auth kept, alert raised', async () => {
    const h = harness();
    await bootThree(h);
    h.latest('beta').emitClose(440, 'conflict: connection replaced');
    await new Promise(r => setImmediate(r));
    const beta = h.manager.get('beta').status();
    assert.strictEqual(beta.state, 'terminal');
    assert.strictEqual(beta.lastCloseCode, 440);
    assert.ok(beta.terminalAlert.includes('ANOTHER instance'));
    assert.strictEqual(beta.hasAuth, true); // 440 must not clear auth
    assert.strictEqual(h.manager.get('alpha').status().state, 'open');
    assert.strictEqual(h.manager.get('gamma').status().state, 'open');
    assert.strictEqual(h.alerts.length, 1);
    assert.strictEqual(h.alerts[0].id, 'beta');
    // no reconnect timer for beta, aggregate still healthy via survivors
    await h.fireTimers();
    assert.strictEqual(h.sockets.get('beta').length, 1);
    assert.strictEqual(h.manager.health().healthy, true);
    await h.manager.stopAll();
});

test('401 clears ONLY that session auth; 403 terminal without clear; survivors unaffected', async () => {
    const h = harness();
    await bootThree(h);
    h.latest('alpha').emitClose(401, 'logged out');
    h.latest('gamma').emitClose(403, 'forbidden');
    await new Promise(r => setImmediate(r));
    assert.strictEqual(h.manager.get('alpha').status().state, 'terminal');
    assert.strictEqual(h.manager.get('alpha').status().hasAuth, false);
    assert.strictEqual(h.manager.get('gamma').status().state, 'terminal');
    assert.strictEqual(h.manager.get('gamma').status().hasAuth, true);
    assert.strictEqual(h.manager.get('beta').status().state, 'open');
    assert.strictEqual(h.manager.get('beta').status().hasAuth, true);
    assert.strictEqual(h.alerts.length, 2);
    await h.manager.stopAll();
});

test('transient close reconnects only that session with its own backoff', async () => {
    const h = harness();
    await bootThree(h);
    h.latest('alpha').emitClose(408, 'timed out');
    await new Promise(r => setImmediate(r));
    assert.strictEqual(h.manager.get('alpha').status().state, 'reconnecting');
    assert.strictEqual(h.manager.get('beta').status().state, 'open');
    await h.fireTimers(); // alpha reconnect timer fires
    assert.strictEqual(h.sockets.get('alpha').length, 2);
    assert.strictEqual(h.sockets.get('beta').length, 1);
    h.latest('alpha').emitOpen();
    assert.strictEqual(h.manager.get('alpha').status().state, 'open');
    await h.manager.stopAll();
});

test('admin commands: list/add/remove/restart/pair + max-sessions + duplicate guards', async () => {
    const h = harness({ maxSessions: 2 });
    await h.manager.startAll({ seedDefault: { id: 'default', pairingNumber: '254700000001' } });
    h.latest('default').emitOpen();
    let reply = await h.manager.handleAdminCommand(['list']);
    assert.ok(reply.includes('default') && reply.includes('open'));
    reply = await h.manager.handleAdminCommand(['add', 'shop', '254700000003']);
    assert.ok(reply.includes('shop'));
    reply = await h.manager.handleAdminCommand(['add', 'third']);
    assert.ok(reply.includes('MAX_SESSIONS'));
    reply = await h.manager.handleAdminCommand(['add', 'shop']);
    assert.ok(reply.includes('already exists'));
    // pairing code is per-session and formatted (mock socket, no real pairing)
    reply = await h.manager.handleAdminCommand(['pair', 'shop', '254700000003']);
    assert.ok(reply.includes('ABCD-1234'));
    assert.strictEqual(h.latest('shop').pairingFor, '254700000003');
    assert.strictEqual(h.manager.get('shop').status().hasPairingCode, true);
    // restart only shop
    const before = h.sockets.get('default').length;
    reply = await h.manager.handleAdminCommand(['restart', 'shop']);
    assert.ok(reply.includes('restarting'));
    assert.strictEqual(h.sockets.get('shop').length, 2);
    assert.strictEqual(h.sockets.get('default').length, before);
    // remove without purge keeps auth; with purge deletes only its dir
    reply = await h.manager.handleAdminCommand(['remove', 'shop']);
    assert.ok(reply.includes('auth kept'));
    assert.strictEqual(fs.existsSync(path.join(h.dir, 'sessions', 'shop')), true);
    await h.manager.addSession({ id: 'shop' });
    reply = await h.manager.handleAdminCommand(['remove', 'shop', 'purge']);
    assert.ok(reply.includes('auth purged'));
    assert.strictEqual(fs.existsSync(path.join(h.dir, 'sessions', 'shop')), false);
    assert.strictEqual(fs.existsSync(path.join(h.dir, 'sessions', 'default')), true);
    await h.manager.stopAll();
});

test('resource limits: bounded queue drops + counts, token bucket refuses excess sends', async () => {
    const q = new BoundedQueue({ maxQueue: 2, concurrency: 1 });
    let release;
    const gate = new Promise(r => { release = r; });
    const p1 = q.enqueue(() => gate);
    const p2 = q.enqueue(async () => 'two');
    const p3 = q.enqueue(async () => 'three');
    const dropped = await q.enqueue(async () => 'four');
    assert.deepStrictEqual(dropped, { dropped: true });
    assert.strictEqual(q.stats().dropped, 1);
    release('one');
    assert.strictEqual(await p1, 'one');
    assert.strictEqual(await p2, 'two');
    assert.strictEqual(await p3, 'three');

    const bucket = new TokenBucket({ perMinute: 60, burst: 2, now: () => 1000 });
    assert.strictEqual(bucket.tryAcquire(), true);
    assert.strictEqual(bucket.tryAcquire(), true);
    assert.strictEqual(bucket.tryAcquire(), false);
    assert.ok(bucket.waitMs() > 0);

    const h = harness();
    await h.manager.startAll({ envSessions: [{ id: 'alpha', rateLimit: { perMinute: 1, burst: 1, maxQueue: 5 } }] });
    h.latest('alpha').emitOpen();
    const session = h.manager.get('alpha');
    await session.sendMessage('1@s.whatsapp.net', { text: 'hi' });
    await assert.rejects(() => session.sendMessage('1@s.whatsapp.net', { text: 'again' }), /rate limit/);
    assert.strictEqual(session.status().rateLimitedSends, 1);
    await h.manager.stopAll();
});

test('inbound messages route per session through its own queue', async () => {
    const seen = [];
    const h = harness({ onMessage: async (session) => { seen.push(session.id); } });
    await bootThree(h);
    h.latest('beta').ev.emit('messages.upsert', { type: 'notify', messages: [] });
    h.latest('alpha').ev.emit('messages.upsert', { type: 'notify', messages: [] });
    await new Promise(r => setImmediate(r));
    assert.deepStrictEqual(seen.sort(), ['alpha', 'beta']);
    await h.manager.stopAll();
});

test('graceful shutdown stops ALL sessions and terminates every socket', async () => {
    const h = harness();
    await bootThree(h);
    const statuses = await h.manager.stopAll();
    assert.ok(statuses.every(s => s.state === 'stopped'));
    for (const id of ['alpha', 'beta', 'gamma']) {
        assert.strictEqual(h.latest(id).ws.terminated, true);
    }
    assert.strictEqual(h.manager.health().healthy, false);
    // registry survives shutdown for next-boot restore
    const reg = new SessionRegistry({ file: path.join(h.dir, 'registry.json') });
    reg.load();
    assert.strictEqual(reg.size, 3);
});

test('HTTP surface: auth enforced, CRUD + pair + public health counts', async () => {
    const h = harness();
    await bootThree(h);
    const routes = new Map();
    const app = {
        get: (p, fn) => routes.set(`GET ${p}`, fn),
        post: (p, fn) => routes.set(`POST ${p}`, fn),
        delete: (p, fn) => routes.set(`DELETE ${p}`, fn)
    };
    mountMultiSessionRoutes(app, { getManager: () => h.manager, checkAuth: (req) => req.authed === true });
    const call = async (key, req = {}) => {
        const res = { code: 200, body: null, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
        await routes.get(key)({ query: {}, params: {}, body: {}, ...req }, res);
        return res;
    };
    let res = await call('GET /api/sessions');
    assert.strictEqual(res.code, 401);
    res = await call('GET /api/sessions', { authed: true });
    assert.strictEqual(res.body.counts.open, 3);
    res = await call('GET /health/sessions');
    assert.strictEqual(res.code, 200);
    assert.ok(!JSON.stringify(res.body).includes('254700')); // no numbers publicly
    res = await call('POST /api/sessions/:id/pair', { authed: true, params: { id: 'alpha' }, body: {} });
    // alpha is open -> pairing refused with a clear error, not a code
    assert.strictEqual(res.code, 400);
    assert.ok(res.body.error.includes('already connected'));
    res = await call('POST /api/sessions/:id/restart', { authed: true, params: { id: 'beta' } });
    assert.strictEqual(res.body.id, 'beta');
    res = await call('DELETE /api/sessions/:id', { authed: true, params: { id: 'gamma' }, query: { purge: '1' } });
    assert.strictEqual(res.body.authPurged, true);
    assert.strictEqual(h.manager.get('gamma'), null);
    assert.strictEqual(h.manager.get('alpha').status().state, 'open');
    await h.manager.stopAll();
});
