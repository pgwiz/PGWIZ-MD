'use strict';
/**
 * Multi-session manager: several WhatsApp numbers from ONE deployment.
 *
 * Owns the registry (durable config), one BotSession per number, resource
 * limits (max sessions, RSS guard), startup restore, graceful shutdown of
 * all sessions, aggregate health/status, and the owner admin-command surface
 * (list/add/remove/restart/pair). Per-session isolation lives in session.js;
 * this layer only coordinates — a failure in one session is caught here and
 * never propagates into its neighbours.
 *
 * Ownership rule (see docs/MULTI-SESSION.md): one deployment owns its
 * sessions. Scale by sharding numbers across deployments; NEVER run the
 * same session on two deployments (440 connectionReplaced).
 */
const { SessionRegistry } = require('./registry');
const { BotSession } = require('./session');
const { normalizeSessionConfig, maskNumber } = require('./config');

class MultiSessionManager {
    constructor(deps = {}) {
        this.maxSessions = deps.maxSessions || 5;
        this.sessionsDir = deps.sessionsDir;
        this.socketFactory = deps.socketFactory;
        this.onMessage = deps.onMessage;
        this.onAlert = deps.onAlert || ((session, alert) =>
            this.log('error', `[ALERT][${session.id}] ${alert} Other sessions keep running.`));
        this.log = deps.log || (() => {});
        this.defaults = deps.defaults || {};
        this.staggerMs = deps.staggerMs ?? 1500;
        this.maxRssMb = deps.maxRssMb || 0;
        this._schedule = deps.schedule;
        this._cancel = deps.cancel;
        this._rng = deps.rng;
        this._sleep = deps.sleep || ((ms) => new Promise(r => { const t = setTimeout(r, ms); t.unref?.(); }));
        this.registry = deps.registry || new SessionRegistry({
            file: deps.registryFile, defaults: this.defaults
        });
        this.sessions = new Map(); // id -> BotSession
        this.shuttingDown = false;
    }

    _makeSession(cfg) {
        return new BotSession({
            config: cfg,
            sessionsDir: this.sessionsDir,
            socketFactory: this.socketFactory,
            onMessage: this.onMessage,
            onAlert: this.onAlert,
            log: this.log,
            schedule: this._schedule,
            cancel: this._cancel,
            rng: this._rng
        });
    }

    _checkRss() {
        if (!this.maxRssMb) return;
        const rssMb = process.memoryUsage().rss / 1024 / 1024;
        if (rssMb > this.maxRssMb) {
            throw new Error(`Refusing to start another session: RSS ${rssMb.toFixed(0)}MB exceeds MAX_RSS_MB=${this.maxRssMb}. Shard numbers across deployments.`);
        }
    }

    /**
     * Load registry, merge env-declared sessions (env wins), seed a default
     * session when nothing is registered, then restore (start) every enabled
     * session with a stagger. One session failing to start never blocks rest.
     */
    async startAll({ envSessions = null, seedDefault = null, start = true } = {}) {
        this.registry.load();
        if (envSessions) {
            for (const raw of envSessions) this.registry.upsert(raw);
        }
        if (this.registry.size === 0 && seedDefault) {
            this.registry.upsert(seedDefault);
        }
        if (this.registry.size > this.maxSessions) {
            throw new Error(`Registry holds ${this.registry.size} sessions but MAX_SESSIONS=${this.maxSessions}; raise the limit or shard across deployments`);
        }
        const results = [];
        for (const cfg of this.registry.list()) {
            const session = this._makeSession(cfg);
            this.sessions.set(cfg.id, session);
            if (start && cfg.enabled) {
                try {
                    this._checkRss();
                    await session.start();
                    results.push({ id: cfg.id, ok: true, state: session.health.state });
                } catch (err) {
                    this.log('error', `[${cfg.id}] restore failed (others continue): ${err.message}`);
                    results.push({ id: cfg.id, ok: false, error: err.message });
                }
                if (this.staggerMs > 0) await this._sleep(this.staggerMs);
            } else {
                results.push({ id: cfg.id, ok: true, state: 'stopped (disabled)' });
            }
        }
        return results;
    }

    get(id) { return this.sessions.get(String(id || '').toLowerCase()) || null; }
    list() { return [...this.sessions.values()].map(s => s.status()); }

    async addSession(raw, { start = true } = {}) {
        const cfg = normalizeSessionConfig(raw, this.defaults);
        if (this.sessions.has(cfg.id) || this.registry.has(cfg.id)) {
            throw new Error(`Session "${cfg.id}" already exists`);
        }
        if (this.registry.size >= this.maxSessions) {
            throw new Error(`MAX_SESSIONS=${this.maxSessions} reached; shard additional numbers across another deployment`);
        }
        this._checkRss();
        this.registry.upsert(cfg);
        const session = this._makeSession(cfg);
        this.sessions.set(cfg.id, session);
        if (start && cfg.enabled) await session.start();
        return session.status();
    }

    async removeSession(id, { purgeAuth = false } = {}) {
        const key = String(id || '').toLowerCase();
        const session = this.sessions.get(key);
        if (!session && !this.registry.has(key)) throw new Error(`Unknown session "${key}"`);
        if (session) {
            await session.stop();
            if (purgeAuth) session.authStore.clear(); // scoped: this dir only
            this.sessions.delete(key);
        }
        this.registry.remove(key);
        return { id: key, removed: true, authPurged: Boolean(purgeAuth) };
    }

    async restartSession(id) {
        const session = this.get(id);
        if (!session) throw new Error(`Unknown session "${id}"`);
        return session.restart();
    }

    async stopSession(id) {
        const session = this.get(id);
        if (!session) throw new Error(`Unknown session "${id}"`);
        return session.stop();
    }

    async pairSession(id, number) {
        const session = this.get(id);
        if (!session) throw new Error(`Unknown session "${id}"`);
        if (session.stopped) await session.start();
        const code = await session.requestPairingCode(number);
        return { id: session.id, pairingCode: code, expiresInSec: 180 };
    }

    /** Graceful shutdown of ALL sessions (SIGTERM): parallel, bounded. */
    async stopAll({ timeoutMs = 8000 } = {}) {
        this.shuttingDown = true;
        const stops = [...this.sessions.values()].map(s =>
            s.stop({ drainMs: Math.min(5000, timeoutMs) }).catch(err =>
                this.log('error', `[${s.id}] stop failed: ${err.message}`)));
        await Promise.race([
            Promise.all(stops),
            this._sleep(timeoutMs)
        ]);
        try { this.registry.persist(); } catch {}
        return this.list();
    }

    /** Aggregate health: healthy while at least one enabled session is open
     *  or still connecting/reconnecting; unhealthy when every enabled session
     *  is terminal/stopped (or none are enabled). Per-session detail included. */
    health() {
        const sessions = this.list();
        const enabled = sessions.filter(s => s.enabled);
        const open = enabled.filter(s => s.state === 'open').length;
        const recovering = enabled.filter(s =>
            ['connecting', 'reconnecting', 'booting'].includes(s.state)).length;
        const terminal = enabled.filter(s => s.state === 'terminal').length;
        const healthy = enabled.length > 0 && (open > 0 || recovering > 0);
        return {
            healthy,
            status: healthy ? 'OK' : 'UNHEALTHY',
            mode: 'multi-session',
            maxSessions: this.maxSessions,
            counts: { total: sessions.length, enabled: enabled.length, open, recovering, terminal },
            rssMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
            sessions
        };
    }

    /**
     * Owner admin commands (also exposed as the `.sessions` plugin and the
     * HTTP API). Caller MUST have verified owner/sudo first.
     *   sessions list | status
     *   sessions add <id> [pairingNumber]
     *   sessions remove <id> [purge]
     *   sessions restart <id> | stop <id>
     *   sessions pair <id> [number]
     * Returns reply text; pairing codes are included only here / authed API.
     */
    async handleAdminCommand(args = []) {
        const [subRaw, a, b] = args;
        const sub = String(subRaw || 'list').toLowerCase();
        try {
            switch (sub) {
                case 'list':
                case 'status': {
                    const h = this.health();
                    const lines = h.sessions.map(s =>
                        `• *${s.id}* (${s.displayName}) — ${s.state}` +
                        (s.terminal ? ` ⚠️ ${s.lastCloseCode || ''}` : '') +
                        ` | prefix ${s.prefixes.join(' ')} | queue ${s.queue.depth}/${s.queue.maxQueue}` +
                        (s.pairingNumber ? ` | number ${s.pairingNumber}` : ''));
                    return `*Sessions* (${h.counts.open}/${h.counts.enabled} open, max ${h.maxSessions})\n` +
                        (lines.join('\n') || 'No sessions registered.');
                }
                case 'add': {
                    if (!a) return 'Usage: sessions add <id> [pairingNumber]';
                    const st = await this.addSession({ id: a, pairingNumber: b || null });
                    return `✅ Session *${st.id}* added (${st.state}).` +
                        (b ? ` Run: sessions pair ${st.id} ${maskNumber(b)}… (full number)` : ' Pair it with: sessions pair ' + st.id + ' <number>');
                }
                case 'remove': {
                    if (!a) return 'Usage: sessions remove <id> [purge]';
                    const r = await this.removeSession(a, { purgeAuth: String(b || '').toLowerCase() === 'purge' });
                    return `🗑️ Session *${r.id}* removed${r.authPurged ? ' and its auth purged' : ' (auth kept; add "purge" to delete it)'}. Other sessions unaffected.`;
                }
                case 'restart': {
                    if (!a) return 'Usage: sessions restart <id>';
                    const st = await this.restartSession(a);
                    return `🔄 Session *${st.id}* restarting (${st.state}).`;
                }
                case 'stop': {
                    if (!a) return 'Usage: sessions stop <id>';
                    const st = await this.stopSession(a);
                    return `⏹️ Session *${st.id}* stopped.`;
                }
                case 'pair': {
                    if (!a) return 'Usage: sessions pair <id> [number]';
                    const r = await this.pairSession(a, b);
                    return `🔑 Pairing code for *${r.id}*: *${r.pairingCode}*\nWhatsApp → Linked devices → Link with phone number. Expires in ~3 minutes.`;
                }
                default:
                    return 'Usage: sessions list | add <id> [number] | remove <id> [purge] | restart <id> | stop <id> | pair <id> [number]';
            }
        } catch (err) {
            return `❌ ${err.message}`;
        }
    }
}

module.exports = { MultiSessionManager };
