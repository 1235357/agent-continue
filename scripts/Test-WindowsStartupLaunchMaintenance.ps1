param(
    [Parameter(Mandatory=$true)][string]$PackageRoot,
    [Parameter(Mandatory=$true)][string]$HandoffDir,
    [Parameter(Mandatory=$true)][ValidatePattern('\A[a-f0-9]{64}\z')][string]$ReceiptSha256
)

Set-StrictMode -Version 2.0
$ErrorActionPreference='Stop'
$repo=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$module=Join-Path $PSScriptRoot 'WindowsStartupLaunchHold.ps1'
. (Join-Path $PSScriptRoot 'WindowsStartupConsumerDrain.ps1')
$node=(Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
$powershell=Join-Path ([Environment]::GetFolderPath([Environment+SpecialFolder]::System)) 'WindowsPowerShell\v1.0\powershell.exe'
$temp=[IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')
$root=Join-Path $temp ('ac-launch-hold-test-'+[Guid]::NewGuid().ToString('N'))
$payload=Join-Path $root 'install'; $wakeRoot=Join-Path $root 'other-wake'
$startup=Join-Path $root 'Startup'; $vault=Join-Path $root 'Vault'
$null=[IO.Directory]::CreateDirectory($root)
$consumer=$null

function Assert-Test([bool]$Passed,[string]$Code) { if (-not $Passed) { throw $Code } }
function Assert-Refused([scriptblock]$Attempt,[string]$Expected) {
    try { $null=& $Attempt } catch { if ($_.Exception.Message -eq $Expected) { return }; throw }
    throw ('test_expected_refusal:'+ $Expected)
}

$fixtureCode=@'
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { maintainStartupPayload } from './scripts/startup-payload-transaction.mjs';
import { readStartupPayloadHandoff, runPayloadAudit } from './native/bootstrap/payload-audit.mjs';
const [installDir,handoffDir,receiptSha256,packageRoot,vault,phase] = process.argv.slice(2);
const metadata = ['app/device-native-binding.json','official-runtime.json','official-runtime-startup.json','official-runtime-operation.json'];
if (phase === 'prepare') {
  const material=readStartupPayloadHandoff(handoffDir,receiptSha256);
  const app=path.join(installDir,'app');
  fs.mkdirSync(app);
  for (const record of material.candidate.manifest.files) {
    const source=path.join(packageRoot,'payload',record.path);
    const disk=fs.lstatSync(source), bytes=fs.readFileSync(source);
    assert.ok(disk.isFile() && !disk.isSymbolicLink());
    assert.equal(bytes.length,record.bytes);
    assert.equal(createHash('sha256').update(bytes).digest('hex'),record.sha256);
    fs.writeFileSync(path.join(app,record.path),bytes,{flag:'wx'});
  }
  for (const [name,bytes] of material.previous.files) fs.writeFileSync(path.join(installDir,name.endsWith('.mjs')?'app':'',name),bytes);
  for (const name of metadata) fs.writeFileSync(path.join(installDir,name),'isolated-fixture:'+name,{flag:'wx'});
  console.log(JSON.stringify({status:'prepared'}));
} else {
  const plan=JSON.parse(fs.readFileSync(path.join(vault,'launch-hold.json')));
  const gatesClosed=() => plan.entries.every(({Path,Role})=>!fs.existsSync(Path)&&fs.existsSync(path.join(vault,Role+'.held')));
  const options={installDir,handoffDir,receiptSha256,verifyLaunchExclusion:gatesClosed};
  if (phase === 'interrupt-payload') {
    maintainStartupPayload({...options,action:'apply',afterReplace:()=>process.exit(84)});
    throw new Error('interruption_not_reached');
  }
  const action=phase==='complete'?'apply':'inspect';
  const result=maintainStartupPayload({...options,action});
  if (phase==='complete') {
    assert.equal(result.status,'candidate');
    assert.equal(runPayloadAudit(['--install-dir',installDir,'--package-root',packageRoot]).status,'current');
    for (const name of metadata) assert.equal(fs.readFileSync(path.join(installDir,name),'utf8'),'isolated-fixture:'+name);
  }
  console.log(JSON.stringify(result));
}
'@
function Invoke-Fixture([string]$Phase,[int]$ExpectedExit=0) {
    $result=$fixtureCode | & $node --input-type=module - $payload $HandoffDir $ReceiptSha256 $PackageRoot $vault $Phase
    Assert-Test ($LASTEXITCODE -eq $ExpectedExit) 'fixture_exit_code'
    if ($ExpectedExit -eq 0) { return ($result | ConvertFrom-Json) }
}

Push-Location -LiteralPath $repo
try {
    foreach ($dir in @($payload,$wakeRoot,$startup,$vault)) { $null=[IO.Directory]::CreateDirectory($dir) }
    Assert-Test ((Invoke-Fixture 'prepare').status -ceq 'prepared') 'fixture_prepare_failed'
    $exe=Join-Path $payload 'native-launcher.exe'
    $wake=Join-Path $wakeRoot 'wake.cmd'
    $link=Join-Path $startup 'AgentContinue Official Runtime.lnk'
    # Inert EXE marker: this test verifies withholding the registered pathname, not running a compiler output.
    [IO.File]::WriteAllText($exe,'isolated-exe-entry')
    [IO.File]::WriteAllText($wake,"@echo off`r`nexit /b 0`r`n")
    $shell=New-Object -ComObject WScript.Shell
    try {
        $shortcut=$shell.CreateShortcut($link); $shortcut.TargetPath=$node; $shortcut.Arguments='--version'; $shortcut.Save()
    } finally { if ($null -ne $shell) { $null=[Runtime.InteropServices.Marshal]::FinalReleaseComObject($shell) } }
    $other=Join-Path $startup 'unrelated.txt'; [IO.File]::WriteAllText($other,'untouched')
    $entries=@(
      @{Role='device-control';Path=$exe;Sha256=(Get-WindowsLaunchHoldDigest $exe)},
      @{Role='browser-wake';Path=$wake;Sha256=(Get-WindowsLaunchHoldDigest $wake)},
      @{Role='startup-shortcut';Path=$link;Sha256=(Get-WindowsLaunchHoldDigest $link)}
    )
    $plan=Write-WindowsLaunchHoldPlan -Vault $vault -Entries $entries
    $inputs=@{Vault=$vault;ExpectedSha256=$plan.Sha256}
    $restore=@{RestoreRoles=@('device-control','browser-wake','startup-shortcut');
        VerifyPayload={ (Invoke-Fixture 'inspect').status -ceq 'candidate' };
        VerifyRestoreIntent={ [IO.File]::ReadAllText((Join-Path $payload 'official-runtime-startup.json')) -ceq 'isolated-fixture:official-runtime-startup.json' }}
    Assert-Test (@((Invoke-WindowsLaunchHold @inputs).entries | Where-Object state -eq 'active').Count -eq 3) 'baseline_active_entries'
    Assert-Refused { Invoke-WindowsLaunchHold -Vault $vault -ExpectedSha256 ('0'*64) -Action Hold } 'launch_hold_plan_unverified'
    Assert-Test (@((Invoke-WindowsLaunchHold @inputs).entries | Where-Object state -eq 'active').Count -eq 3) 'invalid_pin_changed_entry'
    $consumerFile=Join-Path $root 'fixture-consumer.mjs'
    $readyFile=Join-Path $root 'consumer.ready'
    $consumerNode=Join-Path $root 'isolated-agentcontinue-node.exe'
    [IO.File]::Copy($node,$consumerNode,$false)
    $images=@(@{Role='fixture-consumer';Path=$consumerNode})
    [IO.File]::WriteAllText($consumerFile, "import fs from 'node:fs'; fs.writeFileSync(process.argv[2],'loaded'); process.stdin.resume();")
    $info=[Diagnostics.ProcessStartInfo]::new()
    $info.FileName=$consumerNode; $info.Arguments='"'+$consumerFile+'" "'+$readyFile+'"'
    $info.UseShellExecute=$false; $info.CreateNoWindow=$true; $info.RedirectStandardInput=$true
    $consumer=[Diagnostics.Process]::Start($info)
    $clock=[Diagnostics.Stopwatch]::StartNew()
    while (-not [IO.File]::Exists($readyFile) -and -not $consumer.HasExited -and $clock.ElapsedMilliseconds -lt 10000) {
        Start-Sleep -Milliseconds 20
    }
    Assert-Test ([IO.File]::Exists($readyFile) -and -not $consumer.HasExited) 'consumer_did_not_load'
    $observed=Get-WindowsStartupConsumerObservation $images
    Assert-Test ($observed.state -ceq 'matching-images-present' -and $observed.matches.Count -eq 1 -and
        $observed.matches[0].pid -eq $consumer.Id -and $observed.matches[0].startTimeUtcTicks -match '^\d{17,20}$') 'live_consumer_not_identified'
    $checkGates={ @((Invoke-WindowsLaunchHold @inputs).entries | Where-Object state -ne 'held').Count -eq 0 }
    $observe={ Get-WindowsStartupConsumerObservation $images }
    $unheld=Wait-WindowsStartupConsumerDrain -VerifyLaunchesHeld $checkGates -Observe { throw 'unheld_should_not_observe' }
    Assert-Test ($unheld.state -ceq 'launches-unverified' -and $unheld.samples -eq 0) 'open_gate_consumer_proof'
    $unknown=Get-WindowsStartupConsumerObservation $images -ReadProcesses {
        param($filter,$properties)
        Assert-Test ($properties -notcontains 'CommandLine' -and $properties.Count -eq 4 -and $filter.Contains('isolated-agentcontinue-node.exe')) 'unbounded_process_projection'
        [pscustomobject]@{Name='isolated-agentcontinue-node.exe';ExecutablePath=$null;CreationDate=[DateTime]::UtcNow;ProcessId=123}
    }
    Assert-Test ($unknown.state -ceq 'unclassified' -and $unknown.unclassifiedCount -eq 1) 'missing_image_reported_absent'
    $lostProvider=Get-WindowsStartupConsumerObservation $images -ReadProcesses { throw 'provider_failed' }
    Assert-Test ($lostProvider.state -ceq 'not-observed') 'provider_failure_reported_absent'
    $tick=[int64]134000000000000001
    $identity=@(Get-WindowsStartupConsumerObservation $images -ReadProcesses {
        param($filter,$properties)
        foreach ($delta in @(0,1)) {
            [pscustomobject]@{Name='isolated-agentcontinue-node.exe';ExecutablePath=$consumerNode;CreationDate=[DateTime]::FromFileTimeUtc($tick+$delta);ProcessId=123}
        }
    })[0].matches
    Assert-Test ($identity.Count -eq 2 -and $identity[0].startTimeUtcTicks -ceq [string]$tick -and
        $identity[1].startTimeUtcTicks -ceq [string]($tick+1)) 'process_start_ticks_lost_precision'
    $aliasRoot=Join-Path $root 'alias'; $null=[IO.Directory]::CreateDirectory($aliasRoot)
    $aliasFile=Join-Path $aliasRoot 'isolated-agentcontinue-node.exe'
    $null=New-Item -ItemType HardLink -Path $aliasFile -Target $consumerNode
    $aliasObservation=Get-WindowsStartupConsumerObservation $images -ReadProcesses {
        [pscustomobject]@{Name='isolated-agentcontinue-node.exe';ExecutablePath=$aliasFile;CreationDate=[DateTime]::UtcNow;ProcessId=123}
    }
    Assert-Test ($aliasObservation.state -ceq 'unclassified' -and $aliasObservation.unclassifiedReasons.alternatePath -eq 1) 'path_alias_reported_distinct'
    $childSource=". '$($module.Replace("'","''"))'`nInvoke-WindowsLaunchHold -Vault '$($vault.Replace("'","''"))' -ExpectedSha256 '$($plan.Sha256)' -Action Hold -AfterMove { exit 83 }"
    $childEncoded=[Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($childSource))
    $null=& $powershell -NoProfile -NonInteractive -EncodedCommand $childEncoded
    Assert-Test ($LASTEXITCODE -eq 83) 'gate_child_did_not_exit'
    $partial=@((Invoke-WindowsLaunchHold @inputs).entries)
    Assert-Test (@($partial | Where-Object state -eq 'held').Count -eq 1) 'gate_did_not_persist_after_exit'
    Assert-Test ((Invoke-WindowsLaunchHold @inputs -Action Hold).moved -eq 2) 'gate_resume_failed'
    $timedOut=Wait-WindowsStartupConsumerDrain -VerifyLaunchesHeld $checkGates -Observe $observe -TimeoutMilliseconds 800
    Assert-Test ($timedOut.state -ceq 'drain-timeout' -and $timedOut.last.state -ceq 'matching-images-present') 'live_consumer_reported_drained'
    $verifyDrain={ (Wait-WindowsStartupConsumerDrain -VerifyLaunchesHeld $checkGates -Observe $observe).state -ceq 'drained-for-reviewed-images' }
    Assert-Refused { Invoke-WindowsLaunchHold @inputs -Action Maintain -VerifyConsumersDrained { $timedOut.state -ceq 'drained-for-reviewed-images' } -Maintain { throw 'consumer_still_loaded' } } 'launch_hold_consumers_unverified'
    $consumer.StandardInput.Close()
    Assert-Test ($consumer.WaitForExit(10000) -and $consumer.ExitCode -eq 0) 'consumer_did_not_drain'
    $stale=Get-WindowsStartupConsumerObservation $images
    $staleProof=Wait-WindowsStartupConsumerDrain -VerifyLaunchesHeld $checkGates -Observe { $stale }
    Assert-Test ($staleProof.state -ceq 'consumers-unverified') 'stale_consumer_observation_accepted'
    $checkCounter=[pscustomobject]@{calls=0}
    $lostGate=Wait-WindowsStartupConsumerDrain -VerifyLaunchesHeld { $checkCounter.calls++; $checkCounter.calls -eq 1 } -Observe $observe
    Assert-Test ($lostGate.state -ceq 'launches-unverified' -and $lostGate.samples -eq 1) 'reopened_gate_reported_drained'
    $lateCounter=[pscustomobject]@{calls=0}
    $late=Wait-WindowsStartupConsumerDrain -VerifyLaunchesHeld $checkGates -TimeoutMilliseconds 1000 -PollMilliseconds 25 -Observe {
        $lateCounter.calls++
        if ($lateCounter.calls -gt 1) { Start-Sleep -Milliseconds 1050 }
        Get-WindowsStartupConsumerObservation $images -ReadProcesses { @() }
    }
    Assert-Test ($late.state -ceq 'drain-timeout' -and $late.samples -eq 2) 'late_provider_result_authorized_maintenance'
    $fresh=Wait-WindowsStartupConsumerDrain -VerifyLaunchesHeld $checkGates -Observe $observe
    Assert-Test ($fresh.state -ceq 'drained-for-reviewed-images' -and $fresh.samples -eq 2) 'consumer_drain_not_verified'
    Assert-Refused { Invoke-WindowsLaunchHold @inputs -Action Maintain -VerifyConsumersDrained {
          [IO.File]::Move((Join-Path $vault 'device-control.held'),$exe); return $true
        } -Maintain { throw 'gate_opened_after_drain' } } 'launch_hold_exclusion_lost'
    Assert-Test ((Invoke-WindowsLaunchHold @inputs -Action Hold).moved -eq 1) 'gate_rehold_failed'
    $null=Invoke-WindowsLaunchHold @inputs -Action Maintain -VerifyConsumersDrained $verifyDrain -Maintain { Invoke-Fixture 'interrupt-payload' 84 }
    Assert-Test ((Invoke-Fixture 'inspect').status -ceq 'mixed') 'mixed_payload_not_established'
    Assert-Refused { Invoke-WindowsLaunchHold @inputs @restore -Action Restore } 'launch_hold_payload_generation_unverified'
    Assert-Test (@((Invoke-WindowsLaunchHold @inputs).entries | Where-Object state -eq 'held').Count -eq 3) 'early_reopen'
    Assert-Test ((Invoke-WindowsLaunchHold @inputs -Action Maintain -VerifyConsumersDrained $verifyDrain -Maintain { Invoke-Fixture 'complete' }).status -ceq 'candidate') 'payload_resume_failed'
    $startupRecord=Join-Path $payload 'official-runtime-startup.json'
    [IO.File]::WriteAllText($startupRecord,'fixture user changed startup intent')
    Assert-Refused { Invoke-WindowsLaunchHold @inputs @restore -Action Restore } 'launch_hold_restore_intent_unverified'
    Assert-Test (@((Invoke-WindowsLaunchHold @inputs).entries | Where-Object state -eq 'held').Count -eq 3) 'stale_intent_reopened_gate'
    [IO.File]::WriteAllText($startupRecord,'isolated-fixture:official-runtime-startup.json')
    $browserRestore=@{RestoreRoles=@('device-control','browser-wake');VerifyPayload=$restore.VerifyPayload;VerifyRestoreIntent=$restore.VerifyRestoreIntent}
    $restored=Invoke-WindowsLaunchHold @inputs @browserRestore -Action Restore
    Assert-Test ($restored.moved -eq 2 -and -not [IO.File]::Exists($link)) 'browser_restore_reopened_login'
    Assert-Refused { Invoke-WindowsLaunchHold @inputs -Action Maintain -VerifyConsumersDrained $verifyDrain -Maintain { throw 'gate_still_open' } } 'launch_hold_incomplete'
    $restored=Invoke-WindowsLaunchHold @inputs @restore -Action Restore
    Assert-Test ($restored.moved -eq 1 -and @($restored.entries | Where-Object state -ne 'active').Count -eq 0) 'gate_restore_failed'
    $null=Invoke-WindowsLaunchHold @inputs -Action Hold
    [IO.File]::WriteAllText($exe,'foreign destination')
    Assert-Refused { Invoke-WindowsLaunchHold @inputs @restore -Action Restore } 'launch_hold_unexpected_entry'
    Assert-Test (([IO.File]::ReadAllText($exe) -ceq 'foreign destination') -and -not [IO.File]::Exists($wake) -and
        -not [IO.File]::Exists($link) -and [IO.File]::ReadAllText($other) -ceq 'untouched') 'foreign_entry_was_replaced'
    [pscustomobject]@{ isolatedOnly=$true; gateSurvivedExit=$true; entries=3; loadedConsumerBlockedMaintenance=$true;
      exactConsumerPidAndStartObserved=$true; freshDrainSamples=2; unheldOrStaleProofRejected=$true; gateReappearanceBlockedWrite=$true; mixedRestoreDenied=$true;
      fileTimePrecisionVerified=$true; aliasUncertaintyPreserved=$true; lateProofRejected=$true;
      completePayloadFiles=25; restoredAndVerified=$true; loginRestoreIndependent=$true; changedIntentBlockedRestore=$true;
      foreignEntryPreserved=$true; untouchedStateFiles=4;
      liveInstallTouched=$false } | ConvertTo-Json -Compress
} finally {
    $consumerStopped=$true
    if ($null -ne $consumer) {
        if (-not $consumer.HasExited) {
            $consumer.StandardInput.Close()
            if (-not $consumer.WaitForExit(10000)) { $consumer.Kill(); $null=$consumer.WaitForExit(10000) }
        }
        $consumerStopped=$consumer.HasExited
        $consumer.Dispose()
    }
    Pop-Location
    if (-not $consumerStopped) { throw 'fixture_process_closure_unconfirmed' }
    if ([IO.Path]::GetDirectoryName($root) -cne $temp -or [IO.Path]::GetFileName($root) -cnotmatch '\Aac-launch-hold-test-[a-f0-9]{32}\z' -or
        ((Get-Item -LiteralPath $root -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'unsafe_fixture_cleanup' }
    Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction Stop
}
