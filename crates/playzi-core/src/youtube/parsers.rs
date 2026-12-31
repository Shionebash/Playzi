use super::*;

pub fn is_youtube_url(value: &str) -> bool {
    let trimmed = value.trim();
    let Ok(parsed) = url::Url::parse(trimmed) else {
        return false;
    };
    if !matches!(parsed.scheme(), "http" | "https") {
        return false;
    }
    let Some(host) = parsed.host_str().map(|h| h.to_ascii_lowercase()) else {
        return false;
    };
    host == "youtube.com"
        || host.ends_with(".youtube.com")
        || host == "youtu.be"
}

pub fn extract_video_id(value: &str) -> Option<String> {
    static FULL_ID: OnceLock<Regex> = OnceLock::new();
    static URL_ID: OnceLock<Regex> = OnceLock::new();
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return None;
    }
    let full = FULL_ID.get_or_init(|| Regex::new(r"^[A-Za-z0-9_-]{11}$").unwrap());
    if full.is_match(trimmed) {
        return Some(trimmed.to_string());
    }
    let url_re = URL_ID
        .get_or_init(|| Regex::new(r"(?:v=|youtu\.be/|shorts/|embed/)([A-Za-z0-9_-]{11})").unwrap());
    url_re
        .captures(trimmed)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().to_string())
}

pub fn resolve_channel_base(url: &str) -> Result<String> {
    static TAB_SUFFIX: OnceLock<Regex> = OnceLock::new();
    let tab_re = TAB_SUFFIX.get_or_init(|| {
        Regex::new(r"(?i)/(videos|shorts|streams|playlists|releases|featured|community|about)/?$")
            .unwrap()
    });

    let mut clean = url.trim().trim_end_matches('/').to_string();
    if clean.is_empty() {
        return Err(CoreError::Validation("URL de canal vacia".into()));
    }
    if !clean.starts_with("http://") && !clean.starts_with("https://") {
        if clean.starts_with("UC") && clean.len() == 24 {
            clean = format!("https://www.youtube.com/channel/{clean}");
        } else {
            clean = format!("https://www.youtube.com/@{}", clean.trim_start_matches('@'));
        }
    } else if clean.contains("music.youtube.com/") {
        clean = clean.replace("music.youtube.com/", "www.youtube.com/");
    }
    let stripped = tab_re.replace(&clean, "").trim_end_matches('/').to_string();
    Ok(stripped)
}

pub fn channel_videos_url(url: &str) -> Result<String> {
    let base = resolve_channel_base(url)?;
    Ok(format!("{base}/videos"))
}

pub fn format_duration(seconds: Option<u64>) -> String {
    let Some(secs) = seconds else {
        return "--:--".into();
    };
    let h = secs / 3600;
    let m = (secs % 3600) / 60;
    let s = secs % 60;
    if h > 0 {
        format!("{h}:{m:02}:{s:02}")
    } else {
        format!("{m}:{s:02}")
    }
}

pub fn parse_duration_text(text: &str) -> Option<u64> {
    let parts: Vec<u64> = text
        .trim()
        .split(':')
        .map(|p| p.trim().parse::<u64>().ok())
        .collect::<Option<Vec<_>>>()?;
    match parts.as_slice() {
        [m, s] => Some(m * 60 + s),
        [h, m, s] => Some(h * 3600 + m * 60 + s),
        _ => None,
    }
}

pub(super) fn default_thumbnail(video_id: &str) -> String {
    format!("https://i.ytimg.com/vi/{video_id}/hqdefault.jpg")
}

pub(super) fn extract_uc_id(base_url: &str) -> Option<String> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| Regex::new(r"/channel/(UC[A-Za-z0-9_-]{22})").unwrap());
    re.captures(base_url)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().to_string())
}

pub(super) fn search_recency_params(recency: Option<&str>) -> Option<&'static str> {
    match recency?.trim().to_ascii_lowercase().as_str() {
        "today" | "day" => Some("EgIIAg=="),
        "week" => Some("EgIIAw=="),
        "month" => Some("EgIIBA=="),
        "recent" | "date" => Some("CAI="),
        _ => None,
    }
}

pub(super) fn tab_params(tab: &str) -> Option<&'static str> {
    match tab {
        "videos" => Some("EgZ2aWRlb3PyBgQKAjoA"),
        "shorts" => Some("EgZzaG9ydHPyBgUKA5oBAA=="),
        "streams" => Some("EgdzdHJlYW1z8gYECgJ6AA=="),
        "playlists" => Some("EglwbGF5bGlzdHPyBgQKAkIA"),
        "releases" => Some("EghyZWxlYXNlc_IGBQoDsgEA"),
        _ => None,
    }
}

pub(super) fn extract_yt_continuation(data: &Value) -> Option<String> {
    for node in walk_renderers(data, "continuationCommand") {
        if let Some(tok) = node.get("token").and_then(Value::as_str) {
            if !tok.is_empty() {
                return Some(tok.to_string());
            }
        }
    }
    for node in walk_renderers(data, "nextContinuationData") {
        if let Some(tok) = node.get("continuation").and_then(Value::as_str) {
            if !tok.is_empty() {
                return Some(tok.to_string());
            }
        }
    }
    None
}

pub(super) fn find_followed_channel(
    store: &StateStore,
    base: &str,
    canonical: &str,
    handle: &str,
) -> Option<String> {
    let state = store.read().ok()?;
    let mut targets = HashSet::new();
    targets.insert(base.to_ascii_lowercase());
    targets.insert(canonical.to_ascii_lowercase());
    let target_uc = extract_uc_id(canonical)
        .or_else(|| extract_uc_id(base))
        .map(|u| u.to_ascii_lowercase());
    let target_handle = if !handle.is_empty() {
        let h = handle.trim_start_matches('@').to_ascii_lowercase();
        targets.insert(format!("https://www.youtube.com/@{h}"));
        Some(h)
    } else {
        extract_handle_from_url(base)
    };
    for ch in &state.channels {
        let url = ch.get("url").and_then(Value::as_str).unwrap_or("");
        let resolved = resolve_channel_base(url)
            .unwrap_or_else(|_| url.to_string())
            .to_ascii_lowercase();
        if targets.contains(&resolved) {
            return ch.get("id").and_then(Value::as_str).map(ToString::to_string);
        }
        if let Some(ref uc) = target_uc {
            let ch_uc = ch
                .get("channelId")
                .and_then(Value::as_str)
                .map(|v| v.to_ascii_lowercase())
                .or_else(|| extract_uc_id(url).map(|v| v.to_ascii_lowercase()));
            if ch_uc.as_deref() == Some(uc.as_str()) {
                return ch.get("id").and_then(Value::as_str).map(ToString::to_string);
            }
        }
        if let Some(ref h) = target_handle {
            let ch_handle = ch
                .get("handle")
                .and_then(Value::as_str)
                .map(|v| v.trim_start_matches('@').to_ascii_lowercase())
                .or_else(|| extract_handle_from_url(url));
            if ch_handle.as_deref() == Some(h.as_str()) {
                return ch.get("id").and_then(Value::as_str).map(ToString::to_string);
            }
        }
    }
    None
}

pub(super) fn extract_handle_from_url(url: &str) -> Option<String> {
    let idx = url.find("/@")?;
    let rest = &url[idx + 2..];
    let handle: String = rest
        .chars()
        .take_while(|c| !matches!(c, '/' | '?' | '#'))
        .collect();
    if handle.is_empty() {
        None
    } else {
        Some(handle.to_ascii_lowercase())
    }
}

pub(crate) fn parse_subscribed_channels(data: &Value) -> Vec<SubscribedChannel> {
    let mut out = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();

    for renderer_name in ["channelRenderer", "gridChannelRenderer"] {
        for node in walk_renderers(data, renderer_name) {
            let channel_id = node
                .get("channelId")
                .and_then(Value::as_str)
                .or_else(|| {
                    node.pointer("/navigationEndpoint/browseEndpoint/browseId")
                        .and_then(Value::as_str)
                })
                .unwrap_or("")
                .trim()
                .to_string();
            if channel_id.is_empty() || !seen.insert(channel_id.to_ascii_lowercase()) {
                continue;
            }
            let name = text_from_node(node.get("title")).unwrap_or_else(|| channel_id.clone());
            let canonical_path = node
                .pointer("/navigationEndpoint/browseEndpoint/canonicalBaseUrl")
                .or_else(|| {
                    node.pointer("/navigationEndpoint/commandMetadata/webCommandMetadata/url")
                })
                .and_then(Value::as_str)
                .unwrap_or("");
            let handle = if canonical_path.starts_with("/@") {
                canonical_path.trim_start_matches('/').to_string()
            } else {
                String::new()
            };
            let url = format!("https://www.youtube.com/channel/{channel_id}/videos");
            let thumbnail = last_thumbnail_url(node.get("thumbnail")).unwrap_or_default();
            let subscriber_count = text_from_node(node.get("subscriberCountText"))
                .or_else(|| text_from_node(node.get("videoCountText")));

            out.push(SubscribedChannel {
                channel_id,
                name,
                url,
                handle,
                thumbnail,
                subscriber_count,
            });
        }
    }

    for node in walk_renderers(data, "lockupViewModel") {
        let browse_id = node
            .pointer("/rendererContext/commandContext/onTap/innertubeCommand/browseEndpoint/browseId")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        if !browse_id.starts_with("UC") || !seen.insert(browse_id.to_ascii_lowercase()) {
            continue;
        }
        let name = node
            .pointer("/metadata/lockupMetadataViewModel/title/content")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(browse_id)
            .to_string();
        let canonical_path = node
            .pointer("/rendererContext/commandContext/onTap/innertubeCommand/browseEndpoint/canonicalBaseUrl")
            .and_then(Value::as_str)
            .unwrap_or("");
        let handle = if canonical_path.starts_with("/@") {
            canonical_path.trim_start_matches('/').to_string()
        } else {
            String::new()
        };
        let thumbnail = lockup_thumbnail(node).unwrap_or_default();
        out.push(SubscribedChannel {
            channel_id: browse_id.to_string(),
            name,
            url: format!("https://www.youtube.com/channel/{browse_id}/videos"),
            handle,
            thumbnail,
            subscriber_count: None,
        });
    }

    out
}

pub(crate) fn parse_guide_subscriptions(data: &Value) -> Vec<SubscribedChannel> {
    let mut out = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();

    for section in walk_renderers(data, "guideSubscriptionsSectionRenderer") {
        for entry in walk_renderers(section, "guideEntryRenderer") {
            let browse_id = entry
                .pointer("/navigationEndpoint/browseEndpoint/browseId")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            if !browse_id.starts_with("UC") || !seen.insert(browse_id.to_ascii_lowercase()) {
                continue;
            }
            let name = text_from_node(entry.get("formattedTitle"))
                .unwrap_or_else(|| browse_id.to_string());
            let canonical_path = entry
                .pointer("/navigationEndpoint/browseEndpoint/canonicalBaseUrl")
                .and_then(Value::as_str)
                .unwrap_or("");
            let handle = if canonical_path.starts_with("/@") {
                canonical_path.trim_start_matches('/').to_string()
            } else {
                String::new()
            };
            let thumbnail = last_thumbnail_url(entry.get("thumbnail")).unwrap_or_default();
            out.push(SubscribedChannel {
                channel_id: browse_id.to_string(),
                name,
                url: format!("https://www.youtube.com/channel/{browse_id}/videos"),
                handle,
                thumbnail,
                subscriber_count: None,
            });
        }
    }

    out
}

pub(super) fn parse_search_items(data: &Value, limit: usize) -> Vec<MediaItem> {
    let mut items = Vec::new();
    let mut seen = HashSet::new();

    for renderer in walk_renderers(data, "videoRenderer") {
        if let Some(item) = parse_video_renderer(renderer, None, None, false) {
            if seen.insert(item.id.clone()) {
                items.push(item);
                if items.len() >= limit {
                    return items;
                }
            }
        }
    }
    for renderer in walk_renderers(data, "reelItemRenderer") {
        if let Some(item) = parse_video_renderer(renderer, None, None, true) {
            if seen.insert(item.id.clone()) {
                items.push(item);
                if items.len() >= limit {
                    return items;
                }
            }
        }
    }
    for shorts in walk_renderers(data, "shortsLockupViewModel") {
        if let Some(item) = parse_shorts_lockup(shorts, None, None) {
            if seen.insert(item.id.clone()) {
                items.push(item);
                if items.len() >= limit {
                    return items;
                }
            }
        }
    }
    for item in parse_lockup_videos(data) {
        if seen.insert(item.id.clone()) {
            items.push(item);
            if items.len() >= limit {
                return items;
            }
        }
    }
    items
}

pub(super) fn parse_shorts_lockup(
    shorts: &Value,
    fallback_channel: Option<&str>,
    fallback_url: Option<&str>,
) -> Option<MediaItem> {
    let vid = shorts
        .pointer("/onTap/innertubeCommand/reelWatchEndpoint/videoId")
        .and_then(Value::as_str)
        .unwrap_or("");
    if vid.len() != 11 {
        return None;
    }
    let title = shorts
        .pointer("/overlayMetadata/primaryText/content")
        .and_then(Value::as_str)
        .unwrap_or("Short")
        .to_string();
    let thumbnail = lockup_thumbnail(shorts).or_else(|| Some(default_thumbnail(vid)));
    Some(MediaItem {
        id: vid.to_string(),
        url: format!("https://www.youtube.com/shorts/{vid}"),
        title,
        channel: fallback_channel.unwrap_or("YouTube").to_string(),
        channel_url: fallback_url.map(ToString::to_string),
        duration: None,
        duration_text: "Short".into(),
        thumbnail,
        view_count: None,
        live: false,
        members_only: is_members_only_renderer(shorts),
        result_type: Some("short".into()),
        watched_percent: extract_watched_percent(shorts),
        published_time_text: None,
        description_snippet: None,
    })
}

pub(super) fn parse_channel_videos(data: &Value, channel_name: &str, channel_id: &str) -> Vec<MediaItem> {
    let mut items = Vec::new();
    let mut seen = HashSet::new();
    let fallback_channel = if channel_name.is_empty() {
        None
    } else {
        Some(channel_name)
    };
    let fallback_url = if channel_id.is_empty() {
        None
    } else {
        Some(format!("https://www.youtube.com/channel/{channel_id}"))
    };

    for key in ["videoRenderer", "gridVideoRenderer", "reelItemRenderer"] {
        let force_short = key == "reelItemRenderer";
        for renderer in walk_renderers(data, key) {
            if let Some(item) =
                parse_video_renderer(renderer, fallback_channel, fallback_url.as_deref(), force_short)
            {
                if seen.insert(item.id.clone()) {
                    items.push(item);
                }
            }
        }
    }
    // Also parse modern lockupViewModel and shortsLockupViewModel used on channel Videos/Streams/Shorts tabs
    for mut item in parse_lockup_videos(data) {
        if (item.channel.is_empty() || item.channel == "YouTube") && fallback_channel.is_some() {
            item.channel = fallback_channel.unwrap().to_string();
        }
        if item.channel_url.is_none() && fallback_url.is_some() {
            item.channel_url = fallback_url.clone();
        }
        if seen.insert(item.id.clone()) {
            items.push(item);
        }
    }
    for shorts in walk_renderers(data, "shortsLockupViewModel") {
        if let Some(item) = parse_shorts_lockup(shorts, fallback_channel, fallback_url.as_deref()) {
            if seen.insert(item.id.clone()) {
                items.push(item);
            }
        }
    }
    items
}

pub(super) fn parse_lockup_videos(data: &Value) -> Vec<MediaItem> {
    let mut items = Vec::new();
    let mut seen = HashSet::new();

    for lockup in walk_renderers(data, "lockupViewModel") {
        if is_ad_renderer(lockup) {
            continue;
        }
        let content_type = lockup
            .get("contentType")
            .and_then(Value::as_str)
            .unwrap_or("");
        if !content_type.is_empty() && !content_type.contains("VIDEO") {
            continue;
        }
        let Some(video_id) = lockup.get("contentId").and_then(Value::as_str) else {
            continue;
        };
        if video_id.len() != 11 || !seen.insert(video_id.to_string()) {
            continue;
        }
        let title = lockup
            .pointer("/metadata/lockupMetadataViewModel/title/content")
            .and_then(Value::as_str)
            .unwrap_or("Sin titulo")
            .to_string();
        let channel = lockup
            .pointer("/metadata/lockupMetadataViewModel/metadata/contentMetadataViewModel/metadataRows/0/metadataParts/0/text/content")
            .and_then(Value::as_str)
            .unwrap_or("YouTube")
            .to_string();
        let channel_url = extract_lockup_channel_url(lockup);
        let is_short = is_short_renderer(lockup);
        let (duration, duration_text_raw, live) = extract_duration_and_live(lockup);
        let thumbnail = lockup_thumbnail(lockup).or_else(|| Some(default_thumbnail(video_id)));
        let published_time_text = lockup_published_time_text(lockup);

        items.push(MediaItem {
            id: video_id.to_string(),
            url: if is_short {
                format!("https://www.youtube.com/shorts/{video_id}")
            } else {
                format!("https://www.youtube.com/watch?v={video_id}")
            },
            title,
            channel,
            channel_url,
            duration,
            duration_text: duration_text_raw.unwrap_or_else(|| {
                if live {
                    "EN VIVO".into()
                } else if is_short && duration.is_none() {
                    "Short".into()
                } else {
                    format_duration(duration)
                }
            }),
            thumbnail,
            view_count: None,
            live,
            members_only: is_members_only_renderer(lockup),
            result_type: if is_short { Some("short".into()) } else { None },
            watched_percent: extract_watched_percent(lockup),
            published_time_text,
            description_snippet: None,
        });
    }
    items
}

fn lockup_published_time_text(lockup: &Value) -> Option<String> {
    let rows = lockup
        .pointer("/metadata/lockupMetadataViewModel/metadata/contentMetadataViewModel/metadataRows")
        .and_then(Value::as_array)?;
    for (row_idx, row) in rows.iter().enumerate() {
        let Some(parts) = row.get("metadataParts").and_then(Value::as_array) else {
            continue;
        };
        for (part_idx, part) in parts.iter().enumerate() {
            if row_idx == 0 && part_idx == 0 {
                continue;
            }
            let Some(text) = part.pointer("/text/content").and_then(Value::as_str) else {
                continue;
            };
            let trimmed = text.trim();
            if trimmed.is_empty() {
                continue;
            }
            let lower = trimmed.to_lowercase();
            let looks_relative_time = [
                "hace ", "ago", "día", "dia", "day", "hora", "hour", "semana", "week", "mes",
                "month", "año", "ano", "year", "minuto", "minute", "segundo", "second", "ayer",
                "yesterday", "streamed", "transmitido", "directo hace",
            ]
            .iter()
            .any(|needle| lower.contains(needle));
            if looks_relative_time {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

pub(super) fn lockup_thumbnail(lockup: &Value) -> Option<String> {
    for ptr in [
        "/contentImage/thumbnailViewModel/image/sources",
        "/contentImage/collectionThumbnailViewModel/primaryThumbnail/thumbnailViewModel/image/sources",
    ] {
        if let Some(url) = lockup
            .pointer(ptr)
            .and_then(Value::as_array)
            .and_then(|arr| arr.last())
            .and_then(|s| s.get("url"))
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        {
            return Some(url.to_string());
        }
    }
    None
}

pub(super) fn extract_lockup_channel_url(lockup: &Value) -> Option<String> {
    let scope = lockup.get("metadata").unwrap_or(lockup);
    find_channel_url_in_value(scope)
}

pub(super) fn find_channel_url_in_value(node: &Value) -> Option<String> {
    match node {
        Value::Object(map) => {
            if let Some(be) = map.get("browseEndpoint") {
                if let Some(bid) = be.get("browseId").and_then(Value::as_str) {
                    if bid.starts_with("UC") && bid.len() >= 20 {
                        return Some(format!("https://www.youtube.com/channel/{bid}"));
                    }
                }
                if let Some(canon) = be.get("canonicalBaseUrl").and_then(Value::as_str) {
                    if canon.starts_with("/@")
                        || canon.starts_with("/channel/")
                        || canon.starts_with("/c/")
                        || canon.starts_with("/user/")
                    {
                        return Some(format!("https://www.youtube.com{canon}"));
                    }
                }
            }
            for v in map.values() {
                if let Some(found) = find_channel_url_in_value(v) {
                    return Some(found);
                }
            }
            None
        }
        Value::Array(arr) => {
            for item in arr {
                if let Some(found) = find_channel_url_in_value(item) {
                    return Some(found);
                }
            }
            None
        }
        _ => None,
    }
}

pub(super) fn find_string_field<'a>(node: &'a Value, key: &str) -> Option<&'a str> {
    match node {
        Value::Object(map) => {
            if let Some(val) = map.get(key).and_then(Value::as_str).filter(|s| !s.is_empty()) {
                return Some(val);
            }
            for v in map.values() {
                if let Some(found) = find_string_field(v, key) {
                    return Some(found);
                }
            }
            None
        }
        Value::Array(arr) => {
            for item in arr {
                if let Some(found) = find_string_field(item, key) {
                    return Some(found);
                }
            }
            None
        }
        _ => None,
    }
}

pub fn extract_playlist_id_from_url(url: &str) -> Option<String> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| Regex::new(r"[?&]list=([A-Za-z0-9_-]+)").unwrap());
    re.captures(url)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().to_string())
}

pub fn extract_seed_video_from_playlist_id(playlist_id: &str) -> Option<String> {
    let clean = playlist_id.trim();
    if clean.len() == 13 && clean.starts_with("RD") {
        let candidate = &clean[2..];
        if candidate.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
            return Some(candidate.to_string());
        }
    } else if clean.len() == 17 && clean.starts_with("RDAMVM") {
        let candidate = &clean[6..];
        if candidate.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
            return Some(candidate.to_string());
        }
    }
    None
}

pub(super) fn parse_recommended_mixes(data: &Value) -> Vec<MediaItem> {
    let mut items = Vec::new();
    let mut seen = HashSet::new();

    for lockup in walk_renderers(data, "lockupViewModel") {
        if is_ad_renderer(lockup) {
            continue;
        }
        let content_type = lockup
            .get("contentType")
            .and_then(Value::as_str)
            .unwrap_or("");
        let content_id = lockup
            .get("contentId")
            .and_then(Value::as_str)
            .unwrap_or("");

        let is_mix_or_playlist = content_type.contains("PLAYLIST")
            || content_type.contains("MIX")
            || content_type.contains("RADIO")
            || content_id.starts_with("RD")
            || content_id.starts_with("PL")
            || content_id.starts_with("OLAK");
        if !is_mix_or_playlist {
            continue;
        }

        let watch_ep = lockup.pointer("/rendererContext/commandContext/onTap/innertubeCommand/watchEndpoint");
        let playlist_id = watch_ep
            .and_then(|w| w.get("playlistId"))
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .or_else(|| (!content_id.is_empty()).then_some(content_id))
            .or_else(|| find_string_field(lockup, "playlistId"));

        let Some(pid) = playlist_id else {
            continue;
        };
        if !seen.insert(pid.to_string()) {
            continue;
        }

        let seed_vid = watch_ep
            .and_then(|w| w.get("videoId"))
            .and_then(Value::as_str)
            .filter(|s| s.len() == 11);

        let url = if let Some(vid) = seed_vid {
            format!("https://www.youtube.com/watch?v={vid}&list={pid}")
        } else {
            format!("https://www.youtube.com/playlist?list={pid}")
        };

        let title = lockup
            .pointer("/metadata/lockupMetadataViewModel/title/content")
            .and_then(Value::as_str)
            .unwrap_or("Mix de YouTube")
            .to_string();

        let is_mix = pid.starts_with("RD") || content_type.contains("MIX") || content_type.contains("RADIO");
        let channel = lockup
            .pointer("/metadata/lockupMetadataViewModel/metadata/contentMetadataViewModel/metadataRows/0/metadataParts/0/text/content")
            .and_then(Value::as_str)
            .unwrap_or(if is_mix { "YouTube Mix" } else { "Playlist de YouTube" })
            .to_string();

        let thumbnail = lockup_thumbnail(lockup).or_else(|| seed_vid.map(default_thumbnail));

        items.push(MediaItem {
            id: pid.to_string(),
            url,
            title,
            channel,
            channel_url: extract_lockup_channel_url(lockup),
            duration: None,
            duration_text: if is_mix { "Mix".into() } else { "Playlist".into() },
            thumbnail,
            view_count: None,
            live: false,
            members_only: false,
            result_type: Some(if is_mix { "mix".into() } else { "playlist".into() }),
            watched_percent: None,
            published_time_text: None,
            description_snippet: None,
        });
    }

    for key in ["radioRenderer", "compactRadioRenderer"] {
        for renderer in walk_renderers(data, key) {
            if is_ad_renderer(renderer) {
                continue;
            }
            let Some(pid) = renderer.get("playlistId").and_then(Value::as_str).filter(|s| !s.is_empty()) else {
                continue;
            };
            if !seen.insert(pid.to_string()) {
                continue;
            }
            let seed_vid = renderer
                .pointer("/navigationEndpoint/watchEndpoint/videoId")
                .and_then(Value::as_str)
                .filter(|s| s.len() == 11);
            let url = if let Some(vid) = seed_vid {
                format!("https://www.youtube.com/watch?v={vid}&list={pid}")
            } else {
                format!("https://www.youtube.com/playlist?list={pid}")
            };
            let title = text_from_node(renderer.get("title")).unwrap_or_else(|| "Mix de YouTube".into());
            let channel = text_from_node(renderer.get("longBylineText"))
                .or_else(|| text_from_node(renderer.get("shortBylineText")))
                .unwrap_or_else(|| "YouTube Mix".into());
            let thumbnail = last_thumbnail_url(renderer.get("thumbnail"))
                .or_else(|| seed_vid.map(default_thumbnail));
            items.push(MediaItem {
                id: pid.to_string(),
                url,
                title,
                channel,
                channel_url: extract_browse_channel_url(renderer),
                duration: None,
                duration_text: "Mix".into(),
                thumbnail,
                view_count: None,
                live: false,
                members_only: false,
                result_type: Some("mix".into()),
                watched_percent: None,
                published_time_text: None,
                description_snippet: None,
            });
        }
    }

    items
}

pub(super) fn parse_channel_playlists(data: &Value) -> Vec<MediaItem> {
    let mut items = Vec::new();
    let mut seen = HashSet::new();

    for key in ["gridPlaylistRenderer", "playlistRenderer"] {
        for renderer in walk_renderers(data, key) {
            let Some(pid) = renderer.get("playlistId").and_then(Value::as_str) else {
                continue;
            };
            if pid.is_empty() || !seen.insert(pid.to_string()) {
                continue;
            }
            let title = text_from_node(renderer.get("title")).unwrap_or_else(|| "Sin titulo".into());
            let thumb = last_thumbnail_url(renderer.get("thumbnail"));
            items.push(MediaItem {
                id: pid.to_string(),
                url: format!("https://www.youtube.com/playlist?list={pid}"),
                title,
                channel: text_from_node(renderer.get("shortBylineText"))
                    .unwrap_or_else(|| "YouTube".into()),
                channel_url: extract_browse_channel_url(renderer),
                duration: None,
                duration_text: text_from_node(renderer.get("videoCountText"))
                    .unwrap_or_else(|| "--:--".into()),
                thumbnail: thumb,
                view_count: None,
                live: false,
                members_only: false,
                result_type: Some("playlist".into()),
                watched_percent: None,
                published_time_text: None,
                description_snippet: None,
            });
        }
    }
    items
}

pub(super) fn parse_video_renderer(
    renderer: &Value,
    fallback_channel: Option<&str>,
    fallback_channel_url: Option<&str>,
    force_short: bool,
) -> Option<MediaItem> {
    if is_ad_renderer(renderer) {
        return None;
    }
    let video_id = renderer.get("videoId").and_then(Value::as_str)?;
    if video_id.is_empty() {
        return None;
    }
    let title = text_from_node(renderer.get("title"))
        .or_else(|| text_from_node(renderer.get("headline")))
        .unwrap_or_else(|| "Sin titulo".into());
    let channel = text_from_node(renderer.get("ownerText"))
        .or_else(|| text_from_node(renderer.get("longBylineText")))
        .or_else(|| text_from_node(renderer.get("shortBylineText")))
        .or_else(|| fallback_channel.map(ToString::to_string))
        .unwrap_or_else(|| "YouTube".into());
    let channel_url = extract_browse_channel_url(renderer)
        .or_else(|| fallback_channel_url.map(ToString::to_string));

    let is_short = force_short || is_short_renderer(renderer);
    let (duration, duration_raw, live) = extract_duration_and_live(renderer);
    let view_count = text_from_node(renderer.get("viewCountText"))
        .as_deref()
        .and_then(parse_view_count);

    let thumbnail =
        last_thumbnail_url(renderer.get("thumbnail")).or_else(|| Some(default_thumbnail(video_id)));

    let published_time_text = text_from_node(renderer.get("publishedTimeText"))
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let description_snippet = renderer
        .pointer("/detailedMetadataSnippets/0/snippetText")
        .and_then(|v| text_from_node(Some(v)))
        .or_else(|| text_from_node(renderer.get("descriptionSnippet")))
        .map(|s| s.split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(240).collect::<String>());

    Some(MediaItem {
        id: video_id.to_string(),
        url: if is_short {
            format!("https://www.youtube.com/shorts/{video_id}")
        } else {
            format!("https://www.youtube.com/watch?v={video_id}")
        },
        title,
        channel,
        channel_url,
        duration,
        duration_text: duration_raw.unwrap_or_else(|| {
            if live {
                "EN VIVO".into()
            } else if is_short && duration.is_none() {
                "Short".into()
            } else {
                format_duration(duration)
            }
        }),
        thumbnail,
        view_count,
        live,
        members_only: is_members_only_renderer(renderer),
        result_type: if is_short { Some("short".into()) } else { None },
        watched_percent: extract_watched_percent(renderer),
        published_time_text,
        description_snippet,
    })
}

pub(super) fn extract_watched_percent(node: &Value) -> Option<u8> {
    for overlay in walk_renderers(node, "thumbnailOverlayResumePlaybackRenderer") {
        if let Some(pct) = overlay.get("percentDurationWatched").and_then(Value::as_u64) {
            if pct > 0 {
                return Some(pct.min(100) as u8);
            }
        }
    }
    for overlay in walk_renderers(node, "thumbnailBottomOverlayViewModel") {
        if let Some(pct) = overlay
            .pointer("/progressBar/percentDurationWatched")
            .and_then(Value::as_u64)
        {
            if pct > 0 {
                return Some(pct.min(100) as u8);
            }
        }
    }
    for overlay in walk_renderers(node, "thumbnailOverlayProgressBarViewModel") {
        if let Some(pct) = overlay.get("startPercent").and_then(Value::as_u64) {
            if pct > 0 {
                return Some(pct.min(100) as u8);
            }
        }
    }
    None
}

pub(super) fn is_short_renderer(node: &Value) -> bool {
    for ptr in [
        "/navigationEndpoint/reelWatchEndpoint",
        "/onTap/innertubeCommand/reelWatchEndpoint",
        "/rendererContext/commandContext/onTap/innertubeCommand/reelWatchEndpoint",
    ] {
        if node.pointer(ptr).is_some() {
            return true;
        }
    }
    for ptr in [
        "/navigationEndpoint/commandMetadata/webCommandMetadata/url",
        "/onTap/innertubeCommand/commandMetadata/webCommandMetadata/url",
        "/rendererContext/commandContext/onTap/innertubeCommand/commandMetadata/webCommandMetadata/url",
    ] {
        if let Some(url) = node.pointer(ptr).and_then(Value::as_str) {
            if url.to_ascii_lowercase().contains("/shorts/") {
                return true;
            }
        }
    }
    for overlay in walk_renderers(node, "thumbnailOverlayTimeStatusRenderer") {
        if let Some(style) = overlay.get("style").and_then(Value::as_str) {
            if style.to_ascii_uppercase().contains("SHORT") {
                return true;
            }
        }
        if let Some(text) = text_from_node(overlay.get("text")) {
            let up = text.trim().to_ascii_uppercase();
            if up == "SHORT" || up == "SHORTS" {
                return true;
            }
        }
    }
    for badge in walk_renderers(node, "thumbnailBadgeViewModel") {
        if let Some(style) = badge.get("badgeStyle").and_then(Value::as_str) {
            if style.to_ascii_uppercase().contains("SHORT") {
                return true;
            }
        }
        if let Some(text) = badge.get("text").and_then(Value::as_str) {
            let up = text.trim().to_ascii_uppercase();
            if up == "SHORT" || up == "SHORTS" {
                return true;
            }
        }
    }
    false
}

pub(super) fn extract_channel_header(data: &Value) -> (String, String, String, Option<u64>) {
    let meta = data.pointer("/metadata/channelMetadataRenderer");
    let header = data.pointer("/header/c4TabbedHeaderRenderer");

    let name = meta
        .and_then(|m| m.get("title"))
        .and_then(Value::as_str)
        .or_else(|| header.and_then(|h| h.get("title")).and_then(Value::as_str))
        .unwrap_or("")
        .to_string();

    let handle = header
        .and_then(|h| text_from_node(h.get("channelHandleText")))
        .or_else(|| {
            meta.and_then(|m| m.get("vanityChannelUrl"))
                .and_then(Value::as_str)
                .and_then(|u| u.rsplit('/').next())
                .filter(|s| s.starts_with('@'))
                .map(ToString::to_string)
        })
        .unwrap_or_default();

    let avatar = last_thumbnail_url(meta.and_then(|m| m.get("avatar")))
        .or_else(|| last_thumbnail_url(header.and_then(|h| h.get("avatar"))))
        .unwrap_or_default();

    let subscriber_count = header
        .and_then(|h| text_from_node(h.get("subscriberCountText")))
        .as_deref()
        .and_then(parse_view_count);

    (name, handle, avatar, subscriber_count)
}

pub(super) fn extract_browse_channel_url(renderer: &Value) -> Option<String> {
    for key in ["ownerText", "longBylineText", "shortBylineText"] {
        if let Some(runs) = renderer.get(key).and_then(|n| n.get("runs")).and_then(Value::as_array) {
            for run in runs {
                if let Some(bid) = run
                    .pointer("/navigationEndpoint/browseEndpoint/browseId")
                    .and_then(Value::as_str)
                {
                    if bid.starts_with("UC") {
                        return Some(format!("https://www.youtube.com/channel/{bid}"));
                    }
                }
                if let Some(canon) = run
                    .pointer("/navigationEndpoint/browseEndpoint/canonicalBaseUrl")
                    .and_then(Value::as_str)
                {
                    if !canon.is_empty() {
                        return Some(format!("https://www.youtube.com{canon}"));
                    }
                }
            }
        }
    }
    None
}

pub(super) fn parse_view_count(text: &str) -> Option<u64> {
    let digits: String = text.chars().filter(|c| c.is_ascii_digit()).collect();
    if digits.is_empty() {
        return None;
    }
    digits.parse::<u64>().ok()
}

pub(crate) fn text_from_node(node: Option<&Value>) -> Option<String> {
    let node = node?;
    if let Some(s) = node.as_str() {
        let t = s.trim();
        return if t.is_empty() { None } else { Some(t.to_string()) };
    }
    if let Some(simple) = node.get("simpleText").and_then(Value::as_str) {
        let t = simple.trim();
        return if t.is_empty() { None } else { Some(t.to_string()) };
    }
    if let Some(runs) = node.get("runs").and_then(Value::as_array) {
        let joined: String = runs
            .iter()
            .filter_map(|r| r.get("text").and_then(Value::as_str))
            .collect();
        let t = joined.trim();
        return if t.is_empty() { None } else { Some(t.to_string()) };
    }
    None
}

pub(crate) fn upgrade_thumbnail_url(url: &str) -> String {
    let normalized = if url.starts_with("//") {
        format!("https:{url}")
    } else {
        url.to_string()
    };

    // Upgrade tiny YouTube Music / Google Photos square thumbnails (e.g. =w120-h120-l90-rj)
    // to HD (=w544-h544...) while preserving any trailing flags.
    if normalized.contains("googleusercontent.com/") {
        if let Some(eq_idx) = normalized.rfind('=') {
            let prefix = &normalized[..eq_idx];
            let suffix = &normalized[eq_idx + 1..];
            if let Some(rest) = suffix.strip_prefix('w') {
                let w_digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
                if !w_digits.is_empty() {
                    let after_w = &rest[w_digits.len()..];
                    if let Some(after_h_prefix) = after_w.strip_prefix("-h") {
                        let h_digits: String = after_h_prefix
                            .chars()
                            .take_while(|c| c.is_ascii_digit())
                            .collect();
                        if !h_digits.is_empty() {
                            let tail = &after_h_prefix[h_digits.len()..];
                            if let (Ok(w), Ok(h)) = (w_digits.parse::<u32>(), h_digits.parse::<u32>()) {
                                if w == h && w < 544 {
                                    return format!("{prefix}=w544-h544{tail}");
                                }
                            }
                        }
                    }
                }
            } else if let Some(rest) = suffix.strip_prefix('s') {
                let s_digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
                if !s_digits.is_empty() {
                    let tail = &rest[s_digits.len()..];
                    if let Ok(size) = s_digits.parse::<u32>() {
                        if size > 0 && size < 544 {
                            return format!("{prefix}=s544{tail}");
                        }
                    }
                }
            }
        }
    }

    normalized
}

pub(crate) fn last_thumbnail_url(node: Option<&Value>) -> Option<String> {
    let node = node?;
    let thumbs = node
        .get("thumbnails")
        .and_then(Value::as_array)
        .or_else(|| node.as_array())?;
    let best = thumbs
        .iter()
        .enumerate()
        .filter(|(_, t)| t.get("url").and_then(Value::as_str).is_some())
        .max_by_key(|(idx, t)| {
            let w = t.get("width").and_then(Value::as_u64).unwrap_or(0);
            let h = t.get("height").and_then(Value::as_u64).unwrap_or(0);
            (w.max(h), *idx)
        })
        .map(|(_, t)| t)
        .or_else(|| thumbs.last())?;
    best.get("url")
        .and_then(Value::as_str)
        .map(upgrade_thumbnail_url)
}

pub(crate) fn walk_renderers<'a>(node: &'a Value, renderer_name: &str) -> Vec<&'a Value> {
    let mut found = Vec::new();
    walk_renderers_rec(node, renderer_name, &mut found);
    found
}

pub(super) fn is_ad_container_key(key: &str) -> bool {
    matches!(
        key,
        "adSlotRenderer"
            | "inFeedAdLayoutRenderer"
            | "promotedSparklesWebRenderer"
            | "promotedVideoRenderer"
            | "compactPromotedVideoRenderer"
            | "searchPyvRenderer"
            | "displayAdRenderer"
            | "feedAdRenderer"
            | "adBreakServiceRenderer"
            | "actionCompanionAdRenderer"
            | "bannerPromoRenderer"
            | "statementBannerRenderer"
            | "brandVideoSingletonRenderer"
            | "brandVideoShelfRenderer"
            | "fullWidthPortraitAdRenderer"
            | "adLayoutMetadata"
            | "adBadgeViewModel"
            | "adDetailsViewModel"
            | "videoDisplayFullButtonedAdRenderer"
            | "videoDisplayButtonGroupRenderer"
    ) || key.ends_with("AdRenderer")
        || key.ends_with("AdLayoutRenderer")
        || key.starts_with("promoted")
}

pub(super) fn is_ad_badge_text(text: &str) -> bool {
    let trimmed = text.trim().to_ascii_lowercase();
    matches!(
        trimmed.as_str(),
        "ad" | "anuncio" | "sponsored" | "patrocinado" | "promoted" | "promocionado"
    )
}

pub(super) fn badge_node_is_ad(node: &Value) -> bool {
    match node {
        Value::Object(map) => {
            for key in ["style", "badgeStyle"] {
                if let Some(s) = map.get(key).and_then(Value::as_str) {
                    let up = s.to_ascii_uppercase();
                    if up.contains("AD_BADGE") || up.contains("SPONSORED") {
                        return true;
                    }
                }
            }
            for key in ["label", "text"] {
                if let Some(s) = map.get(key).and_then(Value::as_str) {
                    if is_ad_badge_text(s) {
                        return true;
                    }
                }
            }
            map.values().any(badge_node_is_ad)
        }
        Value::Array(arr) => arr.iter().any(badge_node_is_ad),
        _ => false,
    }
}

pub(super) fn is_ad_renderer(node: &Value) -> bool {
    if let Some(map) = node.as_object() {
        for key in [
            "adSlotMetadata",
            "adBadge",
            "adBadgeViewModel",
            "adDetailsViewModel",
            "adLayoutMetadata",
        ] {
            if map.contains_key(key) {
                return true;
            }
        }
        if map.get("isAd").and_then(Value::as_bool) == Some(true) {
            return true;
        }
        if let Some(badges) = map.get("badges") {
            if badge_node_is_ad(badges) {
                return true;
            }
        }
    }
    for key in [
        "metadataBadgeRenderer",
        "badgeViewModel",
        "thumbnailBadgeViewModel",
    ] {
        for badge in walk_renderers(node, key) {
            if badge_node_is_ad(badge) {
                return true;
            }
        }
    }
    false
}

pub(super) fn extract_duration_and_live(node: &Value) -> (Option<u64>, Option<String>, bool) {
    // 1. Classic videoRenderer lengthText
    if let Some(raw) = text_from_node(node.get("lengthText")) {
        let trimmed = raw.trim().to_string();
        if let Some(secs) = parse_duration_text(&trimmed) {
            return (Some(secs), Some(trimmed), false);
        }
    }

    // 2. Classic thumbnailOverlays -> thumbnailOverlayTimeStatusRenderer
    let mut saw_live = false;
    for overlay in walk_renderers(node, "thumbnailOverlayTimeStatusRenderer") {
        if let Some(style) = overlay.get("style").and_then(Value::as_str) {
            if style.to_ascii_uppercase().contains("LIVE") {
                saw_live = true;
            }
        }
        if let Some(raw) = text_from_node(overlay.get("text")) {
            let trimmed = raw.trim().to_string();
            if let Some(secs) = parse_duration_text(&trimmed) {
                return (Some(secs), Some(trimmed), false);
            }
            let up = trimmed.to_ascii_uppercase();
            if up == "LIVE" || up == "EN VIVO" || up == "DIRECTO" {
                saw_live = true;
            }
        }
    }

    // 3. Modern lockupViewModel -> scan ALL thumbnailBadgeViewModel overlays
    for badge in walk_renderers(node, "thumbnailBadgeViewModel") {
        if let Some(style) = badge.get("badgeStyle").and_then(Value::as_str) {
            if style.to_ascii_uppercase().contains("LIVE") {
                saw_live = true;
            }
        }
        if let Some(raw) = badge.get("text").and_then(Value::as_str) {
            let trimmed = raw.trim().to_string();
            if let Some(secs) = parse_duration_text(&trimmed) {
                return (Some(secs), Some(trimmed), false);
            }
            let up = trimmed.to_ascii_uppercase();
            if up == "LIVE" || up == "EN VIVO" || up == "DIRECTO" {
                saw_live = true;
            }
        }
    }

    // 4. Fallback live detection via metadataBadgeRenderer
    if !saw_live {
        if let Some(arr) = node.get("badges").and_then(Value::as_array) {
            saw_live = arr.iter().any(|b| {
                b.pointer("/metadataBadgeRenderer/style")
                    .and_then(Value::as_str)
                    .map(|s| s.to_ascii_uppercase().contains("LIVE"))
                    .unwrap_or(false)
            });
        }
    }

    (None, None, saw_live)
}

pub(super) fn walk_renderers_rec<'a>(node: &'a Value, renderer_name: &str, out: &mut Vec<&'a Value>) {
    match node {
        Value::Object(map) => {
            if let Some(val) = map.get(renderer_name) {
                if val.is_object() {
                    out.push(val);
                }
            }
            for (k, v) in map {
                if is_ad_container_key(k) {
                    continue;
                }
                walk_renderers_rec(v, renderer_name, out);
            }
        }
        Value::Array(arr) => {
            for v in arr {
                walk_renderers_rec(v, renderer_name, out);
            }
        }
        _ => {}
    }
}

pub(super) fn is_members_only_text(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    lower.contains("members only")
        || lower.contains("members-only")
        || lower.contains("members first")
        || lower.contains("solo para miembros")
        || lower.contains("solo miembros")
        || lower.contains("miembros del canal")
        || lower.contains("join this channel")
}

pub(super) fn badge_node_is_members_only(node: &Value) -> bool {
    match node {
        Value::Object(map) => {
            for key in ["style", "badgeStyle"] {
                if let Some(s) = map.get(key).and_then(Value::as_str) {
                    if s.to_ascii_uppercase().contains("MEMBERS_ONLY") {
                        return true;
                    }
                }
            }
            for key in ["iconType", "iconName"] {
                if let Some(s) = map.get(key).and_then(Value::as_str) {
                    let up = s.to_ascii_uppercase();
                    if up.contains("SPONSORSHIP") || up.contains("MEMBERS_ONLY") {
                        return true;
                    }
                }
            }
            for key in ["label", "text", "accessibilityLabel"] {
                if let Some(s) = map.get(key).and_then(Value::as_str) {
                    if is_members_only_text(s) {
                        return true;
                    }
                }
            }
            map.values().any(badge_node_is_members_only)
        }
        Value::Array(arr) => arr.iter().any(badge_node_is_members_only),
        _ => false,
    }
}

pub(super) fn is_members_only_renderer(node: &Value) -> bool {
    if let Some(badges) = node.get("badges") {
        if badge_node_is_members_only(badges) {
            return true;
        }
    }
    if let Some(overlays) = node.get("thumbnailOverlays") {
        if badge_node_is_members_only(overlays) {
            return true;
        }
    }
    for key in [
        "metadataBadgeRenderer",
        "badgeViewModel",
        "thumbnailBadgeViewModel",
    ] {
        for badge in walk_renderers(node, key) {
            if badge_node_is_members_only(badge) {
                return true;
            }
        }
    }
    false
}

pub(super) fn is_members_only_playability(data: &Value) -> bool {
    let Some(ps) = data.get("playabilityStatus") else {
        return false;
    };
    if let Some(reason) = ps.get("reason").and_then(Value::as_str) {
        if is_members_only_text(reason) {
            return true;
        }
    }
    if let Some(sub) = ps
        .pointer("/errorScreen/playerErrorMessageRenderer/subreason")
        .and_then(|v| text_from_node(Some(v)))
    {
        if is_members_only_text(&sub) {
            return true;
        }
    }
    false
}
