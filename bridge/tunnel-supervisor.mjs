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
    runtimeRecordedClient,
    localAppData ? path.join(localAppData, 'AgentContinue', 'client', 'tunnel-client-runtime.exe') : null,
    localAppData ? path.join(localAppData, 'AgentContinueBridge', 'bin', 'tunnel-client.exe') : null,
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
    const exe = detected.openai?.path;
    if (!exe) {
      throw new Error('tunnel_client_not_installed: Provide --tunnel-client-path or install openai/tunnel-client v0.0.22+.');
    }
    const profile = options.openaiProfile || 'private-research';
    child = runSpawn(exe, ['run', '--profile', profile], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const info = {
      mode: 'openai',
      baseUrl: `http://127.0.0.1:${port}`,
      detail: `OpenAI Secure MCP Tunnel (profile: ${profile}, zero public URL)`,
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

  throw new Error(`unsupported_tunnel_mode:${mode}`);
}
