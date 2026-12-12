'use strict';
/**
 * APK search via Aptoide's public API (the same backend .apk already uses,
 * verified alive in the command audit), replacing the dead discardapi APK
 * endpoints. The store named in the command is kept in the reply for
 * continuity, with the actual source stated honestly.
 */
const { HTTP_TIMEOUT_LONG } = require('./apiUtils');

function makeApkSearchHandler(storeLabel) {
  return async function handler(sock, message, args, context = {}) {
    const axios = require('axios');
    const chatId = context.chatId || message.key.remoteJid;
    const query = (args || []).join(' ').trim();

    if (!query) {
      return await sock.sendMessage(chatId, {
        text: `📱 *${storeLabel} APK Search*\n\nPlease provide an app name.\nExample: .apk Telegram`
      }, { quoted: message });
    }

    try {
      await sock.sendMessage(chatId, { react: { text: '🔍', key: message.key } });
      const searchUrl = `http://ws75.aptoide.com/api/7/apps/search?query=${encodeURIComponent(query)}&limit=5`;
      const res = await axios.get(searchUrl, { timeout: HTTP_TIMEOUT_LONG });
      const list = res.data?.datalist?.list || [];
      const appData = list.find((a) => a.file?.path) || list[0];

      if (!appData) {
        return await sock.sendMessage(chatId, {
          text: `❌ *No APK found for:* "${query}". Please check the spelling.`
        }, { quoted: message });
      }

      const name = appData.name || query;
      const pkg = appData.package || '';
      const version = appData.file?.vername || 'Latest';
      const sizeBytes = appData.file?.filesize || appData.size || 0;
      const sizeMB = (sizeBytes / (1024 * 1024)).toFixed(2);
      const downloadUrl = appData.file?.path;
      const iconUrl = appData.icon;

      const others = list.slice(1, 5)
        .map((a, i) => `${i + 2}. ${a.name || a.package} (v${a.file?.vername || '?'})`)
        .join('\n');
      const caption =
        `📱 *${storeLabel.toUpperCase()} APK SEARCH*\n\n` +
        `📦 *App:* ${name}\n` +
        `🆔 *Package:* ${pkg}\n` +
        `🔢 *Version:* ${version}\n` +
        `⚖️ *Size:* ${sizeMB} MB\n` +
        (others ? `\n*Other results:*\n${others}\n` : '') +
        `\n_Source: Aptoide (the previous ${storeLabel} API is offline)_`;

      if (!downloadUrl || sizeBytes > 80 * 1024 * 1024) {
        if (iconUrl) {
          await sock.sendMessage(chatId, { image: { url: iconUrl }, caption }, { quoted: message });
        } else {
          await sock.sendMessage(chatId, { text: caption }, { quoted: message });
        }
        if (downloadUrl) {
          await sock.sendMessage(chatId, {
            text: `⚠️ *File exceeds WhatsApp upload limit (80MB).*\n🔗 *Direct Download Link:*\n${downloadUrl}`
          }, { quoted: message });
        }
        return;
      }

      const apkResponse = await axios.get(downloadUrl, {
        responseType: 'arraybuffer',
        timeout: 90000,
        maxContentLength: 85 * 1024 * 1024,
        headers: { 'User-Agent': 'Mozilla/5.0 (Android; Mobile)' }
      });

      await sock.sendMessage(chatId, {
        document: Buffer.from(apkResponse.data),
        fileName: `${name.replace(/[^a-zA-Z0-9_-]/g, '_')}_v${version}.apk`,
        mimetype: 'application/vnd.android.package-archive',
        caption
      }, { quoted: message });
    } catch (err) {
      console.error(`${storeLabel} APK search error:`, err?.message || err);
      await sock.sendMessage(chatId, {
        text: `❌ *APK search failed:* ${err?.message || 'Search error'}`
      }, { quoted: message });
    }
  };
}

module.exports = { makeApkSearchHandler };
