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

const STARTUP_LABELS = Object.freeze({
  enabled: {
    zh: { enabled: '已启用', disabled: '已停用', 'not-configured': '未配置', invalid: '无效' },
    en: { enabled: 'enabled', disabled: 'disabled', 'not-configured': 'not configured', invalid: 'invalid' },
  },
  task: {
    zh: { ready: '就绪', disabled: '已停用', 'not-observed': '未观测', conflict: '冲突', unknown: '未知' },
    en: { ready: 'ready', disabled: 'disabled', 'not-observed': 'not observed', conflict: 'conflict', unknown: 'unknown' },
  },
  entry: {
    zh: { ready: '就绪', 'not-observed': '未观测', conflict: '冲突', unknown: '未知' },
    en: { ready: 'ready', 'not-observed': 'not observed', conflict: 'conflict', unknown: 'unknown' },
  },
  mechanism: {
    zh: { 'task-scheduler': '计划任务', 'startup-folder': '启动文件夹', none: '无', conflict: '冲突', unknown: '未知' },
    en: { 'task-scheduler': 'task scheduler', 'startup-folder': 'startup folder', none: 'none', conflict: 'conflict', unknown: 'unknown' },
  },
  helper: {
    zh: { valid: '有效', invalid: '无效', missing: '缺失', 'not-observed': '未观测' },
    en: { valid: 'valid', invalid: 'invalid', missing: 'missing', 'not-observed': 'not observed' },
  },
  profile: {
    zh: { bound: '已绑定', 'not-adopted': '未接管', revoked: '已撤销', drift: '漂移', 'not-observed': '未观测', unknown: '未知' },
    en: { bound: 'bound', 'not-adopted': 'not adopted', revoked: 'revoked', drift: 'drift', 'not-observed': 'not observed', unknown: 'unknown' },
  },
  user: {
    zh: { current: '当前', mismatch: '不匹配', unknown: '未知', 'not-observed': '未观测' },
    en: { current: 'current', mismatch: 'mismatch', unknown: 'unknown', 'not-observed': 'not observed' },
  },
});

const STARTUP_PREFIX = Object.freeze({
  zh: ['重启自恢复', '计划任务', '启动入口', '恢复方式', '登录助手', '配置档案', '登录用户'],
  en: ['restart recovery', 'task', 'startup entry', 'mechanism', 'login helper', 'profile', 'user'],
});

const STARTUP_FIELDS = Object.freeze(['enabled', 'task', 'entry', 'mechanism', 'helper', 'profile', 'user']);

function startupLabel(field, value, zh) {
  const table = STARTUP_LABELS[field][zh ? 'zh' : 'en'];
  return Object.hasOwn(table, value) ? table[value] : (zh ? '未知' : 'unknown');
}

export function renderStartupStatusLine(view, language = 'en') {
  const zh = language === 'zh_CN' || language === 'zh-CN';
  if (!view || typeof view !== 'object') return zh ? '未观测' : 'Not observed';
  if (view.status === 'checking') return zh ? '正在检查' : 'Checking';
  if (view.status === 'notPermitted') return zh ? '未授权本机桥接' : 'Native bridge not permitted';
  if (view.status === 'unavailable') {
    const reason = REASONS[view.reason] ?? REASONS.bridge;
    return zh ? reason.zh : reason.en;
  }
  if (view.status !== 'observed' || !view.state || typeof view.state !== 'object') return zh ? '未观测' : 'Not observed';
  const prefix = STARTUP_PREFIX[zh ? 'zh' : 'en'];
  return STARTUP_FIELDS.map((field, index) => prefix[index] + ' ' + startupLabel(field, view.state[field], zh)).join(' · ');
}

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
       s.paused === true ? '已暂停' : s.paused === false ? '未暂停' : '暂停状态未知',
       '对话授权未观测']
    : ['MCP ' + label('mcp', s.mcp, false),
       'health ' + label('mcpHealth', s.mcpHealth, false),
       'tunnel configuration ' + label('configuration', s.configuration, false),
       'client ' + label('client', s.client, false),
       'official tunnel ' + label('tunnel', s.tunnel, false),
       s.paused === true ? 'paused' : s.paused === false ? 'not paused' : 'pause state unknown',
       'chat authorization not observed'];
  return parts.join(' · ');

}

const HOST = 'com.agentcontinue.device_control';
const BROWSER_WAKE_HOST = 'com.agentcontinue.device_wake';
const exactKeys = (value, required) => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  required.every(key => Object.hasOwn(value, key)) && Object.keys(value).every(key => required.includes(key));
const validOfficialState = value => exactKeys(value, ['mcp', 'mcpHealth', 'configuration', 'client', 'tunnel', 'paused', 'chatAuthorization']) &&
  ['configured', 'missing', 'invalid'].includes(value.mcp) &&
  ['ready', 'idle', 'failed', 'unknown', 'not-configured'].includes(value.mcpHealth) &&
  ['configured', 'missing', 'invalid'].includes(value.configuration) &&
  ['running', 'stopped', 'ambiguous', 'unknown'].includes(value.client) &&
  ['ready', 'stale', 'unreachable', 'not-observed', 'not-configured', 'unknown'].includes(value.tunnel) &&
  (value.paused === null || typeof value.paused === 'boolean') && value.chatAuthorization === 'not-observed';

const validOfficialStartupState = value => exactKeys(value, ['enabled', 'task', 'entry', 'mechanism', 'helper', 'profile', 'user']) &&
  ['enabled', 'disabled', 'not-configured', 'invalid'].includes(value.enabled) &&
  ['ready', 'disabled', 'not-observed', 'conflict', 'unknown'].includes(value.task) &&
  ['ready', 'not-observed', 'conflict', 'unknown'].includes(value.entry) &&
  ['task-scheduler', 'startup-folder', 'none', 'conflict', 'unknown'].includes(value.mechanism) &&
  ['valid', 'invalid', 'missing', 'not-observed'].includes(value.helper) &&
  ['bound', 'not-adopted', 'revoked', 'drift', 'not-observed', 'unknown'].includes(value.profile) &&
  ['current', 'mismatch', 'unknown', 'not-observed'].includes(value.user);

async function queryBridgeHost(runtime, host, action, timeoutMs) {
  const id = globalThis.crypto?.randomUUID?.() ?? String(Date.now());
  let timer;
  try {
    const response = await Promise.race([
      Promise.resolve().then(() => runtime.sendNativeMessage(host, { version: 1, id, action })),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Object.assign(new Error('timeout'), { isTimeout: true })), timeoutMs);
      }),
    ]);
    return { responded: true, timedOut: false, id, response };
  } catch (error) {
    return { responded: false, timedOut: error?.isTimeout === true, id, response: null };
  } finally {
    clearTimeout(timer);
  }
}

// Read-only by construction for both readers: each sends at most one query per bridge that the
// native host answers without starting, stopping, repairing, revoking, or installing anything.
async function readDiagnosticState(runtime, action, validateState, timeoutMs) {
  if (!runtime || typeof runtime.permissions?.contains !== 'function') return { status: 'notPermitted' };
  let granted = false;
  try { granted = await runtime.permissions.contains({ permissions: ['nativeMessaging'] }); } catch { granted = false; }
  if (granted !== true) return { status: 'notPermitted' };
  if (typeof runtime.sendNativeMessage !== 'function') return { status: 'unavailable' };
  const deadline = Date.now() + timeoutMs;
  let attempt = await queryBridgeHost(runtime, HOST, action, timeoutMs);
  if (!attempt.responded && !attempt.timedOut) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return { status: 'unavailable', reason: 'bridge' };
    attempt = await queryBridgeHost(runtime, BROWSER_WAKE_HOST, action, remaining);
  }
  if (!attempt.responded) return { status: 'unavailable', reason: 'bridge' };
  const { response, id } = attempt;
  const state = response?.state;
  if (!exactKeys(response, ['version', 'id', 'action', 'ok', 'state']) || response.version !== 1 ||
      response.id !== id || response.action !== action || response.ok !== true ||
      !validateState(state)) {
    return { status: 'unavailable', reason: 'bridge' };
  }
  return { status: 'observed', state: Object.freeze({ ...state }) };
}

export function readDeviceTunnelState(runtime, timeoutMs = 5000) {
  return readDiagnosticState(runtime, 'official-tunnel-status', validOfficialState, timeoutMs);
}

export function readDeviceStartupState(runtime, timeoutMs = 5000) {
  return readDiagnosticState(runtime, 'official-startup-status', validOfficialStartupState, timeoutMs);
}
