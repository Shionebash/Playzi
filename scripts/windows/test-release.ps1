# For disposable GitHub-hosted Windows runners only. NSIS writes user registry entries.
$ErrorActionPreference = 'Stop'
if ($env:PLAYZI_RUNNER -ne 'github-hosted' -or !$IsWindows) { throw 'Requires a hosted Windows runner' }
$version = (Get-Content crates/playzi-desktop/tauri.conf.json -Raw | ConvertFrom-Json).version
$candidate = Get-Item "target/release/bundle/nsis/Playzi_${version}_x64-setup.exe"
$digest = (Get-Content "$($candidate.FullName).sha256" -Raw).Split(' ')[0]
if ((Get-FileHash $candidate.FullName).Hash -ne $digest) { throw 'Invalid candidate SHA-256' }
$install = Join-Path $env:LOCALAPPDATA 'Playzi'
if (Test-Path "$install/playzi-desktop.exe") { throw 'Expected a fresh runner' }
function Invoke-PlayziSetup([string]$File, [string[]]$Options, [string]$Expected) {
    $setup = Start-Process -FilePath $File -ArgumentList $Options -WindowStyle Hidden -Wait -PassThru
    if ($setup.ExitCode -ne 0) { throw "NSIS exit code $($setup.ExitCode)" }
    $binary = Get-Item "$install/playzi-desktop.exe"
    if ($binary.VersionInfo.ProductVersion -notmatch ('^' + [regex]::Escape($Expected) + '(?:\.0)?$')) {
        throw "Expected $Expected, found $($binary.VersionInfo.ProductVersion)"
    }
    Write-Host "Installed Playzi $Expected"
}
$previous = Join-Path $env:RUNNER_TEMP 'Playzi_1.5.2_x64-setup.exe'
Invoke-WebRequest 'https://github.com/Shionebash/Playzi/releases/download/v1.5.2/Playzi_1.5.2_x64-setup.exe' -OutFile $previous
if ((Get-FileHash $previous).Hash -ne '1a62c0433f3a39292704eab3b3d57d9e97aaf1586c8c446af60eb2ff7492808c') {
    throw 'Previous installer digest mismatch'
}
Invoke-PlayziSetup $previous @('/S') '1.5.2'
Set-Content "$install/playzi-upgrade-probe.txt" 'preserved'
Invoke-PlayziSetup $candidate.FullName @('/S','/UPDATE') $version
if ((Get-Content "$install/playzi-upgrade-probe.txt") -ne 'preserved') { throw 'Upgrade lost probe' }
foreach ($resource in 'scripts/install-deps.ps1','yt-worker/worker.mjs','yt-worker/node_modules/youtubei.js/package.json') {
    if (!(Test-Path "$install/$resource")) { throw "Missing $resource" }
}
$env:PLAYZI_DISABLE_AUTO_UPDATE = '1'
$process = Start-Process -FilePath "$install/playzi-desktop.exe" -WindowStyle Hidden -PassThru
try {
    Start-Sleep -Seconds 20
    $process.Refresh()
    if ($process.HasExited -or !$process.MainWindowHandle -or !$process.Responding) { throw 'Startup failed' }
    Write-Host "Startup OK. SHA256 $digest"
} finally {
    if (!$process.HasExited) { $process.Kill() }
}
