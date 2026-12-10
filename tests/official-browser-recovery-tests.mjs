import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createOfficialBrowserRecovery,
  MAX_BOOT_RETRIES,
  needsOfficialRepair,
  OFFICIAL_AUTO_REPAIR_KEY,
  OFFICIAL_FLEET_AUTO_REPAIR_KEY,
  OFFICIAL_RECOVERY_ALARM,
  OFFICIAL_RECOVERY_LOCK_NAME,
  OFFICIAL_RECOVERY_SESSION_KEY,
  OFFICIAL_REPAIR_BLOCK_KEY,
} from '../official-browser-recovery.js';
import { HOST } from '../device-control.js';
import { BROWSER_WAKE_HOST } from '../browser-wake.js';
import { sanitizeNativeBridgeDiagnostic } from '../native-bridge-diagnostics.js';

const baseState = (overrides = {}) => ({
  mcp: 'configured',
  mcpHealth: 'failed',
  configuration: 'configured',
  client: 'stopped',
  tunnel: 'unreachable',
  paused: false,
  chatAuthorization: 'not-observed',
  ...overrides,
});

function createHarness({
  permitted = true,
  localInitial = { [OFFICIAL_AUTO_REPAIR_KEY]: true, [OFFICIAL_REPAIR_BLOCK_KEY]: null },
  sessionInitial = {},
  localSetFails = false,
  sessionSetFails = false,
  onSend = null,
} = {}) {
  const localData = { ...localInitial };
  const sessionData = { ...sessionInitial };
  const events = [];
  const alarmCalls = [];
  const clearedAlarms = [];
  const nativeCalls = [];
  const diagnostics = [];
  const lockCalls = [];
  let lockActive = false;
  let lockQueue = Promise.resolve();
  let seq = 0;

  const harness = {
    localData,
    sessionData,
    events,
    alarmCalls,
    clearedAlarms,
    nativeCalls,
    diagnostics,
    lockCalls,
    failNextLocalSet: 0,
    runtime: {
      async sendNativeMessage(host, request) {
        events.push(['native', host, request.action, request.id]);
        nativeCalls.push([host, structuredClone(request)]);
        if (onSend) return onSend(host, request, harness);
        return { version: 1, id: request.id, action: request.action, ok: true, state: baseState({ client: 'running', tunnel: 'ready', mcpHealth: 'ready' }) };
      },
    },
    permissions: {
      async contains({ permissions }) {
        assert.deepEqual(permissions, ['nativeMessaging']);
        return permitted;
      },
    },
    storageLocal: {
      async get(keys) {
        const list = Array.isArray(keys) ? keys : [keys];
        return Object.fromEntries(list.filter(k => Object.hasOwn(localData, k)).map(k => [k, structuredClone(localData[k])]));
      },
      async set(values) {
        events.push(['local.set', structuredClone(values)]);
        if (localSetFails || harness.failNextLocalSet > 0) {
          if (harness.failNextLocalSet > 0) harness.failNextLocalSet--;
          throw new Error('local set failed');
        }
        Object.assign(localData, structuredClone(values));
      },
    },
    storageSession: {
      async get(keys) {
        const list = Array.isArray(keys) ? keys : [keys];
        return Object.fromEntries(list.filter(k => Object.hasOwn(sessionData, k)).map(k => [k, structuredClone(sessionData[k])]));
      },
      async set(values) {
        if (sessionSetFails) throw new Error('session set failed');
        Object.assign(sessionData, structuredClone(values));
      },
    },
    alarms: {
      async create(name, info) { alarmCalls.push([name, structuredClone(info)]); },
      async clear(name) { clearedAlarms.push(name); },
    },
    locks: {
      async request(name, ...rest) {
        assert.equal(name, OFFICIAL_RECOVERY_LOCK_NAME);
        const options = rest.length === 2 ? rest[0] : null;
        const callback = rest.length === 2 ? rest[1] : rest[0];
        lockCalls.push({ name, options });
        if (options?.ifAvailable && lockActive) return callback(null);
        const task = async () => {
          lockActive = true;
          try { return await callback({ name }); }
          finally { lockActive = false; }
        };
        const next = lockQueue.then(task, task);
        lockQueue = next.catch(() => undefined);
        return next;
      },
    },
    async recordDiagnostic(diagnostic, trigger) {
      const sanitized = sanitizeNativeBridgeDiagnostic(diagnostic);
      assert.ok(sanitized, 'emitted diagnostic must pass sanitizeNativeBridgeDiagnostic');
      diagnostics.push({ diagnostic: sanitized, trigger });
    },
    randomUUID() { return `op-${++seq}`; },
  };
  return harness;
}

test('needsOfficialRepair enforces configured + unpaused + unhealthy state rules', () => {
  assert.equal(needsOfficialRepair(null), false);
  assert.equal(needsOfficialRepair(baseState({ paused: true })), false);
  assert.equal(needsOfficialRepair(baseState({ paused: null })), false);
  assert.equal(needsOfficialRepair(baseState({ mcp: 'missing' })), false);
  assert.equal(needsOfficialRepair(baseState({ configuration: 'missing' })), false);
  assert.equal(needsOfficialRepair(baseState({ client: 'running', tunnel: 'ready', mcpHealth: 'ready' })), false);
  assert.equal(needsOfficialRepair(baseState({ client: 'running', tunnel: 'ready', mcpHealth: 'idle' })), false);
  assert.equal(needsOfficialRepair(baseState({ client: 'stopped', tunnel: 'not-observed', mcpHealth: 'idle' })), true);
  assert.equal(needsOfficialRepair(baseState({ client: 'stopped', tunnel: 'ready', mcpHealth: 'failed' })), true);
  assert.equal(needsOfficialRepair(baseState({ client: 'running', tunnel: 'stale', mcpHealth: 'idle' })), true);
  assert.equal(needsOfficialRepair(baseState({ client: 'running', tunnel: 'unreachable', mcpHealth: 'ready' })), true);
  assert.equal(needsOfficialRepair(baseState({ client: 'running', tunnel: 'ready', mcpHealth: 'failed' })), true);
});

test('runRecovery never probes bridge when unpermitted, disabled, or blocked', async () => {
  for (const [label, opts, expectedReason] of [
    ['unpermitted', { permitted: false }, 'not-permitted'],
    ['disabled', { localInitial: { [OFFICIAL_AUTO_REPAIR_KEY]: false, [OFFICIAL_REPAIR_BLOCK_KEY]: null } }, 'disabled'],
    ['blocked', { localInitial: { [OFFICIAL_AUTO_REPAIR_KEY]: true, [OFFICIAL_REPAIR_BLOCK_KEY]: { id: 'old', action: 'repair', status: 'unknown' } } }, 'blocked'],
  ]) {
    const h = createHarness(opts);
    const recovery = createOfficialBrowserRecovery(h);
    const outcome = await recovery.runRecovery({ trigger: 'startup' });
    assert.deepEqual(outcome, { recovered: false, reason: expectedReason }, label);
    assert.equal(h.nativeCalls.length, 0, `${label} must not call native host`);
    assert.ok(h.clearedAlarms.length >= 1 && h.clearedAlarms.every(a => a === OFFICIAL_RECOVERY_ALARM));
  }
});

test('runRecovery falls back to BROWSER_WAKE_HOST on host-absent/transport and repairs on wake host', async () => {
  const h = createHarness({
    onSend(host, request) {
      if (host === HOST) throw new Error('Specified native messaging host not found.');
      assert.equal(host, BROWSER_WAKE_HOST);
      if (request.action === 'official-tunnel-status') {
        return { version: 1, id: request.id, action: request.action, ok: true, state: baseState() };
      }
      assert.equal(request.action, 'official-runtime-repair');
      return {
        version: 1, id: request.id, action: request.action, ok: true,
        operation: { id: request.id, action: 'repair', status: 'settled' },
        state: baseState({ client: 'running', tunnel: 'ready', mcpHealth: 'ready' }),
      };
    },
  });
  const recovery = createOfficialBrowserRecovery(h);
  const outcome = await recovery.runRecovery({ trigger: 'startup' });
  assert.deepEqual(outcome, { recovered: true, reason: 'settled' });
  assert.deepEqual(h.nativeCalls.map(([host, req]) => [host, req.action]), [
    [HOST, 'official-tunnel-status'],
    [BROWSER_WAKE_HOST, 'official-tunnel-status'],
    [BROWSER_WAKE_HOST, 'official-runtime-repair'],
  ]);
  assert.equal(h.localData[OFFICIAL_REPAIR_BLOCK_KEY], null);
  assert.equal(h.sessionData[OFFICIAL_RECOVERY_SESSION_KEY].ready, true);
  assert.equal(h.diagnostics.length, 1);
  assert.equal(h.diagnostics[0].diagnostic.action, 'official-runtime-repair');
  assert.equal(h.diagnostics[0].diagnostic.host, 'device-wake');
  assert.equal(h.diagnostics[0].diagnostic.operationStatus, 'settled');
});

test('runRecovery does not fall back on invalid-response and does not schedule infinite retries', async () => {
  const h = createHarness({
    onSend() { return { version: 1, bogus: true }; },
  });
  const recovery = createOfficialBrowserRecovery(h);
  const outcome = await recovery.runRecovery({ trigger: 'startup' });
  assert.deepEqual(outcome, { recovered: false, reason: 'probe-unavailable' });
  assert.equal(h.nativeCalls.length, 1);
  assert.equal(h.nativeCalls[0][0], HOST);
  assert.equal(h.alarmCalls.length, 0);
  assert.equal(h.diagnostics.length, 1);
  assert.equal(h.diagnostics[0].diagnostic.reason, 'invalid-response');
});

test('runRecovery persists unknown block BEFORE controlOfficialRuntime and aborts on storage failure', async () => {
  const failing = createHarness({
    localSetFails: true,
    onSend(_host, request) {
      return { version: 1, id: request.id, action: request.action, ok: true, state: baseState() };
    },
  });
  const failingOutcome = await createOfficialBrowserRecovery(failing).runRecovery({ trigger: 'startup' });
  assert.deepEqual(failingOutcome, { recovered: false, reason: 'storage-failed' });
  assert.deepEqual(failing.nativeCalls.map(([, r]) => r.action), ['official-tunnel-status']);
  assert.equal(failing.diagnostics[0].diagnostic.operationStatus, 'unknown');

  const working = createHarness({
    onSend(_host, request) {
      if (request.action === 'official-tunnel-status') {
        return { version: 1, id: request.id, action: request.action, ok: true, state: baseState() };
      }
      assert.deepEqual(working.localData[OFFICIAL_REPAIR_BLOCK_KEY], {
        id: 'op-1', action: 'repair', status: 'unknown',
      });
      return {
        version: 1, id: request.id, action: request.action, ok: true,
        operation: { id: request.id, action: 'repair', status: 'in-progress' },
        state: baseState(),
      };
    },
  });
  const inProgress = await createOfficialBrowserRecovery(working).runRecovery({ trigger: 'startup' });
  assert.deepEqual(inProgress, { recovered: false, reason: 'repair-unconfirmed' });
  assert.deepEqual(working.localData[OFFICIAL_REPAIR_BLOCK_KEY], {
    id: 'op-1', action: 'repair', status: 'unknown',
  });
  assert.equal(working.diagnostics[0].diagnostic.operationStatus, 'in-progress');
  const blockedRetry = await createOfficialBrowserRecovery(working).runRecovery({ trigger: 'alarm' });
  assert.deepEqual(blockedRetry, { recovered: false, reason: 'blocked' });
  assert.equal(working.nativeCalls.length, 2);
});

test('runRecovery caps retries at MAX_BOOT_RETRIES and stops retry alarms if storage.session.set fails', async () => {
  const failingSession = createHarness({
    sessionSetFails: true,
    onSend(host) {
      if (host === HOST || host === BROWSER_WAKE_HOST) throw new Error('Specified native messaging host not found.');
    },
  });
  const sessionFailOutcome = await createOfficialBrowserRecovery(failingSession).runRecovery({ trigger: 'startup' });
  assert.deepEqual(sessionFailOutcome, { recovered: false, reason: 'session-write-failed' });
  assert.equal(failingSession.alarmCalls.length, 0);

  const missingSessionSet = createHarness({
    onSend(host) {
      if (host === HOST || host === BROWSER_WAKE_HOST) throw new Error('Specified native messaging host not found.');
    },
  });
  missingSessionSet.storageSession = { async get() { return {}; } };
  const missingSetOutcome = await createOfficialBrowserRecovery(missingSessionSet).runRecovery({ trigger: 'startup' });
  assert.deepEqual(missingSetOutcome, { recovered: false, reason: 'session-write-failed' });
  assert.equal(missingSessionSet.alarmCalls.length, 0);

  const bounded = createHarness({
    onSend(_host, request) {
      if (request.action === 'official-tunnel-status') {
        return { version: 1, id: request.id, action: request.action, ok: true, state: baseState() };
      }
      return {
        version: 1, id: request.id, action: request.action, ok: true,
        operation: { id: request.id, action: 'repair', status: 'not-executed' },
        state: baseState(),
      };
    },
  });
  const recovery = createOfficialBrowserRecovery(bounded);
  assert.equal(MAX_BOOT_RETRIES, 2);
  assert.deepEqual(await recovery.runRecovery({ trigger: 'startup' }), { recovered: false, reason: 'retry-scheduled' });
  assert.deepEqual(await recovery.runRecovery({ trigger: 'alarm' }), { recovered: false, reason: 'retry-scheduled' });
  assert.deepEqual(await recovery.runRecovery({ trigger: 'alarm' }), { recovered: false, reason: 'retries-exhausted' });
  assert.equal(bounded.alarmCalls.length, 2);
  assert.deepEqual(bounded.alarmCalls[0], [OFFICIAL_RECOVERY_ALARM, { delayInMinutes: 0.5 }]);
  assert.equal(bounded.localData[OFFICIAL_REPAIR_BLOCK_KEY], null);

  const alreadyRecoveredOnNotExecuted = createHarness({
    onSend(_host, request) {
      if (request.action === 'official-tunnel-status') {
        return { version: 1, id: request.id, action: request.action, ok: true, state: baseState() };
      }
      return {
        version: 1, id: request.id, action: request.action, ok: true,
        operation: { id: request.id, action: 'repair', status: 'not-executed' },
        state: baseState({ client: 'running', tunnel: 'ready', mcpHealth: 'ready' }),
      };
    },
  });
  assert.deepEqual(
    await createOfficialBrowserRecovery(alreadyRecoveredOnNotExecuted).runRecovery({ trigger: 'startup' }),
    { recovered: false, reason: 'no-longer-needed' },
  );
  assert.equal(alreadyRecoveredOnNotExecuted.alarmCalls.length, 0);
  assert.equal(alreadyRecoveredOnNotExecuted.sessionData[OFFICIAL_RECOVERY_SESSION_KEY].ready, true);
  assert.equal(alreadyRecoveredOnNotExecuted.localData[OFFICIAL_REPAIR_BLOCK_KEY], null);
});

test('startup queues under Web Lock while initialize uses ifAvailable and yields to startup', async () => {
  let releaseProbe;
  const h = createHarness({
    async onSend(_host, request) {
      if (request.action === 'official-tunnel-status') {
        await new Promise(resolve => { releaseProbe = resolve; });
        return { version: 1, id: request.id, action: request.action, ok: true, state: baseState({ client: 'running', tunnel: 'ready', mcpHealth: 'ready' }) };
      }
      throw new Error('unexpected action');
    },
  });
  const recovery = createOfficialBrowserRecovery(h);
  const startupPromise = recovery.runRecovery({ trigger: 'startup' });
  while (!releaseProbe) await new Promise(r => setTimeout(r, 0));
  const initWhileBusy = await recovery.runRecovery({ trigger: 'initialize' });
  assert.deepEqual(initWhileBusy, { recovered: false, reason: 'lock-busy' });
  releaseProbe();
  assert.deepEqual(await startupPromise, { recovered: false, reason: 'already-ready' });
  assert.deepEqual(await recovery.runRecovery({ trigger: 'initialize' }), { recovered: false, reason: 'already-checked' });
  assert.deepEqual(h.lockCalls.map(c => c.options), [null, { ifAvailable: true }, { ifAvailable: true }]);
});

test('runRecovery fails closed with block-clear-failed when clearing repair block fails post-repair', async () => {
  const h = createHarness({
    onSend(_host, request, harness) {
      if (request.action === 'official-tunnel-status') {
        return { version: 1, id: request.id, action: request.action, ok: true, state: baseState() };
      }
      if (request.action === 'official-runtime-repair') {
        harness.failNextLocalSet = 1;
        return {
          version: 1, id: request.id, action: request.action, ok: true,
          operation: { id: request.id, action: 'repair', status: 'settled' },
          state: baseState({ client: 'running', tunnel: 'ready', mcpHealth: 'ready' }),
        };
      }
      throw new Error('unexpected action');
    },
  });
  const res = await createOfficialBrowserRecovery(h).runRecovery({ trigger: 'startup' });
  assert.equal(res && res.recovered === false && res.reason === 'block-clear-failed', true);
  assert.ok(h.localData[OFFICIAL_REPAIR_BLOCK_KEY] && typeof h.localData[OFFICIAL_REPAIR_BLOCK_KEY].id === 'string');
  assert.deepEqual(h.clearedAlarms, [OFFICIAL_RECOVERY_ALARM, OFFICIAL_RECOVERY_ALARM]);
  assert.equal(h.diagnostics.at(-1).diagnostic.operationStatus, 'unknown');
  assert.equal(h.diagnostics.at(-1).diagnostic.outcome, 'unavailable');
});

test('runRecovery invokes recoverOfficialTunnelFleet only when officialFleetAutoRepairV1 is enabled', async () => {
  const withoutFleet = createHarness({
    localInitial: { [OFFICIAL_AUTO_REPAIR_KEY]: false, [OFFICIAL_FLEET_AUTO_REPAIR_KEY]: false, [OFFICIAL_REPAIR_BLOCK_KEY]: null },
  });
  assert.deepEqual(await createOfficialBrowserRecovery(withoutFleet).runRecovery({ trigger: 'startup' }), { recovered: false, reason: 'disabled' });
  assert.equal(withoutFleet.nativeCalls.length, 0);

  const fleetOnly = createHarness({
    localInitial: { [OFFICIAL_AUTO_REPAIR_KEY]: false, [OFFICIAL_FLEET_AUTO_REPAIR_KEY]: true, [OFFICIAL_REPAIR_BLOCK_KEY]: null },
    onSend(_host, request) {
      if (request.action === 'official-tunnel-status') {
        return { version: 1, id: request.id, action: request.action, ok: true, state: baseState({ client: 'running', tunnel: 'ready', mcpHealth: 'ready' }) };
      }
      if (request.action === 'official-tunnel-fleet-recover') {
        return {
          version: 1,
          id: request.id,
          action: request.action,
          ok: true,
          operation: { id: request.id, action: 'recover-all', status: 'settled' },
          fleet: { fleetAvailable: true, clientCount: 2, aliases: [] },
        };
      }
      throw new Error('unexpected action: ' + request.action);
    },
  });
  assert.deepEqual(await createOfficialBrowserRecovery(fleetOnly).runRecovery({ trigger: 'startup' }), { recovered: true, reason: 'fleet-settled' });
  assert.deepEqual(fleetOnly.nativeCalls.map(([, r]) => r.action), ['official-tunnel-status', 'official-tunnel-fleet-recover']);

  const fleetAlreadyHealthy = createHarness({
    localInitial: { [OFFICIAL_AUTO_REPAIR_KEY]: true, [OFFICIAL_FLEET_AUTO_REPAIR_KEY]: true, [OFFICIAL_REPAIR_BLOCK_KEY]: null },
    onSend(_host, request) {
      if (request.action === 'official-tunnel-status') {
        return { version: 1, id: request.id, action: request.action, ok: true, state: baseState({ client: 'running', tunnel: 'ready', mcpHealth: 'ready' }) };
      }
      if (request.action === 'official-tunnel-fleet-recover') {
        return {
          version: 1,
          id: request.id,
          action: request.action,
          ok: true,
          operation: { id: request.id, action: 'recover-all', status: 'not-executed' },
          fleet: {
            fleetAvailable: true,
            clientCount: 2,
            aliases: [
              { alias: 'p1', tunnelIdSuffix: '1111aaaa', configuration: 'configured', paused: false, profileInitNotification: true, client: 'running', tunnel: 'ready', mcpState: 'discovered', initializeOk: true, serverDiscoverOk: true, toolCount: 18 },
              { alias: 'p2', tunnelIdSuffix: '2222bbbb', configuration: 'configured', paused: true, profileInitNotification: true, client: 'stopped', tunnel: 'not-observed', mcpState: 'not_observed', initializeOk: false, serverDiscoverOk: false, toolCount: 0 },
            ],
          },
        };
      }
      throw new Error('unexpected action: ' + request.action);
    },
  });
  assert.deepEqual(await createOfficialBrowserRecovery(fleetAlreadyHealthy).runRecovery({ trigger: 'startup' }), { recovered: false, reason: 'already-ready' });
  assert.equal(fleetAlreadyHealthy.alarmCalls.length, 0, 'already-healthy fleet must not schedule redundant boot retry alarm');
});

test('Phase 6 D3: runRecovery retries single transient startup transport failure on primary host without waking fallback or emitting unavailable diagnostic', async () => {
  let statusAttempts = 0;
  const h = createHarness({
    onSend(host, request) {
      assert.equal(host, HOST);
      assert.equal(request.action, 'official-tunnel-status');
      statusAttempts += 1;
      if (statusAttempts === 1) throw new Error('Transient startup transport blip');
      return {
        version: 1,
        id: request.id,
        action: request.action,
        ok: true,
        state: baseState({ client: 'running', tunnel: 'ready', mcpHealth: 'ready' }),
      };
    },
  });
  const outcome = await createOfficialBrowserRecovery(h).runRecovery({ trigger: 'startup' });
  assert.deepEqual(outcome, { recovered: false, reason: 'already-ready' });
  assert.equal(statusAttempts, 2);
  assert.equal(h.nativeCalls.length, 2);
  assert.deepEqual(h.nativeCalls.map(([host]) => host), [HOST, HOST]);
  assert.equal(h.diagnostics.length, 0, 'must not record premature unavailable diagnostic when 350ms retry succeeds');
});
