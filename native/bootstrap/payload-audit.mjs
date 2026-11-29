import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROVIDER, RUNTIME_FILES } from './payload-layout.mjs';

const defaultPackageRoot = path.dirname(fileURLToPath(import.meta.url));
const runtimeArtifacts = new Set(['device-native-binding.json']);
const fail = code => { const error = new Error(code); error.code = code; throw error; };
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const exactKeys = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).sort().join('\n') === [...keys].sort().join('\n');
const sameEvidence = (a, b) => a.dev === b.dev && a.ino === b.ino && a.size === b.size &&
  a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs && b.isFile() && !b.isSymbolicLink() && b.nlink === 1n;

function regularEvidence(file, limit) {
  const before = fs.lstatSync(file, { bigint: true });
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1n || before.size <= 0n || before.size > limit) {
    throw new Error('evidence_unavailable');
  }
  const descriptor = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const opened = fs.fstatSync(descriptor, { bigint: true });
    if (!sameEvidence(before, opened)) throw new Error('evidence_unavailable');
    const maximum = Number(limit), buffer = Buffer.alloc(maximum + 1);
    let offset = 0;
    while (offset <= maximum) {
      const count = fs.readSync(descriptor, buffer, offset, Math.min(65536, maximum + 1 - offset), null);
      if (!count) break;
      offset += count;
      if (offset > maximum) throw new Error('evidence_unavailable');
    }
    const after = fs.fstatSync(descriptor, { bigint: true });
    if (BigInt(offset) !== before.size || !sameEvidence(before, after) ||
        !sameEvidence(before, fs.lstatSync(file, { bigint: true }))) throw new Error('evidence_unavailable');
    return buffer.subarray(0, offset);
  } finally {
    fs.closeSync(descriptor);
  }
}

export function parsePayloadAuditArguments(args) {
  if (args.length === 1 && args[0] === '--help') return { help: true };
  const flags = new Map();
  for (let index = 0; index < args.length; index++) {
    const flag = args[index], value = args[++index];
    if (!['--install-dir', '--package-root'].includes(flag) || flags.has(flag) ||
        typeof value !== 'string' || !value || value.startsWith('--')) fail('invalid_arguments');
    flags.set(flag, value);
  }
  if (!flags.has('--install-dir')) fail('invalid_arguments');
  const installDir = path.resolve(flags.get('--install-dir'));
  const packageRoot = path.resolve(flags.get('--package-root') ?? defaultPackageRoot);
  const contains = (parent, child) => {
    const relative = path.relative(parent, child);
    return !relative || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
  };
  if (contains(installDir, packageRoot) || contains(packageRoot, installDir)) fail('invalid_arguments');
  return { installDir, packageRoot };
}

function readJson(file, limit, code) {
  let text, value;
  try { text = regularEvidence(file, limit).toString('utf8'); }
  catch { fail(code); }
  try { value = JSON.parse(text); } catch { fail(code); }
  if (text !== JSON.stringify(value) + '\n') fail(code);
  return value;
}

function validateManifest(value, current) {
  const code = current ? 'source_payload_invalid' : 'installed_manifest_invalid';
  if (!exactKeys(value, ['format', 'version', 'provider', 'files']) ||
      value.format !== 'agent-continue-payload' || value.version !== 1 ||
      !exactKeys(value.provider, ['name', 'version']) || value.provider.name !== PROVIDER.name ||
      typeof value.provider.version !== 'string' ||
      !/^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][A-Za-z0-9.-]+)?$/.test(value.provider.version) ||
      current && value.provider.version !== PROVIDER.version || !Array.isArray(value.files) ||
      value.files.length < 1 || value.files.length > 256) fail(code);
  const seen = new Set();
  let total = 0;
  for (const record of value.files) {
    if (!exactKeys(record, ['path', 'bytes', 'sha256']) || typeof record.path !== 'string' ||
        record.path.length > 128 || !/^[A-Za-z0-9@_.+-]+$/.test(record.path) ||
        record.path === '.' || record.path === '..' || seen.has(record.path) ||
        !Number.isInteger(record.bytes) || record.bytes < 0 || record.bytes > 4 * 1024 * 1024 ||
        typeof record.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(record.sha256)) fail(code);
    seen.add(record.path);
    total += record.bytes;
  }
  if (total > 8 * 1024 * 1024) fail(code);
  if (current && JSON.stringify(value.files.map(record => record.path)) !== JSON.stringify(RUNTIME_FILES)) {
    fail(code);
  }
  return value;
}

function directory(file, code) {
  let info;
  try { info = fs.lstatSync(file); } catch { fail(code); }
  if (!info.isDirectory() || info.isSymbolicLink()) fail(code);
}

function sourceManifest(packageRoot) {
  directory(packageRoot, 'source_payload_invalid');
  const manifest = validateManifest(readJson(path.join(packageRoot, 'payload-manifest.json'), 65536,
    'source_payload_invalid'), true);
  const payload = path.join(packageRoot, 'payload');
  directory(payload, 'source_payload_invalid');
  for (const record of manifest.files) {
    let bytes;
    try { bytes = regularEvidence(path.join(payload, record.path), 4 * 1024 * 1024); }
    catch { fail('source_payload_invalid'); }
    if (bytes.length !== record.bytes || sha256(bytes) !== record.sha256) fail('source_payload_invalid');
  }
  return manifest;
}

function manifestSignature(manifest) {
  return JSON.stringify({
    format: manifest.format,
    version: manifest.version,
    provider: { name: manifest.provider.name, version: manifest.provider.version },
    files: [...manifest.files].sort((a, b) => a.path.localeCompare(b.path))
      .map(record => ({ path: record.path, bytes: record.bytes, sha256: record.sha256 })),
  });
}

function audit(installDir, current) {
  let info;
  try { info = fs.lstatSync(installDir); }
  catch (error) {
    if (error.code === 'ENOENT') return { ok: false, status: 'absent', error: 'installation_absent' };
    fail('installed_payload_invalid');
  }
  if (!info.isDirectory() || info.isSymbolicLink()) fail('installed_payload_invalid');
  const installed = validateManifest(readJson(path.join(installDir, 'payload-manifest.json'), 65536,
    'installed_manifest_invalid'), false);
  const app = path.join(installDir, 'app');
  directory(app, 'installed_payload_invalid');
  const actualEntries = fs.readdirSync(app).sort();
  if (actualEntries.length > 256) fail('installed_payload_invalid');
  const actual = new Set(actualEntries);
  const installedRecords = new Map(installed.files.map(record => [record.path, record]));
  const currentRecords = new Map(current.files.map(record => [record.path, record]));
  const missing = [], drifted = [], manifestDrift = [];
  for (const record of current.files) {
    const installedRecord = installedRecords.get(record.path);
    if (!installedRecord) {
      missing.push(record.path);
      continue;
    }
    if (installedRecord.bytes !== record.bytes || installedRecord.sha256 !== record.sha256) {
      manifestDrift.push(record.path);
    }
    let bytes;
    try { bytes = regularEvidence(path.join(app, record.path), 4 * 1024 * 1024); }
    catch {
      missing.push(record.path);
      manifestDrift.push(record.path);
      continue;
    }
    if (bytes.length !== record.bytes || sha256(bytes) !== record.sha256) drifted.push(record.path);
    if (bytes.length !== installedRecord.bytes || sha256(bytes) !== installedRecord.sha256) {
      manifestDrift.push(record.path);
    }
  }
  const extra = [...new Set([...actualEntries, ...installedRecords.keys()])]
    .filter(name => !currentRecords.has(name) && !runtimeArtifacts.has(name)).sort();
  const unique = values => [...new Set(values)].sort();
  const result = {
    ok: true,
    status: 'current',
    currentFiles: current.files.length,
    installedFiles: installed.files.length,
    installedProviderVersion: installed.provider.version,
    missing: unique(missing),
    drifted: unique(drifted),
    extra,
    manifestDrift: unique(manifestDrift),
    manifestMatches: manifestSignature(installed) === manifestSignature(current),
  };
  if (!result.manifestMatches || result.missing.length || result.drifted.length ||
      result.extra.length || result.manifestDrift.length) result.status = 'upgrade-required';
  return result;
}

export function runPayloadAudit(args) {
  const options = parsePayloadAuditArguments(args);
  if (options.help) return { ok: true, usage: 'payload-audit --install-dir <directory> [--package-root <directory>]',
    exitCodes: { current: 0, 'upgrade-required': 2, invalid: 1 } };
  return audit(options.installDir, sourceManifest(options.packageRoot));
}

export function main(args = process.argv.slice(2)) {
  let code = 0;
  try {
    const result = runPayloadAudit(args);
    console.log(JSON.stringify(result));
    if (result.status === 'upgrade-required') code = 2;
    if (!result.ok) code = 1;
  } catch (error) {
    const errorCode = typeof error.code === 'string' && /^[a-z_]{1,80}$/.test(error.code)
      ? error.code : 'installed_payload_invalid';
    console.log(JSON.stringify({ ok: false, status: 'invalid', error: errorCode }));
    code = 1;
  }
  process.exitCode = code;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
