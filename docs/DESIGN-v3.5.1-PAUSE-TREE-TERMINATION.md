# Design v3.5.1 — Pause must terminate the device process tree (draft R3.1)

Status: draft, pre-freeze. R3 answered the first cold criticism of R2 (5 blockers + 8 non-blocking findings) and
added Phase 0 local run 3, which changes the mechanism: Windows never gets a "graceful" kill window, so the tree
is killed while it is still intact. R3.1 folds in a second independent review of R2, including a lifecycle
blocker that exists today: `status()` can publish `stopped` during the pause, before any tree step has run.
Not approved for implementation until a fresh cold review completes.

Scope: Windows standard (non-elevated) tunnel path. The elevated path gets a `KILL_ON_JOB_CLOSE` job object
from the admin PowerShell owner launcher, not from `host.mjs`; out of scope except for shared helpers.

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
   `--administrator-owner` ([host.mjs:300-305](file:///D:/Desktop/Northwestern%20University%20MSCS/%5BDevelop%5D/agent-continue-repo/native/desktop-commander/host.mjs#L300)).
   Both facts push enforcement to process lifecycle.

Bounds that already narrow the exposure (R3.1): the host exits on stdin EOF and hard-exits 9 s after it
observes transport loss (`host.mjs:335,342,344`). So the realistic window is a host or tool child that outlives
either mechanism, not an indefinite orphan.

Third gap, confirmed in code (R3.1): `status()` treats `run.exited` as sufficient to publish `stopped`/`failed`
with no `phase !== 'stopping'` guard ([lifecycle.mjs:267-272](file:///D:/Desktop/Northwestern%20University%20MSCS/%5BDevelop%5D/agent-continue-repo/native/desktop-commander/lifecycle.mjs#L267)),
while `stopOwnedRuntime` sets `'stopping'` at `:452` and only republishes at `:464`. On Windows the launcher is
`TerminateProcess`-ed at `:455`, so a concurrent `status()` poll in that interval reports `stopped` while the
host and its tool children still run — the exact overclaim §1's acceptance target forbids.

Acceptance target (user-visible): after pause/revoke, no process descended from the paused runtime keeps
running, and `stopped` is reported only on observed evidence — never assumed.

## 2. Phase 0 — evidence

### 2.1 Local runs (this Windows host, 2026-11-28)

| Run | Setup | Result |
|---|---|---|
| 1 | Git Bash `kill -TERM` on fixture parent | Invalid: MSYS signal semantics, does not model `child.kill`. |
| 2 | Node parent spawns `powershell -NoLogo -NoProfile -Command Start-Sleep 60`, then `parent.kill('SIGTERM')` | Grandchild gone within 4 s (`process.kill(pid,0)` ESRCH + `tasklist`). **Confounded**: driver exit can tear down a shared console; not used as a prior. |
| 3 | Chain `node root → node mid → powershell Start-Sleep 120` (all `windowsHide`, `stdio:'ignore'`), start times snapshotted via CIM while the tree was intact, then `taskkill.exe /T /F /PID <root>` | rc 0. Root, mid and tool process all absent 1.28 s after the call; a transient grandchild named in taskkill's own output was also ended. |

Run 3 is the mechanism R3 ships, measured on this host: the OS walk from a live root reaches every
descendant; creation-time snapshots taken *before* the kill are the post-kill oracle. The fixture and its raw
output are committed at `docs/receipts/2026-11-28-pause-tree-run3.md` so the experiment is reproducible. It
does not model the Rust launcher (2.2 remains mandatory).

### 2.2 Narrowed Phase 0 — real tunnel (still mandatory)

1. Start the standard tunnel; issue `powershell -NoProfile -Command Start-Sleep 120` through Dot.
2. **Snapshot before pausing**: launcher, `host.mjs`, and the tool shell, each `{pid, parentPid, startTime}`,
   by one enumeration.
3. Pause from the extension.
4. Within 10 s, re-observe by `pid + startTime` (never by parent chain: a dead parent's PPID names a dead PID).
5. Gate: any survivour ⇒ Phases 1 proceeds. None ⇒ close with the receipt, ship no process code.

The gate now separates the classes (launcher / host / tool child), so it says *which* process outlives the
stop instead of a single coarse boolean.

## 3. Technical plan

### Phase 1 — identity-guarded tree kill in `stopOwnedRuntime` (Windows only)

R3 mechanism (replaces R2's SIGTERM→grace→`taskkill`):

0. **Make `stopping` exclusive (R3.1 blocker).** `status()` must not transition while `phase === 'stopping'`;
   the only publisher of the final phase during a stop is `stopOwnedRuntime` (`lifecycle.mjs:464`). Without
   this guard a poll can publish `stopped` in the interval between `:452` and the tree step, which is exactly
   the overclaim the acceptance target forbids.
1. **Capture at start.** In `connect()`, store `run.launcher = launch.command` and
   `run.launcherIdentity = await observeIdentity(run.child.pid, launch.command)` inside the existing bounded
   capture. Capture failure ⇒ `run.launcherIdentity = null`, and no tree kill may ever be issued for that run.
2. **On stop**, only when `launcherIdentity !== null`: re-observe the launcher by `pid + startTime +
   executable` immediately before the kill. Mismatch or absent ⇒ no kill; fall through to today's
   observation-only path. Residual TOCTOU: the interval between this check and `taskkill` is milliseconds and
   is accepted; this design does not claim that a PID cannot be reused inside it.
3. **Snapshot descendants while the tree is intact.** One enumeration (single PowerShell invocation, no
   `Add-Type`; `Get-CimInstance Win32_Process` for pid, parentPid, CreationDate, ExecutablePath; ≤4096 rows),
   parent-chain walk from the launcher, ≤64 matches, each `{pid, startTime}`. Runs *before* any kill because
   after the root dies the chain is unrecoverable. Enumeration failure degrades to an empty snapshot.
4. **Kill the tree from the live root**: `io.treeKill(pid)` = `%SystemRoot%\System32\taskkill.exe /PID <pid>
   /T /F`, absolute path, `shell: false`, integer pid. On Windows there is no graceful signal to try first —
   Node's `child.kill('SIGTERM')` is `TerminateProcess`, so a "SIGTERM then taskkill" sequence is dead code
   (R2 blocker 1). `treeKill` is bounded by the remaining pause deadline; exit codes 1 and 128 are returned,
   not thrown.
5. **Observe until the pause deadline** (existing `stopTimeoutMs` bounded loop): launcher, `run.core`, and
   every snapshotted descendant by `pid + startTime` (`hasExited` semantics). `stopped` requires
   `treeKill` rc 0 **and** every observed identity gone. Any survivour, rc ≠ 0, or an observation error ⇒
   `unknown`, with the surviving pids in the receipt. taskkill's rc is evidence of the OS walk; the
   observation is evidence of the end state; both are required because a partial `/T` (elevated or detached
   descendants) returns success for what it did kill.

All new `io` calls sit in `try/catch`: an observation or spawn failure is treated as "no kill" and the bounded
observation continues, so a throw cannot strand `phase` at `'stopping'` with `current` set and break later
calls (`stop_unconfirmed`, `lifecycle.mjs:317,495`).

`stopped` therefore no longer proves only the root: with the snapshot it proves the whole observed tree.

`stopTimeoutMs` may be as low as 5 (`lifecycle.mjs:117`); every wait derived from it is clamped to
`max(250, …)`, and observations always end at the pause deadline.

Scope: `stopOwnedRuntime` is also reached by `dispose()` and `beginQuiesce` (`lifecycle.mjs:438-446,
479-489`). All three end the runtime, so all three take this path; there is no shutdown variant.

Seam. `dependencies()` rejects unknown option keys (`lifecycle.mjs:102-122`): add `observeIdentity`,
`observeDescendants` and `treeKill` to `defaults` and to the validation list. `observeIdentity` reuses the
private `processIdentity` and `observeDirectChild`'s shape (`process-observation.mjs:89-98`); contract:
`{pid, startTime}` plus the normalised *expected* executable; `null` for gone OR executable mismatch; throws
only on observation failure; `invalid_process_identity` for a bad pid; Linux keeps `executable: null`
semantics from `processIdentity`. Wording fixed (R2 review): `processIdentity` identifies a pid when its
query succeeds; `OpenProcess` failure is an error (`unknown`), not a silent "not found"
(`windows-process-query.cs:44-45`).

Non-Windows: unchanged (`child.kill('SIGTERM')` + bounded observation). No process-group signaling is claimed
anywhere.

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
| WMI descendant scan at pause only | Must run while the tree is intact anyway; run 3 shows a CIM snapshot + `/T` covers it with one enumeration. |
| Relying on run 2's result | Confounded by a shared console; run 3 replaces it with the shipped mechanism. |

## 5. Detailed implementation

Files:
- `native/desktop-commander/process-observation.mjs` — export `observeIdentity(pid, expectedExecutable)` and
  `observeDescendants(rootPid, limit)` (single CIM enumeration, no `Add-Type`; returns validated
  `{pid, parentPid, startTime, executable}` rows; throws on ambiguity).
- `native/desktop-commander/lifecycle.mjs` — `run.launcher`, `run.launcherIdentity`, descendant snapshot,
  `treeKill` ordering above; `observeIdentity`/`treeKill` in `dependencies()`.
- Tests: every fixture that injects only `spawn`/`observeCore`/`hasExited` must also inject
  `observeIdentity`/`observeDescendants`/`treeKill` — `lifecycle.test.mjs` (`:42-73`; the four tests whose fake
  launcher deliberately survives kill at `:368, :501, :511, :559`, fake pid `12345` at `:50`),
  `device-server.test.mjs:252-257`, `tunnel-supervision.test.mjs:46-53`, `windows-admin-owner.test.mjs:698-704`.
  No test may reach the real `taskkill` or the real PowerShell. "Existing suites unchanged" is withdrawn: the
  update is additive injections, no assertion changes. A real `observeIdentity` in a fixture would also match
  a live process on Windows (fake pids aside) and could `taskkill` a test-runner child, so injection is
  mandatory, not optional. New cases: identity mismatch ⇒ no kill; snapshot taken before kill; `stopped` only
  on rc 0 + all identities gone; rc ≠ 0 ⇒ `unknown`; null `launcherIdentity` ⇒ `unknown` and no kill;
  `stopTimeoutMs` 5 ⇒ waits clamped; `status()` during `'stopping'` never returns `stopped` before the tree
  step resolves.
- Windows-only integration fixture: the run 3 chain, asserting zero surviving identities.

Constraints:
- No new privileges; only captured pids, `taskkill.exe`, no shell interpolation.
- Admission semantics, receipts, resume-on-login unchanged.
- Non-Windows behavior unchanged.

Acceptance cases:
1. Real-tunnel pause during a 120 s tool run: descendant snapshot taken before pause; receipt shows all
   snapshotted identities gone; status `stopped`; probe finds no survivors by `pid + startTime`.
2. Fixture launcher alive at pause (responsive or not — Windows has no graceful path): exactly one
   `taskkill /T /F` with identity match ⇒ root, mid, tool gone ⇒ `stopped`.
3. Launcher identity capture failed ⇒ no kill issued; unconfirmed exit ⇒ `unknown`.
4. PID-reuse fixture (same pid, different start time) ⇒ identity mismatch ⇒ no kill.
5. `taskkill` partially fails (fixture keeps a detached child) ⇒ rc 0 but survivor observed ⇒ `unknown`.
6. Launcher already exited before pause (descendants reparented) ⇒ snapshot cannot reconstruct the tree ⇒
   recorded as residual limit, not claimed as covered; the window is narrowed by killing while alive.

## 6. Resolved during R2/R3

- Upstream `dist/utils/process-tree.js` is Windows-capable (`taskkill /PID … /T /F` from `SystemRoot\System32`,
  `:188-204`) and documents the reparenting limit this design avoids (`:24-25`).
- R2 review: Node `kill('SIGTERM')` on Windows = `TerminateProcess` (no signal delivery, no graceful path);
  R2's grace-window ordering was therefore unreachable. R3 kills the tree while the root is alive.
- R2 review: descendant observations must be snapshotted before the kill and matched by start time; R3 does.
- R2 review: Phase 2's budget exceeds `host.mjs`'s 9000 ms exit; deferred with the number recorded.

Open question for Phase 0: does `tunnel-client-runtime.exe` spawn `host.mjs` as its direct child (so `/T`
from the launcher reaches it) or through an intermediate? The run 3 shape answers this only for Node parents.