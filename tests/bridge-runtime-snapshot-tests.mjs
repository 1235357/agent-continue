import test from 'node:test';
import assert from 'node:assert/strict';
import { bridgeRuntimeSnapshot } from '../bridge/windows-bridge-cli.mjs';

test('setup receipts and undated health do not establish a live observation', () => {
  for (const checkedAt of [undefined, null, 0, -1, 101, '90']) {
    const result = bridgeRuntimeSnapshot({
      oneClick: { tunnelReady: true }, tunnelHealth: { checkedAt, ready: true },
    }, 100);
    assert.equal(result.tunnelObservation, null);
    assert.equal(result.runningVersion, null);
  }
});

test('report server version, elapsed time and negative health without copying profile data', () => {
  assert.deepEqual(bridgeRuntimeSnapshot({
    version: '5.7.0', startupRegistrationVerified: false,
    tunnelHealth: { checkedAt: 25, ready: false, healthy: false, profile: 'private' },
  }, 100), {
    runningVersion: '5.7.0', startupRegistrationVerified: false,
    tunnelObservation: { checkedAt: 25, ageMs: 75, ready: false, healthy: false,
      reachable: null, mcpState: 'not_observed' },
  });
});
