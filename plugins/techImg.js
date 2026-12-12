const { makeCategoryImageHandler } = require('../lib/categoryImage');

// LoremFlickr keyword image; the previous discardapi backend is down (503).
module.exports = {
  command: 'tech',
  aliases: ['technology', 'techimg'],
  category: 'images',
  description: 'Get a random tech image',
  usage: '.tech',
  handler: makeCategoryImageHandler({ keyword: 'technology', caption: '💡 Tech Image' })
};
