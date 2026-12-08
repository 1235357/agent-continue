# Design Document: Multi-Site Runtime Optional-Host Adapters (`v4.8.0` / Issue #12)

> **Status:** Approved Final Design (Reconciled through Cold Comprehension, Criticism, Readiness & r2 Design Gate Reviews)  
> **Tracks:** [GitHub Issue #12](https://github.com/1235357/agent-continue/issues/12)  
> **Target Release:** `v4.8.0` on branch `feat/multi-site-optional-host-adapters`

---

## 1. Problem

Up through `v4.7.0`, Agent Continue's **Windows Companion Bridge** and **OAuth 2.1 Public HTTPS MCP Hub** already connect **Google Gemini**, **Anthropic Claude**, and CLI/API MCP hosts to local Windows + SSH + Desktop Computer Use tools (`docs/ASSISTANTS.md`). However, the **Chrome MV3 extension** (scheduler, tab discovery/rebinding, readiness/receipt verification, content-script observer, and opt-in `autoAllow: true` routine tool-approval clicking) remains limited to `https://chatgpt.com/*`:

1. **Permission & Packaging Gate (`manifest.json`, `scripts/package.py`)**: Declares and validates only `https://chatgpt.com/*` for assistant automation.
2. **URL Routing & Background Discovery (`config.js`, `background.js`, `activity-export.js`)**: `validateTarget` rejects any host except `chatgpt.com`; `background.js` queries only `'https://chatgpt.com/*'`; `targetKind` / export telemetry only allow `'dot'` and `'chatgpt'`; dynamic optional host content scripts are not registered/injected when granted at runtime.
3. **DOM Adapters & Safety Guards (`adapter.js`, `content.js`, `editor-commit.js`, `dialog-classifier.js`)**:
   - **Google Gemini (`https://gemini.google.com/*`)**: Uses Angular Material + Quill (`rich-textarea .ql-editor[contenteditable="true"]`) where no Send button exists in the DOM while `.ql-blank` is active (`button[aria-label^="Dictate"]` swaps to `button[aria-label*="Send" i]` / `button.send-button` asynchronously after input), `<user-query>` / `<model-response>` (`.markdown.markdown-main-panel[aria-busy="true"]`) turns, and `<remy-confirmation-card-v2>` MCP approval banners (`"Let Gemini use <tool> ?"`, `"Don't allow"` / `"Allow once"` / `"Always allow"`, turning disabled via `[disabled]`, `[aria-disabled="true"]`, `.mat-mdc-button-disabled`, `.gem-button-disabled`). Moreover, Angular Material MDC `<button>` elements often contain `>= 5` child DOM nodes (`ripple`, `focus-indicator`, `touch-target`, `mat-icon`, label span) and leading/trailing icons (`<svg>`), which current `childElementCount > 4` and trailing-SVG checkmark heuristics falsely skip.
   - **Anthropic Claude (`https://claude.ai/*`)**: Uses ProseMirror inside `fieldset` (`div.ProseMirror[contenteditable="true"]`, `[data-testid="chat-input"]`), `[data-testid="user-message"]` user turns, nested assistant wrappers (`[data-is-streaming]` / `.font-claude-response` / `.font-claude-message`), and tool confirmation prompts (`Deny` / `Allow once` / `Allow for this chat` / `Always allow`).
   - **Multi-Turn Receipt & Manual-Handoff Failures**: `adapter.js` `messageKey(element)` returns generic `data-testid="user-message"` as a constant key on Claude (failing Turn 2+ `!beforeKeys.has(lastKey)`), while returning `null` fails `(!manualPending || lastKey)` at `adapter.js:2822-2823` and leaves Turn 1 React/Angular re-renders vulnerable to DOM-identity misses.
   - **Takeover & Non-Tool Auto-Allow Leakage Risks**: `tryReturnBrowserControl`, `checkTakeoverConversationPrompt`, `findDotSignInCardToken`, `observeIdleTakeoverPrompt`, and `background.js:2443, 2876, 2904` lack complete `isDot` isolation, and `adapter.js:1563, 1977` / `content.js:482` promote any weak `allow` + `deny` button pair without requiring explicit tool confirmation semantics on `!isDot` (risking unintended clicks on Gemini `<action-card>` workspace cards or Account Linking prompts).

### Scope & Hard Security / Store Invariants

- **In Scope (`v4.8.0` / Issue #12):** Google Gemini (`https://gemini.google.com/*`) and Anthropic Claude (`https://claude.ai/*`), with clean site-profile structure. DeepSeek / Kimi / GLM / MiniMax web UIs remain deferred to a future issue once live DOM inspection verifies custom MCP/composer flows (CLI/API Bearer MCP continues via `connect.html`).
- **Install-time `host_permissions` MUST remain strictly `["https://chatgpt.com/*"]`** across all packages (`manifest.json`, Windows release, Windows preview, Firefox, `--cws-pure`). Static `"content_scripts"` MUST remain `["https://chatgpt.com/*"]`.
- **Runtime-only Optional Assistant Hosts:** `https://gemini.google.com/*` and `https://claude.ai/*` live strictly in `"optional_host_permissions"`, granted only on explicit user gesture via `chrome.permissions.request`.
- **`autoAllow` stays `false` by default** and fail-closed on OAuth / login / Account Linking / SSO, CAPTCHA / 2FA, password/OTP fields, payment/destructive operations, and legally-binding consent.
- **`autoAuthorizeTakeover` MUST be strictly Dot-only (`isDot` / `targetKind === 'dot'`)** across `adapter.js`, `content.js`, and `background.js`.
- **Immutable Guardrails:** Never modify `docs/STORE-LISTING.en.md` `## Description`, never violate any of the 17 checks in `tests/release-safety-source-tests.mjs`, and never add banned tokens (`nativeMessaging`, `connectNative`, `install.ps1`, `devices.html`, `setup.html`) into `--cws-pure` files (`popup.*`, `connect.*`, `background.js` outside `@cws-device` blocks).

---

## 2. Technical Plan

1. **Manifest, Packaging & Setup Policy (`manifest.json`, `scripts/package.py`, `setup-entry.js`)**
   - Bump `manifest.json` `"version": "4.8.0"` and append `"https://gemini.google.com/*"`, `"https://claude.ai/*"` to `"optional_host_permissions"`; leave `"host_permissions"`, `"content_scripts"`, `"permissions"`, and `"content_security_policy"` untouched.
   - Add `OPTIONAL_ASSISTANT_ORIGINS = ("https://gemini.google.com", "https://claude.ai")` to `scripts/package.py`, updating `validate_windows_release`, `package_release(cws_pure=True)`, and `validate_cws_pure_archive` to expect those exact two optional assistant origins alongside existing reviewed origins (zero change to `host_permissions` or CSP; `--firefox` retains optional origins automatically and is verified in `tests/test_package.py`).
   - Fix `setup-entry.js` `hasWindowsInstallerDownloadPolicy` so reviewed optional entries (`http://127.0.0.1:39140/*`, `https://gemini.google.com/*`, `https://claude.ai/*`) in `optional_host_permissions` do not fail the installer network check when `WINDOWS_GRAPHICAL_DOWNLOAD_PERMISSIONS` and reviewed CSP are satisfied, while still rejecting unapproved origins and `<all_urls>`.

2. **Site Profiles, URL Validation & Permission-Gated Lifecycle (`config.js`, `background.js`, `activity-export.js`)**
   - Add `OPTIONAL_SITE_ORIGIN_MAP`, `OPTIONAL_ASSISTANT_ORIGINS`, `siteKindFromUrl(url)`, `isSupportedSiteOrigin(url)`, and update `validateTarget(url)` in `config.js`.
   - Update `background.js` and `activity-export.js` `targetKinds` / `TARGET_KINDS` to `['dot', 'chatgpt', 'gemini', 'claude']`.
   - Enforce `assertOptionalSitePermissionForUrl(url)` in every active/probe/resume/diagnostic entry point (`currentTab`, `probe`, `resolveTarget`, `resume`, `timingDiagnostics`) so revoked optional permissions fail closed (`paused` / clear error) without cross-routing or hanging in `busy`.
   - Serialize dynamic content-script sync (`id: 'ac-optional-sites'`) via `chrome.scripting.getRegisteredContentScripts` / `registerContentScripts` / `unregisterContentScripts`, deduplicating open-tab injection across `onInstalled`, `onStartup`, `permissions.onAdded`, `permissions.onRemoved`, and `SYNC_OPTIONAL_SITE_SCRIPTS` (`ownExtensionPage` restricted).
   - Gate `background.js` takeover paths (`runTakeoverReplyRound`, `handleDialogException:2876`, `handlePagePromptObserved:2904`) strictly on `targetKindFromUrl(job.url) === 'dot'`.
   - Guard `tabs.onUpdated:3326` so bound-tab navigations (`verifiedTopDocuments.has(tabId)`) off-origin (e.g., SSO redirect to `accounts.google.com`) are still handled instead of dropped early.

3. **Site-Aware Adapters, Receipt Hardening & Safety Isolation (`adapter.js`, `content.js`, `editor-commit.js`, `dialog-classifier.js`)**
   - Preserve exact Dot/ChatGPT selectors and `expected.pathname.startsWith('/dots/')` checks on `!isGemini && !isClaude` so `tests/editor-commit-tests.mjs` and `tests/release-adapter-tests.mjs` (`https://fixture.invalid/...`) pass unmodified.
   - Canonicalize multi-node turn queries in `adapter.js` (`messageNodes` outermost container filter — keeping `<model-response>` and outer Claude assistant wrapper intact, and reading reply/prompt text cleanly via `turnTextOf(node, role)`).
   - Upgrade `messageKey` + `rememberVisibleHistory` + `confirmSubmission`: ignore generic `data-testid` (`user-message`, `assistant-message`), assign deterministic ordinal+fingerprint keys on `isGemini || isClaude`, track `beforeUserCount`, and fix `manualPending` receipt acceptance on non-ID turns.
   - Align `findComposer` in `adapter.js` and `editor-commit.js` (checking zero turn boundaries before accepting `<form>`, supporting `input-area-v2`, `.input-area`, `fieldset`) and ensure `editor-commit.js` returns `'unsupported-view'` (never `'editor-model-unavailable'` or false `'composer-unavailable'`) for Quill / vanilla ProseMirror so `background.js:2028` cleanly enters `adapter.js` fallback.
   - Handle Gemini `.ql-editor` dynamic Send button mounting (`button.send-button` / `button[aria-label*="Send" i]`), chunking on `.ql-editor`, `.mat-mdc-button-disabled` / `.gem-button-disabled`, MDC buttons (`childElementCount <= 10` on native `<button>`/`[role="button"]`/`gem-button`), and explicit SVG checkmark matching (not empty/trailing SVGs on `!isDot` / MDC buttons).
   - Enforce strict `!isDot` fail-closed guards on `autoAllow` (`isToolContainer` required; no `groupDenies.length > 0` bypass on inline cards; expanded OAuth / Account Linking / SSO patterns) and strict `isDot` gating at the very top of `tryReturnBrowserControl`, `checkTakeoverConversationPrompt`, `findDotSignInCardToken`, and `observeIdleTakeoverPrompt`.

4. **UI, Per-Site Opt-In, Full Bilingual i18n, Privacy & Listing Sync**
   - Update `popup.html`, `popup.css`, `popup.js`, `connect.html`, `connect.js`, `i18n-html.js`, `i18n-popup.js`, `i18n-runtime.js`, `_locales/en/messages.json`, `_locales/zh_CN/messages.json`, `PRIVACY.md`, `docs/STORE-LISTING.en.md` (line 3, `## Detailed Review Reference`, `## Permission Justifications` — NEVER `## Description`), `docs/CWS-PURE-LISTING.en.md`, `docs/ASSISTANTS.md`, `bridge/README.md`, `README.md`, `README.zh-CN.md`, and `CHANGELOG.md`.

---

## 3. Alternatives Considered

| Decision | Chosen Approach | Rejected Alternative | Why Rejected |
| --- | --- | --- | --- |
| **Host Permission Model** | Runtime `optional_host_permissions` (`https://gemini.google.com/*`, `https://claude.ai/*`) + `chrome.scripting.registerContentScripts` | Install-time `host_permissions` or `<all_urls>` | Triggers broad CWS permission warning or violates least privilege (`validate_windows_release` rejects unreviewed hosts). |
| **Permission Granularity** | In `connect.html`, `guideGemini` requests only `gemini.google.com/*` and `guideClaude` requests only `claude.ai/*`; in `popup.html`, smart 1-click button requests active-tab origin if Gemini/Claude else requests both assistant origins together | Bundling unrelated origins in per-site guides, OR requiring 2 separate clicks in general Popup | Respects least privilege from assistant-specific flows while keeping Popup ergonomic in 1 click. |
| **Blank `/app` and `/new` URLs** | Require existing conversation IDs (`/^(?:\/u\/\d+)?\/app\/[A-Za-z0-9_-]+\/?$/` and `/^\/chat\/[A-Za-z0-9_-]+\/?$/`) | Binding bare `/app` or `/new` | First send redirects URL to `/app/<id>` / `/chat/<id>`, triggering pinned `target-changed` pause. |
| **`isDot` Detection** | `const isGemini = expected.hostname === 'gemini.google.com'; const isClaude = expected.hostname === 'claude.ai'; const isDot = !isGemini && !isClaude && expected.pathname.startsWith('/dots/');` | Requiring `hostname === 'chatgpt.com'` for `isDot` | Preserves `.invalid` test fixtures (`tests/editor-commit-tests.mjs:13, 367`, `tests/release-adapter-tests.mjs:172`) without leaking Dot logic onto Gemini/Claude. |
| **`tests/ui-v2-tests.mjs` Mock Isolation** | `popup.js` reads `optionalSites` strictly from `GET_STATE` (or `SYNC_OPTIONAL_SITE_SCRIPTS` response), never calling `chrome.permissions.contains` during `refresh()` | Calling `chrome.permissions.contains` in `popup.js` `refresh()` fallback | `tests/ui-v2-tests.mjs` overrides `chrome.permissions.contains` for `power` permission testing (`__uiMock.finishPermission` / `mock.grantPower`). |

---

## 4. Detailed Implementation

### 4.1 `manifest.json`, `scripts/package.py`, `setup-entry.js` & Packaging Tests

- **`manifest.json`**:
  - `"version": "4.8.0"`.
  - Append `"https://gemini.google.com/*"` and `"https://claude.ai/*"` to `"optional_host_permissions"`. Keep `"host_permissions": ["https://chatgpt.com/*"]`, static `"content_scripts"`, `"permissions"`, and `"content_security_policy"` identical.
- **`scripts/package.py`**:
  - Define `OPTIONAL_ASSISTANT_ORIGINS = ("https://gemini.google.com", "https://claude.ai")`.
  - Update `validate_windows_release`:
    ```python
    expected_optional_hosts = [
        *(origin + "/*" for origin in WINDOWS_INSTALLER_DOWNLOAD_ORIGINS),
        WINDOWS_BRIDGE_LOOPBACK_ORIGIN + "/*",
        *(origin + "/*" for origin in OPTIONAL_ASSISTANT_ORIGINS),
    ]
    ```
    (keeping `host_permissions == ["https://chatgpt.com/*"]` and `WINDOWS_RELEASE_CSP` unchanged).
  - Update `package_release` (`cws_pure`) & `validate_cws_pure_archive`:
    ```python
    CWS_PURE_OPTIONAL_HOSTS = [
        WINDOWS_BRIDGE_LOOPBACK_ORIGIN + "/*",
        *(origin + "/*" for origin in OPTIONAL_ASSISTANT_ORIGINS),
    ]
    ```
    (keeping `host_permissions == ["https://chatgpt.com/*"]` and `CWS_PURE_CSP` unchanged; zero banned tokens in `popup.*` / `connect.*`).
- **`setup-entry.js` (`hasWindowsInstallerDownloadPolicy`)**:
  - Allow reviewed non-installer optional host origins (`http://127.0.0.1:39140/*`, `https://gemini.google.com/*`, `https://claude.ai/*`) alongside `WINDOWS_GRAPHICAL_DOWNLOAD_PERMISSIONS`: require every entry of `WINDOWS_GRAPHICAL_DOWNLOAD_PERMISSIONS` to appear once in `manifest.optional_host_permissions`, require every item in `manifest.optional_host_permissions` to belong to the closed set `WINDOWS_GRAPHICAL_DOWNLOAD_PERMISSIONS ∪ {'http://127.0.0.1:39140/*', 'https://gemini.google.com/*', 'https://claude.ai/*'}` with zero duplicates, and verify `connect-src` satisfies `exactSources(connect[0].slice(1), ["'self'", ...installerOrigins]) || exactSources(connect[0].slice(1), ["'self'", 'http://127.0.0.1:39140', ...installerOrigins])`. Thus existing `tests/setup-entry-command-tests.mjs:74-95` (`desired`, `<all_urls>`, invalid `connect-src`) AND real `manifest.json` both behave accurately while rejecting duplicates and wildcard/arbitrary `connect-src` entries.
- **Packaging Tests Updated**:
  - `tests/cws-pure-tests.mjs:32`: expect `['http://127.0.0.1:39140/*', 'https://gemini.google.com/*', 'https://claude.ai/*']`.
  - `tests/setup-entry-command-tests.mjs:136`: update manifest compliance assertion to expect `[...installerOrigins.map(o => o + '/*'), bridgeOrigin + '/*', 'https://gemini.google.com/*', 'https://claude.ai/*']`, plus add test coverage in `setup-entry-command-tests.mjs` proving `hasWindowsInstallerDownloadPolicy` accepts real manifest origins and still rejects `https://example.com/*`, `<all_urls>`, duplicate `optional_host_permissions` entries, and `connect-src 'self' http://127.0.0.1:39140 https://evil.invalid`.
  - `tests/test_package.py`: update `desired["optional_host_permissions"]` (`line 865`), add negative assertion that adding `https://gemini.google.com/*` to `host_permissions` fails `validate_windows_release`, and verify `--firefox` preserves `optional_host_permissions` while keeping `host_permissions` strictly `["https://chatgpt.com/*"]`.

### 4.2 `config.js` — Canonical Site Profiles & Origin Helpers

```js
export const OPTIONAL_SITE_ORIGIN_MAP = Object.freeze({
  gemini: 'https://gemini.google.com/*',
  claude: 'https://claude.ai/*',
});
export const OPTIONAL_ASSISTANT_ORIGINS = Object.freeze(Object.values(OPTIONAL_SITE_ORIGIN_MAP));

export function siteKindFromUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.port) return null;
    if (url.hostname === 'chatgpt.com') {
      if (/^\/dots\/(?:home|[A-Za-z0-9_-]+(?:~[A-Za-z0-9_-]+)?)\/?$/.test(url.pathname)) return 'dot';
      if (/^\/(?:g\/[^/]+\/)?c\/[A-Za-z0-9_-]+\/?$/.test(url.pathname)) return 'chatgpt';
      return null;
    }
    if (url.hostname === 'gemini.google.com') {
      return /^\/(?:u\/\d+\/)?app\/[A-Za-z0-9_-]+\/?$/.test(url.pathname) ? 'gemini' : null;
    }
    if (url.hostname === 'claude.ai') {
      return /^\/chat\/[A-Za-z0-9_-]+\/?$/.test(url.pathname) ? 'claude' : null;
    }
    return null;
  } catch { return null; }
}

export function isSupportedSiteOrigin(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.port && ['chatgpt.com', 'gemini.google.com', 'claude.ai'].includes(url.hostname);
  } catch { return false; }
}

export function validateTarget(value) {
  return Boolean(siteKindFromUrl(value));
}
```

### 4.3 `background.js` & `activity-export.js` — Permission Gate, Serialized Script Sync & Takeover Isolation

- **Export Allowlist**:
  - `activity-export.js:25`: `const TARGET_KINDS = new Set(['dot', 'chatgpt', 'gemini', 'claude']);`.
  - `background.js:251`: `targetKindFromUrl(url)` -> `siteKindFromUrl(url) ?? undefined`; line `614` `targetKinds = ['dot', 'chatgpt', 'gemini', 'claude']`.
- **Optional Permission Gate (`readOptionalSitePermissions`, `assertOptionalSitePermissionForUrl`)**:
  - `readOptionalSitePermissions()`: queries `chrome.permissions?.contains?.({ origins: [origin] })` individually for `gemini` and `claude` (returning `false` if API absent or rejects).
  - `hasOptionalSitePermissionForUrl(url)`: determines `kind = siteKindFromUrl(url)`. Returns `true` ONLY when `kind === 'dot' || kind === 'chatgpt'`. For `'gemini'` or `'claude'`, returns `(await chrome.permissions?.contains?.({ origins: [OPTIONAL_SITE_ORIGIN_MAP[kind]] })) === true` (fail-closed on `null`, unknown hosts, or absent permissions API).
  - `queryGrantedTargetTabs()`: builds target query patterns (`'https://chatgpt.com/*'` plus any granted `OPTIONAL_SITE_ORIGIN_MAP[kind]`), passing scalar `'https://chatgpt.com/*'` when only ChatGPT is granted or the array when optional hosts are granted; replaces ALL hardcoded `chrome.tabs.query({ url: 'https://chatgpt.com/*' })` callers (`1562` `availableTargets` — also filtering by `hasOptionalSitePermissionForUrl(tab.url)`, `1578` `timingDiagnostics`, `2095` `resolveTarget`, `3050` `rebindOrphanedJobIfUnique`, and `syncOptionalSiteContentScripts`).
  - **Enforce fail-closed permission checks everywhere active execution happens**:
    1. `currentTab`: after `assertSupportedTab(tab)`, if `!(await hasOptionalSitePermissionForUrl(tab.url))` throw `fail(t('请先授予 Gemini 或 Claude 的页面访问权限，再绑定或检查会话。'))`.
    2. `probe`: at top before `executePage`, if `!(await hasOptionalSitePermissionForUrl(tab.url))` return `{ status: 'blocked', pauseJob: true, revokedPermission: true, message: t('该站点的可选页面权限已被撤销；任务已暂停，请重新授权后再继续。'), diagnosticCode: 'composer-unavailable' }`.
    3. `timingDiagnostics`: verify `hasOptionalSitePermissionForUrl(tab.url)` (throwing same fail message if revoked) before `chrome.scripting.executeScript`.
    4. `resolveTarget`: verify `await hasOptionalSitePermissionForUrl(snapshot.url)` FIRST; if revoked (`false`), return `{ status: 'blocked', pauseJob: true, revokedPermission: true, diagnosticCode: 'composer-unavailable', message: t('该站点的可选页面权限已被撤销；任务已暂停，请重新授权后再继续。') }`.
    5. `finishRoundLocked` (`before line 2278`), `checkReplyTurn` (`line 2544`), and `handlePagePromptObserved` (`before line 3021`): whenever `result.status === 'blocked' && (result.pauseJob === true || result.revokedPermission === true)`, `checkReplyTurn` fast-returns that result directly, `finishRoundLocked` calls `pauseLocked(job, result.message, 'paused', buildRoundDiag(result.diagnosticCode || 'target-closed', job))` (stopping any `60s` retry loop!), and `handlePagePromptObserved` pauses via `pauseLocked` inside `transact` instead of resetting to idle (`3021`). Using allowed diagnostic `'target-closed'` / `'composer-unavailable'` preserves `activity-export.js` and `PRIVACY.md` diagnostic invariants cleanly.
    6. `resume`: inside `transact` (before mutating/persisting state), verify `await hasOptionalSitePermissionForUrl(current.url)`; throw clear error if revoked.
- **Serialized Dynamic Content-Script Registration (`OPTIONAL_CONTENT_SCRIPT_ID = 'ac-optional-sites'`)**:
  - `syncOptionalSiteContentScripts({ injectAllGrantedTabs = false } = {})` chained onto a module-level `optionalScriptSyncQueue = Promise.resolve()`:
    - Compute `grantedOptional` origins via `readOptionalSitePermissions()`.
    - Query `existing = await chrome.scripting?.getRegisteredContentScripts?.({ ids: [OPTIONAL_CONTENT_SCRIPT_ID] }).catch(() => [])`.
    - If `grantedOptional.length === 0`: unregister `[OPTIONAL_CONTENT_SCRIPT_ID]` if `existing?.length`.
    - Else if existing matches differ from `grantedOptional`: unregister if present, then `registerContentScripts([{ id: OPTIONAL_CONTENT_SCRIPT_ID, matches: grantedOptional, js: ['dialog-classifier.js', 'content.js'], runAt: 'document_idle', persistAcrossSessions: true }])`.
    - If `injectAllGrantedTabs`: query all granted target tabs ONCE via `queryGrantedTargetTabs()` (`chrome.tabs.query` passing scalar `'https://chatgpt.com/*'` when only ChatGPT is granted, or `[...]` when optional hosts are granted), skip `discarded`/`frozen`, and inject `['dialog-classifier.js', 'content.js']` + `SCAN_DIALOG_CONTEXT` ONCE (fixing the double-injection bug in `onInstalled` lines `3492-3501` by using a single injection pass!).
  - Hook into `runtime.onInstalled` (`injectAllGrantedTabs: true`), `runtime.onStartup` (`injectAllGrantedTabs: true`), `permissions.onAdded` (`injectAllGrantedTabs: true`), `permissions.onRemoved` (`injectAllGrantedTabs: false`), and `SYNC_OPTIONAL_SITE_SCRIPTS` (`if (!ownExtensionPage) throw fail(...)`!).
- **Strict `targetKind === 'dot'` Takeover Guard & Nav Tracking (`background.js`)**:
  - `runTakeoverReplyRound` (`2443`), `handleDialogException` (`2876`), `handlePagePromptObserved` (`2904`): require `targetKindFromUrl(job.url) === 'dot'`! On Gemini/Claude/ChatGPT, an `oauth-popup` ALWAYS falls into `else` (`2879`) and pauses with `oauth-required` + diagnostic `'oauth-required'`, even when `autoAuthorizeTakeover` is `true`!
  - `start()` (`1651` & `1669`): check `siteKindFromUrl(tab.url) === 'dot'` for `.identity` requirement (`1651`), and compute fallback title via helper `defaultTargetTitle(tab.url)` -> `'Your dot' | 'Google Gemini' | 'Claude' | 'ChatGPT'` (`1669`, `1562`).
  - `GET_STATE`: attach `optionalSites: await readOptionalSitePermissions()`.
  - `tabs.onUpdated` (`3326`): `if (candidateUrl && !isSupportedSiteOrigin(candidateUrl) && !verifiedTopDocuments.has(tabId)) return;` so active bound tabs redirecting off-origin (e.g., to `accounts.google.com`) still trigger target-changed protection!
  - Update error strings at `788`, `1144`, `1731` to include ChatGPT / Your dot / Gemini / Claude cleanly.

### 4.4 `adapter.js`, `content.js`, `editor-commit.js`, `dialog-classifier.js`

#### Site Classification & Shared Selector Construction
- **`adapter.js` (`pageAction`) & `editor-commit.js`**:
  ```js
  const expectedParsed = new URL(args.expectedUrl);
  const isGemini = expectedParsed.hostname === 'gemini.google.com';
  const isClaude = expectedParsed.hostname === 'claude.ai';
  const isDot = !isGemini && !isClaude && expectedParsed.pathname.startsWith('/dots/');
  ```
- **`content.js`**:
  ```js
  const hostNow = typeof window !== 'undefined' ? String(window.location?.hostname || '') : '';
  const pathNow = typeof window !== 'undefined' ? String(window.location?.pathname || '') : '';
  const isGeminiSite = () => (typeof window !== 'undefined' ? window.location?.hostname : '') === 'gemini.google.com';
  const isClaudeSite = () => (typeof window !== 'undefined' ? window.location?.hostname : '') === 'claude.ai';
  const isDotPage = () => {
    if (typeof window === 'undefined') return false;
    const h = window.location?.hostname || '';
    const p = window.location?.pathname || '';
    return h !== 'gemini.google.com' && h !== 'claude.ai' && p.startsWith('/dots/');
  };
  ```
- **Per-Site Selectors (preserving ChatGPT & Dot strings identically when `!isGemini && !isClaude`!)**:
  - `editorSelector`:
    - `isDot`: existing Dot selector
    - `isGemini`: `'rich-textarea .ql-editor[contenteditable="true"], .ql-editor[contenteditable="true"][role="textbox"], div[contenteditable="true"][aria-label*="Gemini" i]'`
    - `isClaude`: `'div.ProseMirror[contenteditable="true"], [data-testid="chat-input"][contenteditable="true"], [contenteditable="true"][role="textbox"]'`
    - else (`chatgpt`): `'#prompt-textarea, form[data-chatgpt-composer] .ProseMirror[contenteditable="true"], .ProseMirror[contenteditable="true"]'`
  - `composerSelector` / `findComposer` (IDENTICAL in BOTH `adapter.js:619-643` and `editor-commit.js:145-170`, + `isIdleForTakeover` in `content.js`!):
    - `turnBoundarySelector`:
      `isGemini ? 'user-query, user-query-content, model-response, model-response-content' : isClaude ? '[data-testid="user-message"], [data-is-streaming], .font-claude-response, [data-testid="assistant-message"]' : 'article.message-row, [data-message-author-role], article[data-testid^="conversation-turn-"]'`
      *(Notice on ChatGPT/Dot this matches `tests/editor-commit-tests.mjs:165` verbatim!!)*
    - Candidate lookup order: check `[data-composer-root]`, `input-area-v2`, `.input-area`, `fieldset`, `form` (ONLY accepting a matched candidate if `!candidate.querySelectorAll(turnBoundarySelector).length`!), `[data-composer-body]`, `[data-composer-footer-responsive]`, falling back to `editor.parentElement`, then climb up to 4 wrappers skipping `MAIN`/`HEADER`/`NAV`/`ASIDE`, rejecting containers with `> 1` editor or `> 0` `turnBoundarySelector` nodes, and accepting `data-composer-root`, `INPUT-AREA-V2`, `.input-area`, `FIELDSET`, `FORM`, or `[data-composer-footer-responsive]`.
  - `sendSelector` (`adapter.js:416`, `editor-commit.js:215`): add `, button.send-button`; in `editor-commit.js:208-214` `isExcludedNonSendButton`, add `|| Boolean(button.matches?.(stopSelector))` matching `adapter.js:414`.
  - `stopSelector` (`adapter.js:305`, `content.js:54`, `editor-commit.js:185`): add `, button.stop-button`.
  - `busySelector` (`adapter.js:307`): append `isGemini ? ', .markdown.markdown-main-panel[aria-busy="true"], model-response [aria-busy="true"]' : isClaude ? ', [data-is-streaming="true"]' : ''`.
  - `userSelector`:
    - `isGemini`: `'user-query, user-query-content'`
    - `isClaude`: `'[data-testid="user-message"], [data-message-author-role="user"]'`
    - `isDot` / `chatgpt`: unchanged (`content.js:64` `userTurnSelector`: `'article.message-row.self, [data-message-author-role="user"], article.self, [data-chatgpt-search-unit-key$=":user"], user-query, user-query-content, [data-testid="user-message"]'`)
  - `assistantSelector`:
    - `isGemini`: `'model-response, model-response-content'`
    - `isClaude`: `'[data-is-streaming], .font-claude-response, .font-claude-message, [data-testid="assistant-message"], [data-message-author-role="assistant"]'`
    - `isDot` / `chatgpt`: unchanged
  - **Outermost Turn Dedup & Text Helper (`adapter.js` & `content.js`)**:
    - In BOTH `adapter.js` (`messageNodes`) and `content.js` (`getDedupedUserTurns` at `225-238` and `recentTurns` at `317`): filter out any matched `target` that is contained inside an earlier matched `target`, keeping the outer turn container whole (`<model-response>`, `<user-query>`, `[data-is-streaming]` / `.font-claude-response` outer wrapper) so counts and 2-slot recent-turn checks never double-count nested elements and `<remy-confirmation-card-v2>` remains inside `turnRoot`.
    - Add `turnTextOf(el, role)`: on `isGemini`, prefer `el.querySelector?.('.query-text')` (user) or `el.querySelector?.('.markdown.markdown-main-panel')` (assistant) falling back to `el`; use `turnTextOf` for `stopMarkers` and `confirmSubmission` receipt text comparison (`receiptText` at `adapter.js:2818-2821`).
  - **Receipt Hardening (`adapter.js` `messageKey` & `confirmSubmission`)**:
    - Define `genericTurnTestIdPattern = /^(?:user|assistant|human|model|chat)[-_]?(?:message|turn|query|response)$/i`. Only return `data-testid` if `!genericTurnTestIdPattern.test(tid)`.
    - Update `messageKey(element, fallbackIndex = null)` and pass `idx` / `currentUserNodes.length - 1` at `rememberVisibleHistory` and `confirmSubmission` (`adapter.js:2816`). Track `let beforeUserCount = 0` inside `rememberVisibleHistory`: when `isGemini || isClaude`, if an element lacks an explicit unique server ID (`data-message-id`, `modernMessageKey`, non-generic `data-testid`, `id`), construct deterministic fingerprint key `turn:${fallbackIndex ?? 0}:${clean(turnTextOf(node, 'user')).slice(0, 80)}`.
    - Track `{ nodes, keys, beforeUserCount }`: in `confirmSubmission`, `currentUserNodes = messageNodes('user')`, `last = currentUserNodes.at(-1)`, `lastKey = messageKey(last, currentUserNodes.length - 1)`. Compute `hasGrowthOrReplacement = !beforeMessages.has(last) && (!lastKey || !beforeKeys.has(lastKey))`. And for manual submission: `(!manualPending || Boolean(lastKey) || ((isGemini || isClaude) && currentUserNodes.length > beforeUserCount))`.
    - Thus repeated identical prompts get `turn:1:... != turn:0:...`, Angular/React clone re-renders match `beforeKeys.has("turn:0:...")` (preventing false `'sent'`), and `manualPending` always has a valid key!
  - **Gemini Dynamic Send Button, Chunking & MDC Button Support (`adapter.js`, `editor-commit.js`, `content.js`)**:
    - `editor-commit.js:178-184`: returns `result('unsupported-view')` for `.ql-editor` / vanilla ProseMirror (NEVER `'editor-model-unavailable'`).
    - `adapter.js:2684`: chunked insertion runs when `value && (editor.classList.contains('ProseMirror') || editor.classList.contains('ql-editor') || isDot || isGemini) && (value.length > 1000 || manyLines)`.
    - `adapter.js:577, 1589`, `content.js:330, 424`, and `editor-commit.js:255-256` (`enabled` & `isOptionDisabledOrBusy` & observer enabled filter): reject `.mat-mdc-button-disabled`, `.gem-button-disabled`, and `.closest('.mat-mdc-button-disabled, .gem-button-disabled')` alongside `disabled` and `aria-disabled="true"`.
    - `adapter.js:3026-3031, 3047-3102`: update `findSendButton` `preferred` check to include `b.classList?.contains('send-button')`; initialize `geminiSendDeadline = isGemini && sendMethod === 'auto' ? Math.min(buttonDeadline, Date.now() + 2000) : 0` at `3048`; when `isGemini && !observedSend && Date.now() < geminiSendDeadline`, `await wait(120)` and `continue` (without falling through to the duplicate `wait(150)` at `3101`) so dynamically mounted `button.send-button` is clicked reliably once Angular mounts it.
    - MDC button DOM depth (`adapter.js:978, 1435, 1768` & `content.js:330, 423`): unify ALL button depth checks to `(el.matches?.('button, [role="button"], gem-button') ? el.childElementCount > 10 : el.childElementCount > 4)` so Angular Material MDC buttons (which routinely nest `5-7` ripple/focus/touch/icon/label spans, including Retry / Continue generating and confirmation buttons) are never skipped!
    - SVG checkmark false-positive guard (`adapter.js:1594-1610`): gate **both** `1600` (`!svg.children?.length`) and `1601-1602` (`pillEl.firstChild < svg`) behind `isDot && !isMdcOrGemButton` (keep `1600-1602` untouched on `isDot` so `tests/approval-boundary-tests.mjs:53-59` passes), while on `!isDot` / MDC buttons rely only on explicit checkmark class/aria/data-icon (`/check|tick|selected|done/i`), `aria-checked`/`aria-pressed`/`aria-selected`, `data-state`, Unicode `[✓✔☑]`, and disabled classes (`.mat-mdc-button-disabled`, `.gem-button-disabled`).
  - **Hardened Inline Turn Scoping, `autoAllow` Fail-Closed Guards, & `isDot` Takeover Gating**:
    - Update **ALL** inline turn/excluded selectors in `adapter.js` (`728, 814, 972, 996, 1321, 1325, 1329, 1333, 1382, 1516, 1538, 1618, 1679, 1729, 1791, 1911, 1941, 1945, 1966`), `content.js` (`54, 57-64, 231, 246, 317, 326, 330, 351, 381, 385, 423-424, 594, 666-668, 930, 944`), and `dialog-classifier.js` (`96, 279, 312, 355, 356, 401, 414`) with Gemini (`user-query`, `model-response`, `remy-confirmation-card-v2`, `action-card`, `rich-textarea .ql-editor[contenteditable="true"]`) and Claude (`[data-testid="user-message"]`, `[data-is-streaming]`, `.font-claude-response`, `[data-testid="tool-use-approval"]`, `.ProseMirror[contenteditable="true"]`) equivalents! Notice `dialog-classifier.js:356` `isDot` uses `!isGemini && !isClaude && pathname.includes('/dots/')`.
    - Add `(?:let|allow)\s+(?:chatgpt|dot|gemini|claude)\s+(?:use|to\b)` and `(?:允许|让)\s*(?:chatgpt|dot|gemini|claude)\s*(?:使用|访问|调用|运行|执行)` across ALL FOUR patterns (`adapter.js:1318, 1324`, `content.js:33`, `dialog-classifier.js:401`)!
    - On `content.js:930`: add `[data-is-streaming="true"]` to `noiseContainerSelector`, **exempting** interactive/approval elements (`!n?.closest?.('[data-testid="tool-use-approval"], remy-confirmation-card-v2, action-card, button, [role="button"], [role="dialog"]')`) so mid-stream Claude tool-use approvals still wake the observer immediately; `attributeFilter` (`content.js:944`) adds `'aria-busy'`, `'data-is-streaming'`, `'class'` so MDC `.mat-mdc-button-disabled` and streaming completion wake immediately!
    - On `!isDot` (`adapter.js:1563, 1977`, `content.js:482`): REQUIRE `isToolContainer` (`hasToolText === true`)! Remove the `!isToolContainer && groupDenies.length > 0` promotion on non-Dot hosts so Gemini Workspace `<action-card>` accept/cancel buttons CANNOT auto-click unless explicit MCP/tool execution language (`Let Gemini use`, `Let Claude use`, `wants to use`, `Always allow`, `Allow once`, `Allow for this chat`, etc.) matches AND zero OAuth / Account Linking / CAPTCHA / Workspace external action / destructive / binding consent exclusions match!
    - Scan inline non-assistant cards (`action-card`, `remy-confirmation-card-v2`, inline button groups without tool keywords) inside `detectAuthOrLoginBlock` (`adapter.js:725-735`) / before `!isToolContainer` skip at `1563` so an inline `<action-card>` displaying Account Linking / OAuth (`"Requires account linking"` + `[Link account]`/`[Cancel]`) immediately returns `'oauth-required'` under **both** `autoAllow: false` and `autoAllow: true`! Expand `authTextPattern` (`adapter.js:701`, `content.js:30`, `dialog-classifier.js:235, 329`) AND `isAuthOption` (`adapter.js:1961-1962`) to include `account[\s-]?linking`, `link\s+(?:your\s+)?accounts?`, `requires?\s+account\s+linking`, `sign\s+in\s+with\s+(?:anthropic|google|microsoft|apple|github|openai)`, `continue\s+with\s+(?:google|microsoft|apple|github|anthropic|sso|email)`.
    - Add **`if (!isDot) return null;` at line 825 (`tryReturnBrowserControl`) and line 888 (`checkTakeoverConversationPrompt`) in `adapter.js`**, and **`if (!isDotPage()) return null;` at line 538 (`findDotSignInCardToken`) and line 660 (`observeIdleTakeoverPrompt`) in `content.js`**, plus `!isDot` `surface` detection (`1911, 1966`) recognizing `model-response`, `remy-confirmation-card-v2`, `.font-claude-response`.
    - Add DOM drift telemetry observation (`adapter.js:2094` / `metrics.observations.turnStructureMissing = true` when a known Gemini/Claude composer is present and `<main>` has text > 200 chars yet `user` + `assistant` selector counts are both 0).

### 4.5 Concrete UI, `i18n`, Privacy & Documentation Contract

- **`popup.html` & `popup.css`**:
  - Line `32` fallback: `'先设置提示词，再绑定你的 dot、ChatGPT、Gemini 或 Claude 会话。'`
  - Line `40` helper: `'支持 Your dot、ChatGPT（默认），以及按需授权后的 Gemini 和 Claude 已有对话。后台发送不切换标签页、不使用系统剪贴板。'`
  - Line `91` keep-active notice: keep clear spacing and `overflow-wrap: anywhere` so at `380x700` there is `0px` horizontal overflow (`浏览器的冻结 / 睡眠是另一层机制。请将 <strong>chatgpt.com</strong>、<strong>gemini.google.com</strong>、<strong>claude.ai</strong> 加入 Chrome / Edge 的“始终保持活动”网站列表。扩展不会为唤醒页面而切换你的标签页。`).
  - Inside `.target-card` (strictly OUTSIDE `@cws-device` comments, zero CWS-banned tokens!):
    ```html
    <div class="optional-sites-row" id="optionalSitesRow">
      <span id="optionalSitesState" class="quiet-tag optional-sites-tag">Gemini / Claude · 未授权</span>
      <button id="enableOptionalSites" type="button" class="small-button">授权访问 Gemini / Claude</button>
    </div>
    ```
  - CSS in `popup.css`: `.optional-sites-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: 8px; }` and `.optional-sites-tag { white-space: normal; max-width: 100%; }` (`overflowX === 0` verified at `1280x820` & `380x700`).
- **`popup.js`**:
  - Track `optionalSites = { gemini: false, claude: false }` updated ONLY from `GET_STATE` (`state.optionalSites`) and `SYNC_OPTIONAL_SITE_SCRIPTS` response (NEVER calling `chrome.permissions.contains` in `refresh()`, keeping `tests/ui-v2-tests.mjs` `__uiMock.finishPermission` untouched!).
  - Render `#optionalSitesState` & `#enableOptionalSites` in `paint(job)` (running on every render & language change after `static-locale.js` `renderStatic()`):
    - Both granted -> `'Gemini & Claude · 已授权'` / disable or hide button (`hidden = true`)
    - Gemini only -> `'已授权 Gemini · Claude 未授权'` / button shows `'授权访问 Claude'`
    - Claude only -> `'已授权 Claude · Gemini 未授权'` / button shows `'授权访问 Gemini'`
    - Neither -> `'Gemini / Claude · 未授权'` / button shows `'授权访问 Gemini / Claude'`
  - `#enableOptionalSites` click handler: synchronously builds `originsToRequest` (`gemini` missing + `claude` missing), calls `await chrome.permissions.request({ origins: originsToRequest })` directly from user gesture (zero prior `await`), then calls `await request({ type: 'SYNC_OPTIONAL_SITE_SCRIPTS' })` if granted, then `await refresh()` and shows feedback.
  - Fallback target labels (`renderTargets()` & `popup.js`): `'Your dot'`, `'Google Gemini'`, `'Claude'`, `t('ChatGPT 对话')`; fallback statusText (`line 424`): `t('先设置提示词，再绑定你的 dot、ChatGPT、Gemini 或 Claude 会话。')`.
- **`connect.html` & `connect.js`**:
  - Add exact `#optionalSitesBar` inside `#panelPublicHub` directly above `#secretsCard` (shown cleanly when `activeAssistant === 'gemini' || activeAssistant === 'claude'`):
    - Span `#lblOptionalSitePerm` + Status pill `#optionalSiteStatusPill` + Button `#enableOptionalSitesConnect` (per-site least privilege: when `activeAssistant === 'gemini'` requests ONLY `['https://gemini.google.com/*']`; when `activeAssistant === 'claude'` requests ONLY `['https://claude.ai/*']`).
    - Wire ALL new element IDs (`lblOptionalSitePerm`, `optionalSiteStatusPill`, `enableOptionalSitesConnect`) cleanly into `connect.js` `I18N.zh_CN`, `I18N.en`, and `renderState()`, checking `chrome.permissions?.contains` ONLY if available (tolerating absent `chrome.permissions` / `chrome.runtime.sendMessage` gracefully in unit/E2E mocks), and zero banned CWS tokens.
- **`i18n-html.js`, `i18n-popup.js`, `i18n-runtime.js`, `_locales/en/messages.json`, `_locales/zh_CN/messages.json`**:
  - Add exact English translations for every new/updated string; keep the 7 tested `popup.html` strings in `tests/i18n-tests.mjs:33-55` verbatim; update `_locales/*/messages.json` description (`<= 132` chars, zero CJK).
- **Privacy, Store & Version Docs (`4.7.0 -> 4.8.0`)**:
  - Bump version to `4.8.0` in `manifest.json`, `bridge/streamable-http-server.mjs`, `native/desktop-commander/windows-full-mcp.mjs`, `bridge/extension-pairing.test.mjs`, `docs/ASSISTANTS.md`, `docs/CWS-PURE-LISTING.en.md`, `bridge/README.md`, `README.md`, `README.zh-CN.md`, `CHANGELOG.md`.
  - Update `PRIVACY.md` (`lines 5, 80, 144` and `## Permissions`: add `gemini` and `claude` to `targetKind`, add runtime optional host permissions `https://gemini.google.com/*` and `https://claude.ai/*`, update page-scope descriptions beyond `chatgpt.com`-only wording) and `docs/STORE-LISTING.en.md` (line 3 **`4.8.0`**, `## Detailed Review Reference`, `## Permission Justifications` — strictly preserving `## Description` untouched!). Check all relative links per `tests/public-documentation-tests.mjs:160-169` (never add relative links to `docs/ASSISTANTS.md`, which is outside `PUBLIC_DOCS` in `scripts/package.py:87-95` — use full GitHub URLs or plain text) and Store tests per `tests/support-tests.mjs:491-519`.

### 4.6 Failure Modes & Recovery

1. **Optional permission denied**: Extension stays on `chatgpt.com/*`; `#enableOptionalSites` / `#enableOptionalSitesConnect` remain interactive; Gemini/Claude tabs never appear in `#targetSelect`.
2. **Optional permission revoked while job active**: `chrome.permissions.onRemoved` unregisters `'ac-optional-sites'`; `resolveTarget` / `probe` / `currentTab` / `resume` / `timingDiagnostics` fail closed immediately (`paused` + translated diagnostic), never hanging `'busy'` and never rerouting to another tab.
3. **Browser restart after grant**: `persistAcrossSessions: true` on `registerContentScripts` + `onStartup` re-sync ensures Gemini/Claude content scripts run on restored tabs; `rebindOrphanedJobIfUnique` reconnects the pinned URL cleanly.
4. **Bare `/app` or `/new` open**: Rejected cleanly by `validateTarget` until user opens an existing conversation (`/app/<id>` / `/chat/<id>`).
5. **Concurrent `onInstalled` / `onAdded` / `SYNC_OPTIONAL_SITE_SCRIPTS`**: Serialized queue `optionalScriptSyncQueue` guarantees zero duplicate-script errors and single content-script injection per open tab.

### 4.7 Concrete Acceptance & Regression Suite

1. Existing suites: `npm run check`, `npm run test:bridge`, `npm run test:safety`, `npm run test:support`, `npm run test:setup`, `npm run test:cws-pure` (with `tests/cws-pure-tests.mjs` updated), `python -m unittest discover -s tests` (covering `--windows-release` and `--firefox`), `node --test tests/auto-allow-optin-tests.mjs tests/approval-boundary-tests.mjs tests/connect-page-tests.mjs tests/release-adapter-tests.mjs tests/editor-commit-tests.mjs tests/cross-browser-tests.mjs`, and `node tests/ui-v2-tests.mjs`.
2. New **`tests/multi-site-adapters-tests.mjs`** (wired into `package.json` `"test"`):
   - `config.js` URL matrix (`chatgpt.com`, `/dots/`, `gemini.google.com/app/<id>`, `gemini.google.com/u/1/app/<id>`, `claude.ai/chat/<id>` valid; bare `/app`, `/u/1/app`, `/customize/connectors`, `/gems/foo`, `/new`, `/settings`, bad ports/protocols/lookalikes rejected).
   - `activity-export.js` retains `'gemini'` and `'claude'` `targetKind` while stripping arbitrary strings.
   - `background.js` optional host lifecycle: `availableTargets` hides ungranted Gemini/Claude tabs and surfaces them upon grant; `syncOptionalSiteContentScripts` registers `'ac-optional-sites'` for granted hosts only, avoids double-injection, unregisters on `onRemoved`; `resolveTarget`, `probe`, `resume`, `timingDiagnostics`, `checkReplyTurn` (`awaitingReply === true`), and `handlePagePromptObserved` fail closed and pause immediately when revoked (zero `60s` infinite loops); `oauth-popup` with `autoAuthorizeTakeover: true` pauses with `'oauth-required'` on Gemini/Claude (Dot-only gating!).
   - **Real Chromium Playwright — Google Gemini fixture**:
     - `rich-textarea .ql-editor.ql-blank` + `Dictate` button swapping to `button.send-button[aria-label="Send message"]` after `220ms` async render + `> 1000`-char chunking test + `unsupported-view` from `editorCommit` cleanly falling through to `fill()`.
     - Turn 1 + Turn 2 `<user-query>` receipts (including repeated identical prompt AND `manualPending` with `lastKey: null` style fallback!).
     - `<remy-confirmation-card-v2>` with 5+ child Angular Material MDC `<button>`s (`Don't allow`, `Allow once`, `Always allow`, plus empty `<svg></svg>` icon placeholder): `autoAllow: false` returns `approval-required`; `autoAllow: true` clicks `"Let Gemini use <tool> ?"` (even without `"Always allow"` / `"wants to use"`) and clicks `Always allow`; once `.mat-mdc-button-disabled` / `.gem-button-disabled` is applied, card is ignored; MDC `Retry` (`5+` child spans) recovers cleanly; `<action-card>` with non-tool Workspace text (`Confirm` / `Cancel`) is NOT auto-clicked; inline `<action-card>` `Account linking` pauses with `'oauth-required'` under **both** `autoAllow: false` and `autoAllow: true`; `CAPTCHA` / `autoAuthorizeTakeover: true` handback text do NOT auto-click or trigger Dot takeover!
   - **Real Chromium Playwright — Anthropic Claude fixture**:
     - `div.ProseMirror[contenteditable="true"]` inside `fieldset`, Turn 1 & Turn 2 `[data-testid="user-message"]` proving zero `beforeKeys` collision + clone re-render resilience + nested `[data-is-streaming]` / `.font-claude-response` single-turn dedup + `aria-busy` / `data-is-streaming="true"` idle gating + `Allow for this chat` / `Allow once` / `Always allow` priority + OAuth / `Sign in with Anthropic` fail-closed.
   - **`content.js` observer + `dialog-classifier.js` tests**: `<remy-confirmation-card-v2>` wake on `ROUTINE_APPROVAL_OBSERVED` (ignoring `.mat-mdc-button-disabled`), mid-stream Claude `[data-is-streaming="true"]` containing `[data-testid="tool-use-approval"]` triggers `ROUTINE_APPROVAL_OBSERVED`, `data-is-streaming` mutation wake, `.ql-editor` noise suppression, and zero `TAKEOVER_PROMPT_OBSERVED` on non-Dot hosts.
