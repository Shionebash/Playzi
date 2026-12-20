use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::{Child, Command as StdCommand, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::process::Command as TokioCommand;
use tokio::sync::{Semaphore, broadcast};
use url::Url;
use uuid::Uuid;

use crate::config::ConfigStore;
use crate::cookies::CookieStore;
use crate::error::{CoreError, Result};
use crate::history::add_history_event;
use crate::state::StateStore;
use crate::youtube::{extract_video_id, format_duration, is_youtube_url};
use crate::yt_worker::YtWorkerClient;

pub mod advanced;
mod external;
mod innertube;
pub mod libmpv;
mod manager;
mod proxy;
mod selection;
mod types;
#[cfg(test)]
mod tests;

use self::external::*;
use self::innertube::*;
use self::proxy::*;
use self::selection::*;
use self::types::*;

pub use self::external::{
    binary_exists, build_ipc_endpoint, build_mpv_ipc_command, build_player_args, build_vlc_args,
    discover_ffmpeg_binary, discover_ytdlp_binary, resolve_js_runtime, resolve_player_binary,
    send_mpv_ipc_json, validate_http_url, validate_play_target, validate_play_target_in_roots,
};
pub use self::innertube::{
    parse_loudness_db_from_html, parse_ytdlp_info_json, parse_ytdlp_playlist_json,
};
pub use self::manager::PlayerManager;
pub use self::proxy::{
    HlsMasterMeta, ProxiedStreamResponse, ProxyMetricsSnapshot, build_dash_audio_mpd_manifest,
    build_dash_audio_mpd_manifest_for_video, build_dash_mpd_manifest,
    build_dash_mpd_manifest_for_video, build_hls_master_playlist,
    build_hls_master_playlist_with_meta, build_stream_proxy_client,
    cancel_inflight_proxy_requests, fetch_proxied_stream, fetch_proxied_stream_with_ua,
    proxy_metrics_snapshot, rewrite_m3u8_playlist,
};
pub(crate) use self::selection::is_dash_format;
pub(crate) use self::types::CachedRawVideo;
pub use self::selection::{extract_url_expire, format_selector, quality_to_height};
pub use self::types::{
    AudioTrack, PlayRequest, PlayResponse, PlaybackState, PlayerBackend, PlayerCapabilities,
    PlayerControlCommand, PlayerEvent, PlaylistItem, ResolvedStreamInfo, StreamFormat,
};
