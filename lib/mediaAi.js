'use strict';
/**
 * Voice-note transcription + image understanding on free providers.
 *
 * Transcribe: Pollinations transcription API, then Groq Whisper — both
 * free-tier keys via env only (POLLINATIONS_API_KEY / GROQ_API_KEY).
 * No anonymous STT endpoint verified live 2026-12-12 (Pollinations gen
 * API 401s without a key, HF router 401s), so without a free key this
 * fails with setup instructions instead of pretending.
 *
 * Describe image: Pollinations vision (free tier, rate-limited) ->
 * AI Horde interrogation caption (anonymous, verified live 2026-12-12:
 * picsum dog photo captioned correctly in ~25s).
 */
const { envKey } = require('./apiUtils');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';
let _fetch = (...a) => fetch(...a);
function _setFetch(fn) { _fetch = fn || ((...a) => fetch(...a)); }
const _sleep = ms => new Promise(r => setTimeout(r, ms));

async function fetchTimeout(url, opts = {}, ms = 60000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try { return await _fetch(url, { ...opts, signal: ctrl.signal }); }
  finally { clearTimeout(t); }
}

/* ---------------- transcription ---------------- */
async function transcribeWith(url, key, buffer, filename, model) {
  const form = new FormData();
  form.append('file', new Blob([buffer]), filename);
  form.append('model', model);
  const res = await fetchTimeout(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'User-Agent': UA },
    body: form
  }, 90000);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  const text = (data.text || '').trim();
  if (!text) throw new Error('empty transcript');
  return text;
}

async function transcribeAudio(buffer, { filename = 'voice.ogg' } = {}) {
  if (!buffer || !buffer.length) throw new Error('No audio received');
  if (buffer.length > 25 * 1024 * 1024) throw new Error('Audio too large (25MB max)');
  const attempts = [];
  const pollKey = envKey('POLLINATIONS_API_KEY');
  if (pollKey) attempts.push(['Pollinations Whisper',
    () => transcribeWith('https://gen.pollinations.ai/v1/audio/transcriptions',
      pollKey, buffer, filename, 'whisper-1')]);
  const groqKey = envKey('GROQ_API_KEY');
  if (groqKey) attempts.push(['Groq Whisper (free tier)',
    () => transcribeWith('https://api.groq.com/openai/v1/audio/transcriptions',
      groqKey, buffer, filename, 'whisper-large-v3-turbo')]);
  if (!attempts.length) {
    throw new Error('Transcription needs a free API key: set POLLINATIONS_API_KEY ' +
      '(enter.pollinations.ai) or GROQ_API_KEY (console.groq.com) in env');
  }
  let lastErr;
  for (const [provider, fn] of attempts) {
    try { return { text: await fn(), provider }; }
    catch (e) { lastErr = e; }
  }
  throw new Error(`Transcription failed: ${lastErr.message}`);
}

/* ---------------- image understanding ---------------- */
async function pollinationsVision(buffer, mime, question) {
  const key = envKey('POLLINATIONS_API_KEY');
  const headers = { 'Content-Type': 'application/json', 'User-Agent': UA };
  if (key) headers.Authorization = `Bearer ${key}`;
  const res = await fetchTimeout('https://text.pollinations.ai/openai', {
    method: 'POST', headers,
    body: JSON.stringify({
      model: 'openai',
      messages: [{ role: 'user', content: [
        { type: 'text', text: question || 'Describe this image in detail.' },
        { type: 'image_url', image_url: { url: `data:${mime};base64,${buffer.toString('base64')}` } }
      ] }]
    })
  }, 90000);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  const text = data.choices?.[0]?.message?.content?.trim();
  if (!text) throw new Error('empty vision reply');
  if (/free limit reached/i.test(text)) throw new Error('Pollinations free limit reached');
  return text;
}

async function hordeCaption(buffer, { pollMs = 5000, maxPolls = 24 } = {}) {
  const key = envKey('AI_HORDE_API_KEY') || '0000000000'; // anonymous
  const headers = {
    'Content-Type': 'application/json', apikey: key,
    'Client-Agent': 'PGWIZ-MD:5.2:pgwiz', 'User-Agent': UA
  };
  const res = await fetchTimeout('https://aihorde.net/api/v2/interrogate/async', {
    method: 'POST', headers,
    body: JSON.stringify({
      forms: [{ name: 'caption' }],
      source_image: buffer.toString('base64')
    })
  }, 30000);
  if (!res.ok) throw new Error(`AI Horde HTTP ${res.status}`);
  const { id } = await res.json();
  if (!id) throw new Error('AI Horde gave no job id');
  for (let i = 0; i < maxPolls; i++) {
    await _sleep(pollMs);
    const s = await fetchTimeout(
      `https://aihorde.net/api/v2/interrogate/status/${id}`,
      { headers }, 30000);
    if (!s.ok) continue;
    const data = await s.json();
    if (data.state === 'done') {
      const caption = data.forms?.[0]?.result?.caption?.trim();
      if (caption) return caption;
      throw new Error('AI Horde returned no caption');
    }
    if (data.state === 'faulted') throw new Error('AI Horde job faulted');
  }
  throw new Error('AI Horde caption timed out');
}

async function describeImage(buffer, { mime = 'image/jpeg', question } = {}) {
  if (!buffer || !buffer.length) throw new Error('No image received');
  if (buffer.length > 10 * 1024 * 1024) throw new Error('Image too large (10MB max)');
  try {
    return { text: await pollinationsVision(buffer, mime, question), provider: 'Pollinations vision' };
  } catch (e1) {
    try {
      const caption = await hordeCaption(buffer);
      return { text: caption, provider: 'AI Horde caption' };
    } catch (e2) {
      throw new Error(`Image understanding failed (${e1.message}; fallback: ${e2.message})`);
    }
  }
}

module.exports = { transcribeAudio, describeImage, hordeCaption, _setFetch };
