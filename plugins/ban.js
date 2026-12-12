const fs = require('fs');
const store = require('../lib/lightweight_store');
const { normalizeJid, participantAliases, findParticipant, isOwnerJid } = require('../lib/identity');
const { getAllOwnerNumbers } = require('../lib/isOwner');

const MONGO_URL = process.env.MONGO_URL;
const POSTGRES_URL = process.env.POSTGRES_URL;
const MYSQL_URL = process.env.MYSQL_URL;
const SQLITE_URL = process.env.DB_URL;
const HAS_DB = !!(MONGO_URL || POSTGRES_URL || MYSQL_URL || SQLITE_URL);

const bannedFilePath = './data/banned.json';

async function getBannedUsers() {
    if (HAS_DB) {
        const banned = await store.getSetting('global', 'banned');
        return banned || [];
    } else {
        if (fs.existsSync(bannedFilePath)) {
            return JSON.parse(fs.readFileSync(bannedFilePath));
        }
        return [];
    }
}

async function saveBannedUsers(bannedUsers) {
    if (HAS_DB) {
        await store.saveSetting('global', 'banned', bannedUsers);
    } else {
        if (!fs.existsSync('./data')) {
            fs.mkdirSync('./data', { recursive: true });
        }
        fs.writeFileSync(bannedFilePath, JSON.stringify(bannedUsers, null, 2));
    }
}

async function isUserBanned(userId, altIds = []) {
    const bannedUsers = await getBannedUsers();
    const normalized = new Set(bannedUsers.map(normalizeJid));
    return [userId, ...altIds].map(normalizeJid).filter(Boolean).some((id) => normalized.has(id));
}

module.exports = {
    command: 'ban',
    aliases: ['block', 'banuser'],
    category: 'group',
    description: 'Ban a user from using the bot',
    usage: '.ban @user or reply to message',
    // Not adminOnly: the owner must also be able to ban from private chat.
    // messageHandler computes isSenderAdmin for needsAdminContext commands;
    // the gate itself is enforced in the handler below.
    needsAdminContext: true,

    async handler(sock, message, args, context = {}) {
        const chatId = context.chatId || message.key.remoteJid;
        const channelInfo = context.channelInfo || {};
        const isGroup = context.isGroup;

        // SECURITY GATE: owner/sudo anywhere, group admins in their group.
        // Previously anyone could ban anyone.
        const allowed = message.key.fromMe || context.senderIsOwnerOrSudo ||
            (isGroup && context.isSenderAdmin);
        if (!allowed) {
            await sock.sendMessage(chatId, {
                text: '❌ *Only the owner/sudo or group admins can ban users.*',
                ...channelInfo
            }, { quoted: message });
            return;
        }

        let userToBan;
        if (message.message?.extendedTextMessage?.contextInfo?.mentionedJid?.length > 0) {
            userToBan = message.message.extendedTextMessage.contextInfo.mentionedJid[0];
        }
        else if (message.message?.extendedTextMessage?.contextInfo?.participant) {
            userToBan = message.message.extendedTextMessage.contextInfo.participant;
        }

        if (!userToBan) {
            await sock.sendMessage(chatId, {
                text: '❌ *Please mention a user or reply to their message*\n\nUsage: `.ban @user` or reply with `.ban`',
                ...channelInfo
            }, { quoted: message });
            return;
        }
        userToBan = normalizeJid(userToBan);

        // LID-aware: collect every JID form (phone + LID) this person is known
        // by in the group, so the ban holds whichever form they send from.
        let aliases = [userToBan];
        let participants = null;
        if (isGroup) {
            try {
                const metadata = await sock.groupMetadata(chatId);
                participants = metadata.participants || [];
                const participant = findParticipant(userToBan, participants);
                if (participant) aliases = participantAliases(participant);
            } catch (e) {}
        }

        try {
            const ownForms = [sock.user?.id, sock.user?.lid].map(normalizeJid).filter(Boolean);
            if (aliases.some((a) => ownForms.includes(a))) {
                await sock.sendMessage(chatId, {
                    text: '❌ *Cannot ban the bot account*',
                    ...channelInfo
                }, { quoted: message });
                return;
            }
            if (isOwnerJid(userToBan, getAllOwnerNumbers(), { sock, participants })) {
                await sock.sendMessage(chatId, {
                    text: '❌ *Cannot ban the bot owner*',
                    ...channelInfo
                }, { quoted: message });
                return;
            }
        } catch (e) {}

        try {
            let bannedUsers = await getBannedUsers();
            const normalizedExisting = new Set(bannedUsers.map(normalizeJid));
            const newAliases = aliases.filter((a) => !normalizedExisting.has(a));

            if (newAliases.length > 0) {
                bannedUsers = [...bannedUsers, ...newAliases];
                await saveBannedUsers(bannedUsers);

                await sock.sendMessage(chatId, {
                    text: `🚫 *User Banned Successfully!*\n\n@${userToBan.split('@')[0]} has been banned from using the bot.\n\n` +
                          `*Storage:* ${HAS_DB ? 'Database' : 'File System'}`,
                    mentions: [userToBan],
                    ...channelInfo
                }, { quoted: message });
            } else {
                await sock.sendMessage(chatId, {
                    text: `⚠️ *Already Banned*\n\n@${userToBan.split('@')[0]} is already banned!`,
                    mentions: [userToBan],
                    ...channelInfo
                }, { quoted: message });
            }
        } catch (error) {
            console.error('Error in ban command:', error);
            await sock.sendMessage(chatId, {
                text: '❌ *Failed to ban user!*\n\nPlease try again.',
                ...channelInfo
            }, { quoted: message });
        }
    }
};

module.exports.getBannedUsers = getBannedUsers;
module.exports.saveBannedUsers = saveBannedUsers;
module.exports.isUserBanned = isUserBanned;
