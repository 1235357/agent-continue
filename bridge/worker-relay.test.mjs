import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import EventEmitter from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DEV_EXTENSION_ID, writePairCodeFile } from './extension-pairing.mjs';
import { createStreamableHttpBridge } from './streamable-http-server.mjs';
import {
  MAX_RELAY_CHUNK_BYTES,
  createWorkerRelayClient,
  normalizeWorkerRelayUrl,
  probeRelayUpgradeStatus,
  toRelayWebSocketUrl,
} from './worker-relay-client.mjs';

class FakeWebSocket extends EventEmitter {
  constructor(url, opts = {}) {
    super();
    this.url = url;
    this.opts = opts;
    this.readyState = 0; // CONNECTING
    this.sent = [];
    this.closed = null;
  }

  addEventListener(type, fn) {
    this.on(type, fn);
  }

  send(data) {
    if (this.readyState !== 1) throw new Error('WebSocket not open');
    this.sent.push(typeof data === 'string' ? data : String(data));
  }

  close(code = 1000, reason = '') {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.closed = { code, reason };
    this.emit('close', { code, reason });
  }

  simulateOpen() {
    this.readyState = 1;
    this.emit('open', {});
  }

  simulateError(message) {
    this.emit('error', { error: new Error(message), message });
  }

  simulateClose(code = 1006, reason = '') {
    this.readyState = 3;
    this.closed = { code, reason };
    this.emit('close', { code, reason });
  }

  simulateMessage(objOrString) {
    const data = typeof objOrString === 'string' ? objOrString : JSON.stringify(objOrString);
    this.emit('message', { data });
  }
}

test('normalizeWorkerRelayUrl and toRelayWebSocketUrl validate HTTPS origins and strip trailing /mcp', () => {
  assert.equal(
    normalizeWorkerRelayUrl('https://Agent-Continue-Relay.zhentongye2028.workers.dev/'),
    'https://agent-continue-relay.zhentongye2028.workers.dev',
  );
  assert.equal(
    normalizeWorkerRelayUrl('https://relay.example.com/mcp/'),
    'https://relay.example.com',
  );
  assert.equal(
    toRelayWebSocketUrl('https://relay.example.com:8443'),
    'wss://relay.example.com:8443/relay/connect',
  );

  for (const bad of [
    '',
    'http://relay.example.com',
    'https://user:pass@relay.example.com',
    'https://relay.example.com?token=1',
    'https://relay.example.com#hash',
    'https://relay.example.com/other',
    'https://localhost',
    'https://127.0.0.1',
    'https://[::1]',
    'https://10.0.0.5',
    'https://192.168.1.20',
    'https://172.16.0.1',
    'https://0.0.0.0',
    'https://[::ffff:127.0.0.1]',
    'https://[fe80::1]',
    'https://foo.localhost',
    'not a url',
  ]) {
    assert.equal(normalizeWorkerRelayUrl(bad), '', `Expected rejection for ${bad}`);
  }
});

test('createWorkerRelayClient maps initial 401/503 auth errors and reconnects on post-open drop', async () => {
  assert.throws(
    () => createWorkerRelayClient({ relayUrl: 'http://bad.example.com', relaySecret: 'x'.repeat(32) }),
    /invalid_worker_relay_url/,
  );
  assert.throws(
    () => createWorkerRelayClient({ relayUrl: 'https://relay.example.com', relaySecret: 'short' }),
    /worker_relay_secret_required/,
  );

  const sockets = [];
  const states = [];
  const client = createWorkerRelayClient({
    relayUrl: 'https://relay.example.com/mcp',
    relaySecret: 'secret_value_minimum_32_characters_long_1234',
    localPort: 39140,
    initialBackoffMs: 25,
    maxBackoffMs: 60,
    pingIntervalMs: 60000,
    WebSocket: function MockWs(url, opts) {
      const ws = new FakeWebSocket(url, opts);
      sockets.push(ws);
      return ws;
    },
    onState: s => states.push(s),
  });

  // 1. Initial 401 auth rejection
  const p401 = client.start();
  assert.equal(sockets[0].url, 'wss://relay.example.com/relay/connect');
  assert.equal(sockets[0].opts.headers.Authorization, 'Bearer secret_value_minimum_32_characters_long_1234');
  sockets[0].simulateError('Unexpected server response: 401');
  sockets[0].simulateClose(1006, 'Unauthorized');
  await assert.rejects(p401, /worker_relay_auth_failed/);

  // 2. Initial 503 not_configured rejection
  const p503 = client.start();
  sockets[1].simulateError('Unexpected server response: 503');
  sockets[1].simulateClose(1006, 'not_configured');
  await assert.rejects(p503, /worker_relay_not_configured/);

  // 3. Connected socket drops -> exponential backoff reconnect -> recovers; code 4000 halts without loop
  const pOk = client.start();
  sockets[2].simulateOpen();
  const started = await pOk;
  assert.equal(started.url, 'https://relay.example.com');
  assert.equal(started.mcpUrl, 'https://relay.example.com/mcp');
  assert.equal(states.at(-1).state, 'running');

  sockets[2].simulateClose(1006, 'network_drop');
  assert.equal(states.at(-1).state, 'starting');
  await new Promise(r => setTimeout(r, 80));
  assert.ok(sockets.length >= 4, 'Expected reconnect attempt after drop');
  const sockBefore4000 = sockets.length;
  sockets[3].simulateOpen();
  assert.equal(states.at(-1).state, 'running');

  sockets[3].simulateClose(4000, 'replaced_by_new_bridge_connection');
  await new Promise(r => setTimeout(r, 80));
  assert.equal(sockets.length, sockBefore4000, 'Close code 4000 must halt without reconnect loop');
  assert.equal(states.at(-1).error, 'bridge_replaced');

  client.stop();
});

test('probeRelayUpgradeStatus inspects real loopback HTTP 401/503/101, opaque 1006 maps auth errors, and timeouts/bad chunks stay bounded', async () => {
  let serverStatus = 401;
  const authSrv = http.createServer((_req, res) => {
    res.writeHead(serverStatus, { 'Content-Type': 'application/json', Connection: 'close' });
    res.end(JSON.stringify({ ok: false }));
  });
  let lastAuthHeader = '';
  authSrv.on('upgrade', (req, socket) => {
    lastAuthHeader = String(req.headers.authorization || '');
    if (serverStatus === 101) {
      socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
      return;
    }
    socket.write(`HTTP/1.1 ${serverStatus} Rejected\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: 12\r\n\r\n{"ok":false}`);
    socket.destroy();
  });
  await new Promise(resolve => authSrv.listen(0, '127.0.0.1', resolve));
  const authPort = authSrv.address().port;

  try {
    assert.equal((await probeRelayUpgradeStatus(`http://127.0.0.1:${authPort}`, 'sec')).status, 401);
    serverStatus = 503;
    assert.equal((await probeRelayUpgradeStatus(`http://127.0.0.1:${authPort}`, 'sec')).status, 503);

    // Real Node globalThis.WebSocket hides HTTP 401 status (Node 24 emits opaque 1006 close;
    // Node 22 emits 'error' without 'close'); verify Authorization header arrives & status is hidden
    serverStatus = 401;
    const realWsOutcome = await new Promise(resolve => {
      let settled = false;
      let errMsg = '';
      let fallbackTimer = null;
      const done = payload => {
        if (settled) return;
        settled = true;
        if (fallbackTimer) clearTimeout(fallbackTimer);
        try { realWs.close(); } catch { /* ignore */ }
        resolve(payload);
      };
      const realWs = new WebSocket(`ws://127.0.0.1:${authPort}/relay/connect`, { headers: { Authorization: 'Bearer bad' } });
      realWs.addEventListener('error', e => {
        errMsg = String(e?.message || e?.error?.message || '');
        if (!fallbackTimer) {
          fallbackTimer = setTimeout(() => done({ kind: 'error-only', errMsg }), 50);
          fallbackTimer.unref?.();
        }
      });
      realWs.addEventListener('close', e => {
        done({ kind: 'close', code: e.code, reason: e.reason, errMsg });
      });
    });
    assert.equal(lastAuthHeader, 'Bearer bad');
    assert.equal(/\b401\b/.test(`${realWsOutcome.errMsg} ${realWsOutcome.reason || ''}`), false, 'Real Node WebSocket swallows HTTP 401 status');
    if (realWsOutcome.kind === 'close') {
      assert.equal(realWsOutcome.code, 1006);
    }

    // Simulate Node 22 error-without-close on initial connect AND background reconnect
    const errOnlySockets = [];
    let errOnlyProbeStatus = 401;
    const errOnlyClient = createWorkerRelayClient({
      relayUrl: 'https://relay.example.com',
      relaySecret: 'secret_value_minimum_32_characters_long_5555',
      localPort: 39140,
      initialBackoffMs: 25,
      maxBackoffMs: 50,
      pingIntervalMs: 60000,
      probeUpgradeStatus: async () => ({ status: errOnlyProbeStatus }),
      WebSocket: function MockWs(url, opts) {
        const ws = new FakeWebSocket(url, opts);
        errOnlySockets.push(ws);
        return ws;
      },
    });
    const pErrOnly = errOnlyClient.start();
    errOnlySockets[0].simulateError('Received network error or non-101 status code.');
    await assert.rejects(pErrOnly, /worker_relay_auth_failed/, 'Error-only handshake failure must trigger probeUpgradeStatus without waiting for openTimeout');

    const pErrReconnect = errOnlyClient.start();
    errOnlySockets[1].simulateOpen();
    await pErrReconnect;
    errOnlySockets[1].simulateClose(1006, 'drop');
    await new Promise(r => setTimeout(r, 45));
    assert.ok(errOnlySockets.length >= 3);
    const countAfterErrDrop = errOnlySockets.length;
    errOnlySockets.at(-1).simulateError('Received network error or non-101 status code.');
    await new Promise(r => setTimeout(r, 90));
    assert.ok(errOnlySockets.length > countAfterErrDrop, 'Error-only failure during reconnect must keep scheduling retries');
    errOnlyClient.stop();

    const opaqueSockets = [];
    const timeoutClient = createWorkerRelayClient({
      relayUrl: 'https://relay.example.com',
      relaySecret: 'secret_value_minimum_32_characters_long_9999',
      localPort: 39140,
      initialBackoffMs: 20,
      maxBackoffMs: 40,
      connectTimeoutMs: 30,
      pingIntervalMs: 60000,
      probeUpgradeStatus: async () => ({ status: 401 }),
      WebSocket: function MockWs(url, opts) {
        const ws = new FakeWebSocket(url, opts);
        opaqueSockets.push(ws);
        return ws;
      },
    });
    await assert.rejects(timeoutClient.start(), /worker_relay_connect_timeout/);
    await new Promise(r => setTimeout(r, 70));
    assert.equal(opaqueSockets.length, 1, 'Initial connect timeout must not spawn background reconnect loop');

    let probeStatus = 401;
    const opaqueClient = createWorkerRelayClient({
      relayUrl: 'https://relay.example.com',
      relaySecret: 'secret_value_minimum_32_characters_long_8888',
      localPort: 39140,
      initialBackoffMs: 20,
      maxBackoffMs: 40,
      pingIntervalMs: 60000,
      probeUpgradeStatus: async () => ({ status: probeStatus }),
      WebSocket: function MockWs(url, opts) {
        const ws = new FakeWebSocket(url, opts);
        opaqueSockets.push(ws);
        return ws;
      },
    });
    const pOpaque401 = opaqueClient.start();
    opaqueSockets.at(-1).simulateError('');
    opaqueSockets.at(-1).simulateClose(1006, '');
    await assert.rejects(pOpaque401, /worker_relay_auth_failed/);

    probeStatus = 503;
    const pOpaque503 = opaqueClient.start();
    opaqueSockets.at(-1).simulateError('');
    opaqueSockets.at(-1).simulateClose(1006, '');
    await assert.rejects(pOpaque503, /worker_relay_not_configured/);
    opaqueClient.stop();

    // Malformed base64 req_chunk returns invalid_base64_chunk
    const badChunkSockets = [];
    const badChunkClient = createWorkerRelayClient({
      relayUrl: 'https://relay.example.com',
      relaySecret: 'secret_value_minimum_32_characters_long_7777',
      localPort: authPort,
      pingIntervalMs: 60000,
      WebSocket: function MockWs(url, opts) {
        const ws = new FakeWebSocket(url, opts);
        badChunkSockets.push(ws);
        return ws;
      },
    });
    const pBad = badChunkClient.start();
    badChunkSockets[0].simulateOpen();
    await pBad;
    badChunkSockets[0].simulateMessage({ type: 'req_start', id: 'bad-1', method: 'POST', path: '/mcp', headers: {} });
    badChunkSockets[0].simulateMessage({ type: 'req_chunk', id: 'bad-1', data: 'not!base64!' });
    const errFrame = badChunkSockets[0].sent.map(s => JSON.parse(s)).find(f => f.id === 'bad-1' && f.type === 'res_error');
    assert.equal(errFrame?.error, 'invalid_base64_chunk');
    badChunkClient.stop();
  } finally {
    authSrv.closeAllConnections?.();
    await new Promise(resolve => authSrv.close(resolve));
  }
});

test('createWorkerRelayClient streams 2 MiB binary + SSE, supports req_cancel, and forces proxy isolation headers', async () => {
  const seenRequests = [];
  let slowAbortedObserved = false;

  const loopbackServer = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      seenRequests.push({ method: req.method, url: req.url, headers: { ...req.headers }, bytes: body.length });

      if (req.url === '/binary-echo') {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        res.end(body);
        return;
      }
      if (req.url === '/sse') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
        res.write('data: event-1\n\n');
        setTimeout(() => {
          res.write('data: event-2\n\n');
          res.end();
        }, 25);
        return;
      }
      if (req.url === '/slow') {
        res.on('close', () => {
          if (!res.writableEnded) slowAbortedObserved = true;
        });
        req.on('aborted', () => {
          slowAbortedObserved = true;
        });
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.write('part1');
        // Never ends unless destroyed via req_cancel
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
  });

  await new Promise(resolve => loopbackServer.listen(0, '127.0.0.1', resolve));
  const localPort = loopbackServer.address().port;
  const sockets = [];

  const client = createWorkerRelayClient({
    relayUrl: 'https://agent-continue-relay.example.workers.dev',
    relaySecret: 'relay_secret_value_minimum_32_characters_long',
    localPort,
    pingIntervalMs: 60000,
    WebSocket: function MockWs(url, opts) {
      const ws = new FakeWebSocket(url, opts);
      sockets.push(ws);
      return ws;
    },
  });

  try {
    const startP = client.start();
    const ws = sockets[0];
    ws.simulateOpen();
    await startP;

    // 1. 2 MiB binary round-trip across MAX_RELAY_CHUNK_BYTES chunks + spoofed local header scrubbing
    const twoMib = crypto.randomBytes(2 * 1024 * 1024 + 777);
    ws.simulateMessage({
      type: 'req_start',
      id: 'req-bin',
      method: 'POST',
      path: '/binary-echo',
      headers: {
        host: '127.0.0.1:39140',
        'x-bridge-local-token': 'spoofed-local-secret',
        'x-agent-continue-ext-token': 'spoofed-ext-secret',
        'x-forwarded-for': '127.0.0.1',
        'content-type': 'application/octet-stream',
      },
    });
    for (let off = 0; off < twoMib.length; off += MAX_RELAY_CHUNK_BYTES) {
      ws.simulateMessage({
        type: 'req_chunk',
        id: 'req-bin',
        data: twoMib.subarray(off, off + MAX_RELAY_CHUNK_BYTES).toString('base64'),
      });
    }
    ws.simulateMessage({ type: 'req_end', id: 'req-bin' });

    await new Promise((resolve, reject) => {
      const deadline = Date.now() + 5000;
      const tick = () => {
        const frames = ws.sent.map(s => { try { return JSON.parse(s); } catch { return null; } }).filter(Boolean);
        if (frames.some(f => f.id === 'req-bin' && f.type === 'res_end')) return resolve();
        if (Date.now() > deadline) return reject(new Error('Timeout waiting for binary res_end'));
        setTimeout(tick, 10);
      };
      tick();
    });

    const binFrames = ws.sent.map(s => { try { return JSON.parse(s); } catch { return null; } }).filter(f => f?.id === 'req-bin');
    assert.equal(binFrames[0].type, 'res_start');
    assert.equal(binFrames[0].status, 200);
    const chunkFrames = binFrames.filter(f => f.type === 'res_chunk');
    assert.ok(chunkFrames.length >= 8, `Expected >= 8 chunks for 2 MiB payload, got ${chunkFrames.length}`);
    const reassembled = Buffer.concat(chunkFrames.map(f => Buffer.from(f.data, 'base64')));
    assert.equal(Buffer.compare(reassembled, twoMib), 0, '2 MiB binary payload must round-trip identically');

    assert.equal(seenRequests[0].headers['x-bridge-local-token'], undefined);
    assert.equal(seenRequests[0].headers['x-agent-continue-ext-token'], undefined);
    assert.equal(seenRequests[0].headers.host, 'agent-continue-relay.example.workers.dev');
    assert.equal(seenRequests[0].headers['x-forwarded-for'], '0.0.0.0');
    assert.equal(seenRequests[0].headers['x-forwarded-host'], 'agent-continue-relay.example.workers.dev');
    assert.equal(seenRequests[0].headers['x-forwarded-proto'], 'https');
    assert.equal(seenRequests[0].headers['x-agent-continue-relay'], '1');

    // 2. SSE streaming
    ws.sent.length = 0;
    ws.simulateMessage({ type: 'req_start', id: 'req-sse', method: 'GET', path: '/sse', headers: {} });
    ws.simulateMessage({ type: 'req_end', id: 'req-sse' });
    await new Promise(r => setTimeout(r, 80));
    const sseFrames = ws.sent.map(s => { try { return JSON.parse(s); } catch { return null; } }).filter(f => f?.id === 'req-sse');
    const sseText = Buffer.concat(sseFrames.filter(f => f.type === 'res_chunk').map(f => Buffer.from(f.data, 'base64'))).toString('utf8');
    assert.ok(sseText.includes('data: event-1') && sseText.includes('data: event-2'));
    assert.equal(sseFrames.at(-1).type, 'res_end');

    // 3. req_cancel tears down slow loopback request cleanly
    ws.sent.length = 0;
    ws.simulateMessage({ type: 'req_start', id: 'req-slow', method: 'GET', path: '/slow', headers: {} });
    ws.simulateMessage({ type: 'req_end', id: 'req-slow' });
    await new Promise(r => setTimeout(r, 30));
    ws.simulateMessage({ type: 'req_cancel', id: 'req-slow' });
    await new Promise(r => setTimeout(r, 40));
    assert.equal(slowAbortedObserved, true, 'req_cancel must destroy active /slow loopback response');
    const slowFrames = ws.sent.map(s => { try { return JSON.parse(s); } catch { return null; } }).filter(f => f?.id === 'req-slow');
    assert.equal(slowFrames.some(f => f.type === 'res_end'), false);
  } finally {
    client.stop();
    loopbackServer.closeAllConnections?.();
    await new Promise(resolve => loopbackServer.close(resolve));
  }
});

test('createWorkerRelayClient against real StreamableHttpServer fails closed 403 on /ui, /api/status, and /ext/hello', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-relay-iso-'));
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-relay-prof-'));
  let now = 2_000_000;
  const clock = () => {
    now += 100;
    return now;
  };
  const bridge = createStreamableHttpBridge({
    dataDir,
    profileDir,
    port: 0,
    now: clock,
  });

  const { port, localControlToken } = await bridge.start();
  const sockets = [];
  const client = createWorkerRelayClient({
    relayUrl: 'https://agent-continue-relay.example.workers.dev',
    relaySecret: 'relay_secret_value_minimum_32_characters_long',
    localPort: port,
    pingIntervalMs: 60000,
    WebSocket: function MockWs(url, opts) {
      const ws = new FakeWebSocket(url, opts);
      sockets.push(ws);
      return ws;
    },
  });

  try {
    writePairCodeFile(dataDir, 'pair-code-isolation-check-1234', clock);
    const localToken = localControlToken;
    const startP = client.start();
    const ws = sockets[0];
    ws.simulateOpen();
    await startP;

    const dispatchViaRelay = async (reqId, reqPath, headers = {}) => {
      ws.sent.length = 0;
      ws.simulateMessage({ type: 'req_start', id: reqId, method: 'GET', path: reqPath, headers });
      ws.simulateMessage({ type: 'req_end', id: reqId });
      await new Promise((resolve, reject) => {
        const deadline = Date.now() + 3000;
        const tick = () => {
          const frames = ws.sent.map(s => { try { return JSON.parse(s); } catch { return null; } }).filter(f => f?.id === reqId);
          if (frames.some(f => f.type === 'res_end')) return resolve();
          if (Date.now() > deadline) return reject(new Error(`Timeout waiting for ${reqPath}`));
          setTimeout(tick, 10);
        };
        tick();
      });
      const frames = ws.sent.map(s => JSON.parse(s)).filter(f => f.id === reqId);
      const status = frames.find(f => f.type === 'res_start').status;
      const body = Buffer.concat(frames.filter(f => f.type === 'res_chunk').map(f => Buffer.from(f.data, 'base64'))).toString('utf8');
      return { status, body };
    };

    const health = await dispatchViaRelay('r-health', '/readyz');
    assert.equal(health.status, 200);

    for (const blockedPath of ['/ui', '/api/status', '/ext/hello']) {
      const res = await dispatchViaRelay(`r-${blockedPath}`, blockedPath, {
        'x-bridge-local-token': localToken,
        origin: `chrome-extension://${DEV_EXTENSION_ID}`,
      });
      assert.equal(res.status, 403, `Relayed ${blockedPath} MUST fail closed 403 even with valid local headers`);
    }
  } finally {
    client.stop();
    await bridge.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(profileDir, { recursive: true, force: true });
  }
});

test('createWorkerRelayClient tracks consecutiveFailures, maps initial & reconnect HTTP 429, and resets on reopen', async () => {
  const sockets = [];
  const states = [];
  let nextProbeStatus = 429;
  const client = createWorkerRelayClient({
    relayUrl: 'https://relay.example.workers.dev',
    relaySecret: 'secret_value_minimum_32_characters_long_4290',
    localPort: 39140,
    initialBackoffMs: 25,
    maxBackoffMs: 50,
    pingIntervalMs: 60000,
    probeUpgradeStatus: async () => ({ status: nextProbeStatus }),
    WebSocket: function MockWs(url, opts) {
      const ws = new FakeWebSocket(url, opts);
      sockets.push(ws);
      return ws;
    },
    onState: s => states.push(s),
  });

  // 1. Initial 429 from reason text & from probeUpgradeStatus
  const pReason429 = client.start();
  sockets[0].simulateError('Unexpected server response: 429');
  sockets[0].simulateClose(1006, 'Too Many Requests');
  await assert.rejects(pReason429, /worker_relay_quota_exceeded/);

  const pProbe429 = client.start();
  sockets[1].simulateError('handshake rejected');
  sockets[1].simulateClose(1006, '');
  await assert.rejects(pProbe429, /worker_relay_quota_exceeded/);

  // 2. Post-open drop -> tracks consecutiveFailures & 429 -> resets on reopen
  const pOpen = client.start();
  sockets[2].simulateOpen();
  await pOpen;
  assert.equal(states.at(-1).consecutiveFailures, 0);
  assert.equal(states.at(-1).lastHttpStatus, null);

  sockets[2].simulateError('Unexpected server response: 429');
  sockets[2].simulateClose(1006, '429');
  const afterDrop1 = states.at(-1);
  assert.equal(afterDrop1.consecutiveFailures, 1);
  assert.equal(afterDrop1.lastHttpStatus, 429);
  assert.equal(afterDrop1.error, 'worker_relay_quota_exceeded');

  await new Promise(r => setTimeout(r, 45));
  assert.ok(sockets.length >= 4);
  nextProbeStatus = 502;
  const countBeforeDrop2 = sockets.length;
  sockets[3].simulateClose(1006, 'opaque_disconnect');
  await new Promise(r => setTimeout(r, 75));
  const afterDrop2 = states.findLast(s => s.consecutiveFailures === 2);
  assert.ok(afterDrop2, 'Expected consecutiveFailures to increment to 2');
  assert.ok(sockets.length > countBeforeDrop2, 'Expected reconnect socket after 2nd drop');

  nextProbeStatus = 429;
  sockets.at(-1).simulateOpen();
  assert.equal(states.at(-1).state, 'running');
  assert.equal(states.at(-1).consecutiveFailures, 0);
  assert.equal(states.at(-1).lastHttpStatus, null);
  assert.equal(states.at(-1).error, '');

  client.stop();
});
