function Open-WindowsStartupEntryGate {
    param([Parameter(Mandatory=$true)][object[]]$Entries)
    Set-StrictMode -Version 2.0
    if ($env:OS -ne 'Windows_NT' -or $Entries.Count -lt 1 -or $Entries.Count -gt 8) { throw 'invalid_startup_entry_gate' }
    $names = @('device-native-host.mjs', 'official-startup-maintenance.mjs')
    $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $held = [Collections.Generic.List[IO.FileStream]]::new()
    $hasher = [Security.Cryptography.SHA256]::Create()
    try {
        foreach ($entry in ($Entries | Sort-Object -Property Path)) {
            $file = [string]$entry.Path
            $expected = [string]$entry.Sha256
            if ($file -notmatch '\A[A-Za-z]:\\[^:]+\z' -or $file.Contains('/') -or
                [IO.Path]::GetFullPath($file) -cne $file -or $expected -cnotmatch '\A[a-f0-9]{64}\z' -or
                $names -cnotcontains [IO.Path]::GetFileName($file) -or -not $seen.Add($file)) { throw 'invalid_startup_entry_gate' }
            $drive = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($file))
            if ($drive.DriveType -ne [IO.DriveType]::Fixed) { throw 'invalid_startup_entry_gate' }
            $item = Get-Item -LiteralPath $file -Force -ErrorAction Stop
            if ($item -isnot [IO.FileInfo]) { throw 'invalid_startup_entry_gate' }
            for ($cursor=$item; $null -ne $cursor;) {
                if ($cursor.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'invalid_startup_entry_gate' }
                if ($cursor -is [IO.FileInfo]) { $cursor=$cursor.Directory } else { $cursor=$cursor.Parent }
            }
            $handle = [IO.File]::Open($file,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::None)
            $held.Add($handle)
            if ($handle.Length -lt 1 -or $handle.Length -gt 4194304) { throw 'invalid_startup_entry_gate' }
            $actual = [BitConverter]::ToString($hasher.ComputeHash($handle)).Replace('-','').ToLowerInvariant()
            if ($actual -cne $expected) { throw 'startup_entry_digest_changed' }
        }
        # These handles exclude new reads; a host that already loaded its JS does not hold an entry handle.
        return [pscustomobject]@{ Handles=$held.ToArray(); Count=$held.Count }
    } catch {
        foreach ($handle in $held) { $handle.Dispose() }
        throw
    } finally { $hasher.Dispose() }
}

function Close-WindowsStartupEntryGate {
    param([Parameter(Mandatory=$true)]$Gate)
    Set-StrictMode -Version 2.0
    foreach ($handle in $Gate.Handles) { $handle.Dispose() }
}
