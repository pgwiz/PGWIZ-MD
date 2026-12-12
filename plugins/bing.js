const { HTTP_TIMEOUT } = require('../lib/apiUtils');

// DuckDuckGo Instant Answer API (free, no key); the previous discardapi
// Bing backend is down (503). Note: this returns an instant answer /
// summary plus related topics, not a full ranked web-results list.
module.exports = {
  command: 'bing',
  aliases: ['bingsearch'],
  category: 'search',
  description: 'Search something on Bing',
  usage: '.bing <query>',

  async handler(sock, message, args, context = {}) {
    const axios = require('axios');
    const chatId = context.chatId || message.key.remoteJid;
    const query = args?.join(' ')?.trim();
    if (!query) {
      return await sock.sendMessage(chatId, { text: '*Please provide something to search.*\nExample: .bing Pakistan' }, { quoted: message });
    }

    try {
      const { data } = await axios.get('https://api.duckduckgo.com/', {
        params: { q: query, format: 'json', no_html: 1, skip_disambig: 1 },
        timeout: HTTP_TIMEOUT,
        headers: { 'User-Agent': 'PGWIZ-MD/5.2 (WhatsApp bot; search command)' }
      });

      const related = [];
      const collect = (topics) => {
        for (const topic of topics || []) {
          if (topic.Topics) collect(topic.Topics);
          else if (topic.FirstURL && topic.Text) related.push(topic);
        }
      };
      collect(data.RelatedTopics);

      const answer = typeof data.Answer === 'string' ? data.Answer : '';
      const abstract = data.AbstractText || '';

      if (!answer && !abstract && related.length === 0) {
        return await sock.sendMessage(chatId, {
          text: `❌ No instant answer found for *${query}*.\nTry a more specific topic, or use .wiki ${query}`
        }, { quoted: message });
      }

      let text = `🔍 *Search Results for:* ${query}\n`;
      if (data.Heading) text += `\n📌 *${data.Heading}*`;
      if (abstract) text += `\n${abstract}`;
      if (data.AbstractURL) text += `\n🔗 ${data.AbstractURL}`;
      if (answer) text += `\n\n💡 ${answer}`;
      if (related.length) {
        text += '\n\n*Related:*\n' + related.slice(0, 5)
          .map((r, i) => `「 ${i + 1} 」 ${r.Text}\n🔗 ${r.FirstURL}`)
          .join('\n\n');
      }

      await sock.sendMessage(chatId, { text }, { quoted: message });
    } catch (error) {
      console.error('Search plugin error:', error.message);
      await sock.sendMessage(chatId, { text: '❌ Failed to fetch search results.' }, { quoted: message });
    }
  }
};
