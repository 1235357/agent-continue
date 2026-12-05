import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const installer = path.join(repo, 'native/bootstrap/install.ps1');
const windows = { skip: process.platform !== 'win32', timeout: 20000 };
const powershell = path.join(process.env.SystemRoot || 'C:\\Windows',
  'System32/WindowsPowerShell/v1.0/powershell.exe');
const codes = [
  'browser_wake_invalid_install', 'browser_wake_owner_present',
  'browser_wake_registry_conflict', 'browser_wake_registry_unconfirmed',
  'browser_wake_bundle_conflict', 'manager_operation_not_recorded',
];
const quote = value => `'${value.replaceAll("'", "''")}'`;
const activePowerShell = new Map();

function fixture(t) {
  const parent = fs.realpathSync.native(os.tmpdir());
  const root = fs.mkdtempSync(path.join(parent, 'ac-installer-recovery-'));
  const children = new Set();
  children.started = 0;
  activePowerShell.set(root, children);
  t.after(async () => {
    // A case timeout must close its child before removing that child's fixture.
    activePowerShell.delete(root);
    const running = [...children];
    for (const run of running) run.child.kill();
    await Promise.all(running.map(run => run.closed));
    assert.equal(path.dirname(root), parent);
    assert.match(path.basename(root), /^ac-installer-recovery-[a-zA-Z0-9]{6}$/);
    assert.equal(fs.realpathSync.native(root), root);
    fs.rmSync(root, { recursive: true, force: true });
  });
  return root;
}

function snapshot(root) {
  if (!fs.existsSync(root)) return null;
  return fs.readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
    .map(entry => {
      const file = path.join(root, entry.name);
      const info = fs.lstatSync(file);
      assert.equal(info.isSymbolicLink(), false);
      return [entry.name, info.mtimeMs, entry.isDirectory() ? snapshot(file)
        : createHash('sha256').update(fs.readFileSync(file)).digest('hex')];
    });
}

function pinFixtureEntry(root) {
  const digest = createHash('sha256').update(fs.readFileSync(path.join(root, 'bin.mjs'))).digest('hex');
  fs.writeFileSync(path.join(root, 'SHA256SUMS.txt'), `${digest}  bin.mjs\n`);
}

async function runPowerShell(t, root, body, phase = 'fixture', prelude = '', timeoutMs = 15000) {
  t.signal.throwIfAborted();
  const children = activePowerShell.get(root);
  assert.ok(children, 'fixture must remain open until its PowerShell child closes');
  assert.equal(children.started++, 0, 'a recovery case must use only one cold PowerShell child within its 20s budget');
  const script = path.join(root, 'harness.ps1');
  const milestones = path.join(root, 'milestones.txt');
  fs.writeFileSync(script, `$ErrorActionPreference = 'Stop'
$fixtureClock = [Diagnostics.Stopwatch]::StartNew()
function Write-FixtureMilestone([string]$Name) {
    [IO.File]::AppendAllText(${quote(milestones)}, ($Name + '=' + $fixtureClock.ElapsedMilliseconds + [Environment]::NewLine))
}
Write-FixtureMilestone 'entry'
${prelude}
$fixtureAutoloadVariable = $ExecutionContext.SessionState.PSVariable.Get('PSModuleAutoLoadingPreference')
$fixtureAutoloadDefined = $null -ne $fixtureAutoloadVariable
$fixtureAutoloadPreference = if ($fixtureAutoloadDefined) { $fixtureAutoloadVariable.Value } else { $null }
try {
    # Only bootstrap disables discovery; the test body retains its original preference.
    $PSModuleAutoLoadingPreference = 'None'
    # Join-Path would itself need Management before its explicit manifest import.
    $utilityModule = [IO.Path]::Combine($PSHOME, 'Modules\\Microsoft.PowerShell.Utility\\Microsoft.PowerShell.Utility.psd1')
    $managementModule = [IO.Path]::Combine($PSHOME, 'Modules\\Microsoft.PowerShell.Management\\Microsoft.PowerShell.Management.psd1')
    Write-FixtureMilestone 'utility-import-start'
    Import-Module $utilityModule -ErrorAction Stop
    Write-FixtureMilestone 'utility-imported'
    Write-FixtureMilestone 'management-import-start'
    Import-Module $managementModule -ErrorAction Stop
    Write-FixtureMilestone 'management-imported'
} finally {
    if ($fixtureAutoloadDefined) { $PSModuleAutoLoadingPreference = $fixtureAutoloadPreference }
    else { $ExecutionContext.SessionState.PSVariable.Remove('PSModuleAutoLoadingPreference') }
}
Write-FixtureMilestone 'autoload-restored'
$env:PROCESSOR_ARCHITECTURE = 'AMD64'
$env:PROCESSOR_ARCHITEW6432 = ''
Write-FixtureMilestone 'body-start'
${body}`, 'utf8');
  const started = performance.now();
  const label = `case=${JSON.stringify(t.name)} phase=${phase}`;
  // Unlike spawnSync, this lets the runner flush progress and enforce case timers.
  process.stderr.write(`[installer-recovery] start ${label} timeout_ms=${timeoutMs}\n`);
  const run = {};
  run.closed = new Promise(resolve => {
    let result;
    run.child = execFile(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', script], {
      encoding: 'utf8', windowsHide: true, timeout: timeoutMs, maxBuffer: 1024 * 1024, signal: t.signal,
      env: {
        SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR,
        SystemDrive: process.env.SystemDrive, ComSpec: process.env.ComSpec,
        PATH: path.join(process.env.SystemRoot, 'System32'), PATHEXT: '.COM;.EXE;.BAT;.CMD',
        TEMP: root, TMP: root, LOCALAPPDATA: path.join(root, 'local'),
        PROCESSOR_ARCHITECTURE: 'AMD64', PROCESSOR_ARCHITEW6432: '', OS: 'Windows_NT',
        PSModulePath: path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/Modules'),
      },
    }, (error, stdout, stderr) => {
      result = { stdout, stderr,
        error: error?.killed || typeof error?.code !== 'number' ? error : null };
    });
    // AbortSignal may invoke the callback before OS exit; cleanup waits for close.
    run.child.once('close', (status, signal) => {
      children.delete(run);
      resolve({ ...result, status, signal });
    });
    children.add(run);
  });
  const result = await run.closed;
  process.stderr.write(`[installer-recovery] end ${label} elapsed_ms=${Math.round(performance.now() - started)}`
    + ` status=${result.status} signal=${result.signal} error=${result.error?.code || 'none'}`
    + ` milestones_ms=${JSON.stringify(fs.existsSync(milestones) ? fs.readFileSync(milestones, 'utf8').trim() : 'not-entered')}\n`);
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  t.signal.throwIfAborted();
  return result;
}

test('installer fixture imports complete Utility and Management modules without implicit module discovery', windows, async t => {
  const root = fixture(t);
  const result = await runPowerShell(t, root, `
$stream = [IO.MemoryStream]::new([Text.Encoding]::UTF8.GetBytes('fixture'))
try { $hash = (Microsoft.PowerShell.Utility\\Get-FileHash -InputStream $stream -Algorithm SHA256).Hash }
finally { $stream.Dispose() }
$json = Microsoft.PowerShell.Utility\\ConvertFrom-Json '{"value":"fixture"}'
$safePath = Microsoft.PowerShell.Management\\Join-Path ${quote(root)} 'harness.ps1'
$safeItem = Microsoft.PowerShell.Management\\Get-Item -LiteralPath $safePath
$discoveryBlocked = $false
try { $null = Get-Command Get-Item }
catch {
    if ($_.Exception.Message -cne 'fixture_implicit_command_discovery_forbidden') { throw }
    $discoveryBlocked = $true
}
[Console]::WriteLine((@{
    utilityLoaded = [bool](Get-Module Microsoft.PowerShell.Utility)
    managementLoaded = [bool](Get-Module Microsoft.PowerShell.Management)
    utilityPath = (Get-Module Microsoft.PowerShell.Utility).Path
    managementPath = (Get-Module Microsoft.PowerShell.Management).Path
    autoload = $PSModuleAutoLoadingPreference
    hash = $hash
    jsonValue = $json.value
    safePath = $safeItem.FullName
    safePathExists = Microsoft.PowerShell.Management\\Test-Path -LiteralPath $safePath -PathType Leaf
    discoveryBlocked = $discoveryBlocked
} | ConvertTo-Json -Compress))`, 'module-bootstrap', `
$PSModuleAutoLoadingPreference = 'None'
function Get-Command { throw 'fixture_implicit_command_discovery_forbidden' }
`);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  const { utilityPath, managementPath, safePath, ...actual } = JSON.parse(result.stdout);
  assert.equal(utilityPath.toLowerCase(), path.join(path.dirname(powershell),
    'Modules/Microsoft.PowerShell.Utility/Microsoft.PowerShell.Utility.psd1').toLowerCase());
  assert.equal(managementPath.toLowerCase(), path.join(path.dirname(powershell),
    'Modules/Microsoft.PowerShell.Management/Microsoft.PowerShell.Management.psd1').toLowerCase());
  // PowerShell expands 8.3 temporary-directory aliases in FileInfo.FullName.
  assert.equal(fs.realpathSync.native(safePath).toLowerCase(),
    fs.realpathSync.native(path.join(root, 'harness.ps1')).toLowerCase());
  assert.deepEqual(actual, {
    utilityLoaded: true, managementLoaded: true, autoload: 'None',
    hash: createHash('sha256').update('fixture').digest('hex').toUpperCase(),
    jsonValue: 'fixture', safePathExists: true, discoveryBlocked: true,
  });
  const milestones = fs.readFileSync(path.join(root, 'milestones.txt'), 'utf8').trim().split(/\r?\n/);
  assert.deepEqual(milestones.map(line => line.split('=')[0]), [
    'entry', 'utility-import-start', 'utility-imported', 'management-import-start', 'management-imported',
    'autoload-restored', 'body-start',
  ]);
  assert.ok(milestones.every(line => /^[a-z-]+=\d+$/.test(line)));
});

function loadFunctions(names) {
  return `
$source = [IO.File]::ReadAllText(${quote(installer)})
Write-FixtureMilestone 'source-read'
$tokens = $null; $errors = $null
$ast = [Management.Automation.Language.Parser]::ParseInput($source, [ref]$tokens, [ref]$errors)
if ($errors.Count) { throw 'installer_parse_failed' }
Write-FixtureMilestone 'source-parsed'
$definitions = @($ast.FindAll({ param($node)
    $node -is [Management.Automation.Language.FunctionDefinitionAst]
}, $true))
Write-FixtureMilestone 'definitions-found'
foreach ($name in @(${names.map(quote).join(', ')})) {
    $definition = @($definitions | Where-Object { $_.Name -ceq $name })
    if ($definition.Count -ne 1) { throw 'fixture_definition_invalid' }
    . ([scriptblock]::Create($definition[0].Extent.Text))
}
Write-FixtureMilestone 'functions-loaded'
`;
}

for (const code of codes) {
  test(`installer preserves exact bounded diagnostic ${code}`, windows, async t => {
    const root = fixture(t);
    const payload = path.join(root, 'bin.mjs');
    fs.writeFileSync(payload, `process.stdout.write(${JSON.stringify(JSON.stringify({ ok: false, error: code }))}); process.exit(7);`);
    const result = await runPowerShell(t, root, `${loadFunctions([
      'Get-InstallFailureCode', 'Get-BootstrapFailureCode', 'Invoke-Bootstrap',
    ])}
$json = ${quote(JSON.stringify({ ok: false, error: code }))}
$script:acNode = ${quote(process.execPath)}
$script:acPayloadRoot = ${quote(root)}
Write-FixtureMilestone 'bootstrap-start'
try { $null = Invoke-Bootstrap @('verify'); throw 'fixture_expected_failure' }
catch { $invoked = Get-InstallFailureCode $_.Exception.Message }
Write-FixtureMilestone 'bootstrap-finished'
[Console]::WriteLine((@{
    direct = (Get-InstallFailureCode ${quote(code)})
    bootstrap = (Get-BootstrapFailureCode $json 7)
    invoked = $invoked
} | ConvertTo-Json -Compress))`, 'diagnostic');
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');
    assert.deepEqual(JSON.parse(result.stdout), { direct: code, bootstrap: code, invoked: code });
  });
}

test('installer diagnostics redact unknown strings and reject non-exact failure envelopes', windows, async t => {
  const root = fixture(t);
  const privateText = 'C:\\private\\runtime-key.txt synthetic-secret-value';
  const messages = ['', privateText, 'browser_wake_future_error', 'manager_operation_future_error',
    ...codes.flatMap(code => [code.toUpperCase(), ` ${code}`, `${code}\n`, `${code}: ${privateText}`])];
  const envelopes = [
    privateText, 'x'.repeat(65537), 'not json',
    ...messages.map(error => JSON.stringify({ ok: false, error })),
    ...codes.flatMap(error => [
      JSON.stringify({ ok: true, error }), JSON.stringify({ ok: 0, error }),
      JSON.stringify({ ok: false, error, secret: privateText }),
      JSON.stringify({ ok: false, error: [error] }), JSON.stringify([{ ok: false, error }]),
      JSON.stringify({ ok: false }),
    ]),
  ];
  fs.writeFileSync(path.join(root, 'invalid.json'), JSON.stringify({ messages, envelopes }));
  const result = await runPowerShell(t, root, `${loadFunctions(['Get-InstallFailureCode', 'Get-BootstrapFailureCode'])}
$cases = [IO.File]::ReadAllText(${quote(path.join(root, 'invalid.json'))}) | ConvertFrom-Json
[Console]::WriteLine((@{
    direct = @($cases.messages | ForEach-Object { Get-InstallFailureCode $_ })
    bootstrap = @($cases.envelopes | ForEach-Object { Get-BootstrapFailureCode $_ 7 })
} | ConvertTo-Json -Compress))`, 'redaction');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  const actual = JSON.parse(result.stdout);
  assert.deepEqual(actual.direct, messages.map(() => 'local_install_failed'));
  assert.deepEqual(actual.bootstrap, envelopes.map(() => 'bootstrap_failed_exit_7'));
  assert.equal(result.stdout.includes(privateText), false);
});

function uninstallOutput(installDir) {
  return {
    ok: true, dryRun: true,
    plan: {
      format: 'agent-continue-uninstall-plan', version: 1, os: 'windows', installRoot: installDir,
      owned: false, keepData: false,
      paths: { manifest: installDir + '\\native-host.json', launcher: installDir + '\\native-launcher.exe',
        host: installDir + '\\app\\device-native-host.mjs', state: installDir + '\\state' },
      steps: [
        ['disable-autostart', 'user-autostart-remove', 'pending'],
        ['stop-runtime', 'process-stop-owned', 'pending'],
        ['unregister', 'registry-remove-current-user', 'satisfied'],
        ['remove-files', 'write-files-remove', 'satisfied'],
      ].map(([id, action, state]) => ({ id, action, state, title: id, detail: '' })),
    },
  };
}

// Execute the real wrapper flow and portable-cache validator. Only OS discovery,
// the synthetic archive's pinned digest/version, and bootstrap execution are mocked.
async function runAction(t, { action, pathNode = 'missing', cache = 'valid', explicit = false, tamperEntry = false }) {
  const root = fixture(t);
  const local = path.join(root, 'local');
  fs.mkdirSync(local);
  const installDir = path.join(local, 'must-not-install');
  const stem = 'node-v22.23.4-win-x64';
  const cacheRoot = path.join(local, 'AgentContinueToolchain');
  const destination = path.join(cacheRoot, stem);
  const archive = destination + '.zip';
  const portable = path.join(destination, 'node.exe');
  const discovered = path.join(root, 'path-node.cmd');
  if (pathNode !== 'missing') {
    const version = { compatible: 'v24.0.0', old: 'v20.0.0', unreadable: 'not-a-version' }[pathNode];
    fs.writeFileSync(discovered, `@echo off\r\necho ${version}\r\nexit /b 0\r\n`);
  }
  if (cache !== 'missing') {
    fs.mkdirSync(destination, { recursive: true });
    fs.writeFileSync(portable, 'synthetic-node-not-executable');
  }
  const traceFile = path.join(root, 'trace.jsonl');
  const config = {
    root, local, installDir, stem, cacheRoot, destination, archive, portable, discovered,
    pathNode, cache, traceFile,
    outputs: {
      verify: JSON.stringify({ ok: true, fixture: true }),
      status: JSON.stringify({ format: 'agent-continue-registration-status', installed: false, registered: 'not-registered' }),
      uninstall: JSON.stringify(uninstallOutput(installDir)),
    },
  };
  fs.writeFileSync(path.join(root, 'scenario.json'), JSON.stringify(config));
  fs.writeFileSync(path.join(root, 'bin.mjs'), '// Never executed: bootstrap is a fixture boundary.\n');
  pinFixtureEntry(root);
  if (tamperEntry) fs.appendFileSync(path.join(root, 'bin.mjs'), '// changed after pinning\n');
  const args = `-${action} -InstallDir ${quote(installDir)}`
    + (explicit ? ` -NodePath ${quote(discovered)}` : '');
  const result = await runPowerShell(t, root, `${loadFunctions([])}
$global:scenario = [IO.File]::ReadAllText(${quote(path.join(root, 'scenario.json'))}) | ConvertFrom-Json
function Write-Trace($Value) {
    [IO.File]::AppendAllText($global:scenario.traceFile, ($Value | ConvertTo-Json -Compress -Depth 8) + [Environment]::NewLine)
}
function Invoke-WebRequest { Write-Trace @{ kind = 'forbidden-network' }; throw 'fixture_network_forbidden' }
function Expand-Archive { Write-Trace @{ kind = 'forbidden-extraction' }; throw 'fixture_extraction_forbidden' }
function Start-Process { Write-Trace @{ kind = 'forbidden-launch' }; throw 'fixture_launch_forbidden' }
function Get-Command($Name, $CommandType, [switch]$All, $ErrorAction) {
    Write-Trace @{ kind = 'discovery'; names = @($Name) }
    if ($global:scenario.pathNode -ceq 'unexpected') { throw 'synthetic-secret-resolution-error' }
    if ($global:scenario.pathNode -ceq 'missing') { return }
    if (@($Name).Count -eq 1 -and $Name -cne $global:scenario.discovered) { throw 'fixture_discovery_invalid' }
    return [pscustomobject]@{ Source = $global:scenario.discovered }
}
if ($global:scenario.cache -cnotin @('missing', 'incomplete')) {
    Add-Type -AssemblyName System.IO.Compression
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zipStage = Join-Path $global:scenario.root 'fixture.zip'
    $zip = [IO.Compression.ZipFile]::Open($zipStage, [IO.Compression.ZipArchiveMode]::Create)
    try {
        $entry = $zip.CreateEntry($global:scenario.stem + '/node.exe')
        $stream = $entry.Open()
        try {
            $bytes = [IO.File]::ReadAllBytes($global:scenario.portable)
            $stream.Write($bytes, 0, $bytes.Length)
        } finally { $stream.Dispose() }
    } finally { $zip.Dispose() }
    [IO.File]::Move($zipStage, $global:scenario.archive)
    if ($global:scenario.cache -ceq 'tampered') { [IO.File]::AppendAllText($global:scenario.portable, 'tampered') }
}
$replacements = @{}
$version = @($definitions | Where-Object { $_.Name -ceq 'Get-NodeVersion' })
if ($version.Count -ne 1) { throw 'fixture_definition_invalid' }
$replacements['Get-NodeVersion'] = $version[0].Extent.Text.Replace('function Get-NodeVersion', 'function Get-FixtureNodeVersion') + @'

function Get-FileHash($LiteralPath, $Algorithm) {
    if ($LiteralPath -ceq $global:scenario.archive -and $global:scenario.cache -cne 'bad-archive') {
        Write-Trace @{ kind = 'archive-pin'; path = $LiteralPath }
        return [pscustomobject]@{ Hash = 'cbc74b5e0982c9dbb41525fd8fb5dcd32fbee237863f7829072f4639a1ce5f20' }
    }
    Microsoft.PowerShell.Utility\\Get-FileHash -LiteralPath $LiteralPath -Algorithm $Algorithm
}

function Get-NodeVersion([string]$Executable) {
    if ($Executable -ceq $global:scenario.portable) {
        Write-Trace @{ kind = 'portable-version'; path = $Executable }
        return '22.23.4'
    }
    return Get-FixtureNodeVersion $Executable
}
'@
$replacements['Invoke-Bootstrap'] = @'
function Invoke-Bootstrap([string[]]$Arguments) {
    Write-Trace @{ kind = 'bootstrap'; node = $script:acNode; arguments = $Arguments }
    if ($Arguments[0] -cnotin @('verify', 'status', 'uninstall')) { throw 'fixture_action_forbidden' }
    return $global:scenario.outputs.($Arguments[0])
}
'@
foreach ($name in $replacements.Keys) {
    if (@($definitions | Where-Object { $_.Name -ceq $name }).Count -ne 1) { throw 'fixture_definition_invalid' }
}
foreach ($definition in ($definitions | Where-Object { $replacements.ContainsKey($_.Name) } |
    Sort-Object { $_.Extent.StartOffset } -Descending)) {
    $source = $source.Remove($definition.Extent.StartOffset,
        $definition.Extent.EndOffset - $definition.Extent.StartOffset).Insert(
        $definition.Extent.StartOffset, $replacements[$definition.Name])
}
$copy = Join-Path $global:scenario.root 'install.ps1'
[IO.File]::WriteAllText($copy, $source)
function Get-FixtureCacheSnapshot {
    $rows = @(Get-ChildItem -LiteralPath $global:scenario.local -Recurse -Force | ForEach-Object {
        @{ path = $_.FullName; length = $(if ($_ -is [IO.FileInfo]) { $_.Length } else { 0 }); ticks = $(if ($_ -is [IO.FileInfo]) { $_.LastWriteTimeUtc.Ticks } else { 0 })
           hash = $(if ($_ -is [IO.FileInfo]) { (Microsoft.PowerShell.Utility\\Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash } else { '' }) }
    })
    return (ConvertTo-Json -InputObject $rows -Compress -Depth 8)
}
[IO.File]::WriteAllText((Join-Path $global:scenario.root 'before.json'), (Get-FixtureCacheSnapshot))
Write-FixtureMilestone 'wrapper-start'
try {
    & $copy ${args}
    $wrapperExit = $LASTEXITCODE
} finally {
    # The wrapper can exit nonzero; read back in this child, not another cold host.
    [IO.File]::WriteAllText((Join-Path $global:scenario.root 'after.json'), (Get-FixtureCacheSnapshot))
    Write-FixtureMilestone 'cache-readback-finished'
}
exit $wrapperExit
`, 'wrapper');
  assert.ok(fs.existsSync(path.join(root, 'before.json')), result.stderr || 'fixture setup did not finish');
  assert.ok(fs.existsSync(path.join(root, 'after.json')), result.stderr || 'fixture readback did not finish');
  const readback = name => JSON.parse(fs.readFileSync(path.join(root, name), 'utf8'));
  assert.deepEqual(readback('after.json'), readback('before.json'), 'inspection must not modify the fixture cache or installation');
  const trace = fs.existsSync(traceFile)
    ? fs.readFileSync(traceFile, 'utf8').trim().split(/\r?\n/).map(line => JSON.parse(line)) : [];
  assert.equal(trace.some(row => row.kind.startsWith('forbidden-')), false);
  assert.equal(fs.existsSync(installDir), false);
  return { result, trace, portable, discovered };
}

test('read-only installer still rejects a changed entry despite a synthetic digest list', windows, async t => {
  const { result, trace } = await runAction(t, { action: 'Verify', tamperEntry: true });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr.trim(), 'agent_continue_install_failed: payload_digest_mismatch');
  assert.equal(trace.some(row => row.kind === 'bootstrap'), false);
});

for (const action of ['Verify', 'Uninstall']) {
  for (const pathNode of ['missing', 'old', 'unreadable']) {
    test(`${action} reuses validated portable Node when PATH Node is ${pathNode}`, windows, async t => {
      const { result, trace, portable } = await runAction(t, { action, pathNode });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stderr, '');
      const receipt = JSON.parse(result.stdout);
      assert.equal(receipt.ok, true);
      assert.equal(receipt.action, action.toLowerCase());
      assert.equal(receipt.node, '22.23.4');
      if (action === 'Uninstall') assert.equal(receipt.dryRun, true);
      assert.ok(trace.some(row => row.kind === 'archive-pin'));
      assert.ok(trace.some(row => row.kind === 'portable-version'));
      const bootstrap = trace.filter(row => row.kind === 'bootstrap');
      assert.deepEqual(bootstrap.map(row => row.arguments[0]), action === 'Verify' ? ['verify'] : ['status', 'uninstall']);
      assert.ok(bootstrap.every(row => row.node === portable));
    });
  }

  for (const [cache, expected] of [
    ['missing', 'node_not_found'], ['incomplete', 'node_not_found'],
    ['bad-archive', 'node_archive_digest_mismatch'], ['tampered', 'node_provision_existing_invalid'],
  ]) {
    test(`${action} fails closed with ${cache} portable cache without provisioning`, windows, async t => {
      const { result, trace } = await runAction(t, { action, cache });
      assert.equal(result.status, 1);
      assert.equal(result.stdout, '');
      assert.equal(result.stderr.trim(), `agent_continue_install_failed: ${expected}`);
      assert.equal(trace.some(row => row.kind === 'bootstrap'), false);
    });
  }

  for (const [pathNode, expected] of [
    ['missing', 'node_not_found'], ['old', 'node_version_too_old'], ['unreadable', 'node_version_unreadable'],
  ]) {
    test(`${action} keeps explicit ${pathNode} NodePath strict despite valid portable cache`, windows, async t => {
      const { result, trace } = await runAction(t, { action, pathNode, explicit: true });
      assert.equal(result.status, 1);
      assert.equal(result.stdout, '');
      assert.equal(result.stderr.trim(), `agent_continue_install_failed: ${expected}`);
      assert.equal(trace.some(row => ['archive-pin', 'portable-version', 'bootstrap'].includes(row.kind)), false);
    });
  }

  test(`${action} prefers compatible PATH Node without inspecting portable cache`, windows, async t => {
    const { result, trace, discovered } = await runAction(t, { action, pathNode: 'compatible', cache: 'bad-archive' });
    assert.equal(result.status, 0, result.stderr + JSON.stringify(trace));
    assert.equal(JSON.parse(result.stdout).node, '24.0.0');
    assert.equal(trace.some(row => ['archive-pin', 'portable-version'].includes(row.kind)), false);
    assert.ok(trace.filter(row => row.kind === 'bootstrap').every(row => row.node === discovered));
  });

  test(`${action} does not retry unexpected discovery failures and redacts their text`, windows, async t => {
    const { result, trace } = await runAction(t, { action, pathNode: 'unexpected' });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr.trim(), 'agent_continue_install_failed: local_install_failed');
    assert.equal(trace.some(row => ['archive-pin', 'portable-version', 'bootstrap'].includes(row.kind)), false);
  });
}

test('standalone portable reuse with no cache is read-only and offline', windows, async t => {
  const root = fixture(t);
  const local = path.join(root, 'local');
  fs.mkdirSync(local);
  const before = snapshot(local);
  const result = await runPowerShell(t, root, `${loadFunctions(['Install-PortableNode'])}
$script:acArch = 'x64'; $InstallLocal = $false; $Consent = ''; $NodePath = ''
function Invoke-WebRequest { throw 'fixture_network_forbidden' }
try { $null = Install-PortableNode -ReuseOnly; throw 'fixture_expected_failure' }
catch { [Console]::WriteLine($_.Exception.Message) }`, 'portable-reuse');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), 'node_not_found');
  assert.equal(result.stderr, '');
  assert.deepEqual(snapshot(local), before);
});

test('isolated Node preparation rejects invalid input without creating an install or cache', windows, async t => {
  const root = fixture(t);
  const nodeZip = path.join(root, 'not-node.zip');
  fs.writeFileSync(nodeZip, 'wrong archive');
  const result = await runPowerShell(t, root, String.raw`
$local = Join-Path ${quote(root)} 'local [cache]'
$env:LOCALAPPDATA = $local
$target = Join-Path $local 'planned [install]'
$argsForPrepare = @{
    PrepareIsolatedNode = $true; Consent = 'accept-install'; InstallDir = $target;
    PortableNodeArchive = ${quote(nodeZip)}
}
& ${quote(installer)} @argsForPrepare -Verify
if ($LASTEXITCODE -ne 1) { throw 'expected_mode_failure' }
& ${quote(installer)} @argsForPrepare -Arch ia32
if ($LASTEXITCODE -ne 1) { throw 'expected_architecture_failure' }
& ${quote(installer)} @argsForPrepare
if ($LASTEXITCODE -ne 1) { throw 'expected_digest_failure' }
exit 0`, 'isolated-node-refusal');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '');
  assert.deepEqual(result.stderr.trim().split(/\r?\n/), [
    'agent_continue_install_failed: invalid_isolated_node_arguments',
    'agent_continue_install_failed: unsupported_architecture',
    'agent_continue_install_failed: node_archive_digest_mismatch',
  ]);
  assert.equal(fs.existsSync(path.join(root, 'local [cache]')), false);
});

const isolatedNodeArchive = process.env.AGENT_CONTINUE_TEST_NODE_X64_ZIP;
const fixtureTunnel = 'tunnel_' + 'a'.repeat(32);
test('pinned offline Node ZIP yields distinct working interpreters without installing', {
  ...windows, skip: windows.skip || !isolatedNodeArchive, timeout: 120000,
}, async t => {
  const root = fixture(t);
  const localArchive = path.join(root, 'pinned-node.zip');
  fs.copyFileSync(isolatedNodeArchive, localArchive);
  const result = await runPowerShell(t, root, String.raw`
$env:LOCALAPPDATA = Join-Path ${quote(root)} 'local [cache]'
$before = $env:PATH
function Invoke-WebRequest { throw 'fixture_network_forbidden' }
foreach ($scope in @('planned [A]', 'planned [B]')) {
    $target = Join-Path $env:LOCALAPPDATA $scope
    $console = [Console]::Out
    $capture = [IO.StringWriter]::new()
    [Console]::SetOut($capture)
    try { & ${quote(installer)} -PrepareIsolatedNode -Consent accept-install -InstallDir $target -PortableNodeArchive ${quote(localArchive)} }
    finally { [Console]::SetOut($console) }
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    $receipt = $capture.ToString().Trim()
    $capture.Dispose()
    $row = $receipt | ConvertFrom-Json
    if (Test-Path -LiteralPath $target) { throw 'unexpected_install' }
    $actual = & $row.nodePath -p 'process.execPath'
    if ($LASTEXITCODE -ne 0 -or $actual -cne $row.nodePath) { throw 'wrong_interpreter' }
    $receipt
}
if ($env:PATH -cne $before) { throw 'unexpected_path_change' }
exit 0`, 'isolated-node-pinned-archive', '', 110000);
  assert.equal(result.status, 0, result.stderr);
  const receipts = result.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
  assert.equal(receipts.length, 2);
  for (const { nodePath, ...receipt } of receipts) {
    assert.match(path.relative(path.join(root, 'local [cache]'), nodePath).replaceAll('\\', '/'),
      /^AgentContinueToolchain\/install-[a-f0-9]{64}\/node-v22\.23\.4-win-x64\/node\.exe$/);
    assert.deepEqual(receipt, {
      ok: true, action: 'prepare-isolated-node', nodeVersion: '22.23.4', installed: false,
      registered: false, activated: false, systemPathChanged: false,
    });
  }
  assert.notEqual(receipts[0].nodePath, receipts[1].nodePath);
});

test('fresh browser install can dispatch through its tailored runtime in one invocation', {
  ...windows, skip: windows.skip || !isolatedNodeArchive, timeout: 75000,
}, async t => {
  const root = fixture(t), copy = path.join(root, 'install.ps1');
  const target = path.join(root, 'new site [test]'), archive = path.join(root, 'node.zip');
  const request = path.join(root, 'request.json');
  const runtimeKeyFile = path.join(root, 'fixture-key.txt');
  fs.copyFileSync(installer, copy);
  fs.copyFileSync(isolatedNodeArchive, archive);
  fs.writeFileSync(runtimeKeyFile, 'test-placeholder-not-a-credential');
  fs.writeFileSync(request, JSON.stringify({ format: 'agent-continue-device-setup', version: 1,
    target: 'windows', extensionId: 'b'.repeat(32), nativeHost: 'com.agentcontinue.device_control' }));
  fs.writeFileSync(path.join(root, 'bin.mjs'), `console.log(JSON.stringify({
    args: process.argv.slice(2), executable: process.execPath,
    options: process.env.NODE_OPTIONS ?? null, searchPath: process.env.NODE_PATH ?? null,
  }));\n`);
  pinFixtureEntry(root);
  const result = await runPowerShell(t, root, `
$env:NODE_OPTIONS='--agentcontinue-fixture-invalid-option'
$env:NODE_PATH='fixture-path'
function Invoke-WebRequest { throw 'fixture_network_forbidden' }
& ${quote(copy)} -InstallLocal -BrowserManaged -Consent accept-install -InstallDir ${quote(target)} -SetupRequest ${quote(request)} -PortableNodeArchive ${quote(archive)} -TunnelId ${quote(fixtureTunnel)} -RuntimeKeyFile ${quote(runtimeKeyFile)}
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
if ($env:NODE_OPTIONS -cne '--agentcontinue-fixture-invalid-option' -or $env:NODE_PATH -cne 'fixture-path') {
    throw 'caller_environment_not_restored'
}
exit 0`, 'browser-local-pinned-archive', '', 65000);
  assert.equal(result.status, 0, result.stderr);
  const receipt = JSON.parse(result.stdout);
  assert.deepEqual(receipt.args, ['install-local', '--install-dir', target, '--consent', 'accept-install',
    '--setup-request', request, '--tunnel-id', fixtureTunnel, '--runtime-key-file', runtimeKeyFile, '--browser-managed', 'true']);
  assert.match(path.relative(path.join(root, 'local'), receipt.executable).replaceAll('\\','/'),
    /^AgentContinueToolchain\/install-[a-f0-9]{64}\/node-v22\.23\.4-win-x64\/node\.exe$/);
  assert.equal(receipt.isolatedNodePath, receipt.executable);
  assert.equal(receipt.options, null);
  assert.equal(receipt.searchPath, null);
  assert.equal(fs.existsSync(target), false, 'bootstrap fixture must not install or register anything');
});

test('browser install does not prepare offline Node for an existing destination or unverified payload', windows, async t => {
  const root = fixture(t), copy = path.join(root, 'install.ps1'), target = path.join(root, 'existing');
  const request = path.join(root, 'request.json'), archive = path.join(root, 'invalid.zip');
  const runtimeKeyFile = path.join(root, 'fixture-key.txt');
  fs.copyFileSync(installer, copy);
  fs.mkdirSync(target);
  fs.writeFileSync(path.join(target, 'already-installed.txt'), 'preserve');
  fs.writeFileSync(runtimeKeyFile, 'test-placeholder-not-a-credential');
  fs.writeFileSync(request, JSON.stringify({ format: 'agent-continue-device-setup', version: 1,
    target: 'windows', extensionId: 'b'.repeat(32), nativeHost: 'com.agentcontinue.device_control' }));
  fs.writeFileSync(archive, 'not a Node archive');
  fs.writeFileSync(path.join(root, 'bin.mjs'), 'throw new Error("unexpected-bootstrap");\n');
  const result = await runPowerShell(t, root, `
$setup = @{InstallLocal=$true;BrowserManaged=$true;Consent='accept-install';SetupRequest=${quote(request)};PortableNodeArchive=${quote(archive)};TunnelId=${quote(fixtureTunnel)};RuntimeKeyFile=${quote(runtimeKeyFile)}}
& ${quote(copy)} @setup -InstallDir ${quote(target)}
if ($LASTEXITCODE -ne 1) { throw 'expected_destination_rejection' }
& ${quote(copy)} @setup -InstallDir ${quote(path.join(root, 'destination-not-created'))}
if ($LASTEXITCODE -ne 1) { throw 'expected_payload_rejection' }
exit 0`, 'browser-local-archive-refusals');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '');
  assert.deepEqual(result.stderr.trim().split(/\r?\n/), [
    'agent_continue_install_failed: destination_exists',
    'agent_continue_install_failed: payload_integrity_unverified',
  ]);
  assert.equal(fs.readFileSync(path.join(target, 'already-installed.txt'), 'utf8'), 'preserve');
  assert.equal(fs.existsSync(path.join(root, 'local')), false);
});

test('browser-managed installer observation uses its own closed read-only PowerShell dispatch', windows, async t => {
  const root = fixture(t), copy = path.join(root, 'install.ps1'), target = path.join(root, 'must-not-install');
  fs.copyFileSync(installer, copy);
  fs.writeFileSync(path.join(root, 'bin.mjs'), 'console.log(JSON.stringify({fixture:true,args:process.argv.slice(2)}));\n');
  pinFixtureEntry(root);
  const result = await runPowerShell(t, root, `
$env:NODE_OPTIONS='--agentcontinue-fixture-invalid-option'
& ${quote(copy)} -DeviceAction browser-installer-status -InstallDir ${quote(target)} -NodePath ${quote(process.execPath)}
if ($env:NODE_OPTIONS -cne '--agentcontinue-fixture-invalid-option') { throw 'caller_environment_not_restored' }
exit $LASTEXITCODE`, 'browser-status');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.deepEqual(JSON.parse(result.stdout), { fixture: true, args: ['browser-install-status', '--install-dir', target] });
  assert.equal(fs.existsSync(target), false);
  assert.equal(fs.existsSync(path.join(root, 'local')), false);
});

test('browser-managed installer observation pins a supplied Chrome extension ID', windows, async t => {
  const root = fixture(t), copy = path.join(root, 'install.ps1'), target = path.join(root, 'must-not-install');
  const extensionId = 'b'.repeat(32);
  fs.copyFileSync(installer, copy);
  fs.writeFileSync(path.join(root, 'bin.mjs'), 'console.log(JSON.stringify(process.argv.slice(2)));\n');
  pinFixtureEntry(root);
  const result = await runPowerShell(t, root, `
& ${quote(copy)} -DeviceAction browser-installer-status -InstallDir ${quote(target)} -NodePath ${quote(process.execPath)} -ExtensionId ${quote(extensionId)}
exit $LASTEXITCODE`, 'browser-status-pinned');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.deepEqual(JSON.parse(result.stdout), ['browser-install-status', '--install-dir', target, '--extension-id', extensionId]);
  assert.equal(fs.existsSync(target), false);
});

test('browser-managed installer observation rejects an invalid extension ID before Node dispatch', windows, async t => {
  const root = fixture(t), copy = path.join(root, 'install.ps1');
  fs.copyFileSync(installer, copy);
  fs.writeFileSync(path.join(root, 'bin.mjs'), 'console.log("unexpected-node-dispatch");\n');
  pinFixtureEntry(root);
  const result = await runPowerShell(t, root, `
& ${quote(copy)} -DeviceAction browser-installer-status -NodePath ${quote(process.execPath)} -ExtensionId 'invalid-id'
exit $LASTEXITCODE`, 'browser-status-invalid-id');
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr.trim(), 'agent_continue_install_failed: invalid_extension_id');
});

for (const flags of ['-OperationId aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '-Apply', '-Consent accept-control']) {
  test(`browser-managed installer observation refuses ${flags.split(' ')[0]} before Node dispatch`, windows, async t => {
    const root = fixture(t), copy = path.join(root, 'install.ps1');
    fs.copyFileSync(installer, copy);
    fs.writeFileSync(path.join(root, 'bin.mjs'), 'console.log("unexpected-node-dispatch");\n');
    const result = await runPowerShell(t, root, `
& ${quote(copy)} -DeviceAction browser-installer-status -NodePath ${quote(process.execPath)} ${flags}
exit $LASTEXITCODE`, `browser-refusal-${flags.split(' ')[0]}`);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr.trim(), 'agent_continue_install_failed: invalid_manager_arguments');
  });
}

test('installer pins the guided loopback preload digest and strips combined, tampered, smuggled, or unscoped preloads', windows, async t => {
  const preloadFile = fileURLToPath(new URL('../native/desktop-commander/test-fixtures/guided-loopback-preload.mjs', import.meta.url));
  const preloadDigest = createHash('sha256').update(fs.readFileSync(preloadFile)).digest('hex');
  const ps1Source = fs.readFileSync(installer, 'utf8');
  const pinMatch = /\$pinnedLoopbackPreloadSha256\s*=\s*'([a-f0-9]{64})'/.exec(ps1Source);
  assert.ok(pinMatch, 'install.ps1 must pin guided-loopback-preload.mjs SHA-256');
  assert.equal(pinMatch[1], preloadDigest);

  const root = fixture(t);
  const guidedRoot = path.join(root, 'agentcontinue-tunnel-preload');
  const sourcePkg = path.join(guidedRoot, 'package');
  const combinedPkg = path.join(guidedRoot, 'combined');
  const installTarget = path.join(guidedRoot, 'install');
  fs.mkdirSync(sourcePkg, { recursive: true });
  fs.mkdirSync(combinedPkg, { recursive: true });

  // 1. Source-only stamped install.ps1 (acReleaseTag set, acAdministratorInstallerSha256 empty)
  const sourcePs1 = path.join(sourcePkg, 'install.ps1');
  fs.writeFileSync(sourcePs1, ps1Source.replace("$script:acReleaseTag = ''", "$script:acReleaseTag = 'v3.7.1'"));
  fs.writeFileSync(path.join(sourcePkg, 'bin.mjs'), 'console.log(JSON.stringify({ options: process.env.NODE_OPTIONS ?? null }));\n');
  pinFixtureEntry(sourcePkg);

  // 2. Combined-release stamped install.ps1 (acAdministratorInstallerSha256 populated)
  const combinedPs1 = path.join(combinedPkg, 'install.ps1');
  fs.writeFileSync(combinedPs1, ps1Source
    .replace("$script:acReleaseTag = ''", "$script:acReleaseTag = 'v3.7.1'")
    .replace("$script:acAdministratorInstallerSha256 = ''", `$script:acAdministratorInstallerSha256 = '${'a'.repeat(64)}'`));
  fs.writeFileSync(path.join(combinedPkg, 'bin.mjs'), 'console.log(JSON.stringify({ options: process.env.NODE_OPTIONS ?? null }));\n');
  pinFixtureEntry(combinedPkg);

  // 3. Tampered preload fixture + whitespace-smuggled directory path containing genuine bytes
  const fakeDir = path.join(root, 'test-fixtures');
  const fakePreload = path.join(fakeDir, 'guided-loopback-preload.mjs');
  fs.mkdirSync(fakeDir, { recursive: true });
  fs.writeFileSync(fakePreload, '// tampered preload fixture\n');
  const smuggleDir = path.join(root, 'pwn.mjs --title=x', 'test-fixtures');
  const smugglePreload = path.join(smuggleDir, 'guided-loopback-preload.mjs');
  fs.mkdirSync(smuggleDir, { recursive: true });
  fs.copyFileSync(preloadFile, smugglePreload);

  const { pathToFileURL } = await import('node:url');
  const realUrl = pathToFileURL(preloadFile).href;
  const fakeUrl = pathToFileURL(fakePreload).href;
  const smuggleRawUrl = 'file:///' + smugglePreload.replaceAll('\\', '/');
  const archiveStub = path.join(guidedRoot, 'release.zip');
  const cacheStub = path.join(guidedRoot, 'npm-cache');

  const result = await runPowerShell(t, root, `
$env:AC_GUIDED_ROOT=${quote(guidedRoot)}
$env:AC_GUIDED_INSTALL=${quote(installTarget)}
$env:AC_GUIDED_ARCHIVE=${quote(archiveStub)}
$env:AC_GUIDED_NPM_CACHE=${quote(cacheStub)}
$env:AC_GUIDED_ORIGIN='http://127.0.0.1:43210'

$env:NODE_OPTIONS='--import=${realUrl}'
$allowed = (& ${quote(sourcePs1)} -DeviceAction browser-installer-status -InstallDir ${quote(installTarget)} -NodePath ${quote(process.execPath)})
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
if ($env:NODE_OPTIONS -cne '--import=${realUrl}') { throw 'caller_env_not_restored_allowed' }

$combined = (& ${quote(combinedPs1)} -DeviceAction browser-installer-status -InstallDir ${quote(installTarget)} -NodePath ${quote(process.execPath)})
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
if ($env:NODE_OPTIONS -cne '--import=${realUrl}') { throw 'caller_env_not_restored_combined' }

$env:NODE_OPTIONS='--import=${smuggleRawUrl}'
$smuggled = (& ${quote(sourcePs1)} -DeviceAction browser-installer-status -InstallDir ${quote(installTarget)} -NodePath ${quote(process.execPath)})
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
if ($env:NODE_OPTIONS -cne '--import=${smuggleRawUrl}') { throw 'caller_env_not_restored_smuggled' }

$env:NODE_OPTIONS='--import=${fakeUrl}'
$tampered = (& ${quote(sourcePs1)} -DeviceAction browser-installer-status -InstallDir ${quote(installTarget)} -NodePath ${quote(process.execPath)})
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
if ($env:NODE_OPTIONS -cne '--import=${fakeUrl}') { throw 'caller_env_not_restored_tampered' }

$env:AC_GUIDED_ORIGIN=''
$env:NODE_OPTIONS='--import=${realUrl}'
$unscoped = (& ${quote(sourcePs1)} -DeviceAction browser-installer-status -InstallDir ${quote(installTarget)} -NodePath ${quote(process.execPath)})
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
if ($env:NODE_OPTIONS -cne '--import=${realUrl}') { throw 'caller_env_not_restored_unscoped' }

@{
  allowed = ($allowed | ConvertFrom-Json).options
  combined = ($combined | ConvertFrom-Json).options
  smuggled = ($smuggled | ConvertFrom-Json).options
  tampered = ($tampered | ConvertFrom-Json).options
  unscoped = ($unscoped | ConvertFrom-Json).options
} | ConvertTo-Json -Compress
exit 0`, 'preload-pin-matrix');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    allowed: `--import=${realUrl}`,
    combined: null,
    smuggled: null,
    tampered: null,
    unscoped: null,
  });
});
