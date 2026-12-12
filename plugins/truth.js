// Local list; the previous third-party text API is unreliable/key-gated.
const ITEMS = [
  'What is the most embarrassing thing that has ever happened to you?',
  'What is a secret you have never told anyone?',
  'Who was your first crush?',
  'What is the biggest lie you have ever told?',
  'What is your most irrational fear?',
  'If you could swap lives with anyone for a day, who would it be?',
  'What is the worst gift you have ever received?',
  'Have you ever pretended to be sick to skip something? What was it?',
  'What is something you are glad your family does not know about you?',
  'What is the strangest dream you can remember?',
  'Who in this group would you call first in an emergency, and why?',
  'What is a habit you wish you could break?'
];

module.exports = {
  command: 'truth',
  aliases: ['truthdare'],
  category: 'games',
  description: 'Get a random truth',
  usage: '.truth',

  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;
    const item = ITEMS[Math.floor(Math.random() * ITEMS.length)];
    await sock.sendMessage(chatId, { text: '' + item }, { quoted: message });
  }
};
