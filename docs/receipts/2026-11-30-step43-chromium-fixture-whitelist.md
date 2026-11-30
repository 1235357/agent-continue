# Receipt — the second 141b805..HEAD regression: the Chromium fixture whitelist, and the real-machine devices acceptance

Date: 2026-11-30, Windows 10.0.26300 x64, standard user session.
Purpose: record the root cause and fix of the `Experimental native runtime checks` failure at step 43
(`Verify Chromium startup and native port recovery`), which is a *different* regression from the step-29
PowerShell canary already covered by `2026-11-30-v3.6.4-draft-and-pin-regression.md` §3, and to record the
owner-authorized real-machine acceptance of the v3.6.4 devices page performed on this same day.

## 1. The red streak from `141b805` had two independent causes

The v3.6.4 receipt proved cause one: the replace-install commit `141b805` re-shaped the `destination_exists`
guard in `install.ps1` and broke a source-text canary (`248d6ed` re-pinned it). That receipt's statement
"Both failing runs died at step 29" was true of the runs it inspected, but later pushes on the same streak
died at a different step for a different reason:

- `native-runtime-tests.yml` runs 180–184 (through `60f23e8c`) were `completed:success`.
- Runs from `141b805f` onward were `completed:failure`; the current failing step is **step 43
  `Verify Chromium startup and native port recovery`**, discovered via the unauthenticated
  `actions/jobs/<id>` per-step `conclusion` API (check-run annotations were misleading).
- Step 43 is not part of `npm test`: the full local suite was green (1164 PASS at the time; today 2726
  PASS lines, exit 0) while step 43 was red. Only that one `node --test` command loads the *real* extension
  page inside headless Chromium.

## 2. Root cause

`6c0b00f` (task #73, the devices-page payload-drift row) added to `devices.js`:

```js
import { renderRuntimePayloadState } from './setup-payload-audit.js';
```

`windows-browser-native-startup-tests.mjs` stages the extension into a temp directory from a **hardcoded
whitelist** (`devicePageAssets` + `workerDependencies`) copied out of the repo working tree. The whitelist
never gained `setup-payload-audit.js`, so the staged `devices.js` module graph failed to parse in the real
Chromium load, `devices.js` never executed, and the `data-action=status` button stayed at its static-HTML
`disabled` default. The `pause` and `running intent` scenarios then died in
`page.locator('[data-action=status]').click({ timeout: 8000 })` with "element is not enabled".

The same class of breakage existed in `tests/device-browser-fixture.mjs` (its HTTP server 404s anything
outside its own asset set); it was synced too, although it is currently an orphan manual-debug server.
`tests/device-ui-tests.mjs` already contained `setup-payload-audit.js` in its resources set, which confirms
this whitelist-sync-miss pattern has recurred before.

A/B evidence (local, this machine):

- HEAD alone: 2 of 10 startup scenarios fail.
- HEAD + pre-`6c0b00f` `devices.js`: 10/10 pass (`/tmp/step43_oldjs.log`, OLDJS_EXIT=0) → a real regression,
  not local pollution.
- `60f23e8c1`: 10/10 pass.

## 3. Fix `51769ef` + guard `70e777f` (TDD)

- Whitelist: `devicePageAssets` gained `setup-payload-audit.js`; the copy loop stages
  `[...devicePageAssets, ...(productWorker ? workerDependencies : [])]`.
- New guard test *Windows startup fixture stages the whole extension module graph*: BFS from the staged set
  over every relative `import ... from './x';` in each staged JS file; any import not staged is listed as
  missing. It pins the *class* of bug, not one file.
- RED verified with the right failure: temporarily removing `setup-payload-audit.js` from the whitelist made
  the guard fail with exactly `devices.js imports ./setup-payload-audit.js but the fixture does not stage it`.
  (An earlier regex `/^import[^'"]*from '\.\/([^']+)'$/gm` matched nothing because imports end with `;` and
  the files are CRLF; corrected to `/^import\b[^;]*?from ['"]\.\/([^'"]+)['"];/gm` before RED was accepted.)
- A transitive-import audit over every staged file (python) found no other missing dependency:
  `admin-control.js→admin-browser.js`, `devices.js→6 files`, `device-control.js→browser-wake.js +
  native-bridge-diagnostics.js`; "MISSING: none".

Verification actually run:

- Full step-43 command (7 test files): **158 pass / 0 fail** (`/tmp/step43_fix2.log`, STEP43_FIX_EXIT=0).
- The startup file alone: 11/11 including the graph guard (`/tmp/step43_graph.log`).
- Full local regression `npm test` on the fix commits: **exit 0** (`NPM_TEST_EXIT=0`), 2726 PASS lines, 0
  failure markers.
- Commits on `origin/main`: `51769ef` (whitelist + guard + fixture sync), `70e777f` (guard extended to the
  whole module graph). CI for `70e777f` is tracked rather than assumed: the experimental workflow's push
  `paths:` filter includes this test file, so the push did trigger it.

## 4. Real-machine devices acceptance (owner-authorized, v3.6.4 installed)

The owner reloaded the v3.6.4 extension (ID `kpjgmkakklpdhjmbfahlkffgkcphebkc`) in real Chrome Dev and
authorized live testing. Driven via the browser connector plus host UI automation (the connector refuses
`chrome-extension://` navigation, so the tab was opened through the real omnibox):

- `devices.html` loads completely in the real installed extension — the module graph that broke the CI
  fixture renders in production: heading 设备, 使用已有 MCP 连接 panel, 本机 section, 运行时诊断 section.
- Existing-connection read-only panel (the user's authoritative path) shows the true state: MCP 配置 已配置,
  MCP 初始化健康 就绪, 官方隧道配置 已配置, 隧道客户端 运行中, 官方隧道健康 就绪, 设备访问 未暂停;
  the read-only check completes with 现有 MCP 与官方隧道只读检查已完成.
- The task-#73 drift row renders with real values: 安装载荷 需要升级：25/25 个文件；缺失 0；漂移 6；额外 0；
  清单不一致. This is the standalone-runtime directory only; per the standing decision the working Private
  Research MCP path was not touched, reinstalled, or migrated.
- The `data-action=status` button (the exact selector whose CI counterparts failed) is enabled, accepts the
  click, and produces the correct fail-closed feedback for a user without the optional bridge:
  无法联系原生控制桥。原因未知，不能据此判断已安装或已断开。 with 原生桥接注册/MCP 连接/手动暂停 moving
  from 尚未检查 to 未知 and 断开并暂停/重新连接 staying disabled. No device action was triggered; the check is
  read-only by contract.

Still open (unchanged by this receipt): the user-gated physical acceptance gates (#7 production revoke/adopt,
#14 natural reboot, #55 new-user physical install from the release package). A green CI and this real-machine
devices acceptance are not a new-user end-to-end acceptance.
