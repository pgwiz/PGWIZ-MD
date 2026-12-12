module.exports = {
  command: 'reverse',
  aliases: ['revt', 'reversetext'],
  category: 'tools',
  description: 'Reverse any text',
  usage: '.reverse <text>',

  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;
    const textToReverse = args?.join(' ')?.trim();

    if (!textToReverse) {
      return await sock.sendMessage(chatId, { text: 'Please provide text to reverse.\nExample: .reverse Hello World' }, { quoted: message });
    }

    // Local implementation (discardapi backend is down). Spread iterates by
    // code point so emoji/surrogate pairs are not torn apart.
    const reversed = [...textToReverse].reverse().join('');
    await sock.sendMessage(chatId, { text: `*Reversed:* ${reversed}` }, { quoted: message });
  }
};
