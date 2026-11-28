# Dead-root attribution and exit-code probe (2026-11-28)

Label: **exploratory prototype**, second of two. Scratch scripts lived outside the repository
(`%TEMP%\ac-deadroot-proto`), one run each, one machine (Windows 10.0.26300 x64, Node v24.22.1,
Windows PowerShell 5.1). These results feed the R3.5 reconciliation; they do not modify the frozen
design and do not by themselves authorize implementation.

The first prototype (`docs/receipts/2026-11-28-treekill-prototype.md`) walked from a **live** root and
killed deepest-first. That ordering is not available to the product: `lifecycle.mjs:455` must keep
signalling the launcher synchronously (`lifecycle.test.mjs:568` pins the signal inside the
dispose-before-pause interleaving), so any tree walk necessarily begins with the launcher already dead.
R3.4 had deleted dead-root attribution as unproven. This run tests exactly that case.

## Experiment A — attribution after creator death

Method (faithful product order):

1. `root.mjs` (node, `detached`, stdio ignored) → `mid.mjs` → `leaf.mjs` (node, 1 s interval each).
2. C# `OpenProcess(PROCESS_TERMINATE)` → `TerminateProcess` on **the root only** (the process the
   controller owns a handle to); creation-tick compare before terminating.
3. Sleep 300 ms (the launcher is gone before any walk begins).
4. BFS over `Win32_Process` rows by `ParentProcessId` from the root pid; two levels.
5. Deepest-first kill of each found row, each with a creation-tick compare on the opening handle.
6. Sleep 300 ms; re-enumerate every seen pid, and every child of every seen pid.

Observed (verbatim stdout, one line):

```
{"root":169944,"rootResult":"killed","walked":2,"order":[145576,140504],
 "killed":[140504,145576],"failed":[],"survivors":[],"newChildren":[],"elapsedMs":5424}
```

Findings:

1. **PPID attribution survives creator death.** With the root dead `walked` still found both remaining
   members by `ParentProcessId`; `killed` contains both; no survivor and no new child appeared. Windows
   does not reparent: the recorded parent pid stays the dead pid, which is what makes the fallback
   ladder in R3.5 §3.1 possible at all.
2. **CIM enumeration is too slow for the budget.** 5,424 ms for the walk covered roughly eight
   `Get-CimInstance Win32_Process` calls (two BFS levels, three survivor filters, three child filters)
   plus two 300 ms sleeps — about **0.6 s per CIM call**. A BFS of one query per level cannot fit a
   5 s pause. The product must take **one toolhelp32 snapshot** and compute the closure in memory
   (`windows-process-query.cs:58-79` already does this walk).
3. No `identity_mismatch`, no `failed` row, no `gone:` row. The keep-alive interval passed the
   tick compare.

Limits:

- One machine, one 3-level node chain, one run; single-sample timing.
- The reuse path was not exercised (it cannot be forced without wrapping the pid space; see §6 risk).
- `detached: true` children were used; the non-detached shape was covered by the first prototype
  (order [185084, 187376, 146340], 1,073 ms, CIM re-check empty).
- The child-creation race (a mid spawning during the sweep) did not occur; R3.5 handles it by
  re-running the closure until quiescent or the deadline.

## Experiment B — `OpenProcess` on a fully exited pid

Method: `node -e "process.stdout.write(String(process.pid))"` exits; wait 2 s; PowerShell
`OpenProcess(0x1000, false, pid)`, then `Marshal.GetLastWin32Error()`.

Observed:

```
handle=0 err=87 pid=161396
```

Findings:

1. Once the process object is fully released, `OpenProcess` fails with **ERROR_INVALID_PARAMETER
   (87)**, not access-denied and not "success with a stale handle". Combined with the first
   prototype (a *referenced* terminated object still opens and returns the original creation ticks),
   this means `OpenProcess` outcome is **not** exit evidence in either direction:
   - handle + old ticks ⇒ the object is still referenced; the process may or may not be alive;
   - error 87 ⇒ gone, but only after the object is released, which may lag the termination.
2. The tree stop must therefore treat 87 as **gone**, 5 (access denied) as **unverifiable**, and rely on
   (a) enumeration absence of the recorded `(pid, ticks)` and (b) `WaitForSingleObject` on the kill
   handle it retains, which is positive termination evidence for the processes it terminated.