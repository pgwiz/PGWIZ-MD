# Changelog (dev_md_guides)

## muse/antidelete-report-content — 2026-12-14

Antidelete report deduped (one From line, Deleted-by only when different,
no raw LID as number); LID resolved to phone via alt fields/alias table/
group participants/lidMapping (`resolvePnJid` in lib/customBaileys.js,
alias file path fixed to repo data/). Deleted text quoted; image/video/
document attached with report as caption, audio/sticker follow report;
document/contact/location/poll/reaction and ephemeral/document-caption
wrappers captured; media download failure keeps caption record; view-once
file kept for later deletion; Africa/Nairobi time; owner via resolveSelfJids.
Tests 114/114.

## muse/autostatus-audit — 2026-12-13 (PR #9 merge prep)

Ported PR #9's still-unique fixes onto current main (dev-probe removal and
hardcoded LID mapping removal were already superseded): strategy 10 surfaces
both-vector failure, LID ignore matching via participantPn, append backlog
15-min guard, invalid strategy clamps to 1, own-status via participantPn,
ignore list persists without DB (data/autoStatusIgnore.json), writeConfig
throws on persistence failure. Autostatus download stays default OFF/manual.
Tests 109/109 (incl. tests/autostatus.test.js 7/7).

## muse/upgrades-marketplace-voice-dashboard — 2026-12-13 (PR #7 merge prep)

Merged current main (37 commits) into PR #7. Marketplace (`.market`,
owner/sudo only, checksum-verified) and voice/image AI (`.transcribe`/
`.describe`, free providers, key env only) are not in main and kept.
Session health dashboard dropped: control/dashboard UI was removed at
owner request (#21), status page + health only — mount, lib/multi/dashboard.js,
its test and docs section removed. Tests 102/102.

## muse/custom-baileys-viewonce — 2026-12-13

View-once still failed/expired on fresh messages (incl. self-sent) after
PRs #23–#25. Root causes: antivv failures swallowed (`.catch(()=>{})`),
capture raced autoread/read receipts and ran after mode/dedupe/age/batch
gates, `fromMe` skipped, download tried reupload-request before direct.
Custom solution in `lib/customBaileys.js` viewOnce section (owner rule):
`patchBaileysSocket` installs earliest `messages.upsert` +
`messaging-history.set` capture (all sessions), unwraps
V1/V2/V2Extension/ephemeral/deviceSent/documentWithCaption, immediate
direct `downloadContentFromMessage`, reupload only on 404/410, bounded
cache (100 entries/64MB/6h) keyed stanzaId+chat, `sock.captureViewOnce`/
`sock.getViewOnceMedia` cache-first for antivv/`.vv`, read receipts held
while capture pending (delivery receipts untouched), masked stage logs
(`[VIEWONCE] stage=seen/downloaded/failed`, booleans only, no urls/keys).
Antivv: no fromMe skip, in-flight dedupe, failures logged; index.js runs
antivv for whole batch before gates. Autostatus DL stays default OFF
(manual `.autostatus dl on`). Tests 97/97.

## muse/fix-viewonce-retrieve — 2026-12-13

View-once `.vv` retrieve failure: quoted copies lose/serialise url+mediaKey
and direct download cannot reupload-request expired media. New shared
`lib/viewOnceMedia.js`: antivv caches original message + buffer (bounded
TTL), keys normalised from base64/BufferJSON, download via
downloadMediaMessage+reuploadRequest then direct content, retries, LID-safe
self JID, seen only after success. `.vv` finds contextInfo on any message
type and prefers cached original. Autostatus download now default OFF
(manual `.autostatus dl on/off`; pre-manual stored true ignored).

## muse/cleanup-logs-dashboard-telemetry — 2026-12-12

Owner request: things work, strip the extras. Removed log endpoints
(`/logs`, `/debug/logs`, `/api/logs`), the vlog ring buffer
(`lib/vlog.js`), Mongo log/telemetry collection (`lib/mongoLogger.js`:
console capture, lifecycle telemetry, Baileys pino-to-Mongo, bot_logs),
the bot control/dashboard UI (`/panel`, `/api/panel/data|action`,
temp access-key issuance, `.getcode` plugin), the telemetry console
(`/debug`, `/status-lids`, `/dev-status`, `/dev-probe`), autostatus
stats/history/LID-discovery collection + `getStatusDebugInfo`, and the
`liveStatusEvents` ring. Kept: status page `/`, `/ping`, `/health`,
`/healthz`, bot/autostatus/statusmention, customBaileys fixes, session
loading/auth purge/encryption recovery (Bad-MAC auto-repair kept, now
plain console warn), and the authenticated multi-session `/api/sessions`
API (env key via checkAuth; no temp keys). Normal console logging kept.

## muse/sqlite-sessionnotfound — 2026-12-12

ROOT CAUSE of "All encryptions failed / SessionNotFound" on every device:
Baileys 7 stores Signal sessions in the legacy record format where
`ephemeralKeyPair.pubKey/privKey` are base64 STRINGS (as useMultiFileAuthState
round-trips them). `normalizeBinaryFields` in sqliteAuthState converted them
to Buffers — mutating the cacheable store's in-memory object in place on
`keys.set`, and again on `keys.get` and in the Mongo mirror sync — so
libsignal rejected every session. A file store sent fine; SQLite+Mongo never
could. Fix: `session`/`sender-key` values pass through verbatim (BufferJSON
only) in SQLite get/set and Mongo sync; `repairLegacyRecordBuffers` heals
already-corrupted rows on read. Reproduced locally (inject+encrypt failed
before, passes after; corrupted DB heals). Tests: sqlite-session-store 3/3,
targeted 33/33.

## muse/purge-old-session-stores — 2026-12-12

Old session stores are now PURGED (deleted) before connecting, per user
directive: on boot, if FORCE_FRESH_SESSION=1, the downloaded session file's
pairing differs from SQLite, the stored pairing is unknown, or the Mongo
mirror belongs to an unknown/different pairing, delete this number's Mongo
mirror docs (meId/scope-scoped only) and SQLite auth rows, log
`[AUTH] purged mongo=X sqlite=Y`, then connect creds-only from the fresh
download. Normal restart (same pairing everywhere) never purges. 401 logout
purges this number's Mongo+SQLite+session dir (440-preceded 401 still clears
nothing — legitimate holder protection). Boot logs now print explicit
`FORCE_FRESH_SESSION=1` or `=0/unset`. Tests: session-purge 5/5, full 78/78.

## muse/local-session-test — 2026-12-12

Local live-session test (user-supplied SESSION_ID, transient, wiped after):
connected locally via bot SaveCreds path + customBaileys decorateSocket,
sent plain-text "hi" to self PN JID — SUCCESS first try, twice (incl.
fresh creds-only store, immediate send on open, no device prewarm).
Session itself is healthy; Koyeb failure is persisted-store/build state,
not the pairing. Own devices enumerated: PN 0/44/56 (bot device excluded).
- lib/customBaileys.js: encryption recovery now max 2 stages (second
  re-enumerates devices + resets again for stale-store resurrection) and
  logs per-device failure causes with digits masked.

## muse/regression-self-send — 2026-12-12

Regression hunt: connection-message "All encryptions failed" after re-pair.
Root cause: pairing-identity blindness — session-file/SQLite/Mongo mismatch
checks compared only me.id, so a re-pair of the same number (new
signedIdentityKey/noiseKey) kept stale creds + Signal keys from the dead
pairing. Baileys 6.7.18->7.2.1 (197a051, PR #2) exposed it; send site and
customBaileys wrapper were unchanged from pre-PR code.
- lib/sqliteAuthState.js: credsFingerprint/samePairing; file-vs-SQLite and
  Mongo hydration reject previous-pairing creds/keys, clear stale scoped
  mirror, re-sync current pairing.
- lib/customBaileys.js: encryption recovery resets/asserts per-device
  sessions (fresh getUSyncDevices), logs firstCause; noButton/useButton
  stripped before upstream sendMessage.

## muse/multi-session-manager — 2026-12-12

Several WhatsApp numbers from one deployment, opt-in (`MULTI_SESSION=true`);
single-session default behaves exactly as before.

- New `lib/multi/`: config (validation, env), per-session isolated auth
  stores (`sessions/<id>/`, atomic writes, scoped clear on 401/500 only),
  registry (config-only, atomic, startup restore), BotSession (own
  ConnectionManager on custom Baileys lib — terminal 440/401/403 stands
  that session down with alert, never exits/kills neighbours; own bounded
  queue + outbound token bucket), manager (max sessions, RSS guard,
  staggered restore, graceful stopAll, aggregate health, admin commands),
  HTTP routes, real socket factory (lazy Baileys load).
- Per-session config: prefixes, owner numbers, enabled/disabled commands,
  display name, pairing number — enforced in messageHandler via
  `sock.__pgwizSessionConfig` (absent in single mode = global settings).
- Admin: `.sessions list|add|remove|restart|stop|pair` (owner-only plugin),
  authenticated `/api/sessions` CRUD + pair, public `/health/sessions`;
  `/health` aggregates in multi mode. Pairing codes never logged/persisted.
- `ConnectionManager` gained an `onState` health sink (default: global
  /health state, unchanged) so sessions don't overwrite each other's health.
- Deployment guidance `docs/MULTI-SESSION.md`: one deployment owns its
  sessions, scale by sharding, NEVER same session on two deployments (440),
  replicas=1, persistent volume required for sessions/ + registry.
- Tests: +12 mock-socket tests (isolation under 440/401/403, registry CRUD/
  restore, auth isolation, admin commands, limits, HTTP, shutdown).

## muse/custom-baileys-library — 2026-12-12

Custom Baileys library on pinned upstream 7.2.1.

- `@whiskeysockets/baileys` `^6.7.18` (locked 6.7.24) → exact pin `7.2.1`
  (verified npm `latest` 2026-12-12). No forks, no git deps (libsignal is now
  a normal registry dep). Lockfile regenerated; stale `package-lock.json_bak`
  deleted. `engines: >=22.12.0` (ESM-only upstream loaded via `require(esm)`
  through `lib/baileys/loader.js` — see lib/baileys/README.md).
- New `lib/baileys/` package: loader, taxonomy, connection manager, WA
  version resolver (`isLatest`-checked), LID alias identity (`sameUser()`),
  atomic/scoped auth persistence helpers, real health state, socket
  enhancement layer. `lib/customBaileys.js` is now a re-export shim.
- Deleted: boot-time string-replace patch inside `node_modules`; runtime
  `npm install` fallback (opt-in `AUTO_INSTALL_DEPS=true`, uses `npm ci`);
  hardcoded pairing-number fallback (QR is the default fresh-pair path).
- Reconnect policy: terminal 401/402/403/406/411/440/500 stop + alert + exit
  0 (`WA_TERMINAL_ACTION=stay` keeps panel up); 515 quick; transient jittered
  backoff 2s→60s cap; instant-428/405 ×3 force-refreshes WA version; attempt
  counter resets only after 60s stable open. Rentbot clones use same taxonomy.
- Auth: 401/500 clear ALL stores (session/ + SQLite + scoped Mongo mirror);
  Mongo mirror docs scoped per account, never `deleteMany({})`, legacy docs
  read-only fallback; mirror timers no longer `unref()`'d, flushed on
  SIGTERM/terminal; creds.json writes atomic; `reset-session.js` clears all.
- Identity: PN↔LID alias table persisted to `data/lid-aliases.json`,
  harvested from message keys/group metadata/contacts/`lid-mapping.update`;
  `isOwnerOnly` and `sock.isOwner` are LID-aware via `sameUser()`.
- Customisations ported via public API; legacy CB:status ack hook gated OFF
  (`LEGACY_STATUS_ACK=true`), auto channel button gated
  (`AUTO_CHANNEL_BUTTON=false`); newsletter helpers only fill upstream gaps.
- Deployment: `.dockerignore` added; Dockerfile Node 22 + `npm ci
  --omit=dev`; `/health` reflects real WA state (503 terminal/down beyond
  grace), `/healthz` liveness; SIGTERM graceful shutdown; koyeb.yaml
  healthcheck; `render.yaml` added; single-instance + keep-alive guidance.
- Tests: `npm test` runs 36 unit/simulation tests (taxonomy, backoff,
  connection manager, version resolver, identity, atomic/scoped auth,
  health, enhance shield/buttons). Previously `npm test` exited 1.

## muse/free-providers (2026-12-12)
- Rescued all 16 fail-fast commands on genuinely free providers (no paid
  keys): stalk suite via public profile pages (TikTok/X/Telegram/Threads/
  Pinterest), .pies via Wikimedia Commons/Openverse, .seo local analysis,
  .scloud via SoundCloud search page + oEmbed, downloaders via public
  preview media (og:video/og:image) with free Openverse CC fallback for
  bot-blocked stock sites, .sora via Pollinations free image + local ffmpeg
  animation (true text-to-video if free POLLINATIONS_API_KEY is set).
- New lib/freeProviders.js; tests 41/41.

## muse/custom-baileys-consolidate (2026-12-12)
- Owner directive: all fixes not in upstream Baileys live in ONE file,
  `lib/customBaileys.js`. Consolidated loader/taxonomy/health/atomic/
  identity/version/encryption-recovery/connection/enhance sections into
  it verbatim (zero behaviour change); `lib/baileys/*.js` are now thin
  re-export shims. Core requires (index, multi-session, isOwner) point at
  lib/customBaileys.js. Same principle to apply to litrop later.

## muse/koyeb-fresh-session (2026-12-12)
- Koyeb still "All encryptions failed" + 440s after PR #13/#14 while a
  fresh creds-only store with the same session sent fine locally. Cause:
  Mongo mirror scope is per-account, so Signal keys from a dead pairing /
  overlapping instance hydrated over the fresh pairing (legacy untagged
  keys had no pairing check at all).
- Fix: mirrored keys are pairing-tagged (hash of identity fingerprint);
  hydration only accepts keys tagged for the current pairing, untagged/
  legacy keys are skipped (creds-only start re-asserts sessions safely).
  Mongo creds with unknown fingerprint are no longer adopted.
- `FORCE_FRESH_SESSION=1`: always re-download creds from SESSION_ID,
  clear persisted Signal keys, skip Mongo hydration (creds-only boot).
- Boot logs: `[BOOT] commit=...` marker + `[AUTH] boot store source=...
  signalKeys=... pairingTag=...` so Koyeb logs prove build + store state.
- NOTE: every merge redeploys Koyeb; old+new instance overlap during
  deploy causes transient 440 conflict. Merge once, then leave it alone.

- Default bot image: assets/default.jpg (640px, ~43KB) + assets/bot_image.jpg refreshed; settings.defaultImage (DEFAULT_IMAGE env override); menu + connection message use it with text fallback.
