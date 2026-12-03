use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

const SPONSORBLOCK_API_BASE: &str = "https://sponsor.ajay.app/api/skipSegments";
const CACHE_TTL: Duration = Duration::from_secs(30 * 60);
const MAX_CACHE_ENTRIES: usize = 300;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SponsorSegment {
    pub uuid: String,
    pub category: String,
    pub start_secs: f64,
    pub end_secs: f64,
    pub action_type: String,
}

#[derive(Debug, Clone)]
struct CachedSegments {
    segments: Vec<SponsorSegment>,
    fetched_at: Instant,
}

#[derive(Debug, Clone)]
pub struct SponsorBlockClient {
    client: reqwest::Client,
    cache: Arc<Mutex<HashMap<String, CachedSegments>>>,
}

impl SponsorBlockClient {
    pub fn new() -> Self {
        let client = reqwest::Client::builder()
            .user_agent("PlayziDesktop/1.3 (SponsorBlock)")
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(6))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self {
            client,
            cache: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub fn hash_prefix(video_id: &str) -> String {
        let mut hasher = Sha256::new();
        hasher.update(video_id.as_bytes());
        let hex = format!("{:x}", hasher.finalize());
        hex.chars().take(4).collect()
    }

    pub async fn fetch_segments(
        &self,
        video_id: &str,
        categories: &[String],
    ) -> Vec<SponsorSegment> {
        let vid = video_id.trim();
        if vid.len() < 8 || vid.len() > 20 || !vid.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
            return Vec::new();
        }

        if let Some(cached) = self.get_cached(vid) {
            return filter_by_categories(&cached, categories);
        }

        let prefix = Self::hash_prefix(vid);
        let url = format!(
            "{SPONSORBLOCK_API_BASE}/{prefix}?categories=[\"sponsor\",\"selfpromo\",\"interaction\",\"intro\",\"outro\",\"preview\",\"music_offtopic\",\"filler\"]"
        );

        let segments = match self.client.get(&url).send().await {
            Ok(resp) if resp.status().is_success() => {
                match resp.text().await {
                    Ok(body) => parse_hashed_response(&body, vid),
                    Err(_) => Vec::new(),
                }
            }
            _ => Vec::new(),
        };

        self.put_cached(vid, segments.clone());
        filter_by_categories(&segments, categories)
    }

    fn get_cached(&self, video_id: &str) -> Option<Vec<SponsorSegment>> {
        let guard = self.cache.lock().ok()?;
        let entry = guard.get(video_id)?;
        if entry.fetched_at.elapsed() < CACHE_TTL {
            Some(entry.segments.clone())
        } else {
            None
        }
    }

    fn put_cached(&self, video_id: &str, segments: Vec<SponsorSegment>) {
        if let Ok(mut guard) = self.cache.lock() {
            if guard.len() >= MAX_CACHE_ENTRIES {
                guard.retain(|_, v| v.fetched_at.elapsed() < CACHE_TTL);
                if guard.len() >= MAX_CACHE_ENTRIES {
                    guard.clear();
                }
            }
            guard.insert(
                video_id.to_string(),
                CachedSegments {
                    segments,
                    fetched_at: Instant::now(),
                },
            );
        }
    }
}

impl Default for SponsorBlockClient {
    fn default() -> Self {
        Self::new()
    }
}

fn filter_by_categories(segments: &[SponsorSegment], categories: &[String]) -> Vec<SponsorSegment> {
    if categories.is_empty() {
        return segments.to_vec();
    }
    segments
        .iter()
        .filter(|s| categories.iter().any(|c| c.eq_ignore_ascii_case(&s.category)))
        .cloned()
        .collect()
}

#[derive(Deserialize)]
struct RawHashedVideo {
    #[serde(rename = "videoID")]
    video_id: String,
    #[serde(default)]
    segments: Vec<RawSegment>,
}

#[derive(Deserialize)]
struct RawSegment {
    #[serde(default)]
    category: String,
    #[serde(default, rename = "actionType")]
    action_type: String,
    #[serde(default)]
    segment: Vec<f64>,
    #[serde(default, rename = "UUID")]
    uuid: String,
}

pub fn parse_hashed_response(body: &str, target_video_id: &str) -> Vec<SponsorSegment> {
    let Ok(videos) = serde_json::from_str::<Vec<RawHashedVideo>>(body) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for v in videos {
        if v.video_id != target_video_id {
            continue;
        }
        for seg in v.segments {
            if seg.segment.len() < 2 {
                continue;
            }
            let start = seg.segment[0];
            let end = seg.segment[1];
            if !start.is_finite() || !end.is_finite() || end <= start {
                continue;
            }
            if !seg.action_type.is_empty() && seg.action_type != "skip" {
                continue;
            }
            out.push(SponsorSegment {
                uuid: seg.uuid,
                category: seg.category,
                start_secs: start,
                end_secs: end,
                action_type: if seg.action_type.is_empty() {
                    "skip".to_string()
                } else {
                    seg.action_type
                },
            });
        }
    }
    out.sort_by(|a, b| a.start_secs.total_cmp(&b.start_secs));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hash_prefix_is_4_hex_chars() {
        let prefix = SponsorBlockClient::hash_prefix("dQw4w9WgXcQ");
        assert_eq!(prefix.len(), 4);
        assert!(prefix.chars().all(|c| c.is_ascii_hexdigit()));
    }

    #[test]
    fn parse_hashed_response_filters_target_and_sorts() {
        let raw = r#"[
            {"videoID":"other123456","segments":[{"category":"sponsor","actionType":"skip","segment":[10.0,20.0],"UUID":"u0"}]},
            {"videoID":"dQw4w9WgXcQ","segments":[
                {"category":"outro","actionType":"skip","segment":[180.0,210.0],"UUID":"u2"},
                {"category":"sponsor","actionType":"skip","segment":[15.5,42.0],"UUID":"u1"},
                {"category":"poi_highlight","actionType":"poi","segment":[50.0,50.0],"UUID":"u3"}
            ]}
        ]"#;
        let segs = parse_hashed_response(raw, "dQw4w9WgXcQ");
        assert_eq!(segs.len(), 2);
        assert_eq!(segs[0].category, "sponsor");
        assert_eq!(segs[0].start_secs, 15.5);
        assert_eq!(segs[1].category, "outro");
    }
}
