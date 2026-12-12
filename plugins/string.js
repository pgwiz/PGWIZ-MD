module.exports = {
  command: 'string',
  aliases: ['textinfo', 'textstats'],
  category: 'info',
  description: 'Get detailed info about a text string',
  usage: '.string <text>',

  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;
    const textInput = args?.join(' ')?.trim();

    if (!textInput) {
      return await sock.sendMessage(chatId, { text: '*Provide some text to analyze.*\nExample: .string What is AI' }, { quoted: message });
    }

    // Local implementation (discardapi backend is down).
    const letters = (textInput.match(/\p{L}/gu) || []).length;
    const digits = (textInput.match(/\p{N}/gu) || []).length;
    const words = textInput.split(/\s+/).filter(Boolean).length;
    const reply =
      `📝 *Text Analysis*\n\n` +
      `✏️ Text: ${textInput}\n` +
      `🔠 Letters: ${letters}\n` +
      `🔢 Digits: ${digits}\n` +
      `🔣 Characters (including spaces): ${[...textInput].length}\n` +
      `📄 Words: ${words}\n\n` +
      `💡 Tip: Keep your text concise for better readability!`;

    await sock.sendMessage(chatId, { text: reply }, { quoted: message });
  }
};
