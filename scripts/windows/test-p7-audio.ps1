# Smoke test for the P7 decoder. Playback is optional and uses a low gain.
[CmdletBinding()]
param([switch]$Play)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$player = Join-Path $root 'target/release/examples/p7_audio.exe'
if (!(Test-Path $player)) { throw 'Build the p7_audio release example first' }
$dir = New-Item -ItemType Directory -Path (Join-Path $root "target/p7-$([guid]::NewGuid())")
foreach ($ext in 'wav','mp3','m4a') {
    $file = Join-Path $dir.FullName "tone.$ext"
    & ffmpeg -nostdin -loglevel error -f lavfi -i 'sine=frequency=440:duration=3:sample_rate=48000' -ac 2 $file
    if ($LASTEXITCODE) { throw "FFmpeg failed for $ext" }
    $log = (& $player $file --decode-only 2>&1 | Out-String)
    if ($LASTEXITCODE -or $log -notmatch '48000 Hz, 2 channels' -or $log -notmatch 'decoded ([0-9.]+)s') {
        throw "Decoder failed for $ext. $log"
    }
    $seconds = [double]::Parse($Matches[1], [cultureinfo]::InvariantCulture)
    if ([math]::Abs($seconds - 3) -gt 0.1) { throw "Unexpected duration for $ext. $log" }
    Write-Output "$ext OK ($seconds s)"
}
$invalid = Join-Path $dir.FullName 'invalid.m4a'
Set-Content $invalid 'invalid audio'
$log = (& $player $invalid --decode-only 2>&1 | Out-String)
if ($LASTEXITCODE -ne 1 -or $log -match 'panicked') { throw "Invalid input handling failed. $log" }
Write-Output 'Invalid input rejected'
if ($Play) {
    $timer = [Diagnostics.Stopwatch]::StartNew()
    & $player (Join-Path $dir.FullName 'tone.m4a')
    if ($LASTEXITCODE -or $timer.Elapsed.TotalSeconds -lt 2.9) { throw 'Playback failed' }
}
