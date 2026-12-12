'use strict';
/**
 * Static harness for the Wave 2B command fixes. No dependencies, no
 * network, no WhatsApp session: asserts permission gates are present,
 * exercises the LID identity helpers, runs the local-only command handlers
 * against a mock socket, and checks no literal API keys remain in plugins.
 *
 * Run: node scripts/check-command-fixes.js
 */
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

let passed = 0;
function check(name, fn) {
  fn();
  passed++;
  console.log(`ok - ${name}`);
}
async function checkAsync(name, fn) {
  await fn();
  passed++;
  console.log(`ok - ${name}`);
}

function mockSock() {
  const sent = [];
  return {
    sent,
    user: { id: '254700000000:1@s.whatsapp.net', lid: '111222333444555@lid' },
    async sendMessage(chatId, content, opts) {
      sent.push({ chatId, content, opts });
      return {};
    },
    async groupMetadata() {
      return {
        participants: [
          { id: '999888777666555@lid', lid: '999888777666555@lid', phoneNumber: '254711111111@s.whatsapp.net', admin: 'admin' },
          { id: '254722222222@s.whatsapp.net', lid: '123123123123123@lid', phoneNumber: '254722222222@s.whatsapp.net' },
        ],
      };
    },
  };
}
const msg = (overrides = {}) => ({
  key: { remoteJid: '120363000000000000@g.us', participant: '999888777666555@lid', fromMe: false },
  message: { extendedTextMessage: { text: '.cmd', contextInfo: {} } },
  ...overrides,
});

async function main() {
  // ---- Permission gates (static) ----
  check('.addplugin is ownerOnly gated', () => {
    const src = read('plugins/installplugin.js');
    assert(/ownerOnly:\s*true/.test(src), 'ownerOnly flag missing');
    assert(src.includes('senderIsOwnerOrSudo'), 'in-handler re-check missing');
    assert(src.includes('SAFE_FILENAME'), 'filename sanitisation missing');
    assert(src.includes('vm.Script'), 'syntax pre-check missing');
  });
  check('.listcmd/.listrent are ownerOnly gated', () => {
    assert(/ownerOnly:\s*true/.test(read('plugins/listcmd.js')));
    assert(/ownerOnly:\s*true/.test(read('plugins/listrent.js')));
  });
  check('.ban has an owner/admin gate', () => {
    const src = read('plugins/ban.js');
    assert(src.includes('needsAdminContext: true'));
    assert(src.includes('context.isSenderAdmin'));
    assert(src.includes('senderIsOwnerOrSudo'));
  });
  check('.warn uses isSenderAdmin (not context.isAdmin)', () => {
    const src = read('plugins/warn.js');
    assert(src.includes('isSenderAdmin'));
    assert(src.includes('needsAdminContext: true'));
    assert(!/const \{[^}]*\bisAdmin\b[^}]*\} = context/.test(src), 'still destructures context.isAdmin');
  });
  check('.unban requests admin context', () => {
    assert(read('plugins/unban.js').includes('needsAdminContext: true'));
  });
  check('messageHandler computes admin context + LID-aware strict owner', () => {
    for (const file of ['lib/messageHandler.js', 'lib/messageHandler_raw.js']) {
      const src = read(file);
      assert(src.includes('needsAdminContext'), file);
      assert(src.includes('isOwnerOnlyLidAware'), file);
      assert(src.includes('senderAltIds(message)'), file);
    }
    assert.strictEqual(read('lib/messageHandler.js'), read('lib/messageHandler_raw.js'),
      'messageHandler and _raw copy diverged');
  });

  // ---- Identity helpers ----
  const identity = require('../lib/identity');
  check('normalizeJid strips device, keeps domain', () => {
    assert.strictEqual(identity.normalizeJid('254711111111:3@s.whatsapp.net'), '254711111111@s.whatsapp.net');
    assert.strictEqual(identity.normalizeJid('999888777666555@lid'), '999888777666555@lid');
    assert.strictEqual(identity.normalizeJid('254711111111'), '254711111111@s.whatsapp.net');
  });
  check('sameUser links phone<->LID only via participant record', () => {
    const participants = [
      { id: '999888777666555@lid', lid: '999888777666555@lid', phoneNumber: '254711111111@s.whatsapp.net' },
    ];
    assert(identity.sameUser('999888777666555@lid', '254711111111@s.whatsapp.net', participants));
    assert(!identity.sameUser('999888777666555@lid', '254711111111@s.whatsapp.net', []));
    // Numeric equality across domains proves nothing.
    assert(!identity.sameUser('254711111111@lid', '254711111111@s.whatsapp.net', []));
    assert.strictEqual(
      identity.canonicalId('999888777666555@lid', participants),
      '254711111111@s.whatsapp.net'
    );
    assert.strictEqual(
      identity.resolveParticipantJid('254711111111', participants),
      '999888777666555@lid'
    );
  });
  check('isOwnerJid matches owner via LID participant record + alt ids', () => {
    const participants = [
      { id: '999888777666555@lid', lid: '999888777666555@lid', phoneNumber: '254711111111@s.whatsapp.net' },
    ];
    assert(identity.isOwnerJid('999888777666555@lid', ['254711111111'], { participants }));
    assert(identity.isOwnerJid('999888777666555@lid', ['254711111111'], { altIds: ['254711111111@s.whatsapp.net'] }));
    assert(!identity.isOwnerJid('123123123123123@lid', ['254711111111'], { participants }));
  });

  // ---- Local command handlers (mock socket, no network) ----
  await checkAsync('.reverse reverses locally', async () => {
    const plugin = require('../plugins/reverse');
    const sock = mockSock();
    await plugin.handler(sock, msg(), ['Hello'], { chatId: 'x@g.us' });
    assert(sock.sent[0].content.text.includes('olleH'));
  });
  await checkAsync('.convert converts temperature + length locally', async () => {
    const plugin = require('../plugins/conversion');
    const sock = mockSock();
    await plugin.handler(sock, msg(), ['c', 'f', '100'], { chatId: 'x@g.us' });
    assert(sock.sent[0].content.text.includes('212'), sock.sent[0].content.text);
    const sock2 = mockSock();
    await plugin.handler(sock2, msg(), ['km', 'm', '2'], { chatId: 'x@g.us' });
    assert(sock2.sent[0].content.text.includes('2000'));
    const sock3 = mockSock();
    await plugin.handler(sock3, msg(), ['kg', 'km', '2'], { chatId: 'x@g.us' });
    assert(sock3.sent[0].content.text.includes('Cannot convert'));
  });
  await checkAsync('.string analyses locally', async () => {
    const plugin = require('../plugins/string');
    const sock = mockSock();
    await plugin.handler(sock, msg(), ['Hello', 'World'], { chatId: 'x@g.us' });
    assert(sock.sent[0].content.text.includes('Words: 2'));
    assert(sock.sent[0].content.text.includes('Letters: 10'));
  });
  await checkAsync('.wyr / .quote / .roseday answer locally', async () => {
    for (const name of ['wyr', 'quote', 'roseday', 'flirt', 'dare', 'truth', 'goodnight', 'shayari']) {
      const plugin = require(`../plugins/${name}`);
      const sock = mockSock();
      await plugin.handler(sock, msg(), [], { chatId: 'x@g.us' });
      assert(sock.sent[0].content.text.length > 5, name);
    }
  });
  await checkAsync('fail-fast commands reply immediately without network', async () => {
    for (const name of ['alamy', 'getty', 'scloud', 'seo', 'sora', 'ttstalk']) {
      const plugin = require(`../plugins/${name}`);
      const sock = mockSock();
      await plugin.handler(sock, msg(), ['something'], { chatId: 'x@g.us' });
      assert(sock.sent[0].content.text.includes('unavailable'), `${name}: ${sock.sent[0].content.text}`);
    }
  });
  await checkAsync('.addplugin refuses non-owner even if gate bypassed', async () => {
    const plugin = require('../plugins/installplugin');
    assert.strictEqual(plugin.ownerOnly, true);
    const sock = mockSock();
    await plugin.handler(sock, msg(), ['https://gist.github.com/x/abcdef0123456789'], {
      chatId: 'x@g.us',
      senderIsOwnerOrSudo: false,
    });
    assert(sock.sent[0].content.text.includes('only available for the owner'));
  });
  await checkAsync('.meme without SHIZOAPI_KEY explains the env var', async () => {
    delete process.env.SHIZOAPI_KEY;
    const plugin = require('../plugins/meme');
    const sock = mockSock();
    await plugin.handler(sock, msg(), [], { chatId: 'x@g.us' });
    assert(sock.sent[0].content.text.includes('SHIZOAPI_KEY'));
  });

  // ---- No literal API keys / dead hosts in plugin code ----
  check('no literal apikey= values in plugins/lib/config/settings', () => {
    const dirs = ['plugins', 'lib'];
    const files = [];
    for (const dir of dirs) {
      for (const f of fs.readdirSync(path.join(root, dir))) {
        if (f.endsWith('.js')) files.push(path.join(dir, f));
      }
    }
    files.push('config.js', 'settings.js');
    const offenders = files.filter((f) => /apikey=[^&\s'"`${}]{4,}/i.test(read(f)));
    assert.deepStrictEqual(offenders, [], `literal apikey in: ${offenders.join(', ')}`);
  });
  check('no dead-backend hosts called from plugins', () => {
    const dead = [
      'discardapi.dpdns.org/api', 'discardapi.onrender.com/api',
      'api.princetechn.com', 'api.dreaded.site', 'api.giftedtech.my.id',
      'vapis.my.id', 'api.vreden.my.id', 'api.ryzendesu.vip',
      'zellapi.autos', 'okatsu-rolezapiiz', 'raw.githubusercontent.com/pgwiz/GLOBAL-XMD',
      'uguu.se/upload', 'flonime.my.id/upload', 'shizoapi.onrender.com/api/pies',
    ];
    const offenders = [];
    for (const f of fs.readdirSync(path.join(root, 'plugins'))) {
      if (!f.endsWith('.js')) continue;
      const src = read(path.join('plugins', f));
      for (const host of dead) {
        if (src.includes(host)) offenders.push(`${f}: ${host}`);
      }
    }
    assert.deepStrictEqual(offenders, [], offenders.join('\n'));
  });

  console.log(`\nAll ${passed} checks passed.`);
}

main().catch((err) => {
  console.error('FAILED:', err.message);
  process.exit(1);
});
