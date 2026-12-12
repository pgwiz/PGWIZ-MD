// Optimization audit regressions: lazy plugin loading + cache bounds.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const commandHandler = require('../lib/commandHandler');

test('metadata extraction: string-true flags, aliases, export category', () => {
  const src = `
    const modes = [{ category: 'Conversational' }];
    module.exports = {
      command: 'demo',
      aliases: ['d1', 'd2'],
      category: 'ai',
      description: 'It\\'s a demo',
      usage: '.demo x',
      ownerOnly: 'true',
      groupOnly: true,
      cooldown: 5000,
      async handler() { const category = 'inner'; }
    };`;
  const meta = commandHandler._extractMeta(src);
  assert.equal(meta.command, 'demo');
  assert.deepEqual(meta.aliases, ['d1', 'd2']);
  assert.equal(meta.category, 'ai');
  assert.equal(meta.ownerOnly, true);
  assert.equal(meta.groupOnly, true);
  assert.equal(meta.adminOnly, false);
  assert.equal(meta.cooldown, 5000);
});

test('every real plugin yields lazy metadata with a command', () => {
  const dir = path.join(__dirname, '..', 'plugins');
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.js'));
  assert.ok(files.length > 200);
  for (const f of files) {
    const meta = commandHandler._extractMeta(fs.readFileSync(path.join(dir, f), 'utf8'));
    assert.ok(meta && meta.command, `${f} has no extractable command metadata`);
  }
});

test('lazy plugin: not loaded at registration, loaded on first invoke', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pgwiz-opt-'));
  const file = path.join(dir, 'lazytest.js');
  fs.writeFileSync(file, `module.exports = { command: 'lazytest', aliases: ['lt'], category: 'test',
    extraExport: 42, async handler() { return 'ran'; } };`);
  const plugin = commandHandler._lazyPlugin(file);
  assert.equal(plugin._isLoaded(), false);
  assert.equal(await plugin.handler({}, {}), 'ran');
  assert.equal(plugin._isLoaded(), true);
  commandHandler.registerCommand(plugin);
  assert.equal(commandHandler.getLoadedCommand('lazytest').extraExport, 42);
  assert.equal(commandHandler.getCommand('.lt', ['.']).command, 'lazytest');
});

test('loadCommands registers all commands without loading them', () => {
  commandHandler.loadCommands();
  assert.ok(commandHandler.commands.size > 200, `commands=${commandHandler.commands.size}`);
  const loaded = [...commandHandler.commands.values()].filter(c => c._isLoaded && c._isLoaded());
  // Only plugins already invoked in this process may be loaded.
  assert.ok(loaded.length <= 2, `unexpected eager loads: ${loaded.map(c => c.command)}`);
  // Gating metadata survived lazy registration (string-'true' ownerOnly).
  assert.equal(commandHandler.commands.get('perf').ownerOnly, true);
  assert.equal(commandHandler.commands.get('add').adminOnly, true);
});

test('store writeToFile skips when not dirty', async () => {
  const store = require('../lib/lightweight_store');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pgwiz-store-')), 'store.json');
  store._dirty = true;
  await store.writeToFile(file);
  const first = fs.statSync(file).mtimeMs;
  await new Promise(r => setTimeout(r, 20));
  await store.writeToFile(file); // not dirty -> no rewrite
  assert.equal(fs.statSync(file).mtimeMs, first);
  store._dirty = true;
  await store.writeToFile(file);
  assert.ok(fs.statSync(file).mtimeMs >= first);
});
