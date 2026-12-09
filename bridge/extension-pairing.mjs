import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const CWS_EXTENSION_ID = 'jgjoeiidbnpmgbbhhmphicehbcdgbhga';
export const DEV_EXTENSION_ID = 'kpjgmkakklpdhjmbfahlkffgkcphebkc';
export const MOZ_EXTENSION_ORIGIN_RE = /^moz-extension:\/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// A "Load unpacked" Chromium extension without a manifest "key" gets an id
// derived from its absolute directory path: 32 chars in the a..p alphabet.
// That id is different on every machine and folder, so the published CWS/DEV
// ids below cannot cover it. Treat any well-formed unpacked id as a *pairing
// candidate* only: /ext/hello discloses no secret and /ext/pair still requires
// the single-use 256-bit pair code that the user copied from the extension.
// Every other /ext/* endpoint requires a token bound to that exact origin.
export const UNPACKED_EXTENSION_ORIGIN_RE = /^chrome-extension:\/\/[a-p]{32}$/;
export const ALLOWED_EXTENSION_ORIGINS = Object.freeze([
  `chrome-extension://${CWS_EXTENSION_ID}`,
  `chrome-extension://${DEV_EXTENSION_ID}`,
]);
export const PAIRING_TTL_MS = 30 * 60 * 1000;
export const PAIRING_FILENAME = 'extension-pairing.json';
export const TOKENS_FILENAME = 'extension-tokens.json';
export const EXTRA_ORIGINS_FILENAME = 'allowed-extension-origins.json';

export function computeExtensionIdFromManifestKey(base64Key) {
  const der = Buffer.from(String(base64Key || '').trim(), 'base64');
  if (!der.length) throw new Error('invalid_manifest_key');
  const hex = crypto.createHash('sha256').update(der).digest('hex').slice(0, 32);
  return hex.replace(/[0-9a-f]/g, ch => String.fromCharCode(97 + Number.parseInt(ch, 16)));
}

export function hashSecretSha256(secret) {
  return crypto.createHash('sha256').update(String(secret ?? ''), 'utf8').digest('hex');
}

function timingSafeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  if (!/^[a-f0-9]{64}$/i.test(a) || !/^[a-f0-9]{64}$/i.test(b)) return false;
  const bufA = Buffer.from(a.toLowerCase(), 'hex');
  const bufB = Buffer.from(b.toLowerCase(), 'hex');
  if (bufA.length !== 32 || bufB.length !== 32) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function safeReadJson(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function atomicWritePrivateJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpFile = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmpFile, JSON.stringify(data, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmpFile, filePath);
  if (process.platform !== 'win32') {
    try { fs.chmodSync(filePath, 0o600); } catch { /* ignore */ }
  }
}

function parseTimestampMs(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'string' && raw.trim()) {
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) return parsed;
  }
  return NaN;
}

export function loadAllowedExtensionOrigins(dataDir, baseOrigins = ALLOWED_EXTENSION_ORIGINS) {
  const allowed = new Set(Array.isArray(baseOrigins) ? baseOrigins : ALLOWED_EXTENSION_ORIGINS);
  if (!dataDir) return allowed;
  const extraPath = path.join(dataDir, EXTRA_ORIGINS_FILENAME);
  const parsed = safeReadJson(extraPath);
  const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.origins) ? parsed.origins : []);
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const clean = item.trim();
    if (UNPACKED_EXTENSION_ORIGIN_RE.test(clean) || MOZ_EXTENSION_ORIGIN_RE.test(clean)) {
      allowed.add(clean);
    }
  }
  return allowed;
}

export function writePairCodeFile(dataDir, pairCode, nowOrOptions = Date.now(), extraOptions = {}) {
  const clean = typeof pairCode === 'string' ? pairCode.trim() : '';
  if (clean.length < 16 || clean.length > 256) {
    throw new Error('invalid_pair_code');
  }
  const hasOptsObj = nowOrOptions !== null && typeof nowOrOptions === 'object';
  const rawNow = hasOptsObj ? nowOrOptions.nowMs : nowOrOptions;
  const nowMs = Number.isFinite(rawNow) ? Number(rawNow) : Date.now();
  const rawTtl = hasOptsObj ? nowOrOptions.ttlMs : extraOptions?.ttlMs;
  const ttlMs = (Number.isFinite(rawTtl) && rawTtl >= 1000)
    ? Math.min(Math.round(rawTtl), PAIRING_TTL_MS)
    : PAIRING_TTL_MS;
  const pairingPath = path.join(dataDir, PAIRING_FILENAME);
  atomicWritePrivateJson(pairingPath, {
    codeSha256: hashSecretSha256(clean),
    createdAt: nowMs,
    ...(ttlMs < PAIRING_TTL_MS ? { ttlMs } : {}),
  });
  return pairingPath;
}

export function createExtensionPairing(options = {}) {
  const dataDir = options.dataDir;
  if (typeof dataDir !== 'string' || !dataDir) {
    throw new Error('extension_pairing_data_dir_required');
  }
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  const baseOrigins = Array.isArray(options.allowedExtensionOrigins)
    ? options.allowedExtensionOrigins
    : ALLOWED_EXTENSION_ORIGINS;
  const pairingPath = path.join(dataDir, PAIRING_FILENAME);
  const tokensPath = path.join(dataDir, TOKENS_FILENAME);

  function isAllowedOrigin(origin) {
    if (typeof origin !== 'string' || !origin.trim()) return false;
    const clean = origin.trim();
    if (loadAllowedExtensionOrigins(dataDir, baseOrigins).has(clean)) return true;
    // Firefox (random moz-extension:// UUID) and keyless "Load unpacked"
    // Chromium builds (path-derived [a-p]{32} id) are trusted only after a
    // successful pair-code exchange has bound a token to that exact origin.
    // This mirrors the pre-existing Firefox rule, so the token endpoints stay
    // just as strict as before.
    return (MOZ_EXTENSION_ORIGIN_RE.test(clean) || UNPACKED_EXTENSION_ORIGIN_RE.test(clean))
      && readTokenRecords().some(item => item.origin === clean);
  }

  function isAllowedPairingOrigin(origin) {
    if (typeof origin !== 'string' || !origin.trim()) return false;
    const clean = origin.trim();
    // Pairing bootstrap is safe to expose to any well-formed unpacked origin:
    // /ext/hello leaks no secret, and /ext/pair still requires the single-use
    // pair code that only the user's own extension displayed and copied.
    return isAllowedOrigin(clean)
      || MOZ_EXTENSION_ORIGIN_RE.test(clean)
      || UNPACKED_EXTENSION_ORIGIN_RE.test(clean);
  }

  function readActivePairing() {
    if (!fs.existsSync(pairingPath)) return null;
    const raw = safeReadJson(pairingPath);
    if (!raw || typeof raw !== 'object') return null;
    const codeSha256 = typeof raw.codeSha256 === 'string' ? raw.codeSha256.trim() : '';
    const createdAt = parseTimestampMs(raw.createdAt);
    if (!/^[a-f0-9]{64}$/i.test(codeSha256) || !Number.isFinite(createdAt)) return null;
    const currentNow = now();
    const effectiveTtlMs = (Number.isFinite(raw.ttlMs) && raw.ttlMs >= 1000)
      ? Math.min(raw.ttlMs, PAIRING_TTL_MS)
      : PAIRING_TTL_MS;
    if (createdAt > currentNow + 60_000) return null;
    if (currentNow - createdAt > effectiveTtlMs) return null;
    return { codeSha256, createdAt, ttlMs: effectiveTtlMs };
  }

  function readTokenRecords() {
    if (!fs.existsSync(tokensPath)) return [];
    const parsed = safeReadJson(tokensPath);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      item => item
        && typeof item.tokenSha256 === 'string'
        && /^[a-f0-9]{64}$/i.test(item.tokenSha256)
        && typeof item.origin === 'string',
    );
  }

  function getHelloState() {
    return {
      paired: readTokenRecords().length > 0,
      pairingOpen: Boolean(readActivePairing()),
    };
  }

  function pair(pairCode, origin) {
    const cleanOrigin = typeof origin === 'string' ? origin.trim() : '';
    if (!isAllowedPairingOrigin(cleanOrigin)) {
      return { ok: false, error: 'extension_origin_not_allowed' };
    }
    const cleanCode = typeof pairCode === 'string' ? pairCode.trim() : '';
    if (cleanCode.length < 16 || cleanCode.length > 256) {
      return { ok: false, error: 'invalid_or_expired_pair_code' };
    }
    const active = readActivePairing();
    if (!active) {
      return { ok: false, error: 'invalid_or_expired_pair_code' };
    }
    const candidateHash = hashSecretSha256(cleanCode);
    if (!timingSafeEqualHex(candidateHash, active.codeSha256)) {
      return { ok: false, error: 'invalid_or_expired_pair_code' };
    }
    // Single-use: consume pairing file synchronously before issuing token
    try { fs.unlinkSync(pairingPath); } catch { /* ignore if racing */ }

    const token = crypto.randomBytes(32).toString('hex');
    const tokenSha256 = hashSecretSha256(token);
    const existing = readTokenRecords().slice(-19);
    existing.push({ tokenSha256, origin: cleanOrigin, createdAt: now() });
    atomicWritePrivateJson(tokensPath, existing);
    return { ok: true, token };
  }

  function verifyToken(providedToken, origin) {
    const cleanOrigin = typeof origin === 'string' ? origin.trim() : '';
    if (!isAllowedOrigin(cleanOrigin)) return false;
    const cleanToken = typeof providedToken === 'string' ? providedToken.trim() : '';
    if (cleanToken.length < 16 || cleanToken.length > 512) return false;
    const providedHash = hashSecretSha256(cleanToken);
    const records = readTokenRecords();
    let matched = false;
    for (const entry of records) {
      if (timingSafeEqualHex(entry.tokenSha256, providedHash) && entry.origin === cleanOrigin) {
        matched = true;
      }
    }
    return matched;
  }

  function revokeOrigin(origin) {
    const cleanOrigin = typeof origin === 'string' ? origin.trim() : '';
    const existing = readTokenRecords();
    const kept = existing.filter(item => item.origin !== cleanOrigin);
    const revokedCount = existing.length - kept.length;
    atomicWritePrivateJson(tokensPath, kept);
    return { revokedCount };
  }

  function revokeAll() {
    try { fs.unlinkSync(tokensPath); } catch { /* ignore */ }
    try { fs.unlinkSync(pairingPath); } catch { /* ignore */ }
    return { ok: true };
  }

  return {
    isAllowedOrigin,
    isAllowedPairingOrigin,
    getHelloState,
    pair,
    verifyToken,
    revokeOrigin,
    revokeAll,
    files: { pairingPath, tokensPath },
  };
}
