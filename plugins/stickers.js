// Lazy-loaded: const axios = require('axios');
const { HTTP_TIMEOUT, envKey, missingKey } = require('../lib/apiUtils');

module.exports = {
  command: 'stickers',
  aliases: ['stickersearch', 'ssticker'],
  category: 'stickers',
  description: 'Search for stickers using Tenor',
  usage: '.stickers <search term>',

  async handler(sock, message, args, context = {}) {
    const axios = require('axios');
    const chatId = context.chatId || message.key.remoteJid;
    const text = args?.join(' ')?.trim();

    if (!text) {
      return await sock.sendMessage(chatId, { text: '*Provide a search term.*\nExample: .stickers funny' }, { quoted: message });
    }

    try {
      await sock.sendMessage(chatId, { text: 'Searching for stickers...' }, { quoted: message });

      const tenorKey = envKey('TENOR_API_KEY');
      if (!tenorKey) return missingKey(sock, chatId, message, '.stickers', 'TENOR_API_KEY');
      const { data } = await axios.get('https://tenor.googleapis.com/v2/search', {
        params: { q: text, key: tenorKey, limit: 8, media_filter: 'mp4,gif' },
        timeout: HTTP_TIMEOUT
      });
      if (!data?.results?.length) {
        return await sock.sendMessage(chatId, { text: '❌ No stickers found.' }, { quoted: message });
      }
      const limit = Math.min(data.results.length, 5);
      for (let i = 0; i < limit; i++) {
        const media = data.results[i].media_formats?.mp4?.url || data.results[i].media?.[0]?.mp4?.url;
        if (!media) continue;
        await sock.sendMessage(chatId, { video: { url: media }, caption: `Sticker ${i + 1}`, mimetype: 'video/mp4' }, { quoted: message });
      }
    } catch (error) {
      console.error('StickerSearch plugin error:', error);
      await sock.sendMessage(chatId, { text: '❌ Failed to fetch stickers.' }, { quoted: message });
    }}
};

