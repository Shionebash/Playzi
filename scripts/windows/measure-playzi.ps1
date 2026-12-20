# Record only the selected Playzi tree. No command lines, titles or media URLs.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][int]$AppId,
    [ValidateRange(1,86400)][int]$Samples = 180,
    [ValidatePattern('^[A-Za-z0-9_-]+$')][string]$Run = (Get-Date -Format 'yyyyMMdd-HHmmss'),
    [switch]$Gpu
)
$ErrorActionPreference = 'Stop'
$desktop = Get-Process -Id $AppId
if ($desktop.ProcessName -ne 'playzi-desktop') { throw 'Expected playzi-desktop.exe' }
$directory = New-Item -ItemType Directory -Force -Path (Join-Path $PSScriptRoot '../../target/benchmarks')
$file = Join-Path $directory.FullName "$Run.csv"
$gpuFile = Join-Path $directory.FullName "$Run-gpu.csv"
if ((Test-Path $file) -or (Test-Path $gpuFile)) { throw 'Run ID already exists' }
$clock = [Diagnostics.Stopwatch]::StartNew()
for ($i = 0; $i -lt $Samples; $i++) {
    $start = $clock.ElapsedMilliseconds
    $all = @(Get-CimInstance Win32_PerfFormattedData_PerfProc_Process | Where-Object IDProcess -gt 0)
    if ($desktop.HasExited) { Write-Warning 'Playzi exited'; break }
    if ($AppId -notin $all.IDProcess) { throw 'Playzi missing from performance counters' }
    $ids = @($AppId)
    do {
        $next = @($all | Where-Object {
            $_.CreatingProcessID -in $ids -and $_.IDProcess -notin $ids
        } | Select-Object -ExpandProperty IDProcess)
        $ids += $next
    } while ($next.Count)
    $ms = $clock.ElapsedMilliseconds
    $now = Get-Date -Format 'HH:mm:ss.fff'
    $all | Where-Object { $_.IDProcess -in $ids } |
        Select-Object @{n='Sample';e={$i}}, @{n='Time';e={$now}}, @{n='Ms';e={$ms}},
            Name, IDProcess, CreatingProcessID, WorkingSetPrivate, PrivateBytes, PercentProcessorTime |
        Export-Csv $file -NoTypeInformation -Append -Encoding UTF8
    if ($Gpu -and ($i % 5 -eq 0)) {
        try {
            Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUProcessMemory |
                Where-Object { $_.Name -match '^pid_(\d+)_' -and [int]$Matches[1] -in $ids } |
                Select-Object @{n='Sample';e={$i}}, @{n='Time';e={$now}}, Name, DedicatedUsage, SharedUsage |
                Export-Csv $gpuFile -NoTypeInformation -Append -Encoding UTF8
        } catch {
            Write-Warning "GPU counters unavailable: $_"
            $Gpu = $false
        }
    }
    $wait = 1000 - ($clock.ElapsedMilliseconds - $start)
    if ($wait -gt 0 -and $i + 1 -lt $Samples) { Start-Sleep -Milliseconds $wait }
}
Write-Output $file
