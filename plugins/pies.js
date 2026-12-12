const { unavailable } = require('../lib/apiUtils');

// Fail-fast: the sole backend for this command is down (see command audit
// 2026-12-12) and no verified-alive free replacement exists. Replying
// immediately beats hanging until an HTTP timeout.
module.exports = {
  command: 'pies',
  aliases: ['pie'],
  category: 'images',
  description: 'Get a pies image from a specific country',
  usage: '.pies <country>',

  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;
    if (!args?.length) {
      return await sock.sendMessage(chatId, {
        text: '*Please provide a country.*\nExample: .pies <country>'
      }, { quoted: message });
    }
    return unavailable(sock, chatId, message, '.pies',
      'The image service this command relied on removed this endpoint (HTTP 404), and no verified replacement is available yet.');
  }
};
