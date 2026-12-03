param([Parameter(Mandatory=$true)][ValidatePattern('\A[a-f0-9]{64}\z')][string]$ExpectedLauncherSha256)

# This probe does not claim launch exclusion and cannot authorize an update.
Set-StrictMode -Version 2.0
$ErrorActionPreference='Stop'
if ($PSVersionTable.PSEdition -ne 'Desktop') { throw 'current_account_probe_requires_windows_powershell' }
. (Join-Path $PSScriptRoot 'WindowsStartupConsumerDrain.ps1')
$root=Join-Path $env:LOCALAPPDATA 'AgentContinue'
Assert-WindowsLaunchHoldDirectory $root
$launcher=Join-Path $root 'native-launcher.exe'
$manifest=Join-Path $root 'native-host.json'
$registered=(Get-Item -LiteralPath 'HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.agentcontinue.device_control').GetValue('')
if ($registered -ine $manifest -or (Get-WindowsLaunchHoldDigest $launcher) -cne $ExpectedLauncherSha256) { throw 'installed_launcher_not_verified' }

function Read-BoundedProbeMetadata([string]$File) {
    $item=Get-Item -LiteralPath $File -Force
    if ($item -isnot [IO.FileInfo] -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.Length -gt 16384) {
        throw 'local_launch_metadata_not_verified'
    }
    return Get-Content -Raw -LiteralPath $File | ConvertFrom-Json
}

$descriptor=Read-BoundedProbeMetadata $manifest
if ($descriptor.name -cne 'com.agentcontinue.device_control' -or $descriptor.path -ine $launcher) { throw 'local_manifest_not_verified' }
$binding=[Reflection.Assembly]::ReflectionOnlyLoadFrom($launcher).GetType('NativeLauncherBinding',$true)
$flags=[Reflection.BindingFlags]'Static,NonPublic,Public'
$node=$binding.GetField('NodePath',$flags).GetRawConstantValue()
$hostPath=$binding.GetField('HostScriptPath',$flags).GetRawConstantValue()
if ($hostPath -ine (Join-Path $root 'app\device-native-host.mjs') -or
    (Get-WindowsLaunchHoldDigest $launcher) -cne $ExpectedLauncherSha256) { throw 'local_launcher_binding_not_verified' }
$startup=Read-BoundedProbeMetadata (Join-Path $root 'official-runtime-startup.json')
if ($startup.format -cne 'agent-continue-official-startup' -or $startup.version -ne 1) { throw 'startup_record_not_verified' }
$images=@(@{Role='registered-launcher';Path=$launcher},@{Role='native-host-interpreter';Path=$node},
    @{Role='login-interpreter';Path=[string]$startup.nodePath})
$observed=Get-WindowsStartupConsumerObservation $images
$counts=[ordered]@{}
foreach ($item in $images) { $counts[$item.Role]=@($observed.matches | Where-Object { $_.roles -contains $item.Role }).Count }
$reasons=$observed.PSObject.Properties['unclassifiedReasons']
[pscustomobject]@{ observedAt=$observed.observedAt;observedState=$observed.state;candidateProcesses=@($observed.matches).Count;
    candidateCountsByRole=$counts;differentImagePathCount=$observed.differentPathCount;unclassified=$observed.unclassifiedCount;
    unclassifiedReasons=if($null -ne $reasons){$reasons.Value}else{$null};
    launchExclusionVerified=$false;productionDrainProven=$false } | ConvertTo-Json -Depth 4 -Compress
