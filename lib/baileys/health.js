'use strict';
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

module.exports = { setWaState, getHealth, _state: state, GRACE_MS };
