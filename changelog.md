# Changelog

All notable changes to the PGWIZ-MD multi-device WhatsApp bot project are documented in this file.

## [5.3.1] - 2026-11-27

### Added & Enhanced
- **Remote MongoDB Log Telemetry & Lifecycle Forensics (`lib/mongoLogger.js`)**:
  - Automatically streams all structured logs (`printLog`, `console.*`, `unhandledRejection`, Baileys Pino `info`/`error` events, and per-cycle WebSocket/connection timing telemetry) to MongoDB collection `bot_logs` whenever `MONGO_URL` is configured on the server (`MONGO_LOGS=false` to disable).
  - Implemented non-blocking batched flushing (`3s` interval / 25-entry threshold, capped ring buffer, 3-day MongoDB TTL auto-expiry via `MONGO_LOG_TTL_SECONDS`, and credential/ANSI redaction).
  - Added forensic WebSocket close-code (`ws_raw_close`) and connection phase latency telemetry (`cycle_version_fetch`, `cycle_auth_loaded`, `ws_raw_open`, `wa_open`, `wa_close`) in `index_raw.js` / `index.js`.
  - Added authenticated `GET /api/logs` endpoint in `lib/server.js` for querying remote or recent ring-buffer logs.
  - Guarded `mongoose.connect` and added shutdown log flush in `lib/lightweight_store.js`.

## [5.3.0] - 2026-10-17

### Changed & Streamlined
- **Streamlined Menu Interface**:
  - Removed noisy redundant metadata (`🤖 Bot`, `👑 Owner`, `💎 Version`) from the overview, category, and command help menu headers.
  - Omitted `🔥 Top:` commands list by default from the overview header; now configurable via `SHOW_TOP_COMMANDS` or `MENU_SHOW_TOP` environment variables / settings.
  - Removed `reply .menu + command:` prompt from category view headers.
  - Cleaned up overview categories title to `┃📂 Categories(${count})` removing legacy reply instructions.
  - Moved full detailed bot, owner, version, prefix, and platform telemetry into `.owner` and `.alive` / `.info` / `.botinfo` (`plugins/owner.js`, `plugins/alive.js`).
  - Added `.botinfo` alias to `plugins/alive.js` ensuring complete command discovery parity with `.alive` and `.info`.
  - Ensured `plugins/smartmenu.js` delegation and parity across both `mega-main` and `mega-light`.
  - Standardized bottom footer text to `${botName}` across all menu views and message options.

## [5.2.1] - 2026-10-08

### Changed & Streamlined
- **Standardized Clean Card Aesthetic Across All System Menus**:
  - Eliminated ambiguous and noisy ASCII art borders and inconsistent box characters.
  - Standardized on clean `*✩ {BOTNAME} {TITLE} ✩*` header format and uniform 13-character dividers (`━━━━━━━━━━━━━`) optimized for mobile screens.
  - Implemented real-time colored status indicators (🟢, 🟡, 🔴) for system health and network latency.
  - Updated `.status` / `.system` / `.alive` / `.botstatus` (`plugins/alive.js`) with structured telemetry (Uptime, Plugins, RAM, CPU, Time, Version) and dynamic filesystem plugin count fallback.
  - Enhanced `.ping` / `.speed` / `.speedtest` (`plugins/ping.js`) with dynamic latency color indicators and clean web ping diagnostics.
  - Refactored primary menu and command info lookups (`plugins/list.js`, `plugins/smartmenu.js`, `plugins/menu.js`) into clean, consistent sections.
  - Fixed Native Flow action buttons in `.owner` (`plugins/owner.js`) and `.repo` (`plugins/repo.js`), preventing `channelInfo` object spread from clobbering custom multi-button arrays, eliminating duplicate card headers, and sanitizing phone URLs.
  - Added fallback clickable repository link in `.repo` text body for non-button client environments.
  - Modernized secondary management and telemetry cards across `.version`, `.settings`, `.jid`, `.notes`, `.sudo`, `.mode`, `.perf`, `.getcode`, `.gitinfo`, `.anticall`, `.pmblocker`, `.groupinfo`, `.staff`, `.npmstalk`, `.textmaker`, `.welcome`, `.tiktok`, and `lib/welcome.js`.
  - Added defensive prefix defaults to `lib/commandHandler.js` to guard against missing argument errors.

## [4.8.0] - 2026-10-07

### Added & Enhanced
- **Global & Socket Convenience Helpers (`sock.reply`, `sock.react`, `sock.sendImage`, etc.)**:
  - Implemented top-level helpers `getBuffer(url, options)` and `parseQuoted(message)` attached to `global` and exported via `lib/customBaileys.js`.
  - Added socket convenience methods directly in `patchBaileysSocket`:
    * `sock.reply(chatId, text, quoted, options)`
    * `sock.react(targetMessageOrKey, emoji)`
    * `sock.sendImage(chatId, bufferOrUrl, caption, quoted, options)`
    * `sock.sendVideo(chatId, bufferOrUrl, caption, quoted, options)`
    * `sock.sendAudio(chatId, bufferOrUrl, ptt, quoted, options)`
    * `sock.sendSticker(chatId, buffer, quoted, options)`
    * `sock.getBuffer(url, options)`
    * `sock.downloadMedia(messageOrQuoted)`
    * `sock.parseQuoted(message)`
    * `sock.isOwner(jid)`
  - Decorated incoming `message` and command `context` in `lib/messageHandler.js` / `lib/messageHandler_raw.js` with `message.reply`, `message.react`, `context.reply`, `context.react`, `context.getBuffer`, `context.downloadMedia`, `context.parseQuoted` to eliminate boilerplate across plugins.

### Fixed & Refined
- **Removed Channel Forwarding Banners & Replaced with Clean Interactive URL Buttons**:
  - Completely purged `forwardedNewsletterMessageInfo`, `isForwarded: true`, and `forwardingScore` across all plugins, `lib/messageConfig.js`, and message interceptors.
  - Text replies now cleanly present an interactive Native Flow "📢 Open Channel" URL button linking to `settings.channelLink`, keeping direct media (stickers, voice notes, audio) clean and unencumbered.
- **Resilient Multi-Engine TikTok Downloader (`plugins/tiktok.js`)**:
  - Implemented canonical URL redirect resolution (`vm.tiktok.com`, `vt.tiktok.com`, `/t/`).
  - Added multi-engine fallback: TikWM GET -> SSSTik Scraper (`tikcdn.io`) -> TikWM POST.
  - Direct URL streaming delivery (`{ video: { url } }`) with zero container memory overhead and automatic fallback to buffer download.

## [4.7.1] - 2026-10-07

### Fixed & Refined
- **Native Flow Button Header Clean Display (Eliminated AI Tag)**:
  - Removed `<bot biz_bot="1"/>` stanza node from `getButtonAdditionalNodes()` in `lib/customBaileys.js`.
- **Clean ButtonV2 Engine (Pure Content & Buttons)**:
  - Updated `ButtonV2` and `sock.sendButtonV2` in `lib/customBaileys.js` to deliver clean message content and interactive buttons without injecting dummy location cards (`headerType: 6` with `degreesLatitude: 0`).
  - Added optional location card support (via `.testbtn 6 loc` or `options.location = true`) while defaulting to pure text content and buttons.

## [4.7.0] - 2026-10-06

### Added & Enhanced
- **Keith MD Rich Message Engine & Primitives**:
  - Ported complete rich AI-response engine into `lib/richMessages.js` supporting structured tables (`sendTable`, `sendTableV2`), bulleted lists (`sendList`), syntax-highlighted code blocks (`sendCodeBlock`, `sendCodeBlockV2`), link cards (`sendLink`, `sendLinkV2`), LaTeX formulas (`sendLatex`, `sendLatexImage`), and combined multi-type rich messages (`sendRichMessage`).
  - Added `messageContextInfo.botMetadata.verificationMetadata.proofs` and real submessage serialization, solving the WhatsApp client issue where rich messages previously arrived blank.
  - Implemented `ButtonV2` classic button builder (`buttonsMessage` with location header type 6) for universal compatibility across older WhatsApp clients.
  - Added `sock.btn` builder helpers (`btn.reply`, `btn.url`, `btn.copy`, `btn.call`, `btn.list`).
- **Interactive UI Test Suite (`.testbtn` / `.testbuttons` / `.testrich`)**:
  - Expanded `plugins/testbutton.js` to 14 interactive test cases covering Native Flow Buttons (Cases 1–5), Classic ButtonV2 (Case 6), Custom Dynamic Buttons (Case 7), and Keith MD Rich Messages (Cases 8–14).

### Fixed
- **Native Flow Buttons Dropping / Ignored Client-Side**:
  - Removed forced `viewOnceMessage` wrapping in `index_raw.js`'s `patchMessageBeforeSending` and `buildNativeFlowMessage`, aligning with Keith Baileys standards so modern WhatsApp clients properly render interactive native flow buttons.
- **Connection Keepalive Ping Storms & 408 Timeouts**:
  - Replaced aggressive ping flooding with a deadman watchdog (45s silence threshold), ending stream error 500 disconnects.
  - Absorbed passive IQ and query 408 timeouts in `sock.query` and `customBaileys.js`.

## [4.6.1] - 2026-09-19

### Changed
- **TikTok Downloader Lowest Quality Optimization (`.tiktok` / `.tt`)**:
  - Configured TikTok media extractor to prioritize standard / lowest quality stream (`d.play` SD resolution) over high-bitrate HD streams (`d.hdplay`).
  - Removed explicit `&hd=1` parameter from TikWM API requests to reduce file size from ~50–90MB to ~2–6MB, ensuring fast downloads and preventing memory/timeout issues.
  - Configured SaveTik and MusicalDown fallback engines to prioritize standard definition MP4 streams over HD alternatives.
  - Updated downloader captions and descriptors to indicate optimized lowest/standard data saver quality.

## [4.6.0] - 2026-09-18

### Fixed
- **Always-Online Text Response Drop (`type === 'append'`)**:
  - Resolved issue where enabling Always-Online (`.alwaysonline on` or `ALWAYS_ONLINE=true`) prevented the bot from responding to text messages.
  - When Always-Online or companion sync is active, WhatsApp delivers real-time synchronized messages under `chatUpdate.type === 'append'`. Updated `lib/messageHandler.js` and `lib/messageHandler_raw.js` to accept both `'notify'` and `'append'` updates.
  - Fixed `messageAge` latency check calculation when timestamps are undefined or delayed during companion sync.
  - Refactored `plugins/alwaysonline.js` and `plugins/presence.js` to send account-wide available presence stanzas without chat-specific JIDs.

### Added & Enhanced
- **Session Scanner Phone Pairing Parity**:
  - Implemented MEGA phone pairing route parity on session scanner (`web-qr-pair`): `GET /pair?number=...` now seamlessly returns `{ code: "XXXX-XXXX", sessionId }`.
  - Added session persistence to `sessions/<id>/creds.json`, Supabase sync, and frontend polling completion flag so the web UI transitions cleanly to "Session Ready!".
  - Added direct base64 `PGWIZ~...` and `MEGA~...` prefixed session decoding in `lib/session.js`.
  - Updated `plugins/pair.js` with primary PGWIZ cloud session scanner endpoint and automatic fallback.

## [4.5.0] - 2026-09-17

### Fixed
- **AutoStatus Ghost DM & "Waiting for this message" Elimination**:
  - Completely removed 1:1 message dispatching (`sock.sendMessage(rawParticipant, ...)`) from `plugins/autostatus.js` across all reaction strategies.
  - Enforced strict broadcast-only transmission to `'status@broadcast'` with sanitized `statusJidList`.
  - Permanently prevented status reactions from creating ghost direct message threads or Signal protocol decryption errors ("Waiting for this message. This may take a while") on contacts' devices.

### Added
- **Web Panel 5-Minute Key Throttle & `.getcode` Command**:
  - Increased automatic temporary access key dispatch rate-limit to 5 minutes (`300,000 ms`), preventing message spam when accessing the web panel without a static password.
  - Added owner-only `.getcode` command (aliases: `.code`, `.panelcode`, `.webcode`, `.logincode`, `.accesskey`) to retrieve or rotate the active access key on demand, displaying remaining validity and direct login link.

## [4.4.0] - 2026-09-17

### Added & Enhanced
- **Group AI Persona Customization & Reply-to-All (`.aimode`, `repal`, `repan`)**:
  - Group chats can now be configured with any of the 10 AI persona modes and 5 depth levels (previously locked to `gen-co` level 3).
  - Added Reply-to-All toggle: `repal` (replies to all messages without requiring @mention or quote) and `repan` (restores mention/reply requirement).
  - Combined commands supported: e.g., `.aimode tech 4 repal`, `.aimode repal`, `.aimode repan`, as well as direct command aliases `.repal` and `.repan`.
  - Fixed command execution bug where `.repal` / `.repan` showed the help menu due to `context.invokedCmd` lookup mismatch.
  - Added private DM guidance when `.repal` / `.repan` is invoked without a group target.
  - Enforced strict authorization: only group admins or bot owner/sudo can alter group AI configurations.
- **Socket Stability & Long-Running Connection Hardening**:
  - Fixed socket death on 401: bot now cleanly restarts and re-downloads credentials from `SESSION_ID` instead of dying permanently as a zombie process.
  - Fixed `sendNode` blanket readiness drop: non-presence stanzas (queries, receipts, messages) now pass through safely to Baileys internal queue.
  - Unified always-online pulse into a single 90s unref'd loop, eliminating conflicting intervals, ReferenceErrors (`getPresenceConfig`), and duplicate telemetry stanzas.
  - Removed redundant `available` presence updates from `plugins/autotyping.js` that caused WhatsApp server rate limits on incoming message bursts.
  - Terminated lingering WebSockets on disconnect to prevent status 440 (Session Conflict).
  - Preserved all 7 cryptographic session file types (`pre-key-*`, `session-*`, `sender-key-*`, `sender-key-memory-*`, `app-state-sync-key-*`, `app-state-sync-version-*`, `creds.json`).
  - Added RAM threshold restart (450MB) with graceful store flush to prevent hosting provider OS kernel OOM `SIGKILL`.
- **AutoStatus Enhancements & Upstream Parity**:
  - Standardized Strategy 1 `statusJidList` to include `[statusKey.remoteJid, rawParticipant]` matching Baileys companion specifications.
  - Enhanced status view pipeline to prioritize native `sock.readMessages([key])` with exponential backoff on `rate-overlimit`.
  - Added incoming `messages.reaction` event listener in main socket loop to handle status reactions.

## [4.3.0] - 2026-09-17

### Added
- **Conversational AI Mode (`.aimode`, `.chatbot`)**:
  - High-performance conversational AI service with 10 persona modes and 5 depth levels.
  - Supports 10 persona modes: `gen-co`, `gen-co-em`, `prof-tech`, `socratic`, `eli5`, `concise`, `code-mentor`, `creative`, `zen`, and `medieval`.
  - Admin & Bot Owner JID targeting (`.aimode <cmd> [jid]`): configure or inspect AI mode for any private DM or group chat via phone number or JID with strict permission validation.
  - All-in-one long string multi-parameter configuration with flexible argument ordering (e.g. `.aimode default 1 <jid>`, `.aimode on tech 3 <jid>`, `.aimode eli5 2 <jid>`).
  - Supports 5 depth levels: from Level 1 (Ultra-Brief) to Level 5 (Masterclass).
  - Multi-turn bounded conversation memory with automatic pruning.
  - **Private Direct Messages**:
    - Automatic response to incoming text without requiring direct mention or reply.
    - Incoming media (photos, videos, stickers, voice notes, documents) triggers a humorous roast/playful response with custom witty system prompts.
    - Persona mode and depth levels fully configurable via aliases (`.aimode eli5`, `.aimode code`, `.aimode tech`, `.aimode level 1`, etc.).
  - **Group Chats**:
    - Strictly restricted to Conversational Mode (`gen-co`).
    - Responds ONLY when the bot is explicitly mentioned (`mentionedJid`) or replied to (`quotedMessage`).
    - Configurable only by group admins or bot owner/sudo.
  - **Safeguards**:
    - Self-messages (`fromMe: true`) strictly ignored to prevent reply loops.
    - Command-prefixed messages (`usedPrefix`) bypassed.
    - 35s timeout and graceful connection failure handling with polite user feedback.

## [4.2.0] - 2026-09-16

### Added
- **Controller Web Panel (`/panel`)**: Glassmorphic multi-device control interface gated by environment variables (`ENABLE_WEB_PANEL=true` or authenticated via master `DEBUG_KEY`/`PANEL_PASSWORD`). Supports bot mode switching (`public`, `private`, `groups`, `inbox`), live AutoStatus toggle and strategy selection (strategies 1–12), direct WhatsApp message dispatching, hot plugin reloading (`reload_plugins`), and live log streaming.
- **Multi-Model AI Chat Suite (`.ai`)**: Comprehensive multi-turn conversation memory with support for `.ai`, `.gpt`, `.gemini`, `.deepseek`, `.claude`, `.copilot`. Uses high-speed free Pollinations AI provider with automatic fallbacks and conversation turn reset (`.ai reset`).
- **High-Speed Direct APK Downloader (`.apk`, `.app`, `.getapk`)**: Official Aptoide REST API integration for searching and downloading Android APK packages directly to WhatsApp up to 80MB.
- **URL Shortener (`.shorten`, `.short`, `.tinyurl`, `.isgd`)**: Multi-provider URL shortening engine using TinyURL, is.gd, and CleanURI.
- **Voice Text-to-Speech Engine (`.tts`, `.say`, `.speak`)**: Direct Google Translate TTS audio streamer delivering voice notes (`ptt: true`) with multi-language support.
- **AI Image Generation (`.imagine`, `.draw`, `.flux`)**: High-resolution image generation powered by Flux / Pollinations AI with automatic prompt enhancement.
- **URL Inspector & Expander (`.unshorten`, `.expand`, `.trace`)**: Real-time link redirect tracer.
- **QR Code Reader (`.readqr`, `.qrread`)**: Scans QR codes from image attachments using free QRServer API.

### Changed & Optimized
- **Lowest-Quality Ultra-Fast Audio Streaming**: Updated `.play` and `.song` to default to `saver` quality (64k Data Saver) from `https://ytsp-api.pgwiz.cloud/`, saving 70%+ bandwidth and delivering instantaneous streaming playback.
- **Video Downloader (`.video`)**: Defaults to 360p stream for minimal data usage and rapid uploads, with optional `hd`/`720p` parameter.
- **Consolidated Redundant Plugins & Dualities**:
  - Removed duplicate `a-ytmp4.js` in favor of unified `video.js`.
  - Consolidated `gitclone2.js` into enhanced `gitclone.js` with GitHub zipball streaming.
  - Renamed `a-clean.js` to `wipe.js` to eliminate alias collision with `clear.js`.
  - Consolidated `joke2.js` into `joke.js` with dual dad/general joke fallback and aliases `['jokes', 'funny', 'joke2', 'jokes2', 'funny2', 'dadjoke']`.
  - Consolidated `quote2.js` into `quote.js` with multi-provider fallback and aliases `['quotes', 'quotetext', 'quote2', 'quotes2', 'randomquote', 'inspirational']`.
  - Replaced legacy `sticker-alt.js` and `sticker2.js` with unified high-fidelity `sticker.js` supporting EXIF metadata, transparent 512x512 padding, and dynamic compression fallback.
  - Consolidated `tiny.js` into `shorten.js` with TinyURL, is.gd, and CleanURI triple fallback.
  - Consolidated `url.js` into `tourl.js` with Catbox primary and Telegraph/Uguu fallbacks.
  - Consolidated `igsc.js` into `igs.js` with support for cropped sticker generation via `.igsc` or `--crop`.
  - Consolidated `removeplugin.js` into `delplugin.js` with core system plugin protection and commandHandler reload.
  - Consolidated `developer.js` into `owner.js` with rich platform, bot version, and GitHub info.
  - Consolidated `updateforce.js` into `update.js` supporting `--force` / `.updateforce` and removed colliding `reload`/`hotreload` aliases.
  - Resolved alias collisions across `stealth.js`, `tag.js`, `smartmenu.js`, `audiofx.js`, `itunes.js`, `chatbot.js`, `genshin.js`, `delete.js`, `pull.js`, and `sharpen.js`.
- **MediaFire Downloader (`.mediafire`)**: Fixed missing top-level `axios` variable and added 80MB upload safeguard.
- **Facebook Downloader (`.fb`)**: Integrated multi-engine fallbacks (Gifted, GuruAPI, GTech) with ascending quality sorting for fast SD delivery.
- **Instagram Downloader (`.instagram`)**: Added GuruAPI fallback and improved error handling for Reels and posts.
- **Command Context Architecture**: Updated `messageHandler.js` and `messageHandler_raw.js` to compute `invokedCmd` and pass `command`, `invokedCmd`, and `usedPrefix` inside `context`.
- **Autostatus Human Delay & Anti-Ban Protection**:
  - Introduced natural human delay (total 3.5s – 8.0s) in `plugins/autostatus.js` split between viewing (2.0s – 4.5s) and reacting (1.5s – 3.5s).
  - Configurable via environment variables (`AUTO_STATUS_VIEW_DELAY_MIN/MAX` and `AUTO_STATUS_REACT_DELAY_MIN/MAX`).
  - Added revocation guards before view and reaction steps so deleted statuses are cleanly aborted and never reacted to.
- **Channel Forwarding Header Removal & Native Flow Open Channel Button**:
  - Stripped `forwardedNewsletterMessageInfo`, `isForwarded: true`, and `forwardingScore` across all plugins and message configs, eliminating the "Forwarded from channel" banner at the top of messages.
  - Implemented universal Native Flow "📢 Open Channel" URL button for text and command responses via centralized `lib/messageConfig.js` and `lib/customBaileys.js`.
  - Media guard: preserves clean transmission for audio, voice notes (PTT), reactions, and stickers without corrupting media attachments.
- **TikTok Downloader Multi-Engine Pipeline & Direct Streaming**:
  - Upgraded `plugins/tiktok.js` with multi-engine resilience (TikWM API + SSSTik Scraper + TikWM POST) supporting canonical redirect resolution (`vm.tiktok.com`, `vt.tiktok.com`, `/t/`).
  - Implemented direct URL stream delivery (`{ video: { url } }`), eliminating high-RAM container buffer spikes, with automatic buffer fallback if direct stream delivery is rejected by WhatsApp servers.
