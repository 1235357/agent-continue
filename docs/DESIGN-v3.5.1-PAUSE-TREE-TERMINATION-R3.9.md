# v3.5.1 — Pause / Stop Tree Termination — Revision 3.9a (delta, amendment A)

Status: **frozen design, not implemented.** This document is a delta. R3.7 remains the normative
base; everything in R3.7 §0–§6 that R3.9 does not restate or amend stays in force verbatim.
**R3.8 is withdrawn in its entirety** and is not an input to this freeze: it was never shipped,
its zero-kill `gone` rule is unsound (see §1.1), and it is retained on disk for history only.
A review of R3.9 must not raise findings against R3.8 text.

## 0. Frozen revision record

| Design | Revision frozen | Status | Predecessors + Amendments |
|---|---|---|---|
| v3.5.1 pause/stop tree termination | R3.7 §0 tables (cumulative), `04d5cb5` | in force (base) | — |
| same | R3.8 | **withdrawn**, never shipped | superseded by R3.9; not an input |
| same | R3.9 | superseded by R3.9a (its reviews did not return) | delta over R3.7; amends R3.7 §3.1, §3.2, §3.4, §5 edits A–I, §5.2, §6.3, §10; adds §4 packaging and §7 fixture inventory |
| same | **R3.9a**, this file, frozen by the r3.9a manifest commit | frozen, awaiting fresh review | amendment A: corrects only the §6.3/§6.4 recovery-surface citations and the §4.3 cross-reference; no contract clause, enum, field, budget, threshold or test case changes |

Line numbers quoted anywhere in this document are **advisory pins as of `04d5cb5`**. The freeze
manifest, not the line number, is authoritative.

### 0.1 Inputs

Hashed in `docs/reviews/2026-11-28-v3.5.1-r3.9a-freeze-manifest.json`, in this order:

1. `docs/DESIGN-v3.5.1-PAUSE-TREE-TERMINATION-R3.7.md` (normative base)
2. this file
3. `native/desktop-commander/lifecycle.mjs`
4. `native/desktop-commander/lifecycle.test.mjs`
5. `native/desktop-commander/process-observation.mjs`
6. `native/desktop-commander/process-observation.test.mjs`
7. `native/desktop-commander/windows-process-query.cs`
8. `native/desktop-commander/windows-admin-owner.mjs`
9. `native/desktop-commander/tunnel.test.mjs`
10. `native/bootstrap/payload-layout.mjs`
11. `native/bootstrap/bootstrap.mjs`
12. `scripts/Stage-WindowsAdministratorBundle.ps1`
13. `docs/RUNTIME-ACCEPTANCE.md` (§3.4 only; cited as `:6004-6005`, corrected from R3.8's `:6024`)
14. `docs/receipts/2026-11-28-encoded-ceiling-probe.md`
15. `docs/receipts/2026-11-28-treekill-prototype.md`
16. `docs/receipts/2026-11-28-deadroot-and-exit-probe.md`
17. `docs/receipts/2026-11-28-pause-tree-run3.md`
18. `docs/receipts/2026-11-28-absence-while-handle-open-probe.md`
19. `docs/receipts/2026-11-28-toolhelp32-pid4-probe.md`
20. `docs/receipts/2026-11-28-settle-prototype-path-probe.md`

Nothing else is a review input. No prior verdict, report, or conversation is an input.

### 0.2 Standing constraints (unchanged, restated because they gate §4)

- No credentials in setup requests, browser state, receipts, or transcripts. Secrets are never
  quoted, copied, transformed, or stored; the tunnel runtime key is a `file:` path only.
- No `eval` on cookies, tokens, or OTPs. Never read or fill credential fields in a browser.
- Implementation is Windows-only here; macOS/Linux paths in `lifecycle.mjs` are unaffected and
  must keep passing.
- Do not grant permissions, create apps or connectors, start tunnels, or publish releases without
  confirmation. Do not force-push `main`; do not skip hooks.

## 1. What changed in R3.9 and why

Each row is a finding that a fresh review of R3.9 can check against the section named.

| # | Finding raised against R3.7/R3.8 | R3.9 change |
|---|---|---|
| 1.1 | **Blocking.** Zero-kill `gone` tested only `!rootPresent` (R3.8 §3.2 rule 0). A launcher that died while its child kept running was reported `gone`, releasing the lease while an orphan lived → duplicate core / port conflict on the next `accept()`. | §3.2 `completed` now requires `rootPresent == false` **and** `rootChildPresent == false` **and** no child of any closure pid **and** no live closure member, in **every** `gone` path, killed or not. |
| 1.2 | **Blocking.** The kill code cannot live in `windows-process-query.cs`: `process-observation.test.mjs:92-97` asserts that file (and the module) never matches `PROCESS_ALL_ACCESS\|TerminateProcess\|ReadProcessMemory\|WriteProcessMemory\|Get-CimInstance\|Win32_Process`. | §4.1: two new files, `windows-process-settle.cs` (the only file with `TerminateProcess`) and `process-settle.mjs` (wrapper). The existing pin is untouched and stays green by construction. |
| 1.3 | **Blocking (fit).** A complete helper is 16,105 B; the `-EncodedCommand` ceiling is 11,840 B, so `Add-Type -TypeDefinition` cannot compile it. Measured: inline 290 ms at 16,105 B (fails the ceiling), `Add-Type -Path` 190 ms, size-insensitive. | §4.2: compile from a private temp copy via `Add-Type -Path` with a 64 KiB sanity cap. The 11,840 B guard is retained **only** on the unchanged `observeCore` inline template, computed from that template. |
| 1.4 | **Blocking (tests).** The required tests could not exist: a blanket `{verdict:'gone'}` stub would flip seven named assertions, and `tunnel.test.mjs` builds its controller through a local `open` alias with an injected `spawn`, which the inventory missed. | §7.2: 22 `openController(` sites enumerated, each with a disposition; six `lifecycle.test.mjs` semantics named and preserved; `tunnel.test.mjs:664-680` and its `:822` assertion explicitly dispositioned. |
| 1.5 | **Major.** The drain settles the job but cannot settle the owner; a zero-kill outcome that leaves the owner exiting non-cleanly bricks the device with no user path. | §6.1 release authority restated (the walk never releases a lease); §6.3 fails closed **and** names the one-click repair path, which is the product's actual recovery surface. |
| 1.6 | **Major.** In the ordinary payload there is no terminator at all: `payload-layout.mjs:5-13` excludes `windows-admin-owner.mjs`, so no job exists and nothing but the JS walk can kill. R3.7's "the drain is authoritative" was overstated. | §8.2 states the unsupervised limit and makes the walk that world's only terminator; §6.4 records the payload directory consequence. |
| 1.7 | **Major.** "Deferred walk" was justified by an inert `await null`. Both reviewers found the reason false. | §5.D removes `await null`; the walk is reached only after at least one real `await` and is guarded by `run != null`, so deferral is structural, not a yield. |
| 1.8 | **Major.** A 500 ms budget cannot produce `gone`: three 150 ms sleeps plus two snapshots already exceed 500 ms. | §3.5 floors the budget at 1250 ms, counts sleeps inside it, and caps rounds. Accepted range 1250–3000 ms. |
| 1.9 | **Minor.** `rootPid == 0` was reachable in the ladder but unreachable in practice (R3.7 §3.1 guard: `core === null ⇒ rootPid > 0`; validation requires `1..2^31-1`). | §3.6: `rootPid <= 0` is a defensive error only. It is not a ladder rung. |
| 1.10 | **Minor.** `exitedAt` was captured and never read. | Removed. Not in the contract. |
| 1.11 | **Minor.** Sentinel ticks (`"0"`) could collide with a real row; `survivors` carried ticks. | §3.7: survivors and closure are pid arrays; the only sentinel is `"0"` and live rows can never carry it because identity validation requires `/^[1-9]\d{0,23}$/` (`lifecycle.mjs:242-244`). |
| 1.12 | **Minor.** `reason` had no member for post-kill success and `straggler` was undefined. | §3.7 closed enumeration: `tree_absent`, `settled` (gone); `root_present`, `root_child_present`, `survivor`, `budget` (dirty); `snapshot_failed`, `claimed`, `anchor_invalid` (unconfirmed). `straggler` is spelled `survivor`; there is no separate reason. |
| 1.13 | **Minor.** Two different exec timeouts (§3.8 `budgetMs + 1000`, §5 longer). | §3.5: exactly one, `budgetMs + 5000`, on the settle spawn only. |
| 1.14 | **Minor.** The pid-4 production point was missing: a Toolhelp32 snapshot that silently omits pid 4 is truncated or filtered, not evidence. | §3.1: pid 4 must be present (`System`), else the helper throws `snapshot_unattested` before any ladder step. |

## 2. Problem restatement

Three worlds call "stop" and they prove different things. R3.9 keeps them separate.

- **W1 supervised (elevated admin-owner bundle).** `Stage-WindowsAdministratorBundle.ps1:1990-2074`
  creates a job, waits for the root, and on stop calls `$job.Drain(7000)`; release requires
  `$drained -and ($rootExited -or -not $attempted) -and $innerClear`. The JS walk runs inside the
  owner, before the owner exits. Its only lever is whether `dispose()` rejects: `windows-admin-owner.mjs:240-270`
  converts a rejection into `status: 'stop-unconfirmed'`, `process.exitCode = 1`,
  `admin_owner_stop_unconfirmed` (`:4700-4722`). **The walk is therefore evidence for the owner's
  exit code, never a release authority.**
- **W2 unsupervised (ordinary payload).** No job, no owner (`payload-layout.mjs:5-13`). The JS
  walk is the only terminator that can exist. A `gone` here releases `controller.lease` through
  `closeRuntime` (`lifecycle.mjs:491-501`).
- **W3 welded / post-restart.** The generation restarted over a verified `owner-job.lease`. Reclaim
  is `gone`-only from a fresh background walk; a live or indeterminate witness aborts with
  `stop_unconfirmed`. Unchanged by R3.9 except that the witness is now §3.2's `completed`.

The defect R3.9 fixes is the same in all three: `gone` used to mean "the root row is absent".
It must mean "the tree is provably absent", because that is the only reading under which
releasing a lease is safe.

## 3. The settle contract

One C# entry point, `AcTreeSettle.Settle(jsonInputPath, jsonOutputPath)`; one JS wrapper.
The helper takes exactly: `rootPid` (string integer), `corePid` (string integer or `null`),
`coreStart` (decimal ticks string or `null`), `budgetMs` (integer), and an optional `rowsPath`
(test seam; when present it replaces every live snapshot). It writes one JSON object and exits 0;
it writes nothing and exits non-zero on a thrown error.

### 3.1 Snapshot and closure

1. `S0` = one Toolhelp32 entries-only snapshot (`ERROR_NO_MORE_FILES` = 18 proves completeness;
   `rows = 746`, pid 4 present, measured). If pid 4 is absent, or any row's pid/time fails
   validation, the helper throws `snapshot_unattested`. If `|S0| > 2048`, or depth exceeds 64, the
   helper returns `unconfirmed/claimed` **with zero kills**.
2. **Anchor**, by precedence: if `corePid` is non-null and `S0[corePid].ticks === coreStart`, anchor
   is `core` and the core row is a start node even when the root row is absent (PPID attribution
   survives creator death — measured). Else if `S0[rootPid]` exists, anchor is `root`. Else anchor
   is `dead`. `rootPid <= 0` is an `anchor_invalid` error before any of this (§3.6).
3. **Closure** `C` = one BFS over `S0` parent links from `{live root} ∪ {live matching core}`; an
   edge parent→child is admitted only when `child.ticks >= parent.ticks`. `C` is capped at 256
   pids; exceeding it is `unconfirmed/claimed`, zero kills.
4. **Root children.** Rows of `S0` with `parentPid === rootPid` are added to the kill set even when
   the root row is absent. Cap 128; exceeding it is `unconfirmed/claimed`, zero kills. Every kill
   candidate therefore comes from `S0` only; a process that appears later is never killed.

`walked` = `|S0|`; `closure` = `C` as pids; `rootPresent` / `rootChildPresent` are computed from
the snapshot that decided the verdict.

### 3.2 Completion — the single definition of "tree absent"

For any snapshot `S`:

```
completed(S) :=
    no row in S has pid       == rootPid
 && no row in S has parentPid == rootPid
 && no row in S has pid       == corePid                        (when corePid != null)
 && no row in S has parentPid == corePid                        (when corePid != null)
 && no row in S has pid       in K                              (K = the kill set from §3.1)
 && no row in S has parentPid in K
 && survivors(S) is empty                                       (no failed kill remains)
```

`rootChildPresent` is precisely the second clause; it is reported separately because the ladder
names it, but it can never be waived. `completed` is the only predicate any consumer may use.
`gone ⇔ completed` after an obtained snapshot; this holds for zero-kill and post-kill paths
identically. If `K` is empty, the `K` clauses are vacuously true — that is the zero-kill path,
and it is exactly where R3.8 was wrong.

### 3.3 Verdict ladder

Evaluated in order; each rung names the only snapshot it reads.

1. `unconfirmed/snapshot_failed` — snapshot threw (§3.1). No kills.
2. `unconfirmed/anchor_invalid` — `rootPid <= 0`. No kills. Unreachable from `lifecycle.mjs`
   (validation + R3.7 §3.1 guard); present so the helper is total.
3. `gone/tree_absent` — `completed(S0)` at entry. `killed = []`, `rounds = 0`.
4. Otherwise kill `K` (§3.4) and run confirmation (§3.5). On the first round whose snapshot
   satisfies `completed` → `gone/settled`.
5. Exhausted rounds or budget with `!completed` → `dirty`, reason by precedence:
   `root_present` (root row live) > `root_child_present` (a root child lives) > `survivor`
   (some kill-set pid lives or a kill failed) > `budget` (time ran out before the checks could
   run). No fourth verdict: "unknown" is spelled `unconfirmed/snapshot_failed`, so every
   consumer has exactly one branch for "not evidence".

There is no `supervised` flag in the helper and no behaviour keyed on it. Who may *release* is
decided by the caller's world (§6), not by the walk.

### 3.4 Kills

Deepest-first over `K` (depth from the anchor). Per candidate, in this order:

1. A fresh `GetProcessTimes` on an opened handle must equal the `S0` ticks. Mismatch ⇒ skip,
   record `{pid, error: "identity_changed"}` in `failed`, treat as survivor.
2. `OpenProcess(PROCESS_TERMINATE | SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION)` failure ⇒
   `{pid, "open_failed"}` or `"access_denied"`.
3. `TerminateProcess`; then `WaitForSingleObject` with `min(500, remaining)`.
4. `WAIT_OBJECT_0` ⇒ append to `killed`. `WAIT_TIMEOUT` ⇒ `{pid, "wait_timeout"}` in `failed`.

`killed` is therefore "requested **and** observed terminated", not "requested". A pid that dies
between snapshot and open is `open_failed` but is absent from the confirmation snapshot, so it
does not block `completed`; this is deliberate — absent is stronger than killed.

### 3.5 Budget, rounds, timeouts

- `budgetMs` is chosen by the caller: `clamp(stopTimeoutMs, 1250, 3000)` (§5.C). 1250 ms is the
  floor because three confirmation sleeps of `min(150, remaining/2)` plus two snapshots measured
  228 ms of work and must still fit; 3000 ms is the ceiling because a pause past 3 s already
  fails the user's expectation. `stopTimeoutMs` itself is unchanged (default 5000,
  `lifecycle.mjs:107`).
- `remaining = deadline - now`, `deadline = start + budgetMs`. Every sleep and wait uses
  `remaining` and is clamped at 0. When `remaining < 200` the helper takes the final snapshot and
  stops; it never sleeps past the deadline.
- Rounds: at most 3 confirmation snapshots. `rounds` = snapshots actually taken.
- Exactly one external timeout exists, on the settle spawn: `budgetMs + 5000`, `windowsHide: true`,
  `maxBuffer: 65536`. `observeCore` keeps its unchanged 5000 ms. R3.7 §3.8's
  `timeout: budgetMs + 1000` is amended to this single value.

### 3.6 Anchor and `rootPid` edge

Anchor precedence is core > root > dead, and the anchor selected at `S0` is what the verdict
reports even if the anchor process dies during the walk. `rootPid <= 0` never reaches the
snapshot: it is `anchor_invalid`. R3.7 §3.1's guard (`core === null` requires `rootPid > 0`) is
retained and is what makes `unconfirmed/anchor_invalid` unreachable from production callers.

### 3.7 Output surface

Exactly twelve fields, all flat:

```
verdict     "gone" | "dirty" | "unconfirmed"
reason      tree_absent | settled | root_present | root_child_present | survivor | budget |
            snapshot_failed | claimed | anchor_invalid
anchor      "core" | "root" | "dead"
walked      integer (|S0|)
closure     integer[] (pids)
killed      integer[] (pids, requested and observed terminated)
failed      [{pid: integer, error: identity_changed|open_failed|access_denied|wait_timeout}]
survivors   integer[] (pids present in the deciding snapshot)
rounds      integer
elapsedMs   integer
rootPresent       boolean
rootChildPresent  boolean
```

No paths, no messages, no environment, no names. The only string sentinel anywhere is ticks
`"0"`, and it never appears in output (survivors are pids). `reason` and `verdict` are closed
enumerations; adding a member is a contract change requiring a new frozen revision.

## 4. Helper packaging

### 4.1 Files (new)

- `native/desktop-commander/windows-process-settle.cs` — `public static class AcTreeSettle`.
  The **only** file in the tree containing `TerminateProcess`, `OpenProcess(0x1 | 0x100000 | 0x1000, ...)`,
  or `WaitForSingleObject`. It must not contain `PROCESS_ALL_ACCESS`, `ReadProcessMemory`,
  `WriteProcessMemory`, `Get-CimInstance`, or `Win32_Process`.
- `native/desktop-commander/process-settle.mjs` — exports `settleTree({rootPid, corePid, coreStart,
  budgetMs})` and `settleTreeFromRows(rows, input)` for tests. Responsibilities: validate input,
  read the `.cs` once (`fs.readFileSync(new URL('./windows-process-settle.cs', import.meta.url))`),
  copy it to a private `mkdtemp` under `TEMP`, run PowerShell once with
  `Add-Type -Path '<tmp>' -Language CSharp; [AcTreeSettle]::Settle('<in>','<out>')` via
  `-EncodedCommand`, read and validate the JSON, delete the temp directory in `finally`.
  It never interpolates C# into the command line, so the 11,840 B ceiling does not apply.

`windows-process-query.cs` and `process-observation.mjs` are **not modified** by this revision.

### 4.2 Compile path and caps

- `Add-Type -Path` measured at 190 ms for 16,105 B, size-insensitive; inline at 290 ms and
  impossible above 11,840 B. This revision uses `-Path` exclusively for the settle helper.
- Sanity cap 64 KiB on the `.cs` before copying (fail `settle_source_too_large`); the measured
  artifact is 16,105 B, so the cap is 4× headroom, not a target.
- The `-EncodedCommand` guard is template-specific: it is computed from the actual `observeCore`
  template's bytes and prelude (measured max 11,840 B of source, 892 B fixed prelude), and it
  stays on that path only. No shared constant is reused for both templates.
- Temp isolation: `mkdtemp(path.join(os.tmpdir(), 'ac-settle-'))`, mode 0700, removed in
  `finally`; the input/output JSON files live inside it; nothing is written under the install
  root.

### 4.3 Payload and versioning

`windows-process-settle.cs` and `process-settle.mjs` are added to `RUNTIME_FILES`
(`payload-layout.mjs:5-13`, currently 21 entries). `BOOTSTRAP_VERSION` moves from `0.3.0` to
`0.3.1`. `bootstrap.mjs:70-79` requires `manifest.files.length === RUNTIME_FILES.length` and
`verifyFiles` (`:86`) compares the directory exactly, so an install at the old version fails
verification until re-activated. That is intended: §6.3's recovery surface is re-running the
packaged activation entry.
The payload copies are byte-identical to the native originals; the build regenerates both files
rather than hand-copying them.

## 5. Lifecycle integration (edits A–I)

All edits are in `lifecycle.mjs` unless named. Each edit is minimal; nothing else in the module
changes.

**A. Dependencies.** Add `settle: settleTree` to `defaults` in `dependencies()` (`:96-107`),
import `settleTree` from `./process-settle.mjs`, and add `'settle'` to the function-type
validation list (`:110-112`). `dependencies` rejects unknown keys, so this is mandatory before any
caller may pass `settle`.

**B. Predicate.** Add `const settled = run => Boolean(run && run.tree && run.tree.verdict === 'gone');`
and replace `stopped()`'s body (`:253-262`) with `return settled(current)`. In-flight walks are
unsettled: `run.tree` is assigned only on completion. Clear `run.tree = null` wherever a run is
created, so a previous generation's verdict can never leak forward.

**C. Stop path.** In `stopOwnedRuntime`, after the launcher handle is observed and before `phase`
is assigned (`:455-464`), insert exactly one walk:

```js
const budgetMs = Math.min(3000, Math.max(1250, io.stopTimeoutMs));
run.tree = await io.settle({ rootPid: run.child.pid, corePid: run.core?.pid ?? null,
  coreStart: run.core?.startTime ?? null, budgetMs });
```

then `phase = settled(run) ? 'stopped' : 'unknown'`. This is the **only** call site of `settle` in
production code. A settle rejection is caught and turned into
`{verdict:'unconfirmed', reason:'snapshot_failed', ...zero fields}` so the stop path has no new
throw surface.

**D. No `await null`.** Deletion, not addition. The rationale in R3.7 §5 was false; the walk sits
strictly after `await bounded(run.exit, …)` (`:456`) and is guarded by `run != null`, so it is
never reachable synchronously. A comment is not required; if one is written it must say only that
the walk must not run before the launcher handle is released.

**E. `closeRuntime`.** Unchanged code (`:491-501`). It already unlinks `controller.lease` only
after `stopped(current)`; with B that now means "settled". Ordering (verify parent exited → unlink)
is untouched.

**F. `connect`.** Replace the ad-hoc phase checks (`:311-374`) with `settled(current)`; the
existing `stop_unconfirmed` rejection text is unchanged. A run whose tree was never walked is
unsettled and is refused, as today.

**G. `status()`.** Report `runtime: settled(run) ? 'stopped' : phase` (`:264-281`) and add
`settle: { verdict, reason }` (two strings only; the pid arrays stay internal, because `status()`
crosses the MCP boundary). No walk happens in `status()`; it is read-only and must stay cheap.

**H. Single stop site.** `pause()` must reach `stopOwnedRuntime` and nothing else; if any other
method disposes the runtime it calls `stopOwnedRuntime`. Assert this by grep in review, not at
runtime.

**I. Options plumbing.** `windows-admin-owner.mjs`, `device-owner.mjs` and
`hosted-acceptance-window.mjs` keep passing their option objects unchanged; the default `settle`
covers them. No production caller overrides `settle`.

Removed from scope by this revision: `exitedAt` (never read), the deferred-walk memo beyond
`run.tree` itself, and R3.7 §5.2's second timeout.

## 6. Drain, restart, release gate

### 6.1 Release authority

| World | Who kills | What releases a lease | What the walk proves |
|---|---|---|---|
| W1 supervised | the job (`$job.Drain`) | `$release` in the stager | only the owner's exit code |
| W2 unsupervised | the walk | `closeRuntime` after `settled` | the release condition itself |
| W3 welded | background controller re-walk | `gone`-only under tombstone | the release condition itself |

`$release = $drained -and ($rootExited -or -not $attempted) -and $innerClear`
(`Stage-WindowsAdministratorBundle.ps1`, receipt fields `outcome/jobDrained/rootCreationAttempted/
rootExitObserved/rootExitCode/innerLeasesClear/tunnelReady`), where `$innerClear` means both
`controller.lease` and `device-operations.lease` are absent. There is no `tree` term and R3.9 adds
none: a walk verdict cannot unlink anything in W1. Conversely, a `dirty` in W1 does not by itself
block release — it makes the owner exit 1, and the job drain plus `innerClear` still decide. This
is the reconciliation of "the drain settles the tree but cannot settle the owner": R3.9 stops
claiming the drain proves the tree and stops claiming the walk proves the job.

### 6.2 Restart policy (pinned, unchanged)

Foreground first-up is not draining; a paused start is not counted; restart-in-place is bounded at
2 per cycle and resets on reconnect; job create stays at one site; `CREATE_SUSPENDED` is retained
on recreate; the stager↔owner channel remains the witness file only; a delivery-attempt
double-count race is accepted. R3.9 changes none of this. Any change to `$job.Drain`, job
recreation, the lookahead, or the stager's fixed 3000 ms continuation budget is a **separate
frozen delta**; the only requirement R3.9 places on it is that the continuation budget must be
`clamp(stopTimeoutMs, 1250, 3000)`, matching §3.5, so the drain and the walk agree on how long
"the tree is gone" may take to prove.

### 6.3 Fail-closed and the repair path

A `dirty` or `unconfirmed` leaves `controller.lease` in place, `process.exitCode = 1`, and
`admin_owner_stop_unconfirmed` in the owner log. The device is then not connectable until repair.
That is a deliberate trade: an orphaned core that holds the tunnel is worse than a device that
asks to be repaired. The user-visible recovery is the product's existing one-click surface —
re-run the packaged activation entry (`SETUP_ENTRY_RELEASE`, projected into the built extension;
`null` in a source checkout by design), which performs a job
drain and a fresh `gone`-only re-walk under the tombstone. There is no separate manual procedure
and no instruction to the user to open a terminal.

### 6.4 Upgrade consequence

Because `RUNTIME_FILES` gains two entries and the directory compare is exact, an existing install
does not verify against the new payload. Two verified facts bound the upgrade path: a stale
packaged payload fails closed at `payload_invalid` **before** any install root is created
(`bootstrap.mjs:248` precedes `:262`), and staging at an already-existing root is refused with
`destination_exists` (`bootstrap.mjs:262-263`). Which install root the built entry passes is set
at packaging (`SETUP_ENTRY_RELEASE`) and is not observable in a source checkout. Consequences:
the upgrade necessarily lands in a root that does not exist yet, or the old root must be cleared
by the packaged entry first; the one-click re-activation promise for upgrades must be confirmed
against a packaged build during acceptance (§7.4) and is **not** claimed as verified here.

## 7. Tests

### 7.1 Unit harness (rows-injected, no real processes)

`process-settle.test.mjs`, using `settleTreeFromRows`. Cases, each asserting the full twelve
fields where meaningful:

1. Root + one child + core grandchild, untouchable rows: `gone/settled`, closure 3, killed 3.
2. Root absent, root child present, core absent: `dirty/root_child_present` (the R3.8 bug).
3. Root present, no children: `dirty/root_present`, zero kills.
4. Root absent, no children, core absent, never captured: `gone/tree_absent`, zero kills.
5. Root absent, core present and matching, core child present: closure from core, killed both.
6. Killed pid with a pre-existing child not in `S0`: `dirty/survivor` (child-of-killed clause).
7. Kill fails `access_denied`: `dirty/survivor`, `failed[0].error` exact.
8. Identity changed between `S0` and kill: no kill, `failed` record, `dirty/survivor`.
9. Budget 1250 with a tree that cannot settle: `dirty/budget` and `elapsedMs <= 1250 + snapshots`.
10. `|S0| > 2048`: `unconfirmed/claimed`, zero kills.
11. 129 root children: `unconfirmed/claimed`, zero kills.
12. pid 4 absent: throws `snapshot_unattested` (wrapper maps to `unconfirmed/snapshot_failed`).
13. `rootPid = 0`: `unconfirmed/anchor_invalid`.
14. Ticks sentinel: a row with `startTime === "0"` is rejected as invalid input.
15. A tree that settles on round 3: `gone/settled`, `rounds = 3` (this is the case R3.8 called
    `unconfirmed`; its name is now the verdict).

`lifecycle.test.mjs` additions: a settle stub returning each of the three verdicts; assert
`stopped()`/`connect()`/`closeRuntime` behaviour per verdict; assert `run.tree` is cleared on
start; assert `status()` exposes only `{verdict, reason}`.

### 7.2 Fixture inventory (22 `openController(` sites) and dispositions

| Site | Kind | Disposition |
|---|---|---|
| `device-owner.mjs` (1) | production | default `settleTree`; no change |
| `windows-admin-owner.mjs` (1) | production | default `settleTree`; no change |
| `hosted-acceptance-window.mjs` (1) | production harness | default `settleTree`; acceptance asserts §7.4 |
| `lifecycle.test.mjs` (4) | real controller | inject stub; preserve the six named semantics below |
| `device-server.test.mjs` (2) | 1 real + 1 local mock def | real site injects stub; mock unchanged |
| `device-owner.test.mjs` (1) | real controller | inject stub |
| `tunnel-supervision.test.mjs` (3) | factory + 2 sites | inject stub in the factory so all sites inherit it |
| `tunnel.test.mjs` (2: `:664-680` local `open` alias + import) | real controller via app copy or module | **inject stub at both**; `:822` `runtime === 'stopped'` then holds under the stub |
| `windows-admin-owner.test.mjs` (6) | local `openController` mocks | unaffected (they replace the module) |

`lifecycle.test.mjs` semantics that must remain green, with the stub verdict that preserves each:

| Assertion | Named intent | Stub |
|---|---|---|
| `:477` | pause with an unconfirmed stop → `unknown` | `dirty/root_present` |
| `:513`, `:524`, `:552`, `:660` | dispose rejects `/stop_unconfirmed/` | `dirty` |
| `:515`, `:526`, `:603` | lease retained | `dirty` |
| `:520-527` | signals a live owned launcher even when the provider was never captured | `unconfirmed/snapshot_failed` |
| `:558-572` | `timers.length === 1` | stub only; no timers |
| `:596-605` | parent exit without confirmed core exit is unknown, cannot release or replace | `dirty/survivor` |

Any assertion not listed must pass unchanged; if a stub flip would change it, the stub is wrong,
not the test.

### 7.3 Security pins (must be added, not relaxed)

- `process-observation.test.mjs:92-97` is unchanged and must stay green.
- New pin in `process-settle.test.mjs`: the settle `.cs` matches `TerminateProcess` and does
  **not** match `PROCESS_ALL_ACCESS|ReadProcessMemory|WriteProcessMemory|Get-CimInstance|Win32_Process`.
- New pin: the wrapper source matches neither `Add-Type -TypeDefinition` nor the C# body; it must
  reference the `.cs` by file only.
- New pin: `lifecycle.mjs` contains no `child_process` call other than the injected `spawn` path
  (the walk goes through `io.settle`).

### 7.4 Observed acceptance (Windows, this host)

1. §7.1 cases 1–15 green in one run; raw output kept in a receipt.
2. Live tree: a Node parent + child + grandchild, real walk, `gone/settled`, all three pids in
   `killed`, none alive afterwards (the prototype already did 3/3 in 228 ms; R3.9 requires it
   through the shipped wrapper).
3. Zero-kill path: a stopped generation with no children settles `tree_absent` with
   `killed = []` and releases `controller.lease` (W2). This is the exact R3.8 regression.
4. Zero-kill negative: a stopped generation with a live child stays `dirty/root_child_present`,
   keeps the lease, and `connect()` rejects `stop_unconfirmed`.
5. §6.3 case: a `dirty` in W1 exits the owner 1, `$release` is false, and re-running activation
   settles under tombstone. (Requires the elevated bundle; if it cannot be run, state it as not
   observed rather than passing it.)

## 8. Honest limits

1. **Single host.** Every timing (228 ms walk, 190 ms compile, 746 rows, pid-4 present) is from
   one Windows 10 host. No claim is made about slower or filtered-API hosts beyond the
   `snapshot_unattested` fail-closed path.
2. **W2 has no terminator other than the walk.** `payload-layout.mjs:5-13` excludes
   `windows-admin-owner.mjs`; the ordinary payload has no job. If the walk cannot settle, the
   device stays leased until repair. R3.9 states this instead of repeating R3.7's claim that a
   drain exists everywhere.
3. **No live >1-child tree has been walked by the shipped code.** Case 5 and the closure rules are
   exercised through injected rows; the prototype proved only a 3-node chain. Acceptance 2 must
   add a branching tree before this is called verified.
4. **W3's re-walk latency and the lookahead's conversion rate (~94%)** are design targets, not
   measurements by this revision.
5. **Owner-not-settled is out of reach of the walk.** The owner is the root of the job; the walk
   lives inside it. §6.1 states the boundary; only the stager can settle the owner.
6. **Cross-platform.** macOS/Linux lifecycle code paths are untouched; the new helper is
   Windows-only and every non-Windows step resolves to `unconfirmed/snapshot_failed` without
   spawning anything.

## 9. Decisions taken (no open items)

1. `gone` means `completed`; there is no weaker reading anywhere.
2. The settle helper is a separate `.cs`, compiled by `-Path` from a private temp copy.
3. The walk is memoized per run in `run.tree`; one production call site; `status()` never walks.
4. Survivors are pids; the only sentinel is ticks `"0"`, which output never contains.
5. Reasons are a closed set of nine; `straggler` is `survivor`.
6. No nested launcher job successor: the live-core walk plus an indefinite job drain is the
   chosen shape; a successor would add a second terminator with no new evidence.
7. A `dirty`/`unconfirmed` stop keeps the lease and routes the user to one-click re-activation;
   no terminal instructions to the user.
8. Restart-in-place, the lookahead, and stager drain internals are not modified here; their
   continuation budget must match `clamp(stopTimeoutMs, 1250, 3000)`.

## 10. Implementation order and stop conditions

1. Freeze this file + manifest (commit = authoritative freeze).
2. Fresh comprehension, criticism, and readiness reviews over §0.1 inputs only. Any current
   blocking finding → new revision letter/version and a fresh round; no finding is answered by
   argument alone.
3. Only after READY: `windows-process-settle.cs`, `process-settle.mjs`, §7.3 pins, §7.1 harness.
4. Then edits A–I with the §7.2 stub dispositions, run the full suite, keep all six named
   `lifecycle.test.mjs` semantics green.
5. Then acceptance §7.4 items 1–4; item 5 only if the elevated bundle can be run, otherwise
   recorded as not observed.
6. Stop and return to step 1 if any new fact invalidates §3.2, §4.1, or §6.1.

Not authorized by this document: shipping, publishing, releasing, granting permissions, starting
a tunnel, or touching `Stage-WindowsAdministratorBundle.ps1`.