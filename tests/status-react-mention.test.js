const assert = require('assert');
const { reactToStatus, getStatusMentionInfo } = require('../lib/customBaileys');

(async () => {
  // reactToStatus: author-only statusJidList, no self
  let relayArgs = null;
  const sock = {
    user: { id: '254700000001:64@s.whatsapp.net' },
    decodeJid: j => j.replace(/:\d+@/, '@'),
    getUSyncDevices: async () => [{ jid: '123@lid' }],
    assertSessions: async () => {},
    relayMessage: async (jid, msg, opts) => { relayArgs = { jid, msg, opts }; return 'ok'; }
  };
  await reactToStatus(sock, { id: 'ABC', participant: '123:5@lid', participantPn: '254711111111@s.whatsapp.net' }, '🔥');
  assert.strictEqual(relayArgs.jid, 'status@broadcast');
  assert.deepStrictEqual(relayArgs.opts.statusJidList, ['123@lid', '254711111111@s.whatsapp.net']);
  assert.ok(!relayArgs.opts.statusJidList.some(j => j.includes('254700000001')), 'self must not be in statusJidList');
  assert.strictEqual(relayArgs.msg.reactionMessage.key.participant, '123:5@lid');
  assert.strictEqual(relayArgs.msg.reactionMessage.text, '🔥');

  // status mention detection
  const grp = { message: { groupStatusMentionMessage: { message: { protocolMessage: { type: 25, key: { id: 'S1' } } } } } };
  assert.deepStrictEqual(getStatusMentionInfo(grp).isGroupMention, true);
  assert.strictEqual(getStatusMentionInfo(grp).statusId, 'S1');
  assert.strictEqual(getStatusMentionInfo({ message: { conversation: 'hi' } }), null);
  assert.strictEqual(getStatusMentionInfo({ message: { groupStatusMentionMessage: { message: { protocolMessage: { type: 0 } } } } }), null);
  console.log('status-react-mention: 3/3 pass');
})().catch(e => { console.error(e); process.exit(1); });
