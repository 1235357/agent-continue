import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createWindowsFullMcpRuntime } from '../native/desktop-commander/windows-full-mcp.mjs';
import { COMPUTER_USE_TOOLS, annotateToolDefinition, createSecurityGuard, sanitizeAuditString } from './mcp-security.mjs';
import { createBridgeEventLog } from './bridge-events.mjs';
import { createOAuth21Server } from './oauth-server.mjs';
import { createExtensionPairing, writePairCodeFile } from './extension-pairing.mjs';
import { DEFAULT_OPENAI_PROFILE, discoverOfficialProfiles, inspectOfficialProfile, runOneClickSetupAndHeal } from './one-click-engine.mjs';

const BRIDGE_VERSION = '5.0.1';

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

  function buildLogsPayload(rawLimit) {
    const limit = Math.max(1, Math.min(200, Number(rawLimit) || 50));
    const statusPayload = buildStatusPayload({ includeSecrets: false });
    const bootDoc = typeof options.getBootDoctor === 'function' ? options.getBootDoctor() : null;
    const rawDoc = statusPayload.oneClick?.doctor ?? bootDoc ?? null;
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
      events: eventLog.getRecent(limit),
      audit: security.getRecentAudit(limit),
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
      return sendJson(res, 413, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Payload too large' } }, cors);
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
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
  <meta name="color-scheme" content="dark light">
  <title>Agent Continue · Windows Control Center</title>
  <style>
    :root {
      --bg: #070b14; --surface: #0f172a; --surface-2: #162033; --border: #24324a;
      --text: #f1f5f9; --muted: #94a3b8; --accent: #10b981; --accent-hover: #059669;
      --accent-ink: #032219; --warn: #f59e0b; --danger: #ef4444; --info: #38bdf8;
    }
    @media (prefers-color-scheme: light) {
      :root {
        --bg: #f4f7fb; --surface: #ffffff; --surface-2: #f8fafc; --border: #dbe3ee;
        --text: #0f172a; --muted: #475569; --accent: #0f766e; --accent-hover: #0d5e58;
        --accent-ink: #ffffff; --warn: #b45309; --danger: #b91c1c; --info: #0369a1;
      }
    }
    * { box-sizing: border-box; }
    [hidden] { display: none !important; }
    body { margin: 0; font-family: system-ui, -apple-system, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif; background: var(--bg); color: var(--text); line-height: 1.55; overflow-x: hidden; }
    .wrap { max-width: 820px; margin: 0 auto; padding: 24px 16px 48px; }
    header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 20px; }
    .brand { display: flex; align-items: center; gap: 12px; min-width: 0; }
    .mark { width: 38px; height: 38px; border-radius: 10px; background: linear-gradient(135deg, #10b981, #06b6d4); color: #032219; display: grid; place-items: center; font-weight: 800; font-size: 15px; flex: 0 0 auto; }
    h1 { margin: 0; font-size: 19px; letter-spacing: -0.01em; }
    .sub { margin: 2px 0 0; font-size: 12.5px; color: var(--muted); }
    .header-right { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .pill { padding: 5px 12px; border-radius: 999px; font-size: 12px; font-weight: 700; border: 1px solid var(--border); background: var(--surface); display: inline-flex; align-items: center; gap: 6px; }
    .pill.ok { color: var(--accent); border-color: color-mix(in srgb, var(--accent) 55%, var(--border)); }
    .pill.paused { color: var(--warn); border-color: color-mix(in srgb, var(--warn) 60%, var(--border)); }
    .pill.warn { color: var(--warn); border-color: var(--warn); }
    .dot { width: 7px; height: 7px; border-radius: 50%; background: currentColor; }
    .lang-btn { padding: 5px 10px; border-radius: 999px; font-size: 12px; min-height: 28px; }
    .hero { background: var(--surface); border: 1px solid var(--border); border-radius: 16px; padding: 22px; margin-bottom: 16px; box-shadow: 0 8px 30px rgba(0,0,0,0.16); }
    .hero-head { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 12px; margin-bottom: 14px; }
    .hero h2 { margin: 0; font-size: 17px; }
    .hero-desc { margin: 4px 0 0; font-size: 13px; color: var(--muted); }
    .meta-strip { display: flex; flex-wrap: wrap; gap: 8px; margin: 12px 0 16px; }
    .chip { font-size: 12px; color: var(--muted); background: var(--surface-2); border: 1px solid var(--border); border-radius: 8px; padding: 5px 10px; }
    .chip strong { color: var(--text); font-weight: 600; }
    .cta-row { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }
    button { padding: 10px 15px; border-radius: 10px; border: 1px solid var(--border); background: var(--surface-2); color: var(--text); font-size: 13.5px; font-weight: 600; cursor: pointer; transition: border-color .15s, background .15s; }
    button:hover:not(:disabled) { border-color: var(--accent); }
    button:disabled { opacity: 0.55; cursor: not-allowed; }
    button.primary { background: var(--accent); color: var(--accent-ink); border-color: transparent; padding: 12px 20px; font-size: 14.5px; font-weight: 700; }
    button.primary:hover:not(:disabled) { background: var(--accent-hover); }
    button.danger { color: var(--danger); border-color: color-mix(in srgb, var(--danger) 55%, var(--border)); }
    button.ghost { background: transparent; color: var(--muted); font-size: 12.5px; padding: 7px 11px; }
    .status-note { font-size: 13px; color: var(--muted); margin-top: 12px; min-height: 20px; }
    .cred-box { margin-top: 16px; padding: 16px; border-radius: 12px; background: var(--surface-2); border: 1px solid var(--border); }
    .cred-box h3 { margin: 0 0 6px; font-size: 14px; }
    .cred-links { font-size: 12.5px; color: var(--muted); margin: 0 0 12px; }
    .cred-links a { color: var(--accent); text-decoration: none; }
    .cred-links a:hover { text-decoration: underline; }
    .field-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px; }
    .field label { display: block; font-size: 12px; color: var(--muted); margin-bottom: 4px; font-weight: 600; }
    .field input { width: 100%; padding: 9px 11px; border-radius: 8px; border: 1px solid var(--border); background: var(--surface); color: var(--text); font: 13px ui-monospace, Consolas, monospace; }
    .field input:focus { outline: 2px solid var(--accent); border-color: transparent; }
    .pipeline { list-style: none; padding: 0; margin: 16px 0 0; display: grid; gap: 8px; }
    .step-item { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; padding: 10px 12px; border-radius: 10px; background: var(--surface-2); border: 1px solid var(--border); font-size: 13px; }
    .step-title { font-weight: 600; color: var(--text); }
    .step-detail { font-size: 12px; color: var(--muted); margin-top: 2px; word-break: break-word; }
    .badge { flex: 0 0 auto; font-size: 11px; font-weight: 700; padding: 3px 8px; border-radius: 999px; text-transform: uppercase; letter-spacing: 0.03em; }
    .b-pass { background: color-mix(in srgb, var(--accent) 18%, transparent); color: var(--accent); }
    .b-fixed { background: color-mix(in srgb, var(--info) 20%, transparent); color: var(--info); }
    .b-warn, .b-action_needed { background: color-mix(in srgb, var(--warn) 20%, transparent); color: var(--warn); }
    .b-fail { background: color-mix(in srgb, var(--danger) 20%, transparent); color: var(--danger); }
    details.drawer { background: var(--surface); border: 1px solid var(--border); border-radius: 14px; padding: 14px 18px; }
    details.drawer > summary { cursor: pointer; font-weight: 700; font-size: 14px; color: var(--text); list-style: none; display: flex; align-items: center; justify-content: space-between; }
    details.drawer > summary::-webkit-details-marker { display: none; }
    details.drawer > summary::after { content: '+'; font-size: 18px; color: var(--muted); }
    details.drawer[open] > summary::after { content: '−'; }
    .drawer-body { margin-top: 16px; display: grid; gap: 16px; }
    .subcard { background: var(--surface-2); border: 1px solid var(--border); border-radius: 12px; padding: 14px; min-width: 0; }
    .subcard h3 { margin: 0 0 8px; font-size: 13.5px; }
    .kv { font-size: 12.5px; margin: 0 0 6px; word-break: break-all; color: var(--muted); }
    .kv strong { color: var(--text); font-weight: 600; }
    code { font-family: ui-monospace, Consolas, monospace; font-size: 12px; background: var(--surface); padding: 2px 6px; border-radius: 6px; border: 1px solid var(--border); word-break: break-all; }
    .doctor-grid { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
    .doc-pill { font-size: 11.5px; font-family: ui-monospace, Consolas, monospace; padding: 3px 8px; border-radius: 6px; border: 1px solid var(--border); background: var(--surface); }
    .doc-pass { color: var(--accent); border-color: color-mix(in srgb, var(--accent) 45%, var(--border)); }
    .doc-fail { color: var(--danger); border-color: color-mix(in srgb, var(--danger) 50%, var(--border)); }
    .table-wrap { width: 100%; overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; }
    th, td { text-align: left; padding: 7px 6px; border-bottom: 1px solid var(--border); vertical-align: top; word-break: break-word; }
    th { color: var(--muted); font-weight: 600; }
    .tag-ok { color: var(--accent); font-weight: 600; }
    .tag-blocked { color: var(--warn); font-weight: 600; }
    .tag-error { color: var(--danger); font-weight: 600; }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div class="brand">
        <div class="mark">AC</div>
        <div>
          <h1 data-i18n="title">Agent Continue · Windows 统一控制台</h1>
          <p class="sub" data-i18n="subtitle">默认 OpenAI 官方托管隧道 · 26 工具 Windows/SSH/Computer Use MCP · 系统级开机常驻自愈</p>
        </div>
      </div>
      <div class="header-right">
        <span id="statusPill" class="pill ok"><span class="dot"></span><span id="statusPillText">在线 · 26 工具就绪</span></span>
        <button id="langToggle" class="lang-btn" type="button">EN</button>
      </div>
    </header>

    <section class="hero">
      <div class="hero-head">
        <div>
          <h2 data-i18n="heroTitle">字面意义的一键打通、安装、诊断与自愈</h2>
          <p class="hero-desc" data-i18n="heroDesc">自动完成环境检测、OpenAI 官方 tunnel-client 安装升级、26 工具 MCP 配置、开机计划任务注册、官方 doctor 体检与隧道自愈。</p>
        </div>
      </div>

      <div class="meta-strip">
        <span class="chip"><strong data-i18n="chipMode">托管模式</strong>: <span id="tunnelMode">${escapeHtml(tunnelMode)}</span></span>
        <span class="chip"><strong data-i18n="chipProfile">官方配置</strong>: <span id="profileChip">${escapeHtml(openaiProfile)}</span></span>
        <span class="chip"><strong data-i18n="chipTools">MCP 工具</strong>: <span id="toolsChip">26</span></span>
        <span class="chip"><strong data-i18n="chipPersist">系统常驻</strong>: <span id="persistChip">Windows Task Scheduler</span></span>
      </div>

      <div class="cta-row">
        <button id="oneClickBtn" class="primary" type="button" data-i18n="oneClickBtn">⚡ 一键全自动配置、诊断与自愈</button>
        <button id="copyPromptBtn" type="button" data-i18n="copyPromptBtn">复制 Dot 操控提示词</button>
        <button id="genPairBtn" type="button" data-i18n="genPairBtn">生成浏览器配对码 (3分钟)</button>
        <button id="togglePauseBtn" type="button" data-i18n="pauseBtn">急停暂停</button>
        <button id="toggleCredBtn" class="ghost" type="button" data-i18n="editCredBtn">填写 / 更换密钥</button>
      </div>
      <div id="pairCodeBox" class="cred-box" hidden>
        <strong data-i18n="pairCodeTitle">一次性浏览器配对码（3 分钟内有效）：</strong>
        <code id="pairCodeVal"></code>
        <button id="copyPairCodeBtn" type="button" data-i18n="copyPairCodeBtn" style="margin-left:8px;padding:4px 10px;font-size:12px">复制配对码</button>
      </div>

      <div id="credBox" class="cred-box" hidden>
        <h3 data-i18n="credTitle">仅需填入 2 项（OpenAI 官方托管隧道）</h3>
        <p class="cred-links">
          <a href="https://platform.openai.com/settings/organization/tunnels" target="_blank" rel="noopener noreferrer" data-i18n="linkTunnels">1. 创建/查看 OpenAI Tunnel ID ↗</a> ·
          <a href="https://platform.openai.com/settings/organization/api-keys" target="_blank" rel="noopener noreferrer" data-i18n="linkKeys">2. 创建 OpenAI API Key ↗</a> ·
          <a href="https://chatgpt.com/plugins" target="_blank" rel="noopener noreferrer" data-i18n="linkPlugins">3. 在 ChatGPT Plugins 刷新绑定 ↗</a>
        </p>
        <div class="field-grid">
          <div class="field">
            <label for="tunnelIdInput" data-i18n="lblTunnelId">OpenAI Tunnel ID（必填）</label>
            <input id="tunnelIdInput" type="text" placeholder="tunnel_xxxxxxxxxxxxxxxx" autocomplete="off" spellcheck="false">
          </div>
          <div class="field">
            <label for="apiKeyInput" data-i18n="lblApiKey">OpenAI API Key（或 file:/env: 引用，仅本机加密权限保存）</label>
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
          <div class="cta-row">
            <button id="enablePublicBtn" type="button">Enable Public HTTPS MCP</button>
            <button id="disablePublicBtn" type="button">Disable Public Endpoint</button>
          </div>
        </div>
        <div class="subcard">
          <h3 data-i18n="docTitle">官方 tunnel-client doctor 检查项</h3>
          <p class="kv" id="tunnelDetail">${escapeHtml(tunnelDetail)}</p>
          <div id="doctorChecks" class="doctor-grid"><span class="kv" data-i18n="docEmpty">点击上方「一键全自动配置、诊断与自愈」后自动显示全部官方 doctor 检查结果。</span></div>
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
    let pinVisible = false;
    let userSelectedProvider = false;
    let userSelectedBackup = false;
    let lang = (navigator.language || '').toLowerCase().startsWith('zh') ? 'zh' : 'en';

    const I18N = {
      zh: {
        title: 'Agent Continue · Windows 统一控制台',
        subtitle: '默认 OpenAI 官方托管隧道 · 26 工具 Windows/SSH/Computer Use MCP · 系统级开机常驻自愈',
        heroTitle: '字面意义的一键打通、安装、诊断与自愈',
        heroDesc: '自动完成环境检测、OpenAI 官方 tunnel-client 安装升级、26 工具 MCP 配置、开机计划任务注册、官方 doctor 体检与隧道自愈。',
        chipMode: '托管模式', chipProfile: '官方配置', chipTools: 'MCP 工具', chipPersist: '系统常驻',
        oneClickBtn: '⚡ 一键全自动配置、诊断与自愈',
        oneClickBusy: '⏳ 正在全自动检测、安装、运行官方 doctor 与自愈…',
        copyPromptBtn: '复制 Dot 操控提示词',
        genPairBtn: '生成浏览器配对码 (3分钟)',
        pairCodeTitle: '一次性浏览器配对码（3 分钟内有效）：',
        copyPairCodeBtn: '复制配对码',
        pauseBtn: '急停暂停', resumeBtn: '恢复远程访问',
        editCredBtn: '填写 / 更换密钥',
        credTitle: '仅需填入 2 项（OpenAI 官方托管隧道）',
        linkTunnels: '1. 创建/查看 OpenAI Tunnel ID ↗',
        linkKeys: '2. 创建 OpenAI API Key ↗',
        linkPlugins: '3. 在 ChatGPT Plugins 刷新绑定 ↗',
        lblTunnelId: 'OpenAI Tunnel ID（必填）',
        lblApiKey: 'OpenAI API Key（或 file:/env: 引用，仅本机受限权限保存）',
        advancedTitle: '高级选项、官方 Doctor 明细与审计日志',
        docTitle: '官方 tunnel-client doctor 检查项',
        docEmpty: '点击上方「一键全自动配置、诊断与自愈」后自动显示全部官方 doctor 检查结果。',
        oauthTitle: '独立个人通道（Streamable HTTP + OAuth 2.1 PKCE）与安全护栏',
        lblMcpUrl: 'MCP 地址:', lblPin: 'OAuth 2.1 Operator PIN:',
        lblScope: '权限范围 / 敏感保护 / 调用统计:',
        copyUrlBtn: '复制 MCP URL', revealPinBtn: '显示 PIN', hidePinBtn: '隐藏 PIN',
        copyPinBtn: '复制 PIN', rotatePinBtn: '轮换 PIN', revokeBtn: '撤销全部 OAuth 会话',
        auditTitle: '最近工具调用审计（已脱敏）',
        onlinePill: '在线 · 26 工具就绪', pausedPill: '已暂停（急停生效）', needInputPill: '待填入 Tunnel ID & Key',
        langNext: 'EN',
      },
      en: {
        title: 'Agent Continue · Windows Control Center',
        subtitle: 'OpenAI Official Tunnel Default · 26-Tool Windows/SSH/Computer Use MCP · OS-Level Reboot Watchdog',
        heroTitle: 'Literal One-Click Setup, Doctor & Auto-Heal',
        heroDesc: 'Automatically verifies environment, installs/upgrades official tunnel-client, configures 26-tool MCP, registers OS Task Scheduler watchdog, runs official doctor, and heals the tunnel.',
        chipMode: 'Mode', chipProfile: 'Profile', chipTools: 'MCP Tools', chipPersist: 'OS Service',
        oneClickBtn: '⚡ One-Click Auto-Setup, Doctor & Heal',
        oneClickBusy: '⏳ Running environment check, official tunnel-client, doctor & auto-heal...',
        copyPromptBtn: 'Copy Dot Prompt',
        genPairBtn: 'Generate Browser Pair Code (3 min)',
        pairCodeTitle: 'One-time browser pair code (expires in 3 min):',
        copyPairCodeBtn: 'Copy Pair Code',
        pauseBtn: 'Pause (Kill Switch)', resumeBtn: 'Resume Access',
        editCredBtn: 'Edit Tunnel ID / Key',
        credTitle: 'Only 2 Required Fields (OpenAI Official Managed Tunnel)',
        linkTunnels: '1. OpenAI Tunnels ↗',
        linkKeys: '2. OpenAI API Keys ↗',
        linkPlugins: '3. Refresh ChatGPT Plugins ↗',
        lblTunnelId: 'OpenAI Tunnel ID (required)',
        lblApiKey: 'OpenAI API Key (or file:/env: ref — saved locally with user-only ACL)',
        advancedTitle: 'Advanced Options, Official Doctor Details & Audit Log',
        docTitle: 'Official tunnel-client doctor checks',
        docEmpty: 'Click "One-Click Auto-Setup, Doctor & Heal" above to inspect every official doctor check.',
        oauthTitle: 'Personal Direct Channel (Streamable HTTP + OAuth 2.1 PKCE) & Guardrails',
        lblMcpUrl: 'MCP Endpoint:', lblPin: 'OAuth 2.1 Operator PIN:',
        lblScope: 'Scope / Sensitive Guard / Calls:',
        copyUrlBtn: 'Copy MCP URL', revealPinBtn: 'Reveal PIN', hidePinBtn: 'Hide PIN',
        copyPinBtn: 'Copy PIN', rotatePinBtn: 'Rotate PIN', revokeBtn: 'Revoke All OAuth Sessions',
        auditTitle: 'Recent Tool Audit Log (Sanitized)',
        onlinePill: 'Online · 26 Tools Ready', pausedPill: 'Paused (Kill Switch)', needInputPill: 'Needs Tunnel ID & Key',
        langNext: '中文',
      },
    };

    function t(key) { return (I18N[lang] && I18N[lang][key]) || I18N.en[key] || key; }

    function applyLocale() {
      document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
      for (const el of document.querySelectorAll('[data-i18n]')) {
        const key = el.getAttribute('data-i18n');
        if (key && I18N[lang][key]) el.textContent = I18N[lang][key];
      }
      document.getElementById('langToggle').textContent = t('langNext');
      document.getElementById('togglePinBtn').textContent = pinVisible ? t('hidePinBtn') : t('revealPinBtn');
      if (currentStatus) renderStatus(currentStatus);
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

    async function refresh() {
      try {
        const [status, audit] = await Promise.all([api('GET', '/api/status'), api('GET', '/api/audit')]);
        currentStatus = status;
        renderStatus(status);
        const tbody = document.getElementById('auditBody');
        tbody.replaceChildren();
        if (!audit.entries.length) {
          const tr = document.createElement('tr');
          const td = document.createElement('td');
          td.colSpan = 5;
          td.textContent = 'No tool calls recorded yet.';
          tr.append(td);
          tbody.append(tr);
        } else {
          for (const e of audit.entries) {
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
      } catch (err) {
        setFeedback('Refresh error: ' + err.message);
      }
    }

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
          return sendJson(res, 200, buildLogsPayload(url.searchParams.get('limit')), extCors);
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
          return sendJson(res, 200, buildLogsPayload(url.searchParams.get('limit')));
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
    } catch {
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
