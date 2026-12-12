const { makeCategoryImageHandler } = require('../lib/categoryImage');

// LoremFlickr keyword image; the previous discardapi backend is down (503).
module.exports = {
  command: 'islamic',
  aliases: ['islampic', 'muslimpic'],
  category: 'images',
  description: 'Get a random Islamic image',
  usage: '.islamic',
  handler: makeCategoryImageHandler({ keyword: 'islamic,mosque', caption: '🕌 Islamic Image' })
};
