import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PROVIDER, RUNTIME_FILES } from '../native/bootstrap/payload-layout.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = path.join(repo, 'scripts', 'audit-installed-payload.mjs');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-payload-audit-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const packageRoot = path.join(root, 'package');
  const installDir = path.join(root, 'installed');
  fs.mkdirSync(path.join(packageRoot, 'payload'), { recursive: true });
  fs.mkdirSync(path.join(installDir, 'app'), { recursive: true });
  const current = RUNTIME_FILES.map(name => [name, Buffer.from(`current:${name}`)]);
  for (const [name, bytes] of current) fs.writeFileSync(path.join(packageRoot, 'payload', name), bytes);
  const manifest = {
    format: 'agent-continue-payload',
    version: 1,
    provider: { ...PROVIDER },
    files: current.map(([name, bytes]) => ({ path: name, bytes: bytes.length, sha256: hash(bytes) })),
  };
  fs.writeFileSync(path.join(packageRoot, 'payload-manifest.json'), JSON.stringify(manifest) + '\n');
  return { root, packageRoot, installDir, current, manifest };
}

function install(f, files, { extra = [] } = {}) {
  const manifest = {
    ...f.manifest,
    files: files.map(([name, bytes]) => ({ path: name, bytes: bytes.length, sha256: hash(bytes) })),
  };
  fs.writeFileSync(path.join(f.installDir, 'payload-manifest.json'), JSON.stringify(manifest) + '\n');
  for (const [name, bytes] of files) fs.writeFileSync(path.join(f.installDir, 'app', name), bytes);
  for (const [name, bytes] of extra) fs.writeFileSync(path.join(f.installDir, 'app', name), bytes);
  return manifest;
}

function run(f) {
  return spawnSync(process.execPath, [script, '--install-dir', f.installDir, '--package-root', f.packageRoot], {
    encoding: 'utf8',
    timeout: 10000,
    windowsHide: true,
    shell: false,
  });
}

function snapshot(directory) {
  const rows = [];
  const walk = current => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const file = path.join(current, entry.name);
      if (entry.isDirectory()) walk(file);
      else rows.push([path.relative(directory, file), hash(fs.readFileSync(file))]);
    }
  };
  walk(directory);
  return rows;
}

test('installed payload audit reports a current read-only installation', t => {
  const f = fixture(t);
  install(f, f.current);
  const before = snapshot(f.installDir);
  const result = run(f);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  const value = JSON.parse(result.stdout);
  assert.equal(value.ok, true);
  assert.equal(value.status, 'current');
  assert.equal(value.currentFiles, RUNTIME_FILES.length);
  assert.equal(value.installedFiles, RUNTIME_FILES.length);
  assert.deepEqual(value.missing, []);
  assert.deepEqual(value.drifted, []);
  assert.deepEqual(value.extra, []);
  assert.deepEqual(value.manifestDrift, []);
  assert.equal(value.manifestMatches, true);
  assert.deepEqual(snapshot(f.installDir), before);
});

test('installed payload audit ignores the runtime-owned native binding artifact', t => {
  const f = fixture(t);
  install(f, f.current, { extra: [['device-native-binding.json', Buffer.from('{"format":"runtime-binding"}\n')]] });
  const before = snapshot(f.installDir);
  const result = run(f);
  assert.equal(result.status, 0, result.stderr);
  const value = JSON.parse(result.stdout);
  assert.equal(value.status, 'current');
  assert.deepEqual(value.extra, []);
  assert.deepEqual(snapshot(f.installDir), before);
});

test('installed payload audit reports provider version drift as upgrade-required', t => {
  const f = fixture(t);
  install(f, f.current);
  const manifestFile = path.join(f.installDir, 'payload-manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  manifest.provider.version = '0.2.0';
  fs.writeFileSync(manifestFile, JSON.stringify(manifest) + '\n');
  const before = snapshot(f.installDir);
  const result = run(f);
  assert.equal(result.status, 2, result.stderr);
  const value = JSON.parse(result.stdout);
  assert.equal(value.status, 'upgrade-required');
  assert.equal(value.installedProviderVersion, '0.2.0');
  assert.equal(value.manifestMatches, false);
  assert.deepEqual(value.missing, []);
  assert.deepEqual(value.drifted, []);
  assert.deepEqual(value.manifestDrift, []);
  assert.deepEqual(snapshot(f.installDir), before);
});

test('installed payload audit ignores semantically irrelevant manifest key order', t => {
  const f = fixture(t);
  install(f, f.current);
  const manifestFile = path.join(f.installDir, 'payload-manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  const reordered = {
    files: manifest.files.map(record => ({ sha256: record.sha256, path: record.path, bytes: record.bytes })),
    provider: { version: manifest.provider.version, name: manifest.provider.name },
    version: manifest.version,
    format: manifest.format,
  };
  fs.writeFileSync(manifestFile, JSON.stringify(reordered) + '\n');
  const before = snapshot(f.installDir);
  const result = run(f);
  assert.equal(result.status, 0, result.stderr);
  const value = JSON.parse(result.stdout);
  assert.equal(value.status, 'current');
  assert.equal(value.manifestMatches, true);
  assert.deepEqual(snapshot(f.installDir), before);
});

test('installed payload audit separates missing, drifted, extra and manifest drift', t => {
  const f = fixture(t);
  const removed = f.current.slice(0, -2);
  const drifted = removed.map(([name, bytes], index) => index === 3 ? [name, Buffer.from('changed')] : [name, bytes]);
  install(f, drifted, { extra: [['unexpected.mjs', Buffer.from('extra')]] });
  fs.writeFileSync(path.join(f.installDir, 'app', drifted[5][0]), Buffer.from('manifest-only-drift'));
  const before = snapshot(f.installDir);
  const result = run(f);
  assert.equal(result.status, 2, result.stderr);
  const value = JSON.parse(result.stdout);
  assert.equal(value.ok, true);
  assert.equal(value.status, 'upgrade-required');
  assert.deepEqual(value.missing, f.current.slice(-2).map(([name]) => name));
  assert.deepEqual(value.drifted, [drifted[3][0], drifted[5][0]]);
  assert.deepEqual(value.extra, ['unexpected.mjs']);
  assert.deepEqual(value.manifestDrift, [drifted[3][0], drifted[5][0]]);
  assert.equal(value.manifestMatches, false);
  assert.deepEqual(snapshot(f.installDir), before);
});

test('installed payload audit defaults to the repository bootstrap package', t => {
  const f = fixture(t);
  const bootstrap = path.join(repo, 'native', 'bootstrap');
  const files = RUNTIME_FILES.map(name => [name, fs.readFileSync(path.join(bootstrap, 'payload', name))]);
  install(f, files);
  const before = snapshot(f.installDir);
  const result = spawnSync(process.execPath, [script, '--install-dir', f.installDir], {
    encoding: 'utf8',
    timeout: 10000,
    windowsHide: true,
    shell: false,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).status, 'current');
  assert.deepEqual(snapshot(f.installDir), before);
});

test('packaged bin payload-audit command preserves read-only exit codes', t => {
  const f = fixture(t);
  install(f, f.current);
  const bin = path.join(repo, 'native', 'bootstrap', 'bin.mjs');
  const args = [bin, 'payload-audit', '--install-dir', f.installDir, '--package-root', f.packageRoot];
  const before = snapshot(f.installDir);
  const current = spawnSync(process.execPath, args, {encoding:'utf8',timeout:10000,windowsHide:true,shell:false});
  assert.equal(current.status, 0, current.stderr);
  assert.equal(JSON.parse(current.stdout).status, 'current');
  fs.unlinkSync(path.join(f.installDir, 'app', RUNTIME_FILES[0]));
  const beforeDrift = snapshot(f.installDir);
  const drifted = spawnSync(process.execPath, args, {encoding:'utf8',timeout:10000,windowsHide:true,shell:false});
  assert.equal(drifted.status, 2, drifted.stderr);
  assert.equal(JSON.parse(drifted.stdout).status, 'upgrade-required');
  assert.deepEqual(snapshot(f.installDir), beforeDrift);
});

test('installed payload audit rejects overlapping roots in either direction', t => {
  const f = fixture(t);
  install(f, f.current);
  const nestedInstall = path.join(f.packageRoot, 'installed');
  fs.mkdirSync(nestedInstall);
  const before = snapshot(f.root);
  const result = spawnSync(process.execPath, [script, '--install-dir', nestedInstall, '--package-root', f.packageRoot], {
    encoding: 'utf8', timeout: 10000, windowsHide: true, shell: false,
  });
  assert.equal(result.status, 1, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { ok: false, status: 'invalid', error: 'invalid_arguments' });
  assert.deepEqual(snapshot(f.root), before);
});

test('installed payload audit fails closed on malformed installed metadata', t => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.installDir, 'payload-manifest.json'), '{not-json}\n');
  const before = snapshot(f.installDir);
  const result = run(f);
  assert.equal(result.status, 1);
  const value = JSON.parse(result.stdout);
  assert.equal(value.ok, false);
  assert.equal(value.status, 'invalid');
  assert.equal(value.error, 'installed_manifest_invalid');
  assert.equal(JSON.stringify(value).includes(f.installDir), false);
  assert.deepEqual(snapshot(f.installDir), before);
});

test('installed payload audit rejects an incomplete source package without reading installed code', t => {
  const f = fixture(t);
  install(f, f.current);
  fs.unlinkSync(path.join(f.packageRoot, 'payload', RUNTIME_FILES[0]));
  const before = snapshot(f.installDir);
  const result = run(f);
  assert.equal(result.status, 1);
  const value = JSON.parse(result.stdout);
  assert.equal(value.ok, false);
  assert.equal(value.status, 'invalid');
  assert.equal(value.error, 'source_payload_invalid');
  assert.deepEqual(snapshot(f.installDir), before);
});
