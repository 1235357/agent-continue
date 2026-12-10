import { HOST, readOfficialTunnelStatus, controlOfficialRuntime, recoverOfficialTunnelFleet } from './device-control.js';
import { BROWSER_WAKE_HOST } from './browser-wake.js';

export const OFFICIAL_RECOVERY_ALARM = 'agent-continue-official-recovery-retry';
export const OFFICIAL_AUTO_REPAIR_KEY = 'officialRuntimeAutoRepairV1';
export const OFFICIAL_FLEET_AUTO_REPAIR_KEY = 'officialFleetAutoRepairV1';
export const OFFICIAL_REPAIR_BLOCK_KEY = 'officialRuntimeRepairBlockedV1';
export const OFFICIAL_RECOVERY_SESSION_KEY = 'officialBrowserRecoverySessionV1';
export const OFFICIAL_RECOVERY_LOCK_NAME = 'agent-continue-official-recovery-v1';
export const MAX_BOOT_RETRIES = 2;

const RETRY_DELAY_MINUTES = 0.5;
const VALID_REASONS = new Set(['observed', 'host-absent', 'timeout', 'transport', 'invalid-response', 'rejected']);
const toBridgeHost = host => (host === BROWSER_WAKE_HOST ? 'device-wake' : 'device-control');
const toBridgeReason = reason => (VALID_REASONS.has(reason) ? reason : 'transport');

/**
 * Determine whether an observed official tunnel runtime needs automated repair.
 * Requires configured MCP & tunnel settings plus paused === false.
 * @param {object|null|undefined} state
 * @returns {boolean}
 */
export function needsOfficialRepair(state) {
  return Boolean(
    state &&
    state.mcp === 'configured' &&
    state.configuration === 'configured' &&
    state.paused === false &&
    (
      (state.client === 'stopped' && (state.tunnel !== 'ready' || state.mcpHealth === 'failed')) ||
      (state.client === 'running' && (['unreachable', 'stale'].includes(state.tunnel) || state.mcpHealth === 'failed'))
    )
  );
}

function normalizeSession(raw) {
  const obj = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return {
    attempts: Number.isSafeInteger(obj.attempts) && obj.attempts >= 0 ? obj.attempts : 0,
    ready: obj.ready === true,
    checked: obj.checked === true,
    startupSeen: obj.startupSeen === true,
    lastAt: Number.isSafeInteger(obj.lastAt) && obj.lastAt >= 0 ? obj.lastAt : 0,
  };
}

/**
 * Create the service-worker recovery controller for official OpenAI MCP tunnels.
 * Runs only on explicit opt-in, permission, unpaused state, and empty repair block.
 * @param {object} deps
 */
export function createOfficialBrowserRecovery({
  runtime,
  permissions,
  storageLocal,
  storageSession,
  alarms,
  locks,
  recordDiagnostic,
  randomUUID = () => globalThis.crypto.randomUUID(),
} = {}) {
  let localLock = Promise.resolve();
  let localLockBusy = false;

  async function withLock(ifAvailable, work) {
    if (typeof locks?.request === 'function') {
      return locks.request(OFFICIAL_RECOVERY_LOCK_NAME, ...(ifAvailable ? [{ ifAvailable: true }] : []), async lock => {
        if (ifAvailable && !lock) return { recovered: false, reason: 'lock-busy' };
        return work();
      });
    }
    if (ifAvailable && localLockBusy) return { recovered: false, reason: 'lock-busy' };
    const run = async () => {
      localLockBusy = true;
      try { return await work(); }
      finally { localLockBusy = false; }
    };
    const next = localLock.then(run, run);
    localLock = next.catch(() => undefined);
    return next;
  }

  async function writeSession(session) {
    if (typeof storageSession?.set !== 'function') return false;
    try {
      await storageSession.set({ [OFFICIAL_RECOVERY_SESSION_KEY]: normalizeSession(session) });
      return true;
    } catch {
      return false;
    }
  }

  async function clearRetryAlarm() {
    if (typeof alarms?.clear !== 'function') return;
    try { await alarms.clear(OFFICIAL_RECOVERY_ALARM); } catch {}
  }

  async function scheduleRetryAlarm() {
    if (typeof alarms?.create !== 'function') return;
    try { await alarms.create(OFFICIAL_RECOVERY_ALARM, { delayInMinutes: RETRY_DELAY_MINUTES }); } catch {}
  }

  async function emitDiagnostic(diagnostic, trigger) {
    if (typeof recordDiagnostic !== 'function') return;
    try { await recordDiagnostic(diagnostic, trigger); } catch {}
  }

  async function runRecovery({ trigger = 'initialize', allowAlarm = true } = {}) {
    return withLock(trigger === 'initialize', async () => {
      let rawSession;
      try {
        rawSession = (await storageSession?.get?.([OFFICIAL_RECOVERY_SESSION_KEY]))?.[OFFICIAL_RECOVERY_SESSION_KEY];
      } catch { rawSession = null; }
      let session = normalizeSession(rawSession);

      if (trigger === 'startup') {
        session = { attempts: 0, ready: false, checked: false, startupSeen: true, lastAt: Date.now() };
        await clearRetryAlarm();
      } else if (trigger === 'initialize' && (session.startupSeen || session.checked)) {
        return { recovered: false, reason: 'already-checked' };
      }

      let permitted = false;
      if (typeof permissions?.contains === 'function') {
        try { permitted = (await permissions.contains({ permissions: ['nativeMessaging'] })) === true; }
        catch { permitted = false; }
      }
      if (!permitted) {
        await writeSession({ ...session, checked: true, ready: false, lastAt: Date.now() });
        await clearRetryAlarm();
        return { recovered: false, reason: 'not-permitted' };
      }

      let stored;
      try {
        stored = await storageLocal?.get?.([OFFICIAL_AUTO_REPAIR_KEY, OFFICIAL_REPAIR_BLOCK_KEY, OFFICIAL_FLEET_AUTO_REPAIR_KEY]);
      } catch {
        await writeSession({ ...session, checked: true, ready: false, lastAt: Date.now() });
        await clearRetryAlarm();
        return { recovered: false, reason: 'disabled' };
      }
      const autoRepair = stored?.[OFFICIAL_AUTO_REPAIR_KEY];
      const fleetAutoRepair = stored?.[OFFICIAL_FLEET_AUTO_REPAIR_KEY] === true;
      const block = stored?.[OFFICIAL_REPAIR_BLOCK_KEY];
      if ((autoRepair !== true && !fleetAutoRepair) || block != null) {
        await writeSession({ ...session, checked: true, ready: false, lastAt: Date.now() });
        await clearRetryAlarm();
        return { recovered: false, reason: block != null ? 'blocked' : 'disabled' };
      }

      const probeStart = Date.now();
      let activeHost = HOST;
      let probe = await readOfficialTunnelStatus(runtime, undefined, 5000, activeHost, { retryTransportOnce: true });
      if (probe.kind === 'unavailable' && ['host-absent', 'transport'].includes(probe.reason)) {
        activeHost = BROWSER_WAKE_HOST;
        probe = await readOfficialTunnelStatus(runtime, undefined, 5000, activeHost, { retryTransportOnce: true });
      }

      if (probe.kind !== 'observed') {
        await emitDiagnostic({
          code: 'native-bridge',
          action: 'official-tunnel-status',
          host: toBridgeHost(activeHost),
          outcome: probe.kind === 'rejected' ? 'rejected' : 'unavailable',
          reason: toBridgeReason(probe.reason),
          durationMs: Math.max(0, Math.round(Date.now() - probeStart)),
        }, trigger);
        if (allowAlarm === true && typeof alarms?.create === 'function' && session.attempts < MAX_BOOT_RETRIES && probe.reason !== 'invalid-response') {
          const saved = await writeSession({ ...session, attempts: session.attempts + 1, checked: true, ready: false, lastAt: Date.now() });
          if (!saved) {
            await clearRetryAlarm();
            return { recovered: false, reason: 'session-write-failed' };
          }
          await scheduleRetryAlarm();
          return { recovered: false, reason: 'probe-retry-scheduled' };
        }
        await writeSession({ ...session, checked: true, ready: false, lastAt: Date.now() });
        await clearRetryAlarm();
        return { recovered: false, reason: 'probe-unavailable' };
      }

      let fleetRecovered = false;
      let fleetPendingRetry = false;
      if (fleetAutoRepair) {
        try {
          const fleetId = randomUUID();
          const fleetResult = await recoverOfficialTunnelFleet(runtime, fleetId, 60000, activeHost);
          if (fleetResult?.kind === 'observed' && fleetResult.operation?.status === 'settled') {
            fleetRecovered = true;
          } else if (fleetResult?.kind === 'observed' && fleetResult.operation?.status === 'not-executed' &&
              fleetResult.fleet?.fleetAvailable === true && Array.isArray(fleetResult.fleet.aliases) &&
              fleetResult.fleet.aliases.filter(item => item.paused === false).every(item =>
                item.configuration === 'configured' && item.client === 'running' && item.tunnel === 'ready' && item.mcpState !== 'failed')) {
            fleetPendingRetry = false;
          } else {
            fleetPendingRetry = true;
          }
        } catch {
          fleetPendingRetry = true;
        }
      }
      if (autoRepair !== true || !needsOfficialRepair(probe.state)) {
        if (fleetPendingRetry && allowAlarm === true && typeof alarms?.create === 'function' && session.attempts < MAX_BOOT_RETRIES) {
          const saved = await writeSession({ ...session, attempts: session.attempts + 1, checked: true, ready: false, lastAt: Date.now() });
          if (saved) {
            await scheduleRetryAlarm();
            return { recovered: false, reason: 'fleet-retry-scheduled' };
          }
        }
        await writeSession({ ...session, checked: true, ready: !fleetPendingRetry, lastAt: Date.now() });
        await clearRetryAlarm();
        return fleetRecovered ? { recovered: true, reason: 'fleet-settled' }
          : fleetPendingRetry ? { recovered: false, reason: 'fleet-unsettled' }
          : { recovered: false, reason: 'already-ready' };
      }

      const id = randomUUID();
      try {
        await storageLocal.set({ [OFFICIAL_REPAIR_BLOCK_KEY]: { id, action: 'repair', status: 'unknown' } });
      } catch {
        await emitDiagnostic({
          code: 'native-bridge',
          action: 'official-runtime-repair',
          host: toBridgeHost(activeHost),
          outcome: 'unavailable',
          reason: 'transport',
          durationMs: 0,
          operationId: id,
          operationAction: 'repair',
          operationStatus: 'unknown',
        }, trigger);
        await writeSession({ ...session, checked: true, ready: false, lastAt: Date.now() });
        await clearRetryAlarm();
        return { recovered: false, reason: 'storage-failed' };
      }

      const repairStart = Date.now();
      let result;
      try {
        result = await controlOfficialRuntime(runtime, 'repair', id, 45000, activeHost);
      } catch {
        result = { kind: 'unavailable', reason: 'transport' };
      }
      const repairDurationMs = Math.max(0, Math.round(Date.now() - repairStart));

      await emitDiagnostic({
        code: 'native-bridge',
        action: 'official-runtime-repair',
        host: toBridgeHost(activeHost),
        outcome: result.kind === 'observed' ? 'observed' : result.kind === 'rejected' ? 'rejected' : 'unavailable',
        reason: result.kind === 'observed' ? 'observed' : toBridgeReason(result.reason ?? (result.kind === 'rejected' ? 'rejected' : 'transport')),
        durationMs: repairDurationMs,
        operationId: id,
        operationAction: 'repair',
        operationStatus: result.kind === 'observed' ? result.operation.status : 'unknown',
        ...(result.state ? { officialState: result.state } : {}),
      }, trigger);

      if (result.kind === 'observed' && ['settled', 'not-executed'].includes(result.operation.status)) {
        try {
          await storageLocal.set({ [OFFICIAL_REPAIR_BLOCK_KEY]: null });
        } catch {
          await emitDiagnostic({
            code: 'native-bridge',
            action: 'official-runtime-repair',
            host: toBridgeHost(activeHost),
            outcome: 'unavailable',
            reason: 'transport',
            durationMs: 0,
            operationId: id,
            operationAction: 'repair',
            operationStatus: 'unknown',
          }, trigger);
          await writeSession({ ...session, checked: true, ready: false, lastAt: Date.now() });
          await clearRetryAlarm();
          return { recovered: false, reason: 'block-clear-failed' };
        }

        const nextState = result.state ?? probe.state;
        const stillUnhealthy = needsOfficialRepair(nextState);
        if (!stillUnhealthy) {
          await writeSession({ ...session, checked: true, ready: true, lastAt: Date.now() });
          await clearRetryAlarm();
          return {
            recovered: result.operation.status === 'settled',
            reason: result.operation.status === 'settled' ? 'settled' : 'no-longer-needed',
          };
        }
        if (allowAlarm === true && typeof alarms?.create === 'function' && session.attempts < MAX_BOOT_RETRIES) {
          const saved = await writeSession({ ...session, attempts: session.attempts + 1, checked: true, ready: false, lastAt: Date.now() });
          if (!saved) {
            await clearRetryAlarm();
            return { recovered: false, reason: 'session-write-failed' };
          }
          await scheduleRetryAlarm();
          return { recovered: false, reason: 'retry-scheduled' };
        }
        await writeSession({ ...session, checked: true, ready: false, lastAt: Date.now() });
        await clearRetryAlarm();
        return { recovered: false, reason: 'retries-exhausted' };
      }

      await writeSession({ ...session, checked: true, ready: false, lastAt: Date.now() });
      await clearRetryAlarm();
      return { recovered: false, reason: 'repair-unconfirmed' };
    });
  }

  return Object.freeze({ runRecovery });
}
