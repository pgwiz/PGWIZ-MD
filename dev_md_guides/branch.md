# Branch guide

- `main` — production. Never commit directly; work lands via PR review.
- `muse/*` — agent work branches, one topic each, PR against `main`.
  - `muse/autostatus-audit` (2026-12-12): autostatus audit fixes, independent of PRs #7/#8.
  - `muse/multi-session-manager` (2026-12-12): opt-in multi-session manager
    in `lib/multi/` (per-session auth/connection/config/limits, registry,
    admin commands + HTTP API), branched off main after PR #2 merged.
    Single-session default unchanged. See docs/MULTI-SESSION.md.
  - `muse/custom-baileys-library` (2026-12-12): Baileys 7.2.1 exact pin +
    custom library layer in `lib/baileys/`, reconnect taxonomy, LID identity,
    scoped/atomic auth persistence, deployment readiness. See changelog.md.
- Core file pairs: edit `index_raw.js` / `lib/messageHandler_raw.js`, then run
  `node build.js` to regenerate `index.js` / `lib/messageHandler.js`. Both
  copies must stay identical (`cmp index.js index_raw.js`).
- Litrop (`pgwiz-md-litrop`) is a lite deployment variant with byte-identical
  core files historically. Core fixes must be dual-applied there or it drifts;
  this branch does not touch litrop.
- Live bot (Koyeb/Render) is never deployed from a work branch. Deploy is a
  deliberate decision after PR review + live pairing test.
