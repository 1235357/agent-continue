# v3.5.1 — Pause Tree Termination, Revision 3.11

Status: frozen candidate, not implemented. Supersedes R3.10.
R3.10's round returned three NOT READY verdicts; those verdicts are not
inherited, and R3.10 is not an input to this revision. R3.8 is withdrawn.
R3.7 text is normative only where §0.2 says so.

Audience: the implementer of `windows-process-settle.cs`, `process-settle.mjs`,
the `lifecycle.mjs` edits, and the build-registration edits.

---

## 0. Authority and inputs

### 0.1 Review inputs

The git commit that adds `docs/reviews/2026-11-28-v3.5.1-r3.11-freeze-manifest.json`
is the freeze. The manifest lists the SHA-256 of every file below, as read.
Anything not listed is not an input. Prior design revisions and review reports
are not inputs and must not be given to reviewers.

| # | Path |
|---|---|
| 1 | `docs/DESIGN-v3.5.1-PAUSE-TREE-TERMINATION-R3.7.md` |
| 2 | `docs/DESIGN-v3.5.1-PAUSE-TREE-TERMINATION-R3.11.md` (this file) |
| 3 | `native/desktop-commander/lifecycle.mjs` |
| 4 | `native/desktop-commander/lifecycle.test.mjs` |
| 5 | `native/desktop-commander/process-observation.mjs` |
| 6 | `native/desktop-commander/process-observation.test.mjs` |
| 7 | `native/desktop-commander/windows-process-query.cs` |
| 8 | `native/desktop-commander/windows-admin-owner.mjs` |
| 9 | `native/desktop-commander/tunnel.test.mjs` |
| 10 | `native/bootstrap/payload-layout.mjs` |
| 11 | `native/bootstrap/bootstrap.mjs` |
| 12 | `scripts/Stage-WindowsAdministratorBundle.ps1` |
| 13 | `docs/RUNTIME-ACCEPTANCE.md` |
| 14 | `docs/receipts/2026-11-28-encoded-ceiling-probe.md` |
| 15 | `docs/receipts/2026-11-28-treekill-prototype.md` |
| 16 | `docs/receipts/2026-11-28-deadroot-and-exit-probe.md` |
| 17 | `docs/receipts/2026-11-28-pause-tree-run3.md` |
| 18 | `docs/receipts/2026-11-28-absence-while-handle-open-probe.md` |
| 19 | `docs/receipts/2026-11-28-toolhelp32-pid4-probe.md` |
| 20 | `docs/receipts/2026-11-28-settle-prototype-path-probe.md` |

Additional repository files that the implementer must read but that are not
frozen inputs: `native/bootstrap/Prepare-ReleaseNative.ps1`,
`native/bootstrap/packed.test.mjs`, `native/bootstrap/bootstrap.test.mjs`,
`native/bootstrap/native-launcher.test.mjs`,
`native/bootstrap/package.json`, `scripts/build-windows-administrator-bundle.mjs`,
`scripts/prepare-npm-payload.mjs`, `tests/npm-package-tests.mjs`,
`tests/windows-npm-release-tests.mjs`,
`tests/windows-admin-guided-install-tests.ps1`,
`native/desktop-commander/device-owner.test.mjs`,
`native/desktop-commander/device-server.test.mjs`,
`native/desktop-commander/windows-admin-owner.test.mjs`,
`native/desktop-commander/tunnel-supervision.test.mjs`,
`native/desktop-commander/runtime-acceptance.mjs`. Their content is described
here only by the line numbers verified against the working tree at freeze time;
if the implementer finds a different number, the design is stale and must be
revised.

### 0.2 What is normative

R3.11 restates the whole contract. R3.7 is normative for exactly two things
and nothing else:

1. §0 (terminology: launcher, core, prepared process) — as restated in §3.1.
2. §4 requirement "Pause must not leave a live descendant of the launcher"
   — as restated in §3.2.

Every other R3.7 clause (including §3.3, §3.5–§3.8, §5 A–I and §3.9(1)) is
superseded. If an implementer needs a rule, it must be in this file; a rule
found only in R3.7 is not in force.

---

## 1. Findings ledger

Rows A1–A18 are the reconciled R3.10-round findings
(`docs/reviews/2026-11-28-v3.5.1-r3.10-round.md`); C-rows are carried from
earlier rounds because R3.11 restates their resolution. "Withdrawn" means the
claim is removed, not repaired.

| Finding | Resolution |
|---|---|
| A1 `status()` rewrites `dirty` to `stopped` | §5.4: `status()` is edited; its `phase` uses the tree verdict |
| A2 anchor demanded a core row that is normally absent | §3.6: absence is the expected post-exit state; only wrong ticks fail |
| A3 gates unreachable with `corePid: null` | §5.5/§5.6/§5.7 gate on `run.exited`; §3.1 states the walk precondition |
| A4 `treeGone(null)` dereference | §5.3: `treeOK(null)` is true, so the first-ever pause is unchanged |
| A5 registration inventory incomplete | §6.5: twelve sites, each with its exact edit; `packed.test.mjs` is edited |
| A6 `RUNTIME_FILES` order is load-bearing | §6.5: sorted insertion positions are given explicitly |
| A7 run-literal quote was wrong | §5.2 quotes `:340-341` verbatim, including `healthFile`, and adds one key |
| A8 no per-candidate budget check | §3.8 + §4.6: remaining budget checked before each kill and each wait |
| A9 simulate could not express kills | §4.5: per-round `kills` map; cases 2, 7, 9, 10, 11, 16 are expressible |
| A10 unattested rows had no verdict | §3.4 lists all live attributed rows in `survivors`; §3.9 has no unattested `failed` error |
| A11 `wait_timeout` called a failure | §3.5/§3.10: it is "not signalled", recorded as diagnostics only |
| A12 memoized non-`gone` wedged the lease | §5.9: pause/status memoize; close re-walks, so a transient failure heals |
| A13 crash-restart site could not exist | §3.11: the claim narrows to an in-process restart after launcher exit |
| A14 bare `powershell.exe` with inherited env | §4.3: absolute path, stripped environment, private temp |
| A15 `settle()` returned bare `null` | §4.7: typed `{status: 'unsupported'|'ok'|'error'}` |
| A16 `io` key missing from defaults/type check | §5.8: both edited; unknown keys still throw |
| A17 self-referential completeness check | §6.5: the table replaces the grep |
| A18 stale pins | §7.3: every pin re-read at freeze time |
| A19 child of a killed pid trusted without ticks | §3.3: `signalledTicks` and a ticks comparison are required |
| A20 anchor compared `executable`, which §3.1's row shape does not carry | §3.6/§4.4/§4.7/§5.3: the anchor is ticks-only; `coreExecutable` is removed everywhere |
| A21 naive connect-gate placement walked a run that was never stopped | §5.5: the block is inserted after `:320-321`, which is reached only when `current` is absent or already exited |
| A22 a capped snapshot was both "incomplete → null" and `claimed` | §3.1/§3.2/§3.7: well-formed ≠ uncapped; a capped snapshot is returned but never `completed`, so a hidden root cannot read `gone` |
| A23 the precedence ladder contradicted §4.6's step order | §4.6: the steps follow the ladder (anchor → cap → root), and §3.9 states that evaluation order is the ladder |
| C1–C20, R1–R11, B1–B7, M1–M11, m1–m8 | as resolved by R3.10 §1, except where a row above changes it; in particular R3.10 §5.7 ("status unchanged") and R3.10 §6.5 site 6 are withdrawn |

---

## 2. Problem

`lifecycle.mjs` decides a paused runtime is stopped when the *core* has exited.
If the core spawned children (a shell, a git hook, a long-lived `ssh`), those
children survive the pause. In W2 (no job object) nothing else terminates them.
The consequence the user sees: pause, then the machine still listens, still
holds the tunnel, still writes; a second connect then refuses
(`controller_owned`) because the lease survived.

R3.11 adds one thing: before `lifecycle.mjs` may report `stopped`, it must
obtain a verdict that the *whole tree* under the launcher is absent, or refuse
to report stopped — in `status()` as well as in the stop paths, because the
poll is what the extension actually reads.

## 3. Contract

### 3.1 Terms

- **launcher**: the process `lifecycle.mjs` spawns (`run.child`); `rootPid =
  run.child.pid`.
- **core**: the child that owns the tunnel (`run.core`), identified by
  `{pid, startTime, executable}` (`process-observation.mjs:97,132`).
  `startTime` is decimal 100-ns FILETIME ticks, produced by
  `windows-process-query.cs:54` (`created.ToString(CultureInfo.InvariantCulture)`).
- **row**: `{ pid, parentPid, ticks, state }`. `state ∈ { ok, unattested }`.
  `ticks` is the same decimal string encoding as `startTime`; it is `"0"` if and
  only if `state == unattested` (the process could not be opened).
- **snapshot `S`**: the rows collected by one `CreateToolhelp32Snapshot` walk.
  The walk is **well-formed** iff it ended with `ERROR_NO_MORE_FILES`, saw no
  other OS error and saw a row with `pid == 4`; a walk that is not well-formed
  is a failed round (`snapshot_failed`, §3.10) and has no rows to evaluate. A
  well-formed snapshot that hit any cap (§3.7) is **capped**; a capped snapshot
  is still reported, but `completed(S)` is false for it, because a truncated
  table can hide the root row and a hidden root row must never read as `gone`.
- **attributed set `A(S, seeds)`**: computed in §3.3.
- **kill candidate**: `pid ∈ A(S, seeds)`, `pid ∉ {rootPid}`,
  `state == ok`, and `ticks ≠ "0"`.
- **walk precondition**: `rootPid` is a positive safe integer, and the caller
  passes `run.exited === true`. A run with no observed core has `corePid = null`
  and is still walkable; `stopped()` is what refuses such a run, and the gates
  are keyed on `run.exited`, not on `stopped()` (§5.5–§5.7).

### 3.2 `completed(S)` — seven clauses

`completed` is true for a well-formed, uncapped snapshot `S` iff all seven hold:

1. `S` is well-formed and not capped (§3.1, §3.7).
2. No row has `pid == rootPid`.
3. No row has `parentPid == rootPid`.
4. `A(S, seeds) = ∅`.
5. `corePid` is `null`, or no row has `pid == corePid`.
6. No cap fired in any round (§3.7).
7. Every round that issued a kill has a well-formed snapshot after it, i.e. the
   walk never returns a verdict from a snapshot that precedes its last kill.

Clause 3 is redundant with 4 when `rootPid` is a seed, and duplicated
deliberately: it is the cheapest check and the one a reviewer can audit by eye.
Clause 6 cannot fail on a snapshot the walk actually reaches — a capped round
stops the walk at §4.6 step 5 — but it is the second lock on the same door,
because `gone` is the one verdict that releases the lease. Clause 5 is the one
that makes "the core exited" mean "the core is gone": the core's own pid must
not be live in the deciding snapshot either.

`gone ⇔ completed`. There is no other way to produce `gone`.

### 3.3 Attribution

Seeds for round *r*:

```
seeds_r = { rootPid } ∪ { corePid, if the anchor check §3.6 passed }
                    ∪ { every pid this walk signalled in rounds < r }
```

Each seed pid carries an optional expected start time:
`signalledTicks[p]` is set when the walk signals `p` and is the `ticks` of `p`'s
row in the snapshot that authorised the kill. `rootPid` has no
`signalledTicks` entry, because the launcher's row may already be gone when the
first snapshot is taken.

Walk the table breadth first, depth ≤ 64. A row is **attributed** iff it is
reachable by one of these rules:

- **Direct child of the root** (`row.parentPid == rootPid`): attributed, no
  ticks required. `parentPid` is fixed at process creation, so it survives the
  root row's disappearance.
- **Direct child of an anchor-verified core** (`row.parentPid == corePid`, and
  §3.6 verified the core's ticks in S0): attributed, no ticks required. The
  anchor is what makes this safe: the core's row was present in S0 and matched
  `coreTicks`, so the parent identity is proven, unlike the root's.
- **Child of a signalled pid** (`row.parentPid == p`, `p ∈ signalledTicks`):
  attributed iff `row.state == ok` and `row.ticks ≥ signalledTicks[p]`. This is
  the A19 tightening: a pid we killed a moment ago must not make a stranger's
  child attributable merely by having had its number reused.
- **Deeper row**: attributed iff its parent is attributed, both ticks are
  attested, and `child.ticks ≥ parent.ticks`.
- **Unattested row** (`state == unattested`): attributed only by the
  direct-child-of-root rule. It is never a kill candidate, and no descendant of
  it is attributed.

Residues, stated rather than hidden:

- **R-1**: a grandchild whose intermediate died before the first snapshot has a
  `parentPid` that is in no seed set, so it is unattributed. It can be live
  when the verdict is `gone`.
- **R-2**: a grandchild that is unattested is unattributed, for the same reason.
- **R-3**: a recycled `rootPid` owned by a stranger makes clause 2 fire
  (`dirty/root_present`, zero kills) — safe. A recycled `rootPid` that is *free*,
  with a stranger's children parented to it, is killed. §3.11 states the bound.
- **R-4**: a direct child of the launcher that cannot be opened
  (`state == unattested`) never gets killed, so the pause can end `dirty`
  permanently. That is the fail-closed direction and is repaired per §6.4.

### 3.4 `survivors` — one definition

```
survivors = sorted pids r such that r ∈ A(S, seeds), r ≠ rootPid
```

where `S` is the deciding snapshot — the last well-formed snapshot taken.
`survivors` therefore includes live rows whether or not they were kill
candidates. `rootPid` is never in `survivors`. Killed pids are not in
`survivors` unless they are still present in the deciding snapshot. There is no
second definition.

This resolves A10: an unattested direct child is reported in `survivors` and
drives `root_child_present`, instead of having no representable state.

### 3.5 `failed` — diagnostics only

`failed` is an array of `{ pid, error }`, `error ∈ {access_denied,
identity_changed, wait_timeout}`. Entries record kills that were **attempted** and
did not demonstrably succeed.

`failed` never changes a verdict: a `gone` snapshot with
`failed = [{pid, identity_changed}]` is still `gone`. The pid's absence in the
confirming snapshot is the only fact that counts. `wait_timeout` is recorded as
diagnostics under exactly the rule of
`docs/receipts/2026-11-28-absence-while-handle-open-probe.md:47-49`: a nonzero
wait code means "not signalled", never a failure and never an absence, so it
cannot by itself produce `survivor` or `failed` in any other sense.

`requests` counts `TerminateProcess` calls; `kills` counts those followed by
`WAIT_OBJECT_0`. The invariant `kills + failed.length == requests` holds.

### 3.6 Anchor validation

The anchor exists to catch pid reuse, not to require the core to be alive.

If `corePid` is not `null` and the first snapshot contains a row with
`pid == corePid`, then that row must satisfy `ticks == coreTicks`; otherwise the
verdict is `unconfirmed/anchor_invalid` with **zero kills** and `rounds = 1`.

Ticks are the whole test because they are already the identity `lifecycle.mjs`
relies on: `hasExited` compares `startTime` strings (`process-observation.mjs:140`),
and both values are the raw `GetProcessTimes` creation FILETIME rendered by
`created.ToString(CultureInfo.InvariantCulture)` (`windows-process-query.cs:54`).
A recycled pid is created later, so its ticks differ; that is the case the
anchor exists to catch. The executable is deliberately not compared: it adds
nothing once exact creation ticks match, and a row that cannot be opened is
`unattested` and carries no image path to compare.

If the first snapshot contains no row with `pid == corePid`, the anchor check
**passes**. This is the normal case: the walk runs after the core's exit was
confirmed, so the core row is expected to be absent. An absent row is not
evidence of reuse; a present row with different ticks is. A capped snapshot is
truncated, so a live core row can also be missing from it; the anchor then
passes vacuously and §4.6 step 5 reports `claimed` before any kill.

If `corePid` is `null`, no anchor check runs and the seeds are `{ rootPid }`.

Consequence, stated so it is not rediscovered as a bug: a clean pause with a
core that exited returns `gone/tree_absent` or `gone/settled`, never
`anchor_invalid`.

### 3.7 Caps

| cap | value | on hit |
|---|---|---|
| table rows | 2048 | `unconfirmed/claimed`, zero further kills |
| attributed set | 256 | `unconfirmed/claimed`, zero further kills |
| attributed depth | 64 | `unconfirmed/claimed` |
| root children | 128 | `unconfirmed/claimed` |

A cap is fail-closed: the round stops with `claimed`, the lease is retained and
the machine must be repaired by hand (§6.4). A cap is never `snapshot_failed`:
the table was readable, the walk simply refuses to evaluate something that
large. Collecting stops after `maxRows + 1` rows; the walk keeps scanning to
the end so that the pid-4 check and the `ERROR_NO_MORE_FILES` check still mean
what §3.1 says. This is a cost, not a benefit. The caps exist so that a hostile or
runaway machine cannot make the walk kill an arbitrary subset; whether the
values are high enough is a question for §7.4 item 9, not a claim.

### 3.8 Budget

`budgetMs = clamp(io.stopTimeoutMs, 1250, 3000)`, computed in JS and passed in
the request.

The walk runs inside a single PowerShell invocation, measures its own elapsed
time with a `Stopwatch`, and takes at most **four** snapshots. Before each kill
and before each wait it recomputes `remaining = budgetMs − elapsed`:

- if `remaining < 150`: stop the loop immediately (no further kill, no further
  snapshot) and report with `reason = 'budget'`;
- otherwise the wait for a single pid is `min(500, remaining − 100)` ms.

This is the A8 fix. No candidate can make the loop overrun by more than one
wait, and a large candidate set does not multiply an unchecked 500 ms.

The JS layer's exec timeout is `budgetMs + 5000`; a timeout there is
`{status: 'error'}` and the caller substitutes `unconfirmed/snapshot_failed`.

`elapsedMs` is the helper's own measurement and is reported. No claim is made
here about how long a round takes: `docs/receipts/2026-11-28-settle-prototype-path-probe.md`
records one `Add-Type -Path` compile and
`docs/receipts/2026-11-28-treekill-prototype.md` records one walk. R3.11 keeps
the floor at 1250 ms and requires §7.4 item 9 to record the observed worst case;
if the observed worst case exceeds 1250 ms the floor is raised by a new
revision, not by an implementer's choice.

### 3.9 Output: twelve fields

```
verdict     'gone' | 'dirty' | 'unconfirmed'
reason      'tree_absent' | 'settled' | 'root_present' | 'root_child_present'
          | 'survivor' | 'budget' | 'snapshot_failed' | 'anchor_invalid' | 'claimed'
rootPresent boolean          -- a row with pid == rootPid exists in the deciding snapshot
rootChildren integer         -- rows with parentPid == rootPid in the deciding snapshot
kills       integer          -- kills that reached WAIT_OBJECT_0
requests    integer          -- TerminateProcess calls; kills + failed.length == requests
survivors   integer[]        -- §3.4, over the deciding snapshot
failed      {pid, error}[]   -- §3.5, diagnostics only
rounds      integer          -- snapshot attempts, including a failed attempt
capped      boolean
budgetMs    integer
elapsedMs   integer
```

Twelve fields, closed set, no nesting beyond the two arrays. A reader can
compute the verdict from the other eleven.

Reason → verdict:

| reason | verdict |
|---|---|
| `tree_absent` | gone (completed with `kills == 0`) |
| `settled` | gone (completed with `kills > 0`) |
| `root_present` | dirty |
| `root_child_present` | dirty |
| `survivor` | dirty |
| `budget` | dirty |
| `snapshot_failed` | unconfirmed |
| `anchor_invalid` | unconfirmed |
| `claimed` | unconfirmed |

Precedence, highest first. §4.6 evaluates in exactly this order, so the order is
a property of the walk rather than a post-hoc sort over collected facts:
`snapshot_failed` > `anchor_invalid` > `claimed` > `root_present` >
`root_child_present` > `budget` > `survivor` > gone.

`budget` means: the loop stopped on the clock (§3.8) after at least one
well-formed snapshot, and no snapshot satisfied `completed` before that.
`survivor` means: the loop terminated for a reason other than the clock
(completed rounds or the four-snapshot limit) and live attributed rows remain.
`budget` and `survivor` are mutually exclusive by construction; the ladder
lists both so that a reader does not have to reconstruct that. `budget`
outranks a stale `survivor` reading because a clock stop leaves the last
snapshot's rows possibly stale; `root_present` and `root_child_present` outrank
both because they are structural facts about the deciding snapshot. `survivors`
is populated in both `budget` and `survivor` cases from the deciding snapshot.

When no well-formed snapshot exists (`snapshot_failed`), `rootPresent` is
false, `rootChildren` is 0, `survivors` and `failed` are empty, and `rounds`
counts the failed attempt. `anchor_invalid` and `claimed` still report
`rootPresent`, `rootChildren` and `survivors` from the last well-formed
snapshot, because those facts were observed before the walk stopped.

### 3.10 Failure table

| condition | detected by | layer | output |
|---|---|---|---|
| Not win32 | `settle()` wrapper | JS | `{status: 'unsupported'}`; the caller does not gate |
| `rootPid` not a positive safe integer | `walk()` | JS | `zeroSettle('anchor_invalid')`, `rounds 0`, no spawn |
| helper `.cs` or `powershell.exe` missing | `settle()` wrapper | JS | `{status: 'error'}` → `snapshot_failed` |
| helper compile fails | `Add-Type` throw | C# | exit 2, stderr only → `snapshot_failed` |
| pid 4 missing from a snapshot | C# | C# | exit 0, `unconfirmed/snapshot_failed`, `rounds` counts the attempt |
| `CreateToolhelp32Snapshot` fails | C# | C# | same |
| table rows exceed 2048 | C# | C# | exit 0, `unconfirmed/claimed` |
| `OpenProcess` denied for a row | C# | C# | row `state: unattested` |
| `TerminateProcess` denied | C# | C# | `failed{access_denied}` |
| identity changed at kill time | C# re-reads `GetProcessTimes` on the held handle | C# | `failed{identity_changed}`, skip |
| `WaitForSingleObject` returns `WAIT_TIMEOUT` | C# | C# | `failed{wait_timeout}`, row stays live |
| JS exec timeout | `bounded()` | JS | `{status: 'error'}` → `snapshot_failed` |
| stdout is not one twelve-field object | `settle()` wrapper | JS | `{status: 'error'}` → `snapshot_failed` |

Exit code 0 always carries a full twelve-field object. Exit code 2 carries no
object and stderr is diagnostic only (truncated to 2,000 characters before
logging). Any other exit code is treated as 2.

### 3.11 Freshness invariant

The walk runs only when `run.exited === true`, from four sites: `status()`
(§5.4), the connect gate (§5.5), `stopOwnedRuntime` (§5.6) and `closeRuntime`
(§5.7). In every case the launcher's exit was observed by this process in this
session, and `run.core` was observed by this process in this session.

The claim is bounded to that: the walk never runs on pids loaded from disk and
never runs during startup before a pause. A **process crash** leaves no
in-memory run to walk — nothing about a run is persisted — so this revision does
not claim crash recovery; `§6.4` governs it. What §5.5 covers is an in-process
restart after the launcher exited, where `current` still exists.

There is no timestamp and no staleness window to bound. If a future revision
wants to walk persisted pids, it must add a timestamp and a bound; R3.11 does
not.

Pid-reuse exposure (R-3): between the launcher's confirmed exit and the first
snapshot, Windows could in principle reuse `rootPid`. The window is one snapshot
interval (the prototype's walk is well under one second) and Windows reuses pids
only after wraparound, so the exposure is treated as residue R-3 rather than
bounded by a mechanism. A reused-and-live `rootPid` is caught by clause 2 and
produces zero kills.

---

## 4. Helper

### 4.1 Files

Two new payload files:

- `native/desktop-commander/windows-process-settle.cs`
- `native/desktop-commander/process-settle.mjs`

`windows-process-query.cs` is not edited. It answers "is this pid present / who
are its direct children" with a 256-child cap and a `QueryFullProcessImageName`
requirement per row (`windows-process-query.cs:42-56,58-79`), which is the wrong
shape for a full table. `windows-process-settle.cs` is the only file in the
ordinary payload (`RUNTIME_FILES`) that calls `TerminateProcess`.
`windows-owner-job.cs` also contains it, but it ships only in the administrator
sidecar closure and is not in `RUNTIME_FILES`.

### 4.2 Compilation

`Add-Type -Path <absolute path to windows-process-settle.cs>`, once per
invocation. The file is compiled in place from the installed payload directory.
No copy to `os.tmpdir()`, no `.cs` text embedded in a command string.

The helper directory is read from the environment by a **constant** bootstrap
script (§4.3), so the path never enters a command string and there is no
escaping rule to get wrong.

The encoded-command ceiling measured in
`docs/receipts/2026-11-28-encoded-ceiling-probe.md` is why the helper is not
inlined; it is not a shipped guard. R3.11 adds no size guard and edits no
observation code. The existing 65,536-byte check in the observation path is
unchanged and irrelevant to this helper.

### 4.3 Invocation and environment

```
<SystemRoot>\System32\WindowsPowerShell\v1.0\powershell.exe
  -NoLogo -NoProfile -NonInteractive -EncodedCommand <constant base64 script>
```

The script is a fixed literal (encoded, not interpolated):

```powershell
$ErrorActionPreference = 'Stop'
Add-Type -Path $env:AGENT_CONTINUE_SETTLE_HELPER
[AgentContinue.ProcessTree]::Run(
  [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:AGENT_CONTINUE_SETTLE_REQUEST)))
```

Spawned with `child_process.spawn`, `shell: false`, `windowsHide: true`, an argv
array, and an environment that contains exactly:

```
SystemRoot, WINDIR, TEMP, TMP, PSModulePath,
AGENT_CONTINUE_SETTLE_HELPER, AGENT_CONTINUE_SETTLE_REQUEST
```

`TEMP`/`TMP` point at a private directory created with `mkdtempSync` under
`fs.realpathSync.native(os.tmpdir())`, removed in `finally` after re-validating
it is still inside the real temp root — the same shape as
`process-observation.mjs:38-53`, and for the same reason: `Add-Type` compiles on
disk, and a stripped environment must not push a fresh ordinary account to the
system `TEMP`. `powershell.exe` is resolved from `process.env.SystemRoot`;
`process.env.SystemRoot` missing or the file absent yields
`{status: 'error'}` without spawning.

This is the A14 fix: no bare `powershell.exe` lookup through `PATH` from an
elevated process, no inherited `PSModulePath` or user profile. The two custom
variables carry only the helper path (from the sealed payload, validated to be
inside it) and a base64 request (pids, tick strings, integers). They are not
secrets; the child is short-lived.

`Run` writes one line of JSON to stdout and returns. Anything on stderr is
diagnostic.

### 4.4 Request

```
{ "rootPid": <int>, "corePid": <int|null>, "coreTicks": <string|null>,
  "budgetMs": <int>,
  "maxRows": 2048, "maxClosure": 256, "maxDepth": 64, "maxRootChildren": 128 }
```

The caps are passed, not read from a constant inside the C#, so a test can
lower them without recompiling. The JS wrapper always passes the §3.7 values.
`coreTicks` is the only anchor input (§3.6).

### 4.5 Simulate seam

`Run` accepts an optional second mode, `-Simulate <base64 json>`, used only by
§7.1. In simulate mode the C# takes snapshot *r* from `rounds[r]` instead of the
OS, applies `rounds[r].kills` to the pids it signals instead of calling
`TerminateProcess`, and sleeps `rounds[r].sleep` ms before returning from the
round. Parsing, attribution, caps, precedence, reason mapping, budget
arithmetic and the twelve-field output are the identical code that runs in
production. The JS wrapper never passes this mode; there is no configuration
that reaches it.

Simulated round:

```
{ "rows": ["pid,parentPid,ticks,state", …],
  "kills": { "<pid>": "ok" | "denied" | "changed" | "timeout" },
  "sleep": <ms> }
```

Rows use the same four fields as §3.1, in the same order, and are parsed by the
same parser as the real snapshot rows. `rounds[r].rows` is the whole simulated
table: the real `maxRows + 1` collection rule still applies, so a round with
2049 rows reports `claimed` while the pid-4 check still sees the whole list.
A pid that is signalled in round *r* and absent from `kills` is treated as
`ok`. A `kills` key for a pid that is not signalled is ignored. This is the A9
fix: `kills`, `requests` and `failed` are
driven by the map, so every outcome class in §3.5 is expressible.

### 4.6 Kill loop

For each round:

1. Take a snapshot. If it is not well-formed (§3.1), stop with
   `snapshot_failed`.
2. If `r == 0`: run the anchor check (§3.6). A failure is recorded, not yet
   reported.
3. Compute `A(S_r, seeds_r)` (§3.3), with `corePid` a seed only if the anchor
   passed, and evaluate the four caps (§3.7).
4. If the anchor failed: stop with `anchor_invalid`, zero kills, `requests 0`.
5. If a cap fired: stop with `claimed` and zero further kills.
6. If a row with `pid == rootPid` exists: stop with `dirty/root_present`,
   zero kills, `requests 0`.
7. If `completed(S_r)` (§3.2): stop. `gone`, reason `settled` if `kills > 0`
   else `tree_absent`.
8. If `r == 3`: stop with `root_child_present` if `rootChildren > 0`, else
   `survivor` if `A(S_r, seeds_r)` is non-empty; a completed snapshot was
   already handled by step 7.
9. If `remaining < 150` (§3.8): stop with `budget`; `survivors` is filled from
   `S_r`.
10. Otherwise, order the candidates deepest-first (ties: descending pid) and for
    each, before acting, re-check `remaining < 150` (stop with `budget` if so):
    open the handle, re-read `GetProcessTimes` on that handle and compare with
    the snapshot row's ticks, call `TerminateProcess(handle, 1)`, wait up to
    `min(500, remaining − 100)` ms, close the handle. Increment `requests` per
    call; increment `kills` on `WAIT_OBJECT_0`; otherwise record `failed`.
11. `seeds_{r+1} = seeds_r ∪ {pids signalled this round}` and
    `signalledTicks` gains the killed pids' row ticks.

Handles are closed before the next snapshot, so a process held open by this walk
cannot look absent (`docs/receipts/2026-11-28-absence-while-handle-open-probe.md`).

Steps 4–6 are in ladder order on purpose: the anchor outranks a cap, and a cap
outranks a live root row, because a truncated table is not evidence that the
root is the only thing left. Attribution runs before step 6, but its cost is
bounded by `maxRows + 1` rows and depth 64, so paying it on the `root_present`
path is affordable; §7.4 item 9 measures that path rather than assuming it.

### 4.7 Wrapper contract

`process-settle.mjs` exports one async function:

```
settle({ rootPid, corePid, coreTicks, budgetMs })
  -> Promise<{status:'unsupported'} | {status:'ok', tree} | {status:'error', error}>```

It never throws. `unsupported` means not win32 (the caller does not gate).
`ok` carries a fully validated twelve-field object. `error` means the walk could
not produce one and carries a short code (`helper_missing`, `spawn_failed`,
`timeout`, `exit_<n>`, `output_invalid`).

If `rootPid` is not a positive safe integer, `settle()` returns
`{status: 'ok', tree: zeroTree('anchor_invalid', budgetMs)}` without spawning.
`walk()` makes the same check before calling `settle()`, so production never
depends on this guard; it exists because §7.1 case 18 tests the wrapper and the
wrapper must fail closed even when called directly.

`lifecycle.mjs` supplies the fail-closed substitute:

```
zeroSettle(reason, budgetMs) = { verdict: 'unconfirmed', reason, rootPresent: false,
  rootChildren: 0, kills: 0, requests: 0, survivors: [], failed: [],
  rounds: 0, capped: false, budgetMs, elapsedMs: 0 }
```

with `reason` `anchor_invalid` for an invalid `rootPid` and `snapshot_failed`
for `{status: 'error'}`. `zeroTree` is the same object constructed inside
`process-settle.mjs`; both are literal twelve-field objects, so there is one
shape and two construction sites, not two shapes.

---

## 5. `lifecycle.mjs` edits

Eight edits. **`stopped()` is not edited**, and no receipt schema is touched
(R3.10 edit 9 is withdrawn: `stopOwnedRuntime` already returns `snapshot()`).

### 5.1 Edit 1 — import

Add to the imports:

```js
import { settle as settleTree } from './process-settle.mjs';
```

### 5.2 Edit 2 — the run literal

`lifecycle.mjs:340-341`, verbatim today:

```js
    const run = { child: null, core: null, exited: false, exitConfirmed: false, wasReady: false, monitored: false, configured: true,
      cancel: new AbortController(), healthFile: path.join(root, 'health.' + crypto.randomUUID() + '.url') };
```

The edit adds exactly one property, keeping `healthFile` and `cancel`:

```js
    const run = { child: null, core: null, exited: false, exitConfirmed: false, wasReady: false, monitored: false, configured: true,
      tree: null, cancel: new AbortController(), healthFile: path.join(root, 'health.' + crypto.randomUUID() + '.url') };
```

`healthFile` is load-bearing at `:224-226` and `:346`; `cancel` is load-bearing
through `run.exit` at `:344`. `exit` is assigned on the next statement
(`run.exit = new Promise(...)`) and is not a literal property; R3.10's quote
that replaced it with `exit: null` was the A7 defect.

### 5.3 Edit 3 — helpers

Next to `stopped()` (do not modify `stopped()` itself; `lifecycle.mjs:253-262`):

```js
function treeOK(run) {
  return !run || !run.tree || run.tree.verdict === 'gone';
}

async function walk(run) {
  if (!run || !run.child || !Number.isSafeInteger(run.child.pid) || run.child.pid <= 0) {
    return zeroSettle('anchor_invalid', budgetMs());
  }
  if (process.platform !== 'win32') return null;
  const core = run.core && Number.isSafeInteger(run.core.pid) ? run.core : null;
  const result = await io.settleTree({
    rootPid: run.child.pid,
    corePid: core ? core.pid : null,
    coreTicks: core ? core.startTime : null,
    budgetMs: budgetMs(),
  });
  if (result.status === 'unsupported') return null;
  if (result.status === 'ok') return result.tree;
  return zeroSettle('snapshot_failed', budgetMs());
}
```

with `budgetMs()` = `Math.min(3000, Math.max(1250, io.stopTimeoutMs))` and
`zeroSettle` = the §4.7 object defined beside them.

`treeOK` is null-safe by construction: `treeOK(null) === true`, so a first-ever
pause (no run) keeps today's `stopped` phase. This is the A4 fix.
`walk` returns `null` only for non-win32, in which case `treeOK` is true and the
phase is decided exactly as today.

### 5.4 Edit 4 — `status()`

`lifecycle.mjs:264-281`. Inside `if (run?.exited)`, after `const confirmed = await stopped(run);`:

```js
      if (run === current && observedGeneration === generation) {
        if (confirmed && !run.tree) run.tree = await walk(run);
        // The walk can take up to budgetMs; re-check before the module-level
        // phase is written, because a run that became superseded mid-walk
        // must not describe the current status.
        if (run === current && observedGeneration === generation) {
          phase = confirmed && treeOK(run) ? (paused || quiescing ? 'stopped' : 'failed') : 'unknown';
          ready = false;
        }
      }
```

The walk is inside the outer `run === current` guard, because a run that is
already superseded when `status()` arrives must not be walked at all. The memo
write `run.tree = …` is safe even if the run is superseded *during* the walk:
it is that run's own tree evidence, and gate readers always pair it with their
own `run === current` check. What must not leak is the module-level `phase`,
which is why the phase assignment repeats the guard after the `await`. Without
that second check, a poll that raced a pause→start cycle would stamp the old
run's `stopped` phase onto the new run for one interval.

This is the A1 fix and it is not optional: `status()` is the only surface the
extension polls, so a `dirty` pause that `status()` rewrites to `stopped` is the
original bug with extra steps. No field is added to the object `snapshot()`
returns, so `expectedStatus` (`lifecycle.test.mjs:16-17`) and every exact-object
assertion against it remain valid.

### 5.5 Edit 5 — the connect gate

Lines `lifecycle.mjs:320-321` stay as they are:

```js
    if (current && !await stopped(current)) fail('stop_unconfirmed');
    if (requestedGeneration !== generation || quiescing) return snapshot();
```

Immediately after them, insert:

```js
    const exiting = current;
    if (exiting) {
      if (!exiting.tree) exiting.tree = await walk(exiting);
      if (requestedGeneration !== generation || quiescing) return snapshot();
      if (exiting.tree && !treeOK(exiting)) fail('stop_unconfirmed');
    }
```

The run is captured in `exiting` before the walk: after up to `budgetMs` the
gate must judge the run whose `stopped()` it just confirmed, not whatever
`current` points to when the walk returns. Installing a run always bumps
`generation` (`:303`, `:381`), so if the re-check after the walk still matches
the requested generation, `current === exiting` and the verdict applies; if it
does not match, the connect is superseded and must do nothing — that is exactly
what line 321 already decides, which is why it is repeated rather than moved.
A `null` tree (non-win32) leaves the gate open, which is today's behaviour; a
`null` `exiting` (nothing to stop) has nothing to walk.

### 5.6 Edit 6 — the stop path

`lifecycle.mjs:464`, which today reads `phase = confirmed ? 'stopped' : 'unknown';`:

```js
    if (run && confirmed && !run.tree) run.tree = await walk(run);
    phase = confirmed && treeOK(run) ? 'stopped' : 'unknown';
```

`treeOK(null)` is true, so `run === null` keeps `stopped`. Writing `phase`
after the walk is safe without an extra guard: while `stopOwnedRuntime` runs,
`pausing` is set (`:443`), `phase` is `'stopping'` (`:452`) and `generation`
was already bumped (`:449`), so `requestStart` rejects (`:301`) and
`scheduleRestart` refuses (`:377`) — no new run can be installed across the
`walk` await, and the phase still describes the run the stop was for.

### 5.7 Edit 7 — `closeRuntime`

After `if (!await stopped(current)) fail('stop_unconfirmed');`
(`lifecycle.mjs:495`), before `fs.unlinkSync(lease)` (`:498`):

```js
    const closing = current;
    if (closing) {
      closing.tree = await walk(closing);
      if (closing.tree && !treeOK(closing)) fail('stop_unconfirmed');
    }
```

`closeRuntime` re-walks unconditionally rather than reusing the pause-time
verdict, because this is the call that deletes the lease. The consequence is
that a transient failure observed at pause time does not wedge the lease
forever: the next close attempt re-walks (A12). A `dirty` verdict keeps the
lease, because the gate above throws before `:498`. The run is captured in
`closing` and `quiescing` is already true (`:482`), so no new run can be
installed across the walk (`:313`, `:377`) and the captured run is the one the
lease guarded. A `null` `current` (never started) has nothing to walk and
releases the lease exactly as today.

### 5.8 Edit 8 — options

Two edits in `dependencies()`:

- `lifecycle.mjs:103-108` defaults gains `settleTree`, so that
  `Object.keys(options).some(key => !Object.hasOwn(defaults, key))` (`:110`)
  accepts it;
- the function type-check list at `:113-114` gains `'settleTree'`, so a
  non-function value fails closed like the other injected dependencies.

Both are required. Adding only the default makes a wrong type reachable; adding
only the type-check makes every `openController` that passes the key throw
`invalid_controller_options` at `:110`.

### 5.9 Memoization rule

One sentence that governs all four sites: a walk result is memoized on `run`
for observation (`status()` reuses it and never re-walks), and discarded for
termination (`closeRuntime` always re-walks). `stopOwnedRuntime` (edit 6) walks
only when no verdict exists, so a pause that is called twice does not pay twice.

### 5.10 What is not edited

- `stopped()` (`:253-262`): no text change.
- `snapshot()`: no field.
- `windows-admin-owner.mjs`: unchanged. It hooks `hasExited` to set
  `exitVerified`; that path still runs, and the tree gate is layered around it.

---

## 6. Worlds, authority, repair, registration

### 6.1 W1 — supervised (job object)

The stager is authoritative. Verified text:

- `$drained = $job.Drain(7000) -and $job.ActiveCount() -eq 0`
  (`Stage-WindowsAdministratorBundle.ps1:2035`)
- `$innerClear = Test-AdministratorOwnerInnerLeasesClear $Root` (`:2041`)
- `$release = $drained -and ($rootExited -or -not $attempted) -and $innerClear`
  (`:2047`)
- `$record['ok'] = … -and $record.innerLeasesClear -and …` (`:4716-4717`)

A `dirty` verdict does not enter `$release` directly. It blocks release
*through the owner*: `closeRuntime` refuses to delete `controller.lease`, so
`$innerClear` is false, so `$release` is false; and `windows-admin-owner.mjs`
reports `stop-unconfirmed`, so the owner exits nonzero and the root-exit
condition is false. Both halves of the formula fail. No stager edit is required
and none is authorized.

The walk's contribution in W1 is confirmation, not termination: the job drain is
what kills. The two can cut each other short — a drain that kills the owner
mid-walk leaves the walk without a payload, which is `snapshot_failed`, which is
`unconfirmed`, which retains the lease. That is the fail-closed direction.

### 6.2 W2 — unsupervised (no job)

The walk is the only terminator. This is the case the whole revision exists for:
`run.child.kill('SIGTERM')` reaches the launcher, the walk reaches everything
below it.

### 6.3 W3 — welded

The welder has a tombstone and can only observe `gone`. R3.11 does **not**
implement a W3 settle site and makes no claim that W3 is covered. If the welded
path is reachable with children, that is an open defect recorded here, not
something this design closes.

### 6.4 Repair after `dirty` or `unconfirmed`

No code path in the frozen inputs deletes `controller.lease` after a `dirty`
verdict. `lifecycle.mjs:498` is the only unlink and it is unreachable behind
edit 7. The consequences are the intended ones: a resume is refused
(`owner_connect_not_eligible`, `:691`, and `:672`), a wake is refused
(`wake-denied-by-unsettled-owner`, `:1974`), and a fresh controller cannot be
opened (`controller_owned`).

There is therefore no one-click repair. The repair, as it exists, is manual:

1. Quit the browser and the extension.
2. Reboot, so that no tree from the previous session survives.
3. Delete `controller.lease` and `device-operations.lease` from the install
   root.

Step 2 is not optional, because deleting a lease while a tree still stands
permits a duplicate core. The extension's repair text must say this. Any claim
that the product repairs itself is withdrawn.

### 6.5 Inventory, version, registration

`RUNTIME_FILES` is exactly 21 entries today (`payload-layout.mjs:6-11`, ending
`'windows-child.mjs', 'windows-process-query.cs'`). Both new files make 23.

Insertion positions are not free. `bootstrap.mjs:86` compares the declaration
to `JSON.stringify(fs.readdirSync(root).sort())`, and
`Prepare-ReleaseNative.ps1:181-188` compares a manifest array to
`$script:runtimeFiles` index by index. Both lists are in ASCII sort order, so:

- `'process-settle.mjs'` goes **after** `'process-observation.mjs'` and
  **before** `'profile.mjs'`;
- `'windows-process-settle.cs'` goes **after** `'windows-process-query.cs'`
  (end of list; `query` < `settle`).

Version decision: `BOOTSTRAP_VERSION` `0.3.0` → `0.3.2`. Not `0.3.1`, because
`PROVIDER.version` is already `'0.3.1'` (`payload-layout.mjs:2`) and
`packed.test.mjs:301` asserts `providerVersion: '0.3.1'`; two independent
version surfaces must not read the same. `native/bootstrap/package.json:3` is a
third surface and is bumped with it, because `packed.test.mjs:254` asserts the
packaged metadata version and `bin.mjs:142` prints `BOOTSTRAP_VERSION`
(`packed.test.mjs:353`, `tests/npm-package-tests.mjs:303`). If
`native/bootstrap/package-lock.json` records the root version, it is bumped too;
the implementer verifies and records whether it did.

Registration sites. All of 1–10 must be edited; 11–12 are stated as no-edit with
the reason, so a reviewer can check the negative claim.

| # | Site | Edit |
|---|---|---|
| 1 | `native/bootstrap/payload-layout.mjs:1` and `:6-11` | version `0.3.2`; both names at their sorted positions |
| 2 | `native/bootstrap/Prepare-ReleaseNative.ps1:21-27` | `$script:runtimeFiles` gains both names at the same positions (`:181-188` compares by index) |
| 3 | `native/bootstrap/package.json:3` | `"version": "0.3.2"` |
| 4 | `native/bootstrap/packed.test.mjs:12-17` | `payloadFiles` gains both names at their sorted positions |
| 5 | `native/bootstrap/packed.test.mjs:254` and `:353` | `'0.3.0'` → `'0.3.2'` (metadata and printed version) |
| 6 | `native/bootstrap/bootstrap.test.mjs:116` and `:415` | payload count `21` → `23` (two independent literals) |
| 7 | `native/bootstrap/native-launcher.test.mjs:47` | `RUNTIME_FILES.length, 21` → `23` |
| 8 | `tests/windows-npm-release-tests.mjs:67` and `:69` | `result.files, 21` and `names.length, 21` → `23` |
| 9 | `tests/npm-package-tests.mjs:303`, `:338-345` | printed version `'0.3.2'`; `expectedRuntimeFiles` gains both names (the count at `:345` is derived) |
| 10 | `tests/windows-admin-guided-install-tests.ps1:100-105` and `scripts/Stage-WindowsAdministratorBundle.ps1:3987` | admin `$runtime` lists gain both names (the test loop prefixes `app/`) |
| 11 | `native/bootstrap/bootstrap.mjs` | no edit: it derives from `RUNTIME_FILES` and the manifest |
| 12 | `scripts/build-windows-administrator-bundle.mjs`, `scripts/prepare-npm-payload.mjs` | no edit expected: both regenerate from `RUNTIME_FILES`; §7.4 item 8 detects the case where they do not |

`runtime-acceptance.mjs:45-59` copies every non-test `.mjs` by extension, so
`process-settle.mjs` travels automatically; `:55-59` copies exactly one `.cs`
and hash-checks it, so it must become a loop over both `.cs` names with the same
hash check.

Upgrade from a `0.3.0` install is **not verified**. The only statements made
here are that a manifest whose length disagrees with `RUNTIME_FILES` fails at
`bootstrap.mjs:70`, that `bootstrap.mjs:86` requires the exact sorted directory,
and that an existing destination fails at `:262` (`EEXIST →
destination_exists`). Whether an existing install can be upgraded in place is an
open question (§8).

---

## 7. Tests

### 7.1 Helper harness — `process-settle.test.mjs`

Windows-only. On other platforms every case is reported as skipped with the
reason `requires_windows`, not silently omitted. Cases drive the shipped
PowerShell entry through `-Simulate` (§4.5), so parsing, attribution, caps,
budget, precedence and the twelve-field output are the same code as production.
Each case asserts the fields it depends on, not only the verdict. Every
simulated snapshot includes the pid-4 row (§3.1); a snapshot without it is itself
a case (20).

1. Blank snapshot (only pid 4), no core row → `gone/tree_absent`, `kills 0`,
   `rounds 1`.
2. Core row present with matching ticks and one attributed child → both killed
   (`kills 2`, `requests 2`, `failed []`), next round blank → `gone/settled`,
   `rounds 2`.
3. Root row present → `dirty/root_present`, `kills 0`, `requests 0`,
   `rounds 1`; the simulate counter for `TerminateProcess` attempts stays 0.
   Attribution (§4.6 step 3) does run on this path, so the case must not assert
   that it does not.
4. Root absent, one direct child, `kills: {child: "denied"}` → second round
   still shows the child → `dirty/root_child_present`, `survivors [child]`,
   `failed [{child, access_denied}]`.
5. Core row present with different ticks → `unconfirmed/anchor_invalid`,
   `kills 0`, `requests 0`, `rounds 1`.
6. 129 direct children in round 1 → `unconfirmed/claimed`, `kills 0`.
7. Round 1 shows a direct child; round 1's kills mark it `ok`; round 2 shows a
   grandchild whose `parentPid` is that child with ticks ≥ the child's → the
   grandchild is killed in round 2, then blank → `gone/settled`, `kills 2`.
   Same case with the grandchild's ticks *below* the child's → not attributed →
   `gone/tree_absent`, `kills 1`.
8. Direct child with `state: unattested` (`ticks "0"`) → attributed, not a
   candidate → `dirty/root_child_present`, `survivors [pid]`, `kills 0`,
   `requests 0`, `failed []`.
9. A *deeper* row with `state: unattested` → unattributed → with nothing else
   live, `gone/tree_absent`, `kills 0`.
10. `kills: {pid: "denied"}` → `failed{access_denied}`; the pid remains →
    `dirty/survivor`.
11. `kills: {pid: "changed"}` → `failed{identity_changed}`; the row is absent in
    the next round → `gone/settled` with non-empty `failed` (proves `failed`
    does not change the verdict).
12. `kills: {pid: "timeout"}` → `failed{wait_timeout}`; the pid is absent in the
    next round → `gone/settled`. A second variant keeps the pid → `survivor`
    because the row is present, not because the wait timed out.
13. Budget: rounds with `sleep 600` and a surviving pid → `dirty/budget`,
    `elapsedMs ≤ budgetMs + 250`, `rounds ≤ 4`, `survivors` non-empty.
14. Rows = 2049 → `unconfirmed/claimed`.
15. Depth 65 → `unconfirmed/claimed`.
16. Settles on the third snapshot → `gone/settled`, `rounds 3`.
17. A deeper row whose ticks are older than its parent's → not attributed; if
    nothing else is live → `gone/tree_absent`.
18. `rootPid 0` → the wrapper yields
    `{status:'ok', tree: zeroTree('anchor_invalid', budgetMs)}`: `rounds 0`, no
    spawn (asserted by a spawn counter in the JS fixture).
19. Output shape: exactly the twelve keys of §3.9, `reason` in the nine,
    `kills + failed.length == requests`, `budgetMs` inside [1250, 3000].
20. Snapshot without pid 4 → `unconfirmed/snapshot_failed`, `rounds` counts the
    attempt.
21. On non-win32, `settle()` returns `{status:'unsupported'}` and spawns
    nothing.
22. Core row present with **identical** ticks and no children → the anchor
    passes, the core is attributed and killed, the next snapshot is blank →
    `gone/settled`, `kills 1`, `rounds 2`. This is the positive twin of case 5:
    identical ticks means "the same process", so it is a candidate, not an
    `anchor_invalid`.

### 7.2 Lifecycle fixture dispositions

`stopped()` is unchanged. `status()` gains behaviour but no field, and the new
`settleTree` dependency defaults to the real walk. Therefore:

- Every fixture that can reach a stop, a pause-then-status, or a close on win32
  must pass `settleTree`. The alternative is a unit test that spawns PowerShell.
- `expectedStatus` and all exact-object assertions are unchanged, because
  `snapshot()` gains no field.

`lifecycle.test.mjs`:

| site | assertion | disposition |
|---|---|---|
| `:16-17` | `expectedStatus` exact object | unchanged |
| `:96, :116, :122, :136, :154, :160, :174` | `deepEqual(…, expectedStatus(…))` | unchanged; fixture passes `settleTree: gone` |
| `:245` | `assert.equal(recovered.runtime, 'stopped')` | unchanged |
| `:363, :381` | `failed` / `ready false` | unchanged: driven by `stopped() === false`, and no walk runs |
| `:462-484` | `runtime 'stopped'` then `'unknown'`; `observations === 1` at `:475` | unchanged: `stopped()` still calls `io.hasExited` once; the walk stub returns `gone` and is memoized, so `status()` does not re-spawn |
| `:513-605` | dispose rejects; lease retained; `operation_busy`; parent exited without core confirmation | unchanged: these fail at `stopped()` or before any run exists |
| `:24-28` | fixture copies `['lifecycle.mjs','profile.mjs','tunnel-pins.json']` | **add** `'process-settle.mjs'` |
| services shims | `hasExited`, `observeCore` | **add** `settleTree: services.settleTree ?? (async () => ({status:'ok', tree: goneTree}))` |

`goneTree` is the twelve-field `gone/tree_absent` object.

Copy-list sites that need `'process-settle.mjs'` added (four more):
`device-owner.test.mjs:73`, `:370`, `:570`, `device-server.test.mjs:29`.

`device-owner.test.mjs:383-396` is the important one: it opens a **real**
controller with `stopTimeoutMs: 2000` and a fake `observeCore`
(`startTime: '123456789'`). Without a stub, its pause on win32 would run a real
walk against a reaped pid and then `closeRuntime` would re-walk. It gains
`settleTree: async () => ({status:'ok', tree: goneTree})` so the assertion at
`:404` (`controller.lease` absent) stays deterministic on every platform.

Direct-import sites need nothing for the import itself, because
`process-settle.mjs` resolves in the source tree: `windows-admin-owner.test.mjs`,
`tunnel-supervision.test.mjs`, `hosted-acceptance-window.mjs`,
`device-owner.mjs`, `windows-admin-owner.mjs`. They still need a `settleTree`
stub wherever they reach a stop or a `status()` on an exited run.

`tunnel.test.mjs:650-690` is deliberately **not** stubbed: the real-controller
block keeps production defaults, so a real stop there runs the real walk with
the real `stopTimeoutMs`. On a machine where the walk cannot run, that test
fails loudly rather than passing on a stub.

New lifecycle tests (added, none modified):

- pause with `settleTree → dirty` → `status().runtime === 'unknown'`, lease
  retained, `dispose` rejects with `stop_unconfirmed`, and `settleTree` is not
  called again by `status()`.
- pause with `settleTree → error` → same, and the memoized verdict is
  `snapshot_failed`.
- first-ever pause (`current === null`) with a `settleTree` that would throw →
  `runtime 'stopped'` (proves the null path).
- connect with `exited: true` and no tree, `settleTree → gone` → restart
  proceeds; with `settleTree → dirty` → `stop_unconfirmed`.
- close after a dirty pause re-walks: a `settleTree` that returns dirty once and
  gone the second time deletes the lease on the second close.

### 7.3 Pins

Every `file:line` below was read in the working tree at freeze time.

| pin | text |
|---|---|
| `lifecycle.mjs:253-262` | `stopped()`, including `if (!run.exited \|\| !run.core) return false` |
| `lifecycle.mjs:264-281` | `status()`, including `:271` `phase = confirmed ? …` |
| `lifecycle.mjs:301-302` | `requestStart` rejects `operation_busy` while `pausing`, `stop_unconfirmed` while `quiescing` |
| `lifecycle.mjs:313` | `connect` returns `snapshot()` while `quiescing` |
| `lifecycle.mjs:320-321` | the stop gate, then `requestedGeneration !== generation \|\| quiescing` return |
| `lifecycle.mjs:335` | `if (!launch.configured)` early return, before the run literal |
| `lifecycle.mjs:340-341` | run literal, ending in `healthFile` |
| `lifecycle.mjs:344` | `run.exit = new Promise(...)` |
| `lifecycle.mjs:377` | `scheduleRestart` guard, including `phase === 'stopping'` |
| `lifecycle.mjs:443,449,452` | `pausing = pending`, `generation++`, `phase = run ? 'stopping' : 'stopped'` |
| `lifecycle.mjs:464` | `phase = confirmed ? 'stopped' : 'unknown'` |
| `lifecycle.mjs:482` | `quiescing = true` before `stopRuntime(true)` |
| `lifecycle.mjs:495` | close gate `fail('stop_unconfirmed')` |
| `lifecycle.mjs:498` | `fs.unlinkSync(lease)` |
| `lifecycle.mjs:103-120` | `dependencies()` defaults, unknown-key check, type checks |
| `lifecycle.mjs:224-226` | `run.healthFile` read |
| `process-observation.mjs:38-53` | private temp + absolute PowerShell + stripped env |
| `process-observation.mjs:97,132` | `{ pid, startTime, executable }` |
| `process-observation.mjs:140` | `observed.startTime !== identity.startTime` — the ticks-as-identity precedent §3.6 relies on |
| `windows-process-query.cs:54` | `created.ToString(CultureInfo.InvariantCulture)` |
| `payload-layout.mjs:1-2` | `0.3.0` / `PROVIDER 0.3.1` |
| `payload-layout.mjs:6-11` | 21 `RUNTIME_FILES` |
| `bootstrap.mjs:70,86,262` | length/bytes, sorted directory, `destination_exists` |
| `Prepare-ReleaseNative.ps1:21-27,181-188` | its runtime list and the index-wise compare |
| `Stage-…ps1:672,691` | `owner_connect_not_eligible` |
| `Stage-…ps1:1974` | `wake-denied-by-unsettled-owner` |
| `Stage-…ps1:2035,2041,2047` | `$drained`, `$innerClear`, `$release` |
| `Stage-…ps1:3987` | `Assert-AdministratorInstallClosure` `$runtime` |
| `Stage-…ps1:4716-4717` | `$record['ok']` |
| `packed.test.mjs:12-17,250,254,301,353` | payload names, derived count, versions |
| `bootstrap.test.mjs:116,415` | payload counts |
| `native-launcher.test.mjs:47` | `RUNTIME_FILES.length` |
| `windows-npm-release-tests.mjs:67,69` | payload counts |
| `npm-package-tests.mjs:303,338-345` | printed version, runtime list, derived count |
| `runtime-acceptance.mjs:45-59` | `.mjs` copy loop and the single `.cs` hash check |
| `device-owner.test.mjs:383-396,404` | real controller fixture and lease assertion |

A pin that no longer matches is a stale design, not an implementer's freedom.

### 7.4 Acceptance

1. `node --test native/desktop-commander/*.test.mjs` green, including the five
   copy-list fixtures and the edited `device-owner.test.mjs` fixture.
2. `node --test native/bootstrap/*.test.mjs` green, including `packed.test.mjs`,
   `bootstrap.test.mjs` and `native-launcher.test.mjs` at payload length 23;
   `node --test tests/npm-package-tests.mjs` green at length 23;
   `node --test tests/windows-npm-release-tests.mjs` green if it is runnable in
   the environment (record the outcome either way).
3. Real branching tree through the shipped wrapper with the real
   `stopTimeoutMs`: launcher spawns a child that spawns a grandchild; pause →
   `gone/settled`, `kills ≥ 2`, `Get-Process` confirms all three pids are gone.
4. Real zero-kill path: pause with a core that exited cleanly and no children →
   `gone/tree_absent`, `kills 0`, lease deleted.
5. Real `dirty`: a child deliberately left alive is reported as `unknown` by
   `status()` after pause (not `stopped`), the lease remains, a second connect
   refuses with `stop_unconfirmed`, and the repair of §6.4 is performed manually
   and observed.
6. Ticks parity: for a live core, the helper's snapshot row for `corePid` has
   `ticks` byte-identical to `run.core.startTime`. If this fails, the encoding in
   §3.1 is wrong and the design must be revised before anything else.
7. Anchor negative: with the core alive and a deliberately wrong `coreTicks`,
   the walk returns `unconfirmed/anchor_invalid` with `requests 0` and the core
   process is still running afterwards.
8. Registration: `Prepare-ReleaseNative.ps1` validates (it does not build) a
   payload of 23 files and a `payload-manifest.json` that `verifyPayload`
   accepts; `scripts/prepare-npm-payload.mjs` regenerates a 23-file payload. If
   `build-windows-administrator-bundle.mjs` is exercised, the produced closure
   contains both new names and `Assert-AdministratorInstallClosure` passes. If a
   bundle cannot be built in the implementer's environment, that item is
   recorded as unobserved, not passed.
9. Record the observed worst-case `elapsedMs` for item 3 and for a loaded machine
   (one that triggers the unattested-row path). If the worst case exceeds
   `budgetMs`, revise §3.8 rather than raising the floor locally.

## 8. Non-goals

- W3 (welded) coverage.
- In-place upgrade of an existing install.
- macOS and Linux tree termination.
- A product-level repair for a `dirty` lease.
- Any change to `windows-process-query.cs`, `process-observation.mjs` or the
  observation budget.
- Any change to the stager or to `build-windows-administrator-bundle.mjs`
  (`Stage-WindowsAdministratorBundle.ps1` is edited only at its closure list;
  no behavioural line changes).
- Killing the launcher from inside the walk.

## 9. Stop condition

Implementation may begin only when a fresh comprehension/criticism/readiness
round over the files of §0.1 returns READY with no blocking finding. Any blocking
finding forces a new revision and a new round; a review verdict is not a human
signoff, and this document makes no claim beyond what §7.4 observes.