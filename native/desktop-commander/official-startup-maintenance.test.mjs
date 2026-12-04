import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runOfficialStartupMaintenance } from './official-startup-maintenance.mjs';
import { readOfficialStartupRecord, writeOfficialStartupRecord } from './official-startup.mjs';

const record = () => ({
  format: 'agent-continue-official-startup', version: 1, enabled: true,
  taskName: 'AgentContinue Official Runtime', nodePath: 'C:\\Program Files\\nodejs\\node.exe',
  helperPath: 'C:\\Users\\tester\\AppData\\Local\\AgentContinue\\app\\official-startup-maintenance.mjs',
  helperSha256: 'a'.repeat(64), userSid: 'S-1-5-21-100-200-300-1001', profileSha256: 'b'.repeat(64),
});
const control = () => ({ paused: false, profileSha256: 'b'.repeat(64), client: 'stopped', configuration: 'configured' });
const options = overrides => ({
  record: record(), helperPath: record().helperPath, helperSha256: record().helperSha256,
  userSid: record().userSid, control: control(), operation: null, id: 'startup-fixture',
  repair: async () => ({ operation: { id: 'startup-fixture', action: 'repair', status: 'settled' } }),
  ...overrides,
});

test('login maintenance repairs once only after identity and all safety gates pass', async () => {
  let calls = 0;
  const result = await runOfficialStartupMaintenance(options({ repair: async id => {
    calls++; assert.equal(id, 'startup-fixture');
    return { operation: { id, action: 'repair', status: 'settled' } };
  } }));
  assert.deepEqual(result, { status: 'settled', reason: null,
    operation: { id: 'startup-fixture', action: 'repair', status: 'settled' } });
  assert.equal(calls, 1);
});

test('login maintenance retries only a definite not-executed result with fresh inspection', async () => {
  const ids = [], delays = [], inspections = [];
  let calls = 0;
  const result = await runOfficialStartupMaintenance(options({
    maxAttempts: 3, retryDelayMs: 10000, sleep: async ms => { delays.push(ms); },
    inspect: async () => { inspections.push(calls); return { control: control(), operation: null }; },
    repair: async id => {
      ids.push(id); calls++;
      return { operation: { id, action: 'repair', status: calls === 1 ? 'not-executed' : 'settled' } };
    },
  }));
  assert.equal(result.status, 'settled');
  assert.equal(calls, 2);
  assert.notEqual(ids[0], ids[1]);
  assert.deepEqual(delays, [10000]);
  assert.deepEqual(inspections, [0, 1]);
});

for (const [configuration, allowedAttempts] of [['invalid', 0], ['missing', 0], ['invalid', 1]]) {
  test(`login maintenance stops on ${configuration} configuration after ${allowedAttempts} repair attempts`, async () => {
    let repairs = 0, waits = 0;
    const result = await runOfficialStartupMaintenance(options({
      maxAttempts: 3, retryDelayMs: 1,
      inspect: async () => ({
        control: { ...control(), configuration: repairs < allowedAttempts ? 'configured' : configuration }, operation: null,
      }),
      repair: async id => {
        repairs++;
        return { operation: { id, action: 'repair', status: 'not-executed' } };
      },
      sleep: async () => { waits++; },
    }));
    assert.deepEqual(result, { status: 'not-executed', reason: 'configuration-unverified', operation: null });
    assert.equal(repairs, allowedAttempts);
    assert.equal(waits, allowedAttempts);
  });
}

test('login maintenance caps bounded not-executed retries and uses distinct operation IDs', async () => {
  const ids = [], delays = [];
  const result = await runOfficialStartupMaintenance(options({
    maxAttempts: 3, retryDelayMs: 2500, sleep: async ms => { delays.push(ms); },
    repair: async id => { ids.push(id); return { operation: { id, action: 'repair', status: 'not-executed' } }; },
  }));
  assert.equal(result.status, 'not-executed');
  assert.equal(result.reason, 'repair-not-executed');
  assert.equal(ids.length, 3);
  assert.equal(new Set(ids).size, 3);
  assert.deepEqual(delays, [2500, 2500]);
});

test('login maintenance rechecks pause and revocation before every retry', async () => {
  let calls = 0, inspections = 0;
  const result = await runOfficialStartupMaintenance(options({
    maxAttempts: 3, retryDelayMs: 1, sleep: async () => {},
    inspect: async () => ({
      control: ++inspections === 1 ? control() : { ...control(), paused: true }, operation: null,
    }),
    repair: async id => { calls++; return { operation: { id, action: 'repair', status: 'not-executed' } }; },
  }));
  assert.deepEqual(result, { status: 'not-executed', reason: 'paused-or-revoked', operation: null });
  assert.equal(calls, 1);
  assert.equal(inspections, 2);
});

for (const [change, reason] of [
  ['disabled', 'not-enabled'], ['removed', 'not-configured'], ['invalid', 'invalid-startup-record'],
  ['rebound', 'profile-drift'],
]) {
  test(`login maintenance stops when the startup record is ${change} between attempts`, async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-startup-stop-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const file = path.join(root, 'official-runtime-startup.json');
    const initial = record();
    writeOfficialStartupRecord(file, initial);
    let calls = 0, waits = 0;
    const result = await runOfficialStartupMaintenance(options({
      record: readOfficialStartupRecord(file), readRecord: () => readOfficialStartupRecord(file),
      maxAttempts: 3, retryDelayMs: 1,
      inspect: async () => ({ control: control(), operation: null }),
      repair: async id => {
        calls++;
        return { operation: { id, action: 'repair', status: 'not-executed' } };
      },
      sleep: async () => {
        if (++waits !== 1) return;
        if (change === 'disabled') writeOfficialStartupRecord(file, { ...initial, enabled: false });
        if (change === 'removed') fs.unlinkSync(file);
        if (change === 'invalid') fs.writeFileSync(file, '{');
        if (change === 'rebound') writeOfficialStartupRecord(file, { ...initial, profileSha256: 'c'.repeat(64) });
      },
    }));
    assert.equal(calls, 1);
    assert.equal(waits, 1);
    assert.deepEqual(result, { status: 'not-executed', reason, operation: null });
  });
}

test('login maintenance never retries an unknown or thrown repair outcome', async () => {
  for (const repair of [
    async id => ({ operation: { id, action: 'repair', status: 'unknown' } }),
    async () => { throw new Error('SYNTHETIC_PRIVATE_REPAIR_ERROR'); },
  ]) {
    let calls = 0, sleeps = 0;
    const result = await runOfficialStartupMaintenance(options({
      maxAttempts: 3, retryDelayMs: 1, sleep: async () => { sleeps++; },
      repair: async id => { calls++; return repair(id); },
    }));
    assert.equal(result.status, 'unknown');
    assert.equal(calls, 1);
    assert.equal(sleeps, 0);
  }
});

test('login maintenance never repairs when identity or runtime state is unsafe', async () => {
  for (const [name, change, reason] of [
    ['helper', { helperSha256: 'c'.repeat(64) }, 'helper-mismatch'],
    ['user', { userSid: 'S-1-5-21-100-200-300-1002' }, 'user-mismatch'],
    ['disabled', { record: { ...record(), enabled: false } }, 'not-enabled'],
    ['not-adopted', { control: null }, 'not-adopted'],
    ['paused', { control: { ...control(), paused: true } }, 'paused-or-revoked'],
    ['drift', { control: { ...control(), profileSha256: 'c'.repeat(64) } }, 'profile-drift'],
    ['running', { control: { ...control(), client: 'running' } }, 'client-not-stopped'],
    ['ambiguous', { control: { ...control(), client: 'ambiguous' } }, 'client-not-stopped'],
    ['unknown', { operation: { action: 'repair', status: 'unknown' } }, 'unknown-repair'],
  ]) {
    let calls = 0;
    const result = await runOfficialStartupMaintenance(options({ ...change,
      repair: async () => { calls++; return { operation: { id: 'startup-fixture', action: 'repair', status: 'settled' } }; },
    }));
    assert.deepEqual(result, { status: 'not-executed', reason, operation: null }, name);
    assert.equal(calls, 0, name);
  }
});

test('login maintenance preserves unknown repair outcomes without replay', async () => {
  let calls = 0;
  const result = await runOfficialStartupMaintenance(options({ repair: async () => {
    calls++; return { operation: { id: 'startup-fixture', action: 'repair', status: 'unknown' } };
  } }));
  assert.deepEqual(result, { status: 'unknown', reason: 'repair-unknown',
    operation: { id: 'startup-fixture', action: 'repair', status: 'unknown' } });
  assert.equal(calls, 1);
});

test('login maintenance rejects invalid retry controls before inspection or repair', async () => {
  for (const change of [
    { maxAttempts: 0 }, { maxAttempts: 5 }, { retryDelayMs: -1 }, { retryDelayMs: 60001 },
    { sleep: 'not-a-function' }, { readRecord: 'not-a-function' },
  ]) {
    let calls = 0;
    const result = await runOfficialStartupMaintenance(options({ ...change,
      repair: async () => { calls++; return { operation: { id: 'startup-fixture', action: 'repair', status: 'settled' } }; },
    }));
    assert.deepEqual(result, { status: 'not-executed', reason: 'invalid-request', operation: null });
    assert.equal(calls, 0);
  }
});

test('login maintenance fails closed when fresh inspection is unavailable or malformed', async () => {
  for (const [inspect, reason] of [
    [async () => { throw new Error('SYNTHETIC_PRIVATE_INSPECTION_ERROR'); }, 'inspection-unavailable'],
    [async () => ({ control: control(), operation: null, private: 'x' }), 'inspection-invalid'],
  ]) {
    let calls = 0;
    const result = await runOfficialStartupMaintenance(options({ inspect,
      repair: async () => { calls++; return { operation: { id: 'startup-fixture', action: 'repair', status: 'settled' } }; },
    }));
    assert.deepEqual(result, { status: 'not-executed', reason, operation: null });
    assert.equal(calls, 0);
  }
});

test('login maintenance keeps retry operation IDs within the bounded format', async () => {
  const ids = [];
  const base = 'x'.repeat(64);
  const result = await runOfficialStartupMaintenance(options({
    id: base, maxAttempts: 4, retryDelayMs: 0,
    repair: async id => { ids.push(id); return { operation: { id, action: 'repair', status: 'not-executed' } }; },
  }));
  assert.equal(result.status, 'not-executed');
  assert.equal(ids.length, 4);
  assert.equal(new Set(ids).size, 4);
  for (const id of ids) assert.match(id, /^[a-zA-Z0-9_-]{1,64}$/);
});

test('login SID discovery ignores a polluted PATH', { skip: process.platform !== 'win32' }, async () => {
  const api = await import('./official-startup-maintenance.mjs');
  assert.equal(typeof api.currentUserSid, 'function');
  const sid = await api.currentUserSid({ SystemRoot: process.env.SystemRoot || 'C:\\Windows', PATH: '' });
  assert.match(sid, /^S-1-(?:5-21-|12-1-)/);
});

test('login maintenance rejects malformed repair receipts without exposing details', async () => {
  const result = await runOfficialStartupMaintenance(options({ repair: async () => ({
    operation: { id: 'other', action: 'repair', status: 'settled', private: 'C:\\private' },
  }) }));
  assert.deepEqual(result, { status: 'unknown', reason: 'invalid-repair-receipt', operation: null });
  assert.equal(JSON.stringify(result).includes('private'), false);
});
