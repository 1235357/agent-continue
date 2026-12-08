import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { detectAvailableTransports, parseQuickTunnelUrl, parseTailscaleDnsName } from './tunnel-supervisor.mjs';
import { protectSecretFileWindows } from './one-click-engine.mjs';
import { createWorkerRelayClient, normalizeWorkerRelayUrl } from './worker-relay-client.mjs';

export const PINNED_CLOUDFLARED_VERSION = '2026.12.0';
export const PINNED_CLOUDFLARED_URL = `https://github.com/cloudflare/cloudflared/releases/download/${PINNED_CLOUDFLARED_VERSION}/cloudflared-windows-amd64.exe`;
export const PINNED_CLOUDFLARED_SHA256 = 'd0e5ea55d46d0d28e5b55029f5a960b08751594634eb75e43652aeeb0082bcba';
export const PUBLIC_ENDPOINT_PROVIDERS = new Set(['cloudflare-quick', 'cloudflare-named', 'cloudflare-worker', 'tailscale-funnel']);

const CLOUDFLARE_TOKEN_FILE = 'cloudflared-token.txt';
const WORKER_SECRET_FILE = 'worker-relay-secret.txt';
const HOSTNAME_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

export function normalizePublicHostname(input) {
  let clean = typeof input === 'string' ? input.trim() : '';
  if (!clean) return '';
  if (/^https?:\/\//i.test(clean)) {
    try {
      clean = new URL(clean).hostname;
    } catch {
      return '';
    }
  }
  clean = clean.replace(/\/+$/, '').toLowerCase();
  return HOSTNAME_RE.test(clean) ? clean : '';
}

export async function ensureCloudflared(options = {}) {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const runSpawnSync = options.spawnSync ?? spawnSync;
  const allowDownload = options.allowDownload !== false;
  const dataDir = options.dataDir;

  if (options.cloudflaredPath && fs.existsSync(options.cloudflaredPath)) {
    return options.cloudflaredPath;
  }

  const detected = detectAvailableTransports({ env, platform, spawnSync: runSpawnSync });
  if (detected.cloudflared?.available && detected.cloudflared.path) {
    return detected.cloudflared.path;
  }

  if (!dataDir || platform !== 'win32' || !allowDownload || typeof fetchImpl !== 'function') {
    throw new Error('cloudflared_not_installed: Install Cloudflare Tunnel (cloudflared) or allow automatic portable download.');
  }

  const binDir = path.join(dataDir, 'bin');
  const targetExe = path.join(binDir, 'cloudflared.exe');
  if (fs.existsSync(targetExe)) return targetExe;

  fs.mkdirSync(binDir, { recursive: true });
  const res = await fetchImpl(PINNED_CLOUDFLARED_URL, {
    headers: { 'User-Agent': 'agent-continue-bridge' },
    signal: typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(60000) : undefined,
  });
  if (!res || !res.ok) {
    throw new Error(`cloudflared_download_failed:HTTP_${res?.status || 'ERR'}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  const tmpFile = `${targetExe}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.writeFileSync(tmpFile, buf);
    const actualSha = crypto.createHash('sha256').update(buf).digest('hex').toLowerCase();
    const expectedSha = String(options.expectedSha256 || PINNED_CLOUDFLARED_SHA256).toLowerCase();
    if (actualSha !== expectedSha) {
      throw new Error(`cloudflared_sha256_mismatch: expected ${expectedSha}, got ${actualSha}`);
    }
    fs.renameSync(tmpFile, targetExe);
    return targetExe;
  } catch (err) {
    try { fs.rmSync(tmpFile, { force: true }); } catch { /* ignore */ }
    try { fs.rmSync(targetExe, { force: true }); } catch { /* ignore */ }
    throw err;
  }
}

export function createPublicEndpointManager(options = {}) {
  const dataDir = options.dataDir;
  if (typeof dataDir !== 'string' || !dataDir) {
    throw new Error('public_endpoint_data_dir_required');
  }
  const port = Number.isInteger(options.port) ? options.port : 39140;
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const runSpawn = options.spawn ?? spawn;
  const runSpawnSync = options.spawnSync ?? spawnSync;
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const now = options.now ?? (() => Date.now());
  const initialBackoffMs = options.initialBackoffMs ?? 3000;
  const maxBackoffMs = options.maxBackoffMs ?? 30000;
  const quickTunnelTimeoutMs = options.quickTunnelTimeoutMs ?? 30000;
  const onUpdate = typeof options.onUpdate === 'function' ? options.onUpdate : () => {};

  const tokenFile = path.join(dataDir, CLOUDFLARE_TOKEN_FILE);
  const workerSecretFile = path.join(dataDir, WORKER_SECRET_FILE);
  let tailscaleExeUsed = '';

  function teardownTailscaleFunnel() {
    if (state.provider !== 'tailscale-funnel' || !state.enabled) return;
    const detected = detectAvailableTransports({ env, platform, spawnSync: runSpawnSync });
    const tsExe = tailscaleExeUsed || options.tailscalePath || detected.tailscale?.path;
    if (!tsExe) return;
    const offRes = runSpawnSync(tsExe, ['funnel', '--https=443', 'off'], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
    if (offRes.status !== 0) {
      runSpawnSync(tsExe, ['funnel', 'reset'], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
    }
  }
  let restartTimer = null;
  let runGeneration = 0;
  let pendingWorkerSeq = 0;
  let child = null;
  let workerRelayClient = null;
  const pendingWorkerClients = new Set();

  let state = {
    enabled: false,
    provider: 'cloudflare-quick',
    hostname: '',
    state: 'stopped',
    url: '',
    mcpUrl: '',
    stable: false,
    urlChangedAt: null,
    detail: 'Public HTTPS endpoint disabled (loopback & OpenAI tunnel unaffected).',
    error: '',
  };

  function emit(next = {}) {
    state = { ...state, ...next };
    onUpdate({ ...state });
    return { ...state };
  }

  function stopPendingWorkerClients(exceptClient = null) {
    for (const pending of [...pendingWorkerClients]) {
      if (pending === exceptClient) continue;
      pendingWorkerClients.delete(pending);
      try { pending.stop(); } catch { /* ignore */ }
    }
  }

  function clearRuntimeTimersAndChild() {
    if (restartTimer) {
      clearTimeout(restartTimer);
      restartTimer = null;
    }
    if (child) {
      const proc = child;
      child = null;
      try { proc.kill(); } catch { /* ignore */ }
    }
    if (workerRelayClient) {
      const client = workerRelayClient;
      workerRelayClient = null;
      try { client.stop(); } catch { /* ignore */ }
    }
  }

  function readSecretFile(filePath) {
    try {
      if (!fs.existsSync(filePath)) return '';
      return fs.readFileSync(filePath, 'utf8').trim();
    } catch {
      return '';
    }
  }

  function writeSecretFile(filePath, secretValue) {
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
    try {
      fs.writeFileSync(tmp, String(secretValue).trim() + '\n', { encoding: 'utf8', mode: 0o600 });
      protectSecretFileWindows(tmp, runSpawnSync);
      fs.renameSync(tmp, filePath);
      protectSecretFileWindows(filePath, runSpawnSync);
    } catch (err) {
      try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
      throw err;
    }
  }

  function readSavedToken() {
    return readSecretFile(tokenFile);
  }

  function writeSavedToken(token) {
    writeSecretFile(tokenFile, token);
  }

  async function spawnQuickTunnel(exePath, gen, backoffMs) {
    if (gen !== runGeneration) return '';
    clearRuntimeTimersAndChild();

    const proc = runSpawn(exePath, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      env,
    });
    child = proc;

    const url = await new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        if (child === proc) {
          child = null;
          try { proc.kill(); } catch { /* ignore */ }
        }
        reject(new Error('cloudflared_quick_tunnel_timeout'));
      }, quickTunnelTimeoutMs);
      timer.unref?.();

      const inspect = chunk => {
        if (settled) return;
        const found = parseQuickTunnelUrl(chunk.toString('utf8'));
        if (found) {
          settled = true;
          clearTimeout(timer);
          resolve(found.replace(/\/+$/, ''));
        }
      };
      proc.stdout?.on('data', inspect);
      proc.stderr?.on('data', inspect);
      proc.once('exit', code => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(`cloudflared_exited:${code}`));
        }
      });
    });

    if (gen !== runGeneration) {
      try { proc.kill(); } catch { /* ignore */ }
      return '';
    }

    emit({
      enabled: true,
      provider: 'cloudflare-quick',
      hostname: '',
      state: 'running',
      url,
      mcpUrl: `${url}/mcp`,
      stable: false,
      urlChangedAt: now(),
      detail: 'Cloudflare Quick Tunnel active (URL changes on restart; reconnect Gemini/Claude if restarted).',
      error: '',
    });

    proc.once('exit', code => {
      if (gen !== runGeneration) return;
      if (child === proc) child = null;
      const nextDelay = Math.min(maxBackoffMs, Math.round(backoffMs * 1.8));
      emit({
        state: 'starting',
        error: `cloudflared_exited:${code}`,
        detail: `Cloudflare Quick Tunnel exited (code ${code}); restarting in ${Math.round(backoffMs / 1000)}s...`,
      });
      restartTimer = setTimeout(() => {
        restartTimer = null;
        if (gen !== runGeneration) return;
        spawnQuickTunnel(exePath, gen, nextDelay).catch(err => {
          if (gen !== runGeneration) return;
          emit({
            state: 'error',
            url: '',
            mcpUrl: '',
            error: String(err?.message || err),
            detail: `Cloudflare Quick Tunnel restart failed: ${String(err?.message || err)}`,
          });
        });
      }, backoffMs);
      restartTimer.unref?.();
    });

    return url;
  }

  function spawnNamedTunnel(exePath, cleanHost, token, gen, backoffMs) {
    if (gen !== runGeneration) return;
    clearRuntimeTimersAndChild();

    const proc = runSpawn(exePath, ['tunnel', '--no-autoupdate', 'run'], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      env: { ...env, TUNNEL_TOKEN: token },
    });
    child = proc;

    const url = `https://${cleanHost}`;
    emit({
      enabled: true,
      provider: 'cloudflare-named',
      hostname: cleanHost,
      state: 'running',
      url,
      mcpUrl: `${url}/mcp`,
      stable: true,
      urlChangedAt: state.url === url ? state.urlChangedAt : now(),
      detail: `Cloudflare Named Tunnel active at ${url} (stable URL; token passed via env).`,
      error: '',
    });

    proc.once('exit', code => {
      if (gen !== runGeneration) return;
      if (child === proc) child = null;
      const nextDelay = Math.min(maxBackoffMs, Math.round(backoffMs * 1.8));
      emit({
        state: 'starting',
        error: `cloudflared_exited:${code}`,
        detail: `Cloudflare Named Tunnel exited (code ${code}); restarting in ${Math.round(backoffMs / 1000)}s...`,
      });
      restartTimer = setTimeout(() => {
        restartTimer = null;
        if (gen !== runGeneration) return;
        const latestToken = readSavedToken() || token;
        spawnNamedTunnel(exePath, cleanHost, latestToken, gen, nextDelay);
      }, backoffMs);
      restartTimer.unref?.();
    });
  }

  return {
    getState: () => ({ ...state }),

    async enable(req = {}) {
      const provider = String(req.provider || 'cloudflare-quick').trim();
      if (!PUBLIC_ENDPOINT_PROVIDERS.has(provider)) {
        throw new Error(`unsupported_public_endpoint_provider:${provider}`);
      }

      if (provider === 'tailscale-funnel') {
        const detected = detectAvailableTransports({ env, platform, spawnSync: runSpawnSync });
        const tsExe = options.tailscalePath || detected.tailscale?.path;
        if (!tsExe) throw new Error('tailscale_not_installed: Install Tailscale and sign in to use Tailscale Funnel.');
        const statusRes = runSpawnSync(tsExe, ['status', '--json'], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
        const dnsName = statusRes.status === 0 ? parseTailscaleDnsName(statusRes.stdout) : null;
        if (!dnsName) throw new Error('tailscale_not_signed_in: Sign in to Tailscale before enabling Funnel.');

        pendingWorkerSeq += 1;
        runGeneration += 1;
        stopPendingWorkerClients();
        clearRuntimeTimersAndChild();
        tailscaleExeUsed = tsExe;

        const funnelRes = runSpawnSync(tsExe, ['funnel', '--bg', `http://127.0.0.1:${port}`], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
        if (funnelRes.status !== 0) {
          emit({
            enabled: false,
            state: 'error',
            url: '',
            mcpUrl: '',
            error: 'tailscale_funnel_failed',
            detail: `Tailscale Funnel failed: ${(funnelRes.stderr || funnelRes.stdout || '').trim().slice(0, 200)}`,
          });
          throw new Error(`tailscale_funnel_failed: ${(funnelRes.stderr || funnelRes.stdout || '').trim().slice(0, 240)}`);
        }
        const url = `https://${dnsName}`;
        return emit({
          enabled: true,
          provider,
          hostname: dnsName,
          state: 'running',
          url,
          mcpUrl: `${url}/mcp`,
          stable: true,
          urlChangedAt: now(),
          detail: `Tailscale Funnel active at ${url} (stable URL).`,
          error: '',
        });
      }

      if (provider === 'cloudflare-worker') {
        const cleanUrl = normalizeWorkerRelayUrl(req.relayUrl || req.url || '');
        if (!cleanUrl) {
          throw new Error('invalid_worker_relay_url: Provide a valid https:// Cloudflare Workers URL.');
        }
        const suppliedSecret = typeof req.relaySecret === 'string' ? req.relaySecret.trim() : '';
        if (suppliedSecret.length > 4096) throw new Error('invalid_worker_relay_secret');
        const effectiveSecret = suppliedSecret || readSecretFile(workerSecretFile);
        if (!effectiveSecret || effectiveSecret.length < 32) {
          throw new Error('worker_relay_secret_required: Enter your Cloudflare Worker RELAY_SECRET (at least 32 characters).');
        }

        const seq = ++pendingWorkerSeq;
        const genAtStart = runGeneration;
        stopPendingWorkerClients();
        const makeRelay = options.createWorkerRelayClient ?? createWorkerRelayClient;
        let client;
        client = makeRelay({
          relayUrl: cleanUrl,
          relaySecret: effectiveSecret,
          localPort: port,
          WebSocket: options.WebSocket,
          initialBackoffMs: options.initialBackoffMs ?? 2000,
          maxBackoffMs: options.maxBackoffMs ?? 30000,
          onState(relayState) {
            if (client !== workerRelayClient) return;
            emit({
              enabled: true,
              provider: 'cloudflare-worker',
              hostname: new URL(cleanUrl).hostname,
              url: cleanUrl,
              mcpUrl: `${cleanUrl}/mcp`,
              stable: true,
              state: relayState.state || 'running',
              error: relayState.error || '',
              detail: relayState.detail || `Cloudflare Workers Relay (${cleanUrl})`,
            });
          },
        });

        pendingWorkerClients.add(client);
        try {
          await client.start();
        } catch (err) {
          try { client.stop(); } catch { /* ignore */ }
          if (seq !== pendingWorkerSeq || genAtStart !== runGeneration) {
            throw new Error('public_endpoint_superseded: Public endpoint configuration changed while connecting.');
          }
          throw err;
        } finally {
          pendingWorkerClients.delete(client);
        }
        if (seq !== pendingWorkerSeq || genAtStart !== runGeneration) {
          try { client.stop(); } catch { /* ignore */ }
          throw new Error('public_endpoint_superseded: Public endpoint configuration changed while connecting.');
        }

        if (suppliedSecret) {
          try {
            writeSecretFile(workerSecretFile, suppliedSecret);
          } catch (err) {
            try { client.stop(); } catch { /* ignore */ }
            throw err;
          }
        }

        teardownTailscaleFunnel();
        runGeneration += 1;
        clearRuntimeTimersAndChild();
        workerRelayClient = client;
        return emit({
          enabled: true,
          provider: 'cloudflare-worker',
          hostname: new URL(cleanUrl).hostname,
          state: 'running',
          url: cleanUrl,
          mcpUrl: `${cleanUrl}/mcp`,
          stable: true,
          urlChangedAt: state.url === cleanUrl ? state.urlChangedAt : now(),
          detail: `Cloudflare Workers Relay active at ${cleanUrl} (permanent HTTPS URL).`,
          error: '',
        });
      }

      if (provider === 'cloudflare-named') {
        const cleanHost = normalizePublicHostname(req.hostname || '');
        if (!cleanHost) {
          throw new Error('invalid_public_hostname: Provide a valid HTTPS domain hostname (e.g. mcp.yourdomain.com).');
        }
        const suppliedToken = typeof req.cloudflareToken === 'string' ? req.cloudflareToken.trim() : '';
        if (suppliedToken.length > 4096) throw new Error('invalid_cloudflare_token');
        const effectiveToken = suppliedToken || readSavedToken();
        if (!effectiveToken) {
          throw new Error('cloudflare_token_required: Enter your Cloudflare Tunnel token to start Named Tunnel.');
        }
        const exe = await ensureCloudflared({
          dataDir, env, platform, fetch: fetchImpl, spawnSync: runSpawnSync,
          allowDownload: req.allowDownload !== false, cloudflaredPath: options.cloudflaredPath,
        });
        if (suppliedToken) writeSavedToken(suppliedToken);

        teardownTailscaleFunnel();
        pendingWorkerSeq += 1;
        runGeneration += 1;
        const gen = runGeneration;
        stopPendingWorkerClients();
        clearRuntimeTimersAndChild();
        emit({ enabled: true, provider, hostname: cleanHost, state: 'starting', url: '', mcpUrl: '', stable: true, error: '', detail: 'Starting Cloudflare Named Tunnel...' });
        spawnNamedTunnel(exe, cleanHost, effectiveToken, gen, initialBackoffMs);
        return this.getState();
      }

      const exe = await ensureCloudflared({
        dataDir, env, platform, fetch: fetchImpl, spawnSync: runSpawnSync,
        allowDownload: req.allowDownload !== false, cloudflaredPath: options.cloudflaredPath,
      });

      teardownTailscaleFunnel();
      pendingWorkerSeq += 1;
      runGeneration += 1;
      const gen = runGeneration;
      stopPendingWorkerClients();
      clearRuntimeTimersAndChild();
      emit({ enabled: true, provider: 'cloudflare-quick', hostname: '', state: 'starting', url: '', mcpUrl: '', stable: false, error: '', detail: 'Starting Cloudflare Quick Tunnel (ephemeral HTTPS URL)...' });
      try {
        await spawnQuickTunnel(exe, gen, initialBackoffMs);
      } catch (err) {
        if (gen === runGeneration) {
          emit({
            enabled: false,
            state: 'error',
            url: '',
            mcpUrl: '',
            error: String(err?.message || err).split(':')[0],
            detail: `Cloudflare Quick Tunnel failed: ${String(err?.message || err)}`,
          });
        }
        throw err;
      }
      return this.getState();
    },

    async disable({ clearSecrets = false } = {}) {
      pendingWorkerSeq += 1;
      runGeneration += 1;
      teardownTailscaleFunnel();
      stopPendingWorkerClients();
      clearRuntimeTimersAndChild();
      if (clearSecrets) {
        try { fs.rmSync(tokenFile, { force: true }); } catch { /* ignore */ }
        try { fs.rmSync(workerSecretFile, { force: true }); } catch { /* ignore */ }
      }
      return emit({
        enabled: false,
        state: 'stopped',
        url: '',
        mcpUrl: '',
        stable: false,
        detail: 'Public HTTPS endpoint disabled (loopback & OpenAI tunnel unaffected).',
        error: '',
      });
    },

    async stop(stopOpts = {}) {
      return this.disable(stopOpts);
    },
  };
}
