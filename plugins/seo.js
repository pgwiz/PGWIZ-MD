const { unavailable } = require('../lib/apiUtils');

// Fail-fast: the sole backend for this command is down (see command audit
// 2026-12-12) and no verified-alive free replacement exists. Replying
// immediately beats hanging until an HTTP timeout.
module.exports = {
  command: 'seo',
  aliases: ['seoanalyse', 'seotools'],
  category: 'tools',
  description: 'Get full SEO analysis of a website (split into multiple messages for WhatsApp)',
  usage: '.seo <url>',

  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;
    if (!args?.length) {
      return await sock.sendMessage(chatId, {
        text: '*Please provide a website URL.*\nExample: .seo <url>'
      }, { quoted: message });
    }
    return unavailable(sock, chatId, message, '.seo',
      'The SEO analysis service this command relied on is offline, and no verified free replacement is available yet.');
  }
};
