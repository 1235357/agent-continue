import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const QUICK_TUNNEL_RE = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i;

function firstExisting(candidates) {
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    } catch { /* ignore */ }
  }
  return null;
}

function whichBinary(name, env = process.env, platform = process.platform) {
  const cmd = platform === 'win32' ? 'where.exe' : 'which';
  try {
    const r = spawnSync(cmd, [name], { encoding: 'utf8', windowsHide: true, timeout: 5000, env });
    if (r.status === 0 && r.stdout) {
      const first = r.stdout.split(/\r?\n/).map(s => s.trim()).find(Boolean);
      if (first && fs.existsSync(first)) return first;
    }
  } catch { /* ignore */ }
  return null;
}

export function detectAvailableTransports(options = {}) {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const programFiles = env.ProgramFiles || 'C:\\Program Files';
  const programFilesX86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const localAppData = env.LOCALAPPDATA || '';

  const tailscale = firstExisting([
    options.tailscalePath,
    platform === 'win32' ? path.join(programFiles, 'Tailscale', 'tailscale.exe') : null,
    platform === 'win32' ? path.join(programFilesX86, 'Tailscale', 'tailscale.exe') : null,
    whichBinary(platform === 'win32' ? 'tailscale.exe' : 'tailscale', env, platform),
  ]);

  const cloudflared = firstExisting([
    options.cloudflaredPath,
    platform === 'win32' ? path.join(programFiles, 'cloudflared', 'cloudflared.exe') : null,
    platform === 'win32' ? path.join(programFilesX86, 'cloudflared', 'cloudflared.exe') : null,
    platform === 'win32' ? 'C:\\Cloudflare\\cloudflared.exe' : null,
    localAppData ? path.join(localAppData, 'AgentContinueBridge', 'bin', 'cloudflared.exe') : null,
    whichBinary(platform === 'win32' ? 'cloudflared.exe' : 'cloudflared', env, platform),
  ]);

  let runtimeRecordedClient = null;
  if (localAppData) {
    try {
      const rt = JSON.parse(fs.readFileSync(path.join(localAppData, 'AgentContinue', 'official-runtime.json'), 'utf8'));
      if (typeof rt?.clientPath === 'string' && rt.clientPath) runtimeRecordedClient = rt.clientPath;
    } catch { /* ignore */ }
  }

  const tunnelClient = firstExisting([
    options.tunnelClientPath,
    env.AGENT_CONTINUE_TUNNEL_CLIENT,
    localAppData ? path.join(localAppData, 'AgentContinueBridge', 'bin', 'tunnel-client.exe') : null,
    localAppData ? path.join(localAppData, 'AgentContinueBridge', 'bin', 'tunnel-client-0.0.22.exe') : null,
    localAppData ? path.join(localAppData, 'AgentContinue', 'client', 'tunnel-client-runtime.exe') : null,
    runtimeRecordedClient,
    whichBinary(platform === 'win32' ? 'tunnel-client.exe' : 'tunnel-client', env, platform),
  ]);

  return {
    tailscale: { available: Boolean(tailscale), path: tailscale },
    cloudflared: { available: Boolean(cloudflared), path: cloudflared },
    openai: { available: Boolean(tunnelClient), path: tunnelClient },
  };
}

export function parseTailscaleDnsName(statusJsonText) {
  try {
    const parsed = JSON.parse(statusJsonText);
    const raw = parsed?.Self?.DNSName || '';
    const cleaned = String(raw).trim().replace(/\.+$/, '');
    if (cleaned && /^[a-z0-9.-]+$/i.test(cleaned)) return cleaned;
  } catch { /* ignore */ }
  return null;
}

export function parseQuickTunnelUrl(chunkText) {
  const match = QUICK_TUNNEL_RE.exec(String(chunkText || ''));
  return match ? match[0].toLowerCase() : null;
}

export async function startTunnelSupervisor(options = {}) {
  const mode = options.mode ?? 'local';
  const port = options.port;
  const onUpdate = typeof options.onUpdate === 'function' ? options.onUpdate : () => {};
  const detected = options.detected ?? detectAvailableTransports(options);
  const runSpawn = options.spawn ?? spawn;
  const runSpawnSync = options.spawnSync ?? spawnSync;
  let child = null;
  let stopped = false;

  if (mode === 'local' || !mode) {
    const info = { mode: 'local', baseUrl: `http://127.0.0.1:${port}`, detail: 'Loopback only (use Tailscale Funnel, Cloudflare Tunnel, or OpenAI tunnel-client for remote ChatGPT/Dot access).' };
    onUpdate(info);
    return { info, async stop() { stopped = true; } };
  }

  if (mode === 'tailscale') {
    const exe = detected.tailscale?.path;
    if (!exe) {
      throw new Error('tailscale_not_installed: Install Tailscale (winget install Tailscale.Tailscale) and sign in.');
    }
    const statusRes = runSpawnSync(exe, ['status', '--json'], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
    const dnsName = statusRes.status === 0 ? parseTailscaleDnsName(statusRes.stdout) : null;
    if (!dnsName) {
      throw new Error('tailscale_not_signed_in: Sign in to Tailscale and ensure the Tailscale Windows Service is running.');
    }
    const funnelRes = runSpawnSync(exe, ['funnel', '--bg', `http://127.0.0.1:${port}`], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
    if (funnelRes.status !== 0) {
      throw new Error(`tailscale_funnel_failed: ${(funnelRes.stderr || funnelRes.stdout || '').trim().slice(0, 240)}`);
    }
    const baseUrl = `https://${dnsName}`;
    const info = { mode: 'tailscale', baseUrl, detail: 'Tailscale Funnel (native Windows Service, persists across reboots)' };
    onUpdate(info);
    return {
      info,
      async stop() {
        stopped = true;
        // Intentionally leave tailscale funnel --bg configured so reboot recovery remains active unless explicitly reset.
      },
    };
  }

  if (mode === 'cloudflare') {
    const exe = detected.cloudflared?.path;
    if (!exe) {
      throw new Error('cloudflared_not_installed: Install Cloudflare Tunnel (winget install Cloudflare.cloudflared).');
    }
    const token = options.cloudflareToken || process.env.CLOUDFLARED_TOKEN || '';
    const configuredPublicUrl = typeof options.publicBaseUrl === 'string' && options.publicBaseUrl.startsWith('https://')
      ? options.publicBaseUrl.replace(/\/+$/, '')
      : '';
    if (token) {
      child = runSpawn(exe, ['tunnel', '--no-autoupdate', 'run', '--token', token], {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      const info = {
        mode: 'cloudflare',
        baseUrl: configuredPublicUrl || `http://127.0.0.1:${port}`,
        detail: configuredPublicUrl ? 'Cloudflare Named Tunnel (active)' : 'Cloudflare Named Tunnel running (set --public-url https://your-domain to lock OAuth issuer)',
      };
      onUpdate(info);
      return {
        info,
        async stop() {
          stopped = true;
          try { child?.kill(); } catch { /* ignore */ }
        },
      };
    }

    // Zero-account Quick Tunnel mode for immediate testing
    child = runSpawn(exe, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const baseUrl = await new Promise((resolve, reject) => {
      let resolved = false;
      const timer = setTimeout(() => {
        if (!resolved) {
          resolved = true;
          reject(new Error('cloudflared_quick_tunnel_timeout'));
        }
      }, options.quickTunnelTimeoutMs ?? 20000);
      const inspect = chunk => {
        const found = parseQuickTunnelUrl(chunk.toString('utf8'));
        if (found && !resolved) {
          resolved = true;
          clearTimeout(timer);
          resolve(found);
        }
      };
      child.stdout?.on('data', inspect);
      child.stderr?.on('data', inspect);
      child.once('exit', code => {
        if (!resolved) {
          resolved = true;
          clearTimeout(timer);
          reject(new Error(`cloudflared_exited:${code}`));
        }
      });
    });
    const info = { mode: 'cloudflare-quick', baseUrl, detail: 'Cloudflare Quick Tunnel (ephemeral URL; use Named Tunnel or Tailscale Funnel for permanent URL)' };
    onUpdate(info);
    return {
      info,
      async stop() {
        stopped = true;
        try { child?.kill(); } catch { /* ignore */ }
      },
    };
  }

  if (mode === 'openai') {
    const fetchImpl = options.fetch ?? globalThis.fetch;
    const profile = options.openaiProfile || 'private-research';
    const env = options.env ?? process.env;
    const platform = options.platform ?? process.platform;
    const profileDir = options.profileDir || (platform === 'win32' && env.APPDATA
      ? path.join(env.APPDATA, 'tunnel-client')
      : path.join(env.HOME || '', '.config', 'tunnel-client'));
    const policyFilePath = options.policyFilePath || (options.dataDir ? path.join(options.dataDir, 'bridge-policy.json') : null);
    let activeExe = options.tunnelClientPath || detected.openai?.path || null;

    const readHealthUrlFile = () => {
      try {
        const p = path.join(profileDir, `${profile}.yaml`);
        if (!fs.existsSync(p)) return null;
        const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
        return parsed?.health?.url_file || null;
      } catch {
        return null;
      }
    };

    const isLoopbackReady = async () => {
      const urlFile = readHealthUrlFile();
      if (!urlFile || !fs.existsSync(urlFile) || typeof fetchImpl !== 'function') return false;
      try {
        const base = fs.readFileSync(urlFile, 'utf8').trim().replace(/\/+$/, '');
        if (!/^http:\/\/127\.0\.0\.1:\d+$/i.test(base)) return false;
        const r = await fetchImpl(`${base}/readyz`, { signal: AbortSignal.timeout(2500) });
        return Boolean(r && r.ok);
      } catch {
        return false;
      }
    };

    const profileExists = () => fs.existsSync(path.join(profileDir, `${profile}.yaml`));
    let restartTimer = null;
    let healthTimer = null;
    let backoffMs = options.initialBackoffMs ?? 3000;
    const maxBackoffMs = options.maxBackoffMs ?? 30000;
    let restartCount = 0;

    const emitState = (detail, extra = {}) => {
      onUpdate({
        mode: 'openai',
        baseUrl: `http://127.0.0.1:${port}`,
        detail,
        profile,
        restarts: restartCount,
        ...extra,
      });
    };

    const spawnManagedClient = () => {
      if (stopped) return;
      if (!activeExe) {
        emitState(`OpenAI Official Tunnel awaiting binary (click One-Click Auto-Setup in /ui).`);
        return;
      }
      if (!profileExists()) {
        emitState(`OpenAI Official Tunnel awaiting profile '${profile}' (enter Tunnel ID & API Key in /ui).`);
        return;
      }
      if (child) return;
      const spawnEnv = policyFilePath ? { ...env, AC_BRIDGE_POLICY_FILE: policyFilePath } : env;
      child = runSpawn(activeExe, ['run', '--profile-dir', profileDir, '--profile', profile, '--log.file', ''], {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        env: spawnEnv,
      });
      emitState(`OpenAI Official Secure MCP Tunnel active (profile: ${profile}, OS watchdog supervised).`, { healthy: true });
      child.once('exit', code => {
        child = null;
        if (stopped) return;
        restartCount += 1;
        const delay = backoffMs;
        backoffMs = Math.min(maxBackoffMs, Math.round(backoffMs * 1.8));
        emitState(`OpenAI tunnel-client exited (code ${code}); auto-reconnecting in ${Math.round(delay / 1000)}s (attempt #${restartCount}).`, { healthy: false });
        restartTimer = setTimeout(async () => {
          restartTimer = null;
          if (stopped) return;
          if (await isLoopbackReady()) {
            backoffMs = options.initialBackoffMs ?? 3000;
            emitState(`OpenAI Official Secure MCP Tunnel healthy (profile: ${profile}, watchdog monitoring).`, { healthy: true });
            return;
          }
          spawnManagedClient();
        }, delay);
        restartTimer.unref?.();
      });
    };

    const alreadyHealthy = await isLoopbackReady();
    if (alreadyHealthy) {
      emitState(`OpenAI Official Secure MCP Tunnel healthy (profile: ${profile}, watchdog monitoring).`, { healthy: true });
    } else if (!activeExe) {
      emitState('OpenAI Official Tunnel ready for 1-click auto-install in /ui (no manual download needed).', { healthy: false });
    } else if (!profileExists()) {
      emitState(`OpenAI Official Tunnel ready for initial Tunnel ID & API Key in /ui (profile: ${profile}).`, { healthy: false });
    } else {
      spawnManagedClient();
    }

    const healthIntervalMs = options.healthIntervalMs ?? 30000;
    if (healthIntervalMs > 0) {
      healthTimer = setInterval(async () => {
        if (stopped || restartTimer) return;
        const ok = await isLoopbackReady();
        if (ok) {
          backoffMs = options.initialBackoffMs ?? 3000;
          emitState(`OpenAI Official Secure MCP Tunnel active (profile: ${profile}, OS watchdog verified).`, { healthy: true });
          return;
        }
        if (!child && activeExe && profileExists()) {
          restartCount += 1;
          emitState(`OpenAI tunnel heartbeat missed; OS watchdog auto-healing '${profile}'...`, { healthy: false });
          spawnManagedClient();
        }
      }, healthIntervalMs);
      healthTimer.unref?.();
    }

    const info = {
      mode: 'openai',
      baseUrl: `http://127.0.0.1:${port}`,
      detail: alreadyHealthy
        ? `OpenAI Official Secure MCP Tunnel active (profile: ${profile}, OS watchdog monitoring).`
        : `OpenAI Official Secure MCP Tunnel (profile: ${profile}, OS watchdog supervised).`,
    };
    return {
      info,
      async restart(nextOpts = {}) {
        if (nextOpts.tunnelClientPath) activeExe = nextOpts.tunnelClientPath;
        if (restartTimer) { clearTimeout(restartTimer); restartTimer = null; }
        if (child) {
          const prev = child;
          child = null;
          try { prev.kill(); } catch { /* ignore */ }
          await new Promise(r => setTimeout(r, 600));
        }
        backoffMs = options.initialBackoffMs ?? 3000;
        if (!(await isLoopbackReady())) {
          spawnManagedClient();
          for (let i = 0; i < 12; i++) {
            await new Promise(r => setTimeout(r, 500));
            if (await isLoopbackReady()) break;
          }
        }
        return { healthy: await isLoopbackReady() };
      },
      async stop() {
        stopped = true;
        if (restartTimer) clearTimeout(restartTimer);
        if (healthTimer) clearInterval(healthTimer);
        try { child?.kill(); } catch { /* ignore */ }
        child = null;
      },
    };
  }

  throw new Error(`unsupported_tunnel_mode:${mode}`);
}
