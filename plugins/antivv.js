const store = require('../lib/lightweight_store');
const settings = require('../settings');
const seen = new Set(); const inFlight = new Set();
const { extract, cacheMessage, downloadViewOnce, selfJid } = require('../lib/viewOnceMedia');
async function loadConfig(){ try{ const c=await store.getSetting('global','antivv'); if(c&&typeof c.enabled==='boolean') return c; }catch{} return {enabled: settings.antivv!==false}; }
async function saveConfig(c){ try{ await store.saveSetting('global','antivv',c); }catch{} }
async function saveViewOnce(sock,message){
  // No fromMe skip: view-once sent from own other device/number must save too.
  // Status broadcast is autostatus territory, not antivv auto-save.
  if(!sock||!message?.key?.id||message.key.remoteJid==='status@broadcast') return false;
  const found=extract(message); if(!found) return false;
  cacheMessage(message); // cache original even if antivv off, so .vv can retrieve it
  const id=message.key.id; if(seen.has(id)||inFlight.has(id)) return false; inFlight.add(id);
  try{
  // Custom Baileys capture started at upsert (before gates/receipts);
  // awaiting it here is cache/pending-first, download only as fallback.
  let got=null;
  if(typeof sock.captureViewOnce==='function'){ const e=await sock.captureViewOnce(message); if(e?.buffer?.length) got={buffer:e.buffer,media:e.media,type:e.type}; }
  if(!got && typeof sock.getViewOnceMedia==='function'){ const e=await sock.getViewOnceMedia(id,message.key.remoteJid); if(e?.buffer?.length) got={buffer:e.buffer,media:e.media,type:e.type}; }
  const cfg=await loadConfig(); if(!cfg.enabled) return false;
  const {buffer,media,type}=got||await downloadViewOnce(sock,message);
  const self=selfJid(sock,settings); if(!self) throw new Error('no self/owner JID');
  const sender=message.key.participant||message.key.remoteJid;
  const caption=`*Anti-ViewOnce ${type}*\nFrom: @${String(sender).split('@')[0]}\n${media.caption||''}`.trim();
  const payload=type==='audio'?{audio:buffer,mimetype:media.mimetype||'audio/ogg; codecs=opus',ptt:true}:{ [type]:buffer,caption,...(String(sender).endsWith('@s.whatsapp.net')?{mentions:[sender]}:{}) };
  await sock.sendMessage(self,payload);
  seen.add(id); // only after success, so failures can retry
  if(seen.size>2000) seen.clear();
  console.log(`[ANTIVV] saved ${type} id=…${String(id).slice(-4)} bytes=${buffer.length} fromMe=${!!message.key.fromMe}`);
  return true;
  }catch(err){
    // Never swallow: masked stage log so Koyeb shows why antivv failed.
    console.error(`[ANTIVV] save failed id=…${String(id).slice(-4)} type=${found.type} reason=${String(err?.message||err).replace(/https?:\/\/\S+/g,'<url>').slice(0,160)}`);
    return false;
  } finally { inFlight.delete(id); }
}
module.exports={command:'antivv',aliases:['antiviewonce','savevv'],category:'owner',description:'Auto-save view-once media to owner chat (on by default)',usage:'.antivv <on|off|status>',ownerOnly:true,
 async handler(sock,message,args,context={}){ const chatId=context.chatId||message.key.remoteJid; const cfg=await loadConfig(); const a=(args[0]||'status').toLowerCase();
  if(a==='on'||a==='vv'||a==='enable'){cfg.enabled=true;await saveConfig(cfg);return sock.sendMessage(chatId,{text:'✅ *Antivv ON* — view-once media auto-saves to your owner/self chat. Reply .vv to re-send.'},{quoted:message});}
  if(a==='off'||a==='disable'){cfg.enabled=false;await saveConfig(cfg);return sock.sendMessage(chatId,{text:'❌ *Antivv OFF*'},{quoted:message});}
  return sock.sendMessage(chatId,{text:`*Antivv:* ${cfg.enabled?'✅ ON (default)':'❌ OFF'}\n• \`.antivv on/off\`\n• Reply to view-once with \`.vv\``},{quoted:message}); },
 saveViewOnce,loadConfig,extract};
