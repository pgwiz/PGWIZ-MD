'use strict';
/**
 * .sessions — owner admin commands for multi-session mode.
 * list | add <id> [number] | remove <id> [purge] | restart <id> |
 * stop <id> | pair <id> [number]
 * In single-session mode (default) this just explains how to enable it.
 */
module.exports = {
    command: 'sessions',
    aliases: ['session', 'multisession'],
    category: 'owner',
    description: 'Manage WhatsApp sessions (multi-session mode)',
    usage: '.sessions list|add|remove|restart|stop|pair',
    ownerOnly: true,

    async handler(sock, message, args, context = {}) {
        const chatId = context.chatId || message.key.remoteJid;
        const manager = global.multiSessionManager;
        if (!manager) {
            await sock.sendMessage(chatId, {
                text: 'ℹ️ Single-session mode (default). Set `MULTI_SESSION=true` and restart to run several numbers from this deployment. See docs/MULTI-SESSION.md.'
            }, { quoted: message });
            return;
        }
        const reply = await manager.handleAdminCommand(args || []);
        await sock.sendMessage(chatId, { text: reply }, { quoted: message });
    }
};
