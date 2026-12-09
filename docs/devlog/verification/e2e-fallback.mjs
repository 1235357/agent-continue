// Isolated E2E for the single unified load-unpacked build:
//   daemon fallback 39140 -> 39141 (39140 held by another local process)
//   /readyz, /ext/hello with a keyless path-derived extension Origin,
//   single-use pair-code exchange, origin-bound token on /ext/status,
//   and the extension's shared discoverBridgeOrigin() following the live port.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createStreamableHttpBridge } from '../bridge/streamable-http-server.mjs';
import { writePairCodeFile } from '../bridge/extension-pairing.mjs';
import { discoverBridgeOrigin, BRIDGE_HOST_PATTERN_CHROMIUM } from '../bridge-origin.mjs';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-e2e-'));
// Simulates the Origin Chrome sends for a keyless "Load unpacked" extension.
const unpackedOrigin = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';
const pairCode = 'E2E-' + 'x'.repeat(32);
const bridge = createStreamableHttpBridge({ dataDir, host: '127.0.0.1', port: 39140, version: '5.3.0' });
try {
  const started = await bridge.start();
  console.log('1. daemon port =', started.port, '(39140 is held by another process)');
  if (started.port === 39140) throw new Error('expected fallback port');

  const base = `http://127.0.0.1:${started.port}`;
  const ready = await fetch(`${base}/readyz`).then(r => r.json());
  console.log('2. /readyz ok =', ready.ok, 'tools =', ready.tools, 'mcpUrl =', ready.mcpUrl);
  if (!ready.ok) throw new Error('/readyz not ok');

  const hello = await fetch(`${base}/ext/hello`, { headers: { Origin: unpackedOrigin } }).then(r => r.json());
  console.log('3. /ext/hello bridge =', hello.bridge, 'port =', hello.port, 'paired =', hello.paired);
  if (hello.bridge !== true || hello.port !== started.port) throw new Error('/ext/hello failed');

  writePairCodeFile(dataDir, pairCode);
  const pairRes = await fetch(`${base}/ext/pair`, {
    method: 'POST',
    headers: { Origin: unpackedOrigin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ pairCode }),
  });
  const pairBody = await pairRes.json();
  console.log('4. /ext/pair status =', pairRes.status, 'token issued =', Boolean(pairBody.token));
  if (!pairBody.token) throw new Error('pairing failed: ' + JSON.stringify(pairBody));

  const status = await fetch(`${base}/ext/status`, {
    headers: { Origin: unpackedOrigin, 'X-Agent-Continue-Ext-Token': pairBody.token },
  });
  console.log('5. /ext/status with origin-bound token =', status.status);
  if (status.status !== 200) throw new Error('token-bound status failed');

  const foreign = await fetch(`${base}/ext/status`, {
    headers: { Origin: 'chrome-extension://pppppppppppppppppppppppppppppppp', 'X-Agent-Continue-Ext-Token': pairBody.token },
  });
  console.log('6. /ext/status with same token but different origin =', foreign.status, '(must be 403)');
  if (foreign.status !== 403) throw new Error('token was not origin-bound');

  const found = await discoverBridgeOrigin({
    fetchImpl: (url, init) => fetch(url, { ...init, headers: { ...(init?.headers || {}), Origin: unpackedOrigin } }),
    timeoutMs: 1500,
  });
  console.log('7. discoverBridgeOrigin =', found.origin, 'live =', found.live);
  if (!found.live || found.port !== started.port) throw new Error('discovery did not follow fallback');
  console.log('   requested permission pattern =', BRIDGE_HOST_PATTERN_CHROMIUM);

  console.log('\nE2E PASS: fallback -> readyz -> hello -> pair -> token -> origin binding -> discovery');
} finally {
  await bridge.stop().catch(() => {});
  fs.rmSync(dataDir, { recursive: true, force: true });
}
