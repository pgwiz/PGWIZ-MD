const { unavailable } = require('../lib/apiUtils');

// Fail-fast: the sole backend for this command is down (see command audit
// 2026-12-12) and no verified-alive free replacement exists. Replying
// immediately beats hanging until an HTTP timeout.
module.exports = {
  command: 'scloud',
  aliases: ['scsearch', 'soundcloud'],
  category: 'music',
  description: 'Search for tracks on SoundCloud',
  usage: '.scloud <song name>',

  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;
    if (!args?.length) {
      return await sock.sendMessage(chatId, {
        text: '*Please provide a song name.*\nExample: .scloud <song name>'
      }, { quoted: message });
    }
    return unavailable(sock, chatId, message, '.scloud');
  }
};
