const axios = require('axios');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';

function extractTweetInfo(url) {
    const match = String(url).match(/(?:twitter\.com|x\.com|fxtwitter\.com|vxtwitter\.com|fixupx\.com)\/([^/]+)\/status\/(\d+)/i);
    if (match) {
        return { user: match[1], id: match[2] };
    }
    const statusMatch = String(url).match(/\/status\/(\d+)/i);
    if (statusMatch) {
        return { user: 'i', id: statusMatch[1] };
    }
    return null;
}

async function fetchFromFxTwitter(user, id) {
    const res = await axios.get(`https://api.fxtwitter.com/${user}/status/${id}`, {
        timeout: 15000,
        headers: { 'User-Agent': UA, Accept: 'application/json' }
    });
    const tweet = res.data?.tweet;
    if (!tweet) return null;

    const videos = Array.isArray(tweet.media?.videos) ? tweet.media.videos : [];
    const photos = Array.isArray(tweet.media?.photos) ? tweet.media.photos : [];
    const all = Array.isArray(tweet.media?.all) ? tweet.media.all : [];

    const media = [];
    for (const v of videos) {
        if (v?.url) media.push({ type: 'video', url: v.url });
    }
    for (const p of photos) {
        if (p?.url) media.push({ type: 'image', url: p.url });
    }
    if (media.length === 0) {
        for (const m of all) {
            if (m?.url) {
                media.push({ type: m.type === 'photo' ? 'image' : 'video', url: m.url });
            }
        }
    }

    if (media.length === 0) return null;
    return {
        author: tweet.author?.name || tweet.author?.screen_name || '',
        text: tweet.text || '',
        media
    };
}

module.exports = {
    command: 'twitter',
    aliases: ['x', 'xdl', 'twitterdl', 'tw'],
    category: 'download',
    description: 'Download Twitter/X videos and images',
    usage: '.twitter <tweet_url>',

    async handler(sock, message, args, context = {}) {
        const chatId = context.chatId || message.key.remoteJid;
        const channelInfo = context.channelInfo || {};
        const url = args.join(' ').trim();

        if (!url) {
            return await sock.sendMessage(chatId, {
                text: '🐦 *Twitter / X Downloader*\n\nUsage: `.twitter <tweet URL>`\nExample: `.x https://x.com/user/status/123456`',
                ...channelInfo
            }, { quoted: message });
        }

        const tweetInfo = extractTweetInfo(url);
        if (!tweetInfo) {
            return await sock.sendMessage(chatId, {
                text: '❌ Please provide a valid Twitter / X post URL (must contain `/status/<id>`).',
                ...channelInfo
            }, { quoted: message });
        }

        try {
            await sock.sendMessage(chatId, { react: { text: '⏳', key: message.key } }).catch(() => {});

            const data = await fetchFromFxTwitter(tweetInfo.user, tweetInfo.id);
            if (!data || data.media.length === 0) {
                return await sock.sendMessage(chatId, {
                    text: '❌ No downloadable video or image found in that tweet.',
                    ...channelInfo
                }, { quoted: message });
            }

            const captionParts = [];
            if (data.author) captionParts.push(`🐦 *${data.author}*`);
            if (data.text) captionParts.push(data.text.slice(0, 400));
            const baseCaption = captionParts.join('\n\n') || '🐦 *Twitter / X Media*';

            for (let i = 0; i < data.media.length; i++) {
                const item = data.media[i];
                const caption = i === 0 ? `${baseCaption}\n\n> *MEGA-MD*` : '';
                if (item.type === 'image') {
                    await sock.sendMessage(chatId, {
                        image: { url: item.url },
                        caption,
                        ...channelInfo
                    }, { quoted: message });
                } else {
                    await sock.sendMessage(chatId, {
                        video: { url: item.url },
                        mimetype: 'video/mp4',
                        caption,
                        ...channelInfo
                    }, { quoted: message });
                }
            }

            await sock.sendMessage(chatId, { react: { text: '✅', key: message.key } }).catch(() => {});
        } catch (err) {
            console.error('Twitter downloader error:', err?.message || err);
            await sock.sendMessage(chatId, {
                text: `❌ Failed to download Twitter/X media: ${err?.message || 'Service unavailable'}`,
                ...channelInfo
            }, { quoted: message });
        }
    }
};
