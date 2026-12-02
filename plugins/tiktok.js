const axios = require('axios');
const cheerio = require('cheerio');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';

async function fetchFromSSSTik(url) {
    const home = await axios.get('https://ssstik.io/en', {
        timeout: 10000,
        headers: { 'User-Agent': UA }
    });
    const tokenMatch = String(home.data).match(/tt:'([^']+)'/);
    const tt = tokenMatch ? tokenMatch[1] : '';
    const res = await axios.post(
        'https://ssstik.io/abc?url=dl',
        new URLSearchParams({ id: url, locale: 'en', tt }),
        {
            timeout: 15000,
            headers: {
                'User-Agent': UA,
                Referer: 'https://ssstik.io/en',
                Origin: 'https://ssstik.io',
                'HX-Request': 'true',
                'HX-Target': 'target',
                'HX-Current-URL': 'https://ssstik.io/en',
                'Content-Type': 'application/x-www-form-urlencoded'
            }
        }
    );
    const $ = cheerio.load(res.data);
    const videoUrl = $('a.without_watermark').attr('href') || $('a.download_link').first().attr('href');
    if (!videoUrl) return null;
    const title = $('p.maintext').text().trim() || 'TikTok Video';
    return { videoUrl, title };
}

async function fetchFromTikWM(url) {
    const res = await axios.post(
        'https://www.tikwm.com/api/',
        new URLSearchParams({ url, hd: '1' }),
        {
            timeout: 15000,
            headers: {
                'User-Agent': UA,
                'Content-Type': 'application/x-www-form-urlencoded'
            }
        }
    );
    const d = res.data?.data;
    if (!d) return null;
    const videoUrl = d.hdplay || d.play || d.wmplay;
    if (!videoUrl) return null;
    return { videoUrl, title: d.title || 'TikTok Video' };
}

module.exports = {
    command: 'tiktok',
    aliases: ['tt', 'ttdl', 'tiktokdl', 'tik'],
    category: 'download',
    description: 'Download TikTok videos without watermark',
    usage: '.tiktok <tiktok_url>',

    async handler(sock, message, args, context = {}) {
        const chatId = context.chatId || message.key.remoteJid;
        const channelInfo = context.channelInfo || {};
        const url = args.join(' ').trim();

        if (!url) {
            return await sock.sendMessage(chatId, {
                text: '🎵 *TikTok Downloader*\n\nUsage: `.tiktok <TikTok URL>`\nExample: `.tt https://vt.tiktok.com/...`',
                ...channelInfo
            }, { quoted: message });
        }

        if (!/(tiktok\.com|vt\.tiktok\.com|vm\.tiktok\.com)/i.test(url)) {
            return await sock.sendMessage(chatId, {
                text: '❌ Please provide a valid TikTok URL.',
                ...channelInfo
            }, { quoted: message });
        }

        try {
            await sock.sendMessage(chatId, { react: { text: '⏳', key: message.key } }).catch(() => {});

            let result = null;
            for (const fetcher of [fetchFromSSSTik, fetchFromTikWM]) {
                try {
                    result = await fetcher(url);
                    if (result?.videoUrl) break;
                } catch {}
            }

            if (!result?.videoUrl) {
                return await sock.sendMessage(chatId, {
                    text: '❌ Failed to fetch TikTok video. Please verify the link is public and try again.',
                    ...channelInfo
                }, { quoted: message });
            }

            const videoRes = await axios.get(result.videoUrl, {
                responseType: 'arraybuffer',
                timeout: 45000,
                maxContentLength: 60 * 1024 * 1024,
                headers: { 'User-Agent': UA }
            });

            await sock.sendMessage(chatId, {
                video: Buffer.from(videoRes.data),
                mimetype: 'video/mp4',
                caption: `🎵 *${result.title.slice(0, 200)}*\n\n> *MEGA-MD*`,
                ...channelInfo
            }, { quoted: message });

            await sock.sendMessage(chatId, { react: { text: '✅', key: message.key } }).catch(() => {});
        } catch (err) {
            console.error('TikTok downloader error:', err?.message || err);
            await sock.sendMessage(chatId, {
                text: `❌ Failed to download TikTok video: ${err?.message || 'Service unavailable'}`,
                ...channelInfo
            }, { quoted: message });
        }
    }
};
