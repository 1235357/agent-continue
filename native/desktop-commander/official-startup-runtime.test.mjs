import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import {
  OFFICIAL_STARTUP_TASK,
  buildOfficialStartupTask,
  buildOfficialStartupEntry,
  readOfficialStartupRecord,
  writeOfficialStartupRecord,
} from './official-startup.mjs';
import { readOfficialStartupStatus, controlOfficialStartup, rebindDisabledOfficialStartup } from './official-startup-runtime.mjs';
import { acquireOfficialRuntimeLock } from './runtime-diagnostics.mjs';

const sid = 'S-1-5-21-100-200-300-1001';
const profileSha256 = 'b'.repeat(64);
const startupKeys = ['enabled', 'task', 'entry', 'mechanism', 'helper', 'profile', 'user'];

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-startup-runtime-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const helperPath = path.join(root, 'official-startup-maintenance.mjs');
  fs.writeFileSync(helperPath, 'SYNTHETIC_HELPER');
  const startupFile = path.join(root, 'AgentContinue', 'official-runtime-startup.json');
  const record = {
    format: 'agent-continue-official-startup', version: 1, enabled: true, taskName: OFFICIAL_STARTUP_TASK,
    nodePath: 'C:\\Program Files\\nodejs\\node.exe', helperPath,
    helperSha256: createHash('sha256').update('SYNTHETIC_HELPER').digest('hex'), userSid: sid, profileSha256,
  };
  const task = { ...buildOfficialStartupTask({ nodePath: record.nodePath, helperPath, userSid: sid }), state: 'Ready' };
  const entry = buildOfficialStartupEntry({ nodePath: record.nodePath, helperPath });
  const observedEntry = { targetPath: entry.targetPath, arguments: entry.arguments,
    workingDirectory: entry.workingDirectory, windowStyle: entry.windowStyle };
  const entryFile = path.join(root, 'Startup', entry.entryName);
  return { root, helperPath, startupFile, record, task, entry, observedEntry, entryFile };
}

function options(f, overrides = {}) {
  return {
    platform: 'win32', env: {}, startupFile: f.startupFile, entryFile: f.entryFile, repairState: path.join(f.root, 'official-runtime.json'),
    helperPath: f.helperPath, nodePath: f.record.nodePath, currentSid: sid, id: 'startup-enable',
    readTask: async () => f.task, readEntry: async () => null, readBinding: () => ({ paused: false, profileSha256 }),
    readTunnel: async () => ({ configuration: 'configured', client: 'stopped', tunnel: 'unreachable', paused: false }),
    executeTask: async () => {}, executeEntry: async () => {}, writeRecord: (file, value) => writeOfficialStartupRecord(file, value),
    ...overrides,
  };
}

test('startup status is bounded and distinguishes not-configured state', async t => {
  const f = fixture(t);
  const value = await readOfficialStartupStatus(options(f, { readTask: async () => null }));
  assert.deepEqual(value, { enabled: 'not-configured', task: 'not-observed', entry: 'not-observed', mechanism: 'none',
    helper: 'not-observed', profile: 'not-observed', user: 'not-observed' });
  assert.deepEqual(Object.keys(value), startupKeys);
  assert.equal(JSON.stringify(value).includes(f.helperPath), false);
});

test('startup status child processes fit inside the native diagnostic deadline', () => {
  const source = fs.readFileSync(new URL('./official-startup-runtime.mjs', import.meta.url), 'utf8');
  assert.match(source, /windowsHide: true, timeout: 3000/);
  assert.equal((source.match(/timeout: 5000/g) || []).length, 0);
});

test('startup task observation preserves the single-action constraint', () => {
  const source = fs.readFileSync(new URL('./official-startup-runtime.mjs', import.meta.url), 'utf8');
  assert.match(source, /actionCount\s*=\s*\$task\.Actions\.Count/);
});

test('startup status validates helper, user, profile and exact task definition', async t => {
  const f = fixture(t);
  writeOfficialStartupRecord(f.startupFile, f.record);
  const value = await readOfficialStartupStatus(options(f));
  assert.deepEqual(value, { enabled: 'enabled', task: 'ready', entry: 'not-observed', mechanism: 'task-scheduler',
    helper: 'valid', profile: 'bound', user: 'current' });
  const conflict = await readOfficialStartupStatus(options(f, { readTask: async () => ({ ...f.task, runLevel: 'Highest' }) }));
  assert.equal(conflict.task, 'conflict');
  const drift = await readOfficialStartupStatus(options(f, { readBinding: () => ({ paused: false, profileSha256: 'c'.repeat(64) }) }));
  assert.equal(drift.profile, 'drift');
  const revoked = await readOfficialStartupStatus(options(f, { readBinding: () => ({ paused: true, profileSha256 }) }));
  assert.equal(revoked.profile, 'revoked');
});

for (const configuration of ['invalid', 'missing']) {
  test(`startup status does not confirm a saved binding when its configuration is ${configuration}`, async t => {
    const f = fixture(t);
    writeOfficialStartupRecord(f.startupFile, f.record);
    const state = await readOfficialStartupStatus(options(f, {
      readTunnel: async () => ({ configuration, client: 'stopped', tunnel: 'unknown', paused: false }),
    }));
    assert.deepEqual(state, { enabled: 'enabled', task: 'ready', entry: 'not-observed', mechanism: 'task-scheduler',
      helper: 'valid', profile: 'unknown', user: 'current' });
  });
}

test('startup status rejects identical helper bytes at a different path', async t => {
  const f = fixture(t);
  writeOfficialStartupRecord(f.startupFile, f.record);
  const otherRoot = fs.mkdtempSync(path.join(f.root, 'other-host-'));
  const otherHelper = path.join(otherRoot, path.basename(f.helperPath));
  fs.copyFileSync(f.helperPath, otherHelper);

  const state = await readOfficialStartupStatus(options(f, { helperPath: otherHelper }));

  assert.equal(state.helper, 'invalid');
  assert.equal(state.task, 'ready');
  assert.equal(JSON.stringify(state).includes(otherHelper), false);
});

for (const configuration of ['invalid', 'missing']) {
  test(`enable does not register login recovery when configuration is ${configuration}`, async t => {
    const f = fixture(t), actions = [];
    let task = null;
    const result = await controlOfficialStartup('enable', options(f, {
      readTask: async () => task,
      readTunnel: async () => ({ configuration, client: 'stopped', tunnel: 'unknown', paused: false }),
      executeTask: async (action, value) => {
        actions.push(action);
        task = { ...value, state: 'Ready' };
      },
      executeEntry: async action => { actions.push(action); },
      writeRecord: (file, value) => {
        actions.push('write-record');
        writeOfficialStartupRecord(file, value);
      },
    }));
    assert.equal(result.operation.status, 'not-executed');
    assert.deepEqual(actions, []);
    assert.equal(fs.existsSync(f.startupFile), false);
  });
}

test('enable registers only an exact current-user limited logon task and persists enabled state', async t => {
  const f = fixture(t), calls = [];
  let taskValue = null;
  const result = await controlOfficialStartup('enable', options(f, {
    readTask: async () => taskValue,
    executeTask: async (action, task) => { calls.push([action, task]); taskValue = { ...task, state: 'Ready' }; },
  }));
  assert.deepEqual(result.operation, { id: 'startup-enable', action: 'enable', status: 'settled' });
  assert.equal(result.state.task, 'ready');
  assert.deepEqual(calls, [['register', buildOfficialStartupTask({ nodePath: f.record.nodePath, helperPath: f.helperPath, userSid: sid })]]);
  const saved = readOfficialStartupRecord(f.startupFile);
  assert.equal(saved.enabled, true);
  assert.equal(saved.userSid, sid);
  assert.equal(JSON.stringify(result).includes(f.helperPath), false);
});

test('enable ignores a polluted PATH when discovering the current user and Node', { skip: process.platform !== 'win32' }, async t => {
  const f = fixture(t), calls = [];
  let taskValue = null;
  const result = await controlOfficialStartup('enable', options(f, {
    env: { SystemRoot: process.env.SystemRoot || 'C:\\Windows', PATH: '' },
    nodePath: null, currentSid: null, readTask: async () => taskValue,
    executeTask: async (action, task) => { calls.push([action, task]); taskValue = { ...task, state: 'Ready' }; },
  }));
  assert.equal(result.operation.status, 'settled');
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'register');
  assert.equal(calls[0][1].execute, process.execPath);
  assert.match(calls[0][1].userSid, /^S-1-5-/);
});

test('enable refuses revoked, drifted, ambiguous and conflicting states without task mutation', async t => {
  const f = fixture(t);
  writeOfficialStartupRecord(f.startupFile, f.record);
  for (const [name, change] of [
    ['revoked', { readBinding: () => ({ paused: true, profileSha256 }) }],
    ['drift', { readBinding: () => ({ paused: false, profileSha256: 'c'.repeat(64) }) }],
    ['ambiguous', { readTunnel: async () => ({ client: 'ambiguous', tunnel: 'unknown', paused: false }) }],
    ['conflict', { readTask: async () => ({ ...f.task, runLevel: 'Highest' }) }],
    ['wrong-user', { currentSid: 'S-1-5-21-100-200-300-1002' }],
  ]) {
    let calls = 0;
    const result = await controlOfficialStartup('enable', options(f, { ...change,
      executeTask: async () => { calls++; },
    }));
    assert.equal(result.operation.status, 'not-executed', name);
    assert.equal(calls, 0, name);
  }
});

test('enable reuses an exact disabled task instead of registering another', async t => {
  const f = fixture(t), calls = [];
  writeOfficialStartupRecord(f.startupFile, { ...f.record, enabled: false });
  const result = await controlOfficialStartup('enable', options(f, {
    readTask: async () => ({ ...f.task, state: 'Disabled' }),
    executeTask: async (action, task) => { calls.push([action, task]); },
  }));
  assert.equal(result.operation.status, 'settled');
  assert.deepEqual(calls, [['enable', buildOfficialStartupTask({ nodePath: f.record.nodePath, helperPath: f.helperPath, userSid: sid })]]);
});

test('disable persists false before disabling the exact task even with invalid configuration', async t => {
  const f = fixture(t), calls = [];
  writeOfficialStartupRecord(f.startupFile, f.record);
  const result = await controlOfficialStartup('disable', options(f, {
    readTunnel: async () => ({ configuration: 'invalid', client: 'stopped', tunnel: 'unknown', paused: false }),
    executeTask: async (action, task) => {
      assert.equal(readOfficialStartupRecord(f.startupFile).enabled, false);
      calls.push([action, task]);
    },
  }));
  assert.equal(result.operation.status, 'settled');
  assert.deepEqual(calls, [['disable', buildOfficialStartupTask({ nodePath: f.record.nodePath, helperPath: f.helperPath, userSid: sid })]]);
  assert.equal(readOfficialStartupRecord(f.startupFile).enabled, false);
});

test('disabling recovery with a changed helper does not authorize that helper', async t => {
  const f = fixture(t), actions = [];
  writeOfficialStartupRecord(f.startupFile, f.record);
  fs.appendFileSync(f.helperPath, '\nSYNTHETIC_CHANGED_HELPER');
  const helperBefore = fs.readFileSync(f.helperPath);
  let task = f.task;
  const settings = options(f, {
    readTask: async () => task,
    executeTask: async action => { actions.push(action); task = { ...task, state: 'Disabled' }; },
    executeEntry: async action => { actions.push(action); },
  });
  const disabled = await controlOfficialStartup('disable', settings);
  assert.equal(disabled.operation.status, 'settled');
  assert.equal(disabled.state.helper, 'invalid');
  assert.deepEqual(readOfficialStartupRecord(f.startupFile), { ...f.record, enabled: false });
  const recordAfterDisable = fs.readFileSync(f.startupFile);
  const enabled = await controlOfficialStartup('enable', settings);
  assert.equal(enabled.operation.status, 'not-executed');
  assert.deepEqual(actions, ['disable']);
  assert.deepEqual(fs.readFileSync(f.startupFile), recordAfterDisable);
  assert.deepEqual(fs.readFileSync(f.helperPath), helperBefore);
});

function rebindFixture(t) {
  const f = fixture(t);
  const previous = { ...f.record, enabled: false, helperSha256: '1'.repeat(64) };
  writeOfficialStartupRecord(f.startupFile, previous);
  const settings = options(f, { readTask: async () => null, readNodeDigest: () => '2'.repeat(64),
    executeTask: () => assert.fail('rebind must not change a scheduled task'),
    executeEntry: () => assert.fail('rebind must not change a startup shortcut') });
  const proof = { payloadSha256: '3'.repeat(64) };
  return { f, previous, settings, proof };
}

test('local startup rebind plans read-only, then replaces the disabled record without enabling it', async t => {
  const { f, previous, settings, proof } = rebindFixture(t);
  const plan = await rebindDisabledOfficialStartup(proof, settings);
  assert.deepEqual(plan, { ok: true, status: 'ready', changed: false, token: plan.token });
  assert.match(plan.token, /^[a-f0-9]{64}$/);
  assert.deepEqual(readOfficialStartupRecord(f.startupFile), previous);
  assert.equal(fs.existsSync(path.join(f.root, 'official-runtime.lock')), false);
  const applied = await rebindDisabledOfficialStartup({ ...proof, applyToken: plan.token }, settings);
  assert.deepEqual(applied, { ok: true, status: 'rebound-disabled', changed: true });
  assert.deepEqual(readOfficialStartupRecord(f.startupFile), { ...f.record, enabled: false });
  const replay = await rebindDisabledOfficialStartup({ ...proof, applyToken: plan.token }, settings);
  assert.deepEqual(replay, { ok: true, status: 'already-bound', changed: false });
});

test('local startup rebind requires a disabled current-user binding and verified absence', async t => {
  const { f, previous, settings, proof } = rebindFixture(t);
  const failure = async (overrides, status) => {
    assert.deepEqual(await rebindDisabledOfficialStartup(proof, { ...settings, ...overrides }), { ok: false, status, changed: false });
  };
  await failure({ readRecord: () => f.record }, 'disable-recovery-first');
  await failure({ currentSid: sid + '1' }, 'binding-unverified');
  await failure({ readBinding: () => ({ paused: true, profileSha256 }) }, 'binding-unverified');
  await failure({ readTask: () => ({ ...f.task, state: 'Disabled' }) }, 'startup-registration-present-or-unknown');
  await failure({ readTask: () => { throw new Error('denied'); } }, 'startup-registration-present-or-unknown');
  await failure({ readEntry: () => f.observedEntry }, 'startup-registration-present-or-unknown');
  await failure({ readEntry: () => { throw new Error('denied'); } }, 'startup-registration-present-or-unknown');
  await failure({ entryFile: null }, 'not-observed');
  await failure({ readNodeDigest: () => null }, 'launch-node-unverified');
  assert.deepEqual(readOfficialStartupRecord(f.startupFile), previous);
});

test('local startup rebind rejects changed payload and launch binary and shares the runtime lock', async t => {
  const { f, previous, settings, proof } = rebindFixture(t);
  const { token } = await rebindDisabledOfficialStartup(proof, settings);
  const apply = { ...proof, applyToken: token };
  assert.equal((await rebindDisabledOfficialStartup({ ...apply, payloadSha256: '4'.repeat(64) }, settings)).status, 'review-expired');
  assert.equal((await rebindDisabledOfficialStartup(apply, { ...settings, readNodeDigest: () => '5'.repeat(64) })).status, 'review-expired');
  const release = acquireOfficialRuntimeLock(settings.repairState);
  try {
    assert.equal((await rebindDisabledOfficialStartup(apply, settings)).status, 'busy');
    assert.equal((await controlOfficialStartup('enable', settings)).operation.status, 'not-executed');
  } finally { release(); }
  assert.deepEqual(readOfficialStartupRecord(f.startupFile), previous);
});

test('local startup rebind never reports success without exact record readback', async t => {
  const { f, previous, settings, proof } = rebindFixture(t);
  const { token } = await rebindDisabledOfficialStartup(proof, settings);
  const result = await rebindDisabledOfficialStartup({ ...proof, applyToken: token }, { ...settings, writeRecord: () => {} });
  assert.deepEqual(result, { ok: false, status: 'write-unconfirmed', changed: null });
  assert.deepEqual(readOfficialStartupRecord(f.startupFile), previous);
});

test('enable falls back to an exact startup shortcut only after task registration is denied', async t => {
  const f = fixture(t), calls = [];
  let entryValue = null;
  const result = await controlOfficialStartup('enable', options(f, {
    readTask: async () => null,
    readEntry: async () => entryValue,
    executeTask: async () => { throw new Error('task_registration_denied'); },
    executeEntry: async (action, entry) => { calls.push([action, entry]); entryValue = f.observedEntry; },
  }));
  assert.equal(result.operation.status, 'settled');
  assert.equal(result.state.mechanism, 'startup-folder');
  assert.equal(result.state.entry, 'ready');
  assert.deepEqual(calls, [['register', f.entry]]);
  assert.equal(readOfficialStartupRecord(f.startupFile).enabled, true);
});

test('enable does not fall back for unrelated task failures', async t => {
  const f = fixture(t);
  let calls = 0;
  const result = await controlOfficialStartup('enable', options(f, {
    readTask: async () => null,
    executeTask: async () => { throw new Error('SYNTHETIC_PRIVATE_TASK_ERROR'); },
    executeEntry: async () => { calls++; },
  }));
  assert.equal(result.operation.status, 'not-executed');
  assert.equal(calls, 0);
  assert.equal(fs.existsSync(f.startupFile), false);
});

test('startup shortcut conflicts block enable and disable removes only an exact entry', async t => {
  const f = fixture(t);
  writeOfficialStartupRecord(f.startupFile, f.record);
  let calls = 0;
  const conflict = await controlOfficialStartup('enable', options(f, {
    readTask: async () => null,
    readEntry: async () => ({ ...f.observedEntry, targetPath: 'C:\\other.exe' }),
    executeEntry: async () => { calls++; },
  }));
  assert.equal(conflict.operation.status, 'not-executed');
  assert.equal(calls, 0);
  const removed = [];
  const result = await controlOfficialStartup('disable', options(f, {
    readTask: async () => null,
    readEntry: async () => f.observedEntry,
    executeEntry: async (action, entry) => { removed.push([action, entry]); },
  }));
  assert.equal(result.operation.status, 'settled');
  assert.deepEqual(removed, [['remove', f.entry]]);
  assert.equal(readOfficialStartupRecord(f.startupFile).enabled, false);
});

test('task command failure does not invent enabled state', async t => {
  const f = fixture(t);
  const result = await controlOfficialStartup('enable', options(f, {
    readTask: async () => null,
    executeTask: async () => { throw new Error('SYNTHETIC_PRIVATE_TASK_ERROR'); },
  }));
  assert.equal(result.operation.status, 'not-executed');
  assert.equal(fs.existsSync(f.startupFile), false);
  assert.equal(JSON.stringify(result).includes('SYNTHETIC_PRIVATE_TASK_ERROR'), false);
});

test('a record write failure after task registration remains unknown', async t => {
  const f = fixture(t);
  const result = await controlOfficialStartup('enable', options(f, {
    readTask: async () => null,
    writeRecord: () => { throw new Error('SYNTHETIC_PRIVATE_WRITE_ERROR'); },
  }));
  assert.equal(result.operation.status, 'unknown');
  assert.equal(JSON.stringify(result).includes('SYNTHETIC_PRIVATE_WRITE_ERROR'), false);
});

test('task enable followed by shortcut cleanup failure remains unknown', async t => {
  const f = fixture(t);
  writeOfficialStartupRecord(f.startupFile, { ...f.record, enabled: false });
  let taskValue = null;
  const result = await controlOfficialStartup('enable', options(f, {
    readTask: async () => taskValue,
    readEntry: async () => f.observedEntry,
    executeTask: async () => { taskValue = { ...f.task, state: 'Ready' }; },
    executeEntry: async () => { throw new Error('SYNTHETIC_PRIVATE_ENTRY_ERROR'); },
  }));
  assert.equal(result.operation.status, 'unknown');
  assert.equal(taskValue?.state, 'Ready');
  assert.equal(readOfficialStartupRecord(f.startupFile).enabled, false);
  assert.equal(JSON.stringify(result).includes('SYNTHETIC_PRIVATE_ENTRY_ERROR'), false);
});
