'use strict';
/**
 * Shim — the loader fixes now live in lib/customBaileys.js
 * (section: loader), the single home for every non-upstream Baileys fix.
 * This file only re-exports that section so existing requires keep working.
 * Do not add fixes here; add them to lib/customBaileys.js.
 */
module.exports = require('../customBaileys').loader;
