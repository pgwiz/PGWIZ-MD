'use strict';
/**
 * Free-provider helpers (2026-12-12).
 *
 * The old discardapi backend is down (503 on both domains). These helpers
 * rescue its commands using providers that are genuinely free: public
 * profile pages (OpenGraph / embedded JSON), Wikimedia Commons, Openverse,
 * SoundCloud oEmbed + public search page, and Pollinations' free image
 * endpoint. No paid keys; optional keys come from the environment only.
 * Every route here was verified live before wiring.
 */
const { HTTP_TIMEOUT, HTTP_TIMEOUT_LONG } = require('./apiUtils');

// Plain UA on purpose: a full Chrome UA string makes some sites
// (Threads) serve a shell page without OpenGraph tags.
const UA = 'Mozilla/5.0';

function decodeEntities(s) {
  return String(s || '')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/** Reject non-http(s) and obvious private/loopback targets (SSRF guard). */
function assertPublicUrl(raw) {
  const u = new URL(raw);
  if (!['http:', 'https:'].includes(u.protocol)) throw new Error('bad protocol');
  const host = u.hostname.toLowerCase();
  if (
    host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal') ||
    /^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) || host === '::1' || host === '0.0.0.0'
  ) throw new Error('private host');
  return u;
}

async function fetchHtml(url, timeout = HTTP_TIMEOUT_LONG) {
  const axios = require('axios');
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const { data } = await axios.get(url, {
    timeout,
    responseType: 'text',
    maxContentLength: 4 * 1024 * 1024,
    headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml' },
        validateStatus: (s) => s >= 200 && s < 400
      });
      return String(data);
    } catch (err) {
      lastErr = err;
      if (err.response) throw err; // HTTP status: retrying won't help
    }
  }
  throw lastErr;
}

function ogTags(html) {
  const og = {};
  const re = /<meta[^>]+(?:property|name)=["']og:(\w+)["'][^>]+content=["']([^"']*)["']/gi;
  let m;
  while ((m = re.exec(html))) og[m[1]] = decodeEntities(m[2]);
  const re2 = /<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']og:(\w+)["']/gi;
  while ((m = re2.exec(html))) if (!og[m[2]]) og[m[2]] = decodeEntities(m[1]);
  return og;
}

function fmtNum(n) {
  if (n === null || n === undefined || n === '') return 'N/A';
  const v = Number(n);
  return Number.isFinite(v) ? v.toLocaleString('en-US') : 'N/A';
}

/** First free image for a query from Openverse (CC, no key). */
async function openverseImage(query) {
  const axios = require('axios');
  const { data } = await axios.get('https://api.openverse.org/v1/images/', {
    params: { q: query, page_size: 5, license_type: 'all' },
    timeout: HTTP_TIMEOUT,
    headers: { 'User-Agent': 'PGWIZ-MD' }
  });
  const r = (data.results || []).find((x) => x.url);
  return r ? { url: r.url, title: r.title, creator: r.creator, license: r.license } : null;
}

/** First free image for a query from Wikimedia Commons (no key). */
async function wikimediaImage(query) {
  const axios = require('axios');
  const { data } = await axios.get('https://commons.wikimedia.org/w/api.php', {
    params: {
      action: 'query', format: 'json', generator: 'search',
      gsrsearch: `${query} filetype:bitmap`, gsrnamespace: 6, gsrlimit: 5,
      prop: 'imageinfo', iiprop: 'url', iiurlwidth: 1024
    },
    timeout: HTTP_TIMEOUT,
    headers: { 'User-Agent': 'PGWIZ-MD' }
  });
  const pages = Object.values(data?.query?.pages || {});
  for (const p of pages) {
    const info = p.imageinfo?.[0];
    if (info?.thumburl || info?.url) {
      return { url: info.thumburl || info.url, title: String(p.title || '').replace(/^File:/, '') };
    }
  }
  return null;
}

/**
 * Extract preview media (og:video / og:image) from a public page URL.
 * Returns { video, image, title } — any may be null.
 */
async function ogMedia(rawUrl) {
  const u = assertPublicUrl(rawUrl);
  const html = await fetchHtml(u.toString());
  const og = ogTags(html);
  let video = og.video || og['video:url'] || null;
  if (!video) {
    const m = html.match(/"(?:contentUrl|videoUrl|playUrl)"\s*:\s*"(https:[^"]+\.mp4[^"]*)"/i);
    if (m) video = decodeEntities(m[1].replace(/\\\//g, '/'));
  }
  return { video, image: og.image || null, title: og.title || null, description: og.description || null };
}

/** Search term guessed from a stock-page URL slug (for free-stock fallback). */
function slugQuery(rawUrl) {
  try {
    const parts = new URL(rawUrl).pathname.split('/').filter(Boolean);
    const slug = parts[parts.length - 1] || '';
    return decodeURIComponent(slug)
      .replace(/\.[a-z0-9]+$/i, '').replace(/[-_]+/g, ' ')
      .replace(/\d{4,}/g, '').trim() || 'stock photo';
  } catch { return 'stock photo'; }
}

module.exports = {
  UA, decodeEntities, assertPublicUrl, fetchHtml, ogTags, fmtNum,
  openverseImage, wikimediaImage, ogMedia, slugQuery
};

/**
 * Build a downloader command handler: extract public preview media
 * (og:video / og:image) from the given page URL. Stock sites that block
 * bots fall back to a matching free CC image from Openverse, clearly
 * captioned. No paid provider, no key.
 */
function mediaDownloader({ command, label, stockFallback = false }) {
  return async function handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;
    const url = args.join(' ').trim();
    if (!url) {
      return sock.sendMessage(chatId, {
        text: `*Please provide a ${label} URL.*\nExample: .${command} <${label} URL>`
      }, { quoted: message });
    }
    try { assertPublicUrl(url); } catch {
      return sock.sendMessage(chatId, { text: '❌ Invalid or private URL.' }, { quoted: message });
    }
    try {
      const media = await ogMedia(url).catch(() => null);
      if (media?.video) {
        return sock.sendMessage(chatId, {
          video: { url: media.video },
          caption: `🎬 *${label}*\n${media.title || ''}`
        }, { quoted: message });
      }
      if (media?.image) {
        return sock.sendMessage(chatId, {
          image: { url: media.image },
          caption: `🖼️ *${label} preview*\n${media.title || ''}`
        }, { quoted: message });
      }
      if (stockFallback) {
        const q = slugQuery(url);
        const img = await openverseImage(q).catch(() => null);
        if (img) {
          return sock.sendMessage(chatId, {
            image: { url: img.url },
            caption: `🖼️ *Free stock match for "${q}"*\n${label} blocked the preview fetch, so here is a free CC image instead.\n${img.title || ''}${img.creator ? ` · by ${img.creator}` : ''} · CC ${String(img.license || '').toUpperCase()}`
          }, { quoted: message });
        }
      }
      return sock.sendMessage(chatId, {
        text: `❌ No downloadable media found on that ${label} page. It may be private or login-walled.`
      }, { quoted: message });
    } catch (err) {
      console.error(`${label} plugin error:`, err.message);
      return sock.sendMessage(chatId, {
        text: `❌ Failed to fetch ${label} media. Try again later.`
      }, { quoted: message });
    }
  };
}

module.exports.mediaDownloader = mediaDownloader;
