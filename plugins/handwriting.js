// Local handwriting-style render with sharp/SVG (discardapi backend is down).
function escapeXml(text) {
  return text.replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));
}

function wrapText(text, maxChars) {
  const words = text.split(/\s+/);
  const lines = [];
  let line = '';
  for (const word of words) {
    if ((line + ' ' + word).trim().length > maxChars && line) {
      lines.push(line);
      line = word;
    } else {
      line = (line + ' ' + word).trim();
    }
  }
  if (line) lines.push(line);
  return lines.slice(0, 12);
}

module.exports = {
  command: 'handwrite',
  aliases: ['hw', 'writehand'],
  category: 'tools',
  description: 'Convert text to handwritten-style image',
  usage: '.handwrite <text>',

  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;
    const textInput = args?.join(' ')?.trim();

    if (!textInput) {
      return await sock.sendMessage(chatId, { text: '*Provide some text to handwrite.*\nExample: .handwrite Hello World' }, { quoted: message });
    }

    try {
      const sharp = require('sharp');
      const lines = wrapText(textInput.slice(0, 500), 28);
      const width = 900;
      const lineHeight = 64;
      const height = Math.max(220, lines.length * lineHeight + 100);
      const ruled = lines.map((_, i) =>
        `<line x1="40" y1="${92 + i * lineHeight}" x2="${width - 40}" y2="${92 + i * lineHeight}" stroke="#b9c9e8" stroke-width="2"/>`
      ).join('');
      const textEls = lines.map((line, i) =>
        `<text x="60" y="${82 + i * lineHeight}" font-family="'Comic Sans MS','Segoe Script',cursive" font-size="42" fill="#1a2a6b" transform="rotate(-1 60 ${82 + i * lineHeight})">${escapeXml(line)}</text>`
      ).join('');
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">` +
        `<rect width="100%" height="100%" fill="#fdfdf5"/>${ruled}${textEls}</svg>`;
      const image = await sharp(Buffer.from(svg)).png().toBuffer();

      await sock.sendMessage(chatId, {
        image,
        caption: `✍️ Handwritten Text:\n${textInput}`
      }, { quoted: message });
    } catch (error) {
      console.error('Handwrite plugin error:', error);
      await sock.sendMessage(chatId, { text: '❌ Failed to generate handwritten image.' }, { quoted: message });
    }
  }
};
