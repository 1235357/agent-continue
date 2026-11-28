# DESIGN v3.5.1 — Pause = whole-tree termination — Revision 3.7

Status: **draft for cold readiness review. Not READY. No implementation authorized.**
Supersedes `docs/DESIGN-v3.5.1-PAUSE-TREE-TERMINATION-R3.6.md` (commit `a5515e3`,
34,841 B, raw SHA-1 `b22ce38a72f3`), which remains frozen and unedited for the
record. R3.7 exists because R3.6's cold comprehension review returned **four
blocking** findings (D1–D4) and fourteen major/minor findings (D5–D18). Every
decision is recorded in §8.

Nothing in the public surface changes: no new public error strings, no new
`snapshot()` fields, no new lifecycle state machine.

Scope: `pause()`, `pauseUntilLogin()`, `dispose()`/`beginQuiesce()`, crash
restart, and `reconnect()` on win32 only. Non-win32 behavior is unchanged.

## 0. Frozen inputs

Bytes and **raw SHA-1** of the file content (12 hex chars shown), `sha1sum`
output, verified unchanged since R3.6 (`4d74d6d`).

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
| `docs/DESIGN-v3.5.1-PAUSE-TREE-TERMINATION-R3.6.md` | 34841 | `b22ce38a72f3` |

Evidence receipts: `2026-11-28-treekill-prototype.md`,
`2026-11-28-deadroot-and-exit-probe.md`, `2026-11-28-snapshot-cost-probe.md`,
`2026-11-28-encoded-ceiling-probe.md` (commit `0f131ee`),
`2026-11-28-absence-while-handle-open-probe.md` (commit `4d74d6d`),
`2026-11-28-pre-implementation-green-baseline.md`.

Review inputs: r3.4-comprehension, r3.4-criticism, r3.5-comprehension,
r3.5-criticism, and `docs/reviews/2026-11-28-v3.5.1-r3.6-comprehension.md`.

Green baseline before any edit (measured on `4d74d6d`): `lifecycle.test.mjs`
47/47 in 14.2 s, `windows-admin-owner.test.mjs` 38/38 in 8.8 s,
`tunnel-supervision.test.mjs` 19/19 in 7.9 s.

## 1. Problem, R3.6 defects, and what R3.7 changes

The launcher (`tunnel-client-runtime.exe`, `run.child`) starts `host.mjs`
(`run.core`) which starts MCP/tool children. On win32 `kill('SIGTERM')` is
`TerminateProcess` on one pid, so pause must end the whole device tree, and a
later restart must not start while any of it survives.

R3.6 fixed B1 and C1–C9 (kept below, with its ledger §8). The cold R3.6 review
found R3.6 still wrong in four blocking places; R3.7's fix is named D1–D18.

- **D1 (blocking).** R3.6 §5.4/§5.5 still gated on `stopped()`, which returns
  `false` whenever `run.core` is null (`lifecycle.mjs:253-255`). Rule 0's whole
  point — `gone` with no captured core — therefore still produced
  `fail('stop_unconfirmed')` at `:320` and `:495`. Fix: §5.4/§5.5 consult the
  run's tree verdict; `stopped()` is unchanged.
- **D2 (blocking).** `phase = confirmed && (… || run?.tree?.verdict === 'gone')`
  made `run === null` (pause/dispose before any spawn) report `unknown` on
  win32, contradicting `stopped(null) === true` and `lifecycle.test.mjs:454`.
  Fix: §5.3's phase formula treats `run === null` as settled, and also fixes
  `status()` (`:271`), which would otherwise flip a core-null `stopped` run
  back to `unknown` on the next poll.
- **D3 (blocking).** R3.6's insertion point "after `:454-456`, before `:456`"
  is self-contradictory: `:456` is inside the guard. Fix: the walk is inserted
  **between `:458` and `:459`**, after `bounded(run.capture, …)` has settled
  (§5.3 edit F), which is the only position consistent with §5.1.
- **D4 (blocking).** `run.exitedAt = Date.now()` breaks
  `lifecycle.test.mjs:679-684`, which replaces `Date.now` with a thrower and
  runs `pause()` (the exit handler fires inside that window). Fix: all
  freshness arithmetic uses `performance.now()` (§5.3 edit D/E), which is
  monotonic and untouched by that test.
- **D5 (major).** The verdict JSON had no `reason` field although `no_child`,
  `truncated`, `budget` were produced; `anchor:'none'` and rule 2's anchor were
  undefined. Fix: §3.2 defines the full object once.
- **D6 (major).** "A pause is one walk" contradicted `connect`'s conditional
  walk (D1 made it unconditional). Fix: §5.3 edit H walks only an untreed
  current run; the tree is memoized and never overwritten.
- **D7 (major).** The 12288 B ceiling was arithmetically impossible; measured
  ceiling is **11840 B** (receipt `0f131ee`). Adopted in §3.8, unit 12, §10(3).
- **D8 (major).** The cited `tunnel-supervision.test.mjs:640-647` does not
  exist (file is 410 lines). Real sites: `:46-50` (fixture services),
  `:317-333` (generated probe controller), `:371-375` (real-launcher test).
  §6 lists all three.
- **D9 (major).** "R3.6 removes rootPid attribution entirely" contradicted rule
  0. Also the 30 s freshness gate applied to every verdict; it applies only to
  rule 0 (`core == null`), where no tick anchor exists. Rules 1–2 use ticks and
  need no freshness. Fix: §3.3, §5.3 edit E.
- **D10 (major).** "All three fixture sites" vs five. Fix: §6 is the single
  inventory, derived by grep over every `openController(` construction site.
- **D11 (major).** `Settle` had no defined encoding for `core == null`, and its
  `rootPid` guard rejected `undefined`. Fix: §3.1/§3.2 define `0` sentinels and
  which rules read `rootPid`.
- **D12 (major).** Units 7/13 need injected input but the contract had no seam;
  no harness file was named. Fix: §3.2 row-injection seam (test-only export),
  §6 harness table.
- **D13 (minor).** `walk` could still reject because `Date.now()` sat outside
  the `try`; a malformed stub could return `undefined`. Fix: whole body inside
  `try`, plus a JS-side shape check (§5.3 edit E).
- **D14 (minor).** "The kill throw is observable only as `phase='unknown'`" is
  stale: `:464` overwrites phase. Fix: §1 C5 wording below; the throw remains
  fail-closed only when exit is never confirmed.
- **D15 (minor).** R3.5 cross-reference numbers collided with R3.6's C1–C9.
  Fix: §3 headings use plain names.
- **D16 (minor).** 256 serialized 500 ms waits had no budget accounting. Fix:
  §3.5 stopwatch checks and remaining-budget wait hint.
- **D17 (minor).** A `gone` stub in `hosted-acceptance-window.mjs` would
  remove real proof. Fix: no stub there — it is production code and keeps the
  real default; §6 distinguishes production wiring from test fixtures.
- **D18 (minor).** Cite errors (`:700-712` → `:697-709`; "clamp never runs").
  Corrected in §6.

Kept from R3.6 (verified unchanged):

- **B1 (self-found).** `Take` filters by one pid/parent, calls `Read()` on every
  match, throws when `OpenProcess` fails on any row, and throws at 256 matches;
  a whole-machine walk cannot use it (152/730 rows unopenable, §2.1).
- **C1.** No `bounded()` around the walk; `bounded` is a `setTimeout`
  (`lifecycle.mjs:86-96`) and `lifecycle.test.mjs:567` pins the timer count.
- **C2.** The kill handle is closed only after its confirmation role ends; the
  `WaitForSingleObject` result is a hint, never the liveness proof.
- **C3.** The launcher's launch-time ticks are never captured
  (`lifecycle.mjs:240-245`), so the helper never opens or kills `rootPid`.
- **C4.** A `failed[code]` member is not a verdict; confirmation decides.
- **C5.** A throwing `kill('SIGTERM')` leaves `phase='unknown'` at :455; the
  later recompute at :464 can overwrite it once exit is confirmed, in which
  case the tree is already dead and the overwrite is truthful. R3.7 keeps the
  `phase !== 'unknown'` guard so a throw still skips the walk.
- **C6.** `run.tree === null` never authorizes a restart: the gate walks and
  requires `gone`.
- **C7.** `core === null` is the common pause-during-startup case
  (`cancel.abort()` precedes the kill at `:451`; `capture()` returns without
  core once the parent is dead, `:238-241`); rule 0 handles it.
- **C8.** RootPid attribution exists only under rule 0, where no tick anchor
  exists; the walk is age-bounded there (§3.3, §5.3).
- **C9.** Controllers in tests and in `hosted-acceptance-window.mjs` also spawn
  real or fake pids; §6 separates real-wiring call sites from fixtures.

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
- Enumeration absence with the killer's handle still open: 5/5 processes absent
  within 24–32 ms of `TerminateProcess`; `WaitForSingleObject(h,500)` returned
  `WAIT_OBJECT_0` in 10–22 ms. (`2026-11-28-absence-while-handle-open-probe.md`)
- Encoded ceiling: fixed prelude 446 chars / 892 bytes / 1192 encoded;
  `maxSourceBytes=11840`, encoded at max 32764 ≤ 32767; 11841 B would encode to
  32768 and be rejected by the process command line, not by PowerShell
  (`2026-11-28-encoded-ceiling-probe.md`).

### 2.2 What the evidence establishes

1. A whole-row timestamp pass is unusable (B1): entries-only snapshot + lazy
   open for closure members only.
2. CIM is unaffordable (≈0.6 s/call). Toolhelp32 is 30× cheaper; the constant
   `Add-Type` cost dominates.
3. A terminated process leaves the active list when its last thread exits, not
   when the last handle closes. Confirmation absence relies on this; unit test
   10 verifies it through `Snapshot()` with a still-open handle. If that test
   fails, the confirm step is a plan-level blocker and must be redesigned, not
   patched in code.
4. Post-exit `ParentProcessId` is stable on Windows (no reparenting), so a dead
   root's live children remain reachable at depth 1; deeper grandchildren are
   reachable only while the intermediate chain is alive (§3.9).

## 3. Contract: `Tree.Settle`

### 3.1 Inputs

JS wrapper:

```
settleTree({ rootPid, core, budgetMs })
  rootPid : integer 1..2^31−1, or 0 when run.child was never created
  core    : {pid, startTime, executable} | null
  budgetMs: integer 500..3000
```

Guards (JS, before spawning), any violation ⇒ `{ verdict:'unconfirmed' }`
with zero spawns:

- `budgetMs` integer in range; `rootPid` integer 0..2147483647.
- `core === null` requires `rootPid > 0` (rule 0 needs an anchor).
- non-null `core`: `pid` integer in range and `startTime` matching
  `/^[1-9]\d{0,23}$/`.
- the C# source must pass `withinEncodedLimit(source)` (§3.8).

`unconfirmed` is a JS-layer value only; the helper never emits it, and the
wrapper rejects helper output that does.

### 3.2 C# surface (same file `windows-process-query.cs`)

No JSON parsing anywhere: numbers are validated decimal literals embedded by
JS. `Query`/`Take`/`Read` are unchanged and keep serving `observeCore` and
`hasExited`.

```
public static string Snapshot()
  -> [[pid,parentPid],...]                    // entries only, no OpenProcess
public static string Settle(int rootPid, int corePid, string coreTicks,
                            int budgetMs, string rows)
  -> {"verdict":"gone|dirty|unauthorized",
      "reason":"...",
      "anchor":"live|dead|root|mismatch",
      "walked":N,"closure":N,
      "killed":[pid,...],
      "failed":[[pid,code],...],
      "survivors":[[pid,"ticks"],...],
      "rounds":N,"elapsedMs":N,"rootPresent":true|false}
```

Sentinels: `corePid == 0` means "core was never captured" (rule 0, §3.3);
`coreTicks` is then `""`. `rootPid == 0` means "no launcher pid": `rootPresent`
is then `false` and rules 1–2 do not read it. `corePid != 0` requires
`coreTicks != ""`.

`reason` is always present and one of:
`tree_absent`, `no_child`, `truncated`, `budget`, `survivor`, `root_present`,
`anchor_open_denied`, `tick_mismatch`, `tick_regression`.

`rows` is **test-only**: `null` in production (a live `Snapshot()` is taken).
In tests it is a `|`-separated list of snapshots, each `pid,parent,ticks;…`
(empty snapshot allowed); round *r* uses snapshot `min(r, last)`. The JS
wrapper never sets it; a separate `settleTreeFromRows({rootPid, core, budgetMs,
snapshots})` export serializes it for unit tests only (§6).

`Snapshot()` keeps the completeness rules: `walked > 65536` throws; end-of-walk
`GetLastWin32Error() == 18` required; failed snapshot calls throw (never a
partial list); `rows > 2048` throws (≈50 KB JSON stays under `maxBuffer`
65536). No process handles survive the call.

All creation ticks are decimal strings end to end: C# compares them as `ulong`,
the verdict JSON emits them as JSON strings, and JS accepts them only via
`/^[1-9]\d{0,23}$/`. Neither side ever coerces a tick to a JS `Number`
(1.3e17 exceeds `Number.MAX_SAFE_INTEGER`).

### 3.3 Anchor ladder

`core == null` is **not** an automatic `unauthorized`; it selects rule 0.
The only `unauthorized` outcomes are tick mismatches (rules 1–2).

With `core != null`, let `C = core.pid`, `T = core.startTime` as `ulong`.

1. **A row with `pid == C` exists.** Open it
   (`TERMINATE|QUERY_LIMITED_INFORMATION|SYNCHRONIZE`) and read its ticks.
   - open fails with 5 (access denied) ⇒ `dirty`, `anchor:'live'`,
     `reason:'anchor_open_denied'`, zero kills.
   - open fails otherwise (typically 87: it vanished after the snapshot) ⇒
     take one fresh `Snapshot()`; if `C` is still present with any ticks ⇒
     `dirty`/`anchor_open_denied`; if absent ⇒ rule 2 on the fresh snapshot.
   - ticks ≠ `T` ⇒ `unauthorized`, `anchor:'mismatch'`,
     `reason:'tick_mismatch'`, zero kills. Precedence over rule 2.
   - ticks == `T` ⇒ `anchor:'live'`, closure starts at `{C,T,0}`.
2. **No row with `pid == C`** (dead core):
   - no row has `parentPid == C` ⇒ `gone`, `anchor:'dead'`,
     `reason:'no_child'`, zero kills.
   - each row with `parentPid == C` enters the closure iff it opens
     (`TERMINATE|QUERY_LIMITED|SYNCHRONIZE`) and its ticks `>= T` (numeric
     `ulong`, never string); ticks < T ⇒ `unauthorized`/`tick_regression`,
     close handles, zero kills; open code 5 ⇒ `dirty`/`anchor_open_denied`,
     zero kills; open 87 ⇒ §3.4 dead-intermediate rule.
3. **Rule 0 — `corePid == 0`, taken before 1 and 2.** Anchor on `rootPid`.
   The JS wrapper has already enforced freshness: the run must be unexited, or
   its launcher exit observed within 30 s (§5.3). The closure starts with every
   row whose `parentPid == rootPid` (open failures per §3.4). `rootPid` itself
   is never opened or killed; a surviving root row sets `rootPresent:true` ⇒
   `dirty`, `anchor:'root'`, `reason:'root_present'`. `gone` requires
   `!rootPresent` and `reason:'tree_absent'`.
   **Risk, stated:** there is no launch-time tick for `rootPid`, so a root pid
   reused between the synchronous `TerminateProcess` and the snapshot (a few
   ms; the pid cannot be recycled while Node's child handle is open, and libuv
   closes it only after `exit` is emitted) could contribute a stranger's
   children. This path runs only when core capture failed; the alternative is a
   guaranteed deadlock on pause-during-startup.
4. `rootPid` is never opened and never killed (C3). Only `run.core` carries a
   launch-time identity. A `rootPid` row surviving to confirmation keeps
   `rootPresent:true` ⇒ `dirty`, never `gone`.

### 3.4 Closure (BFS) and caps

BFS over one snapshot. For each node `{P,t,depth}` every row with
`parentPid == P` is a candidate:

- open succeeds, ticks `>= t` ⇒ node `{pid,ticks,depth+1}` (handle retained for
  §3.5).
- open succeeds, ticks `< t` ⇒ `unauthorized`/`tick_regression`, close all
  handles, zero kills.
- open fails 87 (vanished since the snapshot) ⇒ **dead intermediate**: keep
  `{pid, parent's t, depth+1}` as a node with **no handle**; its own children
  are still attributed from the same snapshot with bound `t` (its true ticks
  are unknowable). §3.9(1) bounds the residue.
- open fails 5 or any other code ⇒ `dirty`/`anchor_open_denied`, close all
  handles, zero kills.

Caps: closure > 256 nodes or depth > 64 ⇒ `dirty`, `reason:'truncated'`,
close all handles, **kill nothing**. `walked` and the partial `closure` size are
reported. Handles ≤ 256 at any time; all closed on every exit path.

### 3.5 Kill loop with budget accounting (D16)

`Stopwatch sw` starts at `Settle` entry; `elapsedMs = sw.ElapsedMilliseconds`
is reported in every verdict. Deepest-first, ties by pid ascending (deterministic):

per node with a handle:

1. if `sw.ElapsedMilliseconds >= budgetMs` ⇒ stop; return `dirty`,
   `reason:'budget'`, survivors = every closure node not yet handled with its
   ticks.
2. `TerminateProcess(h, 1)`; `WaitForSingleObject(h, max(0, min(500,
   budgetMs − elapsed)))`; `CloseHandle(h)`.
3. `TerminateProcess` failure records `failed:[pid,code]` (5 and 87 included);
   `killed` lists pids whose termination was requested **and** whose wait
   returned `WAIT_OBJECT_0`. Neither list decides the verdict (§3.6).

Nodes without a handle (dead intermediates) are never killed and are never
counted in `killed`.

### 3.6 Confirmation by enumeration

Up to 3 rounds, each: `Sleep(min(150, remaining))`; if remaining ≤ 0 ⇒
`dirty`/`reason:'budget'`; fresh `Snapshot()` (or the injected snapshot of that
round); `rootPresent` = any row with `pid == rootPid` (`false` when `rootPid`
is 0); `absent` = every closure node pid absent. If `absent` and
`!rootPresent` ⇒ `gone`, `reason:'tree_absent'` (or `no_child` if the closure
was empty), `rounds` = completed rounds. Otherwise next round. After round 3 ⇒
`dirty`, `reason:'survivor'` (or `root_present` when only the root survives),
`survivors:[[pid,"ticks"]]` for closure nodes still enumerated (ticks are the
values read at walk time; a node that was a dead intermediate reports the
inherited bound).

Members are compared by pid only: a reused pid is indistinguishable from
survival and fails closed.

### 3.7 Verdict table (no new public strings)

| Verdict | `phase` after stop | Public outcome |
|---|---|---|
| `gone` | `stopped` | pause/dispose complete; restart allowed |
| `dirty` | `unknown` | `stop_unconfirmed` on resume/dispose |
| `unauthorized` | `unknown` | `stop_unconfirmed` |
| `unconfirmed` (JS only: bad input, spawn failure, timeout, bad JSON) | `unknown` | `stop_unconfirmed` |

`unconfirmed` never reaches a caller and is never a new error string.

### 3.8 Budget, spawning, encoded-length guard (D7)

`budgetMs = min(3000, max(500, io.stopTimeoutMs))`. Spawn mirrors
`process-observation.mjs:32-53`:

- `execFile(<SystemRoot>/System32/WindowsPowerShell/v1.0/powershell.exe,
  ['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand', b64],
  { windowsHide:true, shell:false, timeout: budgetMs + 1000, maxBuffer:65536,
    encoding:'utf8', env:{SystemRoot, WINDIR, TEMP:mkdtemp, TMP:mkdtemp,
    PSModulePath} })`
- `mkdtempSync` under `fs.realpathSync.native(os.tmpdir())`, verified with
  realpath before `rmSync` — same as `windowsQuery`.
- Prelude identical to `windowsQuery`. The C# source is rejected when
  `Buffer.byteLength(source) > 11840` or it contains `"\n'@"`. 11840 B is the
  measured ceiling (receipt `0f131ee`): base64(UTF-16LE) of the whole script
  reaches 32764 chars at that size. The predicate is exported as
  `withinEncodedLimit(source)` so unit 12 can test the boundary without
  editing the file.
- **Single file first.** `Snapshot()` + `Settle()` must fit the remaining
  6722 B (11840 − 5118). If the implementation exceeds it, a new revision
  decides the split (a second helper file with its own prelude and its own
  11840 B ceiling); the guard is never relaxed.
- The walk awaits `execFile` directly. **No `setTimeout`, no `bounded`**
  (C1). Rejection (non-zero exit, `ETIMEDOUT`, stderr, oversized stdout) ⇒
  `{ verdict:'unconfirmed' }`. The `execFile` timeout timer is internal and
  gone once the child exits.

### 3.9 Structural limits stated explicitly

PPID walking cannot prove absence of a process whose link to the tree is a dead
pid at depth ≥ 1. Residues, all fail-closed:

1. **Dead intermediate** (now partially mitigated). If a node vanishes between
   snapshot and open (error 87), §3.4 keeps it as a handle-less node and still
   attributes its children from the *same* snapshot, so a `gone` verdict covers
   them. What remains uncovered: a child that vanishes from the snapshot
   entirely because it died before the snapshot, while leaving children that
   are also attributed to that dead pid — those children are still enumerated
   with `parentPid == deadChild`, so they are covered too. The true residue is
   narrower than R3.6's: a process whose PPID chain intermediate was *never*
   observed in any snapshot of the walk. In the pause path the single
   synchronous `TerminateProcess` precedes the first snapshot by milliseconds.
   This is disclosed, not solved; proving it away needs a job object created
   before the launcher forks (§4).
2. **Ordering is not parentage.** `child.ticks >= parent.ticks` rejects a child
   that predates its parent; a live pid reuser at `C` is caught by rule 1
   before any BFS. The residual is a *double* reuse under a dead core, bounded
   by rule 0/JS freshness to seconds and requiring Windows to hand the exact
   pid to a process that both spawns children and exits.
3. **Rule 0 without ticks** (§3.3-3): a rootPid reused between
   `TerminateProcess` and the snapshot cannot be distinguished from the
   launcher. Accepted for the startup-pause case, which otherwise deadlocks.
4. **Pid reuse between snapshot and open** is caught by the tick compare;
   between open and kill it is impossible because `TerminateProcess` acts on
   the retained handle's process object.
5. A reused `rootPid` produces `dirty` at confirmation (`rootPresent`), never a
   kill.

## 4. Alternatives rejected

- **CIM/parent walks.** 0.6 s per call; budget cannot hold. Rejected on
  measurement.
- **`Take` reuse.** Impossible (B1): throws on unopenable rows and at 256
  matches.
- **`OpenProcess`+ticks confirmation.** The prototype showed false survivors;
  terminated-but-referenced objects open successfully.
- **Killing the launcher by pid inside the walk.** No launch-time ticks are
  captured (C3). Rejected.
- **Partial kills on truncation or budget exhaustion.** Rejected: `dirty` with
  zero (further) kills is truthful.
- **New retry loop / timer for the walk.** Rejected: timer pin (C1).
- **A test-only seam in the production JS signature.** Rejected in favor of a
  separate `settleTreeFromRows` export; the production wrapper never forwards
  `rows`, so a production bug cannot inject a snapshot.
- **Job object (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`).** Correct long-term
  architecture (kernel-tracked tree, no orphaned grandchildren), rejected *for
  this revision* because it needs a native launcher shim at spawn time — a
  runtime/packaging change with its own review. Successor design; §3.9
  residues are the price of shipping the walk first.

## 5. `lifecycle.mjs` integration (eight edits; nothing else changes)

Precondition: `kill('SIGTERM')` stays the first statement inside
`if (run && !run.exited)` and stays synchronous (`lifecycle.mjs:455`).

**A. Import (`:8`).** `import { observeCore, hasExited, settleTree } from
'./process-observation.mjs';`

**B. Dependencies (`:103`, `:113`).** `defaults` gains `settleTree` (the
imported function); the function-type check list gains `'settleTree'`. Every
controller constructed with the defaults — production owner
(`windows-admin-owner.mjs:277`), hosted window (`hosted-acceptance-window.mjs:75`),
`device-owner.mjs:338` — therefore gets the real walk without an edit.

**C. Run shape (`:340`).** Add `tree: null, exitedAt: null`.

**D. Exit handler (`:349`).** `run.child.once('exit', () => { run.exited = true;
run.exitedAt = performance.now(); … })` — `performance` is already imported
(`:4`). No `Date.now()` (D4).

**E. `walk` helper (new, inside `openController`).**
```
const walk = async run => {
  try {
    if (!run.core && run.exited &&
        !(Number.isFinite(run.exitedAt) &&
          performance.now() - run.exitedAt <= 30000))
      return { verdict: 'unconfirmed' };
    const tree = await io.settleTree({ rootPid: run.child?.pid ?? 0, core: run.core,
      budgetMs: Math.min(3000, Math.max(500, io.stopTimeoutMs)) });
    return tree && typeof tree === 'object' && typeof tree.verdict === 'string'
      ? tree : { verdict: 'unconfirmed' };
  } catch { return { verdict: 'unconfirmed' }; }
};
```
Freshness applies only when there is no core (rule 0). A run with valid core
ticks walks regardless of age.

**F. Stop path (`:458`–`:465`).** Insert **after** `:458`
(`if (run?.capture) await bounded(run.capture, …)`), **before** `:459`
(`let confirmed = …`) (D3):
```
if (run && process.platform === 'win32' && phase !== 'unknown' && !run.tree)
  run.tree = await walk(run);
```
Then, after `let confirmed = await stopped(run, …)`, add
```
if (!confirmed && run && process.platform === 'win32' && run.tree?.verdict === 'gone')
  confirmed = true;
```
so the core-null `gone` case does not spin to the deadline. The polling loop is
unchanged (it only runs when still unconfirmed). Final line (D2):
```
phase = (process.platform === 'win32' && run
  ? run.tree?.verdict === 'gone'
  : confirmed) ? 'stopped' : 'unknown';
```

**G. `status()` (`:271`).** Recompute must respect the tree, or a core-null
`stopped` flips to `unknown`/`failed` on the next poll:
```
const settled = process.platform === 'win32' && run.tree
  ? run.tree.verdict === 'gone' : confirmed;
phase = settled ? (paused || quiescing ? 'stopped' : 'failed') : 'unknown'; ready = false;
```

**H. `connect` gate (`:320`).**
```
if (current && process.platform === 'win32' && !current.tree)
  current.tree = await walk(current);
if (current && !(process.platform === 'win32'
  ? current.tree?.verdict === 'gone'
  : await stopped(current))) fail('stop_unconfirmed');
```
This gate also covers crash restart (C6): `scheduleRestart` reaches
`connect(attempt, …, true)` at `:396`. A launcher that crashed on its own
cannot be replaced over surviving children; a failed walk leaves `phase`
`failed` via the existing catch at `:397`.

**I. `closeRuntime` gate (`:495`).**
```
if (current && !(process.platform === 'win32'
  ? current.tree?.verdict === 'gone'
  : await stopped(current))) fail('stop_unconfirmed');
```
`beginQuiesce()` has already walked; this is a re-read. Tree memoization makes
"one walk per run" true: only `stopOwnedRuntime` and `connect`-for-an-untreed
run can assign `run.tree`, and both check `!run.tree` first. A stale run
reopened in a later process walks afresh because `run` is a new object.

**No other edits.** `monitor()` (`:403-422`), `stopped()` (`:253-262`), the
intent/pause/lease paths, and the public snapshot are unchanged.

### 5.1 Timer accounting (C1)

On the pause path the only `setTimeout` is `bounded(run.exit, …)`; the walk is a
direct `await` of `execFile`; `bounded(run.capture, …)` settles and clears
before the walk. `lifecycle.test.mjs:567` (`timers.length === 1`) holds with a
synchronous `settleTree` stub. The real path's `execFile` timeout timer exists
only while the helper process exists.

### 5.2 Latency

Pause worst case: `stopTimeoutMs` for signal/exit/capture, then one walk of
≈0.7 s `Add-Type` + ≤`budgetMs` (3000) settle, plus the `execFile` margin
(1000) if it times out. Production `stopTimeoutMs = 5000` ⇒ bounded ≈9 s on a
pathological stop, ≈1–2 s typical. Test configs keep `stopTimeoutMs: 30`/`80`
and a synchronous stub, so unit latency is unchanged.

## 6. Tests and acceptance

### 6.1 Fixture stubs (complete inventory, D10/D17/D18)

Rule: every test fixture that injects `spawn` or `observeCore` also injects a
deterministic `settleTree` (default `async () => ({verdict:'gone'})`, per-test
overridable). Fixtures that spawn real processes and assert real stop behavior
keep the production default. Enumerated by `grep 'openController('`:

| Site | Kind | Action |
|---|---|---|
| `lifecycle.test.mjs:85` | fixture services | stub |
| `tunnel-supervision.test.mjs:46-50` / `:69` | fixture services | stub |
| `tunnel-supervision.test.mjs:317-333` | generated probe controller | stub in probe source |
| `tunnel-supervision.test.mjs:371-375` | real-launcher test | **keep real** (also asserts stop) |
| `windows-admin-owner.test.mjs:44, 205, 638, 746, 825` | fake owners | stub |
| `windows-admin-owner.test.mjs:697-709` | fake child pid `1234` | stub |
| `device-owner.test.mjs:383` | fake children | stub |
| `device-server.test.mjs:252` | real controller, fake spawn | stub |
| `tests/browser-existing-control-native-tests.mjs:386-389` | fake pids `12345` | stub |
| `tests/windows-browser-native-startup-tests.mjs:421` | fake spawn | stub |
| `tests/windows-owner-recovery-fixture.mjs:63` | wrapper | stub at wrapper |
| `hosted-acceptance-window.mjs:75` | production code | **no change** (real default) |
| `windows-admin-owner.mjs:277`, `device-owner.mjs:338` | production | **no change** |
| `tests/hosted-windows-exact-acceptance.mjs:81, 110` | real acceptance | **no change** |

Assertions added to `lifecycle.test.mjs`: the stub is called once per stop,
receives `rootPid === fakeChild.pid` (or `0`), `core === run.core`, `budgetMs ∈
[500,3000]`; the 80 ms fixture's clamp evaluates to 500 (§5.3 E) without any
JS deadline firing; `Date.now` thrower test (`:679-684`) still passes because
the walk and handler use `performance.now()`.

### 6.2 Unit harness (D12)

New file `native/desktop-commander/windows-process-settle.test.mjs` (skipped
off win32). Imports `settleTree`, `settleTreeFromRows`, `withinEncodedLimit`,
and spawns real children for real cases. Unit 10 lives here as a PowerShell
sub-case that opens a handle, terminates, and calls `Snapshot()` while the
handle is open.

| # | Case | Input |
|---|---|---|
| 1 | live chain root→core→child→grandchild: deepest-first kills, `gone`, never `rootPid` | real |
| 2 | dead core with live children: rule 2, `gone` | real |
| 3 | dead core, no children: `gone`/`no_child`, zero kills | real |
| 4 | row at `C` with different ticks: `unauthorized`/`tick_mismatch` | injected |
| 5 | `core === null`, fresh `rootPid`: rule 0, kills children, `gone` only after `!rootPresent` | real |
| 6 | child ticks < parent: `unauthorized`/`tick_regression` | injected |
| 7 | closure > 256: `dirty`/`truncated`, zero kills | injected |
| 8 | closure member unopenable (pid 4 System, open 5): `dirty`/`anchor_open_denied` | injected |
| 9 | member still enumerated after 3 rounds: `dirty`/`survivor`, `rounds:3`, ticks strings | injected multi-snapshot |
| 10 | killed process absent from `Snapshot()` while the killer's handle is still open | real PowerShell |
| 11 | JS guards: `settleTree({rootPid:0, core:null})`, malformed core ⇒ `unconfirmed`; `fs.mkdtempSync` patched to throw is never called | in-process |
| 12 | `withinEncodedLimit`: 11840 B passes, 11841 B rejected; real `.cs` passes | in-process |
| 13 | real FILETIMEs (>2^53) survive round-trip unchanged; injected ±1 tick changes the verdict | real + injected |

### 6.3 Observed acceptance (this host, receipts under `docs/receipts/`)

1. `node --test native/desktop-commander/lifecycle.test.mjs` — 47/47 plus the
   stub assertions.
2. `node --test` on `tunnel-supervision.test.mjs`, `windows-admin-owner.test.mjs`,
   `hosted-acceptance-window.test.mjs`, `device-owner.test.mjs`,
   `device-server.test.mjs`, `windows-process-settle.test.mjs`,
   `tests/browser-existing-control-native-tests.mjs`,
   `tests/windows-browser-native-startup-tests.mjs` — all pass; compare against
   §0's baseline receipt.
3. Live device tree: spawn real launcher+core+child, `pause()`, verify all
   descendants absent by an external toolhelp32 probe, `phase:'stopped'`.
4. Dead-root: kill launcher externally, `pause()` ⇒ `gone`; restart allowed
   only after children are gone.
5. Failure drill: long-lived child inside a process tree the walk classifies
   `failed[5]` and still present ⇒ `pause()` ends `unknown`, `reconnect()`
   fails `stop_unconfirmed`, no restart.

## 7. Failure-mode mapping (public surface unchanged)

| Condition | Internal | Public |
|---|---|---|
| walk spawn fails / times out / bad JSON | `unconfirmed` → `unknown` | `stop_unconfirmed` on resume/dispose; pause resolves `runtime:'unknown'` |
| `dirty` / `unauthorized` | `unknown` | `stop_unconfirmed` |
| non-win32 | unchanged | unchanged |

## 8. Decision ledger

### 8.1 Own finding

- **B1 (Take reuse impossible).** Accepted. `Snapshot()` (entries only) + lazy
  open for closure members; caps produce `dirty`, never an aborted walk.

### 8.2 R3.6 cold comprehension (18 findings)

- **1 (gates still conjunctive with `stopped()`).** Accepted; this is D1. The
  gates now read the tree verdict; `stopped()` is untouched.
- **2 (`run === null` ⇒ unknown).** Accepted; D2. Phase formula treats a null
  run as settled, and `status()` respects the tree.
- **3 (insertion point impossible).** Accepted; D3. The walk is inserted
  between `:458` and `:459`, after capture settles.
- **4 (`Date.now` breaks the wall-clock test).** Accepted; D4. `performance.now`
  end to end; the thrower test passes.
- **5 (undefined `reason`/`anchor`).** Accepted; D5. §3.2 fixes both.
- **6 ("one walk" prose).** Accepted; D6. Memoized tree; only untreed runs walk.
- **7 (12288 B arithmetic).** Accepted; D7. Measured ceiling 11840 B adopted.
- **8 (wrong test citations).** Accepted; D8. Real sites `:46-50`, `:317-333`,
  `:371-375`.
- **9 (C8 wording; freshness scope).** Accepted; D9. RootPid attribution is
  rule 0 only; freshness only when `core == null`.
- **10 (three vs five fixtures).** Accepted; D10. §6.1 is the grep-derived
  inventory (thirteen sites, three of them production/no-change).
- **11 (`core == null` encoding).** Accepted; D11. `0` sentinels; rootPid is
  read only by rule 0 and by `rootPresent`.
- **12 (no seam, no harness).** Accepted; D12. `settleTreeFromRows` +
  §6.2 table naming the harness and each unit's input class.
- **13 (`walk` can reject / return `undefined`).** Accepted; D13. Whole body in
  `try` and an explicit object check.
- **14 (C5 wording stale).** Accepted; D14. §1 C5 restated with the `:464`
  recompute.
- **15 (cross-reference collisions).** Accepted; D15. §3 headings renamed.
- **16 (unaccounted waits).** Accepted; D16. Stopwatch + remaining-budget
  wait + budget-exhaustion `dirty`.
- **17 (hosted-acceptance stub contradiction).** Accepted; D17. No stub in
  production wiring; §6.1 marks it no-change.
- **18 (cite and clamp wording).** Accepted; D18. Corrected.

### 8.3 R3.5 comprehension ledger (retained)

- **1 timer double count** → no `bounded`; direct await (C1).
- **2 closed handle in confirm** → handle wait is a hint; enumeration decides.
- **3 unanchored launcher kill** → helper never opens/kills `rootPid`.
- **4 failed pid never confirmed** → confirmation spans the closure; `failed`
  is diagnostic.
- **5 `:449-455` vs `signal_failed`** → `phase !== 'unknown'` guard (§1 C5).
- **6 `core === null` branch** → superseded by rule 0.
- **7 rule precedence** → rule 1 precedes rule 2.
- **8 Take cannot snapshot** → B1.
- **9 string compare / truncation** → numeric ticks; truncation ⇒ `dirty`.
- **10 missing fixtures** → §6.1 (now thirteen sites, D10).
- **11 `run.tree === null` fail-open** → gate walks and requires `gone`.
- **12 spawn spec incomplete** → §3.8 mirrors `windowsQuery`.
- **13 dispose cannot complete** → intended fail-closed; recovery is a fresh
  process start.
- **14 err 87** → `failed` in kill; dead-intermediate node in walk (§3.4).
- **15 `unconfirmed` key set** → JS-only.
- **16 SHA-1 label** → raw `sha1sum`.
- **17 tautology** → anchor is the core-row match only.
- **18 budget unmeasured** → §2.1; CIM prototype is not the product path.

### 8.4 R3.5 criticism ledger (retained)

1 circular launcher identity → helper never touches `rootPid` (C3).
2 `bounded`/signal → no `bounded`; `walk` always returns an object.
3 stale run/reuse window → rule 0 only + 30 s gate; §3.9(2).
4 grandchild under dead intermediate → §3.4 handle-less nodes narrow it;
   residual disclosed; job object successor; user decision §10(2).
5 ordering is not parentage → rule 1 + retained handles; §3.9(2).
6 Take cannot feed BFS → B1.
7 `core === null` stuck device → rule 0.
8 budget vs fixture values → no JS deadline; clamp evaluates to 500; stub is
   synchronous.
9 un-stubbed suites → §6.1, D10.
10 citation errors → not applicable to R3.7 text.
11 ticks > MAX_SAFE_INTEGER → decimal strings end to end; unit 13.

## 9. Withdrawals

From R3.6: the "after `:454-456`, before `:456`" insertion; `Date.now()`
freshness; the 12288 B ceiling; "one walk per pause" as an unconditional claim;
"all three/five fixture sites"; "R3.6 removes rootPid attribution entirely";
`settleTree({rootPid})` rejecting `undefined` without defining rule 0's
sentinel; unaccounted kill waits.

From R3.5 (retained): reuse of `Take`/`Read`; `bounded` around the walk; "keep
`:449-455` byte-for-byte"; launcher kill under the walk's proof;
`failed[code:5]` as a verdict; `run.tree === null` ⇒ allowed; caps throwing;
git blob ids labeled SHA-1.

## 10. Open items before implementation

1. **Fresh readiness review** over R3.7, the R3.6 comprehension report, and the
   R3.6 criticism report, against the §0 frozen inputs. Implementation is
   blocked until READY. Past verdicts are not carried forward.
2. **Decision for the user (structural residue).** §3.9(1) discloses what PPID
   walking cannot prove. The only complete fix is the job-object launcher
   (§4). Choose: (a) accept the walk now, residue disclosed, job object as
   successor, or (b) defer this pause fix until the job-object shim is
   designed. Without an explicit choice, implementation does not start.
3. **§3.8 ceiling**: single file first, measured guard 11840 B. If
   `Snapshot()`+`Settle()` do not fit, a new revision decides the split; the
   guard is never relaxed. Re-measure after implementation with the receipt
   method and record the actual encoded length.
4. **Phase 0 §2.2 real-tunnel snapshot** remains a separate mandatory gate
   requiring the user's confirmation to start the tunnel; unaffected by this
   revision.