const { unavailable } = require('../lib/apiUtils');

// Fail-fast: the sole backend for this command is down (see command audit
// 2026-12-12) and no verified-alive free replacement exists. Replying
// immediately beats hanging until an HTTP timeout.
module.exports = {
  command: 'snapchat',
  aliases: ['scspot', 'snapdl'],
  category: 'download',
  description: 'Download media (video or image) from Snapchat Spotlight URL',
  usage: '.snapchat <Snapchat URL>',

  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;
    if (!args?.length) {
      return await sock.sendMessage(chatId, {
        text: '*Please provide a Snapchat Spotlight URL.*\nExample: .snapchat <Snapchat URL>'
      }, { quoted: message });
    }
    return unavailable(sock, chatId, message, '.snapchat');
  }
};
