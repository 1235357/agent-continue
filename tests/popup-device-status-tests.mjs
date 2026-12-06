import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { renderDeviceStatusLine, readDeviceTunnelState, renderStartupStatusLine, readDeviceStartupState } from '../popup-device-status.js';

const officialState = (overrides = {}) => Object.freeze({
  mcp: 'configured', mcpHealth: 'ready', configuration: 'configured', client: 'running',
  tunnel: 'ready', paused: false, chatAuthorization: 'not-observed', ...overrides,
});

test('popup device status line starts unobserved in both languages', () => {
  assert.equal(renderDeviceStatusLine(null, 'en'), 'Not observed');
  assert.equal(renderDeviceStatusLine(undefined, 'zh_CN'), '未观测');
  assert.equal(renderDeviceStatusLine({ status: 'idle' }, 'en'), 'Not observed');
});

test('popup device status line renders checking and permission-degraded states without touching the bridge', () => {
  assert.equal(renderDeviceStatusLine({ status: 'checking' }, 'zh_CN'), '正在检查');
  assert.equal(renderDeviceStatusLine({ status: 'checking' }, 'en'), 'Checking');
  assert.equal(renderDeviceStatusLine({ status: 'notPermitted' }, 'zh_CN'), '未授权本机桥接');
  assert.equal(renderDeviceStatusLine({ status: 'notPermitted' }, 'en'), 'Native bridge not permitted');
  assert.equal(renderDeviceStatusLine({ status: 'unavailable', reason: 'host-absent' }, 'zh_CN'), '未知：未找到本机桥接');
  assert.equal(renderDeviceStatusLine({ status: 'unavailable', reason: 'host-absent' }, 'en'), 'Unknown: native host absent');
  assert.equal(renderDeviceStatusLine({ status: 'unavailable' }, 'en'), 'Unknown: native bridge unavailable');
});

test('popup device status line renders the full observed official state in both languages', () => {
  assert.equal(
    renderDeviceStatusLine({ status: 'observed', state: officialState() }, 'zh_CN'),
    'MCP 已配置 · 健康就绪 · 隧道配置已配置 · 客户端运行中 · 官方隧道就绪 · 未暂停 · 对话授权未观测');
  assert.equal(
    renderDeviceStatusLine({ status: 'observed', state: officialState() }, 'en'),
    'MCP configured · health ready · tunnel configuration configured · client running · official tunnel ready · not paused · chat authorization not observed');
});

test('popup device status line degrades every abnormal enum instead of echoing it', () => {
  const zh = renderDeviceStatusLine({ status: 'observed', state: officialState({
    mcp: 'missing', mcpHealth: 'failed', configuration: 'invalid', client: 'ambiguous',
    tunnel: 'unreachable', paused: true,
  }) }, 'zh_CN');
  assert.equal(zh, 'MCP 配置缺失 · 健康失败 · 隧道配置无效 · 客户端多实例歧义 · 官方隧道不可达 · 已暂停 · 对话授权未观测');
  const nonsense = renderDeviceStatusLine({ status: 'observed', state: officialState({ tunnel: 'SYNTHETIC-PRIVATE-TEXT' }) }, 'en');
  assert.doesNotMatch(nonsense, /SYNTHETIC/);
  assert.match(nonsense, /official tunnel unknown/);
  assert.equal(renderDeviceStatusLine({ status: 'nonsense' }, 'en'), 'Not observed');
});

const fakeRuntime = ({ granted = true, response, throws = false } = {}) => {
  const fake = {
    permissionCalls: [], nativeCalls: [],
    permissions: {},
    async sendNativeMessage(host, request) {
      fake.nativeCalls.push([host, structuredClone(request)]);
      if (throws) throw new Error('channel error');
      return typeof response === 'function' ? response(request) : response;
    },
    async sendMessage() { return {}; },
  };
  fake.permissions.contains = async ({ permissions }) => { fake.permissionCalls.push([...permissions]); return granted; };
  return fake;
};

test('readDeviceTunnelState asks no permission and sends no native message when nativeMessaging is absent', async () => {
  const runtime = fakeRuntime({ granted: false });
  assert.deepEqual(await readDeviceTunnelState(runtime), { status: 'notPermitted' });
  assert.deepEqual(runtime.permissionCalls, [['nativeMessaging']]);
  assert.equal(runtime.nativeCalls.length, 0);
});

test('readDeviceTunnelState sends exactly one read-only official-tunnel-status request and returns the observed state', async () => {
  const runtime = fakeRuntime({ response: request => ({
    version: 1, id: request.id, action: 'official-tunnel-status', ok: true, state: officialState(),
  }) });
  const result = await readDeviceTunnelState(runtime);
  assert.equal(result.status, 'observed');
  assert.deepEqual({ ...result.state }, officialState());
  assert.equal(runtime.nativeCalls.length, 1);
  assert.equal(runtime.nativeCalls[0][0], 'com.agentcontinue.device_control');
  assert.deepEqual(runtime.nativeCalls[0][1], { version: 1, id: runtime.nativeCalls[0][1].id, action: 'official-tunnel-status' });
});

test('popup does not render an unknown pause state as not paused in either language', async () => {
  const runtime = fakeRuntime({ response: request => ({
    version: 1, id: request.id, action: request.action, ok: true,
    state: officialState({ mcp: 'invalid', mcpHealth: 'unknown', configuration: 'invalid', tunnel: 'unknown', paused: null }),
  }) });
  const view = await readDeviceTunnelState(runtime);
  assert.equal(view.status, 'observed');
  assert.deepEqual(renderDeviceStatusLine(view, 'zh_CN').split(' · ').slice(-3),
    ['官方隧道未知', '暂停状态未知', '对话授权未观测']);
  assert.deepEqual(renderDeviceStatusLine(view, 'en').split(' · ').slice(-3),
    ['official tunnel unknown', 'pause state unknown', 'chat authorization not observed']);
});

test('readDeviceTunnelState fails closed to bridge-unavailable reasons without throwing', async () => {
  assert.deepEqual(await readDeviceTunnelState(fakeRuntime({ throws: true })),
    { status: 'unavailable', reason: 'bridge' });
  const wrongAction = fakeRuntime({ response: request => ({
    version: 1, id: request.id, action: 'runtime-status', ok: true, state: officialState(),
  }) });
  assert.deepEqual(await readDeviceTunnelState(wrongAction), { status: 'unavailable', reason: 'bridge' });
  const missingMethod = fakeRuntime(); delete missingMethod.sendNativeMessage;
  assert.deepEqual(await readDeviceTunnelState(missingMethod), { status: 'unavailable' });
  assert.deepEqual(await readDeviceTunnelState(undefined), { status: 'notPermitted' });
});

const read = file => fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8');

test('popup Windows device card carries the state line and a read-only check button', () => {
  const html = read('popup.html');
  const card = html.match(/<h3>Windows 设备<\/h3>[\s\S]*?<\/section>/);
  assert.ok(card, 'Windows 设备 card section not found');
  assert.match(card[0], /id="deviceMcpState"/);
  assert.match(card[0], /id="checkDeviceMcp"/);
  assert.doesNotMatch(card[0], /id="setupWindows"[\s\S]*(?:install|silent|exec)/i,
    'the popup device card must stay read-only: no install or execution entry beyond the existing setup link');
});

test('popup refreshes the device state on open and prompts for permission only from the button', () => {
  const popup = read('popup.js');
  assert.match(popup, /function refreshDeviceMcpState\(\)[\s\S]*?readDeviceTunnelState\(globalThis\.chrome\?\.runtime\)/,
    'opening the popup must read the live MCP/tunnel state, not wait for the button');
  assert.match(popup, /refreshDeviceMcpState\(\);/, 'the auto-read must actually be invoked at startup');
  const start = popup.indexOf('function refreshDeviceMcpState');
  const end = popup.indexOf("'checkDeviceMcp').addEventListener");
  assert.ok(start >= 0 && end > start, 'the unattended reader must sit before the click handler');
  assert.doesNotMatch(popup.slice(start, end), /permissions\.request/,
    'the unattended auto-read must never raise a permission prompt');
  assert.equal((popup.match(/permissions\.request\(\{ permissions: \['nativeMessaging'\] \}\)/g) ?? []).length, 1,
    "the nativeMessaging prompt may exist in exactly one place: the trusted button click handler");
});

test('popup wires the shared renderer and read-only loader and every new asset is whitelisted', () => {
  const popup = read('popup.js');
  assert.match(popup, /import \{ renderDeviceStatusLine, readDeviceTunnelState \} from '\.\/popup-device-status\.js';/);
  assert.match(popup, /getElementById\('checkDeviceMcp'\)|\$\('checkDeviceMcp'\)/);
  assert.match(popup, /renderDeviceStatusLine\(/);
  const uiFixture = read('tests/ui-v2-tests.mjs');
  assert.match(uiFixture, /'popup-device-status\.js'/);
  const pkg = JSON.parse(read('package.json'));
  assert.match(pkg.scripts.check, /node --check popup-device-status\.js/);
});

const officialStartupState = (overrides = {}) => Object.freeze({
  enabled: 'enabled', task: 'not-observed', entry: 'ready', mechanism: 'startup-folder',
  helper: 'valid', profile: 'bound', user: 'current', ...overrides,
});

test('popup startup recovery line starts unobserved in both languages and covers the degraded read states', () => {
  assert.equal(renderStartupStatusLine(null, 'en'), 'Not observed');
  assert.equal(renderStartupStatusLine(undefined, 'zh_CN'), '未观测');
  assert.equal(renderStartupStatusLine({ status: 'checking' }, 'zh_CN'), '正在检查');
  assert.equal(renderStartupStatusLine({ status: 'checking' }, 'en'), 'Checking');
  assert.equal(renderStartupStatusLine({ status: 'notPermitted' }, 'zh_CN'), '未授权本机桥接');
  assert.equal(renderStartupStatusLine({ status: 'unavailable', reason: 'host-absent' }, 'zh_CN'), '未知：未找到本机桥接');
  assert.equal(renderStartupStatusLine({ status: 'nonsense' }, 'en'), 'Not observed');
});

test('popup startup recovery line renders the observed restart self-recovery state in both languages', () => {
  assert.equal(
    renderStartupStatusLine({ status: 'observed', state: officialStartupState() }, 'zh_CN'),
    '重启自恢复 已启用 · 计划任务 未观测 · 启动入口 就绪 · 恢复方式 启动文件夹 · 登录助手 有效 · 配置档案 已绑定 · 登录用户 当前');
  assert.equal(
    renderStartupStatusLine({ status: 'observed', state: officialStartupState() }, 'en'),
    'restart recovery enabled · task not observed · startup entry ready · mechanism startup folder · login helper valid · profile bound · user current');
});

test('popup startup recovery line degrades every abnormal enum instead of echoing it', () => {
  const zh = renderStartupStatusLine({ status: 'observed', state: officialStartupState({
    enabled: 'disabled', task: 'conflict', entry: 'conflict', mechanism: 'conflict',
    helper: 'missing', profile: 'revoked', user: 'mismatch',
  }) }, 'zh_CN');
  assert.equal(zh, '重启自恢复 已停用 · 计划任务 冲突 · 启动入口 冲突 · 恢复方式 冲突 · 登录助手 缺失 · 配置档案 已撤销 · 登录用户 不匹配');
  const nonsense = renderStartupStatusLine({ status: 'observed', state: officialStartupState({ mechanism: 'SYNTHETIC-PRIVATE-TEXT' }) }, 'en');
  assert.doesNotMatch(nonsense, /SYNTHETIC/);
  assert.match(nonsense, /mechanism unknown/);
  const noUnknown = renderStartupStatusLine({ status: 'observed', state: officialStartupState({ helper: 'SYNTHETIC-PRIVATE-TEXT' }) }, 'zh_CN');
  assert.doesNotMatch(noUnknown, /SYNTHETIC/);
  assert.match(noUnknown, /登录助手 未知/);
});

test('readDeviceStartupState sends exactly one read-only official-startup-status request and returns the observed state', async () => {
  const runtime = fakeRuntime({ response: request => ({
    version: 1, id: request.id, action: 'official-startup-status', ok: true, state: officialStartupState(),
  }) });
  const result = await readDeviceStartupState(runtime);
  assert.equal(result.status, 'observed');
  assert.deepEqual({ ...result.state }, officialStartupState());
  assert.equal(runtime.nativeCalls.length, 1);
  assert.equal(runtime.nativeCalls[0][0], 'com.agentcontinue.device_control');
  assert.deepEqual(runtime.nativeCalls[0][1], { version: 1, id: runtime.nativeCalls[0][1].id, action: 'official-startup-status' });
});

test('readDeviceStartupState asks no permission when nativeMessaging is absent and fails closed without throwing', async () => {
  const denied = fakeRuntime({ granted: false });
  assert.deepEqual(await readDeviceStartupState(denied), { status: 'notPermitted' });
  assert.equal(denied.nativeCalls.length, 0, 'a denied permission must not reach the bridge at all');
  assert.deepEqual(await readDeviceStartupState(fakeRuntime({ throws: true })), { status: 'unavailable', reason: 'bridge' });
  const wrongAction = fakeRuntime({ response: request => ({
    version: 1, id: request.id, action: 'official-runtime-repair', ok: true, state: officialStartupState(),
  }) });
  assert.deepEqual(await readDeviceStartupState(wrongAction), { status: 'unavailable', reason: 'bridge' });
  const notOk = fakeRuntime({ response: request => ({
    version: 1, id: request.id, action: 'official-startup-status', ok: false, state: officialStartupState(),
  }) });
  assert.deepEqual(await readDeviceStartupState(notOk), { status: 'unavailable', reason: 'bridge' });
  const drifted = fakeRuntime({ response: request => ({
    version: 1, id: request.id, action: 'official-startup-status', ok: true,
    state: { ...officialStartupState(), mechanism: 'task-scheduler-extra' },
  }) });
  assert.deepEqual(await readDeviceStartupState(drifted), { status: 'unavailable', reason: 'bridge' });
  const missingMethod = fakeRuntime(); delete missingMethod.sendNativeMessage;
  assert.deepEqual(await readDeviceStartupState(missingMethod), { status: 'unavailable' });
  assert.deepEqual(await readDeviceStartupState(undefined), { status: 'notPermitted' });
});

test('popup device card carries the startup recovery line next to the MCP line and stays read-only', () => {
  const html = read('popup.html');
  const card = html.match(/<h3>Windows 设备<\/h3>[\s\S]*?<\/section>/);
  assert.ok(card, 'Windows 设备 card section not found');
  assert.match(card[0], /id="deviceStartupState"/);
  assert.doesNotMatch(card[0], /<button[^>]*(enable|repair|revoke|install)[^>]*>/i,
    'the startup recovery line must stay read-only: no enable, repair, revoke, or install button in the device card');
  assert.equal((card[0].match(/<button/g) ?? []).length, 2,
    'the device card keeps exactly the two buttons it already had: check and setup');
});

test('popup reads the startup recovery state on open and from the button without ever prompting for permission', () => {
  const popup = read('popup.js');
  assert.match(popup, /import \{[^}]*renderStartupStatusLine[^}]*readDeviceStartupState[^}]*\} from '\.\/popup-device-status\.js';/,
    'the popup must use the shared startup renderer and loader instead of its own copy');
  assert.match(popup, /function refreshDeviceMcpState\(\)[\s\S]*?readDeviceStartupState\(globalThis\.chrome\?\.runtime\)/,
    'the unattended read on open must also read the restart self-recovery state');
  assert.match(popup, /renderStartupStatusLine\(/, 'the startup line must actually be rendered');
  const start = popup.indexOf('function refreshDeviceMcpState');
  const end = popup.indexOf("'checkDeviceMcp').addEventListener");
  assert.ok(start >= 0 && end > start);
  assert.doesNotMatch(popup.slice(start, end), /permissions\.request/,
    'the unattended startup read must never raise a permission prompt');
  const clickEnd = popup.indexOf("for (const [id, resource]", end);
  const clickBody = popup.slice(end, clickEnd);
  assert.match(clickBody, /readDeviceStartupState\(/, 'the trusted button must refresh the startup line too');
  assert.equal((clickBody.match(/permissions\.request/g) ?? []).length, 1,
    'the click handler keeps exactly one permission request: the nativeMessaging prompt');
  assert.match(popup, /function renderDeviceStartupState\(\)/, 'the startup line gets its own render function');
});

test('readDeviceTunnelState and readDeviceStartupState fall back to device_wake on pre-timeout rejection only', async () => {
  for (const [reader, action, sampleState] of [
    [readDeviceTunnelState, 'official-tunnel-status', officialState()],
    [readDeviceStartupState, 'official-startup-status', officialStartupState()],
  ]) {
    const wakeFallback = fakeRuntime({
      async sendNativeMessage(host, request) {
        if (host === 'com.agentcontinue.device_control') throw new Error('Specified native messaging host not found.');
        assert.equal(host, 'com.agentcontinue.device_wake');
        return { version: 1, id: request.id, action, ok: true, state: sampleState };
      },
    });
    const res = await reader({
      ...wakeFallback,
      async sendNativeMessage(host, request) {
        wakeFallback.nativeCalls.push([host, structuredClone(request)]);
        if (host === 'com.agentcontinue.device_control') throw new Error('Specified native messaging host not found.');
        return { version: 1, id: request.id, action, ok: true, state: sampleState };
      },
    });
    assert.equal(res.status, 'observed');
    assert.deepEqual(wakeFallback.nativeCalls.map(([h]) => h), [
      'com.agentcontinue.device_control',
      'com.agentcontinue.device_wake',
    ]);
  }

  const timedOutCalls = [];
  const timedOutRuntime = {
    permissions: { async contains() { return true; } },
    sendNativeMessage(host, request) {
      timedOutCalls.push([host, request.action]);
      return new Promise(() => {});
    },
  };
  assert.deepEqual(await readDeviceTunnelState(timedOutRuntime, 25), { status: 'unavailable', reason: 'bridge' });
  assert.deepEqual(timedOutCalls, [['com.agentcontinue.device_control', 'official-tunnel-status']]);

  const invalidCalls = [];
  const invalidRuntime = {
    permissions: { async contains() { return true; } },
    async sendNativeMessage(host, request) {
      invalidCalls.push([host, request.action]);
      return { version: 1, id: 'wrong', action: request.action, ok: true, state: officialState() };
    },
  };
  assert.deepEqual(await readDeviceStartupState(invalidRuntime), { status: 'unavailable', reason: 'bridge' });
  assert.deepEqual(invalidCalls, [['com.agentcontinue.device_control', 'official-startup-status']]);
});
