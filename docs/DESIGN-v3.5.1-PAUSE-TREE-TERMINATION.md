# DESIGN v3.5.1 — Pause must end the Windows device tree (Revision 3.5, frozen for review)

Status: **frozen input for cold review**. Revision 3.5 replaces Revision 3.3 and
Revision 3.4 wholesale. It is the only revision an implementer may work from.
Implementation remains blocked until a fresh cold review of *this* revision
returns READY. Past verdicts are not carried forward.

This revision exists because two experiments (2026-11-28) overturned R3.3 and
R3.4 premises. The receipts are the evidence base; nothing below is a new
measurement.

---

## 0. Frozen inputs

Reviewed at commit `a0b7053` (R3.4) with these exact bytes:

| File | Bytes | SHA-1 (12) |
|---|---:|---|
| `native/desktop-commander/lifecycle.mjs` | 24,997 | `ab13b904cd95` |
| `native/desktop-commander/lifecycle.test.mjs` | 35,530 | `8ab8a89d16de` |
| `native/desktop-commander/process-observation.mjs` | 7,936 | `fb6a50ff6d54` |
| `native/desktop-commander/windows-process-query.cs` | 5,118 | `56dc3f452336` |
| `native/desktop-commander/tunnel-supervision.test.mjs` | 20,335 | `d0d3cc31b7cb` |
| `native/desktop-commander/windows-admin-owner.mjs` | 19,083 | `384e821e57b3` |
| `native/desktop-commander/windows-admin-owner.test.mjs` | 44,605 | `bc4088010e3a` |
| `native/desktop-commander/hosted-acceptance-window.mjs` | 4,241 | `c3417e147a65` |

Evidence receipts (part of the review packet):

- `docs/receipts/2026-11-28-treekill-prototype.md` — live-root kill chain.
- `docs/receipts/2026-11-28-deadroot-and-exit-probe.md` — dead-root walk and
  the `OpenProcess`-is-not-liveness probe.

Review reports this revision reconciles: `docs/reviews/2026-11-28-v3.5.1-r3.4-comprehension.md`,
`docs/reviews/2026-11-28-v3.5.1-r3.4-criticism.md`. Dispositions are in §8.

Scope of `process.platform !== 'win32'`: unchanged behaviour. This design adds
no POSIX tree logic; on darwin/linux the launcher's own process-group handling
is out of scope and must not be claimed.

---

## 1. Problem

`pause()` must end the whole device tree: launcher
(`tunnel-client-runtime.exe`) → `host.mjs` (node core) → CLI / MCP server
children. On Windows `child.kill('SIGTERM')` is `TerminateProcess` on one pid
(`lifecycle.mjs:455`). Descendants survive, keep the tunnel session, the
runtime key and the network sockets, while `pause()` reports success once the
**launcher** is confirmed gone (`stopped()` at `lifecycle.mjs:253-262`).
Resume then spawns a second tree; two device trees hold one tunnel identity.

Two hard constraints shape every choice below:

1. **The kill is synchronous.** `pause()` → `stopRuntime()` → `stopOwnedRuntime()`
   reaches `run.child?.kill('SIGTERM')` (`lifecycle.mjs:455`) before the first
   `await`. `lifecycle.test.mjs:567-568` pins that an un-awaited `pause()` has
   already signalled with the recorded intent value `false`. The kill must stay
   first and must not be preceded by any await, spawn, or state mutation that
   changes what the fixture observes at signal time.
2. **Therefore the root is dead before any walk starts.** Dead-root attribution
   is the primary case, not an edge case.

The existing confirmation is also unsound for the tree: `stopped()` proves only
that the captured core identity is gone (`lifecycle.mjs:253-262`,
`hasExited` at `process-observation.mjs:136`). It says nothing about the
core's children.

---

## 2. Evidence

### 2.1 Live-root prototype (3-level node chain)

`walked: 3`, `order: [185084, 187376, 146340]`, killed deepest-first, all three
gone at a CIM re-check 7 s later, `elapsedMs: 1073`. The in-process
`OpenProcess → GetProcessTimes → TerminateProcess` path works from one
PowerShell spawn with `Add-Type`-embedded C#, and fits the 1.0–1.5 s budget.

### 2.2 Dead-root walk (root killed 300 ms earlier)

`{"root":169944,"rootResult":"killed","walked":2,"order":[145576,140504],`
`"killed":[140504,145576],"failed":[],"survivors":[],"newChildren":[]}`
— children of an exited parent are still attributable by `ParentProcessId`
(Windows does not reparent), and the deepest-first kill still works.

### 2.3 Cost of enumeration

The same experiment used `Get-CimInstance Win32_Process` per call and took
**5,424 ms** for two levels — ≈0.6 s per call. Product code must use one
`CreateToolhelp32Snapshot` pass, which is what `windows-process-query.cs`
already implements (`Take`, `windows-process-query.cs:58-79`).

### 2.4 `OpenProcess` is not liveness

`handle=0 err=87 pid=161396` after the process object was released; and in the
live prototype all three *terminated* processes were still openable and still
returned their original creation FILETIME 150 ms after being killed. A
terminated process object persists while handles reference it. Consequences:

- Confirmation is **enumeration-based** (no row ⇒ not running).
- `OpenProcess` success, or equal ticks, must never be used as "alive".
- `WaitForSingleObject` on a **retained kill handle** is valid positive
  termination evidence and is used per-process (§3.3 step 4). It is an
  addition to, never a replacement for, the enumeration verdict.

### 2.5 Where children actually come from

`host.mjs` never calls `execFileSync`/`taskkill`; `windows-child.mjs` adds a
promisifier only for `exec`/`execFile`. The spawn of `mcp.command` documented in
R3.2a is in the Go tunnel client (`stdio_command.go@393bbd74`), which is not in
this repository and restarts its MCP child on its own schedule. That is exactly
why a pause that leaves `host.mjs` alive cannot be repaired later: the surviving
client keeps (re)spawning children.

---

## 3. Plan

One synchronous `TerminateProcess` on our own child (unchanged), then **one**
PowerShell spawn that (a) takes a toolhelp32 snapshot, (b) builds the closure
below the anchor, (c) kills deepest-first with an identity compare, (d) waits on
retained handles, (e) sleeps 150 ms, (f) takes a second snapshot in the same
process and returns a verdict, repeating (b)-(f) for at most 3 rounds. The
verdict gates resume and lease release.

### 3.1 Anchor ladder (inside the helper)

Inputs: `rootPid = run.child.pid`, `core = run.core` (`{pid, startTime}` from
`capture()` at `lifecycle.mjs:240`, already validated at :242-246), `budgetMs`.

Let `rows` = one toolhelp32 snapshot.

- **(a) Core anchor.** If a row matches `core.pid` with `core.startTime`
  exactly: require its `ParentPid == rootPid` (this transitively authenticates
  the launcher pid without ever reading the launcher's own times). Anchor set =
  that row's identity. The launcher itself may also be terminated under the
  same proof, but only after every descendant is gone.
- **(b) Dead-core rule.** If no row has `core.pid`: the core is gone. Rows with
  `ParentPid == core.pid` are attributable **iff** no row has `pid == core.pid`
  (absence now means the pid is not held by a live stranger). Same rule one
  level up for `rootPid`.
- **(c) Unauthenticated.** If a row exists for `core.pid` with a *different*
  startTime, or a row exists for `rootPid` while no core identity proves it,
  the pid was reused or the signal failed. Verdict `unauthorized`: **kill
  nothing**, report the row set.
- **(d) No anchor at all** (no `run.child.pid`, spawn threw): verdict `gone`
  with `reason:'no_child'`; nothing was launched.

### 3.2 Closure

From the anchor rows, BFS by `ParentPid` over `rows`, keeping a row only when
its parent is already in the closure **and** `row.startTime >= parent.startTime`
(clock granularity 15.6 ms; the prototype used exactly this comparison). A row
whose parent identity cannot be established is not added. Caps: 256 rows
(`Take` already throws above this), depth 64.

### 3.3 Kill round (deepest-first)

1. Order by depth descending, tie-break by pid ascending; anchor last.
2. `OpenProcess(PROCESS_TERMINATE|PROCESS_QUERY_LIMITED_INFORMATION|SYNCHRONIZE)`.
3. `GetProcessTimes` → creation ticks; compare with the row's `startTime`.
   Mismatch ⇒ `failed[{pid, code:'identity_mismatch'}]`, **skip, never kill**.
4. `TerminateProcess(h, 1)`; `WaitForSingleObject(h, 500)`; keep the result;
   `CloseHandle` after the wait.
5. Access denied is `failed[{pid, code:5}]` (reported, never retried by name).

No other process is ever signalled. There is no `taskkill`, no `/IM`, no
name or path matching, no `wmic`, no `Get-CimInstance` in the product path.

### 3.4 Confirm (per round)

`Thread.Sleep(150)`, take a fresh snapshot, and for each pid in the kill set:

- no row ⇒ gone;
- row present, handle wait succeeded ⇒ gone (enumeration lag only);
- row present, `WaitForSingleObject(h, 0) == WAIT_TIMEOUT`, and
  `OpenProcess` + `GetProcessTimes` succeed with the original ticks ⇒ **survivor**.

Any attributable row (survivor or newly spawned under a closure member) makes
the round non-empty; a further round walks again from the same anchor. After
3 rounds with an attributable row left: verdict `dirty`, survivors reported.
Otherwise `gone`.

### 3.5 Verdict mapping in `lifecycle.mjs`

| helper verdict | `run.tree.verdict` | resume (`connect`) | `closeRuntime` |
|---|---|---|---|
| `gone` | `gone` | allowed | allowed |
| `dirty` | `dirty` | `stop_unconfirmed` | `stop_unconfirmed` |
| `unauthorized` | `unconfirmed` | `stop_unconfirmed` | `stop_unconfirmed` |
| walker threw / signal threw / exit unconfirmed | `unconfirmed` | `stop_unconfirmed` | `stop_unconfirmed` |
| non-win32, or `run === null` | `null` | unchanged | unchanged |

Both non-`gone` values reuse the existing `stop_unconfirmed` code; no new
public error string and no new field in `snapshot()` (`lifecycle.mjs:208-213`).
The verdict is internal state plus an evidence file (§5.4); existing
`deepEqual` assertions on `status()` therefore stay valid.

### 3.6 Budget

- Overlap: the walk is *started* immediately after the signal (no await) and
  awaited at the end of `stopOwnedRuntime`, so it does not queue behind
  `run.exit`/`run.capture`.
- Helper budget: `min(3000, max(500, io.stopTimeoutMs))` ms; `execFile`
  timeout = budget + 1000 ms; `maxBuffer` 65,536 B (same conventions as
  `process-observation.mjs:44-49`).
- No global timer is used on this path, so `bounded()`'s `setTimeout` accounting
  is untouched (`lifecycle.test.mjs:558-572` pins one timer after `dispose()`).

### 3.7 Encoded-size guard

`-EncodedCommand` is base64 of UTF-16LE, ≈2.67 chars per source byte, limit
32,767. The guard is computed on the **encoded** string, not the source:
test asserts `encoded.length <= 32_000` and C# source `<= 11,264` bytes
(current 5,118). R3.4's "16384 bytes, current ≈13.6 KB" figures were wrong.

### 3.8 Out of scope

Cross-process residue (controller crashes between signal and walk, a new
controller starts with `current === null`). The lease file remains the guard;
a persisted verdict belongs to R3.6, not here.

---

## 4. Alternatives rejected

1. **Keep `taskkill /T /F`.** Not identity-checked, external CLI, and its
   classic error mode (exit 128 "process not found") cannot distinguish "gone"
   from "wrong pid". Rejected on evidence in §2.1.
2. **CIM BFS.** 0.6 s per call, 5.4 s measured. Rejected in §2.3.
3. **`OpenProcess` re-probe as confirmation.** Measured false (§2.4).
4. **Job object per run.** Would give kernel-level tree kill, but requires
   assigning the child to a job at spawn; the launcher may exit and the job
   needs `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` plus handle retention for the
   controller's lifetime. Not testable against the shipped installer in this
   revision; kept as an R3.6 idea.
5. **Walk before the signal.** Would make the root live (simpler attribution)
   but violates constraint 1; also racy and loses processes spawned during the
   walk.
6. **`Get-CimInstance Win32_Process` for the confirm.** Same cost problem.

---

## 5. Detailed implementation

### 5.1 `windows-process-query.cs` — add `Tree`

Add to the existing file (same namespace, reusing `Take`/`Creation`):

```csharp
static class Tree {
  // input: {"rootPid":N,"corePid":N|null,"coreStart":"ticks"|null,"budgetMs":N}
  // output: {"verdict":"gone|dirty|unauthorized","anchor":"core|root|none",
  //          "walked":N,"killed":[pid], "failed":[{"pid":N,"code":"..."}],
  //          "survivors":[{"pid":N,"startTime":"..."}],"rounds":N,"elapsedMs":N}
  public static string Settle(string json);
}
```

Rules exactly as §3.1-§3.4. Deterministic ordering of every array (depth desc,
then pid asc) so tests can assert on it. No writes to stdout other than the
final JSON; no writes to stderr (the JS side rejects any stderr).

### 5.2 `process-observation.mjs` — add `settleTree`

```js
export async function settleTree({ rootPid, core, budgetMs })
// -> { verdict, anchor, walked, killed, failed, survivors, rounds, elapsedMs }
```

Spawns `System32\WindowsPowerShell\v1.0\powershell.exe` with
`-NoProfile -NonInteractive -EncodedCommand <base64>` built from
`windows-process-query.cs` + `Tree.Settle('<json>')`, `windowsHide:true`,
`shell:false`, `timeout`, `maxBuffer` per §3.6. Parses stdout JSON and
validates the shape (fixed key set, `verdict` in the enum, integers positive);
any deviation throws `process_observation_failed` (existing code string).
`rootPid` must be an integer in `1..2147483647`; `core` may be `null`.

### 5.3 `lifecycle.mjs`

1. `dependencies()` (`:102-122`): add `settleTree` with default
   `settleTree` from §5.2. Unknown keys still throw
   `invalid_controller_options` (`:110`); no new *behavioural* option, nothing
   is required from callers.
2. `run` object (`:340-341`): add `tree: null` and
   `treeFile: path.join(root, 'tree.' + crypto.randomUUID() + '.json')`.
3. `stopOwnedRuntime()` (`:448-467`): keep `:449-455` byte-for-byte (abort,
   `phase='stopping'`, deadline, sync `kill`). Immediately after the signal
   start, without awaiting:
   `const walk = run ? beginTree(run) : null;`
   where `beginTree` returns `{verdict:'gone',reason:'no_child'}` when
   `!run.child?.pid`, `{verdict:'unconfirmed',reason:'signal_failed'}` when the
   kill threw, `null` on non-win32, otherwise the `bounded(io.settleTree(...))`
   promise. Set `run.tree` at the end of `stopOwnedRuntime` from `await walk`
   (guarded so a rejection becomes `unconfirmed`), write the evidence file,
   then return `snapshot()`.
4. `stopped()` unchanged.
5. `connect()` (`:311-321`): after `:320` add
   `if (!treeGone(current)) fail('stop_unconfirmed');` where `treeGone(run)`
   is `true` when `run` is null, `run.tree` is null, platform is not win32, or
   `run.tree.verdict === 'gone'`.
6. `closeRuntime()` (`:491-501`): after `:495`, if `current` exists and its
   `tree` is missing or not `gone`, run one fresh `beginTree` (no timers) and
   require `gone`; otherwise `fail('stop_unconfirmed')` before the lease unlink.
7. `monitor()` health kill (`:418`): after the kill, the same reconcile runs on
   the `exit` handler path: `scheduleRestart()` (`:376-399`) calls
   `settleTree` once the `stopped` loop at `:388-394` succeeds, and requires
   `gone` before `connect`; otherwise `phase = 'unknown'` and no restart. This
   closes the "restart spawns a second tree while the first still lives" path.
8. `dispose()` / `beginQuiesce()` need no change: they already funnel through
   `stopRuntime`.

No signature, return shape or error string of `reconnect`, `pause`,
`pauseUntilLogin`, `resumeAfterInteractiveLogin`, `status`, `dispose`,
`beginQuiesce`, `startSavedIntent` changes.

### 5.4 Evidence file

`run.treeFile` receives, best-effort (write errors never fail the pause):

```json
{"at":"<iso8601>","platform":"win32","rootPid":185084,
 "core":{"pid":187376,"startTime":"133000000000000000"},
 "budgetMs":3000,"tree":{"verdict":"gone","anchor":"core","walked":4,
 "killed":[146340,187376,185084],"failed":[],"survivors":[],"rounds":1,
 "elapsedMs":1073}}
```

This is the same evidence-on-disk pattern as `health.<uuid>.url`; no secrets,
no command lines.

---

## 6. Tests and acceptance

Unit / integration (all must fail before implementation, then pass):

1. **Pins preserved.** `lifecycle.test.mjs` runs unchanged except the fixture
   gains `settleTree: async () => ({verdict:'gone', ...})` at `:42-73`. Assert
   `pauseAtSignal === [false]` (`:567-568`), `observations === 1`, and
   `timers.length === 1` after `dispose()` (`:558-572`) still hold.
2. **Ordering pin.** The fixture's `child.kill` records that no `settleTree`
   call and no `observeCore` call happened before it.
3. **Gating.** Fake `settleTree` → `{verdict:'dirty'}`: `pause()` resolves,
   `connect()` rejects `stop_unconfirmed`, `closeRuntime()` rejects
   `stop_unconfirmed` and the lease file still exists.
4. **Unauthorized kills nothing.** Fake returns `{verdict:'unauthorized'}`;
   same gates as 3.
5. **Signal failure.** `kill` throws (the `windows-admin-owner.test.mjs:685-714`
   shape, fake pid 1234): `settleTree` is never called, tree is `unconfirmed`,
   `closeRuntime` fails.
6. **Error paths do not add timers.** With the fake in place, a failed pause
   followed by `dispose()` still leaves exactly one timer.
7. **Real chain (win32-only native test).** Spawn node → node → node, obtain
   the core identity with the real `observeCore`, call `settleTree` directly:
   `verdict === 'gone'`, `killed` contains all three pids, `survivors` empty;
   repeat 3×.
8. **Dead-root.** Kill the root first, then `settleTree` with the recorded core
   identity: same verdict; `anchor === 'core'`.
9. **Decoy survives.** With a live decoy node process, call `settleTree` with a
   `rootPid` of a dead unrelated pid and `core:null`: verdict `gone` or
   `unauthorized`, decoy still alive, `killed` empty.
10. **Cross-source identity.** `settleTree`'s row `startTime` for the core pid
    equals `run.core.startTime` for the same live process (the receipt's open
    item).
11. **Size guard** (§3.7).
12. **Existing suites** unchanged in expectation: `tunnel-supervision.test.mjs`
    (real spawn at `:361-382`), `windows-admin-owner.test.mjs`,
    `hosted-acceptance-window.mjs`, `tests/browser-existing-control-native-tests.mjs`
    (its controller fixture gains a `settleTree` stub, `stopTimeoutMs:30` path).

Observed acceptance on this host (after READY, with the real tunnel):

1. Start the tunnel through the extension; confirm `tunnel-client-runtime.exe`,
   `host.mjs` and its children exist.
2. Pause. Within the helper budget: no launcher, no `host.mjs`, no descendant
   under either `ParentProcessId`; `tree.verdict === 'gone'`;
   `elapsedMs <= 3000`.
3. Repeat 3× with resume in between; the new tree is single (no stale child)
   and becomes ready.
4. `dispose()` releases the lease; `stop_unconfirmed` never appears.
5. Record the numbers in a receipt; a design claim without a receipt is not
   verified.

---

## 7. Residual risks

- **Pid reuse inside the walk window.** The protected case is a live row for
  the anchor pid (`unauthorized`). Not protected: the pid was reused *and* the
  reuser already exited between signal and snapshot, leaving children. Window
  < ~1 s, requires two process lifetimes; the `startTime >= parent` check and
  the "no row for anchor pid" rule bound but do not eliminate it. Stated, not
  hidden.
- **Access denied.** Children running as another user (elevated MCP server)
  cannot be terminated; `failed[code:5]` → `dirty` → pause is reported as
  unconfirmed and resume is refused. This is fail-closed, and the installer's
  elevation story decides whether it can happen; not solved here.
- **Enumeration lag.** Mitigated by retained-handle waits (§3.4) and a second
  round; if the object lingers past 3 rounds and still reports
  `WAIT_TIMEOUT`, the verdict is `dirty` (conservative).
- **Single machine, single run** for all measurements; the real tunnel is the
  Phase 0 §2.2 gate and is still unrun.

---

## 8. Revision ledger

| Rev | Claim | Disposition | Evidence |
|---|---|---|---|
| R3 | CIM BFS, per-call `Win32_Process` | **withdrawn** | 0.6 s/call, 5.4 s measured (§2.3) |
| R3.2a | Go client spawns `mcp.command`; in-repo restart is unanchored | **retained** as context | `stdio_command.go@393bbd74`; no client source in repo |
| R3.3 | `children of an exited parent are never enumerated` | **withdrawn (false)** | dead-root walk found 2/2 by PPID (§2.2); Windows does not reparent |
| R3.3 | clamp budget `250..5000`, deepest-first, anchor last | **retained** in §3.3/§3.6 with measured bounds | §2.1 |
| R3.4 | drops dead-root attribution as unsafe | **reversed**: it is the primary case | constraint 1; §2.2 |
| R3.4 | rationale rests on `host.mjs` using `execFileSync` | **withdrawn (false)** | `host.mjs` has no `execFileSync`/`taskkill` (§2.5) |
| R3.4 | "construction throws when a seam is absent" | **withdrawn (false)**: unknown keys throw `invalid_controller_options`; absent seams default | `lifecycle.mjs:102-122` |
| R3.4 | fixtures "spawn real children", so the throwing-kill test proves tree handling | **withdrawn**: that fixture uses fake pid 1234 | `windows-admin-owner.test.mjs:685-714` |
| R3.4 | `OpenProcess` re-probe / `Confirm` via open-handle | **withdrawn (false evidence)**; retained `WaitForSingleObject` only | §2.4 |
| R3.4 | source ceiling "16384 B, current ≈13.6 KB" | **corrected**: encoded-length guard, ceiling ≈12 KB, C# 5,118 B | §3.7 |
| R3.4 | new public options / `treeStop` seams in construction | **corrected**: one whitelisted dep with a default; no public shape change | §5.3, §3.5 |
| R3.5 | synchronous signal + one toolhelp32 spawn (enumerate/kill/wait/confirm, ≤3 rounds), core-anchored ladder, verdict gates resume and lease release | **this revision** | §3, §5 |

---

## 9. Gate

- Implement only after a fresh, isolated comprehension + criticism review of
  this document returns READY. Reports must state the bytes read, access gaps,
  and limits.
- Any implementation discovery that contradicts §1-§3 pauses the work and
  returns to a revised frozen design; code is not adjusted to fit a stale doc.
- Agent review is not human signoff. The real-tunnel acceptance (§6) requires
  explicit user confirmation to start the tunnel.