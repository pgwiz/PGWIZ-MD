'use strict';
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

module.exports = { classifyDisconnect, backoffDelayMs, TERMINAL_CODES, CLEAR_AUTH_CODES, CLEAR_LOCAL_AUTH_CODES, REASON_BY_CODE };
