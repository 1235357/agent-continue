# Design v3.5.1 — Pause must terminate the device process tree (draft R3.3)

Status: draft, pre-freeze. R3 answered the first cold criticism of R2 (5 blockers + 8 non-blocking findings) and
added Phase 0 local run 3, which changes the mechanism: Windows never gets a "graceful" kill window, so the tree
is killed while it is still intact. R3.1 folded in a second independent review of R2. R3.2 answered two fresh
independent reviews of R3.1 (comprehension and criticism, both NOT READY). **R3.3 answers both fresh cold reviews
of R3.2** (comprehension findings C1-C10 and criticism blockers B1-B4 / majors M1-M5). The plan changed
materially, and the earlier "two compiles cannot fit 5 s" reasoning was replaced with measurements:

- The spawn budget is measured, not assumed: one PowerShell invocation that compiles the query source and runs a
  query costs **0.47-0.56 s** end to end on this host (3 runs, 2026-11-28, `-NoLogo -NoProfile
  -NonInteractive`). `taskkill /T /F` was measured at ~1.3 s in runs 3/4. The problem in R3.2 was that it
  scheduled **four** spawns (pre-kill re-verify, snapshot, retained core `hasExited`, confirmation), not that
  one spawn takes 5 s; the 5 s figure is the `execFile` cap (`process-observation.mjs:37,46`). R3.3 fuses the
  re-verify into the snapshot (the root row carries identity) and covers the core inside confirmation.
- The launcher identity is captured at spawn but **never awaited by pause**; a live root is validated at pause
  time from the same snapshot (pid + parent == controller + executable). A dead root is enumerated through its
  recorded PPID only when the spawn-time identity exists (Windows keeps the creator's PPID after exit, run 4).
- The tree outcome is a **run-local state**, not a sticky global flag: `stopped()` stays a pure in-memory
  predicate and never spawns; status/connect/restart never pay a confirmation cost (C3/M3).
- A new `Confirm` entry point replaces the "unreadable row throws" ambiguity: unreadable = survivor (C7).
- `treeKill` and the tree observers become **required win32 seams**; the fake-pid `12345` defence is withdrawn
  (B3). `hasExited` is unchanged and is not called on the tree path (B4).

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
| 4 | Run 3 with `detached: true` on `mid.cjs` (separate process group) | rc 0. Root, mid and tool absent 1.31 s after the call: `/T` follows the parent-PID chain, not a process group. |

Run 3 is the mechanism R3 ships, measured on this host: the OS walk from a live root reaches every
descendant; creation-time snapshots taken *before* the kill are the post-kill oracle. `docs/receipts/2026-11-28-pause-tree-run3.md`
records the driver core verbatim and the raw output; the three 8-line spawners are described, not committed,
so re-running means re-creating them. The post-kill absence check in the driver was by pid only; the
explanation is a separate matter, with the start times as the pre-kill record.

What the receipt does **not** show: that `tunnel-client-runtime.exe` spawns `host.mjs` as a direct child
(2.2 remains mandatory), and elevated descendants (untested; Limits).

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

### Phase 1 — identity-guarded tree kill in `stopOwnedRuntime` (Windows only)

Everything below is gated on `process.platform === 'win32'`. Other platforms keep today's
`SIGTERM` + bounded observation unchanged.

0. **Make `stopping` exclusive (R3.2, unchanged).** Both publishers of the final phase must respect it: the
   non-exited branch already skips when `phase !== 'stopping'` (`lifecycle.mjs:273`); the exited branch
   (`:267-272`) gains the same guard. While `phase === 'stopping'`, `status()` returns `runtime:'unknown'`
   immediately (not ready, no spawn, no await of the tree step). The `:455` catch and `:464` publish go through
   one `publishStop` helper that refuses calls from non-stop paths while `'stopping'` is set (C3), so the stop
   publishes exactly once, at its end.
1. **Run-local tree state (C2/C3).** `run.treeState` is `'pending' | 'stopped' | 'unknown'` and
   `run.descendants` is the snapshot's `{pid,startTime}` rows. Only `stopOwnedRuntime` writes them.
   `stopped(run)`, `status()`, `connect()` and `scheduleRestart()` read `run.treeState` in memory and **never
   spawn a process**; confirmation runs exactly once inside the stop. `treeState` is created only by a tree
   stop: a run that exited spontaneously keeps today's core-only semantics (no tree claim either way), so the
   restart/connect gates in M3 are unchanged for spontaneous exits and never pay a confirmation cost.
2. **Launcher identity at spawn, non-blocking (C4).** Right after spawn, `observeIdentity(run.child.pid,
   launch.command)` runs in the background and stores `run.launcherIdentity = {pid,startTime,executable}` on
   success. Pause never awaits it and never fails because of it; it exists for the dead-root case below. The
   R3.2 rule "identity never captured ⇒ no tree kill may ever be issued" is withdrawn for the live-root case,
   where the snapshot itself validates the root.
3. **Snapshot and root validation (C1/C4).** One PowerShell invocation runs `QueryTree(launcherPid, corePid,
   64)`:
   - It returns the **root row first** (read by pid) plus the parent-chain rows, all with
     `{pid,parentPid,startTime,executable}` in `GetProcessTimes` ticks (`windows-process-query.cs:50-54`).
   - The root row is valid iff `pid === run.child.pid` **and** `parentPid === process.pid` **and**
     `executable` equals `launch.command` (path compare). This is the identity gate; there is no separate
     pre-kill re-verify spawn (B1).
   - If the root row is absent (launcher already dead) but `run.core` is alive with its recorded startTime,
     `run.core` becomes the walk root and the kill anchor (its parent is the dead launcher, so no parent
     check; the recorded startTime is the identity).
   - If neither anchor validates but `run.launcherIdentity` exists, enumerate by `ParentProcessId ===
     launcherPid`: Windows stores the creator's PPID and does not rewrite it when the creator exits (run 4
     confirms the walk), so former children are still attributable to our launcher. A **complete** snapshot
     with zero rows is positive evidence that no descendant remains; any row is a survivor (adjudication
     below).
   - If none of the three anchors is available, no tree action is taken (`'unknown'`, receipt
     `tree_unattributable`); the existing SIGTERM still ends the launcher.
   - Fails closed (throws `process_observation_failed`) on inconsistent before/after snapshots, any limit
     exceeded, or any unreadable row. A failed enumeration is never an empty tree.
4. **Kill (B1/C10).** `treeKill(pid, deadline)` = absolute `%SystemRoot%\System32\taskkill.exe /PID <pid>
   /T /F`, `shell: false`, integer pid, `execFile` timeout = remaining budget. Returns
   `{code:int|null, timedOut:boolean}`; never throws. A timeout counts as attempted; the verdict comes from
   confirmation, not from the return code. When the anchor is the dead-root enumeration, each surviving row
   is ended with `/F /PID` (no `/T`) after re-checking its `pid + startTime` in the confirmation query; the
   check-to-kill TOCTOU is accepted and recorded.
5. **SIGTERM ordering (M1).** The decision `signalAfterStop = !run.exited` is taken **before the first await**
   of the tree step; the `run.child?.kill('SIGTERM')` call (`lifecycle.mjs:455`) is issued afterwards
   unconditionally when `signalAfterStop` is true, so `/T` setting `run.exited` first cannot empty the
   `pauseAtSignal` assertions. On Windows it is `TerminateProcess` and is a completion signal only; non-Windows
   order is unchanged.
6. **Confirm (C7/C10).** `confirmGone(identities, deadline)` is one PowerShell invocation of a new
   `AgentContinueProcessQuery.Confirm(spec, timeoutMs)` entry point: it polls internally (50 ms) until every
   identity is gone or the deadline ends, and returns per-pid `gone | alive | unreadable`. Identities are
   `{pid,startTime}`; absence and a different startTime count as gone; **unreadable counts as a survivor**
   (no throw ambiguity). The identity set is the snapshot rows plus `run.core`'s recorded identity when the
   core was not in the rows. `hasExited` is not called on the tree path and keeps its 3-key contract (B4).
7. **Adjudication (C1/C2).** The stop publishes `stopped` iff the snapshot succeeded, every identity
   confirms gone, and the core is gone. It publishes `unknown` when a survivor remains, the snapshot threw
   while an anchor was valid, or no anchor was attributable. `'unknown'` is not sticky across runs: a later
   pause re-runs the adjudication, and a dead-root enumeration that now proves zero rows clears to `stopped`.
   If the spawn-time identity was also never captured, the run stays `'unknown'` (honest residual, recorded in
   the receipt). Consequence, stated honestly and unchanged from the existing contract: `status()` cannot
   publish `stopped`, `connect()`/`scheduleRestart` cannot start over the run, and `closeRuntime` fails
   `stop_unconfirmed` until a proven end state exists. A force-quit path remains out of scope and needs
   product sign-off.

Budget rules (R3.3, measured):
- `deadline` is taken at stop entry (`lifecycle.mjs:453`) and is not extended; snapshot and confirmation both
  spend from it. Waits keep today's `Math.max(1, remaining)` clamp (`:456-462`); there is no 250 ms floor.
- The win32 stop runs **exactly two PowerShell spawns** (snapshot, confirmation) **plus one `taskkill`**:
  the pre-kill re-verify is the snapshot's root row; the core is an identity inside confirmation; `hasExited`
  is not called on the tree path. Measured on this host (2026-11-28): one spawn that compiles
  `windows-process-query.cs` and queries costs 0.47-0.56 s (3 runs; compile alone 0.295 s), and
  `taskkill /T /F` cost ~1.28-1.31 s (runs 3/4). Typical total ~2.4-2.7 s, inside the 5000 ms
  `stopTimeoutMs` (`:107`). The 5 s figure used in R3.2 is the per-spawn `execFile` cap
  (`process-observation.mjs:37,46`), not measured latency; a genuinely slower host or a very large tree can
  still end `unknown` by the deadline, and v3.5.1 does not raise the timeout.
- Each spawn's remaining budget is computed from `deadline`; the `Add-Type` compile counts inside its
  invocation (C6). If `treeKill` runs past the budget its `execFile` timeout ends it; the verdict still comes
  from confirmation, within the remaining budget. The pause may return up to that timeout late. `bounded()`
  does not cancel the loser (`:86-96`), so nothing relies on cancellation for correctness.

Monitor / restart path (R3.2, clarified by M3): `monitor()`'s health-failure kill (`:418`) ends only the
launcher; `scheduleRestart` (`:376`) waits for `stopped(run)` before relaunching. Phase 1 routes that kill
through the same snapshot → `treeKill` → confirm sequence, so a tree-stopped run is accounted for before a
relaunch. Runs that exited spontaneously have no snapshot and keep today's core-only semantics; the tree state
is never invented for them, and no gate spawns a confirmation process.

Out-of-snapshot spawns: children created after the snapshot but before `/T` starts are still reached by the
walk (it runs against the live tree); children created after `/T` begins are a residual limit, narrowed by
snapshot-then-kill adjacency, not claimed as covered.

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

## 5. Detailed implementation

Files:
- `native/desktop-commander/windows-process-query.cs` — add `QueryTree(launcherPid, corePid, limit)`: toolhelp
  snapshot, validated root row first, parent-chain walk, per-row `GetProcessTimes`/`QueryFullProcessImageName`
  (same rows and encoding as `Query`, `:50-54`); throws `process_observation_failed` on any unreadable
  descendant row, inconsistent snapshots, or limit overflow (>64 descendants, >65536 walked). Add
  `Confirm(spec, timeoutMs)` returning per-pid `gone | alive | unreadable` with an internal 50 ms poll;
  unreadable is reported, not thrown (C7).
- `native/desktop-commander/process-observation.mjs` — export `observeIdentity(pid, expectedExecutable)`
  (unchanged semantics; `null` for gone or image mismatch), `observeTree(launcherPid, corePid, limit)` (one
  invocation of `QueryTree`), and `confirmGone(identities, deadline)` (one invocation of `Confirm`). Each takes
  the absolute deadline; `windowsQuery` and its compile line (`:37`) are untouched (C6).
- `native/desktop-commander/lifecycle.mjs` — `run.launcherIdentity` (background capture at spawn),
  `run.treeState`, `run.descendants`; `publishStop` helper; pure `stopped()`; `status()` `'stopping'` guard
  returning `runtime:'unknown'`; monitor/restart path through the same stop; `observeTree`, `confirmGone`,
  `treeKill` in `dependencies()` (`:103-115`) as **required win32 seams** — construction throws when a seam is
  missing, so no test can silently reach the real `taskkill` (B3).
- `native/desktop-commander/windows-admin-owner.mjs` — forwards the new seams into the controller it
  constructs (`:277-292`); the standard tunnel controller path is in scope for wiring (M4/M5). The elevated
  job-object termination semantics remain out of scope, unchanged.
- `native/desktop-commander/operation-receipts.mjs` — record the `tree_stop` event: snapshot identities,
  survivors, `taskkill` rc/timedOut, adjudication reason (`stopped | unknown | unattributable`). Surviving pids
  stay in receipts and logs only.
- Tests: every fixture that injects only `spawn`/`observeCore`/`hasExited` must also inject
  `observeTree`/`confirmGone`/`treeKill`; a fixture that constructs a controller without them now fails loudly
  instead of falling through to the real command. Affected:
  - `lifecycle.test.mjs` fixture `:42-73` (fake pid `:47`; `child.kill` asserts `SIGTERM` at `:54`;
    `pauseAtSignal` at `:175,443,507,568,582,648,694`; four `stop: false` cases at `:368,501,511,559`;
    the synchronous-timer count at `:567-568` is **not** to be broken by any delay at the head of
    `stopOwnedRuntime` (M2));
  - `device-server.test.mjs:252-258`;
  - `device-owner.test.mjs:383-392`;
  - `tunnel-supervision.test.mjs:69` (shared `open()`), `:317-333`, and `:361-383`;
  - `windows-admin-owner.test.mjs:638-647`, `:693-712` (the `hasExited` argument pin at `:693-695` stays valid
    because `hasExited` is untouched and not called on the tree path; the tree-path expectations are
    re-verified, not assumed), `:825-836`.
  The R3.2 "fake pid 12345 is not a live pid" defence is **withdrawn**: several fixtures use real
  `process.execPath` children, so only the required seam prevents a real kill.
  `tunnel-supervision.test.mjs:361-383` remains the designated real-OS integration case: real observers, with
  `treeKill` injected as a recording wrapper that performs the real command, asserting exactly one call.
  New cases: snapshot failure ⇒ `unknown`; zero-descendant snapshot ⇒ `stopped`; rc ≠ 0 with all identities
  gone ⇒ `stopped`; survivor after rc 0 (detached fixture) ⇒ `unknown`, and a later `status()` poll keeps
  `unknown` without spawning; a second pause during an in-flight stop returns the in-flight result (no second
  snapshot); a later pause that proves a dead-root tree empty clears to `stopped`; launcher already exited
  with identity and zero rows ⇒ `stopped`; launcher already exited without identity ⇒ `unknown`,
  `tree_unattributable`; `status()` during `'stopping'` returns `runtime:'unknown'` and never publishes.
- Windows-only integration fixture: the run 3 chain driven through the product code (not the receipt
  driver), asserting zero surviving identities.

Constraints:
- No new privileges; only captured pids, `taskkill.exe`, no shell interpolation.
- Admission semantics, receipts, resume-on-login unchanged.
- Non-Windows behavior unchanged.
- Surviving pids stay in receipts and logs, never in `status()` (`lifecycle.test.mjs:433` asserts the pid
  string is absent; it is a no-leak check, not a shape pin).

Acceptance cases:
1. Real-tunnel pause during a 120 s tool run: descendant snapshot taken before pause; receipt lists the
   identities; status `stopped`; probe finds no survivors by `pid + startTime`.
2. Fixture launcher alive at pause (responsive or not — Windows has no graceful path): exactly one
   `taskkill /T /F` after root validation ⇒ root, mid, tool gone ⇒ `stopped`.
3. Spawn-time identity capture failed but the root is alive at pause ⇒ root validated from the snapshot
   (pid + parent + executable) ⇒ kill proceeds; verdict `stopped` only on confirmed end state.
4. PID-reuse fixture (same pid, different start time, wrong parent) ⇒ root row invalid ⇒ no kill from the
   launcher; if no other anchor and no spawn-time identity ⇒ `unknown`, `tree_unattributable`.
5. Fixture keeps a detached child past `/T` (rc 0, survivor observed) ⇒ `unknown`, and every later
   `status()` poll stays `unknown` without spawning and never publishes `stopped`.
6. Launcher already exited before pause, identity captured at spawn, zero rows in a complete PPID
   enumeration, core gone ⇒ `stopped` (run 4 established that PPIDs survive the creator). With surviving
   rows ⇒ per-pid `/F` after identity re-check ⇒ confirmed gone ⇒ `stopped`; any survivor ⇒ `unknown`.
7. `taskkill` rc ≠ 0 but all snapshot identities observed gone ⇒ `stopped`.
8. `status()` during `'stopping'` returns `runtime:'unknown'` and never publishes; a poll after `unknown`
   keeps `unknown`.
9. Snapshot throws while the root is valid ⇒ no confirmation-derived success, `unknown`, launcher still
   receives SIGTERM; a later pause that proves the dead-root tree empty may clear to `stopped`.
10. `hasExited` is never called on the tree path (B4); a fixture that removes a required win32 seam fails at
    construction instead of invoking the real `taskkill` (B3).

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

### R3.3 — dispositions of the two cold reviews of R3.2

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

Residual risk (honest): if both the spawn-time identity capture and the pause-time snapshot fail, the run stays
`'unknown'` until a later successful adjudication; `closeRuntime` then reports `stop_unconfirmed` per the existing
contract. Forcing a kill in that state is not specified here and would require product sign-off.

Gate unchanged: Phase 0 §2.2 (real-tunnel snapshot) is still mandatory; any survivor found there sends the
affected case to Phase 1. Implementation is blocked until a fresh cold review of R3.3 returns READY.