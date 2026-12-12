const { makeApkSearchHandler } = require('../lib/apkSearch');

// Aptoide-backed search; the previous discardapi backend is down (503).
module.exports = {
  command: 'hmod',
  aliases: ['hmods', 'happymod'],
  category: 'apks',
  description: 'Search APKs from HappyMod',
  usage: '.hmod <apk_name>',
  handler: makeApkSearchHandler('HappyMod')
};
