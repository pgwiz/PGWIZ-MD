const { fetchHtml, UA } = require('../lib/freeProviders');
const { HTTP_TIMEOUT } = require('../lib/apiUtils');

// Free providers: SoundCloud public search page + oEmbed (no key, verified
// live 2026-12-12). The previous discardapi backend is down (503).
module.exports = {
  command: 'scloud',
  aliases: ['scsearch', 'soundcloud'],
  category: 'music',
  description: 'Search for tracks on SoundCloud',
  usage: '.scloud <song name>',

  async handler(sock, message, args, context = {}) {
    const axios = require('axios');
    const chatId = context.chatId || message.key.remoteJid;
    const query = args.join(' ').trim();
    if (!query) {
      return sock.sendMessage(chatId, {
        text: '*What do you want to search on SoundCloud?*\nUsage: .soundcloud <song name>\n\nExample: .soundcloud lofi beats'
      }, { quoted: message });
    }
    try {
      const html = await fetchHtml(
        `https://soundcloud.com/search/sounds?q=${encodeURIComponent(query)}`);
      const paths = [...new Set(
        [...html.matchAll(/href="(\/[\w-]+\/[\w-]+)"/g)].map((m) => m[1])
          .filter((p) => !p.startsWith('/search/') && !p.startsWith('/you/'))
      )].slice(0, 5);
      if (!paths.length) {
        return sock.sendMessage(chatId, {
          text: '❌ *No tracks found!*\nTry a different search term.'
        }, { quoted: message });
      }
      const tracks = [];
      for (const p of paths) {
        const link = `https://soundcloud.com${p}`;
        try {
          const { data } = await axios.get('https://soundcloud.com/oembed', {
            params: { format: 'json', url: link },
            timeout: HTTP_TIMEOUT, headers: { 'User-Agent': UA }
          });
          tracks.push({ title: data.title || p, link, thumb: data.thumbnail_url });
        } catch {
          tracks.push({ title: p.split('/').pop().replace(/-/g, ' '), link });
        }
      }
      let text = `🎵 *SoundCloud Results* for "${query}"\n\n`;
      tracks.forEach((t, i) => { text += `*${i + 1}. ${t.title}*\n🔗 ${t.link}\n\n`; });
      const thumb = tracks.find((t) => t.thumb)?.thumb;
      if (thumb) {
        await sock.sendMessage(chatId, { image: { url: thumb }, caption: text }, { quoted: message });
      } else {
        await sock.sendMessage(chatId, { text }, { quoted: message });
      }
    } catch (err) {
      console.error('SoundCloud plugin error:', err.message);
      await sock.sendMessage(chatId, { text: '❌ SoundCloud search failed. Try again later.' }, { quoted: message });
    }
  }
};
