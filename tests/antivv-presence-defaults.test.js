const test=require('node:test'); const assert=require('node:assert');
test('defaults on',()=>{ delete process.env.ALWAYS_ONLINE; const s=require('../settings'); assert.equal(s.alwaysOnline,true); assert.equal(s.antivv,true); assert.equal(s.antidelete,true); assert.equal(s.autoStatusDownload,false); assert.equal(s.autoTyping,true); });
test('antivv extract viewonce variants',()=>{ const {extract}=require('../plugins/antivv'); assert.equal(extract({message:{viewOnceMessageV2:{message:{imageMessage:{caption:'x'}}}}}).type,'image'); assert.equal(extract({message:{videoMessage:{viewOnce:true}}}).type,'video'); assert.equal(extract({message:{imageMessage:{}}}) ,null); });

test('viewonce normalize serialised keys + quoted context',()=>{
  const {normalizeMedia,quotedContext,extract}=require('../lib/viewOnceMedia');
  const key=Buffer.from('0123456789abcdef0123456789abcdef');
  const m=normalizeMedia({mediaKey:key.toString('base64'),fileSha256:{type:'Buffer',data:[1,2,3]},url:'https://x'});
  assert.deepEqual(m.mediaKey,key); assert.deepEqual(m.fileSha256,Buffer.from([1,2,3]));
  const ctx=quotedContext({message:{imageMessage:{caption:'.vv',contextInfo:{stanzaId:'ABC',participant:'1@lid',quotedMessage:{viewOnceMessageV2:{message:{imageMessage:{viewOnce:true}}}}}}}});
  assert.equal(ctx.stanzaId,'ABC'); assert.equal(extract({message:ctx.quotedMessage}).type,'image');
});
test('viewonce download retries reupload then direct, caches buffer',async()=>{
  const v=require('../lib/viewOnceMedia');
  let calls=0;
  const loader={downloadMediaMessage:async()=>{calls++; throw new Error('expired');},
    downloadContentFromMessage:async(media,type)=>{ assert.equal(type,'image'); assert.ok(Buffer.isBuffer(media.mediaKey)); return (async function*(){yield Buffer.from('img');})(); }};
  const msg={key:{remoteJid:'1@s.whatsapp.net',id:'VVTEST1'},message:{viewOnceMessageV2:{message:{imageMessage:{url:'https://x',mediaKey:Buffer.from('k'.repeat(32)).toString('base64')}}}}};
  const out=await v.downloadViewOnce({updateMediaMessage:async()=>{}},msg,{loader,retryDelayMs:1});
  assert.equal(out.buffer.toString(),'img'); assert.equal(calls,1);
  const again=await v.downloadViewOnce({},msg,{loader:{}}); assert.equal(again.buffer.toString(),'img');
});
test('autostatus dl default off until manual',async()=>{
  delete process.env.AUTO_STATUS_DOWNLOAD;
  const a=require('../plugins/autostatus'); a.invalidateConfigCache();
  const cfg=await a.readConfig(); assert.equal(cfg.download,false);
});
test('vv resolveOriginal finds original by stanzaId in store LID chat',async()=>{
  const v=require('../lib/viewOnceMedia');
  const orig={key:{remoteJid:'123@lid',id:'STANZA1'},message:{viewOnceMessageV2:{message:{imageMessage:{url:'https://x',mediaKey:Buffer.from('k'.repeat(32))}}}}};
  const store={contacts:{'2547@s.whatsapp.net':{id:'2547@s.whatsapp.net',lid:'123@lid'}},messages:{'123@lid':[orig]},
    loadMessage:async(jid,id)=> jid==='123@lid'&&id==='STANZA1'?orig:null};
  const ctx={stanzaId:'STANZA1',participant:'2547@s.whatsapp.net',quotedMessage:{imageMessage:{viewOnce:true}}};
  const msg={key:{remoteJid:'2547@s.whatsapp.net',id:'CMD1'}};
  const out=await v.resolveOriginal({},msg,ctx,'2547@s.whatsapp.net',{store});
  assert.equal(out.key.id,'STANZA1'); assert.ok(v.hasUsableMedia(out));
});
test('vv resolveOriginal scans history chats + sock.getMessage fallback',async()=>{
  const v=require('../lib/viewOnceMedia');
  const orig={key:{remoteJid:'9@g.us',id:'STANZA2'},message:{viewOnceMessage:{message:{videoMessage:{directPath:'/v',mediaKey:Buffer.from('k'.repeat(32))}}}}};
  const store={contacts:{},messages:{'9@g.us':[orig]},loadMessage:async()=>null};
  const ctx={stanzaId:'STANZA2',participant:'1@lid',quotedMessage:{videoMessage:{viewOnce:true}}};
  const out=await v.resolveOriginal({}, {key:{remoteJid:'1@lid'}}, ctx, '1@lid', {store});
  assert.equal(out.key.id,'STANZA2');
});
