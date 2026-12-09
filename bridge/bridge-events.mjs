import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { sanitizeAuditString } from './mcp-security.mjs';

export const BRIDGE_EVENT_FILENAME = 'bridge-events.jsonl';
export const DAEMON_LOG_FILENAME = 'daemon.log';
export const INSTALL_LOG_FILENAME = 'install.log';
export const TRAY_LOG_FILENAME = 'tray.log';
export const BRIDGE_EVENT_LEVELS = new Set(['info', 'warn', 'error']);
export const BRIDGE_EVENT_CATEGORIES = new Set([
  'boot', 'tunnel', 'doctor', 'mcp', 'fleet', 'relay', 'heal', 'security', 'pairing', 'daemon', 'install',
]);

function normalizeEventRecord(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const at = typeof raw.at === 'string' && !Number.isNaN(Date.parse(raw.at)) ? raw.at : null;
  const level = BRIDGE_EVENT_LEVELS.has(raw.level) ? raw.level : 'info';
  const category = BRIDGE_EVENT_CATEGORIES.has(raw.category) ? raw.category : null;
  const code = sanitizeAuditString(raw.code, 64);
  const message = sanitizeAuditString(raw.message, 200);
  if (!at || !category || !code || !message) return null;
  const detail = raw.detail !== undefined && raw.detail !== null ? sanitizeAuditString(raw.detail, 200) : '';
  return {
    at,
    level,
    category,
    code,
    message,
    ...(detail ? { detail } : {}),
  };
}

export function createBridgeEventLog(options = {}) {
  const dataDir = options.dataDir;
  if (typeof dataDir !== 'string' || !dataDir) {
    throw new Error('bridge_event_log_data_dir_required');
  }
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  const maxEntries = Number.isInteger(options.maxEntries) && options.maxEntries > 0
    ? Math.min(options.maxEntries, 500)
    : 300;
  const logPath = path.join(dataDir, BRIDGE_EVENT_FILENAME);
  const entries = [];

  try {
    if (fs.existsSync(logPath)) {
      const lines = fs.readFileSync(logPath, 'utf8').split(/\r?\n/);
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const parsed = normalizeEventRecord(JSON.parse(line));
          if (parsed) entries.push(parsed);
        } catch {
          // Ignore corrupted lines quietly
        }
      }
      if (entries.length > maxEntries) {
        entries.splice(0, entries.length - maxEntries);
      }
    }
  } catch { /* non-fatal on initial load */ }

  function persistTrimmedSync() {
    const tmp = `${logPath}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
    try {
      fs.mkdirSync(path.dirname(logPath), { recursive: true });
      const body = entries.map(e => JSON.stringify(e)).join('\n') + (entries.length ? '\n' : '');
      fs.writeFileSync(tmp, body, { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmp, logPath);
      if (process.platform !== 'win32') {
        try { fs.chmodSync(logPath, 0o600); } catch { /* ignore */ }
      }
    } catch {
      try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    }
  }

  function record({ level = 'info', category = 'heal', code = 'event', message = '', detail } = {}) {
    const normalized = normalizeEventRecord({
      at: new Date(now()).toISOString(),
      level,
      category,
      code,
      message,
      detail,
    });
    if (!normalized) return null;
    entries.push(normalized);
    while (entries.length > maxEntries) entries.shift();
    persistTrimmedSync();
    return normalized;
  }

  function getRecent(limit = 100) {
    const count = Math.max(1, Math.min(maxEntries, Number(limit) || 100));
    return entries.slice(-count);
  }

  return {
    logPath,
    record,
    getRecent,
  };
}

export function appendSanitizedDaemonLog(dataDir, level = 'INFO', message = '') {
  if (typeof dataDir !== 'string' || !dataDir) return null;
  const cleanMsg = sanitizeAuditString(message, 240);
  if (!cleanMsg) return null;
  const cleanLevel = (sanitizeAuditString(level, 16) || 'INFO').toUpperCase();
  const logPath = path.join(dataDir, DAEMON_LOG_FILENAME);
  const line = `${new Date().toISOString()} [${cleanLevel}] ${cleanMsg}`;
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    if (fs.existsSync(logPath)) {
      const st = fs.statSync(logPath);
      if (st.size > 262144) {
        const keepBytes = 131072;
        const fd = fs.openSync(logPath, 'r');
        try {
          const buf = Buffer.alloc(keepBytes);
          const offset = Math.max(0, st.size - keepBytes);
          const n = fs.readSync(fd, buf, 0, keepBytes, offset);
          let text = buf.slice(0, n).toString('utf8');
          const nl = text.indexOf('\n');
          if (offset > 0 && nl >= 0) text = text.slice(nl + 1);
          const tmp = `${logPath}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
          fs.writeFileSync(tmp, text, { encoding: 'utf8', mode: 0o600 });
          fs.renameSync(tmp, logPath);
        } finally {
          fs.closeSync(fd);
        }
      }
    }
    fs.appendFileSync(logPath, `${line}\n`, { encoding: 'utf8', mode: 0o600 });
    if (process.platform !== 'win32') {
      try { fs.chmodSync(logPath, 0o600); } catch { /* ignore */ }
    }
    return line;
  } catch {
    return null;
  }
}

export function readSanitizedLogTail(filePath, { maxLines = 60, maxLineLen = 240 } = {}) {
  if (typeof filePath !== 'string' || !filePath) return [];
  const capLines = Math.max(1, Math.min(200, Number(maxLines) || 60));
  const capLen = Math.max(40, Math.min(400, Number(maxLineLen) || 240));
  try {
    if (!fs.existsSync(filePath)) return [];
    const st = fs.statSync(filePath);
    if (!st.isFile() || st.size === 0) return [];
    const readBytes = Math.min(st.size, 65536);
    const offset = Math.max(0, st.size - readBytes);
    const fd = fs.openSync(filePath, 'r');
    let rawText = '';
    try {
      const buf = Buffer.alloc(readBytes);
      const n = fs.readSync(fd, buf, 0, readBytes, offset);
      rawText = buf.slice(0, n).toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
    if (offset > 0) {
      const firstNl = rawText.indexOf('\n');
      if (firstNl >= 0) rawText = rawText.slice(firstNl + 1);
    }
    const out = [];
    for (const line of rawText.split(/\r?\n/)) {
      const clean = sanitizeAuditString(line, capLen);
      if (clean) out.push(clean);
    }
    return out.slice(-capLines);
  } catch {
    return [];
  }
}

export function getLogFileMeta(filePath) {
  if (typeof filePath !== 'string' || !filePath) {
    return { exists: false, bytes: 0, updatedAt: null };
  }
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile()) return { exists: false, bytes: 0, updatedAt: null };
    return {
      exists: true,
      bytes: st.size,
      updatedAt: st.mtime.toISOString(),
    };
  } catch {
    return { exists: false, bytes: 0, updatedAt: null };
  }
}
