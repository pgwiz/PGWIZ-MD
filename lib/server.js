'use strict';
/**
 * Minimal HTTP surface: status page + health only.
 * Removed 2026-12-12 (owner request): bot control/dashboard UI (/panel,
 * /api/panel/*), telemetry console (/debug, /status-lids, /dev-status,
 * /dev-probe), and log endpoints (/logs, /debug/logs, /api/logs).
 * The authenticated multi-session API (lib/multi/http.js) is bot
 * functionality, not UI, and stays mounted here.
 */
const express = require('express');
const { createServer } = require('http');
const packageInfo = require('../package.json');

const app = express();
const server = createServer(app);
const PORT = process.env.PORT || 5000;

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Auth for the multi-session API only. Env key required; there is no
// temporary-key issuance any more (that existed for the removed panel).
function getEnvAuthKey() {
    return process.env.PANEL_PASSWORD || process.env.DEBUG_KEY || process.env.DEBUG_PASSWORD || process.env.ADMIN_PASSWORD || process.env.PASSWORD || '';
}

function checkAuth(req) {
    const expected = getEnvAuthKey().trim();
    if (!expected) return false;
    const provided = req.query.key || req.query.auth || req.query.password || req.query.pass || req.query.token ||
                     req.headers['x-debug-key'] || req.headers['x-api-key'] ||
                     (req.headers.authorization && req.headers.authorization.replace(/^Bearer\s+/i, ''));
    return !!provided && String(provided).trim() === expected;
}

// Root status page (the only page).
app.get('/', (req, res) => {
    const uptimeSeconds = Math.floor(process.uptime());
    const hours = Math.floor(uptimeSeconds / 3600);
    const minutes = Math.floor((uptimeSeconds % 3600) / 60);
    const seconds = uptimeSeconds % 60;
    const uptimeString = `${hours}h ${minutes}m ${seconds}s`;
    const connected = !!(global.botInstance && global.botInstance.user);

    res.send(`
    <!DOCTYPE html>
    <html lang="en">
    <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>${packageInfo.name.toUpperCase()} SYSTEM STATUS</title>
        <style>
            :root {
                --bg: #090d16;
                --card: #0f172a;
                --border: rgba(255,255,255,0.08);
                --text: #f8fafc;
                --muted: #64748b;
                --emerald: #10b981;
                --rose: #ef4444;
            }
            body {
                margin: 0; padding: 20px; background: var(--bg); color: var(--text);
                font-family: -apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', Roboto, sans-serif;
                display: flex; justify-content: center; align-items: center; min-height: 100vh;
                box-sizing: border-box; -webkit-font-smoothing: antialiased;
            }
            .container {
                background: var(--card); border: 1px solid var(--border);
                padding: 32px; border-radius: 6px; width: 100%; max-width: 440px; text-align: left;
                box-shadow: 0 10px 30px rgba(0,0,0,0.5);
            }
            .status-badge {
                display: inline-flex; align-items: center;
                background: ${connected ? 'rgba(16, 185, 129, 0.1)' : 'rgba(239, 68, 68, 0.1)'};
                color: ${connected ? 'var(--emerald)' : 'var(--rose)'};
                padding: 4px 10px; border-radius: 4px;
                font-size: 0.72rem; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase;
                border: 1px solid ${connected ? 'rgba(16, 185, 129, 0.25)' : 'rgba(239, 68, 68, 0.25)'};
                margin-bottom: 20px;
            }
            .dot { height: 6px; width: 6px; background: ${connected ? 'var(--emerald)' : 'var(--rose)'}; border-radius: 50%; margin-right: 8px; }
            h1 { margin: 0 0 6px 0; font-size: 1.3rem; font-weight: 800; letter-spacing: 0.04em; }
            .desc { color: var(--muted); margin: 0 0 24px 0; font-size: 0.85rem; line-height: 1.4; }
            .grid { display: grid; gap: 8px; }
            .item {
                background: rgba(0,0,0,0.25); padding: 10px 14px; border-radius: 4px;
                border: 1px solid rgba(255,255,255,0.04);
                display: flex; justify-content: space-between; align-items: center;
            }
            .label { color: var(--muted); font-size: 0.72rem; text-transform: uppercase; font-weight: 700; letter-spacing: 0.05em; }
            .val { font-weight: 600; font-family: ui-monospace, SFMono-Regular, monospace; font-size: 0.85rem; color: var(--text); }
            footer { margin-top: 24px; font-size: 0.7rem; color: #475569; letter-spacing: 0.06em; text-transform: uppercase; text-align: center; }
        </style>
    </head>
    <body>
        <div class="container">
            <div class="status-badge"><span class="dot"></span> ${connected ? 'CONNECTED' : 'NOT CONNECTED'}</div>
            <h1>${packageInfo.name.toUpperCase()}</h1>
            <p class="desc">${packageInfo.description || 'Autonomous WhatsApp Multi-Device Instance'}</p>
            <div class="grid">
                <div class="item"><span class="label">VERSION</span><span class="val">${packageInfo.version}</span></div>
                <div class="item"><span class="label">RUNTIME</span><span class="val">Node.js ${process.version}</span></div>
                <div class="item"><span class="label">UPTIME</span><span class="val">${uptimeString}</span></div>
            </div>
            <footer>INSTANCE RUNTIME MONITOR</footer>
        </div>
    </body>
    </html>
    `);
});

app.get('/ping', async (req, res) => {
    res.json({
        status: 'success',
        message: 'Ping received',
        timestamp: new Date().toISOString()
    });
});

// Health endpoints.
// /healthz = liveness (200 while the process is up; safe for keep-alive pings).
// /health  = readiness reflecting REAL WhatsApp state: 200 when open or
//            connecting/reconnecting within grace, 503 when terminal
//            (401/403/440/...) or disconnected beyond grace.
app.get('/healthz', (req, res) => {
    res.status(200).json({ status: 'OK', uptime: Math.floor(process.uptime()) });
});
app.get('/health', (req, res) => {
    const { getHealth } = require('./baileys/health');
    const health = getHealth();
    const manager = global.multiSessionManager;
    if (manager) {
        const agg = manager.health();
        return res.status(agg.healthy ? 200 : 503).json({
            ...health, healthy: agg.healthy, status: agg.status,
            mode: agg.mode, sessions: agg.counts, maxSessions: agg.maxSessions
        });
    }
    res.status(health.healthy ? 200 : 503).json({ ...health });
});

// Multi-session manager API (authenticated; reports single-session mode
// until MULTI_SESSION=true). See docs/MULTI-SESSION.md.
try {
    require('./multi/http').mountMultiSessionRoutes(app, {
        getManager: () => global.multiSessionManager || null,
        checkAuth
    });
    require('./multi/dashboard').mountSessionDashboard(app, {
        getManager: () => global.multiSessionManager || null,
        checkAuth
    });
} catch (e) {
    console.error('[MULTI] Failed to mount session routes:', e.message);
}

module.exports = { app, server, PORT, checkAuth };
