const { makeCategoryImageHandler } = require('../lib/categoryImage');

// LoremFlickr keyword image; the previous discardapi backend is down (503).
module.exports = {
  command: 'coding',
  aliases: ['codingimg', 'programming', 'programmingimg'],
  category: 'images',
  description: 'Get a random programming image',
  usage: '.coding',
  handler: makeCategoryImageHandler({ keyword: 'programming,code', caption: '💻 Programming Image' })
};
