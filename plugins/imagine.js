'use strict';
const { generateImage, checkCooldown } = require('../lib/aiProviders');

// Free providers only: Pollinations -> AI Horde (anonymous).
module.exports = {
  command: 'imagine',
  aliases: ['imagen', 'imagine2', 'aiimage', 'draw', 'genimage', 'dalle', 'flux'],
  category: 'ai',
  description: 'Generate an AI image (free providers)',
  usage: '.imagine <prompt>',

  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;
    const senderId = context.senderId || message.key.participant || chatId;
    const prompt = args.join(' ').trim();
    if (!prompt) {
      return sock.sendMessage(chatId, {
        text: '🎨 *AI Image Generator*\n\n*Usage:* `.imagine a cyberpunk city at night, neon lights`'
      }, { quoted: message });
    }
    const wait = checkCooldown(`imagine:${senderId}`, 20000);
    if (wait) {
      return sock.sendMessage(chatId, { text: `⏳ Slow down — try again in ${wait}s.` }, { quoted: message });
    }
    try {
      await sock.sendMessage(chatId, { react: { text: '🎨', key: message.key } }).catch(() => {});
      const { buffer, provider } = await generateImage(prompt);
      await sock.sendMessage(chatId, {
        image: buffer,
        caption: `✨ *Prompt:* ${prompt}\n> 🎨 ${provider}`
      }, { quoted: message });
      await sock.sendMessage(chatId, { react: { text: '✅', key: message.key } }).catch(() => {});
    } catch (err) {
      await sock.sendMessage(chatId, {
        text: `❌ *Image error:* ${err.message}`
      }, { quoted: message });
    }
  }
};
