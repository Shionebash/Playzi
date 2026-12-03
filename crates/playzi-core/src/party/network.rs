use super::*;

// ── Network Helpers ─────────────────────────────────────────────────────────

pub fn detect_lan_ip() -> String {
    if let Ok(sock) = UdpSocket::bind("0.0.0.0:0")
        && sock.connect("8.8.8.8:80").is_ok()
        && let Ok(local) = sock.local_addr()
    {
        return local.ip().to_string();
    }
    "127.0.0.1".to_string()
}

pub fn is_private_lan_ws_url(ws_url: &str) -> bool {
    let Ok(parsed) = Url::parse(ws_url) else {
        return false;
    };
    let Some(host) = parsed.host_str() else {
        return false;
    };
    let trimmed = host.trim_matches(|c| c == '[' || c == ']');
    let Ok(ip) = trimmed.parse::<IpAddr>() else {
        return false;
    };
    match ip {
        IpAddr::V4(v4) => v4.is_private() || v4.is_link_local(),
        IpAddr::V6(v6) => (v6.segments()[0] & 0xfe00) == 0xfc00,
    }
}

pub(super) fn normalize_room_access(raw: Option<&str>) -> String {
    match raw.unwrap_or("request").trim().to_ascii_lowercase().as_str() {
        "open" => "open".to_string(),
        "invite_only" => "invite_only".to_string(),
        _ => "request".to_string(),
    }
}

pub fn resolve_cloudflared_bin(data_dir: Option<&Path>, root_dir: Option<&Path>) -> Option<PathBuf> {
    let exe_name = if cfg!(windows) {
        "cloudflared.exe"
    } else {
        "cloudflared"
    };

    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(d) = data_dir {
        candidates.push(d.join("bin").join(exe_name));
    }
    if let Some(r) = root_dir {
        candidates.push(r.join("bin").join(exe_name));
        candidates.push(r.join(exe_name));
    }
    if let Ok(exe) = std::env::current_exe()
        && let Some(dir) = exe.parent()
    {
        candidates.push(dir.join("bin").join(exe_name));
        candidates.push(dir.join(exe_name));
    }

    #[cfg(target_os = "windows")]
    {
        if let Ok(local_app) = std::env::var("LOCALAPPDATA") {
            let base = PathBuf::from(local_app);
            candidates.push(base.join("Playzi").join("bin").join("cloudflared.exe"));
            candidates.push(
                base.join("Microsoft")
                    .join("WinGet")
                    .join("Links")
                    .join("cloudflared.exe"),
            );
        }
        if let Ok(profile) = std::env::var("USERPROFILE") {
            candidates.push(
                PathBuf::from(profile)
                    .join("scoop")
                    .join("shims")
                    .join("cloudflared.exe"),
            );
        }
        candidates.push(PathBuf::from(r"C:\Program Files (x86)\cloudflared\cloudflared.exe"));
        candidates.push(PathBuf::from(r"C:\Program Files\cloudflared\cloudflared.exe"));
        candidates.push(PathBuf::from(r"C:\ProgramData\chocolatey\bin\cloudflared.exe"));
    }

    for c in candidates {
        if c.is_file() {
            return Some(c);
        }
    }

    if let Ok(path_var) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path_var) {
            let p = dir.join(exe_name);
            if p.is_file() {
                return Some(p);
            }
        }
    }

    None
}

pub(super) fn cloudflared_download_url() -> Option<&'static str> {
    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    {
        Some("https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe")
    }
    #[cfg(all(target_os = "windows", target_arch = "x86"))]
    {
        Some("https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-386.exe")
    }
    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    {
        Some("https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64")
    }
    #[cfg(all(target_os = "linux", target_arch = "aarch64"))]
    {
        Some("https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-arm64")
    }
    #[cfg(not(any(
        all(target_os = "windows", target_arch = "x86_64"),
        all(target_os = "windows", target_arch = "x86"),
        all(target_os = "linux", target_arch = "x86_64"),
        all(target_os = "linux", target_arch = "aarch64")
    )))]
    {
        None
    }
}

pub(super) fn build_ws_url_from_host(raw_host: &str, default_port: u16, room_code: &str) -> String {
    let trimmed = raw_host.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return String::new();
    }
    if trimmed.starts_with("ws://") || trimmed.starts_with("wss://") {
        if let Ok(mut parsed) = Url::parse(trimmed) {
            if parsed.path().is_empty() || parsed.path() == "/" {
                parsed.set_path("/ws");
            }
            parsed.query_pairs_mut().clear().append_pair("room", room_code);
            return parsed.to_string();
        }
        return format!("{trimmed}/ws?room={room_code}");
    }
    if let Some(rest) = trimmed.strip_prefix("https://") {
        return build_ws_url_from_host(&format!("wss://{rest}"), default_port, room_code);
    }
    if let Some(rest) = trimmed.strip_prefix("http://") {
        return build_ws_url_from_host(&format!("ws://{rest}"), default_port, room_code);
    }
    if trimmed.contains(':') {
        format!("ws://{trimmed}/ws?room={room_code}")
    } else {
        format!("ws://{trimmed}:{default_port}/ws?room={room_code}")
    }
}

pub fn parse_invite_input(raw: &str, room_override: Option<&str>) -> Result<(String, String)> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(CoreError::Validation(
            "Ingresa un enlace de invitación o dirección IP:puerto".to_string(),
        ));
    }

    let candidate = if trimmed.starts_with("ws://") || trimmed.starts_with("wss://") {
        trimmed.to_string()
    } else if let Some(rest) = trimmed.strip_prefix("https://") {
        format!("wss://{rest}")
    } else if let Some(rest) = trimmed.strip_prefix("http://") {
        format!("ws://{rest}")
    } else if trimmed.contains(':') {
        format!("ws://{trimmed}/ws")
    } else {
        format!("ws://{trimmed}:{DEFAULT_PARTY_PORT}/ws")
    };

    let mut parsed = Url::parse(&candidate)
        .map_err(|e| CoreError::Validation(format!("Invitación inválida: {e}")))?;

    let query_room = parsed
        .query_pairs()
        .find(|(k, _)| k.eq_ignore_ascii_case("room"))
        .map(|(_, v)| v.trim().to_uppercase())
        .filter(|v| !v.is_empty());

    let override_room = room_override
        .map(|r| r.trim().to_uppercase())
        .filter(|v| !v.is_empty());

    let room_code = override_room.or(query_room).ok_or_else(|| {
        CoreError::Validation(
            "Falta el código de sala (inclúyelo en el enlace o en el campo Código de sala)"
                .to_string(),
        )
    })?;

    if parsed.path().is_empty() || parsed.path() == "/" {
        parsed.set_path("/ws");
    }
    parsed
        .query_pairs_mut()
        .clear()
        .append_pair("room", &room_code);

    Ok((parsed.to_string(), room_code))
}

