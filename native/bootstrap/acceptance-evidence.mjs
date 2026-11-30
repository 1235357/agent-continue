import { createHash } from 'node:crypto';
import path from 'node:path';

const auditKeys = ['callId', 'outcome', 'pid', 'time', 'tool'];
const setupKeys = ['format', 'version', 'status', 'providerVersion', 'tunnelRelease', 'target',
  'extensionId', 'nativeHost', 'requestSha256', 'configured', 'activated', 'authenticationVerified',
  'nativeRegistrationVerified', 'chatAuthorizationVerified', 'protectedInstallationVerified', 'nativeDependenciesVerified'];
const tools = new Set(['windows_status', 'windows_powershell', 'research_ssh']);
const surfaces = new Set(['dot', 'chatgpt']);
const destinations = new Set(['windows', 'zye-15', 'zye-18']);
const bindingKeys = ['callId', 'tool', 'surface', 'destination'];
const requirementKeys = ['name', 'callId', 'tool', 'surface', 'destination'];
const outcomes = new Set(['started', 'succeeded', 'failed', 'unknown_outcome']);
const exactKeys = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).sort().join('\n') === [...keys].sort().join('\n');
const fail = code => { const error = new Error(code); error.code = code; throw error; };
const callIdPrefix = value => typeof value === 'string' ? value.slice(0, 8) : '';
const validCallId = value => typeof value === 'string' && value.length > 0 && value.length <= 128 &&
  !/[\x00-\x1f\x7f]/.test(value);
const validTime = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(value) &&
  Number.isFinite(Date.parse(value));
const compatibleDestination = (tool, destination) => tool === 'windows_status' ? destination === 'windows' :
  tool === 'research_ssh' && (destination === 'zye-15' || destination === 'zye-18');

export function parseCallBindings(input) {
  const bytes = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (bytes.length > 64 * 1024) fail('acceptance_binding_size');
  let text, value;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { fail('acceptance_binding_invalid'); }
  try { value = JSON.parse(text); }
  catch { fail('acceptance_binding_invalid'); }
  if (!exactKeys(value, ['format', 'version', 'calls']) ||
      value.format !== 'agent-continue-acceptance-call-bindings' || value.version !== 1 ||
      !Array.isArray(value.calls) || !value.calls.length || value.calls.length > 64 ||
      text !== JSON.stringify(value) + '\n') fail('acceptance_binding_invalid');
  const records = new Map();
  for (const call of value.calls) {
    if (!exactKeys(call, bindingKeys) || !validCallId(call.callId) || !tools.has(call.tool) ||
        !surfaces.has(call.surface) || !destinations.has(call.destination) ||
        !compatibleDestination(call.tool, call.destination) || records.has(call.callId)) {
      fail('acceptance_binding_invalid');
    }
    records.set(call.callId, Object.freeze({ tool: call.tool, surface: call.surface,
      destination: call.destination }));
  }
  return records;
}

export function parseToolAudit(input) {
  const bytes = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (bytes.length > 16 * 1024 * 1024) fail('acceptance_audit_size');
  const text = bytes.toString('utf8');
  if (!text) return new Map();
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  if (!lines.length || lines.some(line => !line)) fail('acceptance_audit_line');
  const records = new Map();
  for (const line of lines) {
    let value;
    try { value = JSON.parse(line); }
    catch { fail('acceptance_audit_json'); }
    if (!exactKeys(value, auditKeys) || !validCallId(value.callId) || !outcomes.has(value.outcome) ||
        !tools.has(value.tool) || !Number.isSafeInteger(value.pid) || value.pid <= 0 || !validTime(value.time)) {
      fail('acceptance_audit_record');
    }
    const time = Date.parse(value.time);
    let record = records.get(value.callId);
    if (!record) {
      record = { tool: value.tool, pid: value.pid, started: null, terminalOutcome: null, terminalTime: null };
      records.set(value.callId, record);
    }
    if (record.tool !== value.tool || record.pid !== value.pid) fail('acceptance_audit_identity');
    if (value.outcome === 'started') {
      if (record.started !== null) fail('acceptance_audit_duplicate_started');
      record.started = time;
    } else {
      if (record.terminalOutcome !== null) fail('acceptance_audit_duplicate_terminal');
      record.terminalOutcome = value.outcome;
      record.terminalTime = time;
    }
  }
  for (const record of records.values()) {
    if (record.started === null || record.terminalOutcome === null || record.terminalTime < record.started) {
      fail('acceptance_audit_incomplete_pair');
    }
  }
  return records;
}

export function verifyCallPair(audit, callId, tool) {
  if (!(audit instanceof Map) || !validCallId(callId) || !tools.has(tool)) {
    return { ok: false, reason: 'acceptance_call_invalid', callIdPrefix: callIdPrefix(callId) };
  }
  const record = audit.get(callId);
  if (!record) return { ok: false, reason: 'acceptance_call_missing', callIdPrefix: callIdPrefix(callId) };
  if (record.tool !== tool) return { ok: false, reason: 'acceptance_call_tool_mismatch', callIdPrefix: callIdPrefix(callId) };
  if (record.terminalOutcome !== 'succeeded') {
    return { ok: false, reason: 'acceptance_call_not_succeeded', callIdPrefix: callIdPrefix(callId),
      outcome: record.terminalOutcome };
  }
  return { ok: true, callIdPrefix: callIdPrefix(callId), tool, pid: record.pid,
    startedAt: new Date(record.started).toISOString(), succeededAt: new Date(record.terminalTime).toISOString() };
}

export function verifySetupReceipt(value, extensionId) {
  if (!exactKeys(value, setupKeys) || value.format !== 'agent-continue-device-setup-result' ||
      typeof value.version !== 'number' || !Number.isInteger(value.version) || value.version !== 1 || value.status !== 'configured' ||
      typeof value.providerVersion !== 'string' || !value.providerVersion ||
      typeof value.tunnelRelease !== 'string' || !value.tunnelRelease || value.target !== 'windows' ||
      typeof extensionId !== 'string' || !/^[a-p]{32}$/.test(extensionId) || value.extensionId !== extensionId ||
      value.nativeHost !== 'com.agentcontinue.device_control' ||
      typeof value.requestSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.requestSha256) ||
      value.configured !== true || value.activated !== false || value.authenticationVerified !== false ||
      value.nativeRegistrationVerified !== false || value.chatAuthorizationVerified !== false ||
      value.protectedInstallationVerified !== false || value.nativeDependenciesVerified !== false) {
    return { ok: false, reason: 'acceptance_setup_receipt_invalid' };
  }
  return { ok: true, status: value.status, extensionIdPrefix: extensionId.slice(0, 8) };
}

const operationHeader = '{"format":"agent-continue-device-operations","version":1}\n';
const operationActions = new Set(['disconnect-and-pause', 'reconnect']);
const operationStatuses = new Set(['in-progress', 'unknown-running', 'settled', 'not-executed', 'unknown']);
const operationIdOK = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(value);
const terminalOperation = value => value === 'settled' || value === 'not-executed';

export function parseLifecycle(input) {
  const bytes = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (bytes.length > 1024) fail('acceptance_lifecycle_size');
  const text = bytes.toString('utf8');
  let value;
  try { value = JSON.parse(text); }
  catch { fail('acceptance_lifecycle_invalid'); }
  if (exactKeys(value, ['format', 'version', 'paused']) && value.format === 'agent-continue-lifecycle' &&
      typeof value.version === 'number' && Number.isInteger(value.version) && value.version === 1 &&
      typeof value.paused === 'boolean' && text === JSON.stringify(value) + '\n') {
    return Object.freeze({ version: 1, paused: value.paused });
  }
  if (exactKeys(value, ['format', 'version', 'paused', 'resumeOnLogin', 'loginGeneration']) &&
      value.format === 'agent-continue-lifecycle' && typeof value.version === 'number' &&
      Number.isInteger(value.version) && value.version === 2 && value.paused === true &&
      value.resumeOnLogin === true && Number.isSafeInteger(value.loginGeneration) && value.loginGeneration >= 0 &&
      text === JSON.stringify(value) + '\n') {
    return Object.freeze({ version: 2, paused: true, resumeOnLogin: true, loginGeneration: value.loginGeneration });
  }
  fail('acceptance_lifecycle_invalid');
}

export function parseOperationJournal(input) {
  const bytes = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (bytes.length > 2 * 1024 * 1024) fail('acceptance_operations_size');
  const text = bytes.toString('utf8');
  if (!text.startsWith(operationHeader) || !text.endsWith('\n')) fail('acceptance_operations_invalid');
  const operations = new Map(), order = [];
  const rows = text.slice(operationHeader.length).split('\n').slice(0, -1);
  for (const line of rows) {
    let row;
    try { row = JSON.parse(line); }
    catch { fail('acceptance_operations_invalid'); }
    if (!exactKeys(row, ['id', 'action', 'status']) || !operationIdOK(row.id) ||
        !operationActions.has(row.action) || !operationStatuses.has(row.status)) {
      fail('acceptance_operations_invalid');
    }
    if (line !== JSON.stringify(row)) fail('acceptance_operations_invalid');
    const previous = operations.get(row.id);
    if (!previous) {
      if (row.status !== 'in-progress') fail('acceptance_operations_invalid');
      operations.set(row.id, { ...row });
      order.push(row.id);
    } else {
      if (previous.action !== row.action ||
          !(previous.status === 'in-progress' && row.status !== 'in-progress' ||
            previous.status === 'unknown-running' && row.status === 'settled')) {
        fail('acceptance_operations_invalid');
      }
      operations.set(row.id, { ...row });
    }
    if (operations.size > 4096) fail('acceptance_operations_limit');
  }
  return { operations, order };
}

export function verifyControlSnapshots(input) {
  const checks = [];
  const add = (name, ok, reason = 'acceptance_control_invalid', extra = {}) =>
    checks.push({ name, ok: ok === true, ...(ok === true ? extra : { reason }) });
  try {
    if (!input || typeof input !== 'object' || Array.isArray(input) ||
        !operationIdOK(input.pauseOperationId) || !operationIdOK(input.recoveryOperationId) ||
        input.pauseOperationId === input.recoveryOperationId) fail('acceptance_control_invalid');
    const pausedLifecycle = parseLifecycle(input.paused?.lifecycle);
    const paused = parseOperationJournal(input.paused?.operations);
    const pauseRow = paused.operations.get(input.pauseOperationId);
    add('paused', pausedLifecycle.paused === true && pauseRow?.action === 'disconnect-and-pause' &&
      pauseRow.status === 'settled' && [...paused.operations.values()].every(row => terminalOperation(row.status)),
    'acceptance_pause_unsettled', { operationIdPrefix: input.pauseOperationId.slice(0, 8) });

    const revokedLifecycle = parseLifecycle(input.revoked?.lifecycle);
    const revoked = parseOperationJournal(input.revoked?.operations);
    const revokedPause = revoked.operations.get(input.pauseOperationId);
    add('revoked', input.revoked?.revoked === true && revokedLifecycle.paused === true &&
      revokedPause?.action === 'disconnect-and-pause' && revokedPause.status === 'settled' &&
      !revoked.operations.has(input.recoveryOperationId) &&
      [...revoked.operations.values()].every(row => terminalOperation(row.status)),
    'acceptance_revocation_not_isolated', { operationIdPrefix: input.pauseOperationId.slice(0, 8) });

    const recoveredLifecycle = parseLifecycle(input.recovered?.lifecycle);
    const recovered = parseOperationJournal(input.recovered?.operations);
    const recoveredPause = recovered.operations.get(input.pauseOperationId);
    const recoveryRow = recovered.operations.get(input.recoveryOperationId);
    const pauseIndex = recovered.order.indexOf(input.pauseOperationId);
    const recoveryIndex = recovered.order.indexOf(input.recoveryOperationId);
    add('recovered', input.recovered?.revoked === false && recoveredLifecycle.paused === false &&
      recoveredPause?.action === 'disconnect-and-pause' && recoveredPause.status === 'settled' &&
      recoveryRow?.action === 'reconnect' && recoveryRow.status === 'settled' &&
      pauseIndex >= 0 && recoveryIndex > pauseIndex &&
      [...recovered.operations.values()].every(row => terminalOperation(row.status)),
    'acceptance_recovery_not_explicit', { operationIdPrefix: input.recoveryOperationId.slice(0, 8) });
  } catch {
    return { ok: false, checks: checks.length ? checks : [{ name: 'control', ok: false, reason: 'acceptance_control_invalid' }],
      limitations: ['Scheduler pause state and live process quiescence are outside this file-only control check.'] };
  }
  return { ok: checks.every(check => check.ok), checks,
    limitations: ['Scheduler pause state and live process quiescence are outside this file-only control check.',
      'Revocation marker presence is supplied by the caller snapshot and is not inferred from a conversation.'] };
}

const officialControlKeys = ['format', 'version', 'paused', 'alias', 'profileSha256', 'clientPath'];
const officialOperationKeys = ['format', 'version', 'id', 'action', 'status'];
const officialControlActions = new Set(['adopt', 'repair', 'revoke']);
const officialControlStatuses = new Set(['in-progress', 'settled', 'not-executed', 'unknown']);

export function parseOfficialControl(input) {
  if (typeof input !== 'string' || !input.length || input.length > 2048) fail('acceptance_official_control_invalid');
  let value;
  try { value = JSON.parse(input); } catch { fail('acceptance_official_control_invalid'); }
  if (!exactKeys(value, officialControlKeys) || value.format !== 'agent-continue-official-runtime' ||
      !Number.isInteger(value.version) || value.version !== 1 || typeof value.paused !== 'boolean' ||
      typeof value.alias !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(value.alias) ||
      typeof value.profileSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.profileSha256) ||
      typeof value.clientPath !== 'string' || !path.win32.isAbsolute(value.clientPath) ||
      value.clientPath.length > 4096 || /[\x00-\x1f\x7f]/.test(value.clientPath) ||
      input !== JSON.stringify(value) + '\n') fail('acceptance_official_control_invalid');
  return Object.freeze({ paused: value.paused, alias: value.alias,
    profileSha256: value.profileSha256, clientPath: value.clientPath });
}

export function parseOfficialOperation(input) {
  if (typeof input !== 'string' || !input.length || input.length > 1024) fail('acceptance_official_operation_invalid');
  let value;
  try { value = JSON.parse(input); } catch { fail('acceptance_official_operation_invalid'); }
  if (!exactKeys(value, officialOperationKeys) || value.format !== 'agent-continue-official-operation' ||
      !Number.isInteger(value.version) || value.version !== 1 || !operationIdOK(value.id) ||
      !officialControlActions.has(value.action) || !officialControlStatuses.has(value.status) ||
      input !== JSON.stringify(value) + '\n') fail('acceptance_official_operation_invalid');
  return Object.freeze({ id: value.id, action: value.action, status: value.status });
}

const officialCaptureKeys = ['format', 'version', 'phase', 'observedAt', 'operationId',
  'controlSha256', 'operationSha256'];
const officialCapturePhases = new Set(['revoked', 'recovered']);
const officialSha256 = value => createHash('sha256').update(value).digest('hex');

export function parseOfficialCapture(input) {
  if (typeof input !== 'string' || !input.length || input.length > 2048) fail('acceptance_official_capture_invalid');
  let value;
  try { value = JSON.parse(input); } catch { fail('acceptance_official_capture_invalid'); }
  if (!exactKeys(value, officialCaptureKeys) || value.format !== 'agent-continue-official-control-capture' ||
      !Number.isInteger(value.version) || value.version !== 1 || !officialCapturePhases.has(value.phase) ||
      !validTime(value.observedAt) || !operationIdOK(value.operationId) ||
      typeof value.controlSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.controlSha256) ||
      typeof value.operationSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.operationSha256) ||
      input !== JSON.stringify(value) + '\n') fail('acceptance_official_capture_invalid');
  return Object.freeze({ phase: value.phase, observedAt: value.observedAt, operationId: value.operationId,
    controlSha256: value.controlSha256, operationSha256: value.operationSha256 });
}

export function verifyOfficialControlSnapshots(input) {
  const checks = [];
  const add = (name, ok, reason) => checks.push({ name, ok: ok === true, ...(ok === true ? {} : { reason }) });
  try {
    if (!input || typeof input !== 'object' || Array.isArray(input) ||
        !operationIdOK(input.revokeOperationId) || !operationIdOK(input.recoveryOperationId) ||
        input.revokeOperationId === input.recoveryOperationId) fail('acceptance_official_control_invalid');
    const revokedControl = parseOfficialControl(input.revoked?.control);
    const revokedOperation = parseOfficialOperation(input.revoked?.operation);
    const revokedCapture = parseOfficialCapture(input.revoked?.capture);
    const recoveredControl = parseOfficialControl(input.recovered?.control);
    const recoveredOperation = parseOfficialOperation(input.recovered?.operation);
    const recoveredCapture = parseOfficialCapture(input.recovered?.capture);
    add('revoked', revokedControl.paused === true &&
      revokedOperation.id === input.revokeOperationId && revokedOperation.action === 'revoke' &&
      revokedOperation.status === 'settled', 'acceptance_official_revocation_unsettled');
    add('recovered', recoveredControl.paused === false &&
      recoveredOperation.id === input.recoveryOperationId && recoveredOperation.action === 'adopt' &&
      recoveredOperation.status === 'settled', 'acceptance_official_recovery_not_explicit');
    add('binding-stable', revokedControl.alias === recoveredControl.alias &&
      revokedControl.profileSha256 === recoveredControl.profileSha256 &&
      revokedControl.clientPath === recoveredControl.clientPath, 'acceptance_official_binding_drift');
    add('revoked-capture', revokedCapture.phase === 'revoked' &&
      revokedCapture.operationId === revokedOperation.id &&
      revokedCapture.controlSha256 === officialSha256(input.revoked.control) &&
      revokedCapture.operationSha256 === officialSha256(input.revoked.operation),
      'acceptance_official_capture_mismatch');
    add('recovered-capture', recoveredCapture.phase === 'recovered' &&
      recoveredCapture.operationId === recoveredOperation.id &&
      recoveredCapture.controlSha256 === officialSha256(input.recovered.control) &&
      recoveredCapture.operationSha256 === officialSha256(input.recovered.operation),
      'acceptance_official_capture_mismatch');
  } catch {
    return { ok: false, checks: checks.length ? checks : [{ name: 'official-control', ok: false,
      reason: 'acceptance_official_control_invalid' }],
    limitations: ['Official control snapshots are caller-supplied file observations; process quiescence and chat authorization remain separate gates.',
      'The official runtime control record is authoritative; no separate revocation marker is inferred.',
      'Capture metadata binds phase and hashes only; it is not a separate revocation authority.'] };
  }
  return { ok: checks.every(check => check.ok), checks,
    limitations: ['Official control snapshots are caller-supplied file observations; process quiescence and chat authorization remain separate gates.',
      'The official runtime control record is authoritative; no separate revocation marker is inferred.',
      'Capture metadata binds phase and hashes only; it is not a separate revocation authority.'] };
}

const bootKeys = ['Format', 'Version', 'ObservedAt', 'LastBootUpTime', 'PhysicalAdaptersUp',
  'PhysicalIPv4', 'PhysicalDefaultGateways', 'EasyConnectAdapters', 'EasyConnectIPv4',
  'EasyConnectProcesses', 'EasyConnectLoginState', 'EasyConnectLoginObservedAt',
  'EasyConnectAutoLoginObservedAt', 'TunnelClientProcesses', 'TunnelHealthFile', 'McpAuditFile',
  'StartupRepairReceipt', 'ScheduledTasks', 'NetworkProfileEvents', 'LatestReconcileReceipt', 'ActionsTaken'];
const bootLoginStates = new Set(['Online', 'LoginRequired', 'Starting', 'Unknown']);
const validOffsetTime = value => typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) &&
  Number.isFinite(Date.parse(value));
const nonemptyArray = value => Array.isArray(value) && value.length > 0;

export function verifyBootReadiness(value) {
  const checks = [];
  const add = (name, ok, reason, extra = {}) =>
    checks.push({ name, ok: ok === true, ...(ok === true ? extra : { reason }) });
  const schemaOK = exactKeys(value, bootKeys) && value.Format === 'agent-continue-wku-boot-readiness' &&
    Number.isInteger(value.Version) && value.Version === 5 && validOffsetTime(value.ObservedAt) &&
    validOffsetTime(value.LastBootUpTime) && nonemptyArray(value.PhysicalAdaptersUp) &&
    nonemptyArray(value.PhysicalIPv4) && nonemptyArray(value.PhysicalDefaultGateways) &&
    Array.isArray(value.EasyConnectAdapters) && Array.isArray(value.EasyConnectIPv4) &&
    Array.isArray(value.EasyConnectProcesses) && bootLoginStates.has(value.EasyConnectLoginState) &&
    (value.EasyConnectLoginState === 'Unknown' ? value.EasyConnectLoginObservedAt === null :
      validOffsetTime(value.EasyConnectLoginObservedAt)) &&
    (value.EasyConnectAutoLoginObservedAt === null || validOffsetTime(value.EasyConnectAutoLoginObservedAt)) &&
    Array.isArray(value.TunnelClientProcesses) &&
    value.TunnelHealthFile && typeof value.TunnelHealthFile === 'object' && !Array.isArray(value.TunnelHealthFile) &&
    validOffsetTime(value.TunnelHealthFile.LastWriteTime) &&
    value.McpAuditFile && typeof value.McpAuditFile === 'object' && !Array.isArray(value.McpAuditFile) &&
    validOffsetTime(value.McpAuditFile.LastWriteTime) && Array.isArray(value.ScheduledTasks) &&
    (value.StartupRepairReceipt === null || (typeof value.StartupRepairReceipt === 'object' &&
      !Array.isArray(value.StartupRepairReceipt))) &&
    Array.isArray(value.NetworkProfileEvents) && value.LatestReconcileReceipt &&
    typeof value.LatestReconcileReceipt === 'object' && !Array.isArray(value.LatestReconcileReceipt) &&
    Array.isArray(value.ActionsTaken);
  add('boot-schema', schemaOK, 'acceptance_boot_schema');
  if (!schemaOK) return { ok: false, checks,
    limitations: ['Boot readiness snapshots are caller-supplied observations, not proof of packet reachability or sustained operation.'] };
  const observed = Date.parse(value.ObservedAt), boot = Date.parse(value.LastBootUpTime);
  add('observed-after-boot', observed >= boot, 'acceptance_boot_time');
  add('physical-network', value.PhysicalAdaptersUp.every(adapter => adapter?.Status === 'Up'),
    'acceptance_boot_physical_network');
  add('vpn-adapter', value.EasyConnectAdapters.length === 1 &&
    value.EasyConnectAdapters[0]?.Status === 'Up' && nonemptyArray(value.EasyConnectIPv4) &&
    nonemptyArray(value.EasyConnectProcesses), 'acceptance_boot_vpn');
  const loginObserved = Date.parse(value.EasyConnectLoginObservedAt);
  add('vpn-authenticated', value.EasyConnectLoginState === 'Online' &&
    Number.isFinite(loginObserved) && loginObserved > boot && loginObserved <= observed,
  'acceptance_boot_login');
  const autoLoginObserved = Date.parse(value.EasyConnectAutoLoginObservedAt);
  add('vpn-auto-login', Number.isFinite(autoLoginObserved) && autoLoginObserved > boot &&
    autoLoginObserved <= observed && autoLoginObserved <= loginObserved, 'acceptance_boot_auto_login');
  add('tunnel-process', nonemptyArray(value.TunnelClientProcesses), 'acceptance_boot_tunnel');
  const taskState = name => value.ScheduledTasks.find(task => task?.TaskName === name)?.State;
  add('mcp-autostart', ['Ready', 'Running', 'Queued'].includes(taskState('Private Research MCP Admin')) &&
    ['Ready', 'Running', 'Queued'].includes(taskState('Private Research MCP Login Resume')),
  'acceptance_boot_autostart');
  const splitTimestamp = value.LatestReconcileReceipt.At;
  const splitAt = validOffsetTime(splitTimestamp) ? Date.parse(splitTimestamp) : NaN;
  add('split-verified', value.LatestReconcileReceipt.State === 'VerifiedSplit' &&
    value.LatestReconcileReceipt.RolledBack === false && splitAt > boot && splitAt <= observed,
    'acceptance_boot_split');
  const health = Date.parse(value.TunnelHealthFile.LastWriteTime);
  const audit = Date.parse(value.McpAuditFile.LastWriteTime);
  add('health-fresh', health > boot && health <= observed, 'acceptance_boot_health');
  add('audit-fresh', audit > boot && audit <= observed, 'acceptance_boot_audit');
  const receipt = value.StartupRepairReceipt;
  const repairWritten = receipt ? Date.parse(receipt.LastWriteTime) : NaN;
  add('startup-repair', receipt !== null && receipt.Action === 'repair' && receipt.Status === 'settled' &&
    /^startup-[0-9a-f]{32}$/.test(receipt.Id) && Number.isFinite(repairWritten) &&
    repairWritten > boot && repairWritten <= observed, 'acceptance_boot_startup_repair');
  add('read-only', value.ActionsTaken.length === 0, 'acceptance_boot_actions');
  return { ok: checks.every(check => check.ok), checks,
    limitations: ['Boot readiness snapshots are caller-supplied observations, not proof of packet reachability or sustained operation.',
      'EasyConnect login fields are caller-supplied vendor-log observations, not proof of unattended authentication.',
      'The post-boot auto login marker proves an attempt before the online marker, not that no interactive session change occurred.',
      'Process and scheduled-task state can change after the snapshot; live calls and control receipts remain separate gates.'] };
}

export function verifyAcceptanceEvidence({ setupReceipt, extensionId, audit, requirements, bindings }) {
  if (!Array.isArray(requirements) || !requirements.length) return { ok: false, checks: [], limitations: [] };
  const checks = [{ name: 'setup', ...verifySetupReceipt(setupReceipt, extensionId) }], names = new Set(['setup']), seenCallIds = new Set();
  const bindingsAvailable = bindings instanceof Map;
  for (const requirement of requirements) {
    if (!exactKeys(requirement, requirementKeys) || typeof requirement.name !== 'string' ||
        !/^[a-z0-9-]{1,64}$/.test(requirement.name) || names.has(requirement.name) ||
        !validCallId(requirement.callId) || !tools.has(requirement.tool) || !surfaces.has(requirement.surface) ||
        !destinations.has(requirement.destination) || !compatibleDestination(requirement.tool, requirement.destination)) {
      checks.push({ name: 'invalid-requirement', ok: false, reason: 'acceptance_requirement_invalid' });
      continue;
    }
    if (seenCallIds.has(requirement.callId)) {
      checks.push({ name: requirement.name, ok: false, reason: 'acceptance_call_duplicate', callIdPrefix: callIdPrefix(requirement.callId) });
      continue;
    }
    names.add(requirement.name);
    seenCallIds.add(requirement.callId);
    const binding = bindingsAvailable ? bindings.get(requirement.callId) : null;
    if (!binding) {
      checks.push({ name: requirement.name, ok: false, reason: 'acceptance_binding_missing', callIdPrefix: callIdPrefix(requirement.callId) });
      continue;
    }
    if (binding.tool !== requirement.tool || binding.surface !== requirement.surface ||
        binding.destination !== requirement.destination) {
      checks.push({ name: requirement.name, ok: false, reason: 'acceptance_binding_mismatch', callIdPrefix: callIdPrefix(requirement.callId) });
      continue;
    }
    const call = verifyCallPair(audit, requirement.callId, requirement.tool);
    checks.push(call.ok === true ? { name: requirement.name, ...call,
      surface: requirement.surface, destination: requirement.destination } : { name: requirement.name, ...call });
  }
  if (bindingsAvailable) {
    const extra = [...bindings.keys()].filter(callId => !seenCallIds.has(callId)).length;
    if (extra) checks.push({ name: 'bindings-extra', ok: false, reason: 'acceptance_binding_extra', count: extra });
  }
  return { ok: checks.every(check => check.ok === true), checks,
    limitations: ['Surface and destination bindings are caller-supplied and checked for consistency; the verifier cannot authenticate their conversation origin.',
      'A configured setup receipt deliberately does not claim activation, registration, chat authorization or a live device connection.'] };
}
