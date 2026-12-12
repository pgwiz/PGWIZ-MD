'use strict';
/**
 * HTTP surface for the multi-session manager, mounted on the existing
 * Express app (lib/server.js):
 *   GET    /health/sessions          public aggregate counts (no numbers)
 *   GET    /api/sessions             [auth] structured per-session status
 *   POST   /api/sessions             [auth] add {id, displayName, prefixes,
 *                                    ownerNumbers, enabledCommands,
 *                                    disabledCommands, pairingNumber, enabled}
 *   DELETE /api/sessions/:id?purge=1 [auth] remove (purge deletes its auth)
 *   POST   /api/sessions/:id/restart [auth]
 *   POST   /api/sessions/:id/stop    [auth]
 *   POST   /api/sessions/:id/pair    [auth] {number?} -> {pairingCode}
 * Auth reuses the panel key check (checkAuth from lib/server.js). In
 * single-session mode every route reports mode:'single-session' / 409.
 */
function mountMultiSessionRoutes(app, { getManager, checkAuth }) {
    const requireManager = (req, res) => {
        if (!checkAuth(req)) { res.status(401).json({ error: 'Unauthorized' }); return null; }
        const manager = getManager();
        if (!manager) {
            res.status(409).json({ error: 'Multi-session mode is not enabled (set MULTI_SESSION=true)', mode: 'single-session' });
            return null;
        }
        return manager;
    };
    const wrap = (fn) => async (req, res) => {
        const manager = requireManager(req, res);
        if (!manager) return;
        try { await fn(manager, req, res); }
        catch (err) { res.status(400).json({ error: err.message }); }
    };

    app.get('/health/sessions', (req, res) => {
        const manager = getManager();
        if (!manager) {
            const { getHealth } = require('../baileys/health');
            const h = getHealth();
            return res.status(h.healthy ? 200 : 503).json({
                healthy: h.healthy, status: h.status, mode: 'single-session',
                counts: { total: 1, enabled: 1, open: h.botConnected ? 1 : 0 }
            });
        }
        const h = manager.health();
        res.status(h.healthy ? 200 : 503).json({
            healthy: h.healthy, status: h.status, mode: h.mode,
            maxSessions: h.maxSessions, counts: h.counts, rssMb: h.rssMb,
            sessions: h.sessions.map(s => ({ id: s.id, state: s.state, connected: s.connected }))
        });
    });

    app.get('/api/sessions', wrap(async (manager, req, res) => {
        res.json(manager.health());
    }));
    app.post('/api/sessions', wrap(async (manager, req, res) => {
        const status = await manager.addSession(req.body || {});
        res.status(201).json(status);
    }));
    app.delete('/api/sessions/:id', wrap(async (manager, req, res) => {
        const purge = ['1', 'true', 'yes'].includes(String(req.query.purge || '').toLowerCase());
        res.json(await manager.removeSession(req.params.id, { purgeAuth: purge }));
    }));
    app.post('/api/sessions/:id/restart', wrap(async (manager, req, res) => {
        res.json(await manager.restartSession(req.params.id));
    }));
    app.post('/api/sessions/:id/stop', wrap(async (manager, req, res) => {
        res.json(await manager.stopSession(req.params.id));
    }));
    app.post('/api/sessions/:id/pair', wrap(async (manager, req, res) => {
        res.json(await manager.pairSession(req.params.id, req.body?.number));
    }));
}

module.exports = { mountMultiSessionRoutes };
