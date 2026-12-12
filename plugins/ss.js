const { HTTP_TIMEOUT_LONG } = require('../lib/apiUtils');

// WordPress.com mShots screenshot service (free, no key); the previous
// discardapi backend is down (503). mShots is asynchronous: the first
// request for a new URL queues a capture and redirects to a placeholder,
// so retry a few times until the real screenshot is served.
module.exports = {
  command: 'screenshot',
  aliases: ['ss', 'ssweb'],
  category: 'tools',
  description: 'Get a screenshot of a website',
  usage: '.screenshot <url>',

  async handler(sock, message, args, context = {}) {
    const axios = require('axios');
    const chatId = context.chatId || message.key.remoteJid;
    let url = args?.[0]?.trim();

    if (!url) {
      return await sock.sendMessage(chatId, { text: '*Provide a URL.*\nExample: .screenshot https://github.com' }, { quoted: message });
    }

    if (!/^https?:\/\//i.test(url)) {
      url = 'https://' + url;
    }

    try {
      const parsed = new URL(url);
      if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('bad protocol');
    } catch {
      return await sock.sendMessage(chatId, { text: '❌ Invalid URL provided.' }, { quoted: message });
    }

    const shotUrl = `https://s.wordpress.com/mshots/v1/${encodeURIComponent(url)}?w=1280`;

    try {
      let image = null;
      for (let attempt = 0; attempt < 4 && !image; attempt++) {
        if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 3000));
        const res = await axios.get(shotUrl, {
          responseType: 'arraybuffer',
          timeout: HTTP_TIMEOUT_LONG,
          headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
        });
        const finalUrl = res.request?.res?.responseUrl || '';
        const contentType = String(res.headers?.['content-type'] || '').toLowerCase();
        const isPlaceholder = finalUrl.includes('/mshots/v1/default');
        if (!isPlaceholder && contentType.startsWith('image/') && res.data?.length > 1000) {
          image = Buffer.from(res.data);
        }
      }

      if (!image) {
        return await sock.sendMessage(chatId, {
          text: '⏳ Screenshot is still being generated. Please run the command again in a few seconds.'
        }, { quoted: message });
      }

      await sock.sendMessage(chatId, {
        image,
        caption: `🌐 Screenshot of:\n${url}`
      }, { quoted: message });
    } catch (error) {
      console.error('Screenshot plugin error:', error.message);
      await sock.sendMessage(chatId, {
        text: '❌ Failed to fetch screenshot. Make sure the URL is correct and publicly reachable.'
      }, { quoted: message });
    }
  }
};
