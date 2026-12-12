const { HTTP_TIMEOUT } = require('../lib/apiUtils');

// icanhazdadjoke (audit-verified alive) with a local fallback list; the
// previous discardapi general-joke backend is down (503).
const LOCAL_JOKES = [
  "Why don't scientists trust atoms? Because they make up everything!",
  "Why did the scarecrow win an award? Because he was outstanding in his field!",
  "I told my computer I needed a break, and now it won't stop sending me KitKat ads.",
  "Why don't skeletons fight each other? They don't have the guts.",
  "What do you call a fish without eyes? A fsh.",
  "Why did the math book look so sad? Because it had too many problems.",
  "How does a penguin build its house? Igloos it together.",
  "Why did the bicycle fall over? Because it was two-tired.",
];

module.exports = {
  command: 'joke',
  aliases: ['jokes', 'funny', 'joke2', 'jokes2', 'funny2', 'dadjoke'],
  category: 'fun',
  description: 'Get a random joke',
  usage: '.joke [dad|general]',

  async handler(sock, message, args, context = {}) {
    const axios = require('axios');
    const chatId = context.chatId || message.key.remoteJid;
    const arg0 = (args[0] || '').toLowerCase().trim();
    const prefersGeneral = arg0 === 'general';

    async function fetchDadJoke() {
      const res = await axios.get('https://icanhazdadjoke.com/', {
        headers: { Accept: 'application/json', 'User-Agent': 'PGWIZ-MD/5.2 (WhatsApp bot; joke command)' },
        timeout: HTTP_TIMEOUT
      });
      if (!res.data?.joke) throw new Error('Empty dad joke');
      return `😂 ${res.data.joke}`;
    }

    let jokeText;
    if (prefersGeneral) {
      jokeText = `😂 *Joke*\n\n${LOCAL_JOKES[Math.floor(Math.random() * LOCAL_JOKES.length)]}`;
    } else {
      try {
        jokeText = await fetchDadJoke();
      } catch (e) {
        jokeText = `😂 ${LOCAL_JOKES[Math.floor(Math.random() * LOCAL_JOKES.length)]}`;
      }
    }

    await sock.sendMessage(chatId, { text: jokeText }, { quoted: message });
  }
};
