use std::collections::HashMap;
use std::sync::OnceLock;

use chrono::Local;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

use crate::error::Result;
use crate::state::StateStore;

pub const MAX_HISTORY_ITEMS: usize = crate::state::MAX_HISTORY;

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct HistoryEvent {
    pub id: String,
    pub action: String,
    pub source: String,
    pub url: String,
    pub target: String,
    pub title: String,
    pub thumbnail: String,
    pub channel: String,
    pub duration_text: String,
    pub date: String,
    pub player: String,
    pub kind: String,
}

fn video_id_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?:(?:^|[?&])v=|youtu\.be/|/(?:shorts|live|embed)/)([A-Za-z0-9_-]{11})(?:$|[?&#/])")
            .expect("valid regex")
    })
}

fn playlist_id_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"[?&]list=([A-Za-z0-9_-]+)").expect("valid regex"))
}

pub fn extract_youtube_video_id(raw: &str) -> Option<String> {
    video_id_regex()
        .captures(raw)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().to_string())
}

fn extract_youtube_playlist_id(raw: &str) -> Option<String> {
    if extract_youtube_video_id(raw).is_some() {
        return None;
    }
    let lower = raw.to_lowercase();
    if !lower.contains("youtube.com") && !lower.contains("music.youtube.com") {
        return None;
    }
    playlist_id_regex()
        .captures(raw)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().to_string())
}

pub fn derive_thumbnail(url: &str) -> String {
    extract_youtube_video_id(url)
        .map(|id| format!("https://i.ytimg.com/vi/{id}/hqdefault.jpg"))
        .unwrap_or_default()
}

pub fn canonical_history_key(ev: &HistoryEvent) -> String {
    let candidate = if !ev.url.trim().is_empty() {
        ev.url.trim()
    } else {
        ev.target.trim()
    };
    if let Some(id) = extract_youtube_video_id(candidate) {
        return format!("yt:{id}");
    }
    if let Some(list_id) = extract_youtube_playlist_id(candidate) {
        return format!("ytpl:{list_id}");
    }
    if !candidate.is_empty() {
        let without_fragment = candidate.split('#').next().unwrap_or(candidate).trim();
        let normalized = if without_fragment.starts_with("http://")
            || without_fragment.starts_with("https://")
        {
            without_fragment.trim_end_matches('/').to_lowercase()
        } else {
            without_fragment
                .replace('\\', "/")
                .trim_end_matches('/')
                .to_lowercase()
        };
        if !normalized.is_empty() {
            return normalized;
        }
    }
    let title = ev.title.trim();
    if !title.is_empty() {
        format!("title:{}", title.to_lowercase())
    } else {
        format!("id:{}", ev.id)
    }
}

fn is_weak_title(title: &str, url: &str, target: &str) -> bool {
    let trimmed = title.trim();
    if trimmed.is_empty() {
        return true;
    }
    if trimmed.eq_ignore_ascii_case("sin titulo") || trimmed.eq_ignore_ascii_case("sin título") {
        return true;
    }
    let lower = trimmed.to_lowercase();
    if lower.starts_with("http://") || lower.starts_with("https://") {
        return true;
    }
    (!url.trim().is_empty() && trimmed == url.trim())
        || (!target.trim().is_empty() && trimmed == target.trim())
}

fn merge_history_metadata(primary: &mut HistoryEvent, older: &HistoryEvent) {
    let primary_weak = is_weak_title(&primary.title, &primary.url, &primary.target);
    let older_weak = is_weak_title(&older.title, &older.url, &older.target);
    if primary_weak && !older_weak {
        primary.title = older.title.clone();
    }
    let primary_thumb = primary.thumbnail.trim();
    let older_thumb = older.thumbnail.trim();
    let primary_default = derive_thumbnail(&primary.url);
    let primary_target_default = derive_thumbnail(&primary.target);
    let primary_is_default = !primary_thumb.is_empty()
        && ((primary_default == primary_thumb) || (primary_target_default == primary_thumb));
    if (primary_thumb.is_empty() && !older_thumb.is_empty())
        || (primary_is_default
            && !older_thumb.is_empty()
            && older_thumb != primary_default
            && older_thumb != primary_target_default)
    {
        primary.thumbnail = older.thumbnail.clone();
    }
    if primary.channel.trim().is_empty() && !older.channel.trim().is_empty() {
        primary.channel = older.channel.clone();
    }
    if primary.duration_text.trim().is_empty() && !older.duration_text.trim().is_empty() {
        primary.duration_text = older.duration_text.clone();
    }
    if primary.url.trim().is_empty() && !older.url.trim().is_empty() {
        primary.url = older.url.clone();
    }
    if primary.target.trim().is_empty() && !older.target.trim().is_empty() {
        primary.target = older.target.clone();
    }
    if primary.player.trim().is_empty() && !older.player.trim().is_empty() {
        primary.player = older.player.clone();
    }
    if primary.kind.trim().is_empty() && !older.kind.trim().is_empty() {
        primary.kind = older.kind.clone();
    }
    if primary.thumbnail.trim().is_empty() {
        let derived = derive_thumbnail(&primary.url);
        if !derived.is_empty() {
            primary.thumbnail = derived;
        } else {
            primary.thumbnail = derive_thumbnail(&primary.target);
        }
    }
}

pub fn source_for_url(url: &str) -> String {
    let lower = url.to_lowercase();
    if lower.contains("music.youtube.com") {
        "music".to_string()
    } else if lower.contains("youtube.com") || lower.contains("youtu.be") {
        "youtube".to_string()
    } else if !lower.is_empty() {
        "local".to_string()
    } else {
        "playzi".to_string()
    }
}

fn str_field<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(|x| x.as_str()).filter(|s| !s.is_empty())
}

pub fn normalize_history_value(raw: &Value) -> HistoryEvent {
    let action = str_field(raw, "action")
        .or_else(|| str_field(raw, "kind"))
        .unwrap_or("evento")
        .to_string();
    let url_or_target = str_field(raw, "url")
        .or_else(|| str_field(raw, "target"))
        .unwrap_or("");
    let source = str_field(raw, "source")
        .map(str::to_string)
        .unwrap_or_else(|| source_for_url(url_or_target));
    let date = str_field(raw, "date")
        .or_else(|| str_field(raw, "createdAt"))
        .or_else(|| str_field(raw, "updatedAt"))
        .unwrap_or("")
        .to_string();
    let id = str_field(raw, "id")
        .map(str::to_string)
        .unwrap_or_else(|| format!("hist-{}", Uuid::new_v4()));
    let url = if url_or_target.starts_with("http") {
        url_or_target.to_string()
    } else {
        str_field(raw, "url").unwrap_or("").to_string()
    };
    let target = str_field(raw, "target")
        .unwrap_or(url_or_target)
        .to_string();
    let title = str_field(raw, "title")
        .or_else(|| str_field(raw, "target"))
        .or_else(|| str_field(raw, "url"))
        .unwrap_or("Sin titulo")
        .to_string();
    let thumbnail = str_field(raw, "thumbnail")
        .map(str::to_string)
        .unwrap_or_else(|| derive_thumbnail(url_or_target));
    let channel = str_field(raw, "channel")
        .or_else(|| str_field(raw, "sourceChannelName"))
        .unwrap_or("")
        .to_string();

    HistoryEvent {
        id,
        action,
        source,
        url,
        target,
        title,
        thumbnail,
        channel,
        duration_text: str_field(raw, "durationText").unwrap_or("").to_string(),
        date,
        player: str_field(raw, "player").unwrap_or("").to_string(),
        kind: str_field(raw, "kind").unwrap_or("").to_string(),
    }
}

pub fn list_history(store: &StateStore) -> Result<Vec<HistoryEvent>> {
    let data = store.read()?;
    let mut out: Vec<HistoryEvent> = Vec::new();
    let mut index_by_key: HashMap<String, usize> = HashMap::new();
    for raw in &data.history {
        let item = normalize_history_value(raw);
        let key = canonical_history_key(&item);
        if let Some(&idx) = index_by_key.get(&key) {
            merge_history_metadata(&mut out[idx], &item);
        } else {
            index_by_key.insert(key, out.len());
            out.push(item);
        }
    }
    Ok(out)
}

pub fn upsert_history_event_in_vec(history: &mut Vec<Value>, mut raw: Value) -> Result<HistoryEvent> {
    if let Some(obj) = raw.as_object_mut() {
        if obj.get("id").and_then(|v| v.as_str()).unwrap_or("").is_empty() {
            obj.insert("id".into(), Value::String(format!("hist-{}", Uuid::new_v4())));
        }
        if obj.get("date").and_then(|v| v.as_str()).unwrap_or("").is_empty() {
            let now = Local::now().format("%Y-%m-%d %H:%M:%S").to_string();
            obj.insert("date".into(), Value::String(now));
        }
    }
    let mut merged = normalize_history_value(&raw);
    let target_key = canonical_history_key(&merged);
    let mut retained: Vec<Value> = Vec::with_capacity(history.len().min(MAX_HISTORY_ITEMS));
    for existing_raw in history.drain(..) {
        let existing = normalize_history_value(&existing_raw);
        if canonical_history_key(&existing) == target_key {
            merge_history_metadata(&mut merged, &existing);
        } else {
            retained.push(existing_raw);
        }
    }
    let val = serde_json::to_value(&merged)?;
    retained.insert(0, val);
    retained.truncate(MAX_HISTORY_ITEMS);
    *history = retained;
    Ok(merged)
}

pub fn add_history_event(store: &StateStore, raw: Value) -> Result<HistoryEvent> {
    let mut saved = HistoryEvent::default();
    store.update(|data| {
        saved = upsert_history_event_in_vec(&mut data.history, raw)?;
        Ok(())
    })?;
    Ok(saved)
}

pub fn delete_history_event(store: &StateStore, event_id: &str) -> Result<()> {
    store.update(|data| {
        data.history.retain(|item| {
            item.get("id")
                .map(|v| match v {
                    Value::String(s) => s.as_str() != event_id,
                    other => other.to_string() != event_id,
                })
                .unwrap_or(true)
        });
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use tempfile::TempDir;

    #[test]
    fn extract_video_id_and_derive_thumbnail_variants() {
        let cases = [
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            "https://music.youtube.com/watch?v=dQw4w9WgXcQ&list=RDAMVMdQw4w9WgXcQ&t=42",
            "https://youtu.be/dQw4w9WgXcQ?si=abc",
            "https://www.youtube.com/shorts/dQw4w9WgXcQ",
            "https://www.youtube.com/live/dQw4w9WgXcQ?feature=share",
            "https://www.youtube.com/embed/dQw4w9WgXcQ",
        ];
        for url in cases {
            assert_eq!(
                extract_youtube_video_id(url).as_deref(),
                Some("dQw4w9WgXcQ"),
                "failed for {url}"
            );
            assert_eq!(
                derive_thumbnail(url),
                "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
                "thumb failed for {url}"
            );
        }
        assert_eq!(
            extract_youtube_video_id("https://www.youtube.com/playlist?list=PL1234567890"),
            None
        );
        assert_eq!(
            derive_thumbnail("https://www.youtube.com/playlist?list=PL1234567890"),
            ""
        );
    }

    #[test]
    fn canonical_history_key_normalizes_variants() {
        let a = HistoryEvent {
            url: "https://music.youtube.com/watch?v=aaaaaaaaaaa&list=RD123&t=12".into(),
            ..Default::default()
        };
        let b = HistoryEvent {
            url: "https://youtu.be/aaaaaaaaaaa".into(),
            ..Default::default()
        };
        assert_eq!(canonical_history_key(&a), "yt:aaaaaaaaaaa");
        assert_eq!(canonical_history_key(&b), "yt:aaaaaaaaaaa");

        let pl = HistoryEvent {
            url: "https://www.youtube.com/playlist?list=PLxyz_99".into(),
            ..Default::default()
        };
        assert_eq!(canonical_history_key(&pl), "ytpl:PLxyz_99");

        let local = HistoryEvent {
            target: r"C:\Music\Track.opus\".into(),
            ..Default::default()
        };
        assert_eq!(canonical_history_key(&local), "c:/music/track.opus");

        let web = HistoryEvent {
            url: "https://example.com/Audio/#sec".into(),
            ..Default::default()
        };
        assert_eq!(canonical_history_key(&web), "https://example.com/audio");
    }

    #[test]
    fn add_history_dedupes_aba_merges_metadata_and_caps_500() {
        let dir = TempDir::new().unwrap();
        let store = StateStore::new(dir.path().join("state.json"));

        add_history_event(
            &store,
            json!({
                "action": "play",
                "url": "https://www.youtube.com/watch?v=aaaaaaaaaaa",
                "title": "Song A",
                "channel": "Artist A",
                "durationText": "3:20",
                "thumbnail": "https://i.ytimg.com/vi/aaaaaaaaaaa/maxresdefault.jpg"
            }),
        )
        .unwrap();
        add_history_event(
            &store,
            json!({
                "action": "play",
                "url": "https://www.youtube.com/watch?v=bbbbbbbbbbb",
                "title": "Song B"
            }),
        )
        .unwrap();
        // Re-play A via music.youtube.com with a raw URL title -> should move A to top and keep rich metadata.
        let merged = add_history_event(
            &store,
            json!({
                "action": "play",
                "url": "https://music.youtube.com/watch?v=aaaaaaaaaaa&list=RD1&t=5",
                "title": "https://music.youtube.com/watch?v=aaaaaaaaaaa&list=RD1&t=5",
                "thumbnail": ""
            }),
        )
        .unwrap();
        assert_eq!(merged.title, "Song A");
        assert_eq!(merged.channel, "Artist A");
        assert_eq!(merged.duration_text, "3:20");
        assert_eq!(
            merged.thumbnail,
            "https://i.ytimg.com/vi/aaaaaaaaaaa/maxresdefault.jpg"
        );

        let items = list_history(&store).unwrap();
        assert_eq!(items.len(), 2);
        assert_eq!(canonical_history_key(&items[0]), "yt:aaaaaaaaaaa");
        assert_eq!(canonical_history_key(&items[1]), "yt:bbbbbbbbbbb");

        // Cap at MAX_HISTORY_ITEMS (500)
        for i in 0..515 {
            add_history_event(
                &store,
                json!({
                    "action": "play",
                    "url": format!("https://example.com/item-{i}"),
                    "title": format!("Item {i}")
                }),
            )
            .unwrap();
        }
        assert_eq!(store.read().unwrap().history.len(), MAX_HISTORY_ITEMS);
        assert_eq!(list_history(&store).unwrap().len(), MAX_HISTORY_ITEMS);
    }

    #[test]
    fn list_history_dedupes_legacy_duplicates_and_merges_fields() {
        let dir = TempDir::new().unwrap();
        let store = StateStore::new(dir.path().join("state.json"));
        store
            .update(|data| {
                data.history = vec![
                    json!({
                        "id": "h-new",
                        "action": "play",
                        "url": "https://youtu.be/ccccccccccc",
                        "title": "https://youtu.be/ccccccccccc"
                    }),
                    json!({
                        "id": "h-other",
                        "action": "play",
                        "url": "https://www.youtube.com/watch?v=ddddddddddd",
                        "title": "Track D"
                    }),
                    json!({
                        "id": "h-old",
                        "action": "play",
                        "url": "https://www.youtube.com/watch?v=ccccccccccc",
                        "title": "Track C",
                        "channel": "Artist C",
                        "durationText": "2:45"
                    }),
                ];
                Ok(())
            })
            .unwrap();

        let listed = list_history(&store).unwrap();
        assert_eq!(listed.len(), 2);
        assert_eq!(listed[0].id, "h-new");
        assert_eq!(listed[0].title, "Track C");
        assert_eq!(listed[0].channel, "Artist C");
        assert_eq!(listed[0].duration_text, "2:45");
        assert_eq!(
            listed[0].thumbnail,
            "https://i.ytimg.com/vi/ccccccccccc/hqdefault.jpg"
        );
        assert_eq!(listed[1].title, "Track D");
    }
}
