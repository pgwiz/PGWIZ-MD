const fs = require('fs');
const path = require('path');
const acrcloud = require('acrcloud');
const { downloadContentFromMessage } = require('@whiskeysockets/baileys');

const { envKey, missingKey } = require('../lib/apiUtils');

function getAcrClient() {
    const accessKey = envKey('ACR_CLOUD_ACCESS_KEY');
    const accessSecret = envKey('ACR_CLOUD_ACCESS_SECRET');
    if (!accessKey || !accessSecret) return null;
    return new acrcloud({
        host: process.env.ACR_CLOUD_HOST || 'identify-eu-west-1.acrcloud.com',
        access_key: accessKey,
        access_secret: accessSecret
    });
}

/* ================= MEDIA HELPERS ================= */

function getAudioOrVideo(message) {
    const m = message.message || {};

    if (m.audioMessage) return { msg: m.audioMessage, type: 'audio', ext: '.mp3' };
    if (m.videoMessage) return { msg: m.videoMessage, type: 'video', ext: '.mp4' };

    const quoted = m.extendedTextMessage?.contextInfo?.quotedMessage;
    if (!quoted) return null;

    if (quoted.audioMessage) return { msg: quoted.audioMessage, type: 'audio', ext: '.mp3' };
    if (quoted.videoMessage) return { msg: quoted.videoMessage, type: 'video', ext: '.mp4' };

    return null;
}

async function downloadMedia(msg, type) {
    const stream = await downloadContentFromMessage(msg, type);
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    return Buffer.concat(chunks);
}

/* ================= COMMAND MODULE ================= */

module.exports = {
    command: 'shazam',
    aliases: ['whatmusic', 'songid'],
    category: 'info',
    description: 'Identify a song from audio or video',
    usage: '.shazam (reply to audio or video)',
    async handler(sock, message, args, context = {}) {
        const chatId = context.chatId || message.key.remoteJid;

        try {
            const media = getAudioOrVideo(message);
            if (!media) {
                return await sock.sendMessage(
                    chatId,
                    { text: '⚠️ *RESPOND TO AN AUDIO OR VIDEO*' },
                    { quoted: message }
                );
            }

            const buffer = await downloadMedia(media.msg, media.type);

            const tmpDir = path.join(__dirname, '../tmp');
            if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });

            const tmpPath = path.join(tmpDir, `${Date.now()}${media.ext}`);
            fs.writeFileSync(tmpPath, buffer);

            const acr = getAcrClient();
            if (!acr) {
                try { fs.unlinkSync(tmpPath); } catch (e) {}
                return missingKey(sock, chatId, message, '.shazam', 'ACR_CLOUD_ACCESS_KEY / ACR_CLOUD_ACCESS_SECRET');
            }
            const res = await acr.identify(fs.readFileSync(tmpPath));
            fs.unlinkSync(tmpPath);

            const { code, msg } = res.status;
            if (code !== 0) throw msg;
            const music = res.metadata.music?.[0];
            if (!music) throw 'No match found';
            const text = `
𝚁𝙴𝚂𝚄𝙻𝚃
• 📌 *TITLE*: ${music.title || 'NOT FOUND'}
• 👨‍🎤 *ARTIST*: ${music.artists?.map(a => a.name).join(', ') || 'NOT FOUND'}
• 💾 *ALBUM*: ${music.album?.name || 'NOT FOUND'}
• 🌐 *GENRE*: ${music.genres?.map(g => g.name).join(', ') || 'NOT FOUND'}
• 📆 *RELEASE DATE*: ${music.release_date || 'NOT FOUND'}
`.trim();
            await sock.sendMessage(chatId, { text }, { quoted: message });
        } catch (err) {
            console.error('[SHZ]', err);
            await sock.sendMessage(
                chatId,
                { text: `❌ Error: ${err}` },
                { quoted: message }
            );
        }
    }
};
