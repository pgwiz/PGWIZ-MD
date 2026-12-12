const { unavailable } = require('../lib/apiUtils');

// Fail-fast: the sole backend for this command is down (see command audit
// 2026-12-12) and no verified-alive free replacement exists. Replying
// immediately beats hanging until an HTTP timeout.
module.exports = {
  command: 'sora',
  aliases: ['txt2video', 'aiVideo'],
  category: 'ai',
  description: 'Generate AI video from text prompt',
  usage: '.sora <prompt>',

  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;
    if (!args?.length) {
      return await sock.sendMessage(chatId, {
        text: '*Please provide a prompt.*\nExample: .sora <prompt>'
      }, { quoted: message });
    }
    return unavailable(sock, chatId, message, '.sora',
      'The text-to-video service this command relied on is offline (HTTP 500), and no verified free replacement is available yet. Try .imagine for AI images.');
  }
};
