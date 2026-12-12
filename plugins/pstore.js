const { makeApkSearchHandler } = require('../lib/apkSearch');

// Aptoide-backed search; the previous discardapi backend is down (503).
module.exports = {
  command: 'pstore',
  aliases: ['playstore'],
  category: 'apks',
  description: 'Search apps on Play Store and get app details',
  usage: '.pstore <apk_name>',
  handler: makeApkSearchHandler('Play Store')
};
