'use strict';
/**
 * Shared view-once retrieval.
 *
 * Why .vv failed: a quotedMessage is a *copy* WhatsApp/Baileys may strip
 * (url/mediaKey gone or BufferJSON-serialised), and downloadContentFromMessage
 * alone cannot reupload-request an expired URL. So: cache the original
 * incoming message + downloaded buffer (antivv), normalise serialised keys,
 * and download direct content first, reupload-request only on 404/410.
 * Primary capture now lives in lib/customBaileys.js (early upsert hook);
 * this module is the shared cache / quoted-resolution fallback.
 */
const cache = new Map(); // id -> {message, media, type, buffer, at, bytes}
let cacheBytes = 0;
const MAX_ENTRIES = 100;
const MAX_BYTES = 64 * 1024 * 1024;
const TTL_MS = 6 * 60 * 60 * 1000;
const MEDIA_KEYS = [['imageMessage', 'image'], ['videoMessage', 'video'], ['audioMessage', 'audio']];
const WRAPPERS = ['viewOnceMessageV2', 'viewOnceMessage', 'viewOnceMessageV2Extension', 'ephemeralMessage', 'deviceSentMessage', 'documentWithCaptionMessage'];

function unwrap(msg, depth = 0) {
  if (!msg || typeof msg !== 'object' || depth > 6) return msg;
  for (const w of WRAPPERS) {
    if (msg[w]?.message) return unwrap(msg[w].message, depth + 1);
  }
  return msg;
}

function extract(message) {
  const raw = message?.message || message || {};
  const inner = unwrap(raw);
  const wrapped = inner !== raw;
  for (const [key, type] of MEDIA_KEYS) {
    const media = inner?.[key];
    if (media && (wrapped || media.viewOnce)) return { media, type };
  }
  return null;
}

function toBuffer(v) {
  if (!v) return v;
  if (Buffer.isBuffer(v)) return v;
  if (v instanceof Uint8Array) return Buffer.from(v);
  if (Array.isArray(v)) return Buffer.from(v);
  if (typeof v === 'object' && v.type === 'Buffer' && Array.isArray(v.data)) return Buffer.from(v.data);
  if (typeof v === 'string') {
    // mediaKey/fileSha256 survive JSON stores as base64 strings.
    try { const b = Buffer.from(v, 'base64'); if (b.length) return b; } catch {}
  }
  return v;
}

function normalizeMedia(media) {
  if (!media || typeof media !== 'object') return media;
  const out = { ...media };
  for (const k of ['mediaKey', 'fileEncSha256', 'fileSha256', 'thumbnailSha256']) {
    if (out[k] !== undefined) out[k] = toBuffer(out[k]);
  }
  if (out.fileLength && typeof out.fileLength === 'object') {
    out.fileLength = Number(out.fileLength.low ?? out.fileLength.toString?.() ?? 0) || undefined;
  }
  return out;
}

function prune(now = Date.now()) {
  for (const [id, e] of cache) {
    if (now - e.at > TTL_MS) { cacheBytes -= e.bytes || 0; cache.delete(id); }
  }
  while (cache.size > MAX_ENTRIES || cacheBytes > MAX_BYTES) {
    const first = cache.keys().next().value;
    if (first === undefined) break;
    cacheBytes -= cache.get(first)?.bytes || 0;
    cache.delete(first);
  }
}

function cacheMessage(message, buffer) {
  const id = message?.key?.id;
  const found = extract(message);
  if (!id || !found) return null;
  prune();
  const prev = cache.get(id);
  if (prev) cacheBytes -= prev.bytes || 0;
  const entry = {
    message, media: normalizeMedia(found.media), type: found.type,
    buffer: buffer?.length ? buffer : prev?.buffer,
    at: Date.now(), bytes: buffer?.length || prev?.bytes || 0
  };
  cache.set(id, entry);
  cacheBytes += entry.bytes;
  prune();
  return entry;
}

function getCached(id) {
  if (!id) return null;
  prune();
  return cache.get(id) || null;
}

function quotedContext(message) {
  const m = message?.message || {};
  for (const v of Object.values(m)) {
    const ctx = v?.contextInfo;
    if (ctx?.quotedMessage) return ctx;
  }
  return null;
}

function selfJid(sock, settings) {
  const id = sock?.user?.id || '';
  if (id.endsWith('@s.whatsapp.net')) return id.split(':')[0] + '@s.whatsapp.net';
  if (sock?.user?.lid) return String(sock.user.lid).split(':')[0] + '@lid';
  if (id.endsWith('@lid')) return id.split(':')[0] + '@lid';
  const owner = settings?.ownerNumber?.[0] ? String(settings.ownerNumber[0]).replace(/[^0-9]/g, '') : '';
  if (owner) return owner + (owner.length >= 14 ? '@lid' : '@s.whatsapp.net');
  return id ? id.split(':')[0] + '@s.whatsapp.net' : null;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function streamToBuffer(stream) {
  if (Buffer.isBuffer(stream)) return stream;
  const chunks = [];
  for await (const c of stream) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
  return Buffer.concat(chunks);
}

/**
 * Download view-once media for a full message (original or reconstructed
 * quoted). Returns {buffer, media, type}. Throws last error after retries.
 */
async function downloadViewOnce(sock, message, opts = {}) {
  const found = extract(message);
  if (!found) throw new Error('no view-once media in message');
  const media = normalizeMedia(found.media);
  const type = found.type;
  const id = message?.key?.id;
  const cached = getCached(id);
  if (cached?.buffer?.length) return { buffer: cached.buffer, media: cached.media, type: cached.type };
  // Custom Baileys capture cache (buffer captured at upsert) wins next.
  if (typeof sock?.getViewOnceMedia === 'function' && id) {
    const e = await sock.getViewOnceMedia(id, message?.key?.remoteJid).catch(() => null);
    if (e?.buffer?.length) return { buffer: e.buffer, media: e.media, type: e.type };
  }
  if (id) cacheMessage(message);

  const loader = opts.loader || require('./baileys/loader');
  const isExpired = e => [404, 410].includes(e?.output?.statusCode || e?.status || e?.statusCode)
    || /\b(404|410)\b/.test(String(e?.message || ''));
  const direct = async (m) => {
    if (!loader.downloadContentFromMessage || !(m.url || m.directPath) || !m.mediaKey) {
      throw new Error('view-once media has no url/directPath/mediaKey and was not cached by antivv');
    }
    return streamToBuffer(await loader.downloadContentFromMessage(m, type));
  };
  const reupload = async () => {
    // Expired-media path only (404/410): sender device re-uploads.
    const src = cached?.message && hasUsableMedia(cached.message) ? cached.message : message;
    if (typeof sock?.updateMediaMessage === 'function') {
      const updated = await sock.updateMediaMessage(src);
      const refound = extract(updated);
      if (refound) return direct(normalizeMedia(refound.media));
    }
    if (loader.downloadMediaMessage && src?.key?.id) {
      return streamToBuffer(await loader.downloadMediaMessage(
        { key: src.key, message: src.message }, 'buffer', {},
        { reuploadRequest: sock?.updateMediaMessage?.bind(sock) }
      ));
    }
    throw new Error('no reupload path available for expired view-once media');
  };
  // Direct first: immediate content download is the view-once path;
  // reupload-request is only the expired (404/410) fallback.
  let lastErr;
  for (let round = 0; round < 2; round++) {
    try {
      const buffer = await direct(media);
      if (buffer?.length) { if (id) cacheMessage(message, buffer); return { buffer, media, type }; }
      lastErr = new Error('empty media download');
    } catch (e) {
      lastErr = e;
      if (isExpired(e)) {
        try {
          const buffer = await reupload();
          if (buffer?.length) { if (id) cacheMessage(message, buffer); return { buffer, media, type }; }
          lastErr = new Error('empty media download after reupload');
        } catch (e2) { lastErr = e2; }
        break;
      }
      if (/no url\/directPath/.test(String(e?.message || ''))) break;
    }
    if (round === 0) await sleep(opts.retryDelayMs ?? 400);
  }
  throw lastErr || new Error('view-once download failed');
}

function candidateJids(sock, message, ctx, chatId, store) {
  const out = new Set();
  const add = j => { if (j && typeof j === 'string') out.add(j.split(':')[0].includes('@') ? j.replace(/:\d+@/, '@') : j); };
  [chatId, ctx?.participant, ctx?.remoteJid, message?.key?.remoteJid, message?.key?.remoteJidAlt,
   message?.key?.participant, message?.key?.participantAlt].forEach(add);
  // LID <-> PN from contacts table (both directions)
  for (const jid of [...out]) {
    const c = store?.contacts?.[jid];
    [c?.id, c?.lid, c?.pn, c?.phoneNumber].forEach(add);
    if (store?.contacts) for (const [k, v] of Object.entries(store.contacts)) {
      if (v?.lid === jid || v?.pn === jid || v?.phoneNumber === jid || v?.id === jid) { add(k); add(v?.lid); add(v?.pn); }
    }
  }
  return [...out];
}

function asFullMessage(raw, fallbackKey) {
  if (!raw) return null;
  if (raw.message) return { ...raw, key: { ...fallbackKey, ...(raw.key || {}) } };
  // sock.getMessage returns proto Message content only
  return { key: fallbackKey, message: raw };
}

function hasUsableMedia(msg) {
  const f = extract(msg);
  return !!(f && (f.media.url || f.media.directPath) && f.media.mediaKey);
}

/**
 * Resolve original view-once by stanzaId: antivv cache -> message store
 * (chat/participant/LID-PN aliases) -> scan all stored chats/history ->
 * sock.getMessage (retry/store tiers). Quoted copy is last resort and is
 * merged under any original media fields found.
 */
async function resolveOriginal(sock, message, ctx, chatId, opts = {}) {
  const stanzaId = ctx?.stanzaId;
  const quoted = { key: { remoteJid: chatId, id: stanzaId, participant: ctx?.participant, fromMe: false }, message: ctx?.quotedMessage };
  if (!stanzaId) return quoted;
  const cached = getCached(stanzaId);
  if (cached?.buffer?.length || hasUsableMedia(cached?.message)) return cached.message;
  let store = opts.store;
  if (!store) { try { store = require('./lightweight_store'); } catch {} }
  const jids = candidateJids(sock, message, ctx, chatId, store);
  // signalRepository LID mapping
  try {
    for (const jid of [...jids]) {
      const alt = jid.endsWith('@lid')
        ? await sock?.signalRepository?.lidMapping?.getPNForLID?.(jid)
        : jid.endsWith('@s.whatsapp.net') ? await sock?.signalRepository?.lidMapping?.getLIDForPN?.(jid) : null;
      if (alt && !jids.includes(alt)) jids.push(alt);
    }
  } catch {}
  const found = [];
  if (cached?.message) found.push(cached.message);
  if (store?.loadMessage) {
    for (const jid of jids) {
      try { const m = await store.loadMessage(jid, stanzaId); if (m) found.push(asFullMessage(m, { remoteJid: jid, id: stanzaId, participant: ctx?.participant })); } catch {}
    }
  }
  // Scan every stored chat (history / other session / LID chat) by id
  if (store?.messages) {
    for (const msgs of Object.values(store.messages)) {
      const m = Array.isArray(msgs) && msgs.find(x => x?.key?.id === stanzaId);
      if (m) found.push(m);
    }
  }
  if (sock?.getMessage) {
    for (const jid of jids) {
      try {
        const m = await sock.getMessage({ remoteJid: jid, id: stanzaId, participant: ctx?.participant, fromMe: false });
        if (m) found.push(asFullMessage(m, { remoteJid: jid, id: stanzaId, participant: ctx?.participant }));
      } catch {}
      if (found.some(hasUsableMedia)) break;
    }
  }
  const best = found.find(hasUsableMedia) || found.find(m => extract(m)) || quoted;
  if (best !== quoted) cacheMessage(best);
  return best;
}

module.exports = { extract, unwrap, normalizeMedia, toBuffer, cacheMessage, getCached, quotedContext, selfJid, downloadViewOnce, resolveOriginal, candidateJids, hasUsableMedia, _cache: cache };

