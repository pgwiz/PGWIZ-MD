const { mediaDownloader } = require('../lib/freeProviders');

// Free provider: public preview media (og:video/og:image) extracted from
// the page itself. The previous discardapi backend is down (503).
module.exports = {
  command: 'snack',
  aliases: ['snackvideo', 'snackdl'],
  category: 'download',
  description: 'Download media (video or image) from SnackVideo URL',
  usage: '.snack <SnackVideo URL>',
  handler: mediaDownloader({ command: 'snack', label: 'SnackVideo', stockFallback: false })
};
