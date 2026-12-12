const settings = require('../settings');
const { isSudo } = require('./index');
// Both identity layers are used here: lib/baileys/identity is the canonical
// persisted PN<->LID alias store (sameUser/getDefaultAliasStore), while
// lib/identity holds the command-layer helpers (isOwnerJid/senderAltIds)
// that have no equivalent in the library layer.
const { sameUser, getDefaultAliasStore } = require('./baileys/identity');
const { isOwnerJid, senderAltIds } = require('./identity');

function cleanJid(jid) {
    if (!jid) return '';
    return String(jid).split(':')[0].split('@')[0].replace(/[^0-9]/g, '');
}

function getAllOwnerNumbers() {
    const rawEnv = process.env.OWNER_NUMBER || process.env.OWNER_NUMBERS || process.env.NUM_OWNER || process.env.OWNER || process.env.SUDO_USERS || '';
    const envList = rawEnv ? rawEnv.split(',').map(s => cleanJid(s.trim())).filter(Boolean) : [];
    const settingsList = Array.isArray(settings.ownerNumber)
        ? settings.ownerNumber.map(cleanJid)
        : [cleanJid(settings.ownerNumber)];
    return Array.from(new Set([...envList, ...settingsList])).filter(Boolean);
}

/**
 * Check if user is owner or sudo
 */
async function isOwnerOrSudo(senderId, sock = null, chatId = null) {
    if (!senderId) return false;
    const senderIdClean = cleanJid(senderId);
    if (!senderIdClean) return false;

    // 1. Bot's own identity from active socket
    if (sock && sock.user) {
        if (cleanJid(sock.user.id) === senderIdClean || (sock.user.lid && cleanJid(sock.user.lid) === senderIdClean)) {
            return true;
        }
    }

    // 2. All configured owners from ENV and settings
    const owners = getAllOwnerNumbers();
    if (owners.includes(senderIdClean)) {
        return true;
    }

    // 3. Sudo users from store / database
    try {
        const isSudoUser = await isSudo(senderId);
        if (isSudoUser) return true;
    } catch {}

    // 4. Group participant LID mapping
    if (sock && chatId && chatId.endsWith('@g.us') && senderId.includes('@lid')) {
        try {
            let metadata = global._groupMetadataCache?.get(chatId);
            if (!metadata || (Date.now() - metadata._fetchedAt > 60000)) {
                if (!global._groupMetadataCache) global._groupMetadataCache = new Map();
                const fresh = await sock.groupMetadata(chatId);
                if (fresh) {
                    fresh._fetchedAt = Date.now();
                    // Cap: full participant lists per group are heavy.
                    if (global._groupMetadataCache.size >= 200) {
                        global._groupMetadataCache.delete(global._groupMetadataCache.keys().next().value);
                    }
                    global._groupMetadataCache.set(chatId, fresh);
                    metadata = fresh;
                }
            }
            try { getDefaultAliasStore().learnFromGroupMetadata(metadata); } catch {}
            const participants = metadata?.participants || [];
            const participant = participants.find(p => p.lid === senderId || p.id === senderId);

            if (participant) {
                const pRealIdClean = cleanJid(participant.id);
                if (owners.includes(pRealIdClean) || await isSudo(participant.id)) {
                    return true;
                }
            }
        } catch (e) {}
    }

    return false;
}

/**
 * Check if user is ONLY owner (phone-number comparison only).
 * Prefer isOwnerOnlyLidAware: an owner sending from a LID-addressed group
 * has a LID senderId whose numeric part is not their phone number.
 */
function isOwnerOnly(senderId, sock = null) {
    if (!senderId) return false;
    const owners = getAllOwnerNumbers();
    const aliases = getDefaultAliasStore();
    // LID-aware: an owner arriving under @lid matches their configured number
    // via the harvested PN<->LID alias table (previously phone-only, so
    // strictOwnerOnly commands like .sudo rejected the owner in LID groups).
    if (owners.some(o => sameUser(senderId, o, aliases))) return true;
    if (sock && sock.user) {
        return sameUser(senderId, sock.user.id, aliases) || sameUser(senderId, sock.user.lid, aliases);
    }
    return false;
}

/**
 * LID-aware strict-owner check (no sudo): matches the configured owner
 * numbers against the sender's phone JID, LID JID, alternate-address
 * fields, the socket's own identity, and the group participant pairing
 * record when in a group.
 */
async function isOwnerOnlyLidAware(senderId, sock = null, chatId = null, message = null) {
    if (!senderId) return false;
    const owners = getAllOwnerNumbers();
    const altIds = message ? senderAltIds(message) : [];
    if (isOwnerJid(senderId, owners, { sock, altIds })) return true;

    if (sock && chatId && chatId.endsWith('@g.us')) {
        try {
            let metadata = global._groupMetadataCache?.get(chatId);
            if (!metadata || (Date.now() - metadata._fetchedAt > 60000)) {
                if (!global._groupMetadataCache) global._groupMetadataCache = new Map();
                const fresh = await sock.groupMetadata(chatId);
                if (fresh) {
                    fresh._fetchedAt = Date.now();
                    // Cap: full participant lists per group are heavy.
                    if (global._groupMetadataCache.size >= 200) {
                        global._groupMetadataCache.delete(global._groupMetadataCache.keys().next().value);
                    }
                    global._groupMetadataCache.set(chatId, fresh);
                    metadata = fresh;
                }
            }
            return isOwnerJid(senderId, owners, {
                sock,
                altIds,
                participants: metadata?.participants || []
            });
        } catch (e) {}
    }
    return false;
}

/**
 * Helper for commands to show clean names/numbers
 */
async function getCleanName(jid, sock) {
    if (!jid) return 'Unknown';
    const cleanNumber = cleanJid(jid);
    return cleanNumber || 'Unknown';
}

module.exports = isOwnerOrSudo;
module.exports.isOwnerOnly = isOwnerOnly;
module.exports.isOwnerOnlyLidAware = isOwnerOnlyLidAware;
module.exports.cleanJid = cleanJid;
module.exports.getCleanName = getCleanName;
module.exports.getAllOwnerNumbers = getAllOwnerNumbers;
