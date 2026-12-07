import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  OFFICIAL_STARTUP_TASK,
  OFFICIAL_STARTUP_ENTRY,
  LEGACY_STARTUP_ENTRY_DESCRIPTION,
  defaultOfficialStartupState,
  defaultOfficialStartupEntry,
  buildOfficialStartupEntry,
  parseOfficialStartupEntry,
  officialStartupMechanism,
  readOfficialStartupRecord,
  writeOfficialStartupRecord,
  buildOfficialStartupTask,
  officialStartupRepairDecision,
  officialStartupIdentityDecision,
  parseOfficialStartupTask,
} from './official-startup.mjs';

const record = () => ({
  format: 'agent-continue-official-startup',
  version: 1,
  enabled: true,
  taskName: OFFICIAL_STARTUP_TASK,
  nodePath: 'C:\\Program Files\\nodejs\\node.exe',
  helperPath: 'C:\\Users\\tester\\AppData\\Local\\AgentContinue\\app\\official-startup-maintenance.mjs',
  helperSha256: 'a'.repeat(64),
  userSid: 'S-1-5-21-100-200-300-1001',
  profileSha256: 'b'.repeat(64),
});
const control = () => ({ paused: false, profileSha256: 'b'.repeat(64), client: 'stopped', configuration: 'configured' });

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-official-startup-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, file: path.join(root, 'AgentContinue', 'official-runtime-startup.json') };
}

test('official startup record round-trips and rejects extra fields', t => {
  const f = fixture(t);
  writeOfficialStartupRecord(f.file, record());
  assert.deepEqual(readOfficialStartupRecord(f.file), record());
  fs.writeFileSync(f.file, JSON.stringify({ ...record(), private: 'C:\\private' }) + '\n');
  assert.throws(() => readOfficialStartupRecord(f.file), /invalid_official_startup_state/);
});

test('official startup record accepts Entra ID SIDs and rejects invalid or group SIDs', t => {
  const f = fixture(t);
  const entraRecord = { ...record(), userSid: 'S-1-12-1-100-200-300-1001' };
  writeOfficialStartupRecord(f.file, entraRecord);
  assert.deepEqual(readOfficialStartupRecord(f.file), entraRecord);
  for (const badSid of ['S-1-5-32-544', 'S-1-5-18', 'S-1-12-1-01-2-3-4', 'S-1-12-1-4294967296-2-3-4', 'S-1-5-21-100-200-300']) {
    fs.writeFileSync(f.file, JSON.stringify({ ...record(), userSid: badSid }) + '\n');
    assert.throws(() => readOfficialStartupRecord(f.file), /invalid_official_startup_state/, badSid);
  }
});

test('official startup record rejects relative paths, weak hashes and malformed SIDs', t => {
  const f = fixture(t);
  for (const change of [
    { nodePath: 'node.exe' },
    { helperPath: 'official-startup-maintenance.mjs' },
    { helperSha256: 'A'.repeat(64) },
    { profileSha256: 'short' },
    { userSid: 'S-1-5-21-100-200-300' },
    { enabled: 'true' },
  ]) {
    fs.mkdirSync(path.dirname(f.file), { recursive: true });
    fs.writeFileSync(f.file, JSON.stringify({ ...record(), ...change }) + '\n');
    assert.throws(() => readOfficialStartupRecord(f.file), /invalid_official_startup_state/);
  }
});

test('official startup task is current-user, interactive, limited and logon-only', () => {
  const task = buildOfficialStartupTask({
    nodePath: 'C:\\Program Files\\nodejs\\node.exe',
    helperPath: 'C:\\Users\\tester\\AppData\\Local\\AgentContinue\\app\\official-startup-maintenance.mjs',
    userSid: 'S-1-5-21-100-200-300-1001',
  });
  assert.deepEqual(task, {
    taskName: 'AgentContinue Official Runtime',
    execute: 'C:\\Program Files\\nodejs\\node.exe',
    arguments: '"C:\\Users\\tester\\AppData\\Local\\AgentContinue\\app\\official-startup-maintenance.mjs"',
    userSid: 'S-1-5-21-100-200-300-1001',
    logonType: 'Interactive',
    runLevel: 'Limited',
    trigger: 'AtLogon',
    multipleInstances: 'IgnoreNew',
    actionCount: 1,
  });
  assert.throws(() => buildOfficialStartupTask({ nodePath: 'node.exe', helperPath: 'C:\\helper.mjs', userSid: 'S-1-5-21-1-2-3-4' }), /invalid_official_startup_task/);
});

test('official startup helper fails closed for every unsafe state', () => {
  assert.deepEqual(officialStartupRepairDecision({ record: record(), control: control(), operation: null }), { allowed: true });
  for (const [name, input, reason] of [
    ['not-enabled', { record: { ...record(), enabled: false }, control: control(), operation: null }, 'not-enabled'],
    ['not-adopted', { record: record(), control: null, operation: null }, 'not-adopted'],
    ['paused-or-revoked', { record: record(), control: { paused: true, profileSha256: 'b'.repeat(64) }, operation: null }, 'paused-or-revoked'],
    ['profile-drift', { record: record(), control: { paused: false, profileSha256: 'c'.repeat(64) }, operation: null }, 'profile-drift'],
    ['unknown-repair', { record: record(), control: control(), operation: { action: 'repair', status: 'unknown' } }, 'unknown-repair'],
    ['interrupted-repair', { record: record(), control: control(), operation: { action: 'repair', status: 'in-progress' } }, 'unknown-repair'],
    ['client-running', { record: record(), control: { ...control(), client: 'running' }, operation: null }, 'client-not-stopped'],
    ['client-ambiguous', { record: record(), control: { ...control(), client: 'ambiguous' }, operation: null }, 'client-not-stopped'],
    ['client-unknown', { record: record(), control: { ...control(), client: 'unknown' }, operation: null }, 'client-not-stopped'],
  ]) {
    assert.deepEqual(officialStartupRepairDecision(input), { allowed: false, reason }, name);
  }
});

test('official startup task inspection accepts only an exact owned definition', () => {
  const task = buildOfficialStartupTask({ nodePath: record().nodePath, helperPath: record().helperPath, userSid: record().userSid });
  assert.deepEqual(parseOfficialStartupTask({ ...task, state: 'Ready' }, task), { state: 'ready' });
  assert.deepEqual(parseOfficialStartupTask({ ...task, state: 'Disabled' }, task), { state: 'disabled' });
  for (const change of [{ runLevel: 'Highest' }, { logonType: 'Password' }, { trigger: 'AtStartup' }, { execute: 'C:\\other.exe' }, { actionCount: 2 }, { extra: true }]) {
    assert.equal(parseOfficialStartupTask({ ...task, state: 'Ready', ...change }, task).state, 'conflict');
  }
});

test('marked ownership rejects legacy or unrelated mechanisms without breaking legacy readback', t => {
  const f = fixture(t);
  const marked = { ...record(), bindingId: 'b'.repeat(32) };
  writeOfficialStartupRecord(f.file, marked);
  assert.deepEqual(readOfficialStartupRecord(f.file), marked);
  assert.throws(() => writeOfficialStartupRecord(f.file, { ...marked, bindingId: 'B'.repeat(32) }), /invalid_official_startup_state/);

  const task = buildOfficialStartupTask(marked);
  const legacyTask = buildOfficialStartupTask(record());
  assert.equal(parseOfficialStartupTask({ ...task, state: 'Ready' }, task).state, 'ready');
  assert.equal(parseOfficialStartupTask({ ...legacyTask, state: 'Ready', description: '' }, task).state, 'conflict');
  assert.equal(parseOfficialStartupTask({ ...legacyTask, state: 'Ready', description: '' }, legacyTask).state, 'ready');
  assert.equal(parseOfficialStartupTask({ ...task, state: 'Ready' }, legacyTask).state, 'conflict');

  const { entryName: _name, ...entry } = buildOfficialStartupEntry(marked);
  const legacyEntry = buildOfficialStartupEntry(record());
  const legacyObservation = { ...entry, description: LEGACY_STARTUP_ENTRY_DESCRIPTION };
  assert.equal(parseOfficialStartupEntry(entry, entry).state, 'ready');
  assert.equal(parseOfficialStartupEntry(legacyObservation, entry).state, 'conflict');
  assert.equal(parseOfficialStartupEntry(legacyObservation, legacyEntry).state, 'ready');
  assert.equal(parseOfficialStartupEntry(entry, legacyEntry).state, 'conflict');
});

test('official startup identity requires the exact helper bytes, path and current user', () => {
  const value = record();
  assert.deepEqual(officialStartupIdentityDecision({ record: value, helperPath: value.helperPath,
    helperSha256: value.helperSha256, userSid: value.userSid }), { allowed: true });
  for (const [change, reason] of [
    [{ helperPath: 'C:\\other\\official-startup-maintenance.mjs' }, 'helper-mismatch'],
    [{ helperSha256: 'c'.repeat(64) }, 'helper-mismatch'],
    [{ userSid: 'S-1-5-21-100-200-300-1002' }, 'user-mismatch'],
  ]) {
    assert.deepEqual(officialStartupIdentityDecision({ record: value, helperPath: value.helperPath,
      helperSha256: value.helperSha256, userSid: value.userSid, ...change }), { allowed: false, reason });
  }
});

test('startup folder fallback has an exact current-user shortcut definition', () => {
  const entry = buildOfficialStartupEntry({ nodePath: record().nodePath, helperPath: record().helperPath });
  assert.deepEqual(entry, {
    entryName: 'AgentContinue Official Runtime.lnk',
    targetPath: record().nodePath,
    arguments: '"' + record().helperPath + '"',
    workingDirectory: path.win32.dirname(record().helperPath),
    windowStyle: 7,
  });
  assert.deepEqual(parseOfficialStartupEntry(entry, entry), { state: 'conflict' });
  const observed = { targetPath: entry.targetPath, arguments: entry.arguments,
    workingDirectory: entry.workingDirectory, windowStyle: entry.windowStyle };
  assert.deepEqual(parseOfficialStartupEntry(observed, entry), { state: 'ready' });
  for (const change of [{ targetPath: 'C:\\other.exe' }, { arguments: '"C:\\other.mjs"' }, { workingDirectory: 'C:\\other' }, { windowStyle: 1 }, { extra: true }]) {
    assert.deepEqual(parseOfficialStartupEntry({ ...observed, ...change }, entry), { state: 'conflict' });
  }
  assert.throws(() => buildOfficialStartupEntry({ nodePath: 'node.exe', helperPath: record().helperPath }), /invalid_official_startup_entry/);
});

test('startup folder fallback path follows APPDATA and mechanism rejects duplicates', () => {
  assert.equal(OFFICIAL_STARTUP_ENTRY, 'AgentContinue Official Runtime.lnk');
  assert.equal(defaultOfficialStartupEntry({ APPDATA: 'C:\\Users\\tester\\AppData\\Roaming' }),
    'C:\\Users\\tester\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup\\AgentContinue Official Runtime.lnk');
  assert.equal(defaultOfficialStartupEntry({}), null);
  assert.equal(officialStartupMechanism({ task: 'ready', entry: 'not-observed' }), 'task-scheduler');
  assert.equal(officialStartupMechanism({ task: 'not-observed', entry: 'ready' }), 'startup-folder');
  assert.equal(officialStartupMechanism({ task: 'ready', entry: 'ready' }), 'conflict');
  assert.equal(officialStartupMechanism({ task: 'conflict', entry: 'ready' }), 'conflict');
  assert.equal(officialStartupMechanism({ task: 'not-observed', entry: 'not-observed' }), 'none');
});

test('default official startup state follows LOCALAPPDATA without exposing paths', () => {
  assert.equal(defaultOfficialStartupState({ LOCALAPPDATA: 'C:\\Users\\tester\\AppData\\Local' }),
    'C:\\Users\\tester\\AppData\\Local\\AgentContinue\\official-runtime-startup.json');
  assert.equal(defaultOfficialStartupState({}), null);
});

test('officialStartupRepairDecision refuses unknown or in-progress upgrade-mcp operations', async () => {
  const { officialStartupRepairDecision } = await import('./official-startup.mjs');
  const record = { enabled: true, profileSha256: 'a'.repeat(64) };
  const control = { paused: false, profileSha256: 'a'.repeat(64), client: 'stopped', configuration: 'configured' };
  for (const status of ['unknown', 'in-progress']) {
    assert.deepEqual(
      officialStartupRepairDecision({ record, control, operation: { id: 'up-1', action: 'upgrade-mcp', status } }),
      { allowed: false, reason: 'unknown-repair' },
    );
  }
  assert.deepEqual(
    officialStartupRepairDecision({ record, control, operation: { id: 'up-1', action: 'upgrade-mcp', status: 'settled' } }),
    { allowed: true },
  );
});
