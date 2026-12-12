const { unavailable } = require('../lib/apiUtils');

// Fail-fast: the sole backend for this command is down (see command audit
// 2026-12-12) and no verified-alive free replacement exists. Replying
// immediately beats hanging until an HTTP timeout.
module.exports = {
  command: 'alamy',
  aliases: ['alamydl', 'alamydownload'],
  category: 'download',
  description: 'Download image or video from Alamy URL',
  usage: '.alamy <Alamy URL>',

  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;
    if (!args?.length) {
      return await sock.sendMessage(chatId, {
        text: '*Please provide an Alamy URL.*\nExample: .alamy <Alamy URL>'
      }, { quoted: message });
    }
    return unavailable(sock, chatId, message, '.alamy');
  }
};
