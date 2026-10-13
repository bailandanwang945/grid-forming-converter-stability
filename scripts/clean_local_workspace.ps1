param(
    [switch]$Apply,
    [ValidatePattern('^\d{8}$')][string]$ArchiveDate = (Get-Date -Format 'yyyyMMdd'),
    [ValidateRange(20, 600)][int]$MaxSeconds = 180
)

# Whitelist-only cleanup. A plan never deletes or moves source files.
# This script deliberately keeps release ZIPs, the two 0.5.0 folders,
# research environments, dependencies, source code, and research results.
$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path.TrimEnd('\')
$CanonicalRoot = 'E:\git_Projects\grid-forming-converter-stability'
if (-not $Root.Equals($CanonicalRoot, [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Refusing to operate outside the canonical repository.'
}
if (((Get-Item -LiteralPath $Root -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
    throw 'Canonical repository must not itself be a junction or symbolic link.'
}
$Clock = [Diagnostics.Stopwatch]::StartNew()
$Rows = New-Object System.Collections.Generic.List[object]
$ArchiveRelative = 'output/release/local-history/' + $ArchiveDate
$ArchiveRoot = Join-Path $Root $ArchiveRelative
$Mode = if ($Apply) { 'apply' } else { 'plan' }
$RunStamp = [DateTime]::UtcNow.ToString('yyyyMMddTHHmmssfffffffZ')

function Test-Deadline {
    if ($Clock.Elapsed.TotalSeconds -gt $MaxSeconds) {
        throw 'Cleanup time limit reached; preserved archives and untouched targets remain safe.'
    }
}

function Get-SafePath([string]$Relative, [switch]$MustExist) {
    if ([IO.Path]::IsPathRooted($Relative) -or $Relative -match '(^|[\\/])\.\.([\\/]|$)') {
        throw 'Unsafe relative path.'
    }
    $Full = [IO.Path]::GetFullPath((Join-Path $Root $Relative))
    if (-not $Full.StartsWith($Root + '\', [StringComparison]::OrdinalIgnoreCase)) {
        throw 'Resolved path is outside the repository.'
    }
    $Cursor = $Full
    while ($Cursor.Length -gt $Root.Length) {
        if (Test-Path -LiteralPath $Cursor) {
            $Item = Get-Item -LiteralPath $Cursor -Force
            if (($Item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
                throw ('Refusing a junction or symbolic link: ' + $Relative)
            }
        }
        $Cursor = [IO.Path]::GetDirectoryName($Cursor)
    }
    if ($MustExist -and -not (Test-Path -LiteralPath $Full)) {
        throw ('Required path missing: ' + $Relative)
    }
    return $Full
}

function Assert-Untracked([string]$Relative) {
    $Tracked = @(& git -C $Root ls-files -- $Relative)
    if ($LASTEXITCODE -ne 0) { throw 'Git tracked-file inspection failed.' }
    if ($Tracked.Count -gt 0) { throw ('Refusing tracked files: ' + $Relative) }
}

function Get-NewRecordRelative([string]$Relative) {
    if (-not (Test-Path -LiteralPath (Get-SafePath $Relative))) { return $Relative }
    $Stamped = $Relative.Substring(0, $Relative.Length - 5) + '-' + $RunStamp + '.json'
    if (Test-Path -LiteralPath (Get-SafePath $Stamped)) {
        throw 'Refusing to overwrite an existing cleanup record.'
    }
    return $Stamped
}

function Assert-NotRunning([string]$Full) {
    # Only inspect this product's executable; never terminate a user process.
    $Instances = @(Get-CimInstance Win32_Process -Filter "Name = 'GFM-Stability-Platform.exe'")
    foreach ($Instance in $Instances) {
        if ([string]::IsNullOrWhiteSpace($Instance.ExecutablePath)) {
            throw 'A running platform instance has an unknown path; cleanup refused.'
        }
        $Executable = [IO.Path]::GetFullPath($Instance.ExecutablePath)
        if ($Executable.StartsWith($Full + '\', [StringComparison]::OrdinalIgnoreCase)) {
            throw 'A selected old runtime is still running; cleanup refused without stopping it.'
        }
    }
}

function Get-SafeFiles([string]$Relative) {
    $Full = Get-SafePath $Relative -MustExist
    $Queue = New-Object System.Collections.Generic.Queue[string]
    $Queue.Enqueue($Full)
    $Found = New-Object System.Collections.Generic.List[object]
    while ($Queue.Count -gt 0) {
        Test-Deadline
        $Directory = $Queue.Dequeue()
        foreach ($Item in Get-ChildItem -LiteralPath $Directory -Force) {
            if (($Item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
                throw ('Refusing a junction or symbolic link within: ' + $Relative)
            }
            if ($Item.PSIsContainer) { $Queue.Enqueue($Item.FullName) }
            else { $Found.Add($Item) }
        }
    }
    return $Found.ToArray()
}

function Get-StreamHash([IO.Stream]$Stream) {
    $Hasher = [Security.Cryptography.SHA256]::Create()
    try { return ([BitConverter]::ToString($Hasher.ComputeHash($Stream))).Replace('-', '').ToLowerInvariant() }
    finally { $Hasher.Dispose() }
}

function Get-FileHashValue([string]$Path) {
    Test-Deadline
    $Stream = [IO.File]::Open($Path, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
    try { return Get-StreamHash $Stream }
    finally { $Stream.Dispose() }
}

function Save-VerifiedCopy([IO.FileInfo]$File, [string]$SourceRelative, [string]$Hash) {
    Test-Deadline
    $DestinationRelative = $ArchiveRelative + '/preserved/' + $SourceRelative
    $Destination = Get-SafePath $DestinationRelative
    Assert-Untracked $DestinationRelative
    $Parent = [IO.Path]::GetDirectoryName($Destination)
    if (-not (Test-Path -LiteralPath $Parent)) {
        [void](New-Item -ItemType Directory -Path $Parent -Force)
    }
    if (Test-Path -LiteralPath $Destination) {
        if ((Get-FileHashValue $Destination) -ne $Hash) {
            throw ('An existing history file differs; refusing overwrite: ' + $DestinationRelative)
        }
    } else { Copy-Item -LiteralPath $File.FullName -Destination $Destination }
    if ((Get-FileHashValue $Destination) -ne $Hash -or (Get-FileHashValue $File.FullName) -ne $Hash) {
        throw ('Preserved-copy verification failed: ' + $SourceRelative)
    }
    return $DestinationRelative
}

$Versions = @(
    '0.2.0-dev', '0.3.0-rc1', '0.3.0-rc2', '0.3.0-rc3',
    '0.3.0-rc4', '0.3.0-rc5', '0.4.0-rc1', '0.4.0-rc2'
)
$Targets = New-Object System.Collections.Generic.List[object]
foreach ($Version in $Versions) {
    $Name = 'GFM-Stability-Platform-' + $Version + '-windows-x64'
    $Targets.Add([pscustomobject]@{ Path=('output/release/' + $Name); Zip=('output/release/' + $Name + '.zip'); Prefix=''; Kind='release-copy' })
}
foreach ($Version in @('rc3', 'rc4')) {
    $Name = 'GFM-Stability-Platform-0.3.0-' + $Version + '-windows-x64'
    $Targets.Add([pscustomobject]@{ Path=('tmp/cross-machine-selftest-' + $Version + '-20260810'); Zip=('output/release/' + $Name + '.zip'); Prefix=($Name + '/'); Kind='selftest-copy' })
}
$Targets.Add([pscustomobject]@{ Path='tmp/audit-pyi-dist'; Zip=''; Prefix=''; Kind='skip-uncertain-build' })
$Targets.Add([pscustomobject]@{ Path='tmp/audit-pyi-work'; Zip=''; Prefix=''; Kind='preserve-build-work' })

Add-Type -AssemblyName System.IO.Compression.FileSystem
[void](New-Item -ItemType Directory -Path (Get-SafePath $ArchiveRelative) -Force)
$ResultRelative = Get-NewRecordRelative ($ArchiveRelative + '/cleanup-' + $Mode + '.json')
$ResultPath = Get-SafePath $ResultRelative
Assert-Untracked $ResultRelative
$Failure = $null

try {
    foreach ($Target in $Targets) {
        Test-Deadline
        $Full = Get-SafePath $Target.Path
        if (-not (Test-Path -LiteralPath $Full)) {
            $Rows.Add([pscustomobject]@{ path=$Target.Path; action='already-absent'; bytes=0 })
            continue
        }
        Assert-Untracked $Target.Path
        if ($Apply) { Assert-NotRunning $Full }
        $Files = @(Get-SafeFiles $Target.Path)
        $Bytes = ($Files | Measure-Object -Property Length -Sum).Sum
        if ($null -eq $Bytes) { $Bytes = 0 }
        Write-Host ('[' + $Mode + '] ' + $Target.Path + ' (' + $Files.Count + ' files)')
        if ($Target.Kind -eq 'skip-uncertain-build') {
            $Rows.Add([pscustomobject]@{ path=$Target.Path; action='skipped'; bytes=$Bytes; reason='No trusted exact build identity; not deleted by folder name alone.' })
            continue
        }
        $ZipFull = $null
        if ($Target.Zip) {
            $ZipFull = Get-SafePath $Target.Zip -MustExist
            if ((Get-Item -LiteralPath $ZipFull).PSIsContainer) { throw 'Expected ZIP file, not directory.' }
        }
        if (-not $Apply) {
            $Rows.Add([pscustomobject]@{ path=$Target.Path; action='planned'; bytes=$Bytes; zip=$Target.Zip; check='Untracked; no reparse points; content hashes pending Apply'; archivePolicy='Preserve every ZIP-external or differing file; preserve all uncertain build-work files.' })
            continue
        }

        $Zip = $null
        $EntryMap = @{}
        $ZipHash = $null
        $Verification = New-Object System.Collections.Generic.List[object]
        try {
            if ($ZipFull) {
                $ZipHash = Get-FileHashValue $ZipFull
                $Zip = [IO.Compression.ZipFile]::OpenRead($ZipFull)
                $PackageName = [IO.Path]::GetFileNameWithoutExtension($ZipFull) + '/'
                foreach ($Entry in $Zip.Entries) {
                    if ($Entry.Name.Length -eq 0) { continue }
                    $Key = $Entry.FullName.Replace('\', '/')
                    if ($Key.StartsWith($PackageName, [StringComparison]::Ordinal)) { $Key = $Key.Substring($PackageName.Length) }
                    if ($Key.StartsWith('/') -or $Key -match '(^|/)\.\.(/|$)' -or [IO.Path]::IsPathRooted($Key)) { throw 'Unsafe ZIP entry.' }
                    if ($EntryMap.ContainsKey($Key)) { throw 'Ambiguous duplicate ZIP entry.' }
                    $EntryMap[$Key] = $Entry
                }
            }
            foreach ($File in $Files) {
                Test-Deadline
                $FileRelative = $File.FullName.Substring($Full.Length + 1).Replace('\', '/')
                $SourceRelative = $Target.Path + '/' + $FileRelative
                $Hash = Get-FileHashValue $File.FullName
                $Match = $false
                $Key = $FileRelative
                if ($Target.Prefix) {
                    if ($FileRelative.StartsWith($Target.Prefix, [StringComparison]::Ordinal)) { $Key = $FileRelative.Substring($Target.Prefix.Length) }
                    else { $Key = $null }
                }
                if ($Zip -and $Key -and $EntryMap.ContainsKey($Key)) {
                    $Entry = $EntryMap[$Key]
                    if ($Entry.Length -eq $File.Length) {
                        $Stream = $Entry.Open()
                        try { $Match = ((Get-StreamHash $Stream) -eq $Hash) }
                        finally { $Stream.Dispose() }
                    }
                } elseif ($ZipHash -and $FileRelative -eq [IO.Path]::GetFileName($ZipFull)) {
                    $Match = ($Hash -eq $ZipHash)
                }
                $Archive = $null
                if (-not $Match) { $Archive = Save-VerifiedCopy $File $SourceRelative $Hash }
                $Verification.Add([pscustomobject]@{ path=$FileRelative; bytes=$File.Length; sha256=$Hash; copy=($(if ($Match) { 'zip-content-match' } else { 'verified-history-copy' })); preserved=$Archive })
            }
        } finally { if ($Zip) { $Zip.Dispose() } }

        # Persist evidence before any deletion. Recheck every local file to catch
        # concurrent modifications, then refuse if the file set changed.
        $ManifestRelative = Get-NewRecordRelative ($ArchiveRelative + '/manifests/' + $Target.Path.Replace('/', '__') + '.json')
        $ManifestPath = Get-SafePath $ManifestRelative
        Assert-Untracked $ManifestRelative
        [void](New-Item -ItemType Directory -Path ([IO.Path]::GetDirectoryName($ManifestPath)) -Force)
        $Manifest = [ordered]@{ schema='GFM.LocalCleanup/1.0'; source=$Target.Path; zip=$Target.Zip; zipSha256=$ZipHash; files=$Verification.ToArray() }
        [IO.File]::WriteAllText($ManifestPath, ($Manifest | ConvertTo-Json -Depth 8), (New-Object Text.UTF8Encoding($false)))
        $Current = @(Get-SafeFiles $Target.Path)
        if ($Current.Count -ne $Files.Count) { throw ('File set changed during verification: ' + $Target.Path) }
        $Checked = @{}
        foreach ($Entry in $Verification) { $Checked[$Entry.path] = $Entry.sha256 }
        foreach ($File in $Current) {
            $Key = $File.FullName.Substring($Full.Length + 1).Replace('\', '/')
            if (-not $Checked.ContainsKey($Key) -or (Get-FileHashValue $File.FullName) -ne $Checked[$Key]) { throw ('Source changed before deletion: ' + $Target.Path) }
        }
        if ($ZipFull -and (Get-FileHashValue $ZipFull) -ne $ZipHash) { throw 'Preserved release ZIP changed during verification.' }
        Test-Deadline
        Assert-Untracked $Target.Path
        $Full = Get-SafePath $Target.Path -MustExist
        Assert-NotRunning $Full
        Remove-Item -LiteralPath $Full -Recurse -Force
        if (Test-Path -LiteralPath $Full) { throw ('Deletion incomplete: ' + $Target.Path) }
        $PreservedBytes = ($Verification | Where-Object { $_.preserved } | Measure-Object -Property bytes -Sum).Sum
        if ($null -eq $PreservedBytes) { $PreservedBytes = 0 }
        $Rows.Add([pscustomobject]@{ path=$Target.Path; action='removed-after-verification'; bytes=$Bytes; preservedBytes=$PreservedBytes; estimatedNetBytes=($Bytes - $PreservedBytes); manifest=$ManifestRelative })
        Write-Host ('[done] ' + $Target.Path)
    }
} catch {
    $Failure = $_.Exception.Message
    throw
} finally {
    $Result = [ordered]@{ schema='GFM.LocalCleanup/1.0'; mode=$Mode; archive=$ArchiveRelative; elapsedSeconds=[Math]::Round($Clock.Elapsed.TotalSeconds, 2); failure=$Failure; rows=$Rows.ToArray(); exclusions=@('release ZIP files', 'both 0.5.0 folders', 'source', 'papers', 'research results', 'node_modules', 'research environments') }
    [IO.File]::WriteAllText($ResultPath, ($Result | ConvertTo-Json -Depth 8), (New-Object Text.UTF8Encoding($false)))
    Write-Host ('Result: ' + $ResultRelative)
}
