import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const READ_ONLY_TOOLS = new Set([
  'echo',
  'windows_status',
  'list_processes',
  'read_process_output',
  'read_file',
  'list_directory',
  'stat_file',
  'search_files',
]);

export const DESTRUCTIVE_TOOLS = new Set([
  'windows_powershell',
  'start_process',
  'interact_with_process',
  'kill_process',
  'write_file',
  'edit_file',
  'create_directory',
  'move_file',
  'ssh_exec',
  'research_ssh',
]);

export const FILESYSTEM_PATH_ARGS = new Map([
  ['read_file', ['path']],
  ['write_file', ['path']],
  ['edit_file', ['path']],
  ['create_directory', ['path']],
  ['list_directory', ['path']],
  ['move_file', ['source', 'destination']],
  ['stat_file', ['path']],
  ['search_files', ['path']],
]);

const SENSITIVE_PATH_PATTERNS = [
  /(?:^|[\\/])\.ssh[\\/](?:id_[a-z0-9_.-]+|.*\.(?:pem|ppk|key))$/i,
  /(?:^|[\\/])\.aws[\\/]credentials$/i,
  /(?:^|[\\/])\.azure[\\/]accessTokens\.json$/i,
  /(?:^|[\\/])\.npmrc$/i,
  /(?:^|[\\/])\.git-credentials$/i,
  /(?:^|[\\/])google[\\/]chrome[\\/]user data[\\/].*[\\/](?:login data|cookies|local state)$/i,
  /(?:^|[\\/])microsoft[\\/]edge[\\/]user data[\\/].*[\\/](?:login data|cookies|local state)$/i,
  /(?:^|[\\/])agentcontinuebridge[\\/](?:oauth-state\.json|operator-pin\.txt|bearer-token\.txt)$/i,
];

const SENSITIVE_SHELL_PATTERNS = [
  /agentcontinuebridge[\\/](?:oauth-state\.json|operator-pin\.txt|bearer-token\.txt)/i,
  /google[\\/]chrome[\\/]user data[\\/].*[\\/](?:login data|cookies)/i,
  /microsoft[\\/]edge[\\/]user data[\\/].*[\\/](?:login data|cookies)/i,
];

function expandUserPath(rawPath, homedir) {
  if (typeof rawPath !== 'string' || !rawPath.trim()) return '';
  const trimmed = rawPath.trim();
  if (trimmed === '~') return homedir;
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.join(homedir, trimmed.slice(2));
  }
  return path.resolve(trimmed);
}

function normalizeForComparison(targetPath, platform) {
  let resolved = path.resolve(targetPath);
  try {
    resolved = fs.realpathSync.native(resolved);
  } catch {
    // Walk up to the nearest existing ancestor so symlinks/junctions in parent directories are resolved.
    let current = resolved;
    const suffix = [];
    for (let depth = 0; depth < 32; depth++) {
      const parent = path.dirname(current);
      if (parent === current) break;
      suffix.unshift(path.basename(current));
      current = parent;
      try {
        resolved = path.join(fs.realpathSync.native(current), ...suffix);
        break;
      } catch { /* keep walking up */ }
    }
  }
  return platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isWithinRoot(candidate, root, platform) {
  const normCandidate = normalizeForComparison(candidate, platform);
  const normRoot = normalizeForComparison(root, platform);
  if (normCandidate === normRoot) return true;
  const sep = platform === 'win32' ? '\\' : '/';
  const prefix = normRoot.endsWith(sep) ? normRoot : normRoot + sep;
  return normCandidate.startsWith(prefix);
}

function sanitizeAuditString(value, maxLen = 160) {
  if (typeof value !== 'string') return '';
  const redacted = value
    .replace(/(?:Bearer|sk-[a-zA-Z0-9_-]{8,}|ghp_[a-zA-Z0-9]{10,}|eyJ[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+)/g, '[REDACTED]')
    .replace(/[\r\n\t]+/g, ' ')
    .trim();
  return redacted.length > maxLen ? redacted.slice(0, maxLen) + '...' : redacted;
}

export function annotateToolDefinition(tool) {
  const readOnly = READ_ONLY_TOOLS.has(tool.name);
  const destructive = DESTRUCTIVE_TOOLS.has(tool.name);
  return {
    ...tool,
    annotations: {
      title: tool.name,
      readOnlyHint: readOnly,
      destructiveHint: destructive,
      idempotentHint: readOnly,
      openWorldHint: tool.name === 'windows_powershell' || tool.name === 'ssh_exec' || tool.name === 'research_ssh',
    },
  };
}

export function createSecurityGuard(options = {}) {
  const platform = options.platform ?? process.platform;
  const homedir = options.homedir ?? os.homedir();
  const auditLogPath = options.auditLogPath ?? null;
  const now = options.now ?? (() => Date.now());
  const maxAuditMemory = Number.isInteger(options.maxAuditMemory) && options.maxAuditMemory > 0 ? options.maxAuditMemory : 200;

  let paused = options.paused === true;
  let fullAccess = options.fullAccess !== false;
  let protectSensitivePaths = options.protectSensitivePaths !== false;
  let workspaceRoots = Array.isArray(options.workspaceRoots)
    ? options.workspaceRoots.filter(r => typeof r === 'string' && r.trim()).map(r => expandUserPath(r, homedir))
    : [];

  const recentAudit = [];
  let totalCalls = 0;
  let blockedCalls = 0;

  function checkSensitivePath(resolvedPath) {
    if (!protectSensitivePaths) return false;
    return SENSITIVE_PATH_PATTERNS.some(pattern => pattern.test(resolvedPath));
  }

  function evaluateToolCall({ toolName, args = {}, principal = 'unknown' } = {}) {
    if (paused) {
      return { allowed: false, code: 'bridge_paused', message: 'Bridge is currently paused by the local Windows operator (Kill Switch active).' };
    }
    if (typeof toolName !== 'string' || !toolName) {
      return { allowed: false, code: 'invalid_tool', message: 'Tool name is required.' };
    }

    const pathFields = FILESYSTEM_PATH_ARGS.get(toolName);
    if (pathFields) {
      for (const field of pathFields) {
        const raw = args?.[field];
        if (typeof raw !== 'string' || !raw.trim()) continue;
        const resolved = expandUserPath(raw, homedir);
        if (checkSensitivePath(resolved)) {
          return {
            allowed: false,
            code: 'sensitive_path_blocked',
            message: `Access to sensitive credential/key path is blocked by default security guardrails (${field}).`,
          };
        }
        if (!fullAccess && workspaceRoots.length > 0 && !workspaceRoots.some(root => isWithinRoot(resolved, root, platform))) {
          return {
            allowed: false,
            code: 'outside_workspace',
            message: `Target path is outside allowed workspace roots (${field}). Enable Full User Access or add the workspace root in Bridge settings.`,
          };
        }
      }
    }

    if (protectSensitivePaths && (toolName === 'windows_powershell' || toolName === 'start_process')) {
      const inspected = toolName === 'windows_powershell'
        ? String(args?.script ?? '')
        : `${String(args?.command ?? '')} ${Array.isArray(args?.args) ? args.args.join(' ') : ''}`;
      if (SENSITIVE_SHELL_PATTERNS.some(pattern => pattern.test(inspected))) {
        return {
          allowed: false,
          code: 'sensitive_shell_blocked',
          message: 'Command references protected bridge/browser credential files blocked by default security guardrails.',
        };
      }
    }

    return { allowed: true, code: 'allowed', principal };
  }

  function summarizeArgs(toolName, args) {
    if (!args || typeof args !== 'object') return '';
    if (toolName === 'windows_powershell') return sanitizeAuditString(args.script, 120);
    if (toolName === 'ssh_exec' || toolName === 'research_ssh') {
      return sanitizeAuditString(`${args.host || args.target || ''}: ${args.command || ''}`, 120);
    }
    if (typeof args.path === 'string') return sanitizeAuditString(args.path, 120);
    if (typeof args.source === 'string') return sanitizeAuditString(`${args.source} -> ${args.destination || ''}`, 120);
    if (typeof args.command === 'string') return sanitizeAuditString(args.command, 120);
    if (typeof args.sessionId === 'string') return sanitizeAuditString(`session:${args.sessionId}`, 80);
    return '';
  }

  function recordAudit({ principal = 'unknown', toolName = 'unknown', args = null, outcome = 'ok', reason = '', durationMs = 0 } = {}) {
    totalCalls += 1;
    if (outcome === 'blocked') blockedCalls += 1;
    const entry = {
      at: new Date(now()).toISOString(),
      principal: sanitizeAuditString(String(principal), 64),
      tool: sanitizeAuditString(String(toolName), 64),
      outcome: sanitizeAuditString(String(outcome), 32),
      ...(reason ? { reason: sanitizeAuditString(String(reason), 80) } : {}),
      durationMs: Number.isFinite(durationMs) ? Math.max(0, Math.round(durationMs)) : 0,
      summary: summarizeArgs(toolName, args),
    };
    recentAudit.push(entry);
    while (recentAudit.length > maxAuditMemory) recentAudit.shift();
    if (auditLogPath) {
      try {
        fs.mkdirSync(path.dirname(auditLogPath), { recursive: true });
        fs.appendFileSync(auditLogPath, JSON.stringify(entry) + '\n', 'utf8');
      } catch { /* Never break tool execution on non-fatal audit log write error */ }
    }
    return entry;
  }

  return {
    evaluateToolCall,
    recordAudit,
    getState() {
      return {
        paused,
        fullAccess,
        protectSensitivePaths,
        workspaceRoots: [...workspaceRoots],
        totalCalls,
        blockedCalls,
      };
    },
    isPaused: () => paused,
    setPaused(next) {
      paused = Boolean(next);
      return paused;
    },
    setPolicy(next = {}) {
      if (typeof next.fullAccess === 'boolean') fullAccess = next.fullAccess;
      if (typeof next.protectSensitivePaths === 'boolean') protectSensitivePaths = next.protectSensitivePaths;
      if (Array.isArray(next.workspaceRoots)) {
        workspaceRoots = next.workspaceRoots.filter(r => typeof r === 'string' && r.trim()).map(r => expandUserPath(r, homedir));
      }
      return this.getState();
    },
    getRecentAudit(limit = 50) {
      const count = Math.max(1, Math.min(maxAuditMemory, Number(limit) || 50));
      return recentAudit.slice(-count).reverse();
    },
  };
}
