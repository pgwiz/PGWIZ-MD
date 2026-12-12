# Upgrades: marketplace, voice/image AI, session dashboard

## Plugin marketplace (`.market`, owner/sudo only)
Catalogue: `pgwiz/litrop-plugins` `plugins-optional/` (212 plugins),
env-overridable via `MARKETPLACE_REPO` / `MARKETPLACE_BRANCH` /
`MARKETPLACE_PATH`. GitHub API first, jsDelivr fallback (rate limits).

- `.market list [search]` · `.market info <name>` · `.market installed`
- `.market install <name>` — checksum-verified (git blob SHA from the
  catalogue, or SHA-256 via jsDelivr), syntax-checked, size-capped,
  atomic write, hot-loaded by the plugin watcher. Recorded in
  `data/marketplace.json` with SHA-256.
- `.market update [name|all]` — compares catalogue checksums.
- `.market uninstall <name>` — only removes marketplace-installed
  files; core plugins are refused.

## Voice / image AI (free providers)
- Reply to a voice note: `.transcribe` (add `reply` for an AI answer).
  Pollinations Whisper → Groq Whisper, both free-tier keys via env
  (`POLLINATIONS_API_KEY`, `GROQ_API_KEY`). No anonymous STT endpoint
  verified live 2026-12-12, so without a free key it says so plainly.
- Reply to an image: `.describe [question]`. Pollinations vision →
  AI Horde caption (anonymous, verified live 2026-12-12).

## Session health dashboard
`GET /dashboard/sessions` — authenticated (panel auth), polls
`/dashboard/sessions/data` every 10s. Shows every multi-session number
with state/reconnects; numbers masked (`***678`), no pairing codes or
credentials ever rendered. Single-session mode shows the one session.
