# Changelog (dev_md_guides)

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
