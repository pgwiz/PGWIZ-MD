const settings = require('../settings');
const { extract, quotedContext, downloadViewOnce, resolveOriginal, selfJid } = require('../lib/viewOnceMedia');

module.exports = {
  command: 'viewonce',
  aliases: ['viewmedia', 'vv', 'vvadmin', 'vvowner'],
  category: 'general',
  description: 'Re-send a view-once media in chat or forward to owner privately (.vvadmin)',
  usage: '.viewonce (reply to a view-once media) | .vvadmin (forward to owner)',

  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;
    const invokedCmd = (context.invokedCmd || context.command || '').toLowerCase();
    const isToOwner = invokedCmd === 'vvadmin' || invokedCmd === 'vvowner' || (args[0] && args[0].toLowerCase() === 'owner');
    try {
      const ctx = quotedContext(message);
      if (!ctx?.quotedMessage) {
        await sock.sendMessage(chatId, {
          text: '❌ Reply to the original view-once message with .vv. Antivv also auto-saves view-once to your self/owner chat by default.'
        }, { quoted: message });
        return;
      }
      // Prefer the antivv-cached original (quoted copies often lose
      // url/mediaKey); otherwise reconstruct the quoted message key so
      // Baileys can reupload-request expired media.
      // Cache-first: custom Baileys captured the buffer at upsert time.
      let cached = null;
      if (typeof sock.getViewOnceMedia === 'function') {
        cached = await sock.getViewOnceMedia(ctx.stanzaId, chatId).catch(() => null);
      }
      const target = cached?.buffer?.length ? cached.message : await resolveOriginal(sock, message, ctx, chatId);
      if (!extract(target)) {
        await sock.sendMessage(chatId, {
          text: '❌ That reply is not a view-once image/video/audio. Reply to the original view-once and type .vv.'
        }, { quoted: message });
        return;
      }
      const { buffer, media, type } = cached?.buffer?.length ? cached : await downloadViewOnce(sock, target);
      const destination = isToOwner ? selfJid(sock, settings) : chatId;
      if (!destination) throw new Error('owner/self JID not configured');
      const caption = (isToOwner ? `Forwarded ViewOnce ${type.toUpperCase()}\n\n` : '') + (media.caption || '');
      const payload = type === 'audio'
        ? { audio: buffer, mimetype: media.mimetype || 'audio/ogg; codecs=opus', ptt: true }
        : { [type]: buffer, caption };
      await sock.sendMessage(destination, payload);
      if (isToOwner) await sock.sendMessage(chatId, { react: { text: '✅', key: message.key } });
    } catch (error) {
      console.error('Error in viewonceCommand:', error);
      await sock.sendMessage(chatId, {
        text: `❌ Failed to retrieve the view-once media (${String(error?.message || error).slice(0, 120)}). It may have expired before antivv cached it — new view-once messages auto-save by default.`
      }, { quoted: message });
    }
  }
};
