# Run in a dedicated pwsh process. Only the instance launched here is stopped.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^[a-zA-Z0-9_-]+$')][string]$Run,
    [ValidateSet('video','audio','idle','home','live2d','combined')][string]$Mode = 'video',
    [ValidateSet('music','1080','2160')][string]$Media = 'music',
    [ValidateRange(0,50)][int]$Cycles = 0,
    [ValidateRange(5,1800)][int]$Samples = 30,
    [ValidateSet('gpu-next','gpu')][string]$Vo = 'gpu-next',
    [switch]$Baseline,
    [switch]$Fullscreen,
    [switch]$CheckRecovery,
    [switch]$ArchivedCombined
)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path "$PSScriptRoot/../..").Path
$dir = "$root/target/benchmarks"
$combined = $Mode -eq 'combined'
if ($CheckRecovery -and !$Fullscreen) { throw 'Recovery requires fullscreen' }
if ($Fullscreen -and (!$combined -or $Media -ne '2160' -or $Cycles)) { throw 'Fullscreen requires combined 2160 without cycles' }
if ($ArchivedCombined -and (!$combined -or $Baseline)) { throw 'Select a single combined build' }
$ui = $Mode -in 'home','live2d','combined'
$exe = if ($Baseline) { "$dir/phase2-base/playzi-desktop.exe" } else { "$root/target/release/playzi-desktop.exe" }
if ($ui -and $Baseline) { $exe = "$dir/ui-base/playzi-desktop.exe" }
if ($combined -and $Baseline) { $exe = "$dir/combined-base/playzi-desktop.exe" }
$out = "$dir/$Run.csv"
if ($ArchivedCombined) { $exe = "$dir/combined-optimized/playzi-desktop.exe" }
if ((Test-Path $out) -or (Test-Path "$dir/$Run.stderr") -or (Test-Path "$dir/$Run.mpv.log")) {
    throw 'Choose a new run ID'
}
$env:PLAYZI_DEV = '1'
$env:PLAYZI_DISABLE_AUTO_UPDATE = '1'
if ($ui) {
    $env:PLAYZI_ROOT = (New-Item -ItemType Directory -Force "$dir/ui-profile").FullName
    $env:PLAYZI_UI_BENCH = $Mode
    $env:PLAYZI_EXPERIMENTAL_LIBMPV_BENCH = $null
    if ($combined) {
        $flag = "$env:PLAYZI_ROOT/floating.flag"
        if (Test-Path $flag) { throw 'Another combined run may be active' }
        $fixture = @{music='combined-music.m4a'; '1080'='stage1-1080p.mp4'; '2160'='combined-2160.mp4'}[$Media]
        $env:PLAYZI_LIBMPV_PATH = (Resolve-Path "$root/target/libmpv/libmpv-2.dll").Path
        $env:PLAYZI_EXPERIMENTAL_LIBMPV_BENCH = if ($Media -eq 'music') {'audio'} else {'video'}
        $env:PLAYZI_EXPERIMENTAL_LIBMPV_TARGET = (Resolve-Path "$dir/$fixture").Path
        $env:PLAYZI_EXPERIMENTAL_LIBMPV_VO = $Vo
        $env:PLAYZI_EXPERIMENTAL_LIBMPV_LOG = "$dir/$Run.mpv.log"
    }
    $log = "$env:PLAYZI_ROOT/data/web-player.log"
    $firstLine = if (Test-Path $log) { @(Get-Content $log).Count } else { 0 }
    Add-Type -Name BenchWindow -Namespace Playzi -MemberDefinition @'
        [System.Runtime.InteropServices.DllImport("user32.dll")]
        public static extern bool ShowWindowAsync(System.IntPtr hwnd, int command);
        [System.Runtime.InteropServices.DllImport("user32.dll")]
        public static extern bool IsIconic(System.IntPtr hwnd);
        [System.Runtime.InteropServices.DllImport("user32.dll")]
        public static extern bool IsWindowVisible(System.IntPtr hwnd);
        [System.Runtime.InteropServices.DllImport("user32.dll", CharSet=System.Runtime.InteropServices.CharSet.Unicode)]
        public static extern System.IntPtr FindWindowEx(System.IntPtr parent, System.IntPtr after, string cls, string title);
        [System.Runtime.InteropServices.DllImport("user32.dll")]
        public static extern int GetSystemMetrics(int index);
        [System.Runtime.InteropServices.DllImport("user32.dll")]
        public static extern int GetWindowLongW(System.IntPtr h, int index);
        [System.Runtime.InteropServices.DllImport("user32.dll")]
        public static extern int SetWindowLongW(System.IntPtr h, int index, int value);
        [System.Runtime.InteropServices.DllImport("user32.dll")]
        public static extern bool SetWindowPos(System.IntPtr h, System.IntPtr z, int x, int y, int w, int height, uint flags);
        [System.Runtime.InteropServices.DllImport("user32.dll")]
        public static extern bool GetWindowRect(System.IntPtr h, out RECT r);
        public struct RECT { public int left,top,right,bottom; }
        public static bool CoversScreen(System.IntPtr h,int w,int height) {
            RECT r;
            if (!IsWindowVisible(h) || !GetWindowRect(h,out r)) return false;
            if (r.left==0 && r.top==0 && r.right==w && r.bottom==height) return true;
            throw new Exception(String.Format("Video bounds {0},{1},{2},{3}",r.left,r.top,r.right,r.bottom));
        }
'@
} else {
    $env:PLAYZI_ROOT = (New-Item -ItemType Directory -Force "$dir/phase2-profile").FullName
    $env:PLAYZI_LIBMPV_PATH = (Resolve-Path "$root/target/libmpv/libmpv-2.dll").Path
    $env:PLAYZI_EXPERIMENTAL_LIBMPV_BENCH = $Mode
    $env:PLAYZI_EXPERIMENTAL_LIBMPV_TARGET = (Resolve-Path "$dir/stage1-1080p.mp4").Path
    $env:PLAYZI_EXPERIMENTAL_LIBMPV_VO = $Vo
    $env:PLAYZI_EXPERIMENTAL_LIBMPV_LOG = "$dir/$Run.mpv.log"
}
$cpuCount = [Environment]::ProcessorCount
$app = Start-Process -FilePath $exe -WindowStyle Hidden -PassThru -RedirectStandardError "$dir/$Run.stderr"
try {
    $phases = if ($ui) { 'visible','minimized','restored' } else { 'playback' }
    if ($combined) {
        $phases = @('embedded','floating','minimized','restored')
        if ($Fullscreen) { $phases = @('floating') }
        if ($CheckRecovery) { $phases += 'recovery' }
        if ($Cycles) {
            $phases = foreach ($n in 1..$Cycles) { "open$n"; "closed$n" }
        }
    }
    if ($ui) {
        Start-Sleep -Seconds 16
        $app.Refresh()
        $hwnd = $app.MainWindowHandle
        if (!$hwnd) { throw 'No UI benchmark window' }
        if ($Fullscreen) {
            $hostWindow = [Playzi.BenchWindow]::FindWindowEx($hwnd,0,'STATIC','PlayziLibmpvHost')
            $width = [Playzi.BenchWindow]::GetSystemMetrics(0)
            $height = [Playzi.BenchWindow]::GetSystemMetrics(1)
            $style = [Playzi.BenchWindow]::GetWindowLongW($hwnd,-16)
            [Playzi.BenchWindow]::SetWindowLongW($hwnd,-16,($style -band (-bnot 0xCF0000))) | Out-Null
            if (!$hostWindow -or ![Playzi.BenchWindow]::SetWindowPos($hwnd,0,0,0,$width,$height,96)) { throw 'Missing video host or resize failed' }
            Start-Sleep -Milliseconds 800
            if (![Playzi.BenchWindow]::SetWindowPos($hostWindow,0,0,0,$width,$height,80)) { throw 'Video resize failed' }
        }
    } else { Start-Sleep -Seconds 12 }
    foreach ($phase in $phases) {
        if ($ui) {
            if ($combined) {
                $floating = $phase -match '^(floating|minimized|open)'
                if ($floating -and !(Test-Path $flag)) {
                    New-Item -ItemType File -Path $flag | Out-Null
                    $ownsFlag = $true
                } elseif (!$floating -and $ownsFlag) {
                    Remove-Item -LiteralPath $flag
                    $ownsFlag = $false
                }
            }
            if ($phase -eq 'minimized') { [Playzi.BenchWindow]::ShowWindowAsync($hwnd,6) | Out-Null }
            if ($phase -eq 'restored') { [Playzi.BenchWindow]::ShowWindowAsync($hwnd,9) | Out-Null }
            Start-Sleep -Seconds 5
            if ($app.HasExited -or !(Test-Path $log)) { throw 'Missing UI diagnostics' }
            $events = @(Get-Content $log | Select-Object -Skip $firstLine | Select-String 'ui_sample|ui_bench_failed')
            if (!$events.Count -or $events[-1] -notmatch "mode=$Mode ") { throw "UI did not initialize: $($events[-1])" }
            if ($combined) { $phaseStart = @(Get-Content $log).Count }
        }
        $previous = @{}
        $timer = [Diagnostics.Stopwatch]::StartNew()
        $phaseSamples = if ($phase -eq 'recovery') { 60 } else { $Samples }
        for ($i=0; $i -le $phaseSamples; $i++) {
            $clock = [Diagnostics.Stopwatch]::StartNew()
            if ($ui -and (![Playzi.BenchWindow]::IsWindowVisible($hwnd) -or
                [Playzi.BenchWindow]::IsIconic($hwnd) -ne ($phase -eq 'minimized'))) {
                throw "Unexpected window state during $phase"
            }
            $all = Get-CimInstance Win32_PerfRawData_PerfProc_Process
            if ($app.HasExited -or $app.Id -notin $all.IDProcess) { throw 'Test instance unavailable' }
            $ids = @($app.Id)
            do {
                $more = @($all | Where-Object { $_.IDProcess -gt 0 -and $_.CreatingProcessID -in $ids -and $_.IDProcess -notin $ids } | Select-Object -ExpandProperty IDProcess)
                $ids += $more
            } while ($more.Count)
            $tree = @($all | Where-Object IDProcess -In $ids)
            if ($Fullscreen) {
                if (![Playzi.BenchWindow]::CoversScreen($hostWindow,$width,$height)) { throw 'Video is not fullscreen' }
                $memory = @(Get-CimInstance Win32_PerfRawData_GPUPerformanceCounters_GPUProcessMemory |
                    Where-Object { $_.Name -match '^pid_(\d+)_' -and [int]$Matches[1] -in $ids })
                if (!$memory.Count) { throw 'No GPU memory counters' }
            }
            $current = @{}
            $cpu = 0.0
            $webCpu = 0.0
            $webRam = 0.0
            $ram = 0.0
            $committed = 0.0
            $handles = 0
            foreach ($proc in $tree) {
                $k = "cpu$($proc.IDProcess)"
                $ram += $proc.WorkingSetPrivate
                $committed += $proc.PrivateBytes
                $handles += $proc.HandleCount
                $web = $proc.Name -like 'msedgewebview2*'
                if ($web) { $webRam += $proc.WorkingSetPrivate }
                $current[$k] = $proc
                if ($previous[$k]) {
                    $elapsed = [long]$proc.Timestamp_Sys100NS - $previous[$k].Timestamp_Sys100NS
                    if ($elapsed -le 0) { throw 'Invalid CPU interval' }
                    $usage = 100.0 * ([long]$proc.PercentProcessorTime - $previous[$k].PercentProcessorTime) / $elapsed / $cpuCount
                    $cpu += $usage
                    if ($web) { $webCpu += $usage }
                }
            }
            $engines = @{}
            foreach ($g in Get-CimInstance Win32_PerfRawData_GPUPerformanceCounters_GPUEngine) {
                if ($g.Name -notmatch '^pid_(\d+)_(.+)$' -or [int]$Matches[1] -notin $ids) { continue }
                $engine = $Matches[2]
                $current[$g.Name] = $g
                $old = $previous[$g.Name]
                if ($old -and $g.Timestamp_Sys100NS -gt $old.Timestamp_Sys100NS) {
                    $engines[$engine] += 100.0 * ([long]$g.RunningTime - $old.RunningTime) / ([long]$g.Timestamp_Sys100NS - $old.Timestamp_Sys100NS)
                }
            }
            $previous = $current
            if ($i) {
                if (!$engines.Count) { throw 'No GPU counters for this process tree' }
                $decode = $engines.GetEnumerator() | Where-Object Key -Match 'VideoDecode' | Measure-Object Value -Maximum
                $render = $engines.GetEnumerator() | Where-Object Key -Match 'engtype_3D' | Measure-Object Value -Maximum
                [pscustomobject]@{
                    Sample=$i; Mode=$Mode; Vo=$(if (!$ui -or $combined) { $Vo }); Processes=$tree.Count
                    Seconds=$(if ($Fullscreen) { [math]::Round($timer.Elapsed.TotalSeconds,3) })
                    Output=$(if ($Fullscreen) { "${width}x$height" })
                    VramMiB=$(if ($Fullscreen) { ($memory | Measure-Object DedicatedUsage -Sum).Sum/1MB })
                    SharedMiB=$(if ($Fullscreen) { ($memory | Measure-Object SharedUsage -Sum).Sum/1MB })
                    Phase=$phase; WebCpuPct=$webCpu; WebPrivateMiB=$webRam/1MB
                    Media=$(if ($combined) { $Media }); CommitMiB=$committed/1MB; Handles=$handles
                    CpuPct=$cpu; PrivateMiB=$ram/1MB
                    GpuPct=($engines.Values | Measure-Object -Maximum).Maximum
                    DecodePct=$decode.Maximum; RenderPct=$render.Maximum
                } | Export-Csv -Path $(if ($phase -eq 'recovery') { "$dir/$Run.recovery.csv" } else { $out }) -Append -NoTypeInformation
            }
            $delay = 1000 - $clock.ElapsedMilliseconds
            if ($delay -gt 0) { Start-Sleep -Milliseconds $delay }
        }
        if ($ui) {
            if ($combined) {
                $lines = @(Get-Content $log | Select-Object -Skip $phaseStart | Select-String 'ui_sample|combined_media|floating_sample' | ForEach-Object Line)
                $lines | ForEach-Object { "$phase $_" } | Add-Content "$dir/$Run.combined.log"
                $res = @{music='w=0 h=0';'1080'='w=1920 h=1080';'2160'='w=3840 h=2160'}[$Media]
                $mediaTicks = @($lines -match "combined_media .*paused=false $res .*floating=$floating")
                $positions = @($mediaTicks | ForEach-Object { if ($_ -match 'pos=([0-9.]+) ') { $Matches[1] } } | Sort-Object -Unique)
                $draws = if ($floating) { 'floating_sample frames=[1-9]\d* playing=true' } else { 'ui_sample mode=combined view=companion hidden=false frames=[1-9]' }
                if ($positions.Count -lt 2 -or !($lines -match $draws)) { throw "Playback or Live2D missing in $phase" }
                if ($phase -eq 'minimized' -and !($lines -match 'hidden=true frames=0 ticks=0')) { throw 'Main UI still rendering' }
                Write-Output "Confirmed $Media $phase"
                continue
            }
            $events = @(Get-Content $log | Select-Object -Skip $firstLine | Select-String 'ui_sample|ui_bench_failed')
            $events.Line | Set-Content "$dir/$Run.ui.log"
            $last = $events[-1].Line
            Write-Output "$phase $last"
            $hidden = if ($phase -eq 'minimized') { 'true' } else { 'false' }
            # The original build can keep rendering even though IsIconic is true.
            $originalMinimized = $Baseline -and $phase -eq 'minimized'
            if ((!$originalMinimized -and $last -notmatch "hidden=$hidden ") -or
                (!$originalMinimized -and $phase -eq 'minimized' -and $last -notmatch 'frames=0 ticks=0 ') -or
                ($Mode -eq 'home' -and $last -notmatch 'view=home ') -or ($Mode -eq 'live2d' -and
                ($last -notmatch 'view=companion ' -or ($hidden -eq 'false' -and $last -notmatch 'frames=[1-9]')))) {
                throw "Unverified UI state: $last"
            }
        }
    }
    if (!$ui -and $Mode -ne 'idle') {
        $ticks = Get-Content "$dir/$Run.stderr" | Where-Object { $_ -match 'libmpv-bench.*t=[1-9][0-9]*\.\d+/' }
        if (!$ticks) { throw 'Playback not confirmed. Discard this CSV.' }
        if ($Mode -eq 'video' -and !($ticks -match 'vo=true.*res=1920x1080')) {
            throw 'No 1080p video output confirmed. Discard this CSV.'
        }
    }
    $rows = Import-Csv $out
    foreach ($group in ($rows | Group-Object Phase)) {
        Write-Output $group.Name
        $metrics = @('CpuPct','PrivateMiB','GpuPct','DecodePct','RenderPct')
        if ($Fullscreen) { $metrics += 'VramMiB','SharedMiB' }
        foreach ($metric in $metrics) {
            $stats = $group.Group | Measure-Object $metric -Average -Maximum
            if ($stats.Count) { '{0} mean={1:F3} peak={2:F3}' -f $metric,$stats.Average,$stats.Maximum }
        }
    }
} finally {
    if (!$app.HasExited) { $app.Kill(); $app.WaitForExit(5000) | Out-Null }
    if ($combined -and $ownsFlag) { Remove-Item -LiteralPath $flag }
}
