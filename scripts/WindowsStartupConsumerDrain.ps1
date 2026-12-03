# Read-only process observation. These helpers neither acquire launch exclusion
# nor signal a process. The caller must independently verify all held entries.
. (Join-Path $PSScriptRoot 'WindowsStartupLaunchHold.ps1')

function ConvertTo-WindowsConsumerImagePath([string]$Value) {
    if ($Value.StartsWith('\\?\',[StringComparison]::Ordinal)) { $Value=$Value.Substring(4) }
    if ($Value -notmatch '\A[A-Za-z]:\\[^:\x00-\x1f]+\z' -or $Value.Contains('/') -or $Value.Contains('~')) { return $null }
    try { if ([IO.Path]::GetFullPath($Value) -ceq $Value) { return $Value } } catch { }
    return $null
}

function Get-WindowsStartupConsumerObservation {
    param([Parameter(Mandatory=$true)][object[]]$Images,
        [scriptblock]$ReadProcesses = {
            param($Filter,$Properties)
            Get-CimInstance -ClassName Win32_Process -Filter $Filter -Property $Properties -OperationTimeoutSec 3 -ErrorAction Stop
        })
    Set-StrictMode -Version 2.0
    $ErrorActionPreference='Stop'
    if ($Images.Count -lt 1 -or $Images.Count -gt 8) { throw 'consumer_image_scope_invalid' }
    $paths=[Collections.Generic.Dictionary[string,object]]::new([StringComparer]::OrdinalIgnoreCase)
    $names=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $roles=[Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    foreach ($entry in $Images) {
        $role=[string]$entry.Role; $file=ConvertTo-WindowsConsumerImagePath ([string]$entry.Path)
        if (-not $file -or $role -cnotmatch '\A[a-z][a-z0-9-]{0,39}\z' -or -not $roles.Add($role)) { throw 'consumer_image_scope_invalid' }
        Assert-WindowsLaunchHoldDirectory ([IO.Path]::GetDirectoryName($file))
        $name=[IO.Path]::GetFileName($file)
        if ($name -notmatch '\A[a-z0-9_+.-]{1,72}\.exe\z') { throw 'consumer_image_scope_invalid' }
        if (-not $paths.ContainsKey($file)) { $paths.Add($file,[Collections.Generic.List[string]]::new()) }
        $paths[$file].Add($role)
        $null=$names.Add($name)
    }
    $matches=[Collections.Generic.List[object]]::new()
    $other=0; $unknown=0
    $unclassified=[ordered]@{scope=0;image=0;alternatePath=0;identity=0}
    $observedAt=[DateTime]::UtcNow.ToString('o')
    $filter=@($names | Sort-Object | ForEach-Object { "Name='$_'" }) -join ' OR '
    $properties=@('Name','ProcessId','CreationDate','ExecutablePath')
    try { $rows=@(& $ReadProcesses $filter $properties) }
    catch { return [pscustomobject]@{state='not-observed';observedAt=$observedAt;matches=@();differentPathCount=0;unclassifiedCount=0} }
    if ($rows.Count -gt 4096) { return [pscustomobject]@{state='not-observed';observedAt=$observedAt;matches=@();differentPathCount=0;unclassifiedCount=0} }
    foreach ($row in $rows) {
        if ($null -eq $row -or -not $names.Contains([string]$row.Name)) { $unknown++; $unclassified.scope++; continue }
        $image=ConvertTo-WindowsConsumerImagePath ([string]$row.ExecutablePath)
        if (-not $image -or [IO.Path]::GetFileName($image) -ine $row.Name) { $unknown++; $unclassified.image++; continue }
        if (-not $paths.ContainsKey($image)) {
            try {
                # An unresolved path or reparse-point alias is not proof of a distinct image.
                Assert-WindowsLaunchHoldDirectory ([IO.Path]::GetDirectoryName($image))
                $item=Get-Item -LiteralPath $image -Force -ErrorAction Stop
                $linkType=$item.PSObject.Properties['LinkType']
                if ($item -isnot [IO.FileInfo] -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
                    ($null -ne $linkType -and $linkType.Value)) { throw 'image_alias_unverified' }
                $other++
            } catch { $unknown++; $unclassified.alternatePath++ }
            continue
        }
        [uint32]$id=0
        if ($row.CreationDate -isnot [DateTime] -or -not [uint32]::TryParse([string]$row.ProcessId,[ref]$id) -or $id -eq 0) {
            $unknown++; $unclassified.identity++; continue
        }
        $matches.Add([pscustomobject]@{pid=$id;startTimeUtcTicks=[string]$row.CreationDate.ToFileTimeUtc();roles=@($paths[$image].ToArray())})
    }
    $state=if($unknown){'unclassified'}elseif($matches.Count){'matching-images-present'}else{'no-known-image-match'}
    return [pscustomobject]@{state=$state;observedAt=$observedAt;matches=$matches.ToArray();differentPathCount=$other;
        unclassifiedCount=$unknown;unclassifiedReasons=[pscustomobject]$unclassified}
}

function Wait-WindowsStartupConsumerDrain {
    param([Parameter(Mandatory=$true)][scriptblock]$VerifyLaunchesHeld,[Parameter(Mandatory=$true)][scriptblock]$Observe,
        [ValidateRange(250,60000)][int]$TimeoutMilliseconds=6000,[ValidateRange(25,2000)][int]$PollMilliseconds=150)
    Set-StrictMode -Version 2.0
    $ErrorActionPreference='Stop'
    $clock=[Diagnostics.Stopwatch]::StartNew(); $samples=0; $empty=0; $last=$null
    $previousStamp=[DateTimeOffset]::MinValue
    while ($clock.ElapsedMilliseconds -lt $TimeoutMilliseconds) {
        $held=& $VerifyLaunchesHeld
        if ($held -isnot [bool] -or -not $held) { return [pscustomobject]@{state='launches-unverified';samples=$samples;last=$last} }
        $requestedAt=[DateTimeOffset]::UtcNow
        try { $last=& $Observe }
        catch { return [pscustomobject]@{state='consumers-unverified';samples=$samples;last=$last} }
        $samples++
        $held=& $VerifyLaunchesHeld
        if ($held -isnot [bool] -or -not $held) { return [pscustomobject]@{state='launches-unverified';samples=$samples;last=$last} }
        $stamp=[DateTimeOffset]::MinValue
        if ($null -eq $last -or $last.state -notin @('matching-images-present','no-known-image-match') -or
            -not [DateTimeOffset]::TryParse([string]$last.observedAt,[ref]$stamp) -or
            $stamp -lt $requestedAt -or $stamp -le $previousStamp -or $stamp -gt [DateTimeOffset]::UtcNow -or
            ($last.state -eq 'no-known-image-match' -and ($last.matches.Count -ne 0 -or $last.unclassifiedCount -ne 0))) {
            return [pscustomobject]@{state='consumers-unverified';samples=$samples;last=$last}
        }
        $previousStamp=$stamp
        if ($last.state -eq 'matching-images-present') { $empty=0 } else { $empty++ }
        if ($empty -ge 2 -and $clock.ElapsedMilliseconds -lt $TimeoutMilliseconds) {
            return [pscustomobject]@{state='drained-for-reviewed-images';samples=$samples;last=$last}
        }
        $remaining=$TimeoutMilliseconds-$clock.ElapsedMilliseconds
        if ($remaining -gt 0) { Start-Sleep -Milliseconds ([int][Math]::Min($PollMilliseconds,$remaining)) }
    }
    return [pscustomobject]@{state='drain-timeout';samples=$samples;last=$last}
}
