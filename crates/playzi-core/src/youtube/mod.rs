use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use chrono::Local;
use regex::Regex;
use reqwest::header::{HeaderMap, HeaderValue, ORIGIN, REFERER, USER_AGENT};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::sync::Semaphore;
use uuid::Uuid;

use crate::cookies::CookieJar;
use crate::error::{CoreError, Result};
use crate::state::StateStore;

pub const DEFAULT_YT_BASE_URL: &str = "https://www.youtube.com";
const DEFAULT_WEB_CLIENT_VERSION: &str = "2.20260401.00.00";
const DEFAULT_USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0 Safari/537.36";

const SEARCH_CACHE_TTL: Duration = Duration::from_secs(300);
const SEARCH_CACHE_MAX: usize = 50;
const BROWSE_CACHE_TTL: Duration = Duration::from_secs(600);
const BROWSE_CACHE_MAX: usize = 80;

pub const SUPPORTED_CHANNEL_TABS: &[&str] = &["videos", "shorts", "streams", "playlists", "releases"];


mod cache;
mod client;
mod details;
mod parsers;
mod types;
#[cfg(test)]
mod tests;

use self::cache::*;
use self::details::*;
use self::parsers::*;
use self::types::*;

pub use self::client::YouTubeClient;
pub use self::details::{
    CaptionCue, build_timedtext_vtt_url, parse_caption_tracks, parse_chapters_from_description,
    parse_comments_response, parse_storyboard_spec, parse_vtt_cues, select_best_caption_track,
    recent_caption_window, slice_caption_window,
};
pub use self::parsers::{
    channel_videos_url, extract_playlist_id_from_url, extract_seed_video_from_playlist_id,
    extract_video_id, format_duration, is_youtube_url, parse_duration_text, resolve_channel_base,
};
pub(crate) use self::parsers::{last_thumbnail_url, text_from_node, walk_renderers};
pub use self::types::{
    CaptionTrack, ChannelBrowseResult, CommentSortOption, CommentsPage, MediaItem,
    StoryboardSpec, SubscribedChannel, SubscriptionSyncResult, TranslationLanguage,
    VideoChapter, VideoComment, VideoDetails, YouTubeSearchPage,
};

pub fn list_channels(store: &StateStore) -> Result<Vec<Value>> {
    Ok(store.read()?.channels)
}

pub fn list_feed(store: &StateStore) -> Result<Vec<Value>> {
    Ok(store.read()?.feed)
}

pub fn delete_channel(store: &StateStore, channel_id: &str) -> Result<()> {
    store.update(|s| {
        s.channels
            .retain(|c| c.get("id").and_then(Value::as_str) != Some(channel_id));
        s.feed
            .retain(|f| f.get("sourceChannelId").and_then(Value::as_str) != Some(channel_id));
        Ok(())
    })?;
    Ok(())
}
