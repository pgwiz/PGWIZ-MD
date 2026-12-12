const { HTTP_TIMEOUT_LONG } = require('../lib/apiUtils');

// Enka.Network public API (free, no key); the previous discardapi backend
// is down (503). Only showcase data the player made public is returned.
module.exports = {
  command: 'genshin',
  aliases: ['genshinimpact', 'gi', 'uid'],
  category: 'stalk',
  description: 'Stalk Genshin Impact UID',
  usage: '.genshin <UID>',

  async handler(sock, message, args, context = {}) {
    const axios = require('axios');
    const chatId = context.chatId || message.key.remoteJid;
    const uid = (args?.[0] || '').replace(/[^0-9]/g, '');

    if (!uid) {
      return await sock.sendMessage(chatId, {
        text: '*Please provide a Genshin Impact UID.*\nExample: .genshin 618285856'
      }, { quoted: message });
    }
    if (!/^\d{9,10}$/.test(uid)) {
      return await sock.sendMessage(chatId, { text: '❌ Invalid UID. UIDs are 9-10 digits.' }, { quoted: message });
    }

    try {
      const { data } = await axios.get(`https://enka.network/api/uid/${uid}/?info`, {
        timeout: HTTP_TIMEOUT_LONG,
        headers: { 'User-Agent': 'PGWIZ-MD/5.2 (WhatsApp bot; genshin command)' }
      });
      const info = data.playerInfo;
      if (!info) throw new Error('No player info in response');

      const text =
        `🎮 *Genshin Impact Profile*\n\n` +
        `👤 Nickname: ${info.nickname || 'N/A'}\n` +
        `🆔 UID: ${uid}\n` +
        `⭐ Adventure Rank: ${info.level ?? 'N/A'}\n` +
        `🌍 World Level: ${info.worldLevel ?? 'N/A'}\n` +
        `🏆 Achievements: ${info.finishAchievementNum ?? 'N/A'}\n` +
        `🌀 Abyss: ${info.towerFloorIndex ? `${info.towerFloorIndex}-${info.towerLevelIndex}` : 'N/A'}\n` +
        `💬 Signature: ${info.signature || 'N/A'}\n` +
        `🔗 https://enka.network/u/${uid}/`;

      await sock.sendMessage(chatId, { text }, { quoted: message });
    } catch (err) {
      const status = err.response?.status;
      console.error('Genshin plugin error:', err.message);
      await sock.sendMessage(chatId, {
        text: status === 404 || status === 400
          ? '❌ UID not found, or the player has not made their showcase public.'
          : status === 429
            ? '⏳ Rate limited by Enka.Network. Please try again shortly.'
            : '❌ Failed to fetch Genshin profile.'
      }, { quoted: message });
    }
  }
};
