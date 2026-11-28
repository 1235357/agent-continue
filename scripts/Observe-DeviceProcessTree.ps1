<#
.SYNOPSIS
  Read-only observer for the Phase 0 2.2 real-tunnel snapshot.

.DESCRIPTION
  -Snapshot records {pid, parentPid, name, startTimeUtcTicks, kind} for the device tree:
    launcher  = tunnel-client-runtime.exe
    host      = node.exe whose command line names host.mjs
    tool      = powershell/pwsh whose command line names Start-Sleep (the Phase 0 probe tool)
    child     = direct children of any matched process
  -Verify re-checks the recorded identities by pid + start time only (never by parent chain)
  until every identity is gone or -Seconds elapses, then reports per-row gone | alive | reused.

  No process is created, signalled, or killed. Command lines are inspected for classification
  only and are never written to the output.
#>
[CmdletBinding(DefaultParameterSetName = 'Snapshot')]
param(
  [Parameter(ParameterSetName = 'Snapshot')]
  [switch]$Snapshot,
  [Parameter(ParameterSetName = 'Verify', Mandatory = $true)]
  [switch]$Verify,
  [string]$Path,
  [int]$Seconds = 10,
  [int]$PollMilliseconds = 100
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Get-Kind {
  param($Process)
  if ($Process.Name -eq 'tunnel-client-runtime.exe') { return 'launcher' }
  # The separator guard keeps unrelated '*host.mjs' names (e.g. device-native-host.mjs) out.
  if ($Process.Name -eq 'node.exe' -and $Process.CommandLine -and $Process.CommandLine -match '(?:^|[\s"'']|[\\/])host\.mjs(?:["'']|\s|$)') { return 'host' }
  if (($Process.Name -eq 'powershell.exe' -or $Process.Name -eq 'pwsh.exe') -and
      $Process.CommandLine -and $Process.CommandLine -match 'Start-Sleep') { return 'tool' }
  return $null
}

function Get-TreeRows {
  $all = @(Get-CimInstance Win32_Process)
  $byPid = @{}
  foreach ($p in $all) { $byPid[[uint32]$p.ProcessId] = $p }

  $rows = [System.Collections.Generic.List[object]]::new()
  $matched = @{}
  foreach ($p in $all) {
    $kind = Get-Kind $p
    if ($null -eq $kind) { continue }
    $matched[[uint32]$p.ProcessId] = $true
    $rows.Add([pscustomobject]@{
      pid               = [uint32]$p.ProcessId
      parentPid         = [uint32]$p.ParentProcessId
      name              = $p.Name
      startTimeUtcTicks = $p.CreationDate.ToFileTimeUtc()
      kind              = $kind
    })
  }
  foreach ($p in $all) {
    if (-not $matched.ContainsKey([uint32]$p.ParentProcessId)) { continue }
    if ($matched.ContainsKey([uint32]$p.ProcessId)) { continue }
    $rows.Add([pscustomobject]@{
      pid               = [uint32]$p.ProcessId
      parentPid         = [uint32]$p.ParentProcessId
      name              = $p.Name
      startTimeUtcTicks = $p.CreationDate.ToFileTimeUtc()
      kind              = 'child'
    })
  }
  return $rows
}

if ($Snapshot) {
  if (-not $Path) { $Path = Join-Path (Get-Location) 'device-tree-snapshot.json' }
  $rows = @(Get-TreeRows)
  $doc = [pscustomobject]@{
    takenAtUtc = (Get-Date).ToUniversalTime().ToString('o')
    os         = [System.Environment]::OSVersion.VersionString
    rows       = $rows
  }
  $doc | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $Path -Encoding utf8
  if ($rows.Count -eq 0) { 'SNAPSHOT_EMPTY (no matched processes; is the tunnel running?)' }
  else { "SNAPSHOT_OK rows=$($rows.Count) file=$Path" }
  $rows | ForEach-Object { "  $($_.kind) pid=$($_.pid) ppid=$($_.parentPid) name=$($_.name)" }
  exit 0
}

# -Verify
if (-not $Path) { throw 'Verify needs -Path pointing at a -Snapshot file.' }
$doc = Get-Content -LiteralPath $Path -Raw | ConvertFrom-Json
$identities = @($doc.rows)
if ($identities.Count -eq 0) { 'VERIFY_NO_ROWS'; exit 0 }

$deadline = (Get-Date).AddSeconds($Seconds)
$results = @{}
foreach ($identity in $identities) { $results[[uint32]$identity.pid] = 'alive' }

while ((Get-Date) -lt $deadline) {
  $alive = 0
  foreach ($identity in $identities) {
    $pid_ = [uint32]$identity.pid
    if ($results[$pid_] -ne 'alive') { continue }
    $present = Get-CimInstance Win32_Process -Filter "ProcessId=$pid_" -ErrorAction SilentlyContinue
    if (-not $present) { $results[$pid_] = 'gone'; continue }
    if ($present.CreationDate.ToFileTimeUtc() -ne [int64]$identity.startTimeUtcTicks) {
      $results[$pid_] = 'reused'
      continue
    }
    $alive++
  }
  if ($alive -eq 0) { break }
  Start-Sleep -Milliseconds $PollMilliseconds
}

$survivors = 0
foreach ($identity in $identities) {
  $status = $results[[uint32]$identity.pid]
  if ($status -ne 'gone') { $survivors++ }
  "$($identity.kind) pid=$($identity.pid) ppid=$($identity.parentPid) -> $status"
}
if ($survivors -eq 0) { 'VERIFY_ALL_GONE'; exit 0 }
"VERIFY_SURVIVORS count=$survivors"
exit 2