const axios = require('axios');
const fs = require('fs');
let yts;
try { yts = require('yt-search'); } catch { try { yts = require('youtube-yts'); } catch {} }

const API_BASE = 'https://ytsp-api.pgwiz.cloud';
const AXIOS_TIMEOUT = 60000;

// Store pending searches: chatId -> [results]
global.songSelections = global.songSelections || new Map();
const pendingSelections = global.songSelections;

if (!global.songSelectionCleaner) {
  global.songSelectionCleaner = setInterval(() => pendingSelections.clear(), 3600000);
}

function cleanFileName(str) {
  return (str || 'song').replace(/[\\/:*?"<>|]/g, '').trim();
}

async function requestPackagedMp3(url, title, artist, thumbnail) {
  try {
    const res = await axios.post(`${API_BASE}/download`, {
      url,
      title: title || 'Song',
      artist: artist || 'Artist',
      thumbnail: thumbnail || ''
    }, {
      timeout: 30000,
      headers: { 'Content-Type': 'application/json' }
    });
    if (res.data?.files && res.data.files.length > 0 && res.data.files[0].download_url) {
      let downloadUrl = res.data.files[0].download_url;
      if (!downloadUrl.startsWith('http')) {
        downloadUrl = `${API_BASE}${downloadUrl}`;
      }
      return {
        downloadUrl,
        filename: res.data.files[0].name || `${title || 'Song'}.mp3`,
        size: res.data.files[0].size
      };
    }
  } catch (err) {}
  return null;
}

function extractYouTubeId(url) {
  if (!url) return null;
  const match = url.match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/|v\/))([a-zA-Z0-9_-]{11})/);
  return match ? match[1] : null;
}

async function fetchAudioStream(videoId, directUrl = '', quality = 'saver') {
  let streamData = null;
  let errorMsg = '';

  // 1. Try YTSP stream/:videoId endpoint
  if (videoId && videoId !== 'unknown' && !videoId.includes('spotify.com')) {
    try {
      const res = await axios.get(`${API_BASE}/stream/${videoId}`, {
        params: { quality },
        timeout: 15000,
        headers: { 'User-Agent': 'Mozilla/5.0' }
      });
      if (res.data) {
        streamData = res.data;
      }
    } catch (e) {
      errorMsg = e.message;
    }
  }

  // 2. Try YTSP /get endpoint with URL (supports YouTube & Spotify URLs)
  if ((!streamData || !streamData.proxy_url) && directUrl) {
    try {
      const res = await axios.get(`${API_BASE}/get`, {
        params: { ytl: directUrl, quality },
        timeout: 25000,
        headers: { 'User-Agent': 'Mozilla/5.0' }
      });
      if (res.data) {
        if (res.data.tracks && res.data.tracks.length > 0) {
          const track = res.data.tracks[0];
          const tId = track.videoId || track.id;
          if (tId && !directUrl.includes('spotify.com')) return await fetchAudioStream(tId, track.url, quality);
          streamData = track;
        } else {
          streamData = res.data;
        }
      }
    } catch (e) {
      errorMsg = e.message;
    }
  }

  // (Dead vreden fallback removed: audit 2026-12-12 found it offline.)

  if (streamData) {
    let proxyUrl = streamData.proxy_url || streamData.streamUrl || streamData.url;
    if (proxyUrl) {
      if (!proxyUrl.startsWith('http')) proxyUrl = `${API_BASE}${proxyUrl}`;
      return {
        title: streamData.title || streamData.name || 'Audio',
        uploader: streamData.uploader || streamData.artist || 'Artist',
        duration: streamData.duration || streamData.duration_string || 'N/A',
        thumbnail: streamData.thumbnail || (videoId && videoId !== 'unknown' ? `https://img.youtube.com/vi/${videoId}/mqdefault.jpg` : ''),
        downloadUrl: proxyUrl,
        videoId: videoId || streamData.videoId
      };
    }
  }

  throw new Error(`Could not extract audio stream (${errorMsg || 'API offline'})`);
}

async function handleSongSelection(sock, chatId, senderId, text, message) {
  if (!pendingSelections.has(chatId)) return false;

  const selectionIndex = parseInt(text.trim());
  if (isNaN(selectionIndex)) return false;

  const storedData = pendingSelections.get(chatId);
  if (selectionIndex < 1 || selectionIndex > storedData.results.length) return false;

  const selectedVideo = storedData.results[selectionIndex - 1];
  pendingSelections.delete(chatId);

  try {
    await sock.sendMessage(chatId, { react: { text: '⬇️', key: message.key } });

    const videoId = selectedVideo.id || selectedVideo.videoId || extractYouTubeId(selectedVideo.url);
    const videoUrl = selectedVideo.url || (videoId ? `https://youtube.com/watch?v=${videoId}` : '');
    const title = selectedVideo.title || selectedVideo.name || 'Song';
    const thumbnail = selectedVideo.thumbnail || (videoId && videoId !== 'unknown' ? `https://img.youtube.com/vi/${videoId}/mqdefault.jpg` : '');
    const uploader = selectedVideo.author || selectedVideo.uploader || selectedVideo.artist || 'Artist';

    await sock.sendMessage(chatId, {
      text: `🎶 *${title}*\n⚡ *Format:* MP3 Audio Only (ID3 Tagged)\n⏳ Preparing download...`,
      contextInfo: {
        externalAdReply: {
          title: title,
          body: `By ${uploader} • ${selectedVideo.duration || 'Audio'}`,
          thumbnailUrl: thumbnail,
          sourceUrl: videoUrl || API_BASE,
          mediaType: 1,
          renderLargerThumbnail: true
        }
      }
    }, { quoted: message });

    let audioBuffer = null;
    let finalFileName = `${cleanFileName(title)}.mp3`;

    // 1. Primary: High-Fidelity Packaged MP3 (dae7d757 standard with embedded ID3 tags)
    const targetQueryUrl = videoUrl || (videoId ? `https://youtube.com/watch?v=${videoId}` : '');
    if (targetQueryUrl) {
      const packaged = await requestPackagedMp3(targetQueryUrl, title, uploader, thumbnail);
      if (packaged && packaged.downloadUrl) {
        finalFileName = packaged.filename || finalFileName;
        try {
          const mp3Res = await axios.get(packaged.downloadUrl, {
            responseType: 'arraybuffer',
            maxContentLength: 50 * 1024 * 1024,
            timeout: AXIOS_TIMEOUT,
            headers: {
              'User-Agent': 'Mozilla/5.0',
              'Referer': API_BASE
            }
          });
          if (mp3Res.data) audioBuffer = mp3Res.data;
        } catch (_) {}
      }
    }

    // 2. Fallback: Stream Proxy
    if (!audioBuffer) {
      const streamInfo = await fetchAudioStream(videoId, videoUrl, 'saver');
      const audioRes = await axios.get(streamInfo.downloadUrl, {
        responseType: 'arraybuffer',
        maxContentLength: 50 * 1024 * 1024,
        timeout: AXIOS_TIMEOUT,
        headers: {
          'User-Agent': 'Mozilla/5.0',
          'Referer': API_BASE
        }
      });
      audioBuffer = audioRes.data;
    }

    await sock.sendMessage(chatId, { react: { text: '⬆️', key: message.key } });

    // Send as playable audio
    await sock.sendMessage(chatId, {
      audio: audioBuffer,
      mimetype: 'audio/mpeg',
      fileName: finalFileName,
      contextInfo: {
        externalAdReply: {
          title: title,
          body: `Playing: ${title}`,
          thumbnailUrl: thumbnail,
          sourceUrl: videoUrl || API_BASE,
          mediaType: 1,
          renderLargerThumbnail: true
        }
      }
    }, { quoted: message });

    // Send as downloadable MP3 document (respects MP3 file saving)
    await sock.sendMessage(chatId, {
      document: audioBuffer,
      mimetype: 'audio/mpeg',
      fileName: finalFileName,
      contextInfo: {
        externalAdReply: {
          title: title,
          body: 'Audio MP3 Download',
          thumbnailUrl: thumbnail,
          sourceUrl: videoUrl || API_BASE,
          mediaType: 1,
          renderLargerThumbnail: true
        }
      }
    }, { quoted: message });

    await sock.sendMessage(chatId, { react: { text: '✅', key: message.key } });
    return true;

  } catch (err) {
    console.error('Song Selection Error:', err);
    await sock.sendMessage(chatId, {
      text: `❌ Failed to download song: ${err.message}`,
    }, { quoted: message });
    return true;
  }
}

module.exports = {
  handleSongSelection,
  command: 'song',
  aliases: ['mp3', 'songdoc', 'download', 'musicdl', 'ytdl', 'audiodl'],
  category: 'music',
  description: 'Download music from YouTube or Spotify by search or direct URL',
  usage: '.song <song name | youtube / spotify link>',

  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;
    const query = args.join(' ').trim();

    if (!query) {
      return await sock.sendMessage(chatId, {
        text: '🎵 *Music Downloader*\n\nUsage:\n• `.song <song name>` (Search list)\n• `.song <youtube or spotify link>` (Direct download)'
      }, { quoted: message });
    }

    // Direct YouTube / Spotify Link Handling
    if (query.match(/^https?:\/\//i)) {
      const isSpotify = query.includes('spotify.com');
      const vId = extractYouTubeId(query) || (isSpotify ? 'spotify' : 'unknown');
      pendingSelections.set(chatId, {
        results: [{
          title: isSpotify ? 'Spotify Track' : 'Direct Link Track',
          videoId: vId,
          id: vId,
          thumbnail: vId !== 'unknown' && vId !== 'spotify' ? `https://img.youtube.com/vi/${vId}/mqdefault.jpg` : '',
          url: query
        }]
      });
      return handleSongSelection(sock, chatId, message.key.participant || chatId, '1', message);
    }

    // Search Mode
    try {
      await sock.sendMessage(chatId, { react: { text: '🔍', key: message.key } });

      let topResults = [];

      // 1. Try local yt-search
      if (yts) {
        try {
          const searchRes = await yts(query);
          if (searchRes && searchRes.videos && searchRes.videos.length > 0) {
            topResults = searchRes.videos.slice(0, 10).map(v => ({
              id: v.videoId,
              videoId: v.videoId,
              title: v.title,
              name: v.title,
              duration: v.timestamp || v.duration?.toString(),
              duration_string: v.timestamp,
              thumbnail: v.thumbnail,
              url: v.url,
              author: v.author?.name
            }));
          }
        } catch {}
      }

      // 2. Fallback to YTSP API search
      if (topResults.length === 0) {
        const searchRes = await axios.get(`${API_BASE}/api/search/youtube`, {
          params: { query: query, limit: 10 },
          timeout: 12000
        });
        topResults = searchRes.data?.results || [];
      }

      if (topResults.length === 0) {
        return await sock.sendMessage(chatId, { text: '❌ No songs found for your query.' }, { quoted: message });
      }

      pendingSelections.set(chatId, { results: topResults });

      let text = `🎶 *Song Search Results*\n\n`;
      topResults.forEach((res, i) => {
        text += `*${i + 1}.* ${res.title || res.name} (${res.duration || res.duration_string || 'N/A'})\n`;
      });
      text += `\n_Reply with a number (1-${topResults.length}) to download._`;

      await sock.sendMessage(chatId, {
        text: text,
        contextInfo: {
          externalAdReply: {
            title: `Search: ${query}`,
            body: 'Select a number to download audio',
            thumbnailUrl: topResults[0].thumbnail,
            mediaType: 1,
            renderLargerThumbnail: true
          }
        }
      }, { quoted: message });

    } catch (err) {
      console.error('Song search error:', err.message);
      await sock.sendMessage(chatId, { text: `❌ Search failed: ${err.message}` }, { quoted: message });
    }
  }
};
