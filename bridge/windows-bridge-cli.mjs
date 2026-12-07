#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStreamableHttpBridge } from './streamable-http-server.mjs';
import { detectAvailableTransports, startTunnelSupervisor } from './tunnel-supervisor.mjs';

function defaultDataDir() {
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    return path.join(process.env.LOCALAPPDATA, 'AgentContinueBridge');
  }
  return path.join(os.homedir(), '.agent-continue-bridge');
}

export function parseBridgeCliArgs(argv) {
  const args = [...argv];
  const command = args[0] && !args[0].startsWith('--') ? args.shift() : 'start';
  const opts = {
    command,
    port: 39140,
    host: '127.0.0.1',
    mode: 'auto',
    dataDir: defaultDataDir(),
    publicBaseUrl: '',
    cloudflareToken: '',
    openaiProfile: 'private-research',
    workspaceRoots: [],
    fullAccess: true,
    protectSensitivePaths: true,
    paused: false,
    json: false,
  };
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === '--port') opts.port = Number(args[++i]);
    else if (flag === '--host') opts.host = String(args[++i] || '127.0.0.1');
    else if (flag === '--mode') opts.mode = String(args[++i] || 'auto');
    else if (flag === '--data-dir') opts.dataDir = path.resolve(String(args[++i] || opts.dataDir));
    else if (flag === '--public-url') opts.publicBaseUrl = String(args[++i] || '');
    else if (flag === '--cloudflare-token') opts.cloudflareToken = String(args[++i] || '');
    else if (flag === '--openai-profile') opts.openaiProfile = String(args[++i] || 'private-research');
    else if (flag === '--workspace') opts.workspaceRoots.push(path.resolve(String(args[++i] || '.')));
    else if (flag === '--workspace-only') opts.fullAccess = false;
    else if (flag === '--full-access') opts.fullAccess = true;
    else if (flag === '--disable-sensitive-guard') opts.protectSensitivePaths = false;
    else if (flag === '--paused') opts.paused = true;
    else if (flag === '--json') opts.json = true;
  }
  return opts;
}

async function localControlRequest(dataDir, port, method, apiPath) {
  const tokenFile = path.join(dataDir, 'local-control-token.txt');
  const token = fs.readFileSync(tokenFile, 'utf8').trim();
  const res = await fetch(`http://127.0.0.1:${port}${apiPath}`, {
    method,
    headers: { 'X-Bridge-Local-Token': token },
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
  return data;
}

async function main() {
  const opts = parseBridgeCliArgs(process.argv.slice(2));
  const configFile = path.join(opts.dataDir, 'bridge-config.json');

  if (opts.command === 'detect-tunnels') {
    const detected = detectAvailableTransports();
    console.log(JSON.stringify({ ok: true, transports: detected }, null, 2));
    return;
  }

  if (opts.command === 'status') {
    const status = await localControlRequest(opts.dataDir, opts.port, 'GET', '/api/status');
    console.log(JSON.stringify({
      ok: true,
      mcpUrl: status.mcpUrl,
      tunnelMode: status.tunnelMode,
      tunnelDetail: status.tunnelDetail,
      paused: status.security.paused,
      clients: status.clients.length,
      totalCalls: status.security.totalCalls,
      blockedCalls: status.security.blockedCalls,
    }, null, 2));
    return;
  }

  if (opts.command === 'pause' || opts.command === 'resume' || opts.command === 'rotate-pin') {
    const out = await localControlRequest(opts.dataDir, opts.port, 'POST', `/api/${opts.command}`);
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  if (opts.command === 'print-setup') {
    const status = await localControlRequest(opts.dataDir, opts.port, 'GET', '/api/status');
    console.log('=== Agent Continue Windows Bridge Setup ===');
    console.log('1. Open ChatGPT (Plus/Pro personal account — NO Organization required).');
    console.log('2. Settings -> Security / Connectors -> Enable Developer Mode.');
    console.log('3. Plugins / Connectors -> Add custom MCP server:');
    console.log('   Name:       Agent Continue Windows');
    console.log('   Server URL: ' + status.mcpUrl);
    console.log('   Auth:       OAuth');
    console.log('4. When the authorization popup opens, enter your Operator PIN from:');
    console.log('   ' + path.join(opts.dataDir, 'operator-pin.txt'));
    console.log('5. Local Control Panel: http://127.0.0.1:' + status.port + '/ui');
    return;
  }

  if (opts.command !== 'start') {
    console.error(`Unknown command: ${opts.command}`);
    process.exit(1);
  }

  fs.mkdirSync(opts.dataDir, { recursive: true });
  let savedConfig = {};
  if (fs.existsSync(configFile)) {
    try { savedConfig = JSON.parse(fs.readFileSync(configFile, 'utf8')); } catch { savedConfig = {}; }
  }

  const effectivePort = Number.isInteger(opts.port) && opts.port > 0 ? opts.port : (savedConfig.port || 39140);
  const detected = detectAvailableTransports();
  let effectiveMode = opts.mode;
  if (effectiveMode === 'auto') {
    if (savedConfig.mode && savedConfig.mode !== 'auto') effectiveMode = savedConfig.mode;
    else if (detected.tailscale.available) effectiveMode = 'tailscale';
    else if (detected.cloudflared.available && (opts.cloudflareToken || process.env.CLOUDFLARED_TOKEN)) effectiveMode = 'cloudflare';
    else effectiveMode = 'local';
  }

  const bridge = createStreamableHttpBridge({
    dataDir: opts.dataDir,
    host: opts.host,
    port: effectivePort,
    publicBaseUrl: opts.publicBaseUrl || savedConfig.publicBaseUrl || '',
    tunnelMode: effectiveMode,
    fullAccess: opts.fullAccess,
    protectSensitivePaths: opts.protectSensitivePaths,
    workspaceRoots: opts.workspaceRoots.length ? opts.workspaceRoots : (savedConfig.workspaceRoots || []),
    paused: opts.paused,
  });

  const started = await bridge.start();
  let supervisor = null;
  try {
    supervisor = await startTunnelSupervisor({
      mode: effectiveMode,
      port: started.port,
      publicBaseUrl: opts.publicBaseUrl || savedConfig.publicBaseUrl || '',
      cloudflareToken: opts.cloudflareToken || process.env.CLOUDFLARED_TOKEN || '',
      openaiProfile: opts.openaiProfile || savedConfig.openaiProfile || 'private-research',
      detected,
      onUpdate(info) {
        bridge.setTunnelInfo(info);
      },
    });
  } catch (err) {
    bridge.setTunnelInfo({
      mode: 'local',
      baseUrl: `http://127.0.0.1:${started.port}`,
      detail: `Tunnel fallback (${err.message}); local MCP & /ui are still online.`,
    });
  }

  const nonSecretConfig = {
    version: 1,
    port: started.port,
    mode: effectiveMode,
    publicBaseUrl: opts.publicBaseUrl || savedConfig.publicBaseUrl || '',
    fullAccess: opts.fullAccess,
    protectSensitivePaths: opts.protectSensitivePaths,
    workspaceRoots: opts.workspaceRoots.length ? opts.workspaceRoots : (savedConfig.workspaceRoots || []),
  };
  fs.writeFileSync(configFile, JSON.stringify(nonSecretConfig, null, 2) + '\n', 'utf8');

  const readyInfo = {
    ok: true,
    uiUrl: `http://127.0.0.1:${started.port}/ui`,
    mcpUrl: `${supervisor?.info?.baseUrl || `http://127.0.0.1:${started.port}`}/mcp`,
    tunnelMode: supervisor?.info?.mode || 'local',
    pinFile: bridge.oauth.files.pinFile,
  };
  console.log(JSON.stringify(readyInfo));

  const shutdown = async () => {
    try { await supervisor?.stop(); } catch { /* ignore */ }
    try { await bridge.stop(); } catch { /* ignore */ }
    process.exit(0);
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(err => {
    console.error(JSON.stringify({ ok: false, error: String(err?.message || err) }));
    process.exit(1);
  });
}
