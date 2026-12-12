const { HTTP_TIMEOUT } = require('../lib/apiUtils');

// iTunes Search API previews (free, no key; audit-verified alive) as
// ringtone-length clips; the previous discardapi backend is down (503).
module.exports = {
  command: 'ringtone',
  aliases: ['ring', 'tone'],
  category: 'music',
  description: 'Search and download ringtones',
  usage: '.ringtone <search term>',

  async handler(sock, message, args, context = {}) {
    const axios = require('axios');
    const chatId = context.chatId || message.key.remoteJid;
    const searchQuery = args.join(' ').trim();

    if (!searchQuery) {
      return await sock.sendMessage(chatId, {
        text: '*Which ringtone do you want to search?*\nUsage: .ringtone <name>\n\nExample: .ringtone Nokia'
      }, { quoted: message });
    }

    try {
      const { data } = await axios.get('https://itunes.apple.com/search', {
        params: { term: searchQuery, media: 'music', entity: 'song', limit: 5 },
        timeout: HTTP_TIMEOUT
      });
      const results = (data.results || []).filter((r) => r.previewUrl);

      if (results.length === 0) {
        return await sock.sendMessage(chatId, {
          text: '❌ *No ringtones found!*\nTry a different search term.'
        }, { quoted: message });
      }

      const limit = Math.min(2, results.length);
      for (let i = 0; i < limit; i++) {
        const track = results[i];
        try {
          await sock.sendMessage(chatId, {
            audio: { url: track.previewUrl },
            mimetype: 'audio/mp4',
            fileName: `${(track.trackName || searchQuery).replace(/[^a-zA-Z0-9 _-]/g, '')}_${i + 1}.m4a`,
            contextInfo: {
              externalAdReply: {
                title: track.trackName || searchQuery,
                body: track.artistName || 'Ringtone preview',
                mediaType: 2,
                thumbnailUrl: track.artworkUrl100 || undefined
              }
            }
          }, { quoted: message });
        } catch (sendError) {
          console.error(`Failed to send ringtone ${i + 1}:`, sendError.message);
        }
      }

      await sock.sendMessage(chatId, {
        text: `✅ *Sent ${limit} ringtone preview(s)!*${results.length > limit ? `\n📊 *${results.length - limit} more available*` : ''}`
      }, { quoted: message });
    } catch (error) {
      console.error('Ringtone command error:', error.message);
      await sock.sendMessage(chatId, {
        text: '❌ *Ringtone search failed!*\nPlease try again later.'
      }, { quoted: message });
    }
  }
};
