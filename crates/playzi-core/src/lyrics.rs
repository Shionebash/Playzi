use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

const LRCLIB_BASE: &str = "https://lrclib.net/api";
const MAX_MEM_CACHE: usize = 200;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LyricLine {
    pub time_secs: f64,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LyricsResult {
    pub found: bool,
    pub synced: bool,
    pub lines: Vec<LyricLine>,
    pub plain_lyrics: Option<String>,
    pub track_name: String,
    pub artist_name: String,
    pub source: String,
}

impl LyricsResult {
    pub fn not_found() -> Self {
        Self {
            found: false,
            synced: false,
            lines: Vec::new(),
            plain_lyrics: None,
            track_name: String::new(),
            artist_name: String::new(),
            source: "lrclib".to_string(),
        }
    }
}

#[derive(Debug, Clone)]
pub struct LyricsClient {
    client: reqwest::Client,
    cache_dir: PathBuf,
    mem_cache: Arc<Mutex<HashMap<String, LyricsResult>>>,
}

impl LyricsClient {
    pub fn new(cache_dir: impl AsRef<Path>) -> Self {
        let client = reqwest::Client::builder()
            .user_agent("PlayziDesktop/1.3 (https://github.com/playzi)")
            .connect_timeout(Duration::from_secs(6))
            .timeout(Duration::from_secs(8))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self {
            client,
            cache_dir: cache_dir.as_ref().to_path_buf(),
            mem_cache: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub async fn fetch_lyrics(
        &self,
        raw_title: &str,
        raw_artist: &str,
        duration_secs: Option<f64>,
    ) -> LyricsResult {
        self.fetch_lyrics_with_options(raw_title, raw_artist, duration_secs, false)
            .await
    }

    pub async fn fetch_lyrics_with_options(
        &self,
        raw_title: &str,
        raw_artist: &str,
        duration_secs: Option<f64>,
        offline_only: bool,
    ) -> LyricsResult {
        let (clean_artist, clean_title) = clean_track_query(raw_title, raw_artist);
        if clean_title.is_empty() {
            return LyricsResult::not_found();
        }

        let cache_key = cache_key_for(&clean_artist, &clean_title);
        if let Some(hit) = self.read_cache(&cache_key) {
            return hit;
        }
        if offline_only {
            return LyricsResult::not_found();
        }

        // 1) Try exact /api/get when artist & title are available
        if !clean_artist.is_empty() {
            let mut params = vec![
                ("track_name", clean_title.clone()),
                ("artist_name", clean_artist.clone()),
            ];
            if let Some(d) = duration_secs.filter(|d| d.is_finite() && *d > 5.0) {
                params.push(("duration", (d.round() as u64).to_string()));
            }
            if let Ok(resp) = self
                .client
                .get(format!("{LRCLIB_BASE}/get"))
                .query(&params)
                .send()
                .await
                && resp.status().is_success()
                && let Ok(item) = resp.json::<LrcLibItem>().await
            {
                let parsed = item.into_result();
                if parsed.found {
                    self.write_cache(&cache_key, &parsed);
                    return parsed;
                }
            }
        }

        // 2) Fallback to /api/search
        let q = if clean_artist.is_empty() {
            clean_title.clone()
        } else {
            format!("{clean_artist} {clean_title}")
        };
        if let Ok(resp) = self
            .client
            .get(format!("{LRCLIB_BASE}/search"))
            .query(&[("q", q)])
            .send()
            .await
            && resp.status().is_success()
            && let Ok(items) = resp.json::<Vec<LrcLibItem>>().await
        {
            if let Some(best) = pick_best_lrclib_match(items, duration_secs) {
                let parsed = best.into_result();
                if parsed.found {
                    self.write_cache(&cache_key, &parsed);
                    return parsed;
                }
            }
        }

        let miss = LyricsResult::not_found();
        self.write_cache(&cache_key, &miss);
        miss
    }

    fn read_cache(&self, key: &str) -> Option<LyricsResult> {
        if let Ok(guard) = self.mem_cache.lock()
            && let Some(hit) = guard.get(key)
        {
            return Some(hit.clone());
        }
        let path = self.cache_dir.join(format!("{key}.json"));
        let raw = fs::read_to_string(&path).ok()?;
        let parsed: LyricsResult = serde_json::from_str(&raw).ok()?;
        if let Ok(mut guard) = self.mem_cache.lock() {
            if guard.len() >= MAX_MEM_CACHE {
                guard.clear();
            }
            guard.insert(key.to_string(), parsed.clone());
        }
        Some(parsed)
    }

    fn write_cache(&self, key: &str, result: &LyricsResult) {
        if let Ok(mut guard) = self.mem_cache.lock() {
            if guard.len() >= MAX_MEM_CACHE {
                guard.clear();
            }
            guard.insert(key.to_string(), result.clone());
        }
        if result.found {
            let _ = fs::create_dir_all(&self.cache_dir);
            let path = self.cache_dir.join(format!("{key}.json"));
            if let Ok(json) = serde_json::to_string(result) {
                let _ = fs::write(path, json);
            }
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LrcLibItem {
    #[serde(default)]
    track_name: String,
    #[serde(default)]
    artist_name: String,
    #[serde(default)]
    duration: Option<f64>,
    #[serde(default)]
    synced_lyrics: Option<String>,
    #[serde(default)]
    plain_lyrics: Option<String>,
}

impl LrcLibItem {
    fn into_result(self) -> LyricsResult {
        let lines = self
            .synced_lyrics
            .as_deref()
            .map(parse_lrc)
            .unwrap_or_default();
        let synced = !lines.is_empty();
        let plain = self
            .plain_lyrics
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let found = synced || plain.is_some();
        LyricsResult {
            found,
            synced,
            lines,
            plain_lyrics: plain,
            track_name: self.track_name,
            artist_name: self.artist_name,
            source: "lrclib".to_string(),
        }
    }
}

fn pick_best_lrclib_match(
    items: Vec<LrcLibItem>,
    target_duration: Option<f64>,
) -> Option<LrcLibItem> {
    items.into_iter().max_by_key(|item| {
        let mut score: i64 = 0;
        if item
            .synced_lyrics
            .as_deref()
            .is_some_and(|s| !s.trim().is_empty())
        {
            score += 1000;
        } else if item
            .plain_lyrics
            .as_deref()
            .is_some_and(|s| !s.trim().is_empty())
        {
            score += 200;
        }
        if let (Some(td), Some(id)) = (target_duration, item.duration) {
            let diff = (td - id).abs();
            if diff <= 3.0 {
                score += 500;
            } else if diff <= 10.0 {
                score += 200;
            } else {
                score -= (diff as i64).min(400);
            }
        }
        score
    })
}

fn cache_key_for(artist: &str, title: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(artist.to_ascii_lowercase().as_bytes());
    hasher.update(b"|");
    hasher.update(title.to_ascii_lowercase().as_bytes());
    format!("{:x}", hasher.finalize())
}

/// Cleans YouTube video/song titles and channel names to improve LRCLIB match rates.
pub fn clean_track_query(raw_title: &str, raw_artist: &str) -> (String, String) {
    let mut artist = raw_artist.trim().to_string();
    for suffix in [" - Topic", " - Tema", " VEVO", "VEVO", " Official"] {
        if let Some(stripped) = artist.strip_suffix(suffix) {
            artist = stripped.trim().to_string();
        }
    }
    if artist.eq_ignore_ascii_case("YouTube") || artist.eq_ignore_ascii_case("Local") {
        artist.clear();
    }

    let mut title = strip_bracketed_noise(raw_title.trim());

    // If title looks like "Artist - Track", split it
    if let Some((left, right)) = title.split_once(" - ") {
        let l = left.trim();
        let r = right.trim();
        if !l.is_empty() && !r.is_empty() {
            if artist.is_empty() || l.to_ascii_lowercase().contains(&artist.to_ascii_lowercase()) {
                artist = l.to_string();
            }
            title = r.to_string();
        }
    }

    title = strip_bracketed_noise(&title);
    (artist.trim().to_string(), title.trim().to_string())
}

fn strip_bracketed_noise(input: &str) -> String {
    let noise_words = [
        "official", "video", "audio", "lyric", "lyrics", "hd", "4k", "mv", "visualizer",
        "live", "remaster", "remastered", "explicit", "clean", "feat.", "ft.", "prod.",
    ];
    let mut out = String::with_capacity(input.len());
    let chars: Vec<char> = input.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let ch = chars[i];
        if ch == '(' || ch == '[' || ch == '【' {
            let close = match ch {
                '(' => ')',
                '[' => ']',
                _ => '】',
            };
            if let Some(rel_end) = chars[i + 1..].iter().position(|&c| c == close) {
                let inner: String = chars[i + 1..i + 1 + rel_end].iter().collect();
                let lower = inner.to_ascii_lowercase();
                if noise_words.iter().any(|w| lower.contains(w)) {
                    i += rel_end + 2;
                    continue;
                }
            }
        }
        out.push(ch);
        i += 1;
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Parses standard LRC timestamps (`[mm:ss.xx]` or `[mm:ss.xxx]`) into sorted `LyricLine`s.
pub fn parse_lrc(lrc: &str) -> Vec<LyricLine> {
    let mut lines = Vec::new();
    for raw_line in lrc.lines() {
        let mut rest = raw_line.trim();
        let mut timestamps = Vec::new();
        while rest.starts_with('[') {
            let Some(end_idx) = rest.find(']') else {
                break;
            };
            let tag = &rest[1..end_idx];
            if let Some(secs) = parse_lrc_timestamp(tag) {
                timestamps.push(secs);
                rest = rest[end_idx + 1..].trim_start();
            } else {
                break;
            }
        }
        let text = rest.trim().to_string();
        for time_secs in timestamps {
            lines.push(LyricLine {
                time_secs,
                text: text.clone(),
            });
        }
    }
    lines.sort_by(|a, b| a.time_secs.total_cmp(&b.time_secs));
    lines
}

fn parse_lrc_timestamp(tag: &str) -> Option<f64> {
    let (m_str, s_str) = tag.split_once(':')?;
    let mins: f64 = m_str.trim().parse().ok()?;
    let secs: f64 = s_str.trim().parse().ok()?;
    if mins.is_finite() && secs.is_finite() && mins >= 0.0 && secs >= 0.0 {
        Some(mins * 60.0 + secs)
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clean_track_query_strips_youtube_noise() {
        let (artist, title) =
            clean_track_query("Daft Punk - Instant Crush (Official Video) [HD]", "Daft Punk - Topic");
        assert_eq!(artist, "Daft Punk");
        assert_eq!(title, "Instant Crush");
    }

    #[test]
    fn parse_lrc_parses_and_sorts_multiple_tags() {
        let sample = "[ti:Test]\n[00:12.50]Line one\n[01:05.250][00:02.00]Chorus";
        let lines = parse_lrc(sample);
        assert_eq!(lines.len(), 3);
        assert!((lines[0].time_secs - 2.0).abs() < 0.001);
        assert_eq!(lines[0].text, "Chorus");
        assert!((lines[1].time_secs - 12.5).abs() < 0.001);
        assert_eq!(lines[1].text, "Line one");
        assert!((lines[2].time_secs - 65.25).abs() < 0.001);
    }

    #[tokio::test]
    async fn offline_only_reads_disk_cache_without_network() {
        let dir = tempfile::tempdir().expect("tempdir");
        let client = LyricsClient::new(dir.path());
        let (artist, title) = clean_track_query("Instant Crush", "Daft Punk");
        let key = cache_key_for(&artist, &title);
        let cached = LyricsResult {
            found: true,
            synced: true,
            lines: vec![LyricLine {
                time_secs: 1.5,
                text: "I didn't want to be the one to forget".to_string(),
            }],
            plain_lyrics: None,
            track_name: title.clone(),
            artist_name: artist.clone(),
            source: "lrclib".to_string(),
        };
        client.write_cache(&key, &cached);

        // Fresh client with empty memory cache must read from disk offline.
        let fresh = LyricsClient::new(dir.path());
        let hit = fresh
            .fetch_lyrics_with_options("Instant Crush", "Daft Punk", None, true)
            .await;
        assert!(hit.found);
        assert_eq!(hit.lines.len(), 1);

        let miss = fresh
            .fetch_lyrics_with_options("Uncached Track", "Unknown Artist", None, true)
            .await;
        assert!(!miss.found);
    }
}
