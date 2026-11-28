# Tree-kill prototype: identity-verified TerminateProcess (2026-11-28)

Label: **exploratory prototype**. Scratch scripts lived outside the repository
(`%TEMP%\ac-treekill-proto`), one run, one machine (Windows 10.0.26300 x64,
Node v24.16.0, Windows PowerShell 5.1). This receipt feeds the R3.4
reconciliation; it does not modify the frozen design and does not by itself
authorize implementation.

## Question

R3.4 replaces `taskkill /T /F` with in-process
`OpenProcess(PROCESS_TERMINATE|PROCESS_QUERY_LIMITED_INFORMATION|SYNCHRONIZE)`
→ `GetProcessTimes` identity compare → `TerminateProcess(handle, 1)`,
deepest-first. Untested claims:

1. Does that kill path work from a single PowerShell spawn with the C# embedded
   via `Add-Type`, deepest-first over a real 3-level chain?
2. Is the measured wall clock consistent with the design's "typical ≈1.0-1.5 s"
   budget for one spawn?
3. Is an `OpenProcess` re-probe after the kill valid evidence that a process is
   *gone*?

## Method

`root.mjs` (node) → spawns `mid.mjs` (node) → spawns a leaf node sleeping
60 s/interval. PIDs written to `pids.json`.

`probe.ps1 -Root <pid>`:

- `Add-Type` C#: `Creation(pid)` (open QUERY|SYNC, return creation FILETIME),
  `Kill(pid, expected)` (open TERMINATE|QUERY|SYNC, compare creation ticks,
  `TerminateProcess`).
- BFS over `Win32_Process` rows from the root with `childStart >= parentStart`,
  deepest-first kill loop, expected ticks captured per row before killing.
- Confirm phase: re-run `Creation(pid)` after 150 ms; equal ticks ⇒ "survivor".

## Observed

`pids.json`: `{"root":185084,"mid":187376,"leaf":146340}` (reused pid values
from earlier exits; startTime comparison, not pid, is what the probe keys on).

Probe output (verbatim fields):

```
walked: 3
order: [185084, 187376, 146340]          (BFS)
results: 146340 killed, 187376 killed, 185084 killed   (deepest-first)
survivors: [185084, 187376, 146340]
elapsedMs: 1073
exit: 2
```

The background shell task that hosted the chain terminated with exit code 1
(consistent with forced termination).

CIM re-check roughly 7 s later:

```
Get-CimInstance Win32_Process -Filter 'ProcessId=185084 or ProcessId=187376 or ProcessId=146340'
(no rows)
```

## Findings

1. **The kill mechanism works.** One spawn, embedded C#, deepest-first, all
   three chain members terminated; none remained at the CIM re-check. Identity
   compare passed (`identity_mismatch` never fired), i.e. the exit path is
   reachable without `taskkill`.

2. **Budget is consistent with R3.4.** 1,073 ms for one spawn covering
   `Add-Type` compile, CIM enumeration, 3× (identity capture + kill), a 150 ms
   sleep, and the confirm pass — at the low end of the design's 1.0-1.5 s.

3. **`OpenProcess` re-probe is NOT liveness evidence (design-relevant).**
   All three terminated processes were still openable via `OpenProcess` and
   still returned the original creation FILETIME 150 ms after their kills.
   A terminated process object persists while any handle references it (the
   hosting shell/job retained handles), and `GetProcessTimes` succeeds on such
   objects. So "open + same ticks" means *object still referenced*, not
   *process alive*. The prototype's confirm phase used exactly that probe and
   misreported all three as survivors.

   Consequences for R3.4 §3 step 6 / §5 `Confirm`:
   - Confirmation must be **enumeration-based** (`Win32_Process`/`Take`
     absence, where a terminated object is not listed; a listed pid with a
     different startTime means gone-and-reused). That is what the design
     already specifies — this run shows why the alternative is broken.
   - Do **not** add an `OpenProcess`-based "is it gone" shortcut, including in
     the CLI-less C# path. Optional refinement: after `TerminateProcess`,
     `WaitForSingleObject(retained handle, smallTimeout)` is a valid
     termination signal and costs no re-enumeration; if adopted, it must be an
     addition to, not a replacement for, the enumeration-based verdict.

## Limits

- One machine, one 3-level node chain, one run; timings are single-sample.
- The reuse path (`identity_mismatch`) and the ACCESS_DENIED path were not
  exercised.
- BFS caps in the prototype were coarse (`order < 64`), not the design's
  separate 64/4096/256 caps.
- The prototype compared kernel FILETIME ticks in both phases; CIM start times
  were used only for BFS ordering, so cross-source identity consistency
  (snapshot vs C# comparator) remains for the integration fixture.