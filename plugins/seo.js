const { assertPublicUrl, fetchHtml, ogTags, decodeEntities } = require('../lib/freeProviders');
const { HTTP_TIMEOUT } = require('../lib/apiUtils');

// Free provider: local analysis of the page itself — no external API at
// all. The previous discardapi SEO backend is down (503).
module.exports = {
  command: 'seo',
  aliases: ['seoanalyse', 'seotools'],
  category: 'tools',
  description: 'Get full SEO analysis of a website (split into multiple messages for WhatsApp)',
  usage: '.seo <url>',

  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;
    let raw = args.join(' ').trim();
    if (!raw) {
      return sock.sendMessage(chatId, {
        text: '*Please provide a website URL.*\nExample: .seo https://example.com'
      }, { quoted: message });
    }
    if (!/^https?:\/\//i.test(raw)) raw = 'https://' + raw;
    let url;
    try { url = assertPublicUrl(raw); } catch {
      return sock.sendMessage(chatId, { text: '❌ Invalid or private URL.' }, { quoted: message });
    }
    try {
      const axios = require('axios');
      const started = Date.now();
      const html = await fetchHtml(url.toString());
      const loadMs = Date.now() - started;
      const og = ogTags(html);
      const pick = (re) => { const m = html.match(re); return m ? decodeEntities(m[1].trim()) : null; };
      const title = pick(/<title[^>]*>([^<]+)<\/title>/i);
      const desc = pick(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i) ||
        pick(/<meta[^>]+content=["']([^"']*)["'][^>]+name=["']description["']/i);
      const keywords = pick(/<meta[^>]+name=["']keywords["'][^>]+content=["']([^"']*)["']/i);
      const canonical = pick(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i);
      const h1 = (html.match(/<h1[\s>]/gi) || []).length;
      const h2 = (html.match(/<h2[\s>]/gi) || []).length;
      const imgs = html.match(/<img[^>]*>/gi) || [];
      const imgsAlt = imgs.filter((t) => /alt=["'][^"']+["']/i.test(t)).length;
      const links = html.match(/<a[^>]+href=/gi) || [];
      const text = html.replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ');
      const words = text.split(/\s+/).filter(Boolean).length;
      const score = [
        title && title.length >= 10 && title.length <= 70,
        desc && desc.length >= 50 && desc.length <= 170,
        h1 === 1, og.title, og.image, canonical,
        url.protocol === 'https:', imgs.length === 0 || imgsAlt / imgs.length > 0.7,
        words > 300, loadMs < 3000
      ].filter(Boolean).length;

      let robots = 'not checked';
      try {
        const r = await axios.get(`${url.origin}/robots.txt`, { timeout: HTTP_TIMEOUT, validateStatus: () => true });
        robots = r.status === 200 ? 'present ✅' : `missing (HTTP ${r.status})`;
      } catch { robots = 'unreachable'; }

      const report = `🔎 *SEO Analysis*\n🌐 ${url.toString()}\n\n` +
        `⭐ Score: *${score}/10*\n` +
        `⏱️ Load time: ${loadMs}ms\n` +
        `🔒 HTTPS: ${url.protocol === 'https:' ? 'yes ✅' : 'NO ❌'}\n\n` +
        `📌 *Title* (${title ? title.length : 0} chars): ${title || 'MISSING ❌'}\n` +
        `📝 *Description* (${desc ? desc.length : 0} chars): ${desc || 'MISSING ❌'}\n` +
        `🏷️ Keywords: ${keywords || 'none'}\n` +
        `🔗 Canonical: ${canonical || 'none'}\n\n` +
        `📰 H1: ${h1} · H2: ${h2}\n` +
        `🖼️ Images: ${imgs.length} (${imgsAlt} with alt text)\n` +
        `🔀 Links: ${links.length}\n` +
        `✍️ Words: ~${words}\n` +
        `🤖 robots.txt: ${robots}\n` +
        `📱 OpenGraph: title ${og.title ? '✅' : '❌'} · image ${og.image ? '✅' : '❌'} · description ${og.description ? '✅' : '❌'}`;
      await sock.sendMessage(chatId, { text: report }, { quoted: message });
    } catch (err) {
      console.error('SEO plugin error:', err.message);
      await sock.sendMessage(chatId, { text: '❌ Could not fetch that website. Check the URL and try again.' }, { quoted: message });
    }
  }
};
