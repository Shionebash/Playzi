# Run in a new PowerShell process. Each isolated instance exits after 79 s.
[CmdletBinding()]
param([ValidateSet('D','C','Aplus')][string[]]$Engine = @('D','C','Aplus'))
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$env:PLAYZI_ROOT = (Resolve-Path "$root/data-dev-desktop/bench").Path
$env:PLAYZI_DEV = '1'
$env:PLAYZI_DISABLE_AUTO_UPDATE = '1'
$env:PLAYZI_P7_AUDIO_FILE = $null
$env:PLAYZI_P7_COMPARE = '1'
$env:PLAYZI_EXPERIMENTAL_LIBMPV_BENCH = $null
$env:PLAYZI_EXPERIMENTAL_LIBMPV_TARGET = $null
$env:PLAYZI_EXPERIMENTAL_LIBMPV_VO = 'gpu-next'
$webLog = "$env:PLAYZI_ROOT/data/web-player.log"
$exe = "$root/target/release/playzi-desktop.exe"
if (Get-Process playzi-desktop -ErrorAction SilentlyContinue | Where-Object Path -eq $exe) { throw 'Exit the local test instance of Playzi before comparing engines' }
(Get-FileHash $exe).Hash
foreach ($mode in $Engine) {
    $env:PLAYZI_P7_AUDIO = [string][int]($mode -eq 'D')
    $env:PLAYZI_EXPERIMENTAL_LIBMPV = [string][int]($mode -eq 'C')
    if ($mode -eq 'C') { $env:PLAYZI_LIBMPV_PATH = (Resolve-Path "$root/target/libmpv/libmpv-2.dll").Path }
    $run = "P7-$mode-$(Get-Date -Format yyyyMMdd-HHmmss)"
    $env:PLAYZI_EXPERIMENTAL_LIBMPV_LOG = "$root/target/$run"
    $start = Get-Date
    Write-Output $run
    $app = Start-Process $exe -PassThru -WorkingDirectory $root -RedirectStandardError "$root/target/$run.stderr"
    # Synchronize on actual playback, excluding resolver latency and web fallback.
    $ready = $false
    while (!$app.HasExited -and ((Get-Date) - $start).TotalSeconds -lt 51) {
        Start-Sleep -Milliseconds 300
        if (!(Test-Path $webLog)) { continue }
        $tick = Get-Content $webLog -Tail 15 | Where-Object { $_ -match 'p7_tick' } | Select-Object -Last 1
        if ($tick -and [datetime]::Parse($tick.Substring(1,23)) -ge $start -and
            $tick -match "engine=$mode time=([0-9.]+) " -and [double]$Matches[1] -ge 13 -and
            $tick -match 'paused=false .*view=watch') {
            $ready = $true
            break
        }
    }
    if ($ready) {
        & "$PSScriptRoot/measure-playzi.ps1" -AppId $app.Id -Run $run -Samples 24
    }
    if (!$app.WaitForExit(90000)) { throw 'Benchmark did not exit. Check the build and profile.' }
    $ticks = @(Get-Content $webLog | Where-Object {
        $_ -match 'p7_tick' -and [datetime]::Parse($_.Substring(1,23)) -ge $start
    })
    $ticks | Set-Content "$root/target/benchmarks/$run.ticks"
    $ticks | Select-Object -First 1
    $ticks | Select-Object -Last 1
    if (!$ready -or $ticks.Count -lt 10 -or ($ticks | Where-Object { $_ -notmatch "engine=$mode " })) {
        Write-Warning "Invalid run $run. Inspect engine and progress."
        continue
    }
    & "$PSScriptRoot/summarize-p7.ps1" -File "$root/target/benchmarks/$run.csv" | Format-List
}
