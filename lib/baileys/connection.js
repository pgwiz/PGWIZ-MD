'use strict';
/**
 * Connection manager: owns the reconnect state machine.
 *
 * index.js still builds the socket (auth, plugins, handlers); this manager
 * decides what a close MEANS (via taxonomy.js) and what happens next:
 *   terminal  -> alert log, clear auth if the code demands it, exit cleanly
 *                (code 0 so platform auto-restart doesn't resurrect a dead
 *                session or a 440 duplicate-instance fight). Set
 *                WA_TERMINAL_ACTION=stay to keep the HTTP panel up instead.
 *   transient -> single jittered-backoff timer (never unref()'d into
 *                oblivion; the HTTP server keeps the process alive anyway),
 *                attempt counter always increments, resets only after the
 *                connection stays open >= 60s.
 *   instant 428/405 x3 -> next connect force-refreshes the WA version.
 *
 * All side effects are injected, so the whole policy is unit-testable with a
 * fake scheduler/exit (see tests/connection.test.js).
 */
const { classifyDisconnect } = require('./taxonomy');
const health = require('./health');

const STABLE_OPEN_MS = 60000;

class ConnectionManager {
    /**
     * @param {object} deps
     * @param {function} deps.reconnect      called when a reconnect timer fires
     * @param {function} [deps.clearAuth]    async; clears ALL auth stores
     * @param {function} [deps.exit]         process exit (default process.exit)
     * @param {function} [deps.log]          (level, msg)
     * @param {function} [deps.schedule]     (fn, ms) -> timer handle
     * @param {function} [deps.cancel]       (timer) -> void
     * @param {string} [deps.terminalAction] 'exit' (default) | 'stay'
     * @param {function} [deps.rng]
     */
    constructor(deps = {}) {
        this.reconnect = deps.reconnect || (() => {});
        this.clearAuth = deps.clearAuth || (async () => {});
        this.exit = deps.exit || ((code) => process.exit(code));
        this.log = deps.log || (() => {});
        this.schedule = deps.schedule || ((fn, ms) => setTimeout(fn, ms));
        this.cancel = deps.cancel || ((t) => clearTimeout(t));
        this.terminalAction = deps.terminalAction || process.env.WA_TERMINAL_ACTION || 'stay'; // exit+platform-restart loop kills the session
        this.rng = deps.rng;
        this.onState = deps.onState || ((state, patch) => health.setWaState(state, patch));
        this._waVersion = null;
        this._waVersionSource = null;

        this.attempts = 0;
        this.consecutiveInstantCloses = 0;
        this.forceLiveVersion = false;
        this.terminal = false;
        this.lastConflictAt = null;
        this.openAt = null;
        this._timer = null;
        this._stableTimer = null;
    }

    onConnecting(versionInfo) {
        if (versionInfo) {
            this._waVersion = versionInfo.version.join('.');
            this._waVersionSource = versionInfo.source;
        }
        this.onState('connecting', {
            attempts: this.attempts,
            waVersion: this._waVersion,
            waVersionSource: this._waVersionSource
        });
    }

    onOpen() {
        this.openAt = Date.now();
        // NOTE: consecutiveInstantCloses is NOT reset here — an instant-428
        // flap opens briefly each time, and resetting on open would defeat
        // the detector. It resets on stable open (below) or a non-instant close.
        this.onState('open');
        // Only a connection that STAYS open earns an attempt-counter reset;
        // the old code reset on every open, so a flap loop never backed off.
        if (this._stableTimer) this.cancel(this._stableTimer);
        this._stableTimer = this.schedule(() => {
            this.attempts = 0;
            this.consecutiveInstantCloses = 0;
            this.forceLiveVersion = false;
        }, STABLE_OPEN_MS);
        if (this._stableTimer && typeof this._stableTimer.unref === 'function') this._stableTimer.unref();
    }

    /**
     * Handle a connection close. Returns the classification (for tests/logs).
     * @param {object} close { statusCode, message }
     */
    async onClose(close = {}) {
        if (this._stableTimer) { this.cancel(this._stableTimer); this._stableTimer = null; }
        const openDurationMs = this.openAt ? Date.now() - this.openAt : null;
        this.openAt = null;

        const decision = classifyDisconnect({
            statusCode: close.statusCode,
            message: close.message,
            attempt: this.attempts,
            openDurationMs,
            consecutiveInstantCloses: this.consecutiveInstantCloses,
            rng: this.rng
        });

        if (decision.instantClose) this.consecutiveInstantCloses += 1;
        else if (openDurationMs !== null && openDurationMs >= 2000) this.consecutiveInstantCloses = 0;
        if (decision.refreshVersion) this.forceLiveVersion = true;

        this.onState(decision.action === 'terminal' ? 'terminal' : 'reconnecting', {
            lastCloseCode: decision.code,
            lastCloseReason: decision.reason,
            attempts: this.attempts + (decision.action === 'reconnect' ? 1 : 0),
            terminalAlert: decision.action === 'terminal' ? decision.alert : null
        });

        if (decision.alert) this.log('error', `[WA-TERMINAL] ${decision.alert}`);

        if (decision.action === 'terminal') {
            this.terminal = true;
            if (this._timer) { this.cancel(this._timer); this._timer = null; }
            if (decision.code === 440) this.lastConflictAt = Date.now();
            const conflictPreceded = this.lastConflictAt && (Date.now() - this.lastConflictAt) < 60 * 60 * 1000;
            if (decision.clearLocalAuth && conflictPreceded) {
                this.log('error', '[WA-TERMINAL] A 440 conflict preceded this close: NOT clearing any auth — another instance may be the legitimate holder of this session.');
            } else if (decision.clearLocalAuth) {
                // Local stores only (session dir + SQLite). The clearAuth
                // callback must never touch shared/Mega/Mongo auth.
                try { await this.clearAuth(decision); }
                catch (err) { this.log('error', `[WA-TERMINAL] clearAuth failed: ${err.message}`); }
            }
            if (this.terminalAction === 'stay') {
                this.log('error', '[WA-TERMINAL] Process stays up degraded (health DEGRADED, no restart loop); WhatsApp will NOT reconnect and this SESSION_ID will NOT be retried. Stop any duplicate instance, re-pair if needed, update SESSION_ID, then restart/redeploy once.');
            } else {
                this.log('error', '[WA-TERMINAL] Exiting cleanly (0). Fix the cause above, then redeploy/restart. No reconnect will be attempted.');
                this.exit(0);
            }
            return decision;
        }

        this.attempts += 1;
        this.log('connection',
            `[WA-RECONNECT] ${decision.reason} (${decision.code ?? 'unknown'}) attempt ${this.attempts} in ${(decision.delayMs / 1000).toFixed(1)}s` +
            (decision.refreshVersion ? ' (WA version force-refresh)' : ''));
        if (this._timer) this.cancel(this._timer);
        this._timer = this.schedule(() => {
            this._timer = null;
            if (!this.terminal) this.reconnect(decision);
        }, decision.delayMs);
        return decision;
    }

    /** Startup threw before a socket existed: same backoff, never a tight loop. */
    async onStartupError(err) {
        return this.onClose({ statusCode: null, message: err && err.message });
    }

    stop() {
        if (this._timer) { this.cancel(this._timer); this._timer = null; }
        if (this._stableTimer) { this.cancel(this._stableTimer); this._stableTimer = null; }
        this.onState('stopped');
    }
}

module.exports = { ConnectionManager, STABLE_OPEN_MS };
