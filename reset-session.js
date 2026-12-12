'use strict';
/**
 * Reset the WhatsApp session in ALL stores: session/ directory, SQLite auth
 * tables, and the scoped Mongo auth mirror. The old version deleted only
 * session/, so SQLite/Mongo reloaded the same (possibly logged-out) creds.
 * Stop the bot before running this.
 */
require('dotenv').config();
const { clearAllAuthStores } = require('./lib/sqliteAuthState');

(async () => {
    console.log('🗑️  Resetting session (all stores: session/, SQLite, scoped Mongo mirror)...');
    await clearAllAuthStores('reset-session-script');
    console.log('✅ Session cleared. Restart the bot to pair fresh (QR or PAIRING_NUMBER).');
    console.log('ℹ️  If SESSION_ID is set it must be a NEW session — the old one will not be reused after logout.');
    process.exit(0);
})().catch((err) => {
    console.error('❌ Error resetting session:', err.message);
    process.exit(1);
});
