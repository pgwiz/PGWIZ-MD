const { fetchHtml, fmtNum } = require('../lib/freeProviders');

// Free provider: TikTok public profile page embedded JSON (verified live
// 2026-12-12). The previous discardapi backend is down (503).
module.exports = {
  command: 'ttstalk',
  aliases: ['tikstalk', 'ttprofile'],
  category: 'stalk',
  description: 'Lookup TikTok user profile',
  usage: '.ttstalk <username>',

  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;
    if (!args.length) {
      return sock.sendMessage(chatId, {
        text: '*Please provide a TikTok username.*\nExample: .ttstalk tiktok'
      }, { quoted: message });
    }
    const username = args[0].replace(/^@/, '');
    if (!/^[\w.]{2,24}$/.test(username)) {
      return sock.sendMessage(chatId, { text: '❌ Invalid TikTok username.' }, { quoted: message });
    }
    try {
      const html = await fetchHtml(`https://www.tiktok.com/@${encodeURIComponent(username)}`);
      const pick = (re) => { const m = html.match(re); return m ? m[1] : null; };
      const uniqueId = pick(/"uniqueId":"([^"]+)"/);
      if (!uniqueId) {
        return sock.sendMessage(chatId, { text: '❌ TikTok user not found.' }, { quoted: message });
      }
      const caption = `🎵 *TikTok Profile Info*\n\n` +
        `👤 Nickname: ${pick(/"nickname":"([^"]*)"/) || 'N/A'}${/"verified":true/.test(html) ? ' ✅ Verified' : ''}\n` +
        `🆔 Username: @${uniqueId}\n` +
        `📝 Bio: ${pick(/"signature":"([^"]*)"/) || 'N/A'}\n` +
        `🔒 Private Account: ${/"privateAccount":true/.test(html) ? 'Yes' : 'No'}\n\n` +
        `👥 Followers: ${fmtNum(pick(/"followerCount":(\d+)/))}\n` +
        `➡ Following: ${fmtNum(pick(/"followingCount":(\d+)/))}\n` +
        `❤️ Likes: ${fmtNum(pick(/"heartCount":(\d+)/))}\n` +
        `🎥 Videos: ${fmtNum(pick(/"videoCount":(\d+)/))}\n\n` +
        `🔗 Profile URL: https://www.tiktok.com/@${uniqueId}`;
      const avatar = pick(/"avatarLarger":"([^"]+)"/) || pick(/"avatarMedium":"([^"]+)"/);
      if (avatar) {
        await sock.sendMessage(chatId, { image: { url: avatar.replace(/\\\//g, '/') }, caption }, { quoted: message });
      } else {
        await sock.sendMessage(chatId, { text: caption }, { quoted: message });
      }
    } catch (err) {
      console.error('TikTok plugin error:', err.message);
      await sock.sendMessage(chatId, { text: '❌ Failed to fetch TikTok profile. Try again later.' }, { quoted: message });
    }
  }
};
