# PGWIZ custom Baileys library

> **2026-12-12 consolidation:** every non-upstream fix now lives in the
> single file **`lib/customBaileys.js`** (sections: loader, taxonomy,
> health, atomic, identity, version, encryption-recovery, connection,
> enhance). The `lib/baileys/*.js` files are thin re-export shims kept so
> existing requires keep working. **New fixes go in
> `lib/customBaileys.js` — nowhere else.**

A package-style layer over **pinned upstream** `@whiskeysockets/baileys`
(exact version in `package.json` — currently **7.2.1**, verified as npm
`latest` on 2026-12-12; no `^`, no forks, no git dependencies). It replaces
the old 1,434-line monkey-patch file plus the boot-time string-replace patch
inside `node_modules`. Nothing here patches `node_modules`.

## Why 7.2.1

- 6.7.24 was the last 6.x ("legacy"); <7.0.1 has critical GHSAs.
- 7.2.0 fixed the stream-error mapping (benign stream errors no longer
  mislabelled 500/badSession), the app-state `server_sync` ack hang, and
  offline catch-up. 7.2.1 is the latest patch on top.
- ESM-only, Node ≥20 upstream; this repo requires **Node ≥22.12** (see below).

## ESM interop choice

The bot is CommonJS throughout (227 plugins). Least invasive option that
boots: Node's **`require(esm)`** (unflagged since 22.12; Baileys 7.2.1's
entry graph has no top-level await — verified by loading it). All Baileys
access goes through the loader section of `lib/customBaileys.js`, so if that ever breaks, one file changes
(swap to a preloaded dynamic-import cache) instead of 40 call sites.
Full-ESM conversion was rejected as a huge, risky diff for zero user gain.

## Sections (in lib/customBaileys.js; lib/baileys/<name>.js shims re-export them)

| Section | Role |
|---|---|
| `loader.js` | Single choke point loading upstream; clear error on old Node |
| `taxonomy.js` | Stream-error classification + jittered exponential backoff (pure, tested) |
| `connection.js` | Reconnect state machine: terminal → alert + clean exit; transient → backoff; instant-428×3 → version refresh |
| `version.js` | Per-connect WA version resolution; checks `isLatest` (helpers silently return stale bundled versions) |
| `identity.js` | Persisted PN↔LID alias table harvested from message keys / group metadata / `lid-mapping.update`; one `sameUser()` |
| `atomic.js` | Atomic creds.json writes (tmp+fsync+rename); scoped Mongo auth-mirror ids/filters |
| `health.js` | Real WA state behind `/health` (503 when terminal or down beyond grace) |
| `enhance.js` | Socket customisations via public surface only (see below) |

## Disconnect policy

- **Terminal — stop, alert, exit 0, never hammer:** 401 loggedOut, 403
  forbidden, 402, 406, 411 multideviceMismatch, **440 connectionReplaced
  (duplicate instance — run exactly ONE instance per session)**, 500
  badSession. 401/500 also clear auth from **all** stores (session dir +
  SQLite + scoped Mongo mirror) so dead creds can't reload in a loop.
  `WA_TERMINAL_ACTION=stay` keeps the HTTP panel up instead of exiting.
- **515 restartRequired:** reconnect in ~2s (normal after pairing).
- **408/428/503/405/unknown:** jittered exponential backoff 2s→60s cap,
  attempt counter always increments, resets only after ≥60s stable open.
- **Instant 428/405 ×3** (close <2s after connect): announced WA version /
  browser identity is being rejected → force-refresh live WA version.

## Customisations: ported vs gated

Ported (public API only): status-reaction shield (`statusJidList` forcing,
no DM leak), native-flow buttons + ButtonV2 + rich-message helpers,
multi-tier `getMessage` (now alias-table aware), keepalive watchdog
(90s-silence deadman on top of Baileys' own 30s keep-alive), pre-key
maintenance, `healSession`, presence gating, passive/ping IQ timeout
absorption, newsletter helpers **only where upstream lacks them** (7.2.x
ships a full newsletter suite; upstream implementations win).

Gated:
- **Legacy `CB:status` ack hook — OFF** (`LEGACY_STATUS_ACK=true` to enable).
  It worked around a 6.7.x `sendMessageAck` bug; 7.2.x fixes the mapping
  upstream and deliberately sends no delivery ACKs (WhatsApp bans accounts
  that send them). Re-acking is now a ban risk, not a fix.
- **Auto "Open Channel" button on plain text — ON** (prior behaviour),
  `AUTO_CHANNEL_BUTTON=false` disables. Every plain text becoming an
  interactive relay is extra protocol surface WhatsApp can reject; consider
  turning it off if stream errors persist.
- **Boot-time `node_modules` string-replace patch — deleted**, not gated.
  The bug it patched is fixed upstream; silently rewriting installed code
  also made installs non-reproducible.

## Auth persistence rules

- Creds writes are atomic; Mongo mirror timers are **not** `unref()`'d and
  are flushed on SIGTERM/terminal exit (`flushAuthMirror()`).
- Mongo mirror docs are **scoped per account** (`<scope>:creds`,
  `<scope>:key:<type>:<id>`, `scope` field; `AUTH_SCOPE_ID` env overrides).
  Clears delete only that scope — never `deleteMany({})`. Legacy unscoped
  docs are read once as a migration fallback and left untouched.
- Auth store is generic over key types, including `lid-mapping`,
  `device-list`, `tctoken`, `message-secret` (all required on 7.x).
- `SESSION_ID` restores **creds only**, not Signal keys. On ephemeral
  filesystems (Koyeb/Render) the Mongo mirror is what carries keys across
  restarts — set `MONGO_URL`, or expect Bad MAC / retry storms after every
  cold start. After a 401 the same `SESSION_ID` is dead: pair fresh and
  update it; the bot will not loop re-downloading it.

## Deployment notes

- **Single instance per session.** Same session on Koyeb *and* Render =
  440 ping-pong. Pick one home; keep the other stopped (or pair a second
  number). Pin scaling min=max=1; overlapping deploys briefly count as two.
- **Keep-alive:** WhatsApp WebSocket traffic is outbound and does **not**
  stop Koyeb/Render free tiers sleeping (they watch inbound HTTP). Use an
  external pinger (UptimeRobot/cron-job.org) on `/healthz` every ~10 min
  (Render) / ~30 min (Koyeb), or a paid always-on instance/worker — the
  real fix. Don't ping `/health` for keep-alive: it 503s when WhatsApp is
  down, which is signal you want, not noise to mask.
- **Health checks:** point platform checks at `/health` with grace ≥120s
  (200 while open/connecting/reconnecting within `HEALTH_GRACE_MS`, default
  5 min; 503 when terminal/down beyond grace). `/healthz` is pure liveness.
- Reproducible installs: `npm ci --legacy-peer-deps` (Dockerfile), exact
  Baileys pin, committed lockfile, `.dockerignore` keeps `session/`, `.env`,
  `node_modules` out of the image.
