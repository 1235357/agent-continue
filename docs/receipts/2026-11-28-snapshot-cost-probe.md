# Snapshot cost probe: entry-only toolhelp32 vs per-row `OpenProcess` (2026-11-28)

Label: **exploratory prototype**. Scratch script lives outside the repository
(`%TEMP%\ac-snap-proto\probe.ps1`), one run, one machine (Windows 10.0.26300
x64, Windows PowerShell 5.1). This receipt feeds revision R3.6 of
`DESIGN-v3.5.1-PAUSE-TREE-TERMINATION.md`; it does not modify the frozen R3.5
and does not by itself authorize implementation.

## Question

R3.5 §3.2/§5.1 said the tree walk would "reuse `Take`" from
`windows-process-query.cs`. That helper reads only pids matching a filter
(`byParent` or exact pid), calls `Read()` on every match, and `Read()` throws
`process_observation_failed` when `OpenProcess` fails for **any** row; it also
throws at 256 matches. Two untested claims:

1. How expensive is a full 730-row toolhelp32 snapshot when no per-row
   `OpenProcess` is performed?
2. On a normal desktop, how many rows defeat a per-row `OpenProcess` — i.e.
   how often would a whole-machine `Read()`-per-row walk abort?

## Method

`probe.ps1`: `Add-Type` C# with `CreateToolhelp32Snapshot(2, 0)` /
`Process32FirstW` / `Process32NextW`, collecting only the entry fields
(`th32ProcessID`, `th32ParentProcessID`, `szExeFile`). After the walk, for each
row: `OpenProcess(0x1000 /*QUERY_LIMITED*/, false, pid)`, and on success
`GetProcessTimes`, then `CloseHandle`. Failures are counted by
`GetLastWin32Error()`.

## Observed (verbatim)

```
rows=730 walked=730 lastErr=18 snapMs=19 opened=578 openFail=152 accessDenied5=151 timesFail=0 totalMs=22 codes=87:1 5:151
```

## Findings

1. **Entry-only snapshot is cheap.** 730 rows in **19 ms**; the full pass
   including one `OpenProcess`+`GetProcessTimes` per row costs 22 ms. This is
   ~30× cheaper than the measured `Get-CimInstance Win32_Process` cost of
   ≈0.6 s per call. The toolhelp32 choice is confirmed for the product path;
   the dominant cost remains the one-time `Add-Type` compile (≈0.7 s in the
   2026-11-28 tree-kill prototype).

2. **`Read()`-per-row cannot be used for a whole-machine walk (blocking for
   R3.5).** 152 of 730 rows (20.8%) cannot be opened with
   `PROCESS_QUERY_LIMITED_INFORMATION`: 151 return `ERROR_ACCESS_DENIED` (5)
   and 1 returns `ERROR_INVALID_PARAMETER` (87). `Read()` throws on the first
   such row, so an R3.5-shaped walk aborts on every normal desktop — before
   the 256-row cap (which would abort at row 257) is even reached. The next
   revision must snapshot entries only (pid, parentPid, exe name) and open
   processes lazily, only for rows that enter the closure.

3. **Completeness rule still holds.** `lastErr=18` (`ERROR_NO_MORE_FILES`) at
   the end of the walk, matching the existing `Take` contract. Keep that check.

4. **Error 87 is a race, not a permission.** One pid vanished between
   enumeration and `OpenProcess`. A closure member that cannot be opened is
   therefore either gone-by-absence (drop it, confirm by the next snapshot) or
   present-but-unopenable (report `failed[code]` → `dirty`); the error number
   alone cannot distinguish "exited" from "protected", so the next snapshot is
   the discriminator, exactly as R3.5 §3.4 already requires.

## Limits

- One machine, one run, no artificial load; process count fluctuates.
- `ACCESS_DENIED` rows include both elevated and protected processes
  (system/PPL). The probe does not classify them, and the product must not
  either: it only ever opens rows inside its own closure.
- Timing is single-sample; the 19 ms figure is an order-of-magnitude check,
  not a budget guarantee.