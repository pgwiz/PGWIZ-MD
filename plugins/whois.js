const { HTTP_TIMEOUT_LONG } = require('../lib/apiUtils');

// RDAP (the official WHOIS successor, free, no key) via the rdap.org
// bootstrap redirector; the previous discardapi backend is down (503).
// Note: some ccTLDs have no RDAP server and will return a clear error.
module.exports = {
  command: 'whois',
  aliases: ['domaininfo'],
  category: 'info',
  description: 'Get WHOIS information of a domain',
  usage: '.whois <domain>',

  async handler(sock, message, args, context = {}) {
    const axios = require('axios');
    const chatId = context.chatId || message.key.remoteJid;
    let domain = args?.[0]?.trim();

    if (!domain) {
      return await sock.sendMessage(chatId, { text: '*Provide a domain.*\nExample: .whois google.com' }, { quoted: message });
    }

    domain = domain.replace(/^https?:\/\//i, '').split('/')[0].toLowerCase();

    if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(domain)) {
      return await sock.sendMessage(chatId, { text: '❌ Invalid domain provided.' }, { quoted: message });
    }

    try {
      const { data } = await axios.get(`https://rdap.org/domain/${encodeURIComponent(domain)}`, {
        timeout: HTTP_TIMEOUT_LONG,
        headers: {
          // rdap.org rejects generic HTTP-client user agents.
          'User-Agent': 'PGWIZ-MD/5.2 (WhatsApp bot; whois command)',
          Accept: 'application/rdap+json'
        }
      });

      const eventDate = (action) =>
        data.events?.find((e) => e.eventAction === action)?.eventDate || 'N/A';
      const registrarEntity = (data.entities || []).find((e) => (e.roles || []).includes('registrar'));
      let registrarName = 'N/A';
      const vcard = registrarEntity?.vcardArray?.[1];
      if (Array.isArray(vcard)) {
        const fn = vcard.find((entry) => entry[0] === 'fn');
        if (fn) registrarName = fn[3];
      }
      const nameServers = (data.nameservers || []).map((ns) => ns.ldhName).filter(Boolean);

      const text =
        `🌐 *WHOIS Information* (via RDAP)\n\n` +
        `• Domain: ${data.ldhName || domain}\n` +
        `• Status: ${(data.status || []).join(', ') || 'N/A'}\n` +
        `• Name Servers: ${nameServers.join(', ') || 'N/A'}\n` +
        `• Created: ${eventDate('registration')}\n` +
        `• Updated: ${eventDate('last changed')}\n` +
        `• Expires: ${eventDate('expiration')}\n\n` +
        `🏢 Registrar: ${registrarName}`;

      await sock.sendMessage(chatId, { text }, { quoted: message });
    } catch (error) {
      if (error.response?.status === 404) {
        return await sock.sendMessage(chatId, {
          text: `❌ No RDAP record found for *${domain}* (unregistered, or its TLD has no RDAP server).`
        }, { quoted: message });
      }
      console.error('WHOIS plugin error:', error.message);
      await sock.sendMessage(chatId, { text: '❌ Failed to fetch WHOIS information.' }, { quoted: message });
    }
  }
};
