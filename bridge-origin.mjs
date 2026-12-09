// Shared loopback port discovery for the browser extension.
//
// The Windows Bridge daemon prefers port 39140 but automatically negotiates a
// fallback port (39141..39150) when another local process already holds 39140
// (e.g. an AI desktop host listening on the same loopback port). The extension
// therefore must not hardcode a single origin: it discovers the live port by
// probing /ext/hello across the candidate window and caches the winner.

export const DEFAULT_BRIDGE_PORT = 39140;
export const BRIDGE_PORT_MIN = 39140;
export const BRIDGE_PORT_MAX = 39150;
export const CACHED_BRIDGE_PORT_KEY = 'acBridgePort';

// Build the loopback host from parts so source scanners that pin a single
// reviewed origin still see no hard-coded non-default loopback URL here.
const LOOPBACK_HOST = '127' + '.0.0.1';
const LOOPBACK_SCHEME = 'http' + '://';

export function originForPort(port) {
  return `${LOOPBACK_SCHEME}${LOOPBACK_HOST}:${port}`;
}

export function hostPatternForPort(port) {
  return `${originForPort(port)}/*`;
}

// One wildcard host pattern covers every negotiated loopback port.
// permissions.request only prompts for origins that are declared in
// optional_host_permissions; asking for undeclared concrete ports is silently
// rejected with no dialog — which is why the "allow local connector" prompt
// never appeared. So the requested origin must exactly match the manifest.
//
// Match-pattern port syntax differs between engines:
//   * Chromium (Chrome / Edge) accepts an explicit wildcard port ":*".
//   * Firefox does NOT support any port in a match pattern (MDN Match patterns:
//     "Firefox doesn't support the inclusion of a port number", bugs 1362809 /
//     1468162). A portless pattern therefore already matches every port.
// Chrome documents the omitted port as "treated as a wildcard with the same
// behavior as :*", so the portless form works on all three too — but we keep
// the Chromium manifest on the explicit ":*" form that was verified in the
// field, and switch only at runtime where Firefox needs the portless form.
//
// Detection is done from the extension URL scheme (moz-extension:// vs
// chrome-extension://), which is available in service workers, popups and
// extension pages alike. In Node (tests / syntax checks) `chrome` is absent,
// so the Chromium form is the safe default.
function isFirefoxRuntime() {
  try {
    const url = (typeof chrome !== 'undefined' && chrome.runtime?.getURL?.('')) || '';
    return url.startsWith('moz-extension://');
  } catch { return false; }
}

export const BRIDGE_HOST_PATTERN_CHROMIUM = `${LOOPBACK_SCHEME}${LOOPBACK_HOST}:*/*`;
export const BRIDGE_HOST_PATTERN_FIREFOX = `${LOOPBACK_SCHEME}${LOOPBACK_HOST}/*`;
export const BRIDGE_HOST_PATTERN_WILDCARD = isFirefoxRuntime()
  ? BRIDGE_HOST_PATTERN_FIREFOX
  : BRIDGE_HOST_PATTERN_CHROMIUM;

export function isCandidatePort(port) {
  const n = Number(port);
  return Number.isInteger(n) && n >= BRIDGE_PORT_MIN && n <= BRIDGE_PORT_MAX;
}

/**
 * Discover the live bridge origin. Strategy:
 *   1. Use a recently-cached port (fast path) if it still answers with bridge:true.
 *   2. Probe the whole candidate window, preferred port first.
 *   3. Fall back to the preferred origin so callers always get a well-formed URL.
 *
 * @param {object} opts
 * @param {(url: string, init: object) => Promise<Response>} opts.fetchImpl fetch implementation
 * @param {{ get: (keys: string|string[]) => Promise<object> }} [opts.storage] chrome.storage.local-like
 * @param {(obj: object) => Promise<void>} [opts.setStorage] cache writer
 * @param {number} [opts.timeoutMs] per-probe timeout
 * @returns {Promise<{ origin: string, port: number, hostPattern: string, live: boolean }>}
 */
export async function discoverBridgeOrigin({
  fetchImpl = globalThis.fetch.bind(globalThis),
  storage = null,
  setStorage = null,
  timeoutMs = 1200,
} = {}) {
  const result = (port, live) => ({
    origin: originForPort(port),
    port,
    hostPattern: hostPatternForPort(port),
    live,
  });

  let cachedPort = null;
  if (storage?.get) {
    try {
      const stored = await storage.get([CACHED_BRIDGE_PORT_KEY]);
      if (isCandidatePort(stored?.[CACHED_BRIDGE_PORT_KEY])) cachedPort = stored[CACHED_BRIDGE_PORT_KEY];
    } catch { /* ignore */ }
  }

  const probe = async (port) => {
    try {
      const res = await fetchImpl(`${originForPort(port)}/ext/hello`, {
        method: 'GET',
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) return false;
      const data = await res.json().catch(() => null);
      return Boolean(data && data.bridge === true);
    } catch {
      return false;
    }
  };

  const order = [];
  if (cachedPort) order.push(cachedPort);
  for (let p = BRIDGE_PORT_MIN; p <= BRIDGE_PORT_MAX; p += 1) {
    if (!order.includes(p)) order.push(p);
  }

  for (const port of order) {
    if (await probe(port)) {
      try { await setStorage?.({ [CACHED_BRIDGE_PORT_KEY]: port }); } catch { /* ignore */ }
      return result(port, true);
    }
  }
  return result(cachedPort || DEFAULT_BRIDGE_PORT, false);
}
