const { fetchHtml, ogTags } = require('../lib/freeProviders');

// Free provider: t.me public profile page OpenGraph tags (verified live
// 2026-12-12). The previous discardapi backend is down (503).
module.exports = {
  command: 'tgstalk',
  aliases: ['tguser', 'tginfo'],
  category: 'stalk',
  description: 'Lookup Telegram channel or user',
  usage: '.tgstalk <username>',

  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;
    if (!args.length) {
      return sock.sendMessage(chatId, {
        text: '*Please provide a Telegram username.*\nExample: .tgstalk durov'
      }, { quoted: message });
    }
    const username = args[0].replace(/^@/, '');
    if (!/^\w{5,32}$/.test(username)) {
      return sock.sendMessage(chatId, { text: '❌ Invalid Telegram username.' }, { quoted: message });
    }
    try {
      const html = await fetchHtml(`https://t.me/${encodeURIComponent(username)}`);
      const og = ogTags(html);
      if (!og.title) {
        return sock.sendMessage(chatId, { text: '❌ Telegram user not found.' }, { quoted: message });
      }
      const caption = `✈️ *Telegram Profile Info*\n\n` +
        `👤 Name: ${og.title}\n` +
        `🆔 Username: @${username}\n` +
        `📝 Bio: ${og.description || 'N/A'}\n\n` +
        `🔗 Profile URL: https://t.me/${username}`;
      if (og.image) {
        await sock.sendMessage(chatId, { image: { url: og.image }, caption }, { quoted: message });
      } else {
        await sock.sendMessage(chatId, { text: caption }, { quoted: message });
      }
    } catch (err) {
      console.error('Telegram plugin error:', err.message);
      await sock.sendMessage(chatId, { text: '❌ Failed to fetch Telegram profile. Try again later.' }, { quoted: message });
    }
  }
};
