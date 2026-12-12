// Local list; the previous third-party text API is unreliable/key-gated.
const ITEMS = [
  '🌹 A rose speaks of love silently, in a language known only to the heart.',
  '🌹 Like a rose, may your life be filled with fragrance and beauty. Happy Rose Day!',
  '🌹 Sending you a rose to brighten your day and remind you that you are loved.',
  '🌹 Roses are red, violets are blue, this little rose is just for you.',
  '🌹 May your day bloom with happiness, just like a rose in spring.',
  '🌹 A single rose can be my garden; a single friend, my world. — Leo Buscaglia',
  '🌹 Wherever you go, go with all your heart, and take this rose with you.',
  '🌹 Life is like a rose: beautiful, but watch out for the thorns.'
];

module.exports = {
  command: 'roseday',
  aliases: ['rose', 'rosequote'],
  category: 'quotes',
  description: 'Get a random Rose Day message/quote',
  usage: '.roseday',

  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;
    const item = ITEMS[Math.floor(Math.random() * ITEMS.length)];
    await sock.sendMessage(chatId, { text: '' + item }, { quoted: message });
  }
};
