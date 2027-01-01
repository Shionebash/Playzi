use super::*;

pub(super) fn parse_video_details(video_id: &str, player_data: &Value, next_data: &Value) -> VideoDetails {
    let video_details = player_data.get("videoDetails");
    let microformat = player_data
        .get("microformat")
        .and_then(|m| m.get("playerMicroformatRenderer"));

    let duration_secs = video_details
        .and_then(|d| d.get("lengthSeconds"))
        .and_then(|v| {
            v.as_str()
                .and_then(|s| s.parse::<f64>().ok())
                .or_else(|| v.as_f64())
        });

    let publish_date = microformat
        .and_then(|m| m.get("publishDate").or_else(|| m.get("uploadDate")))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let view_count = video_details
        .and_then(|d| d.get("viewCount"))
        .and_then(|v| {
            v.as_str()
                .and_then(|s| s.parse::<u64>().ok())
                .or_else(|| v.as_u64())
        });

    let short_desc = video_details
        .and_then(|d| d.get("shortDescription"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();

    let (next_desc, publish_date_text, relative_date_text, view_count_text, like_count_text) =
        extract_primary_and_secondary_info(next_data);

    let description = if next_desc.trim().len() >= short_desc.trim().len() && !next_desc.is_empty() {
        next_desc
    } else {
        short_desc
    };

    let mut chapters = extract_chapters_from_next(next_data, duration_secs);
    if chapters.is_empty() {
        chapters = parse_chapters_from_description(&description, duration_secs);
    }

    let (caption_tracks, translation_languages) = parse_caption_tracks(player_data);

    let storyboard = player_data
        .get("storyboards")
        .and_then(|s| s.get("playerStoryboardSpecRenderer"))
        .and_then(|r| r.get("spec"))
        .and_then(Value::as_str)
        .and_then(|spec| parse_storyboard_spec(spec, duration_secs));

    let (comments_continuation, comments_sort_options) = extract_comments_entry(next_data);

    VideoDetails {
        video_id: video_id.to_string(),
        description,
        publish_date,
        publish_date_text,
        relative_date_text,
        view_count,
        view_count_text,
        like_count_text,
        chapters,
        caption_tracks,
        translation_languages,
        storyboard,
        comments_continuation,
        comments_sort_options,
    }
}

pub(super) fn extract_text_runs(val: Option<&Value>) -> Option<String> {
    let v = val?;
    if let Some(s) = v.as_str() {
        let t = s.trim();
        return (!t.is_empty()).then(|| t.to_string());
    }
    if let Some(s) = v.get("simpleText").and_then(Value::as_str) {
        let t = s.trim();
        return (!t.is_empty()).then(|| t.to_string());
    }
    if let Some(s) = v.get("content").and_then(Value::as_str) {
        let t = s.trim();
        return (!t.is_empty()).then(|| t.to_string());
    }
    if let Some(runs) = v.get("runs").and_then(Value::as_array) {
        let joined: String = runs
            .iter()
            .filter_map(|r| r.get("text").and_then(Value::as_str))
            .collect();
        if !joined.trim().is_empty() {
            return Some(joined);
        }
    }
    None
}

pub(super) fn extract_primary_and_secondary_info(
    next_data: &Value,
) -> (
    String,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
) {
    let mut description = String::new();
    let mut publish_date_text = None;
    let mut relative_date_text = None;
    let mut view_count_text = None;
    let mut like_count_text = None;

    let contents = next_data
        .pointer("/contents/twoColumnWatchNextResults/results/results/contents")
        .and_then(Value::as_array);

    if let Some(arr) = contents {
        for item in arr {
            if let Some(primary) = item.get("videoPrimaryInfoRenderer") {
                if publish_date_text.is_none() {
                    publish_date_text = extract_text_runs(primary.get("dateText"));
                }
                if relative_date_text.is_none() {
                    relative_date_text = extract_text_runs(primary.get("relativeDateText"));
                }
                if view_count_text.is_none() {
                    view_count_text = extract_text_runs(
                        primary.pointer("/viewCount/videoViewCountRenderer/viewCount"),
                    )
                    .or_else(|| {
                        extract_text_runs(
                            primary.pointer("/viewCount/videoViewCountRenderer/shortViewCount"),
                        )
                    });
                }
                if like_count_text.is_none() {
                    like_count_text = extract_like_count_text(primary);
                }
            }
            if let Some(secondary) = item.get("videoSecondaryInfoRenderer") {
                if description.is_empty() {
                    if let Some(content) = secondary
                        .pointer("/attributedDescription/content")
                        .and_then(Value::as_str)
                    {
                        description = content.to_string();
                    } else if let Some(d) = extract_text_runs(secondary.get("description")) {
                        description = d;
                    }
                }
            }
        }
    }

    (
        description,
        publish_date_text,
        relative_date_text,
        view_count_text,
        like_count_text,
    )
}

pub(super) fn extract_like_count_text(primary: &Value) -> Option<String> {
    let buttons = primary
        .pointer("/videoActions/menuRenderer/topLevelButtons")
        .and_then(Value::as_array)?;
    for btn in buttons {
        if let Some(title) = btn
            .pointer("/segmentedLikeDislikeButtonViewModel/likeButtonViewModel/likeButtonViewModel/toggleButtonViewModel/toggleButtonViewModel/defaultButtonViewModel/buttonViewModel/title")
            .and_then(Value::as_str)
        {
            if !title.trim().is_empty() {
                return Some(title.trim().to_string());
            }
        }
        if let Some(t) = extract_text_runs(
            btn.pointer("/segmentedLikeDislikeButtonRenderer/likeButton/toggleButtonRenderer/defaultText"),
        ) {
            return Some(t);
        }
    }
    None
}

pub(super) fn extract_chapters_from_next(next_data: &Value, duration_secs: Option<f64>) -> Vec<VideoChapter> {
    let mut chapters = Vec::new();
    let mut stack = vec![next_data];
    while let Some(node) = stack.pop() {
        match node {
            Value::Object(map) => {
                if let Some(ch) = map.get("chapterRenderer") {
                    let title = extract_text_runs(ch.get("title")).unwrap_or_default();
                    let start_ms = ch
                        .get("timeRangeStartMillis")
                        .and_then(|v| {
                            v.as_u64()
                                .or_else(|| v.as_str().and_then(|s| s.parse::<u64>().ok()))
                        });
                    if !title.is_empty() {
                        if let Some(ms) = start_ms {
                            chapters.push(VideoChapter {
                                title,
                                start_time: ms as f64 / 1000.0,
                                end_time: None,
                            });
                        }
                    }
                    continue;
                }
                for v in map.values() {
                    if v.is_object() || v.is_array() {
                        stack.push(v);
                    }
                }
            }
            Value::Array(arr) => {
                for v in arr.iter().rev() {
                    if v.is_object() || v.is_array() {
                        stack.push(v);
                    }
                }
            }
            _ => {}
        }
    }
    finalize_chapters(chapters, duration_secs)
}

pub(super) fn finalize_chapters(mut chapters: Vec<VideoChapter>, duration_secs: Option<f64>) -> Vec<VideoChapter> {
    if chapters.is_empty() {
        return chapters;
    }
    chapters.sort_by(|a, b| {
        a.start_time
            .partial_cmp(&b.start_time)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    chapters.dedup_by(|a, b| (a.start_time - b.start_time).abs() < 0.5);
    for i in 0..chapters.len() {
        if i + 1 < chapters.len() {
            chapters[i].end_time = Some(chapters[i + 1].start_time);
        } else if let Some(dur) = duration_secs {
            if dur > chapters[i].start_time {
                chapters[i].end_time = Some(dur);
            }
        }
    }
    chapters
}

pub fn parse_chapters_from_description(
    description: &str,
    duration_secs: Option<f64>,
) -> Vec<VideoChapter> {
    static TS_RE: OnceLock<Regex> = OnceLock::new();
    let re = TS_RE.get_or_init(|| {
        Regex::new(r"(?:^|[\s(\[])(?:(\d{1,2}):)?(\d{1,2}):(\d{2})(?:[\s)\]]|$)").unwrap()
    });

    let mut chapters = Vec::new();
    for raw_line in description.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.len() > 240 {
            continue;
        }
        let Some(caps) = re.captures(line) else {
            continue;
        };
        let hours: u64 = caps
            .get(1)
            .and_then(|m| m.as_str().parse().ok())
            .unwrap_or(0);
        let mins: u64 = caps
            .get(2)
            .and_then(|m| m.as_str().parse().ok())
            .unwrap_or(0);
        let secs: u64 = caps
            .get(3)
            .and_then(|m| m.as_str().parse().ok())
            .unwrap_or(0);
        if mins >= 60 || secs >= 60 {
            continue;
        }
        let start = (hours * 3600 + mins * 60 + secs) as f64;
        if let Some(dur) = duration_secs {
            if dur > 0.0 && start >= dur {
                continue;
            }
        }
        let full_match = caps.get(0).unwrap();
        let before = line[..full_match.start()].trim();
        let after = line[full_match.end()..].trim();
        let raw_title = if !after.is_empty() { after } else { before };
        let title = raw_title
            .trim_matches(|c: char| matches!(c, '-' | '–' | '—' | ':' | '|' | '•' | '·' | ')' | ']' | ' '))
            .trim()
            .to_string();
        if title.is_empty() {
            continue;
        }
        chapters.push(VideoChapter {
            title,
            start_time: start,
            end_time: None,
        });
    }

    if chapters.len() < 2 {
        return Vec::new();
    }
    let finalized = finalize_chapters(chapters, duration_secs);
    // Require ascending timestamps starting near the beginning or at least 2 distinct entries
    if finalized.len() < 2 {
        return Vec::new();
    }
    finalized
}

pub fn parse_caption_tracks(player_data: &Value) -> (Vec<CaptionTrack>, Vec<TranslationLanguage>) {
    let renderer = match player_data
        .get("captions")
        .and_then(|c| c.get("playerCaptionsTracklistRenderer"))
    {
        Some(r) => r,
        None => return (Vec::new(), Vec::new()),
    };

    let tracks = renderer
        .get("captionTracks")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|t| {
                    let base_url = t.get("baseUrl").and_then(Value::as_str)?.trim().to_string();
                    if base_url.is_empty() {
                        return None;
                    }
                    let language_code = t
                        .get("languageCode")
                        .and_then(Value::as_str)
                        .unwrap_or("und")
                        .to_string();
                    let name = extract_text_runs(t.get("name"))
                        .unwrap_or_else(|| language_code.clone());
                    let is_auto = t.get("kind").and_then(Value::as_str) == Some("asr");
                    let is_translatable = t
                        .get("isTranslatable")
                        .and_then(Value::as_bool)
                        .unwrap_or(false);
                    Some(CaptionTrack {
                        base_url,
                        language_code,
                        name,
                        is_auto,
                        is_translatable,
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    let translation_languages = renderer
        .get("translationLanguages")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|l| {
                    let language_code = l
                        .get("languageCode")
                        .and_then(Value::as_str)?
                        .trim()
                        .to_string();
                    if language_code.is_empty() {
                        return None;
                    }
                    let name = extract_text_runs(l.get("languageName"))
                        .unwrap_or_else(|| language_code.clone());
                    Some(TranslationLanguage {
                        language_code,
                        name,
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    (tracks, translation_languages)
}

pub fn parse_storyboard_spec(spec: &str, duration_secs: Option<f64>) -> Option<StoryboardSpec> {
    let parts: Vec<&str> = spec.split('|').collect();
    if parts.len() < 2 {
        return None;
    }
    let base_template = parts[0].trim();
    if !base_template.starts_with("http") {
        return None;
    }

    let mut best: Option<(usize, StoryboardSpec)> = None;
    for (level_idx, level_raw) in parts.iter().skip(1).enumerate() {
        let fields: Vec<&str> = level_raw.split('#').collect();
        if fields.len() < 8 {
            continue;
        }
        let frame_width: u32 = fields[0].parse().ok()?;
        let frame_height: u32 = fields[1].parse().ok()?;
        let frame_count: u32 = fields[2].parse().ok()?;
        let cols: u32 = fields[3].parse().ok()?;
        let rows: u32 = fields[4].parse().ok()?;
        let mut interval_ms: u32 = fields[5].parse().unwrap_or(0);
        let name_tpl = fields[6];
        let sigh = fields[7];

        if frame_width == 0 || frame_height == 0 || cols == 0 || rows == 0 || frame_count == 0 {
            continue;
        }
        if interval_ms == 0 {
            if let Some(dur) = duration_secs {
                if dur > 0.0 {
                    interval_ms = ((dur * 1000.0) / frame_count as f64).round().max(1000.0) as u32;
                }
            }
        }
        if interval_ms == 0 {
            interval_ms = 2000;
        }

        let mut url = base_template
            .replace("$L", &level_idx.to_string())
            .replace("$N", name_tpl);
        if !sigh.is_empty() {
            if url.contains('?') {
                url.push_str(&format!("&sigh={sigh}"));
            } else {
                url.push_str(&format!("?sigh={sigh}"));
            }
        }

        let candidate = StoryboardSpec {
            template_url: url,
            frame_width,
            frame_height,
            frame_count,
            cols,
            rows,
            interval_ms,
        };

        // Prefer ~160px width (standard YouTube hover preview), otherwise highest <= 320px
        let replace = match &best {
            None => true,
            Some((_, prev)) => {
                let prev_ok = prev.frame_width <= 240;
                let cand_ok = candidate.frame_width <= 240;
                (cand_ok && (!prev_ok || candidate.frame_width >= prev.frame_width))
                    || (!prev_ok && candidate.frame_width < prev.frame_width)
            }
        };
        if replace {
            best = Some((level_idx, candidate));
        }
    }

    best.map(|(_, s)| s)
}

pub(super) fn extract_comments_entry(next_data: &Value) -> (Option<String>, Vec<CommentSortOption>) {
    let mut continuation = None;
    let mut sort_options = Vec::new();

    if let Some(contents) = next_data
        .pointer("/contents/twoColumnWatchNextResults/results/results/contents")
        .and_then(Value::as_array)
    {
        for item in contents {
            if let Some(sec) = item.get("itemSectionRenderer") {
                let sec_id = sec
                    .get("sectionIdentifier")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                if sec_id == "comment-item-section" {
                    if let Some(tok) = sec
                        .pointer("/contents/0/continuationItemRenderer/continuationEndpoint/continuationCommand/token")
                        .and_then(Value::as_str)
                    {
                        continuation = Some(tok.to_string());
                    }
                }
            }
        }
    }

    if let Some(panels) = next_data.get("engagementPanels").and_then(Value::as_array) {
        for panel in panels {
            let panel_id = panel
                .pointer("/engagementPanelSectionListRenderer/panelIdentifier")
                .and_then(Value::as_str)
                .unwrap_or("");
            if panel_id == "engagement-panel-comments-section" {
                if let Some(sub_items) = panel
                    .pointer("/engagementPanelSectionListRenderer/header/engagementPanelTitleHeaderRenderer/menu/sortFilterSubMenuRenderer/subMenuItems")
                    .and_then(Value::as_array)
                {
                    for opt in sub_items {
                        let label = opt
                            .get("title")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .trim()
                            .to_string();
                        let tok = opt
                            .pointer("/serviceEndpoint/continuationCommand/token")
                            .and_then(Value::as_str)
                            .map(str::to_string);
                        if !label.is_empty() {
                            if let Some(t) = tok {
                                sort_options.push(CommentSortOption {
                                    label,
                                    continuation: t,
                                });
                            }
                        }
                    }
                }
                if continuation.is_none() {
                    continuation = panel
                        .pointer("/engagementPanelSectionListRenderer/content/sectionListRenderer/contents/0/itemSectionRenderer/contents/0/continuationItemRenderer/continuationEndpoint/continuationCommand/token")
                        .and_then(Value::as_str)
                        .map(str::to_string);
                }
            }
        }
    }

    (continuation, sort_options)
}

pub fn parse_comments_response(data: &Value) -> CommentsPage {
    // Index modern commentEntityPayload mutations by entityKey
    let mut entity_map: HashMap<String, &Value> = HashMap::new();
    if let Some(mutations) = data
        .pointer("/frameworkUpdates/entityBatchUpdate/mutations")
        .and_then(Value::as_array)
    {
        for m in mutations {
            if let (Some(key), Some(payload)) = (
                m.get("entityKey").and_then(Value::as_str),
                m.pointer("/payload/commentEntityPayload"),
            ) {
                entity_map.insert(key.to_string(), payload);
            }
        }
    }

    let mut comments = Vec::new();
    let mut next_continuation = None;
    let mut total_count_text = None;

    let endpoints = data
        .get("onResponseReceivedEndpoints")
        .and_then(Value::as_array);
    if let Some(eps) = endpoints {
        for ep in eps {
            let items = ep
                .pointer("/reloadContinuationItemsCommand/continuationItems")
                .or_else(|| ep.pointer("/appendContinuationItemsAction/continuationItems"))
                .and_then(Value::as_array);

            if let Some(arr) = items {
                for entry in arr {
                    if let Some(hdr) = entry.get("commentsHeaderRenderer") {
                        if total_count_text.is_none() {
                            total_count_text = extract_text_runs(hdr.get("countText"))
                                .or_else(|| extract_text_runs(hdr.get("commentsCount")));
                        }
                        continue;
                    }
                    if let Some(tok) = entry
                        .pointer("/continuationItemRenderer/continuationEndpoint/continuationCommand/token")
                        .or_else(|| {
                            entry.pointer("/continuationItemRenderer/button/buttonRenderer/command/continuationCommand/token")
                        })
                        .and_then(Value::as_str)
                    {
                        next_continuation = Some(tok.to_string());
                        continue;
                    }
                    if let Some(thread) = entry.get("commentThreadRenderer") {
                        if let Some(c) = parse_comment_thread(thread, &entity_map) {
                            comments.push(c);
                        }
                        continue;
                    }
                    if let Some(vm) = entry.get("commentViewModel") {
                        if let Some(c) = parse_comment_view_model(vm, &entity_map, None) {
                            comments.push(c);
                        }
                        continue;
                    }
                    if let Some(cr) = entry.get("commentRenderer") {
                        if let Some(c) = parse_legacy_comment_renderer(cr, None) {
                            comments.push(c);
                        }
                    }
                }
            }
        }
    }

    CommentsPage {
        comments,
        next_continuation,
        total_count_text,
    }
}

pub(super) fn parse_comment_thread(
    thread: &Value,
    entity_map: &HashMap<String, &Value>,
) -> Option<VideoComment> {
    let replies_continuation = thread
        .pointer("/replies/commentRepliesRenderer/contents/0/continuationItemRenderer/continuationEndpoint/continuationCommand/token")
        .or_else(|| {
            thread.pointer("/replies/commentRepliesRenderer/contents/0/continuationItemRenderer/button/buttonRenderer/command/continuationCommand/token")
        })
        .and_then(Value::as_str)
        .map(str::to_string);

    if let Some(vm) = thread
        .pointer("/commentViewModel/commentViewModel")
        .or_else(|| thread.get("commentViewModel"))
    {
        return parse_comment_view_model(vm, entity_map, replies_continuation);
    }

    if let Some(cr) = thread.pointer("/comment/commentRenderer") {
        return parse_legacy_comment_renderer(cr, replies_continuation);
    }

    None
}

pub(super) fn parse_comment_view_model(
    vm: &Value,
    entity_map: &HashMap<String, &Value>,
    replies_continuation: Option<String>,
) -> Option<VideoComment> {
    let inner = vm.get("commentViewModel").unwrap_or(vm);
    let key = inner.get("commentKey").and_then(Value::as_str)?;
    let payload = entity_map.get(key)?;

    let props = payload.get("properties")?;
    let author_obj = payload.get("author");
    let toolbar = payload.get("toolbar");

    let id = props
        .get("commentId")
        .and_then(Value::as_str)
        .unwrap_or(key)
        .to_string();
    let text = props
        .pointer("/content/content")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if text.trim().is_empty() {
        return None;
    }
    let published_time_text = props
        .get("publishedTime")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let author = author_obj
        .and_then(|a| a.get("displayName"))
        .and_then(Value::as_str)
        .unwrap_or("Usuario")
        .to_string();
    let author_avatar = author_obj
        .and_then(|a| a.get("avatarThumbnailUrl"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let author_channel_url = author_obj
        .and_then(|a| a.get("channelUrl"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(|u| {
            if u.starts_with("http") {
                u.to_string()
            } else {
                format!("{DEFAULT_YT_BASE_URL}{u}")
            }
        });
    let is_channel_owner = author_obj
        .and_then(|a| a.get("isCreator"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let is_pinned = inner.get("pinnedText").is_some();
    let is_hearted = toolbar
        .and_then(|t| t.get("heartActiveTooltip"))
        .and_then(Value::as_str)
        .map(|s| !s.is_empty())
        .unwrap_or(false);
    let like_count_text = toolbar
        .and_then(|t| t.get("likeCountNotliked").or_else(|| t.get("likeCountLiked")))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let reply_count = toolbar
        .and_then(|t| t.get("replyCount"))
        .and_then(|v| {
            v.as_u64()
                .or_else(|| v.as_str().and_then(|s| s.trim().parse::<u64>().ok()))
        })
        .unwrap_or(0);

    Some(VideoComment {
        id,
        author,
        author_avatar,
        author_channel_url,
        is_channel_owner,
        is_pinned,
        is_hearted,
        published_time_text,
        text,
        like_count_text,
        reply_count,
        replies_continuation,
    })
}

pub(super) fn parse_legacy_comment_renderer(
    cr: &Value,
    replies_continuation: Option<String>,
) -> Option<VideoComment> {
    let id = cr
        .get("commentId")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    let text = extract_text_runs(cr.get("contentText"))?;
    let author = extract_text_runs(cr.get("authorText")).unwrap_or_else(|| "Usuario".into());
    let author_avatar = last_thumbnail_url(cr.get("authorThumbnail"));
    let author_channel_url = cr
        .pointer("/authorEndpoint/browseEndpoint/canonicalBaseUrl")
        .and_then(Value::as_str)
        .map(|u| format!("{DEFAULT_YT_BASE_URL}{u}"));
    let is_channel_owner = cr
        .get("authorIsChannelOwner")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let is_pinned = cr.get("pinnedCommentBadge").is_some();
    let is_hearted = cr
        .pointer("/actionButtons/commentActionButtonsRenderer/creatorHeart/creatorHeartRenderer/isHearted")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let published_time_text = extract_text_runs(cr.get("publishedTimeText")).unwrap_or_default();
    let like_count_text = extract_text_runs(cr.get("voteCount")).unwrap_or_default();
    let reply_count = cr.get("replyCount").and_then(Value::as_u64).unwrap_or(0);

    Some(VideoComment {
        id,
        author,
        author_avatar,
        author_channel_url,
        is_channel_owner,
        is_pinned,
        is_hearted,
        published_time_text,
        text,
        like_count_text,
        reply_count,
        replies_continuation,
    })
}

pub fn build_timedtext_vtt_url(base_url: &str, tlang: Option<&str>) -> Result<String> {
    let mut parsed = reqwest::Url::parse(base_url.trim())
        .map_err(|_| CoreError::Validation("Invalid subtitle URL".into()))?;
    let host = parsed.host_str().unwrap_or("").to_ascii_lowercase();
    let allowed_host = host == "www.youtube.com" || host == "youtube.com";
    if !allowed_host || !parsed.path().starts_with("/api/timedtext") {
        return Err(CoreError::Validation(
            "Subtitle URL must point to youtube.com/api/timedtext".into(),
        ));
    }

    let existing: Vec<(String, String)> = parsed
        .query_pairs()
        .filter(|(k, _)| k != "fmt" && k != "tlang")
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect();

    {
        let mut qp = parsed.query_pairs_mut();
        qp.clear();
        for (k, v) in existing {
            qp.append_pair(&k, &v);
        }
        qp.append_pair("fmt", "vtt");
        if let Some(lang) = tlang.map(str::trim).filter(|s| !s.is_empty()) {
            qp.append_pair("tlang", lang);
        }
    }

    Ok(parsed.to_string())
}

pub(super) fn convert_xml_subtitles_to_vtt(xml: &str) -> Option<String> {
    static TEXT_RE: OnceLock<Regex> = OnceLock::new();
    static SRV3_P_RE: OnceLock<Regex> = OnceLock::new();
    static SRV3_D_RE: OnceLock<Regex> = OnceLock::new();
    static TAG_RE: OnceLock<Regex> = OnceLock::new();

    let re = TEXT_RE.get_or_init(|| {
        Regex::new(r#"(?s)<text\s+start="([0-9.]+)"(?:\s+dur="([0-9.]+)")?[^>]*>(.*?)</text>"#)
            .unwrap()
    });
    let mut out = String::from("WEBVTT\n\n");
    let mut count = 0usize;
    for cap in re.captures_iter(xml) {
        let start: f64 = cap.get(1)?.as_str().parse().ok()?;
        let dur: f64 = cap
            .get(2)
            .and_then(|m| m.as_str().parse().ok())
            .unwrap_or(2.5);
        let raw_text = cap.get(3)?.as_str();
        let clean = decode_xml_entities(raw_text);
        if clean.trim().is_empty() {
            continue;
        }
        out.push_str(&format!(
            "{} --> {}\n{}\n\n",
            format_vtt_ts(start),
            format_vtt_ts(start + dur.max(0.2)),
            clean.trim()
        ));
        count += 1;
    }
    if count > 0 {
        return Some(out);
    }

    // Fallback for YouTube timedtext format="3" (srv3): <p t="ms" d="ms">...</p>
    let p_re = SRV3_P_RE.get_or_init(|| {
        Regex::new(r#"(?s)<p\s+[^>]*t="([0-9]+)"[^>]*>(.*?)</p>"#).unwrap()
    });
    let d_re = SRV3_D_RE.get_or_init(|| Regex::new(r#"\bd="([0-9]+)""#).unwrap());
    let tag_re = TAG_RE.get_or_init(|| Regex::new(r"<[^>]+>").unwrap());
    for cap in p_re.captures_iter(xml) {
        let full_match = cap.get(0)?.as_str();
        let start_ms: f64 = cap.get(1)?.as_str().parse().ok()?;
        let dur_ms: f64 = d_re
            .captures(full_match)
            .and_then(|c| c.get(1))
            .and_then(|m| m.as_str().parse().ok())
            .unwrap_or(2500.0);
        let inner = tag_re.replace_all(cap.get(2)?.as_str(), "");
        let clean = decode_xml_entities(&inner);
        if clean.trim().is_empty() {
            continue;
        }
        let start = start_ms / 1000.0;
        let dur = (dur_ms / 1000.0).max(0.2);
        out.push_str(&format!(
            "{} --> {}\n{}\n\n",
            format_vtt_ts(start),
            format_vtt_ts(start + dur),
            clean.trim()
        ));
        count += 1;
    }
    (count > 0).then_some(out)
}

pub(super) fn format_vtt_ts(secs: f64) -> String {
    let total_ms = (secs.max(0.0) * 1000.0).round() as u64;
    let h = total_ms / 3_600_000;
    let m = (total_ms % 3_600_000) / 60_000;
    let s = (total_ms % 60_000) / 1000;
    let ms = total_ms % 1000;
    format!("{h:02}:{m:02}:{s:02}.{ms:03}")
}

pub(super) fn decode_xml_entities(input: &str) -> String {
    input
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
}

#[derive(Debug, Clone, PartialEq)]
pub struct CaptionCue {
    pub start_secs: f64,
    pub end_secs: f64,
    pub text: String,
}

fn parse_vtt_timestamp(raw: &str) -> Option<f64> {
    let trimmed = raw.trim().split_whitespace().next()?;
    let parts: Vec<&str> = trimmed.split(':').collect();
    let (h, m, s) = match parts.as_slice() {
        [mm, ss] => (0.0, mm.parse::<f64>().ok()?, ss.replace(',', ".").parse::<f64>().ok()?),
        [hh, mm, ss] => (
            hh.parse::<f64>().ok()?,
            mm.parse::<f64>().ok()?,
            ss.replace(',', ".").parse::<f64>().ok()?,
        ),
        _ => return None,
    };
    if !h.is_finite() || !m.is_finite() || !s.is_finite() {
        return None;
    }
    Some(h * 3600.0 + m * 60.0 + s)
}

pub fn parse_vtt_cues(vtt: &str) -> Vec<CaptionCue> {
    static TAG_RE: OnceLock<Regex> = OnceLock::new();
    let tag_re = TAG_RE.get_or_init(|| Regex::new(r"<[^>]+>").unwrap());
    let mut cues: Vec<CaptionCue> = Vec::new();
    let normalized = vtt.replace("\r\n", "\n").replace('\r', "\n");

    for block in normalized.split("\n\n") {
        let mut lines = block.lines().map(str::trim).filter(|l| !l.is_empty());
        let mut timing_line = None;
        for line in lines.by_ref() {
            if line.contains("-->") {
                timing_line = Some(line);
                break;
            }
        }
        let Some(timing) = timing_line else {
            continue;
        };
        let Some((start_raw, end_raw)) = timing.split_once("-->") else {
            continue;
        };
        let (Some(start_secs), Some(end_secs)) =
            (parse_vtt_timestamp(start_raw), parse_vtt_timestamp(end_raw))
        else {
            continue;
        };
        let joined = lines.collect::<Vec<_>>().join(" ");
        let stripped = tag_re.replace_all(&joined, "");
        let decoded = decode_xml_entities(&stripped);
        let clean = decoded.split_whitespace().collect::<Vec<_>>().join(" ");
        if clean.is_empty() {
            continue;
        }
        if let Some(prev) = cues.last() {
            if prev.text.eq_ignore_ascii_case(&clean) {
                continue;
            }
        }
        cues.push(CaptionCue {
            start_secs,
            end_secs: end_secs.max(start_secs),
            text: clean,
        });
    }
    cues
}

fn lang_matches(track_lang: &str, target: &str) -> bool {
    let tl = track_lang.trim().to_ascii_lowercase();
    let tg = target.trim().to_ascii_lowercase();
    if tg.is_empty() {
        return false;
    }
    let tl_base = tl.split('-').next().unwrap_or(&tl);
    let tg_base = tg.split('-').next().unwrap_or(&tg);
    tl == tg || tl_base == tg_base
}

pub fn select_best_caption_track<'a>(
    tracks: &'a [CaptionTrack],
    preferred_lang: Option<&str>,
) -> Option<&'a CaptionTrack> {
    if tracks.is_empty() {
        return None;
    }
    let pref = preferred_lang
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let rank = |t: &CaptionTrack| -> (u8, u8) {
        let lang_rank = if pref.is_some_and(|p| lang_matches(&t.language_code, p)) {
            0
        } else if lang_matches(&t.language_code, "es") {
            1
        } else if lang_matches(&t.language_code, "en") {
            2
        } else {
            3
        };
        let auto_rank = if t.is_auto { 1 } else { 0 };
        (lang_rank, auto_rank)
    };

    tracks.iter().min_by_key(|t| rank(t))
}

pub fn recent_caption_window(cues: &[CaptionCue], at: f64, seconds: f64, limit: usize) -> String {
    if cues.is_empty() || limit == 0 || !at.is_finite() || !seconds.is_finite() || seconds < 0.0 {
        return String::new();
    }
    let min_end = at - seconds;
    let mut deduped: Vec<(&str, String)> = Vec::new();
    for cue in cues {
        if !(cue.end_secs <= at && cue.end_secs >= min_end) {
            continue;
        }
        let text = cue.text.trim();
        if text.is_empty() {
            continue;
        }
        let norm = text.to_lowercase();
        if let Some((_, prev_norm)) = deduped.last_mut() {
            if *prev_norm == norm || prev_norm.ends_with(&norm) {
                continue;
            }
            if norm.starts_with(prev_norm.as_str()) {
                deduped.pop();
            }
        }
        deduped.push((text, norm));
    }
    let mut lines = Vec::new();
    let mut remaining = limit;
    for (text, _) in deduped.into_iter().rev() {
        let len = text.chars().count();
        if len > remaining {
            if lines.is_empty() {
                return text.chars().skip(len - remaining).collect();
            }
            break;
        }
        lines.push(text);
        remaining = remaining.saturating_sub(len + 1);
        if remaining == 0 {
            break;
        }
    }
    lines.reverse();
    lines.join(" ")
}

pub fn slice_caption_window(
    cues: &[CaptionCue],
    at_secs: f64,
    half_window_secs: f64,
    max_chars: usize,
) -> String {
    if cues.is_empty() || max_chars == 0 {
        return String::new();
    }
    let center = if at_secs.is_finite() { at_secs.max(0.0) } else { 0.0 };
    let half = if half_window_secs.is_finite() {
        half_window_secs.max(0.0)
    } else {
        45.0
    };
    let win_start = (center - half).max(0.0);
    let win_end = center + half;

    let mut out = String::new();
    let mut prev_norm = String::new();
    for cue in cues {
        if cue.end_secs < win_start || cue.start_secs > win_end {
            continue;
        }
        let text = cue.text.trim();
        if text.is_empty() {
            continue;
        }
        let norm = text.to_ascii_lowercase();
        if !prev_norm.is_empty() && (norm == prev_norm || prev_norm.ends_with(&norm)) {
            continue;
        }
        let sep = if out.is_empty() { "" } else { " " };
        let needed = sep.chars().count() + text.chars().count();
        let cur_len = out.chars().count();
        if cur_len + needed > max_chars {
            let remaining = max_chars.saturating_sub(cur_len + sep.chars().count());
            if remaining > 12 {
                out.push_str(sep);
                out.extend(text.chars().take(remaining));
            }
            break;
        }
        out.push_str(sep);
        out.push_str(text);
        prev_norm = norm;
    }
    out
}
