const ACTIONS = new Set([
  'status', 'disconnect-and-pause', 'reconnect', 'repair-saved-connection',
  'runtime-status', 'official-tunnel-status', 'official-tunnel-doctor',
  'official-runtime-adopt', 'official-runtime-repair', 'official-runtime-revoke',
  'official-startup-status', 'official-startup-enable', 'official-startup-disable',
  'current-account-setup-status', 'current-account-setup-connect', 'attach-control',
]);
const HOSTS = new Set(['device-control', 'device-wake']);
const OUTCOMES = new Set(['observed', 'unavailable', 'rejected']);
const REASONS = new Set(['observed', 'host-absent', 'timeout', 'transport', 'invalid-response', 'rejected']);
const own = (value, key) => {
  if (value === null || typeof value !== 'object') return undefined;
  try { return Object.getOwnPropertyDescriptor(value, key)?.value; } catch { return undefined; }
};

export function sanitizeNativeBridgeDiagnostic(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const code = own(value, 'code');
  const action = own(value, 'action');
  const host = own(value, 'host');
  const outcome = own(value, 'outcome');
  const reason = own(value, 'reason');
  const durationMs = own(value, 'durationMs');
  if (code !== 'native-bridge' || !ACTIONS.has(action) || !HOSTS.has(host) ||
      !OUTCOMES.has(outcome) || !REASONS.has(reason) ||
      !Number.isSafeInteger(durationMs) || durationMs < 0) return null;
  return { code, action, host, outcome, reason, durationMs };
}
