'use strict';
const { fetchTts, checkCooldown, MAX_TTS_CHARS } = require('../lib/aiProviders');

// Google TTS rejects long input (400 at ~500 chars), so text is chunked
// to <=180 chars per request and the MP3 parts concatenated.
module.exports = {
  command: 'tts',
  aliases: ['texttospeech', 'say', 'speak'],
  category: 'tools',
  description: 'Convert text to speech (chunked, up to 1500 chars)',
  usage: '.tts <text> [lang] or reply to a message with .tts',

  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;
    const senderId = context.senderId || message.key.participant || chatId;
    let text = args.join(' ').trim();
    let lang = 'en';
    const q = message.message?.extendedTextMessage?.contextInfo?.quotedMessage;
    const quotedText = q?.conversation || q?.extendedTextMessage?.text ||
      q?.imageMessage?.caption || q?.videoMessage?.caption;

    if (!text && quotedText) {
      text = quotedText;
    } else if (text && args.length > 1 && /^[a-z]{2}(-[a-z]{2})?$/i.test(args[args.length - 1])) {
      lang = args[args.length - 1].toLowerCase();
      text = args.slice(0, -1).join(' ').trim();
    }
    if (!text) {
      return sock.sendMessage(chatId, {
        text: '🗣️ *Text to Speech*\n\n• `.tts Hello, how are you?`\n• `.tts Bonjour fr`\n• Reply to a message with `.tts`'
      }, { quoted: message });
    }
    const wait = checkCooldown(`tts:${senderId}`, 8000);
    if (wait) {
      return sock.sendMessage(chatId, { text: `⏳ Slow down — try again in ${wait}s.` }, { quoted: message });
    }
    try {
      await sock.sendMessage(chatId, { react: { text: '🗣️', key: message.key } }).catch(() => {});
      const audio = await fetchTts(text.slice(0, MAX_TTS_CHARS), lang);
      await sock.sendMessage(chatId, {
        audio, mimetype: 'audio/mp4', ptt: true
      }, { quoted: message });
    } catch (err) {
      await sock.sendMessage(chatId, {
        text: `❌ *TTS error:* ${err.message}`
      }, { quoted: message });
    }
  }
};
