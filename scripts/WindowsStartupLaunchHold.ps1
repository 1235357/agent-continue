# Internal maintenance helpers; no top-level actions or production entry discovery.
function Assert-WindowsLaunchHoldDirectory([string]$Path) {
    if ($env:OS -ne 'Windows_NT' -or $Path -notmatch '\A[A-Za-z]:\\[^:]*\z' -or $Path.Contains('/') -or
        [IO.Path]::GetFullPath($Path) -cne $Path) { throw 'launch_hold_invalid_directory' }
    if ([IO.DriveInfo]::new([IO.Path]::GetPathRoot($Path)).DriveType -ne [IO.DriveType]::Fixed) { throw 'launch_hold_invalid_directory' }
    $item = Get-Item -LiteralPath $Path -Force -ErrorAction Stop
    if ($item -isnot [IO.DirectoryInfo]) { throw 'launch_hold_invalid_directory' }
    for ($cursor=$item; $null -ne $cursor; $cursor=$cursor.Parent) {
        if ($cursor.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'launch_hold_redirected_directory' }
    }
}

function Get-WindowsLaunchHoldDigest([string]$Path, [switch]$AllowMissing) {
    try { $attributes = [IO.File]::GetAttributes($Path) }
    catch [IO.FileNotFoundException] { if ($AllowMissing) { return $null }; throw }
    if ($attributes -band ([IO.FileAttributes]::Directory -bor [IO.FileAttributes]::ReparsePoint)) { throw 'launch_hold_invalid_file' }
    $stream = [IO.File]::Open($Path, 'Open', 'Read', ([IO.FileShare]::Read -bor [IO.FileShare]::Delete))
    $hash = [Security.Cryptography.SHA256]::Create()
    try {
        if ($stream.Length -lt 1 -or $stream.Length -gt 4194304) { throw 'launch_hold_invalid_file' }
        return [BitConverter]::ToString($hash.ComputeHash($stream)).Replace('-','').ToLowerInvariant()
    } finally { $hash.Dispose(); $stream.Dispose() }
}

function Get-WindowsLaunchHoldEntries([object[]]$Entries, [string]$Vault) {
    $roles = @{ 'device-control'='native-launcher.exe'; 'browser-wake'='wake.cmd'; 'startup-shortcut'='AgentContinue Official Runtime.lnk' }
    $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    Assert-WindowsLaunchHoldDirectory $Vault
    if ($Entries.Count -lt 1 -or $Entries.Count -gt $roles.Count) { throw 'launch_hold_invalid_entries' }
    foreach ($entry in $Entries) {
        $role=[string]$entry.Role; $active=[string]$entry.Path; $pin=[string]$entry.Sha256
        if (-not $roles.ContainsKey($role) -or $role -cne $role.ToLowerInvariant() -or -not $seen.Add($role) -or
            $active -notmatch '\A[A-Za-z]:\\[^:]+\z' -or $active.Contains('/') -or [IO.Path]::GetFullPath($active) -cne $active -or
            [IO.Path]::GetFileName($active) -cne $roles[$role] -or $pin -cnotmatch '\A[a-f0-9]{64}\z') { throw 'launch_hold_invalid_entry' }
        $parent=[IO.Path]::GetDirectoryName($active)
        Assert-WindowsLaunchHoldDirectory $parent
        if ([IO.Path]::GetPathRoot($active) -ine [IO.Path]::GetPathRoot($Vault) -or $Vault -ieq $parent -or
            $Vault.StartsWith($parent+'\',[StringComparison]::OrdinalIgnoreCase)) { throw 'launch_hold_invalid_vault_scope' }
        [pscustomobject][ordered]@{ Role=$role; Path=$active; Sha256=$pin }
    }
}

function Write-WindowsLaunchHoldPlan {
    param([Parameter(Mandatory=$true)][string]$Vault,[Parameter(Mandatory=$true)][object[]]$Entries)
    Set-StrictMode -Version 2.0
    $ErrorActionPreference = 'Stop'
    $checked=@(Get-WindowsLaunchHoldEntries $Entries $Vault)
    foreach ($row in $checked) {
        if ((Get-WindowsLaunchHoldDigest $row.Path) -cne $row.Sha256 -or
            $null -ne (Get-WindowsLaunchHoldDigest (Join-Path $Vault ($row.Role+'.held')) -AllowMissing)) { throw 'launch_hold_baseline_unverified' }
    }
    $plan=[ordered]@{format='agent-continue-windows-launch-hold';version=1;vault=$Vault;entries=$checked}
    $destination=Join-Path $Vault 'launch-hold.json'
    $temporary=Join-Path $Vault ([Guid]::NewGuid().ToString('N')+'.intent')
    $bytes=[Text.UTF8Encoding]::new($false).GetBytes(($plan | ConvertTo-Json -Depth 5 -Compress)+"`n")
    $handle=[IO.File]::Open($temporary,'CreateNew','Write','None')
    try { $handle.Write($bytes,0,$bytes.Length); $handle.Flush($true) } finally { $handle.Dispose() }
    [IO.File]::Move($temporary,$destination)
    return [pscustomobject]@{PlanPath=$destination;Sha256=(Get-WindowsLaunchHoldDigest $destination)}
}

function Get-WindowsLaunchHoldState($Entry,[string]$Vault) {
    $active=Get-WindowsLaunchHoldDigest $Entry.Path -AllowMissing
    $held=Get-WindowsLaunchHoldDigest (Join-Path $Vault ($Entry.Role+'.held')) -AllowMissing
    if ($active -ceq $Entry.Sha256 -and $null -eq $held) { return 'active' }
    if ($null -eq $active -and $held -ceq $Entry.Sha256) { return 'held' }
    return 'unexpected'
}

function Invoke-WindowsLaunchHold {
    param([Parameter(Mandatory=$true)][string]$Vault,[Parameter(Mandatory=$true)][string]$ExpectedSha256,
        [ValidateSet('Inspect','Hold','Maintain','Restore')][string]$Action='Inspect',
        [string[]]$RestoreRoles,[scriptblock]$VerifyPayload,[scriptblock]$VerifyRestoreIntent,
        [scriptblock]$VerifyConsumersDrained,[scriptblock]$Maintain,[scriptblock]$AfterMove)
    Set-StrictMode -Version 2.0
    $ErrorActionPreference = 'Stop'
    Assert-WindowsLaunchHoldDirectory $Vault
    $planFile=Join-Path $Vault 'launch-hold.json'
    if ($ExpectedSha256 -cnotmatch '\A[a-f0-9]{64}\z' -or
        ([IO.File]::GetAttributes($planFile) -band ([IO.FileAttributes]::Directory -bor [IO.FileAttributes]::ReparsePoint))) {
        throw 'launch_hold_plan_unverified'
    }
    $planHandle=[IO.File]::Open($planFile,'Open','Read','Read')
    try {
        if ($planHandle.Length -lt 1 -or $planHandle.Length -gt 32768) { throw 'launch_hold_plan_unverified' }
        $buffer=[IO.MemoryStream]::new()
        try { $planHandle.CopyTo($buffer); $bytes=$buffer.ToArray() } finally { $buffer.Dispose() }
    } finally { $planHandle.Dispose() }
    $hash=[Security.Cryptography.SHA256]::Create()
    try { $readPin=[BitConverter]::ToString($hash.ComputeHash($bytes)).Replace('-','').ToLowerInvariant() } finally { $hash.Dispose() }
    if ($bytes.Length -gt 32768 -or $readPin -cne $ExpectedSha256) { throw 'launch_hold_plan_unverified' }
    $plan=[Text.UTF8Encoding]::new($false,$true).GetString($bytes) | ConvertFrom-Json
    if ($plan.format -cne 'agent-continue-windows-launch-hold' -or $plan.version -ne 1 -or $plan.vault -cne $Vault) { throw 'launch_hold_invalid_plan' }
    $entries=@(Get-WindowsLaunchHoldEntries @($plan.entries) $Vault)
    $readback={ foreach ($row in $entries) { [pscustomobject]@{role=$row.Role;state=(Get-WindowsLaunchHoldState $row $Vault)} } }
    if ($Action -eq 'Inspect') { return [pscustomobject]@{action=$Action;entries=@(& $readback)} }
    $lockPath=Join-Path $Vault 'operation.lock'
    try {
        if ([IO.File]::GetAttributes($lockPath) -band ([IO.FileAttributes]::Directory -bor [IO.FileAttributes]::ReparsePoint)) {
            throw 'launch_hold_invalid_lock'
        }
    } catch [IO.FileNotFoundException] { }
    $lock=[IO.File]::Open($lockPath,'OpenOrCreate','ReadWrite','None')
    try {
        $before=@(& $readback)
        if ($before.state -contains 'unexpected') { throw 'launch_hold_unexpected_entry' }
        if ($Action -eq 'Maintain') {
            if ($before.state -contains 'active' -or $null -eq $Maintain) { throw 'launch_hold_incomplete' }
            $drained=if($VerifyConsumersDrained){& $VerifyConsumersDrained}
            if ($drained -isnot [bool] -or -not $drained) { throw 'launch_hold_consumers_unverified' }
            $afterDrain=@(& $readback)
            if (@($afterDrain | Where-Object state -ne 'held').Count) { throw 'launch_hold_exclusion_lost' }
            $result=& $Maintain
            $after=@(& $readback)
            if (@($after | Where-Object state -ne 'held').Count) { throw 'launch_hold_exclusion_lost' }
            return $result
        }
        $selected=$entries
        if ($Action -eq 'Restore') {
            $requested=[Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
            foreach ($role in @($RestoreRoles)) {
                if ($entries.Role -cnotcontains $role -or -not $requested.Add($role)) { throw 'launch_hold_restore_roles_unverified' }
            }
            if (-not $requested.Count) { throw 'launch_hold_restore_roles_unverified' }
            $selected=@($entries | Where-Object { $requested.Contains($_.Role) })
            $verified=if($VerifyPayload){& $VerifyPayload}
            if ($verified -isnot [bool] -or -not $verified) { throw 'launch_hold_payload_generation_unverified' }
            $authorized=if($VerifyRestoreIntent){& $VerifyRestoreIntent @($selected.Role)}
            if ($authorized -isnot [bool] -or -not $authorized) { throw 'launch_hold_restore_intent_unverified' }
        }
        $moves=0
        foreach ($row in $selected) {
            $held=Join-Path $Vault ($row.Role+'.held')
            $state=Get-WindowsLaunchHoldState $row $Vault
            if ($state -eq 'unexpected') { throw 'launch_hold_unexpected_entry' }
            if (($Action -eq 'Hold' -and $state -eq 'held') -or ($Action -eq 'Restore' -and $state -eq 'active')) { continue }
            $from=if($Action -eq 'Hold'){$row.Path}else{$held}
            $to=if($Action -eq 'Hold'){$held}else{$row.Path}
            Assert-WindowsLaunchHoldDirectory ([IO.Path]::GetDirectoryName($from))
            Assert-WindowsLaunchHoldDirectory ([IO.Path]::GetDirectoryName($to))
            if ((Get-WindowsLaunchHoldDigest $from) -cne $row.Sha256) { throw 'launch_hold_entry_changed' }
            # Do not use rename-overwrite APIs: a newly occupied destination is a stop.
            [IO.File]::Move($from,$to)
            $moves++
            $expectedState=if($Action -eq 'Hold'){'held'}else{'active'}
            if ((Get-WindowsLaunchHoldState $row $Vault) -ne $expectedState) { throw 'launch_hold_move_unconfirmed' }
            if ($AfterMove) { $null=& $AfterMove $moves }
        }
        return [pscustomobject]@{action=$Action;entries=@(& $readback);moved=$moves}
    } finally { $lock.Dispose() }
}
