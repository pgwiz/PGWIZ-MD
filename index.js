try {
    const dns = require('dns');
    if (dns && typeof dns.setDefaultResultOrder === 'function') {
        dns.setDefaultResultOrder('ipv4first');
    }
} catch (_) {}

// Zero-dependency environment loader with safe dotenv fallback (compatible with all panels & environments)
(function loadEnvironment() {
    try {
        require('dotenv').config();
    } catch {
        // Safe fallback: parse .env using native fs without external dependencies
        try {
            const fs = require('fs');
            const path = require('path');
            const candidates = [
                path.join(__dirname, '.env'),
                path.join(process.cwd(), '.env'),
                path.join(__dirname, '..', '.env'),
                path.join(process.cwd(), '..', '.env'),
                path.join(process.cwd(), 'pgwiz-md-litrop', '.env'),
                path.join(process.cwd(), 'MEGA-MD', '.env')
            ];
            for (const envFile of candidates) {
                if (fs.existsSync(envFile)) {
                    const raw = fs.readFileSync(envFile, 'utf8');
                    for (let line of raw.split(/\r?\n/)) {
                        line = line.trim();
                        if (!line || line.startsWith('#')) continue;
                        const eq = line.indexOf('=');
                        if (eq > 0) {
                            const key = line.substring(0, eq).trim();
                            let val = line.substring(eq + 1).trim();
                            if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
                                val = val.slice(1, -1);
                            }
                            if (process.env[key] === undefined) {
                                process.env[key] = val;
                            }
                        }
                    }
                    break;
                }
            }
        } catch {}
    }
})();

// Immediate HTTP server binding for Heroku/Koyeb/Render port compliance
try {
    const { server, PORT } = require('./lib/server');
    if (server && !server.listening) {
        server.listen(PORT, '0.0.0.0', () => {
            console.log(`[SERVER] ✅ HTTP healthcheck server active on 0.0.0.0:${PORT}`);
        });
    }
} catch (e) {
    console.error('[SERVER] Warning: Early server start skipped:', e.message);
}

global.alwaysOnlineState = undefined;
global.botLaunchTimestamp = Math.floor(Date.now() / 1000);
/* process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'; */

// Dependencies must be installed before boot (npm ci --legacy-peer-deps, as
// the Dockerfile does). A runtime `npm install` here delayed port binding
// past platform scan windows (Render 503s) and made installs non-reproducible.
// Panels that truly need it can opt in with AUTO_INSTALL_DEPS=true.
try {
    require.resolve('@hapi/boom');
} catch (e) {
    if (process.env.AUTO_INSTALL_DEPS === 'true') {
        console.log('⚠️ Missing dependencies! AUTO_INSTALL_DEPS=true: running npm ci...');
        require('child_process').execSync('npm ci --legacy-peer-deps', { stdio: 'inherit', cwd: __dirname });
    } else {
        console.error('❌ Dependencies not installed. Run: npm ci --legacy-peer-deps');
        process.exit(1);
    }
}

const fs = require('fs');
const path = require('path');

// Auto-clear session files on Bad MAC (keeps creds.json)
let lastSessionClear = 0;
function autoSessionClear() {
    const now = Date.now();
    if (now - lastSessionClear < 120000) return; // Rate limit: once per 2 minutes
    lastSessionClear = now;
}

// Stream-level suppression disabled on Koyeb/container platforms to prevent log duplication
// The console.log/error/warn overrides are sufficient for suppressing encryption logs
// On Koyeb, stream-level overrides cause output duplication in the custom logging layer

// Suppress Baileys internal session/prekey/BadMAC logs - AGGRESSIVE suppression
const originalConsoleLog = console.log;
const originalConsoleError = console.error;
const originalConsoleWarn = console.warn;

// Keywords that should be completely suppressed (as Set for faster lookup)
const SUPPRESS_KEYWORDS = new Set([
    'closing session', 'sessionentry', '_chains', 'registrationid', 'pendingprekey',
    'currentratchet', 'indexinfo', 'ephemeralkeypair', 'lastremoteephemeralkey',
    'basekey', 'chainkey', 'chaintype', 'messagekeys', 'signal key',
    'decrypt error', 'failed to decrypt', 'bad mac', 'session error',
    'messagecountererror', 'decrypted message', 'curve25519', 'hkdf-sha256',
    'prekey', 'signedprekey', 'identity key', 'ratchet', 'rootkey', 'noisekey',
    'signedbundle', 'xmppframing', 'sending presence', 'message counter'
]);

const shouldSuppress = (args) => {
    // First, check if any argument is a SessionEntry-like object or Buffer key
    for (const arg of args) {
        if (!arg) continue;

        if (typeof arg === 'object') {
            const name = arg.constructor?.name || '';

            // Direct object type checks
            if (name.includes('SessionEntry') || name.includes('Session') ||
                name.includes('Ratchet') || name.includes('Signal')) {
                return true;
            }

            // Check for session-related properties
            if (arg._chains || arg.currentRatchet || arg.registrationId || arg.pendingPreKey ||
                arg.ephemeralKeyPair || arg.lastRemoteEphemeralKey || arg.rootKey || arg.keyPair ||
                arg.noiseKey || arg.signedPreKey || arg.signedIdentityKey) {
                return true;
            }

            // Suppress large Buffers (likely encryption keys, > 20 bytes)
            if (Buffer.isBuffer(arg) && arg.length > 20) {
                return true;
            }
        }
    }

    // Check string arguments for suppression keywords
    for (const arg of args) {
        if (typeof arg !== 'string') continue;

        const lower = arg.toLowerCase();

        // Check for any suppression keyword
        for (const keyword of SUPPRESS_KEYWORDS) {
            if (lower.includes(keyword)) return true;
        }

        // Suppress things that look like object stringifications
        if (lower.includes('<buffer') || lower.includes('pubkey') || lower.includes('privkey')) {
            return true;
        }
    }

    return false;
};

const mongoLogger = require('./lib/mongoLogger');
try {
    let baileysVer = 'unknown';
    try { baileysVer = require('./lib/customBaileys').baileysVersion(); } catch {}
    mongoLogger.telemetry('boot', {
        nodeVersion: process.version,
        platform: process.platform,
        arch: process.arch,
        baileysVersion: baileysVer,
        port: process.env.PORT || 5000,
        koyebService: process.env.KOYEB_SERVICE_NAME || process.env.KOYEB_APP_NAME || null,
        hasSessionIdEnv: Boolean(process.env.SESSION_ID),
        hasMongoUrl: mongoLogger.isEnabled(),
        verboseLogs: process.env.VERBOSE_LOGS === 'true' || process.env.DEBUG === 'true',
        tz: process.env.TZ || process.env.TIMEZONE || 'Africa/Nairobi'
    });
} catch {}

const isVerbose = process.env.VERBOSE_LOGS === 'true' || process.env.LOG_LEVEL === 'verbose' || process.env.DEBUG === 'true';

console.log = (...args) => {
    if (shouldSuppress(args)) return;
    if (!mongoLogger._skipConsoleCapture) {
        mongoLogger.log('info', 'console.log', args);
    }
    if (!isVerbose) {
        const str = args.map(a => typeof a === 'string' ? a : (a?.message || '')).join(' ');
        const isCritical = str.includes('❌') ||
                           str.includes('Error') ||
                           str.includes('ERROR') ||
                           str.includes('Pairing Code') ||
                           str.includes('SESSION CONFLICT') ||
                           str.includes('critical') ||
                           str.includes('CRITICAL');
        if (!isCritical) return;
    }
    originalConsoleLog.apply(console, args);
};

console.info = (...args) => {
    if (shouldSuppress(args)) return;
    if (!mongoLogger._skipConsoleCapture) {
        mongoLogger.log('info', 'console.info', args);
    }
    if (!isVerbose) return;
    originalConsoleLog.apply(console, args);
};

let suppressedBadMacCount = 0;
let lastBadMacWarnAt = 0;

console.error = (...args) => {
    if (shouldSuppress(args)) {
        // Auto-repair on Bad MAC errors (throttled telemetry to prevent log floods)
        const badMacFound = args.some(arg =>
            typeof arg === 'string' && arg.toLowerCase().includes('bad mac')
        );
        if (badMacFound) {
            suppressedBadMacCount++;
            const now = Date.now();
            if (now - lastBadMacWarnAt >= 60000) {
                const count = suppressedBadMacCount;
                suppressedBadMacCount = 0;
                lastBadMacWarnAt = now;
                mongoLogger.log('warn', 'signal', `Suppressed Bad MAC decrypt error (${count}x)`);
            }
            autoSessionClear();
        }
        return;
    }
    if (!mongoLogger._skipConsoleCapture) {
        mongoLogger.log('error', 'console.error', args);
    }
    originalConsoleError.apply(console, args);
};

console.warn = (...args) => {
    if (shouldSuppress(args)) return;
    if (!mongoLogger._skipConsoleCapture) {
        mongoLogger.log('warn', 'console.warn', args);
    }
    if (!isVerbose) {
        const str = args.map(a => typeof a === 'string' ? a : (a?.message || '')).join(' ');
        const isCritical = str.includes('critical') || str.includes('CRITICAL') || str.includes('OOM') || str.includes('CONFLICT');
        if (!isCritical) return;
    }
    originalConsoleWarn.apply(console, args);
};


// Re-install log ring AFTER console overrides above, else /logs misses
// BOOT/AUTH/recovery lines (overrides call pre-vlog originals).
try { require('./lib/vlog').install(); } catch {}
require('./config');
require('./settings');

const { Writable } = require('stream');

// Create a null stream that discards all output for Pino
const nullStream = new Writable({
    write() {} // Do nothing - discard all output
});

const { Boom } = require('@hapi/boom');
const chalk = require('chalk');
const FileType = require('file-type');
const syntaxerror = require('syntax-error');
const axios = require('axios');
const PhoneNumber = require('awesome-phonenumber');
const { imageToWebp, videoToWebp, writeExifImg, writeExifVid } = require('./lib/exif');
const { smsg, isUrl, generateMessageTag, getBuffer, getSizeMedia, fetch, await, sleep, reSize } = require('./lib/myfunc');
// Upstream Baileys is loaded ONLY through lib/baileys/loader (pinned exact
// version, ESM via Node >=22.12 require(esm)). The old boot-time string-replace
// patch inside node_modules is deleted: the sendMessageAck bug it patched is
// fixed upstream in 7.2.x, and rewriting installed code made deploys
// non-reproducible and silently no-opped when the build differed.
const {
    default: makeWASocket,
    DisconnectReason,
    fetchLatestBaileysVersion,
    fetchLatestWaWebVersion,
    Browsers,
    jidDecode,
    proto,
    makeCacheableSignalKeyStore,
    delay
} = require('./lib/customBaileys').loader;
const { ConnectionManager } = require('./lib/customBaileys');
const { WaVersionResolver } = require('./lib/customBaileys');
const { setWaState } = require('./lib/customBaileys').health;
const { getDefaultAliasStore } = require('./lib/customBaileys');
const { purgeCurrentSessionStores, forceFreshSessionLogValue, flushAuthMirror } = require('./lib/sqliteAuthState');
const lidAliases = getDefaultAliasStore();
const NodeCache = require("node-cache");
const pino = require("pino");
const readline = require("readline");
const { parsePhoneNumber } = require("libphonenumber-js");
const { rmSync, existsSync, mkdirSync } = require('fs');
const { join } = require('path');

const store = require('./lib/lightweight_store');
const SaveCreds = require('./lib/session');
const { decorateSocket } = require('./lib/customBaileys');
const { app, server, PORT } = require('./lib/server');
const { printLog } = require('./lib/print');
const isOwnerOrSudo = require('./lib/isOwner');
const {
    handleMessages,
    handleGroupParticipantUpdate,
    handleStatus,
    handleCall
} = require('./lib/messageHandler');

const settings = require('./settings');
const commandHandler = require('./lib/commandHandler');

store.readFromFile();
setInterval(() => store.writeToFile(), settings.storeWriteInterval || 10000);

commandHandler.loadCommands();
// console.log(chalk.greenBright(`✅ Loaded ${commandHandler.commands.size} Plugins`));

setInterval(() => {
    if (global.gc) {
        global.gc();
        console.log('🧹 Garbage collection completed');
    }
}, 60_000);

setInterval(async () => {
    const used = process.memoryUsage().rss / 1024 / 1024;
    if (used > 450) {
        printLog('warning', `RAM critical (${used.toFixed(1)}MB > 450MB). Performing graceful restart to prevent hosting OOM kill...`);
        if (store && typeof store.writeToFile === 'function') {
            try { store.writeToFile(); } catch {}
        }
        try {
            await Promise.race([mongoLogger.flush(100), new Promise(r => setTimeout(r, 1500))]);
        } catch {}
        process.exit(1);
    } else if (used > 350) {
        if (global.gc) global.gc();
        if (store && typeof store.cleanupData === 'function') store.cleanupData();
    }
}, 30_000);

let phoneNumber = global.PAIRING_NUMBER || process.env.PAIRING_NUMBER || "";
let owner = JSON.parse(fs.readFileSync('./data/owner.json'));

global.botname = process.env.BOT_NAME || "PGWIZ-MD";
global.themeemoji = "•";

const pairingCode = !!phoneNumber || process.argv.includes("--pairing-code");
const useMobile = process.argv.includes("--mobile");

let rl = null;
if (process.stdin.isTTY && !process.env.PAIRING_NUMBER) {
    rl = readline.createInterface({
        input: process.stdin,
        output: process.stdout
    });
}

const question = (text) => {
    if (rl && !rl.closed) {
        return new Promise((resolve) => rl.question(text, resolve));
    } else {
        return Promise.resolve(phoneNumber);
    }
};

process.on('exit', () => {
    if (rl && !rl.closed) {
        rl.close();
    }
});

// Graceful shutdown: flush creds mirror + alias table + store, close socket
// and HTTP server, then exit 0. Platform stops (SIGTERM) previously could
// interrupt creds/key writes and drop debounced Mongo syncs.
let shuttingDown = false;
async function gracefulShutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    printLog('warning', `${signal} received: graceful shutdown...`);
    const force = setTimeout(() => process.exit(0), 10000);
    try { if (typeof connectionManager !== 'undefined') connectionManager.stop(); } catch {}
    // Multi-session: gracefully stop ALL sessions (flush creds, drain queues).
    try { if (global.multiSessionManager) await global.multiSessionManager.stopAll(); } catch {}
    try { await flushAuthMirror(); } catch {}
    try { lidAliases.flush(); } catch {}
    try { if (store && typeof store.writeToFile === 'function') store.writeToFile(); } catch {}
    try {
        const sock = global.botInstance;
        if (sock?.ws?.terminate) sock.ws.terminate();
        else if (sock?.ws?.close) sock.ws.close();
    } catch {}
    try { if (rl && !rl.closed) rl.close(); } catch {}
    try {
        if (server && server.listening) {
            await new Promise(resolve => server.close(resolve));
        }
    } catch {}
    clearTimeout(force);
    process.exit(0);
}
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

function ensureSessionDirectory() {
    const sessionPath = path.join(__dirname, 'session');
    if (!existsSync(sessionPath)) {
        mkdirSync(sessionPath, { recursive: true });
    }
    return sessionPath;
}

function hasValidSession() {
    try {
        const credsPath = path.join(__dirname, 'session', 'creds.json');

        if (!existsSync(credsPath)) {
            return false;
        }

        const fileContent = fs.readFileSync(credsPath, 'utf8');
        if (!fileContent || fileContent.trim().length === 0) {
            printLog('warning', 'creds.json exists but is empty');
            return false;
        }

        try {
            const creds = JSON.parse(fileContent);
            if (!creds.noiseKey || !creds.signedIdentityKey || !creds.signedPreKey) {
                printLog('warning', 'creds.json is missing required fields');
                return false;
            }

            // If we have valid keys and a me.id, accept the session
            // Baileys will handle registration during connection
            if (creds.me && creds.me.id) {
                printLog('success', `Session found for ${creds.me.id} (registered: ${creds.registered})`);
                return true;
            }

            if (creds.registered === false) {
                printLog('warning', 'Session not registered and no me.id - will need pairing');
                return false;
            }

            printLog('success', 'Valid session credentials found');
            return true;
        } catch (parseError) {
            printLog('warning', 'creds.json contains invalid JSON');
            return false;
        }
    } catch (error) {
        printLog('error', `Error checking session validity: ${error.message}`);
        return false;
    }
}

async function getPresenceConfig() {
    if (typeof global.alwaysOnlineState === 'boolean') {
        return { alwaysOnline: global.alwaysOnlineState };
    }
    try {
        const existing = await store.getSetting('global', 'presenceConfig');
        if (existing && typeof existing.alwaysOnline === 'boolean') {
            global.alwaysOnlineState = existing.alwaysOnline;
            return { alwaysOnline: existing.alwaysOnline };
        }
    } catch (e) {}

    const envVal = process.env.ALWAYS_ONLINE || process.env.ALWAYS_ONLINE_PRESENCE;
    const isEn = (envVal !== undefined && String(envVal).trim() !== '')
        ? (String(envVal).toLowerCase() === 'true' || String(envVal) === '1' || String(envVal).toLowerCase() === 'on')
        : (settings.alwaysOnline ?? false);
    global.alwaysOnlineState = isEn;
    return { alwaysOnline: isEn };
}

async function isAlwaysOnlineEnabled() {
    try {
        const config = await getPresenceConfig();
        return !!config.alwaysOnline;
    } catch {
        return false;
    }
}

async function initializeSession() {
    ensureSessionDirectory();

    const txt = global.SESSION_ID || process.env.SESSION_ID;

    // 1. If existing valid session exists and no force reset, skip remote download to avoid 429 rate-limiting
    const forceReset = String(process.env.FORCE_SESSION_RESET || '').toLowerCase() === 'true'
        || ['1','true','yes'].includes(String(process.env.FORCE_FRESH_SESSION || '').trim().toLowerCase());
    if (!forceReset && hasValidSession()) {
        printLog('success', 'Existing valid session found. Using saved credentials');
        return true;
    }

    if (!txt) {
        printLog('warning', 'No SESSION_ID found in environment variables');
        if (hasValidSession()) {
            printLog('success', 'Existing session found. Using saved credentials');
            return true;
        }
        printLog('warning', 'No existing session found. Pairing code will be required');
        return false;
    }

    // 2. Fetch or decode credentials from SESSION_ID
    try {
        printLog('info', 'Initializing session credentials from SESSION_ID...');
        await SaveCreds(txt);
        await delay(1000);

        if (hasValidSession()) {
            printLog('success', 'Session credentials initialized and verified');
            return true;
        } else {
            printLog('error', 'Session file not valid after initialization');
            return false;
        }
    } catch (error) {
        printLog('error', `Error initializing session: ${error.message}`);
        // Fall back to existing session if available
        if (hasValidSession()) {
            printLog('warning', 'Using existing session (remote fetch failed)');
            return true;
        }
        return false;
    }
}

printLog('info', `[BOOT] commit=${process.env.KOYEB_GIT_SHA || process.env.GIT_COMMIT || process.env.RENDER_GIT_COMMIT || process.env.SOURCE_COMMIT || 'unknown'} node=${process.version} FORCE_FRESH_SESSION=${forceFreshSessionLogValue()} mongo=${Boolean(process.env.MONGO_URL || process.env.MONGODB_URI)} sessionIdSet=${Boolean(process.env.SESSION_ID)}`);
if (!server.listening) {
    server.listen(PORT, '0.0.0.0', () => {
        printLog('success', `Server listening on 0.0.0.0:${PORT}`);
    });
}

let botStartInProgress = false;
let socketGeneration = 0;

const sharedMsgRetryCounterCache = new NodeCache({ stdTTL: 86400, checkperiod: 300, useClones: false });
const sharedPlaceholderResendCache = new NodeCache({ stdTTL: 86400, checkperiod: 300, useClones: false });
const poisonCiphertextCache = new NodeCache({ stdTTL: 86400, checkperiod: 300, useClones: false });

// Per-connect WA version resolution with isLatest checks (see lib/baileys/version.js)
const waVersionResolver = new WaVersionResolver({
    fetchLatestBaileysVersion,
    fetchLatestWaWebVersion,
    log: (msg) => printLog('connection', msg)
});

// Reconnect state machine (see lib/baileys/taxonomy.js + connection.js):
// terminal 401/403/402/406/411/440/500 stop+alert+exit, 515 quick,
// transient jittered backoff capped 60s, instant-428x3 forces version refresh.
const connectionManager = new ConnectionManager({
    reconnect: () => { startPgwizDev().catch(err => printLog('error', `Reconnect failed: ${err.message}`)); },
    clearAuth: async (decision) => {
        await purgeCurrentSessionStores(`terminal-${decision.code}`);
        printLog('warning', 'Purged this number\'s session stores (Mongo mirror + SQLite + session dir); other sessions untouched.');
    },
    log: (level, msg) => printLog(level === 'connection' ? 'connection' : level, msg)
});
let badMacRepairs = 0;

async function startPgwizDev() {
    if (botStartInProgress) {
        printLog('warning', 'startPgwizDev skipped: startup already in progress');
        return null;
    }
    botStartInProgress = true;
    const myGeneration = ++socketGeneration;

    const cycleId = (global.connectionCycle = (global.connectionCycle || 0) + 1);
    const cycleStart = Date.now();
    let wsOpenAt = null;
    let openAt = null;
    let lastFrameAt = Date.now();
    let rawWsCloseCode = null;
    let rawWsCloseReason = null;

    try {
        mongoLogger.telemetry('cycle_start', { cycleId });
        const fetchStart = Date.now();
        const versionRes = await waVersionResolver.resolve({ forceLive: connectionManager.forceLiveVersion });
        const { version, isLatest } = versionRes;
        connectionManager.onConnecting(versionRes);
        mongoLogger.telemetry('cycle_version_fetch', {
            cycleId,
            fetchMs: Date.now() - fetchStart,
            version,
            isLatest,
            source: versionRes.source,
            fetchError: versionRes?.error?.message || null
        });

        ensureSessionDirectory();
        await delay(1000);

        const authStart = Date.now();
        const { useSQLiteAuthState } = require('./lib/sqliteAuthState');
        const { state, saveCreds } = await useSQLiteAuthState();
        mongoLogger.telemetry('cycle_auth_loaded', {
            cycleId,
            authMs: Date.now() - authStart,
            hasMe: Boolean(state.creds?.me?.id),
            hasLid: Boolean(state.creds?.me?.lid),
            registered: Boolean(state.creds?.registered),
            nextPreKeyId: state.creds?.nextPreKeyId || null
        });
        // Reuse persistent module-level retry & placeholder caches so retry limits survive reconnects
        const msgRetryCounterCache = sharedMsgRetryCounterCache;
        const placeholderResendCache = sharedPlaceholderResendCache;

        const hasRegisteredCreds = state.creds && state.creds.registered !== undefined;
        printLog('info', `Credentials loaded. Registered: ${state.creds?.registered || false}`);

        const ghostMode = await store.getSetting('global', 'stealthMode');
        const isGhostActive = ghostMode && ghostMode.enabled;

        if (isGhostActive) {
            printLog('info', '👻 STEALTH MODE IS ACTIVE - Starting in stealth mode');
        }

        const isAlwaysOnline = await isAlwaysOnlineEnabled();
        const shouldMarkOnline = !isGhostActive && isAlwaysOnline;

        const baileysLogger = mongoLogger.isEnabled()
            ? pino({ level: process.env.BAILEYS_MONGO_LOG_LEVEL || 'info' }, mongoLogger.createBaileysPinoStream())
            : pino({ level: 'silent' }, nullStream);

        let pgwizSocket;
        pgwizSocket = makeWASocket({
            version,
            logger: baileysLogger,
            browser: Browsers.ubuntu('Chrome'), // Better for Linux/PM2 servers
            auth: {
                creds: state.creds,
                keys: makeCacheableSignalKeyStore(state.keys, pino({ level: "silent" }, nullStream)),
            },
            markOnlineOnConnect: shouldMarkOnline,
            generateHighQualityLinkPreview: true,
            syncFullHistory: false,
            shouldSyncHistoryMessage: () => false, // STRICT REQUIREMENT: Keep exactly as it is
            retryRequestDelayMs: 150,
            maxMsgRetryCount: 3,
            fireInitQueries: true,
            enableAutoSessionRecreation: true,
            getMessage: async (key) => pgwizSocket?.getMessage ? pgwizSocket.getMessage(key) : undefined,
            msgRetryCounterCache,
            placeholderResendCache,
            patchMessageBeforeSending: (message) => {
                // Keith Baileys standard: do not forcibly wrap interactiveMessage or buttons in viewOnceMessage
                // as that causes modern WhatsApp clients to drop or hide native flow buttons.
                return message;
            },
            defaultQueryTimeoutMs: 60000,
            connectTimeoutMs: 60000,
            keepAliveIntervalMs: 30000, // Standard 30s interval: gives 35s deadman window, preventing false 408 disconnects
        });

        // Forensic raw WebSocket lifecycle hooks (captures exact RFC-6455 close code/reason before Baileys remaps to 428)
        try {
            if (pgwizSocket?.ws) {
                const wsRef = pgwizSocket.ws;
                mongoLogger.telemetry('socket_created', {
                    cycleId,
                    sinceCycleStartMs: Date.now() - cycleStart,
                    hasIsOpenProp: typeof wsRef.isOpen === 'boolean',
                    hasReadyStateProp: wsRef.readyState !== undefined,
                    hasWrappedSocket: Boolean(wsRef.socket)
                });
                const onWsOpen = () => {
                    wsOpenAt = Date.now();
                    mongoLogger.telemetry('ws_raw_open', {
                        cycleId,
                        wsOpenMs: wsOpenAt - cycleStart,
                        hasIsOpen: Boolean(wsRef.isOpen),
                        hasReadyState: wsRef.readyState !== undefined,
                        wrappedReadyState: wsRef.socket?.readyState ?? null
                    });
                };
                const onWsClose = (code, reason) => {
                    rawWsCloseCode = code ?? null;
                    rawWsCloseReason = Buffer.isBuffer(reason) ? reason.toString('utf8') : (reason ? String(reason) : null);
                    mongoLogger.telemetry('ws_raw_close', {
                        cycleId,
                        code: rawWsCloseCode,
                        reason: rawWsCloseReason,
                        sinceCycleStartMs: Date.now() - cycleStart,
                        sinceWsOpenMs: wsOpenAt ? (Date.now() - wsOpenAt) : null,
                        lastFrameAgoMs: Date.now() - lastFrameAt
                    });
                };
                const onWsError = (err) => {
                    mongoLogger.telemetry('ws_raw_error', {
                        cycleId,
                        message: err?.message || String(err),
                        code: err?.code || null,
                        sinceCycleStartMs: Date.now() - cycleStart
                    });
                };
                if (typeof wsRef.prependListener === 'function') {
                    wsRef.prependListener('close', onWsClose);
                    wsRef.prependListener('error', onWsError);
                } else if (typeof wsRef.on === 'function') {
                    wsRef.on('close', onWsClose);
                    wsRef.on('error', onWsError);
                }
                if (typeof wsRef.on === 'function') {
                    wsRef.on('open', onWsOpen);
                    wsRef.on('message', () => { lastFrameAt = Date.now(); });
                    wsRef.on('unexpected-response', (_req, res) => {
                        mongoLogger.telemetry('ws_unexpected_response', {
                            cycleId,
                            statusCode: res?.statusCode || null
                        });
                    });
                }
            }
        } catch {}

        // Apply Custom Baileys Monkey-Patch Enhancement Layer (Status Shield, Newsletters, Interactive Buttons, Presence)
        decorateSocket(pgwizSocket, { store, settings });

        // Expose bot instance globally for /ping endpoint
        global.botInstance = pgwizSocket;

        
        const isWsOpen = (ws) => Boolean(ws && (ws.isOpen === true || ws.readyState === 1 || ws.socket?.readyState === 1));
        const originalSendNode = pgwizSocket.sendNode;
        pgwizSocket.sendNode = async function (node) {
            if (node && node.tag === 'presence') {
                if (!isWsOpen(this.ws)) return;
                try {
                    const ghostMode = await store.getSetting('global', 'stealthMode');
                    if (ghostMode && ghostMode.enabled) return;

                    const isOnline = await isAlwaysOnlineEnabled();
                    if (!isOnline) {
                        if (!node.attrs?.type || node.attrs?.type === 'available') {
                            node.attrs = { ...node.attrs, type: 'unavailable' };
                        }
                    }
                } catch {}
            }
            return originalSendNode.call(this, node);
        };

        // In-memory stealth-mode cache (avoids a DB round-trip on every receipt/presence/query call)
        let _ghostCache = { v: null, t: 0 };
        const getGhostModeCached = async () => {
            if (Date.now() - _ghostCache.t < 3000) return _ghostCache.v;
            const v = await store.getSetting('global', 'stealthMode').catch(() => null);
            _ghostCache = { v, t: Date.now() };
            return v;
        };

        const originalSendPresenceUpdate = pgwizSocket.sendPresenceUpdate;
        const originalReadMessages = pgwizSocket.readMessages;
        const originalSendReceipt = pgwizSocket.sendReceipt;
        const originalSendReadReceipt = pgwizSocket.sendReadReceipt;

        pgwizSocket.sendPresenceUpdate = async function (...args) {
            if (!isWsOpen(this.ws)) return;
            const [presenceType, jid] = args;
            const ghostMode = await getGhostModeCached();
            if (ghostMode && ghostMode.enabled) return;

            const alwaysOnline = await isAlwaysOnlineEnabled();
            if (alwaysOnline) {
                const state = String(presenceType || '').toLowerCase();
                if (state === 'unavailable') return; // Stay online when alwaysOnline is enabled
                return originalSendPresenceUpdate.apply(this, args);
            } else {
                const state = String(presenceType || '').toLowerCase();
                if (state === 'available') {
                    // Drop available updates when alwaysOnline is disabled so commands don't force online
                    return;
                }
                return originalSendPresenceUpdate.apply(this, args);
            }
        };

        pgwizSocket.readMessages = async function (...args) {
            const ghostMode = await getGhostModeCached();
            if (ghostMode && ghostMode.enabled) {
                return;
            }
            return originalReadMessages.apply(this, args);
        };

        if (originalSendReceipt) {
            pgwizSocket.sendReceipt = async function (...args) {
                const [jid, participant, messageIds, type] = args;
                const ghostMode = await getGhostModeCached();
                if (ghostMode && ghostMode.enabled) {
                    if (type === 'read' || type === 'read-self' || type === 'played') {
                        return;
                    }
                    // Preserve mandatory delivery receipts as 'inactive' so WhatsApp dequeues offline messages
                    return originalSendReceipt.call(this, jid, participant, messageIds, type || 'inactive');
                }
                return originalSendReceipt.apply(this, args);
            };
        }

        if (originalSendReadReceipt) {
            pgwizSocket.sendReadReceipt = async function (...args) {
                const ghostMode = await getGhostModeCached();
                if (ghostMode && ghostMode.enabled) {
                    return;
                }
                return originalSendReadReceipt.apply(this, args);
            };
        }

        const originalQuery = pgwizSocket.query;
        pgwizSocket.query = async function (node, ...args) {
            const isReadReceiptNode = node && (
                (node.tag === 'receipt' && (node.attrs?.type === 'read' || node.attrs?.type === 'read-self' || node.attrs?.type === 'played')) ||
                (node.attrs && (node.attrs.type === 'read' || node.attrs.type === 'read-self'))
            );
            const ghostMode = isReadReceiptNode ? await getGhostModeCached() : null;
            if (ghostMode && ghostMode.enabled && isReadReceiptNode) {
                return;
            }

            const isPassiveOrPing = node && (
                (node.tag === 'iq' && node.attrs?.xmlns === 'passive') ||
                (node.tag === 'iq' && node.attrs?.xmlns === 'w:p')
            );

            if (isPassiveOrPing) {
                try {
                    return await originalQuery.apply(this, [node, ...args]);
                } catch (err) {
                    const isTimeout = err?.output?.statusCode === 408 || String(err?.message || '').toLowerCase().includes('timed out');
                    if (isTimeout) {
                        return undefined;
                    }
                    throw err;
                }
            }

            return originalQuery.apply(this, [node, ...args]);
        };

        pgwizSocket.isGhostMode = async () => {
            const ghostMode = await getGhostModeCached();
            return ghostMode && ghostMode.enabled;
        };

        pgwizSocket.ev.on('creds.update', saveCreds);
        store.bind(pgwizSocket.ev);

        if (!global.processedMessageKeys) {
            global.processedMessageKeys = new Set();
            setInterval(() => {
                if (global.processedMessageKeys.size > 5000) global.processedMessageKeys.clear();
            }, 60000);
        }
        const processedMessageKeys = global.processedMessageKeys;

        pgwizSocket.ev.on('lid-mapping.update', (update) => {
            lidAliases.learnFromLidMappingUpdate(update);
        });

        pgwizSocket.ev.on('messages.upsert', async (chatUpdate) => {
            try {
                for (const m of (chatUpdate.messages || [])) {
                    lidAliases.learnFromMessageKey(m?.key);
                }
                // Only process real-time messages, ignore history/append
                if (chatUpdate.type !== 'notify' && chatUpdate.type !== 'append') return;

                // Dequeue permanently undecryptable offline poison messages after 3 failed retry cycles
                for (const m of (chatUpdate.messages || [])) {
                    if (m?.messageStubType === proto.WebMessageInfo.StubType.CIPHERTEXT && m?.key?.id && m?.key?.remoteJid) {
                        const failKey = `${m.key.remoteJid}:${m.key.id}`;
                        const fails = (poisonCiphertextCache.get(failKey) || 0) + 1;
                        poisonCiphertextCache.set(failKey, fails);
                        if (fails >= 3 && typeof pgwizSocket.sendReceipt === 'function') {
                            pgwizSocket.sendReceipt(m.key.remoteJid, m.key.participant, [m.key.id], 'inactive').catch(() => {});
                        }
                    }
                }

                // Process any status updates in the batch immediately (never drop batch/burst statuses)
                const statusMessages = (chatUpdate.messages || []).filter(m => m?.key?.remoteJid === 'status@broadcast');
                if (statusMessages.length > 0) {
                    if (!global.liveStatusEvents) global.liveStatusEvents = [];
                    global.liveStatusEvents.unshift({
                        time: new Date().toISOString(),
                        type: chatUpdate.type,
                        count: statusMessages.length,
                        ids: statusMessages.map(m => m?.key?.id),
                        participants: statusMessages.map(m => m?.key?.participant || (m?.key?.fromMe ? 'fromMe' : 'none')),
                        fromMe: statusMessages.map(m => !!m?.key?.fromMe)
                    });
                    if (global.liveStatusEvents.length > 50) global.liveStatusEvents.pop();

                    handleStatus(pgwizSocket, { type: chatUpdate.type, messages: statusMessages }).catch(err => printLog('error', `AutoStatus Error: ${err.message}`));
                }

                // Filter out statuses from normal command processing
                const normalMessages = (chatUpdate.messages || []).filter(m => m?.key?.remoteJid !== 'status@broadcast');
                if (normalMessages.length === 0) return;

                const mek = normalMessages[0];
                if (!mek?.message || !mek.key?.id) return;

                const msgDedupeKey = `${mek.key.remoteJid || ''}_${mek.key.id}_${mek.key.fromMe ? '1' : '0'}`;
                if (processedMessageKeys.has(msgDedupeKey)) return;
                processedMessageKeys.add(msgDedupeKey);

                mek.message = (Object.keys(mek.message)[0] === 'ephemeralMessage')
                    ? mek.message.ephemeralMessage.message
                    : mek.message;

                if (mek.key.id.startsWith('BAE5') && mek.key.id.length === 16) return;

                const botMode = await store.getBotMode();
                const isGroup = mek.key?.remoteJid?.endsWith('@g.us');
                const senderJid = mek.key?.participant || mek.key?.remoteJid;
                const checkOwnerOrSudo = isOwnerOrSudo;
                const isOwnerMsg = mek.key?.fromMe || (senderJid && await checkOwnerOrSudo(senderJid, pgwizSocket, mek.key?.remoteJid).catch(() => false));

                if (!isOwnerMsg) {
                    if (botMode === 'private' || botMode === 'self') return;
                    if (botMode === 'groups' && !isGroup) return;
                    if (botMode === 'inbox' && isGroup) return;
                }

                // Preserved msgRetryCounterCache to prevent infinite message retry loops

                try {
                    await handleMessages(pgwizSocket, chatUpdate);
                } catch (err) {
                    printLog('error', `Error in handleMessages: ${err.message}`);
                    if (mek.key && mek.key.remoteJid) {
                        await pgwizSocket.sendMessage(mek.key.remoteJid, {
                            text: '❌ An error occurred while processing your message.'
                        }).catch(console.error);
                    }
                }
            } catch (err) {
                printLog('error', `Error in messages.upsert: ${err.message}`);
            }
        });

        pgwizSocket.decodeJid = (jid) => {
            if (!jid) return jid;
            if (/:\d+@/gi.test(jid)) {
                let decode = jidDecode(jid) || {};
                return decode.user && decode.server && decode.user + '@' + decode.server || jid;
            } else return jid;
        };

        pgwizSocket.ev.on('contacts.update', update => {
            for (let contact of update) {
                lidAliases.learnFromContact(contact);
                let id = pgwizSocket.decodeJid(contact.id);
                if (store && store.contacts) store.contacts[id] = { id, name: contact.notify };
            }
        });

        pgwizSocket.getName = (jid, withoutContact = false) => {
            id = pgwizSocket.decodeJid(jid);
            withoutContact = pgwizSocket.withoutContact || withoutContact;
            let v;
            if (id.endsWith("@g.us")) return new Promise(async (resolve) => {
                v = store.contacts[id] || {};
                if (!(v.name || v.subject)) v = pgwizSocket.groupMetadata(id) || {};
                resolve(v.name || v.subject || PhoneNumber('+' + id.replace('@s.whatsapp.net', '')).getNumber('international'));
            });
            else v = id === '0@s.whatsapp.net' ? {
                id,
                name: 'WhatsApp'
            } : id === pgwizSocket.decodeJid(pgwizSocket.user.id) ?
                pgwizSocket.user :
                (store.contacts[id] || {});
            return (withoutContact ? '' : v.name) || v.subject || v.verifiedName || PhoneNumber('+' + jid.replace('@s.whatsapp.net', '')).getNumber('international');
        };

        pgwizSocket.public = true;
        pgwizSocket.serializeM = (m) => smsg(pgwizSocket, m, store);

        const isRegistered = state.creds?.registered === true;
        const hasValidMe = state.creds?.me?.id ? true : false;

        // If we have me.id (from session service), trust it and attempt connection
        // No need for manual pairing - Baileys will handle registration during connection
        if (hasValidMe) {
            printLog('info', `Session has me.id: ${state.creds.me.id} (registered: ${isRegistered}) - attempting connection...`);
            if (rl && !rl.closed) {
                rl.close();
                rl = null;
            }
        } else if (pairingCode) {
            // Only prompt for pairing if we have NO me.id at all (fresh start)
            if (useMobile) throw new Error('Cannot use pairing code with mobile api');

            printLog('warning', 'No session found. Pairing code required');

            let phoneNumberInput;
            if (!!global.phoneNumber) {
                phoneNumberInput = global.phoneNumber;
            } else if (process.env.PAIRING_NUMBER) {
                phoneNumberInput = process.env.PAIRING_NUMBER;
                printLog('info', 'Using pairing number from PAIRING_NUMBER env');
            } else if (rl && !rl.closed) {
                phoneNumberInput = await question(chalk.bgBlack(chalk.greenBright(`Please type your WhatsApp number 😍\nFormat: 6281376552730 (without + or spaces) : `)));
            } else {
                phoneNumberInput = phoneNumber;
            }

            phoneNumberInput = String(phoneNumberInput || '').replace(/[^0-9]/g, '');

            const pn = require('awesome-phonenumber');
            if (!phoneNumberInput || !pn('+' + phoneNumberInput).isValid()) {
                // No usable pairing number: fall back to QR instead of exiting
                // (and never to a hardcoded number).
                printLog('warning', 'No valid PAIRING_NUMBER set. Waiting for QR code scan instead.');
                phoneNumberInput = null;
            }

            if (phoneNumberInput) setTimeout(async () => {
                try {
                    let code = await pgwizSocket.requestPairingCode(phoneNumberInput);
                    code = code?.match(/.{1,4}/g)?.join("-") || code;
                    console.log(chalk.black(chalk.bgGreen(`Your Pairing Code : `)), chalk.black(chalk.white(code)));
                    printLog('success', `Pairing code generated: ${code}`);

                    if (rl && !rl.closed) {
                        rl.close();
                        rl = null;
                    }
                } catch (error) {
                    printLog('error', `Failed to get pairing code: ${error.message}`);
                }
            }, 3000);
        } else {
            printLog('warning', 'Waiting for connection to establish...');
            if (rl && !rl.closed) {
                rl.close();
                rl = null;
            }
        }

        pgwizSocket.ev.on('connection.update', async (s) => {
            const { connection, lastDisconnect, qr } = s;

            if (qr) {
                setWaState('connecting');
                printLog('info', 'QR Code generated. Please scan with WhatsApp (Linked Devices > Link a device)');
                try {
                    require('qrcode-terminal').generate(qr, { small: true });
                } catch {}
            }

            if (connection === 'connecting') {
                printLog('connection', 'Connecting to WhatsApp...');
                mongoLogger.telemetry('wa_connecting', {
                    cycleId,
                    sinceCycleStartMs: Date.now() - cycleStart
                });
            }



            if (connection == "open") {
                connectionManager.onOpen();
                // Harvest our own PN<->LID pair for sameUser() checks.
                lidAliases.learn(pgwizSocket.user?.id, pgwizSocket.user?.lid);
                openAt = Date.now();
                global.botConnectedTime = openAt; // Track connection time for old message filtering
                printLog('success', 'Bot connected successfully!');
                mongoLogger.telemetry('wa_open', {
                    cycleId,
                    sinceCycleStartMs: openAt - cycleStart,
                    sinceWsOpenMs: wsOpenAt ? (openAt - wsOpenAt) : null,
                    botJid: pgwizSocket.user?.id || null,
                    botLid: pgwizSocket.user?.lid || null
                });
                const { startAutoBio } = require('./plugins/a-setbio');
                startAutoBio(pgwizSocket);
                try {
                    const { initAutoClear } = require('./plugins/autoclear');
                    if (typeof initAutoClear === 'function') {
                        initAutoClear(pgwizSocket);
                    }
                } catch (error) {}
                // Lifecycle-managed always-online presence keepalive
                try {
                    const { startAlwaysOnlineLoop, stopAlwaysOnlineLoop, isAlwaysOnlineEnabled } = require('./plugins/alwaysonline');
                    if (global.presenceHeartbeatInterval) {
                        clearInterval(global.presenceHeartbeatInterval);
                        global.presenceHeartbeatInterval = null;
                    }
                    const isOnline = await isAlwaysOnlineEnabled();
                    if (isOnline && !(ghostMode && ghostMode.enabled)) {
                        startAlwaysOnlineLoop(pgwizSocket);
                    } else if (!ghostMode || !ghostMode.enabled) {
                        stopAlwaysOnlineLoop(pgwizSocket, false);
                    }
                } catch (e) {
                    printLog('warning', `Failed to initialize always-online: ${e.message}`);
                }

                // Active socket & session keepalive heartbeat (prevents idle NAT drop & companion dormancy)
                try {
                    if (typeof pgwizSocket.startKeepAlive === 'function') {
                        pgwizSocket.startKeepAlive(25000);
                    }
                } catch (e) {
                    printLog('warning', `Failed to start socket keepalive: ${e.message}`);
                }

                // Proactive pre-key maintenance (prevents "Waiting for this message" caused by exhausted pre-keys)
                try {
                    if (typeof pgwizSocket.startPreKeyMaintenance === 'function') {
                        pgwizSocket.startPreKeyMaintenance();
                    }
                } catch (e) {
                    printLog('warning', `Failed to start pre-key maintenance: ${e.message}`);
                }

                const sendStartupMsg = process.env.STARTUP_MESSAGE !== 'false' && process.env.SEND_STARTUP_MESSAGE !== 'false';
                if (sendStartupMsg && !global.hasSentStartupNotification && (global.startupNotificationAttempts || 0) < 3) {
                    global.startupNotificationAttempts = (global.startupNotificationAttempts || 0) + 1;
                    try {
                        // user.id can be a LID on Baileys 7 — resolve the
                        // true PN JID or the self-send encrypts for a
                        // nonexistent number and always fails.
                        const { resolveSelfJids } = require('./lib/customBaileys').encryptionRecovery;
                        const selfJids = await resolveSelfJids(pgwizSocket);
                        const botNumber = selfJids.pn || selfJids.lid
                            || pgwizSocket.user.id.split(':')[0].split('@')[0] + '@s.whatsapp.net';
                        printLog('info', `[AUTH] connection message target kind=${botNumber.endsWith('@lid') ? 'lid' : 'pn'}`);
                        const ghostStatus = (ghostMode && ghostMode.enabled) ? '\n👻 Stealth Mode: ACTIVE' : '';

                        // Plain text to self: no auto channel button (native-flow
                        // relay to own devices is the encryption-failure path).
                        await pgwizSocket.sendMessage(botNumber, {
                            text: `🤖 ${settings.botName || 'PGWIZ-MD'} Connected Successfully!\n\n⏰ Time: ${new Date().toLocaleString()}\n✅ Status: Online and Ready!${ghostStatus}\n\n✅ Make sure to join our official channel:`,
                            noButton: true
                        });
                        global.hasSentStartupNotification = true;

                        // --- Startup debug: send quick health-check to primary owner once per boot ---
                        try {
                            if (Array.isArray(owner) && owner.length) {
                                const primary = owner[0];
                                const ownerJid = primary.includes('@') ? primary : `${primary}@s.whatsapp.net`;

                                global.startupDebug = {
                                    pending: true,
                                    ownerJids: [ownerJid],
                                    startedAt: Date.now(),
                                    expiresAt: Date.now() + 10 * 60 * 1000
                                };

                                await pgwizSocket.sendMessage(ownerJid, {
                                    text: '🤖 Startup check — reply to this message to confirm bot status.\n\nReply with `.menu` to receive the first menu (debug only).',
                                });

                                printLog('info', `Startup debug message sent to ${ownerJid.split('@')[0]}`);
                            }
                        } catch (e) {
                            printLog('error', `Startup debug send failed: ${e.message}`);
                        }

                    } catch (error) {
                        printLog('error', `Failed to send connection message: ${error.message}`);
                    }
                }


                // Verbose startup banner disabled
                // await delay(1999);
                // console.log(chalk.yellow(`\n\n                  ${chalk.bold.blue(`[ ${global.botname || 'PGWIZ-MD'} ]`)}\n\n`));
                // console.log(chalk.cyan(`< ================================================== >`));
                // console.log(chalk.magenta(`\n${global.themeemoji || '•'} YT CHANNEL: pgwiz`));
                // console.log(chalk.magenta(`${global.themeemoji || '•'} GITHUB: pgwiz`));
                // console.log(chalk.magenta(`${global.themeemoji || '•'} WA NUMBER: ${owner}`));
                // console.log(chalk.magenta(`${global.themeemoji || '•'} CREDIT: pgwiz`));
                // console.log(chalk.green(`${global.themeemoji || '•'} 🤖 ${settings.botName || 'PGWIZ-MD'} Connected Successfully! ✅`));
                // console.log(chalk.blue(`Bot Version: ${settings.version}`));
                // console.log(chalk.cyan(`Loaded Commands: ${commandHandler.commands.size}`));
                // console.log(chalk.cyan(`Prefixes: ${settings.prefixes.join(', ')}`));
                // console.log(chalk.gray(`Backend: ${store.getStats().backend}`));
                // console.log();
            }

            if (connection === 'close') {
                if (myGeneration !== socketGeneration) {
                    printLog('warning', `Ignoring stale close event from generation ${myGeneration} (current: ${socketGeneration})`);
                    return;
                }

                try {
                    if (typeof pgwizSocket?.stopKeepAlive === 'function') {
                        pgwizSocket.stopKeepAlive();
                    }
                    if (typeof pgwizSocket?.stopPreKeyMaintenance === 'function') {
                        pgwizSocket.stopPreKeyMaintenance();
                    }
                } catch (_) {}
                try {
                    const { stopAlwaysOnlineLoop } = require('./plugins/alwaysonline');
                    stopAlwaysOnlineLoop();
                } catch {}
                if (global.presenceHeartbeatInterval) {
                    clearInterval(global.presenceHeartbeatInterval);
                    global.presenceHeartbeatInterval = null;
                }

                // Explicitly terminate old WebSocket and clear event listeners so it doesn't linger or leak memory
                try {
                    if (pgwizSocket?.ev) {
                        pgwizSocket.ev.removeAllListeners?.();
                    }
                    if (pgwizSocket?.ws) {
                        pgwizSocket.ws.removeAllListeners?.();
                        if (typeof pgwizSocket.ws.terminate === 'function') {
                            pgwizSocket.ws.terminate();
                        } else if (typeof pgwizSocket.ws.socket?.terminate === 'function') {
                            pgwizSocket.ws.socket.terminate();
                        } else {
                            pgwizSocket.ws.close?.();
                        }
                    }
                } catch {}

                const statusCode = lastDisconnect?.error?.output?.statusCode;
                const errorMsg = String(lastDisconnect?.error?.message || '').toLowerCase();

                printLog('error', `Connection closed - Status: ${statusCode || 'unknown'} (${lastDisconnect?.error?.message || 'Unknown'})`);
                mongoLogger.telemetry('wa_close', {
                    cycleId,
                    statusCode: statusCode || null,
                    errorMsg: lastDisconnect?.error?.message || 'Unknown',
                    totalCycleMs: Date.now() - cycleStart,
                    sinceWsOpenMs: wsOpenAt ? (Date.now() - wsOpenAt) : null,
                    openDurationMs: openAt ? (Date.now() - openAt) : null,
                    rawWsCloseCode,
                    rawWsCloseReason,
                    lastFrameAgoMs: Date.now() - lastFrameAt,
                    rssMb: Math.round(process.memoryUsage().rss / 1024 / 1024)
                });

                // Bad-MAC / invalid-key auto-repair, bounded to ONCE per boot:
                // clear every store and re-bootstrap from SESSION_ID. A second
                // occurrence falls through to the taxonomy (no repair loop).
                const isKeyCorruption = errorMsg.includes('incorrect private key length') ||
                    errorMsg.includes('invalid key') || errorMsg.includes('bad mac');
                if (isKeyCorruption && badMacRepairs < 1 && statusCode !== 440) {
                    badMacRepairs += 1;
                    printLog('warning', '[AUTO-REPAIR] Corrupted key material detected. Clearing ALL auth stores for clean recovery (once per boot)...');
                    await purgeCurrentSessionStores('key-corruption').catch(() => {});
                    if (process.env.SESSION_ID) {
                        await initializeSession().catch(() => false);
                    }
                    await connectionManager.onClose({ statusCode: 515, message: 'key auto-repair restart' });
                    return;
                }

                // Taxonomy decides: terminal (401/403/440/500/...) stops and
                // exits cleanly — no 15s conflict ping-pong, no 3s stream-error
                // hammer, no 401 reload loop. Transient gets jittered backoff.
                await connectionManager.onClose({
                    statusCode,
                    message: lastDisconnect?.error?.message || ''
                });
            }
        });

        pgwizSocket.ev.on('call', async (calls) => {
            await handleCall(pgwizSocket, calls);
        });

        pgwizSocket.ev.on('group-participants.update', async (update) => {
            await handleGroupParticipantUpdate(pgwizSocket, update);
        });

        // NOTE: 'messages.reaction' / 'status.update' are intentionally NOT routed to autostatus:
        // reaction events are not statuses and caused false reactions (e.g. on status delete).

        
        return pgwizSocket;
    } catch (error) {
        printLog('error', `Error in startPgwizDev: ${error.message}`);

        if (rl && !rl.closed) {
            rl.close();
            rl = null;
        }

        await connectionManager.onStartupError(error);
    } finally {
        botStartInProgress = false;
    }
}


async function main() {
    printLog('info', `Starting ${settings.botName || 'PGWIZ-MD'} BOT...`);

    // Multi-session mode (opt-in): several numbers from this one deployment,
    // each with isolated auth + own connection manager. Default (unset) is
    // the legacy single-session path below, unchanged. See
    // docs/MULTI-SESSION.md — one deployment owns its sessions; never run
    // the same session on two deployments (440).
    if (String(process.env.MULTI_SESSION || '').toLowerCase() === 'true') {
        const { createDefaultManager } = require('./lib/multi');
        const { manager, opts, seedDefault } = createDefaultManager({
            settings, store, handleMessages,
            log: (level, msg) => printLog(level === 'connection' ? 'connection' : level, msg)
        });
        global.multiSessionManager = manager;
        printLog('info', `[MULTI] Multi-session mode: max ${opts.maxSessions} sessions, registry restore starting...`);
        const results = await manager.startAll({ envSessions: opts.envSessions, seedDefault });
        for (const r of results) {
            printLog(r.ok ? 'success' : 'error',
                `[MULTI] session ${r.id}: ${r.ok ? r.state : 'FAILED ' + r.error}`);
        }
        printLog('info', '[MULTI] Manage via .sessions (owner), GET /api/sessions, /health/sessions');
        return;
    }

    const sessionReady = await initializeSession();

    if (sessionReady) {
        printLog('success', 'Session initialization complete. Starting bot...');
    } else {
        printLog('warning', 'Session initialization incomplete. Will attempt pairing...');
    }

    await delay(3000);

    startPgwizDev().catch(error => {
        printLog('error', `Fatal error: ${error.message}`);

        if (rl && !rl.closed) {
            rl.close();
        }

        process.exit(1);
    });
}

main();


const customTemp = path.join(process.cwd(), 'temp');
if (!fs.existsSync(customTemp)) fs.mkdirSync(customTemp, { recursive: true });
process.env.TMPDIR = customTemp;
process.env.TEMP = customTemp;
process.env.TMP = customTemp;

setInterval(() => {
    fs.readdir(customTemp, (err, files) => {
        if (err) return;
        for (const file of files) {
            const filePath = path.join(customTemp, file);
            fs.stat(filePath, (err, stats) => {
                if (!err && Date.now() - stats.mtimeMs > 3 * 60 * 60 * 1000) {
                    fs.unlink(filePath, () => { });
                }
            });
        }
    });
    //  console.log('🧹 Temp folder auto-cleaned');
}, 1 * 60 * 60 * 1000);

// Auto-clear session temporary files every 10 minutes to prevent disk bloat (never delete active auth keys or sync states!)
setInterval(() => {
    try {
        const sessionDir = path.join(process.cwd(), 'session');
        if (!fs.existsSync(sessionDir)) return;

        const files = fs.readdirSync(sessionDir);
        let clearedCount = 0;

        for (const file of files) {
            if (file === 'creds.json') continue;
            if (file.startsWith('app-state-sync-key-')) continue;
            if (file.startsWith('app-state-sync-version-')) continue;
            if (file.startsWith('pre-key-')) continue;
            if (file.startsWith('session-')) continue;
            if (file.startsWith('sender-key-')) continue;
            if (file.startsWith('sender-key-memory-')) continue;
            // Only remove temporary cache/dump files
            if (file.endsWith('.tmp') || file.endsWith('.bak') || file.includes('temp')) {
                try {
                    fs.unlinkSync(path.join(sessionDir, file));
                    clearedCount++;
                } catch { }
            }
        }

        if (clearedCount > 0) {
            console.log(chalk.gray(`🧹 Auto-cleared ${clearedCount} temporary session files`));
        }
    } catch (err) {
        // Silently fail, not critical
    }
}, 10 * 60 * 1000);

// CPU throttling detection and monitoring
setInterval(() => {
    try {
        const os = require('os');
        const cpus = os.cpus();
        if (!cpus || cpus.length === 0) return;

        let totalIdle = 0;
        let totalTick = 0;

        for (const cpu of cpus) {
            for (const type in cpu.times) {
                totalTick += cpu.times[type];
            }
            totalIdle += cpu.times.idle;
        }

        const cpuUsage = 100 - ~~(100 * totalIdle / totalTick);

        // Log if CPU is above 85% (significant throttling risk)
        if (cpuUsage > 85) {
            console.warn(chalk.yellow(`⚠️  HIGH CPU USAGE: ${cpuUsage}% - Server may be throttling performance`));
        }

        // Check for system slowness indicators every 2 minutes
        if (!global.cpuMonitor) global.cpuMonitor = { counts: [] };
        global.cpuMonitor.counts.push(cpuUsage);
        if (global.cpuMonitor.counts.length > 10) global.cpuMonitor.counts.shift();

        const avgCpu = global.cpuMonitor.counts.reduce((a, b) => a + b, 0) / global.cpuMonitor.counts.length;
        if (avgCpu > 80 && global.cpuMonitor.counts.length === 10) {
            console.warn(chalk.red(`🔥 SUSTAINED HIGH CPU: ${avgCpu.toFixed(1)}% average - Bot may be CPU-throttled on this server`));
        }
    } catch (err) {
        // Silently ignore CPU monitoring errors
    }
}, 2 * 60 * 1000); // Every 2 minutes

const folders = [
    path.join(__dirname, './lib'),
    path.join(__dirname, './plugins')
];

let totalFiles = 0;
let okFiles = 0;
let errorFiles = 0;

folders.forEach(folder => {
    if (!fs.existsSync(folder)) return;

    fs.readdirSync(folder)
        .filter(file => file.endsWith('.js'))
        .forEach(file => {
            totalFiles++;
            const filePath = path.join(folder, file);

            try {
                const code = fs.readFileSync(filePath, 'utf-8');
                const err = syntaxerror(code, file, {
                    sourceType: 'script',
                    allowAwaitOutsideFunction: true
                });

                if (err) {
                    console.error(chalk.red(`❌ Syntax error in ${filePath}:\n${err}`));
                    errorFiles++;
                } else {
                    okFiles++;
                }
            } catch (e) {
                console.error(chalk.yellow(`⚠️ Cannot read file ${filePath}:\n${e}`));
                errorFiles++;
            }
        });
});

/**
* console.log(chalk.greenBright(`✅ OK files: ${okFiles}`));
* console.log(chalk.redBright(`❌Files with errors: ${errorFiles}\n`));
*/

process.on('uncaughtException', (err) => {
    printLog('error', `Uncaught Exception: ${err.message}`);
    console.error(err.stack);
});

process.on('unhandledRejection', (err) => {
    if (!err) return;
    const msg = String(err?.message || '');
    const code = err?.output?.statusCode;
    if (code === 408 || msg.includes('Timed Out') || msg.includes('Request Time-out')) {
        mongoLogger.log('warn', 'unhandledRejection', `Suppressed 408 rejection: ${msg}`);
        return;
    }
    if (code === 428 || msg.includes('Connection Closed') || msg.includes('rate-overlimit')) {
        mongoLogger.log('warn', 'unhandledRejection', `Suppressed 428/rate rejection: ${msg}`);
        return;
    }
    if (err?.data?.stack?.includes('sendPassiveIq') || err?.stack?.includes('sendPassiveIq')) {
        mongoLogger.log('warn', 'unhandledRejection', `Suppressed sendPassiveIq rejection: ${msg}`);
        return;
    }
    printLog('error', `Unhandled Rejection: ${err?.message || err}`);
    if (err?.stack) console.error(err.stack);
});

server.on('error', (error) => {
    if (error.code === 'EADDRINUSE') {
        printLog('error', `Address localhost:${PORT} in use`);
        server.close();
    } else {
        printLog('error', `Server error: ${error.message}`);
    }
});

// NOTE: fs.watchFile re-require removed — caused double startup on Render/PM2.
// Hot-reload is handled by PM2 watch or Render auto-deploy.


