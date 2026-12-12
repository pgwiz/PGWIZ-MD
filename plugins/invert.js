const { makeImageEffectHandler } = require('../lib/localImage');

// Local sharp transform; the previous discardapi backend is down (503).
module.exports = {
  command: 'invert',
  aliases: ['negative'],
  category: 'tools',
  description: 'Convert an image to negative',
  usage: 'Reply to an image with .invert',
  handler: makeImageEffectHandler({
    label: 'Negative Image',
    emoji: '🌑',
    usageText: '🌑 *Negative Image*\n\nReply to an image to invert its colours\n\nUsage:\n.invert',
    transform: (img) => img.negate({ alpha: false })
  })
};
