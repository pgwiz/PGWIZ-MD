'use strict';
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

module.exports = { atomicWriteFileSync, authScopeId, scopedCredsDocId, scopedKeyDocId, scopedClearFilter };
