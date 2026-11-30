# Receipt — boot-observer run receipts and four release-blocking gates

Date: 2026-11-30, Windows 10.0.26300 x64, standard user session (last boot 2026-11-28T22:05:02.5-06:00).
Purpose: record the evidence behind the four fixes completed after `968c60c` — the boot observer reading
real run receipts, the boot-window gate on the split receipt, the login-helper path gate, and the clean-checkout
`test:package` unblock — plus the autocrlf byte-preservation for the SHA-pinned login helper.

## 1. Boot observer reads run information separately from task registration

Real Windows confirms `Get-ScheduledTask` returns the task *definition*, which has no `LastRunTime` /
`LastTaskResult`; those live on `Get-ScheduledTaskInfo`. The old observer selected both fields off the
definition object, so every row silently carried empty values — an acceptance input that could never prove a
task ran this boot.

TDD: injected sandbox `Get-ScheduledTask` / `Get-ScheduledTaskInfo` via PowerShell `-Command`
(`tests/acceptance-evidence-tests.mjs`, "boot readiness observer reads run information separately from task
registration"). RED first: actual fields were null and `AgentContinue Official Runtime` was missing. Fix:
per-task `Get-ScheduledTaskInfo -InputObject` in a `try/catch` that keeps `null` (unknown) rather than
inventing success; task allowlist extended with `AgentContinue Official Runtime`.

Live read-only run (this session):

```
Private Research MCP Admin            Ready    2026-11-29T08:16:06Z  result 4294967295 (0xFFFFFFFF)
Private Research MCP Login Resume     Ready    2026-11-25T19:15:14Z  result 0
WKU-EasyConnect-Route-Reconcile       Ready    2026-11-29T04:46:02Z  result 0
WKU-EasyConnect-Transport-Observation Ready    2026-11-29T04:45:45Z  result 0
WKU-EasyConnect-User-Tray             Running  2026-11-29T16:53:51Z  result 267009 (task running)
WKU-Kean-VPN-Tray                     Running  2026-11-29T04:05:24Z  result 267009 (task running)
```

`AgentContinue Official Runtime` is correctly absent: this machine registers the Startup-folder fallback
(Task Scheduler registration was denied by OS ACL), so the observer must not fabricate it. The Admin nonzero
result 0xFFFFFFFF is exposed as-is for diagnosis, not masked. `ActionsTaken` stayed empty (read-only).

## 2. Split receipt must belong to this boot

`verifyBootReadiness` accepted any `VerifiedSplit` + `RolledBack:false` receipt regardless of age, so a receipt
from a previous boot could satisfy `split-verified` after a reboot. Now `LatestReconcileReceipt.At` must parse
with an explicit clock offset and fall inside `(LastBootUpTime, ObservedAt]`. Four regression tests cover the
previous-boot, after-observation, missing-offset, and missing-timestamp shapes.

## 3. Login-helper status binds path, not just bytes

`readOfficialStartupStatus` hashed whatever `helperPath` the caller supplied and compared only the digest, so
identical bytes planted at a different path reported `helper: valid`. The status now first requires
`io.helperPath === record.helperPath`; a mismatch reports `invalid` without echoing the path. Regression test
copied the helper into a subdirectory and asserted `invalid`.

## 4. `test:package` reads the CI receipt path first

In a clean `git archive HEAD` checkout (and in CI, where the receipt lives at
`dist/build-receipts/agent-continue-setup-build-receipt.json` via `AGENT_CONTINUE_WINDOWS_RELEASE_RECEIPT`),
`tests/npm-package-tests.mjs` opened the repo-relative `native/bootstrap/windows-release/release.json` before
`npm pack` and failed `ENOENT`. It now honors `AGENT_CONTINUE_WINDOWS_RELEASE_RECEIPT` first, matching the
workflow. Verified: full suite 126/126 in a clean tree, staged-mode 1/1.

## Helper byte-preservation under core.autocrlf

This machine has `core.autocrlf=true`; touching the SHA-256-pinned login helper rewrote LF→CRLF and broke the
identity gate (`matchesRecord:false`, `matchesRecordAfterLf:true`; HEAD blob matched the record hash). Working
tree restored to the pinned bytes `5c438566e9aff33b37b36a5c34d0775ccb14f99aef0a739ad7d348b9adcad701` and
`.gitattributes` pins the file `text eol=lf`, so fresh checkouts keep the bytes. Verified again this session:
working copy and HEAD blob hashes are identical.

## Gate run

`npm run prepublishOnly` on this tree: exit 0, every suite reported `fail 0` (acceptance 42/42 incl. the new
observer test; package 126/126; signing, graphical installer, native release, check, and bootstrap tests all
green). No production mutation: no tunnel restart, no installer run, no device call triggered.
