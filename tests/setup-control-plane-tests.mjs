import test from 'node:test';
import assert from 'node:assert/strict';
import { checkSetupControlPlane } from '../bridge/one-click-engine.mjs';

const health = {ready:true, reachable:true, healthUrl:'http://127.0.0.1:12345'};
const probe = (age, component = 'control-plane') => async (url, opts) => {
  assert.equal(url, health.healthUrl + '/health/control-plane');
  assert.equal(opts.redirect, 'error');
  return Response.json({schema_version:1, component, status:'ok', state:'polling',
    details:{current_poll_age_seconds:age, deadline_seconds:35}});
};

test('overdue poll overrides reachable local setup without mutating process evidence', async () => {
  const outcome = await checkSetupControlPlane(health, probe(98550));
  assert.equal(outcome.ready, false);
  assert.equal(outcome.pollOverdue, true);
  assert.equal(outcome.reachable, true);
  assert.equal(health.ready, true);
});

test('ignore invalid timing, unrelated components and legacy health endpoints', async () => {
  for (const fetch of [probe(35), probe('99'), probe(99, 'mcp'), async () => new Response(null, {status:404})]) {
    assert.equal(await checkSetupControlPlane(health, fetch), health);
  }
});
