# Design v3.5.1 — Pause must terminate the device process tree (draft R2)

Status: draft, pre-freeze. R2 fixes findings from cold comprehension review round 1 (wrong identity source for
the kill guard, trigger ordering, missing `io` seam, overstated existing behavior) and records the Phase 0
local experiments. Remaining unknown is narrowly scoped to the `tunnel-client-runtime.exe` → `host.mjs` edge.
Not approved for implementation until cold review completes.

Scope: Windows standard (non-elevated) tunnel path. The elevated path gets a `KILL_ON_JOB_CLOSE` job object
from the admin PowerShell owner launcher, not from `host.mjs`; that path is out of scope except for shared helpers.

## 1. Problem

Today, pause/revoke sends `SIGTERM` to the tunnel-client child and then *observes* the host child's exit until
the deadline, reporting `unknown` when unconfirmed ([lifecycle.mjs:448-467](file:///D:/Desktop/Northwestern%20University%20MSCS/%5BDevelop%5D/agent-continue-repo/native/desktop-commander/lifecycle.mjs#L448)).
That behavior is honest about the two captured identities (`run.child` = tunnel client, `run.core` = the
`host.mjs` node child, `lifecycle.mjs:340`), but it can only end processes it captured. Nothing terminates
descendants of the host:

```
tunnel-client-runtime.exe            <- run.child (SIGTERM target)
  └─ node.exe app/host.mjs ...       <- run.core (observed for exit)
       └─ powershell.exe / ssh.exe   <- tool children (unowned)
```

Two gaps:
1. If the host (or anything below it) survives the launcher's exit, admitted effects keep running after
   "paused" is persisted (intent is written before the stop, `lifecycle.mjs:425`).
2. Standard mode has no tool-boundary admission gate either: `canAdmit` is only non-null with
   `--administrator-owner` ([host.mjs:300-305](file:///D:/Desktop/Northwestern%20University%20MSCS/%5BDevelop%5D/agent-continue-repo/native/desktop-commander/host.mjs#L300)).
   Both facts push enforcement to process lifecycle.

Acceptance target (user-visible): after pause/revoke, no process descended from the paused runtime keeps
running, and `stopped` is reported only on observed evidence — never assumed.

## 2. Phase 0 — evidence (mandatory, narrowed by R2 local runs)

Local runs performed 2026-11-28 on this Windows host, using the exact API pause uses
(`child.kill('SIGTERM')` on a Node-spawned parent), with `process.kill(pid, 0)` plus `tasklist` as the probe:

| Run | Setup | Result |
|---|---|---|
| 1 | Git Bash `kill -TERM` on fixture parent | Invalid: MSYS signal semantics, does not model `child.kill`. |
| 2 | `driver2.cjs`: Node parent spawns `powershell -NoLogo -NoProfile -Command Start-Sleep 60` (`windowsHide`), then `parent.kill('SIGTERM')` | Grandchild PID 182152 alive before, gone 4 s after per `process.kill(pid,0)` = ESRCH and `tasklist` = no tasks. |

Conclusion: on this machine a Node-spawned grandchild does **not** survive its parent's `SIGTERM`. Mechanism is
unverified — plausibly console teardown or job semantics, not libuv (libuv terminates only the direct child).
Observation is the evidence; the mechanism is not assumed.

Narrowed Phase 0, still mandatory, on the real tunnel:
1. Start the standard tunnel; issue `powershell -NoProfile -Command Start-Sleep 120` through Dot.
2. Pause from the extension.
3. Within 10 s, probe whether (a) `host.mjs` still exists and (b) the `powershell`/`ssh` descendants still exist;
   record PID, parent chain, image, start time in a receipt.
4. Gate: survivors ⇒ Phases 1–3 proceed. No survivors ⇒ close the design as "already satisfied", record the
   receipt, ship no process code. The tunnel-client is a Rust process; whether it spawns `host.mjs` with a
   detached/no-console configuration the local Node experiment does not cover is exactly what this step decides.

## 3. Technical plan (contingent on Phase 0 survivors)

### Phase 1 — identity-guarded tree termination in `stopOwnedRuntime` (Windows only)

New observation helper. `process-observation.mjs` can identify any PID but currently exposes only
"children of parent" ([observeCore:100-134](file:///D:/Desktop/Northwestern%20University%20MSCS/%5BDevelop%5D/agent-continue-repo/native/desktop-commander/process-observation.mjs#L100))
and "is this captured identity still alive" (`hasExited:136-145`); the private helpers `processIdentity` /
`windowsQuery` already return `{pid,parentPid,startTime,executable}` for one PID. Export:

```js
// Same validation as hasExited; null when the pid is gone; throws on ambiguity.
export async function observeIdentity(pid, expectedExecutable) -> {pid,startTime,executable} | null
```

Capture the launcher identity at start, not at stop. In `connect()` the tunnel-client launch is in scope
(`launch.command`, `lifecycle.mjs:346-348`) but is not stored on `run`. Add `run.launcher = launch.command`, and
extend `capture()` (or a sibling resolved into the same `run.capture` promise) to obtain
`run.launcherIdentity = await observeIdentity(run.child.pid, launch.command)` (bounded by the same deadline).
If capture fails, `run.launcherIdentity = null` and no tree kill may ever be issued for that run — fail closed,
exactly as today, with `unknown` when exit is unconfirmed.

Ordering fix (review round 1). R1 proposed `/T /F` only after `stopTimeoutMs` elapsed — at that point the
launcher has usually exited and `/T` has no tree to walk. New order, all inside `stopOwnedRuntime`:

1. `SIGTERM` to `run.child`; wait a short grace `min(1500 ms, stopTimeoutMs / 3)` for the launcher to exit.
2. If the launcher is still alive: re-observe with `io.observeIdentity(pid, run.launcher)`. Only on an exact
   `startTime` + executable match, invoke `io.treeKill(pid)` = `SystemRoot\System32\taskkill.exe /T /F /PID <pid>`
   (`shell: false`, absolute locked path, integer pid only).
3. Continue the existing bounded observation of `run.core` / launcher exit until the deadline; `stopped` keeps
   its current meaning (observed exit of the captured identities), `unknown` otherwise.
4. `run.launcherIdentity === null` ⇒ step 2 is skipped; no unverified kill is ever issued.

Seam. `dependencies()` rejects unknown option keys ([lifecycle.mjs:102-122](file:///D:/Desktop/Northwestern%20University%20MSCS/%5BDevelop%5D/agent-continue-repo/native/desktop-commander/lifecycle.mjs#L102)),
so add `treeKill` (and `observeIdentity`) to `defaults` and to the function-key validation list; tests inject fakes.

### Phase 2 — host-side child cleanup (specified only if Phase 0 shows tool children outliving the host)

- Upstream already ends a tool session's tree on `force_terminate` and on `node:local` timeout via
  `terminateProcessTree(child)` (`process-tree.js:197-223`); Phase 2's gap is only the sessions that no one
  terminates because the host is exiting. Prefer reusing that function for live sessions over a parallel
  implementation; the enumeration below is what still has to be built.
- Registry in `windows-child.mjs`: `{pid, imageName}` per spawned child, ≤ 32 entries, entries removed on child
  exit. Node exposes no creation time at spawn, so the registry cannot hold `startTime` without issuing a
  `windowsQuery` per spawn — rejected as too costly per tool call.
- Graceful path (host sees transport close / `closeHostResources`): one bounded `windowsQuery('ParentProcessId',
  process.pid)`, intersect with the registry by pid + executable, then `taskkill /T /F` each match.
- `process.on('exit')` path: synchronous only; guard is `tasklist /FI "PID eq N" /FO CSV` image-name match.
  This is weaker than `startTime`; the residual PID-reuse exposure in the host's last milliseconds must be stated
  in the design and accepted explicitly, not hand-waved.
- `host.mjs` imports `windows-child` dynamically inside `main()` ([host.mjs:297](file:///D:/Desktop/Northwestern%20University%20MSCS/%5BDevelop%5D/agent-continue-repo/native/desktop-commander/host.mjs#L297));
  `closeHostResources` must take the cleanup function as a parameter, and its ordering relative to
  `server.close()` (which may await a running tool) is a decision for the R3 revision backed by Phase 0 data.

### Phase 3 — optional hardening (only if Phase 1 proves insufficient)

Launch the standard tunnel inside `WindowsOwnerJob` (`KILL_ON_JOB_CLOSE`) via `windows-owner-job.cs`. Cost: the
C# helper and its compile step enter the standard bundle (today only the admin bundle stages it,
`Stage-WindowsAdministratorBundle.ps1:521`, `Prepare-ReleaseNative.ps1:18-26`).

## 4. Alternatives

| Option | Rejected because |
|---|---|
| Job object only (Phase 3 alone) | Standard bundle gains a C#/Add-Type compile step; larger supply-chain delta than the observed gap justifies until Phase 0 says otherwise. |
| `taskkill /T` after the fact | Once the parent exits, children are orphaned and `/T` finds nothing. Hence the grace-window ordering above. |
| Host-side cleanup only | Leaves `host.mjs` itself alive; lifecycle is the authority boundary. |
| Tool-boundary `canAdmit` gate in standard mode | Narrows the window instead of ending effects; separate design. |
| WMI descendant scan | Racy and broad; can hit unrelated processes. |
| Relying on the observed local result | The local experiment covers a Node parent only; the Rust tunnel client is exactly the uncovered case. Hence Phase 0. |

## 5. Detailed implementation

Files:
- `native/desktop-commander/process-observation.mjs` — export `observeIdentity` (reuse private
  `processIdentity`; same validation as `hasExited`).
- `native/desktop-commander/lifecycle.mjs` — `run.launcher`, `run.launcherIdentity`, grace-window tree kill,
  `treeKill`/`observeIdentity` in `dependencies()`.
- `native/desktop-commander/windows-child.mjs` + `host.mjs` — only if Phase 0 justifies Phase 2.
- Tests: `lifecycle.test.mjs` with injected fake `spawn`/`observeIdentity`/`treeKill`/`hasExited` asserting:
  kill only on identity match; kill inside the grace window (before the launcher exits); `unknown` and no kill
  when `launcherIdentity` is null; existing suites unchanged. A Windows-only integration fixture runs the
  Phase 0 scenario and asserts zero surviving descendants.

Constraints:
- No new privileges; only captured pids, `taskkill.exe`, no shell interpolation.
- Admission semantics, receipts, resume-on-login unchanged.
- Non-Windows behavior unchanged; no process-group signaling is claimed anywhere (R1 said so and was wrong).

Acceptance cases:
1. Graceful pause during a 120 s tool run, host sees EOF → `stopped` only after observed exits; probe receipt
   shows zero descendants.
2. Launcher ignores `SIGTERM` (fixture) → exactly one `taskkill /T /F` with identity match → observed exit →
   `stopped`.
3. Launcher identity capture failed → no kill issued; unconfirmed exit ⇒ `unknown`.
4. PID reuse fixture (same pid, different start time) → observation mismatch ⇒ no kill.
5. Host force-killed without EOF → covered only if Phase 2 ships; otherwise recorded as residual risk with
   Phase 0 evidence, not silently claimed.

Resolved during R2:
- Upstream `@wonderwhy-er/desktop-commander` `dist/utils/process-tree.js` is not macOS/Linux-only: on Windows
  `terminateProcessTree(child)` runs `taskkill /PID <pid> /T /F` from `SystemRoot\System32`
  (`process-tree.js:188-204`), and its header states the same reparenting limit this design avoids by killing
  inside the grace window. It is per tool session inside the host, not a host-shutdown sweep — so Phase 2 can
  reuse it for live sessions rather than reimplementing the kill, and Phase 1 can adopt its absolute-path
  `taskkill` convention.

Open questions for review:
- Does `tunnel-client-runtime.exe` terminate or orphan its stdio child on exit? (Phase 0, real tunnel.)
- Distinct `pause-unconfirmed` status vs reusing `unknown`?