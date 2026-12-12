'use strict';
/**
 * Per-session isolated auth store.
 *
 * Layout:  <baseDir>/<sessionId>/creds.json
 *          <baseDir>/<sessionId>/keys/<type>__<id>.json
 *
 * - One directory per session: no shared creds, no shared Signal keys, so a
 *   401/500 clear on one session can only ever delete its own directory
 *   (scoped clear; the resolved path is verified inside baseDir first).
 * - Every write is atomic (tmp + fsync + rename, mode 0600) via
 *   lib/baileys/atomic — a kill mid-write cannot corrupt the bootstrap copy.
 * - Implements the Baileys auth-state contract { state:{creds,keys}, saveCreds }
 *   so the socket factory can hand it straight to makeWASocket. BufferJSON /
 *   initAuthCreds / proto key revival are injected by the factory (real
 *   Baileys) and default to a compatible local implementation for tests, so
 *   this module never loads upstream Baileys itself.
 *
 * Auth files are SECRETS: never log their contents, never commit them
 * (sessions/ is gitignored).
 */
const fs = require('fs');
const path = require('path');
const { atomicWriteFileSync } = require('../baileys/atomic');
const { SESSION_ID_RE } = require('./config');

// BufferJSON-compatible default codec (Baileys format: {type:'Buffer',data:<base64>}).
const defaultReplacer = (key, value) => {
    if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
        return { type: 'Buffer', data: Buffer.from(value).toString('base64') };
    }
    if (value && value.type === 'Buffer' && Array.isArray(value.data)) {
        return { type: 'Buffer', data: Buffer.from(value.data).toString('base64') };
    }
    return value;
};
const defaultReviver = (key, value) => {
    if (value && value.type === 'Buffer' && typeof value.data === 'string') {
        return Buffer.from(value.data, 'base64');
    }
    return value;
};

function safeKeyFile(type, id) {
    const clean = (s) => String(s).replace(/[^A-Za-z0-9._-]/g, '_');
    return `${clean(type)}__${clean(id)}.json`;
}

class SessionAuthStore {
    constructor({ baseDir, sessionId }) {
        if (!SESSION_ID_RE.test(String(sessionId || ''))) {
            throw new Error(`Invalid session id for auth store: "${sessionId}"`);
        }
        this.sessionId = sessionId;
        this.baseDir = path.resolve(baseDir);
        this.dir = path.join(this.baseDir, sessionId);
        // Defence in depth: the id regex already forbids separators, but a
        // scoped clear must never escape the sessions root.
        if (!this.dir.startsWith(this.baseDir + path.sep)) {
            throw new Error(`Auth dir for "${sessionId}" escapes sessions root`);
        }
        this.credsPath = path.join(this.dir, 'creds.json');
        this.keysDir = path.join(this.dir, 'keys');
    }

    ensureDir() {
        fs.mkdirSync(this.keysDir, { recursive: true, mode: 0o700 });
        try { fs.chmodSync(this.dir, 0o700); } catch {}
    }
    hasCreds() { return fs.existsSync(this.credsPath); }

    /**
     * Build a Baileys auth state backed by this directory.
     * @param {object} [deps] { initCreds, replacer, reviver, reviveKey(type,value) }
     */
    createAuthState(deps = {}) {
        this.ensureDir();
        const replacer = deps.replacer || defaultReplacer;
        const reviver = deps.reviver || defaultReviver;
        let creds;
        if (this.hasCreds()) {
            creds = JSON.parse(fs.readFileSync(this.credsPath, 'utf8'), reviver);
        } else {
            if (typeof deps.initCreds !== 'function') {
                throw new Error(`Session "${this.sessionId}" has no creds and no initCreds was provided`);
            }
            creds = deps.initCreds();
            this._writeCreds(creds, replacer);
        }
        const store = this;
        const state = {
            creds,
            keys: {
                async get(type, ids) {
                    const out = {};
                    for (const id of ids || []) {
                        const file = path.join(store.keysDir, safeKeyFile(type, id));
                        try {
                            let value = JSON.parse(fs.readFileSync(file, 'utf8'), reviver);
                            if (deps.reviveKey) value = deps.reviveKey(type, value);
                            out[id] = value;
                        } catch { /* missing key: Baileys treats as absent */ }
                    }
                    return out;
                },
                async set(data) {
                    store.ensureDir();
                    for (const type of Object.keys(data || {})) {
                        for (const id of Object.keys(data[type] || {})) {
                            const file = path.join(store.keysDir, safeKeyFile(type, id));
                            const value = data[type][id];
                            if (value === null || value === undefined) {
                                try { fs.unlinkSync(file); } catch {}
                            } else {
                                atomicWriteFileSync(file, JSON.stringify(value, replacer));
                            }
                        }
                    }
                }
            }
        };
        const saveCreds = async () => { store._writeCreds(state.creds, replacer); };
        return { state, saveCreds };
    }

    _writeCreds(creds, replacer = defaultReplacer) {
        this.ensureDir();
        atomicWriteFileSync(this.credsPath, JSON.stringify(creds, replacer));
    }

    /** Delete ONLY this session's auth directory. Returns true if it existed. */
    clear() {
        if (!this.dir.startsWith(this.baseDir + path.sep)) {
            throw new Error('Refusing scoped clear outside sessions root');
        }
        const existed = fs.existsSync(this.dir);
        fs.rmSync(this.dir, { recursive: true, force: true });
        return existed;
    }
}

module.exports = { SessionAuthStore, safeKeyFile, defaultReplacer, defaultReviver };
