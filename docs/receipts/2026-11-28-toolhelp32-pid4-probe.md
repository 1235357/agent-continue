# Receipt — Toolhelp32 enumeration includes pid 4 on this host

Date: 2026-11-28 UTC. Host: Windows 10.0.26300 x64, Windows PowerShell 5.1
(`C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe`), repository at
`04d5cb5`.

Purpose: settle an unverified design dependency — whether the entries-only
`CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS)` walk actually returns the
`System` process (pid 4). The design uses pid 4's presence as corroboration
that an enumeration is complete, and has no fallback if it is absent.

Command (literal path; script content below):

```
powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File C:\Users\<user>\AppData\Local\Temp\ac-probe-pid4.ps1
```

Script (C# 5-compatible, same P/Invoke shape as `windows-process-query.cs`;
`GetLastWin32Error` read after the final `Process32NextW` returns false):

```powershell
Add-Type -TypeDefinition $code   # struct Entry { ...260-char szExeFile... }
$s = [AgentContinuePid4Probe]::CreateToolhelp32Snapshot(2, 0)
$e = New-Object AgentContinuePid4Probe+Entry
$e.dwSize = [uint32][Runtime.InteropServices.Marshal]::SizeOf([type][AgentContinuePid4Probe+Entry])
$ok = First($s, [ref]$e); while ($ok) { count++; if ($e.th32ProcessID -eq 4) { pid4 = true }; $ok = Next($s, [ref]$e) }
last = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
# finally CloseHandle($s)
```

Output:

```
{"pid4Present":true,"pid4Name":"System","rows":746,"lastError":18}
```

Interpretation:

- pid 4 is enumerated by the entries-only snapshot on this host, with name
  `System`, in a 746-row walk.
- The terminal `GetLastWin32Error()` after the loop is 18
  (`ERROR_NO_MORE_FILES`), matching the design's completeness proof.
- `OpenProcess` on pid 4 is irrelevant here: the walk only opens rows it
  selects, so System's presence in the list is sufficient corroboration.
- Single-sample and host-specific. It establishes the dependency for this
  host on this build; it is not a cross-host guarantee, and the design's
  fail-closed `unconfirmed` path remains the behaviour when pid 4 is absent.