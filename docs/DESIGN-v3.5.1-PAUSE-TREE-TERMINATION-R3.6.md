# DESIGN v3.5.1 — Pause = whole-tree termination — Revision 3.6

Status: **draft for cold readiness review. Not READY. No implementation authorized.**
Supersedes `docs/DESIGN-v3.5.1-PAUSE-TREE-TERMINATION.md` (R3.5, commit `ec9b9fb`),
which remains frozen and unedited for the record. R3.6 exists because R3.5 had
one self-found blocking defect (B1) and nine findings confirmed in cold review
(C1–C9 below, from two independent review rounds). Every decision on every
finding is recorded in §8.

Scope: `pause()`, `pauseUntilLogin()`, `dispose()`/`beginQuiesce()`, crash
restart, and `reconnect()` on win32 only. Non-win32 behavior is unchanged.

## 0. Frozen inputs

Bytes and **raw SHA-1** of the file content (12 hex chars shown). The earlier
revision labeled git blob ids as SHA-1; the column below is `sha1sum` output.

| File | Bytes | raw SHA-1 (12) |
|---|---:|---|
| `native/desktop-commander/lifecycle.mjs` | 24997 | `a6cfbb2e2c7d` |
| `native/desktop-commander/lifecycle.test.mjs` | 35530 | `c986c4305482` |
| `native/desktop-commander/process-observation.mjs` | 7936 | `b6d1b9daf9b5` |
| `native/desktop-commander/windows-process-query.cs` | 5118 | `d15d54d4bc8b` |
| `native/desktop-commander/tunnel-supervision.test.mjs` | 20335 | `d8a98a1532e0` |
| `native/desktop-commander/windows-admin-owner.mjs` | 19083 | `e8b0c9233a17` |
| `native/desktop-commander/windows-admin-owner.test.mjs` | 44605 | `3f20145f488a` |
| `native/desktop-commander/hosted-acceptance-window.mjs` | 4241 | `0b57baa2bf08` |
| `tests/browser-existing-control-native-tests.mjs` | 27305 | `36e59211109f` |

Evidence inputs: `docs/receipts/2026-11-28-treekill-prototype.md`,
`docs/receipts/2026-11-28-deadroot-and-exit-probe.md`,
`docs/receipts/2026-11-28-snapshot-cost-probe.md`.
Review inputs: `docs/reviews/2026-11-28-v3.5.1-r3.4-comprehension.md`,
`…-r3.4-criticism.md`, `…-r3.5-comprehension.md`, `…-r3.5-criticism.md`.

## 1. Problem and the R3.5 defects being fixed

The launcher (`tunnel-client-runtime.exe`, `run.child`) starts `host.mjs`
(`run.core`) which starts MCP/tool children. On win32 `kill('SIGTERM')` is
`TerminateProcess` on one pid, so pause must end the whole device tree, and a
later restart must not start while any of it survives.

R3.5 was blocked by ten concrete defects, all confirmed against the frozen
inputs:

- **B1 (self-found).** R3.5 §3.2/§5.1 reused `windows-process-query.cs`'s
  `Take`: it filters by one pid/parent, calls `Read()` on every match, throws
  when `OpenProcess` fails on any row, and throws at 256 matches. A
  whole-machine walk is exactly what it cannot do. Measured: 152 of 730 rows
  (151 × access-denied, 1 × race) defeat `OpenProcess` — such a walk would
  abort on every normal desktop (§2).
- **C1.** R3.5 claimed the walk adds no timer while mandating
  `bounded(io.settleTree(...))`; `bounded` *is* a `setTimeout`
  (`lifecycle.mjs:86-96`), so `timers.length === 1` (`lifecycle.test.mjs:567`)
  would become 2.
- **C2.** R3.5's kill step closed the handle, then §3.4 used
  `WaitForSingleObject` on it. The only remaining liveness discriminator would
  be `OpenProcess`+ticks, which the design itself forbade.
- **C3.** R3.5 killed the launcher by comparing `GetProcessTimes` against "the
  row's startTime", but `run` never captures the launcher's own creation ticks
  (`capture()` records only the child of `run.child.pid`,
  `lifecycle.mjs:240-245`). A reused `rootPid` passes that compare.
- **C4.** R3.5 confirmed only the kill set; a `failed[code:5]` member was never
  killed and never confirmed, so an access-denied live child could coexist with
  a `gone` verdict.
- **C5.** R3.5 claimed "keep `:449-455` byte-for-byte" while also returning
  `signal_failed` from that region; the throw is observable only as
  `phase='unknown'` (`lifecycle.mjs:455`), and the `run.exited` (no signal
  attempted) branch was unclassified.
- **C6.** `run.tree === null` was treated as "allowed" in the restart gate, so
  after a launcher crash the controller could restart over surviving children.
- **C7 (second review).** `core === null` is the *common* case when pausing
  during startup (`cancel.abort()` precedes the kill at `lifecycle.mjs:451`,
  and `capture()` returns without `core` once the parent is dead,
  `lifecycle.mjs:238-241`). R3.5 left it `unauthorized` ⇒ nothing killed ⇒
  resume fails ⇒ lease retained ⇒ next launch hits `controller_owned`
  (`lifecycle.mjs:138`): a stuck device on a routine action.
- **C8 (second review).** The run object is retained after exit with its
  `child.pid`, so a walk issued much later would start from a long-dead root
  pid. R3.5's rootPid ladder then risked adopting a reuser's children. R3.6
  removes rootPid attribution entirely (§3.3) and bounds walk age (§5.3).
- **C9 (second review).** Fixtures in `tunnel-supervision.test.mjs` and
  `hosted-acceptance-window.mjs` also construct controllers with real or fake
  pids; a real default `settleTree` there could enumerate (and under a
  rootPid ladder, kill) real children. R3.5 stubbed only two suites.

R3.6 fixes each one below. Nothing in the public surface changes: no new public
error strings, no new `snapshot()` fields, no new lifecycle state machine.

## 2. Evidence

### 2.1 Measured (verbatim, this host)

- Toolhelp32 entries-only snapshot: `rows=730 walked=730 lastErr=18 snapMs=19`
  — 19 ms for the whole machine. One `OpenProcess(0x1000)`+
  `GetProcessTimes`+`CloseHandle` per row costs +3 ms total, but 152/730 rows
  fail: `openFail=152 accessDenied5=151 timesFail=0 codes=87:1 5:151`.
- Live 3-node chain prototype (CIM + per-row OpenProcess): killed deepest-first,
  `elapsedMs: 1073`; its `survivors` list was wrong because confirmation used
  `OpenProcess`+ticks.
- Dead-root walk (CIM): 2 levels, `elapsedMs: 5424`, children still attributable
  by `ParentProcessId` after the parent exited.
- `Add-Type` compile: ≈0.7 s per PowerShell spawn (constant cost per walk).

### 2.2 What the evidence establishes

1. A whole-row timestamp pass is unusable (B1): entries-only snapshot + lazy
   open for closure members only.
2. CIM is unaffordable (≈0.6 s/call; 5.4 s for 2 levels). Toolhelp32 is 30×
   cheaper; the constant `Add-Type` cost dominates.
3. A terminated process leaves the `NtQuerySystemInformation` active list when
   its last thread exits, not when the last handle closes. Confirmation absence
   relies on this; unit test 10 verifies it on this host with a still-open
   handle. If that test fails, the confirm step is a plan-level blocker and
   must be redesigned, not patched in code. (The prototype's *false survivors*
   already established the converse: `OpenProcess` success is not liveness.)
4. Post-exit `ParentProcessId` is stable on Windows (no reparenting), so a dead
   root's live children remain reachable at depth 1; deeper grandchildren are
   reachable only while the intermediate chain is alive (§3.9).

## 3. Contract: `Tree.Settle`

### 3.1 Inputs

JS wrapper: `settleTree({ rootPid, core, budgetMs })` where
`rootPid` is `run.child?.pid` (integer 1..2^31−1 or undefined),
`core` is `run.core` (`{pid, startTime, executable}`) or `null`,
`budgetMs` is an integer 500..3000.

Guards (JS, before spawning): `rootPid` must be an integer in range;
`core`, when non-null, must have integer `pid` in range and
`/^[1-9]\d{0,23}$/` `startTime`. On any violation return
`{ verdict: 'unconfirmed' }` without spawning. `unconfirmed` is a JS-layer
value only; the C# helper never emits it, and `settleTree`'s default rejects
C# output that does.

### 3.2 C# surface (same file `windows-process-query.cs`)

No JSON parsing in PowerShell or C#: all values are decimal literals embedded
in the script by JS after validation.

```
public static string Snapshot()
  -> {"rows":[[pid,parentPid],...]}          // entries only, no OpenProcess
public static string Settle(ulong rootPid, ulong corePid, string coreTicks, int budgetMs)
  -> {"verdict":"gone|dirty|unauthorized",
      "anchor":"live|dead|none|mismatch",
      "walked":N,"closure":N,
      "killed":[pid,...],
      "failed":[[pid,code],...],
      "survivors":[[pid,"ticks"],...],
      "rounds":N,"elapsedMs":N,"rootPresent":true|false}
```

`Snapshot()` keeps R3.5's completeness rules: `walked > 65536` throws;
end-of-walk `GetLastWin32Error() == 18` (`ERROR_NO_MORE_FILES`) required; a
failed snapshot call throws (never returns a partial list). `Snapshot()` holds
no process handles after returning.

All creation ticks are decimal strings end to end: C# compares them as `ulong`,
the verdict JSON emits them as JSON strings, and the JS validator accepts them
only via `/^[1-9]\d{0,23}$/`. Neither side ever coerces a tick to a JS
`Number` (1.3e17 exceeds `Number.MAX_SAFE_INTEGER`).

`Settle` reads one `Snapshot()`; it does not call `Read()` on any row, and it
never opens a pid outside the closure it computes.

### 3.3 Anchor ladder (precedence fixed, C6-R3.5 finding 6/7)

`core == null` (capture never succeeded) is **not** an automatic
`unauthorized`: it selects rule 0 below. There is no default fail-closed
verdict for a missing core; the only `unauthorized` outcomes are tick
mismatches (rules 1–3).

With `core != null`, let `C = core.pid`, `T = core.startTime` parsed as
`ulong`.

1. **A row with `pid == C` exists** (core alive):
   open it with `TERMINATE|QUERY_LIMITED_INFORMATION|SYNCHRONIZE`. Read
   `GetProcessTimes`.
   - open fails with access-denied ⇒ `dirty`, `anchor:'live'`, kill nothing.
   - ticks ≠ `T` ⇒ `unauthorized`, `anchor:'mismatch'`, kill nothing. **This
     rule takes precedence over rule 2** — a different row at `C` is never
     treated as "dead core".
   - ticks == `T` ⇒ `anchor:'live'`, closure starts with `{C, T, depth 0}`.
2. **No row with `pid == C`** (dead core):
   - no row has `parentPid == C` ⇒ `gone`, `anchor:'dead'`, `reason:'no_child'`.
   - otherwise each such row enters the closure iff it opens
     (`TERMINATE|QUERY_LIMITED|SYNCHRONIZE`) and its ticks `>= T` (numeric
     `ulong` compare, never string compare). Any row that opens with
     ticks < T, or any row that cannot be opened at all, makes the walk
     `unauthorized`/`dirty` respectively **before any kill**.
3. **Rule 0 — `core == null`, taken before 1 and 2** (C7): anchor on
   `rootPid` instead. The walk proceeds only when the run is *fresh* (§5.3:
   the launcher's exit was observed within 30 s, or it is still alive). The
   closure starts with every row whose `parentPid == rootPid`; deeper nodes
   are tick-chained exactly as in §3.4 (each member's ticks are read at open
   and its children must be `>=` them). `rootPid` itself is never opened or
   killed. `gone` additionally requires `rootPresent === false`.
   **Risk, stated:** there is no launch-time tick for `rootPid`, so a root
   pid reused between the synchronous `TerminateProcess` and the snapshot
   (a few ms; the pid cannot be recycled while Node's child handle is open,
   and libuv closes it only after `exit` is emitted) could contribute a
   stranger's children. This path runs only when core capture failed; the
   alternative is a guaranteed deadlock on pause-during-startup, and the
   synchronous `TerminateProcess` has already acted on `rootPid` under the
   same accepted risk (no job object exists, §4).
4. `rootPid` is never opened and never killed by this helper (C3). Only
   `run.core` carries a launch-time identity. A `rootPid` row that survives to
   confirmation sets `rootPresent:true` ⇒ `dirty` (never `gone`).

### 3.4 Closure (BFS) and caps (C8-R3.5 finding 8/9)

BFS over the single snapshot: for each closure member `{P, t, depth}`, every
row with `parentPid == P` is a candidate child; it enters the closure iff its
lazy open succeeds and its ticks `>= t` (numeric). Any candidate with ticks < t
⇒ `unauthorized`, close all handles, kill nothing.

Caps: closure > 256 members or depth > 64 ⇒ `dirty`, `reason:'truncated'`,
close all handles, **kill nothing** (a partial kill plus a dirty verdict is
worth less than a clean refusal). `walked` is still reported. Exceeding either
cap on this tree means something is wrong that this design does not model.

Handles are retained during the walk (§3.5), so at most 256 handles exist at
once; all are closed on every exit path.

### 3.5 Kill (C2)

Deepest-first over the retained handles: `TerminateProcess(h, 1)`, then
`WaitForSingleObject(h, 500)`, then `CloseHandle(h)`; a failed
`TerminateProcess` records `failed:[pid, GetLastError()]` and the handle is
still closed. `killed` lists pids whose termination was requested and whose
handle signalled. Any `failed[code]` entry — including 5 (access denied) and 87
(race: the process vanished between snapshot and open) — is diagnostic only;
the verdict comes from confirmation (§3.6), not from the kill result (C4). The
500 ms wait is a fast-path hint; it is never the liveness proof.

### 3.6 Confirmation by enumeration (C2, C4)

Up to 3 rounds: `Thread.Sleep(150)`; fresh `Snapshot()`; `rootPresent` = any
row with `pid == rootPid`; `absent` = every closure member pid absent from the
snapshot (members are compared by pid only — a reused pid appearing is
indistinguishable from survival, and both fail closed). If `absent` and
`!rootPresent` ⇒ `gone`. Otherwise next round; after round 3 ⇒ `dirty` with
`survivors:[[pid,"ticks"]]` for closure members still enumerated (and
`rootPresent` as applicable). `rounds` and `elapsedMs` are reported. If
`elapsedMs > budgetMs` at any phase boundary, stop and return `dirty`,
`reason:'budget'` (no further kills; safety over progress).

### 3.7 Verdict table (no new public strings)

| Tree verdict | `phase` after stop | Public outcome |
|---|---|---|
| `gone` | `stopped` | pause/dispose complete; restart allowed |
| `dirty` | `unknown` | `stop_unconfirmed` on resume/dispose |
| `unauthorized` | `unknown` | `stop_unconfirmed` |
| `unconfirmed` (JS-synthesized: spawn failure, timeout, bad JSON, invalid input) | `unknown` | `stop_unconfirmed` |

`unconfirmed` is internal to `lifecycle.mjs`; it is never emitted by the
helper, never surfaced to callers, and never a new error string.

### 3.8 Budget, spawning, encoded-length guard (C12-R3.5 finding 12)

`budgetMs = min(3000, max(500, io.stopTimeoutMs))`. Spawn mirrors
`process-observation.mjs:32-53` exactly:

- `execFile(<SystemRoot>/System32/WindowsPowerShell/v1.0/powershell.exe,
  ['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand', b64],
  { windowsHide:true, shell:false, timeout: budgetMs + 1000, maxBuffer:65536,
    encoding:'utf8', env:{SystemRoot, WINDIR, TEMP:mkdtemp, TMP:mkdtemp,
    PSModulePath} })`
- `mkdtempSync` under `fs.realpathSync.native(os.tmpdir())`, verified with
  realpath before `rmSync` — same as `windowsQuery`.
- Script prelude identical to `windowsQuery` (`$ErrorActionPreference='Stop'…`,
  `Import-Module Utility`, UTF-8 console, `Add-Type @'…'@`). The C# source is
  read from disk and rejected if `Buffer.byteLength > 12288` or it contains
  `"\n'@"` (the `@'…'@` terminator). 12288 B is the ceiling derived from the
  32767-char command line: base64(UTF-16LE) ≈ 2.667 chars/byte, leaving
  ≈700 chars of fixed prelude.
- The walk awaits `execFile` directly. **No `setTimeout`, no `bounded`**
  (C1). If `execFile` rejects (non-zero exit, `ETIMEDOUT`, stderr), the JS
  wrapper returns `{ verdict:'unconfirmed' }`.

### 3.9 Structural limits stated explicitly

PPID walking cannot prove absence of a process whose link to the tree is a dead
pid at depth ≥ 1. Three residues follow; all are fail-closed except the last:

1. **Dead intermediate.** If a depth-1 child of a dead core exits before the
   snapshot, its own children (ppid = that child's dead pid) are outside the
   closure, and a `gone` verdict would not mention them. In the pause path the
   walk starts milliseconds after the single synchronous `TerminateProcess`;
   for a child to die in that window *and* leave children that outlive it, the
   child must terminate on its own within those milliseconds. The 3 confirm
   rounds (450 ms) also give such orphans time to die naturally (they are
   children of a process that just exited). This residue is disclosed, not
   solved: proving it away requires a job object created before the launcher
   forks (see §4), which is outside this revision.
2. **Ordering is not parentage.** `child.ticks >= parent.ticks` rejects a child
   that predates its parent, but a pid reuser that is alive and has the
   anchored pid is caught earlier: rule 1 sees its row with different ticks and
   returns `unauthorized` before any BFS. The only adoption path left is a
   *double* reuse under a dead core: the core pid is recycled by an unrelated
   process that itself dies leaving children (rule 2 requires ticks >= core's).
   The walk-age bound in §5.3 (30 s from observed launcher exit) keeps this to
   a window of seconds, and it still requires Windows to hand the exact pid to
   a process that both spawns children and exits. Disclosed as a residue; the
   alternative (never walking after a launcher death) would make the
   dead-root case — the primary case — unimplementable.
3. **Rule 0 without ticks** (§3.3): a rootPid reused between `TerminateProcess`
   and the snapshot cannot be distinguished from the launcher. The pid cannot
   be recycled while Node's child handle is open; libuv closes it only after
   `exit` is emitted, so the window is the space between the `exit` event and
   the snapshot (ms). Accepted for the startup-pause case, which otherwise
   deadlocks (§1 C7).
4. **Pid reuse between snapshot and open** is caught by the tick compare;
   between open and kill it is impossible because `TerminateProcess` acts on
   the retained handle's process object, and an open handle keeps the pid from
   being recycled.
5. A reused `rootPid` produces `dirty` at confirmation (`rootPresent`), never a
   kill.

## 4. Alternatives rejected

- **CIM/parent walks (R3.3/R3.4).** 0.6 s per call makes 2-level closures
  multi-second; budget cannot hold. Rejected on measurement.
- **`Take` reuse (R3.5).** Impossible (B1): throws on unopenable rows and at
  256 matches; measured 152 unopenable rows.
- **`OpenProcess`+ticks confirmation (R3.5).** The 2026-11-28 prototype showed
  false survivors; terminated-but-referenced objects open successfully.
  Rejected in favor of enumeration absence.
- **Killing the launcher by pid inside the walk.** No launch-time ticks are
  captured; a tick compare is impossible, so any kill by pid risks the reused
  pid (C3). Rejected; the synchronous `TerminateProcess` remains the only
  launcher kill, and survivor detection fails closed.
- **Partial kills on truncation.** Rejected: `dirty` with zero kills is
  truthful; a partial kill with `dirty` leaves an unmodelled mix.
- **New retry loop / new timer for the walk.** Rejected: timer pin (C1).
- **Job object (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`) created before the
  launcher forks.** This is the correct long-term architecture: the kernel
  tracks the whole tree, so orphaned grandchildren and dead intermediates
  cannot be missed. It is rejected *for this revision* because it requires a
  native launcher shim that creates the job and assigns the child at spawn
  time — a runtime/packaging change (installer, candidate build, real-machine
  acceptance) far larger than this pause fix, with its own review. It is
  recorded here as the successor design; §3.9 residues are the price of
  shipping the walk first.

## 5. `lifecycle.mjs` integration (six edits; nothing else changes)

Precondition each edit relies on: `kill('SIGTERM')` stays the first statement
inside `if (run && !run.exited)` and stays synchronous (`lifecycle.mjs:455`).

1. **Dependency.** `defaults` gains `settleTree` (default imported from
   `process-observation.mjs`; that module gains `export async function
   settleTree`), and the function-type check list at `:113` gains
   `'settleTree'`. Unknown controller options still throw
   `invalid_controller_options`.
2. **Run shape.** The `run` object at `:340` gains `tree: null`, `exitedAt: null`;
   the `exit` handler at `:349` sets `run.exitedAt = Date.now()`.
3. **`walk` helper + stop path.** Inside `openController`:
   ```
   const walk = async run => {
     const fresh = !run.exited || (Number.isInteger(run.exitedAt) && Date.now() - run.exitedAt <= 30000);
     if (!fresh) return { verdict: 'unconfirmed' };
     try { return await io.settleTree({ rootPid: run.child?.pid, core: run.core,
       budgetMs: Math.min(3000, Math.max(500, io.stopTimeoutMs)) }); }
     catch { return { verdict: 'unconfirmed' }; }
   };
   ```
   `walk` always resolves to an object (never `undefined`), so
   `run.tree?.verdict !== 'gone'` is stable. It is called at most once per run:
   `stopOwnedRuntime` assigns `run.tree`; `connect` and `closeRuntime` only
   re-read it (slot 4/5 below), so a pause is one walk, not two or three.
   In `stopOwnedRuntime`, immediately after the synchronous-`kill` block
   (`:454-456`) and before `await bounded(run.exit, …)`:
   ```
   if (run && process.platform === 'win32' && phase !== 'unknown' && !run.tree)
     run.tree = await walk(run);
   ```
   The `phase !== 'unknown'` guard classifies the throw case (C5): a kill that
   threw skips the walk and stays fail-closed as today. A launcher already
   exited at entry (`run.exited`) still walks — this is the dead-root primary
   case, bounded by the 30 s freshness rule (C8).
   Final line becomes
   ```
   phase = confirmed && (process.platform !== 'win32' || run?.tree?.verdict === 'gone') ? 'stopped' : 'unknown';
   ```
   with `run === null` (no runtime) continuing to mean `stopped`.
4. **`connect` gate.** In place of `:320`:
   ```
   if (current && process.platform === 'win32' && !current.tree) current.tree = await walk(current);
   if (current && (!await stopped(current) || (process.platform === 'win32' && current.tree?.verdict !== 'gone')))
     fail('stop_unconfirmed');
   ```
   This single gate also covers crash restart (C6): `scheduleRestart` reaches
   `connect(attempt, …, true)` at `:396`, which now proves the old tree before
   spawning. A launcher that crashed on its own therefore cannot be replaced
   over surviving children; on a failed walk the existing catch at `:397`
   leaves `phase='failed'`. The 30 s freshness rule makes a stale failed run
   fail closed rather than walk a long-dead pid (C8).
5. **`closeRuntime` gate.** At `:495`, same tree condition:
   ```
   if (!await stopped(current) || (process.platform === 'win32' && current && current.tree?.verdict !== 'gone'))
     fail('stop_unconfirmed');
   ```
   `beginQuiesce()` has already run the walk; this is a re-check, not a second
   walk. If it fails, `dispose()` rejects and the lease is retained — the
   documented recovery is a fresh process start, since a surviving tree means
   this controller must not hand out the lease again. `dispose`/`beginQuiesce`
   are otherwise unchanged.
6. **No other edits.** `monitor()` (`:403-422`) is unchanged: its health kill
   drives the same exit → `scheduleRestart` → gated `connect` path.

### 5.1 Timer accounting (C1)

On the pause path the only `setTimeout` is `bounded(run.exit, …)`; the walk is
one direct `await` of `execFile` bounded by its own `timeout` option, plus
`bounded(run.capture, …)` which settles and clears before the walk begins.
`lifecycle.test.mjs:567` (`timers.length === 1`) therefore still holds with a
`settleTree` stub that resolves immediately.

### 5.2 Latency

Worst case: ≈0.7 s `Add-Type` + ≤3 s settle (3 confirm rounds max) + signal
wait, all inside `stopTimeoutMs = 5000` in production. Test configs keep
`stopTimeoutMs: 30` and stub `settleTree`, so unit latency is unchanged.

## 6. Tests and acceptance

Fixtures (mandatory; finding 10 of the first review and finding 9 of the second):

- `lifecycle.test.mjs`: every `openController` construction adds
  `settleTree: async args => { calls.push(args); return { verdict: 'gone' }; }`
  (or per-test verdict). Add assertions: called once per stop, receives
  `rootPid === fakeChild.pid`, `core === run.core`, `budgetMs` in [500,3000];
  timers assertion unchanged.
- `windows-admin-owner.test.mjs` (`:685` fake child pid `1234`, `:700-712`
  fixture): same stub. Without it the real default would spawn PowerShell and
  target fake pid `1234`.
- `tests/browser-existing-control-native-tests.mjs` (`:386` config, `:389`
  fake pids `12345`): same stub.
- `tunnel-supervision.test.mjs` (`:46-50`, `:640-647`): same stub. This suite
  spawns **real** children on win32; without a stub the walk would enrol them.
- `hosted-acceptance-window.mjs`: same stub where it builds a controller;
  otherwise unchanged.
- `lifecycle.test.mjs:43` (`stopTimeoutMs: 80`) and
  `tests/browser-existing-control-native-tests.mjs:386` (`stopTimeoutMs: 30`)
  stay as they are — the stub is synchronous, so the budget clamp never runs in
  those tests and no `bounded` deadline can fire before the walk (finding 8 of
  the second review).

Unit cases (C# via the JS wrapper, stub-free, against spawned real children):

1. Live chain (root → core → child → grandchild): kills deepest-first, verdict
   `gone`, `killed` contains all closure pids, never `rootPid`.
2. Dead core with live children: rule 2 attributes them, `gone`.
3. Dead core, no children: `gone`, `reason:'no_child'`, zero kills.
4. Core row at `C` with different ticks: `unauthorized`, zero kills (rule 1
   precedence over rule 2).
5. `core === null` with a valid, fresh `rootPid`: rule 0 attributes
   `parentPid == rootPid` rows, kills deepest-first, and reports `gone` only
   once `rootPresent === false`; `rootPid` is never killed. The invalid or
   stale-`rootPid` variants are JS-guard cases (unit 11).
6. Child ticks < parent ticks (synthetic fixture): `unauthorized`, zero kills.
7. Closure > 256 (synthetic snapshot): `dirty`, `reason:'truncated'`, zero
   kills.
8. Unopenable closure member: `failed[[pid,5]]`, verdict from confirmation —
   absent ⇒ `gone`, present ⇒ `dirty` (C4).
9. Confirmation stays `dirty` after 3 rounds when a member survives; survivor
   list carries pid+ticks.
10. Retained-handle check: a killed process is absent from the confirm
    snapshot even while a test handle is still open (enumeration-absence
    claim, §2.2-3).
11. JS guards: undefined `rootPid`, malformed `core`, oversized C# source ⇒
    `unconfirmed` with zero spawns.
12. Encoded-length guard: 12288 B passes, 12289 B is rejected before spawn.
13. Tick encoding: a synthetic `startTime` of `"133000000000000000"` (> 2^53)
    survives Snapshot→Settle→JSON→JS validation unchanged, and a child with a
    slightly larger value is admitted while a slightly smaller one triggers
    `unauthorized` (no `Number` coercion anywhere).

Observed acceptance (run on this host, recorded under `docs/receipts/`):

1. `node --test native/desktop-commander/lifecycle.test.mjs` — 47/47 plus the
   new stub assertions.
2. `node --test native/desktop-commander/tunnel-supervision.test.mjs`,
   `windows-admin-owner.test.mjs`, `hosted-acceptance-window.mjs`,
   `tests/browser-existing-control-native-tests.mjs` — all pass.
3. Live device tree: spawn real launcher+core+child, `pause()`, verify all
   descendants absent by external toolhelp32 probe, `phase:'stopped'`.
4. Dead-root: kill launcher externally, `pause()` ⇒ `gone`; restart allowed
   only after children are gone.
5. Failure drill: open a long-lived child inside an unrelated elevated process
   tree that the walk classifies `failed[5]` and still present ⇒ `pause()`
   ends `unknown`, `reconnect()` fails `stop_unconfirmed`, no restart.

## 7. Failure-mode mapping (public surface unchanged)

| Condition | Internal | Public |
|---|---|---|
| walk spawn fails / times out / bad JSON | `unconfirmed` → `unknown` | `stop_unconfirmed` on resume/dispose; pause resolves with `runtime:'unknown'` |
| `dirty` / `unauthorized` | `unknown` | `stop_unconfirmed` |
| non-win32 | unchanged | unchanged |

## 8. Decision ledger

Own finding:

- **B1 (Take reuse impossible).** Accepted. §3.2 adds `Snapshot()` (entries
  only) and lazy open for closure members; caps produce `dirty`, never an
  aborted walk; probe numbers in §2.

Cold comprehension report, R3.5 (18 findings):

- **1 (timer double count).** Accepted. §3.8/§5.1: no `bounded`; direct await;
  test asserts timer count unchanged.
- **2 (closed handle in confirm).** Accepted. §3.5/§3.6: handle wait is a hint;
  confirmation is enumeration absence.
- **3 (unanchored launcher kill).** Accepted. §3.3-3: the helper never opens or
  kills `rootPid`; a surviving root ⇒ `dirty` via `rootPresent`.
- **4 (failed pid never confirmed).** Accepted. §3.6: confirmation spans the
  whole closure; `failed` is diagnostic.
- **5 (`:449-455` vs `signal_failed`).** Accepted. §5.3: `phase !== 'unknown'`
  guard; the throw path skips the walk; already-exited branch still walks.
- **6 (`core === null` branch missing).** Accepted, then superseded by criticism
  finding 7: a bare `unauthorized` would deadlock pause-during-startup. §3.3
  rule 0 anchors `core == null` on `rootPid` instead; `unauthorized` remains
  reachable only through tick mismatch (rules 1–3).
- **7 (rule precedence ambiguous).** Accepted. §3.3 rule 1 stated as taking
  precedence over rule 2.
- **8 (Take cannot snapshot).** Accepted as B1; §3.2/§3.4.
- **9 (string tick compare; truncation).** Accepted. §3.3/§3.4: `ulong`/BigInt
  numeric compare; truncation ⇒ `dirty`, zero kills.
- **10 (missing fixtures).** Accepted. §6 lists all three fixture sites.
- **11 (`run.tree === null` fail-open).** Accepted. §5.4: `connect` walks any
  untreed current run before the gate; crash restart flows through it.
- **12 (spawn spec incomplete).** Accepted. §3.8 mirrors
  `process-observation.mjs:32-53` including `mkdtemp`/stripped env.
- **13 (dispose cannot complete).** Accepted as designed fail-closed. §5.5:
  documented recovery = fresh process start; lease retention is intended.
- **14 (err 87 unclassified).** Accepted. §3.5: 87 recorded as `failed`, never
  fatal by itself.
- **15 (`unconfirmed` key set).** Accepted. §3.1/§3.7: JS-only value, excluded
  from helper output and public strings.
- **16 (blob vs raw SHA-1 label).** Accepted. §0 relabeled with `sha1sum`.
- **17 (tautology).** Accepted as wording; the anchor is the *core* row match,
  and the launcher relationship is not claimed as extra proof.
- **18 (budget unmeasured for toolhelp32).** Accepted. §2.1 records the probe;
  the 1,073 ms CIM prototype is evidence about CIM, not the product path.

Cold criticism report, R3.5 (11 findings):

- **1 (circular launcher identity).** Accepted. §3.3(4): the helper never opens
  or kills `rootPid`; only the launch-time core identity anchors kills.
- **2 (`bounded` timer, and the aborted-signal alternative).** Accepted both
  halves. §3.8/§5.1: no `bounded` at all; `walk` always resolves to an object,
  so `undefined` cannot poison `treeGone`.
- **3 (stale run / multi-minute reuse window).** Accepted. §3.3 removes rootPid
  attribution; §5.3 adds the 30 s freshness gate measured from the observed
  launcher exit (`run.exitedAt`), so a stale run fails closed instead of
  walking a long-dead pid. The narrow double-reuse residue is §3.9(2).
- **4 (grandchild under a dead intermediate).** Accepted as a disclosed
  structural limit, §3.9(1); the complete fix is the job-object successor
  (§4). It is *not* a silent acceptance: it is an explicit open decision for
  the readiness reviewer and the user in §10(2).
- **5 (ordering is not parentage).** Accepted with analysis. §3.9(2): rule 1
  mismatch blocks live reusers before BFS; retained handles keep a member's
  pid from being recycled mid-walk; the residual is the double-reuse case.
- **6 (`Take` cannot feed BFS).** Duplicate of B1/R3.5-8. §3.2.
- **7 (`core === null` common ⇒ stuck device).** Accepted. §3.3 rule 0 anchors
  on `rootPid` for this path only, with the risk stated.
- **8 (budget vs fixture values).** Accepted. §3.8 no JS deadline; §6 keeps
  the 80 ms/30 ms fixtures because the stub is synchronous and synchronous
  stubs never reach the clamp.
- **9 (un-stubbed suites).** Accepted. §6 lists all five fixture sites,
  including `tunnel-supervision.test.mjs`'s real children.
- **10 (citation errors).** Not applicable to R3.6's text (the `:567` timer
  citation is correct; no `pauseAtSignal` citation is made). No change.
- **11 (ticks exceed MAX_SAFE_INTEGER).** Accepted. §3.2 mandates decimal
  strings end to end, `ulong` in C#, regex-only in JS; unit 13 asserts a
  >2^53 tick survives the round trip unchanged.

## 9. Withdrawals from R3.5

- "Reuse `Take`/`Read`" — impossible (B1).
- "No global timer … `bounded` accounting untouched" while wrapping the walk in
  `bounded` — contradictory (C1).
- "Keep `:449-455` byte-for-byte" — replaced by an explicit post-signal guard
  (C5).
- "Launcher may be terminated under the same proof" — withdrawn; the launcher
  is never killed by the walk (C3).
- "`failed[code:5]` → `dirty`" as the verdict rule — withdrawn; confirmation
  decides, failures are diagnostic (C4).
- "`run.tree === null` ⇒ allowed" — withdrawn (C6).
- "Depth-64/256 caps throw" — withdrawn; truncation returns `dirty` with zero
  kills (§3.4).
- "§0 SHA-1" label — withdrawn in favor of raw `sha1sum` (§0).

## 10. Open items before implementation

1. **Fresh readiness review** over this document and the four R3.4/R3.5 review
   reports, against the §0 frozen inputs. Implementation is blocked until
   READY. Past verdicts are not carried forward.
2. **Decision for the user (structural residue).** §3.9(1) discloses that a
   grandchild orphaned under a dead intermediate is outside PPID
   reconstruction, so a walk-based `gone` cannot prove it. The only complete
   fix is the job-object launcher (§4). Choose: (a) accept the walk now, with
   the residue disclosed and the job object as the successor design, or (b)
   defer this pause fix until the job-object shim is designed. This is a real
   residual risk, not a formality; without an explicit choice, implementation
   does not start.
3. **§3.8 ceiling confirmation**: after the C# additions are written (not
   before), re-measure `Buffer.byteLength` and the encoded command length; if
   the source exceeds 12288 B, the split (helper source file vs embedded) must
   be re-decided in a new revision rather than relaxed in code.
4. **Phase 0 §2.2 real-tunnel snapshot** remains a separate mandatory gate
   requiring the user's confirmation to start the tunnel; it is unaffected by
   this revision.