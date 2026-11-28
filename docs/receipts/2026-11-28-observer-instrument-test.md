# Receipt — Phase 0 2.2 observer instrument test (synthetic tree)

Date: 2026-11-28, Windows 10.0.26300 x64, standard user session.
Purpose: validate `scripts/Observe-DeviceProcessTree.ps1` (the §2.2 snapshot/verify instrument) against a
launcher→host→tool chain, and record the one defect the test exposed. Launcher-agnostic mechanics only —
this is **not** the real-tunnel shape check, which still needs `tunnel-client-runtime.exe` (pending Phase 0 §2.2
run with user's confirmation).

## Fixture

`$TEMP/ac-tree-fixture`: `node root.cjs` → `node host.mjs` → `powershell -NoProfile -Command Start-Sleep 120`,
all `windowsHide` and `stdio: 'ignore'`. `root.cjs` writes `{"root":<pid>}`, `host.mjs` writes
`{"host":<pid>,"tool":<pid>}`. This stands in for launcher→host.mjs→tool; the launcher here is `node.exe`, so no
`launcher`-kind row exists (known limitation of the synthetic run).

## Cycle (raw)

```
--- snapshot ---
SNAPSHOT_OK rows=4 file=C:/Users/zye12/AppData/Local/Temp/ac-tree-fixture/clean-snapshot.json
  host pid=169784 ppid=176992 name=node.exe
  tool pid=173628 ppid=169784 name=powershell.exe
  child pid=165436 ppid=169784 name=conhost.exe
  child pid=158108 ppid=173628 name=conhost.exe
--- negative verify (alive) ---
VERIFY_SURVIVORS count=4
negative_exit=2
--- taskkill /T /F 176992 (shell:false equivalent; MSYS_NO_PATHCONV=1) ---
SUCCESS: ... 158108 (child process of PID 173628) ... terminated
SUCCESS: ... 165436 (child process of PID 169784) ... terminated
SUCCESS: ... 173628 (child process of PID 169784) ... terminated
SUCCESS: ... 169784 (child process of PID 176992) ... terminated
SUCCESS: ... 176992 (child process of PID 160548) ... terminated
kill_rc=0
--- final verify (gone) ---
host pid=169784 -> gone
tool pid=173628 -> gone
child pid=165436 -> gone
child pid=158108 -> gone
VERIFY_ALL_GONE
final_exit=0
```

Negative leg proved identities are distinguished while alive (exit 2, per-row `alive`); positive leg proved the
same identities are re-checked by `pid + CreationDate.ToFileTimeUtc()` only and report `gone` after one
`taskkill /T /F` on the spawned root. Poll granularity 100 ms; final verify returned in under the 10 s window.

## Defect found and fixed

First snapshot (07:43) captured **a false positive**: pid 144008, `device-native-host.mjs` — the live Chrome
native-messaging host of the installed extension — because `Get-Kind` matched the substring `host\.mjs` inside
`device-native-host.mjs`. The verify leg then correctly kept it as `alive` while all four fixture rows went
`gone`, which is how the misclassification surfaced.

Fix: `Get-Kind` now requires a separator (or string start) before `host.mjs`:
`(?:^|[\s"']|[\\/])host\.mjs(?:["']|\s|$)`. Re-run above shows zero spurious rows with the extension host
still running.

An earlier fixture (07:43) with `Start-Sleep 20` self-expired before the kill leg and is **not** used as
kill evidence; its verify output (`4 gone, 1 false-positive alive`) is cited only for the defect above.

## Limits

- Synthetic launcher (`node.exe`), not `tunnel-client-runtime.exe`; `launcher`-kind matching remains untested.
- Single host, single successful cycle, standard user; no elevated or cross-session descendants.
- Kill was issued with Git Bash path-conversion disabled (`MSYS_NO_PATHCONV=1`); the product path uses
  `execFile` with `shell: false`, so this is an environment shim only.
- Absence after kill is judged by `pid + startTime`; PID reuse inside the window would report `reused`, which
  did not occur.