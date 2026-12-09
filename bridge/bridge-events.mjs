import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { sanitizeAuditString } from './mcp-security.mjs';

export const BRIDGE_EVENT_FILENAME = 'bridge-events.jsonl';
export const BRIDGE_EVENT_LEVELS = new Set(['info', 'warn', 'error']);
export const BRIDGE_EVENT_CATEGORIES = new Set([
  'boot', 'tunnel', 'doctor', 'mcp', 'fleet', 'relay', 'heal', 'security', 'pairing',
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
    : 200;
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
