const LABELS = Object.freeze({
  mcp: {
    zh: { configured: '已配置', missing: '配置缺失', invalid: '配置无效' },
    en: { configured: 'configured', missing: 'missing', invalid: 'invalid' },
  },
  mcpHealth: {
    zh: { ready: '就绪', idle: '空闲', failed: '失败', unknown: '未知', 'not-configured': '未配置' },
    en: { ready: 'ready', idle: 'idle', failed: 'failed', unknown: 'unknown', 'not-configured': 'not configured' },
  },
  configuration: {
    zh: { configured: '已配置', missing: '缺失', invalid: '无效' },
    en: { configured: 'configured', missing: 'missing', invalid: 'invalid' },
  },
  client: {
    zh: { running: '运行中', stopped: '已停止', ambiguous: '多实例歧义', unknown: '未知' },
    en: { running: 'running', stopped: 'stopped', ambiguous: 'ambiguous', unknown: 'unknown' },
  },
  tunnel: {
    zh: { ready: '就绪', stale: '已过期', unreachable: '不可达', 'not-observed': '未观测', 'not-configured': '未配置', unknown: '未知' },
    en: { ready: 'ready', stale: 'stale', unreachable: 'unreachable', 'not-observed': 'not observed', 'not-configured': 'not configured', unknown: 'unknown' },
  },
});

// Every displayed word comes from these closed enum tables: a host-supplied value
// can never be echoed into the popup, so a compromised bridge cannot inject copy.
function label(field, value, zh) {
  const lang = zh ? 'zh' : 'en';
  const table = LABELS[field][lang];
  return Object.hasOwn(table, value) ? table[value] : LABELS[field][lang].unknown ?? 'unknown';
}

const REASONS = Object.freeze({
  'host-absent': { zh: '未知：未找到本机桥接', en: 'Unknown: native host absent' },
  'bridge': { zh: '未知：本机桥接不可用', en: 'Unknown: native bridge unavailable' },
});

export function renderDeviceStatusLine(view, language = 'en') {
  const zh = language === 'zh_CN' || language === 'zh-CN';
  if (!view || typeof view !== 'object') return zh ? '未观测' : 'Not observed';
  if (view.status === 'checking') return zh ? '正在检查' : 'Checking';
  if (view.status === 'notPermitted') return zh ? '未授权本机桥接' : 'Native bridge not permitted';
  if (view.status === 'unavailable') {
    const reason = REASONS[view.reason] ?? REASONS.bridge;
    return zh ? reason.zh : reason.en;
  }
  if (view.status !== 'observed' || !view.state || typeof view.state !== 'object') return zh ? '未观测' : 'Not observed';
  const s = view.state;
  const parts = zh
    ? ['MCP ' + label('mcp', s.mcp, true),
       '健康' + label('mcpHealth', s.mcpHealth, true),
       '隧道配置' + label('configuration', s.configuration, true),
       '客户端' + label('client', s.client, true),
       '官方隧道' + label('tunnel', s.tunnel, true),
       s.paused === true ? '已暂停' : '未暂停',
       '对话授权未观测']
    : ['MCP ' + label('mcp', s.mcp, false),
       'health ' + label('mcpHealth', s.mcpHealth, false),
       'tunnel configuration ' + label('configuration', s.configuration, false),
       'client ' + label('client', s.client, false),
       'official tunnel ' + label('tunnel', s.tunnel, false),
       s.paused === true ? 'paused' : 'not paused',
       'chat authorization not observed'];
  return parts.join(' · ');

}

const HOST = 'com.agentcontinue.device_control';
const exactKeys = (value, required) => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  required.every(key => Object.hasOwn(value, key)) && Object.keys(value).every(key => required.includes(key));
const validOfficialState = value => exactKeys(value, ['mcp', 'mcpHealth', 'configuration', 'client', 'tunnel', 'paused', 'chatAuthorization']) &&
  ['configured', 'missing', 'invalid'].includes(value.mcp) &&
  ['ready', 'idle', 'failed', 'unknown', 'not-configured'].includes(value.mcpHealth) &&
  ['configured', 'missing', 'invalid'].includes(value.configuration) &&
  ['running', 'stopped', 'ambiguous', 'unknown'].includes(value.client) &&
  ['ready', 'stale', 'unreachable', 'not-observed', 'not-configured', 'unknown'].includes(value.tunnel) &&
  (value.paused === null || typeof value.paused === 'boolean') && value.chatAuthorization === 'not-observed';

// Read-only by construction: the only bridge message this sends is official-tunnel-status,
// which the native host answers without starting, stopping, repairing, or installing anything.
export async function readDeviceTunnelState(runtime, timeoutMs = 5000) {
  if (!runtime || typeof runtime.permissions?.contains !== 'function') return { status: 'notPermitted' };
  let granted = false;
  try { granted = await runtime.permissions.contains({ permissions: ['nativeMessaging'] }); } catch { granted = false; }
  if (granted !== true) return { status: 'notPermitted' };
  if (typeof runtime.sendNativeMessage !== 'function') return { status: 'unavailable' };
  const id = globalThis.crypto?.randomUUID?.() ?? String(Date.now());
  let response;
  let timer;
  try {
    response = await Promise.race([
      Promise.resolve().then(() => runtime.sendNativeMessage(HOST, { version: 1, id, action: 'official-tunnel-status' })),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), timeoutMs); }),
    ]);
  } catch {
    return { status: 'unavailable', reason: 'bridge' };
  } finally {
    clearTimeout(timer);
  }
  const state = response?.state;
  if (!exactKeys(response, ['version', 'id', 'action', 'ok', 'state']) || response.version !== 1 ||
      response.id !== id || response.action !== 'official-tunnel-status' || response.ok !== true ||
      !validOfficialState(state)) {
    return { status: 'unavailable', reason: 'bridge' };
  }
  return { status: 'observed', state: Object.freeze({ ...state }) };
}
