const store = require('../lib/lightweight_store');
const settings = require('../settings');
const seen = new Set();
async function loadConfig(){ try{ const c=await store.getSetting('global','antivv'); if(c&&typeof c.enabled==='boolean') return c; }catch{} return {enabled: settings.antivv!==false}; }
async function saveConfig(c){ try{ await store.saveSetting('global','antivv',c); }catch{} }
function extract(message){
  const m=message?.message||{};
  const inner=m.viewOnceMessageV2?.message||m.viewOnceMessage?.message||m.viewOnceMessageV2Extension?.message||m.ephemeralMessage?.message?.viewOnceMessageV2?.message||m.ephemeralMessage?.message?.viewOnceMessage?.message;
  const src=inner||m;
  for(const [key,type] of [['imageMessage','image'],['videoMessage','video'],['audioMessage','audio']]){
    const media=src[key];
    if(media&&(inner||media.viewOnce)) return {media,type};
  }
  return null;
}
async function saveViewOnce(sock,message){
  if(!sock||!message?.key?.id||message.key.fromMe) return false;
  const cfg=await loadConfig(); if(!cfg.enabled) return false;
  const found=extract(message); if(!found) return false;
  const id=message.key.id; if(seen.has(id)) return false; seen.add(id);
  if(seen.size>2000) seen.clear();
  const {downloadContentFromMessage}=require('../lib/baileys/loader');
  const stream=await downloadContentFromMessage(found.media,found.type);
  const chunks=[]; for await(const c of stream) chunks.push(c);
  const buffer=Buffer.concat(chunks);
  const self=(sock.user?.id||'').split(':')[0]+'@s.whatsapp.net';
  const sender=message.key.participant||message.key.remoteJid;
  const caption=`*Anti-ViewOnce ${found.type}*\nFrom: @${String(sender).split('@')[0]}\n${found.media.caption||''}`.trim();
  const payload=found.type==='audio'?{audio:buffer,mimetype:found.media.mimetype||'audio/ogg; codecs=opus',ptt:true}:{ [found.type]:buffer,caption,mentions:[sender] };
  await sock.sendMessage(self,payload);
  return true;
}
module.exports={command:'antivv',aliases:['antiviewonce','savevv'],category:'owner',description:'Auto-save view-once media to owner chat (on by default)',usage:'.antivv <on|off|status>',ownerOnly:true,
 async handler(sock,message,args,context={}){ const chatId=context.chatId||message.key.remoteJid; const cfg=await loadConfig(); const a=(args[0]||'status').toLowerCase();
  if(a==='on'||a==='vv'||a==='enable'){cfg.enabled=true;await saveConfig(cfg);return sock.sendMessage(chatId,{text:'✅ *Antivv ON* — view-once media auto-saves to your owner/self chat. Reply .vv to re-send.'},{quoted:message});}
  if(a==='off'||a==='disable'){cfg.enabled=false;await saveConfig(cfg);return sock.sendMessage(chatId,{text:'❌ *Antivv OFF*'},{quoted:message});}
  return sock.sendMessage(chatId,{text:`*Antivv:* ${cfg.enabled?'✅ ON (default)':'❌ OFF'}\n• \`.antivv on/off\`\n• Reply to view-once with \`.vv\``},{quoted:message}); },
 saveViewOnce,loadConfig,extract};
