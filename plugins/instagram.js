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
    if (!decoded) return [];
    const htmlMatch = decoded.match(/innerHTML\s*=\s*"([\s\S]+?)";/);
    const html = htmlMatch ? htmlMatch[1].replace(/\\"/g, '"').replace(/\\\//g, '/') : decoded;
    const $ = cheerio.load(html);

    const seen = new Set();
    const items = [];
    $('a[href]').each((_, el) => {
        const href = $(el).attr('href');
        if (!href || !href.startsWith('http') || href.includes('snapsave.app') || seen.has(href)) return;
        seen.add(href);
        const text = $(el).text().toLowerCase();
        const isImage = text.includes('photo') || text.includes('image') || /\.(jpg|jpeg|png|webp)(\?|$)/i.test(href);
        items.push({ url: href, type: isImage ? 'image' : 'video' });
    });
    if (items.length === 0) {
        for (const m of decoded.matchAll(/href=\\?["'](https?:[^"'\\]+)\\?["']/g)) {
            const href = m[1];
            if (!href || href.includes('snapsave.app') || seen.has(href)) continue;
            seen.add(href);
            items.push({ url: href, type: /\.(jpg|jpeg|png|webp)(\?|$)/i.test(href) ? 'image' : 'unknown' });
        }
    }
    return items;
}

async function fetchFromEmbed(url) {
    const clean = url.split('?')[0].replace(/\/$/, '');
    const embedUrl = `${clean}/embed/captioned/`;
    const res = await axios.get(embedUrl, {
        timeout: 12000,
        headers: { 'User-Agent': UA }
    });
    const html = String(res.data || '');
    const items = [];
    const videoMatch = html.match(/"video_url":"([^"]+)"/);
    if (videoMatch) {
        items.push({ url: videoMatch[1].replace(/\\u0026/g, '&').replace(/\\\//g, '/'), type: 'video' });
    }
    if (items.length === 0) {
        const $ = cheerio.load(html);
        const imgSrc = $('img.EmbeddedMediaImage').attr('src');
        if (imgSrc) items.push({ url: imgSrc, type: 'image' });
    }
    return items;
}

module.exports = {
    command: 'instagram',
    aliases: ['ig', 'igdl', 'insta', 'reel'],
    category: 'download',
    description: 'Download Instagram reels, videos, and photos',
    usage: '.ig <instagram_url>',

    async handler(sock, message, args, context = {}) {
        const chatId = context.chatId || message.key.remoteJid;
        const channelInfo = context.channelInfo || {};
        const url = args.join(' ').trim();

        if (!url) {
            return await sock.sendMessage(chatId, {
                text: '📸 *Instagram Downloader*\n\nUsage: `.ig <Instagram URL>`\nExample: `.ig https://www.instagram.com/reel/...`',
                ...channelInfo
            }, { quoted: message });
        }

        if (!/instagram\.com/i.test(url)) {
            return await sock.sendMessage(chatId, {
                text: '❌ Please provide a valid Instagram post, reel, or story URL.',
                ...channelInfo
            }, { quoted: message });
        }

        try {
            await sock.sendMessage(chatId, { react: { text: '⏳', key: message.key } }).catch(() => {});

            let mediaList = [];
            for (const fetcher of [fetchFromSnapSave, fetchFromEmbed]) {
                try {
                    mediaList = await fetcher(url);
                    if (mediaList.length > 0) break;
                } catch {}
            }

            if (mediaList.length === 0) {
                return await sock.sendMessage(chatId, {
                    text: '❌ Could not download media from this Instagram link. Make sure the account/post is public.',
                    ...channelInfo
                }, { quoted: message });
            }

            const toSend = mediaList.slice(0, 5);
            let sentCount = 0;
            let lastErr = null;
            for (let i = 0; i < toSend.length; i++) {
                const item = toSend[i];
                const caption = sentCount === 0 ? '📸 *Instagram Media*\n\n> *MEGA-MD*' : '';
                try {
                    const res = await axios.get(item.url, {
                        responseType: 'arraybuffer',
                        timeout: 45000,
                        maxContentLength: 60 * 1024 * 1024,
                        headers: { 'User-Agent': UA }
                    });
                    const buf = Buffer.from(res.data);
                    const ct = String(res.headers?.['content-type'] || '').toLowerCase();
                    const isMagicImage = (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff)
                        || (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47)
                        || (buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP');
                    const isMagicVideo = buf.slice(4, 8).toString('ascii') === 'ftyp';
                    if (!isMagicImage && !isMagicVideo && !ct.startsWith('image/') && !ct.startsWith('video/') && !ct.includes('octet-stream')) {
                        continue;
                    }
                    const isImage = isMagicVideo ? false : (isMagicImage || item.type === 'image' || ct.startsWith('image/'));
                    if (isImage) {
                        await sock.sendMessage(chatId, {
                            image: buf,
                            caption,
                            ...channelInfo
                        }, { quoted: message });
                    } else {
                        await sock.sendMessage(chatId, {
                            video: buf,
                            mimetype: 'video/mp4',
                            caption,
                            ...channelInfo
                        }, { quoted: message });
                    }
                    sentCount++;
                } catch (itemErr) {
                    lastErr = itemErr;
                }
            }

            if (sentCount === 0) {
                throw lastErr || new Error('Could not download media bytes');
            }

            await sock.sendMessage(chatId, { react: { text: '✅', key: message.key } }).catch(() => {});
        } catch (err) {
            console.error('Instagram downloader error:', err?.message || err);
            await sock.sendMessage(chatId, {
                text: `❌ Failed to download Instagram media: ${err?.message || 'Service unavailable'}`,
                ...channelInfo
            }, { quoted: message });
        }
    }
};
