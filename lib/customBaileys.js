'use strict';
/**
 * lib/customBaileys.js — THE custom Baileys file.
 *
 * Every fix/customisation that upstream @whiskeysockets/baileys does not
 * provide lives HERE, in this one file (owner directive, 2026-12-12).
 * Upstream is pinned exact in package.json and loaded only through the
 * loader section below; nothing patches node_modules.
 *
 * Sections (each was formerly lib/baileys/<name>.js; those paths are now
 * thin re-export shims so existing requires keep working):
 *   loader              single require(esm) choke point for upstream
 *   taxonomy            stream-error classification + jittered backoff
 *   health              real WA state for /health
 *   atomic              atomic creds writes + scoped auth-mirror helpers
 *   identity            persisted PN<->LID alias table + sameUser()
 *   version             per-connect WA version resolution
 *   encryption-recovery Signal reset + retry on encryption failures
 *   connection          reconnect state machine; 440/401 stand-down
 *   viewOnce            early view-once capture before gates/receipts
 *   enhance             socket decoration: status shield, buttons, rich
 *                       messages, keepalive, pre-key maintenance
 *
 * Rule for future fixes: if upstream Baileys doesn't do it, the fix goes
 * in this file — not in a new lib/baileys/* module, not in a plugin.
 * (Same principle to apply to litrop's copy later.)
 *
 * Exports: flat enhance API (decorateSocket, patchBaileysSocket, btn, ...)
 * for backwards compatibility, plus namespaced sections
 * (loader/taxonomy/health/atomic/identity/version/encryptionRecovery/
 * connection/enhance) and the lib/baileys/index.js flat surface.
 * Sections are assigned to module.exports as they initialise so circular
 * requires (richMessages -> baileys/loader shim -> here) see `loader`.
 */

module.exports = {};


/* =====================================================================
 * SECTION: loader — Upstream loader — single require(esm) choke point for pinned @whiskeysockets/baileys
 * (formerly lib/baileys/loader.js, consolidated verbatim)
 * ===================================================================== */
const __loader = module.exports.loader = (() => {
    /**
     * Single choke point for loading upstream Baileys.
     *
     * Baileys 7.x is ESM-only. This codebase is CommonJS (227 plugins), so we rely
     * on Node's require(esm) support (unflagged since Node 22.12 / 20.17 for
     * graphs without top-level await; Baileys 7.2.1 has none in its entry graph —
     * verified). That is the least invasive interop: no plugin rewrites, no
     * async bootstrap restructure. engines is pinned to >=22.12.0 accordingly.
     *
     * Every file that needs Baileys requires THIS module instead of the package
     * directly, so if require(esm) ever breaks upstream, only this file changes
     * (swap to a preloaded dynamic-import cache).
     *
     * Pin policy: exact version in package.json (no ^, no git deps, no forks).
     * Upgrade deliberately: read the changelog, bump the pin, run npm test.
     */
    let cached = null;

    function loadBaileys() {
        if (cached) return cached;
        try {
            cached = require('@whiskeysockets/baileys');
        } catch (err) {
            const hint = err && (err.code === 'ERR_REQUIRE_ESM' || err.code === 'ERR_REQUIRE_ASYNC_MODULE')
                ? `Baileys 7.x is ESM-only and needs Node >=22.12 (require(esm)); you are on ${process.version}. Upgrade Node (Dockerfile/render.yaml/koyeb use node:22).`
                : `Failed to load @whiskeysockets/baileys: ${err && err.message}. Run "npm ci --legacy-peer-deps" first.`;
            const wrapped = new Error(hint);
            wrapped.cause = err;
            throw wrapped;
        }
        return cached;
    }

    function baileysVersion() {
        try {
            return require('@whiskeysockets/baileys/package.json').version;
        } catch {
            return 'unknown';
        }
    }

    // Spread into a plain object: the ESM namespace object is not extensible,
    // so helpers cannot be attached to it directly.
    return { ...loadBaileys(), loadBaileys, baileysVersion };
})();


/* =====================================================================
 * SECTION: taxonomy — Disconnect taxonomy — stream-error classification + jittered backoff
 * (formerly lib/baileys/taxonomy.js, consolidated verbatim)
 * ===================================================================== */
const __taxonomy = module.exports.taxonomy = (() => {
    /**
     * Stream-error taxonomy + reconnect policy (pure, unit-tested).
     *
     * Baileys does not auto-reconnect; the caller classifies
     * lastDisconnect.error.output.statusCode and decides. The old code retried
     * everything forever at fixed delays (440 every 15s, 500 every 3s with the
     * attempt counter never incremented, 403 unhandled) — a hammering loop that
     * itself provokes stream drops and ban risk.
     *
     * Policy (Baileys 7.2.x mapping, aligned with WhatsApp Web):
     *  terminal  401 loggedOut / 403 forbidden / 402 / 406 / 411 multideviceMismatch
     *            440 connectionReplaced (duplicate instance!) / 500 badSession
     *            -> stop, alert, exit cleanly. NEVER hammer.
     *            401/500 also mean the stored auth is dead: clear ALL stores.
     *  quick     515 restartRequired -> reconnect in ~2s (normal after pairing)
     *  transient 408 / 428 / 503 / 405 / unknown -> jittered exponential backoff,
     *            capped ~60s. Instant 428/405 (close <2s after connect, x3) means
     *            the announced WA version / browser identity is being rejected:
     *            force-refresh the WA version before the next attempt.
     */

    const TERMINAL_CODES = new Set([401, 402, 403, 406, 411, 440, 500]);
    const CLEAR_AUTH_CODES = new Set(); // shared/Mega/Mongo auth is NEVER cleared on disconnect (kills the legitimate instance)
    const CLEAR_LOCAL_AUTH_CODES = new Set([401, 500]);
    const QUICK_CODES = new Set([515]);
    const VERSION_SUSPECT_CODES = new Set([405, 428]);

    const REASON_BY_CODE = {
        401: 'loggedOut', 402: 'paymentRequired/terminal', 403: 'forbidden',
        405: 'versionRejected', 406: 'notAcceptable/terminal', 408: 'timedOut/connectionLost',
        411: 'multideviceMismatch', 428: 'connectionClosed', 440: 'connectionReplaced',
        500: 'badSession', 503: 'unavailableService', 515: 'restartRequired'
    };

    /**
     * Jittered exponential backoff. attempt is 1-based.
     * delay = min(cap, base * 2^(attempt-1)) with full jitter in [50%, 100%].
     */
    function backoffDelayMs(attempt, opts = {}, rng = Math.random) {
        const base = opts.baseMs ?? 2000;
        const cap = opts.capMs ?? 60000;
        const exp = Math.min(cap, base * Math.pow(2, Math.max(0, attempt - 1)));
        return Math.round(exp * (0.5 + rng() * 0.5));
    }

    /**
     * Classify a disconnect.
     * @param {object} input
     * @param {number|null} input.statusCode  Boom statusCode from lastDisconnect
     * @param {string} [input.message]        error message (lower-cased internally)
     * @param {number} [input.attempt]        consecutive failed attempts so far (before this close)
     * @param {number|null} [input.openDurationMs] how long the socket was open (null if never opened)
     * @param {number} [input.consecutiveInstantCloses] instant 428/405 closes in a row before this one
     * @param {function} [input.rng]
     * @returns {{action:'terminal'|'reconnect', code:number|null, reason:string,
     *            delayMs:number, clearAuth:boolean, refreshVersion:boolean,
     *            instantClose:boolean, alert:string|null}}
     */
    function classifyDisconnect(input = {}) {
        const code = Number.isFinite(input.statusCode) ? input.statusCode : null;
        const message = String(input.message || '').toLowerCase();
        const attempt = Math.max(1, (input.attempt || 0) + 1);
        const openDurationMs = input.openDurationMs ?? null;
        const instantClose = openDurationMs !== null && openDurationMs < 2000;

        // Message-level terminal signals even without a clean code.
        const conflict = code === 440 || message.includes('conflict') || message.includes('connection replaced');
        const effectiveCode = conflict ? 440 : code;

        if (effectiveCode !== null && TERMINAL_CODES.has(effectiveCode)) {
            const alerts = {
                401: 'Session logged out (401). Shared auth NOT cleared (another instance may hold this session). Re-pair with a NEW session/SESSION_ID if this was the only instance — the old one will not be retried here.',
                403: 'Forbidden (403): account restricted/suspended or client rejected. Stopping — check the phone for a WhatsApp notice before restarting.',
                440: 'Connection replaced (440): ANOTHER instance is connected with the same session (e.g. Koyeb AND Render both live). This instance stands down. Run exactly ONE instance per session.',
                500: 'Bad session (500 on Baileys 7.2+): stored auth is corrupt/incomplete. Shared auth NOT cleared; re-pair required.',
                411: 'Multidevice mismatch (411): protocol/session version mismatch. Update Baileys and re-pair.'
            };
            return {
                action: 'terminal',
                code: effectiveCode,
                reason: REASON_BY_CODE[effectiveCode] || 'terminal',
                delayMs: 0,
                clearAuth: false,
                clearLocalAuth: CLEAR_LOCAL_AUTH_CODES.has(effectiveCode),
                refreshVersion: false,
                instantClose,
                alert: alerts[effectiveCode] || `Terminal disconnect (${effectiveCode}). Stopping; manual intervention required.`
            };
        }

        if (effectiveCode !== null && QUICK_CODES.has(effectiveCode)) {
            return {
                action: 'reconnect', code: effectiveCode, reason: REASON_BY_CODE[effectiveCode],
                delayMs: 2000, clearAuth: false, clearLocalAuth: false, refreshVersion: false, instantClose, alert: null
            };
        }

        const versionSuspect = effectiveCode !== null && VERSION_SUSPECT_CODES.has(effectiveCode) && instantClose;
        const refreshVersion = versionSuspect && (input.consecutiveInstantCloses || 0) + 1 >= 3;

        return {
            action: 'reconnect',
            code: effectiveCode,
            reason: (effectiveCode && REASON_BY_CODE[effectiveCode]) || 'transient/unknown',
            delayMs: backoffDelayMs(attempt, {}, input.rng),
            clearAuth: false, clearLocalAuth: false,
            refreshVersion,
            instantClose: versionSuspect,
            alert: refreshVersion
                ? 'Instant 428/405 three times in a row: announced WA version or browser identity is being rejected. Force-refreshing WA version on next connect.'
                : null
        };
    }

    return { classifyDisconnect, backoffDelayMs, TERMINAL_CODES, CLEAR_AUTH_CODES, CLEAR_LOCAL_AUTH_CODES, REASON_BY_CODE };
})();


/* =====================================================================
 * SECTION: health — Health state — real WA state for /health (degraded-but-alive terminal)
 * (formerly lib/baileys/health.js, consolidated verbatim)
 * ===================================================================== */
const __health = module.exports.health = (() => {
    /**
     * Real WhatsApp connection state for /health.
     *
     * The old /health always returned 200 with botConnected as a body field, so
     * platform health checks passed while the bot was logged out / down
     * overnight. Now:
     *   /healthz  liveness: 200 while the process is up (never triggers restarts
     *             for a WhatsApp-side problem).
     *   /health   readiness: 200 when WA is open, or connecting/reconnecting
     *             within the grace window (cold start, pairing, backoff);
     *             503 when terminal (401/403/440/…) or disconnected beyond grace.
     * Point platform health checks at /health with a grace period >= 120s so a
     * normal reconnect/backoff doesn't get the instance killed mid-recovery.
     */

    const GRACE_MS = Number(process.env.HEALTH_GRACE_MS) || 5 * 60 * 1000;

    const state = {
        waState: 'booting', // booting|connecting|open|reconnecting|terminal|stopped
        since: Date.now(),
        lastOpenAt: null,
        lastCloseCode: null,
        lastCloseReason: null,
        attempts: 0,
        waVersion: null,
        waVersionSource: null,
        terminalAlert: null
    };

    function setWaState(waState, patch = {}) {
        state.waState = waState;
        state.since = Date.now();
        Object.assign(state, patch);
        if (waState === 'open') {
            state.lastOpenAt = Date.now();
            state.attempts = 0;
            state.terminalAlert = null;
        }
    }

    function getHealth(now = Date.now()) {
        const ageMs = now - state.since;
        let healthy;
        if (state.waState === 'open') healthy = true;
        else if (state.waState === 'terminal' || state.waState === 'stopped') healthy = true; // liveness: 503 here made Koyeb restart us into a 440/401 session-killing loop
        else healthy = ageMs <= GRACE_MS; // booting/connecting/reconnecting within grace
        return {
            healthy,
            status: !healthy ? 'UNHEALTHY' : (state.waState === 'open' ? 'OK' : 'DEGRADED'),
            waState: state.waState,
            waStateAgeSec: Math.floor(ageMs / 1000),
            botConnected: state.waState === 'open',
            lastOpenAt: state.lastOpenAt ? new Date(state.lastOpenAt).toISOString() : null,
            lastCloseCode: state.lastCloseCode,
            lastCloseReason: state.lastCloseReason,
            reconnectAttempts: state.attempts,
            waVersion: state.waVersion,
            waVersionSource: state.waVersionSource,
            terminalAlert: state.terminalAlert,
            uptime: Math.floor(process.uptime())
        };
    }

    return { setWaState, getHealth, _state: state, GRACE_MS };
})();


/* =====================================================================
 * SECTION: atomic — Atomic creds writes + scoped Mongo auth-mirror helpers
 * (formerly lib/baileys/atomic.js, consolidated verbatim)
 * ===================================================================== */
const __atomic = module.exports.atomic = (() => {
    /**
     * Atomic file persistence + scoped Mongo auth-mirror helpers.
     *
     * Fixes:
     *  - creds.json was written with plain writeFileSync on every creds.update:
     *    a kill mid-write corrupts the only bootstrap copy. Now tmp+fsync+rename
     *    (+ directory fsync where supported).
     *  - Mongo auth mirror used a singleton `_id:'creds'`, unscoped
     *    `key:<type>:<id>` docs and `deleteMany({})` — two deployments sharing one
     *    Mongo DB overwrote/wiped each other. Docs are now scoped per account:
     *    `_id: '<scope>:creds'` / `'<scope>:key:<type>:<id>'` plus a `scope`
     *    field, and clears delete ONLY that scope. Legacy unscoped docs are read
     *    as a migration fallback but never deleted by scoped clears.
     */
    const fs = require('fs');
    const path = require('path');
    const crypto = require('crypto');

    function atomicWriteFileSync(filePath, data) {
        const dir = path.dirname(filePath);
        fs.mkdirSync(dir, { recursive: true });
        const tmp = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
        const fd = fs.openSync(tmp, 'w', 0o600);
        try {
            fs.writeFileSync(fd, data);
            fs.fsyncSync(fd);
        } finally {
            fs.closeSync(fd);
        }
        fs.renameSync(tmp, filePath);
        try {
            const dirFd = fs.openSync(dir, 'r');
            try { fs.fsyncSync(dirFd); } finally { fs.closeSync(dirFd); }
        } catch { /* directory fsync unsupported on some platforms */ }
    }

    /** Stable per-account scope id. AUTH_SCOPE_ID env wins (explicit instance scoping). */
    function authScopeId(meId) {
        const env = process.env.AUTH_SCOPE_ID && String(process.env.AUTH_SCOPE_ID).trim();
        if (env) return env.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || 'default';
        if (!meId) return 'unregistered';
        // Hash so the phone JID itself is not stored as a document id.
        return 'acct-' + crypto.createHash('sha256').update(String(meId)).digest('hex').slice(0, 16);
    }

    function scopedCredsDocId(scope) { return `${scope}:creds`; }
    function scopedKeyDocId(scope, type, id) { return `${scope}:key:${type}:${id}`; }
    /** Filter that matches ONLY this scope's docs. Never {}. */
    function scopedClearFilter(scope) { return { scope }; }

    return { atomicWriteFileSync, authScopeId, scopedCredsDocId, scopedKeyDocId, scopedClearFilter };
})();


/* =====================================================================
 * SECTION: identity — Identity — persisted PN<->LID alias table + sameUser()
 * (formerly lib/baileys/identity.js, consolidated verbatim)
 * ===================================================================== */
const __identity = module.exports.identity = (() => {
    /**
     * LID-aware identity.
     *
     * WhatsApp now addresses the same person as a phone JID
     * (2547…@s.whatsapp.net) in one context and an opaque LID (123…@lid) in
     * another. Identity comparisons keyed on the raw JID silently fail (owner /
     * admin / ban / mention checks). Resolution is one-way (PN -> LID via
     * network; LID -> PN only from pairs already seen), so we harvest every
     * PN<->LID pair inbound traffic reveals and persist the alias table:
     *   - MessageKey.remoteJid / remoteJidAlt (DMs)
     *   - MessageKey.participant / participantAlt (groups/broadcast/status)
     *   - group metadata participants (id + lid / phoneNumber pairs, owner/ownerPn)
     *   - 'lid-mapping.update' events ({lid, pn})
     *   - contacts.update (id + lid / phoneNumber)
     * Every identity check should go through sameUser() / canonicalId().
     * Canonical key = LID where known (PNs are the less reliable form going
     * forward); phone number becomes a display attribute, not a primary key.
     */
    const fs = require('fs');
    const path = require('path');
    const { atomicWriteFileSync } = __atomic;

    function normalizeJid(jid) {
        if (!jid || typeof jid !== 'string') return null;
        const [userPart, server] = jid.split('@');
        if (!server) return null;
        const user = userPart.split(':')[0].split('.')[0];
        if (!user) return null;
        return `${user}@${server}`;
    }

    const isPnJid = (jid) => typeof jid === 'string' && jid.endsWith('@s.whatsapp.net');
    const isLidJid = (jid) => typeof jid === 'string' && jid.endsWith('@lid');

    class LidAliasStore {
        /**
         * @param {object} [opts] { filePath } — defaults to data/lid-aliases.json
         *   (LID_ALIAS_FILE env override). Pass filePath:null for in-memory only.
         */
        constructor(opts = {}) {
            this.filePath = opts.filePath === null
                ? null
                : (opts.filePath || process.env.LID_ALIAS_FILE || path.join(__dirname, '..', 'data', 'lid-aliases.json'));
            this.pnToLid = new Map();
            this.lidToPn = new Map();
            this._saveTimer = null;
            this._load();
        }

        _load() {
            if (!this.filePath) return;
            try {
                const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
                for (const [pn, lid] of Object.entries(raw.pnToLid || {})) {
                    this.pnToLid.set(pn, lid);
                    this.lidToPn.set(lid, pn);
                }
            } catch { /* first boot / corrupt file: start empty, relearn from traffic */ }
        }

        _scheduleSave() {
            if (!this.filePath || this._saveTimer) return;
            // Debounced but NOT unref()'d: a pending alias save must not be lost
            // to a clean shutdown racing the timer. flush() forces it.
            this._saveTimer = setTimeout(() => { this._saveTimer = null; this.flush(); }, 2000);
        }

        flush() {
            if (this._saveTimer) { clearTimeout(this._saveTimer); this._saveTimer = null; }
            if (!this.filePath) return;
            try {
                atomicWriteFileSync(this.filePath, JSON.stringify({ pnToLid: Object.fromEntries(this.pnToLid) }));
            } catch { /* alias table is a cache; never crash the bot over it */ }
        }

        /** Learn a pair from any two JIDs; no-op unless one is PN and other is LID. Returns true if new. */
        learn(a, b) {
            const ja = normalizeJid(a);
            const jb = normalizeJid(b);
            if (!ja || !jb || ja === jb) return false;
            let pn = null, lid = null;
            if (isPnJid(ja) && isLidJid(jb)) { pn = ja; lid = jb; }
            else if (isLidJid(ja) && isPnJid(jb)) { pn = jb; lid = ja; }
            else return false;
            if (this.pnToLid.get(pn) === lid) return false;
            this.pnToLid.set(pn, lid);
            this.lidToPn.set(lid, pn);
            this._scheduleSave();
            return true;
        }

        learnFromMessageKey(key) {
            if (!key) return;
            this.learn(key.remoteJid, key.remoteJidAlt);
            this.learn(key.participant, key.participantAlt);
            // Status/broadcast keys sometimes carry participantPn alongside a LID participant.
            this.learn(key.participant, key.participantPn);
        }

        learnFromGroupMetadata(metadata) {
            if (!metadata) return;
            this.learn(metadata.owner, metadata.ownerPn);
            for (const p of metadata.participants || []) {
                this.learn(p.id, p.lid);
                this.learn(p.id, p.phoneNumber);
                this.learn(p.lid, p.phoneNumber);
            }
        }

        learnFromContact(contact) {
            if (!contact) return;
            this.learn(contact.id, contact.lid);
            this.learn(contact.id, contact.phoneNumber);
            this.learn(contact.lid, contact.phoneNumber);
        }

        learnFromLidMappingUpdate(update) {
            if (!update) return;
            this.learn(update.lid, update.pn);
        }

        /** Canonical identity key: LID where known, else the normalized JID. */
        canonicalId(jid) {
            const j = normalizeJid(jid);
            if (!j) return null;
            if (isLidJid(j)) return j;
            if (isPnJid(j)) return this.pnToLid.get(j) || j;
            return j;
        }

        lidForPn(jid) { const j = normalizeJid(jid); return j ? (this.pnToLid.get(j) || null) : null; }
        pnForLid(jid) { const j = normalizeJid(jid); return j ? (this.lidToPn.get(j) || null) : null; }

        get size() { return this.pnToLid.size; }
    }

    /**
     * The one identity comparison. True if a and b are the same user in any
     * addressing form (PN, LID, device-suffixed), using the alias table.
     * Accepts bare phone numbers ("2547…") as PN shorthand.
     */
    function sameUser(a, b, store) {
        const norm = (x) => {
            if (!x) return null;
            const s = String(x).trim();
            if (/^\d{7,15}$/.test(s)) return `${s}@s.whatsapp.net`;
            return normalizeJid(s);
        };
        const ja = norm(a);
        const jb = norm(b);
        if (!ja || !jb) return false;
        if (ja === jb) return true;
        if (!store) return false;
        return store.canonicalId(ja) === store.canonicalId(jb);
    }

    // Process-wide default store, fed by index.js event hooks.
    let defaultStore = null;
    function getDefaultAliasStore() {
        if (!defaultStore) defaultStore = new LidAliasStore();
        return defaultStore;
    }

    /**
     * Resolve any user JID to its phone JID when a pairing is known:
     * alternate-address fields on the message key, the harvested alias
     * table, group participant records, then Baileys' own LID mapping.
     * Returns null when only an opaque LID is known — a LID's digits are
     * NOT a phone number and must never be presented as one.
     */
    async function resolvePnJid(sock, jid, opts = {}) {
        const candidates = [jid, ...(opts.altJids || [])].map(normalizeJid).filter(Boolean);
        for (const c of candidates) if (isPnJid(c)) return c;
        const store = opts.store || getDefaultAliasStore();
        for (const c of candidates) {
            const pn = store.pnForLid(c);
            if (pn) return pn;
        }
        for (const p of opts.participants || []) {
            store.learnFromGroupMetadata({ participants: [p] });
            const forms = [p.id, p.lid, p.phoneNumber].map(normalizeJid).filter(Boolean);
            if (candidates.some((c) => forms.includes(c))) {
                const pn = forms.find(isPnJid);
                if (pn) return pn;
            }
        }
        const lid = candidates.find(isLidJid);
        const mapping = sock && sock.signalRepository && sock.signalRepository.lidMapping;
        if (lid && mapping && typeof mapping.getPNForLID === 'function') {
            try {
                const mapped = normalizeJid(await mapping.getPNForLID(lid));
                if (mapped && isPnJid(mapped)) { store.learn(mapped, lid); return mapped; }
            } catch { /* mapping is best-effort */ }
        }
        return null;
    }

    return { LidAliasStore, sameUser, normalizeJid, isPnJid, isLidJid, getDefaultAliasStore, resolvePnJid };
})();


/* =====================================================================
 * SECTION: version — WA version resolution — per-connect, isLatest checks
 * (formerly lib/baileys/version.js, consolidated verbatim)
 * ===================================================================== */
const __version = module.exports.version = (() => {
    /**
     * Per-connect WA Web version resolution.
     *
     * The announced version [2,3000,<rev>] expires; WhatsApp then closes the
     * socket instantly with 428/405 on every connect. The fetch helpers NEVER
     * throw: on failure they return { version: <stale bundled default>,
     * isLatest: false, error }. A try/catch around them silently reverts to the
     * broken version — so isLatest MUST be checked (the old code did check it,
     * but then fell back to a hardcoded floor that also goes stale).
     *
     * Resolution order per connect:
     *   1. WA_VERSION env override ("2,3000,1058..." or "2.3000.1058...")
     *   2. fetchLatestBaileysVersion() if isLatest (maintainer-recommended)
     *   3. fetchLatestWaWebVersion() if isLatest (live web.whatsapp.com rev)
     *   4. last-known-good cached from a previous successful fetch
     *   5. bundled default from the pinned Baileys (whatever the helper returned)
     * With forceLive (instant-428 detector fired), live WA Web version wins over
     * the Baileys-recommended one, because the recommended one is being rejected.
     */

    function parseVersion(value) {
        if (Array.isArray(value) && value.length >= 3) {
            const nums = value.slice(0, 3).map(Number);
            return nums.every(Number.isFinite) ? nums : null;
        }
        if (typeof value === 'string' && value.trim()) {
            const nums = value.trim().split(/[.,]/).map(Number);
            return nums.length >= 3 && nums.slice(0, 3).every(Number.isFinite) ? nums.slice(0, 3) : null;
        }
        return null;
    }

    function compareVersions(a, b) {
        for (let i = 0; i < 3; i++) {
            if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1;
        }
        return 0;
    }

    class WaVersionResolver {
        /**
         * @param {object} deps injectable for tests
         * @param {function} deps.fetchLatestBaileysVersion
         * @param {function} deps.fetchLatestWaWebVersion
         * @param {string} [deps.envOverride]
         * @param {function} [deps.log]
         */
        constructor(deps = {}) {
            this.fetchBaileys = deps.fetchLatestBaileysVersion;
            this.fetchWaWeb = deps.fetchLatestWaWebVersion;
            this.envOverride = deps.envOverride ?? process.env.WA_VERSION;
            this.log = deps.log || (() => {});
            this.lastKnownGood = null; // last version fetched with isLatest=true
        }

        async _tryFetch(fn, arg) {
            if (typeof fn !== 'function') return null;
            try {
                const res = arg === undefined ? await fn() : await fn(arg);
                const version = parseVersion(res && res.version);
                if (!version) return null;
                return { version, isLatest: res.isLatest === true, error: res.error || null };
            } catch (err) {
                return { version: null, isLatest: false, error: err };
            }
        }

        /**
         * @param {object} [opts] { forceLive: boolean }
         * @returns {Promise<{version:number[], source:string, isLatest:boolean, stale:boolean}>}
         */
        async resolve(opts = {}) {
            const envVersion = parseVersion(this.envOverride);
            if (envVersion) {
                return { version: envVersion, source: 'env-override', isLatest: false, stale: false };
            }

            const [baileysRes, waRes] = await Promise.all([
                this._tryFetch(this.fetchBaileys),
                this._tryFetch(this.fetchWaWeb, {})
            ]);

            const candidates = opts.forceLive
                ? [['wa-web-live', waRes], ['baileys-recommended', baileysRes]]
                : [['baileys-recommended', baileysRes], ['wa-web-live', waRes]];

            for (const [source, res] of candidates) {
                if (res && res.version && res.isLatest) {
                    // Never go backwards from a version we already know is live.
                    if (!this.lastKnownGood || compareVersions(res.version, this.lastKnownGood) >= 0 || opts.forceLive) {
                        this.lastKnownGood = res.version;
                    }
                    const chosen = compareVersions(res.version, this.lastKnownGood) >= 0 ? res.version : this.lastKnownGood;
                    this.log(`[WA-VERSION] ${chosen.join('.')} via ${source} (isLatest=true${opts.forceLive ? ', forceLive' : ''})`);
                    return { version: chosen, source, isLatest: true, stale: false };
                }
            }

            // Both helpers failed / returned stale bundled defaults. Detect and say so.
            if (this.lastKnownGood) {
                this.log(`[WA-VERSION] fetch helpers returned stale/non-latest; using last-known-good ${this.lastKnownGood.join('.')}`);
                return { version: this.lastKnownGood, source: 'last-known-good', isLatest: false, stale: true };
            }
            const bundled = (baileysRes && baileysRes.version) || (waRes && waRes.version);
            if (bundled) {
                this.log(`[WA-VERSION] WARNING: only stale bundled version ${bundled.join('.')} available (isLatest=false). Connect may be rejected with 428/405.`);
                return { version: bundled, source: 'bundled-stale', isLatest: false, stale: true };
            }
            throw new Error('Could not resolve any WA Web version (fetch helpers returned nothing usable)');
        }
    }

    return { WaVersionResolver, parseVersion, compareVersions };
})();


/* =====================================================================
 * SECTION: encryption-recovery — Encryption recovery — Signal session reset + retry on 'All encryptions failed'
 * (formerly lib/baileys/encryption-recovery.js, consolidated verbatim)
 * ===================================================================== */
const __encryptionRecovery = module.exports.encryptionRecovery = (() => {
    /**
     * Recovery for "All encryptions failed" (createParticipantNodes).
     *
     * Seen live 2026-12-12 after re-pairing: the bot restored creds-only
     * from the session scanner, so its Signal store had no (or stale)
     * sessions for existing chats and the first send (ping) failed to
     * encrypt for every participant device. The fix is a one-shot reset:
     * delete the Signal session for the target JID, force assertSessions
     * (fresh pre-key bundle fetch), then retry the send exactly once.
     * A second failure propagates — never loop.
     */

    const ENCRYPTION_ERROR_RE = /all encryptions failed|createparticipantnodes|no sessions|session.*not found|invalid.*session|bad mac/i;

    function isEncryptionError(err) {
        return !!err && ENCRYPTION_ERROR_RE.test(String(err.message || err));
    }

    /**
     * Run sendFn; on an encryption failure, reset the Signal sessions and
     * retry (max 2 recovery stages, never loop). Stage 2 re-enumerates
     * devices uncached and resets again: a persisted store (SQLite/Mongo
     * mirror on Koyeb) can resurrect stale per-device sessions after the
     * first reset, while a fresh creds-only store sends first try
     * (verified locally 2026-12-12 with the live session). Per-device
     * failure causes from err.data.failed are logged (digits masked) —
     * "All encryptions failed" alone is undiagnosable.
     */

    /**
     * Resolve own PN + LID JIDs correctly. Baileys 7 sock.user.id can be a
     * LID ("123:63@lid"), NOT a phone JID — deriving self as
     * user.id.split(':')[0] + '@s.whatsapp.net' then yields a nonexistent
     * number, and every self-send fails "All encryptions failed" while
     * recovery resets that same wrong JID (live 2026-12-12 Koyeb; local
     * test to the true PN JID sent first try). Prefer a PN-shaped
     * creds.me.id / user.id, else map LID -> PN via lidMapping.
     */
    async function resolveSelfJids(sock) {
        const bare = (j) => j ? String(j).split(':')[0].split('@')[0] : null;
        const domain = (j) => j && String(j).includes('@') ? String(j).split('@')[1] : null;
        let pn = null, lid = null;
        const candidates = [
            sock && sock.authState && sock.authState.creds && sock.authState.creds.me && sock.authState.creds.me.id,
            sock && sock.user && sock.user.id,
        ];
        for (const c of candidates) {
            if (!c) continue;
            if (domain(c) === 's.whatsapp.net' && !pn) pn = bare(c) + '@s.whatsapp.net';
            if (domain(c) === 'lid' && !lid) lid = bare(c) + '@lid';
        }
        const userLid = sock && sock.user && sock.user.lid;
        if (userLid && !lid) lid = bare(userLid) + '@lid';
        if (!pn && lid && sock && sock.signalRepository && sock.signalRepository.lidMapping
            && typeof sock.signalRepository.lidMapping.getPNForLID === 'function') {
            try {
                const mapped = await sock.signalRepository.lidMapping.getPNForLID(lid);
                if (mapped) pn = bare(mapped) + '@s.whatsapp.net';
            } catch {}
        }
        return { pn, lid };
    }

    async function sendWithEncryptionRecovery(sock, jid, sendFn, log = () => {}) {
        const maskDigits = (v) => String(v ?? '').replace(/\d(?=\d{2})/g, '*');
        let lastErr;
        for (let stage = 0; stage <= 2; stage++) {
            try {
                return await sendFn();
            } catch (err) {
                lastErr = err;
                if (!isEncryptionError(err) || !jid || jid === 'status@broadcast' || stage === 2) throw err;
                const firstCause = err && err.data && err.data.firstCause;
                const failed = err && err.data && Array.isArray(err.data.failed)
                    ? err.data.failed.map(f => `${maskDigits(f.jid)}: ${maskDigits(f.error)}`).join('; ')
                    : '';
                log('warning', `[ENCRYPTION-RECOVERY] stage ${stage + 1}/2 ${err.message}${firstCause ? ` (cause: ${maskDigits(firstCause.message || firstCause)})` : ''}${failed ? ` [failed: ${failed}]` : ''} — resetting Signal sessions and retrying`);
                // Self-sends encrypt to own devices under BOTH PN and LID
                // identities; resetting only the target JID leaves the stale
                // counterpart session in place and the retry fails identically
                // (live 2026-12-12 connection message). Reset both.
                const resetJids = new Set([jid]);
                const { pn: selfPn, lid: selfLid } = await resolveSelfJids(sock);
                // Also treat the legacy wrong derivation (LID digits as PN)
                // as self, so a caller still passing it gets both real
                // identities reset/asserted.
                const legacySelf = sock && sock.user && sock.user.id
                    ? String(sock.user.id).split(':')[0].split('@')[0] + '@s.whatsapp.net' : null;
                if (jid === selfPn || jid === selfLid || jid === legacySelf) {
                    if (selfPn) resetJids.add(selfPn);
                    if (selfLid) resetJids.add(selfLid);
                }
                // Device-level: sessions are per-device; resetting only the
                // bare user JID leaves stale per-device sessions (own
                // phone/companion devices) that fail identically on retry.
                try {
                    if (sock && typeof sock.getUSyncDevices === 'function') {
                        const devs = await sock.getUSyncDevices([...resetJids], false, false);
                        for (const d of devs || []) if (d && d.jid) resetJids.add(d.jid);
                    }
                } catch (e) {
                    log('warning', `[ENCRYPTION-RECOVERY] device enumeration failed: ${e.message}`);
                }
                const jids = [...resetJids];
                try {
                    if (sock && sock.signalRepository && typeof sock.signalRepository.deleteSession === 'function') {
                        // Omitted scope clears both default + status stores.
                        await sock.signalRepository.deleteSession(jids);
                    }
                } catch (e) {
                    log('warning', `[ENCRYPTION-RECOVERY] deleteSession failed: ${e.message}`);
                }
                try {
                    if (sock && typeof sock.assertSessions === 'function') {
                        await sock.assertSessions(jids, true);
                    }
                } catch (e) {
                    log('warning', `[ENCRYPTION-RECOVERY] assertSessions failed: ${e.message}`);
                }
            }
        }
        throw lastErr;
    }

    return { isEncryptionError, sendWithEncryptionRecovery, resolveSelfJids, ENCRYPTION_ERROR_RE };
})();


/* =====================================================================
 * SECTION: connection — Connection manager — reconnect state machine, 440/401 stand-down (no auth clearing)
 * (formerly lib/baileys/connection.js, consolidated verbatim)
 * ===================================================================== */
const __connection = module.exports.connection = (() => {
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
    const { classifyDisconnect } = __taxonomy;
    const health = __health;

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

    return { ConnectionManager, STABLE_OPEN_MS };
})();


/* =====================================================================
 * SECTION: viewOnce — early view-once capture (non-upstream; owner rule:
 * custom fixes live in this file). Upstream Baileys only gives us the
 * decrypted stanza; by the time plugins run, autoread/mode/dedupe/age
 * gates and read receipts may have burned or skipped the media, and a
 * quoted .vv copy often arrives with url/mediaKey stripped. So capture
 * is installed by patchBaileysSocket BEFORE any other messages.upsert
 * listener exists (decorateSocket runs before index/multi handlers):
 * unwrap V1/V2/V2Extension/ephemeral/deviceSent/documentWithCaption,
 * download the buffer immediately (direct content first; reupload-
 * request only on 404/410), cache bounded by stanzaId+chat, and hold
 * read receipts for pending captures until the download settles.
 * ===================================================================== */
const __viewOnce = module.exports.viewOnce = (() => {
    const WRAPPERS = ['viewOnceMessageV2Extension', 'viewOnceMessageV2', 'viewOnceMessage',
        'ephemeralMessage', 'deviceSentMessage', 'documentWithCaptionMessage'];
    const MEDIA_KEYS = [['imageMessage', 'image'], ['videoMessage', 'video'],
        ['audioMessage', 'audio'], ['documentMessage', 'document']];
    const MAX_ENTRIES = 100;
    const MAX_BYTES = 64 * 1024 * 1024;
    const MAX_SINGLE_BYTES = 32 * 1024 * 1024;
    const TTL_MS = 6 * 60 * 60 * 1000;
    const RECEIPT_HOLD_MS = 20000;

    function unwrapViewOnce(content, depth = 0) {
        if (!content || typeof content !== 'object' || depth > 8) return { inner: content, wrapper: null };
        for (const w of WRAPPERS) {
            if (content[w]?.message) {
                const sub = unwrapViewOnce(content[w].message, depth + 1);
                return { inner: sub.inner, wrapper: sub.wrapper || w };
            }
        }
        return { inner: content, wrapper: null };
    }

    /** Extract view-once media from a full message or raw content. */
    function extractViewOnce(message) {
        const raw = message?.message || message || {};
        const { inner, wrapper } = unwrapViewOnce(raw);
        const isViewOnceWrapper = !!wrapper && wrapper.startsWith('viewOnce');
        for (const [key, type] of MEDIA_KEYS) {
            const media = inner?.[key];
            if (media && (isViewOnceWrapper || media.viewOnce)) {
                return { media, type, wrapper: wrapper || 'flag' };
            }
        }
        return null;
    }

    function toBuffer(v) {
        if (!v) return v;
        if (Buffer.isBuffer(v)) return v;
        if (v instanceof Uint8Array) return Buffer.from(v);
        if (Array.isArray(v)) return Buffer.from(v);
        if (typeof v === 'object' && v.type === 'Buffer' && Array.isArray(v.data)) return Buffer.from(v.data);
        if (typeof v === 'string') {
            try { const b = Buffer.from(v, 'base64'); if (b.length) return b; } catch (_) {}
        }
        return v;
    }

    function normalizeViewOnceMedia(media) {
        if (!media || typeof media !== 'object') return media;
        const out = { ...media };
        for (const k of ['mediaKey', 'fileEncSha256', 'fileSha256', 'thumbnailSha256']) {
            if (out[k] !== undefined) out[k] = toBuffer(out[k]);
        }
        if (out.fileLength && typeof out.fileLength === 'object') {
            out.fileLength = Number(out.fileLength.low ?? out.fileLength.toString?.() ?? 0) || undefined;
        }
        return out;
    }

    function chatKind(jid) {
        const j = String(jid || '');
        if (j.endsWith('@g.us')) return 'group';
        if (j.endsWith('@lid')) return 'lid';
        if (j === 'status@broadcast') return 'status';
        if (j.endsWith('@s.whatsapp.net')) return 'pn';
        return 'other';
    }

    // Masked reason: never log media urls/keys.
    function safeReason(err) {
        return String(err?.output?.statusCode || err?.status || err?.message || err || 'unknown')
            .replace(/https?:\/\/\S+/g, '<url>').slice(0, 160);
    }

    function isExpiredMediaError(err) {
        const code = err?.output?.statusCode || err?.status || err?.statusCode;
        if (code === 404 || code === 410) return true;
        return /\b(404|410)\b/.test(String(err?.message || ''));
    }

    async function streamToBuffer(stream, cap = MAX_SINGLE_BYTES) {
        if (Buffer.isBuffer(stream)) return stream;
        const chunks = [];
        let total = 0;
        for await (const c of stream) {
            const b = Buffer.isBuffer(c) ? c : Buffer.from(c);
            total += b.length;
            if (total > cap) throw new Error(`view-once media exceeds ${cap} byte capture cap`);
            chunks.push(b);
        }
        return Buffer.concat(chunks);
    }

    /**
     * Install early capture on a decorated socket. Idempotent per socket.
     * options: { viewOnceLoader, viewOnceLogger, viewOnceRetryDelayMs,
     *            viewOnceReceiptHoldMs }
     */
    function installViewOnceCapture(sock, options = {}) {
        if (!sock || sock._viewOnceCaptureInstalled) return sock;
        sock._viewOnceCaptureInstalled = true;
        const loader = options.viewOnceLoader || options.loader || __loader;
        const log = typeof options.viewOnceLogger === 'function'
            ? options.viewOnceLogger
            : (line) => console.log(line);
        const retryDelayMs = options.viewOnceRetryDelayMs ?? 400;
        const receiptHoldMs = options.viewOnceReceiptHoldMs ?? RECEIPT_HOLD_MS;

        const cache = new Map();   // `${chat}:${id}` -> entry
        const byId = new Map();    // id -> cache key
        const pending = new Map(); // id -> Promise<entry|null>
        let cacheBytes = 0;

        function prune(now = Date.now()) {
            for (const [k, e] of cache) {
                if (now - e.at > TTL_MS) {
                    cacheBytes -= e.bytes || 0;
                    cache.delete(k);
                    if (byId.get(e.id) === k) byId.delete(e.id);
                }
            }
            while (cache.size > MAX_ENTRIES || cacheBytes > MAX_BYTES) {
                const first = cache.keys().next().value;
                if (first === undefined) break;
                const e = cache.get(first);
                cacheBytes -= e?.bytes || 0;
                cache.delete(first);
                if (e && byId.get(e.id) === first) byId.delete(e.id);
            }
        }

        function storeEntry(message, found, buffer) {
            const id = message?.key?.id;
            const chat = message?.key?.remoteJid || '';
            if (!id) return null;
            prune();
            const key = `${chat}:${id}`;
            const prev = cache.get(key);
            if (prev) cacheBytes -= prev.bytes || 0;
            const entry = {
                id, chat, message, media: normalizeViewOnceMedia(found.media),
                type: found.type, wrapper: found.wrapper,
                buffer: buffer?.length ? buffer : prev?.buffer,
                at: Date.now(), bytes: buffer?.length || prev?.bytes || 0
            };
            cache.set(key, entry);
            byId.set(id, key);
            cacheBytes += entry.bytes;
            prune();
            // Bridge to the shared plugin cache so .vv/antivv cache-first
            // paths hit even if they resolve through lib/viewOnceMedia.
            try { require('./viewOnceMedia').cacheMessage(message, entry.buffer); } catch (_) {}
            return entry;
        }

        function lookup(stanzaId, chatId) {
            if (!stanzaId) return null;
            prune();
            if (chatId && cache.has(`${chatId}:${stanzaId}`)) return cache.get(`${chatId}:${stanzaId}`);
            const key = byId.get(stanzaId);
            return key ? cache.get(key) || null : null;
        }

        async function directDownload(media, type) {
            if (!loader.downloadContentFromMessage) throw new Error('downloadContentFromMessage unavailable');
            if (!(media.url || media.directPath) || !media.mediaKey) {
                throw new Error('view-once media missing url/directPath/mediaKey at capture');
            }
            return streamToBuffer(await loader.downloadContentFromMessage(media, type));
        }

        async function reuploadDownload(message, found) {
            // Expired-media path only: ask sender device to re-upload.
            if (typeof sock.updateMediaMessage === 'function') {
                const updated = await sock.updateMediaMessage(message);
                const refound = extractViewOnce(updated) || found;
                return directDownload(normalizeViewOnceMedia(refound.media), refound.type);
            }
            if (loader.downloadMediaMessage) {
                return streamToBuffer(await loader.downloadMediaMessage(
                    { key: message.key, message: message.message }, 'buffer', {},
                    { reuploadRequest: sock.updateMediaMessage?.bind(sock) }
                ));
            }
            throw new Error('no reupload path available for expired view-once media');
        }

        async function downloadNow(message, found) {
            const media = normalizeViewOnceMedia(found.media);
            try {
                return await directDownload(media, found.type);
            } catch (err) {
                if (isExpiredMediaError(err)) {
                    log(`[VIEWONCE] stage=reupload id=…${String(message.key.id).slice(-4)} reason=${safeReason(err)}`);
                    return reuploadDownload(message, found);
                }
                if (retryDelayMs > 0) await new Promise(r => setTimeout(r, retryDelayMs));
                try {
                    return await directDownload(media, found.type);
                } catch (err2) {
                    if (isExpiredMediaError(err2)) return reuploadDownload(message, found);
                    throw err2;
                }
            }
        }

        /**
         * Capture one message now. Registers pending synchronously so a
         * read receipt racing in the same tick is held. Returns entry|null
         * (null = not view-once). Download failures resolve to an entry
         * without buffer (message still cached) and are logged masked.
         */
        function captureViewOnce(message) {
            const found = extractViewOnce(message);
            if (!found || !message?.key?.id) return Promise.resolve(null);
            const id = message.key.id;
            const existing = lookup(id, message.key.remoteJid);
            if (existing?.buffer?.length) return Promise.resolve(existing);
            if (pending.has(id)) return pending.get(id);
            const media = found.media || {};
            log(`[VIEWONCE] stage=seen id=…${String(id).slice(-4)} chat=${chatKind(message.key.remoteJid)}`
                + ` fromMe=${!!message.key.fromMe} type=${found.type} wrapper=${found.wrapper}`
                + ` url=${!!media.url} directPath=${!!media.directPath} mediaKey=${!!media.mediaKey}`);
            storeEntry(message, found, null);
            const job = (async () => {
                try {
                    const buffer = await downloadNow(message, found);
                    if (!buffer?.length) throw new Error('empty view-once download');
                    const entry = storeEntry(message, found, buffer);
                    log(`[VIEWONCE] stage=downloaded id=…${String(id).slice(-4)} type=${found.type} bytes=${buffer.length}`);
                    return entry;
                } catch (err) {
                    log(`[VIEWONCE] stage=failed id=…${String(id).slice(-4)} type=${found.type} reason=${safeReason(err)}`);
                    return lookup(id, message.key.remoteJid);
                } finally {
                    pending.delete(id);
                }
            })();
            pending.set(id, job);
            return job;
        }

        /** Cache-first retrieval for antivv/.vv. Awaits in-flight capture. */
        async function getViewOnceMedia(stanzaId, chatId) {
            const hit = lookup(stanzaId, chatId);
            if (hit?.buffer?.length) return hit;
            if (pending.has(stanzaId)) {
                const entry = await pending.get(stanzaId).catch(() => null);
                if (entry?.buffer?.length) return entry;
            }
            try {
                const shared = require('./viewOnceMedia').getCached(stanzaId);
                if (shared?.buffer?.length) {
                    return { id: stanzaId, chat: chatId || '', message: shared.message,
                        media: shared.media, type: shared.type, buffer: shared.buffer, bytes: shared.bytes };
                }
            } catch (_) {}
            return hit || null;
        }

        // Hold read receipts for pending view-once captures: a read/played
        // receipt can burn the media before the buffer lands. Delivery /
        // inactive receipts pass through untouched (offline dequeue).
        async function holdForPending(ids) {
            const jobs = (ids || []).filter(id => pending.has(id)).map(id => pending.get(id));
            if (!jobs.length) return;
            await Promise.race([
                Promise.allSettled(jobs),
                new Promise(r => setTimeout(r, receiptHoldMs))
            ]);
        }

        if (typeof sock.readMessages === 'function' && !sock._viewOnceReadWrapped) {
            sock._viewOnceReadWrapped = true;
            const originalReadMessages = sock.readMessages;
            sock.readMessages = async function (keys) {
                await holdForPending((keys || []).map(k => k?.id));
                return originalReadMessages.call(this, keys);
            };
        }
        for (const name of ['sendReceipt', 'sendReadReceipt']) {
            if (typeof sock[name] === 'function' && !sock[`_viewOnce_${name}Wrapped`]) {
                sock[`_viewOnce_${name}Wrapped`] = true;
                const original = sock[name];
                sock[name] = async function (...args) {
                    const type = args[3];
                    const isRead = name === 'sendReadReceipt' || !type
                        || type === 'read' || type === 'read-self' || type === 'played';
                    if (isRead) {
                        const ids = Array.isArray(args[2]) ? args[2] : [args[2]].filter(Boolean);
                        await holdForPending(ids);
                    }
                    return original.apply(this, args);
                };
            }
        }

        // Early hooks: registered during decorateSocket, i.e. before the
        // index.js / multi-session messages.upsert listeners, autoread,
        // mode gates, dedupe and age skips.
        if (sock.ev && typeof sock.ev.on === 'function') {
            sock.ev.on('messages.upsert', (update) => {
                for (const m of update?.messages || []) {
                    try { captureViewOnce(m); } catch (err) {
                        log(`[VIEWONCE] stage=failed reason=${safeReason(err)}`);
                    }
                }
            });
            sock.ev.on('messaging-history.set', (update) => {
                for (const m of update?.messages || []) {
                    try { captureViewOnce(m); } catch (_) {}
                }
            });
        }

        sock.captureViewOnce = captureViewOnce;
        sock.getViewOnceMedia = getViewOnceMedia;
        sock.viewOnceCacheStats = () => { prune(); return { entries: cache.size, bytes: cacheBytes, pending: pending.size }; };
        return sock;
    }

    return { extractViewOnce, unwrapViewOnce, normalizeViewOnceMedia, installViewOnceCapture,
        isExpiredMediaError, _bounds: { MAX_ENTRIES, MAX_BYTES, MAX_SINGLE_BYTES, TTL_MS } };
})();


/* =====================================================================
 * SECTION: enhance — Socket enhancement — status shield, native-flow buttons, rich messages, keepalive, pre-key maintenance, newsletter gap-fill
 * (formerly lib/baileys/enhance.js, consolidated verbatim)
 * ===================================================================== */
const __enhance = module.exports.enhance = (() => {

    /**
     * Socket enhancement layer of the custom Baileys library (lib/baileys/).
     *
     * Ported from the old lib/customBaileys.js monkey-patch layer onto pinned
     * upstream Baileys 7.2.1, using only public socket surface (wrapping
     * sock.sendMessage/relayMessage/query + adding helper methods). NO
     * node_modules patching, NO string-replace boot patch — both are gone.
     *
     * Ported: status-reaction shield, native-flow buttons + ButtonV2, rich
     * message helpers, multi-tier getMessage, keepalive watchdog, pre-key
     * maintenance, healSession, newsletter helpers (only where upstream 7.2.x
     * lacks the method — upstream now ships a full newsletter suite).
     * Gated OFF by default: legacy CB:status ack hook (LEGACY_STATUS_ACK=true).
     *   On 6.7.x it worked around the sendMessageAck 500-stream-error bug;
     *   7.2.x fixes the ack/stream-error mapping upstream and deliberately
     *   sends no delivery ACKs (WhatsApp bans accounts that send them), so
     *   re-acking status stanzas is now a ban risk, not a fix.
     * Gated (default ON, preserves prior behaviour): auto "Open Channel" button
     *   on plain text (AUTO_CHANNEL_BUTTON=false disables; every plain text
     *   becoming an interactive relay is extra protocol surface — see
     *   dev_md_guides/memory.md).
     */

    const {
        proto,
        generateWAMessageFromContent,
        generateMessageID,
        jidDecode,
        jidNormalizedUser,
        delay
    } = __loader;

    const settings = require('../settings');
    const { channelInfo } = require('./messageConfig');
    const { sameUser, getDefaultAliasStore } = __identity;

    const defaultChannelButton = {
        type: 'url',
        text: '📢 Open Channel',
        url: (settings && settings.channelLink) || 'https://whatsapp.com/channel/0029Va8cpObHwXbDoZE9VY3K'
    };

    /**
     * Global helper: Fetch buffer from URL with custom User-Agent, timeout, and retry
     */
    async function getBuffer(url, options = {}) {
        if (!url || typeof url !== 'string') return null;
        const axios = require('axios');
        try {
            const res = await axios.get(url, {
                responseType: 'arraybuffer',
                timeout: options.timeout || 30000,
                headers: {
                    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
                    ...(options.headers || {})
                },
                ...options
            });
            return Buffer.from(res.data);
        } catch (err) {
            if (options.throwError) throw err;
            console.warn(`[GLOBAL] getBuffer failed for ${url}:`, err.message);
            return null;
        }
    }

    /**
     * Global helper: Parse quoted message text, type, sender, and media payload
     */
    function parseQuoted(message) {
        if (!message || !message.message) return { isQuoted: false, text: '', sender: '', type: '', message: null };
        const contextInfo = message.message?.extendedTextMessage?.contextInfo ||
                            message.message?.imageMessage?.contextInfo ||
                            message.message?.videoMessage?.contextInfo ||
                            message.message?.documentMessage?.contextInfo ||
                            message.message?.audioMessage?.contextInfo;
        const quoted = contextInfo?.quotedMessage;
        if (!quoted) return { isQuoted: false, text: '', sender: '', type: '', message: null };

        const text = quoted.conversation ||
                     quoted.extendedTextMessage?.text ||
                     quoted.imageMessage?.caption ||
                     quoted.videoMessage?.caption ||
                     quoted.documentMessage?.caption ||
                     '';
        const sender = contextInfo.participant || contextInfo.remoteJid || '';
        const type = Object.keys(quoted)[0] || '';

        return {
            isQuoted: true,
            text,
            sender,
            type,
            stanzaId: contextInfo.stanzaId,
            message: quoted,
            contextInfo
        };
    }

    // Expose on Node global object for universal access
    if (typeof global !== 'undefined') {
        global.getBuffer = getBuffer;
        global.parseQuoted = parseQuoted;
    }

    // Outgoing Message Cache for Retry Resolution (Max 5000, 24h TTL)
    const outgoingCache = new Map();
    const OUTGOING_CACHE_MAX = 5000;
    const OUTGOING_CACHE_TTL = 24 * 60 * 60 * 1000;

    function cacheOutgoingMessage(msgId, message, remoteJid) {
        if (!msgId || !message) return;
        // O(1) eviction of oldest entry when capacity is exceeded
        if (outgoingCache.size >= OUTGOING_CACHE_MAX) {
            const oldestKey = outgoingCache.keys().next().value;
            if (oldestKey) outgoingCache.delete(oldestKey);
        }
        outgoingCache.set(msgId, {
            message,
            remoteJid,
            timestamp: Date.now()
        });
    }

    // Background cleanup for expired cache items
    const cacheCleanupInterval = setInterval(() => {
        const now = Date.now();
        for (const [id, entry] of outgoingCache.entries()) {
            if (now - entry.timestamp > OUTGOING_CACHE_TTL) {
                outgoingCache.delete(id);
            }
        }
    }, 30 * 60 * 1000);
    if (typeof cacheCleanupInterval.unref === 'function') {
        cacheCleanupInterval.unref();
    }

    // Official WhatsApp GraphQL Query IDs for w:mex queries (Newsletters)
    const NEWSLETTER_QUERY_IDS = {
        CREATE: '6330026447039299',
        UPDATE_METADATA: '7150902998257522',
        SUBSCRIBERS: '6300870199982737',
        METADATA: '6620195908089573',
        FOLLOW: '7871414976211147',
        UNFOLLOW: '7238632346214362',
        MUTE: '251512824694272',
        UNMUTE: '7386057344737856',
        DELETE: '8316537688363079',
        ADMIN_COUNT: '7130823597031706',
        CHANGE_OWNER: '7341777602580933',
        DEMOTE: '6551828931592901'
    };

    /**
     * Execute a W:MEX GraphQL query over WhatsApp WebSocket IQ
     */
    async function executeWMexQuery(sock, variables, queryId) {
        if (!sock || typeof sock.query !== 'function') {
            throw new Error('Socket does not support query method');
        }
        const messageTag = typeof sock.generateMessageTag === 'function'
            ? sock.generateMessageTag()
            : generateMessageID();

        const res = await sock.query({
            tag: 'iq',
            attrs: {
                id: messageTag,
                type: 'get',
                to: 's.whatsapp.net',
                xmlns: 'w:mex'
            },
            content: [
                {
                    tag: 'query',
                    attrs: { query_id: queryId },
                    content: Buffer.from(JSON.stringify({ variables }), 'utf-8')
                }
            ]
        });

        if (res && res.content && Array.isArray(res.content)) {
            const resultChild = res.content.find(c => c && c.tag === 'result');
            if (resultChild && resultChild.content) {
                try {
                    const parsed = JSON.parse(resultChild.content.toString());
                    if (parsed.errors && parsed.errors.length > 0) {
                        throw new Error(parsed.errors.map(e => e.message || 'Unknown GraphQL error').join(', '));
                    }
                    return parsed.data || parsed;
                } catch (err) {
                    if (err.message.includes('GraphQL') || err.message.includes('error')) {
                        throw err;
                    }
                    return resultChild.content;
                }
            }
        }
        return res;
    }

    /**
     * Build Native Flow Interactive Message Payload
     */
    /**
     * Keith Baileys button builder helper:
     * btn.reply, btn.url, btn.copy, btn.call, btn.list, etc.
     */
    const btn = {
        url(display_text, url, merchant_url) {
            return {
                name: 'cta_url',
                buttonParamsJson: JSON.stringify({
                    display_text,
                    url,
                    merchant_url: merchant_url || url
                })
            };
        },
        copy(display_text, copy_code) {
            return {
                name: 'cta_copy',
                buttonParamsJson: JSON.stringify({
                    display_text,
                    copy_code
                })
            };
        },
        call(display_text, phone_number) {
            return {
                name: 'cta_call',
                buttonParamsJson: JSON.stringify({ display_text, phone_number })
            };
        },
        reply(display_text, id) {
            return {
                name: 'quick_reply',
                buttonParamsJson: JSON.stringify({ display_text, id })
            };
        },
        reminder(display_text, id) {
            return {
                name: 'cta_reminder',
                buttonParamsJson: JSON.stringify({ display_text, id })
            };
        },
        cancelReminder(display_text, id) {
            return {
                name: 'cta_cancel_reminder',
                buttonParamsJson: JSON.stringify({ display_text, id })
            };
        },
        address(display_text, id) {
            return {
                name: 'address_message',
                buttonParamsJson: JSON.stringify({ display_text, id })
            };
        },
        location(options = {}) {
            return {
                name: 'send_location',
                buttonParamsJson: JSON.stringify(options)
            };
        },
        list(list_button_text, sections) {
            return {
                name: 'single_select',
                buttonParamsJson: JSON.stringify({ title: list_button_text, sections })
            };
        }
    };

    /**
     * Classic ButtonV2 Builder (buttonsMessage with headerType 6)
     * Compatible with WhatsApp clients that do not support or drop native flow buttons.
     */
    class ButtonV2 {
        constructor(client, { generateWAMessageFromContent } = {}) {
            if (!client) throw new Error('ButtonV2 requires a WASocket');
            this._client = client;
            this._generateWAMessageFromContent = generateWAMessageFromContent || __loader.generateWAMessageFromContent;
            this._title = '';
            this._subtitle = '';
            this._body = '';
            this._footer = '';
            this._contextInfo = {};
            this._extraPayload = {};
            this._buttons = [];
            this._image = undefined;
            this._data = undefined;
            this._hasLocation = false;
        }

        setTitle(title) { this._title = title || ''; return this; }
        setSubtitle(subtitle) { this._subtitle = subtitle || ''; return this; }
        setBody(body) { this._body = body || ''; return this; }
        setFooter(footer) { this._footer = footer || ''; return this; }
        setContextInfo(obj) { this._contextInfo = obj || {}; return this; }
        addPayload(obj) { Object.assign(this._extraPayload, obj || {}); return this; }

        addButton(displayText = '', buttonId = (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).substring(2))) {
            this._buttons.push({
                buttonId,
                buttonText: { displayText },
                type: 1
            });
            return this;
        }

        addRawButton(obj) {
            if (obj && typeof obj === 'object') this._buttons.push(obj);
            return this;
        }

        setThumbnail(path) {
            this._image = path;
            return this;
        }

        setMedia(obj) {
            this._data = obj;
            return this;
        }

        async setLocation(thumbnail, name = '', address = '') {
            this._title = name;
            this._subtitle = address;
            this._image = thumbnail;
            this._hasLocation = true;
            return this;
        }

        async build(jid, { mentions, ...options } = {}) {
            const contextInfo = { ...this._contextInfo };
            if (mentions?.length) contextInfo.mentionedJid = mentions;

            const thumbnailBuf = Buffer.isBuffer(this._image) ? this._image : null;

            let headerData = this._data;
            if (!headerData) {
                if (this._hasLocation || options.location) {
                    headerData = {
                        headerType: 6,
                        locationMessage: {
                            degreesLatitude: 0,
                            degreesLongitude: 0,
                            name: this._title,
                            address: this._subtitle,
                            jpegThumbnail: thumbnailBuf
                        }
                    };
                } else if (thumbnailBuf || this._image) {
                    headerData = {
                        headerType: 4,
                        imageMessage: {
                            jpegThumbnail: thumbnailBuf
                        }
                    };
                } else if (this._title) {
                    headerData = {
                        headerType: 2,
                        text: this._title
                    };
                } else {
                    headerData = {
                        headerType: 1
                    };
                }
            }

            const msg = this._generateWAMessageFromContent(
                jid,
                {
                    ...this._extraPayload,
                    buttonsMessage: {
                        contentText: this._body,
                        footerText: this._footer,
                        ...headerData,
                        viewOnce: true,
                        contextInfo,
                        buttons: [...this._buttons]
                    }
                },
                { ...options }
            );
            return msg;
        }

        async send(jid, { ...options } = {}) {
            if (this._buttons.length < 1) {
                throw new Error('ButtonV2 requires at least one button');
            }
            const msg = await this.build(jid, options);
            await this._client.relayMessage(msg.key.remoteJid, msg.message, {
                messageId: msg.key.id,
                additionalNodes: [
                    {
                        tag: 'biz',
                        attrs: {},
                        content: [
                            {
                                tag: 'interactive',
                                attrs: { type: 'native_flow', v: '1' },
                                content: [
                                    { tag: 'native_flow', attrs: { v: '9', name: 'mixed' } }
                                ]
                            }
                        ]
                    }
                ],
                ...options
            });
            return msg;
        }

        async run(jid, sock, options = {}) {
            return this.send(jid, options);
        }
    }

    /**
     * Build Native Flow Interactive Message Payload
     * (Keith Baileys standard: direct interactiveMessage without viewOnce wrapping by default)
     */
    function buildNativeFlowMessage({ text = '', footer = '', title = '', subtitle = '', buttons = [], contextInfo = {}, viewOnce = false }) {
        const formattedButtons = (buttons || []).map((btn, index) => {
            if (btn && btn.name && btn.buttonParamsJson) {
                return btn;
            }
            // Single select (Interactive List / Menu with Sections & Rows)
            if (btn.type === 'single_select' || btn.type === 'list' || btn.name === 'single_select' || btn.sections) {
                return {
                    name: 'single_select',
                    buttonParamsJson: JSON.stringify({
                        title: btn.title || btn.text || btn.display_text || 'Choose Option',
                        sections: btn.sections || []
                    })
                };
            }
            if (btn.type === 'url' || btn.url) {
                return {
                    name: 'cta_url',
                    buttonParamsJson: JSON.stringify({
                        display_text: btn.text || btn.display_text || 'Open Link',
                        url: btn.url,
                        merchant_url: btn.merchant_url || btn.url
                    })
                };
            }
            if (btn.type === 'copy' || btn.copy_code || btn.code) {
                return {
                    name: 'cta_copy',
                    buttonParamsJson: JSON.stringify({
                        display_text: btn.text || btn.display_text || 'Copy Code',
                        copy_code: btn.copy_code || btn.code || btn.display_text || ''
                    })
                };
            }
            if (btn.type === 'call' || btn.phone_number) {
                return {
                    name: 'cta_call',
                    buttonParamsJson: JSON.stringify({
                        display_text: btn.text || btn.display_text || 'Call',
                        phone_number: btn.phone_number
                    })
                };
            }
            // Default quick reply button
            return {
                name: 'quick_reply',
                buttonParamsJson: JSON.stringify({
                    display_text: btn.text || btn.display_text || `Option ${index + 1}`,
                    id: btn.id || btn.command || `${index + 1}`
                })
            };
        });

        const interactiveMessage = {
            body: text ? { text } : undefined,
            footer: footer ? { text: footer } : undefined,
            header: (title || subtitle) ? {
                title: title || '',
                subtitle: subtitle || undefined,
                hasMediaAttachment: false
            } : undefined,
            nativeFlowMessage: {
                buttons: formattedButtons,
                messageParamsJson: ''
            },
            contextInfo: contextInfo || {}
        };

        if (viewOnce) {
            return {
                viewOnceMessage: {
                    message: {
                        messageContextInfo: {
                            deviceListMetadata: {},
                            deviceListMetadataVersion: 2
                        },
                        interactiveMessage
                    }
                }
            };
        }

        return { interactiveMessage };
    }

    /**
     * Extra stanza nodes WhatsApp requires for native-flow (interactive) buttons to render.
     * Without the <biz> node the server/app silently drops or hides the buttons.
     * Omits the <bot biz_bot="1"/> tag so buttons render cleanly without the Meta AI badge (matching ButtonV2).
     */
    function getButtonAdditionalNodes(jid = '') {
        return [{
            tag: 'biz',
            attrs: {},
            content: [{
                tag: 'interactive',
                attrs: { type: 'native_flow', v: '1' },
                content: [{ tag: 'native_flow', attrs: { v: '9', name: 'mixed' } }]
            }]
        }];
    }

    /**
     * Send native-flow buttons the way working forks do:
     * direct interactiveMessage + valid message id + <biz>/<bot> nodes.
     */
    async function sendNativeFlowButtons(sock, jid, opts = {}, quoted) {
        const wrapped = buildNativeFlowMessage(opts);
        const genOpts = { userJid: sock.user?.id };
        if (quoted && quoted.key) genOpts.quoted = quoted;
        const waMsg = generateWAMessageFromContent(jid, wrapped, genOpts);
        await sock.relayMessage(jid, waMsg.message, {
            messageId: waMsg.key.id,
            additionalNodes: getButtonAdditionalNodes(jid)
        });
        return waMsg;
    }

    /**
     * Patches a Baileys WASocket instance with custom capabilities and safety guards.
     * @param {import('@whiskeysockets/baileys').WASocket} sock 
     * @param {object} options 
     */
    function patchBaileysSocket(sock, options = {}) {
        if (!sock) return sock;
        if (sock._isCustomPatched) return sock;
        sock._isCustomPatched = true;

        const store = options.store;
        // View-once capture FIRST: registers the earliest messages.upsert
        // listener + read-receipt hold before any handler/autoread runs.
        __viewOnce.installViewOnceCapture(sock, options);
        const richMessages = require('./richMessages');
        sock.richMessages = richMessages;

        // 1. Standardized decodeJid method
        const originalDecodeJid = sock.decodeJid;
        sock.decodeJid = (jid) => {
            if (!jid) return jid;
            if (jid === 'status@broadcast') return jid;
            if (jid.endsWith('@newsletter')) return jid;
            if (/:\d+@/gi.test(jid)) {
                const decode = jidDecode(jid) || {};
                return (decode.user && decode.server) ? `${decode.user}@${decode.server}` : jid;
            }
            if (typeof originalDecodeJid === 'function') {
                return originalDecodeJid(jid);
            }
            return jid;
        };

        // 1b. Intercept query to gracefully absorb passive IQ and ping query timeouts
        const originalQuery = sock.query;
        if (typeof originalQuery === 'function') {
            sock.query = async function(node, timeoutMs) {
                const isPassiveOrPing = node && (
                    (node.tag === 'iq' && node.attrs?.xmlns === 'passive') ||
                    (node.tag === 'iq' && node.attrs?.xmlns === 'w:p')
                );

                if (isPassiveOrPing) {
                    try {
                        return await originalQuery.call(this, node, timeoutMs);
                    } catch (err) {
                        const isTimeout = err?.output?.statusCode === 408 || String(err?.message || '').toLowerCase().includes('timed out');
                        if (isTimeout) {
                            return undefined;
                        }
                        throw err;
                    }
                }
                return await originalQuery.call(this, node, timeoutMs);
            };
        }

        // 1b. LEGACY (gated OFF): acknowledge top-level <status> stanzas.
        // Needed on 6.7.x against the sendMessageAck 500 bug; fixed upstream in
        // 7.2.x, and 7.x deliberately sends no delivery ACKs (ban risk).
        // Enable only for diagnosis: LEGACY_STATUS_ACK=true.
        if (process.env.LEGACY_STATUS_ACK === 'true' && sock.ws && typeof sock.ws.on === 'function' && !sock._statusAckHooked) {
            sock._statusAckHooked = true;
            sock.ws.on('CB:status', async (node) => {
                try {
                    if (typeof sock.sendMessageAck === 'function') {
                        await sock.sendMessageAck(node);
                    } else if (typeof sock.sendNode === 'function' && node?.attrs) {
                        const stanza = {
                            tag: 'ack',
                            attrs: {
                                id: node.attrs.id,
                                to: node.attrs.from,
                                class: 'status'
                            }
                        };
                        if (node.attrs.participant) stanza.attrs.participant = node.attrs.participant;
                        if (node.attrs.recipient) stanza.attrs.recipient = node.attrs.recipient;
                        if (node.attrs.type) stanza.attrs.type = node.attrs.type;
                        await sock.sendNode(stanza);
                    }
                } catch (_) {}
            });
        }

        // 2. Intercept sendMessage
        const originalSendMessage = sock.sendMessage;
        sock.sendMessage = async function(jid, content, sendOptions = {}) {
            // --- A. Status Reaction & DM Spillover Guard ---
            if (content && content.react) {
                const reactKey = content.react.key;
                if (reactKey && reactKey.remoteJid === 'status@broadcast') {
                    // A status reaction MUST NEVER be sent to a user's private DM
                    // Force recipient to status@broadcast
                    jid = 'status@broadcast';

                    const targetSet = new Set();
                    // Prefer participantPn (phone JID) over participant (may be @lid)
                    const participant = reactKey.participantPn || reactKey.participant;
                    if (participant && participant !== 'status@broadcast') {
                        targetSet.add(sock.decodeJid(participant));
                    }
                    // Also add raw participant if it's a phone JID
                    if (reactKey.participant && reactKey.participant.includes('@s.whatsapp.net')) {
                        targetSet.add(sock.decodeJid(reactKey.participant));
                    }
                    // NOTE: do NOT add self to statusJidList for a reaction:
                    // the list is the SKDM recipient set; self-pollution made
                    // WhatsApp drop/misroute reactions (live 2026-12-12).
                    if (Array.isArray(sendOptions.statusJidList)) {
                        sendOptions.statusJidList.forEach(item => {
                            if (item && item !== 'status@broadcast') {
                                targetSet.add(sock.decodeJid(item));
                            }
                        });
                    }

                    sendOptions.statusJidList = Array.from(targetSet).filter(Boolean);
                }
            }

            // Clean contextInfo: strip any legacy forwarded channel banner
            if (content?.contextInfo) {
                delete content.contextInfo.forwardedNewsletterMessageInfo;
                if (content.contextInfo.isForwarded) delete content.contextInfo.isForwarded;
                if (content.contextInfo.forwardingScore) delete content.contextInfo.forwardingScore;
            }

            const isUnbuttonableMedia = !!(content?.audio || content?.sticker || content?.react || content?.ptv || content?.image || content?.video || content?.document);
            if (isUnbuttonableMedia && content) {
                delete content.buttons;
                delete content.nativeFlowButtons;
            }

            // Auto-attach default '📢 Open Channel' URL button to standard text messages
            // (AUTO_CHANNEL_BUTTON=false disables; default preserves prior behaviour)
            if (process.env.AUTO_CHANNEL_BUTTON !== 'false' && content && content.text && !content.buttons && !content.nativeFlowButtons && !isUnbuttonableMedia && !content.image && !content.video && !content.document) {
                if (content.noButton !== true && content.useButton !== false) {
                    content.buttons = [defaultChannelButton];
                }
            }

            // --- B. Button / Native Flow Messages Shorthand ---
            if (content && (content.buttons || content.nativeFlowButtons) && !isUnbuttonableMedia) {
                const buttons = content.buttons || content.nativeFlowButtons;
                return await sendNativeFlowButtons(this, jid, {
                    text: content.text || content.caption || '',
                    footer: content.footer || (settings && settings.botName ? settings.botName : 'PGWIZ-MD'),
                    title: content.title || '',
                    subtitle: content.subtitle || '',
                    buttons,
                    contextInfo: content.contextInfo || {}
                }, sendOptions.quoted);
            }

            if (content) { delete content.noButton; delete content.useButton; }
            const { sendWithEncryptionRecovery } = __encryptionRecovery;
            const result = await sendWithEncryptionRecovery(sock, jid,
                () => originalSendMessage.call(this, jid, content, sendOptions),
                (level, msg) => console.warn(msg));
            if (result?.key?.id && result?.message) {
                cacheOutgoingMessage(result.key.id, result.message, result.key.remoteJid || jid);
                if (store && typeof store.saveMessage === 'function') {
                    store.saveMessage(result).catch(() => {});
                }
            }
            return result;
        };

        // 3. Intercept relayMessage
        const originalRelayMessage = sock.relayMessage;
        sock.relayMessage = async function(jid, message, relayOptions = {}) {
            // Safeguard reaction messages referencing status@broadcast
            if (message?.reactionMessage?.key?.remoteJid === 'status@broadcast') {
                jid = 'status@broadcast';
                const targetSet = new Set();
                const participant = message.reactionMessage.key.participant || message.reactionMessage.key.participantPn;
                if (participant && participant !== 'status@broadcast') {
                    targetSet.add(sock.decodeJid(participant));
                }
                // self excluded from statusJidList — see sendMessage note
                if (Array.isArray(relayOptions.statusJidList)) {
                    relayOptions.statusJidList.forEach(item => {
                        if (item && item !== 'status@broadcast') {
                            targetSet.add(sock.decodeJid(item));
                        }
                    });
                }
                relayOptions.statusJidList = Array.from(targetSet).filter(Boolean);
            }

            // Encryption recovery MUST cover relayMessage: native-flow button
            // sends (incl. the auto channel button on plain text, e.g. the
            // startup connection message to self) go through here, not
            // sendMessage — wrapping only sendMessage left them failing with
            // "All encryptions failed" and no retry (live 2026-12-12).
            const { sendWithEncryptionRecovery } = __encryptionRecovery;
            const result = await sendWithEncryptionRecovery(sock, jid,
                () => originalRelayMessage.call(this, jid, message, relayOptions),
                (level, msg) => console.warn(msg));
            const msgId = relayOptions.messageId || (typeof result === 'string' ? result : null);
            if (msgId && message) {
                const rawMsg = message?.message || message;
                cacheOutgoingMessage(msgId, rawMsg, jid);
                if (store && typeof store.saveMessage === 'function') {
                    store.saveMessage({
                        key: {
                            remoteJid: jid,
                            fromMe: true,
                            id: msgId
                        },
                        message: rawMsg,
                        messageTimestamp: Math.floor(Date.now() / 1000)
                    }).catch(() => {});
                }
            }
            return result;
        };

        function toProtoMessage(raw) {
            if (!raw || typeof raw !== 'object') return undefined;
            const inner = raw.message || raw;
            let protoMsg;
            try {
                if (inner.text && !inner.conversation && !inner.extendedTextMessage) {
                    protoMsg = (proto.Message.create || proto.Message.fromObject)({ conversation: inner.text });
                } else {
                    protoMsg = (proto.Message.create || proto.Message.fromObject)(inner);
                }
            } catch {
                protoMsg = inner;
            }
            if (!protoMsg || typeof protoMsg !== 'object') return undefined;
            if (Object.keys(protoMsg).length === 0) return undefined;
            return protoMsg;
        }

        // 4. Multi-Tier getMessage for Retry Resolution
        sock.getMessage = async function(key) {
            if (!key || !key.id) return undefined;
            const id = key.id;
            const jid = key.remoteJid;

            // Tier 1: outgoingCache (fast in-memory)
            if (outgoingCache.has(id)) {
                const cached = outgoingCache.get(id);
                if (cached && (Date.now() - cached.timestamp <= OUTGOING_CACHE_TTL)) {
                    const protoMsg = toProtoMessage(cached.message);
                    if (protoMsg) return protoMsg;
                } else if (cached) {
                    outgoingCache.delete(id);
                }
            }

            // Tier 2: sock.messageRetryManager?.getRecentMessage(key.remoteJid, id)
            if (sock.messageRetryManager && typeof sock.messageRetryManager.getRecentMessage === 'function') {
                try {
                    const recent = await sock.messageRetryManager.getRecentMessage(jid, id);
                    const protoMsg = toProtoMessage(recent);
                    if (protoMsg) return protoMsg;
                } catch {}
            }

            // Tier 3: store.loadMessage with @lid <-> @s.whatsapp.net cross-lookup fallback
            if (store && typeof store.loadMessage === 'function') {
                try {
                    let loaded = await store.loadMessage(jid, id);
                    if (!loaded && jid) {
                        // Try alternate JID via harvested PN<->LID alias table first (no network)
                        const aliasStore = getDefaultAliasStore();
                        let altJid = aliasStore.lidForPn(jid) || aliasStore.pnForLid(jid);
                        if (!altJid && sock.signalRepository?.lidMapping) {
                            try {
                                if (jid.endsWith('@s.whatsapp.net')) {
                                    altJid = await sock.signalRepository.lidMapping.getLIDForPN(jid);
                                } else if (jid.endsWith('@lid')) {
                                    altJid = await sock.signalRepository.lidMapping.getPNForLID(jid);
                                }
                            } catch {}
                        }
                        if (altJid) {
                            loaded = await store.loadMessage(altJid, id);
                        }

                        // Try participant fallback
                        if (!loaded && key.participant) {
                            loaded = await store.loadMessage(key.participant, id);
                        }

                        // Try store.contacts cross-lookup
                        if (!loaded && store.contacts) {
                            if (jid.endsWith('@lid')) {
                                const matchKey = Object.keys(store.contacts).find(k =>
                                    k.endsWith('@s.whatsapp.net') && (store.contacts[k]?.lid === jid || store.contacts[jid]?.id === k || store.contacts[jid]?.pn === k)
                                );
                                if (matchKey) {
                                    loaded = await store.loadMessage(matchKey, id);
                                }
                            } else if (jid.endsWith('@s.whatsapp.net')) {
                                const matchKey = Object.keys(store.contacts).find(k =>
                                    k.endsWith('@lid') && (store.contacts[k]?.id === jid || store.contacts[k]?.pn === jid || store.contacts[jid]?.lid === k)
                                );
                                if (matchKey) {
                                    loaded = await store.loadMessage(matchKey, id);
                                }
                            }
                        }
                    }

                    if (loaded) {
                        const protoMsg = toProtoMessage(loaded);
                        if (protoMsg) return protoMsg;
                    }
                } catch (err) {}
            }

            // Crucial: return undefined (never "" or {}) when missing so Baileys knows it is unavailable
            return undefined;
        };

        // 5. Native Helpers for Buttons & Keith MD Rich Messages
        sock.btn = btn;
        sock.ButtonV2 = ButtonV2;

        sock.sendButtons = async function(jid, { text, footer, title, subtitle, buttons, contextInfo, viewOnce }, quoted) {
            return await sendNativeFlowButtons(this, jid, { text, footer, title, subtitle, buttons, contextInfo, viewOnce }, quoted);
        };

        sock.sendButtonV2 = async function(jid, options = {}, quoted) {
            const hasLocation = Boolean(options.location || options.hasLocation);
            const hasMedia = Boolean(options.thumbnail || options.image || options.data);

            // Clean mode: just message content and buttons (no location card, no AI badge)
            if (!hasLocation && !hasMedia && options.native !== false) {
                const rawButtons = options.buttons || [];
                const buttons = rawButtons.map((b, idx) => {
                    if (typeof b === 'string') {
                        return {
                            type: 'quick_reply',
                            text: b,
                            id: b.startsWith('.') ? b : `.btn_${idx + 1}`
                        };
                    }
                    if (b && (b.displayText || b.text)) {
                        const text = b.displayText || b.text;
                        const id = b.buttonId || b.id || text;
                        return {
                            type: b.type === 'url' ? 'url' : (b.type === 'copy' ? 'copy' : (b.type === 'call' ? 'call' : 'quick_reply')),
                            text,
                            id,
                            url: b.url,
                            copy_code: b.copy_code || b.code,
                            phone_number: b.phone_number || b.phone
                        };
                    }
                    return b;
                });

                return await sendNativeFlowButtons(this, jid, {
                    text: options.text || options.body || '',
                    footer: options.footer || '',
                    title: options.title || '',
                    subtitle: options.subtitle || '',
                    contextInfo: options.contextInfo || {},
                    buttons
                }, quoted);
            }

            const builder = new ButtonV2(this, { generateWAMessageFromContent });
            if (options.text || options.body) builder.setBody(options.text || options.body);
            if (options.footer) builder.setFooter(options.footer);
            if (options.title) builder.setTitle(options.title);
            if (options.subtitle) builder.setSubtitle(options.subtitle);
            if (options.contextInfo) builder.setContextInfo(options.contextInfo);
            if (options.thumbnail) builder.setThumbnail(options.thumbnail);
            if (hasLocation) {
                builder.setLocation(options.thumbnail, options.title || '', options.subtitle || '');
            }
            const buttons = options.buttons || [];
            for (const b of buttons) {
                if (typeof b === 'string') {
                    builder.addButton(b);
                } else if (b && (b.displayText || b.text)) {
                    builder.addButton(b.displayText || b.text, b.buttonId || b.id);
                } else if (b) {
                    builder.addRawButton(b);
                }
            }
            return await builder.send(jid, { quoted, ...options });
        };

        /**
         * Send rich AI-response table (compatible with both signature styles:
         * sock.sendTable(jid, title, headers, rows, quoted, options) and
         * sock.sendTable(jid, { title, headers, rows }, quoted))
         */
        sock.sendTable = async function(jid, title, headers, rows, quoted, options = {}) {
            if (title && typeof title === 'object' && !Array.isArray(title)) {
                const tableObj = title;
                return await this.sendTableV2(jid, tableObj, headers || quoted, rows || options);
            }
            const { message, messageId } = richMessages.generateTableContent(title, headers, rows, quoted, options);
            await this.relayMessage(jid, message, { messageId });
            return { message, messageId };
        };

        sock.sendTableV2 = async function(jid, table, quoted, options = {}) {
            const { message, messageId } = richMessages.generateTableContentV2(table, quoted, options);
            await this.relayMessage(jid, message, { messageId });
            return { message, messageId };
        };

        sock.sendList = async function(jid, title, items, quoted, options = {}) {
            const { message, messageId } = richMessages.generateListContent(title, items, quoted, options);
            await this.relayMessage(jid, message, { messageId });
            return { message, messageId };
        };

        sock.sendCodeBlock = async function(jid, code, quoted, options = {}) {
            const { message, messageId } = richMessages.generateCodeBlockContent(code, quoted, options);
            await this.relayMessage(jid, message, { messageId });
            return { message, messageId };
        };

        sock.sendCodeBlockV2 = async function(jid, code, quoted, options = {}) {
            const { message, messageId } = richMessages.generateCodeBlockContentV2(code, quoted, options);
            await this.relayMessage(jid, message, { messageId });
            return { message, messageId };
        };

        sock.sendLink = async function(jid, text, links, quoted, options = {}) {
            const { message, messageId } = richMessages.generateLinkContent(text, links, quoted, options);
            await this.relayMessage(jid, message, { messageId });
            return { message, messageId };
        };

        sock.sendLinkV2 = async function(jid, text, links, quoted, options = {}) {
            const { message, messageId } = richMessages.generateLinkContentV2(text, links, quoted, options);
            await this.relayMessage(jid, message, { messageId });
            return { message, messageId };
        };

        sock.sendLatex = async function(jid, quoted, options = {}) {
            const { message, messageId } = richMessages.generateLatexContent(quoted, options);
            await this.relayMessage(jid, message, { messageId });
            return { message, messageId };
        };

        sock.sendLatexImage = async function(jid, quoted, options, renderLatexToPng, uploadFn) {
            const upload = uploadFn || this.waUploadToServer;
            const { message, messageId } = await richMessages.generateLatexImageContent(quoted, options, upload, renderLatexToPng);
            await this.relayMessage(jid, message, { messageId });
            return { message, messageId };
        };

        sock.sendLatexInlineImage = async function(jid, quoted, options, renderLatexToPng, uploadFn) {
            const upload = uploadFn || this.waUploadToServer;
            const { message, messageId } = await richMessages.generateLatexInlineImageContent(quoted, options, upload, renderLatexToPng);
            await this.relayMessage(jid, message, { messageId });
            return { message, messageId };
        };

        sock.captureUnifiedResponse = richMessages.captureUnifiedResponse;

        sock.sendUnifiedResponse = async function(jid, quoted, captured) {
            const { message, messageId } = richMessages.generateUnifiedResponseContent(quoted, captured);
            await this.relayMessage(jid, message, { messageId });
            return { message, messageId };
        };

        sock.sendRichMessage = async function(jid, submessages, quoted, options = {}) {
            const { message, messageId } = richMessages.generateRichMessageContent(submessages, quoted, options);
            await this.relayMessage(jid, message, { messageId });
            return { message, messageId };
        };

        // 5b. Core Redundancy Reducer & Global Socket Utilities
        sock.react = async function(target, emoji = '⏳') {
            if (!target) return;
            try {
                const key = target.key || (target.id ? target : null);
                const jid = key?.remoteJid || (typeof target === 'string' ? target : null);
                if (!key || !key.id || !jid) return;
                return await this.sendMessage(jid, {
                    react: {
                        text: emoji,
                        key: {
                            remoteJid: key.remoteJid || jid,
                            id: key.id,
                            fromMe: !!key.fromMe,
                            participant: key.participant || undefined
                        }
                    }
                });
            } catch (_) {
                return undefined;
            }
        };

        sock.reply = async function(chatId, text, quoted, options = {}) {
            if (!chatId || text === undefined || text === null) return;
            return await this.sendMessage(chatId, {
                text: String(text),
                ...channelInfo,
                ...options
            }, { quoted });
        };

        sock.sendImage = async function(chatId, bufferOrUrl, caption = '', quoted, options = {}) {
            if (!chatId || !bufferOrUrl) return;
            const image = (typeof bufferOrUrl === 'string' && bufferOrUrl.startsWith('http'))
                ? { url: bufferOrUrl }
                : (Buffer.isBuffer(bufferOrUrl) ? bufferOrUrl : Buffer.from(bufferOrUrl));
            return await this.sendMessage(chatId, {
                image,
                caption: caption || undefined,
                ...channelInfo,
                ...options
            }, { quoted });
        };

        sock.sendVideo = async function(chatId, bufferOrUrl, caption = '', quoted, options = {}) {
            if (!chatId || !bufferOrUrl) return;
            const video = (typeof bufferOrUrl === 'string' && bufferOrUrl.startsWith('http'))
                ? { url: bufferOrUrl }
                : (Buffer.isBuffer(bufferOrUrl) ? bufferOrUrl : Buffer.from(bufferOrUrl));
            return await this.sendMessage(chatId, {
                video,
                caption: caption || undefined,
                mimetype: options.mimetype || 'video/mp4',
                ...channelInfo,
                ...options
            }, { quoted });
        };

        sock.sendAudio = async function(chatId, bufferOrUrl, ptt = false, quoted, options = {}) {
            if (!chatId || !bufferOrUrl) return;
            const audio = (typeof bufferOrUrl === 'string' && bufferOrUrl.startsWith('http'))
                ? { url: bufferOrUrl }
                : (Buffer.isBuffer(bufferOrUrl) ? bufferOrUrl : Buffer.from(bufferOrUrl));
            return await this.sendMessage(chatId, {
                audio,
                mimetype: options.mimetype || 'audio/mp4',
                ptt: !!ptt,
                ...options
            }, { quoted });
        };

        sock.sendSticker = async function(chatId, buffer, quoted, options = {}) {
            if (!chatId || !buffer) return;
            return await this.sendMessage(chatId, {
                sticker: Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer),
                ...options
            }, { quoted });
        };

        sock.getBuffer = async function(url, options = {}) {
            return await getBuffer(url, options);
        };

        sock.downloadMedia = async function(targetMessage) {
            if (!targetMessage) return null;
            const { downloadMediaMessage } = __loader;
            try {
                const msgToDownload = targetMessage.message ? targetMessage : { message: targetMessage };
                return await downloadMediaMessage(
                    msgToDownload,
                    'buffer',
                    {},
                    {
                        reuploadRequest: this.updateMediaMessage?.bind(this)
                    }
                );
            } catch (err) {
                console.warn('[CUSTOM-BAILEYS] downloadMedia failed:', err.message);
                return null;
            }
        };

        sock.parseQuoted = function(message) {
            return parseQuoted(message);
        };

        sock.isOwner = function(jid) {
            if (!jid) return false;
            const owners = Array.isArray(settings.ownerNumber) ? settings.ownerNumber : [settings.ownerNumber];
            const store = getDefaultAliasStore();
            // sameUser resolves PN<->LID via the harvested alias table, so an
            // owner arriving under a LID still matches their configured number.
            return owners.some(o => sameUser(jid, o, store)) ||
                (sock.user && (sameUser(jid, sock.user.id, store) || sameUser(jid, sock.user.lid, store)));
        };

        // 5. Newsletter helpers — upstream 7.2.x ships a full newsletter suite,
        // so only fill methods it lacks; never override upstream implementations.
        if (typeof sock.newsletterCreate !== 'function') sock.newsletterCreate = async function(name, description = '') {
            return await executeWMexQuery(this, {
                input: { name, description: description || null }
            }, NEWSLETTER_QUERY_IDS.CREATE);
        };

        if (typeof sock.newsletterMetadata !== 'function') sock.newsletterMetadata = async function(type = 'JID', key) {
            return await executeWMexQuery(this, {
                fetch_creation_time: true,
                fetch_full_image: true,
                fetch_viewer_metadata: true,
                input: { key, type: String(type).toUpperCase() }
            }, NEWSLETTER_QUERY_IDS.METADATA);
        };

        if (typeof sock.newsletterFollow !== 'function') sock.newsletterFollow = async function(jid) {
            const messageTag = typeof this.generateMessageTag === 'function'
                ? this.generateMessageTag()
                : generateMessageID();
            return await this.query({
                tag: 'iq',
                attrs: {
                    id: messageTag,
                    type: 'get',
                    xmlns: 'w:mex',
                    to: 's.whatsapp.net',
                },
                content: [
                    {
                        tag: 'query',
                        attrs: { query_id: NEWSLETTER_QUERY_IDS.FOLLOW },
                        content: Buffer.from(JSON.stringify({ variables: { newsletter_id: jid } }))
                    }
                ]
            });
        };

        if (typeof sock.newsletterUnfollow !== 'function') sock.newsletterUnfollow = async function(jid) {
            return await executeWMexQuery(this, { newsletter_id: jid }, NEWSLETTER_QUERY_IDS.UNFOLLOW);
        };

        if (typeof sock.newsletterMute !== 'function') sock.newsletterMute = async function(jid) {
            return await executeWMexQuery(this, { newsletter_id: jid }, NEWSLETTER_QUERY_IDS.MUTE);
        };

        if (typeof sock.newsletterUnmute !== 'function') sock.newsletterUnmute = async function(jid) {
            return await executeWMexQuery(this, { newsletter_id: jid }, NEWSLETTER_QUERY_IDS.UNMUTE);
        };

        if (typeof sock.newsletterSubscribers !== 'function') sock.newsletterSubscribers = async function(jid) {
            return await executeWMexQuery(this, { newsletter_id: jid }, NEWSLETTER_QUERY_IDS.SUBSCRIBERS);
        };

        if (typeof sock.newsletterReactMessage !== 'function') sock.newsletterReactMessage = async function(jid, serverId, reaction) {
            const messageTag = typeof this.generateMessageTag === 'function'
                ? this.generateMessageTag()
                : generateMessageID();
            return await this.query({
                tag: 'message',
                attrs: {
                    to: jid,
                    ...(reaction ? {} : { edit: '7' }),
                    type: 'reaction',
                    server_id: String(serverId),
                    id: messageTag
                },
                content: [
                    {
                        tag: 'reaction',
                        attrs: reaction ? { code: reaction } : {}
                    }
                ]
            });
        };

        // 6. Safe Presence Handling
        const isWsOpen = (ws) => Boolean(ws && (ws.isOpen === true || ws.readyState === 1 || ws.socket?.readyState === 1));
        const getRawTcpSocket = (ws) => ws?._socket || ws?.socket?._socket;
        const originalSendPresenceUpdate = sock.sendPresenceUpdate;
        sock.sendPresenceUpdate = async function(...args) {
            if (!isWsOpen(this.ws)) return;
            try {
                const ghostMode = store ? await store.getSetting('global', 'stealthMode') : null;
                if (ghostMode && ghostMode.enabled) return;

                return await originalSendPresenceUpdate.apply(this, args);
            } catch {}
        };

        // 8. Active Socket & Presence Keepalive Engine with Deadman Switch
        let keepAliveTimer = null;
        sock.startKeepAlive = function(intervalMs = 25000) {
            if (keepAliveTimer) clearInterval(keepAliveTimer);

            // Ensure underlying TLS socket has TCP keepalive enabled (15s probe)
            const rawTcp = getRawTcpSocket(sock.ws);
            if (rawTcp?.setKeepAlive) {
                try { rawTcp.setKeepAlive(true, 15000); } catch (_) {}
            }

            // Attach frame-level activity tracker if not already attached
            if (!sock._activityHooked) {
                sock._activityHooked = true;
                sock._lastActivity = Date.now();
                const recordActivity = () => { sock._lastActivity = Date.now(); };

                if (sock.ws && typeof sock.ws.on === 'function') {
                    sock.ws.on('message', recordActivity);
                    sock.ws.on('ping', recordActivity);
                    sock.ws.on('pong', recordActivity);
                }
                if (sock.ev && typeof sock.ev.on === 'function') {
                    sock.ev.on('messages.upsert', recordActivity);
                    sock.ev.on('messages.update', recordActivity);
                    sock.ev.on('presence.update', recordActivity);
                    sock.ev.on('connection.update', (u) => {
                        recordActivity();
                        const openTcp = getRawTcpSocket(sock.ws);
                        if (u?.connection === 'open' && openTcp?.setKeepAlive) {
                            try { openTcp.setKeepAlive(true, 15000); } catch (_) {}
                        }
                    });
                }
            }

            let lastPresenceUpdate = 0;
            keepAliveTimer = setInterval(async () => {
                try {
                    if (!isWsOpen(sock.ws)) return;

                    const now = Date.now();
                    const silenceMs = now - (sock._lastActivity || now);

                    // Deadman Switch: If 90 seconds pass with zero incoming frames despite Baileys pinging,
                    // the connection is a half-open zombie socket dropped by cloud/NAT firewalls.
                    // Terminate immediately so Baileys can re-establish a fresh TCP stream.
                    if (silenceMs > 90000) {
                        console.warn(`[KEEPALIVE] ⚠️ Half-open socket detected (silence: ${Math.round(silenceMs / 1000)}s). Terminating zombie connection to trigger instant reconnect...`);
                        if (typeof sock.ws?.terminate === 'function') {
                            sock.ws.terminate();
                        } else if (typeof sock.ws?.socket?.terminate === 'function') {
                            sock.ws.socket.terminate();
                        } else if (typeof sock.ws?.close === 'function') {
                            sock.ws.close();
                        }
                        return;
                    }

                    // A. Application-level XMPP probe ping: only send if connection is quiet (>45s silence).
                    // Baileys natively pings every 30s. We avoid flooding duplicate pings while ensuring NAT hole punching.
                    if (silenceMs > 45000 && typeof sock.query === 'function') {
                        const tag = typeof sock.generateMessageTag === 'function' ? sock.generateMessageTag() : `${Date.now()}`;
                        await sock.query({
                            tag: 'iq',
                            attrs: {
                                id: tag,
                                type: 'get',
                                xmlns: 'w:p',
                                to: 's.whatsapp.net'
                            },
                            content: [{ tag: 'ping', attrs: {} }]
                        }).catch(() => {});
                    }

                    // B. Companion device presence refresh: throttled to at most once per 60s
                    if (now - lastPresenceUpdate > 60000) {
                        lastPresenceUpdate = now;
                        const ghostMode = store ? await store.getSetting('global', 'stealthMode').catch(() => null) : null;
                        if (!ghostMode || !ghostMode.enabled) {
                            await sock.sendPresenceUpdate('available').catch(() => {});
                        }
                    }
                } catch {}
            }, intervalMs);

            // Keep timer referenced in Node.js event loop: prevents container schedulers (Koyeb/Render) from freezing/sleeping vCPU
            sock._keepAliveTimer = keepAliveTimer;
            return keepAliveTimer;
        };

        sock.stopKeepAlive = function() {
            if (keepAliveTimer) {
                clearInterval(keepAliveTimer);
                keepAliveTimer = null;
            }
            if (sock._keepAliveTimer) {
                clearInterval(sock._keepAliveTimer);
                sock._keepAliveTimer = null;
            }
        };

        // 9. Proactive Pre-Key Maintenance Engine
        let preKeyMaintenanceTimer = null;
        sock.startPreKeyMaintenance = function(intervalMs = 30 * 60 * 1000) {
            if (preKeyMaintenanceTimer) clearInterval(preKeyMaintenanceTimer);

            const checkAndUpload = async () => {
                try {
                    if (!isWsOpen(sock.ws)) return;
                    if (typeof sock.uploadPreKeysToServerIfRequired === 'function') {
                        await sock.uploadPreKeysToServerIfRequired();
                    }
                } catch (err) {}
            };

            // Run check after initial delay (10s), then periodically
            setTimeout(checkAndUpload, 10000);

            preKeyMaintenanceTimer = setInterval(checkAndUpload, intervalMs);
            if (typeof preKeyMaintenanceTimer.unref === 'function') {
                preKeyMaintenanceTimer.unref();
            }
            sock._preKeyMaintenanceTimer = preKeyMaintenanceTimer;
            return preKeyMaintenanceTimer;
        };

        sock.stopPreKeyMaintenance = function() {
            if (preKeyMaintenanceTimer) {
                clearInterval(preKeyMaintenanceTimer);
                preKeyMaintenanceTimer = null;
            }
            if (sock._preKeyMaintenanceTimer) {
                clearInterval(sock._preKeyMaintenanceTimer);
                sock._preKeyMaintenanceTimer = null;
            }
        };

        // 10. Self-Repair Session Ratchet (Heal desynced/corrupt sessions)
        sock.healSession = async function(jid) {
            if (!jid) return false;
            try {
                const cleanJid = sock.decodeJid(jid);
                const userJid = cleanJid.includes('@') ? cleanJid : `${cleanJid}@s.whatsapp.net`;
                const user = userJid.split('@')[0].split(':')[0];

                if (sock.authState?.keys?.set) {
                    const sessionDeletion = { session: {} };

                    // Delete primary and companion device protocol address sessions (e.g. 2348012345678.0 .. .10)
                    for (let d = 0; d <= 10; d++) {
                        sessionDeletion.session[`${user}.${d}`] = null;
                        sessionDeletion.session[`${user}_1.${d}`] = null;
                    }

                    // Delete direct JID entries
                    sessionDeletion.session[userJid] = null;
                    sessionDeletion.session[cleanJid] = null;
                    sessionDeletion.session[`${user}@s.whatsapp.net`] = null;
                    sessionDeletion.session[`${user}:0@s.whatsapp.net`] = null;

                    // If Signal repository provides protocol address conversion, delete that too
                    if (sock.signalRepository?.jidToSignalProtocolAddress) {
                        try {
                            const addr = sock.signalRepository.jidToSignalProtocolAddress(cleanJid);
                            if (addr) sessionDeletion.session[addr.toString()] = null;
                        } catch {}
                    }

                    // If LID mapping exists, purge linked LID session keys as well
                    if (sock.signalRepository?.lidMapping) {
                        try {
                            let linkedJid = null;
                            if (cleanJid.endsWith('@s.whatsapp.net')) {
                                linkedJid = await sock.signalRepository.lidMapping.getLIDForPN(cleanJid);
                            } else if (cleanJid.endsWith('@lid')) {
                                linkedJid = await sock.signalRepository.lidMapping.getPNForLID(cleanJid);
                            }
                            if (linkedJid) {
                                const linkedUser = linkedJid.split('@')[0].split(':')[0];
                                for (let d = 0; d <= 10; d++) {
                                    sessionDeletion.session[`${linkedUser}.${d}`] = null;
                                    sessionDeletion.session[`${linkedUser}_1.${d}`] = null;
                                }
                            }
                        } catch {}
                    }

                    // If group, clear sender-key-memory
                    if (cleanJid.endsWith('@g.us')) {
                        sessionDeletion['sender-key-memory'] = { [cleanJid]: null };
                    }

                    await sock.authState.keys.set(sessionDeletion);
                }

                // Clear retry counter cache
                if (sock.msgRetryCounterCache?.del) {
                    const keys = sock.msgRetryCounterCache.keys() || [];
                    for (const k of keys) {
                        if (k.includes(user) || k.includes(userJid) || k.includes(cleanJid)) {
                            sock.msgRetryCounterCache.del(k);
                        }
                    }
                }

                // Clear placeholder resend cache
                if (sock.placeholderResendCache?.del) {
                    const keys = sock.placeholderResendCache.keys() || [];
                    for (const k of keys) {
                        if (k.includes(user) || k.includes(userJid) || k.includes(cleanJid)) {
                            sock.placeholderResendCache.del(k);
                        }
                    }
                }

                console.log(`[SESSION-HEAL] Repaired session ratchet for ${cleanJid}`);
                return true;
            } catch (err) {
                console.error(`[SESSION-HEAL] Failed to heal session for ${jid}:`, err.message);
                return false;
            }
        };

        sock.reactToStatus = (statusKey, emoji) => reactToStatus(sock, statusKey, emoji);
        sock.getStatusMentionInfo = (message) => getStatusMentionInfo(message);
        return sock;
    }

    return {
        decorateSocket: patchBaileysSocket,
        patchBaileysSocket,
        buildNativeFlowMessage,
        getButtonAdditionalNodes,
        sendNativeFlowButtons,
        executeWMexQuery,
        NEWSLETTER_QUERY_IDS,
        richMessages: require('./richMessages'),
        getBuffer,
        parseQuoted,
        ButtonV2,
        btn
    };
})();


module.exports.baileys = __loader;
module.exports.baileysVersion = __loader.baileysVersion;
Object.assign(module.exports, __taxonomy);
module.exports.ConnectionManager = __connection.ConnectionManager;
module.exports.WaVersionResolver = __version.WaVersionResolver;
module.exports.parseVersion = __version.parseVersion;
module.exports.compareVersions = __version.compareVersions;
Object.assign(module.exports, __identity);
Object.assign(module.exports, __atomic);
Object.assign(module.exports, __encryptionRecovery);
module.exports.extractViewOnce = __viewOnce.extractViewOnce;
module.exports.installViewOnceCapture = __viewOnce.installViewOnceCapture;
// Flat enhance API last: lib/customBaileys historically exported exactly
// this surface, so existing destructuring keeps working unchanged.
Object.assign(module.exports, __enhance);


/* =====================================================================
 * SECTION: status — Status reaction + status-mention detection
 * (non-upstream fixes live here per owner rule)
 * ===================================================================== */
function maskStatusJid(jid) {
    const [user, server] = String(jid || '').split('@');
    return `${user.slice(0, 3)}***${user.slice(-2)}@${server || ''}`;
}

/** Detect a status-mention notice (group or user) in a raw WA message. */
function getStatusMentionInfo(message) {
    const inner = message?.message || message;
    const group = inner?.groupStatusMentionMessage?.message?.protocolMessage;
    const user = inner?.statusMentionMessage?.message?.protocolMessage;
    const protocol = group || user;
    if (!protocol) return null;
    // STATUS_MENTION_MESSAGE = 25 in proto; accept numeric or string form
    if (!(protocol.type === 25 || protocol.type === 'STATUS_MENTION_MESSAGE')) return null;
    return { statusId: protocol.key?.id, statusKey: protocol.key, isGroupMention: !!group };
}

/**
 * React to a status the way WA Web does: relay reactionMessage to
 * status@broadcast with statusJidList = ONLY the author identities
 * (participant as received + participantPn when distinct). Including
 * self or fabricated PN-from-LID identities breaks delivery silently.
 */
async function reactToStatus(sock, statusKey, emoji) {
    const participant = statusKey?.participant;
    if (!participant || participant === 'status@broadcast' || !statusKey?.id) {
        throw new Error('reactToStatus: missing status participant/id');
    }
    const decode = (j) => (typeof sock.decodeJid === 'function' ? sock.decodeJid(j) : j.replace(/:\d+@/, '@'));
    const targets = [...new Set([participant, statusKey.participantPn].filter(Boolean).map(decode))]
        .filter(j => j !== 'status@broadcast');
    // Pre-warm author devices/sessions so SKDM fan-out can encrypt
    try {
        if (typeof sock.getUSyncDevices === 'function' && typeof sock.assertSessions === 'function') {
            const devices = await sock.getUSyncDevices(targets, true, false).catch(() => []);
            const jids = (devices || []).map(d => d?.jid).filter(Boolean);
            if (jids.length) await sock.assertSessions(jids, false).catch(() => {});
        }
    } catch (_) {}
    const result = await sock.relayMessage('status@broadcast', {
        reactionMessage: {
            key: { remoteJid: 'status@broadcast', id: statusKey.id, participant, fromMe: false },
            text: emoji,
            senderTimestampMs: Date.now()
        }
    }, { statusJidList: targets });
    console.log(`[AUTOSTATUS] reacted ${emoji} to status ${statusKey.id} author=${maskStatusJid(participant)} targets=${targets.map(maskStatusJid).join(',')}`);
    return result;
}

module.exports.reactToStatus = reactToStatus;
module.exports.getStatusMentionInfo = getStatusMentionInfo;
module.exports.maskStatusJid = maskStatusJid;
