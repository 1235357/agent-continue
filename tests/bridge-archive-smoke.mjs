// Run via stdin from an isolated, extracted Windows Bridge archive.
import assert from 'node:assert/strict';
import { createStreamableHttpBridge } from './bridge/streamable-http-server.mjs';
import { startTunnelSupervisor } from './bridge/tunnel-supervisor.mjs';
assert.equal(typeof startTunnelSupervisor, 'function');
const bridge = createStreamableHttpBridge({ dataDir: process.cwd() + '/state', port: 0, tunnelMode: 'local' });
try {
  const { port } = await bridge.start();
  assert.ok(port > 0);
  for (const paused of [false, true, false]) {
    bridge.security.setPaused(paused);
    const res = await fetch('http://127.0.0.1:' + port + '/readyz', {
      redirect: 'error', signal: AbortSignal.timeout(3000)
    });
    const data = await res.json();
    assert.equal(res.status, 200);
    assert.equal(data.bridge, true);
    assert.equal(data.paused, paused);
    assert.equal(data.tunnelMode, 'local');
    assert.equal(data.port, port);
    assert.equal(data.tools > 0, !paused);
  }
} finally {
  await bridge.stop();
}
