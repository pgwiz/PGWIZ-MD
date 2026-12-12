// Local list; the previous third-party text API is unreliable/key-gated.
const ITEMS = [
  '🌙 Good night! May your dreams be sweet and your sleep be deep.',
  '✨ Wishing you a peaceful night and a bright tomorrow. Good night!',
  '🌌 The stars are out to watch over you. Sleep well!',
  '💤 Rest well, recharge, and wake up ready to shine. Good night!',
  '🌙 May the moonlight guide you to the sweetest dreams. Good night!',
  '⭐ Closing the day with gratitude. Sleep tight and dream big!',
  '🌠 Good night! Tomorrow is a new page waiting to be written.',
  '🛌 Time to rest your mind and body. Sweet dreams!'
];

module.exports = {
  command: 'goodnight',
  aliases: ['gn', 'night'],
  category: 'quotes',
  description: 'Send a random good night message',
  usage: '.goodnight',

  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;
    const item = ITEMS[Math.floor(Math.random() * ITEMS.length)];
    await sock.sendMessage(chatId, { text: '' + item }, { quoted: message });
  }
};
