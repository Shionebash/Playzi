# Aggregate only numeric counters and phase names. Raw mpv logs stay local.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^[a-zA-Z0-9_-]+$')][string]$Prefix
)
$ErrorActionPreference = 'Stop'
$dir = (Resolve-Path "$PSScriptRoot/../../target/benchmarks").Path
$raw = [Collections.Generic.List[object]]::new()
$summary = foreach ($version in 'A','B') {
    foreach ($case in 'Music','Hd','Uhd','Cycles') {
        $run = "$Prefix$case$version"
        $rows = Import-Csv "$dir/$run.csv"
        $events = Get-Content "$dir/$run.combined.log"
        if ($rows.Mode -ne 'combined') { throw "Unexpected mode in $run" }
        foreach ($row in $rows) {
            $raw.Add(($row | Select-Object @{n='Run';e={$run}},Sample,Media,Phase,Processes,Handles,PrivateMiB,CommitMiB,CpuPct,GpuPct,DecodePct,RenderPct,WebCpuPct,WebPrivateMiB))
        }
        $phases = $rows | Group-Object Phase -NoElement
        if ($case -eq 'Cycles') {
            if ($phases.Count % 2 -ne 0) { throw "Incomplete cycles in $run" }
            $expected = foreach ($n in 1..($phases.Count / 2)) { "open$n"; "closed$n" }
        } else { $expected = 'embedded','floating','minimized','restored' }
        foreach ($phase in $expected) {
            $items = @($rows | Where-Object Phase -EQ $phase)
            if (!$items.Count -or $items.Count -ne $phases[0].Count) { throw "Incomplete $run $phase" }
            if ($case -eq 'Cycles') { $items = @($items | Select-Object -Last 3) }
            $line = [ordered]@{ Run=$run; Phase=$phase; Samples=$items.Count }
            foreach ($metric in 'CpuPct','PrivateMiB','GpuPct','RenderPct','DecodePct','CommitMiB','Handles','Processes','WebPrivateMiB','WebCpuPct') {
                $line[$metric] = [Math]::Round(($items | Measure-Object $metric -Average).Average,3)
            }
            $part = @($events -match "^$phase ")
            $floating = $phase -match '^(floating|minimized|open)'
            $kind = if ($floating) { 'floating_sample' } else { 'ui_sample' }
            $draws = 0
            $ms = 0
            foreach ($event in $part) {
                if ($event -match "$kind .*?frames=(\d+)") {
                    $draws += [int]$Matches[1]
                    if ($floating) { $ms += 2000 }
                    elseif ($event -match ' ms=(\d+)') { $ms += [int]$Matches[1] }
                }
            }
            if (!$ms -or !$draws -or !($part -match "combined_media .*paused=false .*floating=$floating")) {
                throw "Missing playback or render evidence in $run $phase"
            }
            $line['ApproxFps'] = [math]::Round(1000*$draws/$ms,2)
            [pscustomobject]$line
        }
    }
}
$raw | Export-Csv "$dir/$Prefix-samples.csv" -NoTypeInformation
$summary | Export-Csv "$dir/$Prefix-summary.csv" -NoTypeInformation
$summary | Format-Table Run,Phase,CpuPct,PrivateMiB,GpuPct,CommitMiB,Handles,Processes,ApproxFps
