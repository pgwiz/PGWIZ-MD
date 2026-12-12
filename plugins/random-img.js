const settings = require('../settings');
const { fetchCategoryImage } = require('../lib/categoryImage');

const DIVIDER = '━━━━━━━━━━━━━';

// Category -> LoremFlickr keyword. The previous GLOBAL-XMD category JSONs
// are gone (404); LoremFlickr serves keyword-matched Creative Commons
// photos with no API key (verified alive Dec 2026).
const categoryKeywords = {
    chinese: 'china',
    hijab: 'hijab',
    malaysia: 'malaysia',
    japanese: 'japan',
    korean: 'korea',
    malay: 'malaysia',
    random: 'nature',
    random2: 'city',
    thai: 'thailand',
    vietnamese: 'vietnam',
    indo: 'indonesia',
    boneka: 'doll',
    blackpink3: 'kpop',
    bike: 'motorcycle',
    antiwork: 'office',
    aesthetic: 'aesthetic',
    justina: 'portrait',
    doggo: 'dog',
    cosplay2: 'cosplay',
    cat: 'cat',
    car: 'car',
    profile2: 'portrait',
    ppcouple2: 'couple',
    notnot: 'abstract',
    kpop: 'kpop',
    kayes: 'portrait',
    ulzzanggirl: 'portrait',
    ulzzangboy: 'portrait',
    ryujin: 'kpop',
    rose: 'rose',
    pubg: 'gaming',
    wallml: 'wallpaper',
    wallhp: 'wallpaper',
};

module.exports = {
    command: 'images',
    aliases: ['wallpics', 'pics'],
    category: 'menu',
    description: 'Send 3 random images for a given category',
    usage: '.images <category>',
    async handler(sock, message, args, context = {}) {
        const chatId = context.chatId || message.key.remoteJid;
        const category = (args[0] || '').toLowerCase();
        const botName = (settings.botName || 'PGWIZ-MD').toUpperCase();

        if (!category || !categoryKeywords[category]) {
            const categoriesList = Object.keys(categoryKeywords)
                .map((c) => `• \`${c}\``)
                .join('\n');

            const menuText = `*✩ ${botName} IMAGES ✩*\n${DIVIDER}\n🖼️ *Available Categories:*\n${categoriesList}\n${DIVIDER}\n💡 *Usage:* \`.images <category>\`\n${DIVIDER}`;
            return await sock.sendMessage(chatId, { text: menuText }, { quoted: message });
        }
        try {
            let sent = 0;
            for (let i = 0; i < 3; i++) {
                try {
                    const image = await fetchCategoryImage(categoryKeywords[category]);
                    await sock.sendMessage(chatId, {
                        image,
                        caption: `📷 Random ${category} image`
                    }, { quoted: message });
                    sent++;
                } catch (imgErr) {
                    console.error('Images fetch error:', imgErr.message);
                }
            }
            if (sent === 0) throw new Error('No images could be fetched');
        } catch (err) {
            console.error('Images command error:', err);
            await sock.sendMessage(chatId, {
                text: '❌ An error occurred while processing your request. Please try again later.'
            }, { quoted: message });
        }
    }
};
