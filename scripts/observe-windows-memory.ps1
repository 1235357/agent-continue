[CmdletBinding()]
param(
    [ValidateRange(2, 60)][int]$Samples = 4,
    [ValidateRange(1, 60)][int]$IntervalSeconds = 5
)
$ErrorActionPreference = 'Stop'

function Get-Snapshot {
    $memory = Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory
    $rows = @{}
    $fields = 'Name','IDProcess','ElapsedTime','WorkingSetPrivate','PrivateBytes'
    foreach ($p in (Get-CimInstance Win32_PerfRawData_PerfProc_Process -Property $fields)) {
        if (!$p.IDProcess -or !$p.ElapsedTime) { continue }
        # Raw ElapsedTime is the counter's start tick, not the formatted duration.
        $rows["$($p.IDProcess):$($p.ElapsedTime)"] = $p
    }
    if (!$rows.Count -or !$memory.CommitLimit) { throw 'Memory counters unavailable' }
    [pscustomobject]@{
        Rows = $rows
        System = [ordered]@{
            At = [DateTimeOffset]::Now.ToString('o')
            AvailableMiB = $memory.AvailableMBytes
            CommitMiB = [math]::Round($memory.CommittedBytes / 1MB)
            LimitMiB = [math]::Round($memory.CommitLimit / 1MB)
        }
    }
}

$first = Get-Snapshot
$timeline = @($first.System)
$stable = $first.Rows.Clone()
for ($i = 1; $i -lt $Samples; $i++) {
    Start-Sleep -Seconds $IntervalSeconds
    $last = Get-Snapshot
    $timeline += $last.System
    foreach ($key in @($stable.Keys)) {
        if (!$last.Rows.ContainsKey($key)) { $stable.Remove($key) }
    }
}
$groups = foreach ($group in ($last.Rows.Values | Group-Object { $_.Name -replace '#\d+$','' })) {
    $ws = $commit = $deltaWS = $deltaCommit = $matched = 0
    foreach ($p in $group.Group) {
        $ws += [long]$p.WorkingSetPrivate
        $commit += [long]$p.PrivateBytes
        $old = $stable["$($p.IDProcess):$($p.ElapsedTime)"]
        if ($old) {
            $matched++
            $deltaWS += [long]$p.WorkingSetPrivate - [long]$old.WorkingSetPrivate
            $deltaCommit += [long]$p.PrivateBytes - [long]$old.PrivateBytes
        }
    }
    [pscustomobject]@{
        Name = $group.Name
        Count = $group.Count
        Stable = $matched
        PrivateResidentMiB = [math]::Round($ws / 1MB, 1)
        PrivateCommitMiB = [math]::Round($commit / 1MB, 1)
        StableResidentDeltaMiB = $(if ($matched) { [math]::Round($deltaWS / 1MB, 1) })
        StableCommitDeltaMiB = $(if ($matched) { [math]::Round($deltaCommit / 1MB, 1) })
    }
}
[ordered]@{
    System = $timeline
    TopResident = @($groups | Sort-Object PrivateResidentMiB -Descending | Select-Object -First 10)
    TopGrowth = @($groups | Where-Object { $_.StableCommitDeltaMiB -gt 0 } |
        Sort-Object StableCommitDeltaMiB -Descending | Select-Object -First 5)
} | ConvertTo-Json -Depth 4 -Compress
