const { unavailable } = require('../lib/apiUtils');

// Fail-fast: the sole backend for this command is down (see command audit
// 2026-12-12) and no verified-alive free replacement exists. Replying
// immediately beats hanging until an HTTP timeout.
module.exports = {
  command: 'thrstalk',
  aliases: ['threadsprofile', 'threadsuser'],
  category: 'stalk',
  description: 'Lookup Threads user profile',
  usage: '.thrstalk <username>',

  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;
    if (!args?.length) {
      return await sock.sendMessage(chatId, {
        text: '*Please provide a Threads username.*\nExample: .thrstalk <username>'
      }, { quoted: message });
    }
    return unavailable(sock, chatId, message, '.thrstalk');
  }
};
