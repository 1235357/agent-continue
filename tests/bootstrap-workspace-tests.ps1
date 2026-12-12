$ErrorActionPreference = 'Stop'
$source = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot '../bridge/install-bridge.ps1')
# Keep real parameter binding and splatting, without staging, downloads or persistence.
$start = $source.IndexOf('$ProgressPreference =')
$argsStart = $source.IndexOf('$passParams =')
$invoke = $source.IndexOf('& $installer @passParams')
if ($start -lt 0 -or $argsStart -le $start -or $invoke -le $argsStart) { throw 'Unexpected bootstrap layout' }
$probe = [scriptblock]::Create($source.Substring(0,$start) + '
    $installer = { param([string[]]$Workspace,[switch]$WorkspaceOnly)
      @{roots=$Workspace; restricted=$WorkspaceOnly.IsPresent; supplied=$PSBoundParameters.ContainsKey("Workspace")} }
    $effectivePairCode = "fixture"
    function Write-StepLog {}
' + $source.Substring($argsStart,$invoke-$argsStart) + '& $installer @passParams
} @args')
$old = $env:AC_INSTALL_WORKSPACE
$root = Join-Path ([IO.Path]::GetTempPath()) ('[work] demo ' + [guid]::NewGuid())
try {
    [void][IO.Directory]::CreateDirectory($root)
    Remove-Item Env:AC_INSTALL_WORKSPACE -ErrorAction SilentlyContinue
    if ((& $probe).supplied) { throw 'Unexpected workspace' }
    $env:AC_INSTALL_WORKSPACE = $root
    $r = & $probe
    if (!$r.restricted -or $r.roots.Count -ne 1 -or $r.roots[0] -ne $root) { throw 'Environment scope lost' }
    $r = & $probe -Workspace $PSScriptRoot
    if (!$r.restricted -or $r.roots[0] -ne $PSScriptRoot) { throw 'Explicit scope lost' }
    foreach ($bad in @(' ', $PSCommandPath, (Join-Path $root 'missing'))) {
        try { $null = & $probe -Workspace $bad } catch { continue }
        throw 'Invalid workspace accepted'
    }
    'Bootstrap workspace checks passed'
} finally {
    $env:AC_INSTALL_WORKSPACE = $old
    [IO.Directory]::Delete($root)
}
