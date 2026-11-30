import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { renderDeviceStatusLine, readDeviceTunnelState } from '../popup-device-status.js';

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
