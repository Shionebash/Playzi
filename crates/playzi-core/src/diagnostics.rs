use std::sync::LazyLock;

use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

/// Cross-cutting engine capability matrix (used by Diagnostics and Phase 3 advanced player UI).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EngineCapabilities {
    pub engine: String,
    pub audio_device_selection: bool,
    pub per_device_eq: bool,
    pub gapless: bool,
    pub crossfade: bool,
    pub audio_tracks: bool,
    pub subtitles: bool,
    pub av_sync_offset: bool,
    pub screenshot: bool,
    pub frame_step: bool,
    pub audio_levels_fft: bool,
}

impl EngineCapabilities {
    pub fn for_session(engine: &str, audio_only: bool) -> Self {
        let mut caps = Self::for_engine(engine);
        if audio_only {
            caps.subtitles = false;
            caps.frame_step = false;
            caps.screenshot = false;
        } else if caps.engine == "libmpv" {
            caps.gapless = false;
        }
        caps
    }

    pub fn for_engine(engine: &str) -> Self {
        match engine.trim().to_ascii_lowercase().as_str() {
            "libmpv" => Self {
                engine: "libmpv".into(),
                audio_device_selection: true,
                per_device_eq: true,
                gapless: true,
                crossfade: false,
                audio_tracks: true,
                subtitles: true,
                av_sync_offset: true,
                screenshot: true,
                frame_step: true,
                audio_levels_fft: false,
            },
            "rust_audio" => Self {
                engine: "rust_audio".into(),
                audio_device_selection: false,
                per_device_eq: false,
                gapless: false,
                crossfade: false,
                audio_tracks: false,
                subtitles: false,
                av_sync_offset: false,
                screenshot: false,
                frame_step: false,
                audio_levels_fft: true,
            },
            "external_mpv" | "mpv" => Self {
                engine: "external_mpv".into(),
                audio_device_selection: true,
                per_device_eq: false,
                gapless: true,
                crossfade: false,
                audio_tracks: true,
                subtitles: true,
                av_sync_offset: true,
                screenshot: true,
                frame_step: true,
                audio_levels_fft: false,
            },
            "external_vlc" | "vlc" => Self {
                engine: "external_vlc".into(),
                audio_device_selection: true,
                per_device_eq: false,
                gapless: false,
                crossfade: false,
                audio_tracks: true,
                subtitles: true,
                av_sync_offset: true,
                screenshot: true,
                frame_step: true,
                audio_levels_fft: false,
            },
            _ => Self {
                engine: "webview".into(),
                audio_device_selection: false,
                per_device_eq: false,
                gapless: true,
                crossfade: true,
                audio_tracks: true,
                subtitles: true,
                av_sync_offset: false,
                screenshot: false,
                frame_step: false,
                audio_levels_fft: true,
            },
        }
    }
}

/// Lightweight per-playback timing breakdown (zero background polling cost).
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackTimings {
    pub video_id: Option<String>,
    pub source_tier: Option<String>,
    pub resolve_ms: Option<u64>,
    pub first_http_byte_ms: Option<u64>,
    pub decoder_start_ms: Option<u64>,
    pub first_clock_advance_ms: Option<u64>,
    pub first_frame_ms: Option<u64>,
    pub fallback_reason: Option<String>,
    pub updated_at: Option<i64>,
}

/// Resource usage aggregated per process group (sampled on demand only when panel is open).
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProcessGroupMetrics {
    pub name: String,
    pub process_count: usize,
    pub private_working_set_bytes: Option<u64>,
    pub working_set_bytes: Option<u64>,
    pub private_bytes: Option<u64>,
    pub cpu_percent: Option<f64>,
    pub gpu_percent: Option<f64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ResourceMetrics {
    pub sampled: bool,
    pub sampled_at: Option<i64>,
    pub groups: Vec<ProcessGroupMetrics>,
    pub total_private_working_set_bytes: Option<u64>,
    pub total_working_set_bytes: Option<u64>,
    pub total_private_bytes: Option<u64>,
    pub note: Option<String>,
}

const SENSITIVE_KEYS: &[&str] = &[
    "cookie",
    "cookies",
    "cookiesfile",
    "cookies_file",
    "token",
    "secret",
    "password",
    "pin",
    "authorization",
    "sessionkey",
    "session_key",
    "apikey",
    "api_key",
    "listenbrainztoken",
    "lastfmapisecret",
    "lastfmsessionkey",
    "devicetoken",
    "pollsecret",
    "tokenhash",
    "history",
    "streamurl",
    "stream_url",
    "mediaurl",
    "media_url",
    "librarypath",
    "library_path",
    "mpvpath",
    "mpv_path",
    "vlcpath",
    "vlc_path",
    "ytdlppath",
    "ytdlp_path",
    "ffmpegpath",
    "ffmpeg_path",
    "mediaroot",
    "media_root",
    "videodownloaddir",
    "video_download_dir",
    "audiodownloaddir",
    "audio_download_dir",
    "datadir",
    "data_dir",
];

fn is_sensitive_key(key: &str) -> bool {
    let lower = key.trim().to_ascii_lowercase();
    if SENSITIVE_KEYS.iter().any(|k| *k == lower) {
        return true;
    }
    lower.contains("cookie")
        || lower.contains("token")
        || lower.contains("secret")
        || lower.contains("password")
        || lower.ends_with("pin")
}

static RE_WIN_USER_PATH: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)[a-z]:[\\/]+users[\\/]+[^\s"'`<>|,;)\]}]+"#).unwrap()
});

static RE_POSIX_USER_PATH: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?:/Users|/home)/[^\s"'`<>|,;)\]}]+"#).unwrap()
});

static RE_GOOGLEVIDEO_URL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)https?://[^\s"'`<>]*googlevideo\.com[^\s"'`<>]*"#).unwrap()
});

static RE_SIGNED_URL_QUERY: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r#"(?i)(https?://[^\s"'`<>?]+)\?[^\s"'`<>]*(?:sig|signature|token|key|cookie|auth|pin|expire|ip|sapisid|psid|sk)=[^\s"'`<>]*"#,
    )
    .unwrap()
});

static RE_SECRET_PAIR: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r#"(?i)\b(?:pzc_[a-z0-9]+|(?:authorization\s*:\s*)?bearer\s+[a-z0-9._\-~+/]+=*|(?:cookie|authorization|sapisid|__secure-[a-z0-9_-]+|hsid|ssid|apisid|sid|pin|token|sk|api_key|apikey)\s*[:=]\s*[^\s"'`,;)\]}]+)"#,
    )
    .unwrap()
});

/// Pure text sanitizer that strips OS user paths, signed stream URLs, cookies, tokens, and PINs.
pub fn sanitize_diagnostics_text(input: &str) -> String {
    let s = RE_GOOGLEVIDEO_URL.replace_all(input, "<REDACTED_STREAM_URL>");
    let s = RE_SIGNED_URL_QUERY.replace_all(&s, "$1?<REDACTED_QUERY>");
    let s = RE_WIN_USER_PATH.replace_all(&s, "<REDACTED_PATH>");
    let s = RE_POSIX_USER_PATH.replace_all(&s, "<REDACTED_PATH>");
    let s = RE_SECRET_PAIR.replace_all(&s, "<REDACTED_SECRET>");
    s.into_owned()
}

/// Pure JSON sanitizer for diagnostics export payloads.
/// Drops sensitive keys (cookies, tokens, PINs, history, local filesystem paths, raw stream URLs)
/// and sanitizes all remaining string values recursively.
pub fn sanitize_diagnostics_report(value: &Value) -> Value {
    match value {
        Value::Null | Value::Bool(_) | Value::Number(_) => value.clone(),
        Value::String(s) => Value::String(sanitize_diagnostics_text(s)),
        Value::Array(items) => Value::Array(items.iter().map(sanitize_diagnostics_report).collect()),
        Value::Object(map) => {
            let mut out = Map::with_capacity(map.len());
            for (k, v) in map {
                if is_sensitive_key(k) {
                    continue;
                }
                out.insert(k.clone(), sanitize_diagnostics_report(v));
            }
            Value::Object(out)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn engine_capabilities_matrix_distinguishes_engines() {
        let web = EngineCapabilities::for_engine("webview");
        assert!(web.crossfade);
        assert!(web.audio_levels_fft);
        assert!(!web.audio_device_selection);

        let mpv = EngineCapabilities::for_engine("libmpv");
        assert!(mpv.audio_device_selection);
        assert!(mpv.av_sync_offset);
        assert!(mpv.screenshot);
        assert!(mpv.frame_step);
        assert!(!mpv.audio_levels_fft);
        let audio = EngineCapabilities::for_session("libmpv", true);
        assert!(audio.per_device_eq && audio.gapless && !audio.crossfade);
        assert!(!audio.screenshot && !audio.frame_step && !audio.subtitles);
        assert!(!EngineCapabilities::for_session("libmpv", false).gapless);
        let rust_audio = EngineCapabilities::for_session("rust_audio", true);
        assert!(!rust_audio.audio_device_selection);
        assert!(rust_audio.audio_levels_fft);
    }

    #[test]
    fn sanitize_report_strips_paths_cookies_tokens_pins_and_googlevideo_urls() {
        let raw = json!({
            "appVersion": "1.5.0",
            "session": {
                "requestedEngine": "libmpv",
                "effectiveEngine": "webview",
                "codec": "vp9 / opus",
                "libraryPath": "C:\\Users\\Alice\\AppData\\Local\\Playzi\\bin\\libmpv-2.dll",
                "fallbackReason": "failed loading C:\\Users\\Alice\\bin\\libmpv-2.dll for https://rr3---sn-abc.googlevideo.com/videoplayback?expire=1760000000&sig=SECRET123&ip=1.2.3.4"
            },
            "load": {
                "sourceTier": "yt_worker",
                "resolveMs": 420,
                "firstFrameMs": 890,
                "debugUrl": "https://example.com/stream?token=my_secret_tok&foo=bar",
                "posixHint": "cache at /home/bob/.cache/playzi/data and /Users/carol/Library/Playzi"
            },
            "cookies": "SAPISID=abc123; __Secure-3PSID=xyz999",
            "listenbrainzToken": "lb-secret-token",
            "lastfmApiSecret": "lfm-secret",
            "remotePin": "123456",
            "deviceToken": "pzc_deadbeef01234567",
            "pollSecret": "super-secret-poll",
            "tokenHash": "abcdef1234567890",
            "history": [{ "title": "Private video" }],
            "streamUrl": "https://rr1---sn-xyz.googlevideo.com/videoplayback?id=1",
            "note": "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.secret SAPISID=999888 pin=482910 device=pzc_112233aabbcc"
        });

        let clean = sanitize_diagnostics_report(&raw);
        let serialized = serde_json::to_string(&clean).unwrap();

        assert!(!serialized.contains("Alice"));
        assert!(!serialized.contains("bob"));
        assert!(!serialized.contains("carol"));
        assert!(!serialized.contains("googlevideo.com"));
        assert!(!serialized.contains("SECRET123"));
        assert!(!serialized.contains("SAPISID"));
        assert!(!serialized.contains("__Secure-3PSID"));
        assert!(!serialized.contains("lb-secret-token"));
        assert!(!serialized.contains("lfm-secret"));
        assert!(!serialized.contains("123456"));
        assert!(!serialized.contains("482910"));
        assert!(!serialized.contains("my_secret_tok"));
        assert!(!serialized.contains("eyJhbGci"));
        assert!(!serialized.contains("Private video"));
        assert!(!serialized.contains("pzc_deadbeef"));
        assert!(!serialized.contains("pzc_112233aabbcc"));
        assert!(!serialized.contains("super-secret-poll"));
        assert!(clean.get("deviceToken").is_none());
        assert!(clean.get("pollSecret").is_none());
        assert!(clean.get("tokenHash").is_none());
        assert!(clean.get("cookies").is_none());
        assert!(clean.get("history").is_none());
        assert!(clean.get("streamUrl").is_none());
        assert!(clean["session"].get("libraryPath").is_none());

        // Safe diagnostic fields remain intact
        assert_eq!(clean["appVersion"], "1.5.0");
        assert_eq!(clean["session"]["requestedEngine"], "libmpv");
        assert_eq!(clean["session"]["effectiveEngine"], "webview");
        assert_eq!(clean["session"]["codec"], "vp9 / opus");
        assert_eq!(clean["load"]["sourceTier"], "yt_worker");
        assert_eq!(clean["load"]["resolveMs"], 420);
        assert_eq!(clean["load"]["firstFrameMs"], 890);
        assert!(
            clean["session"]["fallbackReason"]
                .as_str()
                .unwrap()
                .contains("<REDACTED_PATH>")
        );
        assert!(
            clean["session"]["fallbackReason"]
                .as_str()
                .unwrap()
                .contains("<REDACTED_STREAM_URL>")
        );
        assert!(
            clean["load"]["debugUrl"]
                .as_str()
                .unwrap()
                .contains("https://example.com/stream?<REDACTED_QUERY>")
        );
    }
}
