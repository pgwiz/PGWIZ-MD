'use strict';
const { transcribeAudio, describeImage } = require('../lib/mediaAi');
const { chatText, checkCooldown } = require('../lib/aiProviders');

async function downloadMedia(mediaMessage, type) {
  const { downloadContentFromMessage } = require('../lib/baileys/loader');
  const stream = await downloadContentFromMessage(mediaMessage, type);
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function quoted(message) {
  return message.message?.extendedTextMessage?.contextInfo?.quotedMessage || null;
}

module.exports = {
  command: 'transcribe',
  aliases: ['stt', 'voiceai', 'describe', 'vision', 'whatisthis'],
  category: 'ai',
  description: 'Transcribe a voice note / describe an image (free AI)',
  usage: 'Reply to a voice note with .transcribe [reply] · reply to an image with .describe [question]',

  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;
    const senderId = context.senderId || message.key.participant || chatId;
    const invoked = (context.invokedCmd || context.command || 'transcribe').toLowerCase();
    const send = text => sock.sendMessage(chatId, { text }, { quoted: message });
    const q = quoted(message);
    const isVision = ['describe', 'vision', 'whatisthis'].includes(invoked);

    const wait = checkCooldown(`mediaai:${senderId}`, 15000);
    if (wait) return send(`⏳ Slow down — try again in ${wait}s.`);

    try {
      if (isVision) {
        const img = q?.imageMessage || message.message?.imageMessage;
        if (!img) return send('🖼️ Reply to an image with `.describe` (add a question after it if you like).');
        await sock.sendMessage(chatId, { react: { text: '👁️', key: message.key } }).catch(() => {});
        const buffer = await downloadMedia(img, 'image');
        const result = await describeImage(buffer, {
          mime: img.mimetype || 'image/jpeg',
          question: args.join(' ').trim() || undefined
        });
        return send(`🖼️ ${result.text}\n\n> ⚡ ${result.provider}`);
      }

      const audio = q?.audioMessage || message.message?.audioMessage;
      if (!audio) return send('🎙️ Reply to a voice note with `.transcribe` — add `reply` to also get an AI answer.');
      await sock.sendMessage(chatId, { react: { text: '🎙️', key: message.key } }).catch(() => {});
      const buffer = await downloadMedia(audio, 'audio');
      const ext = (audio.mimetype || '').includes('mp4') ? 'm4a'
        : (audio.mimetype || '').includes('mpeg') ? 'mp3' : 'ogg';
      const result = await transcribeAudio(buffer, { filename: `voice.${ext}` });
      let text = `🎙️ *Transcript*\n\n${result.text}\n\n> ⚡ ${result.provider}`;
      if (/^reply$/i.test(args[0] || '')) {
        const answer = await chatText(result.text);
        text += `\n\n🤖 ${answer.text}\n\n> ⚡ ${answer.provider}`;
      }
      return send(text);
    } catch (err) {
      return send(`❌ *Media AI error:* ${err.message}`);
    }
  }
};
