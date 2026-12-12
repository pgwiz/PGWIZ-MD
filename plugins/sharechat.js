const { mediaDownloader } = require('../lib/freeProviders');

// Free provider: public preview media (og:video/og:image) extracted from
// the page itself. The previous discardapi backend is down (503).
module.exports = {
  command: 'sharechat',
  aliases: ['sharechatdl', 'sharechatvideo'],
  category: 'download',
  description: 'Download video from ShareChat',
  usage: '.sharechat <ShareChat URL>',
  handler: mediaDownloader({ command: 'sharechat', label: 'ShareChat', stockFallback: false })
};
