'use strict';
/**
 * Per-connect WA Web version resolution.
 *
 * The announced version [2,3000,<rev>] expires; WhatsApp then closes the
 * socket instantly with 428/405 on every connect. The fetch helpers NEVER
 * throw: on failure they return { version: <stale bundled default>,
 * isLatest: false, error }. A try/catch around them silently reverts to the
 * broken version — so isLatest MUST be checked (the old code did check it,
 * but then fell back to a hardcoded floor that also goes stale).
 *
 * Resolution order per connect:
 *   1. WA_VERSION env override ("2,3000,1058..." or "2.3000.1058...")
 *   2. fetchLatestBaileysVersion() if isLatest (maintainer-recommended)
 *   3. fetchLatestWaWebVersion() if isLatest (live web.whatsapp.com rev)
 *   4. last-known-good cached from a previous successful fetch
 *   5. bundled default from the pinned Baileys (whatever the helper returned)
 * With forceLive (instant-428 detector fired), live WA Web version wins over
 * the Baileys-recommended one, because the recommended one is being rejected.
 */

function parseVersion(value) {
    if (Array.isArray(value) && value.length >= 3) {
        const nums = value.slice(0, 3).map(Number);
        return nums.every(Number.isFinite) ? nums : null;
    }
    if (typeof value === 'string' && value.trim()) {
        const nums = value.trim().split(/[.,]/).map(Number);
        return nums.length >= 3 && nums.slice(0, 3).every(Number.isFinite) ? nums.slice(0, 3) : null;
    }
    return null;
}

function compareVersions(a, b) {
    for (let i = 0; i < 3; i++) {
        if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1;
    }
    return 0;
}

class WaVersionResolver {
    /**
     * @param {object} deps injectable for tests
     * @param {function} deps.fetchLatestBaileysVersion
     * @param {function} deps.fetchLatestWaWebVersion
     * @param {string} [deps.envOverride]
     * @param {function} [deps.log]
     */
    constructor(deps = {}) {
        this.fetchBaileys = deps.fetchLatestBaileysVersion;
        this.fetchWaWeb = deps.fetchLatestWaWebVersion;
        this.envOverride = deps.envOverride ?? process.env.WA_VERSION;
        this.log = deps.log || (() => {});
        this.lastKnownGood = null; // last version fetched with isLatest=true
    }

    async _tryFetch(fn, arg) {
        if (typeof fn !== 'function') return null;
        try {
            const res = arg === undefined ? await fn() : await fn(arg);
            const version = parseVersion(res && res.version);
            if (!version) return null;
            return { version, isLatest: res.isLatest === true, error: res.error || null };
        } catch (err) {
            return { version: null, isLatest: false, error: err };
        }
    }

    /**
     * @param {object} [opts] { forceLive: boolean }
     * @returns {Promise<{version:number[], source:string, isLatest:boolean, stale:boolean}>}
     */
    async resolve(opts = {}) {
        const envVersion = parseVersion(this.envOverride);
        if (envVersion) {
            return { version: envVersion, source: 'env-override', isLatest: false, stale: false };
        }

        const [baileysRes, waRes] = await Promise.all([
            this._tryFetch(this.fetchBaileys),
            this._tryFetch(this.fetchWaWeb, {})
        ]);

        const candidates = opts.forceLive
            ? [['wa-web-live', waRes], ['baileys-recommended', baileysRes]]
            : [['baileys-recommended', baileysRes], ['wa-web-live', waRes]];

        for (const [source, res] of candidates) {
            if (res && res.version && res.isLatest) {
                // Never go backwards from a version we already know is live.
                if (!this.lastKnownGood || compareVersions(res.version, this.lastKnownGood) >= 0 || opts.forceLive) {
                    this.lastKnownGood = res.version;
                }
                const chosen = compareVersions(res.version, this.lastKnownGood) >= 0 ? res.version : this.lastKnownGood;
                this.log(`[WA-VERSION] ${chosen.join('.')} via ${source} (isLatest=true${opts.forceLive ? ', forceLive' : ''})`);
                return { version: chosen, source, isLatest: true, stale: false };
            }
        }

        // Both helpers failed / returned stale bundled defaults. Detect and say so.
        if (this.lastKnownGood) {
            this.log(`[WA-VERSION] fetch helpers returned stale/non-latest; using last-known-good ${this.lastKnownGood.join('.')}`);
            return { version: this.lastKnownGood, source: 'last-known-good', isLatest: false, stale: true };
        }
        const bundled = (baileysRes && baileysRes.version) || (waRes && waRes.version);
        if (bundled) {
            this.log(`[WA-VERSION] WARNING: only stale bundled version ${bundled.join('.')} available (isLatest=false). Connect may be rejected with 428/405.`);
            return { version: bundled, source: 'bundled-stale', isLatest: false, stale: true };
        }
        throw new Error('Could not resolve any WA Web version (fetch helpers returned nothing usable)');
    }
}

module.exports = { WaVersionResolver, parseVersion, compareVersions };
