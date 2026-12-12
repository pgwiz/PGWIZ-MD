const { unavailable } = require('../lib/apiUtils');

// Fail-fast: the sole backend for this command is down (see command audit
// 2026-12-12) and no verified-alive free replacement exists. Replying
// immediately beats hanging until an HTTP timeout.
module.exports = {
  command: 'snack',
  aliases: ['snackvideo', 'snackdl'],
  category: 'download',
  description: 'Download media (video or image) from SnackVideo URL',
  usage: '.snack <SnackVideo URL>',

  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;
    if (!args?.length) {
      return await sock.sendMessage(chatId, {
        text: '*Please provide a SnackVideo URL.*\nExample: .snack <SnackVideo URL>'
      }, { quoted: message });
    }
    return unavailable(sock, chatId, message, '.snack');
  }
};
