'use strict';
/**
 * Free AI providers for .ai / .imagine / .summarize / .tts / .translate.
 *
 * No paid provider, no required key (verified live 2026-12-12):
 *   text   Pollinations (free tier, ~100/day/IP) -> AI Horde (anonymous)
 *   image  Pollinations -> AI Horde (anonymous, slow)
 *   tts    Google Translate TTS, chunked to <=180 chars per request
 * Optional FREE keys raise limits only: POLLINATIONS_API_KEY
 * (enter.pollinations.ai), AI_HORDE_API_KEY (aihorde.net). Env only.
 */
const { envKey } = require('./apiUtils');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';
const MAX_PROMPT_CHARS = 4000;
const MAX_SUMMARIZE_CHARS = 12000;
const MAX_TTS_CHARS = 1500;
const TTS_CHUNK_CHARS = 180;

let _fetch = (...a) => fetch(...a);
function _setFetch(fn) { _fetch = fn || ((...a) => fetch(...a)); }

async function fetchTimeout(url, opts = {}, ms = 30000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    return await _fetch(url, { ...opts, signal: ctrl.signal });
  } finally { clearTimeout(t); }
}

/* ---------------- cooldowns / caps ---------------- */
const cooldowns = new Map(); // key -> last used ms
/** Returns 0 if allowed (and records use), else seconds to wait. */
function checkCooldown(key, ms, now = Date.now()) {
  const last = cooldowns.get(key) || 0;
  const wait = last + ms - now;
  if (wait > 0) return Math.ceil(wait / 1000);
  cooldowns.set(key, now);
  if (cooldowns.size > 2000) {
    for (const [k, v] of cooldowns) if (now - v > 3600000) cooldowns.delete(k);
  }
  return 0;
}

/* ---------------- per-chat memory ---------------- */
class ChatMemory {
  constructor({ ttlMs = 30 * 60 * 1000, maxTurns = 6, maxEntries = 500 } = {}) {
    this.ttlMs = ttlMs; this.maxTurns = maxTurns; this.maxEntries = maxEntries;
    this.map = new Map(); // key -> {turns:[{role,content}], at}
  }
  get(key, now = Date.now()) {
    const e = this.map.get(key);
    if (!e) return [];
    if (now - e.at > this.ttlMs) { this.map.delete(key); return []; }
    return e.turns.slice();
  }
  push(key, userText, assistantText, now = Date.now()) {
    const turns = this.get(key, now);
    turns.push({ role: 'user', content: userText });
    turns.push({ role: 'assistant', content: assistantText });
    while (turns.length > this.maxTurns) turns.shift();
    this.map.delete(key);
    this.map.set(key, { turns, at: now });
    while (this.map.size > this.maxEntries) {
      this.map.delete(this.map.keys().next().value); // oldest first
    }
  }
  clear(key) { this.map.delete(key); }
}
const chatMemory = new ChatMemory();

/* ---------------- text: Pollinations -> AI Horde ---------------- */
const SYSTEM = 'You are a helpful, smart, concise WhatsApp AI assistant. ' +
  'Use clean WhatsApp formatting (bold with *, monospace with ```).';

async function pollinationsText(prompt, history, system) {
  const key = envKey('POLLINATIONS_API_KEY');
  const headers = { 'Content-Type': 'application/json', 'User-Agent': UA };
  if (key) headers.Authorization = `Bearer ${key}`;
  const messages = [
    { role: 'system', content: system || SYSTEM },
    ...history,
    { role: 'user', content: prompt }
  ];
  const res = await fetchTimeout('https://text.pollinations.ai/openai', {
    method: 'POST', headers,
    body: JSON.stringify({ model: 'openai', messages })
  }, 30000);
  if (!res.ok) throw new Error(`Pollinations HTTP ${res.status}`);
  const data = await res.json();
  const text = data?.choices?.[0]?.message?.content;
  if (!text || !String(text).trim()) throw new Error('Pollinations empty reply');
  return { text: String(text).trim(), provider: 'Pollinations (free)' };
}

function hordeHeaders() {
  return {
    'Content-Type': 'application/json',
    apikey: envKey('AI_HORDE_API_KEY') || '0000000000', // anonymous
    'Client-Agent': 'PGWIZ-MD:1.0:github.com/pgwiz/PGWIZ-MD'
  };
}

async function hordePoll(kind, id, timeoutMs, intervalMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const res = await fetchTimeout(
      `https://aihorde.net/api/v2/generate/${kind ? kind + '/' : ''}status/${id}`,
      { headers: hordeHeaders() }, 15000);
    if (!res.ok) throw new Error(`AI Horde status HTTP ${res.status}`);
    const data = await res.json();
    if (data.faulted) throw new Error('AI Horde generation faulted');
    if (data.done) return data;
    if (Date.now() > deadline) throw new Error('AI Horde timed out (queue busy)');
    await new Promise(r => setTimeout(r, intervalMs));
  }
}

async function hordeText(prompt, history, system) {
  const transcript = [
    system || SYSTEM,
    ...history.map(h => `${h.role === 'assistant' ? 'Assistant' : 'User'}: ${h.content}`),
    `User: ${prompt}`,
    'Assistant:'
  ].join('\n\n');
  const res = await fetchTimeout('https://aihorde.net/api/v2/generate/text/async', {
    method: 'POST', headers: hordeHeaders(),
    body: JSON.stringify({
      prompt: transcript,
      params: { max_length: 512, max_context_length: 4096, temperature: 0.7,
        stop_sequence: ['\nUser:', '\nAssistant:'] },
      models: []
    })
  }, 20000);
  if (!res.ok) throw new Error(`AI Horde HTTP ${res.status}`);
  const { id } = await res.json();
  if (!id) throw new Error('AI Horde returned no job id');
  const data = await hordePoll('text', id, 90000);
  let text = data.generations?.[0]?.text;
  if (!text || !String(text).trim()) throw new Error('AI Horde empty reply');
  text = String(text).split(/\n(?:User|Assistant):/)[0].trim(); // transcript bleed guard
  if (!text) throw new Error('AI Horde empty reply');
  return { text, provider: 'AI Horde (free)' };
}

/** Chat completion via free providers. Throws only if every provider fails. */
async function chatText(prompt, { history = [], system } = {}) {
  const clean = String(prompt || '').slice(0, MAX_PROMPT_CHARS);
  if (!clean.trim()) throw new Error('Empty prompt');
  const errors = [];
  for (const fn of [pollinationsText, hordeText]) {
    try { return await fn(clean, history, system); }
    catch (e) { errors.push(e.message); }
  }
  throw new Error(`Free AI providers busy (${errors.join('; ')}). Try again shortly.`);
}

async function summarizeText(text) {
  const clean = String(text || '').slice(0, MAX_SUMMARIZE_CHARS);
  return chatText(
    `Summarize the following text concisely for WhatsApp: key points as ` +
    `short bullets, then one-line takeaway. Keep names, numbers and dates.\n\n${clean}`,
    { system: 'You summarize text faithfully and briefly. Never invent facts.' });
}

async function translateAi(text, lang) {
  const { text: out, provider } = await chatText(
    `Translate the following text to language code "${lang}". ` +
    `Reply with ONLY the translation, no quotes or explanation.\n\n${String(text).slice(0, MAX_PROMPT_CHARS)}`,
    { system: 'You are a precise translator.' });
  // Small free models sometimes ramble past the translation; keep the
  // first block only (translations of chat text are single-block).
  return { text: out.split(/\n\s*\n/)[0].trim(), provider };
}

/* ---------------- image: Pollinations -> AI Horde ---------------- */
async function pollinationsImage(prompt) {
  const seed = Math.floor(Math.random() * 1000000);
  const q = encodeURIComponent(prompt);
  const key = envKey('POLLINATIONS_API_KEY');
  const urls = [];
  if (key) urls.push(`https://gen.pollinations.ai/image/${q}?width=1024&height=1024&seed=${seed}&nologo=true`);
  urls.push(
    `https://image.pollinations.ai/prompt/${q}?width=1024&height=1024&seed=${seed}&nologo=true&model=flux`,
    `https://image.pollinations.ai/prompt/${q}?width=768&height=768&seed=${seed}&nologo=true&model=zimage`);
  let lastErr;
  for (const url of urls) {
    try {
      const headers = { 'User-Agent': UA };
      if (key && url.includes('gen.pollinations')) headers.Authorization = `Bearer ${key}`;
      const res = await fetchTimeout(url, { headers }, 60000);
      const ct = String(res.headers.get('content-type') || '').toLowerCase();
      if (!res.ok || !ct.startsWith('image/')) throw new Error(`HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 1000) throw new Error('image too small');
      return { buffer: buf, provider: 'Pollinations (free)' };
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('Pollinations image failed');
}

async function hordeImage(prompt) {
  const res = await fetchTimeout('https://aihorde.net/api/v2/generate/async', {
    method: 'POST', headers: hordeHeaders(),
    body: JSON.stringify({
      prompt,
      params: { width: 512, height: 512, steps: 20, n: 1 },
      nsfw: false, censor_nsfw: true, r2: true
    })
  }, 20000);
  if (!res.ok) throw new Error(`AI Horde HTTP ${res.status}`);
  const { id } = await res.json();
  if (!id) throw new Error('AI Horde returned no job id');
  const data = await hordePoll('', id, 180000, 5000);
  const img = data.generations?.[0]?.img;
  if (!img) throw new Error('AI Horde returned no image');
  if (/^https?:\/\//.test(img)) {
    const r = await fetchTimeout(img, { headers: { 'User-Agent': UA } }, 30000);
    if (!r.ok) throw new Error(`AI Horde image fetch HTTP ${r.status}`);
    return { buffer: Buffer.from(await r.arrayBuffer()), provider: 'AI Horde (free)' };
  }
  return { buffer: Buffer.from(img, 'base64'), provider: 'AI Horde (free)' };
}

async function generateImage(prompt) {
  const clean = String(prompt || '').slice(0, 1000);
  if (!clean.trim()) throw new Error('Empty prompt');
  try { return await pollinationsImage(clean); }
  catch (e1) {
    try { return await hordeImage(clean); }
    catch (e2) {
      throw new Error(`Free image providers busy (${e1.message}; ${e2.message}). Try again shortly.`);
    }
  }
}

/* ---------------- TTS: Google, chunked ---------------- */
/** Split text into <=max-char chunks on sentence/word boundaries. */
function ttsChunks(text, max = TTS_CHUNK_CHARS) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim().slice(0, MAX_TTS_CHARS);
  if (!clean) return [];
  const chunks = [];
  let rest = clean;
  while (rest.length > max) {
    let cut = -1;
    for (const sep of ['. ', '! ', '? ', '; ', ', ', ' ']) {
      const i = rest.lastIndexOf(sep, max - sep.trimEnd().length);
      if (i > max * 0.4) { cut = i + sep.trimEnd().length; break; }
    }
    if (cut <= 0) cut = max;
    chunks.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) chunks.push(rest);
  return chunks.filter(Boolean);
}

async function fetchTts(text, lang = 'en') {
  const chunks = ttsChunks(text);
  if (!chunks.length) throw new Error('Nothing to speak');
  const parts = [];
  for (const chunk of chunks) {
    const url = 'https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob' +
      `&tl=${encodeURIComponent(lang)}&q=${encodeURIComponent(chunk)}`;
    const res = await fetchTimeout(url, { headers: { 'User-Agent': UA } }, 20000);
    if (!res.ok) throw new Error(`Google TTS HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 100) throw new Error('Google TTS returned empty audio');
    parts.push(buf); // MP3 frames concatenate cleanly for WhatsApp playback
  }
  return Buffer.concat(parts);
}

module.exports = {
  chatText, summarizeText, translateAi, generateImage, fetchTts, ttsChunks,
  checkCooldown, ChatMemory, chatMemory,
  MAX_PROMPT_CHARS, MAX_SUMMARIZE_CHARS, MAX_TTS_CHARS, TTS_CHUNK_CHARS,
  _setFetch
};
