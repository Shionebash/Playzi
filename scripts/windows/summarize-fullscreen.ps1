param(
    [Parameter(Mandatory)][ValidatePattern('^[a-zA-Z0-9_-]+$')][string]$Run
)
$ErrorActionPreference = 'Stop'
$base = "$PSScriptRoot/../../target/benchmarks/$Run"
$rows = @(Import-Csv "$base.csv")
$seconds = [double]$rows[-1].Seconds
$size = $rows[0].Output
if (!$size -or $rows.Count -lt 120) { throw 'Need at least 120 fullscreen samples' }
for ($i=0; $i -lt $rows.Count; $i++) {
    $r = $rows[$i]
    if ([int]$r.Sample -ne $i+1 -or $r.Output -ne $size -or $r.Media -ne '2160' -or
        $r.Phase -ne 'floating' -or [double]$r.VramMiB -le 0 -or [double]$r.DecodePct -le 0) {
        throw "Invalid sample $i"
    }
}
$log = @(Get-Content "$base.combined.log" | Where-Object { $_ -match '^floating ' })
$media = @($log -match 'combined_media .*paused=false w=3840 h=2160 hw=d3d11va floating=true')
$frames = @($log | ForEach-Object {
    if ($_ -match 'floating_sample frames=(\d+) playing=true hidden=false') { [int]$Matches[1] }
})
if ($media.Count -lt $seconds*0.9 -or $frames.Count -lt $seconds*0.45 -or
    ($frames -contains 0) -or !($log -match 'ui_sample .*frames=0 ticks=0')) {
    throw 'Insufficient evidence for playback and active floating model'
}
$mpv = Get-Content "$base.mpv.log"
if (!($mpv -match "Video display: .*3840x2160 -> .* $size")) { throw 'Missing fullscreen mpv output' }
$mpv | Select-String 'Allocated a fixed pool' | Select-Object -First 1 | ForEach-Object Line
$quality = @(Get-Content "$base.stderr" | Select-String 'video-quality')
"$Run $size elapsed=$seconds samples=$($rows.Count) media=$($media.Count) frames=$($frames.Count) fps=$(($frames | Measure-Object -Average).Average/2)"
$quality | Group-Object Line | Select-Object Count,Name | Format-Table
$summary = foreach ($metric in 'CpuPct','PrivateMiB','GpuPct','VramMiB','SharedMiB','CommitMiB','Handles','Processes','DecodePct','RenderPct','WebPrivateMiB') {
    $values = @($rows | ForEach-Object { [double]$_.$metric })
    $sorted = @($values | Sort-Object)
    [pscustomobject]@{
        Metric=$metric
        Mean=[math]::Round(($values | Measure-Object -Average).Average,3)
        P95=[math]::Round($sorted[[math]::Ceiling(0.95*$values.Count)-1],3)
        Peak=[math]::Round($sorted[-1],3)
        First60=[math]::Round(($values[0..59] | Measure-Object -Average).Average,3)
        Last60=[math]::Round(($values[-60..-1] | Measure-Object -Average).Average,3)
    }
}
$summary | Export-Csv "$base.summary.csv" -NoTypeInformation
$summary | Format-Table
