const { wikimediaImage, openverseImage } = require('../lib/freeProviders');

// Free providers: Wikimedia Commons, then Openverse (both no-key, verified
// live 2026-12-12). The previous shizoapi pies endpoint is gone (404).
module.exports = {
  command: 'pies',
  aliases: ['pie'],
  category: 'images',
  description: 'Get a pies image from a specific country',
  usage: '.pies <country>',

  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;
    const country = args.join(' ').trim();
    if (!country) {
      return sock.sendMessage(chatId, {
        text: '*Please provide a country.*\nExample: .pies india'
      }, { quoted: message });
    }
    try {
      const img = (await wikimediaImage(`${country} pie`).catch(() => null)) ||
        (await openverseImage(`${country} pie`).catch(() => null)) ||
        (await wikimediaImage('pie').catch(() => null));
      if (!img) {
        return sock.sendMessage(chatId, { text: `❌ No pie image found for *${country}*.` }, { quoted: message });
      }
      await sock.sendMessage(chatId, {
        image: { url: img.url },
        caption: `🥧 *${country} pie*\n${img.title || ''}`
      }, { quoted: message });
    } catch (err) {
      console.error('Pies plugin error:', err.message);
      await sock.sendMessage(chatId, { text: '❌ Failed to fetch pie image. Try again later.' }, { quoted: message });
    }
  }
};
