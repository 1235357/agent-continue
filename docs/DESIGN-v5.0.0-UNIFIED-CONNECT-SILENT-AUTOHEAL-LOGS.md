# Agent Continue v5.0.0 Design Specification — Unified Connect, Silent Background Auto-Heal & First-Class Logs

- **Version target:** `5.0.0` (Extension `manifest.json`, Windows Bridge `BRIDGE_VERSION`, MCP Server `SERVER_VERSION`)
- **Unchanged CLI Package Version:** `0.3.0` (`package.json`, `package-lock.json`, `native/bootstrap/payload-layout.mjs` `BOOTSTRAP_VERSION` stay intentionally decoupled at `0.3.0` per `scripts/package.py:203-204` and `tests/npm-package-tests.mjs:307`)
- **Branch:** `feat/v5.0.0-unified-connect-and-logs` (based on clean `main` at `af0484da5060d85e4e72e58a05ae923d15f6d920`)
- **Repository:** `1235357/agent-continue`
- **Status:** Reconciled Rev 3 (resolving every finding from Comprehension, Readiness, Criticism, and Rev 2 audits)

---

## 1. Problem & Goals

### Why v5.0.0 Exists
User feedback and live screenshots exposed four structural UX & reliability problems in `v4.8.0`:

1. **Duplicate / Cluttered Legacy Device UI Still Exposed to Users:**
   - The popup header still renders `设备` (`#manageDevices` -> `devices.html?mode=browser-managed`) right next to `连接这台电脑` (`#connectComputer` -> `connect.html`).
   - The Settings tab (`#panel-settings`) still renders the legacy `Windows 设备` card (`#checkDeviceMcp`, `#deviceMcpState`, `#deviceStartupState`, `#setupWindows` -> `setup.html`).
   - All legacy runtime, CLI doctor, multi-profile parallel fleet, reboot persistence, and browser self-heal controls should run **silently in the background** inside the Windows Bridge daemon + `background.js` and be absorbed behind the single 3-step `connect.html` page (`Agent Continue · 3 步从浏览器一键打通本地 Windows · 支持 ChatGPT、Gemini、Claude 与 CLI / Agent`).

2. **"Already Running Bridge" Shows `连接器 待安装` in Fresh Browser Profiles / Reloads (`connect.html`):**
   - Opening `connect.html` from an unpaired browser profile or after extension reload sees missing `http://127.0.0.1:39140/*` host permission, exits early without probing, and shows `连接器 待安装 · MCP 工具 -- · 开机常驻 未确认`.
   - Even after permission is granted, `/ext/hello` returns `{ bridge: true, paired: true, pairingOpen: false }` while `extToken` is empty, showing `等待运行命令` instead of recognizing the running local Bridge and providing a 1-click **"检测 / 连接已安装的连接器"** button + fast local pair-code flow (`POST /api/open-pairing` on `http://127.0.0.1:39140/ui`).

3. **Background Auto-Heal Blind Spots, Non-JSON YAML Profiles, Kill Switch Gaps & Process Fence:**
   - `bridge/windows-bridge-cli.mjs` initializes `lastOneClick = null` without running non-blocking boot verification or periodic self-heal, and starts `startTunnelSupervisor` / restores `publicEndpoint` without checking `bridge.security.isPaused()`.
   - `one-click-engine.mjs` (`inspectOfficialProfile`) & `tunnel-supervisor.mjs` (`readHealthUrlFile`) fail to inspect genuine indented YAML profiles or `%LOCALAPPDATA%\state\tunnel-client\health\...`, and lack an OS process check (`tunnel-client*.exe` / `tunnel-client-runtime.exe` matching `--profile`, `--profile=`, `--profile-file`), risking duplicate processes over elevated instances (`PID 22740`).
   - `tunnel-supervisor.mjs` monitors only one `alias`, and `executeOneClick` / `/api/revoke-all` / `handlePublicEndpointMutation` have Kill Switch consistency gaps.

4. **Maintenance Prompt Placement & First-Class Logs Missing:**
   - "交给 Dot 或 ChatGPT 维护" was trapped inside the retired `devices.html` accordion instead of living at the bottom of `提示词` (`#panel-prompt`) in `popup.html`.
   - Users need comprehensive, secret-free, real-time Logs in BOTH `#panel-logs` (`popup.html`) AND a **collapsed-by-default bottom diagnostic drawer** (`#diagDrawer`) in `connect.html`.

---

## 2. Technical Plan & Architecture

### 2.1 User-Facing Surface Unification (Zero `devices.html` / `setup.html` Links in UI)
- **`popup.html`, `popup.css`, `popup.js`:**
  - Header keeps **ONLY** `#connectComputer` (`连接这台电脑`, with `<span id="connectStatusDot" class="connect-status-dot" hidden aria-hidden="true"></span>`) + `#expand`. `#manageDevices` (`设备`) is **completely removed**.
  - **`#panel-prompt` (`提示词` tab):** At the **very bottom** (after `.template-card`), add `<section class="card maintenance-card" id="maintenancePromptCard">`:
    - Header `<h3>交给 Dot 或 ChatGPT 维护</h3>` + `<span class="quiet-tag">Windows · SSH · 26 工具</span>`.
    - Helper `<p class="helper">...</p>`.
    - `<details class="small-details"><summary>预览交接提示词正文</summary><pre id="maintenancePromptPreview" class="maintenance-preview"></pre></details>` populated dynamically by `getLanguage()` (`en` vs `zh_CN` — zero CJK in EN mode!).
    - `.button-row`: `<button id="copyMaintenancePrompt" type="button" class="primary">复制交接提示词</button>` and `<button id="fillMaintenancePrompt" type="button">填入当前提示词</button>`.
    - `#fillMaintenancePrompt` contract: disabled whenever `!canEdit()`; on trusted click while `canEdit()`, sets `draftConfig.prompt = currentMaintenancePrompt()`, sets `draftConfig.mode = 'repeat'`, sets `draftConfig.promptSource = 'template'`, calls `hidePrompt()`, `closeQueueEditor()`, `saveDraft()`, `paint(latestJob)`, and shows status feedback (never mutating `!loaded` / `configUnavailable` drafts).
  - **`#panel-settings` (`设置` tab):** Completely remove `<!-- @cws-device-start -->...Windows 设备...#setupWindows...<!-- @cws-device-end -->`. Replace with clean CWS-pure `<section class="card" id="bridgeStatusCard"><h3>本地 Windows 连接器</h3><p id="bridgeSummaryState" class="helper">未配对 · 打开向导 3 步一键打通</p><div class="button-row"><button id="openConnectWizard" type="button" class="primary">打开一键连接向导</button></div></section>`. All `popup-device-status.js` imports and `@cws-device` blocks in `popup.html`/`popup.js` are removed.
  - **`#panel-logs` (`日志` tab):** Add `<section class="card bridge-logs-card" id="bridgeLogsCard">`:
    - Header `<h3>本机连接器与后台自愈日志</h3>` + `<span id="bridgeLogBadge" class="quiet-tag">未配对</span>`.
    - Status summary `<p id="bridgeLogMeta" class="helper"></p>`.
    - Unpaired/unpermitted container `<div id="bridgeLogsUnpaired" class="empty-state"><p id="bridgeLogsEmptyText">...</p><button id="openConnectFromLogs" type="button" class="small-button">打开一键连接向导</button></div>`.
    - Paired container `<div id="bridgeLogsBody" hidden>`: chronological/newest-top readable `<ol id="bridgeEventList" class="bridge-log-list"></ol>` (`max-height: 180px; overflow-y: auto`) + `<details class="small-details"><summary>最近 MCP 工具审计记录</summary><ol id="bridgeAuditList" class="bridge-log-list"></ol></details>`. Note: `/ext/logs` `events` returns chronological ascending while `audit` returns newest-first; UI displays recent events newest-first (reversing `events` for log display cleanly) alongside newest-first `audit`.
    - **Critical Test Preservation (`tests/support-tests.mjs:270`):** Leave `function renderLogs()` .. `function renderCountdown()` strictly focused on `#logList`, `#logCount`, and `#deliveryDiagnosticList`. Place ALL new `refreshBridgeSummaryAndLogs()` / `renderBridgeLogsCard()` / `currentMaintenancePrompt()` functions **AFTER** `function renderCountdown() {` in `popup.js`!
    - **Navigation Safety (`configUnavailable: true`):** `#connectComputer`, `#openConnectWizard`, and `#openConnectFromLogs` ALL guard `if (loaded) await persistDraftNow().catch(() => undefined);` before `openExtensionPage(chrome.runtime.getURL('connect.html'))`.
    - **Strictly Read-Only Popup Open:** `refreshBridgeSummaryAndLogs()` only reads `acBridgeHealth` / `acExtToken` and checks `chrome.permissions?.contains({ origins: ['http://127.0.0.1:39140/*'] })` inside `try/catch`; NEVER prompts for permissions on open. If permitted + paired, fetches strictly `http://127.0.0.1:39140/ext/logs?limit=50` (pinned CWS origin only!).
  - **CWS Pure Build (`scripts/package.py`):** Update `CWS_PURE_STRIP_FILES = ("background.js", "activity-export.js")` (`popup.html` & `popup.js` are natively CWS-pure with zero banned tokens).
  - **Legacy CI/Native Harnesses:** `devices.html`, `setup.html`, `popup-device-status.js`, and `native/` remain unlinked internal harnesses in `RUNTIME_FILES` (excluded from `CWS_PURE_RUNTIME_FILES`) so `windows-preview-kit`, `tests/test_package.py`, and `.github/workflows/native-runtime-tests.yml` stay 100% green. Zero UI elements link to `devices.html` or `setup.html`.

### 2.2 Bridge Silent Background Automation, YAML/Process Fence, Fleet, Kill Switch & Security Hardening

1. **`bridge/mcp-security.mjs`:**
   - Export `sanitizeAuditString(value, maxLen = 160)`.
   - Extend redaction to match colon, equals, quoted JSON, and CLI-flag forms for: `Authorization` (`Bearer` & `Basic`), `X-Bridge-Local-Token`, `X-Agent-Continue-Ext-Token`, `apiKey` / `api_key` / `OPENAI_ADMIN_KEY` / `CONTROL_PLANE_API_KEY`, `cloudflareToken` / `backupCloudflareToken` / `CLOUDFLARED_TOKEN` / `--token <tok>`, `relaySecret` / `RELAY_SECRET`, `client_secret` / `refresh_token` / `access_token` / `staticBearerToken` / `localControlToken`, `AC_PAIR` / `-PairCode` / `pairCode` (covering 16–256 char URL-safe codes!), `operatorPin` / `pin` (covering 12-char `[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}`), plus standalone 64-hex hex tokens & JWTs.

2. **`bridge/bridge-events.mjs` (new zero-dependency module):**
   - `createBridgeEventLog({ dataDir, maxEntries = 200, now })`:
     - Loads valid JSONL entries from `path.join(dataDir, 'bridge-events.jsonl')` on startup (ignoring corrupt lines, trimming to `maxEntries`).
     - Fixed entry schema: `{ at: <ISO-8601 UTC string>, level: 'info'|'warn'|'error', category: 'boot'|'tunnel'|'doctor'|'mcp'|'fleet'|'relay'|'heal'|'security'|'pairing', code: string, message: string, detail?: string }`.
     - Sanitizes `message` and `detail` through `sanitizeAuditString` (omitting `detail` if empty).
     - Writes `bridge-events.jsonl` (`0o600` on POSIX), capping stored rows to `maxEntries`.
     - `record(entry)` returns sanitized entry without throwing; `getRecent(limit = 100)` clamps `[1, maxEntries]` and returns ascending chronological order (`entries.slice(-clampedLimit)`).
   - Packaged in: `package.json` `scripts.check`, `bridge/Install-WindowsBridge.ps1` (`$bridgeFiles`), and `.github/workflows/release.yml` (`entries` for `agent-continue-windows-bridge.zip`).

3. **`bridge/one-click-engine.mjs` (YAML + Dual Roots + Strict `hasFullMcp` + Full OS Process Fence + Fail-Closed Policy):**
   - **Shared `parseOfficialProfileText(rawText)`:** Parses BOTH JSON and indented YAML 1.2 official profiles cleanly (`control_plane.tunnel_id`, `control_plane.api_key`, `health.listen_addr`, `health.url_file`, `mcp.commands[]`, `mcp.stdio_send_initialized_notification`), ignoring `#` comments and preserving unknown YAML keys during upgrades.
   - **Shared `resolveHealthUrlCandidates(alias, explicitUrlFile, { env, platform })`:** Checks explicit `health.url_file`, then pushes `path.join(env.LOCALAPPDATA, 'state', 'tunnel-client', 'health', `${alias}.url`)` (**ONLY when `env.LOCALAPPDATA` is non-empty**), and `path.join(env.USERPROFILE || os.homedir(), '.local', 'state', 'tunnel-client', 'health', `${alias}.url`)`. Deduplicates case-insensitively on `win32`.
   - **Strict Built-in MCP Verification (`isFullWindowsMcpCommand(cmd)`):** Parses parsed `mcp.commands` array (strictly `commands.length === 1`, channel `'main'` or sole entry) and verifies the executable/arg invokes `windows-full-mcp.mjs` as a Node script entrypoint (not inside `#` comments and not alongside secondary unguarded commands!).
   - **Strict OS Process Fence (`inspectRunningTunnelProcesses({ platform, spawnSync })`):**
     - Windows: queries `Win32_Process` where `Name LIKE 'tunnel-client%'` (covering `tunnel-client.exe`, `tunnel-client-0.0.22.exe`, `tunnel-client-0.0.19.exe`, `tunnel-client-runtime.exe`); POSIX: `ps -eo pid=,args=`.
     - Extracts `--profile <alias>`, `--profile=<alias>`, and `--profile-file <path>` (normalized to profile alias `<name>` from `<name>.yaml`).
     - Before ANY spawn or `onHealTunnel`: checks BOTH `probeTunnelLoopbackHealth(candidates)` (passing all `resolveHealthUrlCandidates`) AND `inspectRunningTunnelProcesses`. If running externally (e.g., elevated `PID 22740`) or `/readyz` is 200, **never spawns a duplicate** (`managed: false`).
   - **`ensureManagedTunnelClient`:** Remove silent mutation of `%LOCALAPPDATA%\AgentContinue\official-runtime.json`.
   - **`readBridgePausedFailClosed(dataDir)`:** Direct reader for `bridge-policy.json` that returns `true` (`paused`) on `paused === true` OR malformed/unparseable JSON (matching `mcp-security.mjs:179` fail-closed behavior!).
   - **`discoverOfficialProfiles({ profileDir, env, platform })`:** Scans regular `*.yaml` files in `profileDir` (skipping `*.bak`, `*.tmp*`, symlinks), parses via `inspectOfficialProfile`, reads `%LOCALAPPDATA%\AgentContinue\official-tunnels.json` & `official-runtime.json` (only when `env.LOCALAPPDATA` is non-empty; **treating corrupt/unparseable JSON or drifted profile SHA-256 as fail-closed `paused: true`**, matching `runtime-diagnostics.mjs:401-418,1267-1296`!), and returns sanitized array `[{ alias, profilePath, tunnelId, valid, hasApiKeyRef, hasFullMcp, initGateEnabled, healthUrlFile, paused }]`. Never reads `*.key` contents!
   - **`runOfficialDoctorJson` & `runOneClickSetupAndHeal`:** Sanitizes every `doctor.detail`, `doctor.checks[].detail`, `oneClick.summary`, `oneClick.summaryZh`, and `steps[].detail` through `sanitizeAuditString`. Checks `options.isPaused?.() || readBridgePausedFailClosed(dataDir)` before calling `onHealTunnel` (skipping tunnel healing when paused). Supports `options.bootVerifyOnly === true` for non-mutating boot checks.

4. **`bridge/tunnel-supervisor.mjs` (Kill Switch Gated, Mutex, Multi-Profile Fleet):**
   - `isPaused = () => options.paused === true || Boolean(options.isPaused?.()) || readBridgePausedFailClosed(dataDir)`: checked BEFORE `spawnManagedClient()`, INSIDE `child.once('exit')` reconnect timer, INSIDE `healthTimer`, INSIDE `restart()`, AND BEFORE every secondary profile spawn!
   - Uses per-profile async mutex across startup, `healthTimer`, and `restart()`, and requires `>= 2` consecutive failed `/readyz` probes before respawning a dead managed child.
   - Startup & 30s health tick for `mode === 'openai'`:
     - Uses `resolveHealthUrlCandidates` + `inspectRunningTunnelProcesses` for primary AND secondary profiles (`PID 22740` always recognized via `/readyz` + OS process check -> `managed: false`, never duplicated!).
     - Secondary profiles in `fleet` are auto-supervised ONLY when ALL hold: `alias !== primaryProfile`, `valid === true`, `hasFullMcp === true`, `paused === false`, global `!isPaused()`, distinct `tunnelId`, and distinct case-normalized `healthUrlFile`. All discovered profiles appear in `fleet.profiles[]` accurately.
   - Exposes `getHealth()`, `getFleetStatus()`, and `stopManagedOnlyForPause()` (clears `restartTimer`s and stops ONLY supervisor-owned `managed` child processes when Kill Switch pauses; never kills external/elevated processes!).
   - Sanitizes `tunnelDetail` via `sanitizeAuditString`.

5. **`bridge/extension-pairing.mjs`, `bridge/streamable-http-server.mjs`, `bridge/windows-bridge-cli.mjs`:**
   - **`extension-pairing.mjs`:** Backward-compatible `writePairCodeFile(dataDir, pairCode, nowOrOptions = Date.now(), extraOptions = {})` accepting numeric `nowMs` OR `{ nowMs, ttlMs }`, persisting clamped `ttlMs` (`[1000, PAIRING_TTL_MS]`) in `extension-pairing.json` alongside `{ codeSha256, createdAt }` (`readActivePairing()` uses persisted `ttlMs` if valid, defaulting to `PAIRING_TTL_MS` for PowerShell-written files).
   - **`streamable-http-server.mjs`:**
     - `BRIDGE_VERSION = '5.0.0'`, `windows-full-mcp.mjs` `SERVER_VERSION = '5.0.0'`.
     - **Strict `/`, `/ui`, `/api/*` Same-Origin & CSP Hardening:**
       - For ANY method (including `OPTIONS`) hitting `/`, `/ui`, or `/api/*`: enforce `isStrictlyLocalRequest(req)` AND, if `req.headers.origin` is present, verify exact same-port origin (`http://127.0.0.1:${boundPort}`, `http://localhost:${boundPort}`, `http://[::1]:${boundPort}`) returning `403` otherwise; NEVER attach `sendCorsHeaders` on `/`, `/ui`, or `/api/*`!
       - `GET /` & `GET /ui`: generate a per-response CSPRNG nonce (`crypto.randomBytes(16).toString('base64')`), emit `Content-Security-Policy: default-src 'none'; script-src 'nonce-<nonce>'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'none'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`, escape `"` and `'` in `esc()`, attach `nonce="..."` to the `<script>`, and eliminate `.innerHTML` dynamic injection by building DOM nodes with `document.createElement` + `.textContent`!
     - Sanitize `publicEndpoint.detail`, `publicEndpoint.error`, `publicEndpoint.backup.detail`, `publicEndpoint.backup.error` on `applyPublicEndpointState()`.
     - **Consistent Kill Switch Enforcement (`paused === true`):**
       - `executeOneClick` (`/ext/one-click`, `/ext/repair`, `/api/one-click`): when `security.isPaused() === true`, return HTTP `423` (`{ ok: false, error: 'bridge_paused', ... }`) without launching tunnels.
       - `handlePublicEndpointMutation` (`enabled: true`): when `security.isPaused() === true`, return HTTP `423` (`{ ok: false, error: 'bridge_paused' }`).
       - `POST /ext/pause`, `POST /api/pause`, `POST /ext/revoke`, AND `POST /api/revoke-all`: call `security.setPaused(true)`, `extPairing.revokeAll()` (on revoke endpoints), and `options.onPauseChanged?.(true)` so managed child processes stop immediately!
     - **`GET /ext/logs?limit=N` & `GET /api/logs?limit=N`:** Clamps `limit` `[1, 200]`; returns secret-free `{ ok: true, version, generatedAt, tunnelHealth, doctor, fleet, publicEndpoint, oneClick, capabilities, security, events: eventLog.getRecent(limit), audit: security.getRecentAudit(limit) }`.
     - **`POST /api/open-pairing`:** Generates 32-char CSPRNG URL-safe code, writes `{ nowMs: now(), ttlMs: 180_000 }`, logs `pairing.opened` event (never logging `code`), returns `{ ok: true, pairCode, expiresInSec: 180 }`. `/ui` adds **"Generate Browser Pair Code (3 min)"** rendered via `textContent`.
     - Localized `dotPrompt` (EN) and `dotPromptZh` (ZH) in `/ext/status`.
   - **`windows-bridge-cli.mjs`:**
     - **Boot Kill Switch Compliance:** At startup, check `const initialPaused = opts.paused || bridge.security.isPaused();`. Pass `paused: initialPaused, isPaused: () => bridge.security.isPaused(), onEvent` to `startTunnelSupervisor` (when `!initialPaused`, or start supervisor in paused-standby mode where no child spawns until `/resume`!). Similarly, only run `restorePublicEndpoint()` on boot when `savedConfig.publicEndpoint?.enabled && !initialPaused`!
     - Wire `onPauseChanged(paused)` -> `paused ? supervisor?.stopManagedOnlyForPause?.() : supervisor?.restart?.({ targetProfile: effectiveProfile })`.
     - Wire non-blocking **Boot Self-Heal (`3000ms`, `.unref()`) & 15-min Watchdog** (skipped when `bridge.security.isPaused()` or `process.env.AC_DISABLE_BOOT_HEAL === '1'`): probes async `/readyz` + `/health/mcp` + profile inspect + OS process check + async `execFile` `doctor --json` cleanly without stalling the event loop or spawning duplicates over healthy `PID 22740`. Forward `targetProfile` cleanly inside `onHealTunnel`. Sanitize `err.message` before emitting `publicEndpoint` events!

### 2.3 `connect.html` Existing-Bridge Fix & Collapsible Diagnostic Drawer (`connect.js`, `connect.css`)
- **Step 1 Detection & Re-Pair:** Add `#detectBridgeBtn` ("检测 / 连接已安装的连接器" / "Detect / Connect Existing Connector"). Clicking grants `http://127.0.0.1:39140/*`, probes `/ext/hello` & `/ext/status`.
  - When `/ext/status` returns `401`/`403` (stale/revoked token): remove `acExtToken` from `chrome.storage.local` AND set `extToken = ''` in memory!
  - When `hello.bridge === true` and `!extToken`: set `#valConnector` to `已运行 · 待配对` (`Running · Needs Pair`), `#badgeStep1` to `已运行 · 待配对` (`Running · Pair`), reveal `#existingBridgeRepairBox` (`#manualPairCodeInput`, `#submitManualPairBtn`, `#openLocalUiLink` `href="http://127.0.0.1:39140/ui"`).
  - Before submitting `#manualPairCodeInput`, clear `acPairCode`/`acPairCreatedAt` in storage so `tryAutoPair()` does not collide on the 2s `pollTimer`. If `tryAutoPair()` itself gets `403` OR `Date.now() - acPairCreatedAt > 30 * 60 * 1000`, immediately delete stale `acPairCode`/`acPairCreatedAt` from `chrome.storage.local`!
  - Right after successful pair (`tryAutoPair()` or `#submitManualPairBtn`), fetch `/ext/status` and write initial `acBridgeHealth`.
- **Strictly Boolean `isBridgeStatusReady(status)`:** `false` if `!status || status.ok !== true || status.security?.paused === true`; when `status.tunnelHealth` is object, require `Boolean(status.tunnelHealth.ready || status.tunnelHealth.healthy)` AND (`status.tunnelMode !== 'openai' || Boolean(status.officialProfile?.valid)`).
- **Bottom Collapsible Drawer (`<details class="diag-drawer" id="diagDrawer">` — closed by default):**
  - Fetches `/ext/logs?limit=100` ONLY on pair, configure/repair completion, `#refreshDiagLogsBtn`, or drawer `toggle -> open` (never on every 2s poll!).
  - Strict field-allowlist serializer on `#exportDiagLogsBtn` (`agent-continue-bridge-diagnostics.json`) copying ONLY non-secret telemetry (`version`, `generatedAt`, `tunnelHealth`, `doctor`, `fleet`, `publicEndpoint` without secrets, `events`, `audit` — never `revealedSecrets`).

### 2.4 `background.js` & `activity-export.js` Readiness, Badge, Race Safety & Cleanup
- **Dual Allowlist Sync:** Add `'bridge-heal'` to `activity-export.js` `EVENTS`, and add `'bridge-healthy'`, `'bridge-degraded'`, `'bridge-unreachable'`, `'bridge-repaired'`, `'bridge-repair-failed'`, `'bridge-paused'` to BOTH `activity-export.js` `DIAGNOSTICS` AND `background.js:687` `logEvent` `codes`. Keep `logEvent` strictly above `async function updateBadge(` (`tests/background-state-tests.mjs:14-25`). Exclude `'bridge-heal'` with `bridge-healthy` / `bridge-paused` from `incidentLogs` in `persistIncidentLogAndStats()`.
- **Strictly Boolean `isBridgePayloadReady(payload)` + `classifyBridgeHealth(payload)`:**
  - `isBridgePayloadReady(payload)` returns strictly `true`/`false` (`false` on paused or unhealthy `tunnelHealth`).
  - `applyBridgeStatusBadge(bridgeState)` accepts `'ok' | 'paused' | 'needs-pair' | 'degraded' | 'unreachable'`. Whenever `job?.enabled` is true, **always defer to `updateBadge(job)`**! Otherwise show amber `'!'` for `'needs-pair' | 'degraded' | 'unreachable'`, and clear (`''`) for `'ok' | 'paused'`.
  - Add `let bridgeClearEpoch = 0;` incremented by `CLEAR_DATA`. `runBridgeSelfHealCheck()` captures `const epoch = bridgeClearEpoch;` before awaiting and aborts all storage writes / badge updates if `epoch !== bridgeClearEpoch`!
  - On `/ext/status` `401`/`403`: set `acBridgeHealth = { state: 'needs-pair', checkedAt }`, remove stale `acExtToken`, clear `ac-bridge-heal` alarm, apply badge `'needs-pair'`. On `/ext/repair` `HTTP 423` (or `classifyBridgeHealth === 'paused'`): treat as `'paused'` cleanly without retrying or marking `'bridge-repair-failed'`.

---

## 3. Alternatives Considered

1. **Delete `devices.html` and `setup.html` from git completely:** *Rejected.* `native-runtime-tests.yml` and `scripts/build-windows-preview-kit.py` require them as non-CWS internal/preview harness targets.
2. **Bump `package.json` & `package-lock.json` to `5.0.0`:** *Rejected.* `tests/npm-package-tests.mjs:307` and `BOOTSTRAP_VERSION = '0.3.0'` intentionally separate the npm CLI version.
3. **Auto-issue `extToken` from `/ext/hello` without a pair code:** *Rejected.* Preserves explicit operator proof via Win+R `AC_PAIR` or localhost `/api/open-pairing`.

---

## 4. Complete File Inventory, Disclosure Parity & Verification Criteria

### Modified / New Files
- **New:** `bridge/bridge-events.mjs`
- **Bridge & Packaging:** `bridge/mcp-security.mjs`, `bridge/one-click-engine.mjs`, `bridge/tunnel-supervisor.mjs`, `bridge/extension-pairing.mjs`, `bridge/streamable-http-server.mjs`, `bridge/windows-bridge-cli.mjs`, `bridge/Install-WindowsBridge.ps1`, `bridge/AgentContinueBridgeTray.ps1` ("26 Tools"), `native/desktop-commander/windows-full-mcp.mjs` (`SERVER_VERSION = '5.0.0'`), `scripts/package.py` (`CWS_PURE_STRIP_FILES = ("background.js", "activity-export.js")`), `.github/workflows/release.yml` (add `bridge/bridge-events.mjs` to bridge ZIP entries), `.github/workflows/test.yml` & `package.json` (`check` adds `bridge/bridge-events.mjs`, CI & `test` include `tests/connect-page-tests.mjs`).
- **Extension UI, Background & i18n:** `manifest.json` (`5.0.0`), `popup.html`, `popup.css`, `popup.js`, `connect.html`, `connect.css`, `connect.js`, `background.js`, `activity-export.js`, `i18n-html.js`, `i18n-popup.js`, `i18n-runtime.js`.
- **Docs (keep `docs/STORE-LISTING.en.md` `## Description` byte-identical; use full GitHub URLs, zero relative `docs/` links in ZIP docs):**
  - `CHANGELOG.md`, `README.md`, `README.zh-CN.md`, `PRIVACY.md` (disclose `'bridge-heal'`, the 6 `'bridge-*'` codes, `bridge-events.jsonl`, `acExtToken`, temporary `acPairCode`, `acBridgeHealth`, `acBridgeLastHealAt`, `agent-continue-bridge-diagnostics.json`), `docs/STORE-LISTING.en.md` (line 3 `**5.0.0**` + `## Detailed Review Reference (Not Store Copy)` ONLY!), `docs/CWS-PURE-LISTING.en.md`, `docs/ASSISTANTS.md`, `bridge/README.md`.
- **Tests:** `bridge/bridge.test.mjs`, `bridge/extension-pairing.test.mjs` (`5.0.0` version + all new endpoints/guards), `tests/background-state-tests.mjs`, `tests/support-tests.mjs`, `tests/public-documentation-tests.mjs`, `tests/device-integration-source-tests.mjs`, `tests/popup-device-status-tests.mjs` (all 5 popup source assertions at lines 109, 119, 133, 217, 228 aligned with `ui-v2-tests.mjs`), `tests/ui-v2-tests.mjs` (add `connect.html` route fixture, fix `permissions.contains` default for localhost bridge origin, update `:865-914` & `:1580` `configUnavailable` for `#connectComputer`/`#openConnectWizard`, test `#maintenancePromptCard` & `#bridgeLogsCard`), `tests/mv3-integration-tests.mjs` (click `#connectComputer` -> `connect.html`, then `page.goto` `devices.html?mode=browser-managed` directly), `tests/cross-browser-tests.mjs`, `tests/connect-page-tests.mjs`, `tests/cws-pure-tests.mjs`.

### Verification Criteria
All pass with 0 errors: `npm run check`, `npm run test:bridge`, `npm run test:safety`, `npm run test:cws-pure`, `npm run test:support`, `npm run test:devices`, `npm run test:setup`, `node --test tests/connect-page-tests.mjs tests/multi-site-adapters-tests.mjs tests/cross-browser-tests.mjs`, `node tests/ui-v2-tests.mjs`, `node tests/mv3-integration-tests.mjs`, `python -m unittest discover -s tests`, Cold Code Review (`PASS`), CI (`Extension checks` + `Experimental native runtime checks`), Release `v5.0.0` verified (`SHA256SUMS`, 4 extension ZIPs, bridge ZIP, PS1 AST), local Bridge synced with single `PID 22740` untouched, `python scripts/package.py --windows-preview`.
