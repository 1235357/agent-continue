# DESIGN v3.5.1 — Pause = whole-tree termination — Revision 3.8 (delta)

Status: **frozen candidate, not ready.** This revision is a delta over
`docs/DESIGN-v3.5.1-PAUSE-TREE-TERMINATION-R3.7.md`. Where the two differ,
**R3.8 wins**; every R3.7 section not named here is retained unchanged and is
part of the frozen input set. R3.6 is withdrawn as a design; its reports are
retained as evidence.

Revision 3.8 exists because the R3.6 cold-criticism report
(`docs/reviews/2026-11-28-v3.5.1-r3.6-criticism.md`) established two facts
R3.7 did not have:

1. Kills keyed on a **dead** core or a **never-captured** core are unsound:
   the pid may have been recycled, so `parentPid == C` and
   `ticks >= T` admit a stranger's tree (findings 6, 7, 13).
2. A complete `KILL_ON_JOB_CLOSE` job implementation **already ships**, and
   the stager starts the administrator owner into it and drains it on stop
   (findings 9). R3.7 §4 rejected the job on a false premise.

R3.8 therefore narrows the walk to what can be proven from one live,
tick-matched core, and names the shipped job drain as the authoritative
tree terminator in supervised mode.

## 0. Frozen inputs (additions to R3.7 §0)

| Input | Anchor |
|---|---|
| R3.7 design | `docs/DESIGN-v3.5.1-PAUSE-TREE-TERMINATION-R3.7.md` |
| R3.6 comprehension report | `docs/reviews/2026-11-28-v3.5.1-r3.6-comprehension.md` |
| R3.6 criticism report | `docs/reviews/2026-11-28-v3.5.1-r3.6-criticism.md` |
| Pre-implementation baseline | `docs/receipts/2026-11-28-pre-implementation-green-baseline.md` |
| Add-Type probe | `docs/receipts/2026-11-28-addtype-compile-probe.md` |
| Job source | `native/desktop-commander/windows-owner-job.cs` (:25-40 create + limit, :40-98 create-suspended-into-job + membership, :132-146 drain) |
| Stager wiring | `scripts/Stage-WindowsAdministratorBundle.ps1` (:1705-1732 compile, :1982-1988 start owner into job, :2000-2028 wait/pause intent, :2032-2047 drain + terminal receipt) |
| Runtime contract | `docs/RUNTIME-ACCEPTANCE.md:5991-6026` (job checkpoint, drain, receipts, limits) |
| Lifecycle sites | `native/desktop-commander/lifecycle.mjs:448-467`, `:253-271`, `:311-374`, `:491-501`; `lifecycle.test.mjs:454`, `:560-575`, `:679-684` |
| Embedding site | `native/desktop-commander/process-observation.mjs:32-61` (embeds the .cs; 65536 B guard) |

Frozen by the sibling manifest `docs/reviews/2026-11-28-v3.5.1-r3.8-freeze-manifest.json`,
which records the SHA-256 of this file and of every other review input. The
manifest is written after this file's last byte and is not itself hashed; the
commit is the authoritative freeze. A reviewer must record the hashes it
actually read.

## 1. What R3.8 changes

### 1.1 Soundness invariants

- **I1 (verified kill set).** A pid is killed only if it was opened in this
  walk and its creation ticks were checked against a bound derived from a
  **live, tick-matched core**. No exception.
- **I2 (dead anchor authorizes nothing).** If the core row is absent, or the
  core was never captured, the walk kills **zero** pids. Such a run can only
  report `gone` when nothing attributable is left to kill (`gone` is a
  statement about the snapshot, not the product of kills), otherwise `dirty`.
- **I3 (straggler closure).** Confirmation requires that no row exists whose
  `parentPid` is any killed closure pid. A child spawned between the snapshot
  and its parent's termination persists with that `parentPid`; treating it as
  absent would falsely yield `gone`.
- **I4 (enumeration corroboration).** A snapshot used for a verdict must
  contain the System row (`pid == 4`) and at least one row; `Snapshot()`
  throws on an empty enumeration. Injected test rows must include pid 4.
- **I5 (authority).** In supervised mode the authoritative terminator is
  `WindowsOwnerJob.Drain`: the owner is a job member, every descendant
  (launcher, `host.mjs`, MCP children) inherits membership at creation, and
  `TerminateJobObject` plus `ActiveCount == 0` is the settlement record. The
  in-owner walk is a fast, graceful path that must never be the only
  evidence for a tree it cannot attribute.

### 1.2 Consequences for the previous ladder

- R3.7 rule 0 kills and rule 2 kills are **withdrawn** (findings 6, 7, 13).
- The 30 s freshness gate is **withdrawn**; with zero kills it protected
  nothing.
- R3.7's sentence "members are compared by pid only: a reused pid fails
  closed" was false for the kill phase; I1 now makes it true.

## 2. Added evidence

- `windows-owner-job.cs` is real, compiled by the stager from archive bytes,
  and tested for a root/child/grandchild tree plus an outside survivor
  (`tests/windows-owner-job-tests.ps1`) and for abrupt broker loss
  (`tests/windows-high-browser-job-fixture.ps1`). Microsoft documents that a
  child created by a job member joins the job unless `CREATE_BREAKAWAY_FROM_JOB`
  is used; the job here enables no breakaway and does not pass the job handle
  to the child (`windows-owner-job.cs:72-77`, `inheritHandles: false`).
- Add-Type of the current 5118 B query source measured **308 ms** cold
  (`docs/receipts/2026-11-28-addtype-compile-probe.md`), replacing the
  unmeasured 0.7 s figure.

These establish that the job drain is a viable authority; they do **not**
establish that the tunnel launcher actually joins the owner's job on an
installed system. That is an acceptance case (§6.3), not a claim of this
design.

## 3. Revised contract (supersedes R3.7 §3.3 and §3.6)

### 3.1 Inputs and surface

R3.7 §3.1, §3.2, §3.4, §3.5, §3.7, §3.8 are retained, with these changes:

- `reason` gains `straggler`.
- `anchor` remains `live|dead|root|mismatch`; `dead` and `root` now always
  accompany zero kills.
- `Snapshot()` throws on an empty enumeration instead of returning `[]`.
- The C# must compile under Windows PowerShell 5.1's CodeDom provider
  (C# 5): no interpolation, expression-bodied members, `?.`, `out var`, or
  digit separators.

### 3.2 Anchor ladder (replaces R3.7 §3.3)

Let `C = core.pid`, `T = core.startTime` as `ulong`.

1. **A row with `pid == C` exists.** Open it
   (`TERMINATE|QUERY_LIMITED_INFORMATION|SYNCHRONIZE`) and read ticks.
   - open fails 5 ⇒ `dirty`, `anchor:'live'`, `reason:'anchor_open_denied'`,
     zero kills.
   - open fails otherwise ⇒ one fresh `Snapshot()`; `C` present with any
     ticks ⇒ `dirty`/`anchor_open_denied`; `C` absent ⇒ go to 2.
   - ticks ≠ `T` ⇒ `unauthorized`, `anchor:'mismatch'`, zero kills.
   - ticks == `T` ⇒ `anchor:'live'`; closure starts at `{C,T,0}` and the
     §3.4 BFS and the §3.5 kill loop run **for this case only**.
2. **No row with `pid == C` (dead core).** Zero kills. Then:
   - no row has `pid == C` or `parentPid == C` **and** no row has
     `pid == rootPid` ⇒ `gone`, `anchor:'dead'`, `reason:'no_child'`.
   - otherwise ⇒ `dirty`, `anchor:'dead'`, `reason:'root_present'` when only
     a root row remains, else `reason:'survivor'` with those rows listed in
     `survivors`; their ticks are unknown and are reported as the `"0"`
     sentinel (accepted by the wrapper only inside `survivors`, never as an
     anchor).
3. **Rule 0 — `corePid == 0`.** Zero kills. `rootPresent` = any row with
   `pid == rootPid`.
   - `!rootPresent` ⇒ `gone`, `anchor:'root'`, `reason:'tree_absent'`.
   - `rootPresent` ⇒ `dirty`, `anchor:'root'`, `reason:'root_present'`.
   `rootPid == 0` is treated as `rootPresent == false`.

The launcher pid is never opened and never killed (retained from R3.7 C3);
`stopOwnedRuntime` terminates the launcher itself before calling `Settle`, so
"launcher alive" in a walk means only that its exit is not yet confirmed.

**Stated residual (§3.9(1) extension).** Inside rule 1, a pid that dies and is
recycled **between the snapshot and its kill** could be killed wrongly. The
window is a few milliseconds, the parent handle is open, and the substitution
would require the kernel to recycle that exact pid inside the walk; it is
accepted and recorded, not eliminated. Dead anchors have no such window
because they never kill.

### 3.3 Kill loop (R3.7 §3.5 retained, budget tightened)

Unchanged except: the `execFile` timeout is `budgetMs + 2000` (covers 308 ms
compile, one walk, and margin), and every `WaitForSingleObject` uses
`max(0, min(500, budgetMs - elapsed))`. A loop that reaches the budget returns
`dirty`/`budget` with untouched members listed as survivors. Worst-case
blocking is therefore bounded by `budgetMs` plus ≤ 256 syscalls.

### 3.4 Confirmation (replaces R3.7 §3.6)

Up to 3 rounds. Each round: `Sleep(min(150, remaining))`; if remaining ≤ 0 ⇒
`dirty`/`budget`; take a fresh `Snapshot()` (or the injected round snapshot);
compute:

- `rootPresent` = any row with `pid == rootPid` (`false` when 0);
- `memberPresent` = any closure pid present;
- `straggler` = any row whose `parentPid` is a closure pid that is itself
  absent from this snapshot and was in the kill set.

`gone` requires `!rootPresent && !memberPresent && !straggler`. Otherwise the
next round; after round 3 ⇒ `dirty` with `reason:'survivor'` (member present),
`'straggler'` (straggler present), or `'root_present'` (only root).

### 3.5 What `gone` now means

`gone` means: no row with the core pid, no child of it, no root, no closure
member, and no child of any killed member, seen in an enumeration that
contains System. It never rests on kills of unattributable pids.

**Stated limit.** `gone` is a statement about rows that remain *attributable*
through this snapshot. It cannot prove the absence of an orphan whose linking
ancestor row has already vanished: if tool A spawned B and A's row is gone,
B's `parentPid` names a pid no row carries, and no BFS from the core or the
root reaches it. Such an orphan is a job member and is killed by the
supervisor's drain (I5) in supervised mode; unsupervised, it is the residue
listed in §3.9(1). Calling this "gone" is therefore a local settlement claim,
not a whole-machine absence proof, and the phase table must be read that way.

## 4. Alternatives rejected (replaces R3.7 §4)

**Job drain is present and authoritative; the walk is auxiliary.** The job
was not an alternative to consider but a fact to score:

- `windows-owner-job.cs:25-40` creates the job with
  `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`; `:40-98` starts the root suspended
  through a job-list attribute, verifies `IsProcessInJob` before resume, and
  does not inherit handles; `:132-146` calls `TerminateJobObject` and polls
  `ActiveCount` until zero.
- The stager compiles it from sealed bytes (`Stage-…:1705-1732`), starts the
  Node owner into it (`:1982-1988`), and on stop drains it and records
  `jobDrained` plus `innerLeasesClear` in a terminal receipt (`:2032-2047`).
- `RUNTIME-ACCEPTANCE.md:6000-6026` states the owner is the fixed Node root,
  membership is verified before resume, and a drain covers root, child, and
  grandchild with an outside process kept alive.

What remains for the in-owner path is that the owner **cannot** drain its own
job without terminating itself and its control channel. So:

- the walk handles the live-core case quickly and gracefully;
- every uncertain case fails closed with zero kills;
- in supervised mode the supervisor's drain settles the tree regardless, and
  the terminal receipt is the settlement evidence.

**Rejected: nested launcher job.** A second job created before resuming the
launcher would remove the walk entirely, but the creator must be a native
process; today only the stager (PowerShell + compiled class) can do that, and
routing the launcher through a new job-host would change `capture()`'s
assumption that `run.child` is the launcher. It is the named successor
(§10), not this revision.

**Rejected: walk-by-recycled-pid with tick gates (R3.7 rules 0/2).** Ticks
cannot distinguish a stranger's child from a dead ancestor's child; the only
sound filter is "the anchor was alive and matched when this walk started",
i.e. rule 1.

## 5. `lifecycle.mjs` integration (supersedes the walk body in R3.7 §5)

Everything in R3.7 §5 is retained except:

1. **Deferred, memoized start.** Both call sites share one walk:

   ```
   const walkOnce = () => run.treePromise ??= (async () => {
     await null;                       // keep C1: no timer before dispose() returns
     return walk(run);
   })();
   run.tree = await walkOnce();
   ```

   `walk` is unchanged in shape from R3.7 §5 (try/catch, non-object output ⇒
   `unconfirmed`) but passes no freshness gate; `rootPid` and `core` only.
   The memoized promise never rejects.
2. **Gate semantics.** `stopOwnedRuntime`, `status()`, and `connect` treat
   `run.tree?.verdict === 'gone'` as settled; a memoized non-`gone` verdict is
   never re-walked in the same run. `run === null` remains settled (D2/D5).
3. **Insertion point.** Between `:458` (`bounded(run.capture)`) and `:459`
   (`let confirmed`), as R3.7; the `await null` above is what keeps
   `lifecycle.test.mjs:567`'s synchronous `timers.length === 1` valid.
4. **Embedding guard.** `process-observation.mjs:35-37` switches from
   `> 65536` to the measured `withinEncodedLimit` (11840 B) and the same
   exported constant is used by `settleTree`, so a source growth that breaks
   `observeCore` also fails the settle unit test (finding 8).
5. **Phase table** is unchanged from R3.7 §5: only `gone` yields `stopped`.

## 6. Tests and acceptance (delta over R3.7 §6)

### 6.1 Unit cases (revised; replaces R3.7 §6.2's case list)

1. live core, clean tree ⇒ kills deepest-first, `gone`, `rounds ≤ 3`.
2. live core, member survives ⇒ `dirty`, `survivor`.
3. live core, child spawned after snapshot with killed parent ⇒ `straggler`,
   `dirty`.
4. live core, open 5 on member ⇒ `dirty`, zero kills.
5. live core, tick regression ⇒ `unauthorized`, zero kills.
6. live core, anchor open 5 ⇒ `dirty`, zero kills.
7. live core, budget exhausted ⇒ `dirty`, survivors, elapsed ≤ budget + skew.
8. dead core, children present ⇒ **zero kills**, `dirty`, ticks `""`.
9. dead core, nothing present, root absent ⇒ `gone`, zero kills.
10. dead core, root row present ⇒ `dirty/root_present`, zero kills.
11. core never captured, root absent ⇒ `gone`, zero kills.
12. core never captured, root present ⇒ `dirty`, zero kills.
13. snapshot without pid 4 ⇒ `unconfirmed` (wrapper), helper never called.
14. empty/invalid helper JSON, timeout, missing source ⇒ `unconfirmed`.
15. `rows > 2048`, closure > 256, depth > 64, ctor throws ⇒ fail closed.

Injected snapshots must include pid 4 and a plausible parent. Each test names
the production change that would make it fail (newer-stranger pid echo for 3
and 10; kill of root for 12).

### 6.2 Fixture inventory

R3.7 §6.1 is retained unmodified; no new construction sites are introduced.

### 6.3 Observed acceptance (adds one case; R3.7 §6.3 retained)

5. **Job settlement of the tunnel tree.** In a disposable staged bundle,
   start the owner, let it start the tunnel, record `rootPid`, launcher pid,
   and `host.mjs` pid; signal pause; require the supervisor to publish a
   terminal receipt with `jobDrained: true`, `job.ActiveCount() == 0`, and
   `rootExitObserved: true`, with all three recorded pids gone and an outside
   process alive. This is the first test of I5 for the tunnel tree and is
   **required before any pause change ships**.

## 7. Failure-mode mapping (adds rows to R3.7 §7)

| Outcome | phase | Public | Recovery |
|---|---|---|---|
| dead core / core null, zero kills, `dirty` | `unknown` | `stop_unconfirmed` | supervised: supervisor sees pause intent and drains the job (`Stage-…:2001-2008`, `:2035`); receipt records settlement. Unsupervised: remains unconfirmed; operator restarts. |
| `straggler` | `unknown` | `stop_unconfirmed` | same; the straggler is by construction a job member, so the drain kills it. |
| `unauthorized`/mismatch | `unknown` | `stop_unconfirmed` | no kills; same drain path. |

No outcome in this table authorizes killing a pid that was not verified live
in this walk.

## 8. Decision ledger — R3.6 criticism

| # | Finding | Decision |
|---|---|---|
| 1 | Kill loop unbounded vs timeout | ACCEPTED — stopwatch budget, remaining-budget waits, timeout `budget + 2000` (§3.3). |
| 2 | Resurrection of unopened members | ACCEPTED — open 5 ⇒ dirty/zero kills; straggler rule I3. |
| 3 | Contradictory insertion point | ACCEPTED — between `:458`/`:459`, deferred start (§5.1, §5.3). |
| 4 | `Date.now` unusable | ACCEPTED — `performance.now` retained from R3.7. |
| 5 | `run === null` phase | ACCEPTED — null is settled (R3.7 D2/D5). |
| 6 | Dead-core rule 2 kills strangers | ACCEPTED — rule 2 kills withdrawn; dead core ⇒ zero kills; job drain authoritative (§4). |
| 7 | Non-openable child ⇒ permanent dirty | ACCEPTED — core-null path is zero-kill and supervised recovery is named (§7). Not claimed permanent-free unsupervised. |
| 8 | Shared .cs embed coupling | ACCEPTED — both call sites use the 11840 B guard (§5.4). |
| 9 | Job object premise false | ACCEPTED — §4 rewritten; job scored as authoritative; nested-job successor named. |
| 10 | (text lost) | NO ACTION — recorded as an access gap, not reconstructed. |
| 11 | Concurrent walks | ACCEPTED — memoized `run.treePromise` (§5.1). |
| 12 | Empty snapshot accepted | ACCEPTED — pid-4 corroboration, empty enumeration throws (§3.1, I4). |
| 13 | Newer stranger under member pid | ACCEPTED — no kills from dead anchors; live-chain ms residual stated (§3.2). |
| 14 | Add-Type 0.7 s unmeasured | ACCEPTED — 308 ms receipt; margin raised to 2000 ms. |

R3.7 D1–D18 remain in force except where this table withdraws them
(rule 0/2 kills, 30 s freshness, pid-only-fails-closed claim).

## 9. Withdrawals

- R3.7 §3.3 rule 0 kill of `parentPid == rootPid` rows.
- R3.7 §3.3 rule 2 kill of `parentPid == C` rows and its tick gate.
- R3.7 §5's 30 s `exitedAt` freshness gate.
- R3.7's "members are compared by pid only … fails closed" as a property of
  the kill phase (now only of confirmation).
- R3.7 §4's claim that a job object needs a larger native shim than exists.
- The 0.7 s Add-Type figure.

## 10. Open items before implementation

1. **Fresh readiness review** over R3.7 + R3.8 + both R3.6 reports + receipts.
   Implementation is blocked until READY. Past verdicts are not carried
   forward.
2. **Supervisor pause wiring.** This design relies on: durable pause clears
   run intent, the supervisor stops giving the owner a bounded graceful stop,
   then drains the job and writes the terminal receipt. `Stage-…:1975-2028`
   and `RUNTIME-ACCEPTANCE.md:6024` describe it; no receipt in this change
   exercises pause→drain for the tunnel tree (only §6.3 will). The reviewer
   must verify the described wiring against the actual control flow and
   either cite it or keep this item open.
3. **Add-Type re-measurement** and final source size once `Snapshot()` and
   `Settle()` exist; both must stay within 6722 B and compile under C# 5.
4. **Phase 0 §2.2** real-tunnel snapshot still requires the user's
   confirmation to start the tunnel.
5. **Product decision** (not required for pause correctness): pursue the
   nested launcher job successor, or accept the live-core walk plus job drain
   indefinitely.