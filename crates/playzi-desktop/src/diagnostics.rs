use serde_json::{Value, json};

use playzi_core::diagnostics::{
    EngineCapabilities, ResourceMetrics, sanitize_diagnostics_report,
};

use crate::libmpv_host::LibmpvHost;
use crate::runtime::AppRuntime;

pub fn build_diagnostics_snapshot(
    runtime: &AppRuntime,
    libmpv_host: Option<&LibmpvHost>,
    include_processes: bool,
) -> Value {
    let cfg = runtime.config.snapshot();
    let session_snap = runtime.session.snapshot();
    let ext_state = runtime.player.playback_state();
    let timings = runtime.player.last_playback_timings();
    let proxy = playzi_core::player::proxy_metrics_snapshot();

    let libmpv_status = libmpv_host.map(|h| h.status(&cfg.data_dir));
    let libmpv_state = libmpv_host.and_then(|h| h.current_state());

    let requested_engine = if libmpv_status.as_ref().is_some_and(|s| s.requested) {
        if libmpv_status.as_ref().is_some_and(|s| s.rust_audio) && session_snap.audio_only {
            "rust_audio"
        } else {
            "libmpv"
        }
    } else {
        "webview"
    };

    let effective_engine = if libmpv_status.as_ref().is_some_and(|s| s.active) {
        if libmpv_status
            .as_ref()
            .is_some_and(|s| s.rust_audio && s.audio_only)
        {
            "rust_audio"
        } else {
            "libmpv"
        }
    } else if ext_state.active {
        match ext_state.backend.as_str() {
            "vlc" => "external_vlc",
            _ => "external_mpv",
        }
    } else {
        "webview"
    };

    let fallback_reason = if libmpv_status
        .as_ref()
        .is_some_and(|s| s.requested && !s.available)
    {
        Some("libmpv_unavailable_fallback_webview".to_string())
    } else {
        timings.fallback_reason.clone()
    };

    let capabilities = libmpv_status.as_ref().filter(|s| s.active)
        .map(|s| s.engine_capabilities.clone())
        .unwrap_or_else(|| EngineCapabilities::for_session(effective_engine, session_snap.audio_only));
    let resources = if include_processes {
        sample_process_resources()
    } else {
        ResourceMetrics {
            sampled: false,
            sampled_at: None,
            groups: Vec::new(),
            total_private_working_set_bytes: None,
            total_working_set_bytes: None,
            total_private_bytes: None,
            note: Some("Muestreo desactivado (solo bajo demanda)".into()),
        }
    };

    let libmpv_status_public = libmpv_status.as_ref().map(|s| {
        json!({
            "rustAudio": s.rust_audio,
            "requested": s.requested,
            "available": s.available,
            "enabled": s.enabled,
            "active": s.active,
            "audioOnly": s.audio_only,
        })
    });

    json!({
        "appVersion": env!("CARGO_PKG_VERSION"),
        "platform": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
        "capturedAt": chrono::Utc::now().to_rfc3339(),
        "session": {
            "requestedEngine": requested_engine,
            "effectiveEngine": effective_engine,
            "capabilities": capabilities,
            "hardwareAcceleration": cfg.hardware_acceleration,
            "performanceProfile": cfg.performance_profile,
            "fallbackReason": fallback_reason,
            "queueLength": session_snap.queue.len(),
            "currentIndex": session_snap.index,
            "audioOnly": session_snap.audio_only,
            "hasCurrent": session_snap.current.is_some(),
            "libmpvStatus": libmpv_status_public,
            "libmpvState": libmpv_state,
        },
        "load": timings,
        "continuity": {
            "proxy": proxy,
            "libmpvDroppedFrames": libmpv_state.as_ref().map(|s| s.dropped_frames),
            "libmpvDemuxerCacheSecs": libmpv_state.as_ref().map(|s| s.demuxer_cache_duration),
            "libmpvBuffering": libmpv_state.as_ref().map(|s| s.buffering),
        },
        "resources": resources,
    })
}

pub fn export_sanitized_diagnostics(
    runtime: &AppRuntime,
    libmpv_host: Option<&LibmpvHost>,
    client_payload: Option<Value>,
) -> Value {
    let mut snapshot = build_diagnostics_snapshot(runtime, libmpv_host, true);
    if let Some(client) = client_payload
        && let Some(obj) = snapshot.as_object_mut()
    {
        obj.insert("client".into(), client);
    }
    sanitize_diagnostics_report(&snapshot)
}

#[cfg(windows)]
fn sample_process_resources() -> ResourceMetrics {
    use std::collections::HashMap;
    use std::ffi::c_void;
    use std::mem::{size_of, zeroed};
    use std::sync::{LazyLock, Mutex};
    use std::time::Instant;

    use playzi_core::diagnostics::ProcessGroupMetrics;

    const TH32CS_SNAPPROCESS: u32 = 0x0000_0002;
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const INVALID_HANDLE_VALUE: isize = -1;

    #[repr(C)]
    struct ProcessEntry32W {
        dw_size: u32,
        cnt_usage: u32,
        th32_process_id: u32,
        th32_default_heap_id: usize,
        th32_module_id: u32,
        cnt_threads: u32,
        th32_parent_process_id: u32,
        pc_pri_class_base: i32,
        dw_flags: u32,
        sz_exe_file: [u16; 260],
    }

    #[repr(C)]
    struct ProcessMemoryCountersEx {
        cb: u32,
        page_fault_count: u32,
        peak_working_set_size: usize,
        working_set_size: usize,
        quota_peak_paged_pool_usage: usize,
        quota_paged_pool_usage: usize,
        quota_peak_non_paged_pool_usage: usize,
        quota_non_paged_pool_usage: usize,
        pagefile_usage: usize,
        peak_pagefile_usage: usize,
        private_usage: usize,
        private_working_set_size: usize,
        shared_commit_usage: u64,
    }

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct FileTime {
        dw_low_date_time: u32,
        dw_high_date_time: u32,
    }

    unsafe extern "system" {
        fn CreateToolhelp32Snapshot(dw_flags: u32, th32_process_id: u32) -> isize;
        fn Process32FirstW(h_snapshot: isize, lppe: *mut ProcessEntry32W) -> i32;
        fn Process32NextW(h_snapshot: isize, lppe: *mut ProcessEntry32W) -> i32;
        fn OpenProcess(dw_desired_access: u32, b_inherit_handle: i32, dw_process_id: u32) -> isize;
        fn CloseHandle(h_object: isize) -> i32;
        fn K32GetProcessMemoryInfo(
            process: isize,
            ppsmem_counters: *mut c_void,
            cb: u32,
        ) -> i32;
        fn GetProcessTimes(
            h_process: isize,
            lp_creation_time: *mut FileTime,
            lp_exit_time: *mut FileTime,
            lp_kernel_time: *mut FileTime,
            lp_user_time: *mut FileTime,
        ) -> i32;
    }

    static PREV_CPU: LazyLock<Mutex<HashMap<u32, (u64, Instant)>>> =
        LazyLock::new(|| Mutex::new(HashMap::new()));

    let current_pid = std::process::id();
    let num_cpus = std::thread::available_parallelism()
        .map(|n| n.get() as f64)
        .unwrap_or(1.0);

    let snap = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
    if snap == INVALID_HANDLE_VALUE || snap == 0 {
        return ResourceMetrics {
            sampled: true,
            sampled_at: Some(chrono::Utc::now().timestamp()),
            groups: Vec::new(),
            total_private_working_set_bytes: None,
            total_working_set_bytes: None,
            total_private_bytes: None,
            note: Some("No se pudo enumerar procesos en este sistema".into()),
        };
    }

    let mut procs: Vec<(u32, u32, String)> = Vec::new();
    let mut ppid_map: HashMap<u32, u32> = HashMap::new();
    unsafe {
        let mut entry: ProcessEntry32W = zeroed();
        entry.dw_size = size_of::<ProcessEntry32W>() as u32;
        if Process32FirstW(snap, &mut entry) != 0 {
            loop {
                let len = entry
                    .sz_exe_file
                    .iter()
                    .position(|&c| c == 0)
                    .unwrap_or(entry.sz_exe_file.len());
                let name = String::from_utf16_lossy(&entry.sz_exe_file[..len])
                    .to_ascii_lowercase();
                ppid_map.insert(entry.th32_process_id, entry.th32_parent_process_id);
                procs.push((entry.th32_process_id, entry.th32_parent_process_id, name));
                if Process32NextW(snap, &mut entry) == 0 {
                    break;
                }
            }
        }
        CloseHandle(snap);
    }

    let is_in_tree = |pid: u32| -> bool {
        if pid == current_pid {
            return true;
        }
        let mut cur = pid;
        for _ in 0..16 {
            let Some(&parent) = ppid_map.get(&cur) else {
                return false;
            };
            if parent == current_pid {
                return true;
            }
            if parent == 0 || parent == cur {
                return false;
            }
            cur = parent;
        }
        false
    };

    #[derive(Default)]
    struct GroupAcc {
        count: usize,
        ws: u64,
        private_ws: u64,
        incomplete: bool,
        priv_bytes: u64,
        cpu_sum: f64,
        has_cpu: bool,
    }

    let mut groups: HashMap<&'static str, GroupAcc> = HashMap::new();
    let mut next_cpu_map: HashMap<u32, (u64, Instant)> = HashMap::new();
    let now = Instant::now();
    let prev_cpu = PREV_CPU.lock().map(|g| g.clone()).unwrap_or_default();

    for (pid, _ppid, name) in &procs {
        if !is_in_tree(*pid) {
            continue;
        }
        let group_key: &'static str = if *pid == current_pid || name.contains("playzi") {
            "Playzi (App)"
        } else if name.contains("msedgewebview2") || name.contains("webview") {
            "WebView2"
        } else if name == "node.exe" {
            "yt-worker (Node)"
        } else if name.contains("mpv") || name.contains("yt-dlp") || name.contains("ffmpeg") || name.contains("vlc") {
            "Auxiliares (mpv/yt-dlp/ffmpeg)"
        } else {
            "Otros procesos hijos"
        };

        let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, *pid) };
        if handle == 0 {
            continue;
        }

        let mut pmc: ProcessMemoryCountersEx = unsafe { zeroed() };
        pmc.cb = size_of::<ProcessMemoryCountersEx>() as u32;
        // EX2 may be unavailable on older Windows builds. Keep EX metrics there.
        pmc.private_working_set_size = usize::MAX;
        let mut mem_ok = unsafe {
            K32GetProcessMemoryInfo(handle, &mut pmc as *mut _ as *mut c_void, pmc.cb) != 0
        };

        let has_private_ws = mem_ok && pmc.private_working_set_size != usize::MAX;
        if !mem_ok {
            pmc.cb = std::mem::offset_of!(ProcessMemoryCountersEx, private_working_set_size) as u32;
            mem_ok = unsafe {
                K32GetProcessMemoryInfo(handle, &mut pmc as *mut _ as *mut c_void, pmc.cb) != 0
            };
        }

        let mut ft_create = FileTime::default();
        let mut ft_exit = FileTime::default();
        let mut ft_kernel = FileTime::default();
        let mut ft_user = FileTime::default();
        let cpu_ok = unsafe {
            GetProcessTimes(
                handle,
                &mut ft_create,
                &mut ft_exit,
                &mut ft_kernel,
                &mut ft_user,
            ) != 0
        };
        unsafe {
            CloseHandle(handle);
        }

        let acc = groups.entry(group_key).or_default();
        acc.count += 1;
        if has_private_ws {
            acc.private_ws += pmc.private_working_set_size as u64;
        } else {
            acc.incomplete = true;
        }
        if mem_ok {
            acc.ws = acc.ws.saturating_add(pmc.working_set_size as u64);
            acc.priv_bytes = acc.priv_bytes.saturating_add(pmc.private_usage as u64);
        }
        if cpu_ok {
            let k = ((ft_kernel.dw_high_date_time as u64) << 32) | (ft_kernel.dw_low_date_time as u64);
            let u = ((ft_user.dw_high_date_time as u64) << 32) | (ft_user.dw_low_date_time as u64);
            let total_100ns = k.saturating_add(u);
            next_cpu_map.insert(*pid, (total_100ns, now));
            if let Some(&(prev_100ns, prev_t)) = prev_cpu.get(pid) {
                let dt_secs = now.saturating_duration_since(prev_t).as_secs_f64();
                if dt_secs > 0.05 && total_100ns >= prev_100ns {
                    let proc_secs = (total_100ns - prev_100ns) as f64 / 10_000_000.0;
                    let pct = ((proc_secs / dt_secs) / num_cpus * 100.0).clamp(0.0, 100.0);
                    acc.cpu_sum += pct;
                    acc.has_cpu = true;
                }
            }
        }
    }

    if let Ok(mut guard) = PREV_CPU.lock() {
        *guard = next_cpu_map;
    }

    let order = [
        "Playzi (App)",
        "WebView2",
        "yt-worker (Node)",
        "Auxiliares (mpv/yt-dlp/ffmpeg)",
        "Otros procesos hijos",
    ];
    let mut out_groups = Vec::new();
    let total_private_ws = groups.values().try_fold(0u64, |sum, group| {
        (!group.incomplete).then_some(sum + group.private_ws)
    });
    let mut total_ws = 0u64;
    let mut total_priv = 0u64;
    for key in order {
        if let Some(acc) = groups.remove(key) {
            total_ws = total_ws.saturating_add(acc.ws);
            total_priv = total_priv.saturating_add(acc.priv_bytes);
            out_groups.push(ProcessGroupMetrics {
                name: key.to_string(),
                process_count: acc.count,
                private_working_set_bytes: (!acc.incomplete).then_some(acc.private_ws),
                working_set_bytes: Some(acc.ws),
                private_bytes: Some(acc.priv_bytes),
                cpu_percent: if acc.has_cpu {
                    Some((acc.cpu_sum * 10.0).round() / 10.0)
                } else {
                    None
                },
                gpu_percent: None,
            });
        }
    }

    ResourceMetrics {
        sampled: true,
        sampled_at: Some(chrono::Utc::now().timestamp()),
        groups: out_groups,
        total_private_working_set_bytes: total_private_ws,
        total_working_set_bytes: Some(total_ws),
        total_private_bytes: Some(total_priv),
        note: None,
    }
}

#[cfg(not(windows))]
fn sample_process_resources() -> ResourceMetrics {
    ResourceMetrics {
        sampled: true,
        sampled_at: Some(chrono::Utc::now().timestamp()),
        groups: Vec::new(),
        total_private_working_set_bytes: None,
        total_working_set_bytes: None,
        total_private_bytes: None,
        note: Some("Muestreo por proceso no disponible en esta plataforma".into()),
    }
}
