'use strict';
/**
 * Real socket factory for multi-session mode: builds one Baileys socket per
 * session on the custom library (pinned 7.2.1 via lib/baileys/loader), with
 * that session's isolated auth store, the shared WA-version resolver, and
 * the enhance layer. Loaded lazily — requiring this module does not load
 * upstream Baileys, and single-session mode never touches it.
 *
 * Per-session config is attached as sock.__pgwizSessionConfig; the message
 * handler reads prefixes / owner numbers / enabled commands from there.
 */
const { maskNumber } = require('./config');

function createSocketFactory({ settings, store, log = () => {} } = {}) {
    let versionResolver = null;

    return async function socketFactory(session) {
        const {
            default: makeWASocket, Browsers, makeCacheableSignalKeyStore,
            initAuthCreds, BufferJSON, proto,
            fetchLatestBaileysVersion, fetchLatestWaWebVersion
        } = require('../customBaileys').loader;
        const { WaVersionResolver } = require('../customBaileys');
        const { decorateSocket } = require('../customBaileys');
        const pino = require('pino');
        const silent = pino({ level: 'silent' });

        if (!versionResolver) {
            versionResolver = new WaVersionResolver({
                fetchLatestBaileysVersion, fetchLatestWaWebVersion,
                log: (msg) => log('connection', msg)
            });
        }
        const versionRes = await versionResolver.resolve({
            forceLive: session.connection.forceLiveVersion
        });
        session.connection.onConnecting(versionRes);

        const { state, saveCreds } = session.authStore.createAuthState({
            initCreds,
            replacer: BufferJSON.replacer,
            reviver: BufferJSON.reviver,
            reviveKey: (type, value) => (type === 'app-state-sync-key' && value)
                ? proto.Message.AppStateSyncKeyData.fromObject(value)
                : value
        });
        session._saveCreds = saveCreds;

        const sock = makeWASocket({
            version: versionRes.version,
            logger: silent,
            browser: Browsers.ubuntu('Chrome'),
            auth: {
                creds: state.creds,
                keys: makeCacheableSignalKeyStore(state.keys, silent)
            },
            markOnlineOnConnect: Boolean(settings?.alwaysOnline),
            generateHighQualityLinkPreview: true,
            syncFullHistory: false,
            shouldSyncHistoryMessage: () => false,
            retryRequestDelayMs: 150,
            maxMsgRetryCount: 3,
            fireInitQueries: true,
            enableAutoSessionRecreation: true,
            getMessage: async (key) => (sock.getMessage ? sock.getMessage(key) : undefined),
            defaultQueryTimeoutMs: 60000,
            connectTimeoutMs: 60000,
            keepAliveIntervalMs: 30000
        });
        sock.__pgwizSessionConfig = session.config;
        sock.__pgwizSessionId = session.id;
        try { decorateSocket(sock, { store, settings }); } catch (err) {
            log('warning', `[${session.id}] decorateSocket failed: ${err.message}`);
        }
        // Panel /ping uses global.botInstance: keep it pointing at the
        // default session (or the first) for backward compatibility.
        if (session.id === 'default' || !global.botInstance) global.botInstance = sock;

        // Fresh session with a configured number: request a pairing code
        // automatically. The code itself is only exposed via the
        // authenticated API / owner command, never logged.
        if (!state.creds?.me?.id && session.config.pairingNumber) {
            setTimeout(() => {
                session.requestPairingCode().catch(err =>
                    log('warning', `[${session.id}] auto pairing for ${maskNumber(session.config.pairingNumber)} failed: ${err.message}; use sessions pair ${session.id}`));
            }, 3000).unref?.();
        }
        return sock;
    };
}

module.exports = { createSocketFactory };
