const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { HTTP_TIMEOUT_LONG } = require('../lib/apiUtils');

const MAX_PLUGIN_BYTES = 512 * 1024;
// Plain plugin filenames only: no directories, no traversal, must end in .js
const SAFE_FILENAME = /^[A-Za-z0-9][A-Za-z0-9._-]*\.js$/;

module.exports = {
  command: 'addplugin',
  aliases: ['installplugin', 'install'],
  category: 'owner',
  description: 'Install a plugin from a GitHub Gist URL (owner only)',
  usage: '.addplugin <Gist URL>',
  // SECURITY: installing a plugin is arbitrary code execution on the bot host
  // (the plugins/ watcher hot-loads it). Owner/sudo only, enforced centrally
  // by messageHandler and re-checked in the handler as defence in depth.
  ownerOnly: true,

  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;

    if (!message.key.fromMe && !context.senderIsOwnerOrSudo) {
      return await sock.sendMessage(chatId, {
        text: '❌ This command is only available for the owner or sudo users!'
      }, { quoted: message });
    }

    const axios = require('axios');
    const text = args?.[0];
    if (!text) {
      return await sock.sendMessage(chatId, {
        text: 'Please provide a plugin URL.\nExample: .addplugin https://gist.github.com/username/gistid'
      }, { quoted: message });
    }

    const gistMatch = text.match(/gist\.github\.com\/(?:[^/\s]+\/)?([a-fA-F0-9]+)/) ||
      text.match(/^([a-fA-F0-9]{20,})$/);
    if (!gistMatch) {
      return await sock.sendMessage(chatId, { text: '❌ Invalid plugin URL.' }, { quoted: message });
    }

    const gistId = gistMatch[1];
    const gistURL = `https://api.github.com/gists/${gistId}`;

    try {
      const response = await axios.get(gistURL, {
        timeout: HTTP_TIMEOUT_LONG,
        headers: { 'User-Agent': 'PGWIZ-MD', Accept: 'application/vnd.github+json' }
      });
      const gistData = response.data;

      if (!gistData || !gistData.files) {
        return await sock.sendMessage(chatId, { text: '❌ No valid files found in the Gist.' }, { quoted: message });
      }

      const pluginDir = path.resolve(__dirname);
      const installed = [];
      const skipped = [];

      for (const file of Object.values(gistData.files)) {
        // Sanitise the filename: basename only, strict allow-list, and the
        // resolved destination must stay inside plugins/ (path traversal).
        const pluginName = path.basename(String(file.filename || ''));
        const pluginPath = path.resolve(pluginDir, pluginName);
        if (
          !SAFE_FILENAME.test(pluginName) ||
          pluginName.includes('..') ||
          path.dirname(pluginPath) !== pluginDir
        ) {
          skipped.push(`${file.filename} (unsafe filename)`);
          continue;
        }

        const content = typeof file.content === 'string' ? file.content : '';
        if (!content || Buffer.byteLength(content, 'utf8') > MAX_PLUGIN_BYTES) {
          skipped.push(`${pluginName} (empty or too large)`);
          continue;
        }

        // Hot-reload safety: never write code that does not even parse; the
        // watcher would try to require it the moment it lands in plugins/.
        try {
          new vm.Script(content, { filename: pluginName });
        } catch (syntaxError) {
          skipped.push(`${pluginName} (syntax error: ${syntaxError.message})`);
          continue;
        }

        // Atomic install: write to a non-.js temp name (watcher ignores it),
        // then rename into place so the watcher only ever sees whole files.
        const tempPath = path.join(pluginDir, `.install-${process.pid}-${Date.now()}-${pluginName}.tmp`);
        await fs.promises.writeFile(tempPath, content, 'utf8');
        await fs.promises.rename(tempPath, pluginPath);
        installed.push(pluginName);
      }

      if (installed.length === 0) {
        return await sock.sendMessage(chatId, {
          text: `❌ No plugin was installed.${skipped.length ? `\nSkipped: ${skipped.join(', ')}` : ''}`
        }, { quoted: message });
      }

      await sock.sendMessage(chatId, {
        text: `*✅ Successfully installed plugin(s) from Gist:* ${installed.join(', ')}` +
          (skipped.length ? `\n⚠️ Skipped: ${skipped.join(', ')}` : '')
      }, { quoted: message });
    } catch (error) {
      console.error('install plugin error:', error);
      await sock.sendMessage(chatId, { text: `❌ Error fetching or saving the plugin: ${error.message}` }, { quoted: message });
    }
  }
};
