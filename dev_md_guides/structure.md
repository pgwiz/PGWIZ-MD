# Structure

```
index_raw.js / index.js        entry (edit _raw, run node build.js)
lib/
  baileys/                     custom Baileys library (see its README.md)
    loader.js                  upstream require(esm) choke point
    taxonomy.js                stream-error classification + backoff
    connection.js              reconnect state machine
    version.js                 WA version resolution (isLatest-checked)
    identity.js                PN<->LID alias table + sameUser()
    atomic.js                  atomic writes + scoped Mongo helpers
    health.js                  WA state behind /health
    enhance.js                 socket customisations (ex-customBaileys)
    index.js                   library barrel export
  customBaileys.js             deprecated re-export shim -> baileys/enhance
  multi/                       multi-session manager (docs/MULTI-SESSION.md)
    config.js                  session config validation + env parsing
    authStore.js               per-session isolated atomic auth store
    registry.js                durable session registry (config only)
    session.js                 one number: own connection mgr/queue/limits
    manager.js                 registry CRUD, restore, shutdown, admin cmds
    limits.js                  token bucket + bounded queue
    http.js                    /api/sessions + /health/sessions routes
    socketFactory.js           real Baileys socket per session (lazy load)
    index.js                   barrel + createDefaultManager wiring
  sqliteAuthState.js           SQLite auth + scoped Mongo mirror
  session.js                   SESSION_ID bootstrap (creds only)
  messageHandler(_raw).js      dispatch + gates
  commandHandler.js            plugin registry / hot-reload
  lightweight_store.js         message/contact/settings store
  server.js                    HTTP panel + /health + /healthz
  isOwner.js / isAdmin.js      identity gates (LID-aware)
plugins/*.js                   227 commands, one per file
tests/*.test.js                node:test unit + stream-error simulations
dev_md_guides/                 branch/changelog/features/memory/structure
Dockerfile / koyeb.yaml / render.yaml / .dockerignore
data/                          seed JSON + runtime DB/alias table (gitignored)
session/                       WhatsApp auth, single mode (SECRET, gitignored)
sessions/<id>/                 per-session auth, multi mode (SECRET, gitignored)
docs/MULTI-SESSION.md          multi-session ops/deployment guidance
```
