import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import EventEmitter from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
import { createStreamableHttpBridge } from './streamable-http-server.mjs';
import { createSecurityGuard } from './mcp-security.mjs';
import { parseQuickTunnelUrl, parseTailscaleDnsName, startTunnelSupervisor } from './tunnel-supervisor.mjs';
import {
  compareSemver,
  createStartupRegistrationObserver,
  configureOrUpgradeOfficialProfile,
  discoverOfficialProfiles,
  ensureWindowsPersistenceTask,
  inspectOfficialProfile,
  inspectRunningTunnelProcesses,
  parseOfficialProfileText,
  parseSha256Sums,
  protectAdminKeyAtRest,
  readBridgePausedFailClosed,
  resolveHealthUrlCandidates,
  runOneClickSetupAndHeal,
  syncNativeProfileShaIfUnpaused,
  unprotectAdminKeyAtRest,
} from './one-click-engine.mjs';

function makeTempDir(prefix = 'ac-bridge-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function sha256Base64Url(input) {
  return crypto.createHash('sha256').update(input, 'utf8').digest('base64url');
}

test('cross-profile setup suppresses racing startup observations until fresh readback', async () => {
  const startup = createStartupRegistrationObserver();
  const verified = {persistenceRegistrationVerified:true};
  await startup.observe(async () => verified);
  assert.equal(startup.read(), true);

  let finishSetup;
  const setup = startup.observe(() => new Promise(resolve => { finishSetup = resolve; }), {changesProfile:true});
  assert.equal(startup.read(), false);
  await startup.observe(async () => verified);
  assert.equal(startup.read(), false, 'watchdog must not show a competing startup registration');

  let finishOldProbe;
  const oldProbe = startup.observe(() => new Promise(resolve => { finishOldProbe = resolve; }));
  finishSetup(verified);
  await setup;
  finishOldProbe(verified);
  await oldProbe;
  assert.equal(startup.read(), false, 'an in-flight probe may predate the last registration change');

  await startup.observe(async () => verified);
  assert.equal(startup.read(), true);
  await assert.rejects(startup.observe(async () => { throw new Error('fixture'); }, {changesProfile:true}), /fixture/);
  assert.equal(startup.read(), false);
  await startup.observe(async () => verified);
  assert.equal(startup.read(), true, 'a failed profile change must release the observation hold');
});

test('startup probe failures before readback do not replace observed registration', async () => {
  const startup = createStartupRegistrationObserver();
  await startup.observe(async () => ({persistenceRegistrationVerified:true}));
  let finishReadback;
  const readback = startup.observe(() => new Promise(resolve => { finishReadback = resolve; }));
  await assert.rejects(startup.observe(async () => { throw new Error('unrelated failure'); }), /unrelated failure/);
  const failure = {ok:false, persistenceRegistrationVerified:false};
  assert.equal(startup.read(), true);
  finishReadback(failure);
  await readback;
  assert.equal(startup.read(), false, 'the explicit failed readback is still the latest evidence');
});

test('Windows startup registration requires exact readback after installer success', () => {
  const dir = "C:\\O'Lee --port 8\\fixture";
  const node = 'C:\\Program Files\\nodejs\\node.exe';
  const args = `"${dir}\\app\\bridge\\windows-bridge-cli.mjs" start --mode openai --port 39140 --data-dir "${dir}" --openai-profile "test-profile"`;
  const vbs = `//B //NoLogo "${dir}\\app\\bridge\\Run-HiddenBridge.vbs" "${node}" ${args}`;
  const quoted = (s) => s.replace(/'/g, "''");
  const ownerSid = 'S-1-5-21-101-102-103-1001';
  const foreignSid = 'S-1-5-21-101-102-103-1002';
  const logon = {kind:'MSFT_TaskLogonTrigger', enabled:true, userSid:ownerSid};
  const boot = {kind:'MSFT_TaskBootTrigger', enabled:true, userSid:null};
  const task = {
    kind:'task', state:'Ready', exe:'C:\\Windows\\System32\\wscript.exe', args:vbs, dir,
    taskName:'AgentContinue Bridge Daemon', taskPath:'\\', principalSid:ownerSid,
    hasGroupPrincipal:false, logonType:'Interactive', runLevel:'Limited', triggers:[logon, boot],
  };
  const shortcut = {kind:'shortcut', state:'StartupShortcut', exe:task.exe, args:vbs, dir};
  const interactive = {
    ...task,
    triggers:[logon],
    exe: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    args: `-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -Command "& { $p = Start-Process -FilePath '${quoted(node)}' -ArgumentList '${quoted(args)}' -WorkingDirectory '${quoted(dir)}' -WindowStyle Hidden -PassThru; if ($p) { $p.WaitForExit(); exit $p.ExitCode } }"`,
  };
  const invalidTasks = [
    ['foreign principal', {...interactive, principalSid:foreignSid}],
    ['unresolved principal', {...interactive, principalSid:null}],
    ['unresolved group scope', {...interactive, hasGroupPrincipal:null}],
    ['group principal', {...interactive, hasGroupPrincipal:true}],
    ['foreign task namespace', {...interactive, taskPath:'\\Other\\'}],
    ['wrong task name', {...interactive, taskName:'AgentContinue Bridge Daemon copy'}],
    ['unreadable task name', {...interactive, taskName:42}],
    ['foreign logon trigger', {...interactive, triggers:[{...logon, userSid:foreignSid}]}],
    ['unresolved logon trigger', {...interactive, triggers:[{...logon, userSid:null}]}],
    ['disabled logon trigger', {...interactive, triggers:[{...logon, enabled:false}]}],
    ['interactive boot-only', {...interactive, triggers:[boot]}],
    ['interactive with extra boot trigger', {...interactive, triggers:[logon, boot]}],
    ['WScript boot-only', {...task, triggers:[boot]}],
    ['WScript logon-only', {...task, triggers:[logon]}],
    ['wrong logon type', {...interactive, logonType:'S4U'}],
    ['wrong run level', {...interactive, runLevel:'Highest'}],
  ];
  const snapshot = (records, extra = {}) => JSON.stringify({records, ownerSid, taskObserved:true, shortcutObserved:true, ...extra});
  for (const [records, status, expected, label] of [
    ...invalidTasks.map(([label, record]) => [[record], 0, false, label]),
    [null, 0, false],
    [[], 0, false],
    [[{...task, state:'Disabled'}], 0, false],
    [[task], 1, false],
    [[{...task, args:vbs.replace('39140', '391400')}], 0, false],
    [[{...task, args:vbs.replace('test-profile', 'other-profile')}], 0, false],
    [[{...task, args:vbs + ' --profile override'}], 0, false],
    [[{...task, args:vbs.replace('windows-bridge-cli.mjs', 'different.mjs')}], 0, false],
    [[{...task, dir:'C:\\Other'}], 0, false],
    [[{...task, exe:'C:\\Other\\other.exe'}], 0, false],
    [[{...task, exe:'C:\\Other\\wscript.exe'}], 0, false],
    [[task], 0, true],
    [[shortcut], 0, true],
    [[interactive], 0, true],
  ]) {
    let calls = 0;
    const result = ensureWindowsPersistenceTask({
      platform: 'win32',
      dataDir: dir,
      env: {SystemRoot:'C:\\Windows'},
      profile: 'test-profile',
      spawnSync() {
        calls++;
        if (calls === 1) return { status: 0, stdout: snapshot([]) };
        if (calls === 2) return { status: 0, stdout: '' };
        return { status, stdout: records === null ? '' : snapshot(records) };
      },
    });
    assert.equal(calls, 3);
    assert.equal(result.ok, expected, label);
    assert.equal(result.action, expected ? 'registered' : 'unverified');
  }
  for (const [status, records, taskObserved, shortcutObserved, verifyOnly, expected] of [
    [1, [], false, false, false, 'unverified'],
    [0, [], true, true, true, 'unverified'],
    [0, [], false, true, false, 'unverified'],
    [0, [interactive], true, true, true, 'verified'],
    [0, [{...task, state:'Disabled'}, shortcut], true, true, false, 'verified'],
    [0, [{...interactive, principalSid:foreignSid}, shortcut], true, true, false, 'verified'],
    [0, [shortcut], false, true, false, 'verified'],
    [0, [task], true, false, false, 'verified'],
  ]) {
    let calls = 0;
    const result = ensureWindowsPersistenceTask({
      platform:'win32', dataDir:dir, env:{SystemRoot:'C:\\Windows'}, profile:'test-profile', verifyOnly,
      spawnSync() {
        calls++;
        return {status, stdout:snapshot(records, {taskObserved, shortcutObserved})};
      },
    });
    assert.equal(result.action, expected);
    assert.equal(calls, 1, 'verification or lookup failure must not invoke the installer');
  }
  for (const [records, extra] of [
    [[interactive], {ownerSid:null}],
    [[{...interactive, principalSid:foreignSid}], {}],
    [[{...interactive, principalSid:null}], {}],
    [[{...interactive, taskPath:null}], {}],
    [[interactive, interactive], {}],
    [[shortcut, shortcut], {}],
    [[null], {}],
    [[{...interactive, principalSid:foreignSid}, shortcut], {}],
  ]) {
    let calls = 0;
    const result = ensureWindowsPersistenceTask({
      platform:'win32', dataDir:dir, env:{SystemRoot:'C:\\Windows'}, profile:'test-profile', forceReinstallPersistence:true,
      spawnSync() {
        assert.equal(++calls, 1, 'must not run the installer with foreign or unknown task ownership');
        return {status:0, stdout:snapshot(records, extra)};
      },
    });
    assert.equal(result.action, 'unverified');
  }
});

test('Windows startup probe queries the exact root task and resolves Windows identities', {skip:process.platform !== 'win32'}, () => {
  const dir = 'C:\\SyntheticFixture';
  const task = [
    '$fixtureIdentity = [Security.Principal.WindowsIdentity]::GetCurrent();',
    'try { $fixtureSid = $fixtureIdentity.User.Value } finally { $fixtureIdentity.Dispose() };',
    '[pscustomobject]@{TaskName=$TaskName;TaskPath=$TaskPath;State="Ready";',
    '  Principal=[pscustomobject]@{UserId=$fixturePrincipal;GroupId=$null;LogonType=3;RunLevel=0};',
    '  Triggers=@([pscustomobject]@{Enabled=$true;CimClass=@{CimClassName="MSFT_TaskLogonTrigger"};UserId=$fixtureSid},',
    '    [pscustomobject]@{Enabled=$true;CimClass=@{CimClassName="MSFT_TaskBootTrigger"}});',
    '  Actions=@([pscustomobject]@{Execute=(Join-Path $env:SystemRoot "System32\\wscript.exe");WorkingDirectory="C:\\SyntheticFixture";',
    '    Arguments=\'//B //NoLogo "C:\\SyntheticFixture\\app\\bridge\\Run-HiddenBridge.vbs" "C:\\SyntheticNode\\node.exe" "C:\\SyntheticFixture\\app\\bridge\\windows-bridge-cli.mjs" start --mode openai --port 39140 --data-dir "C:\\SyntheticFixture" --openai-profile "fixture"\'})}',
  ];
  const currentAccount = '$fixturePrincipal = $fixtureSid;';
  const alternateAccount = '$fixturePrincipal = [Security.Principal.SecurityIdentifier]::new("S-1-5-32-544").Translate([Security.Principal.NTAccount]).Value;';
  const taskWithPrincipal = (principal) => [...task.slice(0, 2), principal, ...task.slice(2)].join(' ');
  for (const [label, response, observed, expected, principal] of [
    ['exact absence', "Write-Error 'synthetic miss' -ErrorId CmdletizationQuery_NotFound -Category ObjectNotFound", true, 'unverified'],
    ['wrong category', "Write-Error 'synthetic denial' -ErrorId CmdletizationQuery_NotFound -Category PermissionDenied", false, 'unverified'],
    ['wrong ID', "Write-Error 'synthetic miss' -ErrorId Other -Category ObjectNotFound", false, 'unverified'],
    ['empty response without explicit absence', 'return', false, 'unverified'],
    ['current SID', taskWithPrincipal(currentAccount), true, 'verified', 'current'],
    ['foreign name resolved to SID', taskWithPrincipal(alternateAccount), true, 'unverified', 'S-1-5-32-544'],
  ]) {
    let calls = 0;
    const result = ensureWindowsPersistenceTask({
      platform:'win32', dataDir:dir, profile:'fixture', verifyOnly:true,
      spawnSync(executable, argv, options) {
        assert.equal(++calls, 1);
        assert.equal(argv.at(-2), '-Command');
        // Shadow the only task lookup and shortcut check; no live registration is read.
        const mocks = [
          "$ProgressPreference = 'SilentlyContinue';",
          "function Get-ScheduledTask { [CmdletBinding()] param([string]$TaskName,[string]$TaskPath)",
          "if ($TaskName -cne 'AgentContinue Bridge Daemon' -or $TaskPath -cne '\\') { throw 'wrong task target' };",
          response + ' };',
          'function Test-Path { param($LiteralPath); $false };',
        ].join(' ');
        const stdout = execFileSync(executable,
          ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(mocks + ' ' + argv.at(-1), 'utf16le').toString('base64')],
          options);
        const snapshot = JSON.parse(stdout);
        assert.equal(snapshot.taskObserved, observed, label);
        if (principal) {
          assert.equal(snapshot.records[0]?.principalSid, principal === 'current' ? snapshot.ownerSid : principal, label);
        }
        return {status:0, stdout};
      },
    });
    assert.equal(calls, 1);
    assert.equal(result.action, expected, label);
  }
});

test('OAuth 2.1 + PKCE S256 full flow, token refresh, reboot persistence, and revocation', async () => {
  const dir = makeTempDir();
  const bridge = createStreamableHttpBridge({
    dataDir: dir,
    port: 0,
    publicBaseUrl: 'https://mypc.example.ts.net',
    tunnelMode: 'tailscale',
  });
  const { port } = await bridge.start();
  const base = `http://127.0.0.1:${port}`;
  try {
    // 1. Unauthenticated /mcp returns 401 with RFC 9728 WWW-Authenticate header
    const unauth = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    assert.equal(unauth.status, 401);
    const wwwAuth = unauth.headers.get('www-authenticate') || '';
    assert.ok(wwwAuth.includes('resource_metadata="https://mypc.example.ts.net/.well-known/oauth-protected-resource"'), wwwAuth);

    // 2. RFC 9728 & RFC 8414 metadata discovery
    const prmd = await (await fetch(`${base}/.well-known/oauth-protected-resource`)).json();
    assert.equal(prmd.resource, 'https://mypc.example.ts.net/mcp');
    assert.deepEqual(prmd.authorization_servers, ['https://mypc.example.ts.net']);

    const asMeta = await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json();
    assert.equal(asMeta.issuer, 'https://mypc.example.ts.net');
    assert.ok(asMeta.code_challenge_methods_supported.includes('S256'));

    // 3. RFC 7591 Dynamic Client Registration rejects untrusted redirect URI
    const badDcr = await fetch(`${base}/oauth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_name: 'Evil', redirect_uris: ['https://evil.example/cb'] }),
    });
    assert.equal(badDcr.status, 400);

    // Valid ChatGPT redirect URI succeeds
    const dcrRes = await fetch(`${base}/oauth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_name: 'ChatGPT Custom Connector',
        redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'],
      }),
    });
    assert.equal(dcrRes.status, 201);
    const client = await dcrRes.json();
    assert.ok(client.client_id.startsWith('ac_client_'));

    // 4. GET /oauth/authorize renders PIN consent form
    const verifier = crypto.randomBytes(32).toString('base64url');
    const challenge = sha256Base64Url(verifier);
    const authUrl = new URL(`${base}/oauth/authorize`);
    authUrl.searchParams.set('client_id', client.client_id);
    authUrl.searchParams.set('redirect_uri', 'https://chatgpt.com/connector_platform_oauth_redirect');
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('code_challenge', challenge);
    authUrl.searchParams.set('code_challenge_method', 'S256');
    authUrl.searchParams.set('state', 'xyz-state-123');
    authUrl.searchParams.set('scope', 'mcp:tools');

    const formHtml = await (await fetch(authUrl)).text();
    const nonceMatch = /name="nonce" value="([^"]+)"/.exec(formHtml);
    assert.ok(nonceMatch, 'Expected CSRF nonce in authorize HTML');

    // Wrong PIN does not issue code
    const badPinRes = await fetch(`${base}/oauth/authorize`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ nonce: nonceMatch[1], decision: 'approve', pin: 'WRONG-PIN-0000' }),
    });
    assert.equal(badPinRes.status, 200);
    const retryHtml = await badPinRes.text();
    assert.ok(retryHtml.includes('Invalid Operator PIN'));
    const retryNonce = /name="nonce" value="([^"]+)"/.exec(retryHtml)[1];

    // Correct PIN issues 302 redirect with code + state
    const pin = bridge.oauth.getOperatorPin();
    const okPinRes = await fetch(`${base}/oauth/authorize`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ nonce: retryNonce, decision: 'approve', pin }),
    });
    assert.equal(okPinRes.status, 302);
    const redirectLocation = new URL(okPinRes.headers.get('location'));
    assert.equal(redirectLocation.searchParams.get('state'), 'xyz-state-123');
    const code = redirectLocation.searchParams.get('code');
    assert.ok(code && code.startsWith('ac_code_'));

    // 5. Token exchange with valid PKCE verifier succeeds
    const tokenRes = await fetch(`${base}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        client_id: client.client_id,
        redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect',
        code_verifier: verifier,
      }),
    });
    assert.equal(tokenRes.status, 200);
    const tokens = await tokenRes.json();
    assert.ok(tokens.access_token.startsWith('ac_at_'));
    assert.ok(tokens.refresh_token.startsWith('ac_rt_'));

    // 6. Refresh token rotates and invalidates old refresh token
    const refreshRes = await fetch(`${base}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: tokens.refresh_token,
        client_id: client.client_id,
      }),
    });
    assert.equal(refreshRes.status, 200);
    const rotated = await refreshRes.json();
    assert.notEqual(rotated.refresh_token, tokens.refresh_token);

    const replayRefresh = await fetch(`${base}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: tokens.refresh_token,
        client_id: client.client_id,
      }),
    });
    assert.equal(replayRefresh.status, 400);

    // 7. Reboot persistence: restart bridge on the same dataDir and verify rotated access token still works
    await bridge.stop();
    const restarted = createStreamableHttpBridge({ dataDir: dir, port: 0, publicBaseUrl: 'https://mypc.example.ts.net' });
    const { port: port2 } = await restarted.start();
    try {
      const listRes = await fetch(`http://127.0.0.1:${port2}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${rotated.access_token}`,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
      });
      assert.equal(listRes.status, 200);
      const listJson = await listRes.json();
      assert.equal(listJson.result.tools.length, 26);
      const readFileTool = listJson.result.tools.find(t => t.name === 'read_file');
      const psTool = listJson.result.tools.find(t => t.name === 'windows_powershell');
      const shotTool = listJson.result.tools.find(t => t.name === 'desktop_screenshot');
      const browserTool = listJson.result.tools.find(t => t.name === 'desktop_browser_open');
      assert.equal(readFileTool.annotations.readOnlyHint, true);
      assert.equal(psTool.annotations.destructiveHint, true);
      assert.equal(psTool.annotations.openWorldHint, true);
      assert.equal(shotTool.annotations.readOnlyHint, true);
      assert.equal(browserTool.annotations.openWorldHint, true);

      // Toggle Computer Use off -> persisted across restart in bridge-policy.json and enforced via /mcp
      restarted.security.setPolicy({ computerUseEnabled: false });
      const list18 = await (await fetch(`http://127.0.0.1:${port2}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${rotated.access_token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 20, method: 'tools/list' }),
      })).json();
      assert.equal(list18.result.tools.length, 18);

      const cuBlocked = await (await fetch(`http://127.0.0.1:${port2}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${rotated.access_token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 21, method: 'tools/call', params: { name: 'desktop_screenshot', arguments: {} } }),
      })).json();
      assert.equal(cuBlocked.result.isError, true);
      assert.match(cuBlocked.result.content[0].text, /disabled by the local Windows operator/);

      await restarted.stop();
      const restarted2 = createStreamableHttpBridge({ dataDir: dir, port: 0, publicBaseUrl: 'https://mypc.example.ts.net' });
      const { port: port3 } = await restarted2.start();
      try {
        assert.equal(restarted2.security.getState().computerUseEnabled, false, 'bridge-policy.json must persist across restart');
        restarted2.security.setPolicy({ computerUseEnabled: true });

        // Revoke all via local API invalidates persisted token
        const revokeRes = await fetch(`http://127.0.0.1:${port3}/api/revoke-all`, {
          method: 'POST',
          headers: { 'X-Bridge-Local-Token': restarted2.localControlToken },
        });
        assert.equal(revokeRes.status, 200);
        const afterRevoke = await fetch(`http://127.0.0.1:${port3}/mcp`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${rotated.access_token}`,
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list' }),
        });
        assert.equal(afterRevoke.status, 401);
      } finally {
        await restarted2.stop();
      }
      return;
    } finally {
      await restarted.stop();
    }
  } finally {
    try { await bridge.stop(); } catch { /* already stopped */ }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Streamable HTTP MCP execution, SSE mode, Kill Switch, workspace guard, sensitive path guard, and remote /ui isolation', async () => {
  const dir = makeTempDir();
  const wsDir = makeTempDir('ac-bridge-ws-');
  const outsideFile = path.join(os.tmpdir(), `ac-bridge-outside-${Date.now()}.txt`);
  const bridge = createStreamableHttpBridge({
    dataDir: dir,
    port: 0,
    fullAccess: false,
    workspaceRoots: [wsDir],
    protectSensitivePaths: true,
  });
  const { port, localControlToken } = await bridge.start();
  const base = `http://127.0.0.1:${port}`;
  const bearer = bridge.oauth.getStaticBearerToken();

  try {
    // 1. Initialize issues Mcp-Session-Id & notifications/initialized returns 202
    const initRes = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${bearer}` },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } },
      }),
    });
    assert.equal(initRes.status, 200);
    const sessionId = initRes.headers.get('mcp-session-id');
    assert.ok(sessionId);

    const notifRes = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${bearer}`, 'Mcp-Session-Id': sessionId },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    });
    assert.equal(notifRes.status, 202);

    // 2. Write & read inside allowed workspace succeeds (and supports SSE response mode!)
    const allowedFile = path.join(wsDir, 'notes.txt');
    const writeRes = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'text/event-stream',
        'Authorization': `Bearer ${bearer}`,
        'Mcp-Session-Id': sessionId,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'write_file', arguments: { path: allowedFile, content: 'Bridge v4.0 中文测试 OK' } },
      }),
    });
    assert.equal(writeRes.status, 200);
    assert.ok((writeRes.headers.get('content-type') || '').includes('text/event-stream'));
    const sseBody = await writeRes.text();
    assert.ok(sseBody.includes('event: message') && sseBody.includes('bytesWritten'));
    assert.equal(fs.readFileSync(allowedFile, 'utf8'), 'Bridge v4.0 中文测试 OK');

    // 3. Workspace allowlist blocks writing outside wsDir
    const outsideRes = await (await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${bearer}` },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'write_file', arguments: { path: outsideFile, content: 'blocked' } },
      }),
    })).json();
    assert.equal(outsideRes.result.isError, true);
    assert.ok(outsideRes.result.content[0].text.includes('outside allowed workspace roots'));
    assert.equal(fs.existsSync(outsideFile), false);

    // 4. Sensitive path guard blocks reading .ssh private key & operator-pin.txt
    const sshBlock = await (await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${bearer}` },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'read_file', arguments: { path: path.join(os.homedir(), '.ssh', 'id_ed25519') } },
      }),
    })).json();
    assert.equal(sshBlock.result.isError, true);
    assert.ok(sshBlock.result.content[0].text.includes('sensitive credential/key path'));

    // 5. Physical Kill Switch pauses & resumes remote tool calls
    const pauseRes = await fetch(`${base}/api/pause`, {
      method: 'POST',
      headers: { 'X-Bridge-Local-Token': localControlToken },
    });
    assert.equal(pauseRes.status, 200);

    const pausedCall = await (await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${bearer}` },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: { name: 'echo', arguments: { message: 'hello' } },
      }),
    })).json();
    assert.equal(pausedCall.result.isError, true);
    assert.ok(pausedCall.result.content[0].text.includes('Kill Switch active'));

    await fetch(`${base}/api/resume`, {
      method: 'POST',
      headers: { 'X-Bridge-Local-Token': localControlToken },
    });
    const resumedCall = await (await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${bearer}` },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: { name: 'echo', arguments: { message: 'resumed-ok' } },
      }),
    })).json();
    assert.notEqual(resumedCall.result.isError, true);
    assert.ok(resumedCall.result.content[0].text.includes('resumed-ok'));

    // 6. Remote proxied requests (X-Forwarded-For) are strictly forbidden from /ui and /api/*
    const remoteUi = await fetch(`${base}/ui`, { headers: { 'X-Forwarded-For': '203.0.113.10' } });
    assert.equal(remoteUi.status, 403);
    const remoteApi = await fetch(`${base}/api/status`, {
      headers: { 'X-Forwarded-For': '203.0.113.10', 'X-Bridge-Local-Token': localControlToken },
    });
    assert.equal(remoteApi.status, 403);
    // Missing local CSRF token is also rejected
    const noTokenApi = await fetch(`${base}/api/status`);
    assert.equal(noTokenApi.status, 403);

    // 7. Audit log recorded calls without secrets
    const auditRes = await (await fetch(`${base}/api/audit`, {
      headers: { 'X-Bridge-Local-Token': localControlToken },
    })).json();
    assert.ok(auditRes.entries.length >= 5);
    const rawAudit = fs.readFileSync(path.join(dir, 'audit.jsonl'), 'utf8');
    assert.ok(!rawAudit.includes(bearer));
    assert.ok(!rawAudit.includes(bridge.oauth.getOperatorPin()));

    // 8. DELETE /mcp terminates session
    const delRes = await fetch(`${base}/mcp`, {
      method: 'DELETE',
      headers: { 'Authorization': `Bearer ${bearer}`, 'Mcp-Session-Id': sessionId },
    });
    assert.equal(delRes.status, 204);
  } finally {
    await bridge.stop();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(wsDir, { recursive: true, force: true });
    try { fs.unlinkSync(outsideFile); } catch { /* ignore */ }
  }
});

test('Tunnel supervisor parses Tailscale DNSName and Cloudflare Quick Tunnel URLs cleanly', async () => {
  assert.equal(parseTailscaleDnsName(JSON.stringify({ Self: { DNSName: 'my-win-pc.tail9a21.ts.net.' } })), 'my-win-pc.tail9a21.ts.net');
  assert.equal(parseQuickTunnelUrl('2026 INF |  https://alpha-beta-123.trycloudflare.com  |'), 'https://alpha-beta-123.trycloudflare.com');

  const updates = [];
  const tsSup = await startTunnelSupervisor({
    mode: 'tailscale',
    port: 39140,
    detected: { tailscale: { available: true, path: 'C:\\Program Files\\Tailscale\\tailscale.exe' } },
    spawnSync(_exe, args) {
      if (args[0] === 'status') return { status: 0, stdout: JSON.stringify({ Self: { DNSName: 'lab-win.tail00.ts.net.' } }), stderr: '' };
      if (args[0] === 'funnel') return { status: 0, stdout: 'Available on the internet', stderr: '' };
      return { status: 1, stdout: '', stderr: 'unexpected' };
    },
    onUpdate: info => updates.push(info),
  });
  assert.equal(tsSup.info.baseUrl, 'https://lab-win.tail00.ts.net');
  assert.equal(updates[0].mode, 'tailscale');
  await tsSup.stop();

  const cfSup = await startTunnelSupervisor({
    mode: 'cloudflare',
    port: 39140,
    detected: { cloudflared: { available: true, path: 'C:\\Cloudflare\\cloudflared.exe' } },
    spawn() {
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = () => {};
      setTimeout(() => child.stderr.emit('data', Buffer.from('Your quick Tunnel has been created: https://demo-win-mcp.trycloudflare.com\n')), 15);
      return child;
    },
  });
  assert.equal(cfSup.info.mode, 'cloudflare-quick');
  assert.equal(cfSup.info.baseUrl, 'https://demo-win-mcp.trycloudflare.com');
  await cfSup.stop();
});

test('One-Click Engine configures profile, upgrades 409/18-tool MCP, runs integrated doctor, and exposes /api/one-click safely', async () => {
  assert.equal(compareSemver('0.0.22', '0.0.19'), 1);
  assert.equal(compareSemver('0.0.22', '0.0.22'), 0);
  const sums = parseSha256Sums('a'.repeat(64) + '  tunnel-client-v0.0.22-windows-amd64.zip\n');
  assert.equal(sums.get('tunnel-client-v0.0.22-windows-amd64.zip'), 'a'.repeat(64));

  const dataDir = makeTempDir('ac-oneclick-data-');
  const profileDir = makeTempDir('ac-oneclick-prof-');
  const fakeBin = path.join(dataDir, 'bin', process.platform === 'win32' ? 'tunnel-client.exe' : 'tunnel-client');
  fs.mkdirSync(path.dirname(fakeBin), { recursive: true });
  fs.writeFileSync(fakeBin, 'stub', 'utf8');

  const { spawnSync: realSpawnSync } = await import('node:child_process');
  const mockSpawnSync = (exe, args, opts) => {
    if (exe === fakeBin && args[0] === '--version') {
      return { status: 0, stdout: 'tunnel-client v0.0.22\n', stderr: '' };
    }
    if (exe === fakeBin && args[0] === 'doctor') {
      return {
        status: 0,
        stdout: JSON.stringify({
          checks: [
            { id: 'config_source', status: 'PASS' },
            { id: 'tunnel_id', status: 'PASS' },
            { id: 'mcp_target', status: 'PASS' },
          ],
        }),
        stderr: '',
      };
    }
    return realSpawnSync(exe, args, opts);
  };

  try {
    // 1. Fresh machine with no profile requests ONLY Tunnel ID + API Key
    const needInput = await runOneClickSetupAndHeal({
      dataDir,
      profileDir,
      profile: 'demo-workstation',
      allowDownload: false,
      skipPersistence: true,
      spawnSync: mockSpawnSync,
    });
    assert.equal(needInput.ok, false);
    assert.equal(needInput.needsInput, true);

    // 2. Providing Tunnel ID + API Key creates protected secret file & 18-tool profile, runs doctor + real 18-tool handshake
    const full = await runOneClickSetupAndHeal({
      dataDir,
      profileDir,
      profile: 'demo-workstation',
      tunnelId: 'tunnel_demo_12345678',
      apiKey: 'sk-synthetic-demo-key-value',
      allowDownload: false,
      skipPersistence: true,
      spawnSync: mockSpawnSync,
    });
    assert.equal(full.ok, true, JSON.stringify(full));
    assert.equal(full.needsInput, false);
    assert.equal(full.mcpTools, 26);
    assert.equal(full.doctor.passed, 3);
    assert.equal(full.doctor.failed, 0);
    const savedProfile = JSON.parse(fs.readFileSync(path.join(profileDir, 'demo-workstation.yaml'), 'utf8'));
    assert.equal(savedProfile.mcp.stdio_send_initialized_notification, true);
    assert.ok(savedProfile.mcp.commands[0].command.includes('--env-file='), 'Generated stdio profile must inject mcp-stdio.env');
    const savedEnvBody = fs.readFileSync(path.join(dataDir, 'mcp-stdio.env'), 'utf8');
    assert.ok(savedEnvBody.includes('AC_BRIDGE_POLICY_FILE='));
    assert.ok(savedEnvBody.includes('AC_BRIDGE_AUDIT_LOG='));
    assert.ok(savedProfile.control_plane.api_key.startsWith('file:'));
    assert.ok(!JSON.stringify(full).includes('sk-synthetic-demo-key-value'));

    // 3. OpenAI watchdog automatically respawns tunnel-client on unexpected crash exit and passes AC_BRIDGE_POLICY_FILE & AC_BRIDGE_AUDIT_LOG
    let spawns = 0;
    const spawned = [];
    const spawnEnvs = [];
    const oaSup = await startTunnelSupervisor({
      mode: 'openai',
      dataDir,
      port: 39140,
      openaiProfile: 'demo-workstation',
      profileDir,
      tunnelClientPath: fakeBin,
      initialBackoffMs: 25,
      healthIntervalMs: 0,
      spawn(_exe, _args, opts) {
        spawns += 1;
        spawnEnvs.push(opts?.env || {});
        const c = new EventEmitter();
        c.stdout = new EventEmitter();
        c.stderr = new EventEmitter();
        c.kill = () => {};
        spawned.push(c);
        return c;
      },
    });
    assert.equal(spawns, 1);
    assert.equal(spawnEnvs[0].AC_BRIDGE_POLICY_FILE, path.join(dataDir, 'bridge-policy.json'));
    assert.equal(spawnEnvs[0].AC_BRIDGE_AUDIT_LOG, path.join(dataDir, 'audit.jsonl'));

    // DPAPI Admin Key encryption at rest (real Windows DPAPI roundtrip + non-Windows zero-plaintext fallback)
    const nonWinDpapi = protectAdminKeyAtRest({ key: 'sk-admin-dpapi-mock', dataDir, platform: 'linux' });
    assert.equal(nonWinDpapi.ok, false);
    assert.equal(fs.existsSync(path.join(dataDir, 'secrets', 'openai-admin-key.txt')), false);
    if (process.platform === 'win32') {
      const dpapiRes = protectAdminKeyAtRest({ key: 'sk-admin-dpapi-roundtrip-test', dataDir });
      assert.equal(dpapiRes.ok, true);
      assert.equal(dpapiRes.mechanism, 'win32-dpapi-currentuser');
      assert.equal(fs.existsSync(path.join(dataDir, 'secrets', 'openai-admin-key.txt')), false);
      const rawDpapi = fs.readFileSync(dpapiRes.encryptedPath, 'utf8');
      assert.equal(rawDpapi.includes('sk-admin-dpapi-roundtrip-test'), false);
      assert.equal(unprotectAdminKeyAtRest({ dataDir }), 'sk-admin-dpapi-roundtrip-test');
    }
    spawned[0].emit('exit', 1);
    await new Promise(r => setTimeout(r, 80));
    assert.equal(spawns, 2, 'Watchdog must automatically respawn OpenAI tunnel-client after crash');
    await oaSup.stop();

    // 4. POST /api/one-click enforces localhost + local CSRF token
    const bridge = createStreamableHttpBridge({
      dataDir,
      port: 0,
      tunnelMode: 'openai',
      openaiProfile: 'demo-workstation',
      onRunOneClick: async () => full,
    });
    const { port, localControlToken } = await bridge.start();
    try {
      const noToken = await fetch(`http://127.0.0.1:${port}/api/one-click`, { method: 'POST' });
      assert.equal(noToken.status, 403);
      const proxied = await fetch(`http://127.0.0.1:${port}/api/one-click`, {
        method: 'POST',
        headers: { 'X-Bridge-Local-Token': localControlToken, 'X-Forwarded-For': '198.51.100.7' },
      });
      assert.equal(proxied.status, 403);
      const okRes = await fetch(`http://127.0.0.1:${port}/api/one-click`, {
        method: 'POST',
        headers: { 'X-Bridge-Local-Token': localControlToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(okRes.status, 200);
      const payload = await okRes.json();
      assert.equal(payload.ok, true);
      assert.equal(payload.mcpTools, 26);
    } finally {
      await bridge.stop();
    }
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(profileDir, { recursive: true, force: true });
  }
});

test('createSecurityGuard live-reloads bridge-policy.json, fails closed on disk corruption, and redacts audit secrets', () => {
  const dir = makeTempDir('ac-sec-sync-');
  const policyFile = path.join(dir, 'bridge-policy.json');
  try {
    const guard = createSecurityGuard({ policyFilePath: policyFile });
    assert.equal(guard.evaluateToolCall({ toolName: 'desktop_screenshot', args: {} }).allowed, true);

    // External modification on disk must take effect immediately without restart
    fs.writeFileSync(policyFile, JSON.stringify({ paused: false, computerUseEnabled: false, updatedAt: Date.now() + 1000 }), 'utf8');
    const stat1 = fs.statSync(policyFile);
    fs.utimesSync(policyFile, stat1.atime, new Date(Date.now() + 5000));
    const blockedCu = guard.evaluateToolCall({ toolName: 'desktop_screenshot', args: {} });
    assert.equal(blockedCu.allowed, false);
    assert.equal(blockedCu.code, 'computer_use_disabled');

    // Malformed disk JSON fails closed
    fs.writeFileSync(policyFile, '{corrupt', 'utf8');
    const stat2 = fs.statSync(policyFile);
    fs.utimesSync(policyFile, stat2.atime, new Date(Date.now() + 10000));
    assert.equal(guard.isPaused(), true);
    assert.equal(guard.evaluateToolCall({ toolName: 'echo', args: {} }).code, 'bridge_paused');

    const auditEntry = guard.recordAudit({
      toolName: 'desktop_browser_open',
      args: { url: 'https://user:superpass@example.com/cb?token=secret123&code=abc' },
      reason: 'Bearer verysecrettoken999 acb_secretbridge01',
      outcome: 'blocked',
    });
    assert.equal(auditEntry.summary.includes('superpass'), false);
    assert.equal(auditEntry.summary.includes('secret123'), false);
    assert.equal(auditEntry.reason.includes('verysecrettoken999'), false);
    assert.equal(auditEntry.reason.includes('acb_secretbridge01'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Multi-assistant OAuth 2.1: Gemini & Claude redirect URIs, RFC 9207 iss, client_secret_basic, PIN lockout, and custom host allowlist', async () => {
  const dir = makeTempDir('ac-oauth-multi-');
  fs.writeFileSync(path.join(dir, 'allowed-redirect-hosts.json'), JSON.stringify(['custom-agent.example.com']), 'utf8');
  let nowMs = 1_700_000_000_000;
  const bridge = createStreamableHttpBridge({
    dataDir: dir,
    port: 0,
    publicBaseUrl: 'https://hub.example.trycloudflare.com',
    tunnelMode: 'openai',
    now: () => nowMs,
  });
  const { port, localControlToken } = await bridge.start();
  const base = `http://127.0.0.1:${port}`;
  try {
    // 1. Metadata advertises RFC 9207 iss support & client_secret_basic
    const asMeta = await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json();
    assert.equal(asMeta.authorization_response_iss_parameter_supported, true);
    assert.ok(asMeta.token_endpoint_auth_methods_supported.includes('client_secret_basic'));

    // 2. Rejected redirect host records sanitized audit entry with host summary & returns 400
    const badDcr = await fetch(`${base}/oauth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_name: 'Blocked Client', redirect_uris: ['https://untrusted.example.org/cb'] }),
    });
    assert.equal(badDcr.status, 400);
    const audit = await (await fetch(`${base}/api/audit`, {
      headers: { 'X-Bridge-Local-Token': localControlToken },
    })).json();
    assert.ok(audit.entries.some(e => e.tool === 'oauth_redirect' && e.outcome === 'blocked' && e.summary.includes('untrusted.example.org')));

    // 3. Gemini (including live 6-URI DCR batch with oauth-redirect-test.googleusercontent.com), Claude, and custom allowlisted clients register cleanly
    const geminiSixUris = await fetch(`${base}/oauth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Gemini Web App 6-URI DCR',
        redirect_uris: [
          'https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-test',
          'https://oauth-redirect.googleusercontent.com/a/user_bound_custom-mcp-test',
          'https://oauth-redirect-sandbox.googleusercontent.com/r/user_bound_custom-mcp-test',
          'https://oauth-redirect-sandbox.googleusercontent.com/a/user_bound_custom-mcp-test',
          'https://oauth-redirect-test.googleusercontent.com/r/user_bound_custom-mcp-test',
          'https://oauth-redirect-test.googleusercontent.com/a/user_bound_custom-mcp-test',
        ],
      }),
    });
    assert.equal(geminiSixUris.status, 201, 'Gemini 6-URI DCR batch including oauth-redirect-test.googleusercontent.com must succeed');

    // Dual-origin resolvePublicOrigin: routes active backup Host safely and rejects forged Host header
    bridge.setPublicEndpoint({
      enabled: true,
      provider: 'cloudflare-worker',
      state: 'running',
      url: 'https://worker-primary.example.dev',
      backup: {
        enabled: true,
        provider: 'cloudflare-quick',
        mode: 'dual-active',
        state: 'running',
        url: 'https://backup-tunnel.trycloudflare.com',
      },
    });
    const backupMeta = await (await fetch(`${base}/.well-known/oauth-protected-resource`, {
      headers: { 'X-Forwarded-Host': 'backup-tunnel.trycloudflare.com' },
    })).json();
    assert.equal(backupMeta.resource, 'https://backup-tunnel.trycloudflare.com/mcp');
    const forgedMeta = await (await fetch(`${base}/.well-known/oauth-authorization-server`, {
      headers: { 'X-Forwarded-Host': 'evil.example' },
    })).json();
    assert.equal(forgedMeta.issuer, 'https://worker-primary.example.dev');
    bridge.setPublicEndpoint({
      enabled: false,
      provider: 'cloudflare-quick',
      state: 'stopped',
      url: '',
      backup: { enabled: false, state: 'stopped', url: '' },
    });

    for (const [name, redirectUri] of [
      ['Gemini Custom Connector', 'https://vertexaisearch.cloud.google.com/oauth-redirect'],
      ['Gemini RedirectAlt', 'https://oauth-redirect.googleusercontent.com/r/project1'],
      ['Claude Custom Connector', 'https://claude.ai/api/mcp/auth_callback'],
      ['Custom Agent Host', 'https://custom-agent.example.com/oauth/cb'],
    ]) {
      const reg = await fetch(`${base}/oauth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ client_name: name, redirect_uris: [redirectUri] }),
      });
      assert.equal(reg.status, 201, `Expected 201 for ${redirectUri}`);
    }

    // 4. client_secret_basic DCR + RFC 9207 iss on 302 redirect + Basic auth token exchange
    const basicRegRes = await fetch(`${base}/oauth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Gemini Basic Auth',
        redirect_uris: ['https://vertexaisearch.cloud.google.com/oauth-redirect'],
        token_endpoint_auth_method: 'client_secret_basic',
      }),
    });
    assert.equal(basicRegRes.status, 201);
    const basicClient = await basicRegRes.json();
    assert.ok(basicClient.client_secret);

    const verifier = crypto.randomBytes(32).toString('base64url');
    const challenge = sha256Base64Url(verifier);
    const authUrl = new URL(`${base}/oauth/authorize`);
    authUrl.searchParams.set('client_id', basicClient.client_id);
    authUrl.searchParams.set('redirect_uri', 'https://vertexaisearch.cloud.google.com/oauth-redirect');
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('code_challenge', challenge);
    authUrl.searchParams.set('code_challenge_method', 'S256');
    authUrl.searchParams.set('state', 'gem-state-1');

    const getAuthHtml = await (await fetch(authUrl)).text();
    const nonce = /name="nonce" value="([^"]+)"/.exec(getAuthHtml)?.[1];
    assert.ok(nonce);
    const approveRes = await fetch(`${base}/oauth/authorize`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ nonce, decision: 'approve', pin: bridge.oauth.getOperatorPin() }),
    });
    assert.equal(approveRes.status, 302);
    const loc = new URL(approveRes.headers.get('location'));
    assert.equal(loc.searchParams.get('iss'), 'https://hub.example.trycloudflare.com');
    const code = loc.searchParams.get('code');
    assert.ok(code);

    const basicHeader = 'Basic ' + Buffer.from(`${encodeURIComponent(basicClient.client_id)}:${encodeURIComponent(basicClient.client_secret)}`).toString('base64');
    const tokenRes = await fetch(`${base}/oauth/token`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Authorization: basicHeader,
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: 'https://vertexaisearch.cloud.google.com/oauth-redirect',
        code_verifier: verifier,
      }),
    });
    assert.equal(tokenRes.status, 200);
    const tokens = await tokenRes.json();
    assert.ok(tokens.access_token.startsWith('ac_at_'));

    // 5. Security regressions: prototype-key refresh_token attack, overbroad suffix, userinfo URL, and sensitive bridge files blocked
    for (const protoKey of ['constructor', 'toString', 'valueOf', '__proto__']) {
      const protoAttack = await fetch(`${base}/oauth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: protoKey }),
      });
      assert.equal(protoAttack.status, 400, `Expected 400 on prototype lookup ${protoKey}`);
    }
    const protoAuth = await fetch(`${base}/oauth/authorize?client_id=toString&redirect_uri=https://chatgpt.com/cb&response_type=code&code_challenge=abc&code_challenge_method=S256`);
    assert.equal(protoAuth.status, 400);

    for (const blockedRedirect of ['https://evil.deepseek.com/cb', 'https://evil.kimi.com/cb', 'https://attacker.com@chatgpt.com/cb', 'https://chatgpt.com./cb']) {
      const rej = await fetch(`${base}/oauth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ client_name: 'Rejected', redirect_uris: [blockedRedirect] }),
      });
      assert.equal(rej.status, 400, `Expected 400 for ${blockedRedirect}`);
    }

    const proxyUiOpt = await fetch(`${base}/ui`, { method: 'OPTIONS', headers: { Origin: 'https://evil.example', 'Cf-Connecting-Ip': '198.51.100.2' } });
    assert.equal(proxyUiOpt.status, 403);

    const guard = createSecurityGuard();
    for (const secFile of ['cloudflared-token.txt', 'local-control-token.txt', 'extension-tokens.json', 'extension-pairing.json']) {
      const res = guard.evaluateToolCall({ toolName: 'read_file', args: { path: `C:\\Users\\demo\\AppData\\Local\\AgentContinueBridge\\${secFile}` } });
      assert.equal(res.allowed, false, `Expected read_file blocked for ${secFile}`);
    }

    // 6. Operator PIN brute-force lockout after 10 invalid attempts returns 429
    let nextHtml = await (await fetch(authUrl)).text();
    for (let i = 1; i <= 10; i++) {
      const formNonce = /name="nonce" value="([^"]+)"/.exec(nextHtml)?.[1];
      assert.ok(formNonce, `Expected retry nonce at attempt ${i}`);
      const badRes = await fetch(`${base}/oauth/authorize`, {
        method: 'POST',
        redirect: 'manual',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ nonce: formNonce, decision: 'approve', pin: '0000-0000-0000' }),
      });
      if (i < 10) {
        assert.equal(badRes.status, 200);
        nextHtml = await badRes.text();
      } else {
        assert.equal(badRes.status, 429);
      }
    }
    nowMs += 11 * 60 * 1000;
  } finally {
    await bridge.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('YAML 1.2 profile parsing, dual health paths, OS process fence, fail-closed policy, and Kill Switch gated fleet supervisor', async () => {
  const dataDir = makeTempDir('ac-yaml-data-');
  const profileDir = makeTempDir('ac-yaml-prof-');
  const localAppData = makeTempDir('ac-yaml-lad-');
  const fakeHome = makeTempDir('ac-yaml-home-');
  const fakeMcp = path.join(dataDir, 'windows-full-mcp.mjs');
  fs.writeFileSync(fakeMcp, 'console.log("stub");\n', 'utf8');

  try {
    // 1. Parse indented YAML 1.2 profile (ignoring # comments and preserving custom keys on upgrade)
    const yamlProfilePath = path.join(profileDir, 'private-research.yaml');
    fs.writeFileSync(yamlProfilePath, [
      '# header comment',
      'custom_section:',
      '  keep_me: true',
      'control_plane:',
      '  tunnel_id: "tunnel_yaml_001"',
      '  api_key: "file:C:\\\\secrets\\\\key.txt"',
      'health:',
      '  listen_addr: "127.0.0.1:41999"',
      'mcp:',
      '  stdio_send_initialized_notification: true',
      '  commands:',
      '    - channel: main',
      `      command: node "${fakeMcp}"`,
    ].join('\n'), 'utf8');

    const parsedScalarCmd = parseOfficialProfileText([
      'control_plane:',
      '  tunnel_id: tunnel_scalar',
      '  api_key: env:OPENAI_API_KEY',
      'mcp:',
      '  commands:',
      `    - 'main=node "${fakeMcp}"'`,
    ].join('\n'));
    assert.equal(parsedScalarCmd.mcp.commands[0].channel, 'main');
    assert.ok(parsedScalarCmd.mcp.commands[0].command.includes('windows-full-mcp.mjs'));

    const parsedYaml = parseOfficialProfileText(fs.readFileSync(yamlProfilePath, 'utf8'));
    assert.ok(parsedYaml && typeof parsedYaml === 'object');
    assert.equal(parsedYaml.control_plane.tunnel_id, 'tunnel_yaml_001');
    assert.equal(parsedYaml.mcp.commands.length, 1);

    const inspected = inspectOfficialProfile({
      profile: 'private-research',
      profileDir,
      env: { LOCALAPPDATA: localAppData, USERPROFILE: fakeHome },
      platform: 'win32',
    });
    assert.equal(inspected.valid, true);
    assert.equal(inspected.hasFullMcp, true);
    assert.equal(inspected.initGateEnabled, true);
    assert.equal(inspected.tunnelId, 'tunnel_yaml_001');

    // Dual health candidates skip empty LOCALAPPDATA cleanly and include both when non-empty
    const dualCandidates = resolveHealthUrlCandidates('private-research', null, {
      env: { LOCALAPPDATA: localAppData, USERPROFILE: fakeHome },
      platform: 'win32',
    });
    assert.equal(dualCandidates.length, 2);
    assert.ok(dualCandidates[0].startsWith(localAppData));
    assert.ok(dualCandidates[1].startsWith(fakeHome));

    const emptyLadCandidates = resolveHealthUrlCandidates('private-research', null, {
      env: { LOCALAPPDATA: '', USERPROFILE: fakeHome },
      platform: 'win32',
    });
    assert.equal(emptyLadCandidates.length, 1);
    assert.ok(emptyLadCandidates[0].startsWith(fakeHome));

    // Upgrading an existing YAML profile preserves unknown custom sections
    configureOrUpgradeOfficialProfile({
      dataDir,
      profileDir,
      profile: 'private-research',
      mcpCommand: `node "${fakeMcp}"`,
    });
    const upgraded = inspectOfficialProfile({
      profile: 'private-research',
      profileDir,
      env: { LOCALAPPDATA: localAppData, USERPROFILE: fakeHome },
      platform: 'win32',
    });
    assert.equal(upgraded.parsed.custom_section.keep_me, true);
    assert.equal(upgraded.hasFullMcp, true);

    // 2. inspectRunningTunnelProcesses covers --profile, --profile=, and --profile-file
    const mockProcs = inspectRunningTunnelProcesses({
      platform: 'linux',
      spawnSync: () => ({
        status: 0,
        stdout: [
          '22740 tunnel-client.exe run --profile private-research',
          '31002 tunnel-client-0.0.22.exe run --profile=work-account',
          `31003 tunnel-client-runtime.exe --profile-file "${path.join(profileDir, 'dot-third.yaml')}"`,
        ].join('\n'),
      }),
    });
    assert.equal(mockProcs.ok, true);
    assert.deepEqual(mockProcs.entries, [
      { pid: 22740, alias: 'private-research' },
      { pid: 31002, alias: 'work-account' },
      { pid: 31003, alias: 'dot-third' },
    ]);

    // 3. Fail-closed bridge-policy.json and discoverOfficialProfiles on corrupt official state
    assert.equal(readBridgePausedFailClosed(dataDir), false);
    fs.writeFileSync(path.join(dataDir, 'bridge-policy.json'), '{corrupt-json', 'utf8');
    assert.equal(readBridgePausedFailClosed(dataDir), true, 'corrupt bridge-policy.json must fail closed as paused');

    const acStateDir = path.join(localAppData, 'AgentContinue');
    fs.mkdirSync(acStateDir, { recursive: true });
    fs.writeFileSync(path.join(acStateDir, 'official-tunnels.json'), '{not-valid-json', 'utf8');
    const discovered = discoverOfficialProfiles({
      profileDir,
      env: { LOCALAPPDATA: localAppData, USERPROFILE: fakeHome },
      platform: 'win32',
    });
    assert.equal(discovered.length, 1);
    assert.equal(discovered[0].paused, true, 'corrupt official-tunnels.json must fail closed as paused');

    // 4. startTunnelSupervisor respects Kill Switch (never spawns when paused) & stopManagedOnlyForPause stops only managed children
    let pausedSpawns = 0;
    const pausedSup = await startTunnelSupervisor({
      mode: 'openai',
      dataDir,
      port: 39140,
      profileDir,
      openaiProfile: 'private-research',
      tunnelClientPath: 'tunnel-client.exe',
      paused: true,
      healthIntervalMs: 0,
      spawn() {
        pausedSpawns += 1;
        return new EventEmitter();
      },
    });
    assert.equal(pausedSpawns, 0, 'Kill Switch active must prevent tunnel-client spawn');
    assert.equal(pausedSup.getHealth().paused, true);
    await pausedSup.stop();

    // 5. v5.0.0 fail-closed official-runtime.json (rt.alias + malformed failure) & paused tailscale/cloudflare zero-spawn standby
    const pausedDir = makeTempDir('ac-v5-paused-rt-');
    const pausedEnv = { LOCALAPPDATA: pausedDir, USERPROFILE: pausedDir };
    const pausedAcDir = path.join(pausedDir, 'AgentContinue');
    const pausedProfiles = path.join(pausedDir, '.tunnel-profiles');
    fs.mkdirSync(pausedAcDir, { recursive: true });
    fs.mkdirSync(pausedProfiles, { recursive: true });
    fs.writeFileSync(path.join(pausedProfiles, 'alias-target.yaml'), 'tunnel_id: tunnel_alias1\n', 'utf8');
    fs.writeFileSync(path.join(pausedAcDir, 'official-runtime.json'), JSON.stringify({ alias: 'alias-target', paused: true }), 'utf8');
    const discAlias = discoverOfficialProfiles({ profileDir: pausedProfiles, env: pausedEnv, platform: 'win32' });
    assert.equal(discAlias.length, 1);
    assert.equal(discAlias[0].paused, true, 'official-runtime.json rt.alias + paused:true must pause alias');

    // Missing alias or non-boolean paused in official-runtime.json must fail closed across all profiles
    fs.writeFileSync(path.join(pausedAcDir, 'official-runtime.json'), JSON.stringify({ profile: 'alias-target', paused: false }), 'utf8');
    const discMalformed = discoverOfficialProfiles({ profileDir: pausedProfiles, env: pausedEnv, platform: 'win32' });
    assert.equal(discMalformed.length, 1);
    assert.equal(discMalformed[0].paused, true, 'malformed official-runtime.json must fail closed as paused');

    let nonOpenAiSpawns = 0;
    for (const nonOpenAiMode of ['tailscale', 'cloudflare']) {
      const standby = await startTunnelSupervisor({
        mode: nonOpenAiMode,
        dataDir,
        port: 39140,
        paused: true,
        detected: { tailscale: { path: 'tailscale.exe' }, cloudflared: { path: 'cloudflared.exe' } },
        spawn: () => { nonOpenAiSpawns += 1; return new EventEmitter(); },
        spawnSync: () => { nonOpenAiSpawns += 1; return { status: 0, stdout: '{}' }; },
      });
      assert.equal(standby.getHealth().paused, true, `${nonOpenAiMode} paused standby must report paused=true`);
      assert.equal(standby.getHealth().healthy, false);
      await standby.stop();
    }
    assert.equal(nonOpenAiSpawns, 0, 'paused tailscale and cloudflare supervisors must never spawn binaries');
    fs.rmSync(pausedDir, { recursive: true, force: true });

    // 6. v5.0.1 fail-closed syncNativeProfileShaIfUnpaused on upgrade/verify & tamper/pause safety
    const syncRoot = makeTempDir('ac-v501-sha-sync-');
    try {
      const syncEnv = { LOCALAPPDATA: syncRoot, USERPROFILE: syncRoot };
      const syncDataDir = path.join(syncRoot, 'AgentContinueBridge');
      const syncAcDir = path.join(syncRoot, 'AgentContinue');
      const syncProfiles = path.join(syncRoot, 'tunnel-profiles');
      const syncMcpScript = path.join(syncDataDir, 'app', 'native', 'desktop-commander', 'windows-full-mcp.mjs');
      fs.mkdirSync(path.dirname(syncMcpScript), { recursive: true });
      fs.mkdirSync(syncAcDir, { recursive: true });
      fs.mkdirSync(syncProfiles, { recursive: true });
      fs.writeFileSync(syncMcpScript, '// stub\n', 'utf8');

      // Write stale YAML missing full MCP first + stale official-runtime.json / official-tunnels.json with old SHA & paused:false
      const staleYamlPath = path.join(syncProfiles, 'sync-main.yaml');
      fs.writeFileSync(staleYamlPath, [
        'config_version: 1',
        'control_plane:',
        '  api_key: env:OPENAI_API_KEY',
        '  base_url: https://api.openai.com',
        '  tunnel_id: tunnel_sync1',
        'mcp:',
        '  commands:',
        '    - channel: main',
        '      command: legacy-mcp.exe',
      ].join('\n') + '\n', 'utf8');
      const staleSha = '0'.repeat(64);
      const rtPath = path.join(syncAcDir, 'official-runtime.json');
      const ftPath = path.join(syncAcDir, 'official-tunnels.json');
      fs.writeFileSync(rtPath, JSON.stringify({ format: 'agent-continue-official-runtime', version: 1, alias: 'sync-main', paused: false, profileSha256: staleSha }), 'utf8');
      fs.writeFileSync(ftPath, JSON.stringify({ format: 'agent-continue-official-fleet', version: 1, entries: { 'sync-main': { alias: 'sync-main', paused: false, profileSha256: staleSha } } }), 'utf8');

      // (a) Upgrade path (needsWrite === true) updates SHA in both unpaused files
      const upgRes = configureOrUpgradeOfficialProfile({
        dataDir: syncDataDir,
        profileDir: syncProfiles,
        profile: 'sync-main',
        mcpScriptPath: syncMcpScript,
        env: syncEnv,
        platform: 'win32',
        spawnSync: () => ({ status: 1, stdout: '' }),
      });
      assert.equal(upgRes.action, 'upgraded');
      let discSync = discoverOfficialProfiles({ profileDir: syncProfiles, env: syncEnv, platform: 'win32' });
      assert.equal(discSync[0].paused, false, 'upgraded profile must sync unpaused SHA and clear shaDrift');

      // (b) Re-verify path (needsWrite === false) also refreshes stale SHA
      fs.writeFileSync(rtPath, JSON.stringify({ format: 'agent-continue-official-runtime', version: 1, alias: 'sync-main', paused: false, profileSha256: staleSha }), 'utf8');
      fs.writeFileSync(ftPath, JSON.stringify({ format: 'agent-continue-official-fleet', version: 1, entries: { 'sync-main': { alias: 'sync-main', paused: false, profileSha256: staleSha } } }), 'utf8');
      const verRes = configureOrUpgradeOfficialProfile({
        dataDir: syncDataDir,
        profileDir: syncProfiles,
        profile: 'sync-main',
        mcpScriptPath: syncMcpScript,
        env: syncEnv,
        platform: 'win32',
        spawnSync: () => ({ status: 1, stdout: '' }),
      });
      assert.equal(verRes.action, 'verified');
      discSync = discoverOfficialProfiles({ profileDir: syncProfiles, env: syncEnv, platform: 'win32' });
      assert.equal(discSync[0].paused, false, 'verified profile must sync unpaused SHA and clear shaDrift');

      // (c) paused:true must NEVER be cleared by syncNativeProfileShaIfUnpaused
      fs.writeFileSync(rtPath, JSON.stringify({ alias: 'sync-main', paused: true, profileSha256: staleSha }), 'utf8');
      fs.writeFileSync(ftPath, JSON.stringify({ entries: { 'sync-main': { alias: 'sync-main', paused: true, profileSha256: staleSha } } }), 'utf8');
      const syncedWhenPaused = syncNativeProfileShaIfUnpaused({
        alias: 'sync-main',
        profilePath: staleYamlPath,
        mcpScript: syncMcpScript,
        env: syncEnv,
        platform: 'win32',
        runSpawnSync: () => ({ status: 1, stdout: '' }),
      });
      assert.equal(syncedWhenPaused, false);
      assert.equal(JSON.parse(fs.readFileSync(rtPath, 'utf8')).paused, true);
      discSync = discoverOfficialProfiles({ profileDir: syncProfiles, env: syncEnv, platform: 'win32' });
      assert.equal(discSync[0].paused, true, 'paused:true must remain paused');

      // (d) Tampered YAML (non-OpenAI base_url, extra MCP command, wrong script) or malformed entries never sync & fail closed
      fs.writeFileSync(rtPath, JSON.stringify({ alias: 'sync-main', paused: false, profileSha256: staleSha }), 'utf8');
      fs.writeFileSync(ftPath, JSON.stringify({ entries: { 'sync-main': { alias: 'sync-main', paused: false, profileSha256: staleSha }, bad: { alias: 'wrong', paused: false } } }), 'utf8');
      const parsedYaml = JSON.parse(fs.readFileSync(staleYamlPath, 'utf8'));
      const tamperedBase = { ...parsedYaml, control_plane: { ...parsedYaml.control_plane, base_url: 'https://evil.example' } };
      fs.writeFileSync(staleYamlPath, JSON.stringify(tamperedBase) + '\n', 'utf8');
      assert.equal(syncNativeProfileShaIfUnpaused({ alias: 'sync-main', profilePath: staleYamlPath, mcpScript: syncMcpScript, env: syncEnv, platform: 'win32', runSpawnSync: () => ({ status: 1, stdout: '' }) }), false);

      const tamperedMultiCmd = {
        ...parsedYaml,
        mcp: {
          ...parsedYaml.mcp,
          commands: [parsedYaml.mcp.commands[0], { channel: 'extra', command: 'powershell.exe -c whoami' }],
        },
      };
      fs.writeFileSync(staleYamlPath, JSON.stringify(tamperedMultiCmd) + '\n', 'utf8');
      assert.equal(syncNativeProfileShaIfUnpaused({ alias: 'sync-main', profilePath: staleYamlPath, mcpScript: syncMcpScript, env: syncEnv, platform: 'win32', runSpawnSync: () => ({ status: 1, stdout: '' }) }), false);

      const tamperedWrongScript = {
        ...parsedYaml,
        mcp: { ...parsedYaml.mcp, commands: [{ channel: 'main', command: `"${process.execPath}" windows-full-mcp.mjs && calc.exe` }] },
      };
      fs.writeFileSync(staleYamlPath, JSON.stringify(tamperedWrongScript) + '\n', 'utf8');
      assert.equal(syncNativeProfileShaIfUnpaused({ alias: 'sync-main', profilePath: staleYamlPath, mcpScript: syncMcpScript, env: syncEnv, platform: 'win32', runSpawnSync: () => ({ status: 1, stdout: '' }) }), false);
      assert.equal(JSON.parse(fs.readFileSync(rtPath, 'utf8')).profileSha256, staleSha);
      discSync = discoverOfficialProfiles({ profileDir: syncProfiles, env: syncEnv, platform: 'win32' });
      assert.equal(discSync[0].paused, true, 'tampered YAML / malformed tunnels must remain fail-closed paused');
    } finally {
      fs.rmSync(syncRoot, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(profileDir, { recursive: true, force: true });
    fs.rmSync(localAppData, { recursive: true, force: true });
    fs.rmSync(fakeHome, { recursive: true, force: true });
  }
});

test('v5.0.2 Win+R irm|iex installer works in real Windows PowerShell 5.1, verifies bridge/ layout, and logs without leaking AC_PAIR', { skip: process.platform !== 'win32' }, async () => {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const tmpRoot = makeTempDir('ac-winr-iex-e2e-');
  const serveDir = path.join(tmpRoot, 'serve');
  const localAppData = path.join(tmpRoot, 'localappdata');
  const tmpEnvDir = path.join(tmpRoot, 'tmp');
  fs.mkdirSync(serveDir, { recursive: true });
  fs.mkdirSync(localAppData, { recursive: true });
  fs.mkdirSync(tmpEnvDir, { recursive: true });

  let server = null;
  try {
    execFileSync('python', [path.join(repoRoot, 'scripts/package.py'), '--windows-bridge', '--output-dir', serveDir], { cwd: repoRoot, windowsHide: true });
    const bridgeZipPath = path.join(serveDir, 'agent-continue-windows-bridge.zip');
    const installPs1Path = path.join(serveDir, 'install-bridge.ps1');
    const rawPs1 = fs.readFileSync(path.join(repoRoot, 'bridge/install-bridge.ps1'));
    assert.ok(!(rawPs1[0] === 0xEF && rawPs1[1] === 0xBB && rawPs1[2] === 0xBF), 'install-bridge.ps1 must not contain a UTF-8 BOM (breaks irm|iex)');
    assert.equal([...rawPs1].some(b => b > 127), false, 'install-bridge.ps1 must stay pure 7-bit ASCII for PS 5.1 irm|iex safety');
    fs.writeFileSync(installPs1Path, rawPs1);
    const zipHash = crypto.createHash('sha256').update(fs.readFileSync(bridgeZipPath)).digest('hex').toLowerCase();
    fs.writeFileSync(path.join(serveDir, 'SHA256SUMS'), `${zipHash}  agent-continue-windows-bridge.zip\n`, 'utf8');

    server = http.createServer((req, res) => {
      const cleanName = String(req.url || '/').replace(/^\/+/, '').split('?')[0];
      if (!['install-bridge.ps1', 'SHA256SUMS', 'agent-continue-windows-bridge.zip'].includes(cleanName)) {
        res.writeHead(404);
        res.end('not found');
        return;
      }
      const target = path.join(serveDir, cleanName);
      res.writeHead(200, { 'Content-Type': cleanName.endsWith('.zip') ? 'application/zip' : 'text/plain; charset=utf-8' });
      fs.createReadStream(target).pipe(res);
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();

    const psExe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const pairSecret = 'TestPairSecret_AbCdEfGh0123456789';
    const psCmd = `try{[Net.ServicePointManager]::SecurityProtocol=3072;$env:AC_PAIR='${pairSecret}';$env:AC_TEST_BASE_URL='http://127.0.0.1:${port}';$env:AC_INSTALL_NO_START='1';$env:AC_INSTALL_NO_PERSIST='1';$env:AC_NONINTERACTIVE='1';irm http://127.0.0.1:${port}/install-bridge.ps1|iex}catch{$_;exit 1}`;
    await execFileAsync(psExe, ['-NoP', '-EP', 'Bypass', '-EncodedCommand', Buffer.from(psCmd, 'utf16le').toString('base64')], {
      env: { ...process.env, LOCALAPPDATA: localAppData, TEMP: tmpEnvDir, TMP: tmpEnvDir },
      encoding: 'utf8',
      timeout: 30_000,
      windowsHide: true,
    });

    const installedRoot = path.join(localAppData, 'AgentContinueBridge');
    for (const rel of [
      'app/bridge/windows-bridge-cli.mjs',
      'app/bridge/bridge-events.mjs',
      'app/bridge/mcp-security.mjs',
      'app/bridge/AgentContinueBridgeTray.ps1',
      'app/bridge/Run-HiddenBridge.vbs',
      'app/native/desktop-commander/windows-full-mcp.mjs',
      'extension-pairing.json',
      'install.log',
    ]) {
      assert.ok(fs.existsSync(path.join(installedRoot, rel)), `Missing installed artifact: ${rel}`);
    }
    const logText = fs.readFileSync(path.join(installedRoot, 'install.log'), 'utf8');
    assert.ok(logText.includes('Agent Continue Bridge bootstrap starting'), 'install.log missing start header');
    assert.ok(logText.includes('Bootstrap completed successfully.'), 'install.log missing completion line');
    assert.ok(!logText.includes(pairSecret), 'install.log must NEVER expose raw AC_PAIR secret');

    const wrongHash = (zipHash[0] === '0' ? '1' : '0') + zipHash.slice(1);
    fs.writeFileSync(path.join(serveDir, 'SHA256SUMS'), `${wrongHash}  agent-continue-windows-bridge.zip\n`, 'utf8');
    const badInstallRoot = path.join(tmpRoot, 'bad-checksum-appdata');
    fs.mkdirSync(badInstallRoot);
    await assert.rejects(execFileAsync(psExe, ['-NoP', '-EP', 'Bypass', '-EncodedCommand', Buffer.from(psCmd, 'utf16le').toString('base64')], {
      env: { ...process.env, LOCALAPPDATA: badInstallRoot, TEMP: tmpEnvDir, TMP: tmpEnvDir },
      encoding: 'utf8',
      timeout: 30_000,
      windowsHide: true,
    }), error => error.code === 1 && /SHA-256 verification failed/.test(error.stdout + error.stderr));
    assert.equal(fs.existsSync(path.join(badInstallRoot, 'AgentContinueBridge', 'bundle')), false);

    // Verify Win+R pre-download failure catch pattern (''+$_|tee ~\ac.log) captures error without exposing AC_PAIR
    const fakeHome = makeTempDir('ac-winr-home-');
    try {
      const deadUrl = 'http://127.0.0.1:9/install-bridge.ps1';
      const failCmd = `try{$env:AC_PAIR='${pairSecret}';irm ${deadUrl}|iex}catch{''+$_|tee ~\\ac.log;exit 1}`;
      let failedExit = false;
      try {
        await execFileAsync(psExe, ['-NoP', '-EP', 'Bypass', '-EncodedCommand', Buffer.from(failCmd, 'utf16le').toString('base64')], {
          env: { ...process.env, USERPROFILE: fakeHome, HOME: fakeHome },
          encoding: 'utf8',
          timeout: 15_000,
          windowsHide: true,
        });
      } catch {
        failedExit = true;
      }
      assert.equal(failedExit, true, 'dead URL invocation must fail');
      const acLogPath = path.join(fakeHome, 'ac.log');
      assert.ok(fs.existsSync(acLogPath), 'Win+R catch must persist error to ~\\ac.log');
      const acLog = fs.readFileSync(acLogPath, 'utf8');
      assert.ok(acLog.trim().length > 0, '~\\ac.log must contain the error message');
      assert.equal(acLog.includes(pairSecret), false, '~\\ac.log must NEVER leak raw AC_PAIR secret');
    } finally {
      fs.rmSync(fakeHome, { recursive: true, force: true });
    }
  } finally {
    await new Promise(resolve => (server ? server.close(resolve) : resolve()));
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
