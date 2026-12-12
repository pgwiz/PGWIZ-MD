'use strict';
/**
 * Recovery for "All encryptions failed" (createParticipantNodes).
 *
 * Seen live 2026-12-12 after re-pairing: the bot restored creds-only
 * from the session scanner, so its Signal store had no (or stale)
 * sessions for existing chats and the first send (ping) failed to
 * encrypt for every participant device. The fix is a one-shot reset:
 * delete the Signal session for the target JID, force assertSessions
 * (fresh pre-key bundle fetch), then retry the send exactly once.
 * A second failure propagates — never loop.
 */

const ENCRYPTION_ERROR_RE = /all encryptions failed|createparticipantnodes|no sessions|session.*not found|invalid.*session|bad mac/i;

function isEncryptionError(err) {
    return !!err && ENCRYPTION_ERROR_RE.test(String(err.message || err));
}

/**
 * Run sendFn; on an encryption failure, reset the Signal session for
 * jid and retry once. sock needs signalRepository.deleteSession and/or
 * assertSessions (both optional — missing pieces are skipped).
 */
async function sendWithEncryptionRecovery(sock, jid, sendFn, log = () => {}) {
    try {
        return await sendFn();
    } catch (err) {
        if (!isEncryptionError(err) || !jid || jid === 'status@broadcast') throw err;
        log('warning', `[ENCRYPTION-RECOVERY] ${err.message} — resetting Signal session and retrying once`);
        try {
            if (sock && sock.signalRepository && typeof sock.signalRepository.deleteSession === 'function') {
                await sock.signalRepository.deleteSession([jid]);
            }
        } catch (e) {
            log('warning', `[ENCRYPTION-RECOVERY] deleteSession failed: ${e.message}`);
        }
        try {
            if (sock && typeof sock.assertSessions === 'function') {
                await sock.assertSessions([jid], true);
            }
        } catch (e) {
            log('warning', `[ENCRYPTION-RECOVERY] assertSessions failed: ${e.message}`);
        }
        return await sendFn();
    }
}

module.exports = { isEncryptionError, sendWithEncryptionRecovery, ENCRYPTION_ERROR_RE };
