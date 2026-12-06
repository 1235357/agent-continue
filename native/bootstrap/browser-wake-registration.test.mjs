import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { publishBrowserWake } from './browser-wake-registration.mjs';
import * as browserWake from './browser-wake-registration.mjs';

const extensionId = 'a'.repeat(32);
const hostName = 'com.agentcontinue.device_wake';

function fixture(t, { unicode = false } = {}) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),
    'ac-browser-registration-' + (unicode ? '\u7528\u6237-' : '')));
  t.after(() => {
    assert.equal(fs.realpathSync(root), root);
    fs.rmSync(root, { recursive: true });
  });
  const app = path.join(root, 'app');
  fs.mkdirSync(app);
  const binding = { extensionId, assertCurrent() {} };
  const values = new Map(), calls = [];
  const selector = plan => plan.view + ':' + plan.keyPath.slice(0, 4);
  const registry = {
    inspect(plan) {
      assert.equal(plan.keyPath, plan.keyPath.slice(0, 4) + '\\Software\\Google\\Chrome\\NativeMessagingHosts\\' + hostName);
      return values.has(selector(plan)) ? { present: true, value: values.get(selector(plan)) } : { present: false };
    },
    createOnly(plan) {
      calls.push(plan);
      assert.equal(plan.view, '32');
      assert.equal(plan.keyPath.slice(0, 4), 'HKCU');
      if (values.has(selector(plan))) return false;
      values.set(selector(plan), plan.regSzValue);
      return true;
    },
  };
  return { root, app, binding, registry, values, calls };
}

function expectedLauncher(token) {
  return Buffer.from(['@echo off', 'setlocal DisableDelayedExpansion',
    'set "NODE_OPTIONS="', 'set "NODE_PATH="', 'set "NODE_CHANNEL_FD="',
    'set "NODE_CHANNEL_SERIALIZATION_MODE="', 'set "NODE_V8_COVERAGE="',
    'set "NODE_EXTRA_CA_CERTS="', 'set "OPENSSL_CONF="', 'set "SSLKEYLOGFILE="',
    'set "CONTROL_PLANE_API_KEY="', 'set "CONTROL_PLANE_TUNNEL_ID="',
    'set "AGENT_CONTINUE_TUNNEL_CLIENT="',
    '"' + token + '" "%~dp0..\\device-native-host.mjs" --browser-wake "%~1"', ''].join('\r\n'), 'ascii');
}

function fixtureNode(f) {
  const directory = path.join(f.root, 'portable node');
  fs.mkdirSync(directory);
  const node = path.join(directory, 'node.exe');
  fs.writeFileSync(node, 'disposable interpreter identity fixture, never executed');
  return node;
}

function withoutFilesystemMutations(body) {
  const saved = new Map();
  for (const name of ['writeFileSync', 'appendFileSync', 'mkdirSync', 'unlinkSync', 'rmSync',
    'renameSync', 'linkSync', 'symlinkSync', 'openSync']) {
    saved.set(name, fs[name]);
    fs[name] = () => { throw Error('unexpected mutation: ' + name); };
  }
  try { return body(); }
  finally { for (const [name, original] of saved) fs[name] = original; }
}

test('fresh browser wake preflight rejects occupied and unverifiable registry views without writes',
  { skip: process.platform !== 'win32' }, t => {
    const f = fixture(t), node = fixtureNode(f);
    const installDir = path.join(f.root, 'fresh');
    const input = { installDir, extensionId, node };
    const views = [];
    withoutFilesystemMutations(() => {
      for (const slot of ['32:HKCU', '32:HKLM', '64:HKCU', '64:HKLM']) {
        // A path match is not ownership when the destination does not exist.
        f.values.set(slot, path.join(installDir, 'app', 'browser-wake', 'host.json'));
        assert.throws(() => browserWake.preflightBrowserWake({ ...input, registry: f.registry }),
          /^Error: browser_wake_registry_conflict$/, slot);
        f.values.clear();
      }
      f.values.set('64:HKCU', null);
      assert.throws(() => browserWake.preflightBrowserWake({ ...input, registry: f.registry }),
        /^Error: browser_wake_registry_conflict$/);
      f.values.clear();
      for (const inspect of [() => null, () => { throw new Error('private registry error'); }]) {
        assert.throws(() => browserWake.preflightBrowserWake({ ...input, registry: { inspect } }),
          /^Error: browser_wake_registry_unconfirmed$/);
      }
      const registry = { inspect(view) { views.push(`${view.view}:${view.hive}`); return f.registry.inspect(view); } };
      assert.deepEqual(browserWake.preflightBrowserWake({ ...input, registry }), { ok: true });
    });
    assert.deepEqual(views, ['32:HKCU', '32:HKLM', '64:HKCU', '64:HKLM']);
    assert.equal(f.calls.length, 0);
    assert.equal(fs.existsSync(installDir), false);
  });

test('Unicode app paths retain exact legacy ASCII absolute Node launcher bytes, including cross-drive Node',
  { skip: process.platform !== 'win32' }, t => {
    for (const unicode of [false, true]) {
      for (const drive of ['C', 'D']) {
        const f = fixture(t, { unicode }), node = drive + ':\\Portable Node\\node.exe';
        assert.deepEqual(browserWake.preflightBrowserWake({ installDir: f.root, extensionId, node, registry: f.registry }), { ok: true });
        publishBrowserWake({ app: f.app, binding: f.binding, node, registry: f.registry });
        const manifest = JSON.parse(fs.readFileSync(f.calls[0].regSzValue, 'utf8'));
        assert.equal(manifest.path, path.join(f.app, 'browser-wake', 'wake.cmd'));
        assert.deepEqual(fs.readFileSync(manifest.path), expectedLauncher(node));
        assert.deepEqual(manifest.allowed_origins, ['chrome-extension://' + extensionId + '/']);
        assert.equal(browserWake.inspectPublishedBrowserWake({ app: f.app, binding: f.binding,
          node, registry: f.registry }).bundle, 'verified');
        assert.equal(publishBrowserWake({ app: f.app, binding: f.binding, node, registry: f.registry }).status,
          'already-present');
        assert.equal(f.calls.length, 1);
      }
    }
  });

test('same-profile Unicode Node uses only an exact ASCII suffix relative to the launcher directory',
  { skip: process.platform !== 'win32' }, t => {
    const f = fixture(t, { unicode: true }), node = fixtureNode(f);
    assert.deepEqual(browserWake.preflightBrowserWake({ installDir: f.root, extensionId, node, registry: f.registry }), { ok: true });
    publishBrowserWake({ app: f.app, binding: f.binding, node, registry: f.registry });
    const launcher = path.join(f.app, 'browser-wake', 'wake.cmd');
    const bytes = fs.readFileSync(launcher);
    assert.deepEqual(bytes, expectedLauncher('%~dp0..\\..\\portable node\\node.exe'));
    assert.equal(bytes.some(byte => byte > 127), false);
    assert.equal(JSON.parse(fs.readFileSync(f.calls[0].regSzValue, 'utf8')).path, launcher);
    assert.equal(browserWake.inspectPublishedBrowserWake({ app: f.app, binding: f.binding,
      node, registry: f.registry }).registered, true);
  });

test('unsafe Unicode or noncanonical wake paths fail mutation-free before registry access',
  { skip: process.platform !== 'win32' }, t => {
    const f = fixture(t, { unicode: true }), node = fixtureNode(f);
    const otherDrive = path.parse(f.root).root[0].toUpperCase() === 'C' ? 'D' : 'C';
    const badComponents = ['bad%PATH%', 'bad!value!', 'bad^name', 'bad&name', 'bad|name',
      'bad<name', 'bad>name', 'bad(name)', 'bad"name', 'bad:name', 'bad*name', 'bad?name',
      'bad\u0000name', 'bad\nname', 'bad\u007fname', 'bad\ud800name', 'trailing.', 'trailing ', 'NUL'];
    const badInstalls = badComponents.map(part => f.root + '\\' + part).concat([
      f.root + '\\..\\alias', f.root + '\\.\\alias', f.root + '\\\\alias',
      f.root.replaceAll('\\', '/'), '\\\\server\\\u7528\u6237', '\\\\?\\' + f.root,
    ]);
    const badNodes = badComponents.map(part => f.root + '\\' + part + '\\node.exe').concat([
      path.join(f.root, '\u8282\u70b9', 'node.exe'),
      otherDrive + ':\\\u7528\u6237\\node.exe', f.root + '\\portable node\\..\\node.exe',
      f.root + '\\portable node\\.\\node.exe', f.root + '\\\\portable node\\node.exe',
      node.replaceAll('\\', '/'), path.join(f.root.toUpperCase(), 'portable node', 'node.exe'),
      'node.exe', '\\portable node\\node.exe', 'C:node.exe',
    ]);
    let registryReads = 0;
    const registry = { inspect() { registryReads++; throw Error('unexpected registry access'); },
      createOnly() { throw Error('unexpected registry write'); } };
    withoutFilesystemMutations(() => {
      for (const installDir of badInstalls) {
        assert.throws(() => browserWake.preflightBrowserWake({ installDir, extensionId, node }),
          /^Error: browser_wake_invalid_install$/, JSON.stringify(installDir));
        assert.throws(() => publishBrowserWake({ app: installDir, binding: f.binding, node, registry }),
          /^Error: browser_wake_invalid_install$/, JSON.stringify(installDir));
      }
      for (const badNode of badNodes) {
        assert.throws(() => browserWake.preflightBrowserWake({ installDir: f.root, extensionId, node: badNode }),
          /^Error: browser_wake_invalid_install$/, JSON.stringify(badNode));
        assert.throws(() => publishBrowserWake({ app: f.app, binding: f.binding, node: badNode, registry }),
          /^Error: browser_wake_invalid_install$/, JSON.stringify(badNode));
      }
    });
    assert.equal(registryReads, 0);
    assert.equal(f.calls.length, 0);
    assert.deepEqual(fs.readdirSync(f.app), []);
  });

test('Unicode relative Node preflight rejects reparse aliases without staging or registry access',
  { skip: process.platform !== 'win32' }, t => {
    const f = fixture(t, { unicode: true }), node = fixtureNode(f);
    const alias = path.join(f.root, 'node-alias');
    fs.symlinkSync(path.dirname(node), alias, 'junction');
    const aliasedNode = path.join(alias, 'node.exe');
    withoutFilesystemMutations(() => {
      assert.throws(() => browserWake.preflightBrowserWake({ installDir: f.root, extensionId, node: aliasedNode }),
        /^Error: browser_wake_invalid_install$/);
      assert.throws(() => publishBrowserWake({ app: f.app, binding: f.binding, node: aliasedNode, registry: {} }),
        /^Error: browser_wake_invalid_install$/);
    });
    assert.deepEqual(fs.readdirSync(f.app), []);
    assert.equal(f.calls.length, 0);
  });

test('Unicode publication preserves all four hive/view conflict checks before staging',
  { skip: process.platform !== 'win32' }, t => {
    for (const slot of ['32:HKCU', '32:HKLM', '64:HKCU', '64:HKLM']) {
      const f = fixture(t, { unicode: true }), node = fixtureNode(f);
      f.values.set(slot, 'foreign-pointer');
      assert.throws(() => publishBrowserWake({ app: f.app, binding: f.binding, node, registry: f.registry }),
        /^Error: browser_wake_registry_conflict$/);
      assert.deepEqual(fs.readdirSync(f.app), []);
      assert.equal(f.calls.length, 0);
      assert.equal(f.values.get(slot), 'foreign-pointer');
    }
  });

test('Unicode bundles retain create-only, hard-link, reparse and binding ownership checks',
  { skip: process.platform !== 'win32' }, t => {
    for (const kind of ['changed', 'hard-link', 'reparse', 'binding']) {
      const f = fixture(t, { unicode: true }), node = fixtureNode(f);
      const directory = path.join(f.app, 'browser-wake'), launcher = path.join(directory, 'wake.cmd');
      if (kind === 'reparse') {
        const target = path.join(f.root, 'other-bundle');
        fs.mkdirSync(target);
        fs.symlinkSync(target, directory, 'junction');
        assert.throws(() => publishBrowserWake({ app: f.app, binding: f.binding, node: process.execPath,
          registry: f.registry }), /^Error: browser_wake_bundle_conflict$/);
        assert.deepEqual(fs.readdirSync(target), []);
        assert.equal(f.calls.length, 0);
        continue;
      }
      publishBrowserWake({ app: f.app, binding: f.binding, node, registry: f.registry });
      if (kind === 'changed') fs.appendFileSync(launcher, 'echo foreign\r\n');
      if (kind === 'hard-link') fs.linkSync(launcher, path.join(f.root, 'linked.cmd'));
      if (kind === 'binding') f.binding.assertCurrent = () => { throw Error('changed binding'); };
      const bytes = fs.readFileSync(launcher);
      assert.throws(() => publishBrowserWake({ app: f.app, binding: f.binding, node, registry: f.registry }),
        kind === 'binding' ? /changed binding/ : /^Error: browser_wake_bundle_conflict$/);
      assert.deepEqual(fs.readFileSync(launcher), bytes);
      assert.equal(f.calls.length, 1);
    }
  });

test('browser wake registration stages a fixed wrapper and one origin, and is idempotent', { skip: process.platform !== 'win32' }, t => {
  const f = fixture(t);
  const outcome = publishBrowserWake({ app: f.app, binding: f.binding, node: process.execPath, registry: f.registry });
  assert.equal(outcome.status, 'written');
  assert.equal(outcome.launchVerified, false);
  assert.equal(outcome.activated, false);
  const registration = f.calls[0];
  const manifest = JSON.parse(fs.readFileSync(registration.regSzValue, 'utf8'));
  assert.equal(manifest.name, hostName);
  assert.deepEqual(manifest.allowed_origins, ['chrome-extension://' + extensionId + '/']);
  const launcher = fs.readFileSync(manifest.path, 'ascii');
  assert.match(launcher, /--browser-wake "%~1"/);
  assert.doesNotMatch(launcher, /%\*|start |powershell/i);
  assert.match(launcher, /set "NODE_OPTIONS="/);
  assert.equal(publishBrowserWake({ app: f.app, binding: f.binding, node: process.execPath, registry: f.registry }).status, 'already-present');
  assert.equal(f.calls.length, 1);
});

test('conflicting registry views, even empty keys, fail without publishing', { skip: process.platform !== 'win32' }, t => {
  for (const [slot, value] of [['32:HKLM', 'foreign'], ['64:HKCU', 'foreign'], ['32:HKCU', null]]) {
    const f = fixture(t);
    f.values.set(slot, value);
    assert.throws(() => publishBrowserWake({ app: f.app, binding: f.binding, node: process.execPath, registry: f.registry }),
      /browser_wake_registry_conflict/);
    assert.equal(f.calls.length, 0);
    assert.deepEqual(fs.readdirSync(f.app), []);
  }
});

test('foreign values or ambiguous registry writes are never removed or overwritten', { skip: process.platform !== 'win32' }, t => {
  for (const duringWrite of ['other-value', 'unknown-result']) {
    const f = fixture(t);
    f.registry.createOnly = plan => {
      f.calls.push(plan);
      if (duringWrite === 'other-value') { f.values.set('32:HKCU', 'foreign'); return false; }
      f.values.set('32:HKCU', plan.regSzValue);
      throw new Error('cannot determine write result');
    };
    assert.throws(() => publishBrowserWake({ app: f.app, binding: f.binding, node: process.execPath, registry: f.registry }),
      /browser_wake_registry_(?:conflict|unconfirmed)/);
    assert.equal(f.values.get('32:HKCU'), duringWrite === 'other-value' ? 'foreign' : f.calls[0].regSzValue);
    assert.ok(fs.existsSync(f.calls[0].regSzValue), 'never remove a file a possibly published pointer refers to');
  }
});

test('a preexisting registration must match the complete owned bundle, not just a path', { skip: process.platform !== 'win32' }, t => {
  const f = fixture(t);
  publishBrowserWake({ app: f.app, binding: f.binding, node: process.execPath, registry: f.registry });
  const installed = JSON.parse(fs.readFileSync(f.calls[0].regSzValue, 'utf8'));
  fs.appendFileSync(installed.path, 'changed');
  assert.throws(() => publishBrowserWake({ app: f.app, binding: f.binding, node: process.execPath, registry: f.registry }),
    /browser_wake_bundle_conflict/);
  assert.equal(f.calls.length, 1);
});

test('unsupported CMD paths are rejected before staging or registry access', { skip: process.platform !== 'win32' }, t => {
  const f = fixture(t);
  assert.throws(() => publishBrowserWake({ app: f.app, binding: f.binding,
    node: 'C:\\test%environment%\\node.exe', registry: {} }), /browser_wake_invalid_install/);
  assert.deepEqual(fs.readdirSync(f.app), []);
});

test('browser install inspection observes an absent registration without staging or publishing',
  { skip: process.platform !== 'win32' }, t => {
    const f = fixture(t);
    const result = browserWake.inspectPublishedBrowserWake({ app: f.app, binding: f.binding,
      node: process.execPath, registry: f.registry });
    assert.deepEqual(result, { registration: 'absent', registryComplete: true, bundle: 'absent', registered: false,
      runtime: 'not-observed', mutationPerformed: false });
    assert.deepEqual(fs.readdirSync(f.app), []);
    assert.equal(f.calls.length, 0);
    assert.equal(f.values.size, 0);
  });

test('browser install inspection verifies existing bytes but never republishes or connects',
  { skip: process.platform !== 'win32' }, t => {
    const f = fixture(t);
    publishBrowserWake({ app: f.app, binding: f.binding, node: process.execPath, registry: f.registry });
    const names = fs.readdirSync(path.join(f.app, 'browser-wake'));
    const bytes = names.map(name => fs.readFileSync(path.join(f.app, 'browser-wake', name)));
    const result = browserWake.inspectPublishedBrowserWake({ app: f.app, binding: f.binding,
      node: process.execPath, registry: f.registry });
    assert.equal(result.registration, 'matched');
    assert.equal(result.bundle, 'verified');
    assert.equal(result.registered, true);
    assert.equal(result.runtime, 'not-observed');
    assert.equal(result.mutationPerformed, false);
    assert.equal(f.calls.length, 1);
    names.forEach((name, index) => assert.deepEqual(fs.readFileSync(path.join(f.app, 'browser-wake', name)), bytes[index]));
  });

test('browser install inspection keeps conflicts and unknown registry reads distinct from absence',
  { skip: process.platform !== 'win32' }, t => {
    for (const kind of ['foreign', 'unreadable', 'untyped']) {
      const f = fixture(t);
      publishBrowserWake({ app: f.app, binding: f.binding, node: process.execPath, registry: f.registry });
      if (kind === 'foreign') f.values.set('64:HKLM', 'not-our-pointer');
      if (kind === 'unreadable') f.registry.inspect = () => { throw Error('private original exception'); };
      if (kind === 'untyped') f.registry.inspect = () => ({ present: 'false' });
      const result = browserWake.inspectPublishedBrowserWake({ app: f.app, binding: f.binding,
        node: process.execPath, registry: f.registry });
      assert.equal(result.registration, kind === 'foreign' ? 'conflict' : 'unconfirmed');
      assert.equal(result.registered, null);
      assert.equal(result.bundle, 'verified');
      assert.equal(f.calls.length, 1);
      assert.doesNotMatch(JSON.stringify(result), /private original|not-our-pointer/);
    }
  });

test('registration issue identifies stable missing HKCU manifests without repair or owner claims',
  { skip: process.platform !== 'win32' }, t => {
    for (const leafOnly of [false, true]) {
      const f = fixture(t), parent = path.join(f.root, 'old-install', 'app', 'browser-wake');
      if (leafOnly) fs.mkdirSync(parent, { recursive: true });
      const missing = path.join(parent, 'host.json');
      f.values.set('32:HKCU', missing);
      f.values.set('64:HKCU', missing);
      const result = withoutFilesystemMutations(() => browserWake.inspectPublishedBrowserWake({
        app: f.app, binding: f.binding, node: process.execPath, registry: f.registry }));
      assert.equal(result.registrationIssue, 'registered-manifest-missing');
      assert.equal(result.registration, 'conflict');
      assert.equal(result.registryComplete, true);
      assert.equal(result.registered, null);
      assert.equal(result.runtime, 'not-observed');
      assert.equal(result.mutationPerformed, false);
      assert.equal(f.calls.length, 0);
      assert.equal(fs.existsSync(missing), false);
      assert.doesNotMatch(JSON.stringify(result), /old-install|owner.*idle|repairAllowed/);
      assert.throws(() => publishBrowserWake({ app: f.app, binding: f.binding,
        node: process.execPath, registry: f.registry }), /browser_wake_registry_conflict/);
    }
  });

test('registration issue distinguishes denied and indeterminate reads from missing manifests',
  { skip: process.platform !== 'win32' }, t => {
    for (const code of ['EACCES', 'EPERM', 'EIO']) {
      const f = fixture(t), parent = path.join(f.root, 'old-install');
      fs.mkdirSync(parent);
      const target = path.join(parent, 'host.json');
      f.values.set('32:HKCU', target);
      const original = fs.lstatSync;
      fs.lstatSync = function(file, ...args) {
        if (file === target) throw Object.assign(Error('private read detail'), { code });
        return original.call(this, file, ...args);
      };
      let result;
      try {
        result = withoutFilesystemMutations(() => browserWake.inspectPublishedBrowserWake({
          app: f.app, binding: f.binding, node: process.execPath, registry: f.registry }));
      } finally { fs.lstatSync = original; }
      assert.equal(result.registrationIssue, code === 'EIO'
        ? 'registered-manifest-unconfirmed' : 'registered-manifest-inaccessible');
      assert.equal(result.registration, 'conflict');
      assert.equal(result.registered, null);
      assert.equal(f.calls.length, 0);
      assert.doesNotMatch(JSON.stringify(result), /private read detail|old-install/);
    }
  });

test('registration issue refuses reparse, non-file and noncanonical paths even with missing children',
  { skip: process.platform !== 'win32' }, t => {
    for (const kind of ['junction', 'directory', 'non-directory', 'relative', 'alias', 'unc', 'null']) {
      const f = fixture(t), directory = path.join(f.root, 'foreign');
      fs.mkdirSync(directory);
      let target = path.join(directory, 'host.json');
      if (kind === 'junction') {
        const alias = path.join(f.root, 'foreign-alias');
        fs.symlinkSync(directory, alias, 'junction');
        target = path.join(alias, 'host.json');
      }
      if (kind === 'directory') fs.mkdirSync(target);
      if (kind === 'non-directory') { fs.writeFileSync(target, 'inert'); target = path.join(target, 'child.json'); }
      if (kind === 'relative') target = 'host.json';
      if (kind === 'alias') target = directory + '\\..\\foreign\\host.json';
      if (kind === 'unc') target = '\\\\server\\private\\host.json';
      if (kind === 'null') target = null;
      f.values.set('32:HKCU', target);
      const result = withoutFilesystemMutations(() => browserWake.inspectPublishedBrowserWake({
        app: f.app, binding: f.binding, node: process.execPath, registry: f.registry }));
      assert.equal(result.registrationIssue, 'registered-manifest-unsafe', kind);
      assert.equal(result.registration, 'conflict');
      assert.equal(result.registered, null);
      assert.equal(f.calls.length, 0);
    }
  });

test('registration issue preserves intact foreign conflict and rejects cross-view disagreement',
  { skip: process.platform !== 'win32' }, t => {
    for (const kind of ['intact', 'different-hkcu', 'hklm']) {
      const f = fixture(t), target = path.join(f.root, 'foreign.json');
      if (kind === 'intact') fs.writeFileSync(target, 'not read or executed by inspection');
      f.values.set('32:HKCU', target);
      if (kind === 'different-hkcu') f.values.set('64:HKCU', path.join(f.root, 'other-missing.json'));
      if (kind === 'hklm') f.values.set('64:HKLM', target);
      const result = withoutFilesystemMutations(() => browserWake.inspectPublishedBrowserWake({
        app: f.app, binding: f.binding, node: process.execPath, registry: f.registry }));
      assert.equal(result.registrationIssue, kind === 'intact' ? undefined : 'registry-view-conflict');
      assert.equal(result.registration, 'conflict');
      assert.equal(result.registryComplete, true);
      assert.equal(f.calls.length, 0);
      assert.equal(f.values.get('32:HKCU'), target);
    }
  });

test('registration issue notices changing literal pointers even when both classify as conflict',
  { skip: process.platform !== 'win32' }, t => {
    const f = fixture(t), inspect = f.registry.inspect;
    let reads = 0;
    f.values.set('32:HKCU', path.join(f.root, 'first-missing.json'));
    f.registry.inspect = plan => {
      if (++reads === 5) f.values.set('32:HKCU', path.join(f.root, 'second-missing.json'));
      return inspect(plan);
    };
    const result = withoutFilesystemMutations(() => browserWake.inspectPublishedBrowserWake({
      app: f.app, binding: f.binding, node: process.execPath, registry: f.registry }));
    assert.equal(result.registrationIssue, 'registration-changing');
    assert.equal(result.registration, 'conflict');
    assert.equal(result.registryComplete, false);
    assert.equal(reads, 8);
    assert.equal(f.calls.length, 0);
  });

test('registration issue never reports a stable absence when the target appears during inspection',
  { skip: process.platform !== 'win32' }, t => {
    const f = fixture(t), target = path.join(f.root, 'foreign.json');
    fs.writeFileSync(target, 'inert manifest fixture');
    f.values.set('32:HKCU', target);
    const original = fs.lstatSync;
    let reads = 0;
    fs.lstatSync = function(file, ...args) {
      if (file === target && ++reads === 1) throw Object.assign(Error('missing once'), { code: 'ENOENT' });
      return original.call(this, file, ...args);
    };
    let result;
    try {
      result = withoutFilesystemMutations(() => browserWake.inspectPublishedBrowserWake({
        app: f.app, binding: f.binding, node: process.execPath, registry: f.registry }));
    } finally { fs.lstatSync = original; }
    assert.equal(result.registrationIssue, 'registered-manifest-changing');
    assert.equal(result.registration, 'conflict');
    assert.equal(result.registered, null);
    assert.equal(f.calls.length, 0);
  });

test('registration issue gives uncertain registry reads precedence over a missing target',
  { skip: process.platform !== 'win32' }, t => {
    const f = fixture(t), inspect = f.registry.inspect;
    f.values.set('32:HKCU', path.join(f.root, 'missing.json'));
    f.registry.inspect = plan => {
      if (plan.hive === 'HKLM' && plan.view === '64') throw Error('unreadable registry');
      return inspect(plan);
    };
    const result = withoutFilesystemMutations(() => browserWake.inspectPublishedBrowserWake({
      app: f.app, binding: f.binding, node: process.execPath, registry: f.registry }));
    assert.equal(result.registrationIssue, 'registration-unconfirmed');
    assert.equal(result.registryComplete, false);
    assert.equal(result.registered, null);
    assert.equal(f.calls.length, 0);
  });

test('registration issue fences missing-target ancestor identity changes',
  { skip: process.platform !== 'win32' }, t => {
    const f = fixture(t), parent = path.join(f.root, 'foreign');
    fs.mkdirSync(parent);
    f.values.set('32:HKCU', path.join(parent, 'missing.json'));
    const original = fs.lstatSync;
    let reads = 0;
    fs.lstatSync = function(file, ...args) {
      const info = original.call(this, file, ...args);
      if (file === parent && ++reads > 2) {
        return Object.assign(Object.create(Object.getPrototypeOf(info)), info, { ino: info.ino + 1n });
      }
      return info;
    };
    let result;
    try {
      result = withoutFilesystemMutations(() => browserWake.inspectPublishedBrowserWake({
        app: f.app, binding: f.binding, node: process.execPath, registry: f.registry }));
    } finally { fs.lstatSync = original; }
    assert.equal(result.registrationIssue, 'registered-manifest-changing');
    assert.equal(result.registered, null);
    assert.equal(f.calls.length, 0);
  });

test('registration issue prevents a matched bundle becoming registered after a late permission change',
  { skip: process.platform !== 'win32' }, t => {
    const f = fixture(t);
    publishBrowserWake({ app: f.app, binding: f.binding, node: process.execPath, registry: f.registry });
    const manifest = path.join(f.app, 'browser-wake', 'host.json'), original = fs.lstatSync;
    let reads = 0;
    fs.lstatSync = function(file, ...args) {
      if (file === manifest && ++reads >= 7) throw Object.assign(Error('late denial'), { code: 'EACCES' });
      return original.call(this, file, ...args);
    };
    let result;
    try {
      result = browserWake.inspectPublishedBrowserWake({
        app: f.app, binding: f.binding, node: process.execPath, registry: f.registry });
    } finally { fs.lstatSync = original; }
    assert.equal(result.registrationIssue, 'registered-manifest-changing', JSON.stringify({ reads, result }));
    assert.equal(result.registration, 'matched');
    assert.equal(result.bundle, 'verified');
    assert.equal(result.registered, null);
    assert.equal(f.calls.length, 1);
  });

test('browser install inspection revalidates manifest evidence after the second registry snapshot',
  { skip: process.platform !== 'win32' }, t => {
    for (const change of ['deleted', 'replaced', 'denied']) {
      const f = fixture(t);
      publishBrowserWake({ app: f.app, binding: f.binding, node: process.execPath, registry: f.registry });
      const manifest = path.join(f.app, 'browser-wake', 'host.json');
      const inspect = f.registry.inspect, lstat = fs.lstatSync;
      let reads = 0, deny = false;
      f.registry.inspect = plan => {
        if (++reads === 5) {
          if (change === 'deleted') fs.unlinkSync(manifest);
          if (change === 'replaced') {
            fs.unlinkSync(manifest);
            fs.writeFileSync(manifest, 'changed fixture manifest');
          }
          if (change === 'denied') deny = true;
        }
        return inspect(plan);
      };
      fs.lstatSync = function(file, ...args) {
        if (deny && file === manifest) throw Object.assign(Error('late registry-window denial'), { code: 'EACCES' });
        return lstat.call(this, file, ...args);
      };
      let result;
      try {
        result = browserWake.inspectPublishedBrowserWake({ app: f.app, binding: f.binding,
          node: process.execPath, registry: f.registry });
      } finally { fs.lstatSync = lstat; }
      assert.equal(reads, 8);
      assert.equal(result.bundle, 'conflict', change);
      assert.equal(result.registered, null, change);
      assert.equal(result.registrationIssue, 'registered-manifest-changing', change);
      assert.equal(result.registration, 'matched');
      assert.equal(result.runtime, 'not-observed');
      assert.equal(result.mutationPerformed, false);
      assert.equal(f.calls.length, 1, 'inspection must not publish another registration');
    }
  });

test('registration issue detects a foreign missing manifest appearing during the second registry snapshot',
  { skip: process.platform !== 'win32' }, t => {
    const f = fixture(t), target = path.join(f.root, 'foreign.json'), inspect = f.registry.inspect;
    f.values.set('32:HKCU', target);
    let reads = 0;
    f.registry.inspect = plan => {
      if (++reads === 5) fs.writeFileSync(target, 'inert fixture manifest');
      return inspect(plan);
    };
    const result = browserWake.inspectPublishedBrowserWake({ app: f.app, binding: f.binding,
      node: process.execPath, registry: f.registry });
    assert.equal(reads, 8);
    assert.equal(result.registrationIssue, 'registered-manifest-changing');
    assert.equal(result.registered, null);
    assert.equal(result.registration, 'conflict');
    assert.equal(result.mutationPerformed, false);
    assert.equal(f.calls.length, 0);
  });

test('browser install inspection never accepts an owned pointer without exact bundle bytes',
  { skip: process.platform !== 'win32' }, t => {
    for (const kind of ['changed', 'missing']) {
      const f = fixture(t);
      publishBrowserWake({ app: f.app, binding: f.binding, node: process.execPath, registry: f.registry });
      const launcher = path.join(f.app, 'browser-wake', 'wake.cmd');
      if (kind === 'changed') fs.appendFileSync(launcher, 'changed');
      else fs.unlinkSync(launcher);
      const result = browserWake.inspectPublishedBrowserWake({ app: f.app, binding: f.binding,
        node: process.execPath, registry: f.registry });
      assert.equal(result.registration, 'matched');
      assert.equal(result.bundle, 'conflict');
      assert.equal(result.registered, null);
      assert.equal(f.calls.length, 1);
      assert.equal(fs.existsSync(launcher), kind === 'changed');
    }
  });

test('browser install inspection rejects changing bindings instead of returning a stale success',
  { skip: process.platform !== 'win32' }, t => {
    const f = fixture(t);
    publishBrowserWake({ app: f.app, binding: f.binding, node: process.execPath, registry: f.registry });
    let checks = 0;
    f.binding.assertCurrent = () => { if (++checks > 1) throw Error('binding-changed'); };
    assert.throws(() => browserWake.inspectPublishedBrowserWake({ app: f.app, binding: f.binding,
      node: process.execPath, registry: f.registry }), /browser_wake_invalid_install/);
    assert.equal(f.calls.length, 1);
  });

test('browser install inspection rechecks binding after the last bundle file read',
  { skip: process.platform !== 'win32' }, t => {
    const f = fixture(t);
    publishBrowserWake({ app: f.app, binding: f.binding, node: process.execPath, registry: f.registry });
    const manifest = path.join(f.app, 'browser-wake', 'host.json');
    let changed = false, reads = 0;
    f.binding.assertCurrent = () => { if (changed) throw Error('binding-changed'); };
    const originalRead = fs.readFileSync;
    fs.readFileSync = function(file, ...args) {
      const result = originalRead.call(this, file, ...args);
      if (file === manifest && ++reads === 2) changed = true;
      return result;
    };
    try {
      assert.throws(() => browserWake.inspectPublishedBrowserWake({ app: f.app, binding: f.binding,
        node: process.execPath, registry: f.registry }), /browser_wake_invalid_install/);
    } finally { fs.readFileSync = originalRead; }
  });

test('browser install inspection checks every hive/view even after an unknown slot',
  { skip: process.platform !== 'win32' }, t => {
    const f = fixture(t), inspected = [];
    f.registry.inspect = plan => {
      const slot = plan.view + ':' + plan.hive;
      inspected.push(slot);
      if (slot === '32:HKCU') throw Error('private query detail');
      return slot === '64:HKLM' ? { present: true, value: 'foreign' } : { present: false };
    };
    const result = browserWake.inspectPublishedBrowserWake({ app: f.app, binding: f.binding,
      node: process.execPath, registry: f.registry });
    assert.deepEqual(inspected, ['32:HKCU', '32:HKLM', '64:HKCU', '64:HKLM',
      '32:HKCU', '32:HKLM', '64:HKCU', '64:HKLM']);
    assert.equal(result.registration, 'conflict');
    assert.equal(result.registryComplete, false);
    assert.equal(result.registered, null);
    assert.equal(f.calls.length, 0);
  });

async function inspectionFixture(t, options) {
  const f = fixture(t, options);
  fs.mkdirSync(path.join(f.root, 'state'));
  const configured = path.join(f.root, 'profile-present');
  fs.writeFileSync(configured, 'present');
  for (const [name, source] of Object.entries({
    'bootstrap.mjs': 'export const resolveLocalPath=value=>value;export const verifyProviderStage=async()=>{};',
    'registry-win.mjs': 'let inspect=()=>({present:false});export const setInspect=value=>{inspect=value};export const createWinRegistry=()=>({inspect:plan=>inspect(plan)});',
    'app/device-owner.mjs': `export const readNativeBinding=()=>({root:${JSON.stringify(path.join(f.root, 'state'))},extensionId:${JSON.stringify(extensionId)},assertCurrent(){}});`,
    'app/profile.mjs': `import fs from 'node:fs';export const inspectTunnelProfile=()=>({configured:fs.existsSync(${JSON.stringify(configured)})});`,
  })) fs.writeFileSync(path.join(f.root, name), source);
  fs.copyFileSync(new URL('./browser-wake-registration.mjs', import.meta.url), path.join(f.root, 'browser-wake-registration.mjs'));
  const module = await import(pathToFileURL(path.join(f.root, 'browser-wake-registration.mjs')).href);
  const registryModule = await import(pathToFileURL(path.join(f.root, 'registry-win.mjs')).href);
  return { ...f, configured, module, registryModule };
}

test('Kelvin/k Unicode paths with different executable identities are never an interpreter match',
  { skip: process.platform !== 'win32', timeout: 30000 }, async t => {
    const cwd = process.cwd(), parent = fs.realpathSync(os.tmpdir());
    const root = fs.mkdtempSync(path.join(parent, 'ac-browser-kelvin-'));
    t.after(() => {
      assert.equal(path.dirname(root), parent);
      assert.match(path.basename(root), /^ac-browser-kelvin-/);
      assert.equal(fs.realpathSync(root), root);
      fs.rmSync(root, { recursive: true, maxRetries: 4, retryDelay: 100 });
      assert.equal(fs.existsSync(root), false);
      assert.equal(process.cwd(), cwd);
    });
    const installDir = path.join(root, '\u212a'), app = path.join(installDir, 'app');
    const recordedNode = path.join(installDir, 'Node', 'node.exe');
    const differentNode = path.join(root, 'k', 'Node', 'node.exe');
    for (const directory of [app, path.join(installDir, 'state'), path.dirname(recordedNode),
      path.dirname(differentNode)]) fs.mkdirSync(directory, { recursive: true });
    for (const node of [recordedNode, differentNode]) {
      fs.copyFileSync(process.execPath, node, fs.constants.COPYFILE_EXCL);
      assert.equal(fs.realpathSync(node), node);
      const info = fs.lstatSync(node, { bigint: true });
      assert.ok(info.isFile() && !info.isSymbolicLink() && info.dev !== 0n && info.ino !== 0n);
    }
    const recorded = fs.lstatSync(recordedNode, { bigint: true });
    const different = fs.lstatSync(differentNode, { bigint: true });
    assert.equal(recordedNode.toLowerCase(), differentNode.toLowerCase());
    assert.ok(recorded.dev !== different.dev || recorded.ino !== different.ino);

    // Clone the inspector unchanged; only provider/profile/registry evidence is simulated.
    const source = new URL('./browser-wake-registration.mjs', import.meta.url);
    const cloned = path.join(root, 'browser-wake-registration.mjs');
    fs.copyFileSync(source, cloned, fs.constants.COPYFILE_EXCL);
    assert.deepEqual(fs.readFileSync(cloned), fs.readFileSync(source));
    fs.writeFileSync(path.join(root, 'bootstrap.mjs'),
      `export {resolveLocalPath} from ${JSON.stringify(new URL('./bootstrap.mjs', import.meta.url).href)};
export const verifyProviderStage=async()=>{};`, { flag: 'wx' });
    const manifest = path.join(app, 'browser-wake', 'host.json');
    fs.writeFileSync(path.join(root, 'registry-win.mjs'),
      `export const createWinRegistry=()=>({inspect:plan=>plan.hive==='HKCU'&&plan.view==='32'
?{present:true,value:${JSON.stringify(manifest)}}:{present:false}});`, { flag: 'wx' });
    fs.writeFileSync(path.join(app, 'device-owner.mjs'),
      `export const readNativeBinding=()=>({root:${JSON.stringify(path.join(installDir, 'state'))},
extensionId:${JSON.stringify(extensionId)},assertCurrent(){}});`, { flag: 'wx' });
    fs.writeFileSync(path.join(app, 'profile.mjs'),
      'export const inspectTunnelProfile=()=>({configured:true});', { flag: 'wx' });
    const inspector = await import(pathToFileURL(cloned).href);
    const values = new Map();
    inspector.publishBrowserWake({ app, node: recordedNode, binding: { extensionId, assertCurrent() {} },
      registry: {
        inspect(plan) { return values.has(plan.view + ':' + plan.hive)
          ? { present: true, value: values.get(plan.view + ':' + plan.hive) } : { present: false }; },
        createOnly(plan) { values.set(plan.view + ':' + plan.hive, plan.regSzValue); return true; },
      } });
    assert.deepEqual(fs.readFileSync(path.join(app, 'browser-wake', 'wake.cmd')),
      expectedLauncher('%~dp0..\\..\\Node\\node.exe'));
    const childSource = `import {inspectBrowserWake} from ${JSON.stringify(pathToFileURL(cloned).href)};
console.log(JSON.stringify({execPath:process.execPath,cwd:process.cwd(),
observation:await inspectBrowserWake({installDir:${JSON.stringify(installDir)}})}));`;
    for (const [node, expected] of [[recordedNode, 'matched'], [differentNode, 'mismatch']]) {
      const child = spawnSync(node, ['--input-type=module'], { input: childSource,
        cwd: root, encoding: 'utf8', windowsHide: true, timeout: 10000, maxBuffer: 16384 });
      assert.ifError(child.error);
      assert.equal(child.signal, null);
      assert.equal(child.status, 0, child.stderr);
      assert.equal(process.cwd(), cwd);
      const result = JSON.parse(child.stdout);
      assert.equal(result.execPath, node);
      assert.equal(result.cwd, root);
      assert.equal(result.observation.interpreter, expected);
      assert.equal(result.observation.configuration, expected === 'matched' ? 'verified' : 'not-verified');
      assert.equal(result.observation.bundle, 'verified');
      assert.equal(result.observation.registered, true);
      assert.equal(result.observation.runtime, 'not-observed');
      assert.equal(result.observation.mutationPerformed, false);
    }
  });

test('Unicode interpreter readback resolves from the launcher directory, never CWD, and reports mismatch',
  { skip: process.platform !== 'win32' }, async t => {
    const f = await inspectionFixture(t, { unicode: true }), node = fixtureNode(f);
    f.module.publishBrowserWake({ app: f.app, binding: f.binding, node, registry: f.registry });
    const manifest = path.join(f.app, 'browser-wake', 'host.json');
    const inspected = [];
    f.registryModule.setInspect(plan => {
      inspected.push(plan.view + ':' + plan.hive);
      return plan.view === '32' && plan.hive === 'HKCU' ? { present: true, value: manifest } : { present: false };
    });
    const cwd = process.cwd(), original = Object.getOwnPropertyDescriptor(process, 'execPath');
    try {
      process.chdir(os.tmpdir());
      Object.defineProperty(process, 'execPath', { ...original, value: node });
      const result = await f.module.inspectBrowserWake({ installDir: f.root });
      assert.equal(result.interpreter, 'matched');
      assert.equal(result.configuration, 'verified');
      assert.equal(result.bundle, 'verified');
      assert.equal(result.registered, true);
      assert.equal(result.runtime, 'not-observed');
      assert.equal(result.mutationPerformed, false);
      assert.deepEqual(inspected, ['32:HKCU', '32:HKLM', '64:HKCU', '64:HKLM',
        '32:HKCU', '32:HKLM', '64:HKCU', '64:HKLM']);
      Object.defineProperty(process, 'execPath', original);
      const mismatch = await f.module.inspectBrowserWake({ installDir: f.root });
      assert.equal(mismatch.interpreter, 'mismatch');
      assert.equal(mismatch.configuration, 'not-verified');
      assert.equal(mismatch.bundle, 'verified');
      assert.equal(mismatch.registered, true);
    } finally {
      process.chdir(cwd);
      Object.defineProperty(process, 'execPath', original);
    }
    assert.equal(f.calls.length, 1);
  });

test('interpreter readback rejects malformed, aliased, non-ASCII and extra-command launchers without repair',
  { skip: process.platform !== 'win32' }, async t => {
    for (const unicode of [false, true]) {
      const f = await inspectionFixture(t, { unicode }), node = unicode ? fixtureNode(f) : process.execPath;
      f.module.publishBrowserWake({ app: f.app, binding: f.binding, node, registry: f.registry });
      const launcher = path.join(f.app, 'browser-wake', 'wake.cmd');
      const original = fs.readFileSync(launcher), text = original.toString('ascii');
      const token = unicode ? '%~dp0..\\..\\portable node\\node.exe' : node;
      const changedTokens = ['node.exe', '%~dp0', '%~dp0.\\..\\..\\portable node\\node.exe',
        '%~dp0..\\..\\portable node\\.\\node.exe', '%~dp0..\\..\\portable node\\\\node.exe',
        '%~dp0C:\\node.exe', '%~dp0\\node.exe', '%~dp0..\\%PATH%\\node.exe',
        '%~dp0..\\bad&name\\node.exe'];
      if (!unicode) changedTokens.push('%~dp0' + path.relative(path.dirname(launcher), node));
      const mutations = [Buffer.from('@echo injected\r\n' + text), Buffer.from(text + 'echo injected\r\n'),
        Buffer.from(text + '\r\n'), Buffer.from(text.replace('set "NODE_OPTIONS="\r\n', '')),
        Buffer.from(text.replace(' --browser-wake ', ' & echo injected & ')),
        Buffer.from(text.replaceAll('\r\n', '\n')), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), original]),
        Buffer.from(text.replace('"' + token + '"', '"C:\\\u8282\u70b9\\node.exe"'), 'utf8'),
        ...changedTokens.map(changed => Buffer.from(text.replace('"' + token + '"', '"' + changed + '"'))),
      ];
      for (const bytes of mutations) {
        fs.writeFileSync(launcher, bytes);
        const result = await f.module.inspectBrowserWake({ installDir: f.root });
        assert.equal(result.interpreter, 'not-recorded', bytes.toString('utf8'));
        assert.equal(result.bundle, 'conflict');
        assert.equal(result.mutationPerformed, false);
        assert.deepEqual(fs.readFileSync(launcher), bytes);
      }
      assert.equal(f.calls.length, 1);
    }
  });

test('a redirected Unicode interpreter is a mismatch, never proof of the current interpreter',
  { skip: process.platform !== 'win32' }, async t => {
    const f = await inspectionFixture(t, { unicode: true }), node = fixtureNode(f);
    f.module.publishBrowserWake({ app: f.app, binding: f.binding, node, registry: f.registry });
    const launcher = path.join(f.app, 'browser-wake', 'wake.cmd');
    const manifest = path.join(f.app, 'browser-wake', 'host.json');
    f.registryModule.setInspect(plan => plan.view === '32' && plan.hive === 'HKCU'
      ? { present: true, value: manifest } : { present: false });
    fs.writeFileSync(launcher, expectedLauncher('%~dp0..\\..\\different-node\\node.exe'));
    const original = Object.getOwnPropertyDescriptor(process, 'execPath');
    try {
      Object.defineProperty(process, 'execPath', { ...original, value: node });
      const result = await f.module.inspectBrowserWake({ installDir: f.root });
      assert.equal(result.interpreter, 'mismatch');
      assert.equal(result.configuration, 'not-verified');
      assert.equal(result.bundle, 'verified');
      assert.equal(result.registered, true);
      assert.equal(result.runtime, 'not-observed');
      assert.equal(result.mutationPerformed, false);
    } finally { Object.defineProperty(process, 'execPath', original); }
    assert.equal(f.calls.length, 1);
  });

test('interpreter readback rejects hard-linked launchers and reparse directories',
  { skip: process.platform !== 'win32' }, async t => {
    for (const kind of ['hard-link', 'reparse']) {
      const f = await inspectionFixture(t, { unicode: true }), node = fixtureNode(f);
      f.module.publishBrowserWake({ app: f.app, binding: f.binding, node, registry: f.registry });
      const directory = path.join(f.app, 'browser-wake'), launcher = path.join(directory, 'wake.cmd');
      if (kind === 'hard-link') fs.linkSync(launcher, path.join(f.root, 'linked.cmd'));
      else {
        const target = path.join(f.root, 'moved-bundle');
        fs.renameSync(directory, target);
        fs.symlinkSync(target, directory, 'junction');
      }
      const result = await f.module.inspectBrowserWake({ installDir: f.root });
      assert.equal(result.interpreter, 'not-recorded');
      assert.equal(result.bundle, 'conflict');
      assert.equal(result.mutationPerformed, false);
      assert.equal(f.calls.length, 1);
    }
  });

test('interpreter readback rejects launcher identity replacement even when replacement bytes match',
  { skip: process.platform !== 'win32' }, async t => {
    const f = await inspectionFixture(t);
    f.module.publishBrowserWake({ app: f.app, binding: f.binding, node: process.execPath, registry: f.registry });
    const launcher = path.join(f.app, 'browser-wake', 'wake.cmd'), replacement = path.join(f.root, 'replacement.cmd');
    fs.copyFileSync(launcher, replacement);
    const read = fs.readFileSync;
    let replaced = false;
    fs.readFileSync = function(file, ...args) {
      const bytes = read.call(this, file, ...args);
      if (file === launcher && !replaced) {
        replaced = true;
        fs.unlinkSync(launcher);
        fs.renameSync(replacement, launcher);
      }
      return bytes;
    };
    try {
      assert.equal((await f.module.inspectBrowserWake({ installDir: f.root })).interpreter, 'not-recorded');
    } finally { fs.readFileSync = read; }
    assert.equal(replaced, true);
    assert.equal(f.calls.length, 1);
  });

test('browser install status rejects profile drift during registry inspection',
  { skip: process.platform !== 'win32' }, async t => {
    const f = await inspectionFixture(t);
    f.registryModule.setInspect(() => { fs.rmSync(f.configured, { force: true }); return { present: false }; });
    await assert.rejects(f.module.inspectBrowserWake({ installDir: f.root }), /browser_wake_invalid_install/);
  });

test('browser install status distinguishes a different inspecting interpreter from a broken bridge',
  { skip: process.platform !== 'win32' }, async t => {
    const f = await inspectionFixture(t);
    const installedNode = 'C:\\AgentContinuePortableNode\\node.exe';
    f.module.publishBrowserWake({ app: f.app, binding: f.binding, node: installedNode, registry: f.registry });
    const manifest = path.join(f.app, 'browser-wake', 'host.json');
    f.registryModule.setInspect(plan => plan.view === '32' && plan.hive === 'HKCU'
      ? { present: true, value: manifest } : { present: false });
    const result = await f.module.inspectBrowserWake({ installDir: f.root });
    assert.equal(result.configuration, 'not-verified');
    assert.equal(result.interpreter, 'mismatch');
    assert.equal(result.registration, 'matched');
    assert.equal(result.bundle, 'verified');
    assert.equal(result.registered, true);
    assert.equal(result.runtime, 'not-observed');
    assert.equal(result.mutationPerformed, false);
  });

test('browser install status rechecks native binding after the final profile read',
  { skip: process.platform !== 'win32' }, async t => {
    const f = await inspectionFixture(t), changed = path.join(f.root, 'binding-changed');
    fs.writeFileSync(path.join(f.app, 'device-owner.mjs'), `import fs from 'node:fs';export const readNativeBinding=()=>({root:${JSON.stringify(path.join(f.root, 'state'))},extensionId:${JSON.stringify(extensionId)},assertCurrent(){if(fs.existsSync(${JSON.stringify(changed)}))throw Error('changed')}});`);
    fs.writeFileSync(path.join(f.app, 'profile.mjs'), `import fs from 'node:fs';let reads=0;export const inspectTunnelProfile=()=>{if(++reads===2)fs.writeFileSync(${JSON.stringify(changed)},'changed');return {configured:true}};`);
    await assert.rejects(f.module.inspectBrowserWake({ installDir: f.root }), /browser_wake_invalid_install/);
  });

test('missing wrapper with an unverifiable interpreter remains an observation, not a corruption verdict',
  { skip: process.platform !== 'win32' }, async t => {
    const f = await inspectionFixture(t);
    fs.writeFileSync(path.join(f.app, 'profile.mjs'), 'export const inspectTunnelProfile=()=>{throw Error("binding_changed")};');
    const result = await f.module.inspectBrowserWake({ installDir: f.root });
    assert.equal(result.configuration, 'not-verified');
    assert.equal(result.interpreter, 'not-recorded');
    assert.equal(result.registration, 'absent');
    assert.equal(result.bundle, 'absent');
    assert.equal(result.registered, false);
    assert.equal(result.mutationPerformed, false);
  });

test('exact browser install inspection rejects a nonlocal root before filesystem access',
  { skip: process.platform !== 'win32' }, async () => {
    const installDir = 'relative-install-fixture', original = fs.lstatSync;
    let reads = 0;
    fs.lstatSync = (file, ...args) => {
      if (file !== installDir) return original(file, ...args);
      reads++;
      throw Object.assign(new Error('fixture must not read this path'), { code: 'ENOENT' });
    };
    try {
      const observed = await browserWake.inspectExistingBrowserWake({ installDir, extensionId });
      assert.equal(reads, 0);
      assert.equal(observed.status, 'existing-incompatible');
      assert.equal(observed.reason, 'invalid-root');
      assert.equal(observed.mutationPerformed, false);
    } finally { fs.lstatSync = original; }
  });

test('exact browser install inspection separates a missing root from another extension binding',
  { skip: process.platform !== 'win32' }, async t => {
    const f = fixture(t);
    const installDir = path.join(f.root, 'absent');
    const absent = await browserWake.inspectExistingBrowserWake({ installDir, extensionId });
    assert.equal(absent.status, 'existing-absent');
    assert.equal(fs.existsSync(installDir), false);
    const binding = JSON.stringify({ format: 'agent-continue-native-binding', version: 1,
      extensionId: 'b'.repeat(32), stateRoot: path.join(f.root, 'state') }) + '\n';
    const bindingPath = path.join(f.app, 'device-native-binding.json');
    fs.writeFileSync(bindingPath, binding);
    const other = await browserWake.inspectExistingBrowserWake({ installDir: f.root, extensionId });
    assert.equal(other.status, 'existing-incompatible');
    assert.equal(other.reason, 'extension-mismatch');
    assert.equal(other.devicesUrl, null);
    assert.equal(other.mutationPerformed, false);
    assert.equal(fs.readFileSync(bindingPath, 'utf8'), binding);
  });

test('browser install status CLI is closed and read-only', async t => {
  const f = fixture(t);
  fs.copyFileSync(new URL('./bin.mjs', import.meta.url), path.join(f.root, 'bin.mjs'));
  const mocks = {
    'payload-layout.mjs': 'export const BOOTSTRAP_VERSION="fixture";',
    'bootstrap.mjs': 'export const stageRuntime=()=>{throw Error("unexpected stage")};',
    'client-acquisition.mjs': 'export const acquireClient=()=>{},validateClientInput=()=>{};',
    'device-enrollment.mjs': 'export const enrollSshTarget=()=>{};',
    'device-setup.mjs': 'export const setupDevice=()=>{},setupServer=()=>{},setupManager=()=>{},startLocalManager=()=>{},observeLocalManagerOperation=()=>{},requestLocalManager=()=>{};',
    'browser-wake-registration.mjs': `export const inspectBrowserWake=async(input)=>({fixture:true,root:input.installDir});
export const registerBrowserWake=()=>{throw Error("unexpected publication")};`,
  };
  for (const [name, source] of Object.entries(mocks)) fs.writeFileSync(path.join(f.root, name), source);
  const { main } = await import(pathToFileURL(path.join(f.root, 'bin.mjs')).href);
  assert.deepEqual(await main(['browser-install-status', '--install-dir', f.root]), { fixture: true, root: f.root });
  for (const suffix of [['--consent', 'accept-install'], ['--connect', 'true']]) {
    await assert.rejects(main(['browser-install-status', '--install-dir', f.root, ...suffix]), /invalid_arguments/);
  }
});

test('npm CLI forwards browser install inspection without turning it into an installation',
  { skip: process.platform !== 'win32' }, async t => {
    const f = fixture(t);
    const { run } = await import('../../cli.mjs');
    await assert.rejects(run(['browser-install-status', '--install-dir', f.root]),
      /^Error: browser_wake_invalid_install$/);
    assert.deepEqual(fs.readdirSync(f.app), []);
    assert.equal(f.calls.length, 0);
  });

test('browser-managed CLI installation registers the configured device without starting a detached owner',
  { skip: process.platform !== 'win32' }, async t => {
    const f = fixture(t);
    fs.copyFileSync(new URL('./bin.mjs', import.meta.url), path.join(f.root, 'bin.mjs'));
    const mock = {
      'payload-layout.mjs': 'export const BOOTSTRAP_VERSION="fixture";',
      'bootstrap.mjs': 'export const stageRuntime=()=>{throw Error("unexpected stage")};',
      'client-acquisition.mjs': 'export const acquireClient=()=>{}, validateClientInput=()=>{};',
      'device-enrollment.mjs': 'export const enrollSshTarget=()=>{};',
      'device-setup.mjs': `import {calls} from './browser-wake-registration.mjs';
export const setupServer=()=>{}, setupManager=()=>{}, observeLocalManagerOperation=()=>{}, requestLocalManager=()=>{};
export const readSetupRequest=()=>({request:{extensionId:${JSON.stringify(extensionId)}}});
export const validateSetupRequest=value=>value;
export const startLocalManager=()=>{throw Error("unexpected detached manager")};
export async function setupDevice(input){
  if(input.consent!=="full-account") throw Error("missing full-account consent");
  if(calls.join(',')!=='inspect,preflight')throw Error('launcher preflight must precede setup');
  calls.push('setup');
  return {extensionId:${JSON.stringify(extensionId)}};
}`,
      'browser-wake-registration.mjs': `export const calls=[];
export async function inspectExistingBrowserWake(){calls.push('inspect');return {status:'existing-absent'};}
let occupied = false;
export const setOccupied = () => { occupied = true; };
export function preflightBrowserWake(){calls.push('preflight');if(occupied)throw Error('browser_wake_registry_conflict');}
export async function registerBrowserWake(input){
  if(input.consent!=="accept-browser-wake" || input.extensionId!==${JSON.stringify(extensionId)}) throw Error("wrong registration consent or origin");
  calls.push('register');
  return {registered:true, activated:false};
}`,
    };
    for (const [name, source] of Object.entries(mock)) fs.writeFileSync(path.join(f.root, name), source);
    const { main } = await import(pathToFileURL(path.join(f.root, 'bin.mjs')).href);
    const options = ['install-local', '--install-dir', f.root, '--consent', 'accept-install',
      '--setup-request', 'fixture-request', '--browser-managed', 'true'];
    await assert.rejects(main(options), /invalid_arguments/);
    const receipt = await main([...options, '--tunnel-id', 'fixture-tunnel', '--runtime-key-file', 'fixture-key']);
    assert.deepEqual(receipt, { ok: true, action: 'install-local', mode: 'browser-managed', configured: true,
      registered: true, connected: false, browserLaunchVerified: false, chatAuthorizationVerified: false,
      registration: { registered: true, activated: false } });
    const registry = await import(pathToFileURL(path.join(f.root, 'browser-wake-registration.mjs')).href);
    assert.deepEqual(registry.calls, ['inspect', 'preflight', 'setup', 'register']);
    registry.calls.length = 0;
    registry.setOccupied();
    await assert.rejects(main([...options, '--tunnel-id', 'fixture-tunnel', '--runtime-key-file', 'fixture-key']),
      /^Error: browser_wake_registry_conflict$/);
    assert.deepEqual(registry.calls, ['inspect', 'preflight']);
  });

test('syncEdgeNativeHost registers companion Edge HKCU entry cleanly without overwriting foreign entries', () => {
  const manifestPath = 'C:\\Users\\demo\\AppData\\Local\\AgentContinue\\app\\browser-wake\\host.json';
  const values = new Map(), createCalls = [];
  const registry = {
    inspect(plan) {
      assert.equal(plan.hive, 'HKCU');
      assert.equal(plan.keyPath, 'HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\com.agentcontinue.device_wake');
      const k = plan.view + ':' + plan.keyPath;
      return values.has(k) ? { present: true, value: values.get(k) } : { present: false };
    },
    createOnly(plan) {
      createCalls.push(plan);
      assert.equal(plan.view, '32');
      values.set(plan.view + ':' + plan.keyPath, plan.regSzValue);
      return true;
    },
  };
  assert.throws(() => browserWake.syncEdgeNativeHost({ host: 'bad-host', manifestPath, registry }), /invalid_arguments/);
  assert.throws(() => browserWake.syncEdgeNativeHost({ host: hostName, manifestPath: 'relative/host.json', registry }), /invalid_arguments/);
  assert.deepEqual(browserWake.syncEdgeNativeHost({ host: hostName, manifestPath, registry, allowCreate: false }),
    { ok: true, status: 'absent', host: hostName, path: manifestPath });
  assert.equal(createCalls.length, 0);
  assert.deepEqual(browserWake.syncEdgeNativeHost({ host: hostName, manifestPath, registry }),
    { ok: true, status: 'written', host: hostName, path: manifestPath });
  assert.equal(createCalls.length, 1);
  assert.deepEqual(browserWake.syncEdgeNativeHost({ host: hostName, manifestPath, registry }),
    { ok: true, status: 'already-present', host: hostName, path: manifestPath });
  assert.equal(createCalls.length, 1);

  const foreignKey = '64:HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\com.agentcontinue.device_wake';
  values.set(foreignKey, 'C:\\OtherApp\\host.json');
  assert.deepEqual(browserWake.syncEdgeNativeHost({ host: hostName, manifestPath, registry }),
    { ok: false, status: 'conflict', host: hostName, path: manifestPath });
  assert.equal(values.get(foreignKey), 'C:\\OtherApp\\host.json');

  values.set(foreignKey, null);
  assert.deepEqual(browserWake.syncEdgeNativeHost({ host: hostName, manifestPath, registry }),
    { ok: false, status: 'conflict', host: hostName, path: manifestPath });

  const brokenInspect = { inspect() { throw Error('denied'); }, createOnly() { throw Error('denied'); } };
  assert.deepEqual(browserWake.syncEdgeNativeHost({ host: hostName, manifestPath, registry: brokenInspect }),
    { ok: false, status: 'error', host: hostName, path: manifestPath, error: 'registry_unconfirmed' });
  const brokenCreate = { inspect() { return { present: false }; }, createOnly() { throw Error('denied'); } };
  assert.deepEqual(browserWake.syncEdgeNativeHost({ host: hostName, manifestPath, registry: brokenCreate }),
    { ok: false, status: 'error', host: hostName, path: manifestPath, error: 'registry_create_failed' });
  const mixedError = {
    inspect(plan) {
      if (plan.view === '32') return { present: true, value: 'C:\\OtherApp\\host.json' };
      throw Error('denied');
    },
    createOnly() { throw Error('should_not_create'); },
  };
  assert.deepEqual(browserWake.syncEdgeNativeHost({ host: hostName, manifestPath, registry: mixedError }),
    { ok: false, status: 'error', host: hostName, path: manifestPath, error: 'registry_unconfirmed' });
});

test('bin.mjs register --execute on Windows also invokes companion Edge host registration safely',
  { skip: process.platform !== 'win32' }, async t => {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'ac-bin-reg-edge-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const installDir = 'C:\\Users\\demo\\AppData\\Local\\AgentContinue';
  fs.copyFileSync(new URL('./bin.mjs', import.meta.url), path.join(root, 'bin.mjs'));
  fs.copyFileSync(new URL('./browser-wake-registration.mjs', import.meta.url), path.join(root, 'browser-wake-registration.mjs'));
  const launcher = path.join(root, 'native-launcher.exe');
  fs.writeFileSync(launcher, 'MZ');
  fs.writeFileSync(path.join(root, 'native-host.json'), JSON.stringify({
    name: 'com.agentcontinue.device_control', type: 'stdio',
    allowed_origins: ['chrome-extension://' + extensionId + '/'], path: launcher,
  }));
  const writes = [];
  const mocks = {
    'payload-layout.mjs': 'export const BOOTSTRAP_VERSION="fixture";',
    'client-acquisition.mjs': 'export const acquireClient=()=>{}, validateClientInput=()=>{};',
    'device-enrollment.mjs': 'export const enrollSshTarget=()=>{};',
    'device-setup.mjs': 'export const setupServer=()=>{}, setupManager=()=>{}, setupDevice=()=>{}, observeLocalManagerOperation=()=>{}, requestLocalManager=()=>{}, readSetupRequest=()=>{}, validateSetupRequest=()=>{}, startLocalManager=()=>{};',
    'bootstrap.mjs': 'export const stageRuntime=()=>{}, resolveLocalPath=v=>v, verifyProviderStage=async()=>{};',
    'install-plan.mjs': 'export const HOST_NAME="com.agentcontinue.device_control";',
    'registration-plan.mjs': 'export const registrationPlan=({name,hive,view,manifestPath})=>({hive,view,keyPath:hive+"\\\\Software\\\\Google\\\\Chrome\\\\NativeMessagingHosts\\\\"+name,regSzValue:manifestPath});',
    'registration-execution.mjs': 'export const issueRegistrationApproval=()=>({ok:true}); export const runRegistration=({execute})=>({mode:execute?"executed":"dry-run",status:"written"});',
    'registry-win.mjs': `export const writes=[]; export function createWinRegistry(){ return { inspect(){return {present:false};}, createOnly(p){writes.push(p); return true;} }; }`,
  };
  for (const [name, src] of Object.entries(mocks)) fs.writeFileSync(path.join(root, name), src);
  const { main } = await import(pathToFileURL(path.join(root, 'bin.mjs')).href);
  const dry = await main(['register', '--os', 'windows', '--install-dir', root, '--extension-id', extensionId, '--view', '64']);
  assert.equal(Object.hasOwn(dry, 'edgeRegistration'), false);
  const exec = await main(['register', '--os', 'windows', '--install-dir', root, '--extension-id', extensionId, '--view', '64', '--execute', '--consent', 'accept-install']);
  assert.equal(exec.ok, true);
  assert.equal(exec.status, 'written');
  assert.equal(exec.edgeRegistration.status, 'written');
  assert.equal(exec.edgeRegistration.host, 'com.agentcontinue.device_control');
  const regMod = await import(pathToFileURL(path.join(root, 'registry-win.mjs')).href);
  assert.equal(regMod.writes.length, 1);
  assert.equal(regMod.writes[0].keyPath, 'HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\com.agentcontinue.device_control');
  assert.ok(installDir.length > 0 && writes.length === 0);
});

test('syncFirefoxNativeHost registers companion HKCU Mozilla NativeMessagingHosts safely', () => {
  const values = new Map();
  const registry = {
    inspect(plan) { return values.has(plan.view + ':' + plan.keyPath) ? { present: true, value: values.get(plan.view + ':' + plan.keyPath) } : { present: false }; },
    createOnly(plan) { values.set(plan.view + ':' + plan.keyPath, plan.regSzValue); return true; },
  };
  const hostName = 'com.agentcontinue.device_wake';
  const manifestPath = 'C:\\Users\\demo\\AppData\\Local\\AgentContinue\\app\\browser-wake-firefox\\host-firefox.json';
  assert.deepEqual(browserWake.syncFirefoxNativeHost({ host: hostName, manifestPath, registry }),
    { ok: true, status: 'written', host: hostName, path: manifestPath });
  assert.equal(values.get('32:HKCU\\Software\\Mozilla\\NativeMessagingHosts\\com.agentcontinue.device_wake'), manifestPath);
  assert.deepEqual(browserWake.syncFirefoxNativeHost({ host: hostName, manifestPath, registry }),
    { ok: true, status: 'already-present', host: hostName, path: manifestPath });
});
