# Receipt — Add-Type compile cost for `windows-process-query.cs`

Date: 2026-11-28 UTC. Host: Windows 10.0.26300 x64, Windows PowerShell 5.1
(`System32\WindowsPowerShell\v1.0\powershell.exe`), repository at `4d74d6d`.

Purpose: replace the unmeasured "≈0.7 s Add-Type" figure (R3.7 §3.9(3),
criticism finding 14) with an observed value, and check that a
`budgetMs + margin` `execFile` timeout can cover compilation plus one walk.

Command (literal path; `$` quoted for Git Bash):

```
powershell.exe -NoLogo -NoProfile -NonInteractive -Command '$p="D:\...\native\desktop-commander\windows-process-query.cs"; $s=[IO.File]::ReadAllText($p); $t=[Diagnostics.Stopwatch]::StartNew(); Add-Type -TypeDefinition $s; $t.Stop(); "cold_ms=" + $t.ElapsedMilliseconds + " bytes=" + [Text.Encoding]::UTF8.GetByteCount($s)'
```

Output:

```
cold_ms=308 bytes=5118
```

Interpretation:

- One cold `Add-Type` of the current 5118 B source in a fresh PowerShell
  process costs 308 ms on this host, including process start-up of the
  measurement harness but excluding PowerShell's own ~300 ms launch.
- The figure is single-sample and host-specific; it is not a bound.
- A 308 ms compile leaves 6722 B of the 11840 B encoded ceiling for
  `Snapshot()`/`Settle()` and still fits inside a `budgetMs + 2000` timeout
  for every accepted budget (500–3000 ms), subject to the margin being
  re-measured once the final source exists.
- C# language level: Windows PowerShell 5.1 `Add-Type` compiles with the
  legacy CodeDom provider (C# 5). No string interpolation, expression-bodied
  members, `?.`, `out var`, or digit separators.