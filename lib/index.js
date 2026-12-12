const fs = require('fs');
const path = require('path');
const store = require('./lightweight_store');

const MONGO_URL = process.env.MONGO_URL;
const POSTGRES_URL = process.env.POSTGRES_URL;
const MYSQL_URL = process.env.MYSQL_URL;
const SQLITE_URL = process.env.DB_URL;
const HAS_DB = !!(MONGO_URL || POSTGRES_URL || MYSQL_URL || SQLITE_URL);

const dataPath = path.join(__dirname, '../data/userGroupData.json');

// Cache: isSudo() loads this on every message (twice, via isOwnerOrSudo).
// File mode re-reads only when mtime changes; DB mode relies on the
// store's 60s settings cache. saveUserGroupData refreshes the cache.
let _ugdCache = null;
let _ugdMtimeMs = 0;

async function loadUserGroupData() {
    try {
        if (HAS_DB) {
            const data = await store.getSetting('global', 'userGroupData');

            // If no data exists, check environment variables for initial sudo users
            if (!data) {
                const defaultData = {
                    antibadword: {},
                    antilink: {},
                    welcome: {},
                    goodbye: {},
                    chatbot: {},
                    warnings: {},
                    sudo: [],
                    antitag: {}
                };

                // Initialize sudo users from environment variable
                const envSudoUsers = process.env.SUDO_USERS;
                if (envSudoUsers && envSudoUsers.trim()) {
                    const sudoNumbers = envSudoUsers.split(',')
                        .map(num => num.trim())
                        .filter(num => num.length > 0)
                        .map(num => num.includes('@') ? num : `${num}@s.whatsapp.net`);

                    if (sudoNumbers.length > 0) {
                        defaultData.sudo = sudoNumbers;
                        await store.saveSetting('global', 'userGroupData', defaultData);
                        console.log('[SUDO] Initialized from environment variables:', sudoNumbers);
                        return defaultData;
                    }
                }

                return defaultData;
            }

            return data;
        } else {
            if (!fs.existsSync(dataPath)) {
                const defaultData = {
                    antibadword: {},
                    antilink: {},
                    welcome: {},
                    goodbye: {},
                    chatbot: {},
                    warnings: {},
                    sudo: [],
                    antitag: {}
                };

                // Initialize sudo users from environment variable
                const envSudoUsers = process.env.SUDO_USERS;
                if (envSudoUsers && envSudoUsers.trim()) {
                    const sudoNumbers = envSudoUsers.split(',')
                        .map(num => num.trim())
                        .filter(num => num.length > 0)
                        .map(num => num.includes('@') ? num : `${num}@s.whatsapp.net`);

                    if (sudoNumbers.length > 0) {
                        defaultData.sudo = sudoNumbers;
                        console.log('[SUDO] Initialized from environment variables:', sudoNumbers);
                    }
                }

                fs.writeFileSync(dataPath, JSON.stringify(defaultData, null, 2));
                return defaultData;
            }
            const stat = fs.statSync(dataPath);
            if (_ugdCache && stat.mtimeMs === _ugdMtimeMs) return _ugdCache;
            const data = JSON.parse(fs.readFileSync(dataPath, 'utf8'));
            _ugdCache = data;
            _ugdMtimeMs = stat.mtimeMs;
            return data;
        }
    } catch (error) {
        console.error('Error loading user group data:', error);
        return {
            antibadword: {},
            antilink: {},
            welcome: {},
            goodbye: {},
            chatbot: {},
            warnings: {},
            sudo: [],
            antitag: {}
        };
    }
}

async function saveUserGroupData(data) {
    _ugdCache = data;
    try {
        if (HAS_DB) {
            await store.saveSetting('global', 'userGroupData', data);
        } else {
            const dir = path.dirname(dataPath);
            if (!fs.existsSync(dir)) {
                fs.mkdirSync(dir, { recursive: true });
            }
            fs.writeFileSync(dataPath, JSON.stringify(data, null, 2));
            try { _ugdMtimeMs = fs.statSync(dataPath).mtimeMs; } catch {}
        }

        // Sync sudo users to .env file
        if (data.sudo && Array.isArray(data.sudo)) {
            const sudoNumbers = data.sudo
                .map(jid => jid.replace('@s.whatsapp.net', '').replace('@c.us', ''))
                .join(',');
            updateEnvFile('SUDO_USERS', sudoNumbers);
        }

        return true;
    } catch (error) {
        console.error('Error saving user group data:', error);
        return false;
    }
}

// Helper function to update .env file (improved version)
function updateEnvFile(key, value) {
    try {
        const envPath = path.join(__dirname, '../.env');
        if (!fs.existsSync(envPath)) return;

        let content = fs.readFileSync(envPath, 'utf8');
        const lines = content.split('\n');
        let found = false;

        // Update existing key or add if not found
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i].trim();
            // Skip comments and empty lines
            if (line.startsWith('#') || !line) continue;

            // Check if this line contains our key
            if (line.startsWith(`${key}=`)) {
                // Preserve quotes if value contains special characters
                const quotedValue = (value.includes(' ') || value.includes(',') || value.includes('#'))
                    ? `"${value}"`
                    : value;
                lines[i] = `${key}=${quotedValue}`;
                found = true;
                break;
            }
        }

        // If key not found, add it before the last line
        if (!found) {
            const quotedValue = (value.includes(' ') || value.includes(',') || value.includes('#'))
                ? `"${value}"`
                : value;
            lines.push(`${key}=${quotedValue}`);
        }

        fs.writeFileSync(envPath, lines.join('\n'));
        console.log(`[ENV] Updated ${key}="${value}"`);
    } catch (error) {
        console.error('[ENV] Error updating .env file:', error.message);
    }
}

async function setAntilink(groupId, type, action) {
    try {
        const data = await loadUserGroupData();
        if (!data.antilink) data.antilink = {};
        if (!data.antilink[groupId]) data.antilink[groupId] = {};

        data.antilink[groupId] = {
            enabled: type === 'on',
            action: action || 'delete'
        };

        await saveUserGroupData(data);
        return true;
    } catch (error) {
        console.error('Error setting antilink:', error);
        return false;
    }
}

async function getAntilink(groupId, type) {
    try {
        const data = await loadUserGroupData();
        if (!data.antilink || !data.antilink[groupId]) return null;

        return type === 'on' ? data.antilink[groupId] : null;
    } catch (error) {
        console.error('Error getting antilink:', error);
        return null;
    }
}

async function removeAntilink(groupId, type) {
    try {
        const data = await loadUserGroupData();
        if (data.antilink && data.antilink[groupId]) {
            delete data.antilink[groupId];
            await saveUserGroupData(data);
        }
        return true;
    } catch (error) {
        console.error('Error removing antilink:', error);
        return false;
    }
}

async function setAntitag(groupId, type, action) {
    try {
        const data = await loadUserGroupData();
        if (!data.antitag) data.antitag = {};
        if (!data.antitag[groupId]) data.antitag[groupId] = {};

        data.antitag[groupId] = {
            enabled: type === 'on',
            action: action || 'delete'
        };

        await saveUserGroupData(data);
        return true;
    } catch (error) {
        console.error('Error setting antitag:', error);
        return false;
    }
}

async function getAntitag(groupId, type) {
    try {
        const data = await loadUserGroupData();
        if (!data.antitag || !data.antitag[groupId]) return null;

        return type === 'on' ? data.antitag[groupId] : null;
    } catch (error) {
        console.error('Error getting antitag:', error);
        return null;
    }
}

async function removeAntitag(groupId, type) {
    try {
        const data = await loadUserGroupData();
        if (data.antitag && data.antitag[groupId]) {
            delete data.antitag[groupId];
            await saveUserGroupData(data);
        }
        return true;
    } catch (error) {
        console.error('Error removing antitag:', error);
        return false;
    }
}

async function incrementWarningCount(groupId, userId) {
    try {
        const data = await loadUserGroupData();
        if (!data.warnings) data.warnings = {};
        if (!data.warnings[groupId]) data.warnings[groupId] = {};
        if (!data.warnings[groupId][userId]) data.warnings[groupId][userId] = 0;

        data.warnings[groupId][userId]++;
        await saveUserGroupData(data);
        return data.warnings[groupId][userId];
    } catch (error) {
        console.error('Error incrementing warning count:', error);
        return 0;
    }
}

async function resetWarningCount(groupId, userId) {
    try {
        const data = await loadUserGroupData();
        if (data.warnings && data.warnings[groupId] && data.warnings[groupId][userId]) {
            data.warnings[groupId][userId] = 0;
            await saveUserGroupData(data);
        }
        return true;
    } catch (error) {
        console.error('Error resetting warning count:', error);
        return false;
    }
}

async function isSudo(userId) {
    try {
        const data = await loadUserGroupData();
        return data.sudo && data.sudo.includes(userId);
    } catch (error) {
        console.error('Error checking sudo:', error);
        return false;
    }
}

async function addSudo(userJid) {
    try {
        const data = await loadUserGroupData();
        if (!data.sudo) data.sudo = [];
        if (!data.sudo.includes(userJid)) {
            data.sudo.push(userJid);
            await saveUserGroupData(data);
        }
        return true;
    } catch (error) {
        console.error('Error adding sudo:', error);
        return false;
    }
}

async function removeSudo(userJid) {
    try {
        const data = await loadUserGroupData();
        if (!data.sudo) data.sudo = [];
        const idx = data.sudo.indexOf(userJid);
        if (idx !== -1) {
            data.sudo.splice(idx, 1);
            await saveUserGroupData(data);
        }
        return true;
    } catch (error) {
        console.error('Error removing sudo:', error);
        return false;
    }
}

async function getSudoList() {
    try {
        const data = await loadUserGroupData();
        return Array.isArray(data.sudo) ? data.sudo : [];
    } catch (error) {
        console.error('Error getting sudo list:', error);
        return [];
    }
}

async function addWelcome(jid, enabled, message) {
    try {
        const data = await loadUserGroupData();
        if (!data.welcome) data.welcome = {};

        data.welcome[jid] = {
            enabled: enabled,
            message: message || '╔═⚔️ WELCOME ⚔️═╗\n║ 🛡️ User: {user}\n║ 🏰 Kingdom: {group}\n╠═══════════════╣\n║ 📜 Message:\n║ {description}\n╚═══════════════╝',
            channelId: '120363179639202475@newsletter'
        };

        await saveUserGroupData(data);
        return true;
    } catch (error) {
        console.error('Error in addWelcome:', error);
        return false;
    }
}

async function delWelcome(jid) {
    try {
        const data = await loadUserGroupData();
        if (data.welcome && data.welcome[jid]) {
            delete data.welcome[jid];
            await saveUserGroupData(data);
        }
        return true;
    } catch (error) {
        console.error('Error in delWelcome:', error);
        return false;
    }
}

async function isWelcomeOn(jid) {
    try {
        const data = await loadUserGroupData();
        return data.welcome && data.welcome[jid] && data.welcome[jid].enabled;
    } catch (error) {
        console.error('Error in isWelcomeOn:', error);
        return false;
    }
}

async function addGoodbye(jid, enabled, message) {
    try {
        const data = await loadUserGroupData();
        if (!data.goodbye) data.goodbye = {};

        data.goodbye[jid] = {
            enabled: enabled,
            message: message || '╔═⚔️ GOODBYE ⚔️═╗\n║ 🛡️ User: {user}\n║ 🏰 Kingdom: {group}\n╠═══════════════╣\n║ ⚰️ We will never miss you!\n╚═══════════════╝',
            channelId: '120363179639202475@newsletter'
        };

        await saveUserGroupData(data);
        return true;
    } catch (error) {
        console.error('Error in addGoodbye:', error);
        return false;
    }
}

async function delGoodBye(jid) {
    try {
        const data = await loadUserGroupData();
        if (data.goodbye && data.goodbye[jid]) {
            delete data.goodbye[jid];
            await saveUserGroupData(data);
        }
        return true;
    } catch (error) {
        console.error('Error in delGoodBye:', error);
        return false;
    }
}

async function isGoodByeOn(jid) {
    try {
        const data = await loadUserGroupData();
        return data.goodbye && data.goodbye[jid] && data.goodbye[jid].enabled;
    } catch (error) {
        console.error('Error in isGoodByeOn:', error);
        return false;
    }
}

async function getWelcome(jid) {
    try {
        const data = await loadUserGroupData();
        return data.welcome && data.welcome[jid] ? data.welcome[jid].message : null;
    } catch (error) {
        console.error('Error in getWelcome:', error);
        return null;
    }
}

async function getGoodbye(jid) {
    try {
        const data = await loadUserGroupData();
        return data.goodbye && data.goodbye[jid] ? data.goodbye[jid].message : null;
    } catch (error) {
        console.error('Error in getGoodbye:', error);
        return null;
    }
}

async function setAntiBadword(groupId, type, action) {
    try {
        const data = await loadUserGroupData();
        if (!data.antibadword) data.antibadword = {};
        if (!data.antibadword[groupId]) data.antibadword[groupId] = {};

        data.antibadword[groupId] = {
            enabled: type === 'on',
            action: action || 'delete'
        };

        await saveUserGroupData(data);
        return true;
    } catch (error) {
        console.error('Error setting antibadword:', error);
        return false;
    }
}

async function getAntiBadword(groupId, type) {
    try {
        const data = await loadUserGroupData();

        if (!data.antibadword || !data.antibadword[groupId]) {
            return null;
        }

        const config = data.antibadword[groupId];

        return type === 'on' ? config : null;
    } catch (error) {
        console.error('Error getting antibadword:', error);
        return null;
    }
}

async function removeAntiBadword(groupId, type) {
    try {
        const data = await loadUserGroupData();
        if (data.antibadword && data.antibadword[groupId]) {
            delete data.antibadword[groupId];
            await saveUserGroupData(data);
        }
        return true;
    } catch (error) {
        console.error('Error removing antibadword:', error);
        return false;
    }
}

async function setChatbot(groupId, enabled) {
    try {
        const data = await loadUserGroupData();
        if (!data.chatbot) data.chatbot = {};

        data.chatbot[groupId] = {
            enabled: enabled
        };

        await saveUserGroupData(data);
        return true;
    } catch (error) {
        console.error('Error setting chatbot:', error);
        return false;
    }
}

async function getChatbot(groupId) {
    try {
        const data = await loadUserGroupData();
        return data.chatbot?.[groupId] || null;
    } catch (error) {
        console.error('Error getting chatbot:', error);
        return null;
    }
}

async function removeChatbot(groupId) {
    try {
        const data = await loadUserGroupData();
        if (data.chatbot && data.chatbot[groupId]) {
            delete data.chatbot[groupId];
            await saveUserGroupData(data);
        }
        return true;
    } catch (error) {
        console.error('Error removing chatbot:', error);
        return false;
    }
}

module.exports = {
    setAntilink,
    getAntilink,
    removeAntilink,
    setAntitag,
    getAntitag,
    removeAntitag,
    incrementWarningCount,
    resetWarningCount,
    isSudo,
    addSudo,
    removeSudo,
    getSudoList,
    addWelcome,
    delWelcome,
    isWelcomeOn,
    getWelcome,
    addGoodbye,
    delGoodBye,
    isGoodByeOn,
    getGoodbye,
    setAntiBadword,
    getAntiBadword,
    removeAntiBadword,
    setChatbot,
    getChatbot,
    removeChatbot,
    loadUserGroupData,
    saveUserGroupData
};
