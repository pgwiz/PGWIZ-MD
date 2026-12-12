const fs = require('fs');
const store = require('./lightweight_store');
const { normalizeJid } = require('./identity');

const MONGO_URL = process.env.MONGO_URL;
const POSTGRES_URL = process.env.POSTGRES_URL;
const MYSQL_URL = process.env.MYSQL_URL;
const SQLITE_URL = process.env.DB_URL;
const HAS_DB = !!(MONGO_URL || POSTGRES_URL || MYSQL_URL || SQLITE_URL);
const bannedFilePath = './data/banned.json';

/**
 * LID-aware ban check: the ban list may hold the phone JID, the LID JID, or
 * both (ban stores every known form). The sender is checked under their
 * primary JID plus any alternate-address forms from the message key, all
 * normalised (device suffix stripped) before comparison.
 */
async function isBanned(userId, altIds = []) {
    try {
        const candidates = [userId, ...altIds].map(normalizeJid).filter(Boolean);
        if (candidates.length === 0) return false;

        let bannedUsers;
        if (HAS_DB) {
            bannedUsers = (await store.getSetting('global', 'banned')) || [];
        } else {
            if (!fs.existsSync(bannedFilePath)) {
                return false;
            }
            bannedUsers = JSON.parse(fs.readFileSync(bannedFilePath, 'utf8'));
        }
        const normalized = new Set((bannedUsers || []).map(normalizeJid));
        return candidates.some((id) => normalized.has(id));
    } catch (error) {
        console.error('Error checking banned status:', error);
        return false;
    }
}

module.exports = { isBanned };
