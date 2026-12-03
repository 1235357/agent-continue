import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseToolAudit, parseCallBindings, verifyAcceptanceEvidence, verifyControlSnapshots,
  verifyOfficialControlSnapshots, verifyBootReadiness } from '../native/bootstrap/acceptance-evidence.mjs';

const legacyControl = ['--paused-state-dir', '--revoked-state-dir', '--recovered-state-dir', '--revoked-marker',
  '--recovered-marker', '--pause-operation-id', '--recovery-operation-id'];
const officialControl = ['--revoked-state-dir', '--recovered-state-dir',
  '--revoke-operation-id', '--adopt-operation-id', '--startup-boot-readiness'];
const baseRequired = ['--setup-receipt', '--extension-id', '--audit-log', '--call-bindings', '--boot-readiness',
  '--dot-windows-call-id', '--chatgpt-windows-call-id', '--dot-ssh-15-call-id', '--dot-ssh-18-call-id',
  '--chatgpt-ssh-15-call-id', '--chatgpt-ssh-18-call-id'];
const names = [...baseRequired, ...legacyControl, ...officialControl, '--control-mode', '--audit-source'];

const sameEvidence = (a, b) => a.dev === b.dev && a.ino === b.ino && a.size === b.size &&
  a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs && b.isFile() && !b.isSymbolicLink() && b.nlink === 1n;
const evidenceUnavailable = () => { throw new Error('acceptance_input_unavailable'); };

export function regularEvidence(file, limit) {
  const before = fs.lstatSync(file, { bigint: true });
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1n || before.size <= 0n || before.size > limit) {
    evidenceUnavailable();
  }
  const descriptor = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const opened = fs.fstatSync(descriptor, { bigint: true });
    if (!sameEvidence(before, opened)) evidenceUnavailable();
    const maximum = Number(limit), buffer = Buffer.alloc(maximum + 1);
    let offset = 0;
    while (offset <= maximum) {
      const count = fs.readSync(descriptor, buffer, offset, Math.min(65536, maximum + 1 - offset), null);
      if (!count) break;
      offset += count;
      if (offset > maximum) evidenceUnavailable();
    }
    const after = fs.fstatSync(descriptor, { bigint: true });
    if (BigInt(offset) !== before.size || !sameEvidence(before, after) ||
        !sameEvidence(before, fs.lstatSync(file, { bigint: true }))) evidenceUnavailable();
    return buffer.subarray(0, offset);
  } finally {
    fs.closeSync(descriptor);
  }
}

function stateSnapshot(directory) {
  const info = fs.lstatSync(directory, { bigint: true });
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('acceptance_input_unavailable');
  return {
    lifecycle: regularEvidence(path.join(directory, 'lifecycle.json'), 1024n).toString('utf8'),
    operations: regularEvidence(path.join(directory, 'device-operations.jsonl'), 2n * 1024n * 1024n).toString('utf8'),
  };
}

function officialStateSnapshot(directory) {
  const info = fs.lstatSync(directory, { bigint: true });
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('acceptance_input_unavailable');
  return {
    control: regularEvidence(path.join(directory, 'official-runtime.json'), 2048n).toString('utf8'),
    operation: regularEvidence(path.join(directory, 'official-runtime-operation.json'), 1024n).toString('utf8'),
    capture: regularEvidence(path.join(directory, 'capture.json'), 2048n).toString('utf8'),
  };
}

function markerPresent(file) {
  try {
    const info = fs.lstatSync(file, { bigint: true });
    return info.isFile() && !info.isSymbolicLink() && info.nlink === 1n;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw new Error('acceptance_input_unavailable');
  }
}

function main() {
  try {
    const flags = new Map(), args = process.argv.slice(2);
    for (let index = 0; index < args.length; index++) {
      const flag = args[index], value = args[++index];
      if (!names.includes(flag) || flags.has(flag) || typeof value !== 'string' || !value || value.startsWith('--')) {
        throw new Error('invalid_arguments');
      }
      flags.set(flag, value);
    }
    const controlMode = flags.get('--control-mode') ?? 'legacy';
    if (!['legacy', 'official'].includes(controlMode) ||
        controlMode === 'official' && ['--paused-state-dir', '--pause-operation-id',
          '--revoked-marker', '--recovered-marker'].some(flag => flags.has(flag)) ||
        controlMode === 'legacy' && ['--revoke-operation-id', '--adopt-operation-id', '--startup-boot-readiness'].some(flag => flags.has(flag))) {
      throw new Error('invalid_arguments');
    }
    const required = [...baseRequired, ...(controlMode === 'official' ? officialControl : legacyControl)];
    if (required.some(flag => !flags.has(flag))) throw new Error('invalid_arguments');
    const auditSource = flags.get('--audit-source') ?? 'dedicated';
    if (auditSource !== 'dedicated' && auditSource !== 'shared') throw new Error('invalid_arguments');
    const extensionId = flags.get('--extension-id');
    if (!/^[a-p]{32}$/.test(extensionId)) throw new Error('invalid_arguments');
    const requirements = [
      { name: 'dot-windows', callId: flags.get('--dot-windows-call-id'), tool: 'windows_status', surface: 'dot', destination: 'windows' },
      { name: 'chatgpt-windows', callId: flags.get('--chatgpt-windows-call-id'), tool: 'windows_status', surface: 'chatgpt', destination: 'windows' },
      { name: 'dot-ssh-15', callId: flags.get('--dot-ssh-15-call-id'), tool: 'research_ssh', surface: 'dot', destination: 'zye-15' },
      { name: 'dot-ssh-18', callId: flags.get('--dot-ssh-18-call-id'), tool: 'research_ssh', surface: 'dot', destination: 'zye-18' },
      { name: 'chatgpt-ssh-15', callId: flags.get('--chatgpt-ssh-15-call-id'), tool: 'research_ssh', surface: 'chatgpt', destination: 'zye-15' },
      { name: 'chatgpt-ssh-18', callId: flags.get('--chatgpt-ssh-18-call-id'), tool: 'research_ssh', surface: 'chatgpt', destination: 'zye-18' },
    ];
    const receiptFile = path.resolve(flags.get('--setup-receipt')), auditFile = path.resolve(flags.get('--audit-log'));
    const bindingsFile = path.resolve(flags.get('--call-bindings')), bootFile = path.resolve(flags.get('--boot-readiness'));
    let setupReceipt, audit, bindings, bootReadiness, startupBootReadiness;
    try {
      setupReceipt = JSON.parse(regularEvidence(receiptFile, 65536n).toString('utf8'));
      const callIds = auditSource === 'shared' ? requirements.map(item => item.callId) : undefined;
      audit = parseToolAudit(regularEvidence(auditFile, 16n * 1024n * 1024n), { callIds });
      bindings = parseCallBindings(regularEvidence(bindingsFile, 65536n));
      bootReadiness = JSON.parse(regularEvidence(bootFile, 1024n * 1024n).toString('utf8'));
      if (controlMode === 'official') {
        startupBootReadiness = JSON.parse(regularEvidence(path.resolve(flags.get('--startup-boot-readiness')), 1024n * 1024n).toString('utf8'));
      }
    } catch (error) {
      const code = typeof error.code === 'string' && /^[a-z_]{1,80}$/.test(error.code) ? error.code :
        error instanceof SyntaxError ? 'acceptance_input_invalid' : 'acceptance_input_unavailable';
      console.log(JSON.stringify({ ok: false, error: code }));
      process.exitCode = 1;
      return;
    }
    const result = verifyAcceptanceEvidence({ setupReceipt, extensionId, audit, requirements, bindings });
    let controlResult = controlMode === 'official' ? verifyOfficialControlSnapshots({
      revokeOperationId: flags.get('--revoke-operation-id'),
      recoveryOperationId: flags.get('--adopt-operation-id'),
      revoked: officialStateSnapshot(path.resolve(flags.get('--revoked-state-dir'))),
      recovered: officialStateSnapshot(path.resolve(flags.get('--recovered-state-dir'))),
    }) : verifyControlSnapshots({
      pauseOperationId: flags.get('--pause-operation-id'),
      recoveryOperationId: flags.get('--recovery-operation-id'),
      paused: stateSnapshot(path.resolve(flags.get('--paused-state-dir'))),
      revoked: { ...stateSnapshot(path.resolve(flags.get('--revoked-state-dir'))), revoked: markerPresent(path.resolve(flags.get('--revoked-marker'))) },
      recovered: { ...stateSnapshot(path.resolve(flags.get('--recovered-state-dir'))), revoked: markerPresent(path.resolve(flags.get('--recovered-marker'))) },
    });
    const bootResult = verifyBootReadiness(bootReadiness, controlMode === 'official'
      ? { snapshot: startupBootReadiness, revokedAt: controlResult.captureWindow?.revokedAt } : undefined);
    let checks = result.checks;
    if (bootResult.checks.some(check => check.name === 'boot-schema' && check.ok)) {
      const boot = Date.parse(bootReadiness.LastBootUpTime), observed = Date.parse(bootReadiness.ObservedAt);
      const window = controlResult.captureWindow;
      const recovered = window ? Date.parse(window.recoveredAt) : null;
      if (window) {
        const inBoot = Date.parse(window.revokedAt) > boot && recovered <= observed;
        controlResult = { ...controlResult, ok: inBoot, checks: [...controlResult.checks,
          { name: 'captures-in-boot', ok: inBoot, ...(inBoot ? {} : { reason: 'acceptance_official_capture_outside_boot_window' }) }] };
      }
      checks = checks.map(check => {
        if (!check.ok || !check.startedAt) return check;
        const started = Date.parse(check.startedAt), succeeded = Date.parse(check.succeededAt);
        if (started <= boot || succeeded > observed) {
          return { name: check.name, ok: false, reason: 'acceptance_call_outside_boot_window' };
        }
        if (recovered !== null && started <= recovered) {
          return { name: check.name, ok: false, reason: 'acceptance_call_not_after_official_recovery' };
        }
        return check;
      });
    }
    const ok = result.ok && controlResult.ok && bootResult.ok && checks.every(check => check.ok);
    console.log(JSON.stringify({ ...result, checks, ok, control: controlResult, boot: bootResult }));
    if (!ok) process.exitCode = 1;
  } catch (error) {
    if (error.message === 'acceptance_input_unavailable') {
      console.log(JSON.stringify({ ok: false, error: error.message }));
    } else {
      const code = typeof error.code === 'string' && /^[a-z_]{1,80}$/.test(error.code) ? error.code :
        typeof error.message === 'string' && /^[a-z_]{1,80}$/.test(error.message) ? error.message : 'acceptance_verification_failed';
      console.error(code);
    }
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
