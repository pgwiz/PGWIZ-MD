const { mediaDownloader } = require('../lib/freeProviders');

// Free provider: public preview media (og:video/og:image) extracted from
// the page itself. The previous discardapi backend is down (503).
module.exports = {
  command: 'snapchat',
  aliases: ['scspot', 'snapdl'],
  category: 'download',
  description: 'Download media (video or image) from Snapchat Spotlight URL',
  usage: '.snapchat <Snapchat URL>',
  handler: mediaDownloader({ command: 'snapchat', label: 'Snapchat', stockFallback: false })
};
