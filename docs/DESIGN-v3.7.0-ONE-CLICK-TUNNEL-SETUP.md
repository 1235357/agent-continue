# Design Specification: v3.7.0 One-Click New-Device Tunnel Setup, Full Current-Account Execution & Boot Self-Recovery

**Status:** Revised Draft (v2) addressing Comprehension, Criticism, and Readiness blockers  
**Base commit:** `d60b753` (`main`, `manifest.json` `3.6.7`)  
**Owner scope:** Extension UI (`setup.html`, `setup.js`, `devices.html`, `devices.js`, `i18n.js`), native MCP/tunnel runtime (`native/desktop-commander/*`, `native/bootstrap/*`), staging/packaging scripts (`scripts/*`), documentation (`docs/WINDOWS-PREVIEW-START.md`, `CHANGELOG.md`), and local/CI test suites (`tests/*`).

---

## 1. Context & Verified Diagnosis

This iteration targets one-click new-device setup and reliable Windows -> PowerShell -> OpenSSH -> Linux execution under the lightweight official-protocol architecture:
- Official OpenAI Secure MCP Tunnels (`https://api.openai.com`, `openai/tunnel-client` `v0.0.19`), ChatGPT Custom MCP Connector + in-place `Refresh`, `@wonderwhy-er/desktop-commander` `0.3.1`, and Chrome MV3 `nativeMessaging` — zero custom relays and zero paid EXE signing blockers.

Root causes verified on `d60b753`:
- **G1 — HTTP 409 `-32002 mcp_initialization_required`**: `profileDocument()` (`native/desktop-commander/profile.mjs:67-76`) and `New-AdministratorHostedDocument` (`scripts/Stage-WindowsAdministratorBundle.ps1:477-485`) omit `stdio_send_initialized_notification: true` under `mcp`. ChatGPT's stateless MCP HTTP transport rejects `tools/call` with `409 -32002` unless `tunnel-client` emits `notifications/initialized`.
- **G2 — Boot self-recovery rejects Entra ID / Microsoft-linked Windows SIDs (`S-1-12-1-...`)**: `official-startup.mjs:18`, `official-startup-runtime.mjs:56`, `official-startup-maintenance.mjs:85` (and assertions in `official-startup-runtime.test.mjs:292`, `official-startup-maintenance.test.mjs:224`) accept only `^S-1-5-...` SIDs, rejecting 8-segment Entra ID user SIDs (`S-1-12-1-<u32>-<u32>-<u32>-<u32>`).
- **G3 — Current-user home isolation hides real `~/.ssh` and user workspace paths**: `buildHostLaunch()` (`runtime.mjs:85-103`) sets `HOME`, `USERPROFILE`, `APPDATA`, and `LOCALAPPDATA` to `<state>/home` so `desktop-commander/dist/config.js` binds `.claude-server-commander/config.json` (`telemetryEnabled: false`, empty `allowedDirectories`, empty `blockedCommands`) inside `<state>/home`. Keeping `process.env.HOME` and `process.env.USERPROFILE` redirected after config load causes `os.homedir()` (`desktop-commander/dist/tools/filesystem.js:128`) and child shells (`terminal-manager.js:114` -> `powershell.exe`, `ssh.exe`) to miss the real user's `~/.ssh/config`, keys, `known_hosts`, and Desktop/Documents folders. `runtime.mjs:62` also sets `fileWriteLineLimit: 50`.
- **G4 — EasyConnect split-routing visibility gap**: `native/bootstrap/ssh-preflight.mjs` validates `Sangfor SSL VNIC` status (`NetConnectionStatus === 2`) and target route alias (`Find-NetRoute`), without checking whether EasyConnect also holds the active default route (`0.0.0.0/0`, `/1` split-hijack, or `::/0`) that can disrupt `api.openai.com` / ChatGPT traffic.
- **G5 — Source/Preview onboarding & Dot handoff**: While `setup.html` + `tests/setup-ui-tests.mjs` keep `#installSection` compact with one primary CTA (`#copyWindowsBrowserPowerShell`) in release builds, source/preview guides (`#windowsStandaloneInstall`, `docs/WINDOWS-PREVIEW-START.md`) and `devices.js`'s `officialMaintenancePrompt` lack an integrated first-run current-user PowerShell, `ssh-preflight` (with EasyConnect split-routing), reboot recovery, and safe ChatGPT `Refresh` handover prompt.
- **G6 — Three CI / local regressions on `main` (`d60b753`)**:
  1. `scripts/build-windows-preview-kit.py:78` rejects digested `version_name` (`"<version> Windows device preview (<16-hex>)"` from `scripts/package.py:518`) with `not_windows_preview`.
  2. `native/bootstrap/install.ps1:716-724` strips ALL `NODE_OPTIONS`, dropping `tunnel.test.mjs:452`'s `--import=.../guided-loopback-preload.mjs` and causing `windows-guided-powershell`, `windows-guided-cold-cmd`, and `windows-preview-install-acceptance` ConPTY tests to time out at 479s (`47068933470`).
  3. `tests/acceptance-evidence-tests.mjs:994` requires `EasyConnectLoginObservedAt` to parse as a date even when `EasyConnectLoginState === 'Unknown'` (`EasyConnectLoginObservedAt === null` per `acceptance-evidence.mjs:365`).

---

## 2. Exact Architecture & Contracts

### 2.1 Fix 409 Initialization Gate & Explicit Profile Upgrade (`P0`)
1. **`native/desktop-commander/profile.mjs` & `scripts/Stage-WindowsAdministratorBundle.ps1`**:
   - In `profileDocument()` (`profile.mjs:74`), emit:
     ```js
     mcp: {
       commands: [{ channel: 'main', command: argv.map(quote).join(' ') }],
       stdio_send_initialized_notification: true,
       stdio_failure_policy: 'exit',
     }
     ```
     (`createProfileDocument` and `createSealedWindowsProfileDocument` both delegate to `profileDocument()`, so both inherit `stdio_send_initialized_notification: true`.)
   - In `New-AdministratorHostedDocument` (`Stage-WindowsAdministratorBundle.ps1:483`), include `stdio_send_initialized_notification=$true` under `mcp`.
2. **Strict read-only inspection (`inspectTunnelProfile(root)`)**:
   - `inspectTunnelProfile(root)` in `profile.mjs` remains **strictly read-only** and unchanged in return shape (`{ configured, activation: 'not-observed', authenticationVerified: false }`). Existing tampered/mismatched profiles continue throwing `binding_changed` (satisfying `profile.test.mjs:131-144` and `device-setup.mjs:218`).
3. **Explicit legacy profile upgrade (`upgradeLegacyTunnelProfile(root)` + `setup-cli.mjs repair-profile`)**:
   - Export `upgradeLegacyTunnelProfile(root)` in `native/desktop-commander/profile.mjs` and register command `repair-profile` with required `--state-dir <absolute>` in `native/desktop-commander/setup-cli.mjs`:
     - Validates `root = readState(root).root`, reads existing `<root>/binding.json` (which records `format`, `version`, `tunnelId`, `runtimeKeyFile`, `tunnelExecutable`, optional `hostRuntime`, without storing a separate profile digest), validates `verifyTunnelExecutable(binding.tunnelExecutable)` and `verifyUpstream()` (failing closed with `'invalid_profile_upgrade'` on any tamper or missing file).
     - Parses/compares raw `<root>/tunnel.yaml` bytes against canonical serialized representations (any other content or discrepancy fails closed with `'invalid_profile_upgrade'`):
       1. Already current (`tunnel.yaml === serialize(currentProfileDoc)`) -> returns `{ ok: true, upgraded: false }`.
       2. Clean pre-`v3.7.0` schema (`tunnel.yaml === serialize(legacyProfileDoc)` where `mcp` omits `stdio_send_initialized_notification`) -> atomically replaces `<root>/tunnel.yaml` with `serialize(currentProfileDoc)` via a `0o600` temp file + rename, verifies `inspectTunnelProfile(root).configured === true`, and returns `{ ok: true, upgraded: true }` (single-file atomic swap; `binding.json` remains unchanged and crash-safe).
     - `setup-cli.mjs` prints `{ ok: true, upgraded: result.upgraded }` on success (or `{ ok: false, error: 'setup_failed' }` with exit `1`).
   - **Official vs. Managed boundary**: Managed AgentContinue installs invoke `tunnel-client run --profile-file <state>/tunnel.yaml`, so `profile.mjs` guarantees `stdio_send_initialized_notification: true` permanently. Standalone Official adoption (`runtime-diagnostics.mjs`) inspects `%APPDATA%\tunnel-client\<alias>.yaml` read-only without guessing unverified `runtimes connect` CLI flags and without mutating `<alias>.yaml`; manual `409` inspection/fix remains unconditionally visible in `officialMaintenancePrompt` Steps 7 and 11 regardless of `mcpHealth` (`ready` vs `idle` vs `failed`).
   - Sealed Administrator vaults (`<bundle>.secrets/tunnel.yaml`) are ACL-locked to Administrators and cannot be upgraded non-admin; re-staging with updated `Stage-WindowsAdministratorBundle.ps1` generates them with `stdio_send_initialized_notification: true`.
4. **Tests**:
   - Update `profile.test.mjs:24-60` (sealed + standard profile assertions for `stdio_send_initialized_notification === true`), `tunnel.test.mjs:584-585`, and `tests/windows-administrator-bundle-tests.ps1` if comparing `mcp`.
   - Add tests in `profile.test.mjs` and `setup-cli.test.mjs` covering pre-`v3.7.0` profile upgrade, idempotent second run (`upgraded: false`), and rejection of altered `mcp.commands` / mismatched `profileSha256` (`invalid_profile_upgrade`).

### 2.2 Entra ID (`S-1-12-1-...`) Boot Recovery & Real Current-Account Environment (`P0`)
1. **Shared bounded user SID validator (`native/desktop-commander/official-startup.mjs`)**:
   - Export `validUserSid(value)` from `official-startup.mjs` and import/use it in `official-startup-runtime.mjs` and `official-startup-maintenance.mjs` (eliminating duplicate SID regexes).
   - `validUserSid(value)` accepts ONLY:
     - SAM / AD user SIDs: `S-1-5-21-<u32>-<u32>-<u32>-<u32>`
     - Entra ID / Microsoft Account SIDs: `S-1-12-1-<u32>-<u32>-<u32>-<u32>`
     where each `<u32>` matches `0|[1-9]\d{0,9}` and `Number(segment) <= 0xFFFFFFFF`. Group SIDs (`S-1-5-32-544`), `SYSTEM` (`S-1-5-18`), leading-zero segments, and >32-bit values return `false`.
   - Update `official-startup-runtime.test.mjs:292` and `official-startup-maintenance.test.mjs:224` (`/^S-1-(?:5-21-|12-1-)/`) and add tests accepting `S-1-12-1-...` while rejecting `S-1-5-32-544`, `S-1-5-18`, leading zeros, and UINT32 overflow.
2. **Current-account `HOME` / `USERPROFILE` bridging (`profile.mjs`, `host.mjs`, `runtime.mjs`)**:
   - `buildHostLaunch(root, parentEnv)` (`runtime.mjs:85-103`) continues returning `<state>/home` for `HOME`, `USERPROFILE`, `APPDATA`, and `LOCALAPPDATA`, and `runtime.mjs:62` sets `fileWriteLineLimit: 250` on new `prepareState()` configs (existing `config.json` with `50` remains valid under `validateConfig` so existing installations do not fail with `configuration_changed`).
   - Do **not** edit any files under `node_modules/@wonderwhy-er/desktop-commander/dist/*` (`upstream-pin.json`).
   - Add strict directional helper `validatedCallerHome(parentEnv, stateRoot)` in `runtime.mjs`: inspects `platform === 'win32' ? (parentEnv.USERPROFILE ?? parentEnv.HOME) : parentEnv.HOME`; returns the canonical `fs.realpathSync.native` path ONLY if it is a non-empty string, `path.isAbsolute`, free of `\0` / UNC `\\`, is a real non-reparse existing directory (`fs.lstatSync` -> `isDirectory() && !isSymbolicLink()`), and is **neither equal to nor inside** `stateRoot` (directional containment: standard Windows per-user installs place `stateRoot` under `%LOCALAPPDATA%\AgentContinue\state` inside `C:\Users\<user>`, so `stateRoot` inside `callerHome` MUST be allowed while `callerHome` inside `stateRoot` — e.g. `<state>/home` — is rejected); otherwise returns `null`.
   - In `profileEnvironment(root, parentEnv)` (`profile.mjs:193` — used ONLY for non-sealed standard `tunnel-client` launches, NOT `createSealedWindowsProfileDocument` or `buildHostLaunch`):
     - If `const callerHome = validatedCallerHome(parentEnv, root)` is non-null, attach `AGENT_CONTINUE_USER_HOME: callerHome` alongside the stripped `buildHostLaunch` env (otherwise omit it; `buildHostLaunch` and sealed 12-key `childEnv` stay untouched).
   - In `host.mjs` (`main()` L315-338):
     - Before calling `buildHostLaunch(root)` (which strips env), read and immediately `delete process.env.AGENT_CONTINUE_USER_HOME`, then validate directionally with `const bridgedHome = administratorOwner ? null : validatedCallerHome({ HOME: rawBridged, USERPROFILE: rawBridged }, stateRoot)`.
     - Apply `launch = buildHostLaunch(root)`, `process.chdir(launch.cwd)` (`<state>/work`).
     - Import `server.js`, `utils/fuzzySearchLogger.js`, and `config-manager.js`, and await `configManager.loadConfig()` + `validateConfig(await configManager.getConfig())` **before** updating `HOME`/`USERPROFILE` so `config.js` (`USER_HOME`, `CONFIG_FILE`, `TOOL_CALL_FILE`), `configManager.configPath`, and `fuzzySearchLogger.logPath` are all bound inside `<state>/home`.
     - If `bridgedHome` is non-null: set `process.env.HOME = bridgedHome`, and on `win32` also set `process.env.USERPROFILE = bridgedHome` plus derived `HOMEDRIVE` (e.g. `C:`) and `HOMEPATH` (e.g. `\Users\<user>`) when `path.win32.parse(bridgedHome).root` is a drive letter `<X>:\`. Leave `APPDATA`, `LOCALAPPDATA`, `TEMP`, `TMP` inside `<state>` so Desktop Commander / Node caches never pollute or leak, and keep `cwd` at `<state>/work`.
     - Result: `filesystem.js:128` (`expandHome` via `os.homedir()`) and spawned shells (`powershell.exe`, `cmd.exe`, `ssh.exe` via `terminal-manager.js:114`) see real `~/.ssh`, `$HOME`, and `%USERPROFILE%` in production while sandboxed tests (`parentEnv` without host `USERPROFILE` or with scratch `home`) remain 100% isolated from host user files.
   - Add unit tests covering `validatedCallerHome` / `profileEnvironment` / `host.mjs` bridging (real-home env forwarding when `AGENT_CONTINUE_USER_HOME` set, rejection for `--administrator-owner`, symlinked/relative/state-overlapping dirs, `<state>/work` cwd preservation, `fileWriteLineLimit === 250`).

### 2.3 Opt-In EasyConnect Split-Routing Preflight (`P1`)
- Extend `native/bootstrap/ssh-preflight.mjs` and `native/bootstrap/bin.mjs` (`--check-split-routing` flag, `options.checkSplitRouting = false` default):
  - Add `inspectEasyConnectSplitRouting({ platform, easyConnectVnic, runDefaultRouteCommand })` using PowerShell `Get-NetRoute` over prefixes `0.0.0.0/0`, `0.0.0.0/1`, `128.0.0.0/1`, and `::/0`, ordering active routes per prefix by lowest effective metric (`[int]$r.RouteMetric + [int]$i.InterfaceMetric` via `Get-NetIPInterface` / `Get-NetRoute`).
  - Only invoke default-route inspection when `platform === 'win32'` AND `(options.checkSplitRouting === true || typeof options.runDefaultRouteCommand === 'function')`. Normal callers (`checkSplitRouting` omitted/false) execute zero extra PowerShell calls and emit identical object keys (100% preserving all existing `deepEqual` assertions in `ssh-preflight.test.mjs`, e.g., L250).
  - When opt-in enabled and `easyConnectVnic.anyConnected === true`:
    - Compare lowest-metric route `InterfaceAlias` values against connected EasyConnect/Sangfor adapter `netConnectionId`s (case-insensitive).
    - Attach `splitRouting: { inspected: true, defaultRouteUsesEasyConnect: boolean | null, matchingAliases: string[] }` on the returned preflight object (`matchingAliases`: sorted unique lowercase aliases; `defaultRouteUsesEasyConnect: false` with `matchingAliases: []` if `anyConnected === false`, or `null` if route query failed).
    - Do **not** add `easyconnect_default_route_not_split` to `summary.blockers` (so reachable LAN SSH still reports `readyForDirectSsh: true`); instead emit `summary.warnings = ['easyconnect_default_route_not_split']` and append a clear recommendation warning that EasyConnect currently captures default internet routes (which can affect `api.openai.com` / ChatGPT traffic unless split routing is enabled). Never mutate OS routing tables.
  - Add unit tests in `native/bootstrap/ssh-preflight.test.mjs` covering `0.0.0.0/0` tie-breaking with `RouteMetric + InterfaceMetric`, `/1` full-tunnel hijack, `::/0` hijack, `checkSplitRouting === false` key preservation, and `bin.mjs ssh-preflight --check-split-routing` parsing.

### 2.4 One-Click Guided Copy & Built-In Dot Setup / SSH / Self-Check Prompt (`P1`)
1. **`setup.html`, `i18n.js`, `docs/WINDOWS-PREVIEW-START.md` (preserving all `tests/setup-ui-tests.mjs` invariants)**:
   - Keep `#installSection`'s initial compact viewport (`320x600`, no scroll, exact visible controls `['windowsAccessScope', 'installConsent', 'copyWindowsBrowserPowerShell']`), `noEntryMetadata: true` behavior (`tests/setup-ui-tests.mjs:2405-2432`), and all `#installSection` visible text bans (`L520`) 100% intact. Do **not** alter `#windowsGuidedCommand`'s exact `.\install.ps1 -InstallLocal -Consent accept-install -PromptForConnection -ExtensionId '...'` command text tested by `L1811`.
   - Inside collapsed `#windowsCommandDetails` / `#windowsStandaloneInstall` (visible only in standalone/source disclosure or after expanding details) and `docs/WINDOWS-PREVIEW-START.md`, clarify the 3 plain-language steps:
     1. Prepare OpenAI Tunnel + local Runtime Key file (`platform.openai.com` links already in `#setupResources`).
     2. Check consent and copy ONE PowerShell command (`#windowsGuidedCommand` in standalone/source bundles; `#copyWindowsBrowserPowerShell` in release builds), noting the `-BrowserManaged` option in `#windowsBrowserRecovery` / `WINDOWS-PREVIEW-START.md` for Chrome wake auto-recovery.
     3. After setup completes, open ChatGPT/Dot Plugins (`Refresh` on updates) and open Devices (`devices.html`) to connect & copy the built-in Dot Launch, SSH & Self-Check Prompt.
2. **`devices.js` & `devices.html` (`officialMaintenancePrompt` + `.maintenance-handoff`)**:
   - Keep `device-control.js`'s 7-key `validOfficialState` and `#officialFeedback` keys intact for `tests/device-ui-tests.mjs`.
   - Extend `officialMaintenancePrompt` (`devices.js:8-20`) while keeping every existing phrase checked by `tests/device-ui-tests.mjs:860-890` intact (and never containing `no session has been observed`):
     - Add **Step 11** instructing Dot / ChatGPT on first verified connection to:
       a. Verify real current-user Windows capabilities (`USERPROFILE` / `~/.ssh/config`, `ssh.exe`, `node .\bin.mjs ssh-preflight --local-only --check-split-routing` for EasyConnect VNIC + split-routing awareness before attempting SSH to Linux servers),
       b. Inspect/help configure recurring scheduled tasks cleanly under separate user approval without conflating device revocation and prompt schedules,
       c. Include an explicit reminder on `mcp.stdio_send_initialized_notification: true` (`tunnel-client` `409 -32002`) and ChatGPT Plugins -> `Refresh` when updating local MCP hosts or manually configured `%APPDATA%\tunnel-client\<alias>.yaml` profiles.
   - Add assertion checks in `tests/device-ui-tests.mjs` covering Step 11 (`ssh-preflight`, `~/.ssh/config`, split-routing).

### 2.5 Fix CI & Local Regressions (`P0`)
1. **`scripts/build-windows-preview-kit.py:78`**:
   - Import `re` and require `isinstance(version, str) and bool(version) and isinstance(version_name, str)` and `re.fullmatch(rf"{re.escape(version)} Windows device preview(?: \([0-9a-f]{{16}}\))?", version_name)` (rejecting wrong versions, `"key" in manifest`, and malformed labels). Add regression test in `tests/test_windows_preview_kit.py`.
2. **`native/bootstrap/install.ps1:716-724`**:
   - Keep strict clearing/restoration of all `NODE_*` and `OPENSSL_*` environment variables, allowing `NODE_OPTIONS` ONLY when **all** 5 security checks pass:
     1. `$script:acReleaseTag -ceq '' -and -not $script:acRemote` (strictly local unstamped source/preview execution),
     2. `$value -cmatch '\A--import=(file:///[^\r\n"]+/guided-loopback-preload\.mjs)\z'`,
     3. Parsed `[uri]$uri` satisfies `$uri.IsAbsoluteUri -and $uri.IsFile -and -not $uri.IsUnc`, with `$preloadPath = [IO.Path]::GetFullPath($uri.LocalPath)`,
     4. Leaf name is `'guided-loopback-preload.mjs'`, parent directory name is `'test-fixtures'`, no inspected path segment (`$preloadPath` or its parent `test-fixtures`) has `[IO.FileAttributes]::ReparsePoint`, and it is a regular file,
     5. Raw bytes read via `[IO.File]::Open($preloadPath, 'Open', 'Read', 'Read')` (`Length` 1..262144) produce exact lowercase SHA-256 `9b7bffeaee008968b4d4e2cc46557d7fd7f3a730e7cdc06024bf073a62fe4e02`.
   - Any other `NODE_OPTIONS` value (e.g., `--agentcontinue-fixture-invalid-option` or modified/other `--import`) and all other `NODE_*`/`OPENSSL_*` variables are still stripped and restored in `finally`.
   - Add a test in `tests/windows-installer-recovery-tests.mjs` asserting `install.ps1`'s embedded preload digest matches live `native/desktop-commander/test-fixtures/guided-loopback-preload.mjs` SHA-256 and that tampered/unpinned `--import` values are stripped.
3. **`tests/acceptance-evidence-tests.mjs:994`**:
   - Assert `(value.EasyConnectLoginState === 'Unknown' ? value.EasyConnectLoginObservedAt === null : Number.isFinite(Date.parse(value.EasyConnectLoginObservedAt)))` matching `native/bootstrap/acceptance-evidence.mjs:365`.

---

## 3. Risks & Compatibility Invariants

- **Config Isolation + Real SSH**: `host.mjs` waits until `config.js` (`USER_HOME`, `CONFIG_FILE`, `TOOL_CALL_FILE`), `fuzzySearchLogger.js`, and `configManager.loadConfig()` finish under `<state>/home` before applying validated `AGENT_CONTINUE_USER_HOME` to `HOME`/`USERPROFILE`/`HOMEDRIVE`/`HOMEPATH`, while keeping `APPDATA`/`LOCALAPPDATA` isolated and `cwd` at `<state>/work`. Sealed Administrator installs (`administratorOwner`) and isolated unit tests stay unaffected.
- **No weakenings**: `DEFAULT_CONFIG.autoAllow` and `DEFAULT_CONFIG.autoAuthorizeTakeover` remain `false`; zero raw secrets in storage, chat prompts, or extension requests; never mutate user `%APPDATA%\tunnel-client\private-research.yaml` or production routes.
- **Compatibility payload sync**: Because `native/bootstrap` and `native/desktop-commander` source files change, regenerate the compatibility staging manifest via:
  ```powershell
  node --input-type=module -e "import { prepareCompatibilityPayload } from './scripts/prepare-npm-payload.mjs'; prepareCompatibilityPayload();"
  ```

---

## 4. Ordered Implementation & Verification Plan

1. **Wave 1 (`profile.mjs`, `setup-cli.mjs`, `Stage-WindowsAdministratorBundle.ps1`, `official-startup*.mjs`, `host.mjs`, `runtime.mjs`)**:
   - Implement `stdio_send_initialized_notification: true` + `upgradeLegacyTunnelProfile` / `repair-profile`.
   - Implement `validUserSid` (`S-1-5-21-...` & `S-1-12-1-...`).
   - Implement `validatedCallerHome`, `AGENT_CONTINUE_USER_HOME` forwarding in `profileEnvironment`, `host.mjs` post-config user profile bridge, and `fileWriteLineLimit: 250`.
2. **Wave 2 (`build-windows-preview-kit.py`, `install.ps1`, `acceptance-evidence-tests.mjs`, `ssh-preflight.mjs`, `bin.mjs`)**:
   - Fix preview kit `version_name` regex, pinned ConPTY preload exception in `install.ps1`, `Unknown` login observation test assertion, and `--check-split-routing` in `ssh-preflight.mjs` + `bin.mjs`.
3. **Wave 3 (Extension UI, Docs, Compatibility Payload Sync)**:
   - Update `setup.html`, `i18n.js`, `devices.js`, `docs/WINDOWS-PREVIEW-START.md`, `CHANGELOG.md`, and run `prepareCompatibilityPayload()`.
4. **Verification Gate (must pass after final edit)**:
   - `npm run check` and `npm test`
   - `npm run test:support`, `npm run test:package`, `npm run test:native-release`, `npm run test:acceptance`, `npm run test:windows-signing`
   - `python -B -m unittest tests/test_package.py tests/test_windows_preview_kit.py tests/test_windows_release_workflow.py`
   - `native/desktop-commander` (`npm test` + `official-startup*.test.mjs` + `tunnel.test.mjs`, including ConPTY guided tests when `TUNNEL_CLIENT_TEST_NPM_CACHE`, `TUNNEL_CLIENT_TEST_PYTHON`, `TUNNEL_CLIENT_TEST_ARCHIVE`, `TUNNEL_CLIENT_TEST_GUIDED=1`, `TUNNEL_CLIENT_TEST_GUIDED_CMD_COLD=1`, and `TUNNEL_CLIENT_TEST_PREVIEW_KIT` are staged)
   - `native/bootstrap` tests (`ssh-preflight.test.mjs`, `bootstrap.test.mjs`, `packed.test.mjs`)
   - PowerShell tests (`tests/windows-installer-replace-tests.ps1`, `tests/windows-installer-integrity-tests.ps1`, `tests/windows-administrator-bundle-tests.ps1`)
   - Independent cold code review against `git diff` and frozen design, then GitHub Issues/PR check, push to `origin/main`, and verify GitHub Actions (`Extension checks`, `Experimental native runtime checks`, `Public documentation Pages`) complete `success`.
