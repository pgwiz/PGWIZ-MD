const fs = require('fs');
const path = require('path');
// Lazy: baileys/loader pulls the whole Baileys library (~1.6s, ~49MB);
// only needed when an antidelete media download actually happens.
const { writeFile } = require('fs/promises');
const { pipeline } = require('stream/promises');
const { createWriteStream } = require('fs');
const store = require('../lib/lightweight_store');
const settings = require('../settings');

const messageStore = new Map();
const MAX_STORED_MESSAGES = 1000;

// Stream media straight to disk (previously Buffer.concat in a loop:
// O(n^2) copying and the whole file held in RAM).
async function downloadToFile(mediaMessage, type, destPath) {
    const { downloadContentFromMessage } = require('../lib/baileys/loader');
    const stream = await downloadContentFromMessage(mediaMessage, type);
    await pipeline(stream, createWriteStream(destPath));
}
const CONFIG_PATH = path.join(__dirname, '../data/antidelete.json');
const TEMP_MEDIA_DIR = path.join(__dirname, '../tmp');

const MONGO_URL = process.env.MONGO_URL;
const POSTGRES_URL = process.env.POSTGRES_URL;
const MYSQL_URL = process.env.MYSQL_URL;
const SQLITE_URL = process.env.DB_URL;
const HAS_DB = !!(MONGO_URL || POSTGRES_URL || MYSQL_URL || SQLITE_URL);

if (!fs.existsSync(TEMP_MEDIA_DIR)) {
    fs.mkdirSync(TEMP_MEDIA_DIR, { recursive: true });
}

const getFolderSizeInMB = (folderPath) => {
    try {
        const files = fs.readdirSync(folderPath);
        let totalSize = 0;

        for (const file of files) {
            const filePath = path.join(folderPath, file);
            if (fs.statSync(filePath).isFile()) {
                totalSize += fs.statSync(filePath).size;
            }
        }

        return totalSize / (1024 * 1024);
    } catch (err) {
        console.error('Error getting folder size:', err);
        return 0;
    }
};

const cleanTempFolderIfLarge = () => {
    try {
        if (!fs.existsSync(TEMP_MEDIA_DIR)) {
            fs.mkdirSync(TEMP_MEDIA_DIR, { recursive: true });
            return; // Empty folder needs no cleanup
        }

        const sizeMB = getFolderSizeInMB(TEMP_MEDIA_DIR);

        if (sizeMB > 200) {
            const files = fs.readdirSync(TEMP_MEDIA_DIR);
            for (const file of files) {
                const filePath = path.join(TEMP_MEDIA_DIR, file);
                fs.unlinkSync(filePath);
            }
        }
    } catch (err) {
        console.error('Temp cleanup error:', err);
    }
};

setInterval(cleanTempFolderIfLarge, 60 * 1000).unref?.();

let _configCache = null;
let _configMtimeMs = 0;
async function loadAntideleteConfig() {
    if (process.env.ANTIDELETE !== undefined) return { enabled: settings.antidelete !== false };
    try {
        if (HAS_DB) {
            const config = await store.getSetting('global', 'antidelete');
            return config || { enabled: settings.antidelete !== false };
        } else {
            const stat = fs.statSync(CONFIG_PATH);
            if (_configCache && stat.mtimeMs === _configMtimeMs) return _configCache;
            _configCache = JSON.parse(fs.readFileSync(CONFIG_PATH));
            _configMtimeMs = stat.mtimeMs;
            return _configCache;
        }
    } catch {
        return { enabled: settings.antidelete !== false };
    }
}

async function saveAntideleteConfig(config) {
    try {
        if (HAS_DB) {
            await store.saveSetting('global', 'antidelete', config);
        } else {
            fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2));
        }
    } catch (err) {
        console.error('Config save error:', err);
    }
}

const WRAPPERS = ['ephemeralMessage', 'viewOnceMessage', 'viewOnceMessageV2', 'viewOnceMessageV2Extension', 'deviceSentMessage', 'documentWithCaptionMessage'];

/** Unwrap ephemeral/view-once/device-sent/document-caption wrappers. */
function unwrapMessage(message) {
    let inner = message?.message || {};
    let isViewOnce = false;
    for (let depth = 0; depth < 6; depth++) {
        const wrapper = WRAPPERS.find((w) => inner?.[w]?.message);
        if (!wrapper) break;
        if (wrapper.startsWith('viewOnce')) isViewOnce = true;
        inner = inner[wrapper].message;
    }
    if (inner?.imageMessage?.viewOnce || inner?.videoMessage?.viewOnce) isViewOnce = true;
    return { inner, isViewOnce };
}

const MEDIA_FIELDS = [
    ['imageMessage', 'image', 'jpg'],
    ['videoMessage', 'video', 'mp4'],
    ['audioMessage', 'audio', 'ogg'],
    ['stickerMessage', 'sticker', 'webp'],
    ['documentMessage', 'document', 'bin'],
];

function extFor(mediaType, media, fallback) {
    const name = media?.fileName || '';
    const fromName = name.includes('.') ? name.split('.').pop().replace(/[^a-z0-9]/gi, '').slice(0, 10) : '';
    if (fromName) return fromName.toLowerCase();
    const mime = media?.mimetype || '';
    const map = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'video/mp4': 'mp4', 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'application/pdf': 'pdf' };
    return map[mime.split(';')[0]] || fallback;
}

/** Human-readable text for every message shape, never silently empty. */
function extractContent(inner) {
    if (!inner) return { content: '', mediaType: '', media: null, typeLabel: 'message' };
    for (const [field, mediaType, ext] of MEDIA_FIELDS) {
        if (inner[field]) {
            const media = inner[field];
            const caption = media.caption || '';
            const label = mediaType === 'document' && media.fileName ? `${media.fileName}${caption ? ` — ${caption}` : ''}` : caption;
            return { content: label, mediaType, media, ext: extFor(mediaType, media, ext), typeLabel: mediaType };
        }
    }
    const text =
        inner.conversation ||
        inner.extendedTextMessage?.text ||
        inner.buttonsResponseMessage?.selectedDisplayText ||
        inner.listResponseMessage?.title ||
        inner.templateButtonReplyMessage?.selectedDisplayText ||
        inner.interactiveResponseMessage?.body?.text ||
        inner.reactionMessage?.text ||
        '';
    if (text) return { content: text, mediaType: '', media: null, typeLabel: inner.reactionMessage ? 'reaction' : 'text' };
    if (inner.contactMessage) return { content: inner.contactMessage.displayName || 'Contact card', mediaType: '', media: null, typeLabel: 'contact' };
    if (inner.contactsArrayMessage) return { content: (inner.contactsArrayMessage.contacts || []).map((c) => c.displayName).filter(Boolean).join(', ') || 'Contact cards', mediaType: '', media: null, typeLabel: 'contact' };
    const loc = inner.locationMessage || inner.liveLocationMessage;
    if (loc) return { content: [loc.name, loc.address, loc.degreesLatitude != null ? `${loc.degreesLatitude}, ${loc.degreesLongitude}` : ''].filter(Boolean).join(' — '), mediaType: '', media: null, typeLabel: 'location' };
    const poll = inner.pollCreationMessage || inner.pollCreationMessageV2 || inner.pollCreationMessageV3;
    if (poll) return { content: [poll.name, ...(poll.options || []).map((o) => `• ${o.optionName}`)].filter(Boolean).join('\n'), mediaType: '', media: null, typeLabel: 'poll' };
    const typeLabel = (Object.keys(inner)[0] || 'message').replace(/Message$/, '').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
    return { content: '', mediaType: '', media: null, typeLabel };
}

function altJidsOf(key = {}) {
    return [key.participantAlt, key.participantPn, key.remoteJidAlt].filter(Boolean);
}

async function ownerJid(sock) {
    try {
        const { resolveSelfJids } = require('../lib/customBaileys').encryptionRecovery;
        const { pn, lid } = await resolveSelfJids(sock);
        if (pn) return pn;
        if (lid) return lid;
    } catch {}
    const configured = String(settings.ownerNumber || '').replace(/[^0-9]/g, '');
    return configured ? `${configured}@s.whatsapp.net` : null;
}

function formatTime(tsMs) {
    return new Date(tsMs).toLocaleString('en-GB', {
        timeZone: settings.timeZone || 'Africa/Nairobi',
        hour12: true, hour: '2-digit', minute: '2-digit',
        day: '2-digit', month: '2-digit', year: 'numeric'
    });
}

/** One identity line: name and/or phone, never the same id three times. */
function identityLabel({ name, pnJid, jid }) {
    const phone = pnJid ? `+${pnJid.split('@')[0]}` : '';
    if (name && phone) return `${name} (${phone})`;
    if (name) return name;
    if (phone) return `@${pnJid.split('@')[0]}`;
    return jid?.endsWith('@lid') ? 'Unknown (hidden number)' : `@${String(jid || '').split('@')[0]}`;
}

async function resolveIdentity(sock, jid, altJids, participants, name) {
    let pnJid = [jid, ...(altJids || [])].find((j) => typeof j === 'string' && j.endsWith('@s.whatsapp.net')) || null;
    if (pnJid) pnJid = pnJid.replace(/:\d+@/, '@');
    try {
        const { resolvePnJid } = require('../lib/customBaileys').identity;
        pnJid = pnJid || await resolvePnJid(sock, jid, { altJids, participants });
    } catch {}
    if (!pnJid) {
        // Fallbacks if the custom Baileys layer cannot load: group
        // participant pairing, then the socket's own LID mapping.
        const forms = [jid, ...(altJids || [])].filter(Boolean).map((j) => String(j).replace(/:\d+@/, '@'));
        for (const part of participants || []) {
            const linked = [part.id, part.lid, part.phoneNumber].filter(Boolean).map((j) => String(j).replace(/:\d+@/, '@'));
            if (forms.some((f) => linked.includes(f))) {
                pnJid = linked.find((j) => j.endsWith('@s.whatsapp.net')) || null;
                if (pnJid) break;
            }
        }
        const lid = forms.find((j) => j.endsWith('@lid'));
        const mapping = sock?.signalRepository?.lidMapping;
        if (!pnJid && lid && typeof mapping?.getPNForLID === 'function') {
            try {
                const mapped = await mapping.getPNForLID(lid);
                if (mapped && String(mapped).includes('@')) pnJid = String(mapped).replace(/:\d+@/, '@');
            } catch {}
        }
    }
    return { jid, pnJid, name: name || '', label: identityLabel({ name, pnJid, jid }) };
}

async function storeMessage(sock, message) {
    try {
        const config = await loadAntideleteConfig();
        if (!config.enabled) return;
        if (!message.key?.id || !message.message) return;

        const messageId = message.key.id;
        const chatJid = message.key.remoteJid || '';
        const sender = message.key.participant || chatJid;
        const { inner, isViewOnce } = unwrapMessage(message);
        const { content, mediaType, media, ext, typeLabel } = extractContent(inner);

        let mediaPath = '';
        let mediaError = '';
        if (mediaType && media) {
            mediaPath = path.join(TEMP_MEDIA_DIR, `${messageId}.${ext}`);
            try {
                await downloadToFile(media, mediaType, mediaPath);
                if (!fs.existsSync(mediaPath) || fs.statSync(mediaPath).size === 0) throw new Error('empty download');
            } catch (err) {
                // Keep the record: a failed download must not lose the
                // caption/text or the fact the media existed.
                mediaError = err.message;
                mediaPath = '';
            }
        }

        const storeKey = `${chatJid}:${messageId}`;
        if (!messageStore.has(storeKey) && messageStore.size >= MAX_STORED_MESSAGES) {
            const oldest = messageStore.keys().next().value;
            const evicted = messageStore.get(oldest);
            if (evicted?.mediaPath) { try { fs.unlinkSync(evicted.mediaPath); } catch {} }
            messageStore.delete(oldest);
        }
        const ts = Number(message.messageTimestamp?.low ?? message.messageTimestamp) || Math.floor(Date.now() / 1000);
        messageStore.set(storeKey, {
            content, mediaType, mediaPath, mediaError, typeLabel, isViewOnce,
            mimetype: media?.mimetype || '', fileName: media?.fileName || '',
            ptt: !!media?.ptt,
            sender, senderAltJids: altJidsOf(message.key), pushName: message.pushName || '',
            chatJid, group: chatJid.endsWith('@g.us') ? chatJid : null,
            sentAt: ts * 1000
        });

        if (isViewOnce && mediaPath && fs.existsSync(mediaPath)) {
            try {
                const owner = await ownerJid(sock);
                if (owner && (mediaType === 'image' || mediaType === 'video')) {
                    const who = await resolveIdentity(sock, sender, altJidsOf(message.key), null, message.pushName);
                    await sock.sendMessage(owner, {
                        [mediaType]: { url: mediaPath },
                        caption: `*Anti-ViewOnce ${mediaType}*\nFrom: ${who.label}${content ? `\n${content}` : ''}`,
                        mentions: who.pnJid ? [who.pnJid] : []
                    });
                    // Keep the file: antidelete still needs it if the
                    // view-once message itself is later deleted.
                }
            } catch {}
        }
    } catch (err) {
        console.error('storeMessage error:', err);
    }
}

async function handleMessageRevocation(sock, revocationMessage) {
    try {
        const config = await loadAntideleteConfig();
        if (!config.enabled) return;

        const protocol = revocationMessage.message?.protocolMessage
            || unwrapMessage(revocationMessage).inner?.protocolMessage;
        const messageId = protocol?.key?.id;
        if (!messageId) return;
        const chatJid = revocationMessage.key?.remoteJid || protocol.key.remoteJid || '';
        const deletedBy = revocationMessage.key?.participant || protocol.key.participant || chatJid;
        const owner = await ownerJid(sock);
        if (!owner) return;

        const original = messageStore.get(`${chatJid}:${messageId}`)
            || [...messageStore.entries()].find(([k]) => k.endsWith(`:${messageId}`))?.[1];
        if (!original) return;

        let participants = null;
        let groupName = '';
        if (original.group) {
            try {
                const meta = await sock.groupMetadata(original.group);
                groupName = meta?.subject || '';
                participants = meta?.participants || null;
                try { require('../lib/customBaileys').identity.getDefaultAliasStore().learnFromGroupMetadata(meta); } catch {}
            } catch {}
        }

        const senderWho = await resolveIdentity(sock, original.sender, original.senderAltJids, participants, original.pushName);
        const deleterWho = await resolveIdentity(sock, deletedBy, altJidsOf(revocationMessage.key), participants, revocationMessage.pushName);
        const samePerson = (senderWho.pnJid && deleterWho.pnJid)
            ? senderWho.pnJid === deleterWho.pnJid
            : original.sender === deletedBy;
        // Own deletions are not reported.
        if (deleterWho.pnJid === owner || deletedBy === owner) return;

        const lines = ['*🔰 ANTIDELETE REPORT 🔰*', '', `*👤 From:* ${senderWho.label}`];
        if (!samePerson) lines.push(`*🗑️ Deleted by:* ${deleterWho.label}`);
        lines.push(groupName ? `*👥 Group:* ${groupName}` : '*💬 Chat:* DM');
        lines.push(`*🕒 Deleted:* ${formatTime(Date.now())}`);
        if (original.sentAt) lines.push(`*✉️ Sent:* ${formatTime(original.sentAt)}`);
        if (original.isViewOnce) lines.push('*👁️ View-once:* yes');

        const hasMediaFile = !!(original.mediaType && original.mediaPath && fs.existsSync(original.mediaPath));
        if (original.content) {
            lines.push('', `*💬 Deleted ${original.typeLabel}:*`, ...original.content.split('\n').map((l) => `> ${l}`));
        } else if (!hasMediaFile) {
            lines.push('', `*💬 Deleted:* [${original.typeLabel}${original.mediaError ? ` — media download failed: ${original.mediaError}` : ' — no text'}]`);
        } else if (original.mediaError) {
            lines.push('', `⚠️ Media download failed: ${original.mediaError}`);
        }
        const report = lines.join('\n');
        const mentions = [...new Set([senderWho.pnJid, deleterWho.pnJid].filter(Boolean))];

        // Media carries the report as its caption (one message, no
        // repetition); audio/sticker cannot, so report text goes first.
        if (hasMediaFile && ['image', 'video', 'document'].includes(original.mediaType)) {
            const payload = { [original.mediaType]: { url: original.mediaPath }, caption: report, mentions };
            if (original.mediaType === 'document') {
                payload.mimetype = original.mimetype || 'application/octet-stream';
                payload.fileName = original.fileName || path.basename(original.mediaPath);
            }
            await sock.sendMessage(owner, payload);
        } else {
            await sock.sendMessage(owner, { text: report, mentions });
            if (hasMediaFile) {
                const payload = original.mediaType === 'audio'
                    ? { audio: { url: original.mediaPath }, mimetype: original.mimetype || 'audio/ogg', ptt: !!original.ptt }
                    : { sticker: { url: original.mediaPath } };
                await sock.sendMessage(owner, payload);
            }
        }

        if (original.mediaPath) { try { fs.unlinkSync(original.mediaPath); } catch {} }
        for (const [k, v] of messageStore) if (v === original) messageStore.delete(k);
    } catch (err) {
        console.error('handleMessageRevocation error:', err);
    }
}


module.exports = {
    command: 'antidelete',
    aliases: ['antidel', 'adel'],
    category: 'owner',
    description: 'Enable or disable antidelete feature to track deleted messages',
    usage: '.antidelete <on|off>',
    ownerOnly: true,

    async handler(sock, message, args, context = {}) {
        const chatId = context.chatId || message.key.remoteJid;
        const config = await loadAntideleteConfig();
        const action = args[0]?.toLowerCase();

        if (!action) {
            await sock.sendMessage(chatId, {
                text: `*🔰 ANTIDELETE SETUP 🔰*\n\n` +
                    `*Current Status:* ${config.enabled ? '✅ Enabled' : '❌ Disabled'}\n` +
                    `*Storage:* ${HAS_DB ? 'Database' : 'File System'}\n\n` +
                    `*Commands:*\n` +
                    `• \`.antidelete on\` - Enable\n` +
                    `• \`.antidelete off\` - Disable\n\n` +
                    `*Features:*\n` +
                    `• Track deleted messages\n` +
                    `• Save deleted media\n` +
                    `• Auto-save ViewOnce media\n` +
                    `• Send reports to owner`
            }, { quoted: message });
            return;
        }

        if (action === 'on') {
            config.enabled = true;
            await saveAntideleteConfig(config);
            await sock.sendMessage(chatId, {
                text: `✅ *Antidelete enabled!*\n\n` +
                    `Storage: ${HAS_DB ? 'Database' : 'File System'}\n\n` +
                    `The bot will now:\n` +
                    `• Track all messages\n` +
                    `• Monitor deleted messages\n` +
                    `• Save ViewOnce media\n` +
                    `• Send deletion reports to owner`
            }, { quoted: message });
        } else if (action === 'off') {
            config.enabled = false;
            await saveAntideleteConfig(config);
            await sock.sendMessage(chatId, {
                text: `❌ *Antidelete disabled!*\n\n` +
                    `The bot will no longer track deleted messages.`
            }, { quoted: message });
        } else {
            await sock.sendMessage(chatId, {
                text: '❌ *Invalid command*\n\nUse: `.antidelete on/off`'
            }, { quoted: message });
        }
    },

    handleMessageRevocation,
    storeMessage,
    _internals: { unwrapMessage, extractContent, identityLabel, messageStore },
    loadAntideleteConfig,
    saveAntideleteConfig
};
