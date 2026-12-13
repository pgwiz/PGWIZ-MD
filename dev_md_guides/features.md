# Features

## Bot
- 227 plugins (`plugins/*.js`), prefix commands, owner/admin/group gates in
  `lib/messageHandler.js`, hot-reload via `lib/commandHandler.js`.
- Antivv view-once auto-save (default ON, incl. self-sent) + `.vv` reply
  retrieval, backed by early capture in customBaileys; autostatus
  download default OFF, manual `.autostatus dl on/off`.
- Status shield + autostatus, native-flow buttons/ButtonV2, rich messages,
  newsletter helpers, rentbot clones, status page only (`lib/server.js`:
  `/`, `/ping`, `/health`, `/healthz`; no panel/dashboard/telemetry/logs).

## Custom Baileys library (`lib/baileys/`, see its README)
- Pinned upstream Baileys 7.2.1, loaded via one `require(esm)` choke point.
- Stream-error taxonomy + connection manager (terminal stop/alert/exit,
  jittered backoff, instant-428 version refresh).
- Per-connect WA version resolution with stale-version detection.
- LID-first identity: persisted PN↔LID aliases + `sameUser()`.
- Atomic creds persistence, scoped Mongo auth mirror, clear-all-stores.
- Real `/health` readiness + `/healthz` liveness, SIGTERM graceful shutdown.

## Multi-session manager (`lib/multi/`, docs/MULTI-SESSION.md)
- Opt-in `MULTI_SESSION=true`: several numbers, one deployment. Per-session
  isolated auth (`sessions/<id>/`), own connection manager/backoff/taxonomy,
  terminal session stands down alone with alert; others keep running.
- Registry restore on startup, graceful SIGTERM stop-all, max-session /
  queue / rate / RSS guards, per-session prefix/owners/enabled commands.
- `.sessions` owner commands + authenticated `/api/sessions` API +
  `/health/sessions`. Shard across deployments; never duplicate a session.

## Env switches (new/changed)
- `MULTI_SESSION=true` — enable multi-session mode (default off).
- `MAX_SESSIONS` (5), `SESSIONS_JSON`, `SESSIONS_DIR`,
  `SESSIONS_REGISTRY_FILE`, `SESSION_RATE_PER_MINUTE` (30),
  `SESSION_RATE_BURST` (10), `SESSION_MAX_QUEUE` (100),
  `SESSION_CONCURRENCY` (4), `SESSION_START_STAGGER_MS` (1500),
  `MAX_RSS_MB` (0=off).
- `WA_TERMINAL_ACTION=exit|stay` (default exit) — terminal disconnect action.
- `WA_VERSION=2.3000.<rev>` — pin announced WA version (normally unset).
- `LEGACY_STATUS_ACK=true` — re-enable legacy CB:status ack hook (default off).
- `AUTO_CHANNEL_BUTTON=false` — disable auto channel button on plain text.
- `AUTH_SCOPE_ID` — explicit Mongo auth-mirror scope (default: account hash).
- `HEALTH_GRACE_MS` — /health reconnect grace (default 300000).
- `AUTO_INSTALL_DEPS=true` — allow boot-time `npm ci` on panels (default off).
- `PAIRING_NUMBER` — pairing-code number; unset = QR pairing.
