// Verify which extension Origin values the bridge's pairing endpoint accepts.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createStreamableHttpBridge } from '../bridge/streamable-http-server.mjs';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-origin-'));
const bridge = createStreamableHttpBridge({ dataDir, host: '127.0.0.1', port: 39140, version: '5.3.0' });
try {
  const { port } = await bridge.start();
  const base = `http://127.0.0.1:${port}`;
  const cases = [
    ['pinned DEV id (manifest key)', 'chrome-extension://kpjgmkakklpdhjmbfahlkffgkcphebkc'],
    ['pinned CWS id', 'chrome-extension://jgjoeiidbnpmgbbhhmphicehbcdgbhga'],
    ['path-derived unpacked id', 'chrome-extension://abcdefghijklmnopabcdefghijklmnop'],
    ['Firefox moz-extension id', 'moz-extension://11111111-2222-3333-4444-555555555555'],
    ['evil origin', 'https://evil.example'],
    ['no origin', null],
  ];
  console.log('daemon on port', port);
  for (const [label, origin] of cases) {
    const res = await fetch(`${base}/ext/hello`, { headers: origin ? { Origin: origin } : {} });
    let body = {};
    try { body = await res.json(); } catch { /* ignore */ }
    console.log(String(res.status).padEnd(4), (label + ':').padEnd(34), 'bridge=' + body.bridge, body.error || '');
  }
} finally {
  await bridge.stop().catch(() => {});
  fs.rmSync(dataDir, { recursive: true, force: true });
}
