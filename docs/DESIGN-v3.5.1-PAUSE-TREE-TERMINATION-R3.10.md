# v3.5.1 — Pause Tree Termination, Revision 3.10

Status: frozen candidate, not implemented. Supersedes R3.9 and R3.9a.
R3.8 is withdrawn and is not an input. R3.7 text is normative only where §0.2
says so.

Audience: the implementer of `windows-process-settle.cs`, `process-settle.mjs`,
the `lifecycle.mjs` edits, and the build-registration edits.

---

## 0. Authority and inputs

### 0.1 Review inputs

The git commit that adds `docs/reviews/2026-11-28-v3.5.1-r3.10-freeze-manifest.json`
is the freeze. The manifest lists the SHA-256 of every file below, as read.
Anything not listed is not an input. Prior review reports are not inputs and
must not be given to reviewers.

| # | Path |
|---|---|
| 1 | `docs/DESIGN-v3.5.1-PAUSE-TREE-TERMINATION-R3.7.md` |
| 2 | `docs/DESIGN-v3.5.1-PAUSE-TREE-TERMINATION-R3.10.md` (this file) |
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
frozen inputs (they are named in §6.5 and §7.2): `native/bootstrap/Prepare-ReleaseNative.ps1`,
`native/bootstrap/packed.test.mjs`, `scripts/build-windows-administrator-bundle.mjs`,
`tests/npm-package-tests.mjs`, `tests/windows-admin-guided-install-tests.ps1`,
`native/desktop-commander/device-owner.test.mjs`,
`native/desktop-commander/device-server.test.mjs`,
`native/desktop-commander/windows-admin-owner.test.mjs`,
`native/desktop-commander/tunnel-supervision.test.mjs`. Their content is
described here only by the line numbers verified against the working tree at
freeze time; if the implementer finds a different number, the design is stale
and must be revised.

### 0.2 What is normative

R3.10 restates the whole contract. R3.7 is normative for exactly two things
and nothing else:

1. §0 (terminology: launcher, core, prepared process) — as restated in §3.1.
2. §4 requirement "Pause must not leave a live descendant of the launcher"
   — as restated in §3.2.

Every other R3.7 clause (including §3.3, §3.5–§3.8, §5 A–I and §3.9(1)) is
superseded by R3.10. If an implementer needs a rule, it must be in this file;
a rule found only in R3.7 is not in force.

---

## 1. Findings ledger

Every blocking or material finding from the R3.9 comprehension, criticism and
readiness rounds maps to the clause that resolves it. "Withdrawn" means the
claim is removed, not repaired.

| Finding | Resolution |
|---|---|
| C1 supersession list incomplete | §0.2 makes R3.10 self-contained; only R3.7 §0 and §4 survive |
| C2 / B4 edit B deletes `hasExited`, drops `!run` and win32 guards | §5.2: `stopped()` is not edited at all |
| C3 / B6 root-kill contradiction | §3.3: `rootPid` is never a kill candidate; a live root forces `dirty/root_present` |
| C4 / B7 / m8 `survivors` has three definitions | §3.4 defines it once, over one domain |
| C5 rows seam cannot express round sequences | §3.9 + §7.1: rows are per-round snapshots with ticks and states |
| C6 failure layers contradict; `unconfirmed` is JS-only | §3.10 table: condition → layer → exit code → output |
| C7 every-row times vs entries-only snapshot | §3.2/§3.5: presence needs no times; attribution and killing do |
| C8 / M9 W3 and crash restart have no settle site | §5.4: the connect gate walks any existing run that has no tree |
| C9 / M7 static import breaks fixtures | §7.2: five copy lists gain the file; direct imports need nothing |
| C10 / B5 stub table incomplete; §7.2 "must pass unchanged" impossible | §7.2 lists every site with its actual assertion and disposition |
| C11 / R7 `expectedStatus` exact-object equality | §5.7: no field is added to `status()` |
| C12 / M1 §6.1 dirty claim false | §6.1 states the real `$release` formula and why `dirty` blocks it |
| C13 / M4 11,840 guard does not exist | §4.2: withdrawn; the number is a measurement, not a shipped guard |
| C14 / m1 / m2 pins point into other files | all pins in this file were re-read against the working tree; §7.3 lists only file:line pairs that exist |
| C15 / M11 continuation budget mandatory and forbidden | withdrawn; no continuation budget is introduced |
| C16 / m3 228 ms misused; ≤3 vs a 4th snapshot | §3.8 budget arithmetic counts snapshots explicitly |
| C17 `exitedAt` removal drops freshness | §3.11: freshness is architectural (call-site invariant), not a timestamp |
| C18 `wait_timeout` in `failed` vs receipt | §3.10: `failed` is diagnostics only and never changes a verdict |
| C19 prototype output predates the enum | §7.1 drives the shipped code path; no prototype output is a fixture |
| C20 / M6 verified inventories disagree | §6.5 and §7.2 restate every count from the working tree |
| R5 build registration incomplete | §6.5 names eight registration sites and one completeness check |
| M5 elevated `.cs` from `os.tmpdir()` with path interpolation | §4.3: compiled in place from the sealed payload; paths passed as argv, never interpolated |
| M2 no one-click repair; `installerStartArgs` is a test local | §6.4: no in-product repair exists; the repair is stated as manual and destructive |
| M3 W3 unimplemented | §6.3: stated as unimplemented; no claim of coverage |
| M10 §7.2 stubs the only real end-to-end stop | §7.4 keeps the real-controller block and the production default in `tunnel.test.mjs` |
| B1 freeze void (design rewritten after manifest) | §0.1: the manifest commit is the freeze; this file is not amended after it |
| B2 unlinked live descendant yields `gone` | §3.3 seeds and §3.2 clause C: pids the walk itself killed stay seeds in later rounds |
| B3 tick mismatch not fail-closed; staleness unbounded | §3.6 anchor validation, zero kills; §3.11 freshness invariant |
| m4 no ~94% figure | withdrawn |
| m5 `0700` on Windows is not an ACL | withdrawn |
| m7 caps brick the lease | §3.7: stated as a deliberate fail-closed cost, not as a benefit |

---

## 2. Problem

`lifecycle.mjs` decides a paused runtime is stopped when the *core* has exited.
If the core spawned children (a shell, a git hook, a long-lived `ssh`), those
children survive the pause. In W2 (no job object) nothing else terminates them.
The consequence the user sees: pause, then the machine still listens, still
holds the tunnel, still writes; a second connect then refuses
(`controller_owned`) because the lease survived.

R3.10 adds one thing: before `lifecycle.mjs` may report `stopped`, it must
obtain a verdict that the *whole tree* under the launcher is absent, or refuse
to report stopped.

## 3. Contract

### 3.1 Terms

- **launcher**: the process `lifecycle.mjs` spawns (`run.child`); `rootPid =
  run.child.pid`.
- **core**: the child that owns the tunnel (`run.core`), identified by
  `{pid, startTime, executable}` (`process-observation.mjs:97,132`).
  `startTime` is decimal 100-ns FILETIME ticks, produced by
  `windows-process-query.cs:54` (`created.ToString(CultureInfo.InvariantCulture)`).
- **row**: `{ pid, parentPid, ticks, state }`. `state ∈ { ok, unattested }`.
  `ticks` is the same decimal string encoding as `startTime`, or `"0"` when
  the process could not be opened.
- **snapshot `S`**: the set of rows from one complete `CreateToolhelp32Snapshot`
  walk. A snapshot is *complete* only if it contains pid 4 and no cap fired;
  anything else is `null`.
- **attributed set `A(S, seeds)`**: computed in §3.3.
- **kill candidate**: `pid ∈ A(S, seeds)`, `pid ∉ {rootPid}`, `state == ok`.

### 3.2 `completed(S_0…S_n)` — seven clauses

`completed` is true iff all seven hold for the deciding snapshot:

1. `S` is complete (§3.1).
2. No row has `pid == rootPid`.
3. No row has `parentPid == rootPid`.
4. `A(S, seeds) = ∅`.
5. `corePid` is `null`, or no row has `pid == corePid`.
6. No cap fired in any round (§3.7).
7. Every round that took a snapshot after issuing a kill has a snapshot that is
   complete, i.e. no round ended with a failed snapshot after a kill.

Clause 3 is redundant with 4 when `rootPid` is a seed, and duplicated
deliberately: it is the cheapest check and the one a reviewer can audit by
eye.

`gone ⇔ completed`. There is no other way to produce `gone`.

### 3.3 Attribution

Seeds for round *r*:

```
seeds_r = { rootPid } ∪ { corePid, if the anchor check §3.6 passed }
                    ∪ { every pid this walk signalled in rounds < r }
```

The third component is the B2 defence: a process spawned by an intermediate
*after* round 0, whose parent is by then a pid we already killed, is still
attributed and still killed.

Walk the table, breadth first, depth ≤ 64:

- **Direct child of a seed** (`row.parentPid ∈ seeds`): attributed, no ticks
  required. A pid has exactly one parent, so `parentPid == rootPid` is
  evidence that survives the root row's disappearance.
- **Deeper row**: attributed iff its parent is attributed *and* both ticks are
  attested (`≠ "0"`) *and* `child.ticks ≥ parent.ticks`.
- **Unattested row** (`state == unattested`): attributed only by the direct-child
  rule; it is never a kill candidate.

Residues, stated rather than hidden:

- **R-1**: a grandchild whose intermediate died before the first snapshot has a
  `parentPid` that is not in any seed set, so it is unattributed. It can be
  live when the verdict is `gone`.
- **R-2**: a grandchild that is unattested is unattributed, for the same reason.
- **R-3**: a recycled `rootPid` owned by a stranger makes clause 2 fire
  (`dirty/root_present`, zero kills) — safe. A recycled `rootPid` that is
  *free*, with a stranger's children parented to it, is killed. §3.11 bounds
  this to a pid reuse inside a window of milliseconds.

### 3.4 `survivors` — one definition

```
survivors = sorted pids r such that r ∈ S, r.state == ok, r is a kill candidate
```

where `S` is the deciding snapshot and the candidate rule is §3.1. `rootPid`
is never in `survivors` (it is not a candidate). `failed` pids are never in
`survivors`. There is no second definition.

### 3.5 `failed` — diagnostics only

`failed` is an array of `{ pid, error }`, `error ∈ {access_denied, open_failed,
identity_changed, unattested, wait_timeout}`. Entries record kills that were
attempted and did not demonstrably succeed. `failed` never changes a verdict:
a `gone` snapshot with `failed = [{identity_changed}]` is still `gone`. The
pid's absence in the confirming snapshot is the only fact that counts.

### 3.6 Anchor validation

If `corePid` is not `null`:

- the first snapshot must contain a row with `pid == corePid` and
  `ticks == coreTicks`;
- if it does not, the verdict is `unconfirmed/anchor_invalid` with **zero
  kills** and `rounds = 1`.

This is the B3 fix. A tick mismatch is never a licence to kill: a mismatch means
the pid now belongs to someone else.

If `corePid` is `null`, no anchor check runs and the seeds are `{ rootPid }`.

### 3.7 Caps

| cap | value | on hit |
|---|---|---|
| table rows | 2048 | `unconfirmed/claimed`, zero further kills |
| attributed set | 256 | `unconfirmed/claimed`, zero further kills |
| attributed depth | 64 | `unconfirmed/claimed` |
| root children | 128 | `unconfirmed/claimed` |

A cap is fail-closed: the lease is retained and the machine must be repaired
by hand (§6.4). This is a cost, not a benefit. The caps exist so that a
hostile or runaway machine cannot make the walk kill an arbitrary subset;
whether the values are high enough is a question for §7.4 item 9, not a claim.

### 3.8 Budget arithmetic

`budgetMs = clamp(stopTimeoutMs, 1250, 3000)`.

The walk runs inside a single PowerShell invocation and takes at most **four**
snapshots: `S0`, `S1` after the first kill round, `S2` after the second, and
`S3` as confirmation. The loop stops as soon as `completed` is true; the fourth
snapshot exists so that "≤3 confirmation rounds" cannot be read as "≤3
snapshots". The C# helper keeps its own `Stopwatch`; when the remaining budget
is below 200 ms it takes at most one more snapshot and returns.

`elapsedMs` is the helper's own measurement and is reported. No claim is made
here about how long a round takes; `docs/receipts/2026-11-28-settle-prototype-path-probe.md`
records one `Add-Type -Path` compile, and
`docs/receipts/2026-11-28-treekill-prototype.md` records one walk. R3.10 sets
the floor at 1250 ms and requires §7.4 item 9 to record the observed worst
case; if the observed worst case exceeds 1250 ms the floor is raised by a new
revision, not by an implementer's choice.

The JS layer's exec timeout is `budgetMs + 5000`. A timeout at that layer is
mapped to `unconfirmed/snapshot_failed` (no payload was produced).

### 3.9 Output: twelve fields

```
verdict     'gone' | 'dirty' | 'unconfirmed'
reason      'tree_absent' | 'settled' | 'root_present' | 'root_child_present'
          | 'survivor' | 'budget' | 'snapshot_failed' | 'anchor_invalid' | 'claimed'
rootPresent boolean
rootChildren integer
kills       integer
requests    integer          -- kill calls issued; requests ≥ kills
survivors   integer[]
failed      {pid, error}[]
rounds      integer          -- snapshots taken, 0..4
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

Precedence when more than one applies, highest first:
`snapshot_failed` > `anchor_invalid` > `claimed` > `root_present` >
`root_child_present` > `survivor` > `budget` > gone.

`budget` means: at least one complete snapshot exists, the last one shows no
attributable live row and no root row, but the loop stopped on the clock before
a confirming snapshot. `survivors` is `[]` in that case.

### 3.10 Failure table

| condition | detected by | layer | exit code | output |
|---|---|---|---|---|
| Not win32 | `settle()` wrapper | JS | — | `null` tree; `stopped()` decides as today |
| `rootPid` not a positive safe integer | `settle()` wrapper | JS | — | `unconfirmed/anchor_invalid`, `rounds 0`, no spawn |
| `run.core` has no `pid`/`startTime` | `settle()` wrapper | JS | — | pass `corePid: null`; no anchor check |
| helper compile fails | `Add-Type` throw | C# | 2 | stderr text; JS maps to `unconfirmed/snapshot_failed` |
| pid 4 missing from a snapshot | C# | C# | 0 | `unconfirmed/snapshot_failed` |
| `CreateToolhelp32Snapshot` fails | C# | C# | 0 | `unconfirmed/snapshot_failed` |
| `OpenProcess` denied | C# | C# | 0 | row `state: unattested` |
| `TerminateProcess` denied | C# | C# | 0 | `failed{access_denied}` |
| identity changed at kill time | C# re-read of `GetProcessTimes` on the held handle | C# | 0 | `failed{identity_changed}`, skip |
| `WaitForSingleObject` returns `WAIT_TIMEOUT` | C# | C# | 0 | `failed{wait_timeout}` |
| JS exec timeout | `bounded()` | JS | — | `unconfirmed/snapshot_failed` |
| JSON parse of stdout fails | `settle()` wrapper | JS | — | `unconfirmed/snapshot_failed` |

Exit code 0 always carries a full twelve-field object. Exit code 2 carries no
object. Any other exit code is treated as 2.

### 3.11 Freshness invariant

The helper is called only from `stopOwnedRuntime` after `stopped(run)` is
confirmed, and from the connect gate after `stopped(current)` is confirmed
(§5.4). In both cases the launcher's exit was observed by this process
milliseconds earlier, and `run.core` was observed by this process in this
session. The walk is never called on pids loaded from disk, never called during
startup before a pause, and never called after a crash restart for a run whose
core identity was not observed in this session.

Consequence: there is no staleness window to bound, and no `exitedAt` field is
introduced. If a future revision wants to walk persisted pids, it must add a
timestamp and a bound; R3.10 does not.

---

## 4. Helper

### 4.1 Files

Two new payload files:

- `native/desktop-commander/windows-process-settle.cs`
- `native/desktop-commander/process-settle.mjs`

`windows-process-query.cs` is not edited. It answers "is this pid present /
who are its direct children" with a 256-child cap and a
`QueryFullProcessImageName` requirement per row
(`windows-process-query.cs:42-56,58-79`), which is the wrong shape for a full
table. `windows-process-settle.cs` is the only file in the ordinary payload
(`RUNTIME_FILES`) that calls `TerminateProcess`. `windows-owner-job.cs` also
contains it, but it ships only in the administrator sidecar closure and is not
in `RUNTIME_FILES`.

### 4.2 Compilation

`Add-Type -Path <abs path to windows-process-settle.cs>`, once per invocation.
The file is compiled in place from the installed payload directory. No copy to
`os.tmpdir()`, no `.cs` text embedded in a command string, no `-EncodedCommand`
for the helper.

The encoded-command ceiling measured in
`docs/receipts/2026-11-28-encoded-ceiling-probe.md` is why the helper is not
inlined; it is not a shipped guard. R3.10 adds no size guard and edits no
observation code. The existing 65,536-byte check in the observation path is
unchanged and irrelevant to this helper.

### 4.3 Invocation and escaping

```
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass \
  -Command "& { Add-Type -Path $args[0]; [AgentContinue.ProcessSettle]::Run($args[1]) }" \
  <csPath> <base64 request>
```

Spawned with `child_process.spawn` and an argv array; `shell: false`. The
`-Command` string is a constant literal containing no interpolated value. The
two variable arguments are the `.cs` path and a base64 string, and base64
`[A-Za-z0-9+/=]` cannot be parsed as PowerShell code. There is therefore no
escaping rule to get wrong, and no path is ever interpolated into a script.

`Run` decodes the request, writes one JSON object to stdout, and returns.
`Add-Type` writes nothing on success. Anything on stderr is diagnostic and is
truncated to 2,000 characters before logging.

### 4.4 Request

```
{ "rootPid": <int>, "corePid": <int|null>, "coreTicks": <string|null>,
  "budgetMs": <int>, "maxRows": 2048, "maxClosure": 256, "maxDepth": 64,
  "maxRootChildren": 128 }
```

The caps are passed, not read from a constant inside the C#, so a test can
lower them without recompiling. The JS wrapper always passes the §3.7 values.

### 4.5 Simulate seam

`Run` accepts an optional second mode, `-Simulate <base64 json>` in the
PowerShell invocation, used only by §7.1. In simulate mode the C# takes its
snapshots from the supplied round array instead of the OS, records kill calls
as `requests` without signalling anything, and honours a per-round `sleep` to
burn budget. Parsing, attribution, caps, precedence, reason mapping and the
twelve-field output are the identical code that runs in production. The JS
wrapper never passes this mode; there is no configuration that reaches it.

Simulated round: `{ "rows": ["pid,parentPid,ticks,state", …], "sleep": <ms> }`.
Rows use the same four fields as §3.1 and are parsed by the same parser as the
real snapshot rows.

### 4.6 Kill loop

For each round:

1. Take a snapshot. `null` if incomplete (§3.1) or `CreateToolhelp32Snapshot`
   fails.
2. If `r == 0`: validate the anchor (§3.6). If it fails, stop with
   `anchor_invalid`.
3. Compute `A(S_r, seeds_r)` (§3.3). If `|A| > maxClosure` or depth > `maxDepth`
   or root children > `maxRootChildren` or rows > `maxRows`: stop with
   `claimed`.
4. If `completed(S_r)` (§3.2): stop. `gone`, reason `settled` if `kills > 0`
   else `tree_absent`.
5. If `r == 3` or the budget is exhausted: stop with the precedence ladder on
   `S_r`.
6. Otherwise, order the candidates deepest-first (ties: descending pid) and
   for each: open the handle, re-read `GetProcessTimes` on that handle and
   compare with the snapshot row's ticks, call `TerminateProcess(handle, 1)`,
   wait up to 500 ms, close the handle. Increment `requests` per call and
   `kills` per `WAIT_OBJECT_0`. Record failures in `failed`.
7. `seeds_{r+1} = seeds_r ∪ {pids signalled this round}`.

Handles are closed before the next snapshot, so a process held open by this
walk cannot look absent
(`docs/receipts/2026-11-28-absence-while-handle-open-probe.md`).

### 4.7 Wrapper contract

`process-settle.mjs` exports one function:

```
settle({ rootPid, corePid, coreTicks, budgetMs }) -> Promise<object|null>
```

It never throws. It returns `null` when not win32, when `rootPid` is not a
positive safe integer, or when it could not produce a full twelve-field object;
the caller substitutes a fail-closed object:

```
zero(reason) = { verdict: 'unconfirmed', reason, rootPresent: false,
  rootChildren: 0, kills: 0, requests: 0, survivors: [], failed: [],
  rounds: 0, capped: false, budgetMs, elapsedMs: 0 }
```

with `reason` being `anchor_invalid` for the `rootPid` case and
`snapshot_failed` otherwise.

---

## 5. `lifecycle.mjs` edits

Nine edits. Edits 1–3 add a dependency and a field; edits 4–7 add gates; edits
8–9 wire options. **`stopped()` is not edited.** `status()` is not edited.
`ownAttempt()` is not edited.

### 5.1 Edit 1 — import

```js
import { settle as settleTree } from './process-settle.mjs';
```

### 5.2 Edit 2 — `stopped()` unchanged

Verified text at `lifecycle.mjs:254-262`:

```js
async function stopped(run, budget = io.stopTimeoutMs) {
  if (!run) return true;
  if (!run.exited || !run.core) return false;
  if (run.exitConfirmed) return true;
  try { if (await bounded(io.hasExited(run.core), Math.max(1, budget)) === true) run.exitConfirmed = true; } catch { }
  return run.exitConfirmed;
}
```

This stays byte-identical. `if (!run) return true` is what makes a first-ever
pause return `stopped`; `if (!run.exited || !run.core) return false` is what
keeps a live core from being called stopped; `io.hasExited` is what
`windows-admin-owner.mjs` hooks to set `exitVerified`. The tree gate is added
*around* this function, never inside it.

### 5.3 Edit 3 — the run literal

`lifecycle.mjs:340`:

```js
const run = { child: null, core: null, exited: false, exitConfirmed: false,
  wasReady: false, monitored: false, configured: true,
  tree: null, cancel: new AbortController(), exit: null };
```

`tree` is `null` until a walk has run; the walk's result, once obtained, is
memoized for the life of that run.

### 5.4 Edit 4 — the connect gate

Insert after `if (current && !await stopped(current)) fail('stop_unconfirmed');`:

```js
if (current && !current.tree) current.tree = await walk(current);
if (current && current.tree && !treeGone(current)) fail('stop_unconfirmed');
```

This is the C8/B2 crash-restart site: a run left behind by a crash has
`current.exited === true` and no tree, so the walk runs before any restart.
An existing run whose tree is not gone refuses the connect with the same
`stop_unconfirmed` the caller already handles. `if (current && !current.exited)`
above these lines is not changed.

### 5.5 Edit 5 — the stop path

In `stopOwnedRuntime`, after the confirmation loop and before
`phase = confirmed ? 'stopped' : 'unknown';`:

```js
if (run && confirmed && !run.tree) run.tree = await walk(run);
phase = confirmed && (!run.tree || treeGone(run)) ? 'stopped' : 'unknown';
```

`walk` and `treeGone`:

```js
async function walk(run) {
  if (!run || !run.child || !Number.isSafeInteger(run.child.pid) || run.child.pid <= 0) return null;
  if (process.platform !== 'win32') return null;
  const budgetMs = Math.min(3000, Math.max(1250, io.stopTimeoutMs));
  const core = run.core && Number.isSafeInteger(run.core.pid) ? run.core : null;
  const tree = await io.settleTree({
    rootPid: run.child.pid,
    corePid: core ? core.pid : null,
    coreTicks: core ? core.startTime : null,
    budgetMs,
  });
  return tree ?? zeroSettle('snapshot_failed', budgetMs);
}

function treeGone(run) {
  return Boolean(run && run.tree && run.tree.verdict === 'gone');
}
```

`zeroSettle` is the §4.7 object, defined next to `walk`. `io.settleTree`
defaults to `settleTree`; the fixture layer can replace it.

On non-win32, `run.tree` stays `null` and `phase` is decided exactly as today.
This is the only platform-dependent branch and it is fail-open by design: this
revision is a Windows fix, and pretending to gate on macOS/Linux would be a
behaviour change with no test.

### 5.6 Edit 6 — `closeRuntime`

After `if (!await stopped(current)) fail('stop_unconfirmed');` add:

```js
if (current && !current.tree) current.tree = await walk(current);
if (current && current.tree && !treeGone(current)) fail('stop_unconfirmed');
```

The lease is therefore not deleted while a `dirty` tree stands. This is the
real reason a `dirty` verdict keeps the lease: `fs.unlinkSync(lease)` at
`lifecycle.mjs:498` is unreachable when the gate above fails.

### 5.7 Edit 7 — `status()`

Unchanged. No field is added. `expectedStatus` in
`lifecycle.test.mjs:16-17` is an exact-object comparison and every `deepEqual`
against it must keep passing.

### 5.8 Edit 8 — options

`io` gains `settleTree`, defaulting to the import from edit 1, resolved the
same way `hasExited` and `observeCore` are resolved today.

### 5.9 Edit 9 — the dashboard/receipt surface

`stopOwnedRuntime`'s receipt gains `tree: run.tree` **as a diagnostic only**.
It is not mirrored into `status()`. If the receipt schema is closed to unknown
keys, this edit is dropped; nothing in §3 depends on it.

---

## 6. Worlds, authority, repair, registration

### 6.1 W1 — supervised (job object)

The stager is authoritative. Verified text:

- `$drained = $job.Drain(7000) -and $job.ActiveCount() -eq 0`
  (`Stage-WindowsAdministratorBundle.ps1:2035`)
- `$release = $drained -and ($rootExited -or -not $attempted) -and $innerClear`
  (`:2047`), where `$innerClear` is `Test-AdministratorOwnerInnerLeasesClear`
  = both `controller.lease` and `device-operations.lease` absent (`:588-590`)
- `$record['ok'] = $jobDrained -and $innerLeasesClear -and
  (-not $rootCreationAttempted -or ($rootExitObserved -and $rootExitCode -eq 0))`
  (`:4716-4718`)

A `dirty` verdict does not enter `$release` directly. It blocks release
*through the owner*: `closeRuntime` refuses to delete `controller.lease`, so
`$innerClear` is false, so `$release` is false; and
`windows-admin-owner.mjs` reports `stop-unconfirmed`, so the owner exits 1 and
`$rootExitCode -eq 0` is false. Both halves of the formula fail. No stager
edit is required and none is authorized.

The walk's contribution in W1 is confirmation, not termination: the job drain
is what kills. The two can cut each other short — a drain that kills the owner
mid-walk leaves the walk without a payload, which is `snapshot_failed`, which
is `unconfirmed`, which retains the lease. That is the fail-closed direction.

### 6.2 W2 — unsupervised (no job)

The walk is the only terminator. This is the case the whole revision exists
for: `run.child.kill('SIGTERM')` reaches the launcher, the walk reaches
everything below it.

### 6.3 W3 — welded

The welder has a tombstone and can only observe `gone`. R3.10 does **not**
implement a W3 settle site and makes no claim that W3 is covered. If the
welded path is reachable with children, that is an open defect recorded here,
not something this design closes.

### 6.4 Repair after `dirty` or `unconfirmed`

No code path in the frozen inputs deletes `controller.lease` after a `dirty`
verdict. `lifecycle.mjs:498` is the only unlink and it is unreachable behind
edit 6. The consequences are the intended ones: a resume is refused
(`owner_connect_not_eligible`, `:688-690`), a wake is refused
(`wake-denied-by-unsettled-owner`, `:1973-1975`), and a fresh controller cannot
be opened (`controller_owned`).

There is therefore no one-click repair. The repair, as it exists, is manual:

1. Quit the browser and the extension.
2. Reboot, so that no tree from the previous session survives.
3. Delete `controller.lease` and `device-operations.lease` from the install
   root.

Step 2 is not optional, because deleting a lease while a tree still stands
permits a duplicate core. The extension's repair text must say this. Any claim
that the product repairs itself is withdrawn (§6.4 replaces R3.9 §9.7).

### 6.5 Inventory, version, registration

`RUNTIME_FILES` is exactly 21 entries today (`payload-layout.mjs:6-11`, ending
`'windows-child.mjs', 'windows-process-query.cs'`). Both new files make 23.

Version decision: `BOOTSTRAP_VERSION` `0.3.0` → `0.3.2`. Not `0.3.1`, because
`PROVIDER.version` is already `'0.3.1'` (`payload-layout.mjs:2`) and
`packed.test.mjs:301` asserts `providerVersion: '0.3.1'`; two independent
version surfaces must not read the same. No test asserts `BOOTSTRAP_VERSION`
(`native/bootstrap/bin.mjs:142` only prints it, and two fixtures stub it out),
so the bump needs no test edit.

Registration sites — all eight must be edited, or the install fails closed at
`bootstrap.mjs:70` (`manifest.files.length !== RUNTIME_FILES.length` →
`payload_invalid`):

| # | Site | Edit |
|---|---|---|
| 1 | `native/bootstrap/payload-layout.mjs:6-11` | add both names to `RUNTIME_FILES`; `:1` → `0.3.2` |
| 2 | `native/bootstrap/Prepare-ReleaseNative.ps1:25` | its own runtime list gains both names |
| 3 | `tests/npm-package-tests.mjs:338-343` | `expectedRuntimeFiles` gains both names |
| 4 | `tests/windows-admin-guided-install-tests.ps1:100-105` | admin `$runtime` gains both names (the loop prefixes `app/`) |
| 5 | `scripts/Stage-WindowsAdministratorBundle.ps1:3984-3997` | `Assert-AdministratorInstallClosure` `$runtime` gains both names |
| 6 | `native/bootstrap/packed.test.mjs` | **no edit**: payload names are derived via `verifyPayload`; its `:19` list is a different closure (package files) |
| 7 | `scripts/build-windows-administrator-bundle.mjs` | **no edit expected**: the base payload is staged by bootstrap. §7.4 item 6 detects the case where it is not |
| 8 | `native/bootstrap/bootstrap.mjs` | **no edit** |

Completeness check before running any test:

```
grep -rn "windows-process-query.cs" --include=*.mjs --include=*.ps1 .
```

Every hit is a site that lists the payload closure; each must also list the two
new names, except the hits inside `docs/`. If the check finds a site not in the
table above, the design is incomplete and must be revised.

Upgrade from a `0.3.0` install is **not verified**. The only statement made
here is that a manifest whose length disagrees with `RUNTIME_FILES` fails at
`bootstrap.mjs:70` and that an existing destination directory fails at `:86`
and `:262` (`EEXIST → destination_exists`). Whether an existing install can be
upgraded in place is an open question (§8).

---

## 7. Tests

### 7.1 Helper harness — `process-settle.test.mjs`

Windows-only. On other platforms every case is reported as skipped with the
reason `requires_windows`, not silently omitted. Cases drive the shipped
PowerShell entry through `-Simulate` (§4.5) so the parser, attribution, caps
and precedence are the same code as production. Each case asserts the twelve
fields it depends on, not just the verdict.

1. Root absent, core absent, no rows → `gone/tree_absent`, `kills 0`, `rounds 1`.
2. Root absent, core present with matching ticks, core has one child → kills
   the core and the child (`kills 2`), then `gone/settled`.
3. Root present → `dirty/root_present`, `kills 0`, `rounds 1`, `requests 0`.
4. Root absent, one direct child, child never leaves → `dirty/root_child_present`,
   `survivors [child]`.
5. Root absent, core ticks mismatch → `unconfirmed/anchor_invalid`, `kills 0`,
   `requests 0`.
6. Root absent, 129 direct children → `unconfirmed/claimed`, `kills 0`.
7. Round 1 shows a child whose `parentPid` is a pid killed in round 1 → the
   child is killed in round 2 (B2), then `gone/settled`, `kills 2`.
8. One candidate has `state: unattested` → `failed{unattested}`, and because it
   remains, `dirty/survivor` with that pid.
9. `TerminateProcess` denied → `failed{access_denied}`; the pid remains →
   `dirty/survivor`.
10. Identity changed at kill time → `failed{identity_changed}`; the row is
    absent in the next round → `gone/settled` with a non-empty `failed`
    (proves `failed` does not change the verdict).
11. `WAIT_TIMEOUT` → `failed{wait_timeout}`; absence still decides.
12. Budget: three rounds with `sleep 600` each → `dirty/budget`,
    `elapsedMs ≤ budgetMs + 250`, `rounds ≤ 4`.
13. Rows = 2049 → `unconfirmed/claimed`.
14. Depth 65 → `unconfirmed/claimed`.
15. Settles on the third snapshot → `gone/settled`, `rounds 3`.
16. A row with `ticks "0"` as a direct child → attributed, `failed{unattested}`,
    `dirty/survivor`.
17. A deeper row whose ticks are older than its parent's → not attributed;
    if nothing else is live → `gone`.
18. `rootPid 0` → wrapper returns `null` without spawning; caller's
    `zeroSettle('anchor_invalid')` has `rounds 0`.
19. Output has exactly the twelve keys of §3.9 and `reason` is one of the nine.

### 7.2 Lifecycle fixture dispositions

Because `stopped()` is unchanged and `status()` gains no field, **no existing
assertion changes**. The only fixture work is (a) resolving the new import and
(b) defaulting the stub.

`lifecycle.test.mjs`:

| site | assertion | disposition |
|---|---|---|
| `:16-17` | `expectedStatus` exact object | unchanged (§5.7) |
| `:96, :116, :122, :136, :154, :160, :174, :245, :381, :616` | `deepEqual(status(), expectedStatus(…))` | unchanged |
| `:321, :370, :549, :599` | `runtime 'unknown'` | unchanged: driven by `confirmed === false`, and the walk is not reached when `confirmed` is false |
| `:462-484` | `runtime 'stopped'` then `'unknown'` in one test; `observations === 1` at `:475` | unchanged: `stopped()` still calls `io.hasExited` exactly once; the walk's stub returns `gone` |
| `:513, :524, :552, :660` | dispose rejects | unchanged: these fixtures fail at `stopped()` before any walk |
| `:515, :526, :602` | lease retained | unchanged |
| `:553, :593` | `operation_busy` | unchanged |
| `:596-605` | parent exited without core confirmation | unchanged: `stopped()` false, fail before the walk |
| `:24-28` | fixture copies `['lifecycle.mjs','profile.mjs','tunnel-pins.json']` | **add** `'process-settle.mjs'` |
| services | `hasExited` shim | **add** `settleTree: services.settleTree ?? (async () => goneTree)` where `goneTree` is the twelve-field `gone/settled` object |

Copy-list sites that need the name added (five):

- `lifecycle.test.mjs:24-28`
- `device-owner.test.mjs:73`
- `device-owner.test.mjs:370`
- `device-owner.test.mjs:570`
- `device-server.test.mjs:29`

Direct-import sites that need nothing, because the import resolves in the
source tree:

- `windows-admin-owner.test.mjs:15` (`import … from './lifecycle.mjs'`; its 9
  `openController(` sites keep passing `hasExited`, which still exists)
- `tunnel.test.mjs`, `tunnel-supervision.test.mjs`, `hosted-acceptance-window.mjs`,
  `device-owner.mjs`, `windows-admin-owner.mjs`

`tunnel.test.mjs:650-690` is explicitly **not** stubbed to the same default:
the real-controller block keeps production defaults (M10), so a real stop there
runs the real walk with the real `stopTimeoutMs`. On a machine where the walk
cannot run, that test fails loudly rather than passing on a stub.

New lifecycle tests (added, none modified):

- pause with `settleTree → dirty` → `status().runtime === 'unknown'`, lease
  retained, `dispose` rejects with `stop_unconfirmed`.
- pause with `settleTree → unconfirmed` → same.
- connect with a crashed run (`exited: true`, no tree) and
  `settleTree → gone` → restart proceeds.
- connect with a crashed run and `settleTree → dirty` → `stop_unconfirmed`.
- `settleTree` is called at most once per run (`call count === 1`).

### 7.3 Pins

Every `file:line` in this document was read in the working tree at freeze time:

| pin | text |
|---|---|
| `lifecycle.mjs:254-262` | `stopped()` as quoted in §5.2 |
| `lifecycle.mjs:340` | run literal |
| `lifecycle.mjs:498` | `fs.unlinkSync(lease)` |
| `process-observation.mjs:97` | `{ pid, startTime, executable }` |
| `process-observation.mjs:132` | same identity shape |
| `windows-process-query.cs:54` | `created.ToString(CultureInfo.InvariantCulture)` |
| `payload-layout.mjs:1-2` | `0.3.0` / `PROVIDER 0.3.1` |
| `payload-layout.mjs:6-11` | 21 `RUNTIME_FILES` |
| `bootstrap.mjs:70` | length/bytes compare |
| `bootstrap.mjs:86` | exact directory compare |
| `bootstrap.mjs:262` | `mkdirSync(root, { mode: 0o700 })`, `EEXIST` |
| `Stage-…ps1:2035, :2047, :4716-4718` | `$drained`, `$release`, `$record.ok` |
| `Stage-…ps1:588-590` | both leases absent |
| `Stage-…ps1:688-690`, `:1973-1975` | connect / wake refusals |
| `packed.test.mjs:301` | `providerVersion: '0.3.1'` |

A pin that no longer matches is a stale design, not an implementer's freedom.

### 7.4 Acceptance

1. `node --test native/desktop-commander/*.test.mjs` green, including the five
   copy-list fixtures.
2. `node --test native/bootstrap/*.test.mjs` green, including `packed.test.mjs`
   and `npm-package-tests.mjs` (payload length 23).
3. Real branching tree, shipped wrapper, real `stopTimeoutMs`: launcher spawns
   a child that spawns a grandchild; pause → `gone/settled`, `kills ≥ 2`, and
   `Get-Process` confirms all three pids are gone. This is the case R3.9 never
   demonstrated.
4. Real zero-kill path: pause with a core that exited cleanly and no children →
   `gone/tree_absent`, `kills 0`, and the lease is deleted.
5. Real `dirty`: a child that ignores nothing but is deliberately left alive by
   a launcher that exits first → pause reports `unknown`, the lease remains, a
   second connect refuses with `stop_unconfirmed`, and the repair of §6.4 is
   performed manually and observed.
6. Ticks parity: for a live core, `settle`'s snapshot row for `corePid` has
   `ticks` byte-identical to `run.core.startTime`. If this fails, the encoding
   in §3.1 is wrong and the design must be revised before anything else.
7. Staging: `Prepare-ReleaseNative.ps1` produces a payload of 23 files and a
   `payload-manifest.json` that `verifyPayload` accepts.
8. Bundle: if `build-windows-administrator-bundle.mjs` is exercised, the
   produced closure contains both new names and
   `Assert-AdministratorInstallClosure` passes. If the bundle cannot be built in
   the implementer's environment, this item is recorded as unobserved, not
   passed.
9. Record the observed worst-case `elapsedMs` for case 3 and for a loaded
   machine (one that triggers the unattested-row path). If the worst case
   exceeds `budgetMs`, revise §3.8 rather than raising the floor locally.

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
round over the files of §0.1 returns READY with no blocking finding under the
eleven clause groups C1–C20, R1–R11, B1–B12, M1–M11 and m1–m8. Any blocking
finding forces a new revision and a new round; a review verdict is not a human
signoff, and this document makes no claim beyond what §7.4 observes.