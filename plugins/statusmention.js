'use strict';
/**
 * Status-mention moderation for groups.
 * When someone mentions the group in their status, WhatsApp delivers a
 * groupStatusMentionMessage notice into the group. Per-group action:
 *   off | notify (default) | warn | kick
 * warn: warn each time, kick after warnLimit warnings.
 * Owner/admins exempt. Settings persisted via lightweight_store.
 */
const store = require('../lib/lightweight_store');
const { getStatusMentionInfo, maskStatusJid } = require('../lib/customBaileys');

const ACTIONS = ['off', 'notify', 'warn', 'kick'];
const DEFAULTS = { action: 'notify', warnLimit: 3 };
const warnCounts = new Map(); // `${chatId}:${sender}` -> count (also persisted)

async function readSetting(chatId) {
    try {
        const per = await store.getSetting(chatId, 'statusMention').catch(() => null);
        if (per && ACTIONS.includes(per.action)) return { ...DEFAULTS, ...per };
        const global = await store.getSetting('global', 'statusMention').catch(() => null);
        if (global && ACTIONS.includes(global.action)) return { ...DEFAULTS, ...global };
    } catch (_) {}
    return { ...DEFAULTS };
}

async function writeSetting(chatId, cfg) {
    await store.saveSetting(chatId, 'statusMention', cfg);
}

function isAdmin(participants, jid) {
    const norm = (j) => String(j || '').replace(/:\d+@/, '@');
    const p = (participants || []).find(x => norm(x.id) === norm(jid) || norm(x.lid) === norm(jid) || norm(x.phoneNumber) === norm(jid));
    return !!(p && (p.admin === 'admin' || p.admin === 'superadmin'));
}

async function handleStatusMention(sock, chatId, message, senderId) {
    try {
        if (!chatId?.endsWith('@g.us') || message?.key?.fromMe) return false;
        const info = getStatusMentionInfo(message);
        if (!info) return false;
        const cfg = await readSetting(chatId);
        if (cfg.action === 'off') return true;
        const meta = await sock.groupMetadata(chatId).catch(() => null);
        const participants = meta?.participants || [];
        if (isAdmin(participants, senderId)) return true;
        console.log(`[STATUS-MENTION] group=${maskStatusJid(chatId)} sender=${maskStatusJid(senderId)} action=${cfg.action}`);
        const tag = `@${String(senderId).split('@')[0].split(':')[0]}`;
        const admins = participants.filter(p => p.admin).map(p => p.id).filter(Boolean);
        if (cfg.action === 'notify') {
            await sock.sendMessage(chatId, {
                text: `📢 ${tag} mentioned this group in their status.`,
                mentions: [senderId, ...admins]
            }).catch(() => {});
        } else if (cfg.action === 'warn') {
            const k = `${chatId}:${senderId}`;
            let count = (warnCounts.get(k) || 0) + 1;
            try {
                const saved = await store.getSetting(chatId, `statusMentionWarns:${senderId}`).catch(() => null);
                if (typeof saved === 'number') count = saved + 1;
                await store.saveSetting(chatId, `statusMentionWarns:${senderId}`, count);
            } catch (_) {}
            warnCounts.set(k, count);
            if (count >= (cfg.warnLimit || 3)) {
                await sock.sendMessage(chatId, { text: `🚫 ${tag} removed: status-mention limit (${count}/${cfg.warnLimit}) reached.`, mentions: [senderId] }).catch(() => {});
                await sock.groupParticipantsUpdate(chatId, [senderId], 'remove').catch(e => console.error('[STATUS-MENTION] kick failed:', e.message));
                warnCounts.delete(k);
                try { await store.saveSetting(chatId, `statusMentionWarns:${senderId}`, 0); } catch (_) {}
            } else {
                await sock.sendMessage(chatId, { text: `⚠️ ${tag}, mentioning this group in your status is not allowed. Warning ${count}/${cfg.warnLimit}.`, mentions: [senderId] }).catch(() => {});
            }
        } else if (cfg.action === 'kick') {
            await sock.sendMessage(chatId, { text: `🚫 ${tag} removed for mentioning this group in their status.`, mentions: [senderId] }).catch(() => {});
            await sock.groupParticipantsUpdate(chatId, [senderId], 'remove').catch(e => console.error('[STATUS-MENTION] kick failed:', e.message));
        }
        return true;
    } catch (e) {
        console.error('[STATUS-MENTION] error:', e.message);
        return false;
    }
}

module.exports = {
    command: 'statusmention',
    aliases: ['antistatusmention', 'statusmentionguard'],
    category: 'group',
    description: 'Status-mention moderation in groups: off|notify|warn|kick',
    usage: '.statusmention [off|notify|warn|kick] [warnlimit <n>]',
    groupOnly: true,
    adminOnly: true,
    handleStatusMention,
    readSetting,
    async handler(sock, message, args, context = {}) {
        const chatId = context.chatId || message.key.remoteJid;
        if (!chatId.endsWith('@g.us')) return sock.sendMessage(chatId, { text: 'Group only.' }, { quoted: message });
        const cfg = await readSetting(chatId);
        const sub = (args[0] || '').toLowerCase();
        if (!sub) {
            return sock.sendMessage(chatId, { text: `📢 *Status Mention Guard*\nAction: *${cfg.action}*\nWarn limit: *${cfg.warnLimit}*\n\nUsage: .statusmention off|notify|warn|kick\n.statusmention warnlimit <n>` }, { quoted: message });
        }
        if (sub === 'warnlimit') {
            const n = parseInt(args[1], 10);
            if (!n || n < 1 || n > 10) return sock.sendMessage(chatId, { text: 'Warn limit must be 1-10.' }, { quoted: message });
            cfg.warnLimit = n;
            await writeSetting(chatId, cfg);
            return sock.sendMessage(chatId, { text: `✅ Warn limit set to ${n}.` }, { quoted: message });
        }
        if (!ACTIONS.includes(sub)) return sock.sendMessage(chatId, { text: 'Use: off | notify | warn | kick' }, { quoted: message });
        cfg.action = sub;
        await writeSetting(chatId, cfg);
        return sock.sendMessage(chatId, { text: `✅ Status-mention action set to *${sub}* for this group.` }, { quoted: message });
    }
};
