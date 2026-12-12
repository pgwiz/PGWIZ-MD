'use strict';
/**
 * Local image transforms with sharp (already a dependency), replacing the
 * dead discardapi image endpoints. No upload to any third party.
 */
async function downloadQuotedImage(message) {
  const quoted = message.message?.extendedTextMessage?.contextInfo?.quotedMessage;
  const imageMessage = quoted?.imageMessage || message.message?.imageMessage;
  if (!imageMessage) return null;
  const { downloadContentFromMessage } = require('@whiskeysockets/baileys');
  const stream = await downloadContentFromMessage(imageMessage, 'image');
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks);
}

/**
 * Build a handler that applies `transform(sharpInstance)` to a replied-to
 * image and sends the result. `transform` receives a sharp pipeline and
 * returns it (or a promise of a Buffer).
 */
function makeImageEffectHandler({ label, emoji, usageText, transform }) {
  return async function handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;
    try {
      const buffer = await downloadQuotedImage(message);
      if (!buffer) {
        return await sock.sendMessage(chatId, { text: usageText }, { quoted: message });
      }
      await sock.sendMessage(chatId, { react: { text: '🔄', key: message.key } });
      const sharp = require('sharp');
      const result = await transform(sharp(buffer).rotate());
      const output = Buffer.isBuffer(result) ? result : await result.jpeg({ quality: 90 }).toBuffer();
      await sock.sendMessage(chatId, {
        image: output,
        caption: `${emoji} *${label}*`
      }, { quoted: message });
    } catch (err) {
      console.error(`${label} plugin error:`, err);
      await sock.sendMessage(chatId, {
        text: `❌ Failed to process the image. Make sure you replied to a valid image and try again.`
      }, { quoted: message });
    }
  };
}

module.exports = { downloadQuotedImage, makeImageEffectHandler };
