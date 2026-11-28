# Design v3.5.1 — Pause must terminate the device process tree (draft R3.2)

Status: draft, pre-freeze. R3 answered the first cold criticism of R2 (5 blockers + 8 non-blocking findings) and
added Phase 0 local run 3, which changes the mechanism: Windows never gets a "graceful" kill window, so the tree
is killed while it is still intact. R3.1 folded in a second independent review of R2. R3.2 answers two fresh
independent reviews of R3.1 (comprehension and criticism, both NOT READY) and corrects its own record:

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
`hasExited` calls. Not approved for implementation until a fresh cold review of R3.2 completes.

Scope: Windows standard (non-elevated) tunnel path. The administrator bundle ships `windows-owner-job.cs` and
the staging script compiles it (`Stage-WindowsAdministratorBundle.ps1:1732`; exercised by
`tests/windows-owner-job-tests.ps1`), but no launcher code in this tree instantiates the type, so the elevated
path's termination semantics are **not** established here and are out of scope. (R3.1 stated the elevated path
already gets a `KILL_ON_JOB_CLOSE` job object; that claim is withdrawn.)

## 1. Problem

Today, pause/revoke sends `SIGTERM` to the tunnel-client child and then *observes* the host child's exit until
the deadline, reporting `unknown` when unconfirmed ([lifecycle.mjs:448-467](file:///D:/Desktop/Northwestern%20University%20MSCS/%5BDevelop%5D/agent-continue-repo/native/desktop-commander/lifecycle.mjs#L448)).
That behavior is honest about the two captured identities (`run.child` = tunnel client, `run.core` = the
`host.mjs` node child, captured at `lifecycle.mjs:235-251`), but it can only end processes it captured. Nothing
terminates descendants of the host:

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

0. **Make `stopping` exclusive (R3.1).** Both publishers of the final phase must respect it: the non-exited
   branch already skips when `phase !== 'stopping'` (`lifecycle.mjs:273`); the exited branch
   (`:267-272`) must gain the same guard, so only `stopOwnedRuntime` (`:464`) publishes during a stop.
1. **Capture identities at start (win32).**
   - `run.launcherIdentity = observeIdentity(run.child.pid, launch.command)`, started immediately after
     spawn and awaited in parallel with the existing core-capture loop, so a fast launcher exit does not
     lose it within `readyTimeoutMs` (10 s, `:107`).
   - Identity is `{pid, startTime, executable}` compared on pid + startTime + executable. It does **not**
     reuse `observeDirectChild`'s parentPid check (`process-observation.mjs:90-93`): the launcher's parent is
     the controller itself, already known.
   - Failure or timeout ⇒ `run.launcherIdentity = null`; no tree kill may ever be issued for that run.
2. **Snapshot descendants while the tree is intact.** `observeDescendants(launcherPid, 64)`: one PowerShell
   invocation running a bundled C# `QueryTree` that enumerates with the same toolhelp snapshot and
   `GetProcessTimes` primitives, and the same startTime encoding (FILETIME ticks decimal), as
   `windows-process-query.cs:50-54`. There is **no CIM in the product path** (R3.1 used
   `Get-CimInstance`; its `CreationDate` is not the comparator's encoding — withdrawn).
   - Returns rows `{pid, parentPid, startTime, executable}` for the parent-chain walk from the launcher,
     ≤64 descendants, ≤65536 walked entries.
   - **Fails closed (throws) rather than returning an empty tree** on: inconsistent before/after snapshots,
     any limit exceeded, or any descendant whose identity cannot be read (e.g. `OpenProcess` denied). A
     successful enumeration with zero descendants is valid evidence; a *failed* enumeration is none.
   - Must run before any kill: after the root dies the chain is unrecoverable.
3. **Re-verify, then kill from the live root.**
   - Immediately before the kill: `observeIdentity` the launcher again by pid + startTime + executable.
     Mismatch or absence ⇒ no kill (`treeUnaccounted`). Residual TOCTOU is the interval between this check
     and the taskkill spawn; it is accepted and no retry is made after a verdict is published.
   - `treeKill(pid, timeoutMs)` = absolute `%SystemRoot%\System32\taskkill.exe /PID <pid> /T /F`,
     `shell: false`, integer pid, `execFile` timeout = remaining budget. Returns `{code}`; never throws.
4. **SIGTERM ordering (R3.2 fix).** On win32 the existing `run.child?.kill('SIGTERM')`
   (`lifecycle.mjs:455`) runs **after** `treeKill`, as a completion signal for a launcher the walk did not
   end. It is never sent first — on Windows it is `TerminateProcess`, and the R2 blocker was exactly that it
   destroyed the root before `/T` ran. Keeping the call unconditional also preserves intent-before-signal
   semantics and the existing `pauseAtSignal` assertions (`lifecycle.test.mjs:56,175,443,507,568,582,648,694`).
   Non-Windows order is unchanged.
5. **Confirm the end state.** `confirmGone(identities, timeoutMs)`: **one** PowerShell invocation that polls
   internally (50 ms) until every identity is gone or the budget ends. Identities are `{pid, startTime}`
   only; absence and a different startTime both count as gone; a live pid whose identity cannot be read is a
   survivor (⇒ `unknown`). Returns `{gone, survivors}` or throws.
   - `stopped` is published iff: the snapshot succeeded, the launcher identity was observed gone,
     `run.core` is gone, `confirmGone` reports gone, and the run is not marked unaccounted.
   - `taskkill`'s rc is recorded in the receipt but is **not** a gate. A nonzero rc with every snapshot
     identity observed gone is a benign race (the launcher exited first), not a survivor.
6. **Tree accounting.** `run.treeUnaccounted` is set (win32, a run existed) when the launcher identity was
   never captured, the snapshot threw, the kill was skipped, or confirmation did not prove every identity
   gone. While it is set:
   - `stopped(run)` returns false, so `status()` cannot publish `stopped` (both branches), `connect()` cannot
     start over the run (`:320`), `scheduleRestart` cannot relaunch over it, and `closeRuntime` fails
     `stop_unconfirmed` (`:495`).
   - A later pause re-attempts: resnapshot while the launcher lives, otherwise re-confirm the stored
     snapshot identities. The flag clears only on a proven end state, so a transiently slow tree recovers.
   - Consequence, stated honestly: an elevated survivor keeps the runtime unaccounted, so quit fails
     `stop_unconfirmed`. That is the existing contract for an unconfirmed stop; it now names the tree.
     A force-quit path is out of scope and needs product sign-off.

Budget rules (R3.2):
- `deadline` is taken at stop entry (`lifecycle.mjs:453`) and is not extended; identity check, snapshot,
  `taskkill` and confirmation all spend from it. Waits keep today's `Math.max(1, remaining)` clamp
  (`:456-461`); there is no 250 ms floor (R3.1's clamp sentence was wrong).
- `stopTimeoutMs` default is 5000 (`:107`). One confirmation process with an internal loop replaces one
  `hasExisted`-style spawn per identity (each of which pays an `Add-Type` compile, `process-observation.mjs:44-49`).
  With two compiles (snapshot, confirmation) plus `taskkill`, small trees fit; large trees or a cold host
  will legitimately end `unknown` by the deadline. v3.5.1 does not raise the timeout.
- If `treeKill` runs past the budget its `execFile` timeout ends it and the verdict is `unknown`; the pause
  may return up to that timeout late. `bounded()` does not cancel the loser (`:86-96`), so nothing relies on
  cancellation for correctness.

Monitor / restart path (R3.2): `monitor()`'s health-failure kill (`:418`) ends only the launcher;
`scheduleRestart` (`:376`) waits for core-only `stopped(run)` before relaunching, so a live tool child could
outlive its parent run. Phase 1 routes that kill through the same snapshot → `treeKill` → confirm sequence,
and the restart wait uses the tree-aware `stopped`, so an unaccountable run ends `unknown` instead of being
replaced.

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
- `native/desktop-commander/windows-process-query.cs` — add `QueryTree(uint rootPid, int limit)`: toolhelp
  snapshot, parent-chain walk from the launcher, per-row `GetProcessTimes`/`QueryFullProcessImageName` (same
  rows and encoding as `Query`), throws `process_observation_failed` on any unreadable descendant row.
- `native/desktop-commander/process-observation.mjs` — export `observeIdentity(pid, expectedExecutable)`
  (existing `windowsQuery('ProcessId')`, parent-agnostic, `null` for gone or image mismatch, throws on
  observation failure), `observeDescendants(rootPid, limit)` (single PowerShell invocation running
  `QueryTree`), and `confirmGone(identities, timeoutMs)` (single PowerShell invocation, internal 50 ms poll,
  `{pid,startTime}` rows only, `{gone,survivors}` or throws).
- `native/desktop-commander/lifecycle.mjs` — `run.launcherIdentity`, `run.descendants`, `run.treeUnaccounted`;
  stop ordering per §3; `stopped()` tree-aware; `status()` exited-branch `'stopping'` guard; monitor/restart
  path through the same helper; `observeIdentity`, `observeDescendants`, `treeKill`, `confirmGone` in
  `dependencies()` (`:103-115`).
- Tests: every fixture that injects only `spawn`/`observeCore`/`hasExited` must also inject
  `observeIdentity`/`observeDescendants`/`treeKill`/`confirmGone`:
  - `lifecycle.test.mjs` fixture `:42-73` (fake pid `:47`; `child.kill` asserts `SIGTERM` at `:54`;
    `pauseAtSignal` at `:175,443,507,568,582,648,694`; four `stop: false` cases at `:368,501,511,559`);
  - `device-server.test.mjs:252-257`;
  - `device-owner.test.mjs:383-392`;
  - `tunnel-supervision.test.mjs:69` (shared `open()`), `:317-333`, and `:361-383`;
  - `windows-admin-owner.test.mjs:638-647`, `:693-712` (owner fixture with its own `hasExited`), `:825-836`.
  No test may reach the real `taskkill`. Two lines of defence: a fixture that does not inject
  `observeIdentity` gets the real one, which returns `null` for the fake pid `12345` (not a live pid), so no
  kill is attempted; and every fixture that reaches a Windows pause must inject the four seams anyway. The
  real pid is an accident of the fixture, not the safety argument.
  `tunnel-supervision.test.mjs:361-383` is the designated real-OS integration case: real observers, with
  `treeKill` injected as a recording wrapper that performs the real command, asserting exactly one call.
  "Existing suites unchanged" is withdrawn: the injections are additive and no assertion is expected to
  change, but the pause path on Windows no longer signals first, and the plan must be re-verified against
  every listed line at implementation time. New cases: snapshot failure ⇒ no kill, `unknown`; zero-descendant
  snapshot ⇒ `stopped`; rc ≠ 0 with all identities gone ⇒ `stopped`; survivor after rc 0 (detached fixture)
  ⇒ `unknown`, and a later `status()` poll keeps `unknown`; a second pause confirms late disappearance and
  clears the flag; launcher already exited ⇒ `unknown`; monitor-failure path does not relaunch an
  unaccounted run; `status()` during `'stopping'` never publishes before `stopOwnedRuntime` resolves.
- Windows-only integration fixture: the run 3 chain driven through the product code (not the receipt
  driver), asserting zero surviving identities.

Constraints:
- No new privileges; only captured pids, `taskkill.exe`, no shell interpolation.
- Admission semantics, receipts, resume-on-login unchanged.
- Non-Windows behavior unchanged.
- Surviving pids stay in receipts and logs, never in `status()` (`lifecycle.test.mjs:433` pins the status shape).

Acceptance cases:
1. Real-tunnel pause during a 120 s tool run: descendant snapshot taken before pause; receipt lists the
   identities; status `stopped`; probe finds no survivors by `pid + startTime`.
2. Fixture launcher alive at pause (responsive or not — Windows has no graceful path): exactly one
   `taskkill /T /F` after identity match ⇒ root, mid, tool gone ⇒ `stopped`.
3. Launcher identity capture failed ⇒ no kill issued; verdict `unknown` on Windows (never `stopped` on
   core-only evidence).
4. PID-reuse fixture (same pid, different start time) ⇒ identity mismatch ⇒ no kill ⇒ `unknown`.
5. Fixture keeps a detached child past `/T` (rc 0, survivor observed) ⇒ `unknown`, and every later
   `status()` poll stays `unknown`.
6. Launcher already exited before pause (descendants reparented) ⇒ no snapshot possible ⇒ `unknown`,
   recorded as a residual limit; the window is narrowed by capturing identity at spawn.
7. `taskkill` rc ≠ 0 but all snapshot identities observed gone ⇒ `stopped`.
8. `status()` during `'stopping'` never publishes; a poll after `unknown` keeps `unknown`.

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