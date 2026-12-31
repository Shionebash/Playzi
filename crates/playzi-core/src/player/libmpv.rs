//! Experimental dynamic-FFI wrapper around `libmpv-2.dll` (P6 prototype C).
//!
//! Loads `libmpv` at runtime with zero link-time `.lib` or extra crate
//! dependencies so Playzi can cleanly detect a missing library and fall back
//! to the web engine.

use std::collections::HashMap;
use std::ffi::{CStr, CString, c_char, c_double, c_int, c_void};
use std::fmt;
use std::path::{Path, PathBuf};
use std::ptr;
use std::sync::Arc;

#[repr(C)]
struct MpvHandle {
    _private: [u8; 0],
}

const MPV_FORMAT_FLAG: c_int = 3;
const MPV_FORMAT_INT64: c_int = 4;
const MPV_FORMAT_DOUBLE: c_int = 5;

const MPV_EVENT_NONE: c_int = 0;
const MPV_EVENT_SHUTDOWN: c_int = 1;
const MPV_EVENT_START_FILE: c_int = 6;
const MPV_EVENT_END_FILE: c_int = 7;
const MPV_EVENT_FILE_LOADED: c_int = 8;
const MPV_EVENT_PLAYBACK_RESTART: c_int = 21;

#[repr(C)]
struct MpvEvent {
    event_id: c_int,
    error: c_int,
    reply_userdata: u64,
    data: *mut c_void,
}

#[repr(C)]
struct MpvEventEndFile {
    reason: c_int,
    error: c_int,
    playlist_entry_id: i64,
    playlist_insert_id: i64,
    playlist_insert_num_entries: c_int,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LibmpvError {
    UnsupportedPlatform,
    LibraryNotFound(String),
    SymbolNotFound(String),
    InvalidArgument(String),
    CreateFailed,
    Mpv { code: i32, message: String },
}

impl fmt::Display for LibmpvError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnsupportedPlatform => {
                write!(f, "libmpv dynamic FFI prototype is only supported on Windows")
            }
            Self::LibraryNotFound(msg) => write!(f, "libmpv library not found: {msg}"),
            Self::SymbolNotFound(sym) => write!(f, "libmpv symbol not found: {sym}"),
            Self::InvalidArgument(msg) => write!(f, "invalid libmpv argument: {msg}"),
            Self::CreateFailed => write!(f, "mpv_create returned null"),
            Self::Mpv { code, message } => write!(f, "libmpv error ({code}): {message}"),
        }
    }
}

impl std::error::Error for LibmpvError {}

#[derive(Debug, Clone)]
pub struct LibmpvConfig {
    pub library_path: Option<PathBuf>,
    pub wid: Option<i64>,
    pub audio_only: bool,
    pub vo: String,
    pub hwdec: String,
    pub compact_video: bool,
    pub demuxer_max_bytes: String,
    pub demuxer_max_back_bytes: String,
    pub log_file: Option<PathBuf>,
    pub initial_volume: f64,
    pub keep_open: bool,
}

impl LibmpvConfig {
    fn limit_embedded_pool(&self) -> bool {
        cfg!(windows)
            && !self.compact_video
            && !self.audio_only
            && self.wid.is_some()
            && self.vo == "gpu-next"
            && self.hwdec == "auto-safe"
    }
}

impl Default for LibmpvConfig {
    fn default() -> Self {
        Self {
            library_path: None,
            wid: None,
            audio_only: false,
            vo: "gpu".to_string(),
            hwdec: "auto-safe".to_string(),
            compact_video: false,
            demuxer_max_bytes: "24MiB".to_string(),
            demuxer_max_back_bytes: "8MiB".to_string(),
            log_file: None,
            initial_volume: 100.0,
            keep_open: false,
        }
    }
}

#[derive(Debug, Clone, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibmpvSnapshot {
    pub position_secs: f64,
    pub duration_secs: f64,
    pub paused: bool,
    pub idle_active: bool,
    pub hwdec_current: String,
    pub vo_configured: bool,
    pub video_codec: String,
    pub audio_codec: String,
    pub width: i64,
    pub height: i64,
    pub demuxer_cache_duration: f64,
    pub demuxer_cache_bytes: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LibmpvEvent {
    None,
    StartFile,
    FileLoaded,
    PlaybackRestart,
    EndFile { reason: i32, error: i32 },
    Shutdown,
    Other(i32),
}

pub fn discover_libmpv_library(data_dir: Option<&Path>) -> Option<PathBuf> {
    if let Ok(env_path) = std::env::var("PLAYZI_LIBMPV_PATH") {
        let p = PathBuf::from(env_path.trim());
        if !p.as_os_str().is_empty() && p.is_file() {
            return Some(p);
        }
    }
    if let Some(dir) = data_dir {
        let candidate = dir.join("bin").join("libmpv-2.dll");
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    if let Ok(exe) = std::env::current_exe()
        && let Some(exe_dir) = exe.parent()
    {
        for rel in ["libmpv-2.dll", "bin/libmpv-2.dll"] {
            let candidate = exe_dir.join(rel);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

pub fn format_http_header_fields(headers: &HashMap<String, String>) -> (Option<String>, Option<String>) {
    let mut user_agent: Option<String> = None;
    let mut pairs: Vec<String> = Vec::new();
    let mut keys: Vec<&String> = headers.keys().collect();
    keys.sort();
    for key in keys {
        let val = headers[key].trim();
        if val.is_empty() || key.contains(['\r', '\n']) || val.contains(['\r', '\n']) {
            continue;
        }
        if key.eq_ignore_ascii_case("user-agent") {
            user_agent = Some(val.to_string());
        } else {
            // mpv `http-header-fields` is a comma-separated string list.
            pairs.push(format!("{key}: {val}"));
        }
    }
    let header_list = if pairs.is_empty() {
        None
    } else {
        Some(pairs.join(","))
    };
    (user_agent, header_list)
}

#[cfg(windows)]
mod win_loader {
    use super::*;
    use std::os::windows::ffi::OsStrExt;

    type HModule = *mut c_void;

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn LoadLibraryW(lp_lib_file_name: *const u16) -> HModule;
        fn GetProcAddress(h_module: HModule, lp_proc_name: *const c_char) -> *const c_void;
        fn FreeLibrary(h_lib_module: HModule) -> c_int;
        fn GetLastError() -> u32;
    }

    pub(super) struct DynamicLibrary {
        handle: HModule,
    }

    // SAFETY: HMODULE is an immutable process-wide handle safe to share/send.
    unsafe impl Send for DynamicLibrary {}
    unsafe impl Sync for DynamicLibrary {}

    impl DynamicLibrary {
        pub(super) fn load(path: &Path) -> Result<Self, LibmpvError> {
            let mut wide: Vec<u16> = path.as_os_str().encode_wide().collect();
            wide.push(0);
            let handle = unsafe { LoadLibraryW(wide.as_ptr()) };
            if handle.is_null() {
                let err = unsafe { GetLastError() };
                return Err(LibmpvError::LibraryNotFound(format!(
                    "{} (win32 error {err})",
                    path.display()
                )));
            }
            Ok(Self { handle })
        }

        pub(super) unsafe fn symbol<T: Copy>(&self, name: &str) -> Result<T, LibmpvError> {
            let c_name = CString::new(name)
                .map_err(|_| LibmpvError::InvalidArgument(name.to_string()))?;
            let ptr = unsafe { GetProcAddress(self.handle, c_name.as_ptr()) };
            if ptr.is_null() {
                return Err(LibmpvError::SymbolNotFound(name.to_string()));
            }
            Ok(unsafe { std::mem::transmute_copy::<*const c_void, T>(&ptr) })
        }
    }

    impl Drop for DynamicLibrary {
        fn drop(&mut self) {
            if !self.handle.is_null() {
                unsafe {
                    let _ = FreeLibrary(self.handle);
                }
                self.handle = ptr::null_mut();
            }
        }
    }
}

#[cfg(windows)]
struct LibmpvApi {
    _lib: win_loader::DynamicLibrary,
    client_api_version: unsafe extern "C" fn() -> u64,
    error_string: unsafe extern "C" fn(c_int) -> *const c_char,
    free: unsafe extern "C" fn(*mut c_void),
    create: unsafe extern "C" fn() -> *mut MpvHandle,
    initialize: unsafe extern "C" fn(*mut MpvHandle) -> c_int,
    terminate_destroy: unsafe extern "C" fn(*mut MpvHandle),
    set_option: unsafe extern "C" fn(*mut MpvHandle, *const c_char, c_int, *mut c_void) -> c_int,
    set_option_string: unsafe extern "C" fn(*mut MpvHandle, *const c_char, *const c_char) -> c_int,
    set_property: unsafe extern "C" fn(*mut MpvHandle, *const c_char, c_int, *mut c_void) -> c_int,
    set_property_string:
        unsafe extern "C" fn(*mut MpvHandle, *const c_char, *const c_char) -> c_int,
    get_property: unsafe extern "C" fn(*mut MpvHandle, *const c_char, c_int, *mut c_void) -> c_int,
    get_property_string: unsafe extern "C" fn(*mut MpvHandle, *const c_char) -> *mut c_char,
    command: unsafe extern "C" fn(*mut MpvHandle, *const *const c_char) -> c_int,
    wait_event: unsafe extern "C" fn(*mut MpvHandle, c_double) -> *const MpvEvent,
}

#[cfg(windows)]
impl LibmpvApi {
    fn load(explicit_path: Option<&Path>) -> Result<Self, LibmpvError> {
        let candidate = match explicit_path {
            Some(p) => p.to_path_buf(),
            None => discover_libmpv_library(None).unwrap_or_else(|| PathBuf::from("libmpv-2.dll")),
        };
        let lib = win_loader::DynamicLibrary::load(&candidate)?;
        unsafe {
            Ok(Self {
                client_api_version: lib.symbol("mpv_client_api_version")?,
                error_string: lib.symbol("mpv_error_string")?,
                free: lib.symbol("mpv_free")?,
                create: lib.symbol("mpv_create")?,
                initialize: lib.symbol("mpv_initialize")?,
                terminate_destroy: lib.symbol("mpv_terminate_destroy")?,
                set_option: lib.symbol("mpv_set_option")?,
                set_option_string: lib.symbol("mpv_set_option_string")?,
                set_property: lib.symbol("mpv_set_property")?,
                set_property_string: lib.symbol("mpv_set_property_string")?,
                get_property: lib.symbol("mpv_get_property")?,
                get_property_string: lib.symbol("mpv_get_property_string")?,
                command: lib.symbol("mpv_command")?,
                wait_event: lib.symbol("mpv_wait_event")?,
                _lib: lib,
            })
        }
    }

    fn check(&self, code: c_int) -> Result<(), LibmpvError> {
        if code >= 0 {
            return Ok(());
        }
        let msg = unsafe {
            let ptr = (self.error_string)(code);
            if ptr.is_null() {
                "unknown libmpv error".to_string()
            } else {
                CStr::from_ptr(ptr).to_string_lossy().into_owned()
            }
        };
        Err(LibmpvError::Mpv { code, message: msg })
    }
}

#[cfg(windows)]
pub struct LibmpvEngine {
    handle: *mut MpvHandle,
    api: Arc<LibmpvApi>,
    audio_only: bool,
}

// SAFETY: libmpv client API functions are documented thread-safe for concurrent use.
#[cfg(windows)]
unsafe impl Send for LibmpvEngine {}
#[cfg(windows)]
unsafe impl Sync for LibmpvEngine {}

#[cfg(windows)]
impl LibmpvEngine {
    pub fn new(config: &LibmpvConfig) -> Result<Self, LibmpvError> {
        let api = Arc::new(LibmpvApi::load(config.library_path.as_deref())?);
        let handle = unsafe { (api.create)() };
        if handle.is_null() {
            return Err(LibmpvError::CreateFailed);
        }
        let engine = Self {
            handle,
            api,
            audio_only: config.audio_only,
        };

        // Apply lean defaults before `mpv_initialize`.
        engine.set_option_string("config", "no")?;
        engine.set_option_string("load-scripts", "no")?;
        engine.set_option_string("osc", "no")?;
        engine.set_option_string("osd-level", "0")?;
        engine.set_option_string("ytdl", "no")?;
        engine.set_option_string("terminal", "no")?;
        engine.set_option_string("input-default-bindings", "no")?;
        engine.set_option_string("input-vo-keyboard", "no")?;
        engine.set_option_string("cache", "yes")?;
        let _ = engine.set_option_string("screenshot-format", "png");
        if config.audio_only {
            let _ = engine.set_option_string("gapless-audio", "yes");
        }
        engine.set_option_string("demuxer-max-bytes", &config.demuxer_max_bytes)?;
        engine.set_option_string("demuxer-max-back-bytes", &config.demuxer_max_back_bytes)?;
        if config.compact_video && !config.audio_only {
            for (key, value) in [
                ("cache-secs", "8"),
                ("demuxer-readahead-secs", "2"),
                ("stream-buffer-size", "256KiB"),
                ("cache-pause-initial", "no"),
                ("swapchain-depth", "1"),
                ("hwdec-extra-frames", "2"),
            ] {
                engine.set_option_string(key, value)?;
            }
        } else if config.limit_embedded_pool() {
            // Keep the codec's required reference surfaces plus four spare frames.
            // Older libmpv builds can fall back to their own pool size.
            let _ = engine.set_option_string("hwdec-extra-frames", "4");
        }
        engine.set_option_string("hwdec", &config.hwdec)?;
        engine.set_option_string(
            "keep-open",
            if config.keep_open { "yes" } else { "no" },
        )?;

        if config.audio_only {
            engine.set_option_string("vid", "no")?;
            engine.set_option_string("vo", "null")?;
        } else {
            engine.set_option_string("vo", &config.vo)?;
            if let Some(wid) = config.wid {
                engine.set_option_i64("wid", wid)?;
            }
        }

        if let Some(log_path) = &config.log_file {
            engine.set_option_string("log-file", &log_path.to_string_lossy())?;
        }

        let init_rc = unsafe { (engine.api.initialize)(engine.handle) };
        engine.api.check(init_rc)?;

        let _ = engine.set_volume(config.initial_volume);
        Ok(engine)
    }

    pub fn api_version(&self) -> u64 {
        unsafe { (self.api.client_api_version)() }
    }

    pub fn set_option_string(&self, name: &str, value: &str) -> Result<(), LibmpvError> {
        let c_name = cstring(name)?;
        let c_val = cstring(value)?;
        let rc = unsafe { (self.api.set_option_string)(self.handle, c_name.as_ptr(), c_val.as_ptr()) };
        self.api.check(rc)
    }

    pub fn set_option_i64(&self, name: &str, mut value: i64) -> Result<(), LibmpvError> {
        let c_name = cstring(name)?;
        let rc = unsafe {
            (self.api.set_option)(
                self.handle,
                c_name.as_ptr(),
                MPV_FORMAT_INT64,
                (&mut value as *mut i64).cast::<c_void>(),
            )
        };
        self.api.check(rc)
    }

    pub fn set_property_string(&self, name: &str, value: &str) -> Result<(), LibmpvError> {
        let c_name = cstring(name)?;
        let c_val = cstring(value)?;
        let rc =
            unsafe { (self.api.set_property_string)(self.handle, c_name.as_ptr(), c_val.as_ptr()) };
        self.api.check(rc)
    }

    pub fn set_property_bool(&self, name: &str, value: bool) -> Result<(), LibmpvError> {
        let c_name = cstring(name)?;
        let mut flag: c_int = if value { 1 } else { 0 };
        let rc = unsafe {
            (self.api.set_property)(
                self.handle,
                c_name.as_ptr(),
                MPV_FORMAT_FLAG,
                (&mut flag as *mut c_int).cast::<c_void>(),
            )
        };
        self.api.check(rc)
    }

    pub fn set_property_f64(&self, name: &str, mut value: f64) -> Result<(), LibmpvError> {
        let c_name = cstring(name)?;
        let rc = unsafe {
            (self.api.set_property)(
                self.handle,
                c_name.as_ptr(),
                MPV_FORMAT_DOUBLE,
                (&mut value as *mut f64).cast::<c_void>(),
            )
        };
        self.api.check(rc)
    }

    pub fn get_property_string(&self, name: &str) -> Option<String> {
        let c_name = cstring(name).ok()?;
        let ptr = unsafe { (self.api.get_property_string)(self.handle, c_name.as_ptr()) };
        if ptr.is_null() {
            return None;
        }
        let result = unsafe { CStr::from_ptr(ptr).to_string_lossy().into_owned() };
        unsafe { (self.api.free)(ptr.cast::<c_void>()) };
        Some(result)
    }

    pub fn get_property_f64(&self, name: &str) -> Option<f64> {
        let c_name = cstring(name).ok()?;
        let mut value: c_double = 0.0;
        let rc = unsafe {
            (self.api.get_property)(
                self.handle,
                c_name.as_ptr(),
                MPV_FORMAT_DOUBLE,
                (&mut value as *mut c_double).cast::<c_void>(),
            )
        };
        if rc >= 0 { Some(value) } else { None }
    }

    pub fn get_property_i64(&self, name: &str) -> Option<i64> {
        let c_name = cstring(name).ok()?;
        let mut value: i64 = 0;
        let rc = unsafe {
            (self.api.get_property)(
                self.handle,
                c_name.as_ptr(),
                MPV_FORMAT_INT64,
                (&mut value as *mut i64).cast::<c_void>(),
            )
        };
        if rc >= 0 { Some(value) } else { None }
    }

    pub fn get_property_bool(&self, name: &str) -> Option<bool> {
        let c_name = cstring(name).ok()?;
        let mut value: c_int = 0;
        let rc = unsafe {
            (self.api.get_property)(
                self.handle,
                c_name.as_ptr(),
                MPV_FORMAT_FLAG,
                (&mut value as *mut c_int).cast::<c_void>(),
            )
        };
        if rc >= 0 { Some(value != 0) } else { None }
    }

    pub fn command(&self, args: &[&str]) -> Result<(), LibmpvError> {
        let c_args: Vec<CString> = args
            .iter()
            .map(|a| cstring(a))
            .collect::<Result<Vec<_>, _>>()?;
        let mut ptrs: Vec<*const c_char> = c_args.iter().map(|s| s.as_ptr()).collect();
        ptrs.push(ptr::null());
        let rc = unsafe { (self.api.command)(self.handle, ptrs.as_ptr()) };
        self.api.check(rc)
    }

    pub fn load_url(
        &self,
        url: &str,
        audio_url: Option<&str>,
        headers: &HashMap<String, String>,
    ) -> Result<(), LibmpvError> {
        // A reused engine may switch between local downloads and network streams.
        // Let mpv handle disk read-ahead without forcing a second network cache.
        if !self.audio_only {
            self.set_property_string("cache", playback_cache_mode(url, audio_url))?;
        }
        let (ua, header_fields) = format_http_header_fields(headers);
        if let Some(ua) = ua {
            let _ = self.set_property_string("user-agent", &ua);
        }
        if let Some(fields) = header_fields {
            let _ = self.set_property_string("http-header-fields", &fields);
        } else {
            let _ = self.set_property_string("http-header-fields", "");
        }
        if let Some(audio) = audio_url.filter(|s| !s.trim().is_empty()) {
            self.set_property_string("audio-files", audio)?;
        } else {
            let _ = self.set_property_string("audio-files", "");
        }
        self.command(&["loadfile", url, "replace"])
    }

    pub fn set_pause(&self, paused: bool) -> Result<(), LibmpvError> {
        self.set_property_bool("pause", paused)
    }

    pub fn seek_absolute(&self, secs: f64) -> Result<(), LibmpvError> {
        let target = format!("{:.3}", secs.max(0.0));
        self.command(&["seek", &target, "absolute"])
    }

    pub fn set_volume(&self, volume: f64) -> Result<(), LibmpvError> {
        self.set_property_f64("volume", volume.clamp(0.0, 150.0))
    }

    pub fn set_mute(&self, muted: bool) -> Result<(), LibmpvError> {
        self.set_property_bool("mute", muted)
    }

    pub fn set_speed(&self, speed: f64) -> Result<(), LibmpvError> {
        self.set_property_f64("speed", speed.clamp(0.25, 4.0))
    }

    pub fn set_video_enabled(&self, enabled: bool) -> Result<(), LibmpvError> {
        self.set_property_string("vid", if enabled { "auto" } else { "no" })
    }

    pub fn stop(&self) -> Result<(), LibmpvError> {
        self.command(&["stop"])
    }

    pub fn snapshot(&self) -> LibmpvSnapshot {
        LibmpvSnapshot {
            position_secs: self.get_property_f64("time-pos").unwrap_or(0.0),
            duration_secs: self.get_property_f64("duration").unwrap_or(0.0),
            paused: self.get_property_bool("pause").unwrap_or(false),
            idle_active: self.get_property_bool("idle-active").unwrap_or(true),
            hwdec_current: self.get_property_string("hwdec-current").unwrap_or_default(),
            vo_configured: self.get_property_bool("vo-configured").unwrap_or(false),
            video_codec: self.get_property_string("video-codec").unwrap_or_default(),
            audio_codec: self.get_property_string("audio-codec-name").unwrap_or_default(),
            width: self.get_property_i64("video-params/w").unwrap_or(0),
            height: self.get_property_i64("video-params/h").unwrap_or(0),
            demuxer_cache_duration: self
                .get_property_f64("demuxer-cache-duration")
                .unwrap_or(0.0),
            demuxer_cache_bytes: self
                .get_property_i64("demuxer-cache-state/fw-bytes")
                .unwrap_or(0),
        }
    }

    pub fn poll_event(&self, timeout_secs: f64) -> LibmpvEvent {
        let ev_ptr = unsafe { (self.api.wait_event)(self.handle, timeout_secs) };
        if ev_ptr.is_null() {
            return LibmpvEvent::None;
        }
        let ev = unsafe { &*ev_ptr };
        match ev.event_id {
            MPV_EVENT_NONE => LibmpvEvent::None,
            MPV_EVENT_SHUTDOWN => LibmpvEvent::Shutdown,
            MPV_EVENT_START_FILE => LibmpvEvent::StartFile,
            MPV_EVENT_FILE_LOADED => LibmpvEvent::FileLoaded,
            MPV_EVENT_PLAYBACK_RESTART => LibmpvEvent::PlaybackRestart,
            MPV_EVENT_END_FILE => {
                if ev.data.is_null() {
                    LibmpvEvent::EndFile {
                        reason: -1,
                        error: 0,
                    }
                } else {
                    let end = unsafe { &*(ev.data as *const MpvEventEndFile) };
                    LibmpvEvent::EndFile {
                        reason: end.reason,
                        error: end.error,
                    }
                }
            }
            other => LibmpvEvent::Other(other),
        }
    }
}

#[cfg(windows)]
impl Drop for LibmpvEngine {
    fn drop(&mut self) {
        if !self.handle.is_null() {
            unsafe {
                (self.api.terminate_destroy)(self.handle);
            }
            self.handle = ptr::null_mut();
        }
    }
}

#[cfg(not(windows))]
pub struct LibmpvEngine;

#[cfg(not(windows))]
impl LibmpvEngine {
    pub fn new(_config: &LibmpvConfig) -> Result<Self, LibmpvError> {
        Err(LibmpvError::UnsupportedPlatform)
    }
}

/// Loopback-only HTTP/1.1 streaming proxy for in-process `libmpv`.
///
/// Handles YouTube `c=IOS` `Range` requirements (which return HTTP 403 when omitted)
/// and transparent 60s PO-token `yt-dlp` upgrades while streaming chunks directly
/// without buffering full files in RAM.
pub mod loopback_proxy {
    use std::collections::HashMap;
    use std::collections::hash_map::RandomState;
    use std::hash::{BuildHasher, Hasher};
    use std::net::SocketAddr;
    use std::time::{Duration, SystemTime, UNIX_EPOCH};

    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::{TcpListener, TcpStream};

    use crate::player::{PlayerManager, build_stream_proxy_client};

    const IOS_UA: &str =
        "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)";

    #[derive(Clone)]
    pub struct ProxyHandle {
        pub port: u16,
        pub token: String,
    }

    impl ProxyHandle {
        pub fn yt_stream_url(&self, vid: &str, itag: &str) -> String {
            format!(
                "http://127.0.0.1:{}/yt-stream?v={}&itag={}&token={}",
                self.port, vid, itag, self.token
            )
        }
    }

    fn make_token() -> String {
        let mut h = RandomState::new().build_hasher();
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        h.write_u128(nanos);
        h.write_u32(std::process::id());
        format!("{:016x}", h.finish())
    }

    pub async fn start(player: PlayerManager) -> Result<ProxyHandle, String> {
        let listener = TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
            .await
            .map_err(|e| format!("Failed to bind libmpv loopback proxy: {e}"))?;
        let port = listener
            .local_addr()
            .map_err(|e| format!("Failed to read proxy addr: {e}"))?
            .port();
        let token = make_token();
        let expected_token = token.clone();
        let client = build_stream_proxy_client().map_err(|e| e.to_string())?;

        tokio::spawn(async move {
            loop {
                let Ok((socket, _)) = listener.accept().await else {
                    break;
                };
                let player = player.clone();
                let client = client.clone();
                let expected_token = expected_token.clone();
                tokio::spawn(async move {
                    let _ = handle_conn(socket, player, client, &expected_token).await;
                });
            }
        });

        Ok(ProxyHandle { port, token })
    }

    fn parse_query(query: &str) -> HashMap<String, String> {
        let mut map = HashMap::new();
        for pair in query.split('&') {
            if let Some((k, v)) = pair.split_once('=') {
                map.insert(k.to_string(), v.to_string());
            }
        }
        map
    }

    async fn send_simple(socket: &mut TcpStream, status: &str, body: &str) {
        let resp = format!(
            "HTTP/1.1 {status}\r\nContent-Type: text/plain\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        let _ = socket.write_all(resp.as_bytes()).await;
    }

    fn parse_total_from_content_range(cr: &str) -> Option<u64> {
        let (_, total) = cr.rsplit_once('/')?;
        total.trim().parse::<u64>().ok()
    }

    pub(super) async fn fetch_upstream(
        client: &reqwest::Client,
        url: &str,
        client_range: Option<&str>,
        user_agent: Option<&str>,
    ) -> Result<reqwest::Response, reqwest::Error> {
        let is_ios = url.contains("/videoplayback") && url.contains("c=IOS");
        let mut req = client.get(url).header("Accept", "*/*");
        if is_ios {
            req = req.header("User-Agent", IOS_UA);
        } else if let Some(ua) = user_agent.map(str::trim).filter(|s| !s.is_empty()) {
            req = req.header("User-Agent", ua);
        }
        if let Some(r) = client_range {
            req = req.header("Range", r);
        } else if is_ios {
            // YouTube c=IOS returns HTTP 403 when Range is omitted.
            req = req.header("Range", "bytes=0-");
        }
        req.send().await
    }

    async fn handle_conn(
        mut socket: TcpStream,
        player: PlayerManager,
        client: reqwest::Client,
        expected_token: &str,
    ) -> Result<(), String> {
        let mut buf = Vec::with_capacity(2048);
        let mut tmp = [0u8; 1024];
        loop {
            let n = socket.read(&mut tmp).await.map_err(|e| e.to_string())?;
            if n == 0 {
                return Ok(());
            }
            buf.extend_from_slice(&tmp[..n]);
            if buf.windows(4).any(|w| w == b"\r\n\r\n") || buf.len() > 16384 {
                break;
            }
        }
        let header_text = String::from_utf8_lossy(&buf);
        let mut lines = header_text.split("\r\n");
        let req_line = lines.next().unwrap_or("");
        let mut parts = req_line.split_whitespace();
        let method = parts.next().unwrap_or("");
        let target = parts.next().unwrap_or("");
        if method != "GET" && method != "HEAD" {
            send_simple(&mut socket, "405 Method Not Allowed", "method not allowed").await;
            return Ok(());
        }

        let (path, query) = target.split_once('?').unwrap_or((target, ""));
        if path != "/yt-stream" {
            send_simple(&mut socket, "404 Not Found", "not found").await;
            return Ok(());
        }
        let params = parse_query(query);
        if params.get("token").map(String::as_str) != Some(expected_token) {
            send_simple(&mut socket, "403 Forbidden", "forbidden").await;
            return Ok(());
        }
        let Some(vid) = params.get("v").filter(|s| !s.is_empty()) else {
            send_simple(&mut socket, "400 Bad Request", "missing v").await;
            return Ok(());
        };
        let Some(itag) = params.get("itag").filter(|s| !s.is_empty()) else {
            send_simple(&mut socket, "400 Bad Request", "missing itag").await;
            return Ok(());
        };

        let mut client_range: Option<String> = None;
        for line in lines {
            if line.is_empty() {
                break;
            }
            if let Some((k, v)) = line.split_once(':')
                && k.trim().eq_ignore_ascii_case("range")
            {
                let val = v.trim();
                if !val.is_empty() {
                    client_range = Some(val.to_string());
                }
            }
        }

        let watch_url = format!("https://www.youtube.com/watch?v={vid}");
        let mut entry = player.resolve_yt_stream_entry(vid, itag);
        if entry.is_none() {
            let _ = player.ensure_yt_stream_upgraded(vid, &watch_url).await;
            entry = player.resolve_yt_stream_entry(vid, itag);
        }
        let Some(mut entry) = entry else {
            send_simple(&mut socket, "404 Not Found", "stream entry not found").await;
            return Ok(());
        };

        if method == "GET" && params.get("p8").is_some_and(|v| v == "1")
            && let Some(total) = entry.content_length
            && super::p8_range::relay(&mut socket, &player, &client, vid, itag, client_range.as_deref(), total).await?
        {
            return Ok(());
        }
        let mut resp = fetch_upstream(
            &client,
            &entry.url,
            client_range.as_deref(),
            entry.user_agent.as_deref(),
        )
        .await
        .map_err(|e| e.to_string())?;

        if matches!(resp.status().as_u16(), 403 | 410) {
            if entry.can_refresh_on_403() {
                if player.ensure_yt_stream_upgraded(vid, &watch_url).await.is_ok()
                    && let Some(upgraded) = player.resolve_yt_stream_entry(vid, itag)
                    && upgraded.url != entry.url
                {
                    entry = upgraded;
                    resp = fetch_upstream(
                        &client,
                        &entry.url,
                        client_range.as_deref(),
                        entry.user_agent.as_deref(),
                    )
                    .await
                    .map_err(|e| e.to_string())?;
                }
            } else if entry.upgraded && !entry.len_mismatch {
                tokio::time::sleep(Duration::from_millis(350)).await;
                resp = fetch_upstream(
                    &client,
                    &entry.url,
                    client_range.as_deref(),
                    entry.user_agent.as_deref(),
                )
                .await
                .map_err(|e| e.to_string())?;
            }
        }

        let upstream_status = resp.status();
        let ct = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("application/octet-stream")
            .to_string();
        let cr = resp
            .headers()
            .get(reqwest::header::CONTENT_RANGE)
            .and_then(|v| v.to_str().ok())
            .map(ToOwned::to_owned);
        let cl = resp
            .headers()
            .get(reqwest::header::CONTENT_LENGTH)
            .and_then(|v| v.to_str().ok())
            .map(ToOwned::to_owned);

        // If the client didn't ask for Range but we sent `Range: bytes=0-` for c=IOS,
        // translate a full-file 206 into 200 OK so libcurl/ffmpeg sees a standard response.
        let translate_206_to_200 = client_range.is_none()
            && upstream_status.as_u16() == 206
            && cr.as_deref().is_some_and(|h| h.starts_with("bytes 0-"));

        let mut head = String::with_capacity(256);
        if translate_206_to_200 {
            head.push_str("HTTP/1.1 200 OK\r\n");
            if let Some(total) = cr.as_deref().and_then(parse_total_from_content_range) {
                head.push_str(&format!("Content-Length: {total}\r\n"));
            } else if let Some(len) = cl.as_deref() {
                head.push_str(&format!("Content-Length: {len}\r\n"));
            }
        } else {
            let reason = upstream_status.canonical_reason().unwrap_or("OK");
            head.push_str(&format!("HTTP/1.1 {} {reason}\r\n", upstream_status.as_u16()));
            if let Some(len) = cl.as_deref() {
                head.push_str(&format!("Content-Length: {len}\r\n"));
            }
            if let Some(range_val) = cr.as_deref() {
                head.push_str(&format!("Content-Range: {range_val}\r\n"));
            }
        }
        head.push_str(&format!("Content-Type: {ct}\r\n"));
        head.push_str("Accept-Ranges: bytes\r\n");
        head.push_str("Connection: close\r\n\r\n");

        socket
            .write_all(head.as_bytes())
            .await
            .map_err(|e| e.to_string())?;

        if method == "HEAD" {
            return Ok(());
        }

        while let Some(chunk) = resp.chunk().await.map_err(|e| e.to_string())? {
            if socket.write_all(&chunk).await.is_err() {
                break;
            }
        }
        Ok(())
    }
}

#[cfg(any(windows, test))]
fn playback_cache_mode(url: &str, audio_url: Option<&str>) -> &'static str {
    let disk_path = |path: &str| {
        Path::new(path).is_absolute() && !path.starts_with(r"\\") && !path.starts_with("//")
    };
    if disk_path(url) && audio_url.is_none_or(|s| s.is_empty() || disk_path(s)) {
        "auto"
    } else {
        "yes"
    }
}

fn cstring(value: &str) -> Result<CString, LibmpvError> {
    CString::new(value).map_err(|_| LibmpvError::InvalidArgument(value.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extra_surface_limit_only_applies_to_standard_embedded_video() {
        let mut cfg = LibmpvConfig {
            vo: "gpu-next".into(),
            ..Default::default()
        };
        assert!(!cfg.limit_embedded_pool());
        cfg.wid = Some(1);
        assert_eq!(cfg.limit_embedded_pool(), cfg!(windows));
        cfg.compact_video = true;
        assert!(!cfg.limit_embedded_pool());
        cfg.compact_video = false;
        cfg.audio_only = true;
        assert!(!cfg.limit_embedded_pool());
        cfg.audio_only = false;
        cfg.vo = "gpu".into();
        assert!(!cfg.limit_embedded_pool());
        cfg.vo = "gpu-next".into();
        cfg.hwdec = "no".into();
        assert!(!cfg.limit_embedded_pool());
    }

    #[test]
    fn forced_cache_is_reserved_for_streams_and_unknown_sources() {
        let file = env!("CARGO_MANIFEST_DIR");
        assert_eq!(playback_cache_mode(file, None), "auto");
        assert_eq!(playback_cache_mode(file, Some(file)), "auto");
        assert_eq!(playback_cache_mode(file, Some("https://example.org/a")), "yes");
        for url in [
            "http://127.0.0.1/stream",
            "https://example.org/v",
            r"\\server\share\v",
            "//server/share",
            "relative.mp4",
        ] {
            assert_eq!(playback_cache_mode(url, None), "yes");
        }
    }

    #[test]
    fn missing_library_returns_clean_error() {
        let cfg = LibmpvConfig {
            library_path: Some(PathBuf::from(
                r"Z:\definitely-nonexistent-playzi-dir\libmpv-2.dll",
            )),
            ..Default::default()
        };
        let err = LibmpvEngine::new(&cfg).err().expect("missing dll must fail");
        match err {
            LibmpvError::LibraryNotFound(_) | LibmpvError::UnsupportedPlatform => {}
            other => panic!("unexpected error variant: {other:?}"),
        }
    }

    #[test]
    fn formats_http_headers_and_splits_user_agent() {
        let mut headers = HashMap::new();
        headers.insert("User-Agent".into(), "PlayziTest/1.0".into());
        headers.insert("Referer".into(), "https://www.youtube.com/".into());
        headers.insert("Origin".into(), "https://www.youtube.com".into());
        let (ua, fields) = format_http_header_fields(&headers);
        assert_eq!(ua.as_deref(), Some("PlayziTest/1.0"));
        assert_eq!(
            fields.as_deref(),
            Some("Origin: https://www.youtube.com,Referer: https://www.youtube.com/")
        );
    }

    #[cfg(windows)]
    #[test]
    fn loads_local_dev_libmpv_if_present() {
        let dev_dll = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("..")
            .join("target")
            .join("libmpv")
            .join("libmpv-2.dll");
        if !dev_dll.is_file() {
            return;
        }
        let cfg = LibmpvConfig {
            library_path: Some(dev_dll),
            audio_only: true,
            ..Default::default()
        };
        let engine = LibmpvEngine::new(&cfg).expect("libmpv-2.dll should initialize");
        assert!(engine.api_version() > 0);
        let snap = engine.snapshot();
        assert!(snap.idle_active);
        for mode in ["auto", "yes"] {
            engine.set_property_string("cache", mode).unwrap();
            assert_eq!(engine.get_property_string("cache").as_deref(), Some(mode));
        }
    }
}

#[cfg(windows)]
#[path = "mpv_controls.rs"]
pub mod controls;

#[path = "p8_range.rs"]
mod p8_range;
