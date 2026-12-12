const settings = require('../settings');
const DIVIDER = '━━━━━━━━━━━━━';

module.exports = {
  command: 'groupinfo',
  aliases: ['ginfo', 'gcinfo', 'infogroup'],
  category: 'group',
  description: 'Display detailed group information',
  usage: '.groupinfo',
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
      
      const text = `*✩ ${botName} GROUP INFO ✩*
${DIVIDER}
👥 *Group:* ${groupMetadata.subject}
🆔 *ID:* ${groupMetadata.id}
👑 *Owner:* ${owner ? '@' + (ownerParticipant ? displayId(ownerParticipant) : owner.split('@')[0]) : 'Unknown'}
👥 *Members:* ${participants.length}
${DIVIDER}
👮 *Admins:*
${listAdmin || 'None'}
${DIVIDER}
📝 *Description:*
${groupMetadata.desc?.toString() || 'No description'}
${DIVIDER}`.trim();

      await sock.sendMessage(chatId, {
        image: { url: pp },
        caption: text,
        mentions: [...groupAdmins.map(v => v.id), ...(owner ? [owner] : [])],
        ...channelInfo
      });

    } catch (error) {
      console.error('Error in groupinfo command:', error);
      await sock.sendMessage(chatId, { 
        text: `*✩ ${botName} GROUP INFO ✩*\n${DIVIDER}\n❌ Failed to get group info!\n${DIVIDER}`,
        ...channelInfo
      }, { quoted: message });
    }
  }
};
