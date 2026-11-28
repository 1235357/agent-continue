# Receipt — `Settle()` prototype size, compile path, and live tree

Date: 2026-11-28 UTC. Host: Windows 10.0.26300 x64, Windows PowerShell 5.1
(`System32\WindowsPowerShell\v1.0\powershell.exe`), Node v24.22.1, repository at
`04d5cb5`. Scratch files under `%TEMP%\ac-settle-proto`; nothing in this receipt
is product code, and no product file was modified.

Purpose: decide, before freezing R3.9, whether an implementable `Settle()` fits
the 11,840 B inline `-EncodedCommand` budget (R3.7 §3.8 / encoded-ceiling
receipt), and whether a live walk behaves as designed.

## Artifact

A C# 5 class `AcTreeSettle` implementing the R3.9 contract at prototype
quality: Toolhelp32 entries-only `Snapshot()` with `ERROR_NO_MORE_FILES` (18)
and pid-4 corroboration, anchor ladder, tick-matched live-core BFS with
depth/closure/row caps, deepest-first `TerminateProcess` + `WaitForSingleObject`,
three confirmation rounds, JSON output. It also carries a test seam: when the
`rowsPath` argument is non-empty, each confirmation snapshot is read from one
line of `pid,parentPid;...` pairs instead of live enumeration.

Measured size: **16,105 bytes** (UTF-8 source file).

## Measurements

```
# Add-Type -TypeDefinition (inline, as observeCore does today)
bytes=16105 cold_ms=290

# Add-Type -Path (compile from the .cs file itself)
path_bytes=16105 path_cold_ms=190
```

Live tree (`node driver.js` → `node -e` child), core ticks read from
`Process.StartTime.ToFileTimeUtc()`, budget 3000 ms:

```
driver=144620 child=174780 ticks=134403639549430191
settle_ms=239
{"verdict":"gone","reason":"tree_absent","anchor":"live","walked":3,
 "closure":[184556,174780,144620],"killed":[184556,174780,144620],
 "failed":[],"survivors":[],"rounds":1,"elapsedMs":228,
 "rootPresent":false,"rootChildPresent":false}
still_alive=
```

Both recorded pids were absent 500 ms later; the walk reported all three
closure pids killed, core last.

Injected-row cases (rowsPath seam), budget 1500 ms:

```
[dead-core-child]      dirty/survivor   anchor dead  survivors [[300,555]]  rootChildPresent true
[dead-core-root-child] dirty/root_present anchor dead survivors []          rootChildPresent true
[dead-core-absent]     gone/no_child     anchor dead  0 kills
[root-rule-absent]     gone/tree_absent  anchor root  0 kills
[root-rule-child]      dirty/survivor    anchor root  survivors [[200,999]]
[no-pid4]              rejected: snapshot_unattested
[anchor-mismatch]      unauthorized/tick_mismatch anchor mismatch 0 kills
```

## Findings

1. **The inline ceiling cannot hold `Settle`.** 16,105 B is 4,265 B over the
   11,840 B `-EncodedCommand` limit; trimming the test seam and JSON builder
   would not credibly recover a quarter of the source. The R3.7 plan to grow
   `windows-process-query.cs` by `Snapshot()` + `Settle()` inside 6,722 B is
   not implementable. R3.9 therefore compiles the settle helper with
   `Add-Type -Path` from a private temp copy of a shipped `.cs`, which removes
   the command-line source ceiling for that helper. The 11,840 B guard stays
   only on the unchanged `observeCore` path.
2. **`-Path` cost is size-insensitive at this scale.** 190 ms cold for
   16,105 B versus 308 ms measured for the 5,118 B inline source in the
   earlier receipt; the CodeDom start-up dominates. A `budgetMs + 5000`
   `execFile` timeout covers compile plus one walk for every accepted budget.
3. **The live walk matches the contract.** Live anchor matched by FILETIME,
   BFS found the descendants, kills were deepest-first with core last,
   confirmation round 1 found no member, straggler, root row, or root child,
   and returned `gone/tree_absent` in 228 ms.
4. **Zero-kill paths behave as designed.** Dead core with a child of the core
   is `dirty/survivor` with the row listed; dead core with a child of the root
   is `dirty/root_present`; both absent is `gone`; a snapshot without pid 4 is
   rejected; a tick mismatch is `unauthorized` with zero kills.
5. **`rootChildPresent` labelling in the prototype is imprecise.** On the
   dead-core-child case the prototype sets it from `parentPid == corePid`, not
   `parentPid == rootPid`. R3.9 defines the field strictly as
   `parentPid == rootPid`; the prototype output is evidence for the verdicts,
   not for that field.

## Limits

- One machine, Node v24.22.1, PowerShell 5.1, single samples; 190/290 ms and
  228 ms are observations, not bounds.
- The prototype carries a test seam and a verbose JSON builder; the production
  file may differ in size. R3.9 therefore keeps a 64 KiB sanity cap on the
  settle source rather than treating 16,105 B as a target.
- The closure contained one node (184556) beyond the two pids the driver
  printed. The walk found it by `parentPid`; this receipt does not explain it
  (the `-e` child was expected to be childless) and records it rather than
  asserting an explanation.
- The reuse, access-denied, budget-exhausted, and straggler paths were
  exercised only through injected rows, not on real processes.
- This prototype does not test the supervisor drain, the release gate, or the
  lifecycle integration; those remain acceptance items.