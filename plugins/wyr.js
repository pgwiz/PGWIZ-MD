// Local question list (discardapi backend is down).
const QUESTIONS = [
  ['Always have to say everything on your mind', 'Never speak again'],
  ['Be able to fly', 'Be invisible'],
  ['Live without music', 'Live without TV/movies'],
  ['Always be 10 minutes late', 'Always be 20 minutes early'],
  ['Have unlimited money', 'Have unlimited time'],
  ['Fight one horse-sized duck', 'Fight 100 duck-sized horses'],
  ['Know the date of your death', 'Know the cause of your death'],
  ['Live in a treehouse', 'Live in a cave'],
  ['Give up your phone for a month', 'Give up showering for a month'],
  ['Be famous for something embarrassing', 'Never be recognised for your achievements'],
  ['Always have wet socks', 'Always have an itch you cannot scratch'],
  ['Travel 100 years into the past', 'Travel 100 years into the future'],
  ['Only whisper', 'Only shout'],
  ['Have fingers as long as legs', 'Have legs as short as fingers'],
  ['Eat the same meal every day', 'Never eat the same meal twice'],
  ['Be able to talk to animals', 'Speak every human language'],
  ['Lose all your photos', 'Lose all your contacts'],
  ['Always run everywhere', 'Always walk backwards'],
  ['Have a personal chef', 'Have a personal driver'],
  ['Live without the internet', 'Live without air conditioning/heating'],
];

module.exports = {
  command: 'wyr',
  aliases: ['wouldyourather'],
  category: 'quotes',
  description: 'Get a Would You Rather question',
  usage: '.wyr',

  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;
    const [opt1, opt2] = QUESTIONS[Math.floor(Math.random() * QUESTIONS.length)];
    await sock.sendMessage(chatId, {
      text: `🤔 *Would You Rather*\n\n◍ ${opt1}\n◍ ${opt2}`
    }, { quoted: message });
  }
};
