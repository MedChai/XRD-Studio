# Windows PowerShell 5.1. Usage: release.bat patch -DryRun [-Build] [-SkipTests]
[CmdletBinding()]
param(
    [Parameter(Position=0)][string]$Version,
    [string]$Notes,
    [string]$NotesFile,
    [switch]$DryRun,
    [switch]$Build,
    [switch]$SkipTests,
    [string]$KeyPath = $env:TAURI_SIGNING_PRIVATE_KEY_PATH
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'release-helpers.ps1')
$root = Split-Path $PSScriptRoot -Parent
$utf8 = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = $utf8
$OutputEncoding = $utf8
if ($NotesFile -and $Notes) { throw 'Use either -Notes or -NotesFile.' }
if ($NotesFile) { $Notes = [IO.File]::ReadAllText((Resolve-Path -LiteralPath $NotesFile).Path) }
if (!$KeyPath) { $KeyPath = Join-Path $env:USERPROFILE '.tauri\xrd-studio.key' }
$KeyPath = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($KeyPath)

function Assert-Exit([string]$Action) {
    if ($LASTEXITCODE -ne 0) { throw "$Action failed (exit $LASTEXITCODE)." }
}
function Get-Changes {
    $changes = git status --porcelain --untracked-files=all
    Assert-Exit 'git status'
    return $changes
}
function Read-ReleaseNotes {
    $lines = @()
    if (!$DryRun) {
        Write-Host 'Enter release notes, one line at a time. Finish with an empty line.'
        Write-Host 'Leave blank for commit subjects since the last tag.'
        while ($line = Read-Host '>') { $lines += $line }
    }
    if (!$lines) {
        $previous = git for-each-ref --sort=-creatordate --count=1 '--format=%(refname:short)' --merged=HEAD refs/tags
        Assert-Exit 'Find previous tag'
        $range = if ($previous) { "$previous..HEAD" } else { 'HEAD' }
        $lines = git log '--pretty=format:- %s' $range
        Assert-Exit 'git log'
    }
    return $lines -join "`n"
}

$original = @{}
$written = @{}
$restore = $true
Push-Location $root
try {
    $current = (Get-Content -Raw -Encoding UTF8 app/package.json | ConvertFrom-Json).version
    if (!$Version) { $Version = Read-Host "Version after $current (X.Y.Z, patch, minor, major)" }
    $next = Get-ReleaseVersion $current $Version
    $tag = "v$next"
    Write-Host "XRD Studio $current -> $tag"
    if (!(Test-Path -LiteralPath $KeyPath -PathType Leaf)) { throw "Missing signing key: $KeyPath" }
    Write-Host "Signing key found: $KeyPath"
    $config = Get-Content -Raw -Encoding UTF8 app/src-tauri/tauri.conf.json | ConvertFrom-Json
    if ((Test-Path -LiteralPath "$KeyPath.pub") -and
        [IO.File]::ReadAllText("$KeyPath.pub").Trim() -cne $config.plugins.updater.pubkey) {
        throw 'The public key does not match tauri.conf.json.'
    }
    $origin = git remote get-url --push origin
    Assert-Exit 'Read origin'
    if ($origin -notmatch '^(https://github\.com/|git@github\.com:|ssh://git@github\.com/)MedChai/XRD-Studio(\.git)?$') {
        throw 'Expected origin to point to MedChai/XRD-Studio.'
    }
    $head = git rev-parse HEAD
    Assert-Exit 'Read HEAD'
    $dirty = Get-Changes
    if ($dirty) {
        $reason = 'Working tree is not clean. Commit or stash all changes before publishing.'
        if (!$DryRun) { throw $reason }
        Write-Warning "$reason Continuing local preview only."
    }
    gh auth status --hostname github.com | Out-Null
    Assert-Exit 'GitHub authentication (run gh auth login)'
    git show-ref --verify --quiet "refs/tags/$tag"
    if ($LASTEXITCODE -eq 0) { throw "Local tag $tag already exists." }
    if ($LASTEXITCODE -ne 1) { throw 'Could not check local tags.' }
    $remote = git ls-remote --tags origin "refs/tags/$tag"
    Assert-Exit 'Read tags on origin'
    if ($remote) { throw "Remote tag $tag already exists." }
    if (!$Notes) { $Notes = Read-ReleaseNotes }
    $Notes = $Notes.Trim()
    if (!$Notes) { throw 'No release notes. Supply -Notes or -NotesFile.' }
    if (!$SkipTests) {
        Push-Location app
        try { npm.cmd run test; Assert-Exit 'Frontend tests' } finally { Pop-Location }
        Push-Location engine
        try { & .\.venv\Scripts\python.exe -m pytest -q; Assert-Exit 'Engine tests' } finally { Pop-Location }
    }
    $now = [datetime]::UtcNow
    $entry = "## $next - $($now.ToString('yyyy-MM-dd'))`n`n$Notes"
    Write-Host "CHANGELOG.md preview:`n$entry"
    $paths = @('app/package.json','app/package-lock.json','app/src-tauri/tauri.conf.json','app/src-tauri/Cargo.toml')
    $files = $paths + @('CHANGELOG.md','app/src-tauri/Cargo.lock')
    $updated = @{}
    foreach ($file in $files) {
        $full = Join-Path $root $file
        $original[$file] = [IO.File]::ReadAllBytes($full)
        $text = [IO.File]::ReadAllText($full)
        if ($file -in $paths) {
            $updated[$file] = Set-ReleaseVersionText $text $current $next $file
        } elseif ($file -eq 'CHANGELOG.md') {
            $newline = if ($text.Contains("`r`n")) { "`r`n" } else { "`n" }
            $parts = $text -split '\r?\n', 2
            $updated[$file] = ($parts[0] + "`n`n" + $entry + "`n`n" + $parts[1].TrimStart()) -replace '\r?\n', $newline
        }
    }
    if ($DryRun -and !$Build) {
        Write-Host 'latest.json preview (placeholder signature, no build):'
        Write-Host (New-UpdateManifest $next $Notes '<signature from .exe.sig>' $now)
        Write-Host 'Dry run complete. No files changed or published.'
        return
    }
    . (Join-Path $root 'engine\build\windows-toolchain\use.ps1')
    foreach ($file in $updated.Keys) {
        [IO.File]::WriteAllText((Join-Path $root $file), $updated[$file], $utf8)
        $written[$file] = $updated[$file]
    }
    Push-Location app/src-tauri
    try { cargo update --workspace --offline; Assert-Exit 'Cargo.lock update' } finally {
        Pop-Location
        $written['app/src-tauri/Cargo.lock'] = [IO.File]::ReadAllText((Join-Path $root 'app/src-tauri/Cargo.lock'))
    }
    $env:TAURI_SIGNING_PRIVATE_KEY_PATH = $KeyPath
    $env:TAURI_SIGNING_PRIVATE_KEY = $KeyPath
    if (!$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD) { $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = '' }
    $started = [datetime]::UtcNow
    # Shared NSIS build also mirrors the onedir sidecar and verifies the root installer copy.
    & (Join-Path $root 'build-installer.bat')
    Assert-Exit 'Signed NSIS build'
    $source = Join-Path $root "app/src-tauri/target/release/bundle/nsis/XRD Studio_${next}_x64-setup.exe"
    $stage = Join-Path $root "engine/build/release-stage/$tag"
    New-Item -ItemType Directory -Force -Path $stage | Out-Null
    $exe = Join-Path $stage (Get-InstallerName $next)
    foreach ($suffix in @('', '.sig')) {
        $artifact = Get-Item -LiteralPath "$source$suffix"
        if (!$artifact.Length -or $artifact.LastWriteTimeUtc -lt $started) { throw "Missing or stale artifact: $artifact" }
        Copy-Item -LiteralPath $artifact.FullName -Destination "$exe$suffix" -Force
    }
    $signature = [IO.File]::ReadAllText("$exe.sig").Trim()
    $manifest = Join-Path $stage 'latest.json'
    $notesPath = Join-Path $stage 'notes.md'
    $json = New-UpdateManifest $next $Notes $signature ([datetime]::UtcNow)
    [IO.File]::WriteAllText($manifest, $json, $utf8)
    [IO.File]::WriteAllText($notesPath, $Notes, $utf8)
    Write-Host "XRD Studio $tag`n$Notes`nAssets in $stage"
    Get-Item -LiteralPath $exe,"$exe.sig",$manifest | Format-Table Name,Length | Out-Host
    Write-Host $json
    if ($DryRun) { Write-Host 'Dry run complete. Signed files staged locally only.'; return }
    if ((Read-Host "Publish $tag to MedChai/XRD-Studio now? [Y/N]") -ne 'Y') {
        Write-Host 'Cancelled. No Git or GitHub changes.'
        return
    }
    $currentHead = git rev-parse HEAD
    Assert-Exit 'Recheck HEAD'
    if ($currentHead -ne $head) { throw 'HEAD changed during build. Start again.' }
    foreach ($line in (Get-Changes)) {
        if (!$line.StartsWith(' M ') -or $line.Substring(3) -notin $files) { throw "Unexpected change during build: $line" }
    }
    foreach ($file in $files) {
        if ([IO.File]::ReadAllText((Join-Path $root $file)) -cne $written[$file]) { throw "Changed during build: $file" }
    }
    $restore = $false
    git add -- $files
    Assert-Exit 'git add'
    git commit -m "release: $tag"
    Assert-Exit 'Release commit'
    git tag -a $tag -m "XRD Studio $tag"
    Assert-Exit 'Release tag'
    git push origin HEAD --tags
    Assert-Exit 'Push to origin'
    gh release create $tag --repo MedChai/XRD-Studio --verify-tag --title "XRD Studio $tag" --notes-file $notesPath $exe "$exe.sig" $manifest
    Assert-Exit 'GitHub release'
} finally {
    if ($restore) {
        foreach ($file in $written.Keys) {
            $full = Join-Path $root $file
            if ([IO.File]::ReadAllText($full) -ceq $written[$file]) {
                [IO.File]::WriteAllBytes($full, $original[$file])
            } else { Write-Warning "Preserving concurrent edits in $file. Check the version manually." }
        }
    }
    Pop-Location
}
