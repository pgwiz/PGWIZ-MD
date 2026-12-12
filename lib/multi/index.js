'use strict';
/**
 * Multi-session manager barrel + default wiring.
 * See docs/MULTI-SESSION.md for operations/deployment guidance.
 */
const path = require('path');
const { MultiSessionManager } = require('./manager');
const { BotSession } = require('./session');
const { SessionRegistry } = require('./registry');
const { SessionAuthStore } = require('./authStore');
const { TokenBucket, BoundedQueue } = require('./limits');
const config = require('./config');
const { mountMultiSessionRoutes } = require('./http');
const { createSocketFactory } = require('./socketFactory');

/**
 * Build the production manager from env + settings. Caller (index.js) only
 * invokes this when MULTI_SESSION=true; otherwise the legacy single-session
 * path runs exactly as before.
 */
function createDefaultManager({ settings, store, handleMessages, log = () => {}, env = process.env } = {}) {
    const opts = config.multiSessionEnv(env);
    const root = path.join(__dirname, '..', '..');
    const defaults = {
        ...opts.defaults,
        prefixes: settings?.prefixes,
        ownerNumbers: settings?.ownerNumber,
        displayName: settings?.botName
    };
    const manager = new MultiSessionManager({
        maxSessions: opts.maxSessions,
        sessionsDir: opts.sessionsDir || path.join(root, 'sessions'),
        registryFile: opts.registryFile || path.join(root, 'data', 'sessions-registry.json'),
        defaults,
        staggerMs: opts.staggerMs,
        maxRssMb: opts.maxRssMb,
        log,
        socketFactory: createSocketFactory({ settings, store, log }),
        onMessage: async (session, sock, update) => {
            await handleMessages(sock, update);
        }
    });
    const seedDefault = {
        id: 'default',
        displayName: settings?.botName || 'PGWIZ-MD',
        prefixes: settings?.prefixes,
        ownerNumbers: settings?.ownerNumber,
        pairingNumber: env.PAIRING_NUMBER || null
    };
    return { manager, opts, seedDefault };
}

module.exports = {
    MultiSessionManager, BotSession, SessionRegistry, SessionAuthStore,
    TokenBucket, BoundedQueue, mountMultiSessionRoutes, createSocketFactory,
    createDefaultManager, ...config
};
