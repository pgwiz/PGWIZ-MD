const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { UA, openverseImage } = require('../lib/freeProviders');
const { envKey } = require('../lib/apiUtils');

// Free providers: Pollinations free image generation animated locally with
// ffmpeg (zoompan). If the owner sets a free POLLINATIONS_API_KEY, the
// Pollinations video endpoint is tried first. The previous txt2video
// backend is offline (HTTP 500).
module.exports = {
  command: 'sora',
  aliases: ['txt2video', 'aiVideo'],
  category: 'ai',
  description: 'Generate AI video from text prompt',
  usage: '.sora <prompt>',

  async handler(sock, message, args, context = {}) {
    const axios = require('axios');
    const chatId = context.chatId || message.key.remoteJid;
    const prompt = args.join(' ').trim();
    if (!prompt) {
      return sock.sendMessage(chatId, {
        text: '*Please provide a prompt.*\nExample: .sora a cat running on a beach'
      }, { quoted: message });
    }
    await sock.sendMessage(chatId, { react: { text: '🎬', key: message.key } }).catch(() => {});
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sora-'));
    try {
      // 1) Real text-to-video when a free Pollinations key is configured.
      const key = envKey('POLLINATIONS_API_KEY');
      if (key) {
        try {
          const { data } = await axios.get(
            `https://gen.pollinations.ai/video/${encodeURIComponent(prompt)}`,
            {
              params: { width: 512, height: 512, duration: 4 },
              headers: { Authorization: `Bearer ${key}`, 'User-Agent': UA },
              responseType: 'arraybuffer', timeout: 120000
            });
          const buf = Buffer.from(data);
          if (buf.length > 10000) {
            await sock.sendMessage(chatId, {
              video: buf, caption: `🎬 *Prompt:* ${prompt}`
            }, { quoted: message });
            return;
          }
        } catch (e) {
          console.warn('Pollinations video failed, falling back:', e.message);
        }
      }
      // 2) Free path: Pollinations image + local ffmpeg animation.
      const seed = Math.floor(Math.random() * 1000000);
      const imgPath = path.join(tmp, 'frame.jpg');
      let data = null;
      for (const params of [
        { width: 768, height: 768, seed, nologo: true, model: 'zimage' },
        { width: 512, height: 512, seed, nologo: true }
      ]) {
        try {
          const res = await axios.get(
            `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}`,
            { params, headers: { 'User-Agent': UA }, responseType: 'arraybuffer', timeout: 60000 });
          if (res.data?.length > 1000) { data = res.data; break; }
        } catch (e) { console.warn('Pollinations image failed:', e.message); }
      }
      if (!data) {
        // Pollinations free tier is rate-limited per IP; fall back to a
        // free CC photo matching the prompt (Openverse, no key).
        const img = await openverseImage(prompt).catch(() => null);
        if (img) {
          const res = await axios.get(img.url, {
            headers: { 'User-Agent': 'PGWIZ-MD' }, responseType: 'arraybuffer', timeout: 30000
          });
          data = res.data;
        }
      }
      if (!data) throw new Error('image generation unavailable');
      fs.writeFileSync(imgPath, Buffer.from(data));
      const vidPath = path.join(tmp, 'video.mp4');
      await new Promise((resolve, reject) => {
        execFile('ffmpeg', [
          '-y', '-loop', '1', '-i', imgPath,
          '-vf', 'scale=768:768,zoompan=z=min(zoom+0.0015\\,1.5):d=100:s=720x720,fps=25,format=yuv420p',
          '-t', '4', '-c:v', 'libx264', '-preset', 'veryfast', vidPath
        ], { timeout: 90000 }, (err) => (err ? reject(err) : resolve()));
      });
      await sock.sendMessage(chatId, {
        video: fs.readFileSync(vidPath),
        caption: `🎬 *Prompt:* ${prompt}\n_Generated frame animated locally (free). Set POLLINATIONS_API_KEY for true text-to-video._`
      }, { quoted: message });
    } catch (err) {
      console.error('Sora plugin error:', err.message);
      await sock.sendMessage(chatId, {
        text: '❌ Video generation failed. Try .imagine for AI images, or retry shortly.'
      }, { quoted: message });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
};
