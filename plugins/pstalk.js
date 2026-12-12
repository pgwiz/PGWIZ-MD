const { fetchHtml, fmtNum, decodeEntities } = require('../lib/freeProviders');

// Free provider: Pinterest public profile page embedded JSON (verified live
// 2026-12-12). The previous discardapi backend is down (503).
module.exports = {
  command: 'pinstalk',
  aliases: ['pstalk', 'pinprofile'],
  category: 'stalk',
  description: 'Lookup Pinterest user profile',
  usage: '.pinstalk <username>',

  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;
    if (!args.length) {
      return sock.sendMessage(chatId, {
        text: '*Please provide a Pinterest username.*\nExample: .pinstalk pinterest'
      }, { quoted: message });
    }
    const username = args[0].replace(/^@/, '');
    if (!/^[\w-]{3,30}$/.test(username)) {
      return sock.sendMessage(chatId, { text: '❌ Invalid Pinterest username.' }, { quoted: message });
    }
    try {
      const html = await fetchHtml(`https://www.pinterest.com/${encodeURIComponent(username)}/`);
      const pick = (re) => { const m = html.match(re); return m ? decodeEntities(m[1]) : null; };
      const title = pick(/<title>([^<]+)<\/title>/);
      if (!title || /not found/i.test(title)) {
        return sock.sendMessage(chatId, { text: '❌ Pinterest user not found.' }, { quoted: message });
      }
      const caption = `📌 *Pinterest Profile Info*\n\n` +
        `👤 Name: ${pick(/"full_name":"([^"]+)"/) || title.replace(/\s*\(.*$/, '')}\n` +
        `🆔 Username: @${username}\n` +
        `📝 Bio: ${pick(/"about":"([^"]*)"/) || 'N/A'}\n` +
        `👥 Followers: ${fmtNum(pick(/"follower_count":(\d+)/))}\n` +
        `➡ Following: ${fmtNum(pick(/"following_count":(\d+)/))}\n` +
        `📌 Pins: ${fmtNum(pick(/"pin_count":(\d+)/))}\n\n` +
        `🔗 Profile URL: https://www.pinterest.com/${username}/`;
      const avatar = pick(/"image_xlarge_url":"([^"]+)"/) || pick(/"image_large_url":"([^"]+)"/);
      if (avatar) {
        await sock.sendMessage(chatId, { image: { url: avatar.replace(/\\\//g, '/') }, caption }, { quoted: message });
      } else {
        await sock.sendMessage(chatId, { text: caption }, { quoted: message });
      }
    } catch (err) {
      console.error('Pinterest plugin error:', err.message);
      await sock.sendMessage(chatId, { text: '❌ Failed to fetch Pinterest profile. Try again later.' }, { quoted: message });
    }
  }
};
