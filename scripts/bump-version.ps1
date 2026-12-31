param(
    [Parameter(Position = 0)]
    [string]$Version = "",
    [switch]$Major,
    [switch]$Minor,
    [switch]$Patch,
    [switch]$Check
)

$ErrorActionPreference = "Stop"

$repoRoot = Split-Path -Parent $PSScriptRoot
$cargoTomlPath = Join-Path $repoRoot "Cargo.toml"
$tauriConfPath = Join-Path $repoRoot "crates\playzi-desktop\tauri.conf.json"
$cargoLockPath = Join-Path $repoRoot "Cargo.lock"
$activityAppPath = Join-Path $repoRoot "vercel-hub\public\activity\app.js"

$cargoContent = Get-Content -LiteralPath $cargoTomlPath -Raw -Encoding UTF8
$versionMatch = [regex]::Match($cargoContent, '(?ms)(\[workspace\.package\][^\[]*?version\s*=\s*")(\d+)\.(\d+)\.(\d+)(")')
if (-not $versionMatch.Success) {
    throw "Could not locate [workspace.package] version in $cargoTomlPath"
}

$curMajor = [int]$versionMatch.Groups[2].Value
$curMinor = [int]$versionMatch.Groups[3].Value
$curPatch = [int]$versionMatch.Groups[4].Value
$oldVersion = "$curMajor.$curMinor.$curPatch"

if ($Check) {
    $mismatches = @()
    if (Test-Path -LiteralPath $tauriConfPath) {
        $tauriMatch = [regex]::Match((Get-Content -LiteralPath $tauriConfPath -Raw -Encoding UTF8), '"version"\s*:\s*"(\d+\.\d+\.\d+)"')
        if (-not $tauriMatch.Success -or $tauriMatch.Groups[1].Value -ne $oldVersion) {
            $found = if ($tauriMatch.Success) { $tauriMatch.Groups[1].Value } else { "<missing>" }
            $mismatches += "crates/playzi-desktop/tauri.conf.json: $found (expected $oldVersion)"
        }
    }
    if (Test-Path -LiteralPath $cargoLockPath) {
        $lockMatches = [regex]::Matches((Get-Content -LiteralPath $cargoLockPath -Raw -Encoding UTF8), '(?m)name\s*=\s*"(playzi-core|playzi-desktop|playzi-native|playzi-discord-bot)"\r?\nversion\s*=\s*"(\d+\.\d+\.\d+)"')
        foreach ($m in $lockMatches) {
            if ($m.Groups[2].Value -ne $oldVersion) {
                $mismatches += "Cargo.lock ($($m.Groups[1].Value)): $($m.Groups[2].Value) (expected $oldVersion)"
            }
        }
    }
    if (Test-Path -LiteralPath $activityAppPath) {
        $actMatch = [regex]::Match((Get-Content -LiteralPath $activityAppPath -Raw -Encoding UTF8), 'const\s+ACTIVITY_VERSION\s*=\s*"v(\d+\.\d+\.\d+)"')
        if (-not $actMatch.Success -or $actMatch.Groups[1].Value -ne $oldVersion) {
            $found = if ($actMatch.Success) { $actMatch.Groups[1].Value } else { "<missing>" }
            $mismatches += "vercel-hub/public/activity/app.js: $found (expected $oldVersion)"
        }
    }
    if ($mismatches.Count -gt 0) {
        Write-Error ("Version mismatch detected (Cargo.toml = $oldVersion):`n - " + ($mismatches -join "`n - "))
        exit 1
    }
    Write-Output "All Playzi versions are aligned: $oldVersion"
    exit 0
}

if (-not [string]::IsNullOrWhiteSpace($Version)) {
    $cleaned = $Version.Trim().TrimStart('v', 'V')
    if ($cleaned -notmatch '^\d+\.\d+\.\d+$') {
        throw "Invalid version '$Version'. Expected semantic version format X.Y.Z (e.g. 1.2.0)."
    }
    $newVersion = $cleaned
} elseif ($Major) {
    $newVersion = "$($curMajor + 1).0.0"
} elseif ($Minor) {
    $newVersion = "$curMajor.$($curMinor + 1).0"
} else {
    if ($curPatch -ge 9) {
        $newVersion = "$curMajor.$($curMinor + 1).0"
    } else {
        $newVersion = "$curMajor.$curMinor.$($curPatch + 1)"
    }
}

# 1. Update Cargo.toml ([workspace.package])
$updatedCargo = [regex]::Replace(
    $cargoContent,
    '(?ms)(\[workspace\.package\][^\[]*?version\s*=\s*")\d+\.\d+\.\d+(")',
    ('${1}' + $newVersion + '${2}'),
    1
)
[System.IO.File]::WriteAllText($cargoTomlPath, $updatedCargo, [System.Text.UTF8Encoding]::new($false))

# 2. Update crates/playzi-desktop/tauri.conf.json
if (Test-Path -LiteralPath $tauriConfPath) {
    $tauriContent = Get-Content -LiteralPath $tauriConfPath -Raw -Encoding UTF8
    $updatedTauri = [regex]::Replace(
        $tauriContent,
        '("version"\s*:\s*")\d+\.\d+\.\d+(")',
        ('${1}' + $newVersion + '${2}'),
        1
    )
    [System.IO.File]::WriteAllText($tauriConfPath, $updatedTauri, [System.Text.UTF8Encoding]::new($false))
}

# 3. Update Cargo.lock entries for workspace crates (playzi-core, playzi-desktop, playzi-native, playzi-discord-bot)
if (Test-Path -LiteralPath $cargoLockPath) {
    $lockContent = Get-Content -LiteralPath $cargoLockPath -Raw -Encoding UTF8
    $updatedLock = [regex]::Replace(
        $lockContent,
        '(?m)(name\s*=\s*"(?:playzi-core|playzi-desktop|playzi-native|playzi-discord-bot)"\r?\nversion\s*=\s*")\d+\.\d+\.\d+(")',
        ('${1}' + $newVersion + '${2}')
    )
    [System.IO.File]::WriteAllText($cargoLockPath, $updatedLock, [System.Text.UTF8Encoding]::new($false))
}

# 4. Update Discord Activity version in vercel-hub/public/activity/app.js
if (Test-Path -LiteralPath $activityAppPath) {
    $activityContent = Get-Content -LiteralPath $activityAppPath -Raw -Encoding UTF8
    $updatedActivity = [regex]::Replace(
        $activityContent,
        '(const\s+ACTIVITY_VERSION\s*=\s*"v)\d+\.\d+\.\d+(")',
        ('${1}' + $newVersion + '${2}'),
        1
    )
    [System.IO.File]::WriteAllText($activityAppPath, $updatedActivity, [System.Text.UTF8Encoding]::new($false))
}

Write-Output "Playzi version updated: $oldVersion -> $newVersion"
