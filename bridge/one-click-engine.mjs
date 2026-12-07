import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { detectAvailableTransports } from './tunnel-supervisor.mjs';

export const PINNED_TUNNEL_CLIENT_VERSION = '0.0.22';
export const DEFAULT_OPENAI_PROFILE = 'private-research';
const GITHUB_TUNNEL_RELEASE_BASE = `https://github.com/openai/tunnel-client/releases/download/v${PINNED_TUNNEL_CLIENT_VERSION}`;

function safeReadJson(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

export function resolveProfileDir(env = process.env, platform = process.platform) {
  if (platform === 'win32' && env.APPDATA) {
    return path.join(env.APPDATA, 'tunnel-client');
  }
  return path.join(os.homedir(), '.config', 'tunnel-client');
}

export function resolveStateDir(env = process.env) {
  return path.join(env.USERPROFILE || os.homedir(), '.local', 'state', 'tunnel-client');
}

export function parseSemverTuple(text) {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(String(text || ''));
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

export function compareSemver(a, b) {
  const ta = Array.isArray(a) ? a : parseSemverTuple(a);
  const tb = Array.isArray(b) ? b : parseSemverTuple(b);
  if (!ta || !tb) return 0;
  for (let i = 0; i < 3; i++) {
    if (ta[i] !== tb[i]) return ta[i] > tb[i] ? 1 : -1;
  }
  return 0;
}

export function parseTunnelClientVersion(exePath, runSpawnSync = spawnSync) {
  if (!exePath || !fs.existsSync(exePath)) return null;
  for (const args of [['--version'], ['version']]) {
    try {
      const r = runSpawnSync(exePath, args, { encoding: 'utf8', windowsHide: true, timeout: 6000 });
      const combined = `${r.stdout || ''}\n${r.stderr || ''}`.trim();
      const tup = parseSemverTuple(combined);
      if (tup) return tup.join('.');
    } catch { /* ignore */ }
  }
  const fromPath = parseSemverTuple(exePath);
  return fromPath ? fromPath.join('.') : null;
}

function defaultWindowsMcpScriptPath(dataDir) {
  const fromDataDir = path.join(dataDir, 'app', 'native', 'desktop-commander', 'windows-full-mcp.mjs');
  if (fs.existsSync(fromDataDir)) return fromDataDir;
  const fromBridgeRepo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'native', 'desktop-commander', 'windows-full-mcp.mjs');
  if (fs.existsSync(fromBridgeRepo)) return fromBridgeRepo;
  const fromLocalAc = path.join(process.env.LOCALAPPDATA || '', 'AgentContinue', 'app', 'windows-full-mcp.mjs');
  if (fs.existsSync(fromLocalAc)) return fromLocalAc;
  return fromBridgeRepo;
}

function toPosixCmdPath(p) {
  return String(p || '').replace(/\\/g, '/');
}

function resolveNodeExeForMcp(platform = process.platform, runSpawnSync = spawnSync) {
  const exe = process.execPath;
  if (platform !== 'win32') return exe;
  // Use 8.3 short path when spaces exist so tunnel-client whitespace command splitting never breaks
  if (/\s/.test(exe)) {
    try {
      const r = runSpawnSync('cmd.exe', ['/d', '/c', `for %I in ("${exe}") do @echo %~sI`], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 4000,
      });
      const shortPath = (r.stdout || '').trim().split(/\r?\n/)[0]?.trim();
      if (shortPath && fs.existsSync(shortPath) && !/\s/.test(shortPath)) {
        return toPosixCmdPath(shortPath);
      }
    } catch { /* fallback below */ }
  }
  return toPosixCmdPath(exe);
}

function resolveShortPathIfSpaced(filePath, platform = process.platform, runSpawnSync = spawnSync) {
  if (platform !== 'win32' || !/\s/.test(filePath)) return toPosixCmdPath(filePath);
  try {
    const r = runSpawnSync('cmd.exe', ['/d', '/c', `for %I in ("${filePath}") do @echo %~sI`], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 4000,
    });
    const shortPath = (r.stdout || '').trim().split(/\r?\n/)[0]?.trim();
    if (shortPath && fs.existsSync(shortPath) && !/\s/.test(shortPath)) {
      return toPosixCmdPath(shortPath);
    }
  } catch { /* ignore */ }
  return toPosixCmdPath(filePath);
}

function formatMcpArgPath(filePath, platform = process.platform, runSpawnSync = spawnSync) {
  const resolved = resolveShortPathIfSpaced(filePath, platform, runSpawnSync);
  return /\s/.test(resolved) ? `"${resolved}"` : resolved;
}

export function detectEnvironment(options = {}) {
  const runSpawnSync = options.spawnSync ?? spawnSync;
  const platform = options.platform ?? process.platform;
  const nodeVersion = process.versions.node;
  const nodeOk = Number(nodeVersion.split('.')[0]) >= 20;

  let sshPath = null;
  try {
    const r = runSpawnSync(platform === 'win32' ? 'where.exe' : 'which', [platform === 'win32' ? 'ssh.exe' : 'ssh'], {
      encoding: 'utf8', windowsHide: true, timeout: 4000,
    });
    if (r.status === 0) sshPath = r.stdout.split(/\r?\n/).map(s => s.trim()).find(Boolean) || null;
  } catch { /* ignore */ }

  let powershellOk = platform !== 'win32';
  if (platform === 'win32') {
    try {
      const r = runSpawnSync('powershell.exe', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.Major'], {
        encoding: 'utf8', windowsHide: true, timeout: 5000,
      });
      powershellOk = r.status === 0 && Number((r.stdout || '').trim()) >= 5;
    } catch { powershellOk = false; }
  }

  let taskState = 'unavailable';
  if (platform === 'win32') {
    try {
      const r = runSpawnSync('powershell.exe', [
        '-NoProfile', '-Command',
        "$t = Get-ScheduledTask -TaskName 'AgentContinue Bridge Daemon' -ErrorAction SilentlyContinue; if ($t) { $t.State.ToString() } else { 'NotInstalled' }",
      ], { encoding: 'utf8', windowsHide: true, timeout: 6000 });
      if (r.status === 0) taskState = (r.stdout || '').trim() || 'Unknown';
    } catch { taskState = 'Unknown'; }
  }

  const detected = detectAvailableTransports(options);
  const tunnelClientVersion = detected.openai.path ? parseTunnelClientVersion(detected.openai.path, runSpawnSync) : null;

  return {
    platform,
    arch: process.arch,
    nodeVersion,
    nodeOk,
    powershellOk,
    sshAvailable: Boolean(sshPath),
    scheduledTaskState: taskState,
    transports: detected,
    tunnelClientVersion,
  };
}

export function parseSha256Sums(text) {
  const map = new Map();
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = /^([0-9a-f]{64})\s+\*?(.+)$/i.exec(line.trim());
    if (m) map.set(m[2].trim(), m[1].toLowerCase());
  }
  return map;
}

export async function ensureManagedTunnelClient(options = {}) {
  const dataDir = options.dataDir;
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const runSpawnSync = options.spawnSync ?? spawnSync;
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const allowDownload = options.allowDownload !== false;

  const binDir = path.join(dataDir, 'bin');
  const managedExe = path.join(binDir, platform === 'win32' ? 'tunnel-client.exe' : 'tunnel-client');
  const managedVer = parseTunnelClientVersion(managedExe, runSpawnSync);
  if (managedVer && compareSemver(managedVer, PINNED_TUNNEL_CLIENT_VERSION) >= 0) {
    return {
      ok: true,
      action: 'verified',
      path: managedExe,
      version: managedVer,
      managed: true,
      detail: `Managed official tunnel-client v${managedVer} verified.`,
    };
  }

  const detected = detectAvailableTransports({ ...options, env: options.env ?? process.env, platform });
  const existingPath = detected.openai?.path;
  const existingVer = existingPath ? parseTunnelClientVersion(existingPath, runSpawnSync) : null;
  if (existingPath && existingVer && compareSemver(existingVer, PINNED_TUNNEL_CLIENT_VERSION) >= 0 && !options.forceManagedCopy) {
    return {
      ok: true,
      action: 'verified-existing',
      path: existingPath,
      version: existingVer,
      managed: false,
      detail: `Official tunnel-client v${existingVer} ready.`,
    };
  }

  if (!allowDownload || typeof fetchImpl !== 'function') {
    if (existingPath) {
      return {
        ok: true,
        action: 'kept-existing',
        path: existingPath,
        version: existingVer || 'unknown',
        managed: false,
        detail: `Using installed tunnel-client (${existingVer || 'unknown'}); offline mode skipped upgrade to v${PINNED_TUNNEL_CLIENT_VERSION}.`,
      };
    }
    return {
      ok: false,
      action: 'missing',
      path: null,
      version: null,
      managed: false,
      detail: `Official openai/tunnel-client v${PINNED_TUNNEL_CLIENT_VERSION} not found and auto-download disabled.`,
    };
  }

  const osSlug = platform === 'win32' ? 'windows' : platform === 'darwin' ? 'darwin' : 'linux';
  const archSlug = arch === 'arm64' ? 'arm64' : 'amd64';
  const assetName = `tunnel-client-v${PINNED_TUNNEL_CLIENT_VERSION}-${osSlug}-${archSlug}.zip`;
  const sumsUrl = `${GITHUB_TUNNEL_RELEASE_BASE}/SHA256SUMS.txt`;
  const zipUrl = `${GITHUB_TUNNEL_RELEASE_BASE}/${assetName}`;

  const sumsRes = await fetchImpl(sumsUrl);
  if (!sumsRes.ok) {
    throw new Error(`Failed to fetch official tunnel-client SHA256SUMS.txt (HTTP ${sumsRes.status})`);
  }
  const sums = parseSha256Sums(await sumsRes.text());
  const expectedHash = sums.get(assetName);
  if (!expectedHash) {
    throw new Error(`SHA-256 entry missing for ${assetName}`);
  }

  const zipRes = await fetchImpl(zipUrl);
  if (!zipRes.ok) {
    throw new Error(`Failed to download ${assetName} (HTTP ${zipRes.status})`);
  }
  const zipBuf = Buffer.from(await zipRes.arrayBuffer());
  const actualHash = crypto.createHash('sha256').update(zipBuf).digest('hex');
  if (actualHash !== expectedHash) {
    throw new Error(`SHA-256 mismatch for ${assetName}`);
  }

  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-tc-'));
  const zipFile = path.join(stageDir, assetName);
  const extractDir = path.join(stageDir, 'out');
  try {
    fs.writeFileSync(zipFile, zipBuf);
    fs.mkdirSync(extractDir, { recursive: true });
    if (platform === 'win32') {
      const ex = runSpawnSync('powershell.exe', [
        '-NoProfile', '-Command',
        `Expand-Archive -LiteralPath '${zipFile.replace(/'/g, "''")}' -DestinationPath '${extractDir.replace(/'/g, "''")}' -Force`,
      ], { encoding: 'utf8', windowsHide: true, timeout: 60000 });
      if (ex.status !== 0) {
        throw new Error(`Expand-Archive failed: ${(ex.stderr || ex.stdout || '').trim().slice(0, 200)}`);
      }
    } else {
      const ex = runSpawnSync('unzip', ['-o', zipFile, '-d', extractDir], { encoding: 'utf8', timeout: 60000 });
      if (ex.status !== 0) {
        throw new Error(`unzip failed: ${(ex.stderr || ex.stdout || '').trim().slice(0, 200)}`);
      }
    }

    const targetName = platform === 'win32' ? 'tunnel-client.exe' : 'tunnel-client';
    let foundBinary = null;
    const walk = dir => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.toLowerCase() === targetName) foundBinary = full;
      }
    };
    walk(extractDir);
    if (!foundBinary) throw new Error(`Archive ${assetName} did not contain ${targetName}`);

    fs.mkdirSync(binDir, { recursive: true });
    const tmpDst = managedExe + '.new';
    fs.copyFileSync(foundBinary, tmpDst);
    if (platform !== 'win32') fs.chmodSync(tmpDst, 0o755);
    try {
      fs.renameSync(tmpDst, managedExe);
    } catch {
      // Binary may be in use; copy into versioned fallback name if locked
      const verPath = path.join(binDir, `tunnel-client-${PINNED_TUNNEL_CLIENT_VERSION}${platform === 'win32' ? '.exe' : ''}`);
      fs.renameSync(tmpDst, verPath);
      const v = parseTunnelClientVersion(verPath, runSpawnSync) || PINNED_TUNNEL_CLIENT_VERSION;
      return {
        ok: true,
        action: 'installed-versioned',
        path: verPath,
        version: v,
        managed: true,
        sha256Verified: true,
        detail: `Downloaded & SHA-256 verified official tunnel-client v${v}.`,
      };
    }

    // Also update official-runtime.json clientPath if present so legacy tools stay in sync
    if (platform === 'win32' && process.env.LOCALAPPDATA) {
      const runtimeJsonPath = path.join(process.env.LOCALAPPDATA, 'AgentContinue', 'official-runtime.json');
      const rt = safeReadJson(runtimeJsonPath);
      if (rt && typeof rt === 'object') {
        try {
          rt.clientPath = managedExe;
          fs.writeFileSync(runtimeJsonPath, JSON.stringify(rt), 'utf8');
        } catch { /* non-fatal */ }
      }
    }

    const installedVer = parseTunnelClientVersion(managedExe, runSpawnSync) || PINNED_TUNNEL_CLIENT_VERSION;
    return {
      ok: true,
      action: existingPath ? 'upgraded' : 'installed',
      path: managedExe,
      version: installedVer,
      managed: true,
      sha256Verified: true,
      detail: `Downloaded & SHA-256 verified official tunnel-client v${installedVer}.`,
    };
  } finally {
    try { fs.rmSync(stageDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

export function inspectOfficialProfile(options = {}) {
  const alias = String(options.profile || DEFAULT_OPENAI_PROFILE).trim() || DEFAULT_OPENAI_PROFILE;
  const profileDir = options.profileDir ?? resolveProfileDir(options.env ?? process.env, options.platform ?? process.platform);
  const profilePath = path.join(profileDir, `${alias}.yaml`);
  if (!fs.existsSync(profilePath)) {
    return { exists: false, alias, profileDir, profilePath, valid: false };
  }
  const raw = fs.readFileSync(profilePath, 'utf8');
  // Official tunnel-client profiles are either JSON (valid YAML 1.2) or YAML
  let parsed = safeReadJson(profilePath);
  if (parsed && typeof parsed === 'object') {
    const cmd = parsed?.mcp?.commands?.[0]?.command || '';
    return {
      exists: true,
      alias,
      profileDir,
      profilePath,
      valid: Boolean(parsed?.control_plane?.tunnel_id && parsed?.control_plane?.api_key),
      tunnelId: parsed?.control_plane?.tunnel_id || null,
      hasApiKeyRef: Boolean(parsed?.control_plane?.api_key),
      hasFullMcp: /windows-full-mcp\.mjs/i.test(cmd),
      initGateEnabled: parsed?.mcp?.stdio_send_initialized_notification === true,
      healthUrlFile: parsed?.health?.url_file || null,
      parsed,
    };
  }
  // Minimal fallback inspection for non-JSON YAML
  const tidMatch = /tunnel_id:\s*["']?(tunnel_[a-z0-9_-]+)/i.exec(raw);
  const hasKey = /api_key:\s*\S+/i.test(raw);
  const hasFullMcp = /windows-full-mcp\.mjs/i.test(raw);
  const initGateEnabled = /stdio_send_initialized_notification:\s*true/i.test(raw);
  return {
    exists: true,
    alias,
    profileDir,
    profilePath,
    valid: Boolean(tidMatch && hasKey),
    tunnelId: tidMatch ? tidMatch[1] : null,
    hasApiKeyRef: hasKey,
    hasFullMcp,
    initGateEnabled,
    healthUrlFile: null,
    parsed: null,
  };
}

function protectSecretFileWindows(filePath, runSpawnSync = spawnSync) {
  if (process.platform !== 'win32') {
    try { fs.chmodSync(filePath, 0o600); } catch { /* ignore */ }
    return;
  }
  try {
    const user = process.env.USERNAME || '';
    if (user) {
      runSpawnSync('icacls.exe', [filePath, '/inheritance:r', '/grant:r', `${user}:(R,W)`], {
        encoding: 'utf8', windowsHide: true, timeout: 5000,
      });
    }
  } catch { /* best-effort ACL tightening */ }
}

export function configureOrUpgradeOfficialProfile(options = {}) {
  const dataDir = options.dataDir;
  const alias = String(options.profile || DEFAULT_OPENAI_PROFILE).trim() || DEFAULT_OPENAI_PROFILE;
  if (!/^[a-z0-9][a-z0-9_-]{0,48}$/i.test(alias)) {
    throw new Error('invalid_profile_alias');
  }
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const runSpawnSync = options.spawnSync ?? spawnSync;
  const profileDir = options.profileDir ?? resolveProfileDir(env, platform);
  const stateDir = options.stateDir ?? resolveStateDir(env);
  const existing = inspectOfficialProfile({ profile: alias, profileDir, env, platform });

  const inputTunnelId = typeof options.tunnelId === 'string' ? options.tunnelId.trim() : '';
  const inputApiKey = typeof options.apiKey === 'string' ? options.apiKey.trim() : '';

  if (inputTunnelId && !/^tunnel_[a-zA-Z0-9_-]{6,128}$/.test(inputTunnelId)) {
    throw new Error('invalid_tunnel_id: Tunnel ID must start with tunnel_');
  }

  let effectiveTunnelId = inputTunnelId || existing.tunnelId || '';
  let effectiveApiKeyRef = existing.parsed?.control_plane?.api_key || '';

  if (inputApiKey) {
    if (inputApiKey.startsWith('file:') || inputApiKey.startsWith('env:')) {
      effectiveApiKeyRef = inputApiKey;
    } else {
      const secretsDir = path.join(dataDir, 'secrets');
      fs.mkdirSync(secretsDir, { recursive: true });
      const keyFile = path.join(secretsDir, `${alias}.key`);
      fs.writeFileSync(keyFile, inputApiKey + '\n', { encoding: 'utf8', mode: 0o600 });
      protectSecretFileWindows(keyFile, runSpawnSync);
      effectiveApiKeyRef = `file:${keyFile}`;
    }
  }

  if (!effectiveTunnelId || !effectiveApiKeyRef) {
    return {
      ok: false,
      needsInput: true,
      alias,
      profilePath: existing.profilePath,
      hasTunnelId: Boolean(effectiveTunnelId),
      hasApiKey: Boolean(effectiveApiKeyRef),
      detail: 'OpenAI Tunnel ID and API Key are required for initial setup.',
    };
  }

  const mcpScript = options.mcpScriptPath || defaultWindowsMcpScriptPath(dataDir);
  const nodeCmd = formatMcpArgPath(resolveNodeExeForMcp(platform, runSpawnSync), platform, runSpawnSync);
  const scriptCmd = formatMcpArgPath(mcpScript, platform, runSpawnSync);
  const desiredCommand = `${nodeCmd} ${scriptCmd}`;

  const needsWrite = !existing.exists
    || Boolean(inputTunnelId)
    || Boolean(inputApiKey)
    || !existing.hasFullMcp
    || !existing.initGateEnabled;

  if (!needsWrite) {
    return {
      ok: true,
      action: 'verified',
      alias,
      tunnelId: effectiveTunnelId,
      profilePath: existing.profilePath,
      healthUrlFile: existing.healthUrlFile,
      detail: `Official profile '${alias}' already uses 18-tool Windows MCP with 409 init gate enabled.`,
    };
  }

  fs.mkdirSync(profileDir, { recursive: true });
  fs.mkdirSync(path.join(stateDir, 'health'), { recursive: true });
  fs.mkdirSync(path.join(stateDir, 'logs'), { recursive: true });

  if (existing.exists) {
    const bakPath = `${existing.profilePath}.bak`;
    try { fs.copyFileSync(existing.profilePath, bakPath); } catch { /* ignore */ }
  }

  const baseObj = existing.parsed && typeof existing.parsed === 'object'
    ? JSON.parse(JSON.stringify(existing.parsed))
    : {};

  const nextProfile = {
    ...baseObj,
    admin_ui: { ...(baseObj.admin_ui || {}), open_browser: false },
    config_version: 1,
    control_plane: {
      ...(baseObj.control_plane || {}),
      api_key: effectiveApiKeyRef,
      base_url: baseObj.control_plane?.base_url || 'https://api.openai.com',
      tunnel_id: effectiveTunnelId,
    },
    health: {
      ...(baseObj.health || {}),
      listen_addr: baseObj.health?.listen_addr || '127.0.0.1:0',
      url_file: baseObj.health?.url_file || path.join(stateDir, 'health', `${alias}.url`),
    },
    log: {
      ...(baseObj.log || {}),
      file: baseObj.log?.file || path.join(stateDir, 'logs', `${alias}.log`),
      format: 'json',
      level: 'info',
    },
    mcp: {
      ...(baseObj.mcp || {}),
      commands: [
        {
          channel: 'main',
          command: desiredCommand,
        },
      ],
      stdio_send_initialized_notification: true,
    },
  };

  const tmpFile = `${existing.profilePath}.tmp.${process.pid}`;
  fs.writeFileSync(tmpFile, JSON.stringify(nextProfile, null, 2) + '\n', 'utf8');
  fs.renameSync(tmpFile, existing.profilePath);

  return {
    ok: true,
    action: existing.exists ? 'upgraded' : 'created',
    alias,
    tunnelId: effectiveTunnelId,
    profilePath: existing.profilePath,
    healthUrlFile: nextProfile.health.url_file,
    detail: existing.exists
      ? `Upgraded '${alias}' to 18-tool Windows MCP with 409 init gate (backup saved).`
      : `Created official profile '${alias}' with 18-tool Windows MCP and protected API key file.`,
  };
}

export function runOfficialDoctorJson(options = {}) {
  const exePath = options.tunnelClientPath;
  const alias = String(options.profile || DEFAULT_OPENAI_PROFILE).trim() || DEFAULT_OPENAI_PROFILE;
  const profileDir = options.profileDir ?? resolveProfileDir(options.env ?? process.env, options.platform ?? process.platform);
  const runSpawnSync = options.spawnSync ?? spawnSync;

  if (!exePath || !fs.existsSync(exePath)) {
    return { ok: false, checks: [], passed: 0, failed: 0, skipped: 0, detail: 'tunnel-client binary missing.' };
  }

  const r = runSpawnSync(exePath, ['doctor', '--profile-dir', profileDir, '--profile', alias, '--json'], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 25000,
  });

  const raw = (r.stdout || '').trim() || (r.stderr || '').trim();
  let parsed = null;
  try {
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start >= 0 && end > start) {
      parsed = JSON.parse(raw.slice(start, end + 1));
    }
  } catch { /* ignore */ }

  const rawChecks = Array.isArray(parsed?.checks) ? parsed.checks : [];
  const checks = rawChecks.map(c => ({
    id: String(c?.id || c?.name || 'unknown'),
    status: String(c?.status || 'UNKNOWN').toUpperCase(),
  }));
  const passed = checks.filter(c => c.status === 'PASS' || c.status === 'OK').length;
  const failedChecks = checks.filter(c => c.status === 'FAIL' || c.status === 'ERROR');
  const skipped = checks.filter(c => c.status === 'SKIP' || c.status === 'WARN').length;

  return {
    ok: failedChecks.length === 0 && checks.length > 0,
    exitCode: r.status,
    checks,
    passed,
    failed: failedChecks.length,
    failedIds: failedChecks.map(c => c.id),
    skipped,
    detail: checks.length
      ? `Official doctor: ${passed} PASS, ${failedChecks.length} FAIL, ${skipped} SKIP.`
      : `Official doctor returned no structured output (exit ${r.status}).`,
  };
}

export async function probeTunnelLoopbackHealth(healthUrlFile, fetchImpl = globalThis.fetch) {
  if (!healthUrlFile || !fs.existsSync(healthUrlFile) || typeof fetchImpl !== 'function') {
    return { reachable: false, ready: false, mcpState: 'not_observed' };
  }
  let baseUrl = '';
  try {
    baseUrl = fs.readFileSync(healthUrlFile, 'utf8').trim().replace(/\/+$/, '');
  } catch {
    return { reachable: false, ready: false, mcpState: 'not_observed' };
  }
  if (!/^http:\/\/127\.0\.0\.1:\d+$/i.test(baseUrl)) {
    return { reachable: false, ready: false, mcpState: 'not_observed' };
  }
  try {
    const readyRes = await fetchImpl(`${baseUrl}/readyz`, { signal: AbortSignal.timeout(3000) });
    let mcpState = 'not_observed';
    try {
      const mcpRes = await fetchImpl(`${baseUrl}/health/mcp`, { signal: AbortSignal.timeout(3000) });
      const mcpJson = await mcpRes.json().catch(() => null);
      if (mcpJson && typeof mcpJson.status === 'string') mcpState = mcpJson.status;
      else if (mcpJson && typeof mcpJson.state === 'string') mcpState = mcpJson.state;
      else if (mcpRes.ok) mcpState = 'ready';
    } catch { /* optional endpoint */ }
    return {
      reachable: true,
      ready: readyRes.ok,
      mcpState,
      healthUrl: baseUrl,
    };
  } catch {
    return { reachable: false, ready: false, mcpState: 'unreachable' };
  }
}

export function verifyMcp18ToolsHandshake(options = {}) {
  const dataDir = options.dataDir;
  const mcpScript = options.mcpScriptPath || defaultWindowsMcpScriptPath(dataDir);
  const runSpawnSync = options.spawnSync ?? spawnSync;
  if (!fs.existsSync(mcpScript)) {
    return { ok: false, tools: 0, detail: 'windows-full-mcp.mjs not found.' };
  }
  const input = [
    JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'one-click-doctor', version: '4.1.0' } } }),
    JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }),
    JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
  ].join('\n') + '\n';

  const r = runSpawnSync(process.execPath, [mcpScript], {
    input,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 12000,
  });
  const lines = String(r.stdout || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  let toolCount = 0;
  for (const line of lines) {
    try {
      const msg = JSON.parse(line);
      if (msg.id === 2 && Array.isArray(msg.result?.tools)) {
        toolCount = msg.result.tools.length;
      }
    } catch { /* ignore */ }
  }
  return {
    ok: toolCount >= 18,
    tools: toolCount,
    detail: toolCount >= 18
      ? `18-tool Windows + OpenSSH MCP handshake verified (${toolCount} tools).`
      : `MCP handshake returned ${toolCount} tool(s).`,
  };
}

export function ensureWindowsPersistenceTask(options = {}) {
  const platform = options.platform ?? process.platform;
  const runSpawnSync = options.spawnSync ?? spawnSync;
  const dataDir = options.dataDir;
  const port = options.port || 39140;
  const profile = options.profile || DEFAULT_OPENAI_PROFILE;
  const mode = options.mode || 'openai';

  if (platform !== 'win32') {
    return { ok: true, mechanism: 'non-windows', state: 'skipped', detail: 'OS persistence skipped on non-Windows host.' };
  }

  const installerScript = path.join(dataDir, 'app', 'bridge', 'Install-WindowsBridge.ps1');
  const repoInstaller = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'Install-WindowsBridge.ps1');
  const scriptToUse = fs.existsSync(repoInstaller) ? repoInstaller : installerScript;

  const checkCmd = "$t = Get-ScheduledTask -TaskName 'AgentContinue Bridge Daemon' -ErrorAction SilentlyContinue; if ($t) { $a = ($t.Actions | ForEach-Object { $_.Arguments }) -join ' '; Write-Output ($t.State.ToString() + '|' + $a) } else { Write-Output 'Missing|' }";
  const cur = runSpawnSync('powershell.exe', ['-NoProfile', '-Command', checkCmd], {
    encoding: 'utf8', windowsHide: true, timeout: 8000,
  });
  const [curState = 'Unknown', curArgs = ''] = (cur.stdout || '').trim().split('|');
  const hasExpectedMode = curArgs.includes(`--mode ${mode}`) && curArgs.includes(`--port ${port}`);

  if ((curState === 'Running' || curState === 'Ready') && hasExpectedMode && !options.forceReinstallPersistence) {
    return {
      ok: true,
      action: 'verified',
      mechanism: 'windows-task-scheduler',
      state: curState,
      detail: `Windows Scheduled Task 'AgentContinue Bridge Daemon' active (${curState}, mode: ${mode}).`,
    };
  }

  if (!fs.existsSync(scriptToUse)) {
    return {
      ok: false,
      action: 'missing-installer',
      mechanism: 'none',
      state: curState,
      detail: 'Install-WindowsBridge.ps1 not found to register Windows Scheduled Task.',
    };
  }

  const reg = runSpawnSync('powershell.exe', [
    '-NoProfile', '-ExecutionPolicy', 'Bypass',
    '-File', scriptToUse,
    '-Mode', mode,
    '-Port', String(port),
    '-OpenAIProfile', profile,
    '-InstallDir', dataDir,
    '-NoStart',
  ], { encoding: 'utf8', windowsHide: true, timeout: 30000 });

  if (reg.status !== 0) {
    return {
      ok: false,
      action: 'failed',
      mechanism: 'none',
      state: curState,
      detail: `Scheduled Task update failed: ${(reg.stderr || reg.stdout || '').trim().slice(0, 180)}`,
    };
  }

  return {
    ok: true,
    action: 'registered',
    mechanism: 'windows-task-scheduler',
    state: 'Registered',
    detail: `Registered OS-level persistent Scheduled Task (AtLogon + RestartOnFailure, mode: ${mode}).`,
  };
}

/**
 * Literal One-Click Pipeline:
 * 1. Environment check (Node, PowerShell, OpenSSH, Task Scheduler)
 * 2. Official openai/tunnel-client v0.0.22 auto-install/upgrade + SHA-256 verification
 * 3. Profile auto-configure / 18-tool Windows MCP + 409 init gate upgrade
 * 4. OS-level persistent daemon registration (Windows Task Scheduler + System Tray)
 * 5. Integrated Official `tunnel-client doctor --json` + 18-tool MCP handshake
 * 6. Auto-heal & reconnect if tunnel is offline or doctor detects recoverable issue
 */
export async function runOneClickSetupAndHeal(options = {}) {
  const dataDir = options.dataDir;
  const profile = String(options.profile || DEFAULT_OPENAI_PROFILE).trim() || DEFAULT_OPENAI_PROFILE;
  const mode = options.mode || 'openai';
  const port = options.port || 39140;
  const steps = [];
  const startedAt = Date.now();

  // Step 1: Environment check
  const envInfo = detectEnvironment(options);
  steps.push({
    id: 'env',
    title: 'Environment Check',
    titleZh: '本机环境检查',
    status: envInfo.nodeOk && envInfo.powershellOk ? 'pass' : 'fail',
    detail: `Node v${envInfo.nodeVersion} · PowerShell ${envInfo.powershellOk ? 'OK' : 'Missing'} · OpenSSH ${envInfo.sshAvailable ? 'Ready' : 'Optional'}`,
  });

  // Step 2: Official tunnel-client v0.0.22 auto-install / upgrade
  let binaryRes;
  try {
    binaryRes = await ensureManagedTunnelClient({ ...options, dataDir });
  } catch (err) {
    binaryRes = { ok: false, path: null, version: null, detail: String(err?.message || err) };
  }
  steps.push({
    id: 'binary',
    title: 'Official OpenAI tunnel-client',
    titleZh: 'OpenAI 官方客户端自动安装/校验',
    status: binaryRes.ok ? (binaryRes.action === 'installed' || binaryRes.action === 'upgraded' ? 'fixed' : 'pass') : 'fail',
    detail: binaryRes.detail,
    version: binaryRes.version,
  });

  // Step 3: Profile & 18-tool Windows MCP auto-config
  let profileRes;
  try {
    profileRes = configureOrUpgradeOfficialProfile({
      ...options,
      dataDir,
      profile,
      tunnelId: options.tunnelId,
      apiKey: options.apiKey,
    });
  } catch (err) {
    profileRes = { ok: false, needsInput: false, detail: String(err?.message || err) };
  }

  if (profileRes.needsInput) {
    steps.push({
      id: 'profile',
      title: 'OpenAI Tunnel Profile & 18-Tool MCP',
      titleZh: 'OpenAI 隧道配置与 18 工具 MCP',
      status: 'action_needed',
      detail: 'Enter your OpenAI Tunnel ID and API Key below to finish 1-click setup.',
    });
    return {
      ok: false,
      needsInput: true,
      durationMs: Date.now() - startedAt,
      profile,
      mode,
      steps,
      doctor: null,
      mcpTools: 0,
      summary: 'Environment & official tunnel-client ready. Fill in OpenAI Tunnel ID & API Key to complete 1-click setup.',
    };
  }

  steps.push({
    id: 'profile',
    title: 'OpenAI Tunnel Profile & 18-Tool MCP',
    titleZh: 'OpenAI 隧道配置与 18 工具 MCP',
    status: profileRes.ok ? (profileRes.action === 'verified' ? 'pass' : 'fixed') : 'fail',
    detail: profileRes.detail,
    tunnelId: profileRes.tunnelId || null,
  });

  // Step 4: OS-level persistent service (Scheduled Task)
  const persistRes = options.skipPersistence
    ? { ok: true, action: 'skipped', mechanism: 'test', state: 'Skipped', detail: 'Persistence check skipped.' }
    : ensureWindowsPersistenceTask({ ...options, dataDir, port, profile, mode });
  steps.push({
    id: 'persistence',
    title: 'OS-Level Reboot Persistence Service',
    titleZh: '系统级开机常驻与自愈守护',
    status: persistRes.ok ? (persistRes.action === 'registered' ? 'fixed' : 'pass') : 'warn',
    detail: persistRes.detail,
    state: persistRes.state,
  });

  // Step 5: 18-Tool MCP Handshake + Official `tunnel-client doctor --json`
  const mcpCheck = verifyMcp18ToolsHandshake({ ...options, dataDir });
  steps.push({
    id: 'mcp',
    title: '18-Tool Windows + OpenSSH MCP Self-Test',
    titleZh: '18 工具 Windows + SSH MCP 握手校验',
    status: mcpCheck.ok ? 'pass' : 'fail',
    detail: mcpCheck.detail,
    tools: mcpCheck.tools,
  });

  let health = await probeTunnelLoopbackHealth(profileRes.healthUrlFile, options.fetch ?? globalThis.fetch);
  let healed = false;
  if ((!health.ready || profileRes.action === 'created' || profileRes.action === 'upgraded' || binaryRes.action === 'upgraded') && typeof options.onHealTunnel === 'function') {
    try {
      await options.onHealTunnel({
        mode,
        profile,
        tunnelClientPath: binaryRes.path,
        profileDir: profileRes.profilePath ? path.dirname(profileRes.profilePath) : resolveProfileDir(),
        healthUrlFile: profileRes.healthUrlFile,
      });
      healed = true;
      health = await probeTunnelLoopbackHealth(profileRes.healthUrlFile, options.fetch ?? globalThis.fetch);
    } catch { /* doctor will report */ }
  }

  const doctorRes = runOfficialDoctorJson({
    ...options,
    tunnelClientPath: binaryRes.path,
    profile,
  });

  steps.push({
    id: 'doctor',
    title: 'Integrated Official Doctor & Live Tunnel',
    titleZh: '集成官方 Doctor 与实时隧道健康',
    status: doctorRes.ok ? (healed ? 'fixed' : 'pass') : (health.ready ? 'warn' : 'fail'),
    detail: `${doctorRes.detail}${health.ready ? ' · Loopback /readyz OK' : ''}`,
    passed: doctorRes.passed,
    failed: doctorRes.failed,
    skipped: doctorRes.skipped,
  });

  const allGreen = Boolean(
    envInfo.nodeOk &&
    binaryRes.ok &&
    profileRes.ok &&
    mcpCheck.ok &&
    (doctorRes.ok || health.ready)
  );

  return {
    ok: allGreen,
    needsInput: false,
    healed,
    durationMs: Date.now() - startedAt,
    profile,
    mode,
    tunnelId: profileRes.tunnelId || null,
    tunnelClientVersion: binaryRes.version || null,
    mcpTools: mcpCheck.tools,
    tunnelReady: health.ready,
    mcpHealth: health.mcpState,
    persistenceState: persistRes.state,
    doctor: doctorRes,
    steps,
    summary: allGreen
      ? `All green in ${Math.max(1, Math.round((Date.now() - startedAt) / 1000))}s: OpenAI Official Tunnel + ${mcpCheck.tools}-tool Windows MCP + Official Doctor (${doctorRes.passed} PASS) + OS Reboot Persistence ready.`
      : 'One-click pipeline finished with items needing attention — see step details below.',
    summaryZh: allGreen
      ? `全部就绪（耗时 ${Math.max(1, Math.round((Date.now() - startedAt) / 1000))} 秒）：OpenAI 官方隧道 + ${mcpCheck.tools} 工具 Windows MCP + 官方 Doctor（${doctorRes.passed} 项通过）+ 系统级开机常驻已全面打通。`
      : '一键自检已完成，存在需要关注的项目，请查看下方分步结果。',
  };
}
