'use strict';
const path = require('path');
const market = require('../lib/marketplace');

module.exports = {
  command: 'market',
  aliases: ['marketplace', 'shop', 'plugins'],
  category: 'owner',
  description: 'Plugin marketplace (litrop-plugins catalogue, owner only)',
  usage: '.market list [search] | info <name> | install <name> | update [name|all] | uninstall <name> | installed',
  // Installing plugins is code execution: owner/sudo only, enforced
  // centrally and re-checked here as defence in depth.
  ownerOnly: true,

  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;
    const prefix = context.usedPrefix || '.';
    const send = text => sock.sendMessage(chatId, { text }, { quoted: message });
    if (!message.key.fromMe && !context.senderIsOwnerOrSudo) {
      return send('❌ Marketplace is owner/sudo only.');
    }
    const pluginsDir = path.resolve(__dirname);
    const [subRaw, ...rest] = args;
    const sub = (subRaw || 'list').toLowerCase();
    const arg = rest.join(' ').trim();
    try {
      if (sub === 'list' || sub === 'search') {
        const items = await market.fetchCatalogue();
        const filtered = arg
          ? items.filter(i => i.name.toLowerCase().includes(arg.toLowerCase()))
          : items;
        const installed = market.readManifest(pluginsDir).installed;
        const lines = filtered.slice(0, 60).map(i =>
          `• ${i.name}${installed[i.file] ? ' ✅' : ''} (${Math.max(1, Math.round(i.size / 1024))}KB)`);
        return send(`🛒 *Plugin Marketplace* (${filtered.length}/${items.length})\n\n` +
          (lines.join('\n') || 'No matches.') +
          (filtered.length > 60 ? `\n…and ${filtered.length - 60} more — narrow with ${prefix}market list <search>` : '') +
          `\n\n${prefix}market install <name> · ${prefix}market update all · ${prefix}market uninstall <name>`);
      }
      if (sub === 'info') {
        const items = await market.fetchCatalogue();
        const item = market.findItem(items, arg);
        if (!item) return send(`❌ "${arg}" not in catalogue.`);
        const rec = market.readManifest(pluginsDir).installed[item.file];
        return send(`🛒 *${item.name}*\nFile: ${item.file}\nSize: ${item.size} bytes\n` +
          `Catalogue checksum: ${(item.blobSha || item.expectedSha256 || '').slice(0, 12)}…\n` +
          (rec ? `Installed: ${rec.installedAt}\nSHA-256: ${rec.sha256.slice(0, 16)}…` : 'Not installed via marketplace.'));
      }
      if (sub === 'install') {
        if (!arg) return send(`Usage: ${prefix}market install <name>`);
        const r = await market.installPlugin(arg, { pluginsDir });
        return send(`✅ *${r.updated ? 'Updated' : 'Installed'}* ${r.file}\nSHA-256: ${r.sha256.slice(0, 16)}…\nHot-loaded by the plugin watcher.`);
      }
      if (sub === 'update') {
        if (arg && arg.toLowerCase() !== 'all') {
          const r = await market.installPlugin(arg, { pluginsDir, force: true });
          return send(`✅ Updated ${r.file}`);
        }
        const updates = await market.checkUpdates({ pluginsDir });
        if (!updates.length) return send('✅ All marketplace plugins are up to date.');
        const done = [];
        for (const name of updates) {
          await market.installPlugin(name, { pluginsDir, force: true });
          done.push(name);
        }
        return send(`✅ Updated: ${done.join(', ')}`);
      }
      if (sub === 'uninstall' || sub === 'remove') {
        if (!arg) return send(`Usage: ${prefix}market uninstall <name>`);
        const r = market.uninstallPlugin(arg, { pluginsDir });
        return send(`🗑️ Removed ${r.file}`);
      }
      if (sub === 'installed') {
        const installed = Object.keys(market.readManifest(pluginsDir).installed);
        return send(installed.length
          ? `🛒 *Marketplace-installed*\n\n${installed.map(f => `• ${f}`).join('\n')}`
          : 'No marketplace plugins installed yet.');
      }
      return send(`🛒 *Marketplace*\n${prefix}market list [search]\n${prefix}market info <name>\n` +
        `${prefix}market install <name>\n${prefix}market update [name|all]\n` +
        `${prefix}market uninstall <name>\n${prefix}market installed`);
    } catch (err) {
      return send(`❌ *Marketplace error:* ${err.message}`);
    }
  }
};
