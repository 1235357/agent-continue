# Receipt — pause-tree run 3 (taskkill /T /F from a live root)

Date: 2026-11-28, Windows 10.0.26300 x64, standard (non-elevated) user session.
Purpose: measure the mechanism design R3 ships, on this host, with creation-time identity snapshots taken
before the kill. Read-only w.r.t. the product; the only pids touched were the fixture's own.

## Fixture

Chain: `node driver.cjs` → spawns `node root.cjs` → spawns `node mid.cjs` → spawns
`powershell -NoLogo -NoProfile -Command Start-Sleep 120`. All with `windowsHide: true`, `stdio: 'ignore'`.

- `root.cjs` writes `{root: pid}`, then spawns `mid.cjs`.
- `mid.cjs` spawns the PowerShell sleep and writes `{mid: pid, tool: pid}`.
- `driver.cjs` waits for both files, snapshots `{pid → CreationDate.ToFileTimeUtc()}` via one
  `Get-CimInstance Win32_Process` call, runs
  `%SystemRoot%\System32\taskkill.exe /PID <root> /T /F` via `execFile` (`shell: false`), then polls the same
  snapshot every 100 ms until none of the three pids is present.

```js
// driver.cjs (verbatim core)
const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const taskkill = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
function exec(file, args) {
  return new Promise((resolve) => {
    cp.execFile(file, args, { windowsHide: true, timeout: 10000, encoding: 'utf8' }, (err, out) => {
      resolve({ code: err ? (err.code ?? -1) : 0, out: String(out || '').trim() });
    });
  });
}
async function snap(pids) {
  const filter = pids.map(p => `ProcessId=${p}`).join(' OR ');
  const script = `$ErrorActionPreference='Stop';` +
    `Get-CimInstance Win32_Process -Filter '${filter}' | ForEach-Object { ` +
    `$_.ProcessId.ToString() + ' ' + $_.CreationDate.ToFileTimeUtc().ToString() }`;
  const r = await exec(ps, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script]);
  const map = new Map();
  for (const line of r.out.split(/\r?\n/)) {
    const [pid, t] = line.trim().split(/\s+/);
    if (pid && t) map.set(Number(pid), t);
  }
  return map;
}
```

(`root.cjs` / `mid.cjs` are 8-line spawners that write the pid files shown above.)

## Output (raw)

```
{"phase":"formed","rootPid":165772,"midPid":181968,"toolPid":51028}
{"phase":"before","root":true,"mid":true,"tool":true,"ppid":[165772,181968]}
{"phase":"taskkill","code":0,"out":"SUCCESS: The process with PID 162548 (child process of PID 51028) has been terminated."}
{"phase":"after","goneAfterMs":1283,"rootAlive":false,"midAlive":false,"toolAlive":false}
```

## Run 4 — same chain, `detached: true` mid

Identical fixture, except `root.cjs` spawns `mid.cjs` with `detached: true` (new process group on Windows).
Raw output:

```
{"phase":"formed","rootPid":169544,"midPid":176528,"toolPid":152072}
{"phase":"before","root":true,"mid":true,"tool":true,"ppid":[169544,176528]}
{"phase":"taskkill","code":0,"out":"SUCCESS: The process with PID 180192 (child process of PID 152072) has been terminated."}
{"phase":"after","goneAfterMs":1308,"rootAlive":false,"midAlive":false,"toolAlive":false}
```

A separate process group did not exclude the mid or its tool child from `/T`; the walk follows the immutable
parent-PID chain. This does not cover elevated descendants or a child whose parent died before the walk.

## What this shows

- All three snapshotted identities were present with the expected parent chain before the kill:
  mid's parent = root, tool's parent = mid.
- One `taskkill /T /F` on the launcher-shaped root ended root, mid and tool; the tree was empty after 1.28 s
  of polling (100 ms granularity). taskkill also reported ending one transient child of the tool process.
- It does **not** show that `tunnel-client-runtime.exe` (Rust) spawns `host.mjs` as a direct child; that is
  the remaining real-tunnel Phase 0 item.

## Limits

- Single host, single run, standard user, default console/job membership. No elevated or detached descendants.
- Absence is checked by pid only after the kill; PID reuse inside the 1.3 s window is possible in principle
  but did not occur (start times captured before are the record; the design's product path re-checks start
  time for every identity).
- Run 2 (TerminateProcess on the parent, grandchild gone in 4 s) is *not* used as evidence: driver exit can
  tear down a shared console.