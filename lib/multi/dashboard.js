'use strict';
/**
 * Session health dashboard: authenticated web view across all
 * multi-session numbers. Numbers are masked (***123) — the page never
 * renders full numbers, pairing codes, or credentials. Data comes from
 * GET /dashboard/sessions/data (same auth as the panel); the page polls
 * it every 10s. In single-session mode it shows the one session.
 */
const { maskNumber } = require('./config');

function sessionRows(manager) {
  if (!manager) {
    const { getHealth } = require('../baileys/health');
    const h = getHealth();
    return {
      mode: 'single-session', healthy: h.healthy, status: h.status,
      sessions: [{
        id: 'main', displayName: 'Main session', state: h.status,
        connected: Boolean(h.botConnected), enabled: true, number: '***'
      }]
    };
  }
  const h = manager.health();
  return {
    mode: h.mode || 'multi-session', healthy: h.healthy, status: h.status,
    counts: h.counts, maxSessions: h.maxSessions, rssMb: h.rssMb,
    sessions: (h.sessions || []).map(s => ({
      id: s.id,
      displayName: s.displayName || s.id,
      state: s.state,
      connected: Boolean(s.connected),
      enabled: s.enabled !== false,
      // health() already masks; mask again so this surface can never leak
      number: s.pairingNumber ? maskNumber(s.pairingNumber) : '***',
      lastEventAt: s.lastOpenAt || null,
      reconnects: s.reconnectAttempts ?? null
    }))
  };
}

const PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>PGWIZ-MD Sessions</title>
<style>
body{font-family:system-ui,sans-serif;background:#0b141a;color:#e9edef;margin:0;padding:16px}
h1{font-size:20px} .sub{color:#8696a0;font-size:13px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:12px;margin-top:16px}
.card{background:#1f2c34;border-radius:12px;padding:14px}
.name{font-weight:600} .num{color:#8696a0;font-size:13px}
.badge{display:inline-block;padding:2px 10px;border-radius:99px;font-size:12px;margin-top:8px}
.open{background:#005c4b} .bad{background:#7a1f1f} .mid{background:#6b5a1e} .off{background:#374248}
.meta{color:#8696a0;font-size:12px;margin-top:8px}
</style></head><body>
<h1>PGWIZ-MD Sessions</h1>
<div class="sub" id="summary">Loading…</div>
<div class="grid" id="grid"></div>
<script>
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
async function load(){
  try{
    const r=await fetch('/dashboard/sessions/data'+location.search);
    if(!r.ok)throw new Error('HTTP '+r.status);
    const d=await r.json();
    document.getElementById('summary').textContent=
      d.mode+' · '+d.status+(d.counts?' · '+d.counts.open+'/'+d.counts.total+' open':'')+
      (d.rssMb?' · RSS '+d.rssMb+'MB':'')+' · updated '+new Date().toLocaleTimeString();
    document.getElementById('grid').innerHTML=d.sessions.map(s=>{
      const cls=!s.enabled?'off':s.connected?'open':/terminal|closed|logged/i.test(s.state)?'bad':'mid';
      return '<div class="card"><div class="name">'+esc(s.displayName)+'</div>'+
        '<div class="num">'+esc(s.id)+' · '+esc(s.number)+'</div>'+
        '<span class="badge '+cls+'">'+esc(s.enabled?s.state:'disabled')+'</span>'+
        (s.reconnects!=null?'<div class="meta">Reconnects: '+esc(s.reconnects)+'</div>':'')+
        (s.lastEventAt?'<div class="meta">Last event: '+esc(new Date(s.lastEventAt).toLocaleString())+'</div>':'')+
        '</div>';
    }).join('')||'<div class="sub">No sessions.</div>';
  }catch(e){
    document.getElementById('summary').textContent='Failed to load: '+e.message+' (auth key required)';
  }
}
load();setInterval(load,10000);
</script></body></html>`;

function mountSessionDashboard(app, { getManager, checkAuth }) {
  app.get('/dashboard/sessions', (req, res) => {
    if (!checkAuth(req)) return res.status(401).send('Unauthorized');
    res.type('html').send(PAGE);
  });
  app.get('/dashboard/sessions/data', (req, res) => {
    if (!checkAuth(req)) return res.status(401).json({ error: 'Unauthorized' });
    res.json(sessionRows(getManager()));
  });
}

module.exports = { mountSessionDashboard, sessionRows };
