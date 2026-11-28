# Design v3.5.1 — Pause must terminate the device process tree (draft R3.4)

Status: draft, pre-freeze. **R3.4 answers two fresh cold reviews of R3.3 (both NOT READY; comprehension
C1-C10, criticism B1-B2 + majors/minors).** Every blocker was re-checked against source and confirmed:
(1) the dead-root PPID enumeration is unsafe and its "run 4 confirms PPIDs survive the creator" premise was
never tested — run 4 varied `detached`, not creator death — so it is **deleted**, not repaired; a tree is now
only attributable through a **live, identity-matched anchor** (launcher, else the recorded host core), and an
anchorless tree is `unknown`, never `stopped`; (2) `taskkill /T` enumerates only direct PPID edges and its
success lines are invisible under the host's `execFileSync` wrapper, so it is replaced by in-process
`Enumerate → OpenProcess → GetProcessTimes-verify → TerminateProcess` where the handle pins identity (no
reuse TOCTOU, no per-row `/F`); (3) `operation-receipts.mjs` holds only fixed ≤64-byte keyed records and cannot
host `tree_stop`, so the receipt is a new `state/tree-stops.jsonl`; (4) the async `stopped()` is not made pure —
`hasExited` stays exactly as-is and the tree path simply does not call it — and the standard-path controller
construction (`device-owner.mjs:338`) is wired with defaults; (5) `treeState` is not set by spontaneous exits;
(6) `monitor()`'s stop and `scheduleRestart`/`connect()`/`status()` are made read-only consumers of the same
run-local state.

Earlier R3.3/R3.2 notes are retained as the revision record. The previous mechanism's core claims that
survived: Windows has no graceful path, so the tree is killed while intact; identities are one encoding
(`GetProcessTimes` ticks); verification is one self-polling call, not N `hasExited` spawns; and the spawn
budget is measured (≈0.5 s per compile+query invocation):

- The spawn budget is measured, not assumed: one PowerShell invocation that compiles the query source and runs a
  query costs **0.47-0.56 s** end to end on this host (3 runs, 2026-11-28, `-NoLogo -NoProfile
  -NonInteractive`). `taskkill /T /F` was measured at ~1.3 s in runs 3/4. R3.2 scheduled **four** spawns; R3.3
  reduced it to two spawns + `taskkill`; R3.4 runs **exactly two spawns** (one enumerate+kill invocation, one
  confirm invocation) and no external tool. The 5 s figure is the `execFile` cap
  (`process-observation.mjs:46`), not measured latency.
- The launcher identity is captured at spawn but **never awaited by pause**; a live root is validated at pause
  time from the same snapshot (pid + parent == controller + executable). R3.4 **removed** the dead-root
  enumeration through a recorded PPID: a dead pid's children are indistinguishable from a stranger's children
  after pid reuse (PPIDs are immutable and name a dead or reused pid), so nothing is killed without a live,
  identity-verified anchor.
- The tree outcome is a **run-local state**, not a sticky global flag; `stopped()` is untouched and the tree
  path never calls it (C2/B4). `status()`/`connect()`/`scheduleRestart()` read the state in memory.
- A new `Confirm` entry point adjudicates the end state: unreadable = survivor (C7); inconsistency in the
  enumeration is `unknown`, never an empty tree.
- `treeStop` and `treeConfirm` become **win32 seams** with real defaults; construction fails if a caller
  injects a non-default `spawn` without providing both (B3, refined). `hasExited` is unchanged (B4).

- The spawn budget is measured, not assumed: one PowerShell invocation that compiles the query source and runs a
  query costs **0.47-0.56 s** end to end on this host (3 runs, 2026-11-28, `-NoLogo -NoProfile
  -NonInteractive`). `taskkill /T /F` was measured at ~1.3 s in runs 3/4. The problem in R3.2 was that it
  scheduled **four** spawns (pre-kill re-verify, snapshot, retained core `hasExited`, confirmation), not that
  one spawn takes 5 s; the 5 s figure is the `execFile` cap (`process-observation.mjs:37,46`). R3.3 fuses the
  re-verify into the snapshot (the root row carries identity) and covers the core inside confirmation.
- The launcher identity is captured at spawn but **never awaited by pause**; a live root is validated at pause
  time from the same enumeration (pid + parent == controller + executable + startTime). A dead launcher is
  **not** enumerated through its recorded PPID: the only fallback anchor is the recorded host core while it
  is still alive. Two live-or-recorded anchors, no guessing.
- The tree outcome is a **run-local state**, not a sticky global flag; `stopped()` is untouched and the tree
  path never calls it. `status()`/`connect()`/`scheduleRestart()` read the state in memory and never spawn
  after a tree stop (C2/M3/B4).
- A new `Confirm` entry point adjudicates the end state: unreadable = survivor (C7); an inconsistent
  enumeration is `unknown`, never an empty tree.
- `treeStop` and `treeConfirm` are win32 seams with real defaults; a caller that injects a non-default `spawn`
  must supply both or construction throws (B3, refined so five existing default-spawn fixtures need no
  change). `hasExited` is unchanged and is not called on the tree path (B4).

Earlier R3.2 notes retained below as the record of that revision:

- `hasExited` requires exactly `{pid,startTime,executable}` and throws on any other shape
  (`process-observation.mjs:136-138`), so `{pid,startTime}` descendants could never be verified through it.
- `hasExited` returns **true** on a startTime mismatch (`:140`), so an unpinned start-time encoding silently
  converts live processes into "exited".
- A failed enumeration was treated as an empty tree — a stronger claim from worse evidence.
- One PowerShell+`Add-Type` spawn per identity cannot fit the 5 s pause budget.
- `status()` **does** await `stopped(run)`, but `stopped` proves only the core; the exited branch at
  `lifecycle.mjs:267` also has no `'stopping'` guard, so `unknown` can be republished as `stopped`.
- The SIGTERM ordering versus the new kill was unspecified, and the fixture list cited the wrong lines.

The mechanism below replaces CIM enumeration with the same toolhelp/`GetProcessTimes` primitives the identity
comparator already uses, and verifies the end state with one self-polling confirmation call instead of N
`hasExited` calls. Not approved for implementation until a fresh cold review of R3.3 completes.

Scope: Windows standard (non-elevated) tunnel path. The administrator bundle ships `windows-owner-job.cs` and
the staging script compiles it (`scripts/Stage-WindowsAdministratorBundle.ps1:1731`, error check `:1732`;
exercised by `tests/windows-owner-job-tests.ps1`), but no launcher code in this tree instantiates the type, so
the elevated path's termination semantics are **not** established here and are out of scope.

## 1. Problem

Today, pause/revoke sends `SIGTERM` to the tunnel-client child and then *observes* the host child's exit until
the deadline, reporting `unknown` when unconfirmed ([lifecycle.mjs:448-467](file:///D:/Desktop/Northwestern%20University%20MSCS/%5BDevelop%5D/agent-continue-repo/native/desktop-commander/lifecycle.mjs#L448)).
That behavior is honest about the two captured identities (`run.child` = tunnel client, `run.core` = the
observed node child whose image equals `process.execPath`, not necessarily `host.mjs` by name, captured at
`lifecycle.mjs:235-251`), but it can only end processes it captured. Nothing terminates descendants of the host:

```
tunnel-client-runtime.exe            <- run.child (today's kill target)
  └─ node.exe app/host.mjs ...       <- run.core (observed for exit)
       └─ powershell.exe / ssh.exe   <- tool children (unowned)
```

Two gaps:
1. If the host (or anything below it) survives the launcher's exit, admitted effects keep running after
   "paused" is persisted (intent is written before the stop, `lifecycle.mjs:425`).
2. Standard mode has no tool-boundary admission gate either: `canAdmit` is only non-null with
   `--administrator-owner` ([host.mjs:305](file:///D:/Desktop/Northwestern%20University%20MSCS/%5BDevelop%5D/agent-continue-repo/native/desktop-commander/host.mjs#L305)).
   Both facts push enforcement to process lifecycle.

Bounds that already narrow the exposure (R3.1): the host exits on stdin EOF and hard-exits 9 s after it
observes transport loss (`host.mjs:335,342,344`). The EOF default is conditional on no other handle keeping the
pipe open; the 9 s timer is not. So the realistic window is a host or tool child that outlives both, not an
indefinite orphan.

Third gap, confirmed in code (R3.1, restated in R3.2): `status()` awaits `stopped(run)`
([lifecycle.mjs:267-272](file:///D:/Desktop/Northwestern%20University%20MSCS/%5BDevelop%5D/agent-continue-repo/native/desktop-commander/lifecycle.mjs#L267)) and
`stopped` requires `run.exited` plus `run.core`'s identity ([`lifecycle.mjs:253-262`](file:///D:/Desktop/Northwestern%20University%20MSCS/%5BDevelop%5D/agent-continue-repo/native/desktop-commander/lifecycle.mjs#L253)),
so it is not raw "exited" evidence — but core-only evidence is still enough to publish `stopped` while tool
children run. Two concrete consequences: (a) a `status()` poll during the stop publishes `stopped`/`failed`
before the tree step, because the exited branch has no `phase !== 'stopping'` guard; (b) after
`stopOwnedRuntime` publishes `unknown` at `:464` because a descendant survived, the next `status()` poll
re-enters the same branch and can republish `stopped`. Concurrency is real: `device-operations.mjs` races
`controller.status()` against pause.

Acceptance target (user-visible): after pause/revoke, no process the controller caused keeps running, and
`stopped` is reported only on an observed end state of every such process — never assumed.

## 2. Phase 0 — evidence

### 2.1 Local runs (this Windows host, 2026-11-28)

| Run | Setup | Result |
|---|---|---|
| 1 | Git Bash `kill -TERM` on fixture parent | Invalid: MSYS signal semantics, does not model `child.kill`. |
| 2 | Node parent spawns `powershell -NoLogo -NoProfile -Command Start-Sleep 60`, then `parent.kill('SIGTERM')` | Grandchild gone within 4 s (`process.kill(pid,0)` ESRCH + `tasklist`). **Confounded**: driver exit can tear down a shared console; not used as a prior. |
| 3 | Chain `node root → node mid → powershell Start-Sleep 120` (all `windowsHide`, `stdio:'ignore'`), start times snapshotted via CIM while the tree was intact, then `taskkill.exe /T /F /PID <root>` | rc 0. Root, mid and tool process all absent 1.28 s after the call; a transient grandchild named in taskkill's own output was also ended. |
| 4 | Run 3 with `detached: true` on `mid.cjs` (separate process group) | rc 0. Root, mid and tool absent 1.31 s after the call: `/T` follows the parent-PID chain, not a process group. **Scope:** this varied `detached`, not creator death; it says nothing about enumerating children of an exited parent, and R3.4 makes no such claim. |

Run 3 established two facts that survive: the OS walk from a live root reaches the whole chain while it is
intact, and creation-time snapshots taken *before* the kill are the post-kill oracle.
`docs/receipts/2026-11-28-pause-tree-run3.md` records the driver core verbatim and the raw output; the three
8-line spawners are described, not committed, so re-running means re-creating them. The post-kill absence
check in the driver was by pid only; the start times are the pre-kill record. A separate read-only instrument
(`scripts/Observe-DeviceProcessTree.ps1`, receipt `docs/receipts/2026-11-28-observer-instrument-test.md`)
proved snapshot → identity verify → all-gone on a synthetic chain (4 rows; alive exit 2; `taskkill /T /F`
rc 0, five `SUCCESS` lines; all gone exit 0) and caught one real classification defect (a separator-free
`host.mjs` match hit the extension's own `device-native-host.mjs`), now fixed.

What these receipts do **not** show: that `tunnel-client-runtime.exe` spawns `host.mjs` as a direct child
(2.2 remains mandatory), children of a dead parent (never tested; R3.4 does not enumerate them), and elevated
descendants (untested; Limits).

### 2.2 Narrowed Phase 0 — real tunnel (still mandatory)

1. Start the standard tunnel; issue `powershell -NoProfile -Command Start-Sleep 120` through Dot.
2. **Snapshot before pausing**: launcher, `host.mjs`, and the tool shell, each `{pid, parentPid, startTime}`,
   by one enumeration.
3. Pause from the extension.
4. Within 10 s, re-observe by `pid + startTime` (never by parent chain: a dead parent's PPID names a dead PID).
5. Gate: any survivour ⇒ Phase 1 proceeds. None ⇒ close with the receipt, ship no process code.

The gate separates the classes (launcher / host / tool child), so it says *which* process outlives the stop
instead of a single coarse boolean.

## 3. Technical plan

### Phase 1 — anchor-verified tree stop in `stopOwnedRuntime` (Windows only)

Everything below is gated on `process.platform === 'win32'`. Other platforms keep today's
`SIGTERM` + bounded observation unchanged.

0. **Make `stopping` exclusive, and publish once.** Both publishers of the final phase respect it: the
   non-exited branch already skips when `phase !== 'stopping'` (`lifecycle.mjs:273`); the exited branch
   (`:267-272`) gains the same guard. One internal `stopRun(run, reason)` owns every win32 stop — pause and
   the monitor health failure both enter it — and sets `phase = 'stopping'` synchronously before its first
   await. `publishStop(run, verdict)` is the only writer of the final phase and refuses a second call for
   the same stop. While `phase === 'stopping'`, `status()` returns `runtime:'unknown'` immediately (not
   ready, no spawn).
1. **Run-local tree state, written only by `stopRun`.** `run.treeState` is
   `'pending' | 'stopped' | 'unknown'` and `run.descendants` is the verified identity list. Readers are
   read-only and never spawn:
   - `status()`: exited branch publishes `stopped` when `treeState === 'stopped'`, `unknown` when
     `'unknown'`, without calling `stopped()`/`hasExited`; `'pending'` (or no treeState) keeps today's
     `await stopped(run)` path, which is what the existing tests and spontaneous exits exercise.
   - `connect()`: refuses (`stop_unconfirmed`) when a current run has `treeState` `'pending'` or `'unknown'`;
     `'stopped'` proceeds to start; absence of treeState keeps today's rule (`!current.exited` fails;
     after exit, `stopped()` decides) unchanged.
   - `scheduleRestart()`: returns early while `treeState === 'pending'`, and does not relaunch a run whose
     `treeState === 'unknown'` (state is reset only by a new start record).
   `stopped(run)` itself is **untouched** (sync-created, same `bounded(hasExited)` shape); the tree path
   simply does not call it, so `hasExited`'s 3-key contract and the `lifecycle.test.mjs:585-592` reentrancy
   case are unaffected (C1/B4).
2. **Launcher identity at spawn, non-blocking.** Immediately after spawn, `observeIdentity(run.child.pid,
   launch.command)` runs in the background and stores `run.launcherIdentity = {pid,startTime,executable}`.
   Pause never awaits it and never fails because of it. It is used only to validate the **live** root row
   (startTime match); it is not a license to enumerate a dead pid.
3. **Enumerate and validate (one invocation).** `treeStop(anchor, core, deadline)` passes
   `anchor = {pid, startTime|null, executable}`, `core = {pid, startTime} | null`, `maxRows = 64`.
   - **Anchor selection, in order:** (a) the launcher row read by pid is ours iff
     `startTime === run.launcherIdentity.startTime` (when captured) **and** `parentPid === process.pid`
     **and** `executable` equals `launch.command`; (b) else the core row read by pid is ours iff
     `startTime === run.core.startTime` (core is a direct child of the launcher, so no parent check; the
     recorded startTime is the identity); (c) else there is **no anchor** → `judge = 'unattributable'`, no
     kill, no claim. **Children of an exited parent are never enumerated** (R3.4 deletion of the R3.3
     dead-root walk: PPIDs are immutable and name a dead or reused pid; a stranger's children are then
     indistinguishable, and killing them would be force-killing a third party).
   - **Walk:** a BFS from the validated anchor over `parentPid → child` edges, including only rows whose
     `startTime >= parent.startTime` (a child cannot pre-exist its parent). Every row carries
     `{pid, parentPid, startTime, executable}` from `GetProcessTimes`/`QueryFullProcessImageName`
     (same encoding as `Query`, `windows-process-query.cs:50-54`). The walk returns the rows plus
     `denied == false`, `truncated == false` flags.
   - **Consistency:** the C# `Take` double-read exact-set check (`Consistent`, already in the file) is run
     before and after the walk **inside one invocation**. A transient `conhost`/tool row appearing between
     reads makes the sets differ ⇒ `judge = 'inconsistent'`, not "empty". Unreadable rows are reported as
     `denied` (their identity unknown) ⇒ `judge = 'inconsistent'` if any exist. Limit overflow (> 64
     descendants or > 4096 walked rows) ⇒ `truncated` ⇒ `'inconsistent'`.
   - **Errors:** spawn failure, non-zero exit, timeout, or unparsable JSON ⇒ `judge = 'read_failed'`
     (never an empty tree, never an exception out of the stop).
4. **Kill with a verified handle (replaces `taskkill`).** In the same invocation, rows are terminated
   **deepest first** (the anchor last): `OpenProcess(PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION
   | SYNCHRONIZE, pid)` → `GetProcessTimes` → compare `startTime` to the enumerated row → only on a match
   `TerminateProcess(handle, 1)`. The open handle pins the process object, so a pid reused after the handle
   is opened cannot be killed in its place; a startTime mismatch means our process already exited (skip, it
   is gone, not a failure); `ERROR_ACCESS_DENIED` is recorded in `failed`. No shell, no path lookup, no
   per-row `taskkill`, no `/T` semantics. Return
   `{ rows: [{pid, startTime}], killed: [pid], failed: [{pid, reason}], judge }`.
   Rationale vs R3.3: `taskkill` walks the same PPID chain recursively at kill time (a fresh race) and its
   `SUCCESS:` lines were lost under `execFileSync` (`windows-child.mjs` preserves stdio only for
   `exec`/`execFile`), so rc alone was not attributable per row. Identity-verified handles decide per row.
5. **SIGTERM ordering.** `signalAfterStop = !run.exited` is decided **before** the tree call; afterwards,
   when true, `run.child?.kill('SIGTERM')` is issued (a no-op/ESRCH when the anchor was already terminated
   in step 4). The `run.exit` promise is created **before** spawn (so it always settles), and
   `run.exitPending = true` is set only after a successful spawn; `shutdown()` drains it. The existing
   `bounded(run.exit, remaining)` timer is kept and created before the first await of the tree call, so the
   synchronous timer inventory at `lifecycle.test.mjs:567-568` is unchanged (M2).
6. **Confirm and adjudicate (one invocation).** `treeConfirm(identities, limit, timeoutMs)` runs
   `AgentContinueProcessQuery.Confirm(spec, timeoutMs)`: 50 ms internal poll, per-pid
   `gone | alive | unreadable` via `OpenProcess` + `GetProcessTimes` (no toolhelp, no double-read needed;
   absence and a different startTime are `gone`; **unreadable is a survivor**). Identities are the
   enumerated rows plus the anchor and `run.core` when not already present. The stop publishes
   `stopped` iff `judge === 'valid'` **and** every identity is `gone`. It publishes `unknown` on any
   survivor, any non-`valid` judge, or an anchorless tree. `unknown` is not sticky across **runs**: a later
   pause of a new run adjudicates anew. Within the same run, a re-request during `'pending'` returns the
   in-flight stop's result (C8); after `'unknown'`, pause returns `unknown` again without a second snapshot
   (no anchors can appear for a dead run) — this is stated, not hidden.
   Consequence, unchanged from the existing contract: `status()` then reports `unknown`, `connect()` /
   `scheduleRestart()` refuse to start over it, and `closeRuntime` fails `stop_unconfirmed`. The honest
   residual is the anchorless double-death case: launcher *and* core both already dead. Then no process can
   be attributed and none is killed; the tool grandchild outlives the stop until its own command ends. A
   force-quit/escalation path remains a product decision, out of scope.
7. **Execution sites (fixes C4).** `dependencies()` receives `treeStop` and `treeConfirm` (both default to
   the real `process-observation.mjs` implementations). On win32, if a caller injects a non-default `spawn`,
   construction throws `invalid_controller_options` unless **both** seams are supplied — a test double can
   never reach a real kill, and fixtures with the default spawn keep working unchanged. The standard-path
   controller constructed at `device-owner.mjs:338` (`openController(binding.root, {deferStartup: true})`)
   and the hosted acceptance window (`hosted-acceptance-window.mjs:75`) therefore get the real defaults;
   `windows-admin-owner.mjs:255-324` forwards them too (its `hasExited` option is untouched).

Budget rules (R3.4, measured):
- `deadline` is taken at stop entry and is not extended; the enumerate+kill call and the confirm call both
  spend from it. Waits keep today's `Math.max(1, remaining)` clamp (`:456-462`).
- The win32 stop runs **exactly two PowerShell spawns, no external tool** (enumerate+kill; confirm). The
  pre-kill re-verify is the anchor row inside the first call; the core is an identity inside confirm;
  `hasExited` is not called on the tree path. Measured: one compile+query invocation 0.47-0.56 s; the
  enumerate+kill invocation adds per-row `OpenProcess`+`TerminateProcess` (µs each; the R3.3 taskkill
  measurement of ~1.3 s is no longer spent). Typical total ≈ 1.0-1.5 s inside the 5000 ms `stopTimeoutMs`.
  The 5 s figure is the per-spawn `execFile` cap (`process-observation.mjs:46`), not latency.
- Each spawn's timeout is `clamp(remaining, 250, 5000)`; when less than 250 ms remains the stop skips the
  spawn, records `read_failed`, and publishes `unknown` rather than truncating a kill mid-walk.
- `bounded()` does not cancel the loser (`:86-96`); nothing relies on cancellation for correctness.

Monitor / restart path: `monitor()`'s health-failure branch (`:418`) now calls `stopRun(run, 'monitor')`
instead of a bare `run.child?.kill('SIGTERM')` + `phase = 'failed'`; the stop performs the same
enumerate → terminate → confirm sequence and publishes once. `scheduleRestart` (`:376`) already yields on a
`'stopping'` phase; it additionally skips while `treeState === 'pending'` and never relaunches `'unknown'`.
Runs that exited spontaneously before any tree stop keep today's core-only semantics; `treeState` is never
invented for them.

Out-of-snapshot spawns: children created after the enumerate pass but before `TerminateProcess` reaches their
parent are a residual limit (the double-read narrows it; it does not eliminate it), not claimed as covered.

All new `io` calls sit in `try/catch`: an observation or spawn failure is "no evidence", never evidence of
absence, and cannot strand `phase` at `'stopping'`.

### Phase 2 — deferred out of v3.5.1

Phase 1 already ends tool children as descendants of the launcher. A separate host-side sweep must run inside
`host.mjs`'s own 9000 ms hard exit (`host.mjs:335`), while one `windowsQuery` can take its full 5 s compile
and one `taskkill` may run 10 s — the budget does not fit, and `process.on('exit')` cannot await. It is
recorded as deferred with that constraint, not silently dropped. For live sessions inside the host, upstream
`terminateProcessTree(child)` (`process-tree.js:197-223`) remains the existing mechanism and is unchanged.

### Phase 3 — rejected

`WindowsOwnerJob.Start` rejects redirected stdio (`windows-owner-job.cs:42-45`) while the launch uses pipes
(`lifecycle.mjs:347`) and needs `child.pid`/exit events (`:349`); adopting it would be a launcher rewrite,
not an option. `KILL_ON_JOB_CLOSE` would also kill on *any* handle close, not on pause.

## 4. Alternatives

| Option | Rejected because |
|---|---|
| SIGTERM, wait, then `taskkill /T` (R2) | On Windows SIGTERM is `TerminateProcess`; by the time a grace elapsed the root is gone and `/T` has no tree. |
| Kill from `run.core` instead of the launcher | The core's parent is the launcher; walking down from the core misses siblings and is racy. The launcher is the only stable root. |
| Job object only (Phase 3 alone) | Rejects redirected stdio; requires rewriting the launcher's stdio plumbing. |
| Host-side cleanup only | Leaves `host.mjs` itself alive; lifecycle is the authority boundary. |
| CIM enumeration (R3.1) | `Get-CimInstance` `CreationDate` is not the comparator's `GetProcessTimes` encoding (`hasExited` treats a mismatch as exited, `process-observation.mjs:140`); two sources of truth for one identity. |
| One `hasExited` per identity after the kill (R3.1) | Each call spawns PowerShell and compiles `Add-Type`; 64 identities cannot fit a 5 s pause. |
| `taskkill` rc as the sole verdict | `/T` returns success for what it killed; elevated or detached descendants can survive. rc is recorded, not gating. |
| `taskkill /T /F` as the kill (R3.3) | `/T` re-walks only direct PPID edges at kill time (a fresh race, invisible to the pre-kill snapshot); a child whose parent exited first is unreachable; `taskkill` reports per-row outcome only in `SUCCESS:`/`ERROR:` lines, which are lost under the host's promisified `execFileSync`. Replaced by handle-verified `TerminateProcess`. |
| Dead-root PPID enumeration (R3.3) | PPIDs are immutable; after the parent dies its pid may be reused, and a stranger's children then share our dead pid. No generation-safe discriminator exists without per-intermediate death times. Deleted; an anchorless tree is `unknown`. |

## 5. Detailed implementation

Files:
- `native/desktop-commander/windows-process-query.cs` — add `StopTree(anchorPid, anchorStart, corePid,
  coreStart, maxRows)`: toolhelp `Take` (two consistent passes, the existing `Consistent` exact-set check),
  anchor row validation by startTime (see §3.3), BFS over `parentPid → child` with `child.start >=
  parent.start`, deepest-first `OpenProcess` → `GetProcessTimes` verify → `TerminateProcess`; returns
  `{ rows, killed, failed, judge }` with `judge ∈ {valid, unattributable, inconsistent, read_failed}`.
  Add `Confirm(spec, timeoutMs)`: per-pid `OpenProcess` + `GetProcessTimes` at 50 ms poll, returns
  `gone | alive | unreadable`; unreadable is reported, not thrown. `Query`/`Take`/`Consistent` are unchanged.
  Caps: 64 descendants, 4096 walked rows, 256 `Take` rows (existing); the source-size guard lives in JS.
- `native/desktop-commander/process-observation.mjs` — export `observeIdentity(pid, expectedExecutable)`
  (the R3.3-cited but never-existing export; `null` for gone or image mismatch), `treeStop({anchor, core,
  maxRows, timeoutMs})`, and `treeConfirm(identities, timeoutMs)`. Both are one `execFile` of the
  `-EncodedCommand` script with `timeout` derived from the caller's deadline and
  `maxBuffer` raised to 1 MiB for the JSON; parse failure or non-zero exit returns
  `{judge:'read_failed'}` / per-identity `unreadable`, never a throw. At import, throw if the embedded C#
  source exceeds 16384 bytes (current ≈13.6 KB; `-EncodedCommand` limit 32767 chars) so the growth is caught
  in tests, not at a user's first pause (minor M6).
- `native/desktop-commander/lifecycle.mjs` — add to `defaults` and the `dependencies()` whitelist:
  `treeStop`, `treeConfirm` (real implementations), `treeReceipt` (journal writer below). Add
  `run.launcherIdentity`, `run.treeState`, `run.descendants`, `run.exit` created before spawn,
  `run.exitPending` after spawn; internal `stopRun(run, reason)`; single `publishStop`; the read-only
  guards in `status()`/`connect()`/`scheduleRestart()` from §3.1; monitor branch routed through `stopRun`;
  `shutdown()` drains `exitPending`. `stopped()` and `hasExited` are untouched.
  Construction rule: on win32, a non-default `spawn` without both `treeStop` and `treeConfirm` throws
  `invalid_controller_options`; with the default spawn the real seams are used, so
  `device-owner.mjs:338`, `hosted-acceptance-window.mjs:75` and `tests/browser-existing-control-native-tests.mjs:386`
  need no change unless they also override `spawn` (they are listed below).
- `native/desktop-commander/windows-admin-owner.mjs` — forwards `treeStop`/`treeConfirm`/`treeReceipt` into the
  controller it constructs (`:255-324`); `hasExited` forwarding and `readReady`'s `exitVerified` logic are
  untouched. The elevated job-object termination semantics remain out of scope.
- Tree receipt journal (new, ≈40 lines, either in `lifecycle.mjs` or `tree-receipts.mjs`):
  `state/tree-stops.jsonl`, opened `O_APPEND|O_CREAT` mode 0600, one line per stop:
  `{at, reason, judge, anchor:{pid,startTimePrefix}, identities:[{pid,startTimePrefix}], killed:[pid],
  failed:[{pid,reason}], confirm:{gone,alive,unreadable}, verdict:'stopped'|'unknown'}`. Start times are
  truncated to the first 8 digits (enough to distinguish generations, not a fingerprint). Rotation: if the
  file exceeds 1 MiB before append, rename to `.1` (one generation). All writes are best-effort and never
  change the verdict: a failed receipt is not a reason to withhold `stopped`, only a reason to log nothing.
  `operation-receipts.mjs` is **not** touched: its ≤64-byte keyed status records cannot hold this event.
- Tests. Fixtures that override `spawn` and run on win32 must inject both seams (existing `lifecycle.test.mjs`
  fixture `:42-73`, fake pid `:47`, `child.kill` SIGTERM assertion `:54`; `device-server.test.mjs:252-258`;
  `device-owner.test.mjs:383-392`; `tunnel-supervision.test.mjs:69`, `:317-333`, `:361-383`;
  `windows-admin-owner.test.mjs:638-647`, `:825-836`). The `hasExited` argument pin
  (`windows-admin-owner.test.mjs:693-695`) stays valid because `hasExited` is untouched and not called on
  the tree path; the pause result keys are not extended. The synchronous-timer count at
  `lifecycle.test.mjs:567-568` is preserved by keeping `bounded(run.exit, …)` as the only timer created
  before the first await of the tree step (M2). New cases:
  - anchor valid, 3-row chain, confirm all gone ⇒ `stopped`;
  - anchor valid, confirm survivor ⇒ `unknown`, later `status()` polls stay `unknown` without spawning;
  - launcher alive but startTime mismatch (pid reuse) and core gone ⇒ `unattributable`, no terminate call,
    `unknown`;
  - launcher gone, core alive with recorded startTime ⇒ core anchored walk, `stopped` only on confirm;
  - launcher and core both gone ⇒ `unattributable`, `unknown`, no kill, no false `stopped`;
  - double-read mismatch (injected `judge:'inconsistent'`) ⇒ `unknown` and **no** TerminateProcess reached
    from a truncated read (the seam returns before kill or reports `failed`);
  - startTime mismatch at kill time (raced reuse) ⇒ row skipped as gone, not killed, `stopped` if confirm
    agrees;
  - spawn error/timeout ⇒ `read_failed` ⇒ `unknown`;
  - second pause during `'pending'` returns the in-flight stop, no second call;
  - monitor health failure enters `stopRun('monitor')`, publishes once, and `scheduleRestart` does not
    relaunch a `'unknown'` run;
  - non-default `spawn` on win32 without seams ⇒ construction throws.
  `tunnel-supervision.test.mjs:361-383` remains the real-OS integration case: real `treeStop`/`treeConfirm`
  on a real 3-level chain, asserting zero surviving identities.
- Windows-only fixture through product code: the run 3 chain (`node → node → powershell Start-Sleep`), stop
  through the controller (not the receipt driver), then `Observe-DeviceProcessTree.ps1 -Verify` on the
  pre-stop snapshot.

Constraints:
- No new privileges; no shell; only captured pids and handles. `taskkill` is no longer used.
- Admission semantics, receipts (device/operation), resume-on-login unchanged.
- Non-Windows behavior unchanged; `host.mjs`/`windows-child.mjs` are **not** modified (the `execFileSync`
  stdio loss is now irrelevant because no child stdio is parsed).
- Surviving pids stay in `tree-stops.jsonl`, never in `status()` (`lifecycle.test.mjs:433` is a no-leak
  check, not a shape pin).

Acceptance cases:
1. Real-tunnel pause during a 120 s tool run: identities enumerated before the kill; `tree-stops.jsonl`
   lists them; status `stopped`; `Observe-DeviceProcessTree.ps1 -Verify` finds no survivors by
   `pid + startTime`.
2. Fixture launcher alive at pause (responsive or not — Windows has no graceful path): anchor validated,
   one `treeStop`, chain gone, confirm all gone ⇒ `stopped`.
3. Spawn-time identity capture failed but the launcher is alive ⇒ anchor validated from the row
   (pid + parent + executable) ⇒ stop proceeds; `stopped` only on confirmed end state.
4. PID-reuse fixture (launcher pid now carries a different startTime / wrong parent) with the core gone ⇒
   `unattributable`, zero TerminateProcess, `unknown` — a stranger's processes are never touched.
5. Fixture keeps a detached child past the stop (survivor observed) ⇒ `unknown`; every later `status()`
   poll stays `unknown` without spawning and never publishes `stopped`.
6. Launcher already exited, core alive with its recorded startTime ⇒ walk from the core; all gone ⇒
   `stopped`; a survivor ⇒ `unknown`.
7. Launcher and core both exited before the stop ⇒ `unattributable`, `unknown`, no kill; the record states
   that any orphaned tool child is out of reach (residual, §3.6).
8. `status()` during `'stopping'` returns `runtime:'unknown'` and never publishes; a poll after `unknown`
   keeps `unknown` without spawning.
9. Enumeration times out or returns `inconsistent`/`read_failed` ⇒ no success claim, `unknown`; SIGTERM is
   still issued; `phase` never strands at `'stopping'`.
10. `hasExited` is never called on the tree path (B4), the pause result shape is unchanged, and a win32
    fixture that removes a seam while overriding `spawn` fails at construction (B3).

## 6. Resolved during R2/R3/R3.2

- Upstream `dist/utils/process-tree.js` is Windows-capable (`taskkill /PID … /T /F` from `SystemRoot\System32`,
  `:188-204`) and documents the reparenting limit this design avoids (`:24-25`).
- R2 review: Node `kill('SIGTERM')` on Windows = `TerminateProcess` (no signal delivery, no graceful path);
  R2's grace-window ordering was therefore unreachable. R3 kills the tree while the root is alive.
- R2 review: descendant observations must be snapshotted before the kill and matched by start time; R3 does.
- R2 review: Phase 2's budget exceeds `host.mjs`'s 9000 ms exit; deferred with the number recorded.
- R3.2 review: `hasExited` cannot take `{pid,startTime}` (3-key shape, `process-observation.mjs:136-138`);
  `confirmGone` is a separate primitive.
- R3.2 review: `hasExited` treats a startTime mismatch as exit (`:140`); R3.1's CIM snapshot had a different
  encoding. The product path now uses one encoding (`GetProcessTimes` ticks) for snapshot and comparison.
- R3.2 review: SIGTERM-before-`/T` at `lifecycle.mjs:455` would destroy the root first; the order is now
  snapshot → `/T` → SIGTERM (completion only).
- R3.2 review: `status()`'s exited branch (`:267-272`) lacked the `'stopping'` guard; it gains it.
- R3.2 review: the monitor-failure kill (`:418`) and the relaunch gate (`:376`) bypass the tree stop; both
  now use the tree-aware path.
- R3.2 review: R3.1 cited `lifecycle.test.mjs:50` (actual `:47`) and a single `windows-admin-owner.test.mjs`
  range (actual `:638-647`, `:693-712`, `:825-836`); the list is corrected against the tree.

Open question for Phase 0: does `tunnel-client-runtime.exe` spawn `host.mjs` as its direct child (so `/T`
from the launcher reaches it) or through an intermediate? The run 3 shape answers this only for Node parents.

R3.2a (source evidence, 2026-11-28): the official client is Go, not Rust. `pkg/mcpclient/stdio_command.go`
at `openai/tunnel-client@393bbd74` starts the configured stdio command with
`exec.Command(t.commandArgs[0], t.commandArgs[1:]...)` (`:186`) and `cmd.Start()` (`:215`), with no
`SysProcAttr`, no `cmd.exe /c` and no job object; the start is wired to the fx lifecycle (`:139-142`), so the
child exists as soon as the runtime starts. On Windows Go's `os/exec` calls `CreateProcess` on the resolved
executable directly, so `host.mjs` is a direct child of the runtime process, and our `--mcp.command` passes the
absolute `node.exe` path ([lifecycle.mjs:46,54](file:///D:/Desktop/Northwestern%20University%20MSCS/%5BDevelop%5D/agent-continue-repo/native/desktop-commander/lifecycle.mjs#L46)).
This answers the shape at source for the released binary's code; the observed two-level snapshot in 2.2 is still
required, because the shipped build must be shown to match this source and a later child restart swaps the pid
generation (`:365-427`).

### R3.3 — dispositions of the two cold reviews of R3.2 (revision record)

> The R3.3 dispositions below are kept as history. Entries C1 (dead-root enumeration), C5 (pid-reuse guard),
> B1/M1 (kill mechanism and ordering), and the `operation-receipts.mjs` assignment in C10/B2 are **superseded
> by R3.4** (next section). Everything else still stands.

Comprehension review (C-series):

| # | Finding | Disposition in R3.3 |
|---|---------|---------------------|
| C1 | Dead launcher: R3.2 could neither validate nor enumerate it | Dead-root path: enumerate `ParentProcessId == launcherPid` when `run.launcherIdentity` exists (run 4: PPIDs survive the creator). Zero rows ⇒ `stopped`; rows ⇒ survivors; no identity ⇒ `'unknown'`, `tree_unattributable` |
| C2 | `treeUnaccounted` was a tautological, sticky flag | Removed. Replaced by run-local `run.treeState ∈ {'pending','stopped','unknown'}` written only by a tree stop; `'unknown'` is not sticky and a later complete adjudication may clear it |
| C3 | Publication exclusivity vague; polling could spawn | Single `publishStop`; `stopped()`/`status()`/`connect()`/`scheduleRestart()` are pure in-memory; `status()` during `'stopping'` returns `runtime:'unknown'` and publishes nothing |
| C4 | No owner for the spawn-time identity | `run.launcherIdentity` is background-captured, never awaited by pause; pause validates a live root from its own snapshot |
| C5 | `observeIdentity` alone cannot detect pid reuse | A live root is validated from the snapshot root row (pid + parent == `process.pid` + executable); a dead root is guarded by the spawn-time startTime. `hasExited`-style startTime match is not the sole check |
| C6 | Timeout ownership undefined | Every call takes an absolute deadline; `windowsQuery`'s `Add-Type` compile is inside one invocation; budget measured (0.47-0.56 s per spawn) |
| C7 | `confirmGone` not producible from existing primitives | New `Confirm(spec, timeoutMs)` entry point; unreadable is a reported survivor, not a throw |
| C8 | Reentrant second pause undefined | An in-flight pause returns its own promise; no second snapshot; the wire contract is "pause resolves with its own result"; `status()` sees `'unknown'` while stopping |
| C9 | Citation errors (staging line, test line, no-leak typo, core definition) | Corrected: `Stage-WindowsAdministratorBundle.ps1:1731`, `process-observation.mjs:37`, `lifecycle.test.mjs:433` is a no-leak check, `run.core` defined at `:244` |
| C10 | Many details undefined (kill contract, `QueryTree` return, limit overflow, receipts, descendants, fixtures) | Specified in §5: `treeKill` returns `{code, timedOut}`; `QueryTree` returns the validated root plus rows; limit overflow throws; receipts via `operation-receipts.mjs`; fixtures return `gone`; `runtime:'stopping'` maps to `'unknown'` |

Criticism review (B/M-series):

| # | Finding | Disposition in R3.3 |
|---|---------|---------------------|
| B1 | Four-spawn budget contradicted "two compiles" | Four → two spawns. The pre-kill re-verify is fused into the snapshot (root row carries identity); the core is covered by `Confirm`; `hasExited` is off the tree path. Measured: ≈ 0.5 s/spawn, ≈ 1.3 s `taskkill`, under the 5 s `execFile` cap |
| B2 | Sticky `treeUnaccounted` could permanently brick the device | No sticky flag (see C2). An unconfirmed stop keeps the existing `stop_unconfirmed`/`unknown` contract, and a later successful adjudication can clear it. Force-quit remains a product decision, out of scope |
| B3 | "fake pid 12345" defence was false (fixtures spawn real children) | Withdrawn. The three tree primitives are **required win32 seams**; `dependencies()` construction throws when a seam is absent, so no test reaches the real `taskkill` |
| B4 | `hasExited` arg pin would break if repurposed | `hasExited` is untouched and never called on the tree path; its 3-key pin (`windows-admin-owner.test.mjs:693-695`) stays valid |
| M1 | SIGTERM was gated on `run.exited` after the kill, losing the signal | `signalAfterStop = !run.exited` is decided **before** the first await; SIGTERM is issued unconditionally afterwards (preserves `pauseAtSignal` behavior) |
| M2 | New `lifecycle.test.mjs:567-568` synchronous-timer hazard | No delay is inserted at the head of `stopOwnedRuntime`; the case is listed as a constraint |
| M3 | Restart gate vacuous for spontaneous exits | Spontaneous exits keep core-only semantics; `run.treeState` is only produced by a tree stop |
| M4 | `windows-admin-owner.mjs` seams not forwarded | In §5 Files: the new seams are forwarded into the controller it constructs (`:277-292`); the standard path is in scope for wiring |
| M5 | Elevated path partially in scope | Stated explicitly: only the standard path's wiring is in scope; elevated job-object termination semantics are unchanged and out of scope |

### R3.4 — dispositions of the two cold reviews of R3.3

Both reviews returned NOT READY. Every blocker was re-verified in source before disposition; all six were
real, and four changes are deletions rather than repairs.

Comprehension review (C-series):

| # | Finding | Disposition in R3.4 |
|---|---------|---------------------|
| C1 | A pure `stopped()` cannot coexist with `hasExited` (`:259`), `closeRuntime` (`:495`), the admin owner's `exitVerified`, and `lifecycle.test.mjs:585-592` | `stopped()` is **not** made pure and is not changed at all. The tree stop never calls it; only the read-only guards (`treeState`) decide the post-stop publish. The forged-synthetic-exit test keeps its current path |
| C2 | Per-row `/F /PID` kills and `confirmGone` polling contradict the spawn budget; `tree_stop` in `operation-receipts.mjs` is impossible | `taskkill` and per-row `/F` **deleted**; kill is in-process `TerminateProcess` on identity-verified handles inside the single enumerate invocation. Receipts: new `state/tree-stops.jsonl` (the operation journal can only hold ≤64-byte keyed records) |
| C3 | The `pausing`/stopping ledger conflicts with the monitor publish and relaunch | One internal `stopRun(run, reason)` entered by pause **and** monitor; one `publishStop`; `scheduleRestart` skips `'pending'` and never relaunches `'unknown'` |
| C4 | Required seams but `device-owner.mjs:338` (`openController(root, {deferStartup:true})`) is unwired | Real default implementations; no wiring needed at the standard call sites. Seams are required only when a caller injects a non-default `spawn` (then construction throws). `windows-admin-owner.mjs` forwards them |
| C5 | `observeTree` has no deadline; the `execFile` timeout was unspecified | Both calls take `timeoutMs = clamp(remaining, 250, 5000)`; < 250 ms ⇒ skip, `read_failed`, `unknown` |
| C6 | `QueryTree(corePid)` contract undefined; validation split C#/JS made the PID-reuse test exercise a stub | One C# entry point `StopTree(anchorPid, anchorStart, corePid, coreStart, maxRows)` returning rows + judge; **anchor validation is in C#** (startTime equality) so the reuse test drives the real comparator. JS only selects the anchor and adjudicates the judge |
| C7 | `operation-receipts.mjs` cannot hold the event | Deleted from §5; replaced by `state/tree-stops.jsonl` with an explicit format and rotation rule |
| C8 | Reentrant pause and in-flight stop undefined | Second request while `'pending'` returns the in-flight result; after `'unknown'` it returns `unknown` again without a second snapshot (no anchors can appear). Stated, not hidden |
| C9 | Citation errors (compile line, 5 s cap line, `observeIdentity` non-existent) | Corrected: the 5 s figure is the per-spawn cap at `process-observation.mjs:46`; `observeIdentity` is newly implemented, not cited as existing; `lifecycle.test.mjs:433` is a no-leak check |
| C10 | `device-operations.mjs:317` "races pause" | It races `status()`; the design now makes `status()` during `'stopping'` spawn-free, so the race cannot double-publish |

Criticism review (B/M-series):

| # | Finding | Disposition in R3.4 |
|---|---------|---------------------|
| B1 | Orphan behind a dead intermediate is unreachable → false `stopped` | **Dead-root enumeration deleted.** Only a live identity-matched anchor (launcher, else core) is walked. No anchor ⇒ `unattributable`, **no kill**, `unknown`. Zero rows from a valid anchor is the only positive "empty" evidence |
| B2 | Dead-root attribution by `PPID == launcherPid` has no generation check → can force-kill a stranger's children | Same deletion. With no live anchor nothing is opened, so a reused pid cannot be targeted. The PID-reuse acceptance case asserts zero `TerminateProcess` calls |
| M1 | "Two spawns" contradicted by `stopped()`→`hasExited` in the stop loop and in status | The win32 stop loop no longer calls `stopped()`; it calls `treeStop` once and `treeConfirm` once. `status()` post-stop reads `treeState` only. Total: two spawns, no `taskkill` |
| M2 | `'stopping'` was set only by `stopOwnedRuntime`; monitor published `failed` and relaunched | Monitor now enters `stopRun('monitor')`; `publishStop` is exclusive |
| M3 | Required-seam rule unbuildable (five fixtures construct without seams) | Rule narrowed: required only with a non-default `spawn`; default-spawn fixtures (including `hosted-acceptance-window.mjs:75` and the owner fixtures) are unchanged, and their fake pids cannot match a real anchor |
| M4 | Validation split made the PID-reuse test a stub test | Moved into C# (C6); the acceptance case drives the real comparator with a mismatched startTime |
| M5 | A real child whose parent died mid-walk breaks `Consistent` set equality | `Consistent` mismatch ⇒ `inconsistent` ⇒ `unknown` (no kill claim, no empty tree); it is not treated as an error to retry forever |
| M6 | `Math.max(1, …)` can leave 1 ms; `-EncodedCommand` headroom unguarded | Remaining-budget rule now skips below 250 ms; import-time 16 KiB source guard added |
| M7 | `tree_unattributable` bricks the lease (manual deletion) | Acknowledged residual: an anchorless double-death cannot be adjudicated by this design. It does not block the launcher's own termination or the receipt; clearing it by force is a product decision, out of scope |
| M8 | `execFileSync` hides taskkill output | No child stdio is parsed any more; `host.mjs`/`windows-child.mjs` are untouched |
| m1–m3 | "run 4 PPID" claim; 0.47-0.56 s measured on `Query` not `QueryTree`; per-row re-check ordering | Run-4 scope corrected in §2.1 (detached-only, no creator-death test) and the claim deleted; the new invocation is measured in Phase 0 after implementation, not assumed; kill-time verification is `GetProcessTimes` on the opened handle, before `TerminateProcess`, which is the ordering C# enforces |

Residual risks (honest):
- **Anchorless double death.** If both the launcher and the recorded host core have exited before the stop, no
  process can be attributed and none is killed; the verdict is `unknown` and a tool grandchild may outlive the
  stop until its command ends. The design prefers this to killing a stranger's process. Escalation is a
  product decision.
- **Out-of-snapshot spawns.** A child created after the enumerate pass is a residual limit (double-read
  narrows it).
- **Elevated descendants** of the standard user's tree remain out of scope (`ERROR_ACCESS_DENIED` ⇒ `failed`
  ⇒ `unknown`), unchanged.
- A first real-tunnel run whose host restarts between enumerate and confirm ends `unknown` with a receipt; it
  is not claimed as `stopped`.

Phase 0 measurement still required after implementation: the synthetic chain's `StopTree` end-to-end latency
and the real-tunnel §2.2 snapshot (which needs the user's confirmation to start the tunnel).

Gate unchanged: Phase 0 §2.2 (real-tunnel snapshot) is still mandatory; any survivor found there sends the
affected case to Phase 1. **Implementation is blocked until a fresh cold review of R3.4 returns READY.**