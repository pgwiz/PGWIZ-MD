const fs = require('fs');
const store = require('../lib/lightweight_store');
const { normalizeJid, participantAliases, findParticipant } = require('../lib/identity');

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

module.exports = {
  command: 'unban',
  aliases: ['pardon'],
  category: 'admin',
  description: 'Unban a user from using the bot',
  usage: '.unban [@user] or reply to message',
  ownerOnly: false,
  // messageHandler must compute isSenderAdmin/isBotAdmin for this command;
  // without it the group-admin path below could never pass.
  needsAdminContext: true,

  async handler(sock, message, args, context) {
    const { chatId, isGroup, channelInfo, senderIsOwnerOrSudo, isSenderAdmin, isBotAdmin } = context;

    if (isGroup) {
      if (!isBotAdmin && !message.key.fromMe && !senderIsOwnerOrSudo) {
        await sock.sendMessage(chatId, {
          text: 'Please make the bot an admin to use .unban',
          ...channelInfo
        }, { quoted: message });
        return;
      }
      if (!isSenderAdmin && !message.key.fromMe && !senderIsOwnerOrSudo) {
        await sock.sendMessage(chatId, {
          text: 'Only group admins can use .unban',
          ...channelInfo
        }, { quoted: message });
        return;
      }
    } else {
      if (!message.key.fromMe && !senderIsOwnerOrSudo) {
        await sock.sendMessage(chatId, {
          text: 'Only owner/sudo can use .unban in private chat',
          ...channelInfo
        }, { quoted: message });
        return;
      }
    }

    let userToUnban;

    if (message.message?.extendedTextMessage?.contextInfo?.mentionedJid?.length > 0) {
      userToUnban = message.message.extendedTextMessage.contextInfo.mentionedJid[0];
    }
    else if (message.message?.extendedTextMessage?.contextInfo?.participant) {
      userToUnban = message.message.extendedTextMessage.contextInfo.participant;
    }

    if (!userToUnban) {
      await sock.sendMessage(chatId, {
        text: 'Please mention the user or reply to their message to unban!',
        ...channelInfo
      }, { quoted: message });
      return;
    }
    userToUnban = normalizeJid(userToUnban);

    // LID-aware: remove every stored form (phone + LID) of this person.
    let aliases = new Set([userToUnban]);
    if (isGroup) {
      try {
        const metadata = await sock.groupMetadata(chatId);
        const participant = findParticipant(userToUnban, metadata.participants || []);
        if (participant) participantAliases(participant).forEach((a) => aliases.add(a));
      } catch (e) {}
    }

    try {
      const bannedUsers = await getBannedUsers();
      const remaining = bannedUsers.filter((entry) => !aliases.has(normalizeJid(entry)));

      if (remaining.length !== bannedUsers.length) {
        await saveBannedUsers(remaining);

        await sock.sendMessage(chatId, {
          text: `✅ Successfully unbanned @${userToUnban.split('@')[0]}!\n\nStorage: ${HAS_DB ? 'Database' : 'File System'}`,
          mentions: [userToUnban],
          ...channelInfo
        }, { quoted: message });
      } else {
        await sock.sendMessage(chatId, {
          text: `@${userToUnban.split('@')[0]} is not banned!`,
          mentions: [userToUnban],
          ...channelInfo
        }, { quoted: message });
      }
    } catch (error) {
      console.error('Error in unban command:', error);
      await sock.sendMessage(chatId, {
        text: 'Failed to unban user!',
        ...channelInfo
      }, { quoted: message });
    }
  }
};
