# Quarantine-and-replace boundary tests. Renames a temp fixture aside; never
# runs the installer, Node, the payload, or the real install directory.
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSHOME 'Modules\Microsoft.PowerShell.Management\Microsoft.PowerShell.Management.psd1') -ErrorAction Stop
Import-Module (Join-Path $PSHOME 'Modules\Microsoft.PowerShell.Utility\Microsoft.PowerShell.Utility.psd1') -ErrorAction Stop
$source = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\native\bootstrap\install.ps1'))
$tokens = $null; $parseErrors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($source, [ref]$tokens, [ref]$parseErrors)
if ($parseErrors.Count) { throw 'installer_parse_failed' }
$definitions = @($ast.FindAll({ param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] }, $true))
foreach ($name in @('Get-InstallFailureCode', 'Get-BootstrapFailureCode')) {
    $definition = @($definitions | Where-Object Name -CEQ $name)
    if ($definition.Count -ne 1) { throw ('installer_boundary_missing_' + $name) }
    . ([scriptblock]::Create($definition[0].Extent.Text))
}

$script:checks = 0
$script:failures = @()
function Test-Case([string]$Name, [scriptblock]$Body) {
    $script:checks++
    try { & $Body }
    catch { $script:failures += $Name; [Console]::Out.WriteLine(('FAIL {0}: {1}' -f $Name, $_.Exception.Message)) }
}
function Assert-Code([scriptblock]$Body, [string]$Expected) {
    $actual = 'no_error'
    try { $null = & $Body } catch { $actual = $_.Exception.Message }
    if ($actual -cne $Expected) { throw ('expected=' + $Expected + ' actual=' + $actual) }
}
function New-OldInstall([string]$Root) {
    $null = [IO.Directory]::CreateDirectory([IO.Path]::Combine($Root, 'state'))
    [IO.File]::WriteAllText([IO.Path]::Combine($Root, 'payload-manifest.json'),
        '{"format":"agent-continue-payload","version":1}', [Text.UTF8Encoding]::new($false))
    [IO.File]::WriteAllText([IO.Path]::Combine($Root, 'state', 'consent.json'),
        '{"version":1,"activated":false}', [Text.UTF8Encoding]::new($false))
}
function Find-Node([Management.Automation.Language.Ast]$Root, [scriptblock]$Test) {
    return @($Root.FindAll($Test, $true))
}
function Get-ExistingInstallGuard {
    return @(Find-Node $ast { param($n)
        $n -is [Management.Automation.Language.IfStatementAst] -and
        $n.Clauses[0].Item1.Extent.Text -cmatch 'Test-Path -LiteralPath \$InstallDir' -and
        $n.Clauses[0].Item2.Extent.Text -cmatch "throw 'destination_exists'"
    })
}

# Wiring is checked from the AST before the new helpers are loaded, so a
# pre-fix source reports every gap instead of stopping on the first helper.
$paramNames = @($ast.ParamBlock.Parameters | ForEach-Object { $_.Name.VariablePath.UserPath })
Test-Case 'installer-declares-explicit-replace-confirmation' {
    if ($paramNames -cnotcontains 'ReplaceExisting') { throw 'installer_param_missing_ReplaceExisting' }
}
Test-Case 'apply-guard-quarantines-before-writing' {
    $apply = @(Get-ExistingInstallGuard | Where-Object { $_.Clauses[0].Item1.Extent.Text -cmatch '\$Apply' })
    if ($apply.Count -lt 1) { throw 'apply_destination_guard_missing' }
    $calls = @(Find-Node $apply[0].Clauses[0].Item2 { param($n)
        $n -is [Management.Automation.Language.CommandAst] -and
        $n.GetCommandName() -ceq 'Invoke-ExistingInstallQuarantine'
    })
    if (-not $calls.Count) { throw 'quarantine_never_invoked' }
    $nested = @(Find-Node $apply[0].Clauses[0].Item2 { param($n)
        $n -is [Management.Automation.Language.IfStatementAst] -and
        $n.Clauses[0].Item2.Extent.Text -cmatch "throw 'destination_exists'"
    })
    if (-not $nested.Count) { throw 'unconfirmed_replacement_not_fail_closed' }
}
Test-Case 'every-destination-guard-honours-the-confirmation' {
    $guards = Get-ExistingInstallGuard
    if (-not $guards.Count) { throw 'destination_guard_missing' }
    foreach ($guard in $guards) {
        $condition = $guard.Clauses[0].Item1.Extent.Text
        if ($condition -cmatch 'acReplacePending') { continue }
        $calls = @(Find-Node $guard.Clauses[0].Item2 { param($n)
            $n -is [Management.Automation.Language.CommandAst] -and
            $n.GetCommandName() -ceq 'Invoke-ExistingInstallQuarantine'
        })
        if (-not $calls.Count) { throw ('guard_ignores_confirmation:' + $guard.Clauses[0].Item1.Extent.Text) }
    }
}
Test-Case 'confirmed-replace-bypasses-read-only-existing-route' {
    $existing = @(Find-Node $ast { param($n)
        $n -is [Management.Automation.Language.CommandAst] -and
        $n.GetCommandName() -ceq 'Invoke-ExistingBrowserInstallation'
    })
    if (-not $existing.Count) { throw 'existing_browser_route_missing' }
    $owner = $existing[0]
    while ($owner -and $owner -isnot [Management.Automation.Language.IfStatementAst]) { $owner = $owner.Parent }
    if (-not $owner) { throw 'existing_browser_route_ungated' }
    if ($owner.Clauses[0].Item1.Extent.Text -cnotmatch 'acReplacePending') { throw 'existing_browser_route_ignores_confirm' }
}

Test-Case 'confirmation-blocks-unverified-payload-inspection' {
    # A confirmed replacement writes, so it must never be classifiable as a
    # read-only inspection. Check the boundary condition itself, because the
    # confirmation is only published together with the write-mode switches.
    $policy = @($definitions | Where-Object Name -CEQ 'Test-UnverifiedPayloadInspection')
    if ($policy.Count -ne 1) { throw 'inspection_policy_ambiguous' }
    if ($policy[0].Extent.Text -cnotmatch '\$ReplaceExisting') { throw 'inspection_ignores_confirmation' }
}
Test-Case 'administrator-mode-rejects-the-confirmation' {
    $admin = @(Find-Node $ast { param($n)
        $n -is [Management.Automation.Language.IfStatementAst] -and
        $n.Clauses[0].Item1.Extent.Text -cmatch '\$Administrator' -and
        $n.Clauses[0].Item2.Extent.Text -cmatch "invalid_manager_arguments"
    })
    if (-not $admin.Count) { throw 'administrator_rejection_missing' }
    $gated = @($admin | Where-Object { $_.Clauses[0].Item2.Extent.Text -cmatch '\$ReplaceExisting' })
    if (-not $gated.Count) { throw 'administrator_accepts_replace_confirmation' }
}

# Optional on the pre-fix source so RED measures behavior, not a missing helper.
foreach ($name in @('Test-ReplaceExistingConsent', 'Get-ExistingInstallQuarantinePath', 'Invoke-ExistingInstallQuarantine')) {
    $definition = @($definitions | Where-Object Name -CEQ $name)
    if ($definition.Count -gt 1) { throw ('installer_boundary_ambiguous_' + $name) }
    if ($definition.Count -eq 1) { . ([scriptblock]::Create($definition[0].Extent.Text)) }
}

$fixture = [IO.Path]::GetFullPath((Join-Path ([IO.Path]::GetTempPath()) ('ac-installer-replace-' + [guid]::NewGuid().ToString('N'))))
$null = [IO.Directory]::CreateDirectory($fixture)
$confirm = 'retain-previous-installation'
try {
    Test-Case 'quarantine-requires-exact-confirmation' {
        $root = Join-Path $fixture 'consent'
        New-OldInstall $root
        foreach ($value in @('', 'RETAIN-PREVIOUS-INSTALLATION', ($confirm + ' '), ' retain-previous-installation', 'yes', 'true', 'CONNECT')) {
            Assert-Code { Invoke-ExistingInstallQuarantine $root $value } 'destination_exists'
        }
        if (-not [IO.Directory]::Exists($root)) { throw 'unconfirmed_run_removed_the_old_install' }
    }
    Test-Case 'consent-predicate-is-exact' {
        if ((Test-ReplaceExistingConsent $confirm) -ne $true) { throw 'confirmation_rejected' }
        foreach ($value in @('', 'RETAIN-PREVIOUS-INSTALLATION', ($confirm + ' '), 'retain-previous-installations', $null)) {
            if ((Test-ReplaceExistingConsent $value) -ne $false) { throw ('unconfirmed_accepted:' + $value) }
        }
    }
    Test-Case 'confirmed-replace-renames-aside-and-never-deletes' {
        $root = Join-Path $fixture 'replace'
        New-OldInstall $root
        $manifestBefore = [IO.File]::ReadAllText([IO.Path]::Combine($root, 'payload-manifest.json'))
        $quarantined = Invoke-ExistingInstallQuarantine $root $confirm
        if ([IO.Directory]::Exists($root)) { throw 'install_path_still_occupied' }
        if (-not [IO.Directory]::Exists($quarantined)) { throw 'previous_install_not_retained' }
        if ([IO.Path]::GetDirectoryName($quarantined) -cne $fixture) { throw 'quarantine_left_the_install_parent' }
        if ([IO.Path]::GetFileName($quarantined) -cnotmatch 'previous-[a-f0-9]{32}\z') { throw 'quarantine_name_unmarked' }
        $retained = [IO.File]::ReadAllText([IO.Path]::Combine($quarantined, 'payload-manifest.json'))
        if ($retained -cne $manifestBefore) { throw 'previous_install_content_altered' }
        if (-not [IO.File]::Exists([IO.Path]::Combine($quarantined, 'state', 'consent.json'))) { throw 'audit_evidence_dropped' }
        if ([IO.Directory]::Exists($root)) { throw 'install_path_recreated_by_quarantine' }
    }
    Test-Case 'quarantine-name-is-fresh-per-call' {
        $first = Join-Path $fixture 'rotate-a'
        $second = Join-Path $fixture 'rotate-b'
        New-OldInstall $first
        New-OldInstall $second
        $one = Invoke-ExistingInstallQuarantine $first $confirm
        $two = Invoke-ExistingInstallQuarantine $second $confirm
        if ($one -ceq $two) { throw 'quarantine_name_reused' }
        if ([IO.Path]::GetFileName($one) -ceq [IO.Path]::GetFileName($two)) { throw 'quarantine_suffix_reused' }
    }
    Test-Case 'confirmed-replace-frees-path-for-exclusive-write' {
        $root = Join-Path $fixture 'free-write'
        New-OldInstall $root
        $quarantined = Invoke-ExistingInstallQuarantine $root $confirm
        # The write path is the installer's own: create the install directory,
        # then open each payload file exclusively (bootstrap uses flag 'wx').
        try { $null = [IO.Directory]::CreateDirectory($root) }
        catch { throw 'install_path_not_reusable' }
        $stream = $null
        try { $stream = [IO.File]::Open([IO.Path]::Combine($root, 'payload-manifest.json'), 'CreateNew', 'Write', 'None') }
        catch { throw 'exclusive_create_after_replace_failed' }
        finally { if ($stream) { $stream.Dispose() } }
        try { [IO.File]::Open((Join-Path $quarantined 'payload-manifest.json'), 'CreateNew', 'Write', 'None').Dispose(); throw 'quarantine_content_replaced' }
        catch [IO.IOException] { }
        if (-not [IO.File]::Exists([IO.Path]::Combine($quarantined, 'state', 'consent.json'))) { throw 'quarantine_evidence_replaced' }
    }
    Test-Case 'quarantine-rejects-missing-install-without-creating-a-sibling' {
        $root = Join-Path $fixture 'absent'
        Assert-Code { Invoke-ExistingInstallQuarantine $root $confirm } 'existing_install_quarantine_failed'
        if ([IO.Directory]::Exists($root)) { throw 'missing_install_materialized' }
        $strays = @(Get-ChildItem -LiteralPath $fixture -Directory -Force | Where-Object { $_.Name -clike 'absent.previous-*' })
        if ($strays.Count) { throw 'empty_quarantine_created' }
    }
    Test-Case 'quarantine-refuses-to-move-a-reparse-point' {
        $target = Join-Path $fixture 'reparse-target'
        $root = Join-Path $fixture 'reparse-link'
        New-OldInstall $target
        $linked = $false
        try { $null = New-Item -ItemType Junction -Path $root -Target $target -ErrorAction Stop; $linked = $true }
        catch { [Console]::Out.WriteLine('NOTE reparse-point case skipped: junction unavailable') }
        if (-not $linked) { return }
        Assert-Code { Invoke-ExistingInstallQuarantine $root $confirm } 'existing_install_reparse_point'
        if (-not [IO.File]::Exists([IO.Path]::Combine($target, 'state', 'consent.json'))) { throw 'reparse_target_altered' }
    }
    Test-Case 'quarantine-fails-closed-when-the-old-tree-is-held-open' {
        $root = Join-Path $fixture 'held'
        New-OldInstall $root
        $handle = [IO.File]::Open([IO.Path]::Combine($root, 'payload-manifest.json'), 'Open', 'Write', 'None')
        try { Assert-Code { Invoke-ExistingInstallQuarantine $root $confirm } 'existing_install_quarantine_failed' }
        finally { $handle.Dispose() }
        if (-not [IO.Directory]::Exists($root)) { throw 'held_install_lost' }
        if (-not [IO.File]::Exists([IO.Path]::Combine($root, 'payload-manifest.json'))) { throw 'held_evidence_lost' }
    }
    Test-Case 'quarantine-rejects-a-root-outside-an-existing-parent' {
        $root = Join-Path (Join-Path $fixture 'no-parent') 'install'
        Assert-Code { Invoke-ExistingInstallQuarantine $root $confirm } 'existing_install_quarantine_failed'
        if ([IO.Directory]::Exists([IO.Path]::GetDirectoryName($root))) { throw 'parent_created_by_quarantine' }
    }
    Test-Case 'quarantine-path-stays-inside-the-install-parent' {
        $root = Join-Path $fixture 'shape'
        New-OldInstall $root
        $value = Get-ExistingInstallQuarantinePath $root
        $parent = [IO.Path]::GetDirectoryName($value.TrimEnd('\', '/'))
        if ($parent -cne $fixture) { throw 'quarantine_not_a_sibling' }
        if ([IO.Path]::GetFileName($value.TrimEnd('\', '/')) -cnotmatch '\Ashape\.previous-[a-f0-9]{32}\z') { throw 'quarantine_shape_invalid' }
    }
    Test-Case 'quarantine-codes-remain-bounded' {
        foreach ($code in @('existing_install_quarantine_failed', 'existing_install_reparse_point')) {
            if ((Get-InstallFailureCode $code) -cne $code) { throw ('known_error_lost:' + $code) }
            $json = @{ok = $false; error = $code } | ConvertTo-Json -Compress
            if ((Get-BootstrapFailureCode $json 1) -cne $code) { throw ('bootstrap_error_lost:' + $code) }
        }
    }
    Test-Case 'quarantine-error-never-leaks-a-private-path' {
        foreach ($message in @('C:\Users\private\AppData\Local\AgentContinue.previous-00000000000000000000000000000000',
                'access to the path is denied', 'existing_install_quarantine_FAILED', 'EXISTING_INSTALL_REPARSE_POINT')) {
            if ((Get-InstallFailureCode $message) -cne 'local_install_failed') { throw ('private_error_exposed:' + $message) }
        }
    }
} finally {
    if ([IO.Path]::GetDirectoryName($fixture) -ine [IO.Path]::GetTempPath().TrimEnd('\') -or
        [IO.Path]::GetFileName($fixture) -cnotmatch '\Aac-installer-replace-[a-f0-9]{32}\z') { throw 'cleanup_target_invalid' }
    if ([IO.Directory]::Exists($fixture)) { Remove-Item -LiteralPath $fixture -Recurse -Force }
}
[Console]::Out.WriteLine(('windows_installer_replace checks={0} passed={1} failed={2}' -f
    $script:checks, ($script:checks - $script:failures.Count), $script:failures.Count))
if ($script:failures.Count) { throw 'windows_installer_replace_failed' }
