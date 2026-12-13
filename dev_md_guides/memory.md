# Memory — decisions & gotchas

- **View-once capture lives in customBaileys, at upsert.** Plugins run too
  late: autoread/read receipts can burn view-once, and mode/dedupe/age/
  batch gates skip it; quoted `.vv` copies may lose url/mediaKey. Capture
  the buffer in `patchBaileysSocket` before other upsert listeners, hold
  read receipts while pending, direct download first (reupload only
  404/410), never swallow antivv errors — log masked stage lines.

- **Canonical repo** is `pgwiz/PGWIZ-MD` (227 plugins). `pgwiz-md-litrop` is a
  lite variant with historically identical core; core fixes need dual-apply.
- **One instance per WhatsApp session.** Same session on Koyeb + Render =
  440 connectionReplaced ping-pong. The bot now stands down on 440, but the
  operational rule stands: pick one home, scaling min=max=1.
- **Baileys pin policy:** exact version, upstream WhiskeySockets only, no
  forks/lookalike scopes, no git deps, committed lockfile, `npm ci`.
  Upgrade = deliberate PR with changelog read. 7.2.1 pinned 2026-12-12.
- **Node ≥22.12** is required (Baileys 7 ESM via `require(esm)`). Dockerfile
  is node:22; do not downgrade. If `require(esm)` breaks, only
  `lib/baileys/loader.js` changes.
- **Never patch node_modules** at boot. The old sendMessageAck string-replace
  silently no-opped on differing builds and re-created the 500-ack bug.
- **No delivery ACKs.** Baileys 7 deliberately sends none (ban risk); the
  legacy CB:status ack hook stays gated off.
- **SESSION_ID restores creds only**, not Signal keys. Ephemeral FS
  (Koyeb/Render) needs `MONGO_URL` mirror for keys or cold starts churn
  (Bad MAC / retries). After 401 the same SESSION_ID is dead — pair fresh.
- **Auth mirror is scoped** per account; never `deleteMany({})` on
  `baileys_auth_state`. Legacy unscoped docs are read-only migration fallback.
- **LID identity:** compare users with `sameUser()` (lib/baileys/identity.js),
  never raw JID strings. Alias table: `data/lid-aliases.json` (gitignored).
- **Health:** `/health` = WA readiness (503 terminal/down beyond grace),
  `/healthz` = liveness/keep-alive ping target. Free tiers sleep on inbound
  idle; WhatsApp traffic is outbound and does not keep the container awake.
- **Auto channel button** turns every plain text into an interactive relay —
  extra protocol surface. If stream errors persist after 7.2.1, try
  `AUTO_CHANNEL_BUTTON=false` before deeper surgery.
- Session files are secrets: never commit/print `session/`, creds, or
  SESSION_ID values. `.dockerignore` + `.gitignore` guard both.

- **Multi-session ownership:** one deployment owns its sessions; scale by
  sharding numbers across deployments, replicas exactly 1, rolling deploys
  must not overlap. Same session on two deployments = 440 stand-down.
  `sessions/` + registry need a persistent volume on Koyeb/Render or every
  redeploy re-pairs every number. Multi auth is `sessions/<id>/` (not the
  legacy `session/`+SQLite); moving a number over pairs fresh by default.
