'use strict';
/**
 * Multi-session configuration: parsing + validation (pure, unit-tested).
 *
 * A session config NEVER carries secrets (no SESSION_ID / creds): auth lives
 * only in the per-session auth store (authStore.js). Unknown fields are
 * dropped on normalise so a registry file cannot smuggle credentials in.
 */
const SESSION_ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

function digits(v) { return String(v || '').replace(/[^0-9]/g, ''); }
function maskNumber(v) {
    const d = digits(v);
    return d.length <= 3 ? '***' : `***${d.slice(-3)}`;
}
function boolEnv(v, dflt = false) {
    if (v === undefined || v === null || String(v).trim() === '') return dflt;
    return ['true', '1', 'on', 'yes'].includes(String(v).trim().toLowerCase());
}
function intEnv(v, dflt, min, max) {
    const n = parseInt(v, 10);
    if (!Number.isFinite(n)) return dflt;
    return Math.min(max, Math.max(min, n));
}
function stringList(v, { lower = false, max = 200 } = {}) {
    if (v === null || v === undefined) return null;
    const arr = Array.isArray(v) ? v : String(v).split(',');
    const out = [...new Set(arr.map(s => String(s).trim()).filter(Boolean)
        .map(s => (lower ? s.toLowerCase() : s)))].slice(0, max);
    return out;
}

/**
 * Normalise one session config. `defaults` supplies deployment-wide values
 * (prefixes / owners from settings.js) for fields the session omits.
 * Throws on an invalid id — ids become directory names, so this is also the
 * path-traversal guard.
 */
function normalizeSessionConfig(raw = {}, defaults = {}) {
    const id = String(raw.id || '').trim().toLowerCase();
    if (!SESSION_ID_RE.test(id)) {
        throw new Error(`Invalid session id "${raw.id}": use 1-32 chars of a-z 0-9 - _ (starting alphanumeric)`);
    }
    let prefixes = stringList(raw.prefixes ?? raw.prefix, { max: 8 });
    if (!prefixes || prefixes.length === 0) prefixes = stringList(defaults.prefixes, { max: 8 }) || ['.'];
    prefixes = prefixes.filter(p => p.length <= 3);
    if (prefixes.length === 0) prefixes = ['.'];

    const ownerNumbers = [...new Set(
        (stringList(raw.ownerNumbers ?? raw.owners, { max: 20 }) ||
            stringList(defaults.ownerNumbers, { max: 20 }) || [])
            .map(digits).filter(n => n.length >= 7)
    )];
    const enabledCommands = stringList(raw.enabledCommands, { lower: true });
    const disabledCommands = stringList(raw.disabledCommands, { lower: true }) || [];
    const rl = raw.rateLimit || {};
    return {
        id,
        displayName: String(raw.displayName || raw.name || defaults.displayName || id).slice(0, 64),
        prefixes,
        ownerNumbers,
        // null = every command allowed (minus disabledCommands)
        enabledCommands: enabledCommands && enabledCommands.length ? enabledCommands : null,
        disabledCommands,
        pairingNumber: digits(raw.pairingNumber) || null,
        enabled: raw.enabled === undefined ? true : Boolean(raw.enabled),
        rateLimit: {
            perMinute: intEnv(rl.perMinute ?? defaults.ratePerMinute, 30, 1, 600),
            burst: intEnv(rl.burst ?? defaults.rateBurst, 10, 1, 120),
            maxQueue: intEnv(rl.maxQueue ?? defaults.maxQueue, 100, 1, 5000),
            concurrency: intEnv(rl.concurrency ?? defaults.concurrency, 4, 1, 32)
        }
    };
}

/** Is `commandName` allowed on this session? (enabled allow-list + deny-list) */
function commandAllowed(cfg, commandName) {
    const name = String(commandName || '').toLowerCase();
    if (!name) return false;
    if (cfg.disabledCommands && cfg.disabledCommands.includes(name)) return false;
    if (cfg.enabledCommands) return cfg.enabledCommands.includes(name);
    return true;
}
function isSessionOwner(cfg, jidOrNumber) {
    const d = digits(String(jidOrNumber || '').split('@')[0]);
    return Boolean(d) && (cfg.ownerNumbers || []).includes(d);
}

/** Deployment-level multi-session settings from env. */
function multiSessionEnv(env = process.env) {
    let envSessions = null;
    if (env.SESSIONS_JSON && String(env.SESSIONS_JSON).trim()) {
        const parsed = JSON.parse(env.SESSIONS_JSON); // throws loudly: bad config must not boot silently
        if (!Array.isArray(parsed)) throw new Error('SESSIONS_JSON must be a JSON array of session configs');
        envSessions = parsed;
    }
    return {
        enabled: boolEnv(env.MULTI_SESSION, false),
        maxSessions: intEnv(env.MAX_SESSIONS, 5, 1, 50),
        sessionsDir: env.SESSIONS_DIR || null,          // default <repo>/sessions
        registryFile: env.SESSIONS_REGISTRY_FILE || null, // default <repo>/data/sessions-registry.json
        envSessions,
        staggerMs: intEnv(env.SESSION_START_STAGGER_MS, 1500, 0, 60000),
        maxRssMb: intEnv(env.MAX_RSS_MB, 0, 0, 65536), // 0 = guard off
        defaults: {
            ratePerMinute: intEnv(env.SESSION_RATE_PER_MINUTE, 30, 1, 600),
            rateBurst: intEnv(env.SESSION_RATE_BURST, 10, 1, 120),
            maxQueue: intEnv(env.SESSION_MAX_QUEUE, 100, 1, 5000),
            concurrency: intEnv(env.SESSION_CONCURRENCY, 4, 1, 32)
        }
    };
}

module.exports = {
    SESSION_ID_RE, normalizeSessionConfig, commandAllowed, isSessionOwner,
    multiSessionEnv, maskNumber, digits, boolEnv, intEnv
};
