# Run from a fresh PowerShell 7 process. Only the dedicated bench profile exits.
[CmdletBinding()]
param([ValidateSet('baseline','fast','compact','balanced','gpu','Aplus')][string[]]$Variant = @('baseline','balanced','fast','compact','gpu','Aplus'))
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$env:PLAYZI_ROOT = (Resolve-Path "$root/data-dev-desktop/bench").Path
$env:PLAYZI_DEV = '1'
$env:PLAYZI_DISABLE_AUTO_UPDATE = '1'
$env:PLAYZI_P7_AUDIO_FILE = $null
$env:PLAYZI_P7_AUDIO = $null
$env:PLAYZI_P7_COMPARE = $null
$env:PLAYZI_P8_COMPARE = '1'
$env:PLAYZI_EXPERIMENTAL_LIBMPV_BENCH = $null
$env:PLAYZI_EXPERIMENTAL_LIBMPV_TARGET = $null
$env:PLAYZI_LIBMPV_PATH = (Resolve-Path "$root/target/libmpv/libmpv-2.dll").Path
$webLog = "$env:PLAYZI_ROOT/data/web-player.log"
$exe = "$root/target/release/playzi-desktop.exe"
if (Get-Process playzi-desktop -ErrorAction SilentlyContinue | Where-Object Path -eq $exe) { throw 'Local Playzi already running' }
(Get-FileHash $exe).Hash
foreach ($mode in $Variant) {
    $env:PLAYZI_P8_VIDEO = if ($mode -eq 'gpu') { 'balanced' } else { $mode }
    $env:PLAYZI_EXPERIMENTAL_LIBMPV_VO = if ($mode -eq 'gpu') { 'gpu' } else { 'gpu-next' }
    $engine = if ($mode -eq 'Aplus') { 'Aplus' } else { 'C' }
    $env:PLAYZI_EXPERIMENTAL_LIBMPV = [string][int]($engine -eq 'C')
    $run = "P8-$mode-$(Get-Date -Format yyyyMMdd-HHmmss)"
    $env:PLAYZI_EXPERIMENTAL_LIBMPV_LOG = "$root/target/$run"
    $start = Get-Date
    Write-Output $run
    $app = Start-Process $exe -PassThru -WorkingDirectory $root -RedirectStandardError "$root/target/$run.stderr"
    $ready = $false
    while (!$app.HasExited -and ((Get-Date) - $start).TotalSeconds -lt 45) {
        Start-Sleep -Milliseconds 300
        if (!(Test-Path $webLog)) { continue }
        $tick = Get-Content $webLog -Tail 20 | Where-Object { $_ -match 'p8_tick' } | Select-Object -Last 1
        if ($tick -and [datetime]::Parse($tick.Substring(1,23)) -ge $start -and
            $tick -match "engine=$engine time=([0-9.]+) " -and [double]$Matches[1] -ge 11 -and
            $tick -match 'paused=false .*view=watch videoHeight=1080 ') {
            $ready = $true
            break
        }
    }
    if ($ready) {
        & "$PSScriptRoot/measure-playzi.ps1" -AppId $app.Id -Run $run -Samples 22 -Gpu
    }
    if (!$app.WaitForExit(80000)) { throw 'Benchmark did not exit. Verify profile and binary.' }
    $ticks = @(Get-Content $webLog | Where-Object {
        $_ -match 'p8_(start|clock|tick|seek)' -and [datetime]::Parse($_.Substring(1,23)) -ge $start
    })
    $ticks | Set-Content "$root/target/benchmarks/$run.ticks"
    $ticks | Select-String 'p8_clock'
    $ticks | Select-Object -Last 1
    if (!$ready) { Write-Warning "Invalid run $run"; continue }
    & "$PSScriptRoot/summarize-p8.ps1" -File "$root/target/benchmarks/$run.csv" | Format-List
}
