'use strict';
const { chatText, chatMemory, checkCooldown } = require('../lib/aiProviders');

// Free providers only (Pollinations -> AI Horde). The old paid
// OpenAI/DeepSeek/Gemini key paths were removed 2026-12-12; the model
// aliases remain as style hints, and the reply names the real provider.
const STYLE = {
  deepseek: 'You are a helpful coding and reasoning assistant. Be precise.',
  claude: 'You are a thoughtful, careful assistant. Explain clearly.',
  copilot: 'You are a helpful assistant. Be practical and brief.'
};

module.exports = {
  command: 'ai',
  aliases: ['gpt', 'gemini', 'deepseek', 'claude', 'copilot', 'chat', 'ask'],
  category: 'ai',
  description: 'Ask AI (free providers) with per-chat conversation memory',
  usage: '.ai <prompt> | .ai reset',

  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;
    const senderId = context.senderId || message.key.participant || chatId;
    const memoryKey = `${chatId}_${senderId}`;
    const invoked = (context.invokedCmd || context.command || 'ai').toLowerCase();
    const rawQuery = args.join(' ').trim();
    const prefix = context.usedPrefix || '.';

    if (/^(reset|clear)$/i.test(rawQuery)) {
      chatMemory.clear(memoryKey);
      return sock.sendMessage(chatId, {
        text: '🧹 *AI conversation memory reset.* Starting fresh.'
      }, { quoted: message });
    }
    if (!rawQuery) {
      return sock.sendMessage(chatId, {
        text: `🤖 *AI Assistant (free)*\n\n• *${prefix}ai <question>*\n` +
          `• *${prefix}summarize <text>* (or reply to a message)\n` +
          `• *${prefix}imagine <prompt>* — AI image\n` +
          `• *${prefix}ai reset* — clear conversation memory`
      }, { quoted: message });
    }
    const wait = checkCooldown(`ai:${senderId}`, 8000);
    if (wait) {
      return sock.sendMessage(chatId, {
        text: `⏳ Slow down — try again in ${wait}s.`
      }, { quoted: message });
    }
    try {
      await sock.sendMessage(chatId, { react: { text: '🧠', key: message.key } }).catch(() => {});
      const history = chatMemory.get(memoryKey);
      const result = await chatText(rawQuery, { history, system: STYLE[invoked] });
      chatMemory.push(memoryKey, rawQuery, result.text);
      await sock.sendMessage(chatId, {
        text: `🤖 ${result.text}\n\n> ⚡ ${result.provider}`
      }, { quoted: message });
      await sock.sendMessage(chatId, { react: { text: '✅', key: message.key } }).catch(() => {});
    } catch (err) {
      await sock.sendMessage(chatId, { react: { text: '❌', key: message.key } }).catch(() => {});
      await sock.sendMessage(chatId, {
        text: `❌ *AI error:* ${err.message}`
      }, { quoted: message });
    }
  }
};
