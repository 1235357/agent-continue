import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as entry from '../setup-entry.js';

const extensionId = 'hjnopijiekcbgiljjfiekeiepkebhido';
const setupId = 'a'.repeat(32);
const version = '3.0.0';
const metadata = Object.freeze({ format: 'agent-continue-windows-setup-entry', version: 1,
  releaseTag: 'v3.0.0', entryUrl: 'https://github.com/Spartina-Technology/agent-continue/releases/download/v3.0.0/install.ps1',
  entrySha256: 'b'.repeat(64), sumsSha256: 'c'.repeat(64) });
const build = (extra = {}) => entry.buildWindowsSetupCommand({ extensionId, setupId,
  scope: 'administrator', shell: 'browserPowerShell', version, entryMetadata: metadata, ...extra });

const installerBytes = Uint8Array.of(49, 50, 51, 52);
const installerFile = 'agent-continue-windows-x64-setup.exe';
const installerURL = `https://github.com/Spartina-Technology/agent-continue/releases/download/v3.0.0/${installerFile}`;
const installerPlatform = { os: 'win', arch: 'x86-64' };
const installerMetadata = Object.freeze({ format: 'agent-continue-windows-graphical-installer',
  version: 1, releaseTag: 'v3.0.0', arch: 'x64', byteLength: installerBytes.length,
  sha256: createHash('sha256').update(installerBytes).digest('hex'), publisherThumbprint: 'a'.repeat(40) });
const installerResponse = (bytes, { url = 'https://release-assets.githubusercontent.com/example/signed-file',
  status = 200, headers } = {}) => Object.defineProperty(new Response(bytes, { status, headers }), 'url', { value: url });
const acquireGraphicalInstaller = options => entry.acquireWindowsGraphicalInstaller({
  metadata: installerMetadata, version, platform: installerPlatform, ...options,
});

test('graphical installer selects a fixed version and Windows architecture without fallback', () => {
  assert.equal(typeof entry.resolveWindowsGraphicalInstaller, 'function');
  const resolve = (value = installerMetadata, platform = installerPlatform, current = version) =>
    entry.resolveWindowsGraphicalInstaller(value, current, platform);
  assert.equal(resolve()?.url, installerURL);
  assert.equal(resolve()?.fileName, installerFile);
  assert.equal(resolve({ ...installerMetadata, arch: 'arm64' }, { os: 'win', arch: 'arm64' })?.fileName,
    'agent-continue-windows-arm64-setup.exe');
  for (const invalid of [null, metadata, { ...installerMetadata, url: installerURL },
    { ...installerMetadata, releaseTag: 'latest' }, { ...installerMetadata, byteLength: 0 },
    { ...installerMetadata, byteLength: 33 * 1024 * 1024 }, { ...installerMetadata, publisherThumbprint: '' }]) {
    assert.equal(resolve(invalid), null);
  }
  assert.equal(resolve(installerMetadata, installerPlatform, '3.0.1'), null);
  assert.equal(resolve(installerMetadata, { os: 'linux', arch: 'x86-64' }), null);
  assert.equal(resolve(installerMetadata, { os: 'win', arch: 'x86-32' }), null);
  assert.equal(resolve(installerMetadata, { os: 'win', arch: 'arm64' }), null);
});

test('graphical installer returns only immutable, verified bytes and does not send credentials', async () => {
  const result = await acquireGraphicalInstaller({ fetchImpl: async (url, options) => {
    assert.equal(url, installerURL);
    assert.equal(options.credentials, 'omit');
    assert.equal(options.referrerPolicy, 'no-referrer');
    assert.equal(options.cache, 'no-store');
    assert(options.signal instanceof AbortSignal);
    return installerResponse(installerBytes, { headers: { 'Content-Length': '4' } });
  } });
  assert.equal(result.fileName, installerFile);
  assert(Object.isFrozen(result));
  assert(result.blob instanceof Blob);
  assert.deepEqual(new Uint8Array(await result.blob.arrayBuffer()), installerBytes);
});

test('graphical installer refuses invalid metadata and cancellation before requesting bytes', async () => {
  const fetchImpl = () => assert.fail('no download should start');
  await assert.rejects(acquireGraphicalInstaller({ fetchImpl, metadata: null }), /installer_unavailable/);
  const signal = AbortSignal.abort();
  await assert.rejects(acquireGraphicalInstaller({ fetchImpl, signal }), { name: 'AbortError' });
});

test('graphical installer real fetch is disabled unless Chrome has the exact redirect CSP and optional origins', async t => {
  const readChrome = { runtime: { getManifest: () => currentManifest } };
  const savedChrome = globalThis.chrome;
  globalThis.chrome = readChrome;
  t.after(() => { if (savedChrome === undefined) delete globalThis.chrome; else globalThis.chrome = savedChrome; });
  const fetch = t.mock.method(globalThis, 'fetch', async () => installerResponse(installerBytes));
  const origins = ['https://github.com', 'https://release-assets.githubusercontent.com', 'https://objects.githubusercontent.com'];
  const desired = { optional_host_permissions: origins.map(origin => origin + '/*'),
    content_security_policy: { extension_pages: `script-src 'self'; connect-src 'self' ${origins.join(' ')}` } };
  let currentManifest;
  for (const manifest of [{}, { ...desired, optional_host_permissions: ['<all_urls>'] },
    { ...desired, optional_host_permissions: [...desired.optional_host_permissions, 'https://example.com/*'] },
    { ...desired, optional_host_permissions: [...desired.optional_host_permissions, 'https://github.com/*'] },
    { ...desired, content_security_policy: { extension_pages: `connect-src 'self' ${origins.join(' ')} https:` } },
    { ...desired, content_security_policy: { extension_pages: `connect-src 'self' http://127.0.0.1:39140 https://evil.invalid` } },
    { ...desired, content_security_policy: { extension_pages: `connect-src *; connect-src 'self' ${origins.join(' ')}` } },
    { ...desired, content_security_policy: { extension_pages: "connect-src 'self'" } }]) {
    currentManifest = manifest;
    await assert.rejects(acquireGraphicalInstaller(), /installer_network_policy_unavailable/);
  }
  assert.equal(fetch.mock.callCount(), 0);
  currentManifest = {
    optional_host_permissions: [
      ...origins.map(origin => origin + '/*'),
      'http://127.0.0.1:39140/*',
      'https://gemini.google.com/*',
      'https://claude.ai/*',
    ],
    content_security_policy: { extension_pages: `script-src 'self'; connect-src 'self' http://127.0.0.1:39140 ${origins.join(' ')}` },
  };
  assert.equal((await acquireGraphicalInstaller()).blob.size, installerBytes.length);
  currentManifest = desired;
  assert.equal((await acquireGraphicalInstaller()).blob.size, installerBytes.length);
  assert.equal(fetch.mock.callCount(), 2);
});

test('graphical installer refuses to return bytes when cancelled during the response body', async () => {
  const controller = new AbortController();
  const reading = Promise.withResolvers();
  const result = acquireGraphicalInstaller({ signal: controller.signal, fetchImpl: async (url, { signal }) =>
    installerResponse(new ReadableStream({
      pull(stream) {
        signal.addEventListener('abort', () => stream.error(signal.reason), { once: true });
        reading.resolve();
        return new Promise(() => {});
      },
    })) });
  const rejected = assert.rejects(result, { name: 'AbortError' });
  await reading.promise;
  controller.abort();
  await rejected;
});

test('graphical installer rejects wrong origin, partial responses, size drift and content tampering', async () => {
  for (const options of [{ url: 'https://github.com.evil.invalid/example' },
    { url: 'http://release-assets.githubusercontent.com/example' },
    { url: 'https://github.com/Spartina-Technology/agent-continue/releases/latest/download/file.exe' },
    { url: 'https://release-assets.githubusercontent.com:444/example' }, { status: 206 },
    { headers: { 'Content-Length': '3' } }]) {
    await assert.rejects(acquireGraphicalInstaller({ fetchImpl: async () => installerResponse(installerBytes, options) }),
      /installer_response_invalid/);
  }
  for (const bytes of [installerBytes.slice(0, 3), new Uint8Array(5)]) {
    await assert.rejects(acquireGraphicalInstaller({ fetchImpl: async () => installerResponse(bytes) }), /installer_response_invalid/);
  }
  await assert.rejects(acquireGraphicalInstaller({ fetchImpl: async () => installerResponse(new Uint8Array(4)) }),
    /installer_digest_mismatch/);
});

test('source manifest declares only the reviewed optional installer and local connector origins', () => {
  const manifest = JSON.parse(fs.readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
  const installerOrigins = ['https://github.com', 'https://release-assets.githubusercontent.com', 'https://objects.githubusercontent.com'];
  const bridgeOrigins = Array.from({ length: 11 }, (_, idx) => `http://127.0.0.1:${39140 + idx}`);
  const assistantOrigins = ['https://gemini.google.com', 'https://claude.ai'];
  assert.deepEqual(manifest.permissions, ['activeTab', 'scripting', 'storage', 'alarms']);
  assert.deepEqual(manifest.host_permissions, ['https://chatgpt.com/*']);
  assert.deepEqual(manifest.optional_host_permissions, [
    ...installerOrigins.map(origin => origin + '/*'),
    ...bridgeOrigins.map(origin => origin + '/*'),
    ...assistantOrigins.map(origin => origin + '/*'),
  ]);
  const connect = manifest.content_security_policy.extension_pages.split(';')
    .map(directive => directive.trim().split(/\s+/))
    .filter(([name]) => name === 'connect-src');
  assert.deepEqual(connect, [['connect-src', "'self'", ...bridgeOrigins, ...installerOrigins]]);
});

test('a release command needs an exact validated version-bound entry descriptor', () => {
  assert.equal(typeof entry.buildWindowsSetupCommand, 'function');
  for (const entryMetadata of [null, {}, { ...metadata, extra: true }, { ...metadata, version: 2 },
    { ...metadata, entrySha256: 'B'.repeat(64) }, { ...metadata, releaseTag: 'v3.0.1' },
    { ...metadata, entryUrl: metadata.entryUrl + '?x=1' },
    { ...metadata, entryUrl: metadata.entryUrl.replace('v3.0.0', 'latest') },
    { ...metadata, entryUrl: metadata.entryUrl.replace('Spartina-Technology', 'other') }]) {
    assert.equal(build({ entryMetadata }), '');
  }
  for (const extra of [{ version: '3.0.1' }, { extensionId: '*' }, { setupId: '' },
    { scope: 'root' }, { shell: 'bash' }, { mode: 'unknown' }]) assert.equal(build(extra), '');
});

test('both shells and scopes preserve identity and fit the complete CMD transport limit', () => {
  for (const scope of ['administrator', 'current-account']) {
    for (const shell of ['browserPowerShell', 'browserCmd']) {
      const command = build({ scope, shell });
      assert.ok(command.length > 500);
      assert.ok(command.length < 8191, `${shell}: ${command.length}`);
      assert.ok(command.includes(extensionId));
      assert.ok(command.includes(setupId));
      assert.ok(command.includes(metadata.entrySha256));
      assert.ok(command.includes(metadata.sumsSha256));
      assert.doesNotMatch(command, /EncodedCommand|ExecutionPolicy|Invoke-Expression|\biex\b|NonInteractive/);
      assert.ok(command.includes('-NoProfile'));
      assert.ok(command.includes('-ExpectedSumsSha256'));
      assert.ok(command.includes(scope === 'administrator' ? '-Administrator' : '-BrowserManaged'));
    }
  }
});

test('local fallback is explicit and never silently replaces release acquisition', () => {
  assert.equal(build({ entryMetadata: null }), '');
  assert.match(build({ mode: 'local', entryMetadata: null }), /^\.\\install\.ps1 -Administrator/);
  assert.match(build({ mode: 'local', scope: 'current-account', entryMetadata: null }), /^\.\\install\.ps1 -InstallLocal -BrowserManaged/);
  assert.match(build({ mode: 'local', shell: 'browserCmd', entryMetadata: null }), /^install\.cmd guided-administrator/);
});

const replaceFlag = "-ReplaceExisting 'retain-previous-installation'";

test('confirmed replace is an explicit opt-in bound to the installer constant', () => {
  assert.equal(entry.REPLACE_EXISTING_CONFIRMATION, 'retain-previous-installation');
  for (const value of [undefined, false]) {
    const plain = build({ mode: 'local', scope: 'current-account', entryMetadata: null, replaceExisting: value });
    assert.ok(!plain.includes('-ReplaceExisting'), String(value));
  }
  // Only the boolean is a confirmation: free text must never reach the vector.
  for (const value of ['retain-previous-installation', '', 'CONNECT', 1, {}, [], () => true]) {
    assert.equal(build({ mode: 'local', scope: 'current-account', entryMetadata: null, replaceExisting: value }), '');
  }
});

test('both local shells carry the confirmed replace for the current account only', () => {
  const ps = build({ mode: 'local', scope: 'current-account', shell: 'browserPowerShell', entryMetadata: null, replaceExisting: true });
  assert.match(ps, /^\.\\install\.ps1 -InstallLocal -BrowserManaged/);
  assert.ok(ps.includes(replaceFlag), ps);
  assert.ok(ps.includes(`-ExtensionId '${extensionId}'`));
  assert.ok(ps.includes(`-BrowserSetupId ${setupId}`));
  assert.ok(ps.indexOf(replaceFlag) < ps.indexOf('-PromptForConnection'));

  const cmd = build({ mode: 'local', scope: 'current-account', shell: 'browserCmd', entryMetadata: null, replaceExisting: true });
  assert.equal(cmd, `install.cmd guided-browser-replace ${extensionId} ${setupId}`);
  assert.equal(build({ mode: 'local', scope: 'current-account', shell: 'browserCmd', setupId: undefined,
    entryMetadata: null, replaceExisting: true }), `install.cmd guided-browser-replace ${extensionId}`);

  // install.ps1 rejects -ReplaceExisting together with -Administrator, so the
  // command layer must not offer a vector the installer would refuse.
  assert.equal(build({ mode: 'local', replaceExisting: true, entryMetadata: null }), '');
});

test('release bootstrap carries the confirmed replace without breaking the CMD transport limit', () => {
  for (const scope of ['current-account']) {
    for (const shell of ['browserPowerShell', 'browserCmd']) {
      const command = build({ scope, shell, replaceExisting: true });
      assert.ok(command.includes('retain-previous-installation'), `${shell}: ${command}`);
      assert.ok(command.includes(metadata.entrySha256));
      assert.ok(command.includes('-ExpectedSumsSha256'));
      assert.ok(command.length < 8191, `${shell}: ${command.length}`);
      assert.doesNotMatch(command, /EncodedCommand|Invoke-Expression|\biex\b/);
    }
  }
  assert.equal(build({ scope: 'administrator', replaceExisting: true }), '');
});

test('local guided CMD preserves paired and unpaired PowerShell argument vectors',
  { skip: process.platform !== 'win32' }, t => {
    const parent = fs.realpathSync(os.tmpdir());
    const dir = fs.mkdtempSync(path.join(parent, 'ac setup cmd '));
    t.after(() => {
      assert.equal(path.dirname(dir), parent);
      assert.equal(fs.realpathSync(dir), dir);
      fs.rmSync(dir, { recursive: true });
    });
    fs.copyFileSync(new URL('../native/bootstrap/install.cmd', import.meta.url), path.join(dir, 'install.cmd'));
    fs.writeFileSync(path.join(dir, 'install.ps1'), `param([switch]$InstallLocal,[switch]$BrowserManaged,[switch]$PromptForConnection,[string]$Consent,[string]$ExtensionId,[string]$BrowserSetupId)
if(-not ($InstallLocal -and $BrowserManaged -and $PromptForConnection) -or $Consent -cne 'accept-install'){exit 99}
[ordered]@{extensionId=$ExtensionId;setupId=$BrowserSetupId;paired=$PSBoundParameters.ContainsKey('BrowserSetupId')}|ConvertTo-Json -Compress
exit 23
`);
    const run = command => {
      const result = spawnSync(path.join(process.env.SystemRoot, 'System32', 'cmd.exe'),
        ['/d', '/c', command], { cwd: dir, encoding: 'utf8', windowsHide: true, timeout: 15000 });
      assert.ifError(result.error);
      return result;
    };
    const args = { mode: 'local', scope: 'current-account', shell: 'browserCmd', entryMetadata: null };
    for (const id of [setupId, undefined]) {
      const result = run(build({ ...args, setupId: id }));
      assert.equal(result.status, 23, result.stdout + result.stderr);
      assert.deepEqual(JSON.parse(result.stdout), { extensionId, setupId: id ?? '', paired: Boolean(id) });
    }
    const extra = run(build(args) + ' unexpected');
    assert.equal(extra.status, 2, extra.stdout + extra.stderr);
    assert.equal(extra.stdout.trim(), '');
  });

test('guided-browser-replace CMD route passes the installer confirmation verbatim',
  { skip: process.platform !== 'win32' }, t => {
    const parent = fs.realpathSync(os.tmpdir());
    const dir = fs.mkdtempSync(path.join(parent, 'ac setup cmd replace '));
    t.after(() => {
      assert.equal(path.dirname(dir), parent);
      assert.equal(fs.realpathSync(dir), dir);
      fs.rmSync(dir, { recursive: true });
    });
    fs.copyFileSync(new URL('../native/bootstrap/install.cmd', import.meta.url), path.join(dir, 'install.cmd'));
    fs.writeFileSync(path.join(dir, 'install.ps1'), `param([switch]$InstallLocal,[switch]$BrowserManaged,[switch]$PromptForConnection,[string]$Consent,[string]$ExtensionId,[string]$BrowserSetupId,[string]$ReplaceExisting)
if(-not ($InstallLocal -and $BrowserManaged -and $PromptForConnection) -or $Consent -cne 'accept-install'){exit 99}
if($ReplaceExisting -cne 'retain-previous-installation'){exit 98}
[ordered]@{extensionId=$ExtensionId;setupId=$BrowserSetupId;replace=$ReplaceExisting;unpaired=$PSBoundParameters.ContainsKey('BrowserSetupId')}|ConvertTo-Json -Compress
exit 23
`);
    const run = command => {
      const result = spawnSync(path.join(process.env.SystemRoot, 'System32', 'cmd.exe'),
        ['/d', '/c', command], { cwd: dir, encoding: 'utf8', windowsHide: true, timeout: 15000 });
      assert.ifError(result.error);
      return result;
    };
    const args = { mode: 'local', scope: 'current-account', shell: 'browserCmd', entryMetadata: null, replaceExisting: true };
    for (const id of [setupId, undefined]) {
      const result = run(build({ ...args, setupId: id }));
      assert.equal(result.status, 23, result.stdout + result.stderr);
      assert.deepEqual(JSON.parse(result.stdout), { extensionId, setupId: id ?? '',
        replace: 'retain-previous-installation', unpaired: Boolean(id) });
    }
    // A replace route with no confirmation would be an unconfirmed overwrite.
    const legacy = run(`install.cmd guided-browser ${extensionId} ${setupId}`);
    assert.equal(legacy.status, 98, legacy.stdout + legacy.stderr);
    const extra = run(build(args) + ' unexpected');
    assert.equal(extra.status, 2, extra.stdout + extra.stderr);
    assert.equal(extra.stdout.trim(), '');
  });

test('remote bootstrap has finite entry acquisition, restrictive storage and verified separate child', () => {
  const source = entry.windowsEntryBootstrapSource({ extensionId, setupId, scope: 'administrator', metadata });
  for (const marker of ['90000', '4194304', 'AllowAutoRedirect=$false', 'release-assets.githubusercontent.com',
    'objects.githubusercontent.com', 'ReadTimeout', 'SetAccessRuleProtection', 'CreateNew', 'ReadBytes',
    'ComputeHash', 'acReleaseTag', 'FileShare]::Read', '-File $file', '$LASTEXITCODE']) assert.ok(source.includes(marker), marker);
  assert.ok(source.indexOf('ComputeHash') < source.indexOf('-File $file'));
  assert.ok(source.indexOf('acReleaseTag') < source.indexOf('-File $file'));
  assert.doesNotMatch(source, /Set-Location|Expand-Archive|ScriptBlock\]::Create|WebClient|UseDefaultCredentials=\$true/);
});

test('temporary directory is exclusive, ACLs are read back, and cleanup cannot mask the child exit', () => {
  const source = entry.windowsEntryBootstrapSource({ extensionId, setupId, scope: 'administrator', metadata });
  assert.ok(source.includes('CreateDirectoryW'));
  assert.ok(source.includes('GetSecurityDescriptorBinaryForm'));
  assert.ok(source.includes('AreAccessRulesProtected'));
  assert.ok(source.includes('GetAccessRules'));
  assert.doesNotMatch(source, /CreateDirectory\(\$dir,\$acl\)/);
  assert.match(source, /try\{\$held\.Dispose\(\)\}catch\{\}/);
  for (const shell of ['browserPowerShell','browserCmd']) {
    assert.doesNotMatch(build({ shell }), /C:\\Windows/);
  }
});

test('actual PowerShell 5.1 parser accepts both scoped programs without executing them', { skip: process.platform !== 'win32' }, () => {
  for (const scope of ['administrator', 'current-account']) {
    const source = entry.windowsEntryBootstrapSource({ extensionId, setupId, scope, metadata });
    const result = spawnSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
        "$t=$e=$null;[void][Management.Automation.Language.Parser]::ParseInput([Console]::In.ReadToEnd(),[ref]$t,[ref]$e);if($e.Count){$e.Message;exit 1};'parse-only-pass'"],
      { input: source, encoding: 'utf8', windowsHide: true, timeout: 15000 });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(result.stdout.trim(), 'parse-only-pass');
    const psCommand = build({ scope });
    const literal = psCommand.slice(psCommand.indexOf('-Command ') + 9);
    assert.equal(literal.slice(1, -1).replaceAll("''", "'"), source);
    assert.equal(build({ scope, shell: 'browserCmd' }).split('-Command "')[1].slice(0, -1), source);
  }
});

test('real downloader functions enforce redirects, limits and truncation with stubbed network only', { skip: process.platform !== 'win32' }, () => {
  const source = entry.windowsEntryBootstrapSource({ extensionId, setupId, scope: 'administrator', metadata });
  const result = spawnSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', fileURLToPath(new URL('./setup-entry-download-tests.ps1', import.meta.url))],
    { input: source, encoding: 'utf8', windowsHide: true, timeout: 15000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const value = JSON.parse(result.stdout);
  assert.equal(value.ok, true);
  assert.ok(value.checks >= 45);
  assert.deepEqual([value.network, value.entryExecuted, value.aclTouched], [false, false, false]);
  assert.equal(value.declarationCompiled, true);
  assert.equal(value.cleanupExitPreserved, true);
});

test('entry storage actually creates an exclusive protected temporary directory and refuses collisions', { skip: process.platform !== 'win32' }, () => {
  const source = entry.windowsEntryBootstrapSource({ extensionId, setupId, scope: 'administrator', metadata });
  const result = spawnSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', fileURLToPath(new URL('./setup-entry-storage-tests.ps1', import.meta.url))],
    { input: source, encoding: 'utf8', windowsHide: true, timeout: 20000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const value = JSON.parse(result.stdout);
  assert.deepEqual(value, { ok: true, actualDirectoryCreated: true, protectedAclVerified: true,
    existingDirectoryRefused: true, existingFileRefused: true, cleanupVerified: true,
    network: false, entryExecuted: false, installedRuntimeTouched: false });
});

test('storage fixture never deletes an existing directory it failed to create', { skip: process.platform !== 'win32' }, () => {
  const source = entry.windowsEntryBootstrapSource({ extensionId, setupId, scope: 'administrator', metadata });
  const result = spawnSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', fileURLToPath(new URL('./setup-entry-storage-tests.ps1', import.meta.url)), '-Scenario', 'existing'],
    { input: source, encoding: 'utf8', windowsHide: true, timeout: 15000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { ok: true, existingDirectoryRetained: true,
    creationRefused: true, network: false, entryExecuted: false });
});

test('verified entry actually launches a harmless OS PowerShell child with the read lease held', { skip: process.platform !== 'win32' }, () => {
  const payload = Buffer.from(`param([switch]$Administrator,[switch]$Apply,[string]$Consent,[switch]$PromptForConnection,[string]$ExtensionId,[string]$BrowserSetupId,[string]$ExpectedSumsSha256)
$script:acReleaseTag = 'v3.0.0'
$ErrorActionPreference='Stop'
if(-not $Administrator -or -not $Apply -or -not $PromptForConnection -or $Consent -cne 'accept-administrator-browser-installation' -or $ExtensionId -cne '${extensionId}' -or $BrowserSetupId -cne '${setupId}' -or $ExpectedSumsSha256 -cne '${metadata.sumsSha256}'){throw 'fixture_arguments'}
$writeRefused=$false
try{$writer=[IO.File]::Open($PSCommandPath,'Open','Write','ReadWrite');$writer.Dispose()}catch [IO.IOException]{$writeRefused=$true}
if(-not $writeRefused){throw 'fixture_read_lease_missing'}
[ordered]@{ok=$true;childExecuted=$true;writeRefused=$writeRefused;elevationRequested=$false;runtimeInstalled=$false;network=$false}|ConvertTo-Json -Compress
exit 23
`, 'utf8');
  const pinned = { ...metadata, entrySha256: createHash('sha256').update(payload).digest('hex') };
  const original = entry.windowsEntryBootstrapSource({ extensionId, setupId, scope: 'administrator', metadata: pinned });
  const download = `Download ([uri]'${metadata.entryUrl}') $output;`;
  assert.equal(original.split(download).length, 2);
  const source = original.replace(download,
    `$fixture=[Convert]::FromBase64String('${payload.toString('base64')}');$output.Write($fixture,0,$fixture.Length);`);
  const result = spawnSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', source],
    { encoding: 'utf8', windowsHide: true, timeout: 20000 });
  assert.ifError(result.error);
  assert.equal(result.status, 23, result.stdout + result.stderr);
  assert.equal(result.stderr, '');
  assert.deepEqual(JSON.parse(result.stdout), { ok: true, childExecuted: true,
    writeRefused: true, elevationRequested: false, runtimeInstalled: false, network: false });
});
