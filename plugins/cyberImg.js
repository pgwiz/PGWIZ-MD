const { makeCategoryImageHandler } = require('../lib/categoryImage');

// LoremFlickr keyword image; the previous discardapi backend is down (503).
module.exports = {
  command: 'cyberimg',
  aliases: ['cyber', 'cyberspace'],
  category: 'images',
  description: 'Get a random cyberspace image',
  usage: '.cyberimg',
  handler: makeCategoryImageHandler({ keyword: 'cyber,technology', caption: '🌐 Cyberspace Image' })
};
