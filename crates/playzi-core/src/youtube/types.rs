use super::*;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MediaItem {
    pub id: String,
    pub url: String,
    pub title: String,
    pub channel: String,
    pub channel_url: Option<String>,
    pub duration: Option<u64>,
    pub duration_text: String,
    pub thumbnail: Option<String>,
    pub view_count: Option<u64>,
    pub live: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub members_only: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub watched_percent: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub published_time_text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description_snippet: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct YouTubeSearchPage {
    pub items: Vec<MediaItem>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_continuation: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChannelBrowseResult {
    pub name: String,
    pub url: String,
    pub channel_id: String,
    pub handle: String,
    pub avatar: String,
    pub subscriber_count: Option<u64>,
    pub tab: String,
    pub page: usize,
    pub page_size: usize,
    pub has_more: bool,
    pub items: Vec<MediaItem>,
    pub tab_error: String,
    pub already_followed: bool,
    pub followed_channel_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SubscribedChannel {
    pub channel_id: String,
    pub name: String,
    pub url: String,
    pub handle: String,
    pub thumbnail: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subscriber_count: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubscriptionSyncResult {
    pub authenticated: bool,
    pub synced_count: usize,
    pub added_count: usize,
    pub updated_count: usize,
    pub removed_count: usize,
    pub total_channels: usize,
    pub feed_count: usize,
    pub last_sync: String,
}


#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VideoChapter {
    pub title: String,
    pub start_time: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub end_time: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CaptionTrack {
    pub base_url: String,
    pub language_code: String,
    pub name: String,
    pub is_auto: bool,
    pub is_translatable: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TranslationLanguage {
    pub language_code: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StoryboardSpec {
    pub template_url: String,
    pub frame_width: u32,
    pub frame_height: u32,
    pub frame_count: u32,
    pub cols: u32,
    pub rows: u32,
    pub interval_ms: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CommentSortOption {
    pub label: String,
    pub continuation: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoDetails {
    pub video_id: String,
    pub description: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub publish_date: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub publish_date_text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub relative_date_text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub view_count: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub view_count_text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub like_count_text: Option<String>,
    pub chapters: Vec<VideoChapter>,
    pub caption_tracks: Vec<CaptionTrack>,
    pub translation_languages: Vec<TranslationLanguage>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub storyboard: Option<StoryboardSpec>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub comments_continuation: Option<String>,
    pub comments_sort_options: Vec<CommentSortOption>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct VideoComment {
    pub id: String,
    pub author: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub author_avatar: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub author_channel_url: Option<String>,
    pub is_channel_owner: bool,
    pub is_pinned: bool,
    pub is_hearted: bool,
    pub published_time_text: String,
    pub text: String,
    pub like_count_text: String,
    pub reply_count: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub replies_continuation: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CommentsPage {
    pub comments: Vec<VideoComment>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next_continuation: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_count_text: Option<String>,
}

#[derive(Debug, Clone)]
pub(super) struct PlaybackTrackingUrls {
    pub(super) playback_url: Option<String>,
    pub(super) watchtime_url: Option<String>,
    pub(super) length_seconds: Option<f64>,
}

