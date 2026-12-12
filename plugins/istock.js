const { mediaDownloader } = require('../lib/freeProviders');

// Free provider: public preview media (og:video/og:image) extracted from
// the page itself, with a free Openverse CC match when the stock site blocks bots. The previous discardapi backend is down (503).
module.exports = {
  command: 'istock',
  aliases: ['istockdl', 'istockdownload'],
  category: 'download',
  description: 'Download image or video from iStock URL',
  usage: '.istock <iStock URL>',
  handler: mediaDownloader({ command: 'istock', label: 'iStock', stockFallback: true })
};
