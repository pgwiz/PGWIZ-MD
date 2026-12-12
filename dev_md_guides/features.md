# Features

## Bot
- 227 plugins (`plugins/*.js`), prefix commands, owner/admin/group gates in
  `lib/messageHandler.js`, hot-reload via `lib/commandHandler.js`.
- Status shield + autostatus, native-flow buttons/ButtonV2, rich messages,
  newsletter helpers, rentbot clones, web panel (`lib/server.js`).

## Custom Baileys library (`lib/baileys/`, see its README)
- Pinned upstream Baileys 7.2.1, loaded via one `require(esm)` choke point.
- Stream-error taxonomy + connection manager (terminal stop/alert/exit,
  jittered backoff, instant-428 version refresh).
- Per-connect WA version resolution with stale-version detection.
- LID-first identity: persisted PN↔LID aliases + `sameUser()`.
- Atomic creds persistence, scoped Mongo auth mirror, clear-all-stores.
- Real `/health` readiness + `/healthz` liveness, SIGTERM graceful shutdown.

## Env switches (new/changed)
- `WA_TERMINAL_ACTION=exit|stay` (default exit) — terminal disconnect action.
- `WA_VERSION=2.3000.<rev>` — pin announced WA version (normally unset).
- `LEGACY_STATUS_ACK=true` — re-enable legacy CB:status ack hook (default off).
- `AUTO_CHANNEL_BUTTON=false` — disable auto channel button on plain text.
- `AUTH_SCOPE_ID` — explicit Mongo auth-mirror scope (default: account hash).
- `HEALTH_GRACE_MS` — /health reconnect grace (default 300000).
- `AUTO_INSTALL_DEPS=true` — allow boot-time `npm ci` on panels (default off).
- `PAIRING_NUMBER` — pairing-code number; unset = QR pairing.
