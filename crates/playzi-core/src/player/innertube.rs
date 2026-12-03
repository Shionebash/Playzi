use super::*;

/// Parses `yt-dlp --dump-single-json` output into normalized `ResolvedStreamInfo`.
pub(super) fn parse_ytdlp_raw_video(raw: &Value, original_url: &str) -> CachedRawVideo {
    let duration = raw
        .get("duration")
        .and_then(Value::as_f64)
        .unwrap_or(0.0);
    let id = raw
        .get("id")
        .and_then(Value::as_str)
        .map(str::to_string)
        .or_else(|| extract_video_id(original_url))
        .unwrap_or_default();
    let title = raw
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or(original_url)
        .to_string();
    let channel = raw
        .get("channel")
        .or_else(|| raw.get("uploader"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let thumbnail = raw
        .get("thumbnail")
        .and_then(Value::as_str)
        .map(str::to_string)
        .unwrap_or_else(|| {
            if !id.is_empty() {
                format!("https://i.ytimg.com/vi/{id}/hqdefault.jpg")
            } else {
                String::new()
            }
        });
    let webpage_url = raw
        .get("webpage_url")
        .and_then(Value::as_str)
        .unwrap_or(original_url)
        .to_string();

    let formats: Vec<StreamFormat> = raw
        .get("formats")
        .and_then(Value::as_array)
        .map(|arr| arr.iter().filter_map(parse_format_value).collect())
        .unwrap_or_default();

    let direct_url = raw
        .get("url")
        .and_then(Value::as_str)
        .filter(|s| s.starts_with("http"))
        .map(str::to_string);

    let expires_at = formats
        .iter()
        .filter_map(|f| extract_url_expire(&f.url))
        .chain(direct_url.as_deref().and_then(extract_url_expire))
        .min();

    let item = json!({
        "id": id,
        "title": title,
        "channel": channel,
        "thumbnail": thumbnail,
        "url": webpage_url,
        "duration": duration as u64,
        "durationText": format_duration((duration > 0.0).then_some(duration as u64)),
    });

    let loudness_db = raw
        .get("loudnessDb")
        .or_else(|| raw.get("loudness_db"))
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite() && (-60.0..=30.0).contains(v));

    CachedRawVideo {
        item,
        duration,
        formats,
        direct_url,
        loudness_db,
        expires_at,
        cached_at: Instant::now(),
        from_ytdlp: true,
    }
}

pub fn parse_ytdlp_info_json(
    raw: &Value,
    original_url: &str,
    quality: &str,
    audio_only: bool,
) -> ResolvedStreamInfo {
    parse_ytdlp_raw_video(raw, original_url).project(quality, audio_only)
}

pub(super) fn parse_innertube_range(obj: Option<&Value>) -> Option<String> {
    let map = obj?.as_object()?;
    let start = map
        .get("start")
        .and_then(|v| v.as_str().map(str::to_string).or_else(|| v.as_u64().map(|n| n.to_string())))?;
    let end = map
        .get("end")
        .and_then(|v| v.as_str().map(str::to_string).or_else(|| v.as_u64().map(|n| n.to_string())))?;
    if start.is_empty() || end.is_empty() {
        return None;
    }
    Some(format!("{start}-{end}"))
}

pub(super) fn parse_innertube_mime(raw_mime: &str) -> (String, String, String, String) {
    let mut parts = raw_mime.split(';');
    let base_mime = parts.next().unwrap_or("").trim().to_ascii_lowercase();
    let ext = match base_mime.as_str() {
        "video/mp4" => "mp4",
        "audio/mp4" => "m4a",
        "video/webm" | "audio/webm" => "webm",
        _ => "",
    }
    .to_string();

    let mut codecs_str = String::new();
    for part in parts {
        let p = part.trim();
        if let Some(rest) = p.strip_prefix("codecs=") {
            codecs_str = rest.trim_matches('"').trim_matches('\'').trim().to_string();
            break;
        }
    }

    let (vcodec, acodec) = if base_mime.starts_with("video/") {
        if let Some((v, a)) = codecs_str.split_once(',') {
            (v.trim().to_string(), a.trim().to_string())
        } else if !codecs_str.is_empty() {
            (codecs_str, "none".to_string())
        } else {
            ("unknown".to_string(), "none".to_string())
        }
    } else if base_mime.starts_with("audio/") {
        (
            "none".to_string(),
            if codecs_str.is_empty() {
                "unknown".to_string()
            } else {
                codecs_str
            },
        )
    } else {
        ("none".to_string(), "none".to_string())
    };

    (base_mime, ext, vcodec, acodec)
}

pub(super) fn parse_innertube_format(v: &Value) -> Option<StreamFormat> {
    let url = v.get("url").and_then(Value::as_str)?;
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return None;
    }
    let raw_mime = v.get("mimeType").and_then(Value::as_str).unwrap_or("");
    let (mime_type, ext, vcodec, acodec) = parse_innertube_mime(raw_mime);
    let itag = v.get("itag").and_then(Value::as_u64).unwrap_or(0);
    let is_drc = v.get("isDrc").and_then(Value::as_bool).unwrap_or(false);

    let bitrate_kbps = v
        .get("averageBitrate")
        .or_else(|| v.get("bitrate"))
        .and_then(Value::as_f64)
        .map(|b| b / 1000.0);
    let is_audio_only = vcodec == "none" && acodec != "none";

    let audio_track = v.get("audioTrack");
    let audio_is_default = audio_track
        .and_then(|t| t.get("audioIsDefault"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let language = audio_track
        .and_then(|t| t.get("id"))
        .and_then(Value::as_str)
        .map(|s| s.split('.').next().unwrap_or(s).to_string())
        .filter(|s| !s.is_empty());
    let mut language_name = audio_track
        .and_then(|t| t.get("displayName"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    if audio_is_default {
        match &mut language_name {
            Some(name)
                if !name.to_ascii_lowercase().contains("original")
                    && !name.to_ascii_lowercase().contains("default") =>
            {
                name.push_str(" (default)");
            }
            None => {
                language_name = Some("original (default)".to_string());
            }
            _ => {}
        }
    }
    let format_id = if is_drc {
        format!("{itag}-drc")
    } else if !audio_is_default
        && let Some(lang) = language.as_deref()
    {
        format!("{itag}-{lang}")
    } else {
        itag.to_string()
    };

    let asr = v.get("audioSampleRate").and_then(|n| {
        n.as_u64()
            .map(|x| x as u32)
            .or_else(|| n.as_str().and_then(|s| s.parse::<u32>().ok()))
    });
    let audio_channels = v
        .get("audioChannels")
        .and_then(Value::as_u64)
        .map(|n| n as u32);
    let content_length = v.get("contentLength").and_then(|n| {
        n.as_u64()
            .or_else(|| n.as_str().and_then(|s| s.parse::<u64>().ok()))
    });

    let mut http_headers = HashMap::new();
    http_headers.insert("User-Agent".into(), IOS_INNERTUBE_USER_AGENT.into());

    Some(StreamFormat {
        format_id,
        url: url.to_string(),
        ext,
        vcodec,
        acodec,
        width: v.get("width").and_then(Value::as_u64).map(|n| n as u32),
        height: v.get("height").and_then(Value::as_u64).map(|n| n as u32),
        fps: v.get("fps").and_then(Value::as_f64),
        tbr: bitrate_kbps,
        abr: if is_audio_only { bitrate_kbps } else { None },
        language,
        language_name,
        mime_type: if mime_type.is_empty() {
            None
        } else {
            Some(mime_type)
        },
        init_range: parse_innertube_range(v.get("initRange")),
        index_range: parse_innertube_range(v.get("indexRange")),
        asr,
        audio_channels,
        content_length,
        http_headers,
    })
}

#[cfg(test)]
pub(super) fn compute_ios_tail_probe_range(content_length: Option<u64>) -> String {
    match content_length {
        Some(len) if len > 2048 => format!("bytes={}-{}", len - 1024, len - 1),
        Some(len) if len > 1 => format!("bytes=0-{}", len - 1),
        _ => "bytes=1500000-1501023".to_string(),
    }
}

pub(super) fn parse_innertube_player_json(
    data: &Value,
    video_id: &str,
    original_url: &str,
) -> Result<CachedRawVideo> {
    let status = data
        .get("playabilityStatus")
        .and_then(|p| p.get("status"))
        .and_then(Value::as_str)
        .unwrap_or("");
    if status != "OK" {
        let reason = data
            .get("playabilityStatus")
            .and_then(|p| p.get("reason"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        let detail = if reason.is_empty() {
            format!("InnerTube playabilityStatus={status}")
        } else {
            format!("InnerTube playabilityStatus={status}: {reason}")
        };
        return Err(CoreError::External(detail));
    }

    let details = data.get("videoDetails").ok_or_else(|| {
        CoreError::External("InnerTube response missing videoDetails".into())
    })?;
    if details
        .get("isLive")
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        return Err(CoreError::External(
            "Live streams fall back to yt-dlp HLS".into(),
        ));
    }

    let streaming = data.get("streamingData").ok_or_else(|| {
        CoreError::External("InnerTube response missing streamingData".into())
    })?;

    let mut formats = Vec::new();
    for key in ["formats", "adaptiveFormats"] {
        if let Some(arr) = streaming.get(key).and_then(Value::as_array) {
            for entry in arr {
                if let Some(fmt) = parse_innertube_format(entry) {
                    formats.push(fmt);
                }
            }
        }
    }

    let has_dash_audio = formats
        .iter()
        .any(|f| (f.vcodec.is_empty() || f.vcodec == "none") && is_dash_format(f));
    let has_dash_video = formats
        .iter()
        .any(|f| !f.vcodec.is_empty() && f.vcodec != "none" && is_dash_format(f));
    let has_muxed = formats.iter().any(|f| {
        !f.vcodec.is_empty()
            && f.vcodec != "none"
            && !f.acodec.is_empty()
            && f.acodec != "none"
    });
    if !(has_dash_audio && has_dash_video) && !has_muxed {
        return Err(CoreError::External(
            "InnerTube response has no playable DASH or muxed formats".into(),
        ));
    }

    let duration = details
        .get("lengthSeconds")
        .and_then(|v| {
            v.as_str()
                .and_then(|s| s.parse::<f64>().ok())
                .or_else(|| v.as_f64())
        })
        .unwrap_or(0.0);
    let id = details
        .get("videoId")
        .and_then(Value::as_str)
        .unwrap_or(video_id)
        .to_string();
    let title = details
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or(original_url)
        .to_string();
    let channel = details
        .get("author")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let thumbnail = details
        .get("thumbnail")
        .and_then(|t| t.get("thumbnails"))
        .and_then(Value::as_array)
        .and_then(|arr| arr.last())
        .and_then(|t| t.get("url"))
        .and_then(Value::as_str)
        .map(str::to_string)
        .unwrap_or_else(|| format!("https://i.ytimg.com/vi/{id}/hqdefault.jpg"));

    let audio_config = data.get("playerConfig").and_then(|p| p.get("audioConfig"));
    let loudness_db = audio_config
        .and_then(|a| a.get("perceptualLoudnessDb"))
        .and_then(Value::as_f64)
        .map(|p| p + 14.0)
        .or_else(|| {
            audio_config
                .and_then(|a| a.get("loudnessDb"))
                .and_then(Value::as_f64)
        })
        .filter(|v| v.is_finite() && (-60.0..=30.0).contains(v));

    let expires_at = formats
        .iter()
        .filter_map(|f| extract_url_expire(&f.url))
        .min();

    let item = json!({
        "id": id,
        "title": title,
        "channel": channel,
        "thumbnail": thumbnail,
        "url": original_url,
        "duration": duration as u64,
        "durationText": format_duration((duration > 0.0).then_some(duration as u64)),
    });

    Ok(CachedRawVideo {
        item,
        duration,
        formats,
        direct_url: None,
        loudness_db,
        expires_at,
        cached_at: Instant::now(),
        from_ytdlp: false,
    })
}

pub(super) fn is_bot_check_error(msg: &str) -> bool {
    let lower = msg.to_ascii_lowercase();
    lower.contains("not a bot") || lower.contains("no eres un bot")
}

/// Extracts YouTube's `loudnessDb` (relative to -14 LUFS) from a watch page HTML response.
/// Falls back to `perceptualLoudnessDb + 14.0` when `loudnessDb` is absent.
pub fn parse_loudness_db_from_html(html: &str) -> Option<f64> {
    fn extract_json_f64(haystack: &str, key: &str) -> Option<f64> {
        let mut search = haystack;
        while let Some(idx) = search.find(key) {
            let after_key = &search[idx + key.len()..];
            let trimmed = after_key.trim_start();
            if let Some(rest) = trimmed.strip_prefix(':') {
                let num_start = rest.trim_start();
                let end = num_start
                    .find(|c: char| !(c.is_ascii_digit() || c == '.' || c == '-'))
                    .unwrap_or(num_start.len());
                if end > 0 {
                    if let Ok(v) = num_start[..end].parse::<f64>() {
                        if v.is_finite() && (-60.0..=30.0).contains(&v) {
                            return Some(v);
                        }
                    }
                }
            }
            search = &search[idx + key.len()..];
        }
        None
    }

    extract_json_f64(html, "\"perceptualLoudnessDb\"")
        .map(|p| p + 14.0)
        .filter(|v| v.is_finite() && (-60.0..=30.0).contains(v))
        .or_else(|| extract_json_f64(html, "\"loudnessDb\""))
}

/// Parses `yt-dlp --flat-playlist --dump-single-json` output into normalized `PlaylistItem`s.
pub fn parse_ytdlp_playlist_json(raw: &Value, fallback_url: &str) -> Vec<PlaylistItem> {
    let entries = match raw.get("entries").and_then(Value::as_array) {
        Some(arr) => arr,
        None => return Vec::new(),
    };

    let is_music = fallback_url.contains("music.youtube.com");
    let mut items = Vec::new();
    for entry in entries {
        if entry.is_null() {
            continue;
        }
        let id = entry
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let raw_url = entry
            .get("webpage_url")
            .or_else(|| entry.get("url"))
            .and_then(Value::as_str)
            .unwrap_or("");
        let url = if raw_url.starts_with("http://") || raw_url.starts_with("https://") {
            raw_url.to_string()
        } else if !id.is_empty() {
            if is_music {
                format!("https://music.youtube.com/watch?v={id}")
            } else {
                format!("https://www.youtube.com/watch?v={id}")
            }
        } else if !raw_url.is_empty() {
            format!("https://www.youtube.com/watch?v={raw_url}")
        } else {
            continue;
        };

        let title = entry
            .get("title")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .unwrap_or(&url)
            .to_string();
        let channel = entry
            .get("channel")
            .or_else(|| entry.get("uploader"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let thumbnail = entry
            .get("thumbnail")
            .and_then(Value::as_str)
            .map(str::to_string)
            .or_else(|| {
                entry
                    .get("thumbnails")
                    .and_then(Value::as_array)
                    .and_then(|arr| arr.last())
                    .and_then(|t| t.get("url"))
                    .and_then(Value::as_str)
                    .map(str::to_string)
            })
            .unwrap_or_else(|| {
                if !id.is_empty() {
                    format!("https://i.ytimg.com/vi/{id}/hqdefault.jpg")
                } else {
                    String::new()
                }
            });
        let duration_secs = entry
            .get("duration")
            .and_then(|v| v.as_u64().or_else(|| v.as_f64().map(|f| f.round() as u64)));
        let duration_text = format_duration(duration_secs);

        items.push(PlaylistItem {
            id,
            url,
            title,
            channel,
            thumbnail,
            duration_text,
        });
    }
    items
}

pub(super) fn parse_format_value(v: &Value) -> Option<StreamFormat> {
    let url = v.get("url").and_then(Value::as_str)?;
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return None;
    }
    let mut http_headers = HashMap::new();
    if let Some(obj) = v.get("http_headers").and_then(Value::as_object) {
        for (k, val) in obj {
            if let Some(s) = val.as_str() {
                http_headers.insert(k.clone(), s.to_string());
            }
        }
    }
    http_headers
        .entry("User-Agent".into())
        .or_insert_with(|| DEFAULT_USER_AGENT.into());

    Some(StreamFormat {
        format_id: v
            .get("format_id")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        url: url.to_string(),
        ext: v
            .get("ext")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        vcodec: v
            .get("vcodec")
            .and_then(Value::as_str)
            .unwrap_or("none")
            .to_string(),
        acodec: v
            .get("acodec")
            .and_then(Value::as_str)
            .unwrap_or("none")
            .to_string(),
        width: v.get("width").and_then(Value::as_u64).map(|n| n as u32),
        height: v.get("height").and_then(Value::as_u64).map(|n| n as u32),
        fps: v.get("fps").and_then(Value::as_f64),
        tbr: v.get("tbr").and_then(Value::as_f64),
        abr: v.get("abr").and_then(Value::as_f64),
        language: v
            .get("language")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_string),
        language_name: v
            .get("format_note")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_string),
        mime_type: None,
        init_range: None,
        index_range: None,
        asr: v.get("asr").and_then(Value::as_u64).map(|n| n as u32),
        audio_channels: v
            .get("audio_channels")
            .and_then(Value::as_u64)
            .map(|n| n as u32),
        content_length: v
            .get("filesize")
            .or_else(|| v.get("filesize_approx"))
            .and_then(Value::as_u64),
        http_headers,
    })
}
