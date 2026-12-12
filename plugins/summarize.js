'use strict';
const { summarizeText, checkCooldown } = require('../lib/aiProviders');

module.exports = {
  command: 'summarize',
  aliases: ['summary', 'tldr'],
  category: 'ai',
  description: 'Summarize text or a replied-to message (free AI)',
  usage: '.summarize <text> or reply to a message with .summarize',

  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;
    const senderId = context.senderId || message.key.participant || chatId;
    let text = args.join(' ').trim();
    if (!text) {
      const q = message.message?.extendedTextMessage?.contextInfo?.quotedMessage;
      text = q?.conversation || q?.extendedTextMessage?.text ||
        q?.imageMessage?.caption || q?.videoMessage?.caption || '';
    }
    if (!text || text.length < 80) {
      return sock.sendMessage(chatId, {
        text: '📝 *Summarize*\n\nGive me a longer text, or reply to a long message with `.summarize`.'
      }, { quoted: message });
    }
    const wait = checkCooldown(`summarize:${senderId}`, 10000);
    if (wait) {
      return sock.sendMessage(chatId, { text: `⏳ Slow down — try again in ${wait}s.` }, { quoted: message });
    }
    try {
      await sock.sendMessage(chatId, { react: { text: '📝', key: message.key } }).catch(() => {});
      const result = await summarizeText(text);
      await sock.sendMessage(chatId, {
        text: `📝 *Summary*\n\n${result.text}\n\n> ⚡ ${result.provider}`
      }, { quoted: message });
    } catch (err) {
      await sock.sendMessage(chatId, {
        text: `❌ *Summarize error:* ${err.message}`
      }, { quoted: message });
    }
  }
};
