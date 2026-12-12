import test from 'node:test';
import assert from 'node:assert/strict';
import { bridgeRuntimeSnapshot, withLegacyPollCheck } from '../bridge/windows-bridge-cli.mjs';

test('pause or ambiguous ownership overrides green flags without probing', async () => {
  let probes = 0;
  for (const flag of ['paused', 'ambiguous', 'global']) {
    const status = { tunnelMode:'openai', security:{paused:flag === 'global'}, tunnelHealth:{
      profile:'test', checkedAt:25, paused:flag === 'paused', ambiguous:flag === 'ambiguous',
      ready:true, reachable:true, healthy:true, mcpState:'ready' } };
    const checked = await withLegacyPollCheck(status, () => { probes++; });
    const t = bridgeRuntimeSnapshot(checked, 100).tunnelObservation;
    assert.equal(t.ready, false);
    assert.equal(t.healthy, false);
    assert.equal(t.reachable, true);
    assert.equal(t.mcpState, 'not_observed');
    assert.equal(t.paused, flag !== 'ambiguous');
    assert.equal(t.ambiguous, flag === 'ambiguous');
  }
  assert.equal(probes, 0);
});

test('legacy poll evidence can downgrade HTTP readiness without changing source', async () => {
  const status = { tunnelMode:'openai', security:{paused:false}, tunnelHealth:{
    profile:'synthetic-test', checkedAt:25, ready:true, healthy:true } };
  const checked = await withLegacyPollCheck(status, async () => ({ready:true}), async () => ({pollOverdue:true}));
  assert.equal(checked.tunnelHealth.ready, false);
  assert.equal(status.tunnelHealth.ready, true);
});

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
    runningReleaseId: null, selectedReleaseId: null, releaseMatches: null,
    upgradeBlockers: null,
    tunnelObservation: { checkedAt: 25, ageMs: 75, paused:false, ambiguous:false,
      pollRetrying:null, stdioActivity:null, stdioObservedAt:null, pollOverdue: null, ready: false, healthy: false,
      reachable: null, mcpState: 'not_observed' },
  });
});

test('an overdue poll overrides stale healthy flags without denying HTTP reachability', () => {
  const {tunnelObservation: t} = bridgeRuntimeSnapshot({tunnelHealth:{
    checkedAt:40, pollOverdue:true, ready:true, healthy:true, reachable:true,
  }}, 50);
  assert.equal(t.ready, false);
  assert.equal(t.healthy, false);
  assert.equal(t.reachable, true);
});

test('same-version rebuilds compare by release identity, not version or missing data', () => {
  const id = '5.9.2-aaaaaaaaaaaa';
  const snapshot = other => bridgeRuntimeSnapshot({ runningReleaseId: id }, 100, other);
  assert.equal(snapshot(id).releaseMatches, true);
  assert.equal(snapshot('5.9.2-bbbbbbbbbbbb').releaseMatches, false);
  assert.equal(snapshot('private/path').selectedReleaseId, null);
  assert.equal(snapshot(null).releaseMatches, null);
  assert.equal(bridgeRuntimeSnapshot({}, 100, id).releaseMatches, null);
});
