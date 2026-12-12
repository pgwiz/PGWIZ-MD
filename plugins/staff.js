const settings = require('../settings');
const DIVIDER = '━━━━━━━━━━━━━';

module.exports = {
  command: 'staff',
  aliases: ['admins', 'adminlist'],
  category: 'group',
  description: 'Display list of group admins',
  usage: '.staff',
  groupOnly: true,
  
  async handler(sock, message, args, context) {
    const { chatId, channelInfo } = context;
    const botName = (settings.botName || 'PGWIZ-MD').toUpperCase();
    
    try {
      const groupMetadata = await sock.groupMetadata(chatId);
      
      let pp;
      try {
        pp = await sock.profilePictureUrl(chatId, 'image');
      } catch {
        pp = 'https://i.imgur.com/2wzGhpF.jpeg';
      }
      
      const participants = groupMetadata.participants;
      const groupAdmins = participants.filter(p => p.admin);
      // Display the phone number when the pairing record provides one;
      // mentions always use the participant id WhatsApp addressed them by.
      const displayId = (v) => (v.phoneNumber || v.id || '').split('@')[0].split(':')[0];
      const listAdmin = groupAdmins.map((v, i) => `${i + 1}. @${displayId(v)}`).join('\n');

      const ownerParticipant = groupAdmins.find(p => p.admin === 'superadmin');
      const owner = groupMetadata.owner || ownerParticipant?.id || null;

      const text = `*✩ ${botName} GROUP ADMINS ✩*
${DIVIDER}
👥 *Group:* ${groupMetadata.subject}
👑 *Owner:* ${owner ? '@' + (ownerParticipant ? displayId(ownerParticipant) : owner.split('@')[0]) : 'Unknown'}
${DIVIDER}
👮 *Admins (${groupAdmins.length}):*
${listAdmin || 'None'}
${DIVIDER}`.trim();

      await sock.sendMessage(chatId, {
        image: { url: pp },
        caption: text,
        mentions: [...groupAdmins.map(v => v.id), ...(owner ? [owner] : [])],
        ...channelInfo
      });

    } catch (error) {
      console.error('Error in staff command:', error);
      await sock.sendMessage(chatId, { 
        text: `*✩ ${botName} GROUP ADMINS ✩*\n${DIVIDER}\n❌ Failed to get admin list!\n${DIVIDER}`,
        ...channelInfo
      }, { quoted: message });
    }
  }
};
