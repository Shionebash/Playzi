use super::*;

/// Builds a `yt-dlp` format selector matching `backend/player.py`.
pub fn format_selector(quality: &str, vlc: bool, audio_only: bool) -> String {
    if audio_only || quality.eq_ignore_ascii_case("audio") {
        if vlc {
            return "bestaudio[protocol*=m3u8]/bestaudio[acodec!=none]/bestaudio/best".into();
        }
        return "bestaudio[acodec!=none]/bestaudio/best".into();
    }
    let max_h = quality_to_height(quality);
    if vlc {
        if let Some(h) = max_h {
            return format!(
                "best[height<={h}][protocol*=m3u8]/bestvideo[height<={h}][protocol*=m3u8]+bestaudio[protocol*=m3u8]/best[vcodec^=avc1][acodec!=none][height<={h}]/best[ext=mp4][acodec!=none][height<={h}]/best[height<={h}]/best"
            );
        }
        return "best[protocol*=m3u8]/bestvideo[protocol*=m3u8]+bestaudio[protocol*=m3u8]/best[vcodec^=avc1][acodec!=none]/best[ext=mp4][acodec!=none]/best"
            .into();
    }
    if let Some(h) = max_h {
        format!(
            "bestvideo[height<={h}]+bestaudio/best[height<={h}]/best"
        )
    } else {
        "bestvideo+bestaudio/best".into()
    }
}

pub fn quality_to_height(quality: &str) -> Option<u32> {
    let normalized = quality.trim().to_lowercase();
    match normalized.as_str() {
        "best" | "auto" | "" => None,
        "4320p" | "8k" => Some(4320),
        "2160p" | "4k" => Some(2160),
        "1440p" | "2k" => Some(1440),
        "1080p" => Some(1080),
        "720p" => Some(720),
        "480p" => Some(480),
        "360p" => Some(360),
        "240p" => Some(240),
        "144p" => Some(144),
        other => {
            let digits: String = other.chars().filter(|c| c.is_ascii_digit()).collect();
            digits.parse::<u32>().ok().filter(|&h| h >= 144)
        }
    }
}


pub(super) fn is_hls_url(url: &str) -> bool {
    let lower = url.to_lowercase();
    lower.contains(".m3u8") || lower.contains("hls_playlist") || lower.contains("/manifest/hls")
}

pub(super) fn is_drc_format(f: &StreamFormat) -> bool {
    f.format_id.to_ascii_lowercase().ends_with("-drc")
}

pub(super) fn is_original_audio_track(f: &StreamFormat) -> bool {
    f.language_name.as_deref().is_some_and(|n| {
        let lc = n.to_ascii_lowercase();
        lc.contains("original") || lc.contains("default")
    })
}

pub(super) fn format_id_numeric_suffix(format_id: &str) -> Option<u32> {
    let (_, suffix) = format_id.rsplit_once('-')?;
    suffix.parse::<u32>().ok()
}

/// Ranks audio tracks so original/default tracks always beat dubbed tracks (`-1`, `-2`, `-3`).
pub(super) fn audio_track_priority(f: &StreamFormat) -> u8 {
    if let Some(name) = f.language_name.as_deref() {
        let lc = name.to_ascii_lowercase();
        if lc.contains("original") {
            return 4;
        }
        if lc.contains("default") {
            return 3;
        }
    }
    if f.language.is_none() {
        return 2;
    }
    match format_id_numeric_suffix(&f.format_id) {
        None | Some(0) => 1,
        Some(_) => 0,
    }
}

pub(super) fn format_matches_audio_lang(f: &StreamFormat, target_lang: &str) -> bool {
    let target = target_lang.trim().to_ascii_lowercase();
    if target.is_empty() {
        return false;
    }
    if target == "default" {
        return is_original_audio_track(f) || f.language.is_none();
    }
    let Some(lang) = f.language.as_deref() else {
        return false;
    };
    let lang_lc = lang.trim().to_ascii_lowercase();
    if lang_lc == target {
        return true;
    }
    let target_base = target.split(['-', '_']).next().unwrap_or(&target);
    let lang_base = lang_lc.split(['-', '_']).next().unwrap_or(&lang_lc);
    !target_base.is_empty() && target_base == lang_base
}

pub(super) fn compare_audio_preference(a: &StreamFormat, b: &StreamFormat) -> std::cmp::Ordering {
    let sa = a.abr.or(a.tbr).unwrap_or(0.0);
    let sb = b.abr.or(b.tbr).unwrap_or(0.0);
    audio_track_priority(a)
        .cmp(&audio_track_priority(b))
        .then_with(|| sa.partial_cmp(&sb).unwrap_or(std::cmp::Ordering::Equal))
        .then_with(|| {
            // Prefer lower track index (e.g. 140-0 over 140-3) on bitrate tie.
            let suf_a = format_id_numeric_suffix(&a.format_id).unwrap_or(0);
            let suf_b = format_id_numeric_suffix(&b.format_id).unwrap_or(0);
            suf_b.cmp(&suf_a)
        })
        .then_with(|| {
            let ia = a.format_id.parse::<u32>().unwrap_or(0);
            let ib = b.format_id.parse::<u32>().unwrap_or(0);
            ia.cmp(&ib)
        })
}

#[cfg(test)]
pub(super) fn select_best_hls_audio(formats: &[StreamFormat]) -> Option<StreamFormat> {
    select_best_hls_audio_for_lang(formats, None)
}

pub(super) fn select_best_hls_audio_for_lang(
    formats: &[StreamFormat],
    audio_lang: Option<&str>,
) -> Option<StreamFormat> {
    let all_hls: Vec<&StreamFormat> = formats
        .iter()
        .filter(|f| {
            is_hls_url(&f.url)
                && (f.vcodec.is_empty() || f.vcodec == "none")
                && !f.ext.eq_ignore_ascii_case("mhtml")
        })
        .collect();
    let non_drc: Vec<&StreamFormat> = all_hls
        .iter()
        .copied()
        .filter(|f| !is_drc_format(f))
        .collect();
    let base_pool = if !non_drc.is_empty() { non_drc } else { all_hls };
    let pool = if let Some(lang) = audio_lang {
        let matched: Vec<&StreamFormat> = base_pool
            .iter()
            .copied()
            .filter(|f| format_matches_audio_lang(f, lang))
            .collect();
        if !matched.is_empty() {
            matched
        } else {
            base_pool
        }
    } else {
        base_pool
    };
    pool.into_iter()
        .max_by(|a, b| compare_audio_preference(a, b))
        .cloned()
}

pub(super) fn is_isobmff_container(f: &StreamFormat) -> bool {
    if let Some(mt) = f.mime_type.as_deref() {
        let mt_lc = mt.to_ascii_lowercase();
        if mt_lc.starts_with("video/mp4") || mt_lc.starts_with("audio/mp4") {
            return true;
        }
        if mt_lc.starts_with("video/webm") || mt_lc.starts_with("audio/webm") {
            return false;
        }
    }
    matches!(f.ext.to_ascii_lowercase().as_str(), "mp4" | "m4a")
}

pub(crate) fn is_dash_format(f: &StreamFormat) -> bool {
    // Video.js VHS requires ISOBMFF sidx boxes for SegmentBase DASH manifests;
    // WebM uses EBML Cues which fails with MEDIA_ERR_SRC_NOT_SUPPORTED.
    !is_hls_url(&f.url)
        && is_isobmff_container(f)
        && f.init_range.as_deref().is_some_and(|s| !s.is_empty())
        && f.index_range.as_deref().is_some_and(|s| !s.is_empty())
}

pub(super) fn video_compat_tier(f: &StreamFormat) -> u8 {
    let is_hls = is_hls_url(&f.url);
    let is_dash = is_dash_format(f);
    let has_audio = !f.acodec.is_empty() && f.acodec != "none";
    let vcodec = f.vcodec.to_lowercase();
    if is_hls && has_audio {
        5
    } else if (is_hls || is_dash) && vcodec.starts_with("avc1") {
        4
    } else if (is_hls || is_dash)
        && (vcodec.starts_with("vp09.00") || vcodec == "vp09" || vcodec == "vp9")
    {
        // Prefer 8-bit SDR VP9 (Profile 0) over 10-bit HDR VP9 (Profile 2) for universal MSE playback.
        3
    } else if (is_hls || is_dash) && (vcodec.starts_with("vp09") || vcodec.starts_with("vp9")) {
        2
    } else if is_hls || is_dash {
        1
    } else {
        0
    }
}

pub(super) fn collect_playable_videos<'a>(
    formats: &'a [StreamFormat],
    has_hls_audio: bool,
    has_dash_audio: bool,
) -> Vec<&'a StreamFormat> {
    let all_video: Vec<&StreamFormat> = formats
        .iter()
        .filter(|f| !f.vcodec.is_empty() && f.vcodec != "none")
        .collect();

    // Include all playable HLS formats: muxed HLS (m3u8 with audio) plus video-only HLS
    // (including 1440p/2160p VP9/AV1 HLS) whenever a separate HLS audio playlist is available.
    let hls_playable: Vec<&StreamFormat> = all_video
        .iter()
        .copied()
        .filter(|f| {
            is_hls_url(&f.url)
                && (has_hls_audio || (!f.acodec.is_empty() && f.acodec != "none"))
        })
        .collect();
    if !hls_playable.is_empty() {
        return hls_playable;
    }

    // Include DASH adaptive video-only streams (InnerTube IOS fast path) when DASH audio exists.
    if has_dash_audio {
        let dash_playable: Vec<&StreamFormat> = all_video
            .iter()
            .copied()
            .filter(|f| is_dash_format(f))
            .collect();
        if !dash_playable.is_empty() {
            return dash_playable;
        }
    }

    // Otherwise prefer muxed direct HTTP (e.g. itag 18 mp4) over silent video-only streams.
    let http_muxed: Vec<&StreamFormat> = all_video
        .iter()
        .copied()
        .filter(|f| !is_hls_url(&f.url) && !f.acodec.is_empty() && f.acodec != "none")
        .collect();
    if !http_muxed.is_empty() {
        return http_muxed;
    }

    let hls_any: Vec<&StreamFormat> = all_video
        .iter()
        .copied()
        .filter(|f| is_hls_url(&f.url))
        .collect();
    if !hls_any.is_empty() {
        return hls_any;
    }

    all_video
}

pub(super) fn extract_available_qualities(
    formats: &[StreamFormat],
    has_hls_audio: bool,
    has_dash_audio: bool,
) -> Vec<String> {
    let playable = collect_playable_videos(formats, has_hls_audio, has_dash_audio);
    let mut heights: Vec<u32> = playable
        .into_iter()
        .filter_map(|f| f.height)
        .filter(|&h| h >= 144)
        .collect();
    heights.sort_unstable_by(|a, b| b.cmp(a));
    heights.dedup();
    heights.into_iter().map(|h| format!("{h}p")).collect()
}

#[cfg(test)]
pub(super) fn select_best_video(
    formats: &[StreamFormat],
    max_height: Option<u32>,
    has_hls_audio: bool,
    has_dash_audio: bool,
) -> Option<StreamFormat> {
    select_best_video_for_lang(formats, max_height, has_hls_audio, has_dash_audio, None)
}

pub(super) fn select_best_video_for_lang(
    formats: &[StreamFormat],
    max_height: Option<u32>,
    has_hls_audio: bool,
    has_dash_audio: bool,
    audio_lang: Option<&str>,
) -> Option<StreamFormat> {
    let mut candidates = collect_playable_videos(formats, has_hls_audio, has_dash_audio);
    if let Some(limit) = max_height {
        let within: Vec<&StreamFormat> = candidates
            .iter()
            .copied()
            .filter(|f| f.height.unwrap_or(0) <= limit)
            .collect();
        if !within.is_empty() {
            candidates = within;
        }
    }
    if let Some(lang) = audio_lang {
        let lang_matched: Vec<&StreamFormat> = candidates
            .iter()
            .copied()
            .filter(|f| {
                !f.acodec.is_empty()
                    && f.acodec != "none"
                    && format_matches_audio_lang(f, lang)
            })
            .collect();
        if !lang_matched.is_empty() {
            candidates = lang_matched;
        }
    }
    candidates
        .into_iter()
        .max_by(|a, b| {
            let ha = a.height.unwrap_or(0);
            let hb = b.height.unwrap_or(0);
            ha.cmp(&hb)
                .then_with(|| video_compat_tier(a).cmp(&video_compat_tier(b)))
                .then_with(|| {
                    // For muxed formats carrying embedded audio (e.g. HLS 96-0..96-3),
                    // prefer the original/default language track over dubbed variants.
                    let pa = if !a.acodec.is_empty() && a.acodec != "none" {
                        audio_track_priority(a)
                    } else {
                        2
                    };
                    let pb = if !b.acodec.is_empty() && b.acodec != "none" {
                        audio_track_priority(b)
                    } else {
                        2
                    };
                    pa.cmp(&pb)
                })
                .then_with(|| {
                    a.fps
                        .unwrap_or(0.0)
                        .partial_cmp(&b.fps.unwrap_or(0.0))
                        .unwrap_or(std::cmp::Ordering::Equal)
                })
                .then_with(|| {
                    a.tbr
                        .unwrap_or(0.0)
                        .partial_cmp(&b.tbr.unwrap_or(0.0))
                        .unwrap_or(std::cmp::Ordering::Equal)
                })
                .then_with(|| {
                    let suf_a = format_id_numeric_suffix(&a.format_id).unwrap_or(0);
                    let suf_b = format_id_numeric_suffix(&b.format_id).unwrap_or(0);
                    suf_b.cmp(&suf_a)
                })
        })
        .cloned()
}

#[cfg(test)]
pub(super) fn select_best_audio(formats: &[StreamFormat]) -> Option<StreamFormat> {
    select_best_audio_for_lang(formats, None)
}

pub(super) fn select_best_audio_for_lang(
    formats: &[StreamFormat],
    audio_lang: Option<&str>,
) -> Option<StreamFormat> {
    // 1. Prefer audio-only HLS (e.g. itag 234/233) first: YouTube's HLS audio manifests
    // consistently return HTTP 200 without DASH 403 throttling on direct range probes.
    if let Some(hls_aud) = select_best_hls_audio_for_lang(formats, audio_lang) {
        return Some(hls_aud);
    }
    let audio_only: Vec<&StreamFormat> = formats
        .iter()
        .filter(|f| {
            (f.vcodec.is_empty() || f.vcodec == "none")
                && !f.acodec.is_empty()
                && f.acodec != "none"
        })
        .collect();
    let pool = if !audio_only.is_empty() {
        audio_only
    } else {
        let hls_audio: Vec<&StreamFormat> = formats
            .iter()
            .filter(|f| is_hls_url(&f.url) && !f.acodec.is_empty() && f.acodec != "none")
            .collect();
        if !hls_audio.is_empty() {
            hls_audio
        } else {
            formats
                .iter()
                .filter(|f| !f.acodec.is_empty() && f.acodec != "none")
                .collect()
        }
    };

    let non_drc: Vec<&StreamFormat> = pool
        .iter()
        .copied()
        .filter(|f| !is_drc_format(f))
        .collect();
    let non_drc_pool = if !non_drc.is_empty() { non_drc } else { pool };

    // Prefer ISOBMFF DASH audio (audio/mp4 / m4a with init+index ranges) over WebM/Opus
    // so DASH MPD manifests always pair ISOBMFF video + ISOBMFF audio for Video.js VHS.
    let dash_mp4: Vec<&StreamFormat> = non_drc_pool
        .iter()
        .copied()
        .filter(|f| is_dash_format(f))
        .collect();
    let base_pool = if !dash_mp4.is_empty() {
        dash_mp4
    } else {
        non_drc_pool
    };
    let final_pool = if let Some(lang) = audio_lang {
        let matched: Vec<&StreamFormat> = base_pool
            .iter()
            .copied()
            .filter(|f| format_matches_audio_lang(f, lang))
            .collect();
        if !matched.is_empty() {
            matched
        } else {
            base_pool
        }
    } else {
        base_pool
    };

    final_pool
        .into_iter()
        .max_by(|a, b| compare_audio_preference(a, b))
        .cloned()
}


pub(super) fn extract_audio_tracks(formats: &[StreamFormat]) -> Vec<AudioTrack> {
    let mut best_by_lang: HashMap<String, AudioTrack> = HashMap::new();
    for f in formats {
        if f.acodec.is_empty() || f.acodec == "none" {
            continue;
        }
        if !f.vcodec.is_empty() && f.vcodec != "none" {
            continue;
        }
        if is_drc_format(f) {
            continue;
        }
        let lang = f.language.clone().unwrap_or_else(|| "default".into());
        let label = f
            .language_name
            .clone()
            .unwrap_or_else(|| lang.clone());
        let is_default = lang == "default" || is_original_audio_track(f);
        let bitrate = f.abr.or(f.tbr).unwrap_or(0.0);
        let replace = match best_by_lang.get(&lang) {
            None => true,
            Some(existing) => {
                (is_default && !existing.is_default)
                    || (is_default == existing.is_default && bitrate > existing.abr.unwrap_or(0.0))
            }
        };
        if replace {
            best_by_lang.insert(
                lang.clone(),
                AudioTrack {
                    lang: lang.clone(),
                    label,
                    format_id: f.format_id.clone(),
                    abr: f.abr.or(f.tbr),
                    acodec: f.acodec.clone(),
                    is_default,
                },
            );
        }
    }
    let mut tracks: Vec<AudioTrack> = best_by_lang.into_values().collect();
    tracks.sort_by(|a, b| {
        b.is_default
            .cmp(&a.is_default)
            .then_with(|| a.lang.cmp(&b.lang))
    });
    tracks
}

pub fn extract_url_expire(raw_url: &str) -> Option<i64> {
    let parsed = Url::parse(raw_url).ok()?;
    for (k, v) in parsed.query_pairs() {
        if k == "expire" {
            if let Ok(ts) = v.parse::<i64>() {
                return Some(ts);
            }
        }
    }
    if let Some(mut segments) = parsed.path_segments() {
        while let Some(seg) = segments.next() {
            if seg == "expire" {
                if let Some(val) = segments.next() {
                    if let Ok(ts) = val.parse::<i64>() {
                        return Some(ts);
                    }
                }
            }
        }
    }
    None
}
