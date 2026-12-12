# Multi-session manager

Run several WhatsApp numbers from **one** PGWIZ-MD deployment, safely.
Opt-in: with `MULTI_SESSION` unset the bot behaves exactly as before
(single session, `SESSION_ID` / SQLite auth, terminal disconnect exits
cleanly). Nothing about the live single-session deployment changes until
you turn this on and redeploy deliberately.

## The one rule that matters

**One deployment owns its sessions. Never run the same session (number)
on two deployments at once** — e.g. Koyeb *and* Render with the same
number. WhatsApp answers the duplicate with **440 connectionReplaced**;
the manager stands that session down and alerts instead of ping-ponging,
but the other deployment will keep fighting it. Pick one home per number.

To scale beyond one deployment, **shard**: deployment A owns numbers
1–5, deployment B owns numbers 6–10, each with its own registry and auth
volume. There is no shared-session clustering, by design.

Platform settings that follow from this:

- **Instances/replicas: exactly 1** (Koyeb `min=max=1`, Render single
  instance, no autoscaling). Two replicas of the *same* deployment are
  still two owners of every session.
- Health check: `/health` (readiness, aggregate) with a grace period
  ≥ 120s; keep-alive pings to `/healthz`. `/health/sessions` gives
  per-session states without exposing numbers.
- Deploys/restarts: the old instance must fully stop before the new one
  connects (SIGTERM graceful shutdown stops all sessions and flushes
  creds). A rolling deploy that overlaps old+new will 440 every session.

## Enable it

```env
MULTI_SESSION=true
MAX_SESSIONS=5
# Optional: declare sessions in env (merged into the registry on boot).
# Config only — never put SESSION_ID/creds here.
SESSIONS_JSON=[{"id":"main","displayName":"Main","pairingNumber":"2547XXXXXXXX","prefixes":["."]},{"id":"shop","displayName":"Shop","prefixes":["!"],"ownerNumbers":["2547XXXXXXXX"],"enabledCommands":["menu","ping","shop"]}]
```

If no sessions are registered and no `SESSIONS_JSON` is set, a single
`default` session is seeded from `BOT_NAME` / prefixes / `OWNER_NUMBER` /
`PAIRING_NUMBER`. Note multi-session auth lives in `sessions/<id>/`, not
the legacy `session/` + SQLite store: a number moving from single-session
mode pairs fresh in multi mode (or copy its `creds.json` into
`sessions/<id>/` while stopped — Signal keys re-sync, expect some
"waiting for this message" churn; fresh pairing is cleaner).

## Per-session isolation

- **Auth**: `sessions/<id>/creds.json` + `sessions/<id>/keys/`, atomic
  writes (tmp+fsync+rename, `0600`). No shared creds or Signal keys.
  A 401/500 clears **only that session's directory**; 440/403 clear
  nothing. Auth files are secrets — `sessions/` is gitignored, never
  commit or print them.
- **Connection**: each session has its own connection manager on the
  custom Baileys library (pinned 7.2.1): own jittered backoff, own
  stream-error taxonomy. Terminal codes (401/403/440/…) stand that
  session down with an alert; the process and other sessions keep
  running. (Single-session mode keeps the old exit-cleanly behaviour.)
- **Config**: per-session `prefixes`, `ownerNumbers`, `enabledCommands`
  (allow-list; `null` = all), `disabledCommands`, `displayName`,
  `pairingNumber`, `enabled`.
- **Limits**: `MAX_SESSIONS` (default 5), per-session inbound queue
  (`SESSION_MAX_QUEUE`, default 100, drops counted in status), outbound
  token bucket (`SESSION_RATE_PER_MINUTE`/`SESSION_RATE_BURST`, default
  30/min burst 10), optional `MAX_RSS_MB` guard refusing new sessions
  when the process is already too big — shard instead.
- **Lifecycle**: registered sessions restore on startup (staggered by
  `SESSION_START_STAGGER_MS`); SIGTERM/SIGINT gracefully stops all
  sessions (flush creds, drain queues, close sockets, then exit).

## Manage sessions

Owner commands in WhatsApp (owner/sudo only):

```
.sessions list
.sessions add <id> [pairingNumber]
.sessions pair <id> [number]        # pairing code for that number
.sessions restart <id> | stop <id>
.sessions remove <id> [purge]       # purge also deletes its auth dir
```

HTTP API (panel key required — `PANEL_PASSWORD` etc., same as `/api/panel/*`):

```
GET    /api/sessions                  structured status for all sessions
POST   /api/sessions                  add {id, displayName, prefixes, ownerNumbers,
                                      enabledCommands, disabledCommands, pairingNumber}
DELETE /api/sessions/:id?purge=1      remove
POST   /api/sessions/:id/restart|stop
POST   /api/sessions/:id/pair         {number?} -> {pairingCode} (auth only, never logged)
GET    /health/sessions               public aggregate counts + states
```

Registry (config only, no secrets) persists at
`data/sessions-registry.json` (`SESSIONS_REGISTRY_FILE` to move it);
auth root is `sessions/` (`SESSIONS_DIR` to move it).

## Session persistence requirements

Koyeb/Render filesystems are ephemeral: without a persistent volume,
every redeploy loses `sessions/` + the registry and every number must
re-pair. For production multi-session either:

1. Attach a persistent volume and point `SESSIONS_DIR` +
   `SESSIONS_REGISTRY_FILE` at it (preferred), or
2. Accept re-pairing after redeploys (fine for testing only).

Back up the volume like a credential store — it *is* one. Losing it
means re-pairing every number; leaking it means someone else can run
your numbers. Restoring a backup onto a second deployment while the
first is live is exactly the 440 duplicate-owner case above.

## Sizing guidance

Each session is a full WhatsApp socket + plugin pipeline in one process.
Start with `MAX_SESSIONS=5` on a small instance, watch `rssMb` in
`/health/sessions` and per-session queue drops in `/api/sessions`, and
shard to another deployment rather than raising limits blindly. The
legacy high-RAM auto-restart in `index.js` still protects the process.
