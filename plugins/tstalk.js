const { fetchHtml, ogTags } = require('../lib/freeProviders');

// Free provider: Threads public profile page OpenGraph tags (verified live
// 2026-12-12). The previous discardapi backend is down (503).
module.exports = {
  command: 'thrstalk',
  aliases: ['threadsprofile', 'threadsuser'],
  category: 'stalk',
  description: 'Lookup Threads user profile',
  usage: '.thrstalk <username>',

  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;
    if (!args.length) {
      return sock.sendMessage(chatId, {
        text: '*Please provide a Threads username.*\nExample: .thrstalk zuck'
      }, { quoted: message });
    }
    const username = args[0].replace(/^@/, '');
    if (!/^[\w.]{1,30}$/.test(username)) {
      return sock.sendMessage(chatId, { text: '❌ Invalid Threads username.' }, { quoted: message });
    }
    try {
      // Threads intermittently serves a shell page without og tags; retry.
      let og = {};
      for (let attempt = 0; attempt < 3 && !og.title; attempt++) {
        const html = await fetchHtml(`https://www.threads.net/@${encodeURIComponent(username)}`);
        og = ogTags(html);
      }
      if (!og.title) {
        return sock.sendMessage(chatId, { text: '❌ Threads user not found.' }, { quoted: message });
      }
      const caption = `🧵 *Threads Profile Info*\n\n` +
        `👤 ${og.title}\n` +
        `📝 ${og.description || 'N/A'}\n\n` +
        `🔗 Profile URL: https://www.threads.net/@${username}`;
      if (og.image) {
        await sock.sendMessage(chatId, { image: { url: og.image }, caption }, { quoted: message });
      } else {
        await sock.sendMessage(chatId, { text: caption }, { quoted: message });
      }
    } catch (err) {
      console.error('Threads plugin error:', err.message);
      await sock.sendMessage(chatId, { text: '❌ Failed to fetch Threads profile. Try again later.' }, { quoted: message });
    }
  }
};
