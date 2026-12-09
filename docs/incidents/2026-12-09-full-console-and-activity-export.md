# 2026-12-09 — Full console error and empty activity export (v5.3.0)

Status: **fixed** · Affects: `5.3.0` unified dev load-unpacked build (Chrome / Edge / Firefox)

## Symptoms reported

Screenshot of the popup (English UI, `V5.3.0`) shows a red inline error at the
bottom of the Task tab:

```
Unable to open the full console.
```

The rest of the popup is healthy: `NOT STARTED`, `CONNECT THIS COMPUTER` button,
`Task / Prompts / Settings / Logs` tabs, `20:00` configured send interval,
`Target conversation · NOT BOUND`, `GEMINI / CLAUDE · NOT AUTHORIZED`.

The user also exported an activity report (`docs/incidents/2026-12-09-activity-export.json`):

```json
{
  "format": "agent-continue-activity",
  "version": 7,
  "extensionVersion": "5.3.0",
  "excludedEntries": 5,
  "logs": [],
  "deliveries": [],
  "coverage": { "logs": { "retained": 0, "omitted": 5 }, ... },
  "diagnosticsHealth": { "writeFailures": 0, "persistence": "unknown" }
}
```

So the one-click orchestration ran, but **all five of its log entries were
silently discarded**, leaving the user with no way to see what happened in the
background. Trying to expand the full console to inspect the logs then produced
the red error. The two defects compound into the reported "bug still exists".

## Root causes

### 1. `Unable to open the full console.` — dangling helper reference

`popup.js` had exactly one bare call left:

```js
// $('expand') click handler
await openExtensionPage(url.href);   // line 1478 before fix
```

but **no definition of `openExtensionPage` anywhere in the file**. During the
"absorb the device page" refactor, `openConnectWizardPage()` and its shared
helper `openExtensionPage()` were removed together and replaced by
`runOneClickConnect()`, while the `#expand` handler was overlooked.

Result: clicking the expand button throws `ReferenceError`, which the surrounding
`catch { tell(t('无法打开完整控制台。'), true); }` swallows and displays as the
red message. The full console never opens.

`git show HEAD~1:popup.js` confirmed the removed definition (lines 1391–1395):

```js
// Embedded browsers may drop an extension tab request without throwing.
async function openExtensionPage(url) {
  try { if (Number.isInteger((await chrome.tabs.create({ url }))?.id)) return; }
  catch { /* Same-tab navigation is available when a new tab is not. */ }
  location.assign(url);
}
```

### 2. Empty activity export — event whitelist does not know `bridge-auto`

`background.js` `autoConnectOrchestrator()` writes its trail through:

```js
const mark = async (message, code) => {
  trail.push({ at: Date.now(), message });
  try { await logEvent('bridge-auto', message, code ? { code, trigger: reason } : null); }
  catch { /* logs are best effort */ }
};
```

It emits exactly **five** records on the normal path (permissions, port
discovery, `/readyz`, pairing command, self-heal activation) — matching
`excludedEntries: 5` in the exported file.

`activity-export.js` `sanitizeLogCollection()` keeps an entry only when
`EVENTS.has(event)` is true. The `EVENTS` set contained `bridge-heal` but **not
`bridge-auto`**, so all five records were dropped: `retained: 0, omitted: 5`.
`popup.js` `eventLabels()` had the same gap, so even if the records reached the
Logs tab they would have been labelled with the generic "运行状态" fallback.

The six `bridge-*` diagnostic codes used by the orchestrator
(`bridge-healthy`, `bridge-degraded`, `bridge-unreachable`, `bridge-repaired`,
`bridge-repair-failed`, `bridge-paused`) were already present in both the
`DIAGNOSTICS` whitelist and the `background.js` write-side `codes` list — the
event name was the only missing piece. A full comparison of every literal
`logEvent('...')` name against `EVENTS` confirmed `bridge-auto` was the **only**
missing event.

`diagnosticsHealth.persistence: "unknown"` is the export builder's documented
default when no `storage.session` health record is available
(`activity-export.js:270`). `writeFailures: 0` confirms this is a benign
degraded/unknown marker, not a write failure and not a cause of the empty logs.

## Fixes

| File | Change |
| --- | --- |
| `popup.js` | Restore `openExtensionPage(url)` immediately before the `#expand` handler. It only opens `popup.html?view=full` (the single console, not a device/wizard page); the wizard opener stays removed. |
| `activity-export.js` | Add `'bridge-auto'` to `EVENTS` with an explanatory comment. |
| `popup.js` | Add `'bridge-auto': t('一键打通 · 后台编排')` to `eventLabels()`. |
| `i18n-popup.js` | Add `"一键打通 · 后台编排": "One-click connect · background orchestration"` so the English UI is correct. |
| `tests/support-tests.mjs` | Two regression tests: the five-record `bridge-auto` trail must export with `excludedEntries: 0`, and `popup.js` must define `openExtensionPage` while never opening `connect.html`. |

## Verification

- `node --check` on `popup.js`, `activity-export.js`, `i18n-popup.js`,
  `support.js`, `background.js`: all OK.
- `node --test tests/support-tests.mjs`: **35 pass / 0 fail** (including the two
  new regressions).
- Live replay of the exact five-record trail through `buildActivityExport()`:
  `excludedEntries = 0`, `logs.length = 5`, `coverage.logs = {retained:5, omitted:0}`,
  diagnostic codes preserved.
- Full static scan of every runtime JS entry point found no other dangling
  bare helper calls.
- Rebuilt `--dev-unpacked` archive and verified the fixed files are packaged.

## Notes for the next release

- `persistence: "unknown"` can be improved separately by writing a
  `diagnosticsHealth` record into `storage.session` on successful log writes;
  it is cosmetic here and deliberately out of scope for this incident.
- The device page files (`connect.html`, `devices.html`, `setup.html`) remain in
  the tree for compatibility but are never opened by the user flow.
