const { makeApkSearchHandler } = require('../lib/apkSearch');

// Aptoide-backed search; the previous discardapi backend is down (503).
module.exports = {
  command: 'sfile',
  aliases: ['sfl', 'sfileapk'],
  category: 'apks',
  description: 'Search APKs/files from SFile',
  usage: '.sfile <apk_name>',
  handler: makeApkSearchHandler('SFile')
};
