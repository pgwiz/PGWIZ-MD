const { makeApkSearchHandler } = require('../lib/apkSearch');

// Aptoide-backed search; the previous discardapi backend is down (503).
module.exports = {
  command: 'apkpure',
  aliases: ['apkpur', 'pureapk'],
  category: 'apks',
  description: 'Search APKs from APKPure and get download link',
  usage: '.apkpure <apk_name>',
  handler: makeApkSearchHandler('APKPure')
};
