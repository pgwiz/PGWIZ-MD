/**
 * SQLite-based Auth State for Baileys
 * Replaces useMultiFileAuthState with database-backed storage
 * 
 * On first startup, imports creds from session/creds.json (downloaded from session service)
 * All subsequent updates are stored in SQLite.
 * If SQLite native bindings are unavailable (e.g. Heroku/Render/Koyeb buildpacks without build-essential),
 * falls back seamlessly to multi-file session storage with full buffer normalization and registered=true enforcement.
 */

const path = require('path');
const crypto = require('crypto');
const fs = require('fs');
const { initAuthCreds, BufferJSON, proto } = require('./baileys/loader');
const { atomicWriteFileSync, authScopeId, scopedCredsDocId, scopedKeyDocId, scopedClearFilter } = require('./baileys/atomic');

const SQLITE_URL = process.env.DB_URL || path.join(__dirname, '..', 'data', 'baileys_store.db');

let Database = null;
let db = null;
let forceResetApplied = false;

const BUFFER_FIELD_NAMES = new Set(['private', 'public', 'signature', 'privKey', 'pubKey']);

// Pairing identity fingerprint: a re-pair of the SAME number keeps me.id but
// mints new signedIdentityKey/noiseKey. Comparing me.id alone (old behaviour)
// kept stale SQLite/Mongo creds+Signal keys from the previous pairing, so the
// bot connected with a dead identity: 401/440 loops and "All encryptions
// failed" on self-send (live 2026-12-12). Fingerprint the public identity.
function credsFingerprint(creds) {
    try {
        const parts = [creds?.signedIdentityKey?.public, creds?.noiseKey?.public].map((v) => {
            if (!v) return '';
            const b = toBuffer(v);
            return Buffer.isBuffer(b) ? b.toString('base64') : String(v);
        });
        return parts.some(Boolean) ? parts.join('.') : null;
    } catch { return null; }
}
function samePairing(a, b) {
    const fa = credsFingerprint(a); const fb = credsFingerprint(b);
    return !fa || !fb || fa === fb;
}
// Short hash tag identifying WHICH pairing a mirrored Signal key belongs to.
// Mongo scope is per-account, so without this tag keys from a dead pairing
// (or a conflicted/overlapping instance) hydrate over a fresh pairing and
// resurrect stale Signal sessions: "All encryptions failed" on Koyeb while a
// fresh creds-only store sends fine (live 2026-12-12).
function pairingTag(creds) {
    const fp = credsFingerprint(creds);
    return fp ? crypto.createHash('sha256').update(fp).digest('hex').slice(0, 16) : null;
}
function forceFreshSession() {
    return ['1','true','yes'].includes(String(process.env.FORCE_FRESH_SESSION || '').trim().toLowerCase());
}
let currentPairingTag = null;

function looksLikeBase64(value) {
    return typeof value === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(value) && value.length >= 16;
}

function toBuffer(value) {
    if (!value) return value;

    if (Buffer.isBuffer(value)) {
        return value;
    }

    if (typeof value === 'string') {
        const cleaned = value.trim().replace(/\s/g, '');
        if (looksLikeBase64(cleaned)) {
            try {
                return Buffer.from(cleaned, 'base64');
            } catch {}
        }
    }

    if (value && typeof value === 'object') {
        // CASE 1: Session service format: { type: 'Buffer', data: "Base64String..." }
        if (value.type === 'Buffer' && typeof value.data === 'string') {
            try {
                const b = Buffer.from(value.data.trim(), 'base64');
                if (b.length > 0) return b;
            } catch {}
        }

        // CASE 2: { type: 'Buffer', data: [...] } or { type: 'Uint8Array', data: [...] }
        if ((value.type === 'Buffer' || value.type === 'Uint8Array') && Array.isArray(value.data)) {
            return toBuffer(Buffer.from(value.data));
        }
    }

    if (Array.isArray(value) && value.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
        return toBuffer(Buffer.from(value));
    }

    if (looksLikeBase64(value)) {
        try {
            const normalizedInput = String(value).trim().replace(/\s/g, '');
            const parsed = Buffer.from(normalizedInput, 'base64');
            if (parsed.length > 0) {
                return parsed;
            }
        } catch {
            // Keep original value when decoding fails.
        }
    }

    return value;
}

function normalizeBinaryFields(target, depth = 0) {
    if (!target || typeof target !== 'object' || depth > 8) {
        return { value: target, changed: false };
    }

    if (Buffer.isBuffer(target)) {
        const converted = toBuffer(target);
        return { value: converted, changed: converted !== target };
    }

    if (Array.isArray(target)) {
        let changed = false;
        for (let i = 0; i < target.length; i++) {
            const result = normalizeBinaryFields(target[i], depth + 1);
            if (result.changed) {
                target[i] = result.value;
                changed = true;
            }
        }
        return { value: target, changed };
    }

    const directBuffer = toBuffer(target);
    if (Buffer.isBuffer(directBuffer) && directBuffer.length <= 64) {
        return { value: directBuffer, changed: true };
    }

    let changed = false;

    for (const [key, rawValue] of Object.entries(target)) {
        if (rawValue === null || rawValue === undefined) continue;

        if (BUFFER_FIELD_NAMES.has(key)) {
            const converted = toBuffer(rawValue);
            if (converted !== rawValue) {
                target[key] = converted;
                changed = true;
                continue;
            }
        }

        if (typeof rawValue === 'object') {
            const result = normalizeBinaryFields(rawValue, depth + 1);
            if (result.changed) {
                target[key] = result.value;
                changed = true;
            }
        }
    }

    return { value: target, changed };
}

function normalizeCredsForUse(rawCreds) {
    if (!rawCreds || typeof rawCreds !== 'object') {
        return { creds: null, changed: false, valid: false, issues: ['credentials payload is empty or invalid'] };
    }

    const creds = rawCreds;
    const issues = [];
    let changed = false;

    const enforceBufferField = (container, fieldName, expectedLen, label) => {
        if (!container || typeof container !== 'object') {
            issues.push(`${label} missing`);
            return;
        }

        const before = container[fieldName];
        let after = toBuffer(before);

        if (Buffer.isBuffer(after) && expectedLen && after.length !== expectedLen) {
            try {
                const str = after.toString('utf8').trim();
                if (looksLikeBase64(str)) {
                    const reDecoded = Buffer.from(str, 'base64');
                    if (reDecoded.length === expectedLen) {
                        after = reDecoded;
                    }
                }
            } catch {}
        }

        if (after !== before) {
            container[fieldName] = after;
            changed = true;
        }

        if (!Buffer.isBuffer(container[fieldName])) {
            issues.push(`${label} is not a Buffer`);
            return;
        }

        if (expectedLen && container[fieldName].length !== expectedLen) {
            issues.push(`${label} length=${container[fieldName].length}, expected=${expectedLen}`);
        }
    };

    enforceBufferField(creds.noiseKey, 'private', 32, 'noiseKey.private');
    enforceBufferField(creds.noiseKey, 'public', 32, 'noiseKey.public');
    enforceBufferField(creds.signedIdentityKey, 'private', 32, 'signedIdentityKey.private');
    enforceBufferField(creds.signedIdentityKey, 'public', 32, 'signedIdentityKey.public');

    if (!creds.signedPreKey || typeof creds.signedPreKey !== 'object') {
        issues.push('signedPreKey missing');
    } else {
        enforceBufferField(creds.signedPreKey.keyPair, 'private', 32, 'signedPreKey.keyPair.private');
        enforceBufferField(creds.signedPreKey.keyPair, 'public', 32, 'signedPreKey.keyPair.public');
        enforceBufferField(creds.signedPreKey, 'signature', 64, 'signedPreKey.signature');
    }

    if (creds.advSecretKey && typeof creds.advSecretKey !== 'string') {
        const converted = toBuffer(creds.advSecretKey);
        if (Buffer.isBuffer(converted)) {
            creds.advSecretKey = converted.toString('base64');
            changed = true;
        }
    }

    if (creds.me && creds.me.id) {
        if (creds.registered !== true) {
            creds.registered = true;
            changed = true;
        }
    }

    return {
        creds,
        changed,
        valid: issues.length === 0,
        issues
    };
}

let mongoHydrated = false;
let pendingCredsSyncTimer = null;
let pendingKeysSyncTimer = null;
const pendingMongoKeyOps = new Map();

function getNormalizedMongoUrl() {
    const raw = process.env.MONGO_URL || process.env.MONGODB_URI || process.env.MONGO_URI || process.env.MONGODB_URL || '';
    if (!raw) return '';
    return String(raw).trim().replace(/^["']|["']$/g, '').trim().replace(/([?&]w=majority)=+(?=&|$)/gi, '$1');
}

async function getMongoAuthCollection() {
    const mongoUrl = getNormalizedMongoUrl();
    if (!mongoUrl) return null;
    try {
        const mongoose = require('mongoose');
        if (mongoose.connection.readyState === 0) {
            await mongoose.connect(mongoUrl, { serverSelectionTimeoutMS: 8000 });
        } else if (mongoose.connection.readyState === 2) {
            await Promise.race([
                mongoose.connection.asPromise(),
                new Promise((_, rej) => setTimeout(() => rej(new Error('Mongo connect timeout')), 8000))
            ]);
        }
        if (mongoose.connection.readyState !== 1 || !mongoose.connection.db) return null;
        return mongoose.connection.db.collection('baileys_auth_state');
    } catch {
        return null;
    }
}

// Scope of the account this process last synced/hydrated, so clears can be
// scoped even when called without a meId. NEVER fall back to unscoped deletes.
let lastKnownAuthScope = null;
let pendingCredsPayload = null;

async function clearMongoAuthState(scope) {
    const targetScope = scope || lastKnownAuthScope || (process.env.AUTH_SCOPE_ID ? authScopeId(null) : null);
    pendingMongoKeyOps.clear();
    pendingCredsPayload = null;
    if (!targetScope) {
        console.warn('[AUTH] clearMongoAuthState skipped: no account scope known (refusing unscoped deleteMany)');
        return;
    }
    try {
        const col = await getMongoAuthCollection();
        if (col) await col.deleteMany(scopedClearFilter(targetScope));
    } catch {}
}

async function flushMongoCredsSync() {
    if (!pendingCredsPayload) return;
    const { credsJson, meId, scope } = pendingCredsPayload;
    pendingCredsPayload = null;
    try {
        const col = await getMongoAuthCollection();
        if (!col) return;
        await col.updateOne(
            { _id: scopedCredsDocId(scope) },
            { $set: { kind: 'creds', scope, meId, data: credsJson, updatedAt: new Date() } },
            { upsert: true }
        );
    } catch {}
}

function scheduleMongoCredsSync(credsJson, meId) {
    if (!meId || !getNormalizedMongoUrl()) return;
    const scope = authScopeId(meId);
    lastKnownAuthScope = scope;
    pendingCredsPayload = { credsJson, meId, scope };
    if (pendingCredsSyncTimer) clearTimeout(pendingCredsSyncTimer);
    // Not unref()'d: a debounced creds mirror must not be lost to shutdown.
    // flushAuthMirror() forces it on SIGTERM / terminal disconnect.
    pendingCredsSyncTimer = setTimeout(() => {
        pendingCredsSyncTimer = null;
        flushMongoCredsSync();
    }, 1500);
}

async function flushMongoKeysSync() {
    if (pendingMongoKeyOps.size === 0) return;
    const snapshot = Array.from(pendingMongoKeyOps.entries());
    pendingMongoKeyOps.clear();
    try {
        const col = await getMongoAuthCollection();
        if (!col) return;
        const ops = snapshot.map(([docId, item]) => (
            item.action === 'set'
                ? {
                    updateOne: {
                        filter: { _id: docId },
                        update: { $set: { kind: 'key', scope: item.scope, meId: item.meId, pairing: item.pairing || null, key_type: item.category, key_id: item.id, data: item.data, updatedAt: new Date() } },
                        upsert: true
                    }
                }
                : { deleteOne: { filter: { _id: docId } } }
        ));
        if (ops.length > 0) {
            await col.bulkWrite(ops, { ordered: false });
        }
    } catch {}
}

function scheduleMongoKeysSync(batchData, meId) {
    if (!meId || !getNormalizedMongoUrl()) return;
    const scope = authScopeId(meId);
    lastKnownAuthScope = scope;
    for (const category in batchData) {
        for (const id in batchData[category]) {
            const docId = scopedKeyDocId(scope, category, id);
            const value = batchData[category][id];
            if (value) {
                const normalized = normalizeBinaryFields(value);
                pendingMongoKeyOps.set(docId, {
                    action: 'set',
                    category,
                    id,
                    scope,
                    meId,
                    pairing: currentPairingTag,
                    data: JSON.stringify(normalized.value, BufferJSON.replacer)
                });
            } else {
                pendingMongoKeyOps.set(docId, { action: 'del', scope });
            }
        }
    }
    if (pendingKeysSyncTimer) return;
    pendingKeysSyncTimer = setTimeout(() => {
        pendingKeysSyncTimer = null;
        flushMongoKeysSync();
    }, 2000);
}

/** Force any debounced Mongo mirror writes now (SIGTERM / terminal exit). */
async function flushAuthMirror() {
    if (pendingCredsSyncTimer) { clearTimeout(pendingCredsSyncTimer); pendingCredsSyncTimer = null; }
    if (pendingKeysSyncTimer) { clearTimeout(pendingKeysSyncTimer); pendingKeysSyncTimer = null; }
    await Promise.allSettled([flushMongoCredsSync(), flushMongoKeysSync()]);
}

async function hydrateFromMongoIfNeeded(sqlite, currentCreds, sessionDir) {
    if (forceFreshSession()) {
        console.warn('[AUTH] FORCE_FRESH_SESSION: skipping Mongo hydration (creds-only fresh store)');
        return currentCreds;
    }
    if (mongoHydrated || !sqlite || !currentCreds?.me?.id || !getNormalizedMongoUrl()) {
        return currentCreds;
    }
    mongoHydrated = true;
    try {
        const keyCountRow = sqlite.prepare(`SELECT COUNT(*) AS cnt FROM auth_keys`).get();
        if (keyCountRow && keyCountRow.cnt > 0) {
            return currentCreds;
        }
        const col = await getMongoAuthCollection();
        if (!col) return currentCreds;

        const scope = authScopeId(currentCreds.me.id);
        lastKnownAuthScope = scope;
        // Scoped doc first; legacy unscoped 'creds' doc is a read-only
        // migration fallback (another instance may still own it — never delete it).
        let mongoCredsDoc = await col.findOne({ _id: scopedCredsDocId(scope) });
        if (!mongoCredsDoc) {
            const legacy = await col.findOne({ _id: 'creds' });
            if (legacy && legacy.meId === currentCreds.me.id) mongoCredsDoc = legacy;
        }
        if (!mongoCredsDoc) {
            scheduleMongoCredsSync(JSON.stringify(currentCreds, BufferJSON.replacer), currentCreds.me.id);
            return currentCreds;
        }
        if (mongoCredsDoc.meId && mongoCredsDoc.meId !== currentCreds.me.id) {
            console.warn('[AUTH] Mongo creds belong to a different account; ignoring them (scoped mirror left untouched)');
            scheduleMongoCredsSync(JSON.stringify(currentCreds, BufferJSON.replacer), currentCreds.me.id);
            return currentCreds;
        }

        // Different pairing (re-paired same number): Mongo creds/keys belong to
        // the dead identity. Adopting them resurrects stale Signal sessions.
        if (mongoCredsDoc.data) {
            try {
                const parsed = JSON.parse(mongoCredsDoc.data, BufferJSON.reviver);
                if (!credsFingerprint(parsed) || !samePairing(parsed, currentCreds)) {
                    console.warn('[AUTH] Mongo creds are from a previous pairing of this number; clearing stale scoped mirror and re-syncing current pairing');
                    await clearMongoAuthState(scope);
                    scheduleMongoCredsSync(JSON.stringify(currentCreds, BufferJSON.replacer), currentCreds.me.id);
                    return currentCreds;
                }
            } catch {}
        }

        let activeCreds = currentCreds;
        if (mongoCredsDoc.data) {
            try {
                const parsedMongoCreds = JSON.parse(mongoCredsDoc.data, BufferJSON.reviver);
                const normalized = normalizeCredsForUse(parsedMongoCreds);
                if (normalized.valid && (normalized.creds.nextPreKeyId || 0) >= (currentCreds.nextPreKeyId || 0)) {
                    activeCreds = normalized.creds;
                    const credsJson = JSON.stringify(activeCreds, BufferJSON.replacer);
                    sqlite.prepare(`INSERT OR REPLACE INTO auth_creds (id, data) VALUES (1, ?)`).run(credsJson);
                    try {
                        atomicWriteFileSync(path.join(sessionDir, 'creds.json'), credsJson);
                    } catch {}
                }
            } catch {}
        }

        // ONLY keys tagged with THIS pairing. Untagged/legacy keys may belong
        // to a dead pairing of the same number; hydrating them is exactly the
        // stale-Signal-session resurrection. Creds-only start is proven safe
        // (sessions re-assert on demand), so skipping is the safe default.
        const tag = pairingTag(currentCreds);
        const allKeyDocs = await col.find({ kind: 'key', scope }).toArray();
        const keyDocs = tag ? allKeyDocs.filter((r) => r.pairing === tag) : [];
        if (allKeyDocs.length > keyDocs.length) {
            console.warn(`[AUTH] Skipped ${allKeyDocs.length - keyDocs.length} Mongo Signal keys not tagged for this pairing (stale/legacy)`);
        }
        if (keyDocs.length > 0) {
            const insertKey = sqlite.prepare(`INSERT OR REPLACE INTO auth_keys (key_type, key_id, data) VALUES (?, ?, ?)`);
            const tx = sqlite.transaction((rows) => {
                for (const r of rows) {
                    if (r.key_type && r.key_id && r.data) {
                        insertKey.run(r.key_type, r.key_id, r.data);
                    }
                }
            });
            tx(keyDocs);
            console.log(`[AUTH] Hydrated ${keyDocs.length} Signal keys from MongoDB for ${currentCreds.me.id}`);
        }
        return activeCreds;
    } catch (err) {
        console.warn('[AUTH] MongoDB key hydration skipped:', err.message);
        return currentCreds;
    }
}

function clearAuthTables(sqlite, reason = '') {
    sqlite.prepare(`DELETE FROM auth_keys`).run();
    sqlite.prepare(`DELETE FROM auth_creds WHERE id = 1`).run();
    clearMongoAuthState();
    const suffix = reason ? ` (${reason})` : '';
    console.warn(`[AUTH] Cleared SQLite auth state${suffix}`);
}

function resetSQLiteAuthState(reason = 'manual-reset') {
    const sqlite = getDb();
    if (sqlite) {
        clearAuthTables(sqlite, reason);
    }
}

function getDb() {
    if (db) return db;

    try {
        Database = require('better-sqlite3');
        const dir = path.dirname(SQLITE_URL);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

        db = new Database(SQLITE_URL);
        db.pragma('journal_mode = WAL');
        db.pragma('synchronous = NORMAL');
        db.pragma('busy_timeout = 5000');

        // Create auth tables
        db.prepare(`
            CREATE TABLE IF NOT EXISTS auth_creds (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                data TEXT NOT NULL
            )
        `).run();

        db.prepare(`
            CREATE TABLE IF NOT EXISTS auth_keys (
                key_type TEXT NOT NULL,
                key_id TEXT NOT NULL,
                data TEXT NOT NULL,
                PRIMARY KEY (key_type, key_id)
            )
        `).run();

        console.log('[AUTH] SQLite auth state initialized');
        return db;
    } catch (e) {
        console.warn('[AUTH] SQLite native bindings unavailable:', e.message);
        return null;
    }
}

/**
 * Read & normalize creds from session/creds.json WITHOUT writing to SQLite
 */
function readCredsFromFile() {
    const credsPath = path.join(__dirname, '..', 'session', 'creds.json');
    if (!fs.existsSync(credsPath)) {
        return null;
    }
    try {
        const fileContent = fs.readFileSync(credsPath, 'utf8');
        let creds;
        try {
            creds = JSON.parse(fileContent, BufferJSON.reviver);
        } catch {
            creds = JSON.parse(fileContent);
        }
        const normalized = normalizeCredsForUse(creds);
        if (!normalized.valid) {
            return null;
        }
        return { creds: normalized.creds, changed: normalized.changed };
    } catch {
        return null;
    }
}

/**
 * Import creds from session/creds.json file into SQLite
 */
function importCredsFromFile(forceClearKeys = false) {
    const parsed = readCredsFromFile();
    if (!parsed) return null;

    try {
        const sqlite = getDb();
        if (sqlite) {
            if (forceClearKeys) {
                sqlite.prepare(`DELETE FROM auth_keys`).run();
                console.log('[AUTH] Cleared existing auth_keys for new session identity');
            }

            const credsJson = JSON.stringify(parsed.creds, BufferJSON.replacer);
            sqlite.prepare(`INSERT OR REPLACE INTO auth_creds (id, data) VALUES (1, ?)`).run(credsJson);

            if (parsed.changed) {
                console.log('[AUTH] Imported and normalized creds from session file to SQLite');
            } else {
                console.log('[AUTH] Imported creds from session file to SQLite');
            }
        }
        return parsed.creds;
    } catch (e) {
        console.error('[AUTH] Error importing creds from file:', e.message);
        return null;
    }
}

/**
 * Fallback multi-file auth state for buildpacks or container environments without SQLite native addons
 */
async function fallbackMultiFileAuth(sessionDir) {
    const { useMultiFileAuthState } = require('./baileys/loader');
    if (!fs.existsSync(sessionDir)) fs.mkdirSync(sessionDir, { recursive: true });

    // Pre-normalize creds.json if present
    const credsPath = path.join(sessionDir, 'creds.json');
    if (fs.existsSync(credsPath)) {
        try {
            const rawContent = fs.readFileSync(credsPath, 'utf8');
            let parsed;
            try {
                parsed = JSON.parse(rawContent, BufferJSON.reviver);
            } catch {
                parsed = JSON.parse(rawContent);
            }
            const normalized = normalizeCredsForUse(parsed);
            if (normalized.valid && (normalized.changed || normalized.creds.registered !== true)) {
                if (normalized.creds.me && normalized.creds.me.id) {
                    normalized.creds.registered = true;
                }
                atomicWriteFileSync(credsPath, JSON.stringify(normalized.creds, BufferJSON.replacer));
                console.log('[AUTH] Normalized & verified creds.json for multi-file storage');
            }
        } catch (e) {
            console.error('[AUTH] Multi-file creds pre-normalization error:', e.message);
        }
    }

    const authState = await useMultiFileAuthState(sessionDir);
    if (authState.state && authState.state.creds) {
        const normalized = normalizeCredsForUse(authState.state.creds);
        if (normalized.valid) {
            authState.state.creds = normalized.creds;
        }
        if (authState.state.creds.me && authState.state.creds.me.id && authState.state.creds.registered !== true) {
            authState.state.creds.registered = true;
        }
    }

    const originalSaveCreds = authState.saveCreds;
    authState.saveCreds = async () => {
        if (authState.state.creds && authState.state.creds.me && authState.state.creds.me.id) {
            authState.state.creds.registered = true;
        }
        return await originalSaveCreds();
    };

    return authState;
}

/**
 * SQLite-based auth state (production-ready replacement for useMultiFileAuthState)
 */
async function useSQLiteAuthState() {
    let sqlite;
    const sessionDir = path.join(__dirname, '..', 'session');

    try {
        sqlite = getDb();
        if (!sqlite) throw new Error('SQLite database instance is null');
    } catch (err) {
        console.warn(`[AUTH] SQLite native bindings unavailable (${err.message}). Falling back to standard multi-file session storage...`);
        return await fallbackMultiFileAuth(sessionDir);
    }

    try {
        const shouldForceReset = String(process.env.FORCE_SESSION_RESET || '').toLowerCase() === 'true';
        const fresh = forceFreshSession();
        let bootSource = 'sqlite';

        if (shouldForceReset && !forceResetApplied) {
            clearAuthTables(sqlite, 'FORCE_SESSION_RESET=true');
            forceResetApplied = true;
        }

        // Try to load creds from SQLite first
        let creds = null;
        let credsRow = null;
        try {
            credsRow = sqlite.prepare(`SELECT data FROM auth_creds WHERE id = 1`).get();
        } catch {}

        if (credsRow) {
            try {
                creds = JSON.parse(credsRow.data, BufferJSON.reviver);

                const normalized = normalizeCredsForUse(creds);
                if (!normalized.valid) {
                    console.error(`[AUTH] SQLite creds are invalid: ${normalized.issues.join('; ')}`);
                    clearAuthTables(sqlite, 'invalid-credentials');
                    creds = null;
                } else {
                    creds = normalized.creds;
                    if (normalized.changed) {
                        const repairedCredsJson = JSON.stringify(creds, BufferJSON.replacer);
                        sqlite.prepare(`INSERT OR REPLACE INTO auth_creds (id, data) VALUES (1, ?)`).run(repairedCredsJson);
                        console.warn('[AUTH] Normalized credential buffers from SQLite');
                    }
                }
            } catch (e) {
                console.error('[AUTH] Error parsing SQLite creds:', e.message);
                clearAuthTables(sqlite, 'corrupted-credentials');
                creds = null;
            }
        }

        // If no valid creds in SQLite, import from session/creds.json
        if (!creds) {
            bootSource = 'session-file';
            creds = importCredsFromFile(true);
        } else {
            // Pure read to check if session/creds.json switched to a different account identity (never overwrite active SQLite creds)
            const fileParsed = readCredsFromFile();
            const fileCreds = fileParsed?.creds;
            if (fileCreds?.me?.id && creds?.me?.id && (fileCreds.me.id !== creds.me.id || !samePairing(fileCreds, creds))) {
                console.log(`[AUTH] Session mismatch detected (account or pairing identity changed). Re-importing session file and clearing stale keys...`);
                const oldScope = authScopeId(creds.me.id);
                bootSource = 'session-file(pairing-changed)';
                creds = importCredsFromFile(true);
                clearMongoAuthState(oldScope);
            }
        }

        if (fresh && creds) {
            // Creds-only fresh store: drop every persisted Signal key locally;
            // hydration is skipped in hydrateFromMongoIfNeeded. Mirror writes
            // from here on are pairing-tagged, so the mirror self-heals.
            sqlite.prepare(`DELETE FROM auth_keys`).run();
            bootSource += '+force-fresh(keys-cleared)';
        }
        // Hydrate Signal keys & updated pre-key counters from MongoDB on ephemeral container boot
        if (creds) {
            creds = await hydrateFromMongoIfNeeded(sqlite, creds, sessionDir);
        }
        if (creds) {
            currentPairingTag = pairingTag(creds);
            let keyCount = 0;
            try { keyCount = sqlite.prepare(`SELECT COUNT(*) AS cnt FROM auth_keys`).get()?.cnt || 0; } catch {}
            console.log(`[AUTH] boot store source=${bootSource} signalKeys=${keyCount} pairingTag=${currentPairingTag || 'none'} forceFresh=${fresh} mongo=${Boolean(getNormalizedMongoUrl())}`);
        }

        // If still no creds, initialize fresh
        if (!creds) {
            console.log('[AUTH] Initializing fresh credentials');
            creds = initAuthCreds();
            const credsJson = JSON.stringify(creds, BufferJSON.replacer);
            sqlite.prepare(`INSERT OR REPLACE INTO auth_creds (id, data) VALUES (1, ?)`).run(credsJson);
        }

        // Ensure registered flag is preserved if user exists
        if (creds.me && creds.me.id && creds.registered !== true) {
            creds.registered = true;
            const credsJson = JSON.stringify(creds, BufferJSON.replacer);
            sqlite.prepare(`INSERT OR REPLACE INTO auth_creds (id, data) VALUES (1, ?)`).run(credsJson);
        }

        const saveCreds = async () => {
            try {
                const normalized = normalizeCredsForUse(creds);
                creds = normalized.creds;

                const credsJson = JSON.stringify(creds, BufferJSON.replacer);
                sqlite.prepare(`INSERT OR REPLACE INTO auth_creds (id, data) VALUES (1, ?)`).run(credsJson);

                // Also backup to file (atomic: tmp+fsync+rename)
                atomicWriteFileSync(path.join(sessionDir, 'creds.json'), credsJson);
                scheduleMongoCredsSync(credsJson, creds?.me?.id);
            } catch (err) {
                console.error('[AUTH] Failed to save creds:', err.message);
            }
        };

        return {
            state: {
                creds,
                keys: {
                    get: async (type, ids) => {
                        const data = {};
                        for (const id of ids) {
                            try {
                                const row = sqlite.prepare(`SELECT data FROM auth_keys WHERE key_type = ? AND key_id = ?`).get(type, id);
                                if (!row) continue;

                                let value = JSON.parse(row.data, BufferJSON.reviver);
                                const normalized = normalizeBinaryFields(value);
                                value = normalized.value;

                                if (type === 'app-state-sync-key' && value) {
                                    value = (proto.Message.AppStateSyncKeyData.create || proto.Message.AppStateSyncKeyData.fromObject)(value);
                                }
                                data[id] = value;
                            } catch (e) {
                                console.error(`[AUTH] Error parsing key ${type}:${id}:`, e.message);
                            }
                        }
                        return data;
                    },
                    set: (() => {
                        let insertStmt;
                        let deleteStmt;
                        let executeBatch;
                        return async (data) => {
                            try {
                                if (!executeBatch) {
                                    insertStmt = sqlite.prepare(`INSERT OR REPLACE INTO auth_keys (key_type, key_id, data) VALUES (?, ?, ?)`);
                                    deleteStmt = sqlite.prepare(`DELETE FROM auth_keys WHERE key_type = ? AND key_id = ?`);
                                    executeBatch = sqlite.transaction((batchData) => {
                                        for (const category in batchData) {
                                            for (const id in batchData[category]) {
                                                const value = batchData[category][id];
                                                if (value) {
                                                    const normalized = normalizeBinaryFields(value);
                                                    insertStmt.run(category, id, JSON.stringify(normalized.value, BufferJSON.replacer));
                                                } else {
                                                    deleteStmt.run(category, id);
                                                }
                                            }
                                        }
                                    });
                                }
                                executeBatch(data);
                                scheduleMongoKeysSync(data, creds?.me?.id);
                            } catch (err) {
                                console.error('[AUTH] Keys set error:', err.message);
                            }
                        };
                    })(),
                    // Generic over ALL key types incl. lid-mapping, device-list,
                    // tctoken, message-secret (required on Baileys 7.x).
                    clear: async () => {
                        sqlite.prepare(`DELETE FROM auth_keys`).run();
                    },
                    listIds: async (type) => {
                        const rows = type
                            ? sqlite.prepare(`SELECT key_id FROM auth_keys WHERE key_type = ?`).all(type)
                            : sqlite.prepare(`SELECT key_type, key_id FROM auth_keys`).all();
                        return type ? rows.map(r => r.key_id) : rows.map(r => `${r.key_type}:${r.key_id}`);
                    }
                }
            },
            saveCreds
        };
    } catch (err) {
        console.warn(`[AUTH] SQLite operation error (${err.message}). Falling back to multi-file session...`);
        return await fallbackMultiFileAuth(sessionDir);
    }
}

/**
 * Clear auth from EVERY store: SQLite tables, session/ directory, and the
 * scoped Mongo mirror. This is the 401/500 path — the old code deleted only
 * session/, so SQLite/Mongo reloaded the same dead creds in a loop.
 */
async function clearAllAuthStores(reason = 'manual-reset') {
    const sqlite = getDb();
    if (sqlite) {
        sqlite.prepare(`DELETE FROM auth_keys`).run();
        sqlite.prepare(`DELETE FROM auth_creds WHERE id = 1`).run();
    }
    try {
        fs.rmSync(path.join(__dirname, '..', 'session'), { recursive: true, force: true });
    } catch {}
    await clearMongoAuthState();
    console.warn(`[AUTH] Cleared ALL auth stores (${reason})`);
}

/** Clear LOCAL auth only (SQLite + session/ dir). Never the shared Mongo
 * mirror: another instance may legitimately hold this session, and wiping
 * the mirror is what turned a 440 conflict into a permanent logout. */
async function clearLocalAuthStores(reason = 'terminal') {
    const sqlite = getDb();
    if (sqlite) {
        sqlite.prepare(`DELETE FROM auth_keys`).run();
        sqlite.prepare(`DELETE FROM auth_creds WHERE id = 1`).run();
    }
    try { fs.rmSync(path.join(__dirname, '..', 'session'), { recursive: true, force: true }); } catch {}
    console.warn(`[AUTH] Cleared LOCAL auth stores only (${reason}); shared mirror untouched`);
}

module.exports = { credsFingerprint, samePairing, pairingTag, forceFreshSession, useSQLiteAuthState, resetSQLiteAuthState, clearAllAuthStores, clearLocalAuthStores, clearMongoAuthState, flushAuthMirror };
