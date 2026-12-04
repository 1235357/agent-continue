import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {
  parseSshConfig,
  detectSshExecutable,
  inspectWindowsSshAgentService,
  inspectEasyConnectVnic,
  inspectEasyConnectSplitRouting,
  probeTcpPort,
  runSshPreflight,
} from './ssh-preflight.mjs';
import { main } from './bin.mjs';

test('parseSshConfig extracts concrete hosts, skips wildcards, and flags ProxyJump targets', () => {
  const sample = `
# Global defaults
Host *
  ServerAliveInterval 60

Host bastion-gw
  HostName 10.1.2.3
  Port 2222
  User alice
  IdentityFile ~/.ssh/id_ed25519

Host gpu-worker # comment
  HostName 192.168.51.18
  User bob
  ProxyJump bastion-gw
`;
  const hosts = parseSshConfig(sample);
  assert.equal(hosts.length, 2);
  assert.deepEqual(hosts[0], {
    alias: 'bastion-gw',
    hostName: '10.1.2.3',
    port: 2222,
    user: 'alice',
    hasIdentityFile: true,
    hasProxyJump: false,
    proxyJump: null,
    hasProxyCommand: false,
  });
  assert.deepEqual(hosts[1], {
    alias: 'gpu-worker',
    hostName: '192.168.51.18',
    port: 22,
    user: 'bob',
    hasIdentityFile: false,
    hasProxyJump: true,
    proxyJump: 'bastion-gw',
    hasProxyCommand: false,
  });
});

test('inspectEasyConnectVnic uses numeric WMI NetConnectionStatus === 2', () => {
  const disconnected = inspectEasyConnectVnic({
    platform: 'win32',
    runSync: () => ({
      status: 0,
      stdout: JSON.stringify({
        Name: 'Sangfor SSL VNIC',
        NetConnectionID: 'Ethernet 6',
        NetConnectionStatus: 7,
      }),
    }),
  });
  assert.equal(disconnected.inspectionAvailable, true);
  assert.equal(disconnected.anyConnected, false);
  assert.equal(disconnected.adapters[0].connected, false);
  assert.equal(disconnected.adapters[0].netConnectionStatus, 7);

  const connected = inspectEasyConnectVnic({
    platform: 'win32',
    runSync: () => ({
      status: 0,
      stdout: JSON.stringify([
        { Name: 'Sangfor SSL VNIC', NetConnectionID: 'Ethernet 6', NetConnectionStatus: 2 },
      ]),
    }),
  });
  assert.equal(connected.anyConnected, true);
  assert.equal(connected.adapters[0].connected, true);
});

test('the Windows-only local check uses the system client, not PATH', () => {
  assert.deepEqual(detectSshExecutable({
    platform: 'win32', allowPathLookup: false, existsSync: () => false,
    runSync: () => assert.fail('local-only must not search PATH'),
  }), { available: false, path: null });
});

test('Windows Agent inspection is an enum-only read of the service, not the agent or its keys', () => {
  for (const state of ['running', 'disabled', 'stopped', 'not-running', 'not-installed']) {
    assert.deepEqual(inspectWindowsSshAgentService({ runSync(exe, args, options) {
      assert.match(exe, /\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/i);
      assert.deepEqual(args.slice(0, -1), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command']);
      assert.match(args.at(-1), /Get-Service -Name 'ssh-agent'/);
      assert.doesNotMatch(args.at(-1), /Start-Service|Set-Service|ssh-add|IdentityFile/);
      assert.equal(options.shell, false);
      assert.equal(options.windowsHide, true);
      return { status: 0, stdout: state + '\r\n' };
    } }), { state });
  }
  for (const result of [{ status: 1, stdout: 'disabled' }, { status: 0, stdout: 'unexpected output' }, { error: new Error('timeout') }]) {
    assert.deepEqual(inspectWindowsSshAgentService({ runSync: () => result }), { state: 'unverified' });
  }
});

test('probeTcpPort succeeds against a real ephemeral loopback listener and fails cleanly when closed', async () => {
  const server = net.createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const up = await probeTcpPort('127.0.0.1', port, { timeoutMs: 1000 });
    assert.equal(up.reachable, true);
    assert.equal(up.reason, 'connected');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }

  const down = await probeTcpPort('127.0.0.1', port, { timeoutMs: 500 });
  assert.equal(down.reachable, false);
  assert.notEqual(down.reason, 'connected');
});

test('runSshPreflight skips ProxyJump targets from direct TCP probes and reports disconnected EasyConnect VNIC blockers', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-ssh-preflight-'));
  const sshCfg = path.join(tempDir, 'config');
  fs.writeFileSync(sshCfg, `
Host bastion
  HostName 10.33.112.141
  User zye
  IdentityFile ~/.ssh/id_ed25519

Host cluster-node
  HostName 192.168.51.18
  ProxyJump bastion
`);
  const probed = [];
  try {
    const report = await runSshPreflight({
      platform: 'win32',
      sshConfigPath: sshCfg,
      timeoutMs: 800,
      checkSsh: () => ({ available: true, path: 'C:\\Windows\\System32\\OpenSSH\\ssh.exe' }),
      checkVnic: () => ({
        platform: 'win32',
        inspectionAvailable: true,
        anyConnected: false,
        adapters: [{ name: 'Sangfor SSL VNIC', netConnectionId: 'Ethernet 6', netConnectionStatus: 7, connected: false }],
      }),
      probeTcp: async (host, port) => {
        probed.push(`${host}:${port}`);
        return { host, port, reachable: false, latencyMs: 800, reason: 'timeout' };
      },
    });
    assert.deepEqual(probed, ['10.33.112.141:22']);
    assert.equal(report.skippedHosts.length, 1);
    assert.equal(report.skippedHosts[0].reason, 'uses-proxy-jump');
    assert.equal(report.summary.readyForDirectSsh, false);
    assert.ok(report.summary.blockers.includes('easyconnect_vnic_disconnected'));
    assert.ok(report.summary.blockers.includes('target_tcp_unreachable'));
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('skipped proxy targets cannot establish direct SSH readiness', async () => {
  const report = await runSshPreflight({
    platform: 'win32',
    existsSync: () => true,
    readFileSync: () => 'Host via-jump\n  ProxyJump gateway\nHost via-proxy\n  ProxyCommand fixture\n',
    checkSsh: () => ({ available: true }),
    checkVnic: () => ({ inspectionAvailable: true, anyConnected: true, adapters: [] }),
    probeTcp: async () => assert.fail('proxy targets must not be probed directly'),
  });
  assert.deepEqual(report.skippedHosts.map(({ reason }) => reason), ['uses-proxy-jump', 'uses-proxy-command']);
  assert.deepEqual(report.probes, []);
  assert.equal(report.summary.readyForDirectSsh, false);
  assert.ok(report.summary.blockers.includes('no_direct_ssh_targets'));
  assert.equal(report.summary.hostIdentityVerified, false);
  assert.equal(report.summary.authenticationVerified, false);
});

const guardedPreflight = {
  platform: 'win32', requireEasyConnect: true, targetHost: '192.0.2.15',
  existsSync: () => false,
  checkSsh: () => ({ available: true, path: 'ssh.exe' }),
  checkVnic: () => ({
    platform: 'win32', inspectionAvailable: true, anyConnected: true,
    adapters: [{ name: 'Sangfor SSL VNIC', netConnectionId: 'Ethernet 6', netConnectionStatus: 2, connected: true }],
  }),
};

for (const { label, routeResult, blocker, checkVnic } of [
  { label: 'Wi-Fi is selected', routeResult: { status: 0, stdout: '"Wi-Fi"' }, blocker: 'easyconnect_route_mismatch' },
  { label: 'route lookup is unconfirmed', routeResult: { status: 0, stdout: 'null' }, blocker: 'easyconnect_route_unverified' },
  {
    label: 'the VPN is disconnected', blocker: 'easyconnect_vnic_disconnected',
    checkVnic: () => ({ platform: 'win32', inspectionAvailable: true, anyConnected: false, adapters: [] }),
  },
]) {
  test(`VPN-required preflight does not probe when ${label}`, async () => {
    let probes = 0;
    const report = await runSshPreflight({
      ...guardedPreflight,
      ...(checkVnic ? { checkVnic } : {}),
      runRouteCommand: () => routeResult,
      probeTcp: async () => { probes++; return { reachable: true }; },
    });
    assert.equal(probes, 0);
    assert.deepEqual(report.probes, []);
    assert.equal(report.summary.readyForDirectSsh, false);
    assert.deepEqual(report.summary.blockers, [blocker]);
  });
}

test('VPN-required preflight probes only after the OS selects the connected VPN adapter', async () => {
  const observed = [];
  const report = await runSshPreflight({
    ...guardedPreflight,
    runRouteCommand: () => { observed.push('route'); return { status: 0, stdout: '"ethernet 6"' }; },
    probeTcp: async (host, port) => {
      observed.push(`${host}:${port}`);
      return { reachable: true };
    },
  });
  assert.deepEqual(observed, ['route', '192.0.2.15:22']);
  assert.equal(report.summary.readyForDirectSsh, true);
  assert.equal(report.summary.hostIdentityVerified, false);
  assert.equal(report.summary.authenticationVerified, false);
});

test('Windows local-only route and agent checks never read a user SSH config or send TCP', async () => {
  const local = {
    ...guardedPreflight, localOnly: true,
    existsSync: () => assert.fail('local-only must not inspect the user SSH config'),
    readFileSync: () => assert.fail('local-only must not read the user SSH config'),
    probeTcp: () => assert.fail('local-only must never probe TCP'),
    checkSsh: ({ allowPathLookup }) => { assert.equal(allowPathLookup, false); return { available: true, path: 'ignored' }; },
    checkSshAgent: () => ({ state: 'running' }),
  };
  for (const [routeAlias, selected, blockers] of [
    ['Ethernet 6', true, []], ['Wi-Fi', false, ['easyconnect_route_mismatch']], [null, null, ['easyconnect_route_unverified']],
  ]) {
    const result = await runSshPreflight({ ...local, runRouteCommand: () => ({ status: 0, stdout: JSON.stringify(routeAlias) }) });
    assert.deepEqual(result, {
      ok: true, command: 'ssh-preflight', mode: 'local-only', platform: 'win32',
      systemOpenSshAvailable: true, windowsSshAgentService: 'running', easyConnectVnicConnected: true,
      easyConnectRouteSelected: selected,
      summary: { readyForDirectSsh: false, hostIdentityVerified: false, authenticationVerified: false, blockers },
    });
  }
  const disconnected = await runSshPreflight({ ...local,
    checkVnic: () => ({ inspectionAvailable: true, anyConnected: false }),
    checkSshAgent: () => ({ state: 'disabled' }),
    runRouteCommand: () => assert.fail('no route lookup on a disconnected adapter'),
  });
  assert.equal(disconnected.easyConnectRouteSelected, false);
  assert.deepEqual(disconnected.summary.blockers, ['windows_ssh_agent_service_disabled', 'easyconnect_vnic_disconnected']);
  const withoutTarget = await runSshPreflight({ ...local, targetHost: undefined, requireEasyConnect: false,
    runRouteCommand: () => assert.fail('no route lookup without an explicit target'),
  });
  assert.equal(withoutTarget.easyConnectRouteSelected, null);
});

test('VPN-required preflight rejects a hostname or implicit target before probing', async () => {
  for (const targetHost of ['research.example.invalid', undefined]) {
    await assert.rejects(runSshPreflight({
      ...guardedPreflight, targetHost,
      probeTcp: async () => ({ reachable: true }),
    }), /invalid_arguments/);
  }
});

test('bin main rejects invalid ssh-preflight arguments', async () => {
  await assert.rejects(main(['ssh-preflight', '--timeout-ms', '50']), /invalid_arguments/);
  await assert.rejects(main(['ssh-preflight', '--port', '22']), /invalid_arguments/);
  await assert.rejects(main(['ssh-preflight', '--unknown', 'x']), /invalid_arguments/);
  await assert.rejects(main(['ssh-preflight', '--local-only', '--local-only']), /invalid_arguments/);
  await assert.rejects(main(['ssh-preflight', '--local-only', '--ssh-config', 'canary']), /invalid_arguments/);
  await assert.rejects(main(['ssh-preflight', '--local-only', '--timeout-ms', '500']), /invalid_arguments/);
  await assert.rejects(main(['ssh-preflight', '--local-only', '--host', '192.0.2.15']), /invalid_arguments/);
  const help = await main(['help']);
  assert.ok(help.commands.includes('ssh-preflight'));
});

test('detectSshExecutable handles POSIX and Windows cleanly', () => {
  const win = detectSshExecutable({
    platform: 'win32',
    env: { SystemRoot: 'C:\\Windows' },
    existsSync: target => target === 'C:\\Windows\\System32\\OpenSSH\\ssh.exe',
  });
  assert.deepEqual(win, { available: true, path: 'C:\\Windows\\System32\\OpenSSH\\ssh.exe' });
});

test('split-routing preflight uses combined Route+Interface metric and warns without blocking direct SSH', async () => {
  const connectedVnic = {
    platform: 'win32', inspectionAvailable: true, anyConnected: true,
    adapters: [{ name: 'Sangfor SSL VNIC', netConnectionId: 'Ethernet 6', netConnectionStatus: 2, connected: true }],
  };
  const split = inspectEasyConnectSplitRouting({
    platform: 'win32',
    easyConnectVnic: connectedVnic,
    runDefaultRouteCommand: () => ({
      status: 0,
      stdout: JSON.stringify([
        { DestinationPrefix: '0.0.0.0/0', InterfaceAlias: 'Wi-Fi', EffectiveMetric: 35 },
        { DestinationPrefix: '0.0.0.0/0', InterfaceAlias: 'Ethernet 6', EffectiveMetric: 280 },
      ]),
    }),
  });
  assert.deepEqual(split, { inspected: true, defaultRouteUsesEasyConnect: false, matchingAliases: [] });

  for (const prefix of ['0.0.0.0/0', '0.0.0.0/1', '::/0']) {
    const report = await runSshPreflight({
      ...guardedPreflight,
      checkSplitRouting: true,
      runRouteCommand: () => ({ status: 0, stdout: '"Ethernet 6"' }),
      runDefaultRouteCommand: () => ({
        status: 0,
        stdout: JSON.stringify([
          { DestinationPrefix: prefix, InterfaceAlias: 'Ethernet 6', EffectiveMetric: 5 },
          { DestinationPrefix: '0.0.0.0/0', InterfaceAlias: 'Wi-Fi', EffectiveMetric: 35 },
        ]),
      }),
      probeTcp: async () => ({ reachable: true }),
    });
    assert.equal(report.summary.readyForDirectSsh, true, prefix);
    assert.deepEqual(report.summary.blockers, [], prefix);
    assert.deepEqual(report.summary.warnings, ['easyconnect_default_route_not_split'], prefix);
    assert.deepEqual(report.splitRouting, {
      inspected: true, defaultRouteUsesEasyConnect: true, matchingAliases: ['ethernet 6'],
    }, prefix);
  }
});

test('bin main parses --check-split-routing alongside existing flags', async () => {
  await assert.rejects(main(['ssh-preflight', '--check-split-routing', '--check-split-routing']), /invalid_arguments/);
});
