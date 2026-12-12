const { makeImageEffectHandler } = require('../lib/localImage');

// Local sharp transform; the previous discardapi backend is down (503).
module.exports = {
  command: 'grayscale',
  aliases: ['gray', 'grey'],
  category: 'tools',
  description: 'Convert an image to grayscale',
  usage: 'Reply to an image with .grayscale',
  handler: makeImageEffectHandler({
    label: 'Grayscale Image',
    emoji: '🖤',
    usageText: '🖤 *Grayscale Image*\n\nReply to an image to convert it to grayscale\n\nUsage:\n.grayscale',
    transform: (img) => img.grayscale()
  })
};
