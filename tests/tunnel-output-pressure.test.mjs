import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startTunnelSupervisor } from '../bridge/tunnel-supervisor.mjs';

test('managed tunnel can finish a logging burst without a pipe consumer', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'ac-pressure-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'pressure.yaml'), 'config_version: 1\ncontrol_plane:\n  tunnel_id: tun_pressure\n');
  let exit;
  const supervisor = await startTunnelSupervisor({
    mode: 'openai', dataDir: dir, profileDir: dir, port: 39199,
    env: { USERPROFILE: dir, LOCALAPPDATA: dir, HOME: dir },
    openaiProfile: 'pressure', tunnelClientPath: process.execPath, healthIntervalMs: 0,
    inspectProcesses: () => ({ ok: true, entries: [] }),
    fetch: async () => ({ ok: false, status: 503 }),
    spawn(_exe, _args, options) {
      assert.equal(exit, undefined);
      const child = spawn(process.execPath, ['-e', `
        const chunk = Buffer.alloc(4096);
        for (let i = 0; i < 2048; i++) {
          process.stdout.write(chunk);
          process.stderr.write(chunk);
        }
      `], { ...options, timeout: 5000 });
      exit = once(child, 'exit');
      return child;
    },
  });
  try {
    assert.ok(exit);
    assert.deepEqual(await exit, [0, null]);
  } finally {
    await supervisor.stop();
  }
});
