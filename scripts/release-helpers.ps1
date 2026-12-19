# Pure helpers shared with app/tests/update-policy.test.cjs (Windows PowerShell 5.1).
function Get-ReleaseVersion([string]$Current, [string]$Requested) {
    $pattern = '\A(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\z'
    if ($Current -notmatch $pattern) { throw "Invalid current version: $Current" }
    $old = [version]$Current
    $next = switch ($Requested) {
        'major' { '{0}.0.0' -f ($old.Major + 1) }
        'minor' { '{0}.{1}.0' -f $old.Major, ($old.Minor + 1) }
        'patch' { '{0}.{1}.{2}' -f $old.Major, $old.Minor, ($old.Build + 1) }
        default { $Requested }
    }
    if ($next -notmatch $pattern) { throw 'Use X.Y.Z, patch, minor or major (no leading zeros).' }
    if ([version]$next -le $old) { throw "Version must be greater than $Current." }
    return $next
}

function Get-InstallerName([string]$Version) {
    return "XRD-Studio_${Version}_x64-setup.exe"
}

function New-UpdateManifest([string]$Version, [string]$Notes, [string]$Signature, [datetime]$Date) {
    if (!$Signature.Trim()) { throw 'Empty installer signature.' }
    $name = Get-InstallerName $Version
    [ordered]@{
        version = $Version
        notes = $Notes
        pub_date = $Date.ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", [cultureinfo]::InvariantCulture)
        platforms = @{
            'windows-x86_64' = [ordered]@{
                url = "https://github.com/MedChai/XRD-Studio/releases/download/v$Version/$name"
                signature = $Signature.Trim()
            }
        }
    } | ConvertTo-Json -Depth 5
}

function Set-ReleaseVersionText([string]$Text, [string]$Current, [string]$Version, [string]$File) {
    # Preserve unrelated formatting, dependency versions and line endings.
    $pattern = if ($File.EndsWith('.toml')) { '(?m)^(version\s*=\s*")([^"]+)"' }
               else { '(?m)^(\s*"version"\s*:\s*")([^"]+)"' }
    $count = if ($File.EndsWith('package-lock.json')) { 2 } else { 1 }
    $regex = [regex]$pattern
    $versions = $regex.Matches($Text)
    for ($i = 0; $i -lt $count; $i++) {
        if ($versions.Count -le $i -or $versions[$i].Groups[2].Value -ne $Current) {
            throw "Expected version $Current in $File. Sync versions before releasing."
        }
    }
    return $regex.Replace($Text, ('${1}' + $Version + '"'), $count)
}
