const { mediaDownloader } = require('../lib/freeProviders');

// Free provider: public preview media (og:video/og:image) extracted from
// the page itself, with a free Openverse CC match when the stock site blocks bots. The previous discardapi backend is down (503).
module.exports = {
  command: 'alamy',
  aliases: ['alamydl', 'alamydownload'],
  category: 'download',
  description: 'Download image or video from Alamy URL',
  usage: '.alamy <Alamy URL>',
  handler: mediaDownloader({ command: 'alamy', label: 'Alamy', stockFallback: true })
};
