'use strict';
/**
 * Session registry: the durable list of sessions this deployment owns.
 * Config only — never credentials (normalizeSessionConfig drops unknown
 * fields). Written atomically; restored on startup so registered sessions
 * come back after a redeploy without re-adding them by hand.
 */
const fs = require('fs');
const path = require('path');
const { atomicWriteFileSync } = require('../baileys/atomic');
const { normalizeSessionConfig } = require('./config');

class SessionRegistry {
    constructor({ file, defaults = {} }) {
        this.file = file;
        this.defaults = defaults;
        this.sessions = new Map();
    }
    load() {
        this.sessions.clear();
        if (this.file && fs.existsSync(this.file)) {
            const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
            const list = Array.isArray(parsed) ? parsed : (parsed.sessions || []);
            for (const raw of list) {
                const cfg = normalizeSessionConfig(raw, this.defaults);
                this.sessions.set(cfg.id, cfg);
            }
        }
        return this.list();
    }
    persist() {
        if (!this.file) return;
        fs.mkdirSync(path.dirname(this.file), { recursive: true });
        atomicWriteFileSync(this.file, JSON.stringify(
            { version: 1, sessions: this.list() }, null, 2));
    }
    list() { return [...this.sessions.values()].map(c => ({ ...c })); }
    get(id) { const c = this.sessions.get(id); return c ? { ...c } : null; }
    has(id) { return this.sessions.has(id); }
    get size() { return this.sessions.size; }
    upsert(raw) {
        const cfg = normalizeSessionConfig(raw, this.defaults);
        this.sessions.set(cfg.id, cfg);
        this.persist();
        return { ...cfg };
    }
    remove(id) {
        const existed = this.sessions.delete(id);
        if (existed) this.persist();
        return existed;
    }
}

module.exports = { SessionRegistry };
