use super::*;

/// Validates a playback target: HTTP(S) URLs pass through; local files must exist
/// and reside inside `media_root` (preventing path traversal).
pub fn validate_play_target(target: &str, media_root: &Path) -> Result<String> {
    validate_play_target_in_roots(target, &[media_root.to_path_buf()])
}

/// Validates a playback target against one or more allowed media root directories.
pub fn validate_play_target_in_roots(target: &str, allowed_roots: &[PathBuf]) -> Result<String> {
    let trimmed = target.trim();
    if trimmed.is_empty() {
        return Err(CoreError::Validation("Playback target is empty".into()));
    }
    if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        Url::parse(trimmed)?;
        return Ok(trimmed.to_string());
    }

    let candidate = PathBuf::from(trimmed);
    if !candidate.exists() {
        return Err(CoreError::NotFound(format!(
            "Local media file not found: {trimmed}"
        )));
    }
    let canonical_target = candidate.canonicalize()?;
    let in_allowed_root = allowed_roots.iter().any(|root| {
        root.canonicalize()
            .map(|canonical_root| canonical_target.starts_with(&canonical_root))
            .unwrap_or(false)
    });
    if !in_allowed_root {
        return Err(CoreError::Validation(
            "Local media path is outside allowed download folders".into(),
        ));
    }
    Ok(canonical_target.to_string_lossy().to_string())
}

/// Builds `yt-dlp --dump-single-json` CLI arguments for stream or playlist resolution.
pub(super) fn build_ytdlp_json_args(
    cache_dir: &Path,
    js_runtime: Option<&(String, String)>,
    cookie_file: Option<&Path>,
    url: &str,
    flat_playlist: bool,
    playlist_end: Option<usize>,
) -> Vec<String> {
    let mut args = vec![
        "--dump-single-json".to_string(),
        "--no-warnings".to_string(),
        "--skip-download".to_string(),
        "--cache-dir".to_string(),
        cache_dir.to_string_lossy().to_string(),
    ];

    if let Some((rt_name, rt_path)) = js_runtime {
        args.push("--js-runtimes".to_string());
        args.push(format!("{rt_name}:{rt_path}"));
        args.push("--remote-components".to_string());
        args.push("ejs:github".to_string());
    }

    if flat_playlist {
        args.push("--flat-playlist".to_string());
        args.push("--ignore-errors".to_string());
        if let Some(end) = playlist_end {
            args.push("--playlist-end".to_string());
            args.push(end.to_string());
        }
    } else {
        args.push("--no-playlist".to_string());
        args.push("--extractor-args".to_string());
        args.push("youtube:player_client=web_safari,default".to_string());
    }

    if let Some(cf) = cookie_file {
        args.push("--cookies".to_string());
        args.push(cf.to_string_lossy().to_string());
    }

    args.push("--".to_string());
    args.push(url.to_string());
    args
}

/// Validates that a string is a safe `http://` or `https://` URL with a non-empty host
/// (blocking CLI flag injection via leading `-` and non-HTTP schemes like `file://`).
pub fn validate_http_url(raw: &str) -> Result<Url> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.starts_with('-') {
        return Err(CoreError::Validation("URL inválida".into()));
    }
    let parsed = Url::parse(trimmed)
        .map_err(|_| CoreError::Validation("URL inválida".into()))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(CoreError::Validation(
            "Solo se permiten URLs http:// o https://".into(),
        ));
    }
    if parsed.host_str().map(|h| h.is_empty()).unwrap_or(true) {
        return Err(CoreError::Validation("URL sin host válido".into()));
    }
    Ok(parsed)
}


/// Builds CLI arguments for `mpv` (GPU hwdec, IPC, optional `--wid`, yt-dlp hook) or `vlc`.
#[allow(clippy::too_many_arguments)]
pub fn build_player_args(
    backend: PlayerBackend,
    target: &str,
    quality: &str,
    audio_only: bool,
    wid: Option<i64>,
    ipc_endpoint: Option<&str>,
    ytdlp_bin: &str,
    cookie_file: Option<&Path>,
) -> Vec<String> {
    match backend {
        PlayerBackend::Mpv => build_mpv_args_with_ytdlp(
            target,
            quality,
            audio_only,
            wid,
            ipc_endpoint,
            ytdlp_bin,
            None,
            resolve_js_runtime().as_ref(),
            cookie_file,
        ),
        PlayerBackend::Vlc => build_vlc_args(target, audio_only, None, None),
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn build_mpv_args_with_ytdlp(
    target: &str,
    quality: &str,
    audio_only: bool,
    wid: Option<i64>,
    ipc_endpoint: Option<&str>,
    ytdlp_bin: &str,
    cache_dir: Option<&Path>,
    js_runtime: Option<&(String, String)>,
    cookie_file: Option<&Path>,
) -> Vec<String> {
    let mut args = vec![
        "--hwdec=auto-safe".to_string(),
        "--osd-level=1".to_string(),
        "--keep-open=no".to_string(),
        "--no-terminal".to_string(),
    ];
    if let Some(endpoint) = ipc_endpoint {
        args.push(format!("--input-ipc-server={endpoint}"));
    }
    if let Some(handle) = wid {
        args.push(format!("--wid={handle}"));
    }
    if audio_only {
        args.push("--no-video".to_string());
    }
    if is_youtube_url(target) {
        args.push(format!("--script-opts=ytdl_hook-ytdl_path={ytdlp_bin}"));
        args.push(format!(
            "--ytdl-format={}",
            format_selector(quality, false, audio_only)
        ));
        args.push("--ytdl-raw-options-append=extractor-args=youtube:player_client=web_safari,default".to_string());
        if let Some(cd) = cache_dir {
            args.push(format!("--ytdl-raw-options-append=cache-dir={}", cd.display()));
        }
        if let Some((rt_name, rt_path)) = js_runtime {
            args.push(format!(
                "--ytdl-raw-options-append=js-runtimes={rt_name}:{rt_path}"
            ));
            args.push("--ytdl-raw-options-append=remote-components=ejs:github".to_string());
        }
        if let Some(cf) = cookie_file {
            args.push(format!("--ytdl-raw-options-append=cookies={}", cf.display()));
        }
    }
    args.push("--".to_string());
    args.push(target.to_string());
    args
}

/// Builds CLI arguments for `vlc`, supporting optional adaptive audio slave and display title.
pub fn build_vlc_args(
    target: &str,
    audio_only: bool,
    audio_slave: Option<&str>,
    title: Option<&str>,
) -> Vec<String> {
    let mut args = Vec::new();
    if target.starts_with("http://") || target.starts_with("https://") {
        args.push("--network-caching=2500".to_string());
    }
    if audio_only {
        args.push("--no-video".to_string());
    }
    if let Some(slave) = audio_slave.filter(|s| !s.trim().is_empty()) {
        args.push(format!("--input-slave={slave}"));
    }
    if let Some(meta_title) = title.map(str::trim).filter(|s| !s.is_empty()) {
        args.push(format!("--meta-title={meta_title}"));
    }
    args.push("--".to_string());
    args.push(target.to_string());
    args
}

/// Auto-detects a supported JavaScript runtime (`node`, `deno`, `bun`) for `yt-dlp` YouTube EJS solving.
pub fn resolve_js_runtime() -> Option<(String, String)> {
    let candidates: Vec<(&str, PathBuf)> = {
        let mut list = Vec::new();
        #[cfg(windows)]
        {
            list.push(("node", PathBuf::from(r"C:\Program Files\nodejs\node.exe")));
            list.push(("node", PathBuf::from(r"C:\Program Files (x86)\nodejs\node.exe")));
            if let Ok(local) = std::env::var("LOCALAPPDATA") {
                list.push((
                    "node",
                    PathBuf::from(&local).join("Programs").join("nodejs").join("node.exe"),
                ));
            }
            if let Ok(profile) = std::env::var("USERPROFILE") {
                list.push(("deno", PathBuf::from(&profile).join(".deno").join("bin").join("deno.exe")));
                list.push(("bun", PathBuf::from(&profile).join(".bun").join("bin").join("bun.exe")));
            }
        }
        #[cfg(not(windows))]
        {
            list.push(("node", PathBuf::from("/usr/bin/node")));
            list.push(("node", PathBuf::from("/usr/local/bin/node")));
            list.push(("node", PathBuf::from("/opt/homebrew/bin/node")));
            list.push(("deno", PathBuf::from("/usr/local/bin/deno")));
            list.push(("bun", PathBuf::from("/usr/local/bin/bun")));
        }
        list
    };

    for name in ["node", "deno", "bun"] {
        if binary_exists(name) {
            return Some((name.to_string(), name.to_string()));
        }
    }
    for (name, path) in candidates {
        if path.is_file() {
            return Some((name.to_string(), path.to_string_lossy().to_string()));
        }
    }
    None
}

pub(super) fn prepare_player_log_stdio(
    log_path: &Path,
    backend: PlayerBackend,
    exe: &str,
    args: &[String],
) -> (Stdio, Stdio) {
    if let Some(parent) = log_path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    match std::fs::OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(true)
        .open(log_path)
    {
        Ok(mut file) => {
            use std::io::Write;
            let _ = writeln!(
                file,
                "[playzi] ts={} backend={} exe={} args={:?}",
                now_unix_secs(),
                backend.as_str(),
                exe,
                args
            );
            let _ = file.flush();
            match file.try_clone() {
                Ok(err_file) => (Stdio::from(file), Stdio::from(err_file)),
                Err(_) => (Stdio::from(file), Stdio::null()),
            }
        }
        Err(_) => (Stdio::null(), Stdio::null()),
    }
}

pub(super) fn append_player_log(log_path: &Path, msg: &str) {
    if let Some(parent) = log_path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(log_path)
    {
        use std::io::Write;
        let _ = file.write_all(msg.as_bytes());
    }
}

pub(super) fn append_web_player_log(log_path: &Path, source: &str, event: &str, details: &str) {
    static WEB_PLAYER_LOG_LOCK: Mutex<()> = Mutex::new(());
    const MAX_WEB_LOG_BYTES: u64 = 1024 * 1024;

    let _guard = match WEB_PLAYER_LOG_LOCK.lock() {
        Ok(g) => g,
        Err(poisoned) => poisoned.into_inner(),
    };
    if let Some(parent) = log_path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(meta) = std::fs::metadata(log_path)
        && meta.len() >= MAX_WEB_LOG_BYTES
    {
        let prev_path = log_path.with_extension("log.prev");
        let _ = std::fs::remove_file(&prev_path);
        let _ = std::fs::rename(log_path, &prev_path);
    }
    let clean_source: String = source
        .chars()
        .filter(|c| !matches!(c, '\r' | '\n'))
        .take(32)
        .collect();
    let clean_event: String = event
        .chars()
        .filter(|c| !matches!(c, '\r' | '\n'))
        .take(64)
        .collect();
    let clean_details: String = details
        .chars()
        .map(|c| if matches!(c, '\r' | '\n') { ' ' } else { c })
        .take(1024)
        .collect();
    let ts = chrono::Local::now().format("%Y-%m-%d %H:%M:%S%.3f");
    let line = format!("[{ts}] [{clean_source}] {clean_event} {clean_details}\n");
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(log_path)
    {
        use std::io::Write;
        let _ = file.write_all(line.as_bytes());
    }
}

/// Resolves direct playable HTTP/HLS stream URL(s) for VLC via `yt-dlp -g`.
pub(super) fn resolve_vlc_stream_urls(
    ytdlp_bin: &str,
    cache_dir: &Path,
    js_runtime: Option<&(String, String)>,
    cookie_file: Option<&Path>,
    url: &str,
    quality: &str,
    audio_only: bool,
) -> Result<(String, Option<String>)> {
    validate_http_url(url)?;
    let run_once = |cf: Option<&Path>| -> Result<(String, Option<String>)> {
        let mut cmd = StdCommand::new(ytdlp_bin);
        cmd.arg("--no-warnings")
            .arg("--no-playlist")
            .arg("--extractor-args")
            .arg("youtube:player_client=web_safari,default")
            .arg("--cache-dir")
            .arg(cache_dir)
            .arg("-f")
            .arg(format_selector(quality, true, audio_only))
            .arg("-g");

        if let Some((rt_name, rt_path)) = js_runtime {
            cmd.arg("--js-runtimes")
                .arg(format!("{rt_name}:{rt_path}"))
                .arg("--remote-components")
                .arg("ejs:github");
        }
        if let Some(cookie) = cf {
            cmd.arg("--cookies").arg(cookie);
        }
        cmd.arg("--")
            .arg(url)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let output = cmd.output().map_err(|err| {
            CoreError::External(format!(
                "Failed to execute yt-dlp ({ytdlp_bin}) for VLC playback: {err}"
            ))
        })?;

        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            return Err(CoreError::External(if stderr.is_empty() {
                format!("yt-dlp could not resolve a VLC stream (exit {})", output.status)
            } else {
                format!("yt-dlp could not resolve a VLC stream: {stderr}")
            }));
        }

        let urls: Vec<String> = String::from_utf8_lossy(&output.stdout)
            .lines()
            .map(str::trim)
            .filter(|line| line.starts_with("http://") || line.starts_with("https://"))
            .map(ToString::to_string)
            .collect();

        let Some(primary) = urls.first().cloned() else {
            return Err(CoreError::External(
                "yt-dlp returned no playable HTTP stream URL for VLC".into(),
            ));
        };

        Ok((primary, urls.get(1).cloned()))
    };

    // Try unauthenticated web_safari HLS first (avoids YouTube SABR/PO-token 403);
    // fall back to cookies only when needed (e.g. age-restricted/private videos).
    match run_once(None) {
        Ok(res) => Ok(res),
        Err(first_err) => {
            if let Some(cf) = cookie_file {
                run_once(Some(cf)).or(Err(first_err))
            } else {
                Err(first_err)
            }
        }
    }
}

/// Converts a high-level `PlayerControlCommand` into an `mpv` JSON IPC request payload.
pub fn build_mpv_ipc_command(cmd: &PlayerControlCommand) -> Value {
    match cmd {
        PlayerControlCommand::Pause { paused } => json!({
            "command": ["set_property", "pause", paused]
        }),
        PlayerControlCommand::TogglePause => json!({
            "command": ["cycle", "pause"]
        }),
        PlayerControlCommand::Seek { seconds, relative } => json!({
            "command": ["seek", seconds, if *relative { "relative" } else { "absolute" }]
        }),
        PlayerControlCommand::SetVolume { volume } => json!({
            "command": ["set_property", "volume", volume.clamp(0.0, 150.0)]
        }),
        PlayerControlCommand::SetMute { muted } => json!({
            "command": ["set_property", "mute", muted]
        }),
        PlayerControlCommand::SetAudioTrack { track } => json!({
            "command": ["set_property", "aid", track]
        }),
        PlayerControlCommand::LoadFile { url, .. } => json!({
            "command": ["loadfile", url, "replace"]
        }),
        PlayerControlCommand::Stop => json!({
            "command": ["quit"]
        }),
    }
}

pub fn build_ipc_endpoint(session_id: &str) -> String {
    let safe_id: String = session_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    if cfg!(windows) {
        format!(r"\\.\pipe\playzi-mpv-{safe_id}")
    } else {
        format!("/tmp/playzi-mpv-{safe_id}.sock")
    }
}

/// Sends a single newline-delimited JSON command to an active `mpv` IPC pipe/socket.
pub fn send_mpv_ipc_json(endpoint: &str, payload: &Value) -> Result<()> {
    let mut line = serde_json::to_string(payload)?;
    line.push('\n');

    #[cfg(windows)]
    {
        use std::fs::OpenOptions;
        use std::io::Write;
        const ERROR_PIPE_BUSY: i32 = 231;

        let mut last_err = None;
        for attempt in 0..15 {
            match OpenOptions::new().write(true).open(endpoint) {
                Ok(mut pipe) => {
                    pipe.write_all(line.as_bytes())
                        .map_err(|err| CoreError::External(format!("mpv IPC write error: {err}")))?;
                    pipe.flush()
                        .map_err(|err| CoreError::External(format!("mpv IPC flush error: {err}")))?;
                    return Ok(());
                }
                Err(err) if err.raw_os_error() == Some(ERROR_PIPE_BUSY) && attempt < 14 => {
                    last_err = Some(err);
                    std::thread::sleep(Duration::from_millis(20));
                }
                Err(err) => {
                    last_err = Some(err);
                    break;
                }
            }
        }
        Err(CoreError::External(format!(
            "mpv IPC pipe error ({endpoint}): {}",
            last_err.map(|e| e.to_string()).unwrap_or_else(|| "unknown error".into())
        )))
    }

    #[cfg(unix)]
    {
        use std::io::Write;
        use std::os::unix::net::UnixStream;
        let mut stream = UnixStream::connect(endpoint)
            .map_err(|err| CoreError::External(format!("mpv IPC socket error ({endpoint}): {err}")))?;
        stream
            .write_all(line.as_bytes())
            .map_err(|err| CoreError::External(format!("mpv IPC write error: {err}")))?;
        stream
            .flush()
            .map_err(|err| CoreError::External(format!("mpv IPC flush error: {err}")))?;
        Ok(())
    }
}

/// Resolves the player executable path, falling back to standard installation
/// locations (e.g. `winget install shinchiro.mpv` under `C:\Program Files\MPV Player`)
/// Resolves a player binary path, honoring explicit custom paths (file, directory, or root-relative)
/// and falling back to standard installation paths and local `bin/` sidecars only for bare names.
pub fn resolve_player_binary(backend: PlayerBackend, configured: &str, root: &Path) -> String {
    let trimmed = configured
        .trim()
        .trim_matches('"')
        .trim_matches('\'')
        .trim();

    if !trimmed.is_empty() {
        if let Some(resolved) = resolve_explicit_binary_path(backend, trimmed, root) {
            return resolved;
        }
        // If the user explicitly configured a path (contains directory separators or drive prefix),
        // honor it verbatim instead of silently substituting another installation.
        if looks_like_explicit_path(trimmed) {
            return trimmed.to_string();
        }
        if binary_exists(trimmed) {
            return trimmed.to_string();
        }
    }

    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_path_buf));

    let mut candidates: Vec<PathBuf> = Vec::new();
    match backend {
        PlayerBackend::Mpv => {
            #[cfg(windows)]
            {
                if let Some(dir) = &exe_dir {
                    candidates.push(dir.join("bin").join("mpv.exe"));
                    candidates.push(dir.join("mpv.exe"));
                }
                candidates.push(root.join("bin").join("mpv.exe"));
                candidates.push(PathBuf::from(r"C:\Program Files\MPV Player\mpv.exe"));
                candidates.push(PathBuf::from(r"C:\Program Files (x86)\MPV Player\mpv.exe"));
                candidates.push(PathBuf::from(r"C:\Program Files\mpv\mpv.exe"));
                if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
                    candidates.push(PathBuf::from(&local_app_data).join("Programs").join("mpv").join("mpv.exe"));
                    candidates.push(PathBuf::from(&local_app_data).join("Microsoft").join("WinGet").join("Links").join("mpv.exe"));
                    if let Some(winget_mpv) = find_winget_package_exe(&local_app_data, "mpv", "mpv.exe") {
                        candidates.push(winget_mpv);
                    }
                }
                if let Ok(user_profile) = std::env::var("USERPROFILE") {
                    candidates.push(PathBuf::from(&user_profile).join("scoop").join("shims").join("mpv.exe"));
                }
            }
            #[cfg(not(windows))]
            {
                if let Some(dir) = &exe_dir {
                    candidates.push(dir.join("bin").join("mpv"));
                    candidates.push(dir.join("mpv"));
                }
                candidates.push(root.join("bin").join("mpv"));
                candidates.push(PathBuf::from("/usr/bin/mpv"));
                candidates.push(PathBuf::from("/usr/local/bin/mpv"));
                candidates.push(PathBuf::from("/opt/homebrew/bin/mpv"));
            }
        }
        PlayerBackend::Vlc => {
            #[cfg(windows)]
            {
                if let Some(dir) = &exe_dir {
                    candidates.push(dir.join("bin").join("vlc.exe"));
                    candidates.push(dir.join("vlc.exe"));
                }
                candidates.push(root.join("bin").join("vlc.exe"));
                candidates.push(PathBuf::from(r"C:\Program Files\VideoLAN\VLC\vlc.exe"));
                candidates.push(PathBuf::from(r"C:\Program Files (x86)\VideoLAN\VLC\vlc.exe"));
            }
            #[cfg(not(windows))]
            {
                if let Some(dir) = &exe_dir {
                    candidates.push(dir.join("bin").join("vlc"));
                    candidates.push(dir.join("vlc"));
                }
                candidates.push(root.join("bin").join("vlc"));
                candidates.push(PathBuf::from("/usr/bin/vlc"));
                candidates.push(PathBuf::from("/usr/local/bin/vlc"));
            }
        }
    }

    for candidate in candidates {
        if candidate.is_file() {
            return candidate.to_string_lossy().to_string();
        }
    }

    trimmed.to_string()
}

pub(super) fn looks_like_explicit_path(value: &str) -> bool {
    value.contains('/') || value.contains('\\') || value.contains(':')
}

pub(super) fn resolve_explicit_binary_path(
    backend: PlayerBackend,
    trimmed: &str,
    root: &Path,
) -> Option<String> {
    let raw = PathBuf::from(trimmed);
    let mut bases = vec![raw.clone()];
    if raw.is_relative() {
        bases.push(root.join(&raw));
    }

    let default_names: &[&str] = match backend {
        PlayerBackend::Mpv => {
            #[cfg(windows)]
            { &["mpv.exe", "mpv"] }
            #[cfg(not(windows))]
            { &["mpv"] }
        }
        PlayerBackend::Vlc => {
            #[cfg(windows)]
            { &["vlc.exe", "vlc"] }
            #[cfg(not(windows))]
            { &["vlc"] }
        }
    };

    for base in bases {
        if base.is_file() {
            return Some(base.to_string_lossy().to_string());
        }
        #[cfg(windows)]
        {
            if !base.to_string_lossy().to_lowercase().ends_with(".exe") {
                let with_exe = PathBuf::from(format!("{}.exe", base.display()));
                if with_exe.is_file() {
                    return Some(with_exe.to_string_lossy().to_string());
                }
            }
        }
        if base.is_dir() {
            for name in default_names {
                let candidate = base.join(name);
                if candidate.is_file() {
                    return Some(candidate.to_string_lossy().to_string());
                }
            }
        }
    }
    None
}

#[cfg(windows)]
pub(super) fn find_winget_package_exe(local_app_data: &str, name_substr: &str, exe_name: &str) -> Option<PathBuf> {
    let winget_pkgs = PathBuf::from(local_app_data)
        .join("Microsoft")
        .join("WinGet")
        .join("Packages");
    let entries = std::fs::read_dir(&winget_pkgs).ok()?;
    let needle = name_substr.to_ascii_lowercase();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
        if !name.contains(&needle) {
            continue;
        }
        let dir = entry.path();
        let direct = dir.join(exe_name);
        if direct.is_file() {
            return Some(direct);
        }
        if let Ok(sub_entries) = std::fs::read_dir(&dir) {
            for sub in sub_entries.flatten() {
                let sub_path = sub.path();
                let nested = sub_path.join(exe_name);
                if nested.is_file() {
                    return Some(nested);
                }
                let nested_bin = sub_path.join("bin").join(exe_name);
                if nested_bin.is_file() {
                    return Some(nested_bin);
                }
            }
        }
    }
    None
}

pub fn discover_ytdlp_binary(root: &Path) -> String {
    let venv_candidate = if cfg!(windows) {
        root.join(".venv").join("Scripts").join("yt-dlp.exe")
    } else {
        root.join(".venv").join("bin").join("yt-dlp")
    };
    if venv_candidate.is_file() {
        return venv_candidate.to_string_lossy().to_string();
    }

    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let sidecar_bin = if cfg!(windows) {
                dir.join("bin").join("yt-dlp.exe")
            } else {
                dir.join("bin").join("yt-dlp")
            };
            if sidecar_bin.is_file() {
                return sidecar_bin.to_string_lossy().to_string();
            }
            let sidecar = if cfg!(windows) {
                dir.join("yt-dlp.exe")
            } else {
                dir.join("yt-dlp")
            };
            if sidecar.is_file() {
                return sidecar.to_string_lossy().to_string();
            }
        }
    }

    let root_bin = if cfg!(windows) {
        root.join("bin").join("yt-dlp.exe")
    } else {
        root.join("bin").join("yt-dlp")
    };
    if root_bin.is_file() {
        return root_bin.to_string_lossy().to_string();
    }

    if binary_exists("yt-dlp") {
        return "yt-dlp".into();
    }

    #[cfg(windows)]
    {
        if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
            let base = PathBuf::from(&local_app_data);
            let direct_candidates = [
                base.join("Microsoft").join("WinGet").join("Links").join("yt-dlp.exe"),
                base.join("Programs").join("yt-dlp").join("yt-dlp.exe"),
            ];
            for cand in direct_candidates {
                if cand.is_file() {
                    return cand.to_string_lossy().to_string();
                }
            }
            if let Some(winget_exe) = find_winget_package_exe(&local_app_data, "yt-dlp", "yt-dlp.exe") {
                return winget_exe.to_string_lossy().to_string();
            }
        }
        if let Ok(profile) = std::env::var("USERPROFILE") {
            let scoop = PathBuf::from(profile).join("scoop").join("shims").join("yt-dlp.exe");
            if scoop.is_file() {
                return scoop.to_string_lossy().to_string();
            }
        }
        let choco = PathBuf::from(r"C:\ProgramData\chocolatey\bin\yt-dlp.exe");
        if choco.is_file() {
            return choco.to_string_lossy().to_string();
        }
    }

    "yt-dlp".into()
}

pub fn discover_ffmpeg_binary(configured: &str, root: &Path) -> String {
    let trimmed = configured
        .trim()
        .trim_matches('"')
        .trim_matches('\'')
        .trim();

    if !trimmed.is_empty() {
        let raw = PathBuf::from(trimmed);
        if raw.is_file() {
            return raw.to_string_lossy().to_string();
        }
        if raw.is_relative() {
            let rel = root.join(&raw);
            if rel.is_file() {
                return rel.to_string_lossy().to_string();
            }
        }
        if looks_like_explicit_path(trimmed) {
            return trimmed.to_string();
        }
        let lower = trimmed.to_ascii_lowercase();
        if lower != "ffmpeg" && lower != "ffmpeg.exe" && binary_exists(trimmed) {
            return trimmed.to_string();
        }
    }

    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let sidecar_bin = if cfg!(windows) {
                dir.join("bin").join("ffmpeg.exe")
            } else {
                dir.join("bin").join("ffmpeg")
            };
            if sidecar_bin.is_file() {
                return sidecar_bin.to_string_lossy().to_string();
            }
            let sidecar = if cfg!(windows) {
                dir.join("ffmpeg.exe")
            } else {
                dir.join("ffmpeg")
            };
            if sidecar.is_file() {
                return sidecar.to_string_lossy().to_string();
            }
        }
    }

    let root_bin = if cfg!(windows) {
        root.join("bin").join("ffmpeg.exe")
    } else {
        root.join("bin").join("ffmpeg")
    };
    if root_bin.is_file() {
        return root_bin.to_string_lossy().to_string();
    }

    if binary_exists("ffmpeg") {
        return "ffmpeg".into();
    }

    #[cfg(windows)]
    {
        if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
            let link = PathBuf::from(&local_app_data)
                .join("Microsoft")
                .join("WinGet")
                .join("Links")
                .join("ffmpeg.exe");
            if link.is_file() {
                return link.to_string_lossy().to_string();
            }
            if let Some(winget_exe) = find_winget_package_exe(&local_app_data, "ffmpeg", "ffmpeg.exe") {
                return winget_exe.to_string_lossy().to_string();
            }
        }
        if let Ok(profile) = std::env::var("USERPROFILE") {
            let scoop = PathBuf::from(profile).join("scoop").join("shims").join("ffmpeg.exe");
            if scoop.is_file() {
                return scoop.to_string_lossy().to_string();
            }
        }
        let choco = PathBuf::from(r"C:\ProgramData\chocolatey\bin\ffmpeg.exe");
        if choco.is_file() {
            return choco.to_string_lossy().to_string();
        }
    }

    if trimmed.is_empty() {
        "ffmpeg".into()
    } else {
        trimmed.to_string()
    }
}

pub fn binary_exists(bin: &str) -> bool {
    let trimmed = bin.trim();
    if trimmed.is_empty() {
        return false;
    }
    let path = Path::new(trimmed);
    if path.is_file() {
        return true;
    }
    if let Ok(path_env) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path_env) {
            let candidate = dir.join(trimmed);
            if candidate.is_file() {
                return true;
            }
            #[cfg(windows)]
            {
                if !trimmed.to_lowercase().ends_with(".exe") {
                    let with_exe = dir.join(format!("{trimmed}.exe"));
                    if with_exe.is_file() {
                        return true;
                    }
                }
            }
        }
    }
    false
}

pub(super) fn now_unix_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}
