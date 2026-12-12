const { fetchHtml, ogTags } = require('../lib/freeProviders');

// Free provider: X public profile page OpenGraph tags (verified live
// 2026-12-12). The previous discardapi backend is down (503).
module.exports = {
  command: 'xstalk',
  aliases: ['twstalk', 'xprofile'],
  category: 'stalk',
  description: 'Lookup Twitter user profile',
  usage: '.xstalk <username>',

  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;
    if (!args.length) {
      return sock.sendMessage(chatId, {
        text: '*Please provide an X username.*\nExample: .xstalk elonmusk'
      }, { quoted: message });
    }
    const username = args[0].replace(/^@/, '');
    if (!/^\w{1,15}$/.test(username)) {
      return sock.sendMessage(chatId, { text: '❌ Invalid X username.' }, { quoted: message });
    }
    try {
      const html = await fetchHtml(`https://x.com/${encodeURIComponent(username)}`);
      const og = ogTags(html);
      if (!og.title || /doesn.t exist|account suspended/i.test(og.title)) {
        return sock.sendMessage(chatId, { text: '❌ X user not found.' }, { quoted: message });
      }
      const caption = `🐦 *X Profile Info*\n\n` +
        `👤 ${og.title}\n` +
        `📝 Bio: ${og.description || 'N/A'}\n\n` +
        `🔗 Profile URL: https://x.com/${username}`;
      if (og.image) {
        await sock.sendMessage(chatId, { image: { url: og.image }, caption }, { quoted: message });
      } else {
        await sock.sendMessage(chatId, { text: caption }, { quoted: message });
      }
    } catch (err) {
      console.error('X plugin error:', err.message);
      await sock.sendMessage(chatId, { text: '❌ Failed to fetch X profile. Try again later.' }, { quoted: message });
    }
  }
};
