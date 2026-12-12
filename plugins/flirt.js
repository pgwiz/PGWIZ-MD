// Local list; the previous third-party text API is unreliable/key-gated.
const ITEMS = [
  'Are you a magician? Because whenever I look at you, everyone else disappears.',
  'Do you have a map? I keep getting lost in your eyes.',
  "Is your name Google? Because you have everything I've been searching for.",
  "Are you made of copper and tellurium? Because you're Cu-Te.",
  "If you were a vegetable, you'd be a cute-cumber.",
  'Do you believe in love at first sight, or should I walk by again?',
  "Are you a parking ticket? Because you've got 'fine' written all over you.",
  'Is it hot in here, or is it just you?',
  'Do you have a Band-Aid? Because I just scraped my knee falling for you.',
  'Are you French? Because Eiffel for you.',
  "If kisses were snowflakes, I'd send you a blizzard.",
  "You're so sweet, you put sugar out of business."
];

module.exports = {
  command: 'flirt',
  aliases: ['flirty', 'pickuplines'],
  category: 'fun',
  description: 'Get a random flirt message',
  usage: '.flirt',

  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;
    const item = ITEMS[Math.floor(Math.random() * ITEMS.length)];
    await sock.sendMessage(chatId, { text: '' + item }, { quoted: message });
  }
};
