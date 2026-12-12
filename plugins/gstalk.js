const { HTTP_TIMEOUT } = require('../lib/apiUtils');

// Official GitHub REST API; the previous discardapi backend is down (503).
module.exports = {
  command: 'github',
  aliases: ['ghprofile', 'gh'],
  category: 'stalk',
  description: 'Lookup GitHub user profile',
  usage: '.github <username>',

  async handler(sock, message, args, context = {}) {
    const axios = require('axios');
    const chatId = context.chatId || message.key.remoteJid;

    if (!args.length) {
      return await sock.sendMessage(chatId, {
        text: '*Please provide a GitHub username.*\nExample: .github pgwiz'
      }, { quoted: message });
    }

    const username = args[0].replace(/^@/, '');
    if (!/^[A-Za-z0-9-]{1,39}$/.test(username)) {
      return await sock.sendMessage(chatId, { text: '❌ Invalid GitHub username.' }, { quoted: message });
    }

    try {
      const { data: result } = await axios.get(
        `https://api.github.com/users/${encodeURIComponent(username)}`,
        {
          timeout: HTTP_TIMEOUT,
          headers: {
            'User-Agent': 'PGWIZ-MD',
            Accept: 'application/vnd.github+json'
          }
        }
      );

      const caption = `🐙 *GitHub Profile Info*\n\n` +
                      `👤 Name: ${result.name || 'N/A'}\n` +
                      `🆔 Username: ${result.login || 'N/A'}\n` +
                      `🏢 Company: ${result.company || 'N/A'}\n` +
                      `📍 Location: ${result.location || 'N/A'}\n` +
                      `💬 Bio: ${result.bio || 'N/A'}\n` +
                      `📦 Public Repos: ${result.public_repos || 0}\n` +
                      `📜 Public Gists: ${result.public_gists || 0}\n` +
                      `👥 Followers: ${result.followers || 0}\n` +
                      `➡ Following: ${result.following || 0}\n` +
                      `🔗 Profile URL: ${result.html_url || 'N/A'}\n` +
                      `📅 Created At: ${new Date(result.created_at).toDateString()}\n` +
                      `🕒 Last Updated: ${new Date(result.updated_at).toDateString()}`;

      if (result.avatar_url) {
        await sock.sendMessage(chatId, { image: { url: result.avatar_url }, caption }, { quoted: message });
      } else {
        await sock.sendMessage(chatId, { text: caption }, { quoted: message });
      }
    } catch (err) {
      if (err.response?.status === 404) {
        return await sock.sendMessage(chatId, { text: '❌ GitHub user not found.' }, { quoted: message });
      }
      console.error('GitHub plugin error:', err.message);
      await sock.sendMessage(chatId, { text: '❌ Failed to fetch GitHub profile.' }, { quoted: message });
    }
  }
};
