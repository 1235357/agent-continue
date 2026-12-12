import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveTunnelId, readOpenAiTunnelReadiness } from '../connect.js';

test('conflicting identities are neither ready nor confirmed down', () => {
  for (const ready of [true, false]) {
    const status = {
      tunnelMode: 'openai',
      officialProfile: { valid: true, tunnelId: 'a' },
      oneClick: { tunnelId: 'b' },
      layers: { L3_transport: { openaiTunnel: { ready } } }
    };
    assert.equal(resolveTunnelId(status), null);
    assert.equal(readOpenAiTunnelReadiness(status), null);
    status.oneClick.tunnelId = 'a';
    assert.equal(resolveTunnelId(status), 'a');
    assert.equal(readOpenAiTunnelReadiness(status), ready);
  }
});

test('single-source and missing identity remain compatible', () => {
  assert.equal(resolveTunnelId({ oneClick: { tunnelId: 'a' } }), 'a');
  assert.equal(resolveTunnelId({ officialProfile: { tunnelId: 'b' } }), 'b');
  assert.equal(resolveTunnelId(null), '');
});
