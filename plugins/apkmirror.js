const { makeApkSearchHandler } = require('../lib/apkSearch');

// Aptoide-backed search; the previous discardapi backend is down (503).
module.exports = {
  command: 'apkmirror',
  aliases: ['apkmi', 'mirrorapk'],
  category: 'apks',
  description: 'Search APKs from APKMirror and download by reply',
  usage: '.apkmirror <apk_name>',
  handler: makeApkSearchHandler('APKMirror')
};
