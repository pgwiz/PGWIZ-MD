'use strict';
/**
 * Single choke point for loading upstream Baileys.
 *
 * Baileys 7.x is ESM-only. This codebase is CommonJS (227 plugins), so we rely
 * on Node's require(esm) support (unflagged since Node 22.12 / 20.17 for
 * graphs without top-level await; Baileys 7.2.1 has none in its entry graph —
 * verified). That is the least invasive interop: no plugin rewrites, no
 * async bootstrap restructure. engines is pinned to >=22.12.0 accordingly.
 *
 * Every file that needs Baileys requires THIS module instead of the package
 * directly, so if require(esm) ever breaks upstream, only this file changes
 * (swap to a preloaded dynamic-import cache).
 *
 * Pin policy: exact version in package.json (no ^, no git deps, no forks).
 * Upgrade deliberately: read the changelog, bump the pin, run npm test.
 */
let cached = null;

function loadBaileys() {
    if (cached) return cached;
    try {
        cached = require('@whiskeysockets/baileys');
    } catch (err) {
        const hint = err && (err.code === 'ERR_REQUIRE_ESM' || err.code === 'ERR_REQUIRE_ASYNC_MODULE')
            ? `Baileys 7.x is ESM-only and needs Node >=22.12 (require(esm)); you are on ${process.version}. Upgrade Node (Dockerfile/render.yaml/koyeb use node:22).`
            : `Failed to load @whiskeysockets/baileys: ${err && err.message}. Run "npm ci --legacy-peer-deps" first.`;
        const wrapped = new Error(hint);
        wrapped.cause = err;
        throw wrapped;
    }
    return cached;
}

function baileysVersion() {
    try {
        return require('@whiskeysockets/baileys/package.json').version;
    } catch {
        return 'unknown';
    }
}

// Spread into a plain object: the ESM namespace object is not extensible,
// so helpers cannot be attached to it directly.
module.exports = { ...loadBaileys(), loadBaileys, baileysVersion };
