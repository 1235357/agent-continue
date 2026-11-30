import assert from 'node:assert/strict';
import test from 'node:test';
import { parsePayloadAuditResult, renderPayloadAuditResult } from '../setup-payload-audit.js';

const current = {
  ok: true,
  status: 'current',
  currentFiles: 25,
  installedFiles: 25,
  installedProviderVersion: '0.3.1',
  missing: [],
  drifted: [],
  extra: [],
  manifestDrift: [],
  manifestMatches: true,
};
const upgrade = {
  ...current,
  status: 'upgrade-required',
  installedFiles: 17,
  missing: ['runtime-diagnostics.mjs'],
  drifted: ['host.mjs'],
  extra: ['device-native-binding.json'],
  manifestDrift: ['host.mjs'],
  manifestMatches: false,
};

test('payload audit parser accepts current and upgrade-required results', () => {
  assert.deepEqual(parsePayloadAuditResult(JSON.stringify(current)), current);
  assert.deepEqual(parsePayloadAuditResult(JSON.stringify(upgrade)), upgrade);
});

test('payload audit parser keeps absent and invalid results bounded', () => {
  assert.deepEqual(parsePayloadAuditResult('{"ok":false,"status":"absent","error":"installation_absent"}'),
    {kind:'invalid',status:'absent',error:'installation_absent'});
  assert.deepEqual(parsePayloadAuditResult('{"ok":false,"status":"invalid","error":"installed_manifest_invalid"}'),
    {kind:'invalid',status:'invalid',error:'installed_manifest_invalid'});
});

test('payload audit parser accepts bounded space and Unicode filenames', () => {
  const value = {...upgrade, extra:['notes archive.txt','研究 数据.bin']};
  assert.deepEqual(parsePayloadAuditResult(JSON.stringify(value)), value);
});

test('payload audit parser rejects inconsistent or unsafe pasted data', () => {
  for (const value of [
    {...current, status:'upgrade-required'},
    {...upgrade, status:'current'},
    {...current, extra:['../secret']},
    {...current, extra:['bad/name']},
    {...current, extra:['bad\\name']},
    {...current, extra:['bad\u0000name']},
    {...current, extra:['C:drive']},
    {...current, missing:new Array(257).fill('a.mjs')},
    {...current, unexpected:true},
    {...current, currentFiles:'25'},
  ]) assert.throws(() => parsePayloadAuditResult(JSON.stringify(value)), /invalid_payload_audit/);
  assert.throws(() => parsePayloadAuditResult('x'.repeat(65537)), /invalid_payload_audit/);
});

test('payload audit renderer reports counts and bounded filenames without claiming repair', () => {
  const text = renderPayloadAuditResult(parsePayloadAuditResult(JSON.stringify(upgrade)), 'en');
  assert.match(text, /Upgrade required/i);
  assert.match(text, /17\/25/);
  assert.match(text, /runtime-diagnostics\.mjs/);
  assert.match(text, /host\.mjs/);
  assert.match(text, /device-native-binding\.json/);
  assert.match(text, /not changed|no repair|without/i);
  assert.ok(text.length <= 4096);
});

test('upgrade-required renderer offers the confirmed replace-install remedy in both languages', () => {
  const en = renderPayloadAuditResult(parsePayloadAuditResult(JSON.stringify(upgrade)), 'en');
  assert.match(en, /Copy the replacement command below/i);
  assert.match(en, /install\.cmd guided-browser-replace/);
  assert.doesNotMatch(en, /install\.ps1|powershell\.exe|-ReplaceExisting/, 'the remedy is the pinned CMD route only');
  const zh = renderPayloadAuditResult(parsePayloadAuditResult(JSON.stringify(upgrade)), 'zh_CN');
  assert.match(zh, /复制下方替换安装命令/);
  assert.match(zh, /install\.cmd guided-browser-replace/);
  assert.doesNotMatch(zh, /已修复|已升级|已安装/, 'the remedy is an instruction, never a claimed action');
  for (const text of [en, zh]) assert.ok(text.length <= 4096);
  const currentText = renderPayloadAuditResult(parsePayloadAuditResult(JSON.stringify(current)), 'en');
  assert.doesNotMatch(currentText, /guided-browser-replace/, 'a current payload offers no replace remedy');
});
