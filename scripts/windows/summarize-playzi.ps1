# Select a contiguous sample range. Use the logical CPU count of the recording machine.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$File,
    [ValidateRange(0,2147483647)][int]$First = 0,
    [ValidateRange(1,2147483647)][int]$Count = 180,
    [ValidateRange(1,4096)][int]$LogicalProcessors = [Environment]::ProcessorCount
)
$ErrorActionPreference = 'Stop'
$last = $First + $Count - 1
$rows = @(Import-Csv -LiteralPath $File | Where-Object {
    [int]$_.Sample -ge $First -and [int]$_.Sample -le $last
})
$groups = @($rows | Group-Object Sample | Sort-Object { [int]$_.Name })
if ($groups.Count -ne $Count) { throw "Expected $Count samples, found $($groups.Count)" }
$totals = foreach ($group in $groups) {
    $items = $group.Group
    if (@($items | Where-Object Name -like 'playzi-desktop*').Count -ne 1) {
        throw "Missing or ambiguous root at sample $($group.Name)"
    }
    [pscustomobject]@{
        Sample = $group.Name
        Time = $items[0].Time
        ResidentMiB = ($items | Measure-Object WorkingSetPrivate -Sum).Sum / 1MB
        CommitMiB = ($items | Measure-Object PrivateBytes -Sum).Sum / 1MB
        CpuPct = ($items | Measure-Object PercentProcessorTime -Sum).Sum / $LogicalProcessors
        WebViewMiB = ($items | Where-Object Name -like 'msedgewebview2*' | Measure-Object WorkingSetPrivate -Sum).Sum / 1MB
    }
}
function Get-PlayziMetricSummary($Data, $Metric) {
    $sorted = @($Data | Sort-Object $Metric)
    $n = $sorted.Count
    if ($n -eq 0) { return }
    [pscustomobject]@{
        Metric = $Metric
        N = $n
        P50 = [math]::Round($sorted[[math]::Ceiling($n * 0.50) - 1].$Metric, 2)
        P95 = [math]::Round($sorted[[math]::Ceiling($n * 0.95) - 1].$Metric, 2)
        Peak = [math]::Round($sorted[-1].$Metric, 2)
        PeakSample = $sorted[-1].Sample
    }
}
foreach ($metric in 'ResidentMiB','CommitMiB','CpuPct','WebViewMiB') {
    Get-PlayziMetricSummary $totals $metric
}
$gpuFile = [IO.Path]::Combine([IO.Path]::GetDirectoryName($File), [IO.Path]::GetFileNameWithoutExtension($File) + '-gpu.csv')
if (Test-Path -LiteralPath $gpuFile) {
    $gpu = Import-Csv -LiteralPath $gpuFile | Where-Object {
        [int]$_.Sample -ge $First -and [int]$_.Sample -le $last
    } | Group-Object Sample | ForEach-Object {
        [pscustomobject]@{
            Sample = $_.Name
            DedicatedMiB = ($_.Group | Measure-Object DedicatedUsage -Sum).Sum / 1MB
            SharedMiB = ($_.Group | Measure-Object SharedUsage -Sum).Sum / 1MB
        }
    }
    foreach ($metric in 'DedicatedMiB','SharedMiB') {
        Get-PlayziMetricSummary $gpu $metric
    }
}
