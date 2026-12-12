'use strict';
/**
 * LID-aware identity.
 *
 * WhatsApp now addresses the same person as a phone JID
 * (2547…@s.whatsapp.net) in one context and an opaque LID (123…@lid) in
 * another. Identity comparisons keyed on the raw JID silently fail (owner /
 * admin / ban / mention checks). Resolution is one-way (PN -> LID via
 * network; LID -> PN only from pairs already seen), so we harvest every
 * PN<->LID pair inbound traffic reveals and persist the alias table:
 *   - MessageKey.remoteJid / remoteJidAlt (DMs)
 *   - MessageKey.participant / participantAlt (groups/broadcast/status)
 *   - group metadata participants (id + lid / phoneNumber pairs, owner/ownerPn)
 *   - 'lid-mapping.update' events ({lid, pn})
 *   - contacts.update (id + lid / phoneNumber)
 * Every identity check should go through sameUser() / canonicalId().
 * Canonical key = LID where known (PNs are the less reliable form going
 * forward); phone number becomes a display attribute, not a primary key.
 */
const fs = require('fs');
const path = require('path');
const { atomicWriteFileSync } = require('./atomic');

function normalizeJid(jid) {
    if (!jid || typeof jid !== 'string') return null;
    const [userPart, server] = jid.split('@');
    if (!server) return null;
    const user = userPart.split(':')[0].split('.')[0];
    if (!user) return null;
    return `${user}@${server}`;
}

const isPnJid = (jid) => typeof jid === 'string' && jid.endsWith('@s.whatsapp.net');
const isLidJid = (jid) => typeof jid === 'string' && jid.endsWith('@lid');

class LidAliasStore {
    /**
     * @param {object} [opts] { filePath } — defaults to data/lid-aliases.json
     *   (LID_ALIAS_FILE env override). Pass filePath:null for in-memory only.
     */
    constructor(opts = {}) {
        this.filePath = opts.filePath === null
            ? null
            : (opts.filePath || process.env.LID_ALIAS_FILE || path.join(__dirname, '..', '..', 'data', 'lid-aliases.json'));
        this.pnToLid = new Map();
        this.lidToPn = new Map();
        this._saveTimer = null;
        this._load();
    }

    _load() {
        if (!this.filePath) return;
        try {
            const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
            for (const [pn, lid] of Object.entries(raw.pnToLid || {})) {
                this.pnToLid.set(pn, lid);
                this.lidToPn.set(lid, pn);
            }
        } catch { /* first boot / corrupt file: start empty, relearn from traffic */ }
    }

    _scheduleSave() {
        if (!this.filePath || this._saveTimer) return;
        // Debounced but NOT unref()'d: a pending alias save must not be lost
        // to a clean shutdown racing the timer. flush() forces it.
        this._saveTimer = setTimeout(() => { this._saveTimer = null; this.flush(); }, 2000);
    }

    flush() {
        if (this._saveTimer) { clearTimeout(this._saveTimer); this._saveTimer = null; }
        if (!this.filePath) return;
        try {
            atomicWriteFileSync(this.filePath, JSON.stringify({ pnToLid: Object.fromEntries(this.pnToLid) }));
        } catch { /* alias table is a cache; never crash the bot over it */ }
    }

    /** Learn a pair from any two JIDs; no-op unless one is PN and other is LID. Returns true if new. */
    learn(a, b) {
        const ja = normalizeJid(a);
        const jb = normalizeJid(b);
        if (!ja || !jb || ja === jb) return false;
        let pn = null, lid = null;
        if (isPnJid(ja) && isLidJid(jb)) { pn = ja; lid = jb; }
        else if (isLidJid(ja) && isPnJid(jb)) { pn = jb; lid = ja; }
        else return false;
        if (this.pnToLid.get(pn) === lid) return false;
        this.pnToLid.set(pn, lid);
        this.lidToPn.set(lid, pn);
        this._scheduleSave();
        return true;
    }

    learnFromMessageKey(key) {
        if (!key) return;
        this.learn(key.remoteJid, key.remoteJidAlt);
        this.learn(key.participant, key.participantAlt);
        // Status/broadcast keys sometimes carry participantPn alongside a LID participant.
        this.learn(key.participant, key.participantPn);
    }

    learnFromGroupMetadata(metadata) {
        if (!metadata) return;
        this.learn(metadata.owner, metadata.ownerPn);
        for (const p of metadata.participants || []) {
            this.learn(p.id, p.lid);
            this.learn(p.id, p.phoneNumber);
            this.learn(p.lid, p.phoneNumber);
        }
    }

    learnFromContact(contact) {
        if (!contact) return;
        this.learn(contact.id, contact.lid);
        this.learn(contact.id, contact.phoneNumber);
        this.learn(contact.lid, contact.phoneNumber);
    }

    learnFromLidMappingUpdate(update) {
        if (!update) return;
        this.learn(update.lid, update.pn);
    }

    /** Canonical identity key: LID where known, else the normalized JID. */
    canonicalId(jid) {
        const j = normalizeJid(jid);
        if (!j) return null;
        if (isLidJid(j)) return j;
        if (isPnJid(j)) return this.pnToLid.get(j) || j;
        return j;
    }

    lidForPn(jid) { const j = normalizeJid(jid); return j ? (this.pnToLid.get(j) || null) : null; }
    pnForLid(jid) { const j = normalizeJid(jid); return j ? (this.lidToPn.get(j) || null) : null; }

    get size() { return this.pnToLid.size; }
}

/**
 * The one identity comparison. True if a and b are the same user in any
 * addressing form (PN, LID, device-suffixed), using the alias table.
 * Accepts bare phone numbers ("2547…") as PN shorthand.
 */
function sameUser(a, b, store) {
    const norm = (x) => {
        if (!x) return null;
        const s = String(x).trim();
        if (/^\d{7,15}$/.test(s)) return `${s}@s.whatsapp.net`;
        return normalizeJid(s);
    };
    const ja = norm(a);
    const jb = norm(b);
    if (!ja || !jb) return false;
    if (ja === jb) return true;
    if (!store) return false;
    return store.canonicalId(ja) === store.canonicalId(jb);
}

// Process-wide default store, fed by index.js event hooks.
let defaultStore = null;
function getDefaultAliasStore() {
    if (!defaultStore) defaultStore = new LidAliasStore();
    return defaultStore;
}

module.exports = { LidAliasStore, sameUser, normalizeJid, isPnJid, isLidJid, getDefaultAliasStore };
