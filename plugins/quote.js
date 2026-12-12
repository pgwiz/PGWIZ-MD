// Local list; the previous third-party text API is unreliable/key-gated.
const ITEMS = [
  'The best way to predict the future is to invent it. — Alan Kay',
  "Whether you think you can or you think you can't, you're right. — Henry Ford",
  "It always seems impossible until it's done. — Nelson Mandela",
  'The only way to do great work is to love what you do. — Steve Jobs',
  'In the middle of difficulty lies opportunity. — Albert Einstein',
  'What you get by achieving your goals is not as important as what you become by achieving your goals. — Zig Ziglar',
  'Success is not final, failure is not fatal: it is the courage to continue that counts. — Winston Churchill',
  'The future belongs to those who believe in the beauty of their dreams. — Eleanor Roosevelt',
  'It is never too late to be what you might have been. — George Eliot',
  'Do what you can, with what you have, where you are. — Theodore Roosevelt',
  "Believe you can and you're halfway there. — Theodore Roosevelt",
  'The harder I work, the luckier I get. — Samuel Goldwyn',
  "Don't watch the clock; do what it does. Keep going. — Sam Levenson",
  "Everything you've ever wanted is on the other side of fear. — George Addair",
  'Hardships often prepare ordinary people for an extraordinary destiny. — C.S. Lewis',
  "Your limitation—it's only your imagination.",
  'Push yourself, because no one else is going to do it for you.',
  'Great things never come from comfort zones.',
  'Dream it. Wish it. Do it.',
  "Success doesn't just find you. You have to go out and get it."
];

module.exports = {
  command: 'quote',
  aliases: ['quotes', 'quotetext', 'quote2', 'quotes2', 'randomquote', 'inspirational'],
  category: 'quotes',
  description: 'Get a random inspirational quote',
  usage: '.quote',

  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;
    const item = ITEMS[Math.floor(Math.random() * ITEMS.length)];
    await sock.sendMessage(chatId, { text: '💬 *Random Quote*\n\n' + item }, { quoted: message });
  }
};
