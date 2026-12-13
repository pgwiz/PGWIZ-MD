
const fs = require('fs');
const path = require('path');
const settings = require('../settings');
const store = require('./lightweight_store');
const commandHandler = require('./commandHandler');
const { printMessage, printLog } = require('./print');
const { isBanned } = require('./isBanned');
const { isSudo } = require('./index');
const isOwnerOrSudo = require('./isOwner');
const isAdmin = require('./isAdmin');
const { senderAltIds } = require('./identity');
const { isSessionOwner } = require('./multi/config');
// Multi-session: per-session config rides on the socket (socketFactory).
// Absent in single-session mode -> global settings, behaviour unchanged.
function sessionPrefixes(sock) {
    const cfg = sock && sock.__pgwizSessionConfig;
    return (cfg && Array.isArray(cfg.prefixes) && cfg.prefixes.length) ? cfg.prefixes : settings.prefixes;
}
function safeRequire(modulePath, fallback = {}) {
    try {
        return require(modulePath);
    } catch (err) {
        if (err && err.code !== 'MODULE_NOT_FOUND') {
            console.error(`[HANDLER] Optional module error for ${modulePath}:`, err.message);
        }
        return fallback;
    }
}

const { handleAutoread = async () => {} } = safeRequire('../plugins/autoread');
const { handleAutotypingForMessage = async () => {}, showTypingAfterCommand = async () => {} } = safeRequire('../plugins/autotyping');
const { storeMessage = async () => {}, handleMessageRevocation = async () => {} } = safeRequire('../plugins/antidelete');
const { saveViewOnce = async () => {} } = safeRequire('../plugins/antivv');
const { handleBadwordDetection = async () => {} } = safeRequire('./antibadword');
const { handleLinkDetection = async () => {} } = safeRequire('../plugins/antilink');
const { handleTagDetection = async () => {} } = safeRequire('../plugins/antitag');
const { handleStatusMention = async () => false } = safeRequire('../plugins/statusmention');
const { handleMentionDetection = async () => {} } = safeRequire('../plugins/mention');
const { handleChatbotResponse = async () => {} } = safeRequire('../plugins/chatbot');
const { handleTicTacToeMove = async () => {} } = safeRequire('../plugins/tictactoe');
const { addCommandReaction = async () => {}, handleAutoReact = async () => {} } = safeRequire('./reactions');

function sanitizeJid(jid) {
    if (!jid) return '';
    if (jid.endsWith('@g.us')) return jid;
    if (jid === 'status@broadcast') return jid;
    return jid.replace(/:\d+@/, '@');
}
const channelButton = {
    type: 'url',
    text: '📢 Open Channel',
    url: settings.channelLink || 'https://whatsapp.com/channel/0029Va8cpObHwXbDoZE9VY3K'
};

const channelInfo = {
    buttons: [
        channelButton
    ]
};

const MONGO_URL = process.env.MONGO_URL;
const POSTGRES_URL = process.env.POSTGRES_URL;
const MYSQL_URL = process.env.MYSQL_URL;
const SQLITE_URL = process.env.DB_URL;
const HAS_DB = !!(MONGO_URL || POSTGRES_URL || MYSQL_URL || SQLITE_URL);
const STICKER_FILE = path.join(__dirname, '../data/sticker_commands.json');

let _stickerCache = { mtimeMs: 0, data: {} };
async function getStickerCommands() {
    if (HAS_DB) {
        const data = await store.getSetting('global', 'stickerCommands');
        return data || {};
    } else {
        try {
            const stat = fs.statSync(STICKER_FILE);
            if (stat.mtimeMs !== _stickerCache.mtimeMs) {
                _stickerCache = { mtimeMs: stat.mtimeMs, data: JSON.parse(fs.readFileSync(STICKER_FILE, 'utf8')) };
            }
            return _stickerCache.data;
        } catch {
            return {};
        }
    }
}

const globalProcessedMsgIds = new Set();
// FIFO cap: evict oldest ids instead of clear-all (clear-all dropped
// dedupe protection for every recent message at once).
const MAX_PROCESSED_MSG_IDS = 5000;
function rememberProcessedMsgId(id) {
    globalProcessedMsgIds.add(id);
    if (globalProcessedMsgIds.size > MAX_PROCESSED_MSG_IDS) {
        const it = globalProcessedMsgIds.values();
        for (let i = 0; i < 1000; i++) {
            const n = it.next();
            if (n.done) break;
            globalProcessedMsgIds.delete(n.value);
        }
    }
}

async function handleMessages(sock, messageUpdate) {
    try {
        const { messages, type, requestId } = messageUpdate;
        if (type !== 'notify' && type !== 'append') return;

        for (const message of (messages || [])) {
            if (!message?.message || !message.key?.id) continue;

            const chatId = sanitizeJid(message.key.remoteJid);
            const isBroadcast = chatId === 'status@broadcast';

            // Check if message was recovered via retry or Peer Data Operation (PDO) placeholder resend
            const isRecoveredRetry = (message.retryCount && message.retryCount > 0) || !!requestId;

            const dedupeId = `${message.key.remoteJid || ''}_${message.key.id}_${message.key.fromMe ? '1' : '0'}`;
            if (!isRecoveredRetry && globalProcessedMsgIds.has(dedupeId)) continue;
            rememberProcessedMsgId(dedupeId);

            // Ignore old messages (prevent processing backlog)
            // BUT: Always process broadcast/status messages regardless of age, and bypass for recovered retries
            let ts = message.messageTimestamp;
            if (typeof ts === 'object' && ts !== null) ts = ts.low || (ts.toNumber ? ts.toNumber() : 0);
            const messageAge = ts ? ((Date.now() / 1000) - ts) : 0;

            // Only log high latency (> 5 seconds) when verbose
            if (messageAge > 5 && (process.env.VERBOSE_LOGS === 'true' || process.env.DEBUG === 'true')) console.log(`[LATENCY] ${messageAge.toFixed(3)}s`);

            // Ignore old backlog messages on restart/reconnect (allow up to 60s for synced/always-online messages)
            const nowSec = Date.now() / 1000;
            const bootTime = global.botLaunchTimestamp || (nowSec - 15);
            if (!isRecoveredRetry && ts && (messageAge > 60 || ts < bootTime - 10) && !isBroadcast) {
                continue;
            }

            // Unwrap message wrappers (ephemeral, viewOnce, deviceSent)
            let innerMsg = message.message;
            if (innerMsg?.ephemeralMessage?.message) innerMsg = innerMsg.ephemeralMessage.message;
            if (innerMsg?.viewOnceMessage?.message) innerMsg = innerMsg.viewOnceMessage.message;
            if (innerMsg?.viewOnceMessageV2?.message) innerMsg = innerMsg.viewOnceMessageV2.message;
            if (innerMsg?.deviceSentMessage?.message) innerMsg = innerMsg.deviceSentMessage.message;
            if (innerMsg?.documentWithCaptionMessage?.message) innerMsg = innerMsg.documentWithCaptionMessage.message;

            const mainType = innerMsg ? (Object.keys(innerMsg)[0] || 'unknown') : 'unknown';

            // Skip edited message re-execution
            if (mainType === 'editedMessage' || message.message?.editedMessage) {
                continue;
            }

            // Fast-path: protocol messages (receipts, keepalives, key syncs)
            if (mainType === 'protocolMessage') {
                if (innerMsg.protocolMessage?.type === 0) {
                    printLog('info', 'Message deletion detected');
                    await handleMessageRevocation(sock, message);
                }
                continue; // Skip database reads, autoread, and command parsing for protocol packets
            }

        let interactiveBtnId = '';
        if (innerMsg?.interactiveResponseMessage?.nativeFlowResponseMessage?.paramsJson) {
            try {
                const parsed = JSON.parse(innerMsg.interactiveResponseMessage.nativeFlowResponseMessage.paramsJson);
                interactiveBtnId = parsed.id || parsed.selectedId || '';
            } catch (_) {
                interactiveBtnId = innerMsg.interactiveResponseMessage.nativeFlowResponseMessage.paramsJson;
            }
        } else if (innerMsg?.interactiveResponseMessage?.body?.text) {
            interactiveBtnId = innerMsg.interactiveResponseMessage.body.text;
        }

        const rawText =
            innerMsg?.conversation ||
            innerMsg?.extendedTextMessage?.text ||
            innerMsg?.imageMessage?.caption ||
            innerMsg?.videoMessage?.caption ||
            innerMsg?.buttonsResponseMessage?.selectedButtonId ||
            innerMsg?.listResponseMessage?.singleSelectReply?.selectedRowId ||
            innerMsg?.templateButtonReplyMessage?.selectedId ||
            interactiveBtnId ||
            '';

        const pushName = message.pushName || 'Unknown';
        const senderNum = (message.key.participant || chatId || '').split('@')[0];
        const isGroup = chatId.endsWith('@g.us');
        const contextLabel = isGroup ? `Group (${chatId.split('@')[0]})` : `DM`;
        const textSnippet = rawText.trim() ? ` -> "${rawText.trim().substring(0, 60)}"` : '';

        const typeEmoji = {
            'conversation': '💬',
            'extendedTextMessage': '💬',
            'imageMessage': '🖼️',
            'videoMessage': '🎥',
            'audioMessage': '🎵',
            'stickerMessage': '🎨',
            'documentMessage': '📄',
            'reactionMessage': '👍',
            'protocolMessage': '⚙️',
            'contactMessage': '👤',
            'locationMessage': '📍',
            'pollCreationMessage': '📊'
        }[mainType] || '📨';

        if (process.env.VERBOSE_LOGS === 'true' || process.env.DEBUG === 'true') {
            console.log(`${typeEmoji} [MSG] Type: ${mainType} | From: ${pushName} (${senderNum}) in ${contextLabel}${textSnippet}`);
        }

        // Handle autoread (non-blocking background execution)
        (async () => {
            try {
                const ghostMode = await store.getSetting('global', 'stealthMode');
                if (!ghostMode || !ghostMode.enabled) {
                    await handleAutoread(sock, message);
                }
            } catch (err) {
                await handleAutoread(sock, message).catch(() => {});
            }
        })().catch(() => {});

        if (message.message?.protocolMessage?.type === 0) {
            printLog('info', 'Message deletion detected');
            await handleMessageRevocation(sock, message);
            continue;
        }
        storeMessage(sock, message).catch(err => printLog('error', `Store message failed: ${err.message}`));
        saveViewOnce(sock, message).catch(err => printLog('error', `Antivv Error: ${err.message}`));

        const senderId = message.key.participant || message.key.remoteJid;

        if (message.message?.stickerMessage) {
            const fileSha256 = message.message.stickerMessage.fileSha256;
            if (fileSha256) {
                const hash = Buffer.from(fileSha256).toString('base64');
                const stickers = await getStickerCommands();

                if (stickers[hash]) {
                    printLog('info', `🎨 Sticker command detected: ${stickers[hash].text}`);

                    const commandText = stickers[hash].text;
                    const [cmdName, ...cmdArgs] = commandText.split(' ');

                    let foundCommand = null;
                    let usedPrefix = '';

                    for (const prefix of sessionPrefixes(sock)) {
                        const testCmd = (prefix + cmdName).toLowerCase();
                        foundCommand = commandHandler.getCommand(testCmd, sessionPrefixes(sock));
                        if (foundCommand) {
                            usedPrefix = prefix;
                            break;
                        }
                    }

                    if (foundCommand) {
                        const senderIsSudo = await isSudo(senderId);
                        const senderIsOwnerOrSudo = await isOwnerOrSudo(senderId, sock, chatId);
                        const isOwnerOrSudoCheck = message.key.fromMe || senderIsOwnerOrSudo ||
                        (sock.__pgwizSessionConfig ? isSessionOwner(sock.__pgwizSessionConfig, senderId) : false);

                        const botMode = await store.getBotMode();
                        const isAllowed = (() => {
                            if (isOwnerOrSudoCheck) return true;

                            switch (botMode) {
                                case 'public':
                                    return true;
                                case 'private':
                                case 'self':
                                    return false;
                                case 'groups':
                                    return isGroup;
                                case 'inbox':
                                    return !isGroup;
                                default:
                                    return true;
                            }
                        })();

                        if (!isAllowed) continue;

                        const userBanned = await isBanned(senderId, senderAltIds(message));
                        if (userBanned) continue;

                        if (foundCommand.strictOwnerOnly) {
                            const { isOwnerOnlyLidAware } = require('./isOwner');
                            if (!message.key.fromMe && !(await isOwnerOnlyLidAware(senderId, sock, chatId, message))) {
                                await sock.sendMessage(chatId, {
                                    text: '❌ This command is only available for the bot owner!',
                                    ...channelInfo
                                }, { quoted: message });
                                continue;
                            }
                        }

                        if (foundCommand.ownerOnly && !message.key.fromMe && !senderIsOwnerOrSudo) {
                            await sock.sendMessage(chatId, {
                                text: '❌ This command is only available for the owner or sudo users!',
                                ...channelInfo
                            }, { quoted: message });
                            continue;
                        }

                        if (foundCommand.groupOnly && !isGroup) {
                            await sock.sendMessage(chatId, {
                                text: 'This command can only be used in groups!',
                                ...channelInfo
                            }, { quoted: message });
                            continue;
                        }

                        let isSenderAdmin = false;
                        let isBotAdmin = false;

                        if ((foundCommand.adminOnly || foundCommand.needsAdminContext) && isGroup) {
                            const adminStatus = await isAdmin(sock, chatId, senderId);
                            isSenderAdmin = adminStatus.isSenderAdmin;
                            isBotAdmin = adminStatus.isBotAdmin;

                            if (foundCommand.adminOnly && !isBotAdmin) {
                                await sock.sendMessage(chatId, {
                                    text: '❌ Please make the bot an admin to use this command.',
                                    ...channelInfo
                                }, { quoted: message });
                                continue;
                            }

                            if (foundCommand.adminOnly && !isSenderAdmin && !message.key.fromMe && !senderIsOwnerOrSudo) {
                                await sock.sendMessage(chatId, {
                                    text: '❌ Sorry, only group admins can use this command.',
                                    ...channelInfo
                                }, { quoted: message });
                                continue;
                            }
                        }

                        const syntheticMessage = {
                            key: message.key,
                            message: {
                                extendedTextMessage: {
                                    text: usedPrefix + commandText,
                                    contextInfo: message.message.stickerMessage.contextInfo || {}
                                }
                            },
                            messageTimestamp: message.messageTimestamp,
                            pushName: message.pushName,
                            broadcast: message.broadcast
                        };

                        const context = {
                            chatId,
                            senderId,
                            isGroup,
                            isSenderAdmin,
                            isAdmin: isSenderAdmin,
                            senderAltIds: senderAltIds(message),
                            isBotAdmin,
                            senderIsOwnerOrSudo,
                            isOwnerOrSudoCheck,
                            channelInfo,
                            rawText: usedPrefix + commandText,
                            userMessage: (usedPrefix + commandText).toLowerCase(),
                            messageText: usedPrefix + commandText
                        };

                        try {
                            await foundCommand.handler(sock, syntheticMessage, cmdArgs, context);
                            addCommandReaction(sock, message).catch(() => {});
                            showTypingAfterCommand(sock, chatId).catch(() => {});
                            printLog('success', `✅ Sticker command executed: ${commandText}`);
                        } catch (error) {
                            printLog('error', `❌ Sticker command error [${commandText}]: ${error.message}`);
                            console.error(error.stack);
                            await sock.sendMessage(chatId, {
                                text: `❌ Error executing sticker command: ${error.message}`,
                                ...channelInfo
                            }, { quoted: message });
                        }
                    } else {
                        printLog('warning', `⚠️ Sticker command not found: ${commandText}`);
                    }

                    continue;
                }
            }
        }

        const msg = message.message;
        interactiveBtnId = '';
        const rawInteractive = msg?.interactiveResponseMessage || 
            msg?.viewOnceMessage?.message?.interactiveResponseMessage ||
            msg?.viewOnceMessageV2?.message?.interactiveResponseMessage ||
            msg?.ephemeralMessage?.message?.interactiveResponseMessage;

        if (rawInteractive?.nativeFlowResponseMessage?.paramsJson) {
            try {
                const parsed = JSON.parse(rawInteractive.nativeFlowResponseMessage.paramsJson);
                interactiveBtnId = parsed.id || parsed.selectedId || '';
            } catch (_) {
                interactiveBtnId = rawInteractive.nativeFlowResponseMessage.paramsJson;
            }
        } else if (rawInteractive?.body?.text) {
            interactiveBtnId = rawInteractive.body.text;
        }

        let extractedText =
            msg?.conversation ||
            msg?.extendedTextMessage?.text ||
            msg?.imageMessage?.caption ||
            msg?.videoMessage?.caption ||
            msg?.buttonsResponseMessage?.selectedButtonId ||
            msg?.listResponseMessage?.singleSelectReply?.selectedRowId ||
            msg?.templateButtonReplyMessage?.selectedId ||
            interactiveBtnId ||
            msg?.ephemeralMessage?.message?.conversation ||
            msg?.ephemeralMessage?.message?.extendedTextMessage?.text ||
            msg?.deviceSentMessage?.message?.conversation ||
            msg?.deviceSentMessage?.message?.extendedTextMessage?.text ||
            msg?.viewOnceMessage?.message?.conversation ||
            msg?.viewOnceMessage?.message?.extendedTextMessage?.text ||
            rawText ||
            '';

        const messageText = extractedText.trim();
        const userMessage = messageText.toLowerCase();

        // Convenience shortcuts on the message object
        message.reply = (text, opts) => (sock.reply ? sock.reply(chatId, text, message, opts) : sock.sendMessage(chatId, { text: String(text), ...channelInfo, ...opts }, { quoted: message }));
        message.react = (emoji) => (sock.react ? sock.react(message, emoji) : Promise.resolve());

        const senderIsSudo = await isSudo(senderId);
        const senderIsOwnerOrSudo = await isOwnerOrSudo(senderId, sock, chatId);
        const isOwnerOrSudoCheck = message.key.fromMe || senderIsOwnerOrSudo ||
                        (sock.__pgwizSessionConfig ? isSessionOwner(sock.__pgwizSessionConfig, senderId) : false);

        if (senderIsOwnerOrSudo) {
            printLog('info', `Owner/Sudo detected: ${senderId.split('@')[0]}`);
        }

        // Diagnostic: log message type and extracted text for non-empty messages
        if (msg && !message.message?.protocolMessage && !message.message?.stickerMessage) {
            const msgTypes = Object.keys(msg).join(',');
            printLog('debug', `MsgType: [${msgTypes}] Text: "${messageText.substring(0,50)}"`);
        }

        // Startup debug reply handling: owner can reply with `.menu` to confirm bot health
        try {
            if (global.startupDebug && global.startupDebug.pending) {
                // expire check if necessary
                if (Date.now() > (global.startupDebug.expiresAt || 0)) {
                    global.startupDebug.pending = false;
                } else {
                    const owners = global.startupDebug.ownerJids || [];
                    if (owners.includes(chatId)) {
                        if (userMessage === '.menu') {
                            // mark as verified but allow normal command flow to process the .menu command
                            global.startupDebug.pending = false;
                            global.startupDebug.verifiedAt = Date.now();
                            printLog('success', `Startup debug confirmed by ${chatId.split('@')[0]}`);

                            // send a short confirmation to the owner (bot will also send the menu via normal command handler)
                            await sock.sendMessage(chatId, { text: '✅ Startup check: `.menu` received — menu has been sent. Bot is OK.' });
                        } else if (userMessage && userMessage.length > 0 && userMessage !== '') {
                            // owner replied but did not send .menu — record reply time
                            global.startupDebug.repliedAt = Date.now();
                            printLog('info', `Startup debug reply received from ${chatId.split('@')[0]} (no .menu)`);
                        }
                    }
                }
            }
        } catch (e) {
            // non-fatal
            printLog('error', `Startup debug handler error: ${e.message}`);
        }

        if (message.message?.buttonsResponseMessage) {
            const buttonId = message.message.buttonsResponseMessage.selectedButtonId;
            printLog('info', `Button response: ${buttonId}`);

            if (buttonId === 'channel') {
                await sock.sendMessage(chatId, {
                    text: '*Join our Channel:*\n[https://whatsapp.com/channel/0029Va8cpObHwXbDoZE9VY3K](https://whatsapp.com/channel/0029Va8cpObHwXbDoZE9VY3K)'
                }, { quoted: message });
                continue;
            } else if (buttonId === 'owner') {
                const ownerCommand = safeRequire('../plugins/owner');
                if (typeof ownerCommand === 'function') {
                    await ownerCommand(sock, chatId);
                }
                continue;
            } else if (buttonId === 'support') {
                await sock.sendMessage(chatId, {
                    text: `*Support*\n\nhttps://whatsapp.com/channel/0029Va8cpObHwXbDoZE9VY3K`
                }, { quoted: message });
                continue;
            }
        }

        const userBanned = await isBanned(senderId, senderAltIds(message));
        if (userBanned && !userMessage.startsWith('.unban')) {
            if (Math.random() < 0.1) {
                printLog('warning', `Banned user attempted command: ${senderId.split('@')[0]}`);
                await sock.sendMessage(chatId, {
                    text: 'You are banned from using the bot. Contact an admin to get unbanned.',
                    ...channelInfo
                });
            }
            continue;
        }

        if (/^\d+$/.test(userMessage)) {
            // Reply-to-menu <number> navigation
            const contextInfo = message.message?.extendedTextMessage?.contextInfo
                || message.message?.imageMessage?.contextInfo
                || message.message?.videoMessage?.contextInfo;
            const quotedMsg = contextInfo?.quotedMessage;
            if (quotedMsg && /^\d{1,2}$/.test(userMessage)) {
                const quotedText = quotedMsg.conversation
                    || quotedMsg.extendedTextMessage?.text
                    || quotedMsg.imageMessage?.caption
                    || quotedMsg.videoMessage?.caption
                    || quotedMsg.documentMessage?.caption
                    || quotedMsg.buttonsMessage?.contentText
                    || quotedMsg.templateMessage?.hydratedTemplate?.hydratedContentText
                    || '';
                const isMenuQuote = /Categories\(/i.test(quotedText)
                    || /\.menu\s*<number\|name>/i.test(quotedText)
                    || (/╭━━〔/.test(quotedText) && /\*\d+\.\*\s+/.test(quotedText));
                if (isMenuQuote) {
                    const menuPlugin = commandHandler.commands.get('menu');
                    if (menuPlugin && typeof menuPlugin.handler === 'function') {
                        await menuPlugin.handler(sock, message, [userMessage], {
                            chatId,
                            senderId,
                            isGroup,
                            senderIsSudo,
                            channelInfo,
                            userMessage,
                            rawText: messageText
                        });
                        continue;
                    }
                }
            }

            // Song Selection (loads the lazy plugin on first numeric reply)
            const songPlugin = typeof commandHandler.getLoadedCommand === 'function'
                ? commandHandler.getLoadedCommand('song')
                : commandHandler.commands.get('song');
            if (songPlugin && typeof songPlugin.handleSongSelection === 'function') {
                if (await songPlugin.handleSongSelection(sock, chatId, senderId, userMessage, message)) {
                    continue;
                }
            }

            // TicTacToe (Legacy)
            if (/^[1-9]$/.test(userMessage)) {
                await handleTicTacToeMove(sock, chatId, senderId, userMessage);
                continue;
            }
        }

        if (userMessage === 'surrender') {
            await handleTicTacToeMove(sock, chatId, senderId, userMessage);
            continue;
        }

        if (!message.key.fromMe) {
            // Fire-and-forget: a DB write per message must not block the
            // command path (counts are statistics, not gating).
            Promise.resolve(store.incrementMessageCount(chatId, senderId)).catch(() => {});
        }

        if (isGroup) {
            if (userMessage) {
                await handleBadwordDetection(sock, chatId, message, userMessage, senderId);
            }
            await handleLinkDetection(sock, chatId, message, userMessage, senderId);
            await handleStatusMention(sock, chatId, message, senderId);
        }

        if (!isGroup && !message.key.fromMe && !senderIsSudo) {
            try {
                const { readState: readPmBlockerState } = safeRequire('../plugins/pmblocker');
                const pmState = typeof readPmBlockerState === 'function' ? await readPmBlockerState() : null;
                if (pmState && pmState.enabled) {
                    printLog('warning', `PM blocked from: ${senderId.split('@')[0]}`);
                    await sock.sendMessage(chatId, {
                        text: pmState.message || 'Private messages are blocked. Please contact the owner in groups only.'
                    });
                    await new Promise(r => setTimeout(r, 1500));
                    try {
                        await sock.updateBlockStatus(chatId, 'block');
                        printLog('success', `Blocked user: ${senderId.split('@')[0]}`);
                    } catch (e) {
                        printLog('error', `Failed to block user: ${e.message}`);
                    }
                    continue;
                }
            } catch (e) {
                printLog('error', `PM blocker error: ${e.message}`);
            }
        }

        const usedPrefix = sessionPrefixes(sock).find(p => userMessage.startsWith(p));

        // Remote Control Logic: Ignore '_' commands if sent by self (fromMe)
        // This allows using '_' to control OTHER bots without triggering this one.
        // Ignore self-sent messages that do not start with a valid command prefix
        if (message.key.fromMe && !usedPrefix) {
            continue;
        }

        if (usedPrefix === '_' && message.key.fromMe) {
            continue;
        }

        const command = commandHandler.getCommand(userMessage, sessionPrefixes(sock));

        if (!usedPrefix && !command) {
            handleAutotypingForMessage(sock, chatId, userMessage).catch(() => {});
            handleAutoReact(sock, chatId, message, userMessage || messageText, isGroup).catch(() => {});

            if (isGroup) {
                await handleTagDetection(sock, chatId, message, senderId);
                await handleMentionDetection(sock, chatId, message);
            }

            const botMode = await store.getBotMode();
            const canUseChatbot = botMode === 'public' ||
                (botMode === 'groups' && isGroup) ||
                (botMode === 'inbox' && !isGroup) ||
                isOwnerOrSudoCheck;

            if (canUseChatbot && typeof handleChatbotResponse === 'function') {
                await handleChatbotResponse(sock, chatId, message, userMessage, senderId, innerMsg, messageText);
            }
            continue;
        }

        if (!command) {
            if (isGroup) {
                await handleTagDetection(sock, chatId, message, senderId);
                await handleMentionDetection(sock, chatId, message);
            }
            continue;
        }

        const botMode = await store.getBotMode();
        const isAllowed = (() => {
            if (isOwnerOrSudoCheck) return true;

            switch (botMode) {
                case 'public':
                    return true;
                case 'private':
                case 'self':
                    return false;
                case 'groups':
                    return isGroup;
                case 'inbox':
                    return !isGroup;
                default:
                    return true;
            }
        })();

        if (!isAllowed) {
            continue;
        }

        let args;
        let invokedCmd = '';
        if (usedPrefix) {
            const originalCommandText = messageText.slice(usedPrefix.length).trim();
            const parts = originalCommandText.split(/\s+/);
            invokedCmd = (parts[0] || '').toLowerCase();
            args = parts.slice(1);
        } else {
            const parts = messageText.trim().split(/\s+/);
            invokedCmd = (parts[0] || '').toLowerCase();
            args = parts.slice(1);
        }

        if (sock.__pgwizSessionConfig) {
            const cfg = sock.__pgwizSessionConfig;
            const names = [command.command, invokedCmd].filter(Boolean);
            const denied = names.some(n => (cfg.disabledCommands || []).includes(String(n).toLowerCase()));
            const notEnabled = cfg.enabledCommands &&
                !names.some(n => cfg.enabledCommands.includes(String(n).toLowerCase()));
            if (denied || notEnabled) continue; // per-session command config
        }

        if (command.strictOwnerOnly) {
            const { isOwnerOnlyLidAware } = require('./isOwner');
            if (!message.key.fromMe && !(await isOwnerOnlyLidAware(senderId, sock, chatId, message))) {
                await sock.sendMessage(chatId, {
                    text: '❌ This command is only available for the bot owner!\n\n_Sudo users cannot manage other sudo users._',
                    ...channelInfo
                }, { quoted: message });
                continue;
            }
        }

        if (command.ownerOnly && !message.key.fromMe && !senderIsOwnerOrSudo) {
            await sock.sendMessage(chatId, {
                text: '❌ This command is only available for the owner or sudo users!',
                ...channelInfo
            }, { quoted: message });
            continue;
        }

        if (command.groupOnly && !isGroup) {
            await sock.sendMessage(chatId, {
                text: 'This command can only be used in groups!',
                ...channelInfo
            }, { quoted: message });
            continue;
        }

        let isSenderAdmin = false;
        let isBotAdmin = false;

        if ((command.adminOnly || command.needsAdminContext) && isGroup) {
            const adminStatus = await isAdmin(sock, chatId, senderId);
            isSenderAdmin = adminStatus.isSenderAdmin;
            isBotAdmin = adminStatus.isBotAdmin;

            if (command.adminOnly && !isBotAdmin) {
                await sock.sendMessage(chatId, {
                    text: '❌ Please make the bot an admin to use this command.',
                    ...channelInfo
                }, { quoted: message });
                continue;
            }

            if (command.adminOnly && !isSenderAdmin && !message.key.fromMe && !senderIsOwnerOrSudo) {
                await sock.sendMessage(chatId, {
                    text: '❌ Sorry, only group admins can use this command.',
                    ...channelInfo
                }, { quoted: message });
                continue;
            }
        }

        const context = {
            command: command.command,
            commandName: invokedCmd,
            invokedCmd,
            usedPrefix,
            chatId,
            senderId,
            isGroup,
            isSenderAdmin,
            isAdmin: isSenderAdmin,
            senderAltIds: senderAltIds(message),
            isBotAdmin,
            senderIsOwnerOrSudo,
            isOwnerOrSudoCheck,
            channelInfo,
            rawText,
            userMessage,
            messageText,
            reply: message.reply,
            react: message.react,
            getBuffer: (url, opts) => (sock.getBuffer ? sock.getBuffer(url, opts) : (global.getBuffer ? global.getBuffer(url, opts) : null)),
            downloadMedia: () => (sock.downloadMedia ? sock.downloadMedia(message) : null),
            parseQuoted: () => (sock.parseQuoted ? sock.parseQuoted(message) : (global.parseQuoted ? global.parseQuoted(message) : null))
        };

        try {
            await command.handler(sock, message, args, context);
            addCommandReaction(sock, message).catch(() => {});
            showTypingAfterCommand(sock, chatId).catch(() => {});
        } catch (error) {
            printLog('error', `Command error [${command.command}]: ${error.message}`);
            console.error(error.stack);

            await sock.sendMessage(chatId, {
                text: `❌ Error executing command: ${error.message}`,
                ...channelInfo
            }, { quoted: message });

            const errorLog = {
                command: command.command,
                error: error.message,
                stack: error.stack,
                timestamp: new Date().toISOString(),
                user: senderId,
                chat: chatId
            };

            try {
                fs.appendFileSync('./error.log', JSON.stringify(errorLog) + '\n');
                printLog('info', 'Error logged to file');
            } catch (e) {
                printLog('error', `Failed to write error log: ${e.message}`);
            }
        }
    }

    } catch (error) {
        printLog('error', `Message handler error: ${error.message}`);
        console.error(error.stack);

        const chatId = messageUpdate.messages?.[0]?.key?.remoteJid;
        if (chatId) {
            try {
                await sock.sendMessage(chatId, {
                    text: '❌ Failed to process message!',
                    ...channelInfo
                });
            } catch (e) {
                printLog('error', `Failed to send error message: ${e.message}`);
            }
        }
    }
}


async function handleGroupParticipantUpdate(sock, update) {
    try {
        const { id, participants, action, author } = update;
        if (!id.endsWith('@g.us')) return;

        printLog('info', `Group update: ${action} in ${id.split('@')[0]}`);

        const botMode = await store.getBotMode();
        const isPublicMode = botMode === 'public' || botMode === 'groups';

        switch (action) {
            case 'promote':
                if (!isPublicMode) return;
                if (participants && participants.length > 0) {
                    const participant = Array.isArray(participants) ? participants[0] : participants;
                    printLog('success', `User promoted: ${typeof participant === 'string' ? participant.split('@')[0] : 'unknown'}`);
                }
                const { handlePromotionEvent } = safeRequire('../plugins/promote');
                if (typeof handlePromotionEvent === 'function') {
                    await handlePromotionEvent(sock, id, participants, author);
                }
                break;

            case 'demote':
                if (!isPublicMode) return;
                if (participants && participants.length > 0) {
                    const participant = Array.isArray(participants) ? participants[0] : participants;
                    printLog('warning', `User demoted: ${typeof participant === 'string' ? participant.split('@')[0] : 'unknown'}`);
                }
                const { handleDemotionEvent } = safeRequire('../plugins/demote');
                if (typeof handleDemotionEvent === 'function') {
                    await handleDemotionEvent(sock, id, participants, author);
                }
                break;

            case 'add':
                if (participants && participants.length > 0) {
                    const participant = Array.isArray(participants) ? participants[0] : participants;
                    printLog('success', `User joined: ${typeof participant === 'string' ? participant.split('@')[0] : 'unknown'}`);
                }
                const { handleJoinEvent } = safeRequire('../plugins/welcome');
                if (typeof handleJoinEvent === 'function') {
                    await handleJoinEvent(sock, id, participants);
                }
                break;

            case 'remove':
                if (participants && participants.length > 0) {
                    const participant = Array.isArray(participants) ? participants[0] : participants;
                    printLog('info', `User left: ${typeof participant === 'string' ? participant.split('@')[0] : 'unknown'}`);
                }
                const { handleLeaveEvent } = safeRequire('../plugins/goodbye');
                if (typeof handleLeaveEvent === 'function') {
                    await handleLeaveEvent(sock, id, participants);
                }
                break;

            default:
                printLog('warning', `Unhandled group action: ${action}`);
        }
    } catch (error) {
        printLog('error', `Group update error: ${error.message}`);
        console.error(error.stack);
    }
}

async function handleStatus(sock, status) {
    try {
        const { handleStatusUpdate } = safeRequire('../plugins/autostatus');
        if (typeof handleStatusUpdate === 'function') {
            await handleStatusUpdate(sock, status);
        }
    } catch (error) {
        printLog('error', `Status handler error: ${error.message}`);
        console.error(error.stack);
    }
}

async function handleCall(sock, calls) {
    try {
        const anticallPlugin = safeRequire('../plugins/anticall');
        const state = anticallPlugin && anticallPlugin.readState ? await anticallPlugin.readState() : { enabled: false };
        if (!state.enabled) return;

        const antiCallNotified = new Set();

        for (const call of calls) {
            const callerJid = call.from || call.peerJid || call.chatId;
            if (!callerJid) continue;

            printLog('warning', `Incoming call from: ${callerJid.split('@')[0]}`);

            try {
                try {
                    if (typeof sock.rejectCall === 'function' && call.id) {
                        await sock.rejectCall(call.id, callerJid);
                        printLog('success', `Call rejected: ${callerJid.split('@')[0]}`);
                    } else if (typeof sock.sendCallOfferAck === 'function' && call.id) {
                        await sock.sendCallOfferAck(call.id, callerJid, 'reject');
                        printLog('success', `Call rejected: ${callerJid.split('@')[0]}`);
                    }
                } catch (e) {
                    printLog('error', `Error rejecting call: ${e.message}`);
                }

                if (!antiCallNotified.has(callerJid)) {
                    antiCallNotified.add(callerJid);
                    setTimeout(() => antiCallNotified.delete(callerJid), 60000);

                    await sock.sendMessage(callerJid, {
                        text: '📵 Anticall is enabled. Your call was rejected and you will be blocked.'
                    });
                    printLog('info', `Sent anticall warning to: ${callerJid.split('@')[0]}`);
                }

                setTimeout(async () => {
                    try {
                        await sock.updateBlockStatus(callerJid, 'block');
                        printLog('success', `Blocked caller: ${callerJid.split('@')[0]}`);
                    } catch (e) {
                        printLog('error', `Error blocking caller: ${e.message}`);
                    }
                }, 800);

            } catch (error) {
                printLog('error', `Error handling call from ${callerJid.split('@')[0]}: ${error.message}`);
            }
        }
    } catch (error) {
        printLog('error', `Call handler error: ${error.message}`);
        console.error(error.stack);
    }
}

module.exports = {
    handleMessages,
    handleGroupParticipantUpdate,
    handleStatus,
    handleCall
};

