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

export function resolveShortPathIfSpaced(filePath, platform = process.platform, runSpawnSync = spawnSync) {
  if (platform !== 'win32' || !/\s/.test(filePath)) return toPosixCmdPath(filePath);
  const pathOps = path.win32;
  const dir = pathOps.dirname(filePath);
  const base = pathOps.basename(filePath);
  // Shorten only the directory prefix when the filename itself has no whitespace,
  // preserving literal "windows-full-mcp.mjs" for profile inspection & policy resolution.
  const target = !/\s/.test(base) ? dir : filePath;
  try {
    const r = runSpawnSync('cmd.exe', ['/d', '/c', `for %I in ("${target}") do @echo %~sI`], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 4000,
    });
    const shortTarget = (r.stdout || '').trim().split(/\r?\n/)[0]?.trim();
    const candidate = !/\s/.test(base) && shortTarget ? pathOps.join(shortTarget, base) : shortTarget;
    if (candidate && !/\s/.test(candidate) && (runSpawnSync !== spawnSync || fs.existsSync(candidate))) {
      return toPosixCmdPath(candidate);
    }
  } catch { /* ignore */ }
  return toPosixCmdPath(filePath);
}

function formatMcpArgPath(filePath, platform = process.platform, runSpawnSync = spawnSync) {
  const resolved = resolveShortPathIfSpaced(filePath, platform, runSpawnSync);
  return /\s/.test(resolved) ? `"${resolved}"` : resolved;
}

export function classifyOpenAIKey(key) {
  const trimmed = typeof key === 'string' ? key.trim() : '';
  if (trimmed.startsWith('sk-admin-')) return 'admin';
  if (trimmed.startsWith('sk-proj-')) return 'project';
  return 'other';
}

function readSecretFromRefOrLiteral(keyOrRef) {
  const trimmed = typeof keyOrRef === 'string' ? keyOrRef.trim() : '';
  if (!trimmed) return '';
  if (trimmed.startsWith('file:')) {
    const target = trimmed.slice(5);
    try { return fs.readFileSync(target, 'utf8').trim(); } catch { return ''; }
  }
  if (trimmed.startsWith('env:')) {
    const varName = trimmed.slice(4).trim();
    return typeof process.env[varName] === 'string' ? process.env[varName].trim() : '';
  }
  return trimmed;
}

function extractFirstOrgIdFromObject(node) {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = extractFirstOrgIdFromObject(item);
      if (found) return found;
    }
    return null;
  }
  for (const key of ['organization_id', 'org_id']) {
    const val = node[key];
    if (typeof val === 'string' && /^org[-_][a-zA-Z0-9]+$/.test(val.trim())) {
      return val.trim();
    }
  }
  if (typeof node.organization?.id === 'string' && /^org[-_][a-zA-Z0-9]+$/.test(node.organization.id.trim())) {
    return node.organization.id.trim();
  }
  for (const val of Object.values(node)) {
    if (val && typeof val === 'object') {
      const found = extractFirstOrgIdFromObject(val);
      if (found) return found;
    }
  }
  return null;
}

export async function discoverOrganizationId({
  apiKey,
  baseUrl = 'https://api.openai.com',
  fetch: fetchImpl = globalThis.fetch,
} = {}) {
  const secret = readSecretFromRefOrLiteral(apiKey);
  if (!secret || typeof fetchImpl !== 'function') return null;
  const cleanBase = String(baseUrl || 'https://api.openai.com').replace(/\/+$/, '');
  const headers = { Authorization: `Bearer ${secret}` };

  try {
    const meRes = await fetchImpl(`${cleanBase}/v1/me`, { headers, signal: AbortSignal.timeout(10000) });
    if (meRes.ok) {
      const me = await meRes.json().catch(() => null);
      const orgs = Array.isArray(me?.orgs?.data) ? me.orgs.data : [];
      const ownerOrg = orgs.find(o => String(o?.role || '').toLowerCase() === 'owner' && typeof o?.id === 'string' && o.id.trim());
      const firstOrg = orgs.find(o => typeof o?.id === 'string' && o.id.trim());
      if (ownerOrg) return ownerOrg.id.trim();
      if (firstOrg) return firstOrg.id.trim();
    }
  } catch { /* fallback below */ }

  try {
    const projRes = await fetchImpl(`${cleanBase}/v1/organization/projects?limit=1`, { headers, signal: AbortSignal.timeout(10000) });
    const headerOrg = typeof projRes.headers?.get === 'function' ? projRes.headers.get('openai-organization') : '';
    if (projRes.ok) {
      const data = await projRes.json().catch(() => null);
      const fromBody = extractFirstOrgIdFromObject(data);
      if (fromBody) return fromBody;
    }
    if (typeof headerOrg === 'string' && /^org[-_][a-zA-Z0-9]+$/.test(headerOrg.trim())) {
      return headerOrg.trim();
    }
  } catch { /* ignore */ }

  return null;
}

function parseJsonFromMixedOutput(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(raw.slice(start, end + 1));
  } catch {
    return null;
  }
}

function isTunnelNotFoundOutput(result) {
  const combined = `${result?.stdout || ''}\n${result?.stderr || ''}`;
  const parsed = parseJsonFromMixedOutput(combined);
  if (parsed?.error?.status_code === 404 || parsed?.error?.code === 'not_found' || parsed?.error?.code === 'tunnel_not_found') {
    return true;
  }
  return result?.status !== 0 && /\b404\b|not_found|tunnel_not_found|not found/i.test(combined);
}

export async function ensureTunnelForKey(options = {}) {
  const dataDir = options.dataDir;
  const tunnelClientPath = options.tunnelClientPath;
  const runSpawnSync = options.spawnSync ?? spawnSync;
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const env = options.env ?? process.env;
  const baseUrl = options.baseUrl || 'https://api.openai.com';
  const existingTunnelId = typeof options.existingTunnelId === 'string' ? options.existingTunnelId.trim() : '';
  const apiKey = typeof options.apiKey === 'string' ? options.apiKey.trim() : '';
  const literalKey = readSecretFromRefOrLiteral(apiKey || options.existingApiKeyRef || '');
  const keyClass = classifyOpenAIKey(literalKey);

  // 1. Reuse existing tunnel ID when present (verify via `admin tunnels get`; treat explicit 404 as missing)
  if (existingTunnelId) {
    let verified = false;
    let is404 = false;
    if (tunnelClientPath && fs.existsSync(tunnelClientPath) && literalKey) {
      const childEnv = { ...process.env, CONTROL_PLANE_API_KEY: literalKey, OPENAI_API_KEY: literalKey };
      const getRes = runSpawnSync(tunnelClientPath, ['admin', 'tunnels', 'get', existingTunnelId, '--json'], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 15000,
        env: childEnv,
      });
      if (getRes?.status === 0) {
        const parsed = parseJsonFromMixedOutput(getRes.stdout);
        if (!parsed?.error && (parsed?.id === existingTunnelId || !parsed?.id)) {
          verified = true;
        }
      } else if (isTunnelNotFoundOutput(getRes)) {
        is404 = true;
      }
    }
    if (!is404) {
      return {
        ok: true,
        action: verified ? 'verified' : 'reused',
        tunnelId: existingTunnelId,
        verified,
        detail: verified
          ? `Verified existing OpenAI Tunnel (${existingTunnelId}).`
          : `Using configured OpenAI Tunnel (${existingTunnelId}).`,
      };
    }
  }

  if (!literalKey) {
    return {
      ok: false,
      needsApiKey: true,
      needsTunnelId: false,
      detail: 'OpenAI API Key is required.',
    };
  }

  // 2. Non-admin runtime/project keys cannot create tunnels automatically
  if (keyClass !== 'admin') {
    return {
      ok: false,
      needsTunnelId: true,
      detail: 'Project API key cannot auto-create a tunnel; enter an existing Tunnel ID (or use an Admin Key sk-admin-...).',
    };
  }

  // 3. Admin key auto-creates an OpenAI tunnel and waits until visible
  if (!tunnelClientPath || !fs.existsSync(tunnelClientPath)) {
    return {
      ok: false,
      error: 'tunnel_client_missing',
      detail: 'Official tunnel-client binary is required before auto-creating a tunnel.',
    };
  }

  const orgId = (typeof options.organizationId === 'string' && options.organizationId.trim())
    || await discoverOrganizationId({ apiKey: literalKey, baseUrl, fetch: fetchImpl });
  if (!orgId) {
    return {
      ok: false,
      needsOrgId: true,
      needsTunnelId: true,
      detail: 'Could not discover OpenAI Organization ID from this Admin Key; provide a Tunnel ID or check admin permissions.',
    };
  }

  if (!dataDir) throw new Error('dataDir_required_for_admin_key_file');
  const secretsDir = path.join(dataDir, 'secrets');
  fs.mkdirSync(secretsDir, { recursive: true });
  const adminKeyFile = path.join(secretsDir, 'openai-admin-key.txt');
  fs.writeFileSync(adminKeyFile, literalKey + '\n', { encoding: 'utf8', mode: 0o600 });
  protectSecretFileWindows(adminKeyFile, runSpawnSync);

  const hostLabel = String(env.COMPUTERNAME || os.hostname() || 'Windows')
    .replace(/[^a-zA-Z0-9._-]/g, '-')
    .slice(0, 32) || 'Windows';

  const createArgs = [
    'admin', 'tunnels', 'create',
    '--name', `Agent Continue - ${hostLabel}`,
    '--description', 'Agent Continue Windows bridge',
    '--organization-id', orgId,
    '--json',
    '--admin-key', `file:${adminKeyFile}`,
  ];
  const createRes = runSpawnSync(tunnelClientPath, createArgs, {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 25000,
  });
  const createOut = `${createRes?.stdout || ''}\n${createRes?.stderr || ''}`;
  const createdJson = parseJsonFromMixedOutput(createRes?.stdout) || parseJsonFromMixedOutput(createOut);
  const newTunnelId = createdJson?.id
    || createdJson?.tunnel?.id
    || (/\b(tunnel_[a-zA-Z0-9_-]{6,128})\b/.exec(createOut)?.[1] ?? '');

  if (createRes?.status !== 0 || !/^tunnel_[a-zA-Z0-9_-]{6,128}$/.test(newTunnelId)) {
    const safeErr = createdJson?.error?.message || createdJson?.error?.code || `exit ${createRes?.status}`;
    return {
      ok: false,
      error: 'tunnel_create_failed',
      detail: `Failed to auto-create OpenAI Tunnel (${String(safeErr).slice(0, 180)}).`,
    };
  }

  const pollTimeoutMs = Number.isFinite(options.createPollTimeoutMs) ? options.createPollTimeoutMs : 45000;
  const pollIntervalMs = Number.isFinite(options.createPollIntervalMs) ? options.createPollIntervalMs : 3000;
  const deadline = Date.now() + Math.max(0, pollTimeoutMs);
  let readyVisible = false;
  let attempts = 0;

  while (attempts === 0 || Date.now() < deadline) {
    attempts += 1;
    const getRes = runSpawnSync(tunnelClientPath, [
      'admin', 'tunnels', 'get', newTunnelId, '--json',
    ], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15000,
      env: { ...process.env, CONTROL_PLANE_API_KEY: literalKey, OPENAI_API_KEY: literalKey },
    });
    const parsedGet = parseJsonFromMixedOutput(getRes?.stdout);
    if (getRes?.status === 0 && parsedGet && !parsedGet.error && (parsedGet.id === newTunnelId || !parsedGet.id)) {
      readyVisible = true;
      break;
    }
    if (Date.now() + pollIntervalMs > deadline) break;
    if (pollIntervalMs > 0) await new Promise(r => setTimeout(r, pollIntervalMs));
  }

  return {
    ok: true,
    action: 'created',
    tunnelId: newTunnelId,
    organizationId: orgId,
    verified: readyVisible,
    detail: readyVisible
      ? `Created & verified OpenAI Tunnel ${newTunnelId} (org: ${orgId}).`
      : `Created OpenAI Tunnel ${newTunnelId} (org: ${orgId}); propagation pending.`,
  };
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

export function protectSecretFileWindows(filePath, runSpawnSync = spawnSync) {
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
  const nodeCmd = formatMcpArgPath(process.execPath, platform, runSpawnSync);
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
      detail: `Official profile '${alias}' already uses full Windows + SSH + Computer Use MCP with 409 init gate enabled.`,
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
      ? `Upgraded '${alias}' to full Windows + SSH + Computer Use MCP with 409 init gate (backup saved).`
      : `Created official profile '${alias}' with full Windows + SSH + Computer Use MCP and protected API key file.`,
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
    env: {
      ...process.env,
      ...(dataDir ? { AC_BRIDGE_POLICY_FILE: path.join(dataDir, 'bridge-policy.json') } : {}),
    },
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
    detail: toolCount >= 26
      ? `26-tool Windows + OpenSSH + Computer Use MCP handshake verified (${toolCount} tools).`
      : (toolCount >= 18
        ? `Windows + OpenSSH MCP handshake verified (${toolCount} tools active).`
        : `MCP handshake returned ${toolCount} tool(s).`),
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

  // Step 3: Resolve or auto-create OpenAI Tunnel ID from API Key
  const profileDir = options.profileDir ?? resolveProfileDir(options.env ?? process.env, options.platform ?? process.platform);
  const existingProfile = inspectOfficialProfile({ profile, profileDir, env: options.env, platform: options.platform });
  const inputTunnelId = typeof options.tunnelId === 'string' ? options.tunnelId.trim() : '';
  const inputApiKey = typeof options.apiKey === 'string' ? options.apiKey.trim() : '';
  const effectiveKeyRef = inputApiKey || (existingProfile.parsed?.control_plane?.api_key || '');
  const resolvedKeyLiteral = readSecretFromRefOrLiteral(effectiveKeyRef);
  const isAdminKey = classifyOpenAIKey(resolvedKeyLiteral) === 'admin';

  if (inputTunnelId && !/^tunnel_[a-zA-Z0-9_-]{6,128}$/.test(inputTunnelId)) {
    steps.push({
      id: 'tunnel',
      title: 'OpenAI Tunnel Auto-Create / Verify',
      titleZh: 'OpenAI 隧道自动创建/校验',
      status: 'fail',
      detail: 'Invalid Tunnel ID format (must start with tunnel_).',
    });
    return {
      ok: false,
      needsInput: true,
      needs: ['tunnelId'],
      durationMs: Date.now() - startedAt,
      profile,
      mode,
      steps,
      doctor: null,
      mcpTools: 0,
      summary: 'Invalid Tunnel ID format. Enter a valid tunnel_... ID.',
      summaryZh: 'Tunnel ID 格式无效（需以 tunnel_ 开头），请重新输入。',
    };
  }

  let tunnelRes = { ok: false, needsApiKey: true };
  if (!resolvedKeyLiteral) {
    steps.push({
      id: 'tunnel',
      title: 'OpenAI Tunnel Auto-Create / Verify',
      titleZh: 'OpenAI 隧道自动创建/校验',
      status: 'action_needed',
      detail: 'Enter your OpenAI API Key to auto-configure everything.',
    });
    return {
      ok: false,
      needsInput: true,
      needs: ['apiKey'],
      durationMs: Date.now() - startedAt,
      profile,
      mode,
      tunnelId: inputTunnelId || existingProfile.tunnelId || null,
      steps,
      doctor: null,
      mcpTools: 0,
      summary: 'Environment & official tunnel-client ready. Enter your OpenAI API Key to continue.',
      summaryZh: '本机环境与官方客户端已就绪，请填入你的 OpenAI API Key 完成一键接通。',
    };
  }

  tunnelRes = await ensureTunnelForKey({
    ...options,
    dataDir,
    profileDir,
    tunnelClientPath: binaryRes.path,
    existingTunnelId: inputTunnelId || existingProfile.tunnelId || '',
    apiKey: inputApiKey,
    existingApiKeyRef: effectiveKeyRef,
  });

  if (!tunnelRes.ok) {
    const needs = [];
    if (tunnelRes.needsApiKey) needs.push('apiKey');
    if (tunnelRes.needsTunnelId) needs.push('tunnelId');
    steps.push({
      id: 'tunnel',
      title: 'OpenAI Tunnel Auto-Create / Verify',
      titleZh: 'OpenAI 隧道自动创建/校验',
      status: needs.length ? 'action_needed' : 'fail',
      detail: tunnelRes.detail,
    });
    return {
      ok: false,
      needsInput: needs.length > 0,
      needs,
      durationMs: Date.now() - startedAt,
      profile,
      mode,
      tunnelId: existingProfile.tunnelId || null,
      steps,
      doctor: null,
      mcpTools: 0,
      summary: tunnelRes.detail,
      summaryZh: tunnelRes.needsTunnelId
        ? '当前使用的是普通 Project Key，无法自动新建隧道；请补充填入已有 Tunnel ID，或改用 Admin Key（sk-admin-...）全自动创建。'
        : tunnelRes.detail,
    };
  }

  steps.push({
    id: 'tunnel',
    title: 'OpenAI Tunnel Auto-Create / Verify',
    titleZh: 'OpenAI 隧道自动创建/校验',
    status: tunnelRes.action === 'created' ? 'fixed' : 'pass',
    detail: tunnelRes.detail,
    tunnelId: tunnelRes.tunnelId,
  });

  // Step 4: Profile & 26-tool Windows + SSH + Computer Use MCP auto-config
  let profileRes;
  try {
    profileRes = configureOrUpgradeOfficialProfile({
      ...options,
      dataDir,
      profileDir,
      profile,
      tunnelId: tunnelRes.tunnelId,
      apiKey: inputApiKey,
    });
  } catch (err) {
    profileRes = { ok: false, needsInput: false, detail: String(err?.message || err) };
  }

  if (profileRes.needsInput) {
    steps.push({
      id: 'profile',
      title: 'OpenAI Tunnel Profile & Windows MCP',
      titleZh: 'OpenAI 隧道配置与本机全权 MCP',
      status: 'action_needed',
      detail: profileRes.detail || 'OpenAI Tunnel ID and API Key are required.',
    });
    return {
      ok: false,
      needsInput: true,
      needs: !profileRes.hasApiKey && !profileRes.hasTunnelId ? ['apiKey', 'tunnelId'] : (!profileRes.hasApiKey ? ['apiKey'] : ['tunnelId']),
      durationMs: Date.now() - startedAt,
      profile,
      mode,
      steps,
      doctor: null,
      mcpTools: 0,
      summary: profileRes.detail,
      summaryZh: '请补充缺失的配置信息以完成一键配置。',
    };
  }

  steps.push({
    id: 'profile',
    title: 'OpenAI Tunnel Profile & Windows MCP',
    titleZh: 'OpenAI 隧道配置与本机全权 MCP',
    status: profileRes.ok ? (profileRes.action === 'verified' ? 'pass' : 'fixed') : 'fail',
    detail: profileRes.detail,
    tunnelId: profileRes.tunnelId || null,
  });

  // Step 5: OS-level persistent service (Scheduled Task)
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

  // Step 6: 26-Tool Windows + OpenSSH + Computer Use MCP Handshake + Official `tunnel-client doctor --json`
  const mcpCheck = verifyMcp18ToolsHandshake({ ...options, dataDir });
  steps.push({
    id: 'mcp',
    title: 'Windows + SSH + Computer Use MCP Self-Test',
    titleZh: 'Windows + SSH + Computer Use MCP 握手校验',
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
    profileDir,
    tunnelClientPath: binaryRes.path,
    profile,
  });

  const isAuthFailureWithAdminKey = isAdminKey
    && !doctorRes.ok
    && ((doctorRes.failedIds || []).some(id => /auth|key|control|permission|tunnel/i.test(id))
      || /401|403|unauthorized|permission|admin/i.test(doctorRes.detail || ''));

  if (isAuthFailureWithAdminKey) {
    const actionMsg = `Admin key created tunnel ${profileRes.tunnelId}; add a runtime Project Key (sk-proj-...) with Tunnels Read+Use.`;
    steps.push({
      id: 'doctor',
      title: 'Integrated Official Doctor & Live Tunnel',
      titleZh: '集成官方 Doctor 与实时隧道健康',
      status: 'action_needed',
      detail: actionMsg,
      passed: doctorRes.passed,
      failed: doctorRes.failed,
      skipped: doctorRes.skipped,
    });
    return {
      ok: false,
      needsInput: true,
      needs: ['apiKey'],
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
      summary: actionMsg,
      summaryZh: `已用 Admin Key 自动创建隧道（${profileRes.tunnelId}）；请再填入一个具备 Tunnels Read+Use 权限的 Project Key（sk-proj-...）完成运行时授权。`,
    };
  }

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
    needs: [],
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
