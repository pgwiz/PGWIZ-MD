'use strict';
/**
 * Plugin marketplace over the litrop-plugins catalogue
 * (github.com/pgwiz/litrop-plugins, plugins-optional/).
 *
 * Installing a plugin is code execution, so: owner-gating lives in the
 * command, downloads are size-capped, syntax-checked, filename-allowlisted,
 * checksum-verified against the catalogue's git blob SHA (and recorded as
 * SHA-256 in the manifest), and written atomically. Uninstall only removes
 * files this marketplace installed (manifest-tracked), never core plugins.
 * Catalogue source is env-overridable: MARKETPLACE_REPO (owner/name),
 * MARKETPLACE_BRANCH, MARKETPLACE_PATH.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

const MAX_PLUGIN_BYTES = 512 * 1024;
const SAFE_FILENAME = /^[A-Za-z0-9][A-Za-z0-9._-]*\.js$/;
const CACHE_MS = 10 * 60 * 1000;

let _fetch = (...a) => fetch(...a);
function _setFetch(fn) { _fetch = fn || ((...a) => fetch(...a)); }

function catalogueConfig(env = process.env) {
  return {
    repo: env.MARKETPLACE_REPO || 'pgwiz/litrop-plugins',
    branch: env.MARKETPLACE_BRANCH || 'main',
    dir: (env.MARKETPLACE_PATH || 'plugins-optional').replace(/^\/+|\/+$/g, '')
  };
}

let cache = { at: 0, items: null };

/** Fallback catalogue via jsDelivr (no GitHub rate limit). Its file
 * hash is base64 SHA-256, verified on install the same way. */
async function fetchCatalogueJsdelivr(repo, branch, dir) {
  const res = await _fetch(
    `https://data.jsdelivr.com/v1/packages/gh/${repo}@${encodeURIComponent(branch)}`,
    { headers: { 'User-Agent': 'PGWIZ-MD' } });
  if (!res.ok) throw new Error(`Catalogue fetch failed (HTTP ${res.status})`);
  const data = await res.json();
  let files = data.files || [];
  for (const part of dir.split('/')) {
    const node = files.find(f => f.type === 'directory' && f.name === part);
    if (!node) throw new Error(`Catalogue path ${dir} not found`);
    files = node.files || [];
  }
  const items = files
    .filter(f => f.type === 'file' && SAFE_FILENAME.test(f.name) && !f.name.includes('..'))
    .map(f => ({
      name: f.name.replace(/\.js$/, ''),
      file: f.name,
      size: f.size,
      blobSha: null,
      expectedSha256: f.hash ? Buffer.from(f.hash, 'base64').toString('hex') : null,
      downloadUrl: `https://cdn.jsdelivr.net/gh/${repo}@${branch}/${dir}/${f.name}`
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  cache = { at: Date.now(), items };
  return items;
}

async function fetchCatalogue({ force = false } = {}) {
  if (!force && cache.items && Date.now() - cache.at < CACHE_MS) return cache.items;
  const { repo, branch, dir } = catalogueConfig();
  const url = `https://api.github.com/repos/${repo}/contents/${dir}?ref=${encodeURIComponent(branch)}`;
  const headers = { 'User-Agent': 'PGWIZ-MD', Accept: 'application/vnd.github+json' };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const res = await _fetch(url, { headers });
  if (!res.ok) return fetchCatalogueJsdelivr(repo, branch, dir);
  const data = await res.json();
  if (!Array.isArray(data)) throw new Error('Catalogue response was not a file list');
  const items = data
    .filter(f => f.type === 'file' && SAFE_FILENAME.test(f.name) && !f.name.includes('..'))
    .map(f => ({
      name: f.name.replace(/\.js$/, ''),
      file: f.name,
      size: f.size,
      blobSha: f.sha,
      downloadUrl: f.download_url
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  cache = { at: Date.now(), items };
  return items;
}

/** Git blob SHA-1: sha1("blob <len>\\0" + content). */
function gitBlobSha(buffer) {
  return crypto.createHash('sha1')
    .update(`blob ${buffer.length}\0`).update(buffer).digest('hex');
}
function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function manifestPath(pluginsDir) {
  return path.join(path.dirname(pluginsDir), 'data', 'marketplace.json');
}
function readManifest(pluginsDir) {
  try {
    const m = JSON.parse(fs.readFileSync(manifestPath(pluginsDir), 'utf8'));
    return (m && typeof m === 'object' && m.installed) ? m : { installed: {} };
  } catch { return { installed: {} }; }
}
function writeManifest(pluginsDir, manifest) {
  const p = manifestPath(pluginsDir);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(manifest, null, 2));
  fs.renameSync(tmp, p);
}

function findItem(items, query) {
  const q = String(query || '').toLowerCase().replace(/\.js$/, '');
  return items.find(i => i.name.toLowerCase() === q) || null;
}

async function installPlugin(name, { pluginsDir, force = false } = {}) {
  const items = await fetchCatalogue({ force });
  const item = findItem(items, name);
  if (!item) throw new Error(`Plugin "${name}" not in catalogue. Try .market list`);
  if (item.size > MAX_PLUGIN_BYTES) throw new Error(`${item.file} is too large (${item.size} bytes)`);
  const res = await _fetch(item.downloadUrl, { headers: { 'User-Agent': 'PGWIZ-MD' } });
  if (!res.ok) throw new Error(`Download failed (HTTP ${res.status})`);
  const buffer = Buffer.from(await res.arrayBuffer());
  if (buffer.length > MAX_PLUGIN_BYTES) throw new Error(`${item.file} is too large`);
  // Checksum verification against the catalogue entry.
  const blob = gitBlobSha(buffer);
  if (item.blobSha && blob !== item.blobSha) {
    throw new Error(`Checksum mismatch for ${item.file} — refusing to install`);
  }
  if (item.expectedSha256 && sha256(buffer) !== item.expectedSha256) {
    throw new Error(`Checksum mismatch for ${item.file} — refusing to install`);
  }
  try { new vm.Script(buffer.toString('utf8'), { filename: item.file }); }
  catch (e) { throw new Error(`Syntax error in ${item.file}: ${e.message}`); }

  const dest = path.resolve(pluginsDir, item.file);
  if (path.dirname(dest) !== path.resolve(pluginsDir)) throw new Error('Unsafe destination');
  const existed = fs.existsSync(dest);
  const tmp = path.join(pluginsDir, `.market-${process.pid}-${Date.now()}-${item.file}.tmp`);
  await fs.promises.writeFile(tmp, buffer);
  await fs.promises.rename(tmp, dest);

  const manifest = readManifest(pluginsDir);
  manifest.installed[item.file] = {
    blobSha: blob, sha256: sha256(buffer),
    source: `${catalogueConfig().repo}/${catalogueConfig().dir}`,
    installedAt: new Date().toISOString()
  };
  writeManifest(pluginsDir, manifest);
  return { file: item.file, updated: existed, sha256: manifest.installed[item.file].sha256 };
}

async function checkUpdates({ pluginsDir } = {}) {
  const items = await fetchCatalogue({ force: true });
  const manifest = readManifest(pluginsDir);
  const updates = [];
  for (const [file, rec] of Object.entries(manifest.installed)) {
    const item = items.find(i => i.file === file);
    if (item && ((item.blobSha && item.blobSha !== rec.blobSha) ||
        (item.expectedSha256 && item.expectedSha256 !== rec.sha256))) updates.push(item.name);
  }
  return updates;
}

function uninstallPlugin(name, { pluginsDir } = {}) {
  const file = `${String(name || '').replace(/\.js$/, '')}.js`;
  if (!SAFE_FILENAME.test(file) || file.includes('..')) throw new Error('Unsafe plugin name');
  const manifest = readManifest(pluginsDir);
  if (!manifest.installed[file]) {
    throw new Error(`${file} was not installed via the marketplace — refusing to remove a core plugin`);
  }
  const dest = path.resolve(pluginsDir, file);
  if (path.dirname(dest) !== path.resolve(pluginsDir)) throw new Error('Unsafe destination');
  if (fs.existsSync(dest)) fs.unlinkSync(dest);
  delete manifest.installed[file];
  writeManifest(pluginsDir, manifest);
  return { file, removed: true };
}

module.exports = {
  fetchCatalogue, installPlugin, checkUpdates, uninstallPlugin,
  readManifest, findItem, gitBlobSha, sha256, catalogueConfig, _setFetch
};
