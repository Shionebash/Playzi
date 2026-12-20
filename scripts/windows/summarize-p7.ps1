# Inspect only measured playback. Validate the clock against wall time.
[CmdletBinding()]
param([Parameter(Mandatory)][string]$File, [int]$LogicalProcessors = [Environment]::ProcessorCount)
$ErrorActionPreference = 'Stop'
$stem = [IO.Path]::GetFileNameWithoutExtension($File)
if ($stem -notmatch '^P7-(Aplus|C|D)-') { throw 'Unknown P7 run' }
$engine = $Matches[1]
$ticks = @(foreach ($line in Get-Content ([IO.Path]::ChangeExtension($File,'ticks'))) {
    if ($line -notmatch 'engine=(\w+) time=([0-9.]+).*paused=(\w+) width=(\d+) height=(\d+) view=(\w+)') { throw 'Invalid tick' }
    if ($Matches[1] -ne $engine -or $Matches[6] -ne 'watch') { throw 'Engine or view changed' }
    [pscustomobject]@{At=[datetime]::Parse($line.Substring(1,23)); Position=[double]$Matches[2]; Paused=$Matches[3]; Size="$($Matches[4])x$($Matches[5])"}
})
$rows = @(Import-Csv $File | Where-Object { [int]$_.Sample -ge 2 -and [int]$_.Sample -le 21 })
if (!$rows.Count -or !$ticks.Count) { throw 'No data' }
$start = $ticks[0].At.Date + [timespan]::Parse($rows[0].Time)
$end = $ticks[0].At.Date + [timespan]::Parse($rows[-1].Time)
$window = @($ticks | Where-Object { $_.At -ge $start.AddSeconds(-3) -and $_.At -le $end.AddSeconds(3) })
if ($window.Count -lt 6 -or ($window | Where-Object Paused -ne 'false') -or @($window.Size | Sort-Object -Unique).Count -ne 1) { throw 'Missing ticks, pause or resize' }
for ($i=1; $i -lt $window.Count; $i++) {
    $wall = ($window[$i].At - $window[$i-1].At).TotalSeconds
    $played = $window[$i].Position - $window[$i-1].Position
    if ([math]::Abs($wall-$played) -gt 0.75) { throw 'Playback clock discontinuity' }
}
$metrics = & "$PSScriptRoot/summarize-playzi.ps1" -File $File -First 2 -Count 20 -LogicalProcessors $LogicalProcessors
$desktop = @($rows | Where-Object Name -like 'playzi-desktop*' | ForEach-Object { [double]$_.WorkingSetPrivate/1MB } | Sort-Object)
[pscustomobject]@{
    Run=$stem
    Size=$window[0].Size
    From=$window[0].Position
    To=$window[-1].Position
    Resident=$metrics[0].P50
    P95=$metrics[0].P95
    Commit=$metrics[1].P50
    CpuMean=[math]::Round(($rows | Measure-Object PercentProcessorTime -Sum).Sum/20/$LogicalProcessors,3)
    CpuP95=$metrics[2].P95
    WebView=$metrics[3].P50
    Desktop=[math]::Round($desktop[9],2)
}
