import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SERVER_NAME = 'agent-continue-windows-full-mcp';
export const SERVER_VERSION = '3.9.0';
const SUPPORTED_MCP_PROTOCOLS = new Set(['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25']);
const DISCOVER_PROTOCOL = '2026-07-28';
const MAX_FRAME_BYTES = 8 * 1024 * 1024;
const MAX_HEADER_BYTES = 8192;
const MAX_SCRIPT_CHARS = 262144;
const MAX_COMMAND_OUTPUT_BYTES = 4 * 1024 * 1024;
const MAX_SESSION_RING_BYTES = 2 * 1024 * 1024;
const MAX_SESSIONS = 32;
const MAX_READ_BYTES = 4 * 1024 * 1024;
const DEFAULT_READ_BYTES = 1024 * 1024;
const MAX_HASH_FILE_BYTES = 64 * 1024 * 1024;
const MAX_SEARCH_FILE_BYTES = 2 * 1024 * 1024;
const VPN_ADAPTER_PATTERN = 'Cisco AnyConnect|Cisco Secure Client|Sangfor SSL VPN|Sangfor VPN|EasyConnect';
const STRIPPED_ENV_PATTERN = /^(?:OPENAI_ADMIN_KEY|TUNNEL_|CONTROL_PLANE_|MCP_STDIO_SEND_INITIALIZED_NOTIFICATION$)/i;

// Fixed ASCII bootstrap that reads UTF-8 script bytes directly from raw stdin and executes via ScriptBlock::Create,
// avoiding powershell.exe `-Command -` OEM codepage corruption and multiline if/try/catch REPL truncation.
const POWERSHELL_UTF8_BOOTSTRAP = [
  '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)',
  '$OutputEncoding = [Console]::OutputEncoding',
  '$__acIn = [System.IO.StreamReader]::new([Console]::OpenStandardInput(), [System.Text.UTF8Encoding]::new($false))',
  '$__acCode = $__acIn.ReadToEnd()',
  '$__acIn.Close()',
  '& ([ScriptBlock]::Create($__acCode))',
  'if ($LASTEXITCODE -is [int] -and $LASTEXITCODE -ne 0) { exit $LASTEXITCODE }',
].join('; ');

const READ_ANNOTATIONS = Object.freeze({
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
});
const MUTATION_ANNOTATIONS = Object.freeze({
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: true,
});

export const TOOLS = Object.freeze([
  {
    name: 'echo',
    description: 'Echo text back to verify local Windows MCP connectivity and round-trip latency.',
    annotations: READ_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['message'],
      properties: {
        message: { type: 'string', minLength: 1, maxLength: 4096 },
      },
    },
  },
  {
    name: 'windows_status',
    description: 'Inspect current logged-in Windows user, OS/memory status, VPN/EasyConnect adapters, and configured ~/.ssh/config host aliases.',
    annotations: READ_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        includeSshHosts: { type: 'boolean' },
      },
    },
  },
  {
    name: 'windows_powershell',
    description: 'Execute unrestricted Windows PowerShell (or pwsh) as the current logged-in user with UTF-8 output, custom working directory, and timeouts up to 3600 seconds.',
    annotations: MUTATION_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['script'],
      properties: {
        script: { type: 'string', minLength: 1, maxLength: MAX_SCRIPT_CHARS },
        cwd: { type: 'string', minLength: 1, maxLength: 4096 },
        timeoutSeconds: { type: 'integer', minimum: 1, maximum: 3600 },
        shell: { type: 'string', enum: ['powershell', 'pwsh'] },
      },
    },
  },
  {
    name: 'start_process',
    description: 'Start a persistent background or interactive CLI process (PowerShell, cmd, ssh, python, node, build/training tasks) and return its sessionId and initial output.',
    annotations: MUTATION_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['command'],
      properties: {
        command: { type: 'string', minLength: 1, maxLength: 4096 },
        args: { type: 'array', maxItems: 128, items: { type: 'string', maxLength: 16384 } },
        cwd: { type: 'string', minLength: 1, maxLength: 4096 },
        shell: { type: 'boolean' },
        initialWaitMs: { type: 'integer', minimum: 0, maximum: 30000 },
      },
    },
  },
  {
    name: 'interact_with_process',
    description: 'Send stdin input to a running background/interactive process session and read incremental output.',
    annotations: MUTATION_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['sessionId', 'input'],
      properties: {
        sessionId: { type: 'string', minLength: 1, maxLength: 128 },
        input: { type: 'string', maxLength: MAX_SCRIPT_CHARS },
        appendNewline: { type: 'boolean' },
        waitMs: { type: 'integer', minimum: 0, maximum: 30000 },
      },
    },
  },
  {
    name: 'read_process_output',
    description: 'Read incremental or full buffered stdout/stderr and exit status from a managed process session.',
    annotations: READ_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['sessionId'],
      properties: {
        sessionId: { type: 'string', minLength: 1, maxLength: 128 },
        waitMs: { type: 'integer', minimum: 0, maximum: 30000 },
        fromStart: { type: 'boolean' },
      },
    },
  },
  {
    name: 'list_processes',
    description: 'List managed background process sessions and optionally query running OS processes.',
    annotations: READ_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        includeSystem: { type: 'boolean' },
        filter: { type: 'string', maxLength: 256 },
      },
    },
  },
  {
    name: 'kill_process',
    description: 'Terminate a managed process session by sessionId or a current-user OS process tree by PID.',
    annotations: MUTATION_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        sessionId: { type: 'string', minLength: 1, maxLength: 128 },
        pid: { type: 'integer', minimum: 1, maximum: 2147483647 },
        force: { type: 'boolean' },
      },
    },
  },
  {
    name: 'read_file',
    description: 'Read a file from any drive or folder accessible to the current Windows user (UTF-8 text with optional line slicing, or base64 binary).',
    annotations: READ_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['path'],
      properties: {
        path: { type: 'string', minLength: 1, maxLength: 4096 },
        encoding: { type: 'string', enum: ['utf8', 'base64'] },
        startLine: { type: 'integer', minimum: 1, maximum: 10000000 },
        endLine: { type: 'integer', minimum: 1, maximum: 10000000 },
        maxBytes: { type: 'integer', minimum: 1, maximum: MAX_READ_BYTES },
      },
    },
  },
  {
    name: 'write_file',
    description: 'Create, overwrite, or append to a file in any folder accessible to the current Windows user.',
    annotations: MUTATION_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['path', 'content'],
      properties: {
        path: { type: 'string', minLength: 1, maxLength: 4096 },
        content: { type: 'string' },
        encoding: { type: 'string', enum: ['utf8', 'base64'] },
        mode: { type: 'string', enum: ['overwrite', 'append'] },
        createDirs: { type: 'boolean' },
      },
    },
  },
  {
    name: 'edit_file',
    description: 'Apply exact target-to-replacement text edits to a UTF-8 file atomically; fails closed if any target is missing or ambiguous.',
    annotations: MUTATION_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['path', 'edits'],
      properties: {
        path: { type: 'string', minLength: 1, maxLength: 4096 },
        replaceAll: { type: 'boolean' },
        edits: {
          type: 'array',
          minItems: 1,
          maxItems: 100,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['target', 'replacement'],
            properties: {
              target: { type: 'string', minLength: 1 },
              replacement: { type: 'string' },
            },
          },
        },
      },
    },
  },
  {
    name: 'create_directory',
    description: 'Create a directory and any missing parent directories.',
    annotations: MUTATION_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['path'],
      properties: {
        path: { type: 'string', minLength: 1, maxLength: 4096 },
      },
    },
  },
  {
    name: 'list_directory',
    description: 'List files and directories at a path with optional bounded recursion and substring filtering.',
    annotations: READ_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['path'],
      properties: {
        path: { type: 'string', minLength: 1, maxLength: 4096 },
        recursive: { type: 'boolean' },
        maxDepth: { type: 'integer', minimum: 1, maximum: 8 },
        maxEntries: { type: 'integer', minimum: 1, maximum: 2000 },
        filter: { type: 'string', maxLength: 256 },
      },
    },
  },
  {
    name: 'move_file',
    description: 'Move, rename, or copy a file or directory.',
    annotations: MUTATION_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['source', 'destination'],
      properties: {
        source: { type: 'string', minLength: 1, maxLength: 4096 },
        destination: { type: 'string', minLength: 1, maxLength: 4096 },
        copy: { type: 'boolean' },
        overwrite: { type: 'boolean' },
      },
    },
  },
  {
    name: 'stat_file',
    description: 'Inspect file or directory existence, size, modification timestamp, realpath, and optional SHA-256 digest.',
    annotations: READ_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['path'],
      properties: {
        path: { type: 'string', minLength: 1, maxLength: 4096 },
        computeSha256: { type: 'boolean' },
      },
    },
  },
  {
    name: 'search_files',
    description: 'Search UTF-8 text files under a directory for literal text or regular expressions.',
    annotations: READ_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['path', 'pattern'],
      properties: {
        path: { type: 'string', minLength: 1, maxLength: 4096 },
        pattern: { type: 'string', minLength: 1, maxLength: 256 },
        isRegex: { type: 'boolean' },
        filePattern: { type: 'string', maxLength: 128 },
        caseSensitive: { type: 'boolean' },
        maxResults: { type: 'integer', minimum: 1, maximum: 500 },
        maxDepth: { type: 'integer', minimum: 1, maximum: 12 },
      },
    },
  },
  {
    name: 'ssh_exec',
    description: 'Execute shell commands on any remote Linux/macOS/Windows server via Windows OpenSSH jump-host (supports any ~/.ssh/config alias or user@host).',
    annotations: MUTATION_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['host', 'script'],
      properties: {
        host: { type: 'string', minLength: 1, maxLength: 253 },
        script: { type: 'string', minLength: 1, maxLength: MAX_SCRIPT_CHARS },
        port: { type: 'integer', minimum: 1, maximum: 65535 },
        user: { type: 'string', minLength: 1, maxLength: 64 },
        identityFile: { type: 'string', minLength: 1, maxLength: 4096 },
        jumpHost: { type: 'string', minLength: 1, maxLength: 253 },
        timeoutSeconds: { type: 'integer', minimum: 1, maximum: 3600 },
        requireVpn: { type: 'boolean' },
      },
    },
  },
  {
    name: 'research_ssh',
    description: 'Backward-compatible SSH jump-host execution alias supporting zye-15, zye-18, and any other SSH host or ~/.ssh/config alias.',
    annotations: MUTATION_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['host', 'script'],
      properties: {
        host: { type: 'string', minLength: 1, maxLength: 253 },
        script: { type: 'string', minLength: 1, maxLength: MAX_SCRIPT_CHARS },
        port: { type: 'integer', minimum: 1, maximum: 65535 },
        user: { type: 'string', minLength: 1, maxLength: 64 },
        identityFile: { type: 'string', minLength: 1, maxLength: 4096 },
        jumpHost: { type: 'string', minLength: 1, maxLength: 253 },
        timeoutSeconds: { type: 'integer', minimum: 1, maximum: 3600 },
        requireVpn: { type: 'boolean' },
      },
    },
  },
]);

export function buildChildEnv(parentEnv = process.env) {
  const env = {};
  if (!parentEnv || typeof parentEnv !== 'object') return env;
  for (const [key, value] of Object.entries(parentEnv)) {
    if (value === undefined || STRIPPED_ENV_PATTERN.test(key)) continue;
    env[key] = String(value);
  }
  return env;
}

function expandHomePath(rawPath, homedir = os.homedir()) {
  if (typeof rawPath !== 'string' || !rawPath.trim() || rawPath.includes('\0')) {
    throw new Error('Invalid file path.');
  }
  const trimmed = rawPath.trim();
  if (trimmed === '~') return path.resolve(homedir);
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.resolve(homedir, trimmed.slice(2));
  }
  return path.resolve(trimmed);
}

export function validateSshIdentityFile(rawPath, { platform = process.platform, homedir = os.homedir() } = {}) {
  if (typeof rawPath !== 'string' || !rawPath.trim() || /[\x00-\x1f\x7f]/.test(rawPath)) {
    throw new Error('Invalid SSH identityFile path.');
  }
  const trimmed = rawPath.trim();
  if (trimmed.startsWith('-') || /^[\\/]{2}/.test(trimmed)) {
    throw new Error('SSH identityFile must be a local non-UNC file path.');
  }
  const expanded = trimmed === '~'
    ? homedir
    : (trimmed.startsWith('~/') || trimmed.startsWith('~\\'))
      ? (platform === 'win32' ? path.win32.join(homedir, trimmed.slice(2)) : path.posix.join(homedir, trimmed.slice(2)))
      : trimmed;
  if (/^[\\/]{2}/.test(expanded)) {
    throw new Error('SSH identityFile must not target a UNC or network share.');
  }
  const resolved = platform === 'win32' ? path.win32.resolve(expanded) : path.resolve(expanded);
  if (/^[\\/]{2}/.test(resolved)) {
    throw new Error('SSH identityFile resolved to a forbidden UNC or device path.');
  }
  if (platform === 'win32' && !/^[A-Za-z]:\\/.test(resolved)) {
    throw new Error('SSH identityFile on Windows must reside on a local drive letter.');
  }
  let info;
  try {
    info = fs.lstatSync(resolved);
  } catch {
    throw new Error('SSH identityFile does not exist or is unreadable.');
  }
  if (!info.isFile() || info.isSymbolicLink()) {
    throw new Error('SSH identityFile must be a regular non-symlink file.');
  }
  let real;
  try {
    real = fs.realpathSync.native(resolved);
  } catch {
    throw new Error('SSH identityFile realpath could not be verified.');
  }
  if (/^[\\/]{2}/.test(real) || (platform === 'win32' && !/^[A-Za-z]:\\/.test(real))) {
    throw new Error('SSH identityFile realpath points outside local drives (reparse/UNC blocked).');
  }
  return real;
}

export function parseSshConfigHostAliases(configText) {
  if (typeof configText !== 'string') return [];
  const aliases = [];
  const seen = new Set();
  for (const rawLine of configText.split(/\r?\n/)) {
    const stripped = rawLine.replace(/#.*$/, '').trim();
    if (!stripped) continue;
    const match = /^Host\s+(.+)$/i.exec(stripped);
    if (!match) continue;
    for (const token of match[1].trim().split(/\s+/)) {
      const clean = token.replace(/^"|"$/g, '');
      if (!clean || clean.includes('*') || clean.includes('?') || clean.startsWith('!') || clean.startsWith('-')) continue;
      if (!seen.has(clean)) {
        seen.add(clean);
        aliases.push(clean);
        if (aliases.length >= 128) return aliases;
      }
    }
  }
  return aliases;
}

function terminateProcessTreeSync(pid, env = process.env, platform = process.platform) {
  if (!Number.isInteger(pid) || pid <= 0) return;
  if (platform === 'win32') {
    const sysRoot = env?.SystemRoot || process.env.SystemRoot || 'C:\\Windows';
    const taskkill = path.win32.join(sysRoot, 'System32', 'taskkill.exe');
    try {
      spawnSync(taskkill, ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 3000 });
      return;
    } catch { /* fall through */ }
  }
  try { process.kill(pid, 'SIGKILL'); } catch { }
}

class RingStreamBuffer {
  constructor(limitBytes = MAX_SESSION_RING_BYTES) {
    this.limitBytes = limitBytes;
    this.chunks = [];
    this.bufferedBytes = 0;
    this.totalBytesWritten = 0;
    this.readOffset = 0;
  }

  push(chunk) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
    if (!buf.length) return;
    if (buf.length >= this.limitBytes) {
      const tail = buf.subarray(buf.length - this.limitBytes);
      this.chunks = [tail];
      this.bufferedBytes = tail.length;
      this.totalBytesWritten += buf.length;
      return;
    }
    this.chunks.push(buf);
    this.bufferedBytes += buf.length;
    this.totalBytesWritten += buf.length;
    while (this.bufferedBytes > this.limitBytes && this.chunks.length > 0) {
      const overflow = this.bufferedBytes - this.limitBytes;
      const head = this.chunks[0];
      if (head.length <= overflow) {
        this.chunks.shift();
        this.bufferedBytes -= head.length;
      } else {
        this.chunks[0] = head.subarray(overflow);
        this.bufferedBytes -= overflow;
      }
    }
  }

  read({ fromStart = false } = {}) {
    const earliestOffset = this.totalBytesWritten - this.bufferedBytes;
    const targetOffset = fromStart ? earliestOffset : Math.max(this.readOffset, earliestOffset);
    const skip = Math.max(0, targetOffset - earliestOffset);
    const full = this.chunks.length === 0 ? Buffer.alloc(0) : Buffer.concat(this.chunks, this.bufferedBytes);
    const slice = skip >= full.length ? Buffer.alloc(0) : full.subarray(skip);
    this.readOffset = this.totalBytesWritten;
    return slice.toString('utf8');
  }
}

export function createWindowsFullMcpRuntime(options = {}) {
  const platform = options.platform ?? process.platform;
  const baseEnv = options.env ?? process.env;
  const spawnImpl = options.spawn ?? spawn;
  const homedir = options.homedir ?? os.homedir();
  const activeEphemeralPids = new Set();
  const sessions = new Map();

  function cleanupAllChildren() {
    for (const pid of activeEphemeralPids) {
      terminateProcessTreeSync(pid, baseEnv, platform);
    }
    activeEphemeralPids.clear();
    for (const session of sessions.values()) {
      if (session.running && session.pid) {
        terminateProcessTreeSync(session.pid, baseEnv, platform);
      }
      try { session.child?.stdin?.destroy(); } catch { }
      try { session.child?.stdout?.destroy(); } catch { }
      try { session.child?.stderr?.destroy(); } catch { }
      session.running = false;
    }
  }

  function runBoundedChild({ file, args, cwd, timeoutSeconds, stdinBytes }) {
    return new Promise((resolve, reject) => {
      const env = buildChildEnv(baseEnv);
      let resolvedCwd;
      if (cwd !== undefined) {
        resolvedCwd = expandHomePath(cwd, homedir);
        let dirStat;
        try { dirStat = fs.statSync(resolvedCwd); } catch {
          reject(new Error(`Working directory does not exist: ${resolvedCwd}`));
          return;
        }
        if (!dirStat.isDirectory()) {
          reject(new Error(`Working directory is not a directory: ${resolvedCwd}`));
          return;
        }
      }
      let child;
      try {
        child = spawnImpl(file, args, {
          cwd: resolvedCwd,
          env,
          shell: false,
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
        });
      } catch (err) {
        reject(new Error(`Failed to launch executable: ${err?.message || 'spawn_failed'}`));
        return;
      }

      const pid = Number.isInteger(child.pid) && child.pid > 0 ? child.pid : null;
      if (pid) activeEphemeralPids.add(pid);

      const stdoutChunks = [];
      const stderrChunks = [];
      let stdoutBytes = 0;
      let stderrBytes = 0;
      let truncated = false;
      let timedOut = false;
      let settled = false;

      const finish = payload => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (pid) activeEphemeralPids.delete(pid);
        resolve(payload);
      };

      child.stdin?.on('error', () => {});
      child.stdout?.on('data', chunk => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
        if (stdoutBytes < MAX_COMMAND_OUTPUT_BYTES) {
          const room = MAX_COMMAND_OUTPUT_BYTES - stdoutBytes;
          if (buf.length <= room) {
            stdoutChunks.push(buf);
            stdoutBytes += buf.length;
          } else {
            stdoutChunks.push(buf.subarray(0, room));
            stdoutBytes += room;
            truncated = true;
          }
        } else {
          truncated = true;
        }
      });
      child.stderr?.on('data', chunk => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
        if (stderrBytes < MAX_COMMAND_OUTPUT_BYTES) {
          const room = MAX_COMMAND_OUTPUT_BYTES - stderrBytes;
          if (buf.length <= room) {
            stderrChunks.push(buf);
            stderrBytes += buf.length;
          } else {
            stderrChunks.push(buf.subarray(0, room));
            stderrBytes += room;
            truncated = true;
          }
        } else {
          truncated = true;
        }
      });

      const timer = setTimeout(() => {
        timedOut = true;
        if (pid) terminateProcessTreeSync(pid, baseEnv, platform);
        try { child.kill('SIGKILL'); } catch { }
        try { child.stdin?.destroy(); } catch { }
        try { child.stdout?.destroy(); } catch { }
        try { child.stderr?.destroy(); } catch { }
      }, timeoutSeconds * 1000);

      child.on('error', err => {
        finish({
          exitCode: null,
          outcome: 'failed',
          timedOut: false,
          truncated,
          stdout: Buffer.concat(stdoutChunks, stdoutBytes).toString('utf8'),
          stderr: (Buffer.concat(stderrChunks, stderrBytes).toString('utf8') + '\n' + (err?.message || 'process_error')).trim(),
          automaticReplay: false,
        });
      });

      child.on('close', code => {
        const exitCode = Number.isInteger(code) ? code : null;
        const outcome = timedOut ? 'timed_out' : exitCode === 0 ? 'completed' : 'failed';
        finish({
          exitCode,
          outcome,
          timedOut,
          truncated,
          stdout: Buffer.concat(stdoutChunks, stdoutBytes).toString('utf8'),
          stderr: Buffer.concat(stderrChunks, stderrBytes).toString('utf8'),
          automaticReplay: false,
        });
      });

      if (stdinBytes && child.stdin) {
        child.stdin.end(stdinBytes);
      } else {
        child.stdin?.end();
      }
    });
  }

  function resolvePowerShellBinary(shellKind = 'powershell') {
    if (shellKind === 'pwsh') return 'pwsh';
    if (platform === 'win32') {
      const sysRoot = baseEnv?.SystemRoot || process.env.SystemRoot || 'C:\\Windows';
      const candidate = path.win32.join(sysRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      if (fs.existsSync(candidate)) return candidate;
    }
    return 'powershell';
  }

  function resolveSshBinary() {
    if (options.sshPath) return options.sshPath;
    if (platform === 'win32') {
      const sysRoot = baseEnv?.SystemRoot || process.env.SystemRoot || 'C:\\Windows';
      const candidate = path.win32.join(sysRoot, 'System32', 'OpenSSH', 'ssh.exe');
      if (fs.existsSync(candidate)) return candidate;
    }
    return 'ssh';
  }

  async function execPowerShell(args) {
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Invalid arguments.');
    if (typeof args.script !== 'string' || !args.script.trim() || args.script.length > MAX_SCRIPT_CHARS) {
      throw new Error(`script must be a non-empty string up to ${MAX_SCRIPT_CHARS} characters.`);
    }
    const timeoutSeconds = args.timeoutSeconds ?? 120;
    if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > 3600) {
      throw new Error('timeoutSeconds must be an integer between 1 and 3600.');
    }
    const shellKind = args.shell ?? 'powershell';
    if (!['powershell', 'pwsh'].includes(shellKind)) {
      throw new Error('shell must be "powershell" or "pwsh".');
    }
    const exe = resolvePowerShellBinary(shellKind);
    return runBoundedChild({
      file: exe,
      args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', POWERSHELL_UTF8_BOOTSTRAP],
      cwd: args.cwd,
      timeoutSeconds,
      stdinBytes: Buffer.from(args.script, 'utf8'),
    });
  }

  async function execSsh(args) {
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Invalid arguments.');
    if (typeof args.host !== 'string' || !/^[A-Za-z0-9._@][A-Za-z0-9._@:-]{0,252}$/.test(args.host)) {
      throw new Error('Invalid SSH host (must not start with "-" or contain spaces/control characters).');
    }
    if (typeof args.script !== 'string' || !args.script.trim() || args.script.length > MAX_SCRIPT_CHARS) {
      throw new Error(`script must be a non-empty string up to ${MAX_SCRIPT_CHARS} characters.`);
    }
    const timeoutSeconds = args.timeoutSeconds ?? 120;
    if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > 3600) {
      throw new Error('timeoutSeconds must be an integer between 1 and 3600.');
    }
    if (args.port !== undefined && (!Number.isInteger(args.port) || args.port < 1 || args.port > 65535)) {
      throw new Error('port must be an integer between 1 and 65535.');
    }
    if (args.user !== undefined && (typeof args.user !== 'string' || !/^[A-Za-z0-9._][A-Za-z0-9._-]{0,63}$/.test(args.user))) {
      throw new Error('Invalid SSH user.');
    }
    if (args.jumpHost !== undefined && (typeof args.jumpHost !== 'string' || !/^[A-Za-z0-9._@][A-Za-z0-9._@:-]{0,252}$/.test(args.jumpHost))) {
      throw new Error('Invalid SSH jumpHost.');
    }
    let verifiedIdentity = null;
    if (args.identityFile !== undefined) {
      verifiedIdentity = validateSshIdentityFile(args.identityFile, { platform, homedir });
    }
    if (args.requireVpn === true && platform === 'win32') {
      const probe = `$a = @(Get-NetAdapter -ErrorAction SilentlyContinue | Where-Object { $_.InterfaceDescription -match '${VPN_ADAPTER_PATTERN}' -and $_.Status -eq 'Up' }); if ($a.Count -lt 1) { exit 3 }; [Console]::Write('VPN_UP')`;
      const vpn = await execPowerShell({ script: probe, timeoutSeconds: 15 });
      if (vpn.exitCode !== 0 || !vpn.stdout.includes('VPN_UP')) {
        throw new Error('VPN adapter is not confirmed Up while requireVpn=true. Reconnect VPN or omit requireVpn for direct routes.');
      }
    }
    const sshArgs = [
      '-T',
      '-o', 'BatchMode=yes',
      '-o', 'ConnectTimeout=15',
    ];
    if (args.port !== undefined) sshArgs.push('-p', String(args.port));
    if (verifiedIdentity) sshArgs.push('-i', verifiedIdentity);
    if (args.jumpHost !== undefined) sshArgs.push('-J', args.jumpHost);
    const destination = args.user ? `${args.user}@${args.host}` : args.host;
    sshArgs.push('--', destination, 'sh -s');
    return runBoundedChild({
      file: resolveSshBinary(),
      args: sshArgs,
      timeoutSeconds,
      stdinBytes: Buffer.from(args.script.endsWith('\n') ? args.script : args.script + '\n', 'utf8'),
    });
  }

  function evictExitedSessionsIfNeeded() {
    if (sessions.size < MAX_SESSIONS) return;
    for (const [id, entry] of sessions.entries()) {
      if (!entry.running) {
        sessions.delete(id);
        if (sessions.size < MAX_SESSIONS) return;
      }
    }
    if (sessions.size >= MAX_SESSIONS) {
      throw new Error(`Maximum concurrent process sessions (${MAX_SESSIONS}) reached; terminate an existing session first.`);
    }
  }

  function waitSessionActivity(session, waitMs) {
    if (waitMs <= 0 || !session.running) return Promise.resolve();
    return new Promise(resolve => {
      const done = () => {
        clearTimeout(timer);
        session.waiters.delete(done);
        resolve();
      };
      const timer = setTimeout(done, waitMs);
      session.waiters.add(done);
    });
  }

  async function startProcessTool(args) {
    if (!args || typeof args !== 'object' || typeof args.command !== 'string' || !args.command.trim()) {
      throw new Error('command must be a non-empty string.');
    }
    const cmdArgs = args.args ?? [];
    if (!Array.isArray(cmdArgs) || cmdArgs.some(item => typeof item !== 'string')) {
      throw new Error('args must be an array of strings.');
    }
    const initialWaitMs = args.initialWaitMs ?? 1000;
    if (!Number.isInteger(initialWaitMs) || initialWaitMs < 0 || initialWaitMs > 30000) {
      throw new Error('initialWaitMs must be between 0 and 30000.');
    }
    evictExitedSessionsIfNeeded();
    let resolvedCwd;
    if (args.cwd !== undefined) {
      resolvedCwd = expandHomePath(args.cwd, homedir);
      const st = await fsp.stat(resolvedCwd).catch(() => null);
      if (!st?.isDirectory()) throw new Error(`Working directory is not a valid directory: ${resolvedCwd}`);
    }
    const sessionId = 'proc_' + crypto.randomBytes(8).toString('hex');
    const child = spawnImpl(args.command, cmdArgs, {
      cwd: resolvedCwd,
      env: buildChildEnv(baseEnv),
      shell: args.shell === true,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const session = {
      sessionId,
      command: args.command,
      args: cmdArgs,
      cwd: resolvedCwd ?? process.cwd(),
      pid: Number.isInteger(child.pid) ? child.pid : null,
      running: true,
      exitCode: null,
      startedAt: new Date().toISOString(),
      stdout: new RingStreamBuffer(),
      stderr: new RingStreamBuffer(),
      waiters: new Set(),
      child,
    };
    const notify = () => {
      for (const w of [...session.waiters]) w();
    };
    child.stdin?.on('error', () => {});
    child.stdout?.on('data', chunk => { session.stdout.push(chunk); notify(); });
    child.stderr?.on('data', chunk => { session.stderr.push(chunk); notify(); });
    child.on('error', err => {
      session.stderr.push(`\n${err?.message || 'spawn_error'}\n`);
      session.running = false;
      notify();
    });
    child.on('close', code => {
      session.running = false;
      session.exitCode = Number.isInteger(code) ? code : null;
      notify();
    });
    sessions.set(sessionId, session);
    await waitSessionActivity(session, initialWaitMs);
    return {
      sessionId,
      pid: session.pid,
      running: session.running,
      exitCode: session.exitCode,
      stdout: session.stdout.read(),
      stderr: session.stderr.read(),
    };
  }

  async function interactWithProcessTool(args) {
    const session = sessions.get(args?.sessionId);
    if (!session) throw new Error('Unknown sessionId.');
    if (typeof args.input !== 'string') throw new Error('input must be a string.');
    if (!session.running || !session.child?.stdin || session.child.stdin.destroyed) {
      return {
        sessionId: session.sessionId,
        pid: session.pid,
        running: false,
        exitCode: session.exitCode,
        stdout: session.stdout.read(),
        stderr: session.stderr.read(),
        note: 'Process has already exited.',
      };
    }
    const waitMs = args.waitMs ?? 1000;
    if (!Number.isInteger(waitMs) || waitMs < 0 || waitMs > 30000) throw new Error('waitMs must be 0..30000.');
    const payload = args.appendNewline === false ? args.input : (args.input.endsWith('\n') ? args.input : args.input + '\n');
    session.child.stdin.write(Buffer.from(payload, 'utf8'));
    await waitSessionActivity(session, waitMs);
    return {
      sessionId: session.sessionId,
      pid: session.pid,
      running: session.running,
      exitCode: session.exitCode,
      stdout: session.stdout.read(),
      stderr: session.stderr.read(),
    };
  }

  async function readProcessOutputTool(args) {
    const session = sessions.get(args?.sessionId);
    if (!session) throw new Error('Unknown sessionId.');
    const waitMs = args.waitMs ?? 0;
    if (!Number.isInteger(waitMs) || waitMs < 0 || waitMs > 30000) throw new Error('waitMs must be 0..30000.');
    if (waitMs > 0 && session.running) await waitSessionActivity(session, waitMs);
    return {
      sessionId: session.sessionId,
      pid: session.pid,
      running: session.running,
      exitCode: session.exitCode,
      stdout: session.stdout.read({ fromStart: args.fromStart === true }),
      stderr: session.stderr.read({ fromStart: args.fromStart === true }),
    };
  }

  async function listProcessesTool(args = {}) {
    const filter = typeof args.filter === 'string' ? args.filter.toLowerCase() : '';
    const managed = [...sessions.values()]
      .filter(s => !filter || s.command.toLowerCase().includes(filter) || s.sessionId.toLowerCase().includes(filter))
      .map(s => ({
        sessionId: s.sessionId,
        pid: s.pid,
        command: s.command,
        args: s.args,
        cwd: s.cwd,
        running: s.running,
        exitCode: s.exitCode,
        startedAt: s.startedAt,
      }));
    let systemProcesses = [];
    if (args.includeSystem === true && platform === 'win32') {
      const ps = await execPowerShell({
        script: 'Get-Process | Select-Object -Property Id, ProcessName | ConvertTo-Json -Compress',
        timeoutSeconds: 15,
      });
      if (ps.exitCode === 0 && ps.stdout.trim()) {
        try {
          const parsed = JSON.parse(ps.stdout);
          const list = Array.isArray(parsed) ? parsed : [parsed];
          systemProcesses = list
            .filter(item => item && (!filter || String(item.ProcessName || '').toLowerCase().includes(filter)))
            .slice(0, 300)
            .map(item => ({ pid: item.Id, name: item.ProcessName }));
        } catch { }
      }
    }
    return { managedSessions: managed, ...(args.includeSystem === true ? { systemProcesses } : {}) };
  }

  async function killProcessTool(args = {}) {
    if (!args.sessionId && !Number.isInteger(args.pid)) {
      throw new Error('Provide sessionId or pid to terminate.');
    }
    let targetPid = Number.isInteger(args.pid) ? args.pid : null;
    let session = null;
    if (args.sessionId) {
      session = sessions.get(args.sessionId);
      if (!session) throw new Error('Unknown sessionId.');
      targetPid = session.pid;
    }
    if (targetPid) {
      if (args.force === false) {
        try { process.kill(targetPid, 'SIGTERM'); } catch { }
      } else {
        terminateProcessTreeSync(targetPid, baseEnv, platform);
      }
    }
    if (session) {
      session.running = false;
      try { session.child?.stdin?.destroy(); } catch { }
      try { session.child?.stdout?.destroy(); } catch { }
      try { session.child?.stderr?.destroy(); } catch { }
    }
    return { terminated: true, sessionId: session?.sessionId ?? null, pid: targetPid };
  }

  async function readFileTool(args) {
    const file = expandHomePath(args?.path, homedir);
    const encoding = args?.encoding ?? 'utf8';
    if (!['utf8', 'base64'].includes(encoding)) throw new Error('encoding must be "utf8" or "base64".');
    const maxBytes = args?.maxBytes ?? DEFAULT_READ_BYTES;
    if (!Number.isInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_READ_BYTES) {
      throw new Error(`maxBytes must be 1..${MAX_READ_BYTES}.`);
    }
    const st = await fsp.stat(file);
    if (!st.isFile()) throw new Error('Target path is not a regular file.');
    const handle = await fsp.open(file, 'r');
    let rawBuffer;
    try {
      const toRead = Math.min(st.size, maxBytes);
      rawBuffer = Buffer.alloc(toRead);
      const { bytesRead } = await handle.read(rawBuffer, 0, toRead, 0);
      rawBuffer = rawBuffer.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
    const truncated = st.size > rawBuffer.length;
    if (encoding === 'base64') {
      return { path: file, encoding: 'base64', bytesRead: rawBuffer.length, totalBytes: st.size, truncated, content: rawBuffer.toString('base64') };
    }
    let text = rawBuffer.toString('utf8');
    if (args?.startLine !== undefined || args?.endLine !== undefined) {
      const lines = text.split(/\r?\n/);
      const start = Math.max(1, args.startLine ?? 1);
      const end = Math.min(lines.length, args.endLine ?? lines.length);
      text = start <= end ? lines.slice(start - 1, end).join('\n') : '';
    }
    return { path: file, encoding: 'utf8', bytesRead: rawBuffer.length, totalBytes: st.size, truncated, content: text };
  }

  async function writeFileTool(args) {
    const file = expandHomePath(args?.path, homedir);
    if (typeof args?.content !== 'string') throw new Error('content must be a string.');
    const encoding = args?.encoding ?? 'utf8';
    if (!['utf8', 'base64'].includes(encoding)) throw new Error('encoding must be "utf8" or "base64".');
    const mode = args?.mode ?? 'overwrite';
    if (!['overwrite', 'append'].includes(mode)) throw new Error('mode must be "overwrite" or "append".');
    if (args?.createDirs !== false) {
      await fsp.mkdir(path.dirname(file), { recursive: true });
    }
    const bytes = encoding === 'base64' ? Buffer.from(args.content, 'base64') : Buffer.from(args.content, 'utf8');
    if (mode === 'append') {
      await fsp.appendFile(file, bytes);
      return { path: file, bytesWritten: bytes.length, mode: 'append' };
    }
    const existing = await fsp.lstat(file).catch(() => null);
    if (existing && (existing.isSymbolicLink() || existing.nlink > 1)) {
      await fsp.writeFile(file, bytes);
    } else {
      const tempFile = path.join(path.dirname(file), `.${path.basename(file)}.${crypto.randomUUID()}.tmp`);
      await fsp.writeFile(tempFile, bytes);
      try {
        await fsp.rename(tempFile, file);
      } catch (err) {
        await fsp.unlink(tempFile).catch(() => {});
        throw err;
      }
    }
    return { path: file, bytesWritten: bytes.length, mode: 'overwrite' };
  }

  async function editFileTool(args) {
    const file = expandHomePath(args?.path, homedir);
    if (!Array.isArray(args?.edits) || args.edits.length === 0) throw new Error('edits must be a non-empty array.');
    const replaceAll = args?.replaceAll === true;
    let content = await fsp.readFile(file, 'utf8');
    let replacements = 0;
    for (const edit of args.edits) {
      if (!edit || typeof edit.target !== 'string' || !edit.target.length || typeof edit.replacement !== 'string') {
        throw new Error('Each edit requires a non-empty target string and replacement string.');
      }
      const parts = content.split(edit.target);
      const count = parts.length - 1;
      if (count === 0) throw new Error(`Target text not found in file: ${edit.target.slice(0, 80)}`);
      if (count > 1 && !replaceAll) {
        throw new Error(`Target text matched ${count} times; provide more surrounding context or set replaceAll=true.`);
      }
      content = replaceAll ? parts.join(edit.replacement) : (parts[0] + edit.replacement + parts.slice(1).join(edit.target));
      replacements += replaceAll ? count : 1;
    }
    await writeFileTool({ path: file, content, encoding: 'utf8', mode: 'overwrite', createDirs: false });
    return { path: file, editsApplied: args.edits.length, totalReplacements: replacements };
  }

  async function createDirectoryTool(args) {
    const dir = expandHomePath(args?.path, homedir);
    await fsp.mkdir(dir, { recursive: true });
    return { path: dir, created: true };
  }

  async function listDirectoryTool(args) {
    const rootDir = expandHomePath(args?.path, homedir);
    const recursive = args?.recursive === true;
    const maxDepth = args?.maxDepth ?? 2;
    const maxEntries = args?.maxEntries ?? 500;
    const filter = typeof args?.filter === 'string' ? args.filter.toLowerCase() : '';
    const entries = [];
    let truncated = false;

    async function walk(current, depth) {
      if (entries.length >= maxEntries) { truncated = true; return; }
      const items = await fsp.readdir(current, { withFileTypes: true });
      items.sort((a, b) => a.name.localeCompare(b.name));
      for (const item of items) {
        if (entries.length >= maxEntries) { truncated = true; return; }
        const full = path.join(current, item.name);
        const rel = path.relative(rootDir, full) || item.name;
        const type = item.isSymbolicLink() ? 'symlink' : item.isDirectory() ? 'directory' : item.isFile() ? 'file' : 'other';
        if (!filter || rel.toLowerCase().includes(filter)) {
          const st = await fsp.lstat(full).catch(() => null);
          entries.push({
            name: item.name,
            relativePath: rel,
            type,
            size: st?.isFile() ? st.size : 0,
            mtime: st ? st.mtime.toISOString() : null,
          });
        }
        if (recursive && item.isDirectory() && !item.isSymbolicLink() && depth < maxDepth) {
          await walk(full, depth + 1);
        }
      }
    }

    await walk(rootDir, 1);
    return { path: rootDir, count: entries.length, truncated, entries };
  }

  async function moveFileTool(args) {
    const src = expandHomePath(args?.source, homedir);
    const dst = expandHomePath(args?.destination, homedir);
    const overwrite = args?.overwrite === true;
    const dstExists = await fsp.lstat(dst).then(() => true).catch(() => false);
    if (dstExists && !overwrite) {
      throw new Error('Destination already exists and overwrite is false.');
    }
    await fsp.mkdir(path.dirname(dst), { recursive: true });
    if (args?.copy === true) {
      await fsp.cp(src, dst, { recursive: true, force: overwrite });
      return { source: src, destination: dst, action: 'copied' };
    }
    try {
      await fsp.rename(src, dst);
    } catch (err) {
      if (err?.code === 'EXDEV') {
        await fsp.cp(src, dst, { recursive: true, force: overwrite });
        await fsp.rm(src, { recursive: true, force: true });
      } else {
        throw err;
      }
    }
    return { source: src, destination: dst, action: 'moved' };
  }

  async function statFileTool(args) {
    const target = expandHomePath(args?.path, homedir);
    const st = await fsp.lstat(target).catch(() => null);
    if (!st) return { path: target, exists: false };
    const type = st.isSymbolicLink() ? 'symlink' : st.isDirectory() ? 'directory' : st.isFile() ? 'file' : 'other';
    const real = await fsp.realpath(target).catch(() => null);
    let sha256 = null;
    if (args?.computeSha256 === true && st.isFile() && !st.isSymbolicLink() && st.size <= MAX_HASH_FILE_BYTES) {
      const bytes = await fsp.readFile(target);
      sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
    }
    return {
      path: target,
      exists: true,
      type,
      isSymbolicLink: st.isSymbolicLink(),
      size: st.size,
      mtime: st.mtime.toISOString(),
      realpath: real,
      sha256,
    };
  }

  async function searchFilesTool(args) {
    const rootDir = expandHomePath(args?.path, homedir);
    if (typeof args?.pattern !== 'string' || !args.pattern.length || args.pattern.length > 256) {
      throw new Error('pattern must be a 1..256 character string.');
    }
    const maxResults = args?.maxResults ?? 100;
    const maxDepth = args?.maxDepth ?? 6;
    const caseSensitive = args?.caseSensitive === true;
    const fileFilter = typeof args?.filePattern === 'string' ? args.filePattern.toLowerCase() : '';
    const deadline = Date.now() + 10000;
    let matcher;
    if (args?.isRegex === true) {
      const regex = new RegExp(args.pattern, caseSensitive ? '' : 'i');
      matcher = line => regex.test(line);
    } else {
      const needle = caseSensitive ? args.pattern : args.pattern.toLowerCase();
      matcher = line => (caseSensitive ? line : line.toLowerCase()).includes(needle);
    }
    const matches = [];
    let truncated = false;

    async function walk(dir, depth) {
      if (matches.length >= maxResults || Date.now() > deadline) { truncated = true; return; }
      const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (matches.length >= maxResults || Date.now() > deadline) { truncated = true; return; }
        if (entry.isSymbolicLink()) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (depth < maxDepth && !['.git', 'node_modules'].includes(entry.name)) {
            await walk(full, depth + 1);
          }
          continue;
        }
        if (!entry.isFile()) continue;
        if (fileFilter && !entry.name.toLowerCase().includes(fileFilter)) continue;
        const st = await fsp.stat(full).catch(() => null);
        if (!st || st.size === 0 || st.size > MAX_SEARCH_FILE_BYTES) continue;
        const buf = await fsp.readFile(full).catch(() => null);
        if (!buf || buf.includes(0)) continue;
        const lines = buf.toString('utf8').split(/\r?\n/);
        for (let idx = 0; idx < lines.length; idx++) {
          if (matcher(lines[idx])) {
            matches.push({ file: full, line: idx + 1, text: lines[idx].slice(0, 500) });
            if (matches.length >= maxResults) { truncated = true; return; }
          }
        }
      }
    }

    const rootStat = await fsp.stat(rootDir);
    if (rootStat.isFile()) {
      const buf = await fsp.readFile(rootDir);
      if (!buf.includes(0)) {
        const lines = buf.toString('utf8').split(/\r?\n/);
        for (let idx = 0; idx < lines.length && matches.length < maxResults; idx++) {
          if (matcher(lines[idx])) matches.push({ file: rootDir, line: idx + 1, text: lines[idx].slice(0, 500) });
        }
      }
    } else {
      await walk(rootDir, 1);
    }
    return { path: rootDir, count: matches.length, truncated, matches };
  }

  async function windowsStatusTool(args = {}) {
    let username = null;
    try { username = os.userInfo().username; } catch { username = baseEnv?.USERNAME || baseEnv?.USER || null; }
    let sshHosts = [];
    if (args.includeSshHosts !== false) {
      const sshConfigFile = path.join(homedir, '.ssh', 'config');
      const cfg = await fsp.readFile(sshConfigFile, 'utf8').catch(() => null);
      if (cfg) sshHosts = parseSshConfigHostAliases(cfg);
    }
    let vpnAdapters = [];
    if (platform === 'win32') {
      const probe = await execPowerShell({
        script: `@(Get-NetAdapter -ErrorAction SilentlyContinue | Where-Object { $_.InterfaceDescription -match '${VPN_ADAPTER_PATTERN}' } | Select-Object Name, InterfaceDescription, Status) | ConvertTo-Json -Compress`,
        timeoutSeconds: 10,
      }).catch(() => null);
      if (probe?.exitCode === 0 && probe.stdout.trim()) {
        try {
          const parsed = JSON.parse(probe.stdout);
          vpnAdapters = (Array.isArray(parsed) ? parsed : [parsed]).filter(Boolean);
        } catch { }
      }
    }
    return {
      server: SERVER_NAME,
      version: SERVER_VERSION,
      platform,
      release: os.release(),
      arch: os.arch(),
      hostname: os.hostname(),
      username,
      homedir,
      cwd: process.cwd(),
      uptimeSeconds: Math.floor(os.uptime()),
      totalMemBytes: os.totalmem(),
      freeMemBytes: os.freemem(),
      toolCount: TOOLS.length,
      vpnAdapters,
      sshHostAliases: sshHosts,
    };
  }

  async function callTool(name, args = {}) {
    switch (name) {
      case 'echo':
        if (!args || typeof args.message !== 'string' || !args.message.length || args.message.length > 4096) {
          throw new Error('message must be a 1..4096 character string.');
        }
        return { echoed: args.message, server: SERVER_NAME, version: SERVER_VERSION };
      case 'windows_status':
        return windowsStatusTool(args);
      case 'windows_powershell':
        return execPowerShell(args);
      case 'start_process':
        return startProcessTool(args);
      case 'interact_with_process':
        return interactWithProcessTool(args);
      case 'read_process_output':
        return readProcessOutputTool(args);
      case 'list_processes':
        return listProcessesTool(args);
      case 'kill_process':
        return killProcessTool(args);
      case 'read_file':
        return readFileTool(args);
      case 'write_file':
        return writeFileTool(args);
      case 'edit_file':
        return editFileTool(args);
      case 'create_directory':
        return createDirectoryTool(args);
      case 'list_directory':
        return listDirectoryTool(args);
      case 'move_file':
        return moveFileTool(args);
      case 'stat_file':
        return statFileTool(args);
      case 'search_files':
        return searchFilesTool(args);
      case 'ssh_exec':
      case 'research_ssh':
        return execSsh(args);
      default:
        return null;
    }
  }

  async function handleJsonRpcMessage(msg) {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      const id = msg && typeof msg === 'object' && !Array.isArray(msg) && Object.hasOwn(msg, 'id') ? msg.id : null;
      return { jsonrpc: '2.0', id, error: { code: -32600, message: 'Invalid Request' } };
    }
    const isNotification = !Object.hasOwn(msg, 'id');
    const id = msg.id;

    if (msg.method === 'notifications/initialized' || msg.method === 'initialized' || msg.method === 'notifications/cancelled') {
      return isNotification ? null : { jsonrpc: '2.0', id, result: {} };
    }
    if (isNotification) return null;

    if (msg.method === 'ping') {
      return { jsonrpc: '2.0', id, result: {} };
    }
    if (msg.method === 'initialize') {
      const requested = msg.params?.protocolVersion;
      const protocolVersion = SUPPORTED_MCP_PROTOCOLS.has(requested) ? requested : '2025-03-26';
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
        },
      };
    }
    if (msg.method === 'server/discover') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: DISCOVER_PROTOCOL,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
          tools: TOOLS,
        },
      };
    }
    if (msg.method === 'tools/list') {
      return { jsonrpc: '2.0', id, result: { tools: TOOLS } };
    }
    if (msg.method === 'tools/call') {
      const toolName = msg.params?.name;
      const rawArgs = msg.params?.arguments ?? {};
      if (typeof toolName !== 'string' || !TOOLS.some(t => t.name === toolName) ||
          !rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
        return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Invalid tool name or arguments.' } };
      }
      try {
        const payload = await callTool(toolName, rawArgs);
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
            structuredContent: payload,
            isError: false,
          },
        };
      } catch (err) {
        const errorPayload = { ok: false, error: String(err?.message || 'Tool execution failed.') };
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(errorPayload, null, 2) }],
            structuredContent: errorPayload,
            isError: true,
          },
        };
      }
    }
    return { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found.' } };
  }

  async function handleParsedPayload(parsed) {
    if (Array.isArray(parsed)) {
      if (parsed.length === 0) {
        return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid empty batch.' } };
      }
      const results = (await Promise.all(parsed.map(item => handleJsonRpcMessage(item)))).filter(Boolean);
      return results.length > 0 ? results : null;
    }
    return handleJsonRpcMessage(parsed);
  }

  return { TOOLS, callTool, handleJsonRpcMessage, handleParsedPayload, cleanupAllChildren };
}

export function encodeStdioFrame(responseObj, framing = 'ndjson') {
  const body = Buffer.from(JSON.stringify(responseObj), 'utf8');
  if (framing === 'content-length') {
    return Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'ascii'), body]);
  }
  return Buffer.concat([body, Buffer.from('\n', 'ascii')]);
}

export function createStdioFrameParser({ onFrame, onProtocolError }) {
  let buffer = Buffer.alloc(0);

  function push(chunk) {
    const incoming = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    if (!incoming.length) return;
    buffer = buffer.length === 0 ? incoming : Buffer.concat([buffer, incoming]);

    while (buffer.length > 0) {
      let ws = 0;
      while (ws < buffer.length && (buffer[ws] === 0x20 || buffer[ws] === 0x09 || buffer[ws] === 0x0d || buffer[ws] === 0x0a)) {
        ws++;
      }
      if (ws > 0) buffer = buffer.subarray(ws);
      if (buffer.length === 0) return;

      const first = buffer[0];
      if (first === 0x7b || first === 0x5b) {
        // NDJSON frame starting with '{' or '['
        const nl = buffer.indexOf(0x0a);
        if (nl === -1) {
          if (buffer.length > MAX_FRAME_BYTES) {
            buffer = Buffer.alloc(0);
            onProtocolError(new Error('ndjson_frame_too_large'));
          }
          return;
        }
        let lineEnd = nl;
        if (lineEnd > 0 && buffer[lineEnd - 1] === 0x0d) lineEnd--;
        if (lineEnd > MAX_FRAME_BYTES) {
          buffer = Buffer.alloc(0);
          onProtocolError(new Error('ndjson_frame_too_large'));
          return;
        }
        const slice = buffer.subarray(0, lineEnd);
        buffer = buffer.subarray(nl + 1);
        onFrame(slice, 'ndjson');
        continue;
      }

      // Header-framed LSP / MCP message (e.g. Content-Length / Content-Type)
      const crlfEnd = buffer.indexOf('\r\n\r\n');
      const lfEnd = buffer.indexOf('\n\n');
      let headerEnd = -1;
      let sepLen = 0;
      if (crlfEnd !== -1 && (lfEnd === -1 || crlfEnd < lfEnd)) {
        headerEnd = crlfEnd;
        sepLen = 4;
      } else if (lfEnd !== -1) {
        headerEnd = lfEnd;
        sepLen = 2;
      }
      if (headerEnd === -1) {
        if (buffer.length > MAX_HEADER_BYTES) {
          buffer = Buffer.alloc(0);
          onProtocolError(new Error('header_too_large'));
        }
        return;
      }
      if (headerEnd > MAX_HEADER_BYTES) {
        buffer = Buffer.alloc(0);
        onProtocolError(new Error('header_too_large'));
        return;
      }
      const headerText = buffer.subarray(0, headerEnd).toString('ascii');
      let contentLength = null;
      for (const line of headerText.split(/\r?\n/)) {
        const match = /^content-length:\s*(\d+)\s*$/i.exec(line);
        if (match) {
          contentLength = Number(match[1]);
        }
      }
      if (!Number.isSafeInteger(contentLength) || contentLength < 0 || contentLength > MAX_FRAME_BYTES) {
        buffer = Buffer.alloc(0);
        onProtocolError(new Error('invalid_content_length'));
        return;
      }
      const bodyStart = headerEnd + sepLen;
      if (buffer.length < bodyStart + contentLength) {
        return;
      }
      const bodySlice = buffer.subarray(bodyStart, bodyStart + contentLength);
      buffer = buffer.subarray(bodyStart + contentLength);
      onFrame(bodySlice, 'content-length');
    }
  }

  return { push };
}

export function startStdioServer({ input = process.stdin, output = process.stdout, runtimeOptions = {}, exitOnClose = true } = {}) {
  const runtime = createWindowsFullMcpRuntime(runtimeOptions);
  let closed = false;
  const pendingDispatches = new Set();

  const writeReply = (reply, framing) => {
    if (!reply || closed) return;
    output.write(encodeStdioFrame(reply, framing));
  };

  const shutdown = (code = 0) => {
    if (closed) return;
    closed = true;
    runtime.cleanupAllChildren();
    if (exitOnClose) process.exit(code);
  };

  let draining = false;
  const drainAndShutdown = () => {
    if (closed || draining) return;
    if (pendingDispatches.size === 0) {
      shutdown(0);
      return;
    }
    draining = true;
    void Promise.race([
      Promise.allSettled([...pendingDispatches]),
      new Promise(resolve => setTimeout(resolve, 2000)),
    ]).then(() => shutdown(0));
  };

  const parser = createStdioFrameParser({
    onFrame(rawBytes, framing) {
      let parsed;
      try {
        parsed = JSON.parse(rawBytes.toString('utf8'));
      } catch {
        writeReply({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, framing);
        return;
      }
      const p = runtime.handleParsedPayload(parsed)
        .then(reply => writeReply(reply, framing))
        .catch(() => writeReply({ jsonrpc: '2.0', id: null, error: { code: -32603, message: 'Internal error' } }, framing))
        .finally(() => { pendingDispatches.delete(p); });
      pendingDispatches.add(p);
    },
    onProtocolError() {
      try { input.destroy?.(); } catch { }
      shutdown(1);
    },
  });

  input.on('data', chunk => parser.push(chunk));
  input.once('end', drainAndShutdown);
  input.once('close', drainAndShutdown);
  if (exitOnClose) {
    process.once('SIGINT', () => shutdown(0));
    process.once('SIGTERM', () => shutdown(0));
  }
  input.resume?.();
  return { runtime, shutdown };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  startStdioServer();
}
