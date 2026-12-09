#!/usr/bin/env node
/**
 * Switch the unpacked extension `manifest.json` between Chromium (Chrome / Edge MV3)
 * and Firefox MV3 profiles inside the unified developer bundle.
 *
 * Usage:
 *   node scripts/switch-manifest.mjs firefox
 *   node scripts/switch-manifest.mjs chromium
 *   node scripts/switch-manifest.mjs status
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const activeManifestPath = path.join(rootDir, 'manifest.json');
const targets = {
  chromium: path.join(rootDir, 'manifest.chromium.json'),
  firefox: path.join(rootDir, 'manifest.firefox.json'),
};

export function detectManifestProfile(manifest) {
  const bg = manifest && typeof manifest === 'object' ? manifest.background || {} : {};
  if (Array.isArray(bg.scripts) && bg.scripts.length > 0 && !bg.service_worker) {
    return 'firefox';
  }
  if (typeof bg.service_worker === 'string' && bg.service_worker.length > 0 && !bg.scripts) {
    return 'chromium';
  }
  return 'mixed';
}

export function switchManifest(baseDir, target) {
  const normalized = String(target || '').trim().toLowerCase();
  if (!['chromium', 'firefox'].includes(normalized)) {
    throw new Error(`Unsupported target "${target}". Use "chromium", "firefox", or "status".`);
  }
  const sourcePath = path.join(baseDir, `manifest.${normalized}.json`);
  const destPath = path.join(baseDir, 'manifest.json');
  if (!fs.existsSync(sourcePath)) {
    throw new Error(`Missing profile manifest: ${sourcePath}`);
  }
  const raw = fs.readFileSync(sourcePath, 'utf8');
  const parsed = JSON.parse(raw);
  if (parsed?.manifest_version !== 3) {
    throw new Error(`Invalid MV3 manifest in ${sourcePath}`);
  }
  const profile = detectManifestProfile(parsed);
  if (profile !== normalized) {
    throw new Error(`Profile mismatch in ${sourcePath}: detected "${profile}", expected "${normalized}".`);
  }
  fs.writeFileSync(destPath, `${JSON.stringify(parsed, null, 2)}\n`, 'utf8');
  return { target: normalized, profile, version: parsed.version, destPath };
}

function main() {
  const arg = (process.argv[2] || 'status').trim().toLowerCase();
  if (arg === 'status' || arg === '--status') {
    if (!fs.existsSync(activeManifestPath)) {
      console.error(`Missing active manifest.json at ${activeManifestPath}`);
      process.exit(1);
    }
    const current = JSON.parse(fs.readFileSync(activeManifestPath, 'utf8'));
    const profile = detectManifestProfile(current);
    console.log(JSON.stringify({
      activeProfile: profile,
      version: current.version || null,
      hasChromiumManifest: fs.existsSync(targets.chromium),
      hasFirefoxManifest: fs.existsSync(targets.firefox),
      background: current.background || null,
    }, null, 2));
    return;
  }

  try {
    const res = switchManifest(rootDir, arg);
    const browserHint = res.target === 'firefox'
      ? 'Firefox (about:debugging -> This Firefox -> Load Temporary Add-on -> manifest.json)'
      : 'Chrome / Edge (chrome://extensions or edge://extensions -> Load unpacked)';
    console.log(`Switched manifest.json to ${res.target} v${res.version} -> ${browserHint}`);
  } catch (err) {
    console.error(err?.message || String(err));
    process.exit(1);
  }
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  main();
}
