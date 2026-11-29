import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import * as windowsRelease from '../native/bootstrap/windows-release.mjs';
import { assetNames, combinedFixture, descriptor, entryUrl, graphicalFixture, graphicalInstallerBytes, hash, releaseVersion, snapshot, snapshotFiles } from './setup-entry-fixture.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const project = (...args) => {
  assert.equal(typeof windowsRelease.setupEntryMetadata, 'function', 'completed-closure entry metadata projection is required');
  return windowsRelease.setupEntryMetadata(...args);
};

test('entry projection pins final combined entry and checksum-list bytes in exactly six frozen fields', t => {
  const f = combinedFixture(t), before = snapshot(f.root);
  const value = project(f.directory, f.receipt, releaseVersion);
  assert.deepEqual(value, descriptor({ entrySha256: hash(f.bytes['install.ps1']), sumsSha256: hash(f.bytes['SHA256SUMS.txt']) }));
  assert.equal(Object.isFrozen(value), true);
  assert.deepEqual(Object.keys(value).sort(), ['format', 'version', 'releaseTag', 'entryUrl', 'entrySha256', 'sumsSha256'].sort());
  assert.equal(value.sumsSha256, f.receipt.assets['SHA256SUMS.txt']);
  assert.equal(value.entryUrl, entryUrl);
  for (const field of ['published', 'installed', 'installerReleased', 'assets', 'setupSha256']) assert.equal(Object.hasOwn(value, field), false);
  assert.deepEqual(snapshot(f.root), before, 'projection must not stage npm, generate payloads or rewrite inputs');
});

for (const change of [{ combinedBuilt: false }, { deliveryContract: 'current-account-source-only' },
  { administratorBundleVerified: false }, { administratorStagerPlan: false }, { installed: true },
  { published: true }, { releaseTag: 'v0.0.0' }]) {
  test(`entry projection rejects incomplete, source-only or mismatched closure ${JSON.stringify(change)}`, t => {
    const f = combinedFixture(t), before = snapshot(f.root);
    assert.equal(typeof windowsRelease.setupEntryMetadata, 'function');
    assert.throws(() => project(f.directory, { ...f.receipt, ...change }, releaseVersion));
    assert.deepEqual(snapshot(f.root), before);
  });
}

for (const name of assetNames) {
  test(`entry projection verifies the complete sidecar closure, including ${name}`, t => {
    const f = combinedFixture(t);
    fs.appendFileSync(path.join(f.directory, name), 'tampered');
    const before = snapshot(f.root);
    assert.equal(typeof windowsRelease.setupEntryMetadata, 'function');
    assert.throws(() => project(f.directory, f.receipt, releaseVersion));
    assert.deepEqual(snapshot(f.root), before);
  });
}

for (const stamp of ["$script:acReleaseTag = ''\n", "$script:acReleaseTag = 'v0.0.0'\n",
  `$script:acReleaseTag = 'v${releaseVersion}'\n$script:acReleaseTag = 'v${releaseVersion}'\n`]) {
  test('entry projection rejects an unsupported stamp even when all outer hashes are recomputed', t => {
    const f = combinedFixture(t);
    f.bytes['install.ps1'] = Buffer.from(stamp + `$script:acAdministratorInstallerSha256 = '${hash(f.bytes['install-administrator.ps1'])}'\n`);
    f.write();
    assert.equal(typeof windowsRelease.setupEntryMetadata, 'function');
    assert.throws(() => project(f.directory, f.receipt, releaseVersion));
  });
}

test('read-only setup-entry JSON CLI validates the supplied closure without npm staging or source writes', t => {
  const f = combinedFixture(t), before = snapshot(f.root);
  const guarded = ['native/bootstrap/payload-manifest.json', 'native/bootstrap/windows-release/release.json']
    .map(name => path.join(repo, name));
  const guardedBefore = snapshotFiles(guarded);
  const result = spawnSync(process.execPath, [path.join(repo, 'scripts/prepare-npm-payload.mjs'), '--setup-entry-json',
    '--combined-release-dir', f.directory, '--combined-release-receipt', f.receiptFile], {
    cwd: f.root, encoding: 'utf8', timeout: 10000, windowsHide: true, shell: false,
    env: { ...process.env, AGENT_CONTINUE_WINDOWS_RELEASE_DIR: '', AGENT_CONTINUE_WINDOWS_RELEASE_RECEIPT: '' },
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  const value = JSON.parse(result.stdout);
  assert.deepEqual(value, descriptor({ entrySha256: hash(f.bytes['install.ps1']), sumsSha256: hash(f.bytes['SHA256SUMS.txt']) }));
  assert.equal(result.stdout, JSON.stringify(value) + '\n');
  assert.deepEqual(snapshot(f.root), before);
  assert.deepEqual(snapshotFiles(guarded), guardedBefore);
});

test('setup-entry JSON CLI requires explicit paired inputs and rejects unknown, duplicate or malformed arguments', t => {
  const f = combinedFixture(t), before = snapshot(f.root);
  const paired = ['--combined-release-dir', f.directory, '--combined-release-receipt', f.receiptFile];
  const guarded = ['native/bootstrap/payload-manifest.json', 'native/bootstrap/windows-release/release.json']
    .map(name => path.join(repo, name));
  const guardedBefore = snapshotFiles(guarded);
  for (const args of [[], ['--combined-release-dir', f.directory], ['--combined-release-receipt', f.receiptFile],
    [...paired, '--setup-entry-json'], [...paired, '--combined-release-dir', f.directory],
    [...paired, '--combined-release-receipt', f.receiptFile], [...paired, '--unknown', 'value'],
    [...paired, 'true'], [...paired, '--combined-release-dir'], ['--combined-release-dir', '', '--combined-release-receipt', f.receiptFile]]) {
    const result = spawnSync(process.execPath, [path.join(repo, 'scripts/prepare-npm-payload.mjs'), '--setup-entry-json', ...args], {
      cwd: f.root, encoding: 'utf8', timeout: 10000, windowsHide: true, shell: false,
      env: { ...process.env, AGENT_CONTINUE_WINDOWS_RELEASE_DIR: f.directory, AGENT_CONTINUE_WINDOWS_RELEASE_RECEIPT: f.receiptFile },
    });
    assert.ifError(result.error);
    assert.equal(result.status, 1, JSON.stringify(args));
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, 'invalid_arguments\n');
    assert.deepEqual(snapshot(f.root), before);
    assert.deepEqual(snapshotFiles(guarded), guardedBefore);
  }
});

test('read-only snapshots track absent files as well as existing bytes', t => {
  const f = combinedFixture(t), absent = path.join(f.root, 'not-generated.json');
  const files = [f.receiptFile, absent], before = snapshotFiles(files);
  assert.deepEqual(before[absent], { exists: false });
  assert.deepEqual(before[f.receiptFile], { exists: true, sha256: hash(fs.readFileSync(f.receiptFile)) });
  fs.writeFileSync(absent, 'inert scratch bytes');
  assert.notDeepEqual(snapshotFiles(files), before);
  fs.unlinkSync(absent);
  assert.deepEqual(snapshotFiles(files), before);
});

test('entry metadata cannot introduce a source/hash cycle through shared bootstrap payload modules', () => {
  const layout = fs.readFileSync(path.join(repo, 'native/bootstrap/payload-layout.mjs'), 'utf8');
  assert.doesNotMatch(layout, /setup-entry(?:-release)?\.js/);
  const builder = fs.readFileSync(path.join(repo, 'scripts/build-setup-release.py'), 'utf8');
  const entry = builder.indexOf('payload["install.ps1"] = pin_installer');
  const helper = builder.indexOf('"acAdministratorInstallerSha256", sha256(payload[ADMIN_INSTALLER])');
  const archive = builder.indexOf('with zipfile.ZipFile(archive, "x")');
  assert.ok(entry >= 0 && helper >= 0 && archive >= 0, 'all build-order markers must exist');
  assert.ok(entry < archive && helper < archive);
  assert.match(builder, /"published": False/);
});

test('setup-entry JSON CLI rejects malformed and invalid receipts without writes or partial output', t => {
  const f = combinedFixture(t);
  for (const bytes of ['{not-json', '{}', JSON.stringify({ ...f.receipt, combinedBuilt: false })]) {
    fs.writeFileSync(f.receiptFile, bytes);
    const before = snapshot(f.root);
    const result = spawnSync(process.execPath, [path.join(repo, 'scripts/prepare-npm-payload.mjs'), '--setup-entry-json',
      '--combined-release-dir', f.directory, '--combined-release-receipt', f.receiptFile], {
      cwd: f.root, encoding: 'utf8', timeout: 10000, windowsHide: true, shell: false,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^[a-z_]{1,80}\r?\n$/);
    assert.deepEqual(snapshot(f.root), before);
  }
});

test('read-only setup-release JSON CLI emits both descriptors and null for an absent graphical installer', t => {
  const f = combinedFixture(t), before = snapshot(f.root);
  const guarded = ['native/bootstrap/payload-manifest.json', 'native/bootstrap/windows-release/release.json']
    .map(name => path.join(repo, name));
  const guardedBefore = snapshotFiles(guarded);
  const result = spawnSync(process.execPath, [path.join(repo, 'scripts/prepare-npm-payload.mjs'), '--setup-release-json',
    '--combined-release-dir', f.directory, '--combined-release-receipt', f.receiptFile], {
    cwd: f.root, encoding: 'utf8', timeout: 10000, windowsHide: true, shell: false,
    env: { ...process.env, AGENT_CONTINUE_WINDOWS_RELEASE_DIR: '', AGENT_CONTINUE_WINDOWS_RELEASE_RECEIPT: '' },
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  const value = JSON.parse(result.stdout);
  assert.deepEqual(value, { setupEntry: descriptor({ entrySha256: hash(f.bytes['install.ps1']), sumsSha256: hash(f.bytes['SHA256SUMS.txt']) }),
    graphicalInstaller: null });
  assert.equal(result.stdout, JSON.stringify(value) + '\n');
  assert.deepEqual(snapshot(f.root), before);
  assert.deepEqual(snapshotFiles(guarded), guardedBefore);
});

test('setup-release JSON CLI refuses an unverifiable graphical installer without partial output', t => {
  const f = graphicalFixture(t), before = snapshot(f.root);
  const result = spawnSync(process.execPath, [path.join(repo, 'scripts/prepare-npm-payload.mjs'), '--setup-release-json',
    '--combined-release-dir', f.directory, '--combined-release-receipt', f.receiptFile], {
    cwd: f.root, encoding: 'utf8', timeout: 10000, windowsHide: true, shell: false,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, 'windows_graphical_publisher_policy\n');
  assert.deepEqual(snapshot(f.root), before);
});

test('graphical release preparation stages a signed installer and augments the checksum-bound receipt without touching inputs', t => {
  const f = combinedFixture(t), installerFile = path.join(f.root, 'agent-continue-windows-x64-setup.exe');
  const bytes = graphicalInstallerBytes('x64');
  fs.writeFileSync(installerFile, bytes);
  fs.writeFileSync(path.join(f.directory, 'release.json'), JSON.stringify({ format: 'agent-continue-windows-npm-release',
    version: 1, deliveryContract: 'combined-public', releaseTag: `v${releaseVersion}`, assets: f.receipt.assets }) + '\n');
  const output = path.join(f.root, 'graphical-release'), before = snapshot(f.directory);
  const value = windowsRelease.prepareWindowsGraphicalRelease(f.directory, f.receipt, releaseVersion,
    installerFile, 'a'.repeat(40), output, {
      trustedPublishers: ['a'.repeat(40)],
      verifySignature: (file, thumbprint) => {
        assert.equal(file, path.join(output, 'agent-continue-windows-x64-setup.exe'));
        assert.equal(thumbprint, 'a'.repeat(40));
        return { status: 'Valid', signerThumbprint: thumbprint, timestamped: true };
      },
    });
  assert.equal(value.graphicalInstaller.sha256, hash(bytes));
  assert.equal(value.graphicalInstaller.arch, 'x64');
  assert.deepEqual(fs.readdirSync(output).sort(), [...assetNames, 'agent-continue-windows-x64-setup.exe', 'release.json'].sort());
  const receipt = JSON.parse(fs.readFileSync(value.receiptFile, 'utf8'));
  assert.equal(path.dirname(value.receiptFile), f.root);
  assert.equal(path.basename(value.receiptFile), 'graphical-release-receipt.json');
  assert.equal(windowsRelease.setupEntryMetadata(output, receipt, releaseVersion).sumsSha256, receipt.assets['SHA256SUMS.txt']);
  assert.deepEqual(windowsRelease.windowsGraphicalInstallerMetadata(output, receipt, releaseVersion, {
    trustedPublishers: ['a'.repeat(40)],
    verifySignature: () => ({ status: 'Valid', signerThumbprint: 'a'.repeat(40), timestamped: true }),
  }), value.graphicalInstaller);
  assert.equal(receipt.graphicalInstallerVerified, true);
  assert.deepEqual(receipt.graphicalInstaller, { arch: 'x64', fileName: 'agent-continue-windows-x64-setup.exe',
    byteLength: bytes.length, sha256: hash(bytes), publisherThumbprint: 'a'.repeat(40) });
  assert.equal(receipt.assets['SHA256SUMS.txt'], hash(fs.readFileSync(path.join(output, 'SHA256SUMS.txt'))));
  const packaged = JSON.parse(fs.readFileSync(path.join(output, 'release.json'), 'utf8'));
  assert.equal(packaged.assets['SHA256SUMS.txt'], receipt.assets['SHA256SUMS.txt']);
  assert.match(fs.readFileSync(path.join(output, 'SHA256SUMS.txt'), 'utf8'),
    new RegExp(`^${hash(bytes)}  agent-continue-windows-x64-setup\\.exe$`, 'm'));
  assert.deepEqual(snapshot(f.directory), before);
});

test('graphical release preparation removes only its new output when publisher verification fails', t => {
  const f = combinedFixture(t), installerFile = path.join(f.root, 'agent-continue-windows-x64-setup.exe');
  fs.writeFileSync(installerFile, graphicalInstallerBytes('x64'));
  const output = path.join(f.root, 'graphical-release'), before = snapshot(f.directory);
  assert.throws(() => windowsRelease.prepareWindowsGraphicalRelease(f.directory, f.receipt, releaseVersion,
    installerFile, 'a'.repeat(40), output, { trustedPublishers: ['b'.repeat(40)] }),
  error => error.code === 'windows_graphical_publisher');
  assert.equal(fs.existsSync(output), false);
  assert.deepEqual(snapshot(f.directory), before);
});

test('graphical release preparation refuses an existing output without overwriting it', t => {
  const f = combinedFixture(t), installerFile = path.join(f.root, 'agent-continue-windows-x64-setup.exe');
  fs.writeFileSync(installerFile, graphicalInstallerBytes('x64'));
  const output = path.join(f.root, 'graphical-release');
  fs.mkdirSync(output);
  fs.writeFileSync(path.join(output, 'preserve.txt'), 'preserve');
  assert.throws(() => windowsRelease.prepareWindowsGraphicalRelease(f.directory, f.receipt, releaseVersion,
    installerFile, 'a'.repeat(40), output), error => error.code === 'windows_graphical_output_exists');
  assert.deepEqual(fs.readdirSync(output), ['preserve.txt']);
  assert.equal(fs.readFileSync(path.join(output, 'preserve.txt'), 'utf8'), 'preserve');
});

test('graphical release CLI fails closed with the empty publisher policy and leaves no output directory', t => {
  const f = combinedFixture(t), installerFile = path.join(f.root, 'agent-continue-windows-x64-setup.exe');
  fs.writeFileSync(installerFile, graphicalInstallerBytes('x64'));
  const output = path.join(f.root, 'graphical-release'), before = snapshot(f.directory);
  const result = spawnSync(process.execPath, [path.join(repo, 'scripts/prepare-windows-graphical-release.mjs'),
    '--combined-release-dir', f.directory, '--combined-release-receipt', f.receiptFile,
    '--graphical-installer', installerFile, '--publisher-thumbprint', 'a'.repeat(40), '--output-dir', output], {
    cwd: f.root, encoding: 'utf8', timeout: 10000, windowsHide: true, shell: false,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, 'windows_graphical_publisher_policy\n');
  assert.equal(fs.existsSync(output), false);
  assert.deepEqual(snapshot(f.directory), before);
});

const graphicalProject = (f, options = {}) => {
  assert.equal(typeof windowsRelease.windowsGraphicalInstallerMetadata, 'function', 'verified graphical installer projection is required');
  return windowsRelease.windowsGraphicalInstallerMetadata(f.directory, f.receipt, releaseVersion, {
    trustedPublishers: ['a'.repeat(40)],
    verifySignature: (file, thumbprint) => ({ status: 'Valid', signerThumbprint: thumbprint, timestamped: true }),
    ...options,
  });
};

const graphicalRejects = (f, options) => assert.throws(() => graphicalProject(f, options),
  error => error instanceof Error && typeof error.code === 'string' && /^[a-z_]{1,80}$/.test(error.code));

test('graphical installer projection stays null when the verified release has no graphical claim or asset', t => {
  const f = combinedFixture(t), before = snapshot(f.root);
  assert.equal(graphicalProject(f), null);
  assert.deepEqual(snapshot(f.root), before);
});

for (const arch of ['x64', 'arm64']) {
  test(`graphical installer projection emits the exact frozen ${arch} browser descriptor only after signature verification`, t => {
    const f = graphicalFixture(t, { arch }), before = snapshot(f.root);
    const fileName = `agent-continue-windows-${arch}-setup.exe`;
    let calls = 0;
    const value = graphicalProject(f, { verifySignature: (file, thumbprint) => {
      calls++;
      assert.equal(file, path.join(f.directory, fileName));
      assert.equal(thumbprint, 'a'.repeat(40));
      return { status: 'Valid', signerThumbprint: thumbprint, timestamped: true };
    } });
    assert.equal(calls, 1);
    assert.deepEqual(value, { format: 'agent-continue-windows-graphical-installer', version: 1,
      releaseTag: `v${releaseVersion}`, arch, byteLength: f.bytes[fileName].length,
      sha256: hash(f.bytes[fileName]), publisherThumbprint: 'a'.repeat(40) });
    assert.equal(Object.isFrozen(value), true);
    assert.deepEqual(Object.keys(value).sort(), ['format', 'version', 'releaseTag', 'arch',
      'byteLength', 'sha256', 'publisherThumbprint'].sort());
    for (const field of ['fileName', 'entryUrl', 'verified', 'signature', 'assets']) {
      assert.equal(Object.hasOwn(value, field), false);
    }
    assert.deepEqual(snapshot(f.root), before, 'projection must not rewrite or stage release inputs');
  });
}

for (const [name, change] of [
  ['unverified claim', receipt => { receipt.graphicalInstallerVerified = false; }],
  ['missing claim', receipt => { delete receipt.graphicalInstaller; }],
  ['architecture mismatch', receipt => { receipt.graphicalInstaller.arch = 'arm64'; }],
  ['wrong filename', receipt => { receipt.graphicalInstaller.fileName = 'agent-continue-windows-arm64-setup.exe'; }],
  ['zero length', receipt => { receipt.graphicalInstaller.byteLength = 0; }],
  ['length drift', receipt => { receipt.graphicalInstaller.byteLength++; }],
  ['digest drift', receipt => { receipt.graphicalInstaller.sha256 = 'b'.repeat(64); }],
  ['untrusted publisher', receipt => { receipt.graphicalInstaller.publisherThumbprint = 'b'.repeat(40); }],
  ['extra claim field', receipt => { receipt.graphicalInstaller.entryUrl = 'https://example.invalid/installer.exe'; }],
]) {
  test(`graphical installer projection rejects ${name}`, t => {
    const f = graphicalFixture(t), before = snapshot(f.root);
    change(f.receipt);
    graphicalRejects(f);
    assert.deepEqual(snapshot(f.root), before);
  });
}

test('graphical installer projection rejects an asset without a verified receipt claim', t => {
  const f = graphicalFixture(t), before = snapshot(f.root);
  delete f.receipt.graphicalInstaller;
  delete f.receipt.graphicalInstallerVerified;
  graphicalRejects(f);
  assert.deepEqual(snapshot(f.root), before);
});

test('graphical installer projection rejects a verified receipt claim without its asset', t => {
  const f = graphicalFixture(t), before = snapshot(f.root);
  fs.unlinkSync(path.join(f.directory, f.receipt.graphicalInstaller.fileName));
  const afterRemoval = snapshot(f.root);
  graphicalRejects(f);
  assert.deepEqual(snapshot(f.root), afterRemoval);
});

test('graphical installer projection rejects additional unclaimed architecture assets', t => {
  const f = graphicalFixture(t), before = snapshot(f.root);
  f.bytes['agent-continue-windows-arm64-setup.exe'] = Buffer.from('MZ unclaimed inert fixture\n');
  f.write();
  const afterWrite = snapshot(f.root);
  graphicalRejects(f);
  assert.deepEqual(snapshot(f.root), afterWrite);
});

test('graphical installer projection rejects byte tampering even when the checksum list is regenerated', t => {
  const f = graphicalFixture(t), fileName = f.receipt.graphicalInstaller.fileName;
  f.bytes[fileName] = Buffer.concat([f.bytes[fileName], Buffer.from('tampered')]);
  f.write();
  const before = snapshot(f.root);
  graphicalRejects(f);
  assert.deepEqual(snapshot(f.root), before);
});

test('graphical installer projection verifies the PE machine architecture instead of trusting its filename', t => {
  const f = graphicalFixture(t, { arch: 'x64', bytes: graphicalInstallerBytes('arm64') });
  const before = snapshot(f.root);
  graphicalRejects(f);
  assert.deepEqual(snapshot(f.root), before);
});

test('graphical installer projection rejects bytes changed during signature verification', t => {
  const f = graphicalFixture(t), fileName = f.receipt.graphicalInstaller.fileName;
  graphicalRejects(f, { verifySignature: () => {
    fs.appendFileSync(path.join(f.directory, fileName), 'changed-after-signature');
    return { status: 'Valid', signerThumbprint: 'a'.repeat(40), timestamped: true };
  } });
});

for (const signature of [
  { status: 'NotSigned', signerThumbprint: 'a'.repeat(40), timestamped: false },
  { status: 'HashMismatch', signerThumbprint: 'a'.repeat(40), timestamped: true },
  { status: 'Valid', signerThumbprint: 'b'.repeat(40), timestamped: true },
  { status: 'Valid', signerThumbprint: 'a'.repeat(40), timestamped: false },
]) {
  test(`graphical installer projection rejects signature evidence ${JSON.stringify(signature)}`, t => {
    const f = graphicalFixture(t), before = snapshot(f.root);
    graphicalRejects(f, { verifySignature: () => signature });
    assert.deepEqual(snapshot(f.root), before);
  });
}

test('graphical installer projection normalizes trusted publisher thumbprints without changing the descriptor', t => {
  const f = graphicalFixture(t), before = snapshot(f.root);
  const value = graphicalProject(f, { trustedPublishers: ['A'.repeat(40)] });
  assert.equal(value.publisherThumbprint, 'a'.repeat(40));
  assert.deepEqual(snapshot(f.root), before);
});

test('graphical installer projection rejects an untrusted publisher before invoking signature verification', t => {
  const f = graphicalFixture(t), before = snapshot(f.root);
  let calls = 0;
  graphicalRejects(f, { trustedPublishers: ['b'.repeat(40)], verifySignature: () => {
    calls++;
    return { status: 'Valid', signerThumbprint: 'a'.repeat(40), timestamped: true };
  } });
  assert.equal(calls, 0);
  assert.deepEqual(snapshot(f.root), before);
});

test('graphical installer projection fails closed with the current empty publisher policy', t => {
  const f = graphicalFixture(t), before = snapshot(f.root);
  assert.equal(typeof windowsRelease.windowsGraphicalInstallerMetadata, 'function');
  assert.throws(() => windowsRelease.windowsGraphicalInstallerMetadata(f.directory, f.receipt, releaseVersion),
    error => error instanceof Error && typeof error.code === 'string' && /^[a-z_]{1,80}$/.test(error.code));
  assert.deepEqual(snapshot(f.root), before);
});
