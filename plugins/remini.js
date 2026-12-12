const { downloadQuotedImage } = require('../lib/localImage');
const { HTTP_TIMEOUT_LONG } = require('../lib/apiUtils');

// Local enhancement with sharp (upscale + normalize + sharpen); the
// previous princetechn Remini backend is dead (connection closed). This is
// a conventional enhance, not AI super-resolution.
module.exports = {
  command: 'remini',
  aliases: ['enhance', 'upscale'],
  category: 'tools',
  description: 'Enhance an image (local upscale + sharpen)',
  usage: '.remini <image_url> or reply to an image with .remini',

  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;

    try {
      let buffer = null;
      const urlArg = (args || []).join(' ').trim();

      if (urlArg) {
        let parsed;
        try {
          parsed = new URL(urlArg);
          if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('bad protocol');
        } catch {
          return sock.sendMessage(chatId, {
            text: '❌ Invalid URL provided.\n\nUsage: `.remini https://example.com/image.jpg`'
          }, { quoted: message });
        }
        const axios = require('axios');
        const res = await axios.get(urlArg, {
          responseType: 'arraybuffer',
          timeout: HTTP_TIMEOUT_LONG,
          maxContentLength: 20 * 1024 * 1024,
          headers: { 'User-Agent': 'Mozilla/5.0' }
        });
        buffer = Buffer.from(res.data);
      } else {
        buffer = await downloadQuotedImage(message);
        if (!buffer) {
          return sock.sendMessage(chatId, {
            text: '📸 *Image Enhancement Command*\n\nUsage:\n• `.remini <image_url>`\n• Reply to an image with `.remini`\n• Send image with `.remini`\n\nExample: `.remini https://example.com/image.jpg`'
          }, { quoted: message });
        }
      }

      const sharp = require('sharp');
      const metadata = await sharp(buffer).metadata();
      const targetWidth = Math.min((metadata.width || 512) * 2, 2048);
      const enhanced = await sharp(buffer)
        .rotate()
        .resize({ width: targetWidth, withoutEnlargement: false, kernel: 'lanczos3' })
        .normalize()
        .modulate({ saturation: 1.08 })
        .sharpen({ sigma: 1.2 })
        .jpeg({ quality: 92 })
        .toBuffer();

      await sock.sendMessage(chatId, {
        image: enhanced,
        caption: '✨ *Image enhanced successfully!*'
      }, { quoted: message });
    } catch (error) {
      console.error('Remini error:', error.message);
      await sock.sendMessage(chatId, {
        text: '❌ Failed to enhance image. Make sure it is a valid image and try again.'
      }, { quoted: message });
    }
  }
};
