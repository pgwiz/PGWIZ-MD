const axios = require('axios');
const cheerio = require('cheerio');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';

function decodeSnapSave(script) {
    const m = String(script).match(/\}\("([^"]+)",(\d+),"([^"]+)",(\d+),(\d+),(\d+)\)\)/);
    if (!m) return null;
    const [, h, , n, tStr, eStr] = m;
    const t = parseInt(tStr, 10);
    const e = parseInt(eStr, 10);
    const alphabet = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ+/';
    const baseConvert = (d, fromBase, toBase) => {
        const src = alphabet.slice(0, fromBase);
        const dst = alphabet.slice(0, toBase);
        let dec = 0;
        const rev = d.split('').reverse();
        for (let i = 0; i < rev.length; i++) {
            const idx = src.indexOf(rev[i]);
            if (idx !== -1) dec += idx * Math.pow(fromBase, i);
        }
        if (dec === 0) return '0';
        let out = '';
        while (dec > 0) {
            out = dst[dec % toBase] + out;
            dec = Math.floor(dec / toBase);
        }
        return out;
    };
    let out = '';
    for (let i = 0; i < h.length; i++) {
        let s = '';
        while (i < h.length && h[i] !== n[e]) {
            s += h[i];
            i++;
        }
        for (let j = 0; j < n.length; j++) {
            s = s.split(n[j]).join(String(j));
        }
        const code = parseInt(baseConvert(s, e, 10), 10) - t;
        if (!Number.isNaN(code)) out += String.fromCharCode(code);
    }
    try {
        return decodeURIComponent(escape(out));
    } catch {
        return out;
    }
}

async function fetchFromSnapSave(url) {
    const res = await axios.post(
        'https://snapsave.app/action.php?lang=en',
        new URLSearchParams({ url }),
        {
            timeout: 15000,
            headers: {
                'User-Agent': UA,
                Referer: 'https://snapsave.app/',
                Origin: 'https://snapsave.app',
                'Content-Type': 'application/x-www-form-urlencoded'
            }
        }
    );
    const decoded = decodeSnapSave(res.data);
    if (!decoded) return null;
    const urls = [...decoded.matchAll(/href=\\?"(https?:[^"\\]+)\\?"/g)]
        .map(m => m[1])
        .filter(u => !u.includes('snapsave.app'));
    if (urls.length === 0) return null;
    return { videoUrl: urls[0], quality: 'HD' };
}

async function fetchFromGetMyFB(url) {
    const res = await axios.post(
        'https://getmyfb.com/process',
        new URLSearchParams({ id: url, locale: 'en' }),
        {
            timeout: 15000,
            headers: {
                'User-Agent': UA,
                Referer: 'https://getmyfb.com/',
                Origin: 'https://getmyfb.com',
                'HX-Request': 'true',
                'Content-Type': 'application/x-www-form-urlencoded'
            }
        }
    );
    const $ = cheerio.load(res.data);
    const links = $('a[href]')
        .map((_, el) => $(el).attr('href'))
        .get()
        .filter(href => href && href.startsWith('http') && !href.includes('play.google.com') && !href.includes('getmyfb.com'));
    if (links.length === 0) return null;
    return { videoUrl: links[0], quality: 'HD' };
}

module.exports = {
    command: 'facebook',
    aliases: ['fb', 'fbdl', 'fbvideo'],
    category: 'download',
    description: 'Download Facebook videos',
    usage: '.fb <facebook_url>',

    async handler(sock, message, args, context = {}) {
        const chatId = context.chatId || message.key.remoteJid;
        const channelInfo = context.channelInfo || {};
        const url = args.join(' ').trim();

        if (!url) {
            return await sock.sendMessage(chatId, {
                text: '📘 *Facebook Video Downloader*\n\nUsage: `.fb <Facebook URL>`\nExample: `.fb https://www.facebook.com/watch/?v=123456`',
                ...channelInfo
            }, { quoted: message });
        }

        if (!/(facebook\.com|fb\.watch|fb\.com)/i.test(url)) {
            return await sock.sendMessage(chatId, {
                text: '❌ Please provide a valid Facebook video or reel URL.',
                ...channelInfo
            }, { quoted: message });
        }

        try {
            await sock.sendMessage(chatId, { react: { text: '⏳', key: message.key } }).catch(() => {});

            let result = null;
            for (const fetcher of [fetchFromSnapSave, fetchFromGetMyFB]) {
                try {
                    result = await fetcher(url);
                    if (result?.videoUrl) break;
                } catch {}
            }

            if (!result?.videoUrl) {
                return await sock.sendMessage(chatId, {
                    text: '❌ Could not extract video from that Facebook link. Make sure the post is public.',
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
                caption: '📘 *Facebook Video*\n\n> *MEGA-MD*',
                ...channelInfo
            }, { quoted: message });

            await sock.sendMessage(chatId, { react: { text: '✅', key: message.key } }).catch(() => {});
        } catch (err) {
            console.error('Facebook downloader error:', err?.message || err);
            await sock.sendMessage(chatId, {
                text: `❌ Failed to download Facebook video: ${err?.message || 'Service unavailable'}`,
                ...channelInfo
            }, { quoted: message });
        }
    }
};
