const { makeApkSearchHandler } = require('../lib/apkSearch');

// Aptoide-backed search; the previous discardapi backend is down (503).
module.exports = {
  command: 'android',
  aliases: ['an1', 'an1apk'],
  category: 'apks',
  description: 'Search APKs and download by reply',
  usage: '.android <apk_name>',
  handler: makeApkSearchHandler('Android')
};
