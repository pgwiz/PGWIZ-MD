const { HTTP_TIMEOUT_LONG, envKey, missingKey } = require('../lib/apiUtils');

// Cheems meme image from shizoapi (root audit-verified alive; endpoint
// needs the owner's key, now read from the environment only).
module.exports = {
  command: 'meme',
  aliases: ['cheems', 'memes'],
  category: 'fun',
  description: 'Get a random cheems meme with buttons for another meme or joke',
  usage: '.meme',

  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;

    const apiKey = envKey('SHIZOAPI_KEY');
    if (!apiKey) {
      return missingKey(sock, chatId, message, '.meme', 'SHIZOAPI_KEY');
    }
    const axios = require('axios');

    try {
      const res = await axios.get('https://shizoapi.onrender.com/api/memes/cheems', {
        params: { apikey: apiKey },
        responseType: 'arraybuffer',
        timeout: HTTP_TIMEOUT_LONG
      });

      const contentType = String(res.headers?.['content-type'] || '').toLowerCase();
      if (!contentType.includes('image')) {
        return await sock.sendMessage(chatId, {
          text: '❌ The API did not return a valid image.'
        }, { quoted: message });
      }

      const buttons = [
        { buttonId: '.meme', buttonText: { displayText: '🎭 Another Meme' }, type: 1 },
        { buttonId: '.joke', buttonText: { displayText: '😄 Joke' }, type: 1 }
      ];

      await sock.sendMessage(chatId, {
        image: Buffer.from(res.data),
        caption: "🐕 > Here's your cheems meme!",
        buttons,
        headerType: 1
      }, { quoted: message });
    } catch (error) {
      console.error('Meme command error:', error.message);
      await sock.sendMessage(chatId, {
        text: '❌ Failed to fetch meme. Please try again later.'
      }, { quoted: message });
    }
  }
};
