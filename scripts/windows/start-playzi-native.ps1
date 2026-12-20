# Experimental Windows application. Run in a new PowerShell process.
[CmdletBinding()]
param([switch]$Smoke)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$env:PLAYZI_ROOT = (Resolve-Path "$root/data-dev-desktop/bench").Path
if (!(Test-Path "$env:PLAYZI_ROOT/data/playzi.db")) { throw 'Missing isolated catalog data-dev-desktop/bench/data/playzi.db' }
$env:PLAYZI_DEV = '1'
$env:PLAYZI_DISABLE_AUTO_UPDATE = '1'
$dll = "$root/target/libmpv/libmpv-2.dll"
if (Test-Path $dll) { $env:PLAYZI_LIBMPV_PATH = $dll }
$exe = "$root/target/release/playzi-native.exe"
if (!(Test-Path $exe)) { throw 'Run cargo build --release --locked -p playzi-native first' }
Push-Location $root
try {
    if ($Smoke) { & $exe --smoke } else { & $exe }
    if ($LASTEXITCODE) { throw "playzi-native exited with code $LASTEXITCODE" }
} finally { Pop-Location }
