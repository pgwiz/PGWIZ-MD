'use strict';
/** Masked in-memory log ring buffer served at GET /logs (alias /debug/logs).
 * Captures console output from boot so BOOT/AUTH/connection/send-failure
 * lines are visible without platform log access. Secrets are scrubbed:
 * SESSION_ID value, session-id-shaped strings, long digit runs (phones),
 * and credential-looking key=value pairs. Optional DEBUG_LOG_TOKEN env:
 * when set, requests must carry ?token= or x-log-token header. */
const MAX = Math.max(100, parseInt(process.env.LOG_RING_SIZE || '500', 10) || 500);
const ring = [];
let seq = 0;
let installed = false;

function scrub(text) {
  let s = String(text == null ? '' : text).replace(/\x1b\[[0-9;]*m/g, '');
  const sid = process.env.SESSION_ID;
  if (sid && sid.length > 6) s = s.split(sid).join('[SESSION_ID]');
  s = s.replace(/pgwiz_[A-Za-z0-9_-]{8,}/g, '[SESSION_ID]');
  s = s.replace(/(SESSION_ID|password|passwd|secret|token|api[_-]?key|creds?|noiseKey|signedIdentityKey|privateKey|publicKey)\s*[:=]\s*\S+/gi, '$1=[redacted]');
  s = s.replace(/\b\d{9,15}\b/g, (m) => m.slice(0, 3) + '***' + m.slice(-2));
  s = s.replace(/\b[A-Za-z0-9+/]{40,}={0,2}\b/g, '[redacted]');
  return s.slice(0, 2000);
}

function push(level, args) {
  try {
    const msg = scrub(args.map((a) => {
      if (typeof a === 'string') return a;
      if (a instanceof Error) return a.message;
      try { return JSON.stringify(a); } catch { return String(a); }
    }).join(' '));
    if (!msg.trim()) return;
    ring.push({ seq: ++seq, ts: new Date().toISOString(), level, msg });
    if (ring.length > MAX) ring.splice(0, ring.length - MAX);
  } catch {}
}

function install() {
  // Re-wrap on every call: index.js overwrites console.* after server.js
  // first installs us, which bypassed capture entirely (live 2026-12-12:
  // /logs had only the install line + final error). Wrapping the current
  // console fns each time keeps the ring in the chain; guard against
  // double-wrapping our own wrapper.
  if (console.log && console.log._vlogWrapped) return;
  installed = true;
  for (const level of ['log', 'info', 'warn', 'error']) {
    const orig = console[level].bind(console);
    const wrapped = (...args) => { const sup = module.exports._suppress; if (!sup) push(level, args); module.exports._suppress = true; try { orig(...args); } finally { module.exports._suppress = sup; } };
    wrapped._vlogWrapped = true;
    console[level] = wrapped;
  }
  push('info', [`[BOOT] vlog ring buffer installed (max ${MAX}); GET /logs${process.env.DEBUG_LOG_TOKEN ? ' (token required)' : ''}`]);
}

function handler(req, res) {
  const token = process.env.DEBUG_LOG_TOKEN;
  if (token && req.query.token !== token && req.headers['x-log-token'] !== token) {
    return res.status(401).json({ error: 'Unauthorized: DEBUG_LOG_TOKEN required' });
  }
  const limit = Math.min(MAX, Math.max(1, parseInt(req.query.limit || '200', 10) || 200));
  const since = parseInt(req.query.since || '0', 10) || 0;
  const logs = ring.filter((l) => l.seq > since).slice(-limit);
  res.json({
    service: 'PGWIZ-MD',
    commit: process.env.KOYEB_GIT_SHA || process.env.GIT_COMMIT || process.env.RENDER_GIT_COMMIT || process.env.SOURCE_COMMIT || 'unknown',
    forceFreshSession: String(process.env.FORCE_FRESH_SESSION || '').trim() === '1' ? '1' : '0/unset',
    uptimeSec: Math.floor(process.uptime()),
    count: logs.length,
    lastSeq: seq,
    logs,
  });
}

module.exports = { install, handler, scrub, push, _ring: ring, _suppress: false };
