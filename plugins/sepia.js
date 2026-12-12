const { makeImageEffectHandler } = require('../lib/localImage');

// Local sharp transform; the previous discardapi backend is down (503).
module.exports = {
  command: 'sepia',
  aliases: ['vintage'],
  category: 'tools',
  description: 'Convert an image to sepia',
  usage: 'Reply to an image with .sepia',
  handler: makeImageEffectHandler({
    label: 'Sepia Image',
    emoji: '📜',
    usageText: '📜 *Sepia Image*\n\nReply to an image to apply a sepia tone\n\nUsage:\n.sepia',
    transform: (img) => img.recomb([[0.393, 0.769, 0.189], [0.349, 0.686, 0.168], [0.272, 0.534, 0.131]])
  })
};
