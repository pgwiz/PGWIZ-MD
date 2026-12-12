// Local list; the previous third-party text API is unreliable/key-gated.
const ITEMS = [
  'Mohabbat mein nahi hai farq jeene aur marne ka,\nUsi ko dekh kar jeete hain jis kaafir pe dam nikle. — Mirza Ghalib',
  'Hazaaron khwahishen aisi ke har khwahish pe dam nikle,\nBahut nikle mere armaan lekin phir bhi kam nikle. — Mirza Ghalib',
  'Dil-e-nadaan tujhe hua kya hai,\nAakhir is dard ki dawa kya hai. — Mirza Ghalib',
  'Sitaaron se aage jahaan aur bhi hain,\nAbhi ishq ke imtihaan aur bhi hain. — Allama Iqbal',
  'Khudi ko kar buland itna ke har taqdeer se pehle,\nKhuda bande se khud poochhe, bata teri raza kya hai. — Allama Iqbal',
  'Woh jo hum mein tum mein qaraar tha, tumhein yaad ho ke na yaad ho,\nWahi yaani waada nibah ka, tumhein yaad ho ke na yaad ho. — Momin Khan Momin',
  'Patta patta boota boota haal hamaara jaane hai,\nJaane na jaane gul hi na jaane, baagh to saara jaane hai. — Mir Taqi Mir',
  'Aah ko chaahiye ik umr asar hote tak,\nKaun jeeta hai teri zulf ke sar hote tak. — Mirza Ghalib'
];

module.exports = {
  command: 'shayari',
  aliases: ['poetry', 'shayar'],
  category: 'quotes',
  description: 'Get a random shayari',
  usage: '.shayari',

  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;
    const item = ITEMS[Math.floor(Math.random() * ITEMS.length)];
    await sock.sendMessage(chatId, { text: '' + item }, { quoted: message });
  }
};
