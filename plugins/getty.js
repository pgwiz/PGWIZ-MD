const { mediaDownloader } = require('../lib/freeProviders');

// Free provider: public preview media (og:video/og:image) extracted from
// the page itself, with a free Openverse CC match when the stock site blocks bots. The previous discardapi backend is down (503).
module.exports = {
  command: 'getty',
  aliases: ['gettyvideo', 'gettydl'],
  category: 'download',
  description: 'Download video or image from Getty Images',
  usage: '.getty <Getty URL>',
  handler: mediaDownloader({ command: 'getty', label: 'Getty Images', stockFallback: true })
};
