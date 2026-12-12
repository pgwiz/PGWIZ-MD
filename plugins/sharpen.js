const { makeImageEffectHandler } = require('../lib/localImage');

// Local sharp transform; the previous discardapi backend is down (503).
module.exports = {
  command: 'sharpen',
  aliases: ['sharp', 'clarity'],
  category: 'tools',
  description: 'Convert an image to sharpen',
  usage: 'Reply to an image with .sharpen',
  handler: makeImageEffectHandler({
    label: 'Sharpened Image',
    emoji: '🔪',
    usageText: '🔪 *Sharpen Image*\n\nReply to an image to sharpen it\n\nUsage:\n.sharpen',
    transform: (img) => img.sharpen({ sigma: 1.5 })
  })
};
