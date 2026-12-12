const { unavailable } = require('../lib/apiUtils');

// Fail-fast: the sole backend for this command is down (see command audit
// 2026-12-12) and no verified-alive free replacement exists. Replying
// immediately beats hanging until an HTTP timeout.
module.exports = {
  command: 'ttstalk',
  aliases: ['tikstalk', 'ttprofile'],
  category: 'stalk',
  description: 'Lookup TikTok user profile',
  usage: '.ttstalk <username>',

  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;
    if (!args?.length) {
      return await sock.sendMessage(chatId, {
        text: '*Please provide a TikTok username.*\nExample: .ttstalk <username>'
      }, { quoted: message });
    }
    return unavailable(sock, chatId, message, '.ttstalk');
  }
};
