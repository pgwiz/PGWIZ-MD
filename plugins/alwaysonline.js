const store = require('../lib/lightweight_store');
const settings = require('../settings');

function parseEnvBoolean(value, fallback = false) {
    if (value === undefined || value === null || String(value).trim() === '') return fallback;
    const s = String(value).toLowerCase().trim();
    return s === 'true' || s === '1' || s === 'yes' || s === 'on';
}

async function isAlwaysOnlineEnabled() {
    if (typeof global.alwaysOnlineState === 'boolean') {
        return global.alwaysOnlineState;
    }
    try {
        const config = await store.getSetting('global', 'presenceConfig');
        if (config && typeof config.alwaysOnline === 'boolean') {
            global.alwaysOnlineState = config.alwaysOnline;
            return config.alwaysOnline;
        }
    } catch {}
    const envVal = process.env.ALWAYS_ONLINE || process.env.ALWAYS_ONLINE_PRESENCE;
    const isEn = (envVal !== undefined && String(envVal).trim() !== '') 
        ? parseEnvBoolean(envVal, false) 
        : (settings.alwaysOnline ?? false);
    global.alwaysOnlineState = isEn;
    return isEn;
}

const isWsOpen = (ws) => Boolean(ws && (ws.isOpen === true || ws.readyState === 1 || ws.socket?.readyState === 1));

// Gentle keepalive heartbeat (WhatsApp companion presence keepalive pulse without flooding)
function startAlwaysOnlineLoop(sock) {
    stopAlwaysOnlineLoop();
    if (!sock || !isWsOpen(sock.ws)) return;

    // Send initial presence if socket is open
    sendOnlinePresence(sock);

    // Refresh every 90 seconds (safe interval that keeps presence active without rate limits or socket desync)
    global.alwaysOnlineInterval = setInterval(async () => {
        if (!sock || !isWsOpen(sock.ws)) {
            stopAlwaysOnlineLoop();
            return;
        }
        const isOnline = await isAlwaysOnlineEnabled();
        if (!isOnline) {
            stopAlwaysOnlineLoop(sock);
            return;
        }
        sendOnlinePresence(sock);
    }, 90000);
    if (global.alwaysOnlineInterval && typeof global.alwaysOnlineInterval.unref === 'function') {
        global.alwaysOnlineInterval.unref();
    }

    console.log('[PRESENCE] 🟢 Always-Online 90s keepalive pulse active');
}

function stopAlwaysOnlineLoop(sock = null, forceOffline = false) {
    if (global.alwaysOnlineInterval) {
        clearInterval(global.alwaysOnlineInterval);
        global.alwaysOnlineInterval = null;
    }
    if (forceOffline && sock && isWsOpen(sock.ws)) {
        sendOfflinePresence(sock);
    }
}

async function sendOnlinePresence(sock) {
    if (!sock || !isWsOpen(sock.ws)) return;
    try {
        const ghostMode = await store.getSetting('global', 'stealthMode');
        if (ghostMode && ghostMode.enabled) return;

        await sock.sendPresenceUpdate('available').catch(() => {});
    } catch {}
}

async function sendOfflinePresence(sock) {
    if (!sock || !isWsOpen(sock.ws)) return;
    try {
        await sock.sendPresenceUpdate('unavailable').catch(() => {});
    } catch {}
}

module.exports = {
    command: 'alwaysonline',
    aliases: ['alwayson', 'autoonline', 'online'],
    category: 'owner',
    description: 'Toggle continuous online presence 24/7 (on/off)',
    usage: '.alwaysonline <on|off>',
    ownerOnly: true,

    async handler(sock, message, args, context = {}) {
        const chatId = context.chatId || message.key.remoteJid;
        const channelInfo = context.channelInfo || {};
        const action = args[0] ? args[0].toLowerCase().trim() : '';

        try {
            const isCurrentOnline = await isAlwaysOnlineEnabled();
            const ghostMode = await store.getSetting('global', 'stealthMode');
            const ghostActive = !!(ghostMode && ghostMode.enabled);

            if (!action || action === 'status') {
                const statusText = '*🟢 ALWAYS ONLINE SETTINGS*\n\n' +
                    '*Status:* ' + (isCurrentOnline ? '✅ Enabled (Online 24/7 Keepalive)' : '❌ Disabled (Standard Offline)') + '\n' +
                    '*Stealth Mode:* ' + (ghostActive ? '👻 Active' : '❌ Inactive') + '\n\n' +
                    '*Commands:*\n' +
                    '• `.alwaysonline on` - Stay online 24/7 continuously (smooth keepalive pulse)\n' +
                    '• `.alwaysonline off` - Go offline when idle (releases phone push notifications)';
                return await sock.sendMessage(chatId, { text: statusText, ...channelInfo }, { quoted: message });
            }

            if (action === 'on' || action === 'enable' || action === 'true' || action === '1') {
                global.alwaysOnlineState = true;
                process.env.ALWAYS_ONLINE = 'true';
                await store.saveSetting('global', 'presenceConfig', { alwaysOnline: true });

                if (!ghostActive) {
                    startAlwaysOnlineLoop(sock);
                    await sock.sendPresenceUpdate('available').catch(() => {});
                }

                return await sock.sendMessage(chatId, {
                    text: '✅ *Always-Online is now ENABLED!*\n\nBot will now maintain continuous online presence stably without WebSocket congestion.',
                    ...channelInfo
                }, { quoted: message });
            }

            if (action === 'off' || action === 'disable' || action === 'false' || action === '0') {
                global.alwaysOnlineState = false;
                process.env.ALWAYS_ONLINE = 'false';
                await store.saveSetting('global', 'presenceConfig', { alwaysOnline: false });

                stopAlwaysOnlineLoop(sock, true);
                await sock.sendPresenceUpdate('unavailable').catch(() => {});

                return await sock.sendMessage(chatId, {
                    text: '❌ *Always-Online is now DISABLED.*\n\nPresence set to unavailable. Phone will now receive push notifications normally without desktop client suppression.',
                    ...channelInfo
                }, { quoted: message });
            }

            return await sock.sendMessage(chatId, {
                text: '❌ *Invalid option!* Use: `.alwaysonline on` or `.alwaysonline off`',
                ...channelInfo
            }, { quoted: message });

        } catch (error) {
            console.error('Error in alwaysonline command:', error);
            await sock.sendMessage(chatId, { text: '❌ Error updating always-online.' }, { quoted: message });
        }
    },

    isAlwaysOnlineEnabled,
    startAlwaysOnlineLoop,
    stopAlwaysOnlineLoop,
    sendOnlinePresence,
    sendOfflinePresence
};
