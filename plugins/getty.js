const { unavailable } = require('../lib/apiUtils');

// Fail-fast: the sole backend for this command is down (see command audit
// 2026-12-12) and no verified-alive free replacement exists. Replying
// immediately beats hanging until an HTTP timeout.
module.exports = {
  command: 'getty',
  aliases: ['gettyvideo', 'gettydl'],
  category: 'download',
  description: 'Download video or image from Getty Images',
  usage: '.getty <Getty URL>',

  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;
    if (!args?.length) {
      return await sock.sendMessage(chatId, {
        text: '*Please provide a Getty Images URL.*\nExample: .getty <Getty URL>'
      }, { quoted: message });
    }
    return unavailable(sock, chatId, message, '.getty');
  }
};
