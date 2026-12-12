# Optimization audit (2026-12-12)

Measured with a mock socket on the dev VM (memory store backend; no live
session). Baseline = main + multi-session branch before this change.

## Before / after

| Measure | Before | After |
|---|---|---|
| `loadCommands()` (228 plugins) | ~45.4 s | ~0.1–0.2 s |
| RSS after plugin load | ~168 MB | ~65 MB |
| `require(lib/messageHandler)` | ~4.0 s | ~0.28 s |
| RSS after handler + 1,700 mock messages | ~195 MB (heap ~100 MB) | ~97 MB (heap ~18 MB) |
| Group non-command message | ~1.64 ms/msg | ~1.0–1.2 ms/msg |
| DM non-command message | ~1.25 ms/msg | ~0.4–0.6 ms/msg |
| Unknown command | ~2.62 ms/msg | ~0.2–0.8 ms/msg |
| `.ping` | ~2.04 ms/msg | ~0.4–0.5 ms/msg |

Per-message store calls are unchanged in count (3–6 cached `getSetting`,
1 `getBotMode`, 1 count increment) but the count increment no longer
blocks the command path, and file-mode reads are mtime-cached.

## What was wasteful

1. **Eager plugin loading.** All 228 plugins were `require`d at boot,
   pulling scrapers/cheerio/ffmpeg wrappers. Slowest: a-setbio ~6.0 s,
   facebook ~2.7 s, wattpad ~2.2 s, igs ~2.1 s, npmstalk ~2.0 s.
   Now metadata-only at boot (command/aliases/category/flags parsed from
   the `module.exports` block, incl. `ownerOnly: 'true'` string flags);
   the real module loads on first invocation. `LAZY_PLUGINS=false`
   restores eager loading. `commandHandler.getLoadedCommand(name)` loads
   on demand for extra exports (song selection).
2. **Baileys pulled in by leaf modules.** `lib/print.js` required
   `baileys/loader` for an unused enum (~2.1 s, ~50 MB — and print is
   imported by the store). `plugins/antidelete.js` and
   `plugins/mention.js` required it at top for a media-download function;
   now lazy inside the download path.
3. **Per-message file reads.** `isSudo` re-read+parsed
   `data/userGroupData.json` twice per message; `isBanned` re-read
   `data/banned.json` per message; sticker commands re-read per sticker.
   All mtime-cached now (writes invalidate via mtime / save hook).
4. **Store rewrite every 10 s.** `writeToFile` stringified the whole
   store on every `storeWriteInterval` tick even when unchanged. Now
   dirty-flagged; unchanged ticks are no-ops.
5. **Unbounded caches.** Settings cache, contacts, chats, per-chat
   message buffer (chat count), cooldowns, group-metadata cache and the
   antidelete message store all grew forever. All capped now
   (`MAX_MESSAGE_CHATS` 1000, `MAX_CONTACTS`/`MAX_CHATS` 10000,
   settings cache 1000, group metadata 200, antidelete 1000, cooldown
   sweep >5000). Dedupe set evicts FIFO instead of clear-all.
6. **Media buffering.** Antidelete used `Buffer.concat` in a loop
   (O(n²) copying, whole file in RAM); now streams to disk.
7. **SQLite page cache** was 64 MB (`cache_size=-64000`); now 8 MB
   (`SQLITE_CACHE_KB` to tune).

## 512 MB guidance

Idle single session after this change: ~65 MB RSS after plugin load,
~97 MB after handler + traffic in the bench (before any Baileys socket;
the socket itself adds its own footprint once connected). That leaves
comfortable headroom on 512 MB and materially more room for
multi-session (each extra number no longer pays plugin-load cost —
plugins load once per process, on first use, shared across sessions).
