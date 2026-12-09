import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createWindowsFullMcpRuntime } from '../native/desktop-commander/windows-full-mcp.mjs';
import { COMPUTER_USE_TOOLS, annotateToolDefinition, createSecurityGuard, sanitizeAuditString } from './mcp-security.mjs';
import {
  DAEMON_LOG_FILENAME,
  INSTALL_LOG_FILENAME,
  TRAY_LOG_FILENAME,
  appendSanitizedDaemonLog,
  createBridgeEventLog,
  getLogFileMeta,
  readSanitizedLogTail,
} from './bridge-events.mjs';
import { createOAuth21Server } from './oauth-server.mjs';
import { createExtensionPairing, writePairCodeFile } from './extension-pairing.mjs';
import { DEFAULT_OPENAI_PROFILE, discoverOfficialProfiles, inspectOfficialProfile, runOneClickSetupAndHeal } from './one-click-engine.mjs';

const BRIDGE_VERSION = '5.2.0';

const MAX_BODY_BYTES = 8 * 1024 * 1024;
const PROXY_HEADERS = ['x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'cf-connecting-ip', 'cf-ray', 'forwarded', 'x-real-ip', 'true-client-ip', 'x-tailscale-user', 'tailscale-user-login', 'x-agent-continue-relay'];

function isLoopbackAddress(addr) {
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function isLoopbackHostHeader(host) {
  if (typeof host !== 'string') return false;
  return /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/i.test(host.trim());
}

function isStrictlyLocalRequest(req) {
  if (!isLoopbackAddress(req.socket?.remoteAddress || '')) return false;
  if (!isLoopbackHostHeader(req.headers.host || '')) return false;
  for (const h of PROXY_HEADERS) {
    if (req.headers[h] !== undefined) return false;
  }
  return true;
}

function readBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', chunk => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('payload_too_large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sendJson(res, status, data, extraHeaders = {}) {
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  res.end(payload);
}

function sendCorsHeaders(req) {
  const origin = req.headers.origin;
  const headers = {
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version',
    'Access-Control-Expose-Headers': 'Mcp-Session-Id, WWW-Authenticate',
  };
  if (typeof origin === 'string' && origin) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Vary'] = 'Origin';
  }
  return headers;
}

function isAllowedLocalUiOrigin(originHeader, boundPort) {
  if (originHeader === undefined || originHeader === null || originHeader === '') return true;
  if (typeof originHeader !== 'string') return false;
  const trimmed = originHeader.trim();
  if (!trimmed) return true;
  return trimmed === `http://127.0.0.1:${boundPort}`
    || trimmed === `http://localhost:${boundPort}`
    || trimmed === `http://[::1]:${boundPort}`;
}

function buildDotMaintenancePrompt(mcpUrl, locale = 'en') {
  if (locale === 'zh_CN' || locale === 'zh') {
    return [
      '请立即检查并维持这台 Windows 电脑上的 Agent Continue Windows Bridge 26 工具连接（PowerShell + OpenSSH + Computer Use）：',
      '1. 先调用 `windows_status` 确认主机名、当前登录 Windows 用户名及 PowerShell 可用状态。',
      '2. 调用 `windows_powershell` 执行 `$PSVersionTable.PSVersion; Get-Location` 与 `Get-Command ssh`，验证 PowerShell 全权限执行与 OpenSSH 跳板能力（后续可使用 `ssh_exec` / `research_ssh` 连接远程 Linux 服务器）。',
      '3. 若桌面 Computer Use 已开启，可在当前登录桌面中按需调用 `desktop_list_windows`、`desktop_screenshot`、`desktop_ui_tree`、`desktop_browser_open` 完成可视化协同操作。',
      '4. 若工具调用遇到连接或 409 初始化门控异常：使用官方 `tunnel-client doctor --json` 检查现有 profile，确认 `mcp.stdio_send_initialized_notification: true` 与唯一客户端进程，严禁覆盖现有 profile、改动 EasyConnect 路由或绕过暂停开关；更新工具后提示用户在 ChatGPT Plugins 中点击 Refresh。',
      '5. 在报告结果前，逐项简明汇报实际观测到的 26 工具 Windows + SSH + Computer Use 与官方隧道健康回执。',
      mcpUrl ? `（当前接入地址：${mcpUrl}）` : '',
    ].filter(Boolean).join('\n');
  }
  return [
    'Please verify and maintain our Agent Continue Windows Bridge MCP connection right now (26-tool Windows + SSH + Computer Use):',
    '1. Call `windows_status` to confirm hostname, current Windows username, and PowerShell availability.',
    '2. Call `windows_powershell` with `$PSVersionTable.PSVersion; Get-Location` and `Get-Command ssh` so you can use `ssh_exec` / `research_ssh` for remote Linux SSH hosts.',
    '3. When Computer Use is enabled by the operator, verify desktop automation (`desktop_list_windows`, `desktop_screenshot`, `desktop_ui_tree`, `desktop_browser_open`) inside the interactive Windows session.',
    '4. For tunnel or HTTP 409 init-gate checks, inspect the existing profile with official `tunnel-client doctor --json`, confirm `mcp.stdio_send_initialized_notification: true` and a single client process, never alter EasyConnect routes or override Kill Switch pauses, and remind the user to click Refresh in ChatGPT Plugins after upgrades.',
    '5. Report back the verified 26-tool Windows + SSH + Computer Use bridge and tunnel readiness concisely.',
    mcpUrl ? `(Connected via ${mcpUrl})` : '',
  ].filter(Boolean).join('\n');
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeInlineJson(value) {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
}

function normalizeBackupPayload(raw) {
  const b = raw && typeof raw === 'object' ? raw : {};
  const cleanUrl = typeof b.url === 'string' ? b.url.trim().replace(/\/+$/, '') : '';
  const cleanMcpUrl = typeof b.mcpUrl === 'string' && b.mcpUrl.trim()
    ? b.mcpUrl.trim().replace(/\/+$/, '')
    : (cleanUrl ? `${cleanUrl}/mcp` : '');
  return {
    enabled: Boolean(b.enabled),
    provider: String(b.provider || ''),
    mode: String(b.mode || ''),
    hostname: String(b.hostname || ''),
    state: String(b.state || 'stopped'),
    activeFailover: Boolean(b.activeFailover),
    url: cleanUrl,
    mcpUrl: cleanMcpUrl,
    stable: Boolean(b.stable),
    urlChangedAt: b.urlChangedAt ?? null,
    detail: sanitizeAuditString(b.detail || '', 180),
    error: sanitizeAuditString(b.error || '', 120),
  };
}

export function createStreamableHttpBridge(options = {}) {
  const dataDir = options.dataDir;
  if (typeof dataDir !== 'string' || !dataDir) {
    throw new Error('bridge_data_dir_required');
  }
  const host = options.host ?? '127.0.0.1';
  const port = Number.isInteger(options.port) ? options.port : 39140;
  const now = options.now ?? (() => Date.now());
  let publicBaseUrl = typeof options.publicBaseUrl === 'string' && options.publicBaseUrl ? options.publicBaseUrl.replace(/\/+$/, '') : '';
  let tunnelMode = typeof options.tunnelMode === 'string' ? options.tunnelMode : 'openai';
  let tunnelDetail = typeof options.tunnelDetail === 'string' ? options.tunnelDetail : '';
  let publicEndpointState = options.initialPublicEndpoint && typeof options.initialPublicEndpoint === 'object'
    ? {
        ...options.initialPublicEndpoint,
        backup: normalizeBackupPayload(options.initialPublicEndpoint.backup),
      }
    : {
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
        backup: normalizeBackupPayload(null),
      };
  let publicEndpointUrl = typeof (publicEndpointState.url ?? publicEndpointState.publicUrl) === 'string'
    ? String(publicEndpointState.url ?? publicEndpointState.publicUrl).replace(/\/+$/, '')
    : '';
  let backupEndpointUrl = (
    publicEndpointState.enabled
    && publicEndpointState.backup?.enabled
    && publicEndpointState.backup?.state === 'running'
    && publicEndpointState.backup?.url
  )
    ? publicEndpointState.backup.url
    : '';
  const openaiProfile = typeof options.openaiProfile === 'string' && options.openaiProfile.trim()
    ? options.openaiProfile.trim()
    : DEFAULT_OPENAI_PROFILE;
  let lastOneClick = null;
  let oneClickInFlight = false;

  fs.mkdirSync(dataDir, { recursive: true });
  const localControlToken = crypto.randomBytes(24).toString('hex');
  const localTokenFile = path.join(dataDir, 'local-control-token.txt');
  fs.writeFileSync(localTokenFile, localControlToken + '\n', { encoding: 'utf8', mode: 0o600 });

  const oauth = createOAuth21Server({
    dataDir,
    now,
    allowedRedirectHosts: options.allowedRedirectHosts,
    onRejectedRedirect(info) {
      const host = typeof info === 'string' ? info : String(info?.host || '');
      security.recordAudit({
        principal: 'oauth',
        toolName: 'oauth_redirect',
        args: { host },
        outcome: 'blocked',
        reason: 'redirect_uri_host_not_allowed',
        durationMs: 0,
      });
    },
  });

  const extPairing = createExtensionPairing({
    dataDir,
    now,
    allowedExtensionOrigins: options.allowedExtensionOrigins,
  });

  const policyFilePath = path.join(dataDir, 'bridge-policy.json');
  const security = createSecurityGuard({
    platform: options.platform ?? process.platform,
    homedir: options.homedir,
    fullAccess: options.fullAccess !== false,
    protectSensitivePaths: options.protectSensitivePaths !== false,
    workspaceRoots: options.workspaceRoots,
    paused: options.paused === true,
    computerUseEnabled: typeof options.computerUseEnabled === 'boolean' ? options.computerUseEnabled : undefined,
    policyFilePath,
    auditLogPath: path.join(dataDir, 'audit.jsonl'),
    now,
  });

  const eventLog = options.eventLog || createBridgeEventLog({ dataDir, now });

  const mcpRuntime = createWindowsFullMcpRuntime({
    ...(options.mcpRuntimeOptions || {}),
    policyFilePath,
  });
  const sessions = new Map();
  let boundPort = port;

  function resolvePublicOrigin(req) {
    const nonLoopbackBase = (publicBaseUrl && !/^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(publicBaseUrl))
      ? publicBaseUrl
      : '';
    const knownOrigins = [publicEndpointUrl, backupEndpointUrl, nonLoopbackBase].filter(Boolean);
    const rawForwardedHost = typeof req.headers['x-forwarded-host'] === 'string'
      ? req.headers['x-forwarded-host'].split(',')[0].trim()
      : '';
    const rawHost = typeof req.headers.host === 'string' ? req.headers.host.trim() : '';
    const candidateHost = (rawForwardedHost || rawHost).toLowerCase();
    if (candidateHost) {
      for (const origin of knownOrigins) {
        try {
          if (new URL(origin).host.toLowerCase() === candidateHost) {
            return origin;
          }
        } catch { /* ignore */ }
      }
    }
    if (publicEndpointState.enabled) {
      if (publicEndpointState.state !== 'running' && backupEndpointUrl) {
        return backupEndpointUrl;
      }
      if (publicEndpointUrl) return publicEndpointUrl;
      if (backupEndpointUrl) return backupEndpointUrl;
    } else if (publicEndpointUrl) {
      return publicEndpointUrl;
    }
    if (nonLoopbackBase) return nonLoopbackBase;
    if (rawHost && !isLoopbackHostHeader(rawHost)) {
      const forwardedProto = typeof req.headers['x-forwarded-proto'] === 'string'
        ? req.headers['x-forwarded-proto'].split(',')[0].trim().toLowerCase()
        : '';
      const proto = forwardedProto === 'https' || forwardedProto === 'http' ? forwardedProto : 'https';
      return `${proto}://${rawHost}`;
    }
    return `http://127.0.0.1:${boundPort}`;
  }

  function hasValidLocalToken(req) {
    const provided = req.headers['x-bridge-local-token'];
    if (typeof provided !== 'string' || provided.length !== localControlToken.length) return false;
    return crypto.timingSafeEqual(Buffer.from(provided, 'utf8'), Buffer.from(localControlToken, 'utf8'));
  }

  function buildExtCorsHeaders(origin) {
    return {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, X-Agent-Continue-Ext-Token',
      'Access-Control-Allow-Private-Network': 'true',
      'Access-Control-Max-Age': '600',
      'Vary': 'Origin',
    };
  }

  function buildCapabilitiesPayload() {
    const sec = security.getState();
    return {
      shellAndFiles: !sec.paused,
      sshJumpHost: !sec.paused,
      computerUse: !sec.paused && Boolean(sec.computerUseEnabled),
      computerUseEnabled: Boolean(sec.computerUseEnabled),
      paused: Boolean(sec.paused),
      activeTools: sec.paused ? 0 : (sec.computerUseEnabled ? 26 : 18),
      totalTools: 26,
    };
  }

  function applyPublicEndpointState(nextState) {
    if (!nextState || typeof nextState !== 'object') return;
    const rawUrl = typeof nextState.url === 'string'
      ? nextState.url
      : (typeof nextState.publicUrl === 'string' ? nextState.publicUrl : '');
    const cleanUrl = rawUrl.trim().replace(/\/+$/, '');
    const stateVal = String(nextState.state || nextState.status || (nextState.enabled ? 'starting' : 'stopped'));
    const nextBackup = nextState.backup !== undefined
      ? normalizeBackupPayload(nextState.backup)
      : normalizeBackupPayload(publicEndpointState.backup);
    publicEndpointState = {
      ...publicEndpointState,
      ...nextState,
      state: stateVal,
      url: cleanUrl,
      mcpUrl: cleanUrl ? `${cleanUrl}/mcp` : '',
      detail: sanitizeAuditString(nextState.detail ?? publicEndpointState.detail ?? '', 180),
      error: sanitizeAuditString(nextState.error ?? nextState.lastError ?? publicEndpointState.error ?? '', 120),
      backup: nextBackup,
    };
    publicEndpointUrl = publicEndpointState.enabled && cleanUrl ? cleanUrl : '';
    backupEndpointUrl = (publicEndpointState.enabled && nextBackup.enabled && nextBackup.state === 'running' && nextBackup.url)
      ? nextBackup.url
      : '';
  }

  function getPublicEndpointPayload() {
    const rawUrl = typeof publicEndpointState.url === 'string'
      ? publicEndpointState.url
      : (typeof publicEndpointState.publicUrl === 'string' ? publicEndpointState.publicUrl : '');
    const cleanUrl = rawUrl.trim().replace(/\/+$/, '');
    const provider = String(publicEndpointState.provider || 'cloudflare-quick');
    const stateVal = String(publicEndpointState.state || publicEndpointState.status || (publicEndpointState.enabled ? 'starting' : 'stopped'));
    return {
      enabled: Boolean(publicEndpointState.enabled),
      provider,
      hostname: String(publicEndpointState.hostname || ''),
      state: stateVal,
      url: cleanUrl,
      mcpUrl: cleanUrl ? `${cleanUrl}/mcp` : '',
      stable: typeof publicEndpointState.stable === 'boolean'
        ? publicEndpointState.stable
        : (provider === 'cloudflare-named' || provider === 'cloudflare-worker' || provider === 'tailscale-funnel'),
      urlChangedAt: publicEndpointState.urlChangedAt ?? null,
      detail: sanitizeAuditString(publicEndpointState.detail || '', 180),
      error: sanitizeAuditString(publicEndpointState.error || publicEndpointState.lastError || '', 120),
      backup: normalizeBackupPayload(publicEndpointState.backup),
    };
  }

  function buildAssistantGuides(effectiveOrigin, localOrigin, endpointPayload) {
    const publicMcpUrl = endpointPayload.enabled && endpointPayload.mcpUrl ? endpointPayload.mcpUrl : '';
    const snippetUrl = publicMcpUrl || `${localOrigin}/mcp`;
    return {
      chatgpt: {
        id: 'chatgpt',
        mode: 'openai-official-tunnel',
        supported: true,
        requiresPublicHttps: false,
      },
      gemini: {
        id: 'gemini',
        mode: 'custom-mcp-oauth',
        supported: true,
        requiresPublicHttps: true,
        connectorUrl: publicMcpUrl,
        authMode: 'oauth21-dcr-or-pin',
        docsPath: 'docs/ASSISTANTS.md',
      },
      claude: {
        id: 'claude',
        mode: 'custom-mcp-oauth',
        supported: true,
        requiresPublicHttps: true,
        connectorUrl: publicMcpUrl,
        callbackUrl: 'https://claude.ai/api/mcp/auth_callback',
        authMode: 'oauth21-dcr-or-pin',
        docsPath: 'docs/ASSISTANTS.md',
      },
      customMcp: {
        id: 'custom-mcp',
        mode: 'cli-api-mcp',
        supported: true,
        requiresPublicHttps: false,
        consumerWebUiCustomMcp: false,
        localUrl: `${localOrigin}/mcp`,
        publicUrl: publicMcpUrl,
        effectiveUrl: `${effectiveOrigin}/mcp`,
        headerName: 'Authorization',
        headerPrefix: 'Bearer ',
        docsPath: 'docs/ASSISTANTS.md',
        configTemplate: {
          mcpServers: {
            'windows-bridge': {
              type: 'http',
              url: snippetUrl,
              headers: {
                Authorization: 'Bearer <REVEAL_IN_LOCAL_CONTROL_CENTER>',
              },
            },
          },
        },
      },
    };
  }

  function sanitizeOneClickForPayload(oc) {
    if (!oc || typeof oc !== 'object') return null;
    return {
      ...oc,
      summary: sanitizeAuditString(oc.summary || '', 220),
      summaryZh: sanitizeAuditString(oc.summaryZh || '', 220),
      steps: Array.isArray(oc.steps)
        ? oc.steps.map(s => ({ ...s, detail: sanitizeAuditString(s?.detail || '', 180) }))
        : [],
      doctor: oc.doctor && typeof oc.doctor === 'object'
        ? {
            ...oc.doctor,
            detail: sanitizeAuditString(oc.doctor.detail || '', 180),
            checks: Array.isArray(oc.doctor.checks)
              ? oc.doctor.checks.slice(0, 32).map(c => ({
                  id: sanitizeAuditString(String(c?.id || 'unknown'), 64) || 'unknown',
                  status: String(c?.status || 'UNKNOWN').toUpperCase(),
                  ...(c?.detail ? { detail: sanitizeAuditString(c.detail, 120) } : {}),
                }))
              : [],
          }
        : null,
    };
  }

  function buildStatusPayload({ includeSecrets = false } = {}) {
    const endpoint = getPublicEndpointPayload();
    const localOrigin = `http://127.0.0.1:${boundPort}`;
    const baseOrigin = publicBaseUrl || localOrigin;
    const origin = endpoint.enabled && endpoint.url ? endpoint.url : baseOrigin;
    const prof = inspectOfficialProfile({ profile: openaiProfile, profileDir: options.profileDir });
    const safeProfile = {
      exists: prof.exists,
      alias: prof.alias,
      valid: prof.valid,
      tunnelId: prof.tunnelId || null,
      hasApiKeyRef: Boolean(prof.hasApiKeyRef),
      hasFullMcp: Boolean(prof.hasFullMcp),
      initGateEnabled: Boolean(prof.initGateEnabled),
    };
    const rawLatestOc = typeof options.getLastOneClick === 'function' ? (options.getLastOneClick() || lastOneClick) : lastOneClick;
    const latestOc = sanitizeOneClickForPayload(rawLatestOc);
    const liveHealth = typeof options.getTunnelHealth === 'function' ? options.getTunnelHealth() : null;
    const tunnelHealth = liveHealth || (latestOc
      ? {
          ready: Boolean(latestOc.tunnelReady),
          reachable: Boolean(latestOc.reachable ?? latestOc.tunnelReady),
          mcpState: String(latestOc.mcpHealth || 'not_observed'),
          healthy: Boolean(latestOc.tunnelReady),
          managed: false,
          restarts: 0,
          profile: safeProfile.alias,
          checkedAt: null,
        }
      : {
          ready: tunnelMode !== 'openai',
          reachable: tunnelMode !== 'openai',
          mcpState: tunnelMode !== 'openai' ? 'not_applicable' : 'not_observed',
          healthy: tunnelMode !== 'openai',
          managed: false,
          restarts: 0,
          profile: tunnelMode === 'openai' ? safeProfile.alias : null,
          checkedAt: null,
        });
    let fleet = typeof options.getFleetStatus === 'function' ? options.getFleetStatus() : null;
    if (!fleet) {
      const discovered = discoverOfficialProfiles({ profileDir: options.profileDir });
      const profiles = discovered.map(p => ({
        alias: p.alias,
        tunnelId: p.tunnelId || null,
        valid: Boolean(p.valid),
        paused: Boolean(p.paused),
        hasFullMcp: Boolean(p.hasFullMcp),
        initGateEnabled: Boolean(p.initGateEnabled),
        ready: p.alias === openaiProfile ? Boolean(tunnelHealth.ready) : false,
        reachable: p.alias === openaiProfile ? Boolean(tunnelHealth.reachable) : false,
        mcpState: p.alias === openaiProfile ? tunnelHealth.mcpState : 'not_observed',
        healthy: p.alias === openaiProfile ? Boolean(tunnelHealth.healthy) : false,
        managed: false,
        restarts: 0,
        isPrimary: p.alias === openaiProfile,
      }));
      fleet = {
        totalProfiles: profiles.length,
        healthyProfiles: profiles.filter(p => p.healthy).length,
        managedChildren: 0,
        profiles,
      };
    }
    const assistantGuides = buildAssistantGuides(origin, localOrigin, endpoint);
    const payload = {
      ok: true,
      version: options.version ?? BRIDGE_VERSION,
      port: boundPort,
      publicBaseUrl: origin,
      mcpUrl: `${origin}/mcp`,
      localMcpUrl: `${localOrigin}/mcp`,
      tunnelMode,
      tunnelDetail: sanitizeAuditString(tunnelDetail, 240),
      tunnelHealth,
      fleet,
      publicEndpoint: endpoint,
      assistants: {
        chatgpt: { ...assistantGuides.chatgpt, tunnelId: safeProfile.tunnelId },
        gemini: assistantGuides.gemini,
        claude: assistantGuides.claude,
        customMcp: assistantGuides.customMcp,
      },
      assistantGuides,
      officialProfile: safeProfile,
      oneClick: latestOc,
      security: security.getState(),
      capabilities: buildCapabilitiesPayload(),
      dotPrompt: buildDotMaintenancePrompt(`${origin}/mcp`, 'en'),
      dotPromptZh: buildDotMaintenancePrompt(`${origin}/mcp`, 'zh_CN'),
    };
    if (includeSecrets) {
      payload.operatorPin = oauth.getOperatorPin();
      payload.staticBearerToken = oauth.getStaticBearerToken();
      payload.clients = oauth.listClients();
    }
    return payload;
  }

  function buildLogsPayload(rawLimit, filter = {}) {
    const limit = Math.max(1, Math.min(300, Number(rawLimit) || 50));
    const levelFilter = typeof filter?.level === 'string' ? filter.level.trim().toLowerCase() : '';
    const categoryFilter = typeof filter?.category === 'string' ? filter.category.trim().toLowerCase() : '';
    const statusPayload = buildStatusPayload({ includeSecrets: false });
    const bootDoc = typeof options.getBootDoctor === 'function' ? options.getBootDoctor() : null;
    const rawDoc = statusPayload.oneClick?.doctor ?? bootDoc ?? null;

    const allEvents = eventLog.getRecent(300);
    const errorCount = allEvents.filter(e => e.level === 'error').length;
    const warnCount = allEvents.filter(e => e.level === 'warn').length;
    let filteredEvents = allEvents;
    if (levelFilter === 'error') {
      filteredEvents = filteredEvents.filter(e => e.level === 'error');
    } else if (levelFilter === 'warn') {
      filteredEvents = filteredEvents.filter(e => e.level === 'warn' || e.level === 'error');
    } else if (levelFilter === 'info') {
      filteredEvents = filteredEvents.filter(e => e.level === 'info');
    }
    if (categoryFilter) {
      filteredEvents = filteredEvents.filter(e => String(e.category || '').toLowerCase() === categoryFilter);
    }
    const events = filteredEvents.slice(-limit);

    const allAudit = security.getRecentAudit(300);
    const auditBlockedCount = allAudit.filter(a => a.outcome === 'blocked' || a.allowed === false).length;
    const auditErrorCount = allAudit.filter(a => a.outcome === 'error').length;
    const audit = (levelFilter === 'error'
      ? allAudit.filter(a => a.outcome === 'error')
      : levelFilter === 'warn'
        ? allAudit.filter(a => a.outcome === 'error' || a.outcome === 'blocked' || a.allowed === false)
        : allAudit).slice(0, limit);

    const installLogPath = path.join(dataDir, INSTALL_LOG_FILENAME);
    const daemonLogPath = path.join(dataDir, DAEMON_LOG_FILENAME);
    const trayLogPath = path.join(dataDir, TRAY_LOG_FILENAME);
    const homeBase = typeof options.homedir === 'string' ? options.homedir : os.homedir();
    const homeAcLogPath = homeBase ? path.join(homeBase, 'ac.log') : '';
    const acTail = homeAcLogPath ? readSanitizedLogTail(homeAcLogPath, { maxLines: 15 }).map(l => `[ac.log] ${l}`) : [];
    const installTail = readSanitizedLogTail(installLogPath, { maxLines: 60 });
    const installLog = [...acTail, ...installTail].slice(-60);
    const daemonLog = readSanitizedLogTail(daemonLogPath, { maxLines: 60 });

    return {
      ok: true,
      version: statusPayload.version,
      generatedAt: new Date(now()).toISOString(),
      tunnelMode: statusPayload.tunnelMode,
      tunnelDetail: statusPayload.tunnelDetail,
      tunnelHealth: statusPayload.tunnelHealth,
      doctor: rawDoc
        ? {
            ...rawDoc,
            detail: sanitizeAuditString(rawDoc.detail || '', 180),
            checks: Array.isArray(rawDoc.checks) ? rawDoc.checks.slice(0, 32) : [],
          }
        : null,
      fleet: statusPayload.fleet,
      publicEndpoint: statusPayload.publicEndpoint,
      officialProfile: statusPayload.officialProfile,
      oneClick: statusPayload.oneClick,
      capabilities: statusPayload.capabilities,
      security: statusPayload.security,
      runtime: {
        nodeVersion: process.version,
        platform: process.platform,
        arch: process.arch,
        pid: process.pid,
        uptimeSec: Math.max(0, Math.floor(process.uptime())),
        port: boundPort,
        logFiles: {
          events: getLogFileMeta(eventLog.logPath),
          audit: getLogFileMeta(path.join(dataDir, 'audit.jsonl')),
          install: getLogFileMeta(installLogPath),
          daemon: getLogFileMeta(daemonLogPath),
          tray: getLogFileMeta(trayLogPath),
        },
      },
      summary: {
        eventTotal: allEvents.length,
        errorCount,
        warnCount,
        auditTotal: allAudit.length,
        auditBlockedCount,
        auditErrorCount,
        installLogLines: installLog.length,
        daemonLogLines: daemonLog.length,
      },
      installLog,
      daemonLog,
      events,
      audit,
    };
  }

  async function handlePublicEndpointMutation(res, body, principal, extraHeaders = {}) {
    const action = typeof body?.action === 'string' ? body.action.trim().toLowerCase() : '';
    const wantsEnable = action === 'enable'
      ? true
      : (action === 'disable' ? false : body?.enabled);
    if (typeof wantsEnable !== 'boolean') {
      return sendJson(res, 400, { ok: false, error: 'invalid_public_endpoint_payload' }, extraHeaders);
    }

    if (!wantsEnable) {
      const clearSecrets = Boolean(body?.clearSecrets);
      let next = null;
      try {
        if (typeof options.onDisablePublicEndpoint === 'function') {
          next = await options.onDisablePublicEndpoint({ clearSecrets });
        } else if (typeof options.onPublicEndpoint === 'function') {
          next = await options.onPublicEndpoint({ enabled: false, clearSecrets });
        } else {
          next = {
            enabled: false,
            state: 'stopped',
            url: '',
            mcpUrl: '',
            lastError: '',
          };
        }
      } catch (err) {
        return sendJson(res, 500, { ok: false, error: sanitizeAuditString(err?.message || err || 'public_endpoint_disable_failed', 180) }, extraHeaders);
      }
      if (next && typeof next === 'object') applyPublicEndpointState(next);
      security.recordAudit({
        principal,
        toolName: 'public_endpoint_disable',
        args: { clearSecrets },
        outcome: 'ok',
        reason: '',
        durationMs: 0,
      });
      eventLog.record({
        level: 'info',
        category: 'relay',
        code: 'relay_disabled',
        message: 'Public HTTPS MCP endpoint disabled.',
      });
      return sendJson(res, 200, {
        ...buildStatusPayload({ includeSecrets: false }),
        ok: true,
      }, extraHeaders);
    }

    if (security.isPaused()) {
      return sendJson(res, 423, {
        ok: false,
        error: 'bridge_paused',
        code: 'bridge_paused',
      }, extraHeaders);
    }

    const provider = typeof body?.provider === 'string' && body.provider.trim()
      ? body.provider.trim()
      : 'cloudflare-quick';
    if (!['cloudflare-quick', 'cloudflare-named', 'cloudflare-worker', 'tailscale-funnel'].includes(provider)) {
      return sendJson(res, 400, { ok: false, error: 'invalid_public_endpoint_provider' }, extraHeaders);
    }
    const backupProvider = typeof body?.backupProvider === 'string' ? body.backupProvider.trim() : '';
    if (backupProvider && !['cloudflare-quick', 'cloudflare-named', 'tailscale-funnel'].includes(backupProvider)) {
      return sendJson(res, 400, { ok: false, error: 'unsupported_backup_endpoint_provider', code: 'unsupported_backup_endpoint_provider' }, extraHeaders);
    }
    if (backupProvider && backupProvider === provider) {
      return sendJson(res, 400, { ok: false, error: 'backup_provider_matches_primary', code: 'backup_provider_matches_primary' }, extraHeaders);
    }
    if (typeof options.onPublicEndpoint !== 'function') {
      return sendJson(res, 501, { ok: false, error: 'public_endpoint_not_supported' }, extraHeaders);
    }
    const hostname = typeof body?.hostname === 'string' ? body.hostname.trim() : '';
    const cloudflareToken = typeof body?.cloudflareToken === 'string' ? body.cloudflareToken.trim() : '';
    const relayUrl = typeof body?.relayUrl === 'string' ? body.relayUrl.trim() : '';
    const relaySecret = typeof body?.relaySecret === 'string' ? body.relaySecret.trim() : '';
    const backupHostname = typeof body?.backupHostname === 'string' ? body.backupHostname.trim() : '';
    const backupCloudflareToken = typeof body?.backupCloudflareToken === 'string' ? body.backupCloudflareToken.trim() : '';
    const failoverThreshold = body?.failoverThreshold;
    const allowDownload = body?.allowDownload !== false;
    let next = null;
    try {
      next = await options.onPublicEndpoint({
        enabled: true,
        provider,
        cloudflareToken,
        hostname,
        relayUrl,
        relaySecret,
        backupProvider,
        backupHostname,
        backupCloudflareToken,
        failoverThreshold,
        allowDownload,
      });
    } catch (err) {
      const msg = String(err?.message || err || 'public_endpoint_failed');
      const code = msg.split(':')[0].trim() || 'public_endpoint_failed';
      const live = typeof options.getPublicEndpointState === 'function' ? options.getPublicEndpointState() : null;
      if (live && live.enabled && live.state === 'running' && live.mcpUrl) {
        applyPublicEndpointState(live);
      } else {
        applyPublicEndpointState({
          enabled: false,
          provider,
          hostname: hostname || (relayUrl ? (() => { try { return new URL(relayUrl).hostname; } catch { return ''; } })() : ''),
          state: 'error',
          url: '',
          mcpUrl: '',
          error: code,
          detail: msg,
        });
      }
      security.recordAudit({
        principal,
        toolName: 'public_endpoint_enable',
        args: { provider, hostname, relayUrl, backupProvider, hasToken: Boolean(cloudflareToken || relaySecret || backupCloudflareToken) },
        outcome: 'error',
        reason: code,
        durationMs: 0,
      });
      const clientErr = [
        'invalid_public_hostname',
        'cloudflare_token_required',
        'invalid_cloudflare_token',
        'invalid_worker_relay_url',
        'invalid_worker_relay_secret',
        'worker_relay_secret_required',
        'unsupported_public_endpoint_provider',
        'unsupported_backup_endpoint_provider',
        'backup_provider_matches_primary',
      ].includes(code);
      const authErr = code === 'worker_relay_auth_failed';
      const quotaErr = code === 'worker_relay_quota_exceeded';
      return sendJson(res, clientErr ? 400 : (authErr ? 401 : (quotaErr ? 429 : 502)), {
        ok: false,
        error: sanitizeAuditString(msg, 180),
        code,
        publicEndpoint: getPublicEndpointPayload(),
      }, extraHeaders);
    }
    if (next && typeof next === 'object') applyPublicEndpointState(next);
    const failed = next?.ok === false || next?.state === 'error' || next?.status === 'error';
    security.recordAudit({
      principal,
      toolName: 'public_endpoint_enable',
      args: { provider, hostname, relayUrl, backupProvider, hasToken: Boolean(cloudflareToken || relaySecret || backupCloudflareToken) },
      outcome: failed ? 'error' : 'ok',
      reason: failed ? String(next?.error || next?.lastError || 'public_endpoint_failed') : '',
      durationMs: 0,
    });
    if (failed) {
      const errCode = String(next?.error || next?.lastError || 'public_endpoint_failed');
      eventLog.record({
        level: 'error',
        category: 'relay',
        code: 'relay_error',
        message: `Public endpoint failed (${provider}): ${sanitizeAuditString(errCode, 80)}`,
      });
      const statusCode = [
        'invalid_public_hostname',
        'cloudflare_token_required',
        'invalid_worker_relay_url',
        'worker_relay_secret_required',
        'unsupported_backup_endpoint_provider',
        'backup_provider_matches_primary',
      ].includes(errCode)
        ? 400
        : (errCode === 'worker_relay_auth_failed' ? 401 : (errCode === 'worker_relay_quota_exceeded' ? 429 : 502));
      return sendJson(res, statusCode, {
        ok: false,
        error: errCode,
        code: errCode,
        publicEndpoint: getPublicEndpointPayload(),
      }, extraHeaders);
    }
    eventLog.record({
      level: 'info',
      category: 'relay',
      code: 'relay_enabled',
      message: `Public endpoint active via ${provider} (${sanitizeAuditString(next?.state || 'running', 32)}).`,
    });
    return sendJson(res, 200, {
      ...buildStatusPayload({ includeSecrets: false }),
      ok: true,
    }, extraHeaders);
  }

  async function executeOneClick(res, reqPayload = {}, extraHeaders = {}) {
    if (security.isPaused()) {
      return sendJson(res, 423, {
        ok: false,
        paused: true,
        error: 'bridge_paused',
        summary: 'Bridge is paused by Kill Switch. Resume before repairing or starting tunnels.',
        summaryZh: '本机连接器处于急停暂停状态，请先恢复访问后再执行修复或启动隧道。',
      }, extraHeaders);
    }
    if (oneClickInFlight) {
      return sendJson(res, 409, { ok: false, error: 'one_click_already_running' }, extraHeaders);
    }
    oneClickInFlight = true;
    try {
      const runner = typeof options.onRunOneClick === 'function'
        ? options.onRunOneClick
        : (opts => runOneClickSetupAndHeal({
            dataDir,
            profileDir: options.profileDir,
            port: boundPort,
            mode: tunnelMode,
            profile: opts.profile || openaiProfile,
            tunnelId: opts.tunnelId || '',
            apiKey: opts.apiKey || '',
            allowDownload: opts.allowDownload !== false,
            skipPersistence: Boolean(opts.skipPersistence),
            isPaused: () => security.isPaused(),
          }));
      const result = await runner(reqPayload || {});
      if (result?.paused || result?.error === 'bridge_paused') {
        return sendJson(res, 423, sanitizeOneClickForPayload(result) || { ok: false, paused: true, error: 'bridge_paused' }, extraHeaders);
      }
      lastOneClick = result;
      eventLog.record({
        level: result?.ok ? 'info' : 'warn',
        category: 'heal',
        code: result?.ok ? 'one_click_ok' : (result?.needsInput ? 'one_click_needs_input' : 'one_click_warn'),
        message: sanitizeAuditString(result?.summary || 'One-click setup & self-check completed.', 180),
      });
      return sendJson(res, 200, sanitizeOneClickForPayload(result), extraHeaders);
    } finally {
      oneClickInFlight = false;
    }
  }

  async function processSingleJsonRpc(msg, principal) {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
      return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
    }
    const method = msg.method;
    if (method === 'tools/call') {
      const toolName = msg.params?.name;
      const toolArgs = msg.params?.arguments ?? {};
      const decision = security.evaluateToolCall({ toolName, args: toolArgs, principal });
      if (!decision.allowed) {
        security.recordAudit({ principal, toolName, args: toolArgs, outcome: 'blocked', reason: decision.code, durationMs: 0 });
        return {
          jsonrpc: '2.0',
          id: msg.id ?? null,
          result: {
            isError: true,
            content: [{ type: 'text', text: decision.message }],
          },
        };
      }
      const started = now();
      const reply = await mcpRuntime.handleParsedPayload(msg);
      const durationMs = Math.max(0, now() - started);
      const failed = Boolean(reply?.error || reply?.result?.isError);
      security.recordAudit({
        principal,
        toolName,
        args: toolArgs,
        outcome: failed ? 'error' : 'ok',
        reason: reply?.error?.message || '',
        durationMs,
      });
      return reply;
    }

    const reply = await mcpRuntime.handleParsedPayload(msg);
    if ((method === 'tools/list' || method === 'server/discover') && Array.isArray(reply?.result?.tools)) {
      const cuEnabled = security.getState().computerUseEnabled;
      const filteredTools = cuEnabled
        ? reply.result.tools
        : reply.result.tools.filter(tool => !COMPUTER_USE_TOOLS.has(tool.name));
      return {
        ...reply,
        result: {
          ...reply.result,
          tools: filteredTools.map(annotateToolDefinition),
        },
      };
    }
    return reply;
  }

  async function handleMcpPost(req, res) {
    const cors = sendCorsHeaders(req);
    const origin = resolvePublicOrigin(req);
    const auth = oauth.verifyBearerToken(req.headers.authorization);
    if (!auth.ok) {
      eventLog.record({ level: 'warn', category: 'security', code: 'mcp.unauthorized', message: 'Rejected /mcp request without valid Bearer/OAuth token.' });
      return sendJson(res, 401, {
        error: 'unauthorized',
        error_description: 'Valid OAuth 2.1 or static Bearer token required.',
      }, {
        ...cors,
        'WWW-Authenticate': `Bearer realm="agent-continue-bridge", resource_metadata="${origin}/.well-known/oauth-protected-resource", scope="mcp:tools"`,
      });
    }

    let raw;
    try {
      raw = await readBody(req);
    } catch {
      eventLog.record({ level: 'warn', category: 'mcp', code: 'mcp.payload_too_large', message: 'Rejected oversized /mcp payload.' });
      return sendJson(res, 413, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Payload too large' } }, cors);
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      eventLog.record({ level: 'warn', category: 'mcp', code: 'mcp.parse_error', message: 'Rejected malformed JSON body on /mcp.' });
      return sendJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, cors);
    }

    let sessionId = typeof req.headers['mcp-session-id'] === 'string' ? req.headers['mcp-session-id'].trim() : '';
    const isBatch = Array.isArray(parsed);
    const items = isBatch ? parsed : [parsed];
    const hasInitialize = items.some(item => item && item.method === 'initialize');
    if (hasInitialize) {
      sessionId = crypto.randomUUID();
      sessions.set(sessionId, { createdAt: now(), principal: auth.principal });
    }

    const replies = [];
    for (const item of items) {
      const reply = await processSingleJsonRpc(item, auth.principal);
      if (reply !== null && reply !== undefined) replies.push(reply);
    }

    const extraHeaders = {
      ...cors,
      ...(sessionId ? { 'Mcp-Session-Id': sessionId } : {}),
    };

    if (replies.length === 0) {
      res.writeHead(202, { ...extraHeaders, 'Cache-Control': 'no-store' });
      res.end();
      return;
    }

    const bodyPayload = isBatch ? replies : replies[0];
    const accept = String(req.headers.accept || '');
    const prefersSse = accept.includes('text/event-stream') && !accept.includes('application/json');
    if (prefersSse) {
      res.writeHead(200, {
        ...extraHeaders,
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
      });
      res.write(`event: message\ndata: ${JSON.stringify(bodyPayload)}\n\n`);
      res.end();
      return;
    }

    return sendJson(res, 200, bodyPayload, extraHeaders);
  }

  function renderLocalUi(nonce = '') {
    const origin = publicBaseUrl || `http://127.0.0.1:${boundPort}`;
    const mcpUrl = `${origin}/mcp`;
    const promptText = buildDotMaintenancePrompt(mcpUrl, 'en');
    return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <title>Agent Continue · Windows Control Center</title>
  <style>
    :root {
      --font-sans: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans SC', system-ui, sans-serif;
      --font-mono: 'JetBrains Mono', 'Cascadia Mono', 'SF Mono', Consolas, ui-monospace, Menlo, monospace;
      --grey-1: #f0f0ee;
      --paper: #fafaf8;
      --paper-2: #f0f0ee;
      --ink: #0a0a0a;
      --body: #252524;
      --secondary: #525252;
      --helper: #6e6e6b;
      --line-strong: #a3a3a3;
      --line: #d4d4d2;
      --line-subtle: #e0e0e0;
      --accent: #002FA7;
      --accent-hover: #001d6b;
      --accent-on: #ffffff;
      --accent-ink: #002FA7;
      --accent-bright: #5B7BFF;
      --accent-border: #002FA7;
      --accent-soft: #d5deef;
      --warn: #7a5f00;
      --warn-solid: #FFD500;
      --warn-soft: #fbf6e1;
      --warn-line: #d4b200;
      --danger: #9a3409;
      --danger-solid: #9a3409;
      --danger-on: #ffffff;
      --danger-soft: #fee8de;
      --danger-line: #FF6B35;
    }
    html[data-theme="dark"] {
      color-scheme: dark;
      --grey-1: #111110;
      --paper: #1b1b1a;
      --paper-2: #232322;
      --ink: #f2f2f0;
      --body: #dcdcda;
      --secondary: #c2c2bf;
      --helper: #b6b6b3;
      --line-strong: #5c5c5a;
      --line: #3a3a38;
      --line-subtle: #2b2b2a;
      --accent: #002FA7;
      --accent-hover: #001d6b;
      --accent-on: #ffffff;
      --accent-ink: #adc2ff;
      --accent-bright: #5B7BFF;
      --accent-border: #5B7BFF;
      --accent-soft: rgba(91, 123, 255, 0.16);
      --warn: #FFE34D;
      --warn-solid: #FFD500;
      --warn-soft: rgba(255, 213, 0, 0.13);
      --warn-line: rgba(255, 213, 0, 0.42);
      --danger: #ffb088;
      --danger-solid: #c2410c;
      --danger-on: #ffffff;
      --danger-soft: rgba(255, 107, 53, 0.15);
      --danger-line: rgba(255, 107, 53, 0.48);
    }
    @media (prefers-color-scheme: dark) {
      html:not([data-theme="light"]) {
        color-scheme: dark;
        --grey-1: #111110;
        --paper: #1b1b1a;
        --paper-2: #232322;
        --ink: #f2f2f0;
        --body: #dcdcda;
        --secondary: #c2c2bf;
        --helper: #b6b6b3;
        --line-strong: #5c5c5a;
        --line: #3a3a38;
        --line-subtle: #2b2b2a;
        --accent: #002FA7;
        --accent-hover: #001d6b;
        --accent-on: #ffffff;
        --accent-ink: #adc2ff;
        --accent-bright: #5B7BFF;
        --accent-border: #5B7BFF;
        --accent-soft: rgba(91, 123, 255, 0.16);
        --warn: #FFE34D;
        --warn-solid: #FFD500;
        --warn-soft: rgba(255, 213, 0, 0.13);
        --warn-line: rgba(255, 213, 0, 0.42);
        --danger: #ffb088;
        --danger-solid: #c2410c;
        --danger-on: #ffffff;
        --danger-soft: rgba(255, 107, 53, 0.15);
        --danger-line: rgba(255, 107, 53, 0.48);
      }
    }
    *, *::before, *::after { box-sizing: border-box; border-radius: 0; }
    [hidden] { display: none !important; }
    :lang(zh) { line-break: strict; text-spacing-trim: normal; overflow-wrap: break-word; }
    :lang(zh) h1, :lang(zh) h2, :lang(zh) h3 { letter-spacing: 0; line-break: strict; }
    body {
      margin: 0;
      font-family: var(--font-sans);
      font-size: 14px;
      background: var(--grey-1);
      color: var(--ink);
      line-height: 1.55;
      overflow-x: hidden;
      -webkit-font-smoothing: antialiased;
    }
    .wrap { max-width: 880px; margin: 0 auto; padding: 26px 20px 56px; }
    header {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-start;
      justify-content: space-between;
      gap: 14px;
      padding-bottom: 16px;
      margin-bottom: 18px;
      border-bottom: 2px solid var(--ink);
    }
    .brand { display: flex; align-items: flex-start; gap: 14px; min-width: 0; }
    .mark {
      width: 38px;
      height: 38px;
      background: var(--ink);
      color: var(--paper);
      border: 1px solid var(--ink);
      display: grid;
      place-items: center;
      font-family: var(--font-mono);
      font-weight: 700;
      font-size: 14px;
      flex: 0 0 auto;
      margin-top: 2px;
    }
    .eyebrow {
      display: inline-block;
      position: relative;
      padding: 2px 8px;
      margin-bottom: 5px;
      font-family: var(--font-mono);
      font-size: 10.5px;
      font-weight: 500;
      letter-spacing: 0.12em;
      text-transform: uppercase;
      color: var(--secondary);
    }
    .eyebrow::before, .eyebrow::after { content: ""; position: absolute; top: 0; bottom: 0; width: 4px; border: 1px solid var(--ink); }
    .eyebrow::before { left: 0; border-right: 0; }
    .eyebrow::after { right: 0; border-left: 0; }
    h1 { margin: 0; font-size: 22px; font-weight: 400; letter-spacing: -0.02em; line-height: 1.2; }
    .sub { margin: 4px 0 0; font-size: 12.5px; color: var(--secondary); }
    .header-right { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .pill {
      padding: 4px 10px;
      font-family: var(--font-mono);
      font-size: 11px;
      font-weight: 500;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      border: 1px solid var(--line);
      background: var(--paper);
      color: var(--ink);
      display: inline-flex;
      align-items: center;
      gap: 7px;
    }
    .pill.ok { color: var(--accent-ink); border-color: var(--accent-border); background: var(--accent-soft); }
    .pill.paused { color: var(--warn); border-color: var(--warn-line); background: var(--warn-soft); }
    .pill.warn { color: var(--warn); border-color: var(--warn-line); background: var(--warn-soft); }
    .dot { width: 7px; height: 7px; background: currentColor; }
    .lang-btn { padding: 5px 11px; font-size: 12px; min-height: 30px; }

    .hero {
      background: var(--paper);
      border: 1px solid var(--line-subtle);
      border-top: 2px solid var(--accent-border);
      padding: 20px 22px;
      margin-bottom: 18px;
    }
    .hero-head { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 12px; margin-bottom: 14px; }
    .hero h2 { margin: 0; font-size: 17px; font-weight: 600; color: var(--ink); }
    .hero-desc { margin: 4px 0 0; font-size: 13px; color: var(--secondary); line-height: 1.6; }

    /* Shared-hairline 4-cell telemetry grid */
    .meta-strip {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      border: 1px solid var(--line-subtle);
      background: var(--paper-2);
      margin: 14px 0 18px;
    }
    .chip {
      font-size: 12px;
      color: var(--ink);
      padding: 10px 12px;
      border-left: 1px solid var(--line-subtle);
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .chip:first-child { border-left: 0; }
    .chip strong {
      font-family: var(--font-mono);
      font-size: 10px;
      font-weight: 500;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: var(--helper);
    }
    .chip span {
      font-family: var(--font-mono);
      font-size: 12.5px;
      font-weight: 500;
      color: var(--ink);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-variant-numeric: tabular-nums;
    }

    .cta-row { display: flex; flex-wrap: wrap; gap: 9px; align-items: center; }
    button {
      padding: 9px 14px;
      border: 1px solid var(--line);
      background: var(--paper);
      color: var(--ink);
      font-family: var(--font-sans);
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
      transition: background-color .15s, border-color .15s, color .15s;
    }
    button:hover:not(:disabled) { border-color: var(--ink); background: var(--paper-2); }
    button:disabled { opacity: 0.45; cursor: not-allowed; }
    button:focus-visible, input:focus-visible, select:focus-visible, summary:focus-visible { outline: 2px solid var(--accent-border); outline-offset: 2px; }
    button.primary {
      background: var(--ink);
      color: var(--paper);
      border-color: var(--ink);
      padding: 10px 18px;
      font-size: 13.5px;
    }
    button.primary:hover:not(:disabled) {
      background: var(--accent);
      border-color: var(--accent-border);
      color: var(--accent-on);
    }
    button.danger {
      background: var(--danger-soft);
      color: var(--danger);
      border-color: var(--danger-line);
    }
    button.danger:hover:not(:disabled) {
      background: var(--danger-solid);
      color: var(--danger-on);
      border-color: var(--danger-solid);
    }
    button.ghost { background: transparent; color: var(--secondary); font-size: 12.5px; padding: 7px 12px; }
    button.ghost:hover:not(:disabled) { color: var(--ink); border-color: var(--ink); }

    .status-note { font-size: 12.5px; color: var(--accent-ink); margin-top: 12px; min-height: 20px; font-weight: 500; }

    .cred-box { margin-top: 16px; padding: 16px; background: var(--paper-2); border: 1px solid var(--line); border-left: 3px solid var(--accent-border); }
    .cred-box h3 { margin: 0 0 6px; font-size: 14px; font-weight: 600; }
    .cred-links { font-size: 12.5px; color: var(--secondary); margin: 0 0 12px; }
    .cred-links a { color: var(--accent-ink); text-decoration: none; font-weight: 500; }
    .cred-links a:hover { text-decoration: underline; }
    .field-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px; }
    .field label { display: block; font-size: 12px; color: var(--secondary); margin-bottom: 4px; font-weight: 600; }
    .field input, .field select {
      width: 100%;
      padding: 8px 10px;
      border: 1px solid var(--line);
      background: var(--paper);
      color: var(--ink);
      font-family: var(--font-mono);
      font-size: 12.5px;
    }
    .field input:focus, .field select:focus { outline: none; border-color: var(--ink); }

    .pipeline { list-style: none; padding: 0; margin: 16px 0 0; display: grid; gap: 0; border-top: 1px solid var(--ink); }
    .step-item {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 10px;
      padding: 10px 12px;
      background: var(--paper-2);
      border-bottom: 1px solid var(--line-subtle);
      font-size: 13px;
    }
    .step-title { font-weight: 600; color: var(--ink); }
    .step-detail { font-size: 12px; color: var(--secondary); margin-top: 2px; word-break: break-word; }
    .badge {
      flex: 0 0 auto;
      font-family: var(--font-mono);
      font-size: 10.5px;
      font-weight: 600;
      padding: 2px 8px;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      border: 1px solid var(--line);
    }
    .b-pass, .b-fixed { background: var(--accent-soft); color: var(--accent-ink); border-color: var(--accent-border); }
    .b-warn, .b-action_needed { background: var(--warn-soft); color: var(--warn); border-color: var(--warn-line); }
    .b-fail { background: var(--danger-soft); color: var(--danger); border-color: var(--danger-line); }

    details.drawer { background: var(--paper); border: 1px solid var(--line-subtle); padding: 14px 18px; }
    details.drawer > summary {
      cursor: pointer;
      font-weight: 600;
      font-size: 13.5px;
      color: var(--ink);
      list-style: none;
      display: flex;
      align-items: center;
      justify-content: space-between;
    }
    details.drawer > summary::-webkit-details-marker { display: none; }
    details.drawer > summary::after { content: '+'; font-family: var(--font-mono); font-size: 16px; color: var(--helper); }
    details.drawer[open] > summary::after { content: '-'; }
    .drawer-body { margin-top: 16px; display: grid; gap: 14px; }

    .subcard { background: var(--paper-2); border: 1px solid var(--line); padding: 14px 16px; min-width: 0; }
    .subcard h3 { margin: 0 0 8px; font-size: 13.5px; font-weight: 600; }
    .kv { font-size: 12.5px; margin: 0 0 6px; word-break: break-all; color: var(--secondary); }
    .kv strong { color: var(--ink); font-weight: 600; }
    code {
      font-family: var(--font-mono);
      font-size: 12px;
      background: var(--paper);
      padding: 2px 6px;
      border: 1px solid var(--line);
      color: var(--ink);
      word-break: break-all;
    }
    .doctor-grid { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
    .doc-pill {
      font-size: 11px;
      font-family: var(--font-mono);
      padding: 3px 8px;
      border: 1px solid var(--line);
      background: var(--paper);
      color: var(--secondary);
    }
    .doc-pass { color: var(--accent-ink); border-color: var(--accent-border); background: var(--accent-soft); }
    .doc-fail { color: var(--danger); border-color: var(--danger-line); background: var(--danger-soft); }

    .table-wrap { width: 100%; overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; border-top: 1px solid var(--ink); }
    th, td { text-align: left; padding: 8px 6px; border-bottom: 1px solid var(--line-subtle); vertical-align: top; word-break: break-word; font-variant-numeric: tabular-nums; }
    th { font-family: var(--font-mono); font-size: 10.5px; letter-spacing: 0.06em; text-transform: uppercase; color: var(--helper); font-weight: 500; }
    .tag-ok { color: var(--accent-ink); font-weight: 600; font-family: var(--font-mono); }
    .tag-blocked { color: var(--warn); font-weight: 600; font-family: var(--font-mono); }
    .tag-error { color: var(--danger); font-weight: 600; font-family: var(--font-mono); }

    .log-toolbar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 10px; }
    .filter-pills { display: flex; flex-wrap: wrap; gap: 6px; }
    .filter-pill { padding: 5px 10px; font-family: var(--font-mono); font-size: 11px; letter-spacing: 0.04em; text-transform: uppercase; background: var(--paper); color: var(--secondary); border: 1px solid var(--line); }
    .filter-pill.active { background: var(--ink); color: var(--paper); border-color: var(--ink); }
    .event-list { list-style: none; padding: 0; margin: 0; display: grid; gap: 6px; max-height: 240px; overflow-y: auto; }
    .event-item { background: var(--paper); border: 1px solid var(--line-subtle); border-left: 3px solid var(--line-strong); padding: 8px 10px; font-size: 12px; }
    .event-item.warn { border-left-color: var(--warn-solid); background: var(--warn-soft); }
    .event-item.error { border-left-color: var(--danger-line); background: var(--danger-soft); }
    .event-head { display: flex; justify-content: space-between; gap: 8px; font-family: var(--font-mono); font-size: 11px; color: var(--secondary); margin-bottom: 2px; }
    .event-msg { color: var(--ink); word-break: break-word; }
    .sys-log { margin: 0; padding: 10px 12px; background: var(--paper); border: 1px solid var(--line); font-family: var(--font-mono); font-size: 11.5px; line-height: 1.5; color: var(--body); max-height: 220px; overflow: auto; white-space: pre-wrap; word-break: break-all; }

    @media (max-width: 720px) {
      .meta-strip { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .chip:nth-child(3) { border-left: 0; }
      .chip:nth-child(n+3) { border-top: 1px solid var(--line-subtle); }
    }
    @media (max-width: 440px) {
      .meta-strip { grid-template-columns: 1fr; }
      .chip { border-left: 0; border-top: 1px solid var(--line-subtle); }
      .chip:first-child { border-top: 0; }
    }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div class="brand">
        <div class="mark">AC</div>
        <div>
          <span class="eyebrow" data-i18n="eyebrow">WINDOWS BRIDGE · LOCAL</span>
          <h1 data-i18n="title">Agent Continue · Windows 控制台</h1>
          <p class="sub" data-i18n="subtitle">OpenAI 官方托管隧道 · 26 工具 Windows / SSH / Computer Use MCP · 开机常驻自愈</p>
        </div>
      </div>
      <div class="header-right">
        <span id="statusPill" class="pill ok"><span class="dot"></span><span id="statusPillText">在线 · 26 工具就绪</span></span>
        <button id="themeToggle" class="lang-btn" type="button" aria-pressed="false">深色</button>
        <button id="langToggle" class="lang-btn" type="button">EN</button>
      </div>
    </header>

    <section class="hero">
      <div class="hero-head">
        <div>
          <h2 data-i18n="heroTitle">一键配置、体检与自愈</h2>
          <p class="hero-desc" data-i18n="heroDesc">自动检查运行环境，安装或升级官方 tunnel-client，配置 26 工具 MCP 与开机恢复任务，并运行 doctor 校验隧道健康。</p>
        </div>
      </div>

      <div class="meta-strip">
        <div class="chip"><strong data-i18n="chipMode">托管模式</strong><span id="tunnelMode">${escapeHtml(tunnelMode)}</span></div>
        <div class="chip"><strong data-i18n="chipProfile">官方配置</strong><span id="profileChip">${escapeHtml(openaiProfile)}</span></div>
        <div class="chip"><strong data-i18n="chipTools">MCP 工具</strong><span id="toolsChip">26</span></div>
        <div class="chip"><strong data-i18n="chipPersist">系统常驻</strong><span id="persistChip">Task Scheduler</span></div>
      </div>

      <div class="cta-row">
        <button id="oneClickBtn" class="primary" type="button" data-i18n="oneClickBtn">自动配置与自愈</button>
        <button id="copyPromptBtn" type="button" data-i18n="copyPromptBtn">复制 Dot 操控提示词</button>
        <button id="genPairBtn" type="button" data-i18n="genPairBtn">生成浏览器配对码 (3 分钟)</button>
        <button id="togglePauseBtn" type="button" data-i18n="pauseBtn">急停暂停</button>
        <button id="toggleCredBtn" class="ghost" type="button" data-i18n="editCredBtn">填写 / 更换密钥</button>
      </div>
      <div id="pairCodeBox" class="cred-box" hidden>
        <strong data-i18n="pairCodeTitle">一次性浏览器配对码（3 分钟内有效）：</strong>
        <code id="pairCodeVal"></code>
        <button id="copyPairCodeBtn" type="button" data-i18n="copyPairCodeBtn" style="margin-left:8px;padding:4px 10px;font-size:12px">复制配对码</button>
      </div>

      <div id="credBox" class="cred-box" hidden>
        <h3 data-i18n="credTitle">填写 OpenAI Tunnel ID 与 API Key</h3>
        <p class="cred-links">
          <a href="https://platform.openai.com/settings/organization/tunnels" target="_blank" rel="noopener noreferrer" data-i18n="linkTunnels">1. 查看或创建 Tunnel ID ↗</a> ·
          <a href="https://platform.openai.com/settings/organization/api-keys" target="_blank" rel="noopener noreferrer" data-i18n="linkKeys">2. 创建 OpenAI API Key ↗</a> ·
          <a href="https://chatgpt.com/plugins" target="_blank" rel="noopener noreferrer" data-i18n="linkPlugins">3. 在 ChatGPT Plugins 刷新绑定 ↗</a>
        </p>
        <div class="field-grid">
          <div class="field">
            <label for="tunnelIdInput" data-i18n="lblTunnelId">OpenAI Tunnel ID（必填）</label>
            <input id="tunnelIdInput" type="text" placeholder="tunnel_xxxxxxxxxxxxxxxx" autocomplete="off" spellcheck="false">
          </div>
          <div class="field">
            <label for="apiKeyInput" data-i18n="lblApiKey">OpenAI API Key（或 file:/env: 引用，仅本机受限权限保存）</label>
            <input id="apiKeyInput" type="password" placeholder="sk-... / file:C:/path/key.txt" autocomplete="off" spellcheck="false">
          </div>
        </div>
      </div>

      <div id="feedback" class="status-note" role="status" aria-live="polite"></div>
      <ul id="pipelineList" class="pipeline" hidden></ul>
    </section>

    <details id="advancedDrawer" class="drawer">
      <summary data-i18n="advancedTitle">高级选项、官方 Doctor 明细与审计日志</summary>
      <div class="drawer-body">
        <div class="subcard">
          <h3 id="publicTitleHeading">多助手公网 HTTPS 通道（Gemini / Claude / DeepSeek · Kimi · GLM · MiniMax）</h3>
          <p class="kv"><strong>Status:</strong> <span id="publicEndpointStatus">stopped</span> · <code><span id="publicMcpUrl">-</span></code></p>
          <p class="kv"><strong>Backup Failover:</strong> <span id="publicBackupStatus">stopped</span> · <code><span id="publicBackupUrl">-</span></code></p>
          <div class="field-grid">
            <div class="field">
              <label for="publicProviderSelect">Provider</label>
              <select id="publicProviderSelect">
                <option value="cloudflare-worker">Cloudflare Workers Relay (Permanent workers.dev URL)</option>
                <option value="cloudflare-quick">Cloudflare Quick Tunnel (trycloudflare.com · ephemeral)</option>
                <option value="cloudflare-named">Cloudflare Named Tunnel (Token + custom hostname)</option>
                <option value="tailscale-funnel">Tailscale Funnel (tailscale.ts.net)</option>
              </select>
            </div>
            <div class="field">
              <label for="publicHostnameInput">Custom Hostname / Worker URL</label>
              <input id="publicHostnameInput" type="text" placeholder="https://agent-continue-relay.subdomain.workers.dev or mcp.example.com" autocomplete="off" spellcheck="false">
            </div>
            <div class="field">
              <label for="publicTokenInput">Tunnel Token / Worker RELAY_SECRET</label>
              <input id="publicTokenInput" type="password" placeholder="Secret / Token (saved locally with ACL)" autocomplete="off" spellcheck="false">
            </div>
            <div class="field">
              <label for="backupProviderSelect">Standby / Auto-Failover Backup</label>
              <select id="backupProviderSelect">
                <option value="">None (Primary only)</option>
                <option value="cloudflare-quick">Auto-Failover Cloudflare Quick Tunnel (zero-quota standby)</option>
                <option value="tailscale-funnel">Dual-Active Tailscale Funnel (zero Cloudflare quota)</option>
                <option value="cloudflare-named">Dual-Active Cloudflare Named Tunnel (zero Workers quota)</option>
              </select>
            </div>
            <div class="field">
              <label for="backupHostnameInput">Backup Named Hostname (optional)</label>
              <input id="backupHostnameInput" type="text" placeholder="backup-mcp.example.com" autocomplete="off" spellcheck="false">
            </div>
            <div class="field">
              <label for="backupTokenInput">Backup Named Token (optional)</label>
              <input id="backupTokenInput" type="password" placeholder="Backup Tunnel Token (ACL protected)" autocomplete="off" spellcheck="false">
            </div>
          </div>
          <div class="cta-row" style="margin-top:10px">
            <button id="enablePublicBtn" type="button">Enable Public HTTPS MCP</button>
            <button id="disablePublicBtn" type="button">Disable Public Endpoint</button>
          </div>
        </div>
        <div class="subcard">
          <h3 data-i18n="docTitle">官方 tunnel-client doctor 检查项</h3>
          <p class="kv" id="tunnelDetail">${escapeHtml(tunnelDetail)}</p>
          <div id="doctorChecks" class="doctor-grid"><span class="kv" data-i18n="docEmpty">运行上方的自动配置与自愈后，此处会显示所有 doctor 检查项。</span></div>
        </div>

        <div class="subcard">
          <h3 data-i18n="oauthTitle">独立个人通道（Streamable HTTP + OAuth 2.1 PKCE）与安全护栏</h3>
          <p class="kv"><strong data-i18n="lblMcpUrl">MCP 地址:</strong> <code id="mcpUrl">${escapeHtml(mcpUrl)}</code></p>
          <p class="kv"><strong data-i18n="lblPin">OAuth 2.1 Operator PIN:</strong> <code id="pinValue">••••-••••-••••</code></p>
          <p class="kv"><strong data-i18n="lblScope">权限范围 / 敏感保护 / 调用统计:</strong> <span id="accessScope">Full current-user access</span> · <span id="sensitiveGuard">Enabled</span> · <span id="callStats">0 / 0</span></p>
          <div id="clientsList" class="kv">No external OAuth clients authorized yet.</div>
          <div class="cta-row" style="margin-top:10px">
            <button id="copyUrlBtn" type="button" data-i18n="copyUrlBtn">复制 MCP URL</button>
            <button id="togglePinBtn" type="button" data-i18n="revealPinBtn">显示 PIN</button>
            <button id="copyPinBtn" type="button" data-i18n="copyPinBtn">复制 PIN</button>
            <button id="rotatePinBtn" type="button" data-i18n="rotatePinBtn">轮换 PIN</button>
            <button id="revokeAllBtn" class="danger" type="button" data-i18n="revokeBtn">撤销全部 OAuth 会话</button>
          </div>
        </div>

        <div class="subcard">
          <div class="log-toolbar">
            <h3 style="margin:0" data-i18n="runtimeLogTitle">运行遥测与全链路诊断日志（已脱敏）</h3>
            <div class="cta-row">
              <button id="refreshLogsBtn" class="ghost" type="button" data-i18n="refreshLogsBtn">刷新日志</button>
              <button id="copyDiagMdBtn" class="ghost" type="button" data-i18n="copyDiagMdBtn">复制诊断摘要 (MD)</button>
              <button id="exportDiagJsonBtn" class="ghost" type="button" data-i18n="exportDiagJsonBtn">导出诊断 JSON</button>
            </div>
          </div>
          <div id="runtimeStrip" class="meta-strip" style="margin:8px 0 12px">
            <div class="chip"><strong>Node</strong><span id="rtNode">--</span></div>
            <div class="chip"><strong>PID</strong><span id="rtPid">--</span></div>
            <div class="chip"><strong data-i18n="chipUptime">运行时长</strong><span id="rtUptime">--</span></div>
            <div class="chip"><strong data-i18n="chipAlerts">告警 / 错误</strong><span id="rtAlerts">0 / 0</span></div>
          </div>
          <div class="log-toolbar">
            <div class="filter-pills">
              <button id="logFilterAll" class="filter-pill active" type="button" data-i18n="filterAll">全部事件</button>
              <button id="logFilterWarn" class="filter-pill" type="button" data-i18n="filterWarn">仅告警与错误</button>
            </div>
            <span id="logFileMetaNote" class="kv" style="margin:0"></span>
          </div>
          <h3 style="margin-top:8px" data-i18n="eventsTitle">后台自愈与桥接事件</h3>
          <ol id="eventsList" class="event-list">
            <li class="event-item" data-i18n="eventsEmpty">暂无后台事件记录。</li>
          </ol>
          <h3 style="margin-top:12px" data-i18n="sysLogTitle">安装与守护进程日志（install.log · daemon.log）</h3>
          <pre id="sysLogPre" class="sys-log">--</pre>
        </div>

        <div class="subcard">
          <h3 data-i18n="auditTitle">最近工具调用审计（已脱敏）</h3>
          <div class="table-wrap">
            <table>
              <thead>
                <tr><th>Time</th><th>Principal</th><th>Tool</th><th>Outcome</th><th>Summary</th></tr>
              </thead>
              <tbody id="auditBody">
                <tr><td colspan="5">No tool calls recorded yet.</td></tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </details>
  </div>

  <script nonce="${escapeHtml(nonce)}">
    const LOCAL_TOKEN = ${safeInlineJson(localControlToken)};
    const DOT_PROMPT = ${safeInlineJson(promptText)};
    let currentStatus = null;
    let currentLogs = null;
    let logLevelFilter = 'all';
    let pinVisible = false;
    let userSelectedProvider = false;
    let userSelectedBackup = false;
    let uiTheme = 'system';
    let lang = (navigator.language || '').toLowerCase().startsWith('zh') ? 'zh' : 'en';

    const I18N = {
      zh: {
        eyebrow: '本机控制桥 · WINDOWS',
        title: 'Agent Continue · Windows 控制台',
        subtitle: 'OpenAI 官方托管隧道 · 26 工具 Windows / SSH / Computer Use MCP · 开机常驻自愈',
        heroTitle: '一键配置、体检与自愈',
        heroDesc: '自动检查运行环境，安装或升级官方 tunnel-client，配置 26 工具 MCP 与开机恢复任务，并运行 doctor 校验隧道健康。',
        chipMode: '托管模式', chipProfile: '官方配置', chipTools: 'MCP 工具', chipPersist: '系统常驻',
        oneClickBtn: '自动配置与自愈',
        oneClickBusy: '正在检测环境、运行官方 doctor 并修复隧道…',
        copyPromptBtn: '复制 Dot 操控提示词',
        genPairBtn: '生成浏览器配对码 (3 分钟)',
        pairCodeTitle: '一次性浏览器配对码（3 分钟内有效）：',
        copyPairCodeBtn: '复制配对码',
        pauseBtn: '急停暂停', resumeBtn: '恢复远程访问',
        editCredBtn: '填写 / 更换密钥',
        credTitle: '填写 OpenAI Tunnel ID 与 API Key',
        linkTunnels: '1. 查看或创建 Tunnel ID ↗',
        linkKeys: '2. 创建 OpenAI API Key ↗',
        linkPlugins: '3. 在 ChatGPT Plugins 刷新绑定 ↗',
        lblTunnelId: 'OpenAI Tunnel ID（必填）',
        lblApiKey: 'OpenAI API Key（或 file:/env: 引用，仅本机受限权限保存）',
        advancedTitle: '高级选项、官方 Doctor 明细与审计日志',
        docTitle: '官方 tunnel-client doctor 检查项',
        docEmpty: '运行上方的自动配置与自愈后，此处会显示所有 doctor 检查项。',
        oauthTitle: '独立个人通道（Streamable HTTP + OAuth 2.1 PKCE）与安全护栏',
        lblMcpUrl: 'MCP 地址:', lblPin: 'OAuth 2.1 Operator PIN:',
        lblScope: '权限范围 / 敏感保护 / 调用统计:',
        copyUrlBtn: '复制 MCP URL', revealPinBtn: '显示 PIN', hidePinBtn: '隐藏 PIN',
        copyPinBtn: '复制 PIN', rotatePinBtn: '轮换 PIN', revokeBtn: '撤销全部 OAuth 会话',
        auditTitle: '最近工具调用审计（已脱敏）',
        runtimeLogTitle: '运行遥测与全链路诊断日志（已脱敏）',
        refreshLogsBtn: '刷新日志',
        copyDiagMdBtn: '复制诊断摘要 (MD)',
        exportDiagJsonBtn: '导出诊断 JSON',
        chipUptime: '运行时长',
        chipAlerts: '告警 / 错误',
        filterAll: '全部事件',
        filterWarn: '仅告警与错误',
        eventsTitle: '后台自愈与桥接事件',
        eventsEmpty: '当前筛选下暂无事件记录。',
        sysLogTitle: '安装与守护进程日志（install.log · daemon.log）',
        sysLogEmpty: '暂无 install.log 或 daemon.log 日志。',
        onlinePill: '在线 · 26 工具就绪', pausedPill: '已暂停（急停生效）', needInputPill: '待填入 Tunnel ID & Key',
        langNext: 'EN',
        themeToDark: '深色',
        themeToLight: '浅色',
      },
      en: {
        eyebrow: 'LOCAL BRIDGE · WINDOWS',
        title: 'Agent Continue · Windows Control Center',
        subtitle: 'OpenAI Official Tunnel · 26-Tool Windows / SSH / Computer Use MCP · Reboot Watchdog',
        heroTitle: 'One-Click Setup, Doctor & Auto-Heal',
        heroDesc: 'Verifies the environment, installs or updates tunnel-client, configures the 26-tool MCP and startup task, and runs official doctor checks.',
        chipMode: 'Mode', chipProfile: 'Profile', chipTools: 'MCP Tools', chipPersist: 'OS Service',
        oneClickBtn: 'Run Auto-Setup & Heal',
        oneClickBusy: 'Checking environment, running official doctor and auto-heal...',
        copyPromptBtn: 'Copy Dot Prompt',
        genPairBtn: 'Generate Browser Pair Code (3 min)',
        pairCodeTitle: 'One-time browser pair code (expires in 3 min):',
        copyPairCodeBtn: 'Copy Pair Code',
        pauseBtn: 'Pause (Kill Switch)', resumeBtn: 'Resume Access',
        editCredBtn: 'Edit Tunnel ID / Key',
        credTitle: 'Enter OpenAI Tunnel ID & API Key',
        linkTunnels: '1. OpenAI Tunnels ↗',
        linkKeys: '2. OpenAI API Keys ↗',
        linkPlugins: '3. Refresh ChatGPT Plugins ↗',
        lblTunnelId: 'OpenAI Tunnel ID (required)',
        lblApiKey: 'OpenAI API Key (or file:/env: ref — saved locally with user-only ACL)',
        advancedTitle: 'Advanced Options, Official Doctor Details & Audit Log',
        docTitle: 'Official tunnel-client doctor checks',
        docEmpty: 'Run Auto-Setup & Heal above to inspect every official doctor check.',
        oauthTitle: 'Personal Direct Channel (Streamable HTTP + OAuth 2.1 PKCE) & Guardrails',
        lblMcpUrl: 'MCP Endpoint:', lblPin: 'OAuth 2.1 Operator PIN:',
        lblScope: 'Scope / Sensitive Guard / Calls:',
        copyUrlBtn: 'Copy MCP URL', revealPinBtn: 'Reveal PIN', hidePinBtn: 'Hide PIN',
        copyPinBtn: 'Copy PIN', rotatePinBtn: 'Rotate PIN', revokeBtn: 'Revoke All OAuth Sessions',
        auditTitle: 'Recent Tool Audit Log (Sanitized)',
        runtimeLogTitle: 'Runtime Telemetry & Diagnostic Logs (Sanitized)',
        refreshLogsBtn: 'Refresh Logs',
        copyDiagMdBtn: 'Copy Diagnostics (MD)',
        exportDiagJsonBtn: 'Export Diagnostics JSON',
        chipUptime: 'Uptime',
        chipAlerts: 'Warn / Error',
        filterAll: 'All Events',
        filterWarn: 'Warn & Error',
        eventsTitle: 'Bridge & Auto-Heal Events',
        eventsEmpty: 'No events matching the current filter.',
        sysLogTitle: 'Install & Daemon Log Tail (install.log · daemon.log)',
        sysLogEmpty: 'No install.log or daemon.log lines recorded yet.',
        onlinePill: 'Online · 26 Tools Ready', pausedPill: 'Paused (Kill Switch)', needInputPill: 'Needs Tunnel ID & Key',
        langNext: '中文',
        themeToDark: 'Dark',
        themeToLight: 'Light',
      },
    };

    function t(key) { return (I18N[lang] && I18N[lang][key]) || I18N.en[key] || key; }

    function resolveEffectiveDark() {
      if (uiTheme === 'dark') return true;
      if (uiTheme === 'light') return false;
      return Boolean(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
    }

    function applyTheme() {
      const root = document.documentElement;
      if (uiTheme === 'dark' || uiTheme === 'light') {
        root.dataset.theme = uiTheme;
      } else {
        delete root.dataset.theme;
      }
      const dark = resolveEffectiveDark();
      const btn = document.getElementById('themeToggle');
      if (btn) {
        btn.textContent = dark ? t('themeToLight') : t('themeToDark');
        btn.setAttribute('aria-pressed', dark ? 'true' : 'false');
      }
    }

    function applyLocale() {
      document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
      for (const el of document.querySelectorAll('[data-i18n]')) {
        const key = el.getAttribute('data-i18n');
        if (key && I18N[lang][key]) el.textContent = I18N[lang][key];
      }
      document.getElementById('langToggle').textContent = t('langNext');
      document.getElementById('togglePinBtn').textContent = pinVisible ? t('hidePinBtn') : t('revealPinBtn');
      applyTheme();
      if (currentStatus) renderStatus(currentStatus);
      if (currentLogs) renderLogsSection(currentLogs);
    }

    async function api(method, path, payload) {
      const opts = { method, headers: { 'X-Bridge-Local-Token': LOCAL_TOKEN } };
      if (payload !== undefined) {
        opts.headers['Content-Type'] = 'application/json';
        opts.body = JSON.stringify(payload);
      }
      const res = await fetch(path, opts);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
      return data;
    }

    function setFeedback(msg) { document.getElementById('feedback').textContent = msg; }

    async function copyText(text, label) {
      try {
        await navigator.clipboard.writeText(text);
        setFeedback((lang === 'zh' ? '已复制到剪贴板：' : 'Copied to clipboard: ') + label);
      } catch {
        setFeedback(lang === 'zh' ? '无法访问剪贴板，请手动复制。' : 'Clipboard unavailable; copy manually.');
      }
    }

    function renderOneClick(oc) {
      if (!oc) return;
      const list = document.getElementById('pipelineList');
      list.hidden = false;
      list.replaceChildren();
      for (const step of (oc.steps || [])) {
        const li = document.createElement('li');
        li.className = 'step-item';
        const left = document.createElement('div');
        const titleEl = document.createElement('div');
        titleEl.className = 'step-title';
        titleEl.textContent = lang === 'zh' ? (step.titleZh || step.title) : step.title;
        const detailEl = document.createElement('div');
        detailEl.className = 'step-detail';
        detailEl.textContent = String(step.detail || '');
        left.append(titleEl, detailEl);
        const badge = document.createElement('span');
        const allowedStatus = ['pass', 'fixed', 'warn', 'action_needed', 'fail'].includes(step.status) ? step.status : 'pass';
        badge.className = 'badge b-' + allowedStatus;
        badge.textContent = String(step.status || '');
        li.append(left, badge);
        list.append(li);
      }

      if (oc.doctor && Array.isArray(oc.doctor.checks) && oc.doctor.checks.length) {
        const docEl = document.getElementById('doctorChecks');
        docEl.replaceChildren();
        for (const c of oc.doctor.checks) {
          const span = document.createElement('span');
          const cls = (c.status === 'PASS' || c.status === 'OK') ? 'doc-pass' : (c.status === 'FAIL' ? 'doc-fail' : '');
          span.className = cls ? ('doc-pill ' + cls) : 'doc-pill';
          span.textContent = String(c.id || 'unknown') + ': ' + String(c.status || 'UNKNOWN');
          docEl.append(span);
        }
      }
      if (oc.needsInput) {
        document.getElementById('credBox').hidden = false;
      }
      if (oc.summary || oc.summaryZh) {
        const cur = document.getElementById('feedback').textContent;
        if (!cur || cur.includes('All green') || cur.includes('全部就绪') || cur.includes('One-click')) {
          setFeedback(lang === 'zh' ? (oc.summaryZh || oc.summary) : (oc.summary || oc.summaryZh));
        }
      }
    }

    function renderStatus(status) {
      const pill = document.getElementById('statusPill');
      const pillText = document.getElementById('statusPillText');
      const pauseBtn = document.getElementById('togglePauseBtn');
      const prof = status.officialProfile || {};
      const activeCount = status.capabilities?.activeTools ?? (status.security?.computerUseEnabled === false ? 18 : 26);

      if (status.security.paused) {
        pill.className = 'pill paused';
        pillText.textContent = t('pausedPill');
        pauseBtn.textContent = t('resumeBtn');
      } else if (status.tunnelMode === 'openai' && !prof.valid) {
        pill.className = 'pill warn';
        pillText.textContent = t('needInputPill');
        pauseBtn.textContent = t('pauseBtn');
        document.getElementById('credBox').hidden = false;
      } else {
        pill.className = 'pill ok';
        pillText.textContent = lang === 'zh'
          ? ('在线 · ' + activeCount + ' 工具就绪')
          : ('Online · ' + activeCount + ' Tools Ready');
        pauseBtn.textContent = t('pauseBtn');
      }

      document.getElementById('tunnelMode').textContent = status.tunnelMode === 'openai'
        ? (lang === 'zh' ? 'OpenAI 官方托管' : 'OpenAI Official')
        : status.tunnelMode;
      document.getElementById('profileChip').textContent = prof.tunnelId
        ? (prof.alias + ' (' + prof.tunnelId.slice(0, 14) + '…)')
        : (prof.alias || 'private-research');
      document.getElementById('toolsChip').textContent = String(status.capabilities?.activeTools ?? 26);
      document.getElementById('mcpUrl').textContent = status.mcpUrl;
      document.getElementById('tunnelDetail').textContent = status.tunnelDetail || '';
      document.getElementById('pinValue').textContent = pinVisible ? status.operatorPin : '••••-••••-••••';
      document.getElementById('accessScope').textContent = status.security.fullAccess
        ? 'Full current-user access'
        : ('Workspace allowlist (' + status.security.workspaceRoots.length + ' roots)');
      document.getElementById('sensitiveGuard').textContent = status.security.protectSensitivePaths ? 'Enabled' : 'Disabled';
      document.getElementById('callStats').textContent = status.security.totalCalls + ' / ' + status.security.blockedCalls;

      const clientsEl = document.getElementById('clientsList');
      clientsEl.replaceChildren();
      if (!status.clients.length) {
        clientsEl.textContent = lang === 'zh' ? '暂无已授权的外部 OAuth 客户端。' : 'No external OAuth clients authorized yet.';
      } else {
        for (const c of status.clients) {
          const row = document.createElement('div');
          const strong = document.createElement('strong');
          strong.textContent = String(c.clientName || 'Client');
          row.append(strong, document.createTextNode(' (' + String(c.activeTokens || 0) + ' active token(s))'));
          clientsEl.append(row);
        }
      }
      if (status.oneClick) renderOneClick(status.oneClick);
      const pe = status.publicEndpoint || {};
      const peTitleEl = document.getElementById('publicTitleHeading');
      if (peTitleEl) {
        peTitleEl.textContent = lang === 'zh'
          ? '多助手公网 HTTPS 通道（Gemini / Claude / DeepSeek · Kimi · GLM · MiniMax）'
          : 'Multi-Assistant Public HTTPS Endpoint (Gemini / Claude / DeepSeek · Kimi · GLM · MiniMax)';
      }
      const peStatusEl = document.getElementById('publicEndpointStatus');
      const peUrlEl = document.getElementById('publicMcpUrl');
      const peSelect = document.getElementById('publicProviderSelect');
      const bkStatusEl = document.getElementById('publicBackupStatus');
      const bkUrlEl = document.getElementById('publicBackupUrl');
      const bkSelect = document.getElementById('backupProviderSelect');
      const bk = pe.backup || {};
      if (peStatusEl) peStatusEl.textContent = (pe.enabled ? (pe.state || 'starting') : (pe.state === 'error' ? 'error' : 'stopped')) + (pe.error ? (' · ' + pe.error) : '');
      if (peUrlEl) peUrlEl.textContent = pe.mcpUrl || (lang === 'zh' ? '未启用（需为 Gemini / Claude 开启公网 HTTPS）' : 'Disabled (enable for Gemini / Claude)');
      if (peSelect && pe.provider && !userSelectedProvider && peSelect !== document.activeElement) peSelect.value = pe.provider;
      if (bkStatusEl) bkStatusEl.textContent = (bk.enabled ? (bk.state || 'standby') : 'stopped') + (bk.activeFailover ? ' [FAILOVER ACTIVE]' : '') + (bk.error ? (' · ' + bk.error) : '');
      if (bkUrlEl) bkUrlEl.textContent = bk.mcpUrl || (bk.enabled && bk.provider ? (bk.provider + ' (' + (bk.state || 'standby') + ')') : '-');
      if (bkSelect && !userSelectedBackup && bkSelect !== document.activeElement) bkSelect.value = bk.enabled ? (bk.provider || '') : '';
    }

    function renderLogsSection(logsData) {
      if (!logsData || !logsData.ok) return;
      const rt = logsData.runtime || {};
      const sum = logsData.summary || {};
      document.getElementById('rtNode').textContent = String(rt.nodeVersion || '--');
      document.getElementById('rtPid').textContent = rt.pid ? String(rt.pid) : '--';
      document.getElementById('rtUptime').textContent = typeof rt.uptimeSec === 'number' ? (rt.uptimeSec + 's') : '--';
      document.getElementById('rtAlerts').textContent = String(sum.warnCount || 0) + ' / ' + String(sum.errorCount || 0);

      const lf = rt.logFiles || {};
      const metaParts = [];
      for (const label of ['events', 'install', 'daemon', 'tray', 'audit']) {
        if (lf[label] && lf[label].exists) metaParts.push(label + ':' + lf[label].bytes + 'B');
      }
      document.getElementById('logFileMetaNote').textContent = metaParts.join(' · ');

      document.getElementById('logFilterAll').classList.toggle('active', logLevelFilter === 'all');
      document.getElementById('logFilterWarn').classList.toggle('active', logLevelFilter === 'warn');

      const eventsEl = document.getElementById('eventsList');
      eventsEl.replaceChildren();
      const rawEvents = Array.isArray(logsData.events) ? logsData.events : [];
      const shownEvents = (logLevelFilter === 'warn'
        ? rawEvents.filter(ev => ev.level === 'warn' || ev.level === 'error')
        : rawEvents).slice(-100).reverse();
      if (!shownEvents.length) {
        const li = document.createElement('li');
        li.className = 'event-item';
        li.textContent = t('eventsEmpty');
        eventsEl.append(li);
      } else {
        for (const ev of shownEvents) {
          const li = document.createElement('li');
          li.className = 'event-item' + (ev.level === 'error' ? ' error' : (ev.level === 'warn' ? ' warn' : ''));
          const head = document.createElement('div');
          head.className = 'event-head';
          const left = document.createElement('span');
          left.textContent = '[' + String(ev.category || 'heal') + '] ' + String(ev.code || 'event');
          const right = document.createElement('span');
          right.textContent = String(ev.at || '').slice(11, 19);
          head.append(left, right);
          const msg = document.createElement('div');
          msg.className = 'event-msg';
          msg.textContent = String(ev.message || '') + (ev.detail ? (' — ' + String(ev.detail)) : '');
          li.append(head, msg);
          eventsEl.append(li);
        }
      }

      const installLines = Array.isArray(logsData.installLog) ? logsData.installLog : [];
      const daemonLines = Array.isArray(logsData.daemonLog) ? logsData.daemonLog : [];
      const mergedSys = [];
      for (const l of installLines.slice(-30)) mergedSys.push('[install] ' + l);
      for (const l of daemonLines.slice(-30)) mergedSys.push('[daemon] ' + l);
      document.getElementById('sysLogPre').textContent = mergedSys.length ? mergedSys.join('\\n') : t('sysLogEmpty');

      if (logsData.doctor && Array.isArray(logsData.doctor.checks) && logsData.doctor.checks.length) {
        const docEl = document.getElementById('doctorChecks');
        docEl.replaceChildren();
        for (const c of logsData.doctor.checks) {
          const span = document.createElement('span');
          const cls = (c.status === 'PASS' || c.status === 'OK') ? 'doc-pass' : (c.status === 'FAIL' ? 'doc-fail' : '');
          span.className = cls ? ('doc-pill ' + cls) : 'doc-pill';
          span.textContent = String(c.id || 'unknown') + ': ' + String(c.status || 'UNKNOWN');
          docEl.append(span);
        }
      }

      const tbody = document.getElementById('auditBody');
      tbody.replaceChildren();
      const rawAudit = Array.isArray(logsData.audit) ? logsData.audit : [];
      const shownAudit = logLevelFilter === 'warn'
        ? rawAudit.filter(a => a.outcome === 'error' || a.outcome === 'blocked' || a.allowed === false)
        : rawAudit;
      if (!shownAudit.length) {
        const tr = document.createElement('tr');
        const td = document.createElement('td');
        td.colSpan = 5;
        td.textContent = 'No tool calls recorded yet.';
        tr.append(td);
        tbody.append(tr);
      } else {
        for (const e of shownAudit) {
          const tr = document.createElement('tr');
          const tdTime = document.createElement('td');
          tdTime.textContent = String(e.at || '').slice(11, 19);
          const tdPrincipal = document.createElement('td');
          tdPrincipal.textContent = String(e.principal || '');
          const tdTool = document.createElement('td');
          const codeEl = document.createElement('code');
          codeEl.textContent = String(e.tool || '');
          tdTool.append(codeEl);
          const tdOutcome = document.createElement('td');
          tdOutcome.className = e.outcome === 'ok' ? 'tag-ok' : (e.outcome === 'blocked' ? 'tag-blocked' : 'tag-error');
          tdOutcome.textContent = String(e.outcome || '');
          const tdSummary = document.createElement('td');
          tdSummary.textContent = String(e.summary || e.reason || '');
          tr.append(tdTime, tdPrincipal, tdTool, tdOutcome, tdSummary);
          tbody.append(tr);
        }
      }
    }

    function buildDiagSummaryText(logsData) {
      const d = logsData || currentLogs || {};
      const s = currentStatus || {};
      const lines = [
        'Agent Continue Bridge Diagnostics v' + String(d.version || s.version || '5.2.0'),
        'Generated: ' + String(d.generatedAt || new Date().toISOString()),
        'Mode: ' + String(d.tunnelMode || s.tunnelMode || '--') + ' | Ready: ' + String(Boolean(d.tunnelHealth?.ready ?? s.tunnelHealth?.ready)),
        'Runtime: Node ' + String(d.runtime?.nodeVersion || '--') + ' · PID ' + String(d.runtime?.pid || '--') + ' · Uptime ' + String(d.runtime?.uptimeSec ?? '--') + 's',
        'Summary: events=' + String(d.summary?.eventTotal ?? 0) + ', warn=' + String(d.summary?.warnCount ?? 0) + ', error=' + String(d.summary?.errorCount ?? 0) + ', audit=' + String(d.summary?.auditTotal ?? 0),
        '',
        'Recent Warn/Error or Latest Events:',
      ];
      const evs = (Array.isArray(d.events) ? d.events : []).slice(-12);
      for (const ev of evs) {
        lines.push('- [' + String(ev.level || 'info') + '][' + String(ev.category || '') + '] ' + String(ev.code || '') + ': ' + String(ev.message || ''));
      }
      const sysLines = [
        ...(Array.isArray(d.installLog) ? d.installLog.slice(-6).map(x => '[install] ' + x) : []),
        ...(Array.isArray(d.daemonLog) ? d.daemonLog.slice(-6).map(x => '[daemon] ' + x) : []),
      ];
      if (sysLines.length) {
        lines.push('', 'Install & Daemon Log Tail:');
        for (const l of sysLines) lines.push(l);
      }
      return lines.join('\\n');
    }

    async function refresh() {
      try {
        const [status, logsData] = await Promise.all([api('GET', '/api/status'), api('GET', '/api/logs?limit=150')]);
        currentStatus = status;
        currentLogs = logsData;
        renderStatus(status);
        renderLogsSection(logsData);
      } catch (err) {
        setFeedback('Refresh error: ' + err.message);
      }
    }

    document.getElementById('logFilterAll').addEventListener('click', () => {
      logLevelFilter = 'all';
      if (currentLogs) renderLogsSection(currentLogs);
    });
    document.getElementById('logFilterWarn').addEventListener('click', () => {
      logLevelFilter = 'warn';
      if (currentLogs) renderLogsSection(currentLogs);
    });
    document.getElementById('refreshLogsBtn').addEventListener('click', () => {
      void refresh();
    });
    document.getElementById('copyDiagMdBtn').addEventListener('click', () => {
      void copyText(buildDiagSummaryText(currentLogs), 'Diagnostics');
    });
    document.getElementById('exportDiagJsonBtn').addEventListener('click', async () => {
      try {
        const logsData = await api('GET', '/api/logs?limit=250');
        const blob = new Blob([JSON.stringify(logsData, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'agent-continue-bridge-diagnostics.json';
        document.body.append(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        setFeedback(lang === 'zh' ? '已导出脱敏诊断 JSON。' : 'Exported sanitized diagnostics JSON.');
      } catch (err) {
        setFeedback('Export error: ' + err.message);
      }
    });

    document.getElementById('oneClickBtn').addEventListener('click', async () => {
      const btn = document.getElementById('oneClickBtn');
      btn.disabled = true;
      btn.textContent = t('oneClickBusy');
      setFeedback(t('oneClickBusy'));
      try {
        const tunnelId = document.getElementById('tunnelIdInput').value.trim();
        const apiKey = document.getElementById('apiKeyInput').value.trim();
        const result = await api('POST', '/api/one-click', { tunnelId, apiKey });
        document.getElementById('apiKeyInput').value = '';
        renderOneClick(result);
        setFeedback((lang === 'zh' ? (result.summaryZh || result.summary) : result.summary) || (result.ok ? 'All green.' : 'Needs attention.'));
        if (result.ok) document.getElementById('credBox').hidden = true;
        await refresh();
      } catch (err) {
        setFeedback((lang === 'zh' ? '一键自愈出错：' : 'One-click error: ') + err.message);
      } finally {
        btn.disabled = false;
        btn.textContent = t('oneClickBtn');
      }
    });

    document.getElementById('toggleCredBtn').addEventListener('click', () => {
      const box = document.getElementById('credBox');
      box.hidden = !box.hidden;
    });
    document.getElementById('themeToggle').addEventListener('click', () => {
      uiTheme = resolveEffectiveDark() ? 'light' : 'dark';
      applyTheme();
    });
    document.getElementById('langToggle').addEventListener('click', () => {
      lang = lang === 'zh' ? 'en' : 'zh';
      applyLocale();
    });
    document.getElementById('publicProviderSelect').addEventListener('change', () => {
      userSelectedProvider = true;
    });
    document.getElementById('backupProviderSelect').addEventListener('change', () => {
      userSelectedBackup = true;
    });
    document.getElementById('enablePublicBtn').addEventListener('click', async () => {
      try {
        const provider = document.getElementById('publicProviderSelect').value;
        const hostOrUrl = document.getElementById('publicHostnameInput').value.trim();
        const secretOrToken = document.getElementById('publicTokenInput').value.trim();
        const backupProvider = document.getElementById('backupProviderSelect').value;
        const backupHostname = document.getElementById('backupHostnameInput').value.trim();
        const backupCloudflareToken = document.getElementById('backupTokenInput').value.trim();
        const payload = provider === 'cloudflare-worker'
          ? { enabled: true, provider, relayUrl: hostOrUrl, relaySecret: secretOrToken, backupProvider, backupHostname, backupCloudflareToken }
          : { enabled: true, provider, hostname: hostOrUrl, cloudflareToken: secretOrToken, backupProvider, backupHostname, backupCloudflareToken };
        const res = await api('POST', '/api/public-endpoint', payload);
        userSelectedProvider = false;
        userSelectedBackup = false;
        setFeedback('Public HTTPS MCP: ' + (res.publicEndpoint?.mcpUrl || res.publicEndpoint?.state || 'enabled'));
        await refresh();
      } catch (err) {
        setFeedback('Public endpoint error: ' + err.message);
      } finally {
        document.getElementById('publicTokenInput').value = '';
        document.getElementById('backupTokenInput').value = '';
      }
    });
    document.getElementById('disablePublicBtn').addEventListener('click', async () => {
      try {
        await api('POST', '/api/public-endpoint', { enabled: false });
        userSelectedProvider = false;
        userSelectedBackup = false;
        setFeedback('Public HTTPS MCP stopped.');
        await refresh();
      } catch (err) {
        setFeedback('Disable error: ' + err.message);
      } finally {
        document.getElementById('publicTokenInput').value = '';
        document.getElementById('backupTokenInput').value = '';
      }
    });
    document.getElementById('togglePauseBtn').addEventListener('click', async () => {
      const nextPath = currentStatus?.security?.paused ? '/api/resume' : '/api/pause';
      await api('POST', nextPath);
      setFeedback(nextPath === '/api/pause'
        ? (lang === 'zh' ? '已急停暂停，所有远程工具调用均被拦截。' : 'Bridge paused. All remote tool calls blocked.')
        : (lang === 'zh' ? '已恢复远程访问。' : 'Bridge resumed.'));
      await refresh();
    });
    document.getElementById('copyUrlBtn').addEventListener('click', () => copyText(currentStatus?.mcpUrl || '', 'MCP URL'));
    document.getElementById('togglePinBtn').addEventListener('click', () => {
      pinVisible = !pinVisible;
      document.getElementById('togglePinBtn').textContent = pinVisible ? t('hidePinBtn') : t('revealPinBtn');
      if (currentStatus) document.getElementById('pinValue').textContent = pinVisible ? currentStatus.operatorPin : '••••-••••-••••';
    });
    document.getElementById('copyPinBtn').addEventListener('click', () => copyText(currentStatus?.operatorPin || '', 'Operator PIN'));
    document.getElementById('copyPromptBtn').addEventListener('click', () => copyText((lang === 'zh' ? currentStatus?.dotPromptZh : currentStatus?.dotPrompt) || DOT_PROMPT, 'Dot prompt'));
    document.getElementById('genPairBtn').addEventListener('click', async () => {
      try {
        const out = await api('POST', '/api/open-pairing');
        document.getElementById('pairCodeVal').textContent = String(out.pairCode || '');
        document.getElementById('pairCodeBox').hidden = false;
        setFeedback(lang === 'zh' ? '已生成 3 分钟有效的一次性浏览器配对码。' : 'Generated one-time browser pairing code (valid 3 min).');
      } catch (err) {
        setFeedback('Pairing error: ' + err.message);
      }
    });
    document.getElementById('copyPairCodeBtn').addEventListener('click', () => copyText(document.getElementById('pairCodeVal').textContent || '', 'Pair Code'));
    document.getElementById('rotatePinBtn').addEventListener('click', async () => {
      await api('POST', '/api/rotate-pin');
      setFeedback(lang === 'zh' ? 'Operator PIN 已轮换。' : 'Operator PIN rotated.');
      await refresh();
    });
    document.getElementById('revokeAllBtn').addEventListener('click', async () => {
      document.getElementById('publicTokenInput').value = '';
      document.getElementById('backupTokenInput').value = '';
      await api('POST', '/api/revoke-all');
      setFeedback(lang === 'zh' ? '已撤销全部 OAuth 会话。' : 'All OAuth tokens revoked.');
      await refresh();
    });

    applyLocale();
    refresh();
    setInterval(refresh, 5000);
  </script>
</body>
</html>`;
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://127.0.0.1:${boundPort}`);
      const pathname = url.pathname;

      // Extension Pairing & Control Endpoints (strict loopback + allowlisted chrome-extension:// Origin only)
      if (pathname === '/ext' || pathname.startsWith('/ext/')) {
        if (!isStrictlyLocalRequest(req)) {
          return sendJson(res, 403, { ok: false, error: 'local_operator_only' });
        }
        const reqOrigin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
        const isPairingBootstrap = pathname === '/ext/hello' || pathname === '/ext/pair';
        const originAllowed = isPairingBootstrap
          ? extPairing.isAllowedPairingOrigin(reqOrigin)
          : extPairing.isAllowedOrigin(reqOrigin);
        if (!originAllowed) {
          return sendJson(res, 403, { ok: false, error: 'extension_origin_not_allowed' });
        }
        const extCors = buildExtCorsHeaders(reqOrigin);
        if (req.method === 'OPTIONS') {
          res.writeHead(204, extCors);
          res.end();
          return;
        }
        if (req.method === 'GET' && pathname === '/ext/hello') {
          const hello = extPairing.getHelloState();
          return sendJson(res, 200, {
            bridge: true,
            version: options.version ?? BRIDGE_VERSION,
            paired: hello.paired,
            pairingOpen: hello.pairingOpen,
            port: boundPort,
          }, extCors);
        }
        if (req.method === 'POST' && pathname === '/ext/pair') {
          let body = {};
          try {
            const raw = await readBody(req, 16384);
            if (raw && raw.trim()) body = JSON.parse(raw);
          } catch {
            return sendJson(res, 400, { ok: false, error: 'invalid_json_body' }, extCors);
          }
          const result = extPairing.pair(body?.pairCode, reqOrigin);
          if (!result.ok) {
            eventLog.record({ level: 'warn', category: 'pairing', code: 'pairing_failed', message: 'Extension pairing attempt rejected.' });
            return sendJson(res, 403, { ok: false, error: result.error || 'invalid_or_expired_pair_code' }, extCors);
          }
          eventLog.record({ level: 'info', category: 'pairing', code: 'pairing_completed', message: 'Browser extension paired cleanly.' });
          return sendJson(res, 200, { ok: true, token: result.token }, extCors);
        }
        const extToken = req.headers['x-agent-continue-ext-token'];
        if (!extPairing.verifyToken(extToken, reqOrigin)) {
          return sendJson(res, 403, { ok: false, error: 'invalid_extension_token' }, extCors);
        }
        if (req.method === 'GET' && pathname === '/ext/status') {
          return sendJson(res, 200, buildStatusPayload({ includeSecrets: false }), extCors);
        }
        if (req.method === 'GET' && pathname === '/ext/logs') {
          return sendJson(res, 200, buildLogsPayload(url.searchParams.get('limit'), {
            level: url.searchParams.get('level') || '',
            category: url.searchParams.get('category') || '',
          }), extCors);
        }
        if (req.method === 'POST' && pathname === '/ext/one-click') {
          let reqPayload = {};
          try {
            const raw = await readBody(req, 65536);
            if (raw && raw.trim()) reqPayload = JSON.parse(raw);
          } catch {
            return sendJson(res, 400, { ok: false, error: 'invalid_json_body' }, extCors);
          }
          return await executeOneClick(res, reqPayload, extCors);
        }
        if (req.method === 'POST' && pathname === '/ext/repair') {
          return await executeOneClick(res, {}, extCors);
        }
        if (req.method === 'POST' && pathname === '/ext/pause') {
          security.setPaused(true);
          if (typeof options.onPauseChanged === 'function') {
            try { await options.onPauseChanged(true); } catch { /* ignore */ }
          }
          eventLog.record({ level: 'warn', category: 'security', code: 'security_paused', message: 'Kill Switch engaged via extension.' });
          return sendJson(res, 200, { ok: true, paused: true, security: security.getState(), capabilities: buildCapabilitiesPayload() }, extCors);
        }
        if (req.method === 'POST' && pathname === '/ext/resume') {
          security.setPaused(false);
          if (typeof options.onPauseChanged === 'function') {
            try { await options.onPauseChanged(false); } catch { /* ignore */ }
          }
          eventLog.record({ level: 'info', category: 'security', code: 'security_resumed', message: 'Kill Switch disengaged via extension.' });
          return sendJson(res, 200, { ok: true, paused: false, security: security.getState(), capabilities: buildCapabilitiesPayload() }, extCors);
        }
        if (req.method === 'POST' && pathname === '/ext/scope') {
          let body = {};
          try {
            const raw = await readBody(req, 16384);
            if (raw && raw.trim()) body = JSON.parse(raw);
          } catch {
            return sendJson(res, 400, { ok: false, error: 'invalid_json_body' }, extCors);
          }
          if (typeof body?.computerUseEnabled !== 'boolean') {
            return sendJson(res, 400, { ok: false, error: 'invalid_scope_payload' }, extCors);
          }
          const nextSecurity = security.setPolicy({ computerUseEnabled: body.computerUseEnabled });
          eventLog.record({
            level: 'info',
            category: 'security',
            code: 'computer_use_toggled',
            message: `Desktop Computer Use tools ${body.computerUseEnabled ? 'enabled' : 'disabled'} via extension.`,
          });
          return sendJson(res, 200, { ok: true, security: nextSecurity, capabilities: buildCapabilitiesPayload() }, extCors);
        }
        if (req.method === 'POST' && pathname === '/ext/public-endpoint') {
          let body = {};
          try {
            const raw = await readBody(req, 16384);
            if (raw && raw.trim()) body = JSON.parse(raw);
          } catch {
            return sendJson(res, 400, { ok: false, error: 'invalid_json_body' }, extCors);
          }
          return await handlePublicEndpointMutation(res, body, 'extension', extCors);
        }
        if (req.method === 'POST' && pathname === '/ext/reveal-secrets') {
          security.recordAudit({
            principal: 'extension',
            toolName: 'reveal_secrets',
            args: {},
            outcome: 'ok',
            reason: 'operator_reveal_in_tab',
            durationMs: 0,
          });
          const statusNow = buildStatusPayload({ includeSecrets: false });
          return sendJson(res, 200, {
            ok: true,
            operatorPin: oauth.getOperatorPin(),
            staticBearerToken: oauth.getStaticBearerToken(),
            mcpUrl: statusNow.mcpUrl,
            localMcpUrl: statusNow.localMcpUrl,
          }, {
            ...extCors,
            'Cache-Control': 'no-store',
            'Pragma': 'no-cache',
          });
        }
        if (req.method === 'POST' && pathname === '/ext/revoke') {
          if (typeof options.onDisablePublicEndpoint === 'function') {
            try { await options.onDisablePublicEndpoint({ clearSecrets: true }); } catch { /* ignore */ }
          }
          applyPublicEndpointState({
            enabled: false,
            status: 'stopped',
            publicUrl: '',
            mcpUrl: '',
            pid: null,
            lastError: '',
            backup: normalizeBackupPayload(null),
          });
          extPairing.revokeAll();
          oauth.revokeAll({ rotateStaticBearer: true });
          sessions.clear();
          security.setPaused(true);
          if (typeof options.onPauseChanged === 'function') {
            try { await options.onPauseChanged(true); } catch { /* ignore */ }
          }
          eventLog.record({ level: 'warn', category: 'security', code: 'security_revoked', message: 'Revoked all extension and OAuth sessions via extension.' });
          return sendJson(res, 200, {
            ok: true,
            revoked: true,
            paused: true,
            revokedAll: true,
            publicEndpoint: getPublicEndpointPayload(),
            security: security.getState(),
            capabilities: buildCapabilitiesPayload(),
          }, extCors);
        }
        return sendJson(res, 404, { ok: false, error: 'not_found' }, extCors);
      }

      // Strictly Localhost-Only Operator UI & Control API (evaluated BEFORE generic CORS reflection!)
      if (pathname === '/' || pathname === '/ui' || pathname.startsWith('/api/')) {
        if (!isStrictlyLocalRequest(req)) {
          return sendJson(res, 403, { error: 'local_operator_only' });
        }
        if (!isAllowedLocalUiOrigin(req.headers.origin, boundPort)) {
          return sendJson(res, 403, { error: 'local_origin_not_allowed' });
        }
        if (req.method === 'OPTIONS') {
          res.writeHead(204, { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
          res.end();
          return;
        }
        if (req.method === 'GET' && (pathname === '/' || pathname === '/ui')) {
          const nonce = crypto.randomBytes(16).toString('base64');
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
            'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'none'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`,
            'X-Frame-Options': 'DENY',
            'X-Content-Type-Options': 'nosniff',
          });
          res.end(renderLocalUi(nonce));
          return;
        }
        if (!hasValidLocalToken(req)) {
          return sendJson(res, 403, { error: 'missing_local_control_token' });
        }
        if (req.method === 'GET' && pathname === '/api/status') {
          return sendJson(res, 200, buildStatusPayload({ includeSecrets: true }));
        }
        if (req.method === 'GET' && pathname === '/api/logs') {
          return sendJson(res, 200, buildLogsPayload(url.searchParams.get('limit'), {
            level: url.searchParams.get('level') || '',
            category: url.searchParams.get('category') || '',
          }));
        }
        if (req.method === 'POST' && pathname === '/api/open-pairing') {
          const pairCode = crypto.randomBytes(24).toString('base64url');
          writePairCodeFile(dataDir, pairCode, { nowMs: now(), ttlMs: 180_000 });
          eventLog.record({
            level: 'info',
            category: 'pairing',
            code: 'pairing_opened',
            message: 'Generated temporary 180s browser pairing code via local operator console.',
          });
          return sendJson(res, 200, { ok: true, pairCode, expiresInSec: 180 });
        }
        if (req.method === 'POST' && pathname === '/api/one-click') {
          let reqPayload = {};
          try {
            const raw = await readBody(req, 65536);
            if (raw && raw.trim()) reqPayload = JSON.parse(raw);
          } catch {
            return sendJson(res, 400, { ok: false, error: 'invalid_json_body' });
          }
          return await executeOneClick(res, reqPayload);
        }
        if (req.method === 'GET' && pathname === '/api/audit') {
          const limit = Number(url.searchParams.get('limit') || 50);
          return sendJson(res, 200, { ok: true, entries: security.getRecentAudit(limit) });
        }
        if (req.method === 'POST' && pathname === '/api/pause') {
          security.setPaused(true);
          if (typeof options.onPauseChanged === 'function') {
            try { await options.onPauseChanged(true); } catch { /* ignore */ }
          }
          eventLog.record({ level: 'warn', category: 'security', code: 'security_paused', message: 'Kill Switch engaged via local API.' });
          return sendJson(res, 200, { ok: true, paused: true });
        }
        if (req.method === 'POST' && pathname === '/api/resume') {
          security.setPaused(false);
          if (typeof options.onPauseChanged === 'function') {
            try { await options.onPauseChanged(false); } catch { /* ignore */ }
          }
          eventLog.record({ level: 'info', category: 'security', code: 'security_resumed', message: 'Kill Switch disengaged via local API.' });
          return sendJson(res, 200, { ok: true, paused: false });
        }
        if (req.method === 'POST' && pathname === '/api/public-endpoint') {
          let body = {};
          try {
            const raw = await readBody(req, 16384);
            if (raw && raw.trim()) body = JSON.parse(raw);
          } catch {
            return sendJson(res, 400, { ok: false, error: 'invalid_json_body' });
          }
          return await handlePublicEndpointMutation(res, body, 'local-ui');
        }
        if (req.method === 'POST' && pathname === '/api/revoke-all') {
          if (typeof options.onDisablePublicEndpoint === 'function') {
            try { await options.onDisablePublicEndpoint({ clearSecrets: true }); } catch { /* ignore */ }
          }
          applyPublicEndpointState({
            enabled: false,
            status: 'stopped',
            publicUrl: '',
            mcpUrl: '',
            pid: null,
            lastError: '',
            backup: normalizeBackupPayload(null),
          });
          extPairing.revokeAll();
          oauth.revokeAll({ rotateStaticBearer: true });
          sessions.clear();
          security.setPaused(true);
          if (typeof options.onPauseChanged === 'function') {
            try { await options.onPauseChanged(true); } catch { /* ignore */ }
          }
          eventLog.record({ level: 'warn', category: 'security', code: 'security_revoked', message: 'Revoked all sessions and engaged Kill Switch via local API.' });
          return sendJson(res, 200, { ok: true, revoked: true, paused: true, publicEndpoint: getPublicEndpointPayload() });
        }
        if (req.method === 'POST' && pathname === '/api/rotate-pin') {
          const nextPin = oauth.rotatePin();
          eventLog.record({ level: 'info', category: 'security', code: 'pin_rotated', message: 'Rotated local Operator PIN.' });
          return sendJson(res, 200, { ok: true, operatorPin: nextPin });
        }
        return sendJson(res, 404, { error: 'not_found' });
      }

      const cors = sendCorsHeaders(req);

      if (req.method === 'OPTIONS') {
        res.writeHead(204, cors);
        res.end();
        return;
      }

      if (pathname === '/healthz') {
        return sendJson(res, 200, { ok: true, status: 'alive', paused: security.isPaused() }, cors);
      }
      if (pathname === '/readyz') {
        return sendJson(res, 200, {
          ok: true,
          ready: true,
          paused: security.isPaused(),
          tools: security.isPaused() ? 0 : (security.getState().computerUseEnabled ? 26 : 18),
          tunnelMode,
          mcpUrl: `${resolvePublicOrigin(req)}/mcp`,
          backupMcpUrl: backupEndpointUrl ? `${backupEndpointUrl}/mcp` : '',
          backupState: publicEndpointState.backup?.state || 'stopped',
        }, cors);
      }

      // OAuth 2.1 Discovery & Authorization Endpoints
      if (req.method === 'GET' && (pathname === '/.well-known/oauth-protected-resource' || pathname === '/.well-known/oauth-protected-resource/mcp')) {
        return sendJson(res, 200, oauth.getProtectedResourceMetadata(resolvePublicOrigin(req)), cors);
      }
      if (req.method === 'GET' && (pathname === '/.well-known/oauth-authorization-server' || pathname === '/.well-known/openid-configuration')) {
        return sendJson(res, 200, oauth.getAuthorizationServerMetadata(resolvePublicOrigin(req)), cors);
      }
      if (req.method === 'POST' && pathname === '/oauth/register') {
        let body;
        try { body = JSON.parse(await readBody(req, 65536)); }
        catch { return sendJson(res, 400, { error: 'invalid_client_metadata' }, cors); }
        const out = oauth.handleRegister(body);
        return sendJson(res, out.status, out.body, cors);
      }
      if (req.method === 'GET' && pathname === '/oauth/authorize') {
        const out = oauth.renderAuthorizeGet(url.searchParams);
        res.writeHead(out.status, { 'Content-Type': out.contentType, 'Cache-Control': 'no-store' });
        res.end(out.body);
        return;
      }
      if (req.method === 'POST' && pathname === '/oauth/authorize') {
        const raw = await readBody(req, 65536);
        const out = oauth.handleAuthorizePost(new URLSearchParams(raw), resolvePublicOrigin(req));
        if (out.status === 302) {
          res.writeHead(302, { Location: out.location, 'Cache-Control': 'no-store' });
          res.end();
          return;
        }
        eventLog.record({ level: 'warn', category: 'security', code: 'oauth.authorize_rejected', message: `OAuth authorization submission rejected (HTTP ${out.status}).` });
        res.writeHead(out.status, { 'Content-Type': out.contentType || 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(out.body);
        return;
      }
      if (req.method === 'POST' && pathname === '/oauth/token') {
        const raw = await readBody(req, 65536);
        const contentType = String(req.headers['content-type'] || '').toLowerCase();
        let params;
        if (contentType.includes('application/json')) {
          try {
            const obj = JSON.parse(raw);
            params = new URLSearchParams(Object.entries(obj || {}).map(([k, v]) => [k, String(v ?? '')]));
          } catch {
            return sendJson(res, 400, { error: 'invalid_request' }, cors);
          }
        } else {
          params = new URLSearchParams(raw);
        }
        const out = oauth.handleToken(params, req.headers.authorization || '');
        if (out.status >= 400) {
          eventLog.record({ level: 'warn', category: 'security', code: 'oauth.token_error', message: `OAuth token request failed (${out.status}): ${sanitizeAuditString(out.body?.error || 'invalid_grant', 48)}` });
        }
        return sendJson(res, out.status, out.body, cors);
      }
      if (req.method === 'POST' && pathname === '/oauth/revoke') {
        const raw = await readBody(req, 65536);
        const out = oauth.handleRevoke(new URLSearchParams(raw));
        return sendJson(res, out.status, out.body, cors);
      }

      // MCP 2025-11-25 Streamable HTTP Endpoint
      if (pathname === '/mcp') {
        if (req.method === 'POST') return await handleMcpPost(req, res);
        if (req.method === 'DELETE') {
          const auth = oauth.verifyBearerToken(req.headers.authorization);
          if (!auth.ok) return sendJson(res, 401, { error: 'unauthorized' }, cors);
          const sid = typeof req.headers['mcp-session-id'] === 'string' ? req.headers['mcp-session-id'].trim() : '';
          if (sid) sessions.delete(sid);
          res.writeHead(204, cors);
          res.end();
          return;
        }
        if (req.method === 'GET') {
          const auth = oauth.verifyBearerToken(req.headers.authorization);
          if (!auth.ok) {
            const origin = resolvePublicOrigin(req);
            return sendJson(res, 401, { error: 'unauthorized' }, {
              ...cors,
              'WWW-Authenticate': `Bearer realm="agent-continue-bridge", resource_metadata="${origin}/.well-known/oauth-protected-resource", scope="mcp:tools"`,
            });
          }
          const accept = String(req.headers.accept || '');
          if (!accept.includes('text/event-stream')) {
            return sendJson(res, 405, { error: 'method_not_allowed' }, { ...cors, Allow: 'POST, DELETE, OPTIONS' });
          }
          res.writeHead(200, {
            ...cors,
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            'Connection': 'keep-alive',
          });
          res.write(': connected\n\n');
          const timer = setInterval(() => {
            if (!res.writableEnded) res.write(': keepalive\n\n');
          }, 15000);
          req.on('close', () => clearInterval(timer));
          return;
        }
        return sendJson(res, 405, { error: 'method_not_allowed' }, cors);
      }

      // Non-API fallback
      return sendJson(res, 404, { error: 'not_found' }, cors);
    } catch (err) {
      const cleanErr = sanitizeAuditString(err?.stack || err?.message || err, 200) || 'internal_error';
      appendSanitizedDaemonLog(dataDir, 'ERROR', `HTTP server error: ${cleanErr}`);
      try {
        eventLog.record({ level: 'error', category: 'daemon', code: 'http.internal_error', message: cleanErr });
      } catch { /* ignore */ }
      if (!res.headersSent) sendJson(res, 500, { error: 'internal_error' });
    }
  });

  return {
    server,
    oauth,
    security,
    eventLog,
    mcpRuntime,
    pairing: extPairing,
    localControlToken,
    localTokenFile,
    setTunnelInfo({ mode, baseUrl, detail } = {}) {
      if (typeof mode === 'string') tunnelMode = mode;
      if (typeof baseUrl === 'string') publicBaseUrl = baseUrl.replace(/\/+$/, '');
      if (typeof detail === 'string') tunnelDetail = sanitizeAuditString(detail, 240);
    },
    setPublicEndpoint(nextState) {
      applyPublicEndpointState(nextState);
    },
    async start() {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          server.off('error', reject);
          const addr = server.address();
          if (addr && typeof addr === 'object') boundPort = addr.port;
          resolve();
        });
      });
      return { host, port: boundPort, localControlToken };
    },
    async stop() {
      mcpRuntime.cleanupAllChildren();
      await new Promise(resolve => server.close(() => resolve()));
    },
    getPort: () => boundPort,
  };
}
