# Receipt — terminated process absent from the active list while a handle is open (2026-11-28)

Purpose: verify the claim R3.6 §2.2-3 defers to unit-test time — that
confirmation by **enumeration absence** works, i.e. a terminated process
leaves the active process list even while the killer still holds a
handle. It also measures the `WaitForSingleObject(h, 500)` fast path in
§3.5.

## Method

`Start-Process` launched five `cmd.exe /c ping -n 60 127.0.0.1 >nul`
children. For each, C# (`Add-Type`, Windows PowerShell 5.1.26100.10068)
did: `OpenProcess(TERMINATE|SYNCHRONIZE|QUERY_LIMITED_INFORMATION)` →
record presence → `TerminateProcess(h,1)` → `WaitForSingleObject(h,500)`
→ poll presence every 5 ms (max 200) **with `h` still open** → close
`h` → check presence once more. Presence = `Process.GetProcesses()`
(.NET enumerates the same `NtQuerySystemInformation` active list; no
`OpenProcess` per row, so it cannot produce the prototype's false
survivors).

## Verbatim output

```
psVersion=5.1.26100.10068
{"pid":163228,"presentBefore":true,"terminated":true,"termErr":0,"termMs":19,"wait":0,"waitMs":22,"absentWhileHandleOpenMs":32,"presentAfterClose":false}
{"pid":154152,"presentBefore":true,"terminated":true,"termErr":0,"termMs":10,"wait":0,"waitMs":13,"absentWhileHandleOpenMs":24,"presentAfterClose":false}
{"pid":184600,"presentBefore":true,"terminated":true,"termErr":0,"termMs":10,"wait":0,"waitMs":14,"absentWhileHandleOpenMs":24,"presentAfterClose":false}
{"pid":187004,"presentBefore":true,"terminated":true,"termErr":0,"termMs":10,"wait":0,"waitMs":13,"absentWhileHandleOpenMs":24,"presentAfterClose":false}
{"pid":166104,"presentBefore":true,"terminated":true,"termErr":0,"termMs":10,"wait":0,"waitMs":13,"absentWhileHandleOpenMs":24,"presentAfterClose":false}
```

## Findings

1. **Enumeration absence holds with an open handle.** All five pids were
   absent 24–32 ms after `TerminateProcess`, before `CloseHandle`, and
   stayed absent after close. Confirmation-by-enumeration (§3.6) is not
   defeated by the killer's own retained handle — this supports, and to
   this extent retires, the plan-level risk stated in §2.2-3.
2. **`WaitForSingleObject(h,500)` is a fast path, not a cost.** It
   returned `WAIT_OBJECT_0` (0) within 22 ms for every process; the
   theoretical 256 × 500 ms worst case in §3.5 did not appear here. The
   500 ms cap stays as a hint bound; the 3 × 150 ms confirm rounds
   (§3.6) therefore fit the 3000 ms budget with margin on this host.
3. `TerminateProcess` itself returned in 10–19 ms (termErr 0), so the
   kill phase is cheap; the dominant cost of a settle remains the
   `Add-Type` compile (≈0.7 s, earlier receipt).
4. `wait=0` is `WAIT_OBJECT_0`; a nonzero code (e.g. 258 timeout) must be
   treated by `Settle` as "not signalled", never as failure — §3.5 already
   says the wait is a hint only.

## Limits

Five `cmd.exe`/`ping` processes on one host; a process blocked in kernel
teardown could take longer than 32 ms, which is why confirmation uses up
to three rounds rather than trusting the wait. `Process.GetProcesses()`
and Toolhelp32 read the same active list, but this probe used the .NET
enumerator, not the production Toolhelp32 walk; the production unit test
10 must still assert the same property through `Snapshot()`.