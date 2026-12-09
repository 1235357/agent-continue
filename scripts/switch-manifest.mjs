#!/usr/bin/env node
// One package, three browsers. Chromium (Chrome / Edge) loads manifest.json as
// shipped. Firefox 121+ ignores `background.service_worker` and requires
// `background.scripts`, so it needs its own manifest. This script swaps the two
// manifests in place without duplicating the whole extension.
//
//   node scripts/switch-manifest.mjs firefox   # Chrome/Edge -> Firefox
//   node scripts/switch-manifest.mjs chromium  # Firefox -> Chrome/Edge
//   node scripts/switch-manifest.mjs status
//
// The same ZIP is the single unified load-unpacked installer for every browser;
// only Firefox needs this one-time, reversible switch.

import { readFile, writeFile, access } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const active = join(root, 'manifest.json');
const chromium = join(root, 'manifest.chromium.json');
const firefox = join(root, 'manifest.firefox.json');

const exists = async path => {
  try { await access(path); return true; } catch { return false; }
};

async function readManifest(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}

function flavorOf(manifest) {
  return Array.isArray(manifest?.background?.scripts) ? 'firefox' : 'chromium';
}

const mode = (process.argv[2] || 'status').toLowerCase();
const current = flavorOf(await readManifest(active));

if (mode === 'status') {
  console.log(`active=${current}`);
  process.exit(0);
}

if (mode === current) {
  console.log(`already ${mode}; nothing to do`);
  process.exit(0);
}

if (mode === 'firefox') {
  if (!await exists(firefox)) {
    console.error('missing manifest.firefox.json in this package');
    process.exit(1);
  }
  await writeFile(chromium, JSON.stringify(await readManifest(active), null, 2) + '\n');
  await writeFile(active, await readFile(firefox));
  console.log('switched to Firefox (background.scripts). Load via about:debugging -> This Firefox -> Load Temporary Add-on');
} else if (mode === 'chromium') {
  if (!await exists(chromium)) {
    console.error('missing manifest.chromium.json; the shipped manifest.json is already the Chromium build');
    process.exit(1);
  }
  await writeFile(active, await readFile(chromium));
  console.log('switched to Chromium (background.service_worker). Load via chrome://extensions or edge://extensions -> Load unpacked');
} else {
  console.error('usage: node scripts/switch-manifest.mjs <firefox|chromium|status>');
  process.exit(1);
}
