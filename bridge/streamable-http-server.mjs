import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createWindowsFullMcpRuntime } from '../native/desktop-commander/windows-full-mcp.mjs';
import { annotateToolDefinition, createSecurityGuard } from './mcp-security.mjs';
import { createOAuth21Server } from './oauth-server.mjs';

const MAX_BODY_BYTES = 8 * 1024 * 1024;
const PROXY_HEADERS = ['x-forwarded-for', 'cf-connecting-ip', 'forwarded', 'x-real-ip', 'true-client-ip', 'x-tailscale-user'];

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

function buildDotMaintenancePrompt(mcpUrl) {
  return [
    'Please verify our Agent Continue Windows Bridge MCP connection right now:',
    '1. Call `windows_status` to confirm hostname, current Windows username, and PowerShell availability.',
    '2. Call `windows_powershell` with `$PSVersionTable.PSVersion; Get-Location` to confirm full PowerShell execution.',
    '3. Verify OpenSSH availability via `windows_powershell` (`Get-Command ssh`) so you can use `ssh_exec` / `research_ssh` whenever I give you a Linux server alias.',
    '4. Report back the verified 18-tool Windows + OpenSSH bridge readiness concisely.',
    mcpUrl ? `(Connected via ${mcpUrl})` : '',
  ].filter(Boolean).join('\n');
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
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
  let tunnelMode = typeof options.tunnelMode === 'string' ? options.tunnelMode : 'local';
  let tunnelDetail = typeof options.tunnelDetail === 'string' ? options.tunnelDetail : '';

  fs.mkdirSync(dataDir, { recursive: true });
  const localControlToken = crypto.randomBytes(24).toString('hex');
  const localTokenFile = path.join(dataDir, 'local-control-token.txt');
  fs.writeFileSync(localTokenFile, localControlToken + '\n', { encoding: 'utf8', mode: 0o600 });

  const oauth = createOAuth21Server({
    dataDir,
    now,
    allowedRedirectHosts: options.allowedRedirectHosts,
  });

  const security = createSecurityGuard({
    platform: options.platform ?? process.platform,
    homedir: options.homedir,
    fullAccess: options.fullAccess !== false,
    protectSensitivePaths: options.protectSensitivePaths !== false,
    workspaceRoots: options.workspaceRoots,
    paused: options.paused === true,
    auditLogPath: path.join(dataDir, 'audit.jsonl'),
    now,
  });

  const mcpRuntime = createWindowsFullMcpRuntime(options.mcpRuntimeOptions || {});
  const sessions = new Map();
  let boundPort = port;

  function resolvePublicOrigin(req) {
    if (publicBaseUrl) return publicBaseUrl;
    const reqHost = typeof req.headers.host === 'string' ? req.headers.host.trim() : '';
    const forwardedProto = typeof req.headers['x-forwarded-proto'] === 'string'
      ? req.headers['x-forwarded-proto'].split(',')[0].trim().toLowerCase()
      : '';
    if (reqHost && !isLoopbackHostHeader(reqHost)) {
      const proto = forwardedProto === 'https' || forwardedProto === 'http' ? forwardedProto : 'https';
      return `${proto}://${reqHost}`;
    }
    return `http://127.0.0.1:${boundPort}`;
  }

  function hasValidLocalToken(req) {
    const provided = req.headers['x-bridge-local-token'];
    if (typeof provided !== 'string' || provided.length !== localControlToken.length) return false;
    return crypto.timingSafeEqual(Buffer.from(provided, 'utf8'), Buffer.from(localControlToken, 'utf8'));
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
      return {
        ...reply,
        result: {
          ...reply.result,
          tools: reply.result.tools.map(annotateToolDefinition),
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

  function renderLocalUi() {
    const origin = publicBaseUrl || `http://127.0.0.1:${boundPort}`;
    const mcpUrl = `${origin}/mcp`;
    const promptText = buildDotMaintenancePrompt(mcpUrl);
    return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <title>Agent Continue Windows Bridge</title>
  <style>
    :root { --bg: #0b1120; --surface: #111827; --surface-alt: #0f172a; --border: #263248; --text: #f1f5f9; --muted: #94a3b8; --accent: #10b981; --accent-ink: #052e16; --warn: #f59e0b; --danger: #ef4444; }
    @media (prefers-color-scheme: light) {
      :root { --bg: #f4f6f9; --surface: #ffffff; --surface-alt: #f8fafc; --border: #dbe3ee; --text: #0f172a; --muted: #475569; --accent: #0f766e; --accent-ink: #ffffff; --warn: #b45309; --danger: #b91c1c; }
    }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, -apple-system, 'Segoe UI', sans-serif; background: var(--bg); color: var(--text); line-height: 1.5; overflow-x: hidden; }
    .wrap { max-width: 980px; margin: 0 auto; padding: 20px 16px 40px; }
    header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 18px; }
    .title { display: flex; align-items: center; gap: 10px; min-width: 0; }
    .mark { width: 34px; height: 34px; border-radius: 10px; background: var(--accent); color: var(--accent-ink); display: grid; place-items: center; font-weight: 800; flex: 0 0 auto; }
    h1 { margin: 0; font-size: 20px; }
    .sub { margin: 2px 0 0; font-size: 13px; color: var(--muted); }
    .pill { padding: 5px 12px; border-radius: 999px; font-size: 12px; font-weight: 700; border: 1px solid var(--border); background: var(--surface); }
    .pill.ok { color: var(--accent); border-color: var(--accent); }
    .pill.paused { color: var(--warn); border-color: var(--warn); }
    .hero { background: var(--surface); border: 1px solid var(--border); border-radius: 14px; padding: 18px; margin-bottom: 16px; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 14px; margin-bottom: 16px; }
    .card { background: var(--surface); border: 1px solid var(--border); border-radius: 14px; padding: 16px; min-width: 0; }
    h2 { margin: 0 0 10px; font-size: 15px; }
    .kv { font-size: 13px; margin: 0 0 8px; word-break: break-all; }
    .kv strong { color: var(--muted); font-weight: 600; }
    code { font-family: ui-monospace, Consolas, monospace; font-size: 12.5px; background: var(--surface-alt); padding: 2px 6px; border-radius: 6px; border: 1px solid var(--border); word-break: break-all; }
    .actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
    button { padding: 9px 13px; border-radius: 9px; border: 1px solid var(--border); background: var(--surface-alt); color: var(--text); font-size: 13px; font-weight: 600; cursor: pointer; }
    button.primary { background: var(--accent); color: var(--accent-ink); border-color: transparent; }
    button.danger { color: var(--danger); border-color: var(--danger); }
    .status-note { font-size: 13px; color: var(--muted); margin-top: 10px; min-height: 20px; }
    table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
    .table-wrap { width: 100%; overflow-x: auto; }
    th, td { text-align: left; padding: 8px 6px; border-bottom: 1px solid var(--border); vertical-align: top; word-break: break-word; }
    th { color: var(--muted); font-weight: 600; }
    .tag-ok { color: var(--accent); font-weight: 600; }
    .tag-blocked { color: var(--warn); font-weight: 600; }
    .tag-error { color: var(--danger); font-weight: 600; }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div class="title">
        <div class="mark">AC</div>
        <div>
          <h1>Agent Continue Windows Bridge</h1>
          <p class="sub">Standalone 18-Tool Windows + OpenSSH MCP Server · Zero Browser Dependency</p>
        </div>
      </div>
      <span id="statusPill" class="pill ok">Online · 18 Tools Ready</span>
    </header>

    <section class="hero">
      <h2>Connect Any Personal ChatGPT / Dot Account (No Organization Required)</h2>
      <p class="kv"><strong>MCP Endpoint URL:</strong> <code id="mcpUrl">${escapeHtml(mcpUrl)}</code></p>
      <p class="kv"><strong>Tunnel Mode:</strong> <code id="tunnelMode">${escapeHtml(tunnelMode)}</code> <span id="tunnelDetail">${escapeHtml(tunnelDetail)}</span></p>
      <p class="kv"><strong>OAuth 2.1 Operator PIN:</strong> <code id="pinValue">••••-••••-••••</code></p>
      <div class="actions">
        <button id="togglePauseBtn" class="primary" type="button">Pause Remote Access (Kill Switch)</button>
        <button id="copyUrlBtn" type="button">Copy MCP URL</button>
        <button id="togglePinBtn" type="button">Reveal PIN</button>
        <button id="copyPinBtn" type="button">Copy PIN</button>
        <button id="copyPromptBtn" type="button">Copy Dot Self-Check Prompt</button>
      </div>
      <div id="feedback" class="status-note" role="status" aria-live="polite"></div>
    </section>

    <div class="grid">
      <section class="card">
        <h2>Security &amp; Guardrails</h2>
        <p class="kv"><strong>Access Scope:</strong> <span id="accessScope">Full current-user access</span></p>
        <p class="kv"><strong>Sensitive Path Guard:</strong> <span id="sensitiveGuard">Enabled</span></p>
        <p class="kv"><strong>Total / Blocked Tool Calls:</strong> <span id="callStats">0 / 0</span></p>
        <div class="actions">
          <button id="rotatePinBtn" type="button">Rotate Operator PIN</button>
          <button id="revokeAllBtn" class="danger" type="button">Revoke All OAuth Sessions</button>
        </div>
      </section>

      <section class="card">
        <h2>Authorized OAuth 2.1 Clients</h2>
        <div id="clientsList" class="kv">No external OAuth clients authorized yet.</div>
      </section>
    </div>

    <section class="card">
      <h2>Recent Tool Audit Log (Sanitized)</h2>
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
    </section>
  </div>

  <script>
    const LOCAL_TOKEN = ${JSON.stringify(localControlToken)};
    const DOT_PROMPT = ${JSON.stringify(promptText)};
    let currentStatus = null;
    let pinVisible = false;

    async function api(method, path) {
      const res = await fetch(path, {
        method,
        headers: { 'X-Bridge-Local-Token': LOCAL_TOKEN },
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    }

    function setFeedback(msg) {
      document.getElementById('feedback').textContent = msg;
    }

    async function copyText(text, label) {
      try {
        await navigator.clipboard.writeText(text);
        setFeedback('Copied ' + label + ' to clipboard.');
      } catch {
        setFeedback('Clipboard unavailable; copy directly from the field above.');
      }
    }

    async function refresh() {
      try {
        const [status, audit] = await Promise.all([api('GET', '/api/status'), api('GET', '/api/audit')]);
        currentStatus = status;
        const pill = document.getElementById('statusPill');
        const pauseBtn = document.getElementById('togglePauseBtn');
        if (status.security.paused) {
          pill.textContent = 'Paused (Kill Switch Active)';
          pill.className = 'pill paused';
          pauseBtn.textContent = 'Resume Remote Access';
        } else {
          pill.textContent = 'Online · 18 Tools Ready';
          pill.className = 'pill ok';
          pauseBtn.textContent = 'Pause Remote Access (Kill Switch)';
        }
        document.getElementById('mcpUrl').textContent = status.mcpUrl;
        document.getElementById('tunnelMode').textContent = status.tunnelMode;
        document.getElementById('tunnelDetail').textContent = status.tunnelDetail || '';
        document.getElementById('pinValue').textContent = pinVisible ? status.operatorPin : '••••-••••-••••';
        document.getElementById('accessScope').textContent = status.security.fullAccess
          ? 'Full current-user access'
          : ('Workspace allowlist (' + status.security.workspaceRoots.length + ' roots)');
        document.getElementById('sensitiveGuard').textContent = status.security.protectSensitivePaths ? 'Enabled' : 'Disabled';
        document.getElementById('callStats').textContent = status.security.totalCalls + ' / ' + status.security.blockedCalls;

        const clientsEl = document.getElementById('clientsList');
        if (!status.clients.length) {
          clientsEl.textContent = 'No external OAuth clients authorized yet.';
        } else {
          clientsEl.innerHTML = status.clients.map(c =>
            '<div><strong>' + c.clientName.replace(/</g, '&lt;') + '</strong> (' + c.activeTokens + ' active token(s))</div>'
          ).join('');
        }

        const tbody = document.getElementById('auditBody');
        if (!audit.entries.length) {
          tbody.innerHTML = '<tr><td colspan="5">No tool calls recorded yet.</td></tr>';
        } else {
          tbody.innerHTML = audit.entries.map(e => {
            const cls = e.outcome === 'ok' ? 'tag-ok' : e.outcome === 'blocked' ? 'tag-blocked' : 'tag-error';
            const esc = s => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
            return '<tr><td>' + esc(e.at.slice(11, 19)) + '</td><td>' + esc(e.principal) + '</td><td><code>' + esc(e.tool) +
              '</code></td><td class="' + cls + '">' + esc(e.outcome) + '</td><td>' + esc(e.summary || e.reason) + '</td></tr>';
          }).join('');
        }
      } catch (err) {
        setFeedback('Refresh error: ' + err.message);
      }
    }

    document.getElementById('togglePauseBtn').addEventListener('click', async () => {
      const nextPath = currentStatus?.security?.paused ? '/api/resume' : '/api/pause';
      await api('POST', nextPath);
      setFeedback(nextPath === '/api/pause' ? 'Bridge paused. All remote tool calls are now blocked.' : 'Bridge resumed.');
      await refresh();
    });
    document.getElementById('copyUrlBtn').addEventListener('click', () => copyText(currentStatus?.mcpUrl || '', 'MCP URL'));
    document.getElementById('togglePinBtn').addEventListener('click', () => {
      pinVisible = !pinVisible;
      document.getElementById('togglePinBtn').textContent = pinVisible ? 'Hide PIN' : 'Reveal PIN';
      if (currentStatus) document.getElementById('pinValue').textContent = pinVisible ? currentStatus.operatorPin : '••••-••••-••••';
    });
    document.getElementById('copyPinBtn').addEventListener('click', () => copyText(currentStatus?.operatorPin || '', 'Operator PIN'));
    document.getElementById('copyPromptBtn').addEventListener('click', () => copyText(DOT_PROMPT, 'Dot self-check prompt'));
    document.getElementById('rotatePinBtn').addEventListener('click', async () => {
      await api('POST', '/api/rotate-pin');
      setFeedback('Operator PIN rotated.');
      await refresh();
    });
    document.getElementById('revokeAllBtn').addEventListener('click', async () => {
      await api('POST', '/api/revoke-all');
      setFeedback('All OAuth tokens revoked.');
      await refresh();
    });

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
          tools: 18,
          tunnelMode,
          mcpUrl: `${resolvePublicOrigin(req)}/mcp`,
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
        const out = oauth.handleAuthorizePost(new URLSearchParams(raw));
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
        const out = oauth.handleToken(params);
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

      // Strictly Localhost-Only Operator UI & Control API
      if (pathname === '/' || pathname === '/ui' || pathname.startsWith('/api/')) {
        if (!isStrictlyLocalRequest(req)) {
          return sendJson(res, 403, { error: 'local_operator_only' });
        }
        if (req.method === 'GET' && (pathname === '/' || pathname === '/ui')) {
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
            'X-Frame-Options': 'DENY',
          });
          res.end(renderLocalUi());
          return;
        }
        if (!hasValidLocalToken(req)) {
          return sendJson(res, 403, { error: 'missing_local_control_token' });
        }
        if (req.method === 'GET' && pathname === '/api/status') {
          const origin = publicBaseUrl || `http://127.0.0.1:${boundPort}`;
          return sendJson(res, 200, {
            ok: true,
            port: boundPort,
            publicBaseUrl: origin,
            mcpUrl: `${origin}/mcp`,
            tunnelMode,
            tunnelDetail,
            operatorPin: oauth.getOperatorPin(),
            clients: oauth.listClients(),
            security: security.getState(),
            dotPrompt: buildDotMaintenancePrompt(`${origin}/mcp`),
          });
        }
        if (req.method === 'GET' && pathname === '/api/audit') {
          const limit = Number(url.searchParams.get('limit') || 50);
          return sendJson(res, 200, { ok: true, entries: security.getRecentAudit(limit) });
        }
        if (req.method === 'POST' && pathname === '/api/pause') {
          security.setPaused(true);
          return sendJson(res, 200, { ok: true, paused: true });
        }
        if (req.method === 'POST' && pathname === '/api/resume') {
          security.setPaused(false);
          return sendJson(res, 200, { ok: true, paused: false });
        }
        if (req.method === 'POST' && pathname === '/api/revoke-all') {
          oauth.revokeAll();
          sessions.clear();
          return sendJson(res, 200, { ok: true, revoked: true });
        }
        if (req.method === 'POST' && pathname === '/api/rotate-pin') {
          const nextPin = oauth.rotatePin();
          return sendJson(res, 200, { ok: true, operatorPin: nextPin });
        }
        return sendJson(res, 404, { error: 'not_found' });
      }

      return sendJson(res, 404, { error: 'not_found' }, cors);
    } catch {
      if (!res.headersSent) sendJson(res, 500, { error: 'internal_error' });
    }
  });

  return {
    server,
    oauth,
    security,
    mcpRuntime,
    localControlToken,
    localTokenFile,
    setTunnelInfo({ mode, baseUrl, detail } = {}) {
      if (typeof mode === 'string') tunnelMode = mode;
      if (typeof baseUrl === 'string') publicBaseUrl = baseUrl.replace(/\/+$/, '');
      if (typeof detail === 'string') tunnelDetail = detail;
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
