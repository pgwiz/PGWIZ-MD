const { mediaDownloader } = require('../lib/freeProviders');

// Free provider: public preview media (og:video/og:image) extracted from
// the page itself, with a free Openverse CC match when the stock site blocks bots. The previous discardapi backend is down (503).
module.exports = {
  command: 'vidsplay',
  aliases: ['vidsplaydl', 'vidsplayvideo'],
  category: 'download',
  description: 'Download video and thumbnail from Vidsplay',
  usage: '.vidsplay <Vidsplay URL>',
  handler: mediaDownloader({ command: 'vidsplay', label: 'Vidsplay', stockFallback: true })
};
