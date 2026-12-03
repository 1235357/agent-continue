import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  OFFICIAL_STARTUP_TASK,
  buildOfficialStartupTask,
  buildOfficialStartupEntry,
  defaultOfficialStartupEntry,
  defaultOfficialStartupState,
  officialStartupMechanism,
  officialStartupIdentityDecision,
  parseOfficialStartupEntry,
  parseOfficialStartupTask,
  readOfficialStartupRecord,
  writeOfficialStartupRecord,
} from './official-startup.mjs';
import { acquireOfficialRuntimeLock, readOfficialRuntimeBinding, readOfficialTunnelStatus } from './runtime-diagnostics.mjs';

const startupStateKeys = ['enabled', 'task', 'entry', 'mechanism', 'helper', 'profile', 'user'];
const optionKeys = ['platform', 'env', 'startupFile', 'entryFile', 'repairState', 'helperPath', 'nodePath', 'currentSid',
  'readRecord', 'readTask', 'readEntry', 'readBinding', 'readTunnel', 'readNodeDigest', 'executeTask', 'executeEntry', 'writeRecord', 'id', 'action'];
const exact = (value, keys) => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const quote = value => "'" + value.replaceAll("'", "''") + "'";
const validID = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(value);
const validDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const defaultHelperPath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'official-startup-maintenance.mjs');
const notConfigured = Object.freeze({ enabled: 'not-configured', task: 'not-observed', entry: 'not-observed',
  mechanism: 'none', helper: 'not-observed', profile: 'not-observed', user: 'not-observed' });

function runPowerShell(env, script) {
  if (process.platform !== 'win32') throw new Error('unsupported_platform');
  const systemRoot = env.SystemRoot || 'C:\\Windows';
  const powershell = path.win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const result = spawnSync(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script],
    { encoding: 'utf8', shell: false, windowsHide: true, timeout: 3000 });
  if (result.error || result.status !== 0 || typeof result.stdout !== 'string') {
    const denied = typeof result.stderr === 'string' && /Access is denied|0x80070005/i.test(result.stderr);
    throw new Error(denied ? 'task_registration_denied' : 'powershell_failed');
  }
  return result.stdout;
}

async function readCurrentSid(env) {
  const systemRoot = env.SystemRoot || 'C:\\Windows';
  const whoami = path.win32.join(systemRoot, 'System32', 'whoami.exe');
  const result = spawnSync(whoami, ['/user', '/fo', 'csv', '/nh'],
    { encoding: 'utf8', env, windowsHide: true, timeout: 3000 });
  if (result.error || result.status !== 0 || typeof result.stdout !== 'string') return null;
  const match = result.stdout.match(/^"[^"]+","(S-1-5-(?:21-\d+-\d+-\d+|\d+)-\d+)"\r?\n?$/);
  return match?.[1] ?? null;
}

async function readTask(env) {
  const script = `$tasks = @(Get-ScheduledTask -TaskPath '\\' -ErrorAction Stop | Where-Object TaskName -eq ${quote(OFFICIAL_STARTUP_TASK)}); if ($tasks.Count -eq 0) { 'null'; return }; if ($tasks.Count -ne 1) { throw 'task_identity_unknown' }; $task = $tasks[0]; $trigger = if ($task.Triggers.Count -eq 1 -and $task.Triggers[0].CimClass.CimClassName -eq 'MSFT_TaskLogonTrigger') { 'AtLogon' } else { 'Other' }; [pscustomobject]@{ taskName = $task.TaskName; execute = $task.Actions[0].Execute; arguments = $task.Actions[0].Arguments; actionCount = $task.Actions.Count; userSid = $task.Principal.UserId; logonType = [string]$task.Principal.LogonType; runLevel = [string]$task.Principal.RunLevel; trigger = $trigger; multipleInstances = [string]$task.Settings.MultipleInstances; state = [string]$task.State } | ConvertTo-Json -Compress`;
  const output = runPowerShell(env, script).trim();
  if (!output) throw new Error('invalid_task_observation');
  const value = JSON.parse(output);
  return value === null ? null : value;
}

async function readStartupEntry(env) {
  const file = defaultOfficialStartupEntry(env);
  if (!file) throw new Error('invalid_startup_entry');
  const script = `$ErrorActionPreference = 'Stop'; $path = ${quote(file)}; $folder = [Environment]::GetFolderPath([Environment+SpecialFolder]::Startup); if (-not $folder -or $folder -ine (Split-Path -Parent $path)) { throw 'startup_folder_not_verified' }; try { $attributes = [IO.File]::GetAttributes($path) } catch [IO.FileNotFoundException] { 'null'; return }; if ($attributes -band ([IO.FileAttributes]::Directory -bor [IO.FileAttributes]::ReparsePoint)) { throw 'invalid_startup_entry' }; $shell = New-Object -ComObject WScript.Shell; $entry = $shell.CreateShortcut($path); [pscustomobject]@{ targetPath = $entry.TargetPath; arguments = $entry.Arguments; workingDirectory = $entry.WorkingDirectory; windowStyle = [int]$entry.WindowStyle } | ConvertTo-Json -Compress`;
  const output = runPowerShell(env, script).trim();
  if (!output) throw new Error('invalid_startup_entry');
  const value = JSON.parse(output);
  return value === null ? null : value;
}

async function executeStartupEntry(env, action, entry) {
  const file = defaultOfficialStartupEntry(env);
  if (!file) throw new Error('invalid_startup_entry');
  let script;
  if (action === 'register') {
    script = `$ErrorActionPreference = 'Stop'; $final = ${quote(file)}; if (Test-Path -LiteralPath $final) { throw 'startup_entry_exists' }; $temp = Join-Path (Split-Path -Parent $final) ('.AgentContinue-' + [guid]::NewGuid().ToString('N') + '.lnk'); try { $shell = New-Object -ComObject WScript.Shell; $entry = $shell.CreateShortcut($temp); $entry.TargetPath = ${quote(entry.targetPath)}; $entry.Arguments = ${quote(entry.arguments)}; $entry.WorkingDirectory = ${quote(entry.workingDirectory)}; $entry.WindowStyle = ${entry.windowStyle}; $entry.Description = 'Agent Continue official runtime sign-in recovery'; $entry.Save(); [IO.File]::Move($temp, $final) } catch { if (Test-Path -LiteralPath $temp) { Remove-Item -LiteralPath $temp -Force -ErrorAction SilentlyContinue }; throw }`;
  } else if (action === 'remove') {
    script = `$ErrorActionPreference = 'Stop'; $final = ${quote(file)}; if (-not (Test-Path -LiteralPath $final)) { return }; $shell = New-Object -ComObject WScript.Shell; $entry = $shell.CreateShortcut($final); if ($entry.TargetPath -cne ${quote(entry.targetPath)} -or $entry.Arguments -cne ${quote(entry.arguments)} -or $entry.WorkingDirectory -cne ${quote(entry.workingDirectory)} -or [int]$entry.WindowStyle -ne ${entry.windowStyle}) { throw 'startup_entry_conflict' }; [IO.File]::Delete($final)`;
  } else throw new Error('invalid_startup_entry_action');
  runPowerShell(env, script);
}

async function executeTask(env, action, task) {
  const name = quote(OFFICIAL_STARTUP_TASK);
  let script;
  if (action === 'register') {
    script = `$ErrorActionPreference = 'Stop'; $action = New-ScheduledTaskAction -Execute ${quote(task.execute)} -Argument ${quote(task.arguments)}; $trigger = New-ScheduledTaskTrigger -AtLogOn; $principal = New-ScheduledTaskPrincipal -UserId ${quote(task.userSid)} -LogonType Interactive -RunLevel Limited; $settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries; Register-ScheduledTask -TaskPath '\\' -TaskName ${name} -Action $action -Trigger $trigger -Principal $principal -Settings $settings | Out-Null`;
  } else if (action === 'enable') {
    script = `Enable-ScheduledTask -TaskPath '\\' -TaskName ${name} -ErrorAction Stop | Out-Null`;
  } else if (action === 'disable') {
    script = `Disable-ScheduledTask -TaskPath '\\' -TaskName ${name} -ErrorAction Stop | Out-Null`;
  } else throw new Error('invalid_task_action');
  runPowerShell(env, script);
}

function hashFile(file, limit = 1024n * 1024n) {
  try {
    const info = fs.lstatSync(file, { bigint: true });
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1n || info.size === 0n || info.size > limit) return null;
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  } catch { return null; }
}

function readCurrentNodeDigest(savedPath) {
  try {
    const actual = fs.realpathSync.native(process.execPath).toLowerCase();
    if (!/^[a-z]:\\/i.test(savedPath) || savedPath.toLowerCase() !== actual ||
        fs.realpathSync.native(savedPath).toLowerCase() !== actual) return null;
    return hashFile(savedPath, 128n * 1024n * 1024n);
  } catch { return null; }
}

function resolveOptions(options = {}, control = false) {
  const env = process.env;
  const startupFile = defaultOfficialStartupState(env);
  const defaults = {
    platform: process.platform, env, startupFile, entryFile: defaultOfficialStartupEntry(env),
    repairState: startupFile ? path.join(path.dirname(startupFile), 'official-runtime.json') : null,
    helperPath: defaultHelperPath, nodePath: process.execPath, currentSid: null,
    readRecord: file => readOfficialStartupRecord(file),
    readTask: (env) => readTask(env), readEntry: (env) => readStartupEntry(env),
    readBinding: file => readOfficialRuntimeBinding(file),
    readTunnel: file => readOfficialTunnelStatus({ repairState: file }),
    readNodeDigest: readCurrentNodeDigest,
    executeTask: (action, task) => executeTask(process.env, action, task),
    executeEntry: (action, entry) => executeStartupEntry(process.env, action, entry),
    writeRecord: (file, value) => writeOfficialStartupRecord(file, value),
  };
  if (!options || typeof options !== 'object' || Array.isArray(options) ||
      Object.keys(options).some(key => !optionKeys.includes(key))) throw new Error('invalid_startup_options');
  const io = { ...defaults, ...options };
  if (!['win32', 'linux', 'darwin'].includes(io.platform) || !io.env || typeof io.env !== 'object' ||
      io.startupFile !== null && (typeof io.startupFile !== 'string' || !path.isAbsolute(io.startupFile)) ||
      io.entryFile !== null && (typeof io.entryFile !== 'string' || !path.isAbsolute(io.entryFile)) ||
      io.repairState !== null && (typeof io.repairState !== 'string' || !path.isAbsolute(io.repairState)) ||
      typeof io.helperPath !== 'string' || !path.isAbsolute(io.helperPath) ||
      io.nodePath !== null && typeof io.nodePath !== 'string' || io.currentSid !== null && typeof io.currentSid !== 'string' ||
      typeof io.readRecord !== 'function' || typeof io.readTask !== 'function' || typeof io.readEntry !== 'function' ||
      typeof io.readBinding !== 'function' || typeof io.readTunnel !== 'function' || typeof io.readNodeDigest !== 'function' ||
      typeof io.executeTask !== 'function' || typeof io.executeEntry !== 'function' || typeof io.writeRecord !== 'function') {
    throw new Error('invalid_startup_options');
  }
  if (control && (!validID(io.id) || !['enable', 'disable'].includes(io.action))) throw new Error('invalid_startup_control');
  return io;
}

export async function readOfficialStartupStatus(options = {}) {
  const io = resolveOptions(options);
  if (io.platform !== 'win32' || !io.startupFile) return notConfigured;
  let record;
  try { record = await io.readRecord(io.startupFile); }
  catch { return Object.freeze({ enabled: 'invalid', task: 'unknown', entry: 'unknown', mechanism: 'unknown',
    helper: 'invalid', profile: 'unknown', user: 'unknown' }); }
  if (!record) return notConfigured;
  const [task, entry, sid, binding, tunnel] = await Promise.all([
    Promise.resolve().then(() => io.readTask(io.env)).catch(() => 'unknown'),
    Promise.resolve().then(() => io.entryFile ? io.readEntry(io.env) : null).catch(() => 'unknown'),
    Promise.resolve().then(() => io.currentSid ?? readCurrentSid(io.env)).catch(() => null),
    Promise.resolve().then(() => io.readBinding(io.repairState)).catch(() => 'unknown'),
    Promise.resolve().then(() => io.readTunnel(io.repairState)).catch(() => 'unknown'),
  ]);
  let helper = 'invalid';
  if (io.helperPath === record.helperPath) {
    const helperHash = hashFile(io.helperPath);
    helper = helperHash === null ? 'missing' : helperHash === record.helperSha256 ? 'valid' : 'invalid';
  }
  const user = sid === null ? 'unknown' : sid === record.userSid ? 'current' : 'mismatch';
  const profile = binding === 'unknown' || tunnel === 'unknown' ? 'unknown' : !binding ? 'not-adopted' :
    binding.paused === true || tunnel?.paused === true ? 'revoked' :
      binding.profileSha256 !== record.profileSha256 ? 'drift' :
        tunnel?.configuration === 'configured' ? 'bound' : 'unknown';
  let taskState;
  if (task === 'unknown') taskState = 'unknown';
  else if (task === null) taskState = 'not-observed';
  else {
    const expected = buildOfficialStartupTask({ nodePath: record.nodePath, helperPath: record.helperPath, userSid: record.userSid });
    taskState = parseOfficialStartupTask(task, expected).state;
  }
  let entryState;
  if (entry === 'unknown') entryState = 'unknown';
  else if (entry === null) entryState = 'not-observed';
  else {
    const expected = buildOfficialStartupEntry({ nodePath: record.nodePath, helperPath: record.helperPath });
    entryState = parseOfficialStartupEntry(entry, expected).state;
  }
  return Object.freeze({ enabled: record.enabled ? 'enabled' : 'disabled', task: taskState, entry: entryState,
    mechanism: officialStartupMechanism({ task: taskState, entry: entryState }), helper, profile, user });
}

export async function controlOfficialStartup(action, options = {}) {
  let io;
  try { io = resolveOptions({ ...options, action, id: options?.id }, true); }
  catch { throw new Error('invalid_startup_control'); }
  const operation = status => Object.freeze({ id: io.id, action, status });
  const result = async status => Object.freeze({ operation: operation(status), state: await readOfficialStartupStatus(io) });
  if (io.platform !== 'win32' || !io.startupFile || !io.repairState) return result('not-executed');
  let release;
  try { release = acquireOfficialRuntimeLock(io.repairState); }
  catch { return result('not-executed'); }
  try { return await changeOfficialStartup(action, io, result); }
  finally { release(); }
}

async function changeOfficialStartup(action, io, result) {
  let record;
  try { record = await io.readRecord(io.startupFile); }
  catch { return result('not-executed'); }
  const state = await readOfficialStartupStatus(io);
  if (action === 'disable') {
    if (!record || state.user !== 'current') return result('not-executed');
    try { await io.writeRecord(io.startupFile, { ...record, enabled: false }); }
    catch { return result('not-executed'); }
    let uncertain = state.task === 'unknown' || state.entry === 'unknown' || state.entry === 'conflict';
    if (state.task === 'ready') {
      try {
        await io.executeTask('disable', buildOfficialStartupTask({ nodePath: record.nodePath,
          helperPath: record.helperPath, userSid: record.userSid }));
      } catch { uncertain = true; }
    }
    if (state.entry === 'ready') {
      try {
        await io.executeEntry('remove', buildOfficialStartupEntry({ nodePath: record.nodePath, helperPath: record.helperPath }));
      } catch { uncertain = true; }
    }
    return result(uncertain ? 'unknown' : 'settled');
  }
  let binding, tunnel, sid, nodePath;
  try {
    [binding, tunnel, sid, nodePath] = await Promise.all([
      io.readBinding(io.repairState), io.readTunnel(io.repairState),
      io.currentSid ?? readCurrentSid(io.env), Promise.resolve(io.nodePath ?? process.execPath),
    ]);
  } catch { return result('not-executed'); }
  if (!binding || binding.paused !== false || tunnel?.configuration !== 'configured' ||
      !['running', 'stopped'].includes(tunnel.client) || sid === null ||
      record && state.user !== 'current' || state.mechanism === 'conflict' ||
      state.task === 'unknown' || state.entry === 'unknown') {
    return result('not-executed');
  }
  const helperHash = hashFile(io.helperPath);
  if (!helperHash || !nodePath || !/^[a-f0-9]{64}$/.test(binding.profileSha256)) return result('not-executed');
  if (record) {
    const identity = officialStartupIdentityDecision({ record, helperPath: io.helperPath, helperSha256: helperHash, userSid: sid });
    if (!identity.allowed || record.profileSha256 !== binding.profileSha256) return result('not-executed');
  }
  let next, entryCreated = false, taskChanged = false;
  try {
    next = record ?? { format: 'agent-continue-official-startup', version: 1, enabled: false,
      taskName: OFFICIAL_STARTUP_TASK, nodePath, helperPath: io.helperPath, helperSha256: helperHash,
      userSid: sid, profileSha256: binding.profileSha256 };
    const task = buildOfficialStartupTask({ nodePath: next.nodePath, helperPath: next.helperPath, userSid: next.userSid });
    const entry = buildOfficialStartupEntry({ nodePath: next.nodePath, helperPath: next.helperPath });
    let taskReady = state.task === 'ready';
    if (state.task === 'not-observed' || state.task === 'disabled') {
      try {
        await io.executeTask(state.task === 'not-observed' ? 'register' : 'enable', task);
        taskReady = true;
        taskChanged = true;
      } catch (error) {
        if (error?.message !== 'task_registration_denied') throw error;
        if (state.entry === 'not-observed') {
          await io.executeEntry('register', entry);
          entryCreated = true;
        }
      }
    }
    if (taskReady && state.entry === 'ready') await io.executeEntry('remove', entry);
  } catch { return result(taskChanged ? 'unknown' : 'not-executed'); }
  try { await io.writeRecord(io.startupFile, { ...next, enabled: true }); }
  catch {
    if (entryCreated) { try { await io.executeEntry('remove', buildOfficialStartupEntry({ nodePath: next.nodePath, helperPath: next.helperPath })); } catch { } }
    return result('unknown');
  }
  return result('settled');
}

export async function rebindDisabledOfficialStartup({ payloadSha256, applyToken = null } = {}, options = {}) {
  if (!validDigest(payloadSha256) || applyToken !== null && !validDigest(applyToken)) throw new Error('invalid_startup_rebind');
  const io = resolveOptions(options);
  const refusal = status => ({ ok: false, status, changed: false });
  if (io.platform !== 'win32' || !io.startupFile || !io.entryFile || !io.repairState) return refusal('not-observed');
  let release;
  if (applyToken !== null) {
    try { release = acquireOfficialRuntimeLock(io.repairState); }
    catch { return refusal('busy'); }
  }
  try {
    const record = await io.readRecord(io.startupFile);
    const state = await readOfficialStartupStatus(io);
    if (!record || record.enabled !== false || state.enabled !== 'disabled') return refusal('disable-recovery-first');
    if (state.user !== 'current' || state.profile !== 'bound') return refusal('binding-unverified');
    if (state.task !== 'not-observed' || state.entry !== 'not-observed') return refusal('startup-registration-present-or-unknown');
    const helperSha256 = hashFile(io.helperPath);
    if (!helperSha256) return refusal('installed-helper-unverified');
    const next = { ...record, helperPath: io.helperPath, helperSha256 };
    if (record.helperPath === next.helperPath && record.helperSha256 === next.helperSha256) {
      return { ok: true, status: 'already-bound', changed: false };
    }
    const nodeDigest = await io.readNodeDigest(record.nodePath);
    if (!validDigest(nodeDigest)) return refusal('launch-node-unverified');
    const token = crypto.createHash('sha256').update(JSON.stringify(['startup-rebind-v1', payloadSha256, nodeDigest, record, next])).digest('hex');
    if (applyToken === null) return { ok: true, status: 'ready', changed: false, token };
    if (applyToken !== token) return refusal('review-expired');
    const binding = await io.readBinding(io.repairState);
    if (binding?.paused !== false || binding.profileSha256 !== record.profileSha256) return refusal('binding-unverified');
    try {
      await io.writeRecord(io.startupFile, next);
      const observed = await io.readRecord(io.startupFile);
      if (JSON.stringify(observed) !== JSON.stringify(next)) throw new Error('readback_mismatch');
    } catch { return { ok: false, status: 'write-unconfirmed', changed: null }; }
    return { ok: true, status: 'rebound-disabled', changed: true };
  } catch { return refusal('observation-failed'); }
  finally { if (release) release(); }
}
