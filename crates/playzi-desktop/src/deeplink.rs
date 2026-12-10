use std::io::{BufRead, BufReader, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};
use url::Url;

const PORT_FILE_NAME: &str = "deeplink.port";
const MAX_LINE_BYTES: usize = 2048;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DeepLinkTarget {
    pub url: String,
    pub mode: String,
    pub is_playlist: bool,
    pub video_id: String,
    pub playlist_id: String,
}

#[derive(Default)]
pub struct PendingDeepLink {
    inner: Mutex<Option<DeepLinkTarget>>,
}

impl PendingDeepLink {
    pub fn new(initial: Option<DeepLinkTarget>) -> Self {
        Self {
            inner: Mutex::new(initial),
        }
    }

    pub fn set(&self, target: DeepLinkTarget) {
        if let Ok(mut guard) = self.inner.lock() {
            *guard = Some(target);
        }
    }

    pub fn take(&self) -> Option<DeepLinkTarget> {
        self.inner.lock().ok().and_then(|mut guard| guard.take())
    }
}

fn is_valid_yt_id(id: &str, min_len: usize, max_len: usize) -> bool {
    let len = id.len();
    (min_len..=max_len).contains(&len)
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

pub fn extract_deeplink_from_args() -> Option<String> {
    std::env::args()
        .skip(1)
        .find(|arg| arg.trim().to_ascii_lowercase().starts_with("playzi://"))
        .map(|arg| arg.trim().to_string())
}

pub fn parse_playzi_deeplink(raw: &str) -> Option<DeepLinkTarget> {
    let parsed = Url::parse(raw.trim()).ok()?;
    if !parsed.scheme().eq_ignore_ascii_case("playzi") {
        return None;
    }

    let mut video_id = String::new();
    let mut playlist_id = String::new();
    let mut mode = "video".to_string();

    for (k, v) in parsed.query_pairs() {
        match k.as_ref() {
            "v" => {
                let candidate = v.trim();
                if is_valid_yt_id(candidate, 6, 20) {
                    video_id = candidate.to_string();
                }
            }
            "list" => {
                let candidate = v.trim();
                if is_valid_yt_id(candidate, 6, 80) {
                    playlist_id = candidate.to_string();
                }
            }
            "mode" => {
                if v.trim().eq_ignore_ascii_case("audio") {
                    mode = "audio".to_string();
                }
            }
            _ => {}
        }
    }

    if video_id.is_empty() && playlist_id.is_empty() {
        return None;
    }

    let is_playlist = !playlist_id.is_empty() && video_id.is_empty();
    let host = if mode == "audio" {
        "https://music.youtube.com"
    } else {
        "https://www.youtube.com"
    };

    let url = if is_playlist {
        format!("{host}/playlist?list={playlist_id}")
    } else if !playlist_id.is_empty() {
        format!("{host}/watch?v={video_id}&list={playlist_id}")
    } else {
        format!("{host}/watch?v={video_id}")
    };

    Some(DeepLinkTarget {
        url,
        mode,
        is_playlist,
        video_id,
        playlist_id,
    })
}

fn port_file_path(root: &Path) -> PathBuf {
    root.join("data").join(PORT_FILE_NAME)
}

/// If another Playzi instance is already running, forward the `playzi://` URL to it and return true.
pub fn try_forward_to_running_instance(root: &Path, raw_url: &str) -> bool {
    let path = port_file_path(root);
    let Ok(content) = std::fs::read_to_string(&path) else {
        return false;
    };
    let mut lines = content.lines();
    let Some(port) = lines.next().and_then(|s| s.trim().parse::<u16>().ok()) else {
        return false;
    };
    let Some(token) = lines.next().map(str::trim).filter(|s| !s.is_empty()) else {
        return false;
    };

    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_millis(400)) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(400)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(400)));

    let clean_url = raw_url.replace(['\r', '\n'], "");
    if writeln!(stream, "{token} {clean_url}").is_err() {
        return false;
    }
    let _ = stream.flush();

    let mut reader = BufReader::new(stream);
    let mut ack = String::new();
    matches!(reader.read_line(&mut ack), Ok(n) if n > 0 && ack.trim() == "OK")
}

/// Start a lightweight loopback listener so future `playzi://` invocations open in this instance.
pub fn start_deeplink_listener(root: PathBuf, app: AppHandle) {
    let Ok(listener) = TcpListener::bind("127.0.0.1:0") else {
        return;
    };
    let Ok(local_addr) = listener.local_addr() else {
        return;
    };

    let token = playzi_core::party::generate_secret_token();

    let path = port_file_path(&root);
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let _ = std::fs::write(&path, format!("{}\n{}\n", local_addr.port(), token));
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
    }

    std::thread::spawn(move || {
        for incoming in listener.incoming().flatten() {
            let _ = incoming.set_read_timeout(Some(Duration::from_millis(500)));
            let _ = incoming.set_write_timeout(Some(Duration::from_millis(500)));

            let mut line = String::new();
            let read_ok = {
                let mut reader = BufReader::new(&incoming);
                matches!(reader.read_line(&mut line), Ok(n) if n > 0 && n <= MAX_LINE_BYTES)
            };
            if !read_ok {
                continue;
            }

            let trimmed = line.trim();
            let Some((recv_token, raw_url)) = trimmed.split_once(' ') else {
                continue;
            };
            if recv_token != token {
                continue;
            }

            let mut writer = incoming;
            let _ = writeln!(writer, "OK");
            let _ = writer.flush();

            if let Some(target) = parse_playzi_deeplink(raw_url) {
                if let Some(win) = app.get_webview_window("main") {
                    let _ = win.show();
                    let _ = win.unminimize();
                    let _ = win.set_focus();
                }
                if let Some(pending) = app.try_state::<PendingDeepLink>() {
                    pending.set(target.clone());
                }
                let _ = app.emit("playzi-deeplink", &target);
            }
        }
    });
}

#[cfg(windows)]
pub fn register_playzi_uri_scheme() {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let exe_str = exe.to_string_lossy().to_string();
    let base_key = r"HKCU\Software\Classes\playzi";
    let icon_key = r"HKCU\Software\Classes\playzi\DefaultIcon";
    let cmd_key = r"HKCU\Software\Classes\playzi\shell\open\command";
    let open_cmd = format!("\"{exe_str}\" \"%1\"");

    let ops: [(&str, Option<&str>, &str); 4] = [
        (base_key, None, "URL:Playzi Protocol"),
        (base_key, Some("URL Protocol"), ""),
        (icon_key, None, &exe_str),
        (cmd_key, None, &open_cmd),
    ];

    for (key, value_name, data) in ops {
        let mut cmd = std::process::Command::new("reg.exe");
        cmd.arg("add").arg(key);
        match value_name {
            Some(name) => {
                cmd.arg("/v").arg(name);
            }
            None => {
                cmd.arg("/ve");
            }
        }
        cmd.arg("/t").arg("REG_SZ").arg("/d").arg(data).arg("/f");
        cmd.creation_flags(CREATE_NO_WINDOW);
        let _ = cmd.output();
    }
}

#[cfg(target_os = "linux")]
pub fn register_playzi_uri_scheme() {
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let Ok(home) = std::env::var("HOME") else {
        return;
    };
    let apps_dir = PathBuf::from(home).join(".local/share/applications");
    if std::fs::create_dir_all(&apps_dir).is_err() {
        return;
    }
    let desktop_name = "playzi-url.desktop";
    let desktop_path = apps_dir.join(desktop_name);
    let content = format!(
        "[Desktop Entry]\nName=Playzi\nExec=\"{}\" %u\nType=Application\nNoDisplay=true\nCategories=AudioVideo;\nMimeType=x-scheme-handler/playzi;\n",
        exe.to_string_lossy()
    );
    if std::fs::write(&desktop_path, content).is_ok() {
        let _ = std::process::Command::new("xdg-mime")
            .args(["default", desktop_name, "x-scheme-handler/playzi"])
            .output();
    }
}

#[cfg(not(any(windows, target_os = "linux")))]
pub fn register_playzi_uri_scheme() {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_video_audio_and_playlist_deeplinks() {
        let v = parse_playzi_deeplink("playzi://open?v=dQw4w9WgXcQ&mode=video")
            .expect("should parse video");
        assert_eq!(v.url, "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
        assert_eq!(v.mode, "video");
        assert!(!v.is_playlist);

        let a = parse_playzi_deeplink("playzi://open?v=dQw4w9WgXcQ&mode=audio")
            .expect("should parse audio");
        assert_eq!(a.url, "https://music.youtube.com/watch?v=dQw4w9WgXcQ");
        assert_eq!(a.mode, "audio");
        assert!(!a.is_playlist);

        let pl = parse_playzi_deeplink("playzi://open?list=PL1234567890&mode=audio")
            .expect("should parse playlist");
        assert_eq!(pl.url, "https://music.youtube.com/playlist?list=PL1234567890");
        assert_eq!(pl.mode, "audio");
        assert!(pl.is_playlist);

        assert!(parse_playzi_deeplink("https://example.com/open?v=dQw4w9WgXcQ").is_none());
        assert!(parse_playzi_deeplink("playzi://open?v=bad!id").is_none());
    }
}
