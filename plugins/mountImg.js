const { makeCategoryImageHandler } = require('../lib/categoryImage');

// LoremFlickr keyword image; the previous discardapi backend is down (503).
module.exports = {
  command: 'mountain',
  aliases: ['mountains', 'mountainimg'],
  category: 'images',
  description: 'Get a random mountain image',
  usage: '.mountain',
  handler: makeCategoryImageHandler({ keyword: 'mountain', caption: '🏔️ Mountain Image' })
};
