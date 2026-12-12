'use strict';
/**
 * Random category images from LoremFlickr (keyword-matched Creative Commons
 * photos, no API key), replacing the dead discardapi image endpoints and the
 * deleted GLOBAL-XMD category JSONs. Verified alive Dec 2026.
 */
const { HTTP_TIMEOUT_LONG } = require('./apiUtils');

function categoryImageUrl(keyword, width = 1024, height = 768) {
  const lock = Math.floor(Math.random() * 100000);
  return `https://loremflickr.com/${width}/${height}/${encodeURIComponent(keyword)}?lock=${lock}`;
}

async function fetchCategoryImage(keyword) {
  const axios = require('axios');
  const res = await axios.get(categoryImageUrl(keyword), {
    responseType: 'arraybuffer',
    timeout: HTTP_TIMEOUT_LONG,
    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
  });
  const contentType = String(res.headers?.['content-type'] || '').toLowerCase();
  if (!contentType.startsWith('image/') || !res.data?.length) {
    throw new Error('Image service did not return an image');
  }
  return Buffer.from(res.data);
}

function makeCategoryImageHandler({ keyword, caption }) {
  return async function handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;
    try {
      const image = await fetchCategoryImage(keyword);
      await sock.sendMessage(chatId, { image, caption }, { quoted: message });
    } catch (err) {
      console.error('Category image plugin error:', err);
      await sock.sendMessage(chatId, { text: '❌ Error while fetching image. Please try again.' }, { quoted: message });
    }
  };
}

module.exports = { categoryImageUrl, fetchCategoryImage, makeCategoryImageHandler };
