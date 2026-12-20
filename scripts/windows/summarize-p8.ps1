# Summarize a short P8 run with the matching .ticks log.
[CmdletBinding()]
param([Parameter(Mandatory)][string]$File, [int]$LogicalProcessors = [Environment]::ProcessorCount)
$ErrorActionPreference = 'Stop'
$stem = [IO.Path]::GetFileNameWithoutExtension($File)
$engine = if ($stem -like 'P8-Aplus-*') { 'Aplus' } else { 'C' }
$events = @(Get-Content ([IO.Path]::ChangeExtension($File,'ticks')))
$clock = $events | Where-Object { $_ -match 'p8_clock' } | Select-Object -First 1
if (!$clock -or $clock -notmatch ' ms=(\d+)') { throw 'No clock measurement' }
$ms = [int]$Matches[1]
$ticks = @(foreach ($line in $events) {
    if ($line -notmatch 'p8_tick') { continue }
    $fields = @{}
    foreach ($part in [regex]::Matches($line,'(\w+)=([^ ]+)')) { $fields[$part.Groups[1].Value] = $part.Groups[2].Value }
    if ($fields.engine -ne $engine -or $fields.view -ne 'watch') { throw "Unexpected engine/view in $stem" }
    [pscustomobject]@{
        At=[datetime]::Parse($line.Substring(1,23))
        Position=[double]$fields.time
        Size="$($fields.width)x$($fields.height)"
        Height=$fields.videoHeight
        Paused=$fields.paused
        Buffering=$fields.buffering
        Dropped=$fields.dropped
        Cache=$fields.cache
        Hw=$fields.hw
    }
})
if (!$ticks.Count) { throw 'Missing ticks' }
# Exclude counter initialization and the programmed seek, even after a slow CIM call.
$origin = [datetime]::Parse($clock.Substring(1,23))
$rows = @(Import-Csv $File | Where-Object {
    $t = ($origin.Date + [timespan]::Parse($_.Time) - $origin).TotalSeconds
    $t -ge 20 -and $t -lt 34
})
$count = @($rows.Sample | Sort-Object -Unique).Count
if ($count -lt 11) {throw "Too few stable samples in $stem"}
if (!$rows.Count) { throw 'Missing samples' }
$start = $ticks[0].At.Date + [timespan]::Parse($rows[0].Time)
$end = $ticks[0].At.Date + [timespan]::Parse($rows[-1].Time)
$window = @($ticks | Where-Object { $_.At -ge $start.AddSeconds(-2) -and $_.At -le $end.AddSeconds(2) -and $_.At -lt $origin.AddSeconds(35) })
if ($window.Count -lt 6 -or ($window | Where-Object { $_.Paused -ne 'false' -or $_.Height -ne '1080' }) -or @($window.Size | Sort-Object -Unique).Count -ne 1) { throw 'Invalid playback window' }
$gaps = 0
for ($i=1; $i -lt $window.Count; $i++) {
    $wall = ($window[$i].At - $window[$i-1].At).TotalSeconds
    $played = $window[$i].Position - $window[$i-1].Position
    if ([math]::Abs($wall-$played) -gt 0.75) { $gaps++ }
}
$metrics = & "$PSScriptRoot/summarize-playzi.ps1" -File $File -First ([int]$rows[0].Sample) -Count $count -LogicalProcessors $LogicalProcessors
$desktop = @($rows | Where-Object Name -like 'playzi-desktop*' | ForEach-Object { [double]$_.WorkingSetPrivate/1MB } | Sort-Object)
$cache = @($window | Where-Object Cache | ForEach-Object { [double]$_.Cache } | Sort-Object)
[pscustomobject]@{
    Run=$stem
    N=$count
    Size=$window[0].Size
    Hw=$window[0].Hw
    StartMs=$ms
    Resident=$metrics[0].P50
    P95=$metrics[0].P95
    Commit=$metrics[1].P50
    CpuMean=[math]::Round(($rows | Measure-Object PercentProcessorTime -Sum).Sum/$count/$LogicalProcessors,3)
    WebView=$metrics[3].P50
    Desktop=[math]::Round($desktop[[math]::Ceiling($count/2)-1],2)
    CacheMedian=if($cache.Count){$cache[[math]::Floor(($cache.Count-1)/2)]}
    LastDrops=$window[-1].Dropped
    Gaps=$gaps
    BufferTicks=@($window | Where-Object Buffering -eq 'true').Count
    SeekAdvanced=($ticks[-1].Position -gt 101)
    AuxSamples=@($rows | Where-Object Name -NotMatch '^(msedgewebview2|playzi-desktop)' | Group-Object Sample).Count
}
