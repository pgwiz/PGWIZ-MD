'use strict';
/**
 * One WhatsApp session inside a multi-session deployment.
 *
 * Isolation contract:
 * - Own auth store directory (authStore.js); a 401/500 scoped clear touches
 *   only this session.
 * - Own ConnectionManager on the custom Baileys library: own backoff counter,
 *   own stream-error taxonomy decisions, own health state. Terminal codes
 *   (440/401/403/…) stand THIS session down with an alert — terminalAction is
 *   forced to 'stay' and exit is a no-op, so one dead number can never kill
 *   the process or restart its neighbours.
 * - Own bounded message queue + outbound token bucket (limits.js).
 *
 * The socket itself is built by an injected factory (real Baileys in
 * socketFactory.js, a mock in tests), so the whole lifecycle is testable
 * without a live WhatsApp connection.
 */
const { ConnectionManager } = require('../baileys/connection');
const { SessionAuthStore } = require('./authStore');
const { TokenBucket, BoundedQueue } = require('./limits');
const { maskNumber, digits } = require('./config');

class BotSession {
    /**
     * @param {object} deps
     * @param {object} deps.config        normalised session config
     * @param {string} deps.sessionsDir   auth root (one subdir per session)
     * @param {function} deps.socketFactory async (session) -> sock
     * @param {function} [deps.onMessage] (session, sock, update) inbound handler
     * @param {function} [deps.onAlert]   (session, alert, decision) terminal alert sink
     * @param {function} [deps.log]       (level, msg)
     * @param {function} [deps.schedule]  timer injection for tests
     * @param {function} [deps.cancel]
     * @param {function} [deps.rng]
     */
    constructor(deps) {
        this.config = deps.config;
        this.id = deps.config.id;
        this.authStore = new SessionAuthStore({ baseDir: deps.sessionsDir, sessionId: this.id });
        this.socketFactory = deps.socketFactory;
        this.onMessage = deps.onMessage || (async () => {});
        this.onAlert = deps.onAlert || (() => {});
        this.log = deps.log || (() => {});
        this._schedule = deps.schedule;
        this._cancel = deps.cancel;
        this._rng = deps.rng;

        this.sock = null;
        this.generation = 0;
        this.starting = false;
        this.stopped = true;
        this.health = {
            state: 'stopped', // booting|connecting|open|reconnecting|terminal|stopped
            since: Date.now(), lastOpenAt: null, lastCloseCode: null,
            lastCloseReason: null, attempts: 0, terminalAlert: null,
            waVersion: null, waVersionSource: null
        };
        this.queue = new BoundedQueue({
            maxQueue: this.config.rateLimit.maxQueue,
            concurrency: this.config.rateLimit.concurrency
        });
        this.outbound = new TokenBucket({
            perMinute: this.config.rateLimit.perMinute,
            burst: this.config.rateLimit.burst
        });
        this.rateLimitedSends = 0;
        this._pairing = null; // { code, expiresAt } in-memory only, never persisted/logged
        this._saveCreds = null;
        this.connection = this._newConnectionManager();
    }

    _newConnectionManager() {
        return new ConnectionManager({
            reconnect: () => {
                if (!this.stopped) {
                    this._connect().catch(err => this.log('error', `[${this.id}] reconnect failed: ${err.message}`));
                }
            },
            // Scoped clear: ONLY this session's auth directory.
            clearAuth: async (decision) => {
                this.authStore.clear();
                this.log('warning', `[${this.id}] auth cleared for this session only (terminal ${decision.code}); other sessions untouched. Re-pair this number.`);
            },
            exit: () => {},               // never exit the process for one session
            terminalAction: 'stay',       // stand this session down, keep serving others
            log: (level, msg) => this.log(level, `[${this.id}] ${msg}`),
            schedule: this._schedule,
            cancel: this._cancel,
            rng: this._rng,
            onState: (state, patch = {}) => {
                this.health.state = state;
                this.health.since = Date.now();
                Object.assign(this.health, patch);
                if (state === 'open') {
                    this.health.lastOpenAt = Date.now();
                    this.health.attempts = 0;
                    this.health.terminalAlert = null;
                }
                if (state === 'terminal' && patch.terminalAlert) {
                    this.onAlert(this, patch.terminalAlert);
                }
            }
        });
    }

    async start() {
        if (!this.stopped || this.starting) return this.status();
        this.stopped = false;
        await this._connect();
        return this.status();
    }

    async _connect() {
        if (this.starting || this.stopped) return;
        this.starting = true;
        const gen = ++this.generation;
        try {
            this.health.state = 'connecting';
            this.health.since = Date.now();
            const sock = await this.socketFactory(this);
            if (gen !== this.generation || this.stopped) {
                this._teardownSocket(sock);
                return;
            }
            this.sock = sock;
            this._wire(sock, gen);
        } catch (err) {
            this.log('error', `[${this.id}] startup failed: ${err.message}`);
            await this.connection.onStartupError(err);
        } finally {
            this.starting = false;
        }
    }

    _wire(sock, gen) {
        if (!sock.ev || typeof sock.ev.on !== 'function') return;
        sock.ev.on('creds.update', async () => {
            try { if (this._saveCreds) await this._saveCreds(); } catch (err) {
                this.log('error', `[${this.id}] creds save failed: ${err.message}`);
            }
        });
        sock.ev.on('connection.update', async (update = {}) => {
            if (gen !== this.generation) return; // stale socket from a previous cycle
            const { connection, lastDisconnect } = update;
            if (connection === 'open') {
                this.connection.onOpen();
                this._pairing = null;
                this.log('success', `[${this.id}] connected (${this.config.displayName})`);
            } else if (connection === 'close') {
                const statusCode = lastDisconnect?.error?.output?.statusCode;
                this.log('error', `[${this.id}] connection closed (${statusCode || 'unknown'})`);
                this._teardownSocket(sock, { keepListeners: false });
                if (this.sock === sock) this.sock = null;
                if (!this.stopped) {
                    await this.connection.onClose({
                        statusCode,
                        message: lastDisconnect?.error?.message || ''
                    });
                }
            }
        });
        sock.ev.on('messages.upsert', (update) => {
            if (gen !== this.generation || this.stopped) return;
            // Bounded queue: a flood on this number drops here, counted,
            // instead of consuming memory / starving other sessions.
            this.queue.enqueue(() => this.onMessage(this, sock, update));
        });
    }

    _teardownSocket(sock, _opts = {}) {
        try { sock?.ev?.removeAllListeners?.(); } catch {}
        try {
            if (typeof sock?.ws?.terminate === 'function') sock.ws.terminate();
            else if (typeof sock?.ws?.close === 'function') sock.ws.close();
            else if (typeof sock?.end === 'function') sock.end(undefined);
        } catch {}
    }

    /** Stop this session only: cancel its timers, close its socket, flush creds. */
    async stop({ drainMs = 5000 } = {}) {
        this.stopped = true;
        this.generation += 1;
        this.connection.stop();
        const sock = this.sock;
        this.sock = null;
        if (sock) this._teardownSocket(sock);
        try { if (this._saveCreds) await this._saveCreds(); } catch {}
        await this.queue.drain(drainMs);
        this.health.state = 'stopped';
        this.health.since = Date.now();
        return this.status();
    }

    /** Manual restart: fresh backoff/terminal state, same auth store. */
    async restart() {
        await this.stop({ drainMs: 2000 });
        this.connection = this._newConnectionManager();
        this.health.terminalAlert = null;
        this.stopped = false;
        await this._connect();
        return this.status();
    }

    /**
     * Request a pairing code for THIS session's number. The code is returned
     * to the caller (authenticated API / owner command) and held in memory
     * briefly; it is never logged or persisted.
     */
    async requestPairingCode(number) {
        const target = digits(number || this.config.pairingNumber);
        if (!target) throw new Error(`Session "${this.id}" has no pairing number; pass one explicitly`);
        if (!this.sock || typeof this.sock.requestPairingCode !== 'function') {
            throw new Error(`Session "${this.id}" is not connecting yet (state: ${this.health.state}); start it first`);
        }
        if (this.health.state === 'open') {
            throw new Error(`Session "${this.id}" is already connected; pairing is not needed`);
        }
        const raw = await this.sock.requestPairingCode(target);
        const code = String(raw || '').replace(/[^A-Za-z0-9]/g, '');
        const formatted = code.match(/.{1,4}/g)?.join('-') || code;
        this._pairing = { code: formatted, expiresAt: Date.now() + 3 * 60 * 1000 };
        this.log('info', `[${this.id}] pairing code issued for ${maskNumber(target)} (delivered to admin only)`);
        return formatted;
    }

    /** Outbound guard: token bucket per session; excess sends are refused, counted. */
    async sendMessage(jid, content, options) {
        if (!this.sock || typeof this.sock.sendMessage !== 'function') {
            throw new Error(`Session "${this.id}" has no live socket (state: ${this.health.state})`);
        }
        if (!this.outbound.tryAcquire()) {
            this.rateLimitedSends += 1;
            const err = new Error(`Session "${this.id}" outbound rate limit (${this.config.rateLimit.perMinute}/min); retry in ${Math.ceil(this.outbound.waitMs() / 1000)}s`);
            err.code = 'RATE_LIMITED';
            throw err;
        }
        return this.sock.sendMessage(jid, content, options);
    }

    status() {
        const h = this.health;
        return {
            id: this.id,
            displayName: this.config.displayName,
            enabled: this.config.enabled,
            state: h.state,
            stateAgeSec: Math.floor((Date.now() - h.since) / 1000),
            connected: h.state === 'open',
            terminal: h.state === 'terminal',
            terminalAlert: h.terminalAlert,
            lastOpenAt: h.lastOpenAt ? new Date(h.lastOpenAt).toISOString() : null,
            lastCloseCode: h.lastCloseCode,
            lastCloseReason: h.lastCloseReason,
            reconnectAttempts: this.connection.attempts,
            waVersion: h.waVersion,
            prefixes: this.config.prefixes,
            ownerNumbers: this.config.ownerNumbers.map(maskNumber),
            enabledCommands: this.config.enabledCommands,
            disabledCommands: this.config.disabledCommands,
            pairingNumber: this.config.pairingNumber ? maskNumber(this.config.pairingNumber) : null,
            hasPairingCode: Boolean(this._pairing && this._pairing.expiresAt > Date.now()),
            hasAuth: this.authStore.hasCreds(),
            queue: this.queue.stats(),
            rateLimitedSends: this.rateLimitedSends
        };
    }
}

module.exports = { BotSession };
