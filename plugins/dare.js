// Local list; the previous third-party text API is unreliable/key-gated.
const ITEMS = [
  'Do 20 push-ups right now.',
  'Send the last photo in your gallery to the group.',
  'Speak in an accent for the next 10 minutes.',
  'Let the group pick your profile picture for a day.',
  'Sing the chorus of your favourite song as a voice note.',
  'Text your best friend a random compliment.',
  'Do your best impression of someone in this group.',
  'Hold an ice cube in your hand until it melts.',
  'Dance for one minute without music.',
  'Let someone in the group write your status for today.',
  'Speak only in questions for the next 5 minutes.',
  'Try to juggle three objects and send proof.'
];

module.exports = {
  command: 'dare',
  aliases: ['truthordare', 'challenge'],
  category: 'games',
  description: 'Get a random dare',
  usage: '.dare',

  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;
    const item = ITEMS[Math.floor(Math.random() * ITEMS.length)];
    await sock.sendMessage(chatId, { text: '' + item }, { quoted: message });
  }
};
