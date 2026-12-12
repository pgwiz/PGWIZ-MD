'use strict';
/**
 * PGWIZ custom Baileys library — package-style layer over pinned upstream
 * @whiskeysockets/baileys (exact version in package.json, no forks/git deps).
 *
 *   loader.js     single require(esm) choke point for upstream (Node >=22.12)
 *   taxonomy.js   stream-error classification + jittered backoff (pure)
 *   connection.js reconnect state machine (terminal = stop/alert/exit)
 *   version.js    per-connect WA version resolution with isLatest checks
 *   identity.js   persisted PN<->LID alias table + sameUser()
 *   atomic.js     atomic creds writes + scoped Mongo auth-mirror helpers
 *   health.js     real WA state for /health
 *   enhance.js    socket customisations (status shield, buttons, newsletter
 *                 gap-fill, keepalive watchdog, pre-key maintenance)
 */
const loader = require('./loader');
const taxonomy = require('./taxonomy');
const { ConnectionManager } = require('./connection');
const { WaVersionResolver, parseVersion, compareVersions } = require('./version');
const identity = require('./identity');
const atomic = require('./atomic');
const health = require('./health');
const enhance = require('./enhance');

module.exports = {
    baileys: loader,
    baileysVersion: loader.baileysVersion,
    ...taxonomy,
    ConnectionManager,
    WaVersionResolver,
    parseVersion,
    compareVersions,
    ...identity,
    ...atomic,
    health,
    decorateSocket: enhance.decorateSocket,
    patchBaileysSocket: enhance.patchBaileysSocket,
    buildNativeFlowMessage: enhance.buildNativeFlowMessage,
    sendNativeFlowButtons: enhance.sendNativeFlowButtons,
    getButtonAdditionalNodes: enhance.getButtonAdditionalNodes,
    ButtonV2: enhance.ButtonV2,
    btn: enhance.btn
};
