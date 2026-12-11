[CmdletBinding()]
param(
  [ValidateRange(39140, 39150)][int]$BridgePort = 39140,
  [ValidatePattern('\A[a-zA-Z0-9][a-zA-Z0-9_-]{0,48}\z')][string]$ProfileAlias = 'private-research'
)

function ConvertTo-TunnelLoopbackUri([string]$Value) {
  if ($Value -cnotmatch '\Ahttp://(127\.0\.0\.1|\[::1\]):[0-9]{1,5}/?\z') { return $null }
  $uri = $null
  if (![Uri]::TryCreate($Value, [UriKind]::Absolute, [ref]$uri) -or $uri.Port -lt 1) { return $null }
  return $uri
}

function Select-TunnelEvidenceEndpoint {
  param([object[]]$CandidateUris, [object[]]$Listeners, [int[]]$AllowedPids)
  $owned = @{}
  foreach ($uri in $CandidateUris) {
    if ($uri -isnot [Uri]) { continue }
    $safe = ConvertTo-TunnelLoopbackUri $uri.OriginalString
    if (-not $safe) { continue }
    $address = [Net.IPAddress]::Parse($safe.DnsSafeHost).ToString()
    foreach ($listener in $Listeners) {
      if ($listener.LocalAddress -eq $address -and $listener.LocalPort -eq $safe.Port -and
          [int]$listener.OwningProcess -in $AllowedPids) {
        $owned["$address/$($safe.Port)/$($listener.OwningProcess)"] = [pscustomobject]@{
          Uri = $safe; ProcessId = [int]$listener.OwningProcess; Address = $address
        }
      }
    }
  }
  if ($owned.Count -eq 1) { return @($owned.Values)[0] }
  return $null
}

function ConvertTo-TunnelComponentEvidence($Http, [string]$Body) {
  $out = [ordered]@{ Http = $Http }
  if ($Body.Length -gt 65536 -or -not $Body.TrimStart().StartsWith('{')) { return [pscustomobject]$out }
  try { $data = ConvertFrom-Json -InputObject $Body -ErrorAction Stop } catch { return [pscustomobject]$out }
  if ($data.status -is [string] -and $data.status -cin @('ok', 'degraded', 'unknown', 'disabled')) {
    $out.Status = $data.status
  }
  if ($data.state -is [string] -and $data.state -cin @(
      'polling', 'idle', 'backoff', 'waiting', 'paused', 'disabled', 'not_observed',
      'not_applicable', 'initialized', 'server_discovered', 'discovered', 'failed')) {
    $out.State = $data.state
  }
  return [pscustomobject]$out
}

function Read-TunnelEvidenceHttp($Client, [Uri]$BaseUri, [string]$Path) {
  try {
    $reply = $Client.GetAsync([Uri]::new($BaseUri, $Path)).GetAwaiter().GetResult()
    try {
      return [pscustomobject]@{ Http = [int]$reply.StatusCode; Body = $reply.Content.ReadAsStringAsync().GetAwaiter().GetResult() }
    } finally { $reply.Dispose() }
  } catch { return [pscustomobject]@{ Http = $null; Body = '' } }
}

function Get-TunnelEvidenceProcess([int]$ProcessId) {
  $query = 'SELECT ProcessId, ParentProcessId, CreationDate FROM Win32_Process WHERE ProcessId={0}' -f $ProcessId
  Get-CimInstance -Query $query -ErrorAction SilentlyContinue
}

function Test-TunnelListenerOwner($Endpoint, $Original) {
  if (-not $Original -or -not $Original.CreationDate) { return $false }
  $now = Get-TunnelEvidenceProcess $Endpoint.ProcessId
  if (-not $now -or $now.CreationDate -ne $Original.CreationDate -or
      $now.ParentProcessId -ne $Original.ParentProcessId) { return $false }
  $params = @{ State = 'Listen'; LocalPort = $Endpoint.Uri.Port; LocalAddress = $Endpoint.Address
               OwningProcess = $Endpoint.ProcessId; ErrorAction = 'SilentlyContinue' }
  return [bool](Get-NetTCPConnection @params)
}

function Get-WindowsBridgeTunnelEvidence([int]$Port, [string]$Alias) {
  $result = [ordered]@{
    ObservedAt = [DateTimeOffset]::UtcNow.ToString('o')
    Bridge = [ordered]@{ Port = $Port; Ready = $false; Mode = $null; Version = $null }
    Startup = [ordered]@{ TaskObserved = $false; LogonTriggerConfigured = $false; RecoveryNotTested = $true }
    Tunnel = [ordered]@{ Attribution = 'NotObserved'; OwnedClientCount = 0; Ready = $null; ControlPlane = $null; Mcp = $null }
    HostedCall = 'NotTested'
  }
  $task = Get-ScheduledTask -TaskPath '\' -TaskName 'AgentContinue Bridge Daemon' -ErrorAction SilentlyContinue
  if ($task) {
    $result.Startup.TaskObserved = $true
    $result.Startup.LogonTriggerConfigured = $task.State -ne 'Disabled' -and
      [bool]($task.Triggers | Where-Object { $_.Enabled -and $_.CimClass.CimClassName -eq 'MSFT_TaskLogonTrigger' })
  }
  $bridgeSockets = @(Get-NetTCPConnection -State Listen -LocalAddress '127.0.0.1' -LocalPort $Port -ErrorAction SilentlyContinue)
  $bridgeOwners = @($bridgeSockets | Select-Object -ExpandProperty OwningProcess -Unique)
  if ($bridgeOwners.Count -ne 1) { return [pscustomobject]$result }
  $bridgeProcessId = [int]$bridgeOwners[0]
  $bridgeProc = Get-TunnelEvidenceProcess $bridgeProcessId
  if (-not $bridgeProc -or -not $bridgeProc.CreationDate) { return [pscustomobject]$result }
  $bridgeEndpoint = [pscustomobject]@{
    Uri = [Uri]"http://127.0.0.1:$Port/"; ProcessId = $bridgeProcessId; Address = '127.0.0.1'
  }
  Add-Type -AssemblyName System.Net.Http -ErrorAction Stop
  $handler = [System.Net.Http.HttpClientHandler]::new()
  $handler.UseProxy = $false
  $handler.AllowAutoRedirect = $false
  $client = [System.Net.Http.HttpClient]::new($handler)
  $client.Timeout = [TimeSpan]::FromSeconds(3)
  $client.MaxResponseContentBufferSize = 65536
  try {
    $reply = Read-TunnelEvidenceHttp $client $bridgeEndpoint.Uri '/readyz'
    if ($reply.Http -ne 200 -or !(Test-TunnelListenerOwner $bridgeEndpoint $bridgeProc)) { return [pscustomobject]$result }
    try { $bridge = ConvertFrom-Json -InputObject $reply.Body -ErrorAction Stop } catch { return [pscustomobject]$result }
    if ($bridge.bridge -isnot [bool] -or -not $bridge.bridge -or
        $bridge.ready -isnot [bool] -or -not $bridge.ready -or
        $bridge.paused -isnot [bool]) { return [pscustomobject]$result }
    $result.Bridge.Ready = $true
    $result.Bridge.Paused = $bridge.paused -eq $true
    if ($bridge.tunnelMode -in @('local', 'openai', 'tailscale', 'cloudflare')) { $result.Bridge.Mode = $bridge.tunnelMode }
    if ($bridge.version -is [string] -and $bridge.version -match '\A[0-9]+\.[0-9]+\.[0-9]+\z') {
      $result.Bridge.Version = $bridge.version
    }
    if ($result.Bridge.Mode -ne 'openai' -or $result.Bridge.Paused) { return [pscustomobject]$result }

    $childQuery = "SELECT ProcessId, ParentProcessId, CreationDate FROM Win32_Process WHERE Name='tunnel-client.exe' AND ParentProcessId=$bridgeProcessId"
    $children = @(Get-CimInstance -Query $childQuery -ErrorAction SilentlyContinue |
      Where-Object { $_.CreationDate -ge $bridgeProc.CreationDate })
    $result.Tunnel.OwnedClientCount = $children.Count
    if ($children.Count -ne 1) {
      if ($children.Count -gt 1) { $result.Tunnel.Attribution = 'MultipleOwnedClients' }
      return [pscustomobject]$result
    }
    $paths = @(
      (Join-Path $env:LOCALAPPDATA "state/tunnel-client/health/$Alias.url"),
      (Join-Path $env:USERPROFILE ".local/state/tunnel-client/health/$Alias.url")
    )
    $candidates = @(foreach ($path in $paths) {
      $f = Get-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
      if (-not $f -or $f.PSIsContainer -or $f.Length -gt 1024 -or ($f.Attributes -band [IO.FileAttributes]::ReparsePoint)) { continue }
      $raw = Get-Content -LiteralPath $path -Raw -ErrorAction SilentlyContinue
      if ($raw) { ConvertTo-TunnelLoopbackUri $raw.TrimEnd([char]13, [char]10) }
    })
    $sockets = @(foreach ($candidate in $candidates) {
      Get-NetTCPConnection -State Listen -LocalPort $candidate.Port -ErrorAction SilentlyContinue
    })
    $endpoint = Select-TunnelEvidenceEndpoint -CandidateUris $candidates -Listeners $sockets -AllowedPids @($children.ProcessId)
    if (-not $endpoint) {
      $result.Tunnel.Attribution = 'MissingOrAmbiguous'
      return [pscustomobject]$result
    }
    $child = $children | Where-Object ProcessId -EQ $endpoint.ProcessId | Select-Object -First 1
    if (!(Test-TunnelListenerOwner $endpoint $child)) {
      $result.Tunnel.Attribution = 'ChangedDuringObservation'
      return [pscustomobject]$result
    }
    $ready = Read-TunnelEvidenceHttp $client $endpoint.Uri '/readyz'
    $control = Read-TunnelEvidenceHttp $client $endpoint.Uri '/health/control-plane'
    $mcp = Read-TunnelEvidenceHttp $client $endpoint.Uri '/health/mcp'
    if (!(Test-TunnelListenerOwner $endpoint $child) -or !(Test-TunnelListenerOwner $bridgeEndpoint $bridgeProc)) {
      $result.Tunnel.Attribution = 'ChangedDuringObservation'
      return [pscustomobject]$result
    }
    $result.Tunnel.Attribution = 'BridgeChildVerified'
    $result.Tunnel.Ready = if ($null -ne $ready.Http) { $ready.Http -eq 200 } else { $null }
    $result.Tunnel.ControlPlane = ConvertTo-TunnelComponentEvidence $control.Http $control.Body
    $result.Tunnel.Mcp = ConvertTo-TunnelComponentEvidence $mcp.Http $mcp.Body
    return [pscustomobject]$result
  } finally { $client.Dispose() }
}

if ($MyInvocation.InvocationName -ne '.') {
  Get-WindowsBridgeTunnelEvidence -Port $BridgePort -Alias $ProfileAlias | ConvertTo-Json -Depth 6
}
