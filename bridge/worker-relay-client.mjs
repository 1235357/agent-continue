import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';

export const MAX_RELAY_CHUNK_BYTES = 256 * 1024;
export const MAX_RELAY_BODY_BYTES = 8 * 1024 * 1024;
const STRICT_BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function isForbiddenRelayHost(hostname) {
  const host = String(hostname || '').trim().toLowerCase();
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (host.startsWith('[') || host.includes(':')) return true;
  if (host.startsWith('127.') || host.startsWith('10.') || host.startsWith('169.254.')) return true;
  if (host.startsWith('192.168.') || host === '0.0.0.0') return true;
  if (/^172\.(?:1[6-9]|2\d|3[01])\./.test(host)) return true;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return true;
  return false;
}

export function normalizeWorkerRelayUrl(input) {
  const raw = typeof input === 'string' ? input.trim() : '';
  if (!raw || raw.length > 512) return '';
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return '';
  }
  if (parsed.protocol !== 'https:') return '';
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return '';
  if (isForbiddenRelayHost(parsed.hostname)) return '';
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  if (cleanPath && cleanPath.toLowerCase() !== '/mcp') return '';
  const portSuffix = parsed.port ? `:${parsed.port}` : '';
  return `https://${parsed.hostname.toLowerCase()}${portSuffix}`;
}

export function toRelayWebSocketUrl(cleanRelayUrl) {
  const parsed = new URL(cleanRelayUrl);
  const portSuffix = parsed.port ? `:${parsed.port}` : '';
  return `wss://${parsed.hostname.toLowerCase()}${portSuffix}/relay/connect`;
}

export function probeRelayUpgradeStatus(cleanRelayUrl, relaySecret, options = {}) {
  return new Promise(resolve => {
    let parsed;
    try {
      parsed = new URL(cleanRelayUrl);
    } catch {
      resolve({ status: 0 });
      return;
    }
    const useHttp = parsed.protocol === 'http:';
    const transport = useHttp ? (options.httpModule ?? http) : (options.httpsModule ?? https);
    const timeoutMs = options.timeoutMs ?? 4000;
    let settled = false;
    const finish = status => {
      if (settled) return;
      settled = true;
      resolve({ status });
    };

    try {
      const req = transport.request({
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || (useHttp ? 80 : 443),
        path: '/relay/connect',
        method: 'GET',
        agent: false,
        timeout: timeoutMs,
        headers: {
          Connection: 'Upgrade',
          Upgrade: 'websocket',
          'Sec-WebSocket-Version': '13',
          'Sec-WebSocket-Key': crypto.randomBytes(16).toString('base64'),
          Authorization: `Bearer ${relaySecret}`,
        },
      });
      req.on('response', res => {
        try { res.resume(); } catch { /* ignore */ }
        try { req.destroy(); } catch { /* ignore */ }
        finish(res.statusCode || 0);
      });
      req.on('upgrade', (_res, socket) => {
        try { socket.destroy(); } catch { /* ignore */ }
        try { req.destroy(); } catch { /* ignore */ }
        finish(101);
      });
      req.on('timeout', () => {
        try { req.destroy(); } catch { /* ignore */ }
        finish(0);
      });
      req.on('error', () => {
        finish(0);
      });
      req.end();
    } catch {
      finish(0);
    }
  });
}

function encodeHeadersForJson(rawHeaders) {
  const out = {};
  if (!rawHeaders || typeof rawHeaders !== 'object') return out;
  for (const [k, v] of Object.entries(rawHeaders)) {
    const key = String(k || '').toLowerCase();
    if (!key) continue;
    if (Array.isArray(v)) out[key] = v.join(', ');
    else if (typeof v === 'string') out[key] = v;
  }
  return out;
}

export function createWorkerRelayClient(options = {}) {
  const cleanUrl = normalizeWorkerRelayUrl(options.relayUrl || '');
  if (!cleanUrl) {
    throw new Error('invalid_worker_relay_url: Provide a valid https:// Cloudflare Workers URL.');
  }
  const relaySecret = typeof options.relaySecret === 'string' ? options.relaySecret.trim() : '';
  if (relaySecret.length < 32) {
    throw new Error('worker_relay_secret_required: Provide a RELAY_SECRET of at least 32 characters.');
  }

  const localPort = Number.isInteger(options.localPort) ? options.localPort : 39140;
  const WebSocketCtor = options.WebSocket ?? globalThis.WebSocket;
  if (typeof WebSocketCtor !== 'function') {
    throw new Error('websocket_client_unavailable: Node.js WebSocket global is required.');
  }
  const httpModule = options.http ?? http;
  const probeUpgradeStatus = options.probeUpgradeStatus ?? probeRelayUpgradeStatus;
  const onState = typeof options.onState === 'function' ? options.onState : () => {};
  const initialBackoffMs = options.initialBackoffMs ?? 2000;
  const maxBackoffMs = options.maxBackoffMs ?? 30000;
  const pingIntervalMs = options.pingIntervalMs ?? 25000;
  const connectTimeoutMs = options.connectTimeoutMs ?? 15000;
  const assemblyTimeoutMs = options.assemblyTimeoutMs ?? 30000;
  const instanceId = options.instanceId || crypto.randomUUID();

  const parsedUrl = new URL(cleanUrl);
  const workerHost = parsedUrl.host.toLowerCase();
  const wsUrl = toRelayWebSocketUrl(cleanUrl);

  let stopped = false;
  let generation = 0;
  let socket = null;
  let pingTimer = null;
  let reconnectTimer = null;
  let missedPongs = 0;
  let backoffMs = initialBackoffMs;
  let consecutiveFailures = 0;
  let lastHttpStatus = null;
  const activeReqs = new Map();

  function extractHttpStatus(text) {
    const m = /\b(401|403|429|500|502|503|504)\b/.exec(String(text || ''));
    return m ? Number(m[1]) : null;
  }

  function clearTimers() {
    if (pingTimer) {
      clearInterval(pingTimer);
      pingTimer = null;
    }
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  function destroyAllActiveRequests() {
    for (const [id, entry] of activeReqs.entries()) {
      activeReqs.delete(id);
      if (entry.assemblyTimer) clearTimeout(entry.assemblyTimer);
      try { entry.httpReq?.destroy(); } catch { /* ignore */ }
    }
  }

  function safeSend(ws, objOrStr) {
    if (!ws || ws.readyState !== 1) return;
    try {
      ws.send(typeof objOrStr === 'string' ? objOrStr : JSON.stringify(objOrStr));
    } catch { /* ignore */ }
  }

  function forwardToLoopback(ws, reqMsg, rawBodyBuf) {
    const reqPath = typeof reqMsg.path === 'string' && reqMsg.path.startsWith('/') ? reqMsg.path : '/';
    const sanitizedHeaders = Object.create(null);
    if (reqMsg.headers && typeof reqMsg.headers === 'object') {
      for (const [k, v] of Object.entries(reqMsg.headers)) {
        const key = String(k || '').toLowerCase();
        if (!key) continue;
        if ([
          'host',
          'connection',
          'upgrade',
          'keep-alive',
          'te',
          'trailer',
          'content-length',
          'transfer-encoding',
          'x-bridge-local-token',
          'x-agent-continue-ext-token',
          'cf-connecting-ip',
          'cf-ray',
          'x-forwarded-for',
          'x-forwarded-host',
          'x-forwarded-proto',
          'forwarded',
          'x-real-ip',
          'true-client-ip',
          'x-tailscale-user',
          'tailscale-user-login',
        ].includes(key)) {
          continue;
        }
        if (typeof v === 'string') sanitizedHeaders[key] = v;
      }
    }

    // Force proxy/Host headers so loopback control plane (/ui, /api/*, /ext/*) fails closed with 403
    sanitizedHeaders['host'] = workerHost;
    sanitizedHeaders['x-forwarded-for'] = '0.0.0.0';
    sanitizedHeaders['x-forwarded-host'] = workerHost;
    sanitizedHeaders['x-forwarded-proto'] = 'https';
    sanitizedHeaders['x-agent-continue-relay'] = '1';
    if (rawBodyBuf.length > 0) {
      sanitizedHeaders['content-length'] = String(rawBodyBuf.length);
    }

    const entry = { id: reqMsg.id, httpReq: null, cancelled: false };
    activeReqs.set(reqMsg.id, entry);

    let httpReq;
    try {
      httpReq = httpModule.request({
        host: '127.0.0.1',
        port: localPort,
        path: reqPath,
        method: typeof reqMsg.method === 'string' ? reqMsg.method : 'GET',
        agent: false,
        headers: sanitizedHeaders,
      }, localRes => {
        if (entry.cancelled) {
          localRes.resume();
          return;
        }
        safeSend(ws, {
          type: 'res_start',
          id: reqMsg.id,
          status: localRes.statusCode || 502,
          headers: encodeHeadersForJson(localRes.headers),
        });

        localRes.on('data', chunk => {
          if (entry.cancelled) return;
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          for (let off = 0; off < buf.length; off += MAX_RELAY_CHUNK_BYTES) {
            const slice = buf.subarray(off, off + MAX_RELAY_CHUNK_BYTES);
            safeSend(ws, {
              type: 'res_chunk',
              id: reqMsg.id,
              data: slice.toString('base64'),
            });
          }
        });

        localRes.on('end', () => {
          activeReqs.delete(reqMsg.id);
          if (!entry.cancelled) {
            safeSend(ws, { type: 'res_end', id: reqMsg.id });
          }
        });

        localRes.on('error', err => {
          activeReqs.delete(reqMsg.id);
          if (!entry.cancelled) {
            safeSend(ws, { type: 'res_error', id: reqMsg.id, error: String(err?.message || 'loopback_res_error') });
          }
        });
      });

      entry.httpReq = httpReq;
      httpReq.on('error', err => {
        activeReqs.delete(reqMsg.id);
        if (!entry.cancelled) {
          safeSend(ws, { type: 'res_error', id: reqMsg.id, error: String(err?.message || 'loopback_req_error') });
        }
      });

      if (rawBodyBuf.length > 0) {
        httpReq.write(rawBodyBuf);
      }
      httpReq.end();
    } catch (err) {
      activeReqs.delete(reqMsg.id);
      if (httpReq) {
        try { httpReq.destroy(); } catch { /* ignore */ }
      }
      if (!entry.cancelled) {
        safeSend(ws, { type: 'res_error', id: reqMsg.id, error: `loopback_req_invalid: ${String(err?.message || err)}` });
      }
    }
  }

  function handleWsMessage(ws, rawData) {
    missedPongs = 0;
    const text = typeof rawData === 'string'
      ? rawData
      : (rawData instanceof ArrayBuffer
          ? Buffer.from(rawData).toString('utf8')
          : (ArrayBuffer.isView(rawData) ? Buffer.from(rawData.buffer, rawData.byteOffset, rawData.byteLength).toString('utf8') : String(rawData || '')));
    if (!text || text === 'pong' || text === 'ping') {
      if (text === 'ping') safeSend(ws, 'pong');
      return;
    }

    let msg;
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object' || typeof msg.id !== 'string') return;

    if (msg.type === 'req_start') {
      if (activeReqs.size >= 128) {
        safeSend(ws, { type: 'res_error', id: msg.id, error: 'relay_busy' });
        return;
      }
      if (activeReqs.has(msg.id)) {
        safeSend(ws, { type: 'res_error', id: msg.id, error: 'duplicate_request_id' });
        return;
      }
      if (typeof msg.path !== 'string' || !msg.path.startsWith('/')) {
        safeSend(ws, { type: 'res_error', id: msg.id, error: 'invalid_request_path' });
        return;
      }
      const assemblyTimer = setTimeout(() => {
        const stalled = activeReqs.get(msg.id);
        if (!stalled || !stalled.assembling) return;
        activeReqs.delete(msg.id);
        safeSend(ws, { type: 'res_error', id: msg.id, error: 'request_assembly_timeout' });
      }, assemblyTimeoutMs);
      assemblyTimer.unref?.();
      activeReqs.set(msg.id, {
        id: msg.id,
        assembling: true,
        reqMsg: msg,
        chunks: [],
        totalBytes: 0,
        cancelled: false,
        assemblyTimer,
      });
      return;
    }

    const existing = activeReqs.get(msg.id);
    if (!existing) return;

    if (msg.type === 'req_chunk') {
      if (!existing.assembling || typeof msg.data !== 'string') return;
      if (msg.data.length === 0) return;
      if (msg.data.length % 4 !== 0 || !STRICT_BASE64_RE.test(msg.data)) {
        if (existing.assemblyTimer) clearTimeout(existing.assemblyTimer);
        activeReqs.delete(msg.id);
        safeSend(ws, { type: 'res_error', id: msg.id, error: 'invalid_base64_chunk' });
        return;
      }
      const buf = Buffer.from(msg.data, 'base64');
      existing.totalBytes += buf.length;
      if (existing.totalBytes > MAX_RELAY_BODY_BYTES) {
        if (existing.assemblyTimer) clearTimeout(existing.assemblyTimer);
        activeReqs.delete(msg.id);
        safeSend(ws, { type: 'res_error', id: msg.id, error: 'payload_too_large' });
        return;
      }
      existing.chunks.push(buf);
      return;
    }

    if (msg.type === 'req_end') {
      if (!existing.assembling) return;
      if (existing.assemblyTimer) clearTimeout(existing.assemblyTimer);
      const bodyBuf = existing.chunks.length ? Buffer.concat(existing.chunks) : Buffer.alloc(0);
      activeReqs.delete(msg.id);
      forwardToLoopback(ws, existing.reqMsg, bodyBuf);
      return;
    }

    if (msg.type === 'req_cancel') {
      existing.cancelled = true;
      if (existing.assemblyTimer) clearTimeout(existing.assemblyTimer);
      activeReqs.delete(msg.id);
      try { existing.httpReq?.destroy(); } catch { /* ignore */ }
    }
  }

  function scheduleReconnect(gen, statusHint = null) {
    if (stopped || gen !== generation) return;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    consecutiveFailures += 1;
    if (Number.isInteger(statusHint)) {
      lastHttpStatus = statusHint;
    }
    const delay = backoffMs;
    backoffMs = Math.min(maxBackoffMs, Math.round(backoffMs * 1.8));
    const currentStatus = lastHttpStatus;
    onState({
      state: 'starting',
      error: currentStatus === 429 ? 'worker_relay_quota_exceeded' : '',
      detail: currentStatus === 429
        ? `Cloudflare Workers Relay quota/rate limit (HTTP 429); retrying in ${Math.round(delay / 1000)}s...`
        : `Cloudflare Workers Relay reconnecting in ${Math.round(delay / 1000)}s...`,
      consecutiveFailures,
      lastHttpStatus: currentStatus,
    });
    if (!Number.isInteger(statusHint) && !stopped && gen === generation) {
      void Promise.resolve(probeUpgradeStatus(cleanUrl, relaySecret)).then(probe => {
        if (stopped || gen !== generation || socket?.readyState === 1) return;
        const probedStatus = probe?.status;
        if (Number.isInteger(probedStatus) && probedStatus !== 101) {
          lastHttpStatus = probedStatus;
          onState({
            state: 'starting',
            error: probedStatus === 429
              ? 'worker_relay_quota_exceeded'
              : (probedStatus === 401 ? 'worker_relay_auth_failed' : `http_${probedStatus}`),
            detail: probedStatus === 429
              ? `Cloudflare Workers Relay quota/rate limit (HTTP 429); retrying in ${Math.round(delay / 1000)}s...`
              : `Cloudflare Workers Relay HTTP ${probedStatus}; retrying in ${Math.round(delay / 1000)}s...`,
            consecutiveFailures,
            lastHttpStatus: probedStatus,
          });
        }
      }).catch(() => {});
    }
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (stopped || gen !== generation) return;
      openConnection(gen, false).catch(() => {});
    }, delay);
    reconnectTimer.unref?.();
  }

  function openConnection(gen, isInitialAttempt) {
    return new Promise((resolve, reject) => {
      if (stopped || gen !== generation) {
        resolve();
        return;
      }

      clearTimers();
      if (socket) {
        try { socket.close(); } catch { /* ignore */ }
        socket = null;
      }

      let ws;
      try {
        ws = new WebSocketCtor(wsUrl, {
          headers: {
            Authorization: `Bearer ${relaySecret}`,
            'X-Agent-Continue-Instance': instanceId,
          },
        });
      } catch (err) {
        reject(new Error(`worker_relay_connect_failed: ${String(err?.message || err)}`));
        return;
      }
      socket = ws;

      let settledInitial = false;
      let disconnected = false;
      let lastWsErrorMsg = '';
      let errorFallbackTimer = null;
      const clearConnTimers = () => {
        clearTimeout(openTimer);
        if (errorFallbackTimer) {
          clearTimeout(errorFallbackTimer);
          errorFallbackTimer = null;
        }
      };

      const handleDisconnect = evt => {
        if (disconnected) return;
        disconnected = true;
        clearConnTimers();
        if (socket === ws) socket = null;
        if (pingTimer) {
          clearInterval(pingTimer);
          pingTimer = null;
        }
        destroyAllActiveRequests();
        try { ws.close(); } catch { /* ignore */ }

        if (isInitialAttempt && !settledInitial) {
          settledInitial = true;
          if (stopped || gen !== generation) {
            reject(new Error('worker_relay_stopped: Relay stopped before connecting.'));
            return;
          }
          const reasonText = `${lastWsErrorMsg} ${evt?.reason || ''}`;
          if (/\b401\b|unauthorized/i.test(reasonText)) {
            reject(new Error('worker_relay_auth_failed: Worker rejected RELAY_SECRET (HTTP 401).'));
            return;
          }
          if (/\b429\b|too many requests|quota|rate limit/i.test(reasonText)) {
            reject(new Error('worker_relay_quota_exceeded: Worker returned HTTP 429 (quota/rate limit).'));
            return;
          }
          if (/\b503\b|not_configured/i.test(reasonText)) {
            reject(new Error('worker_relay_not_configured: Worker RELAY_SECRET is missing (HTTP 503).'));
            return;
          }
          void Promise.resolve(probeUpgradeStatus(cleanUrl, relaySecret)).then(probe => {
            if (probe?.status === 401) {
              reject(new Error('worker_relay_auth_failed: Worker rejected RELAY_SECRET (HTTP 401).'));
            } else if (probe?.status === 429) {
              reject(new Error('worker_relay_quota_exceeded: Worker returned HTTP 429 (quota/rate limit).'));
            } else if (probe?.status === 503) {
              reject(new Error('worker_relay_not_configured: Worker RELAY_SECRET is missing (HTTP 503).'));
            } else {
              const statusHint = probe?.status ? `HTTP ${probe.status}` : (reasonText.trim() || 'WebSocket connection failed');
              reject(new Error(`worker_relay_connect_failed: ${statusHint}`));
            }
          });
          return;
        }

        if (gen !== generation || stopped) {
          return;
        }

        if (evt?.code === 4000) {
          stopped = true;
          onState({
            state: 'error',
            error: 'bridge_replaced',
            detail: 'Replaced by a newer bridge connection using the same RELAY_SECRET.',
            consecutiveFailures,
            lastHttpStatus,
          });
          return;
        }

        const detectedStatus = extractHttpStatus(`${lastWsErrorMsg} ${evt?.reason || ''}`);
        scheduleReconnect(gen, detectedStatus);
      };

      const openTimer = setTimeout(() => {
        if (settledInitial || disconnected) return;
        settledInitial = true;
        disconnected = true;
        if (errorFallbackTimer) {
          clearTimeout(errorFallbackTimer);
          errorFallbackTimer = null;
        }
        if (socket === ws) socket = null;
        if (pingTimer) {
          clearInterval(pingTimer);
          pingTimer = null;
        }
        destroyAllActiveRequests();
        try { ws.close(); } catch { /* ignore */ }
        if (isInitialAttempt) {
          stopped = true;
          generation += 1;
        } else if (!stopped && gen === generation) {
          scheduleReconnect(gen);
        }
        reject(new Error('worker_relay_connect_timeout: Timed out connecting to Cloudflare Workers relay.'));
      }, connectTimeoutMs);
      openTimer.unref?.();

      const onOpen = () => {
        if (gen !== generation || stopped || disconnected || (isInitialAttempt && settledInitial)) {
          try { ws.close(); } catch { /* ignore */ }
          return;
        }
        clearConnTimers();
        missedPongs = 0;
        backoffMs = initialBackoffMs;
        consecutiveFailures = 0;
        lastHttpStatus = null;
        pingTimer = setInterval(() => {
          if (ws !== socket || stopped || gen !== generation) return;
          if (missedPongs >= 2) {
            try { ws.close(4001, 'ping_timeout'); } catch { /* ignore */ }
            return;
          }
          missedPongs += 1;
          safeSend(ws, 'ping');
        }, pingIntervalMs);
        pingTimer.unref?.();

        onState({
          state: 'running',
          error: '',
          detail: `Cloudflare Workers Relay active at ${cleanUrl} (permanent HTTPS URL).`,
          consecutiveFailures: 0,
          lastHttpStatus: null,
        });

        if (!settledInitial) {
          settledInitial = true;
          resolve({ url: cleanUrl, mcpUrl: `${cleanUrl}/mcp` });
        }
      };

      const onError = evt => {
        const msg = String(evt?.error?.message || evt?.message || '');
        if (msg) lastWsErrorMsg = msg;
        if (!disconnected && ws.readyState !== 1 && !errorFallbackTimer) {
          // Node 22 Undici fires 'error' without 'close' on non-101 HTTP rejections;
          // fall back shortly if no close event follows so handshake probes/reconnects do not stall.
          errorFallbackTimer = setTimeout(() => {
            errorFallbackTimer = null;
            handleDisconnect({ code: 1006, reason: '' });
          }, 25);
          errorFallbackTimer.unref?.();
        }
      };

      const onClose = evt => {
        handleDisconnect(evt);
      };

      const onMessage = evt => {
        if (ws !== socket || gen !== generation || stopped) return;
        handleWsMessage(ws, evt?.data ?? evt);
      };

      ws.addEventListener('open', onOpen);
      ws.addEventListener('error', onError);
      ws.addEventListener('close', onClose);
      ws.addEventListener('message', onMessage);
    });
  }

  return {
    relayUrl: cleanUrl,
    mcpUrl: `${cleanUrl}/mcp`,
    start() {
      stopped = false;
      generation += 1;
      return openConnection(generation, true);
    },
    stop() {
      stopped = true;
      generation += 1;
      clearTimers();
      destroyAllActiveRequests();
      if (socket) {
        const ws = socket;
        socket = null;
        try { ws.close(1000, 'bridge_disabled'); } catch { /* ignore */ }
      }
    },
  };
}
