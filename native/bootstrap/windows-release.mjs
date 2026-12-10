import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const WINDOWS_RELEASE_ASSETS = Object.freeze(['agent-continue-setup.zip', 'install.ps1',
  'install-administrator.ps1', 'Stage-WindowsAdministratorBundle.ps1',
  'agent-continue-windows-administrator-x64.zip', 'SHA256SUMS.txt']);
export const WINDOWS_GRAPHICAL_INSTALLER_ASSETS = Object.freeze([
  'agent-continue-windows-x64-setup.exe', 'agent-continue-windows-arm64-setup.exe']);
const metadataFile = 'release.json';
const format = 'agent-continue-windows-npm-release';
const powershell = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
const hashPattern = /^[a-f0-9]{64}$/;
const publisherPattern = /^[0-9a-f]{40}$/;
const publisherInputPattern = /^[0-9a-fA-F]{40}$/;
const publisherPolicySha256 = '436a531b201c7dc4efb26591417d6f59a81d7d2303239d2b9ae363b8b17d76a8';
const fail = code => { const error = new Error(code); error.code = code; throw error; };
const exactKeys = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).sort().join('\n') === [...keys].sort().join('\n');

function localPath(value) {
  if (typeof value !== 'string' || !path.isAbsolute(value) || /[\x00-\x1f\x7f]/.test(value) ||
      value.startsWith('\\\\') || value.startsWith('//')) fail('windows_release_path');
  const relative = value.slice(path.parse(value).root.length);
  if (relative.split(/[\\/]/).some(part => !part || part === '.' || part === '..' ||
      /[<>:"|?*]|[. ]$/.test(part) || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part))) {
    fail('windows_release_path');
  }
  return path.resolve(value);
}

function directory(value) {
  const resolved = localPath(value), root = path.parse(resolved).root;
  let current = root;
  try {
    for (const part of ['', ...resolved.slice(root.length).split(path.sep)]) {
      current = path.join(current, part);
      const info = fs.lstatSync(current);
      if (!info.isDirectory() || info.isSymbolicLink()) fail('windows_release_path');
    }
    const actual = fs.realpathSync.native(resolved);
    if ((process.platform === 'win32' ? actual.toLowerCase() !== resolved.toLowerCase() : actual !== resolved)) {
      fail('windows_release_path');
    }
  } catch { fail('windows_release_path'); }
  return resolved;
}

function regular(file) {
  directory(path.dirname(file));
  try {
    const info = fs.lstatSync(file, { bigint: true });
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1n || info.ino === 0n) fail('windows_release_file');
    return info;
  } catch { fail('windows_release_file'); }
}

function sameFile(a, b) {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs &&
    a.ctimeNs === b.ctimeNs && b.isFile() && b.nlink === 1n;
}

function asset(file, { retain = false, destination } = {}) {
  const before = regular(file), limit = file.endsWith('.zip') ? 768 * 1024 * 1024 :
    WINDOWS_GRAPHICAL_INSTALLER_ASSETS.includes(path.basename(file)) ? 32 * 1024 * 1024 : 4 * 1024 * 1024;
  if (before.size <= 0n || before.size > BigInt(limit)) fail('windows_release_size');
  const input = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  let output;
  try {
    if (!sameFile(before, fs.fstatSync(input, { bigint: true }))) fail('windows_release_changed');
    if (destination) {
      directory(path.dirname(destination));
      output = fs.openSync(destination, 'wx', 0o600);
    }
    const hash = crypto.createHash('sha256'), chunks = [], buffer = Buffer.alloc(65536);
    let size = 0, count;
    while ((count = fs.readSync(input, buffer, 0, buffer.length, null)) > 0) {
      size += count;
      if (size > limit) fail('windows_release_size');
      const chunk = buffer.subarray(0, count);
      hash.update(chunk);
      if (retain) chunks.push(Buffer.from(chunk));
      if (output !== undefined) fs.writeFileSync(output, chunk);
    }
    if (BigInt(size) !== before.size || !sameFile(before, fs.fstatSync(input, { bigint: true })) ||
        !sameFile(before, regular(file))) fail('windows_release_changed');
    return { sha256: hash.digest('hex'), bytes: retain ? Buffer.concat(chunks) : undefined };
  } finally {
    fs.closeSync(input);
    if (output !== undefined) fs.closeSync(output);
  }
}

function checkedMetadata(value) {
  if (!exactKeys(value, ['format', 'version', 'deliveryContract', 'releaseTag', 'assets']) || value.format !== format ||
      value.version !== 1 || value.deliveryContract !== 'combined-public' ||
      typeof value.releaseTag !== 'string' || !/^v(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)$/.test(value.releaseTag) ||
      !exactKeys(value.assets, WINDOWS_RELEASE_ASSETS) || Object.values(value.assets).some(pin => typeof pin !== 'string' || !hashPattern.test(pin))) {
    fail('windows_release_metadata');
  }
  return Object.freeze({ format, version: 1, deliveryContract: 'combined-public', releaseTag: value.releaseTag,
    assets: Object.freeze(Object.fromEntries(WINDOWS_RELEASE_ASSETS.map(name => [name, value.assets[name]]))) });
}

export function metadataFromBuildReceipt(receipt, releaseVersion) {
  if (!receipt) fail('combined_release_receipt_required');
  if (typeof releaseVersion !== 'string' || receipt.built !== true || receipt.combinedBuilt !== true ||
      receipt.deliveryContract !== 'combined-public' || receipt.administratorBundleVerified !== true || receipt.administratorStagerPlan !== true ||
      receipt.installed !== false || receipt.published !== false || receipt.releaseTag !== `v${releaseVersion}` ||
      receipt.sha256 !== receipt.assets?.['agent-continue-setup.zip'] ||
      receipt.administratorBundleSha256 !== receipt.assets?.['agent-continue-windows-administrator-x64.zip']) {
    fail('invalid_combined_release_receipt');
  }
  try {
    return checkedMetadata({ format, version: 1, deliveryContract: receipt.deliveryContract,
      releaseTag: receipt.releaseTag, assets: receipt.assets });
  } catch { fail('invalid_combined_release_receipt'); }
}

function parseMetadata(bytes) {
  try {
    if (bytes.length > 65536) fail('windows_release_metadata');
    const value = checkedMetadata(JSON.parse(bytes.toString('utf8')));
    // Only our minimal canonical record is accepted, including no duplicate keys.
    if (bytes.toString('utf8') !== JSON.stringify(value) + '\n') fail('windows_release_metadata');
    return value;
  } catch { fail('windows_release_metadata'); }
}

function checkPin(source, variable, expected) {
  const assignments = [...source.matchAll(new RegExp(`^[ \\t]*\\$script:${variable}[ \\t]*=.*$`, 'gmi'))];
  if (assignments.length !== 1 || assignments[0][0].trim() !== `$script:${variable} = '${expected}'`) {
    fail('windows_release_pin');
  }
}

function checksums(bytes, pins) {
  if (bytes.some(value => value > 127) || bytes.at(-1) !== 10) fail('windows_release_checksums');
  const entries = new Map(), seen = new Set();
  for (const line of bytes.toString('ascii').slice(0, -1).split('\n')) {
    const match = /^([a-f0-9]{64})  ([A-Za-z0-9@_.+/-]+)$/.exec(line);
    if (!match) fail('windows_release_checksums');
    const [, pin, name] = match;
    if (name.split('/').some(part => !part || part === '.' || part === '..' || part.endsWith('.') ||
        /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part) ||
        /^(\.env(?:\..*)?|\.npmrc|runtime\.key|tunnel\.yaml|binding\.json)$/i.test(part) || /\.(pem|key|pfx|p12)$/i.test(part)) ||
        name === 'SHA256SUMS.txt' || seen.has(name.toLowerCase()) ||
        (/\.(exe|msi|zip)$/i.test(name) && !WINDOWS_RELEASE_ASSETS.slice(0, -1).includes(name) &&
          !WINDOWS_GRAPHICAL_INSTALLER_ASSETS.includes(name))) fail('windows_release_checksums');
    entries.set(name, pin); seen.add(name.toLowerCase());
  }
  for (const name of WINDOWS_RELEASE_ASSETS.filter(name => name !== 'SHA256SUMS.txt')) {
    if (entries.get(name) !== pins[name]) fail('windows_release_checksums');
  }
  for (const name of WINDOWS_GRAPHICAL_INSTALLER_ASSETS) {
    if (Object.hasOwn(pins, name) && entries.get(name) !== pins[name]) fail('windows_release_checksums');
  }
  if (!entries.has('bin.mjs') || !entries.has('payload-manifest.json')) fail('windows_release_checksums');
  return entries;
}

export function validateWindowsRelease(releaseRoot, expectedMetadata) {
  releaseRoot = directory(releaseRoot);
  const entries = fs.readdirSync(releaseRoot).sort();
  const packaged = entries.includes(metadataFile);
  const graphicalAssets = entries.filter(name => WINDOWS_GRAPHICAL_INSTALLER_ASSETS.includes(name));
  if (entries.join('\n') !== [...WINDOWS_RELEASE_ASSETS, ...graphicalAssets, ...(packaged ? [metadataFile] : [])].sort().join('\n')) {
    fail('windows_release_inventory');
  }
  const metadata = expectedMetadata ? checkedMetadata(expectedMetadata) :
    packaged ? parseMetadata(asset(path.join(releaseRoot, metadataFile), { retain: true }).bytes) : fail('windows_release_metadata_required');
  if (packaged) {
    const saved = parseMetadata(asset(path.join(releaseRoot, metadataFile), { retain: true }).bytes);
    if (JSON.stringify(saved) !== JSON.stringify(metadata)) fail('windows_release_metadata');
  }
  const sources = {}, pins = { ...metadata.assets };
  // ZIPs remain opaque here: their exact pins must come from the completed
  // setup builder's source/inventory verification, not a new local attestation.
  for (const name of [...WINDOWS_RELEASE_ASSETS, ...graphicalAssets]) {
    const snapshot = asset(path.join(releaseRoot, name), {
      retain: !name.endsWith('.zip') && !WINDOWS_GRAPHICAL_INSTALLER_ASSETS.includes(name) });
    if (WINDOWS_RELEASE_ASSETS.includes(name) && snapshot.sha256 !== metadata.assets[name]) fail('windows_release_digest');
    pins[name] = snapshot.sha256;
    if (snapshot.bytes) sources[name] = snapshot.bytes;
  }
  checkPin(sources['install.ps1'].toString('utf8'), 'acReleaseTag', metadata.releaseTag);
  checkPin(sources['install-administrator.ps1'].toString('utf8'), 'acReleaseTag', metadata.releaseTag);
  checkPin(sources['install.ps1'].toString('utf8'), 'acAdministratorInstallerSha256', metadata.assets['install-administrator.ps1']);
  checkPin(sources['install-administrator.ps1'].toString('utf8'), 'acAdministratorBundleSha256', metadata.assets['agent-continue-windows-administrator-x64.zip']);
  checkPin(sources['install-administrator.ps1'].toString('utf8'), 'acAdministratorStagerSha256', metadata.assets['Stage-WindowsAdministratorBundle.ps1']);
  checksums(sources['SHA256SUMS.txt'], pins);
  return metadata;
}

export function setupEntryMetadata(releaseDirectory, buildReceipt, releaseVersion) {
  const metadata = validateWindowsRelease(releaseDirectory, metadataFromBuildReceipt(buildReceipt, releaseVersion));
  return Object.freeze({ format: 'agent-continue-windows-setup-entry', version: 1,
    releaseTag: metadata.releaseTag,
    entryUrl: `https://github.com/Spartina-Technology/agent-continue/releases/download/${metadata.releaseTag}/install.ps1`,
    entrySha256: metadata.assets['install.ps1'], sumsSha256: metadata.assets['SHA256SUMS.txt'] });
}

function publisherList(value, allowEmpty = false) {
  if (!Array.isArray(value) || value.length > 16 || (!allowEmpty && !value.length) ||
      value.some(item => typeof item !== 'string' || !publisherInputPattern.test(item))) {
    fail('windows_graphical_publisher_policy');
  }
  const normalized = value.map(item => item.toLowerCase());
  if (new Set(normalized).size !== normalized.length) fail('windows_graphical_publisher_policy');
  return Object.freeze(normalized);
}

function readPublisherPolicy() {
  let bytes;
  try { bytes = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'native-publishers.json')); }
  catch { fail('windows_graphical_publisher_policy'); }
  if (crypto.createHash('sha256').update(bytes).digest('hex') !== publisherPolicySha256) {
    fail('windows_graphical_publisher_policy');
  }
  let value;
  try { value = JSON.parse(bytes.toString('utf8')); }
  catch { fail('windows_graphical_publisher_policy'); }
  if (!exactKeys(value, ['format', 'version', 'thumbprints']) ||
      value.format !== 'agent-continue-windows-native-publishers' || value.version !== 1 ||
      bytes.toString('utf8') !== JSON.stringify(value) + '\n') fail('windows_graphical_publisher_policy');
  return publisherList(value.thumbprints, true);
}

function graphicalMachineArchitecture(file) {
  const before = regular(file);
  if (before.size < 512n) fail('windows_graphical_architecture');
  const descriptor = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    if (!sameFile(before, fs.fstatSync(descriptor, { bigint: true }))) fail('windows_graphical_changed');
    const dos = Buffer.alloc(64), header = Buffer.alloc(26);
    if (fs.readSync(descriptor, dos, 0, dos.length, 0) !== dos.length ||
        dos.toString('ascii', 0, 2) !== 'MZ') fail('windows_graphical_architecture');
    const offset = dos.readUInt32LE(0x3c);
    if (offset < 64 || offset > Number(before.size) - header.length ||
        fs.readSync(descriptor, header, 0, header.length, offset) !== header.length ||
        header.toString('ascii', 0, 4) !== 'PE\0\0' || header.readUInt16LE(24) !== 0x20b) {
      fail('windows_graphical_architecture');
    }
    const machine = header.readUInt16LE(4);
    const arch = machine === 0x8664 ? 'x64' : machine === 0xaa64 ? 'arm64' : null;
    if (!arch || !sameFile(before, fs.fstatSync(descriptor, { bigint: true })) ||
        !sameFile(before, regular(file))) fail('windows_graphical_architecture');
    return arch;
  } finally { fs.closeSync(descriptor); }
}

function verifyWindowsGraphicalSignature(file, expectedThumbprint) {
  if (process.platform !== 'win32') fail('windows_signature_platform');
  const script = "$ErrorActionPreference = 'Stop'; " +
    "$signature = Get-AuthenticodeSignature -LiteralPath $env:AGENT_CONTINUE_SIGNATURE_PATH; " +
    "if ($null -eq $signature.SignerCertificate) { throw 'missing_signer' }; " +
    "[pscustomobject]@{ status = $signature.Status.ToString(); " +
    "signerThumbprint = $signature.SignerCertificate.Thumbprint.ToLowerInvariant(); " +
    "timestamped = ($null -ne $signature.TimeStamperCertificate) } | ConvertTo-Json -Compress";
  const result = spawnSync(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
    env: { ...process.env, AGENT_CONTINUE_SIGNATURE_PATH: file }, encoding: 'utf8', timeout: 20000,
    windowsHide: true, shell: false, maxBuffer: 4096,
  });
  if (result.error || result.status !== 0 || result.stderr || typeof result.stdout !== 'string' ||
      result.stdout.length > 4096) fail('windows_signature_verification');
  let value;
  try { value = JSON.parse(result.stdout); }
  catch { fail('windows_signature_verification'); }
  if (!exactKeys(value, ['status', 'signerThumbprint', 'timestamped']) ||
      typeof value.status !== 'string' || typeof value.signerThumbprint !== 'string' ||
      !publisherPattern.test(value.signerThumbprint) || typeof value.timestamped !== 'boolean' ||
      value.signerThumbprint !== expectedThumbprint) fail('windows_signature_verification');
  return Object.freeze({ status: value.status, signerThumbprint: value.signerThumbprint, timestamped: value.timestamped });
}

export function windowsGraphicalInstallerMetadata(releaseDirectory, buildReceipt, releaseVersion, options = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options) ||
      Object.keys(options).some(key => !['trustedPublishers', 'verifySignature'].includes(key))) {
    fail('windows_graphical_projection_options');
  }
  const metadata = validateWindowsRelease(releaseDirectory, metadataFromBuildReceipt(buildReceipt, releaseVersion));
  const releaseRoot = directory(releaseDirectory);
  const graphicalAssets = fs.readdirSync(releaseRoot).filter(name => WINDOWS_GRAPHICAL_INSTALLER_ASSETS.includes(name));
  const claimPresent = Object.hasOwn(buildReceipt, 'graphicalInstaller') || Object.hasOwn(buildReceipt, 'graphicalInstallerVerified');
  if (!graphicalAssets.length && !claimPresent) return null;
  const claim = buildReceipt.graphicalInstaller;
  if (buildReceipt.graphicalInstallerVerified !== true ||
      !exactKeys(claim, ['arch', 'fileName', 'byteLength', 'sha256', 'publisherThumbprint']) ||
      !['x64', 'arm64'].includes(claim.arch) ||
      claim.fileName !== `agent-continue-windows-${claim.arch}-setup.exe` ||
      !Number.isSafeInteger(claim.byteLength) || claim.byteLength <= 0 || claim.byteLength > 32 * 1024 * 1024 ||
      typeof claim.sha256 !== 'string' || !hashPattern.test(claim.sha256) ||
      typeof claim.publisherThumbprint !== 'string' || !publisherPattern.test(claim.publisherThumbprint) ||
      graphicalAssets.length !== 1 || graphicalAssets[0] !== claim.fileName) fail('windows_graphical_receipt');
  const trustedPublishers = Object.hasOwn(options, 'trustedPublishers') ?
    publisherList(options.trustedPublishers) : readPublisherPolicy();
  if (!trustedPublishers.length) fail('windows_graphical_publisher_policy');
  if (!trustedPublishers.includes(claim.publisherThumbprint)) fail('windows_graphical_publisher');
  const verifySignature = Object.hasOwn(options, 'verifySignature') ? options.verifySignature : verifyWindowsGraphicalSignature;
  if (typeof verifySignature !== 'function') fail('windows_graphical_projection_options');
  const file = path.join(releaseRoot, claim.fileName);
  if (regular(file).size !== BigInt(claim.byteLength)) fail('windows_graphical_size');
  if (graphicalMachineArchitecture(file) !== claim.arch) fail('windows_graphical_architecture');
  if (asset(file).sha256 !== claim.sha256) fail('windows_graphical_digest');
  let signature;
  try { signature = verifySignature(file, claim.publisherThumbprint); }
  catch { fail('windows_graphical_signature'); }
  if (!exactKeys(signature, ['status', 'signerThumbprint', 'timestamped']) ||
      signature.status !== 'Valid' || signature.signerThumbprint !== claim.publisherThumbprint ||
      signature.timestamped !== true) fail('windows_graphical_signature');
  if (regular(file).size !== BigInt(claim.byteLength) || asset(file).sha256 !== claim.sha256) {
    fail('windows_graphical_changed');
  }
  return Object.freeze({ format: 'agent-continue-windows-graphical-installer', version: 1,
    releaseTag: metadata.releaseTag, arch: claim.arch, byteLength: claim.byteLength,
    sha256: claim.sha256, publisherThumbprint: claim.publisherThumbprint });
}

export function prepareWindowsGraphicalRelease(releaseDirectory, buildReceipt, releaseVersion, installerFile,
  publisherThumbprint, outputDirectory, options = {}) {
  const sourceRoot = directory(releaseDirectory);
  const metadata = validateWindowsRelease(sourceRoot, metadataFromBuildReceipt(buildReceipt, releaseVersion));
  if (fs.readdirSync(sourceRoot).some(name => WINDOWS_GRAPHICAL_INSTALLER_ASSETS.includes(name)) ||
      Object.hasOwn(buildReceipt, 'graphicalInstaller') || Object.hasOwn(buildReceipt, 'graphicalInstallerVerified')) {
    fail('windows_graphical_receipt');
  }
  const fileName = path.basename(installerFile);
  const arch = fileName === 'agent-continue-windows-x64-setup.exe' ? 'x64' :
    fileName === 'agent-continue-windows-arm64-setup.exe' ? 'arm64' : null;
  if (!arch || typeof publisherThumbprint !== 'string' || !publisherPattern.test(publisherThumbprint)) {
    fail('windows_graphical_receipt');
  }
  const output = localPath(outputDirectory);
  directory(path.dirname(output));
  const receiptFile = localPath(path.join(path.dirname(output), `${path.basename(output)}-receipt.json`));
  for (const target of [output, receiptFile]) {
    try { fs.lstatSync(target); fail('windows_graphical_output_exists'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  const installer = asset(installerFile);
  const claim = { arch, fileName, byteLength: Number(regular(installerFile).size),
    sha256: installer.sha256, publisherThumbprint };
  let created = false, receiptCreated = false;
  try {
    fs.mkdirSync(output, { mode: 0o700 });
    created = true;
    for (const name of WINDOWS_RELEASE_ASSETS) {
      asset(path.join(sourceRoot, name), { destination: path.join(output, name) });
    }
    const packagedMetadata = fs.existsSync(path.join(sourceRoot, metadataFile));
    if (packagedMetadata) asset(path.join(sourceRoot, metadataFile), { destination: path.join(output, metadataFile) });
    const copied = asset(installerFile, { destination: path.join(output, fileName) });
    if (copied.sha256 !== claim.sha256) fail('windows_graphical_changed');
    const sumsFile = path.join(output, 'SHA256SUMS.txt');
    const sums = asset(sumsFile, { retain: true }).bytes;
    if (new RegExp(`  ${fileName}$`, 'mi').test(sums.toString('ascii'))) fail('windows_graphical_receipt');
    const updatedSums = Buffer.concat([sums, Buffer.from(`${claim.sha256}  ${fileName}\n`, 'ascii')]);
    fs.writeFileSync(sumsFile, updatedSums);
    const sumsSha256 = crypto.createHash('sha256').update(updatedSums).digest('hex');
    const augmented = { ...buildReceipt, graphicalInstallerVerified: true, graphicalInstaller: claim,
      assets: { ...buildReceipt.assets, 'SHA256SUMS.txt': sumsSha256 } };
    if (packagedMetadata) {
      const updated = { ...metadata, assets: { ...metadata.assets, 'SHA256SUMS.txt': sumsSha256 } };
      fs.writeFileSync(path.join(output, metadataFile), JSON.stringify(updated) + '\n');
    }
    const graphicalInstaller = windowsGraphicalInstallerMetadata(output, augmented, releaseVersion, options);
    fs.writeFileSync(receiptFile, JSON.stringify(augmented) + '\n', { flag: 'wx' });
    receiptCreated = true;
    return Object.freeze({ releaseDirectory: output, receiptFile, graphicalInstaller });
  } catch (error) {
    if (receiptCreated) {
      try { fs.unlinkSync(receiptFile); } catch {}
    }
    if (created) fs.rmSync(output, { recursive: true, force: true });
    throw error;
  }
}

export function stageWindowsRelease(releaseDirectory, bootstrapRoot, metadata) {
  metadata = validateWindowsRelease(releaseDirectory, metadata);
  const releaseRoot = path.join(directory(bootstrapRoot), 'windows-release');
  if (!fs.existsSync(releaseRoot)) {
    // Never overwrite or recursively remove old/generated data. A partial failed
    // stage remains invalid and requires explicit owner cleanup, not blind reuse.
    fs.mkdirSync(releaseRoot, { mode: 0o700 });
    for (const name of WINDOWS_RELEASE_ASSETS) {
      const copy = asset(path.join(releaseDirectory, name), { destination: path.join(releaseRoot, name) });
      if (copy.sha256 !== metadata.assets[name]) fail('windows_release_digest');
    }
    fs.writeFileSync(path.join(releaseRoot, metadataFile), JSON.stringify(metadata) + '\n', { flag: 'wx', mode: 0o600 });
  }
  validateWindowsRelease(releaseRoot, metadata);
  return { prepared: true, releaseRoot, releaseTag: metadata.releaseTag, assets: metadata.assets, installed: false, published: false };
}

export function buildWindowsCommandPlan(input) {
  const keys = ['releaseRoot', 'account', 'extensionId', 'consent',
    ...(Object.hasOwn(input || {}, 'replaceExisting') ? ['replaceExisting'] : []),
    ...(Object.hasOwn(input || {}, 'setupId') ? ['setupId'] : [])];
  if (!exactKeys(input, keys) || !['current', 'administrator'].includes(input.account) ||
      typeof input.extensionId !== 'string' || !/^[a-p]{32}$/.test(input.extensionId) ||
      (Object.hasOwn(input, 'setupId') && (input.account !== 'administrator' || typeof input.setupId !== 'string' || !/^[a-f0-9]{32}$/.test(input.setupId)))) {
    fail('windows_release_arguments');
  }
  const administrator = input.account === 'administrator';
  if (input.consent !== (administrator ? 'accept-administrator-browser-installation' : 'accept-install')) fail('windows_release_consent');
  // install.ps1 fails -ReplaceExisting beside -Administrator closed, so only a
  // current-account plan may carry it; the value itself is the fixed constant.
  if (Object.hasOwn(input, 'replaceExisting') && (administrator || input.replaceExisting !== true)) {
    fail('windows_release_arguments');
  }
  validateWindowsRelease(input.releaseRoot);
  const releaseRoot = directory(input.releaseRoot);
  const args = ['-NoLogo', '-NoProfile', '-File', path.join(releaseRoot, 'install.ps1'),
    ...(administrator ? ['-Administrator', '-Apply'] : ['-InstallLocal', '-BrowserManaged']),
    '-Consent', input.consent,
    ...(input.replaceExisting === true ? ['-ReplaceExisting', 'retain-previous-installation'] : []),
    '-PromptForConnection', '-ExtensionId', input.extensionId,
    ...(input.setupId ? ['-BrowserSetupId', input.setupId] : [])];
  return { file: powershell, args, options: { cwd: releaseRoot, shell: false, stdio: 'inherit', windowsHide: false } };
}
