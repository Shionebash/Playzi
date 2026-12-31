//! Local SQLite-backed habit aggregation, communication style EMA, and
//! personalized greeting generation for the Playzi Companion. Zero network calls.

use std::collections::{HashMap, HashSet};

use chrono::{Duration, Local, NaiveDateTime};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::db::{
    CompanionHabitSettingsRow, CompanionInteractionStyleRow, PlayziDb, parse_timestamp,
};
use crate::error::Result;
use crate::recommendations::TimeSlot;

const HABIT_LOOKBACK_DAYS: i64 = 30;
const UNFINISHED_LOOKBACK_DAYS: i64 = 14;
const STYLE_EMA_ALPHA: f64 = 0.14;
const MIN_MESSAGES_FOR_STYLE_DIRECTIVE: u64 = 3;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct UnfinishedVideo {
    pub video_id: String,
    pub title: String,
    pub channel: String,
    pub url: String,
    pub thumb_url: String,
    pub position_secs: u64,
    pub duration_secs: u64,
    pub progress_pct: u8,
    pub played_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TimeSlotHabit {
    pub slot: String,
    pub slot_label: String,
    pub dominant_mode: String,
    pub top_playlist: Option<String>,
    pub top_channel: Option<String>,
    pub sample_count: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TopicAffinity {
    pub topic: String,
    pub label: String,
    pub score: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StyleSummary {
    pub messages_analyzed: u64,
    pub label: String,
    pub warmth: f64,
    pub casualness: f64,
    pub playfulness: f64,
    pub conciseness: f64,
    pub emoji_affinity: f64,
    pub prompt_directive: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GreetingChip {
    pub label: String,
    pub action: String,
    pub args: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PersonalizedGreeting {
    pub text: String,
    pub subtext: Option<String>,
    pub mood: String,
    pub emoji: String,
    pub chips: Vec<GreetingChip>,
    pub source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FrequentPlaylist {
    pub name: String,
    pub kind: String,
    pub play_count: u64,
    pub score: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct UserHabitProfile {
    pub unfinished_videos: Vec<UnfinishedVideo>,
    pub current_slot_habit: Option<TimeSlotHabit>,
    #[serde(default)]
    pub top_playlists: Vec<FrequentPlaylist>,
    pub top_topics: Vec<TopicAffinity>,
    pub top_channels: Vec<String>,
    pub total_recent_events: u64,
    pub style: StyleSummary,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AssistantHabitBrief {
    pub slot_summary: Option<String>,
    pub unfinished_summary: Option<String>,
    #[serde(default)]
    pub top_playlists: Vec<String>,
    #[serde(default)]
    pub top_topics: Vec<String>,
    #[serde(default)]
    pub top_channels: Vec<String>,
    pub style_directive: Option<String>,
}

impl AssistantHabitBrief {
    pub fn is_empty(&self) -> bool {
        self.slot_summary.is_none()
            && self.unfinished_summary.is_none()
            && self.top_playlists.is_empty()
            && self.top_topics.is_empty()
            && self.top_channels.is_empty()
            && self.style_directive.is_none()
    }
}

fn format_mm_ss(secs: u64) -> String {
    let mins = secs / 60;
    let rem = secs % 60;
    if mins >= 60 {
        format!("{}:{:02}:{:02}", mins / 60, mins % 60, rem)
    } else {
        format!("{mins}:{rem:02}")
    }
}

fn slot_spanish_label(slot: TimeSlot) -> &'static str {
    match slot {
        TimeSlot::Morning => "la mañana",
        TimeSlot::Afternoon => "la tarde",
        TimeSlot::Evening => "el atardecer",
        TimeSlot::Night => "la noche",
    }
}

fn classify_topic(title: &str, channel: &str, source_context: &str) -> Option<(&'static str, &'static str)> {
    let text = format!("{title} {channel} {source_context}").to_ascii_lowercase();
    let has = |words: &[&str]| words.iter().any(|w| text.contains(w));
    if has(&["reaccion", "reacción", "react", "reaction"]) {
        Some(("reactions", "reacciones"))
    } else if has(&["humor", "comedia", "comedy", "meme", "risa", "broma", "funny", "parodia", "chiste"]) {
        Some(("humor", "humor"))
    } else if has(&["podcast", "entrevista", "charla", "talk", "debate"]) {
        Some(("podcasts", "podcasts y charlas"))
    } else if has(&["lo-fi", "lofi", "chillhop", "study beats", "relaxing music"]) {
        Some(("music_lofi", "música lo-fi"))
    } else if has(&["opening", "ending", "ost", "anime", "vocaloid", "miku", "j-pop", "jpop"]) {
        Some(("music_anime", "anime y música japonesa"))
    } else if has(&["gaming", "gameplay", "directo", "stream", "minecraft", "valorant", "fortnite", "league", "let's play"]) {
        Some(("gaming", "gaming y directos"))
    } else if has(&["tutorial", "programacion", "programación", "rust", "tech", "tecnologia", "tecnología", "review", "analisis", "análisis", "documental", "explicado", "coding"]) {
        Some(("tech_analysis", "tecnología y análisis"))
    } else if has(&["rock", "pop", "rap", "hip hop", "metal", "jazz", "indie", "music", "musica", "música", "official video", "lyric", "playlist"]) {
        Some(("music_rock_pop", "música variada"))
    } else {
        None
    }
}

fn is_excluded_utility_playlist(name: &str) -> bool {
    let lower = name.trim().to_ascii_lowercase();
    lower == "ver más tarde" || lower == "ver mas tarde" || lower == "watch later"
}

fn resolve_playlist_or_mix_from_context(
    source_context: &str,
    playlists_by_id: &HashMap<String, String>,
) -> Option<(String, &'static str)> {
    let ctx = source_context.trim();
    if ctx.is_empty() {
        return None;
    }
    if let Some(rest) = ctx.strip_prefix("playlist:") {
        let id = rest.trim();
        if let Some(name) = playlists_by_id.get(id) {
            return Some((name.clone(), "playlist"));
        }
        if !id.is_empty() {
            return Some((id.to_string(), "playlist"));
        }
        return None;
    }
    if let Some(rest) = ctx.strip_prefix("mix:") {
        let name = rest.trim();
        if !name.is_empty() {
            return Some((name.to_string(), "mix"));
        }
        return None;
    }
    let ctx_lower = ctx.to_ascii_lowercase();
    for name in playlists_by_id.values() {
        if name.to_ascii_lowercase() == ctx_lower {
            return Some((name.clone(), "playlist"));
        }
    }
    None
}

fn resolve_playlist_from_context(
    source_context: &str,
    playlists_by_id: &HashMap<String, String>,
) -> Option<String> {
    resolve_playlist_or_mix_from_context(source_context, playlists_by_id).map(|(name, _)| name)
}

pub fn summarize_style(row: &CompanionInteractionStyleRow) -> StyleSummary {
    let w = row.warmth_score.clamp(0.0, 1.0);
    let c = row.casualness_score.clamp(0.0, 1.0);
    let p = row.playfulness_score.clamp(0.0, 1.0);
    let s = row.conciseness_score.clamp(0.0, 1.0);
    let e = row.emoji_affinity.clamp(0.0, 1.0);

    let label = if row.messages_analyzed < MIN_MESSAGES_FOR_STYLE_DIRECTIVE {
        "Aprendiendo tu estilo".to_string()
    } else if w >= 0.65 && p >= 0.58 {
        "Cercano y juguetón".to_string()
    } else if w >= 0.62 && c >= 0.58 {
        "Cercano y amigable".to_string()
    } else if s >= 0.72 && w < 0.55 {
        "Directo y conciso".to_string()
    } else if c < 0.35 {
        "Formal y tranquilo".to_string()
    } else {
        "Equilibrado".to_string()
    };

    let prompt_directive = if row.messages_analyzed >= MIN_MESSAGES_FOR_STYLE_DIRECTIVE {
        let mut hints = Vec::new();
        if w >= 0.62 || c >= 0.6 {
            hints.push("usa un tono cercano, cálido y amigable");
        } else if c < 0.35 {
            hints.push("mantén un tono respetuoso y sobrio");
        }
        if p >= 0.6 {
            hints.push("admite un toque ligero de humor");
        }
        if s >= 0.72 {
            hints.push("sé breve y ve directo al grano");
        } else if s <= 0.35 {
            hints.push("puedes explayarte una frase más si aporta contexto");
        }
        if e < 0.15 {
            hints.push("usa muy pocos emojis");
        }
        if hints.is_empty() {
            None
        } else {
            Some(format!("Estilo conversacional del usuario ({label}): {}.", hints.join(", ")))
        }
    } else {
        None
    };

    StyleSummary {
        messages_analyzed: row.messages_analyzed,
        label,
        warmth: w,
        casualness: c,
        playfulness: p,
        conciseness: s,
        emoji_affinity: e,
        prompt_directive,
    }
}

pub fn build_user_habit_profile(
    db: &PlayziDb,
    profile_id: &str,
    now: NaiveDateTime,
) -> Result<UserHabitProfile> {
    let settings = db.load_companion_habit_settings(profile_id)?;
    let style_row = db.load_interaction_style(profile_id)?;
    let style = if settings.style_adaptation_enabled {
        summarize_style(&style_row)
    } else {
        StyleSummary {
            messages_analyzed: style_row.messages_analyzed,
            label: "Adaptación pausada".to_string(),
            warmth: 0.5,
            casualness: 0.5,
            playfulness: 0.4,
            conciseness: 0.5,
            emoji_affinity: 0.3,
            prompt_directive: None,
        }
    };

    if !settings.learning_enabled {
        return Ok(UserHabitProfile {
            unfinished_videos: Vec::new(),
            current_slot_habit: None,
            top_playlists: Vec::new(),
            top_topics: Vec::new(),
            top_channels: Vec::new(),
            total_recent_events: 0,
            style,
        });
    }

    let lookback_cutoff = now - Duration::days(HABIT_LOOKBACK_DAYS);
    let reset_cutoff = settings
        .reset_at
        .as_deref()
        .and_then(parse_timestamp);
    let unfinished_cutoff = now - Duration::days(UNFINISHED_LOOKBACK_DAYS);
    let recent_boost_cutoff = now - Duration::days(7);

    let playlists_by_id = db.load_playlist_names_map().unwrap_or_default();
    let raw_events = db.load_play_events_for_profile(profile_id)?;
    let mut events: Vec<(NaiveDateTime, _)> = raw_events
        .into_iter()
        .filter_map(|ev| parse_timestamp(&ev.played_at).map(|dt| (dt, ev)))
        .collect();
    events.sort_by(|(a_dt, _), (b_dt, _)| b_dt.cmp(a_dt));

    let current_slot = TimeSlot::from_naive(now);
    let mut total_recent_events = 0u64;
    let mut completed_ids: HashSet<String> = HashSet::new();
    let mut seen_unfinished: HashSet<String> = HashSet::new();
    let mut unfinished_videos = Vec::new();

    let mut slot_playlist_counts: HashMap<String, u64> = HashMap::new();
    let mut slot_channel_counts: HashMap<String, u64> = HashMap::new();
    let mut slot_audio_hits = 0u64;
    let mut slot_video_hits = 0u64;
    let mut slot_total = 0u64;

    let mut topic_scores: HashMap<&'static str, (&'static str, f64)> = HashMap::new();
    let mut channel_scores: HashMap<String, f64> = HashMap::new();
    let mut overall_playlist_scores: HashMap<(String, &'static str), (String, u64, f64)> = HashMap::new();
    let mut track_scores: HashMap<String, (u64, f64)> = HashMap::new();

    for (dt, ev) in &events {
        let dt = *dt;
        if dt < lookback_cutoff {
            continue;
        }
        if let Some(r) = reset_cutoff {
            if dt <= r {
                continue;
            }
        }
        total_recent_events += 1;
        let recency_weight = if dt >= recent_boost_cutoff { 2.0 } else { 1.0 };

        let vid_key = if !ev.video_id.trim().is_empty() {
            ev.video_id.trim().to_string()
        } else {
            ev.track_id.trim().to_string()
        };

        let ratio = if ev.duration_secs > 0.0 {
            ev.listened_secs / ev.duration_secs
        } else {
            0.0
        };
        if !vid_key.is_empty() && (ev.completed || ratio >= 0.90) {
            completed_ids.insert(vid_key.clone());
        } else if dt >= unfinished_cutoff
            && unfinished_videos.len() < 3
            && !vid_key.is_empty()
            && !completed_ids.contains(&vid_key)
            && !seen_unfinished.contains(&vid_key)
            && !ev.completed
            && ev.duration_secs >= 120.0
            && ev.listened_secs >= 45.0
            && (0.08..=0.88).contains(&ratio)
        {
            seen_unfinished.insert(vid_key.clone());
            unfinished_videos.push(UnfinishedVideo {
                video_id: vid_key.clone(),
                title: ev.title.clone(),
                channel: ev.channel.clone(),
                url: ev.url.clone(),
                thumb_url: ev.thumb_url.clone(),
                position_secs: ev.listened_secs.round() as u64,
                duration_secs: ev.duration_secs.round() as u64,
                progress_pct: (ratio * 100.0).round().clamp(1.0, 99.0) as u8,
                played_at: ev.played_at.clone(),
            });
        }

        if let Some((topic, label)) = classify_topic(&ev.title, &ev.channel, &ev.source_context) {
            let entry = topic_scores.entry(topic).or_insert((label, 0.0));
            entry.1 += recency_weight;
        }
        let ch = ev.channel.trim();
        if !ch.is_empty() {
            *channel_scores.entry(ch.to_string()).or_insert(0.0) += recency_weight;
        }

        if let Some((pl_name, pl_kind)) = resolve_playlist_or_mix_from_context(&ev.source_context, &playlists_by_id) {
            if !is_excluded_utility_playlist(&pl_name) {
                let norm_key = (pl_name.trim().to_ascii_lowercase(), pl_kind);
                let entry = overall_playlist_scores
                    .entry(norm_key)
                    .or_insert_with(|| (pl_name.clone(), 0, 0.0));
                entry.1 += 1;
                entry.2 += recency_weight;
            }
        }
        if !vid_key.is_empty() {
            let entry = track_scores.entry(vid_key.clone()).or_insert((0, 0.0));
            entry.0 += 1;
            entry.1 += recency_weight;
        }
        let ev_url = ev.url.trim();
        if !ev_url.is_empty() && ev_url != vid_key {
            let entry = track_scores.entry(ev_url.to_string()).or_insert((0, 0.0));
            entry.0 += 1;
            entry.1 += recency_weight;
        }

        if TimeSlot::from_naive(dt) == current_slot {
            slot_total += 1;
            let ctx_lower = ev.source_context.to_ascii_lowercase();
            if let Some(pl_name) = resolve_playlist_from_context(&ev.source_context, &playlists_by_id) {
                *slot_playlist_counts.entry(pl_name).or_insert(0) += 1;
                slot_audio_hits += 1;
            } else if ctx_lower.contains("music") || ctx_lower.contains("radio") || ctx_lower.contains("audio") {
                slot_audio_hits += 1;
            } else {
                slot_video_hits += 1;
            }
            if !ch.is_empty() {
                *slot_channel_counts.entry(ch.to_string()).or_insert(0) += 1;
            }
        }
    }

    let current_slot_habit = if slot_total >= 1 {
        let top_playlist = slot_playlist_counts
            .into_iter()
            .max_by_key(|(_, c)| *c)
            .map(|(n, _)| n);
        let top_channel = slot_channel_counts
            .into_iter()
            .max_by_key(|(_, c)| *c)
            .map(|(n, _)| n);
        let dominant_mode = if top_playlist.is_some() && slot_audio_hits >= slot_video_hits {
            "music_playlist"
        } else if slot_audio_hits > slot_video_hits {
            "music"
        } else if slot_video_hits > slot_audio_hits {
            "video"
        } else {
            "mixed"
        }
        .to_string();
        Some(TimeSlotHabit {
            slot: current_slot.as_str().to_string(),
            slot_label: slot_spanish_label(current_slot).to_string(),
            dominant_mode,
            top_playlist,
            top_channel,
            sample_count: slot_total,
        })
    } else {
        None
    };

    let mut top_topics: Vec<TopicAffinity> = topic_scores
        .into_iter()
        .map(|(topic, (label, score))| TopicAffinity {
            topic: topic.to_string(),
            label: label.to_string(),
            score,
        })
        .collect();
    top_topics.sort_by(|a, b| b.score.total_cmp(&a.score));
    top_topics.truncate(3);

    let mut channels_vec: Vec<(String, f64)> = channel_scores.into_iter().collect();
    channels_vec.sort_by(|a, b| b.1.total_cmp(&a.1));
    let top_channels: Vec<String> = channels_vec.into_iter().take(4).map(|(c, _)| c).collect();

    if let Ok(memberships) = db.load_playlist_track_membership() {
        for (_id, name, keys) in memberships {
            if is_excluded_utility_playlist(&name) {
                continue;
            }
            let norm_key = (name.trim().to_ascii_lowercase(), "playlist");
            if overall_playlist_scores.contains_key(&norm_key) {
                continue;
            }
            let mut count = 0u64;
            let mut raw_score = 0.0f64;
            for k in &keys {
                if let Some((c, s)) = track_scores.get(k) {
                    count += *c;
                    raw_score += *s;
                }
            }
            if count >= 2 || raw_score >= 1.5 {
                overall_playlist_scores.insert(norm_key, (name, count, raw_score * 0.45));
            }
        }
    }
    let mut top_playlists: Vec<FrequentPlaylist> = overall_playlist_scores
        .into_iter()
        .map(|((_, kind), (name, play_count, score))| FrequentPlaylist {
            name,
            kind: kind.to_string(),
            play_count,
            score,
        })
        .collect();
    top_playlists.sort_by(|a, b| {
        b.score
            .total_cmp(&a.score)
            .then_with(|| b.play_count.cmp(&a.play_count))
            .then_with(|| a.name.cmp(&b.name))
    });
    top_playlists.truncate(6);

    Ok(UserHabitProfile {
        unfinished_videos,
        current_slot_habit,
        top_playlists,
        top_topics,
        top_channels,
        total_recent_events,
        style,
    })
}

fn contains_any(text: &str, words: &[&str]) -> bool {
    words.iter().any(|&word| {
        text.match_indices(word).any(|(start, _)| {
            let mut tail = &text[start + word.len()..];
            if matches!(word, "jaja" | "jeje" | "haha") {
                tail = tail.trim_start_matches(&word[..2]);
            }
            !text[..start].chars().next_back().is_some_and(char::is_alphanumeric)
                && !tail.chars().next().is_some_and(char::is_alphanumeric)
        })
    })
}

fn has_emoji_or_kaomoji(text: &str) -> bool {
    if text.contains(":)") || text.contains(":D") || text.contains("XD") || text.contains("><") || text.contains("uwu") || text.contains("UwU") {
        return true;
    }
    text.chars().any(|c| {
        let cp = c as u32;
        (0x1F300..=0x1FAFF).contains(&cp) || (0x2600..=0x27BF).contains(&cp)
    })
}

pub fn observe_user_message_style(
    db: &PlayziDb,
    profile_id: &str,
    user_text: &str,
) -> Result<Option<StyleSummary>> {
    let settings = db.load_companion_habit_settings(profile_id)?;
    if !settings.learning_enabled || !settings.style_adaptation_enabled {
        return Ok(None);
    }
    let clean = user_text.trim();
    if clean.is_empty() {
        return Ok(None);
    }
    let lower = clean.to_lowercase();

    let warm_hit = contains_any(
        &lower,
        &[
            "hola", "buenas", "gracias", "porfa", "por favor", "genial", "bro", "crack",
            "amigo", "amiga", "qué tal", "que tal", "cómo estás", "como estas", "me encanta",
            "hey", "buen día", "buenos días", "buenas noches", "te quiero",
        ],
    );
    let warmth_obs = if warm_hit { 0.9 } else if clean.contains('!') { 0.72 } else { 0.45 };

    let formal_hit = contains_any(&lower, &["usted", "podría", "podria", "solicito", "estimado", "por favor realice"]);
    let casual_hit = contains_any(
        &lower,
        &["jaja", "jeje", "xd", "lol", "wey", "tío", "tio", "pana", "che", "oye", "ponme", "dame", "dale", "epa", "bro"],
    );
    let casualness_obs = if formal_hit {
        0.15
    } else if casual_hit {
        0.92
    } else {
        0.52
    };

    let play_hit = contains_any(
        &lower,
        &["jaja", "jeje", "haha", "xd", "lmao", "guiño", "guino", "baila", "pose", "chiste", "broma"],
    );
    let playfulness_obs = if play_hit { 0.88 } else { 0.36 };

    let len = clean.chars().count() as f64;
    let conciseness_obs = (1.0 - ((len - 28.0) / 112.0)).clamp(0.15, 1.0);
    let emoji_obs = if has_emoji_or_kaomoji(clean) { 0.92 } else { 0.1 };

    let mut row = db.load_interaction_style(profile_id)?;
    let ema = |cur: f64, obs: f64| cur + STYLE_EMA_ALPHA * (obs - cur);
    row.warmth_score = ema(row.warmth_score, warmth_obs);
    row.casualness_score = ema(row.casualness_score, casualness_obs);
    row.playfulness_score = ema(row.playfulness_score, playfulness_obs);
    row.conciseness_score = ema(row.conciseness_score, conciseness_obs);
    row.emoji_affinity = ema(row.emoji_affinity, emoji_obs);
    row.messages_analyzed = row.messages_analyzed.saturating_add(1);
    db.save_interaction_style(&row)?;

    Ok(Some(summarize_style(&row)))
}

pub fn build_habit_brief(profile: &UserHabitProfile) -> AssistantHabitBrief {
    let slot_summary = profile.current_slot_habit.as_ref().map(|h| {
        let mut parts = vec![format!("En {} sueles usar modo {}", h.slot_label, h.dominant_mode)];
        if let Some(ref pl) = h.top_playlist {
            parts.push(format!("playlist habitual \"{pl}\""));
        }
        if let Some(ref ch) = h.top_channel {
            parts.push(format!("canal frecuente \"{ch}\""));
        }
        format!("{}.", parts.join(", "))
    });
    let unfinished_summary = profile.unfinished_videos.first().map(|v| {
        format!(
            "Dejaste a medias \"{}\" ({}) en {} ({}%).",
            v.title,
            v.channel,
            format_mm_ss(v.position_secs),
            v.progress_pct
        )
    });
    let top_playlists = profile.top_playlists.iter().take(5).map(|p| p.name.clone()).collect();
    let top_topics = profile.top_topics.iter().map(|t| t.label.clone()).collect();
    AssistantHabitBrief {
        slot_summary,
        unfinished_summary,
        top_playlists,
        top_topics,
        top_channels: profile.top_channels.iter().take(3).cloned().collect(),
        style_directive: profile.style.prompt_directive.clone(),
    }
}

pub fn build_habit_brief_for_prompt(
    db: &PlayziDb,
    profile_id: &str,
    now: NaiveDateTime,
) -> Option<AssistantHabitBrief> {
    let profile = build_user_habit_profile(db, profile_id, now).ok()?;
    let brief = build_habit_brief(&profile);
    if brief.is_empty() { None } else { Some(brief) }
}

pub fn build_personalized_greeting(
    profile: &UserHabitProfile,
    settings: &CompanionHabitSettingsRow,
    now: NaiveDateTime,
) -> PersonalizedGreeting {
    if !settings.personalized_greeting_enabled || !settings.learning_enabled {
        return PersonalizedGreeting {
            text: "¿Qué escuchamos ahora?".to_string(),
            subtext: None,
            mood: "idle".to_string(),
            emoji: "🎧".to_string(),
            chips: Vec::new(),
            source: "default".to_string(),
        };
    }

    let friendly = profile.style.warmth >= 0.62 || profile.style.casualness >= 0.6;
    let slot = TimeSlot::from_naive(now);
    let slot_hello = match slot {
        TimeSlot::Morning => if friendly { "¡Buenos días!" } else { "Buenos días." },
        TimeSlot::Afternoon => if friendly { "¡Buenas tardes!" } else { "Buenas tardes." },
        TimeSlot::Evening => if friendly { "¡Buenas!" } else { "Buenas tardes." },
        TimeSlot::Night => if friendly { "¡Hola, trasnochando!" } else { "Buenas noches." },
    };

    let mut chips = Vec::new();
    if let Some(v) = profile.unfinished_videos.first() {
        let ts = format_mm_ss(v.position_secs);
        let short_title: String = v.title.chars().take(42).collect();
        chips.push(GreetingChip {
            label: format!("Retomar en {ts}"),
            action: "resume_video".to_string(),
            args: json!({
                "videoId": v.video_id,
                "url": v.url,
                "title": v.title,
                "channel": v.channel,
                "thumbUrl": v.thumb_url,
                "positionSecs": v.position_secs,
            }),
        });
        if let Some(pl) = profile.current_slot_habit.as_ref().and_then(|h| h.top_playlist.as_ref()) {
            chips.push(GreetingChip {
                label: format!("Poner «{}»", pl.chars().take(24).collect::<String>()),
                action: "play_playlist".to_string(),
                args: json!({ "name": pl }),
            });
        }
        return PersonalizedGreeting {
            text: format!("{slot_hello} Dejaste «{short_title}» en {ts}, ¿lo retomamos?"),
            subtext: if v.channel.is_empty() { None } else { Some(v.channel.clone()) },
            mood: "idle".to_string(),
            emoji: "▶️".to_string(),
            chips,
            source: "unfinished_video".to_string(),
        };
    }

    if let Some(ref h) = profile.current_slot_habit {
        if let Some(ref pl) = h.top_playlist
            && h.sample_count >= 2
        {
            chips.push(GreetingChip {
                label: format!("Poner «{}»", pl.chars().take(26).collect::<String>()),
                action: "play_playlist".to_string(),
                args: json!({ "name": pl }),
            });
            return PersonalizedGreeting {
                text: format!(
                    "{slot_hello} Por {} sueles escuchar «{}», ¿la arranco?",
                    h.slot_label, pl
                ),
                subtext: Some(format!("Basado en {} sesiones en {}", h.sample_count, h.slot_label)),
                mood: "chill".to_string(),
                emoji: "🎶".to_string(),
                chips,
                source: "timeslot_playlist".to_string(),
            };
        }
        if let Some(ref ch) = h.top_channel
            && h.sample_count >= 2
        {
            return PersonalizedGreeting {
                text: format!(
                    "{slot_hello} A esta hora sueles ver cosas de {ch}, ¿buscamos lo último?"
                ),
                subtext: profile.top_topics.first().map(|t| format!("Tema frecuente: {}", t.label)),
                mood: "idle".to_string(),
                emoji: "✨".to_string(),
                chips,
                source: "timeslot_channel".to_string(),
            };
        }
    }

    if let Some(topic) = profile.top_topics.first() {
        return PersonalizedGreeting {
            text: format!(
                "{slot_hello} ¿Te apetece algo de {} o cambiamos de ritmo?",
                topic.label
            ),
            subtext: None,
            mood: "idle".to_string(),
            emoji: "🎧".to_string(),
            chips,
            source: "top_topic".to_string(),
        };
    }

    PersonalizedGreeting {
        text: format!("{slot_hello} ¿Qué te apetece poner ahora?"),
        subtext: None,
        mood: "idle".to_string(),
        emoji: "🎧".to_string(),
        chips,
        source: "timeslot_fallback".to_string(),
    }
}

pub fn build_habits_api_payload(db: &PlayziDb, profile_id: &str) -> Result<Value> {
    let now = Local::now().naive_local();
    let settings = db.load_companion_habit_settings(profile_id)?;
    let profile = build_user_habit_profile(db, profile_id, now)?;
    let greeting = build_personalized_greeting(&profile, &settings, now);
    let habit_brief = build_habit_brief(&profile);
    let memories = db.list_companion_habit_memories(profile_id, 20)?;
    Ok(json!({
        "settings": settings,
        "profile": profile,
        "interactionStyle": profile.style,
        "memories": memories,
        "greeting": greeting,
        "habitBrief": habit_brief,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::PlayEventInput;
    use tempfile::TempDir;

    fn make_event(video_id: &str, title: &str, channel: &str, ctx: &str, listened: f64, dur: f64, completed: bool, played_at: &str) -> PlayEventInput {
        PlayEventInput {
            track_id: video_id.into(),
            video_id: video_id.into(),
            title: title.into(),
            channel: channel.into(),
            thumb_url: String::new(),
            url: format!("https://www.youtube.com/watch?v={video_id}"),
            listened_secs: listened,
            duration_secs: dur,
            completed,
            source_context: ctx.into(),
            played_at: Some(played_at.into()),
            end_reason: None,
            profile_id: Some("default".into()),
        }
    }

    #[test]
    fn detects_unfinished_video_and_excludes_once_completed() {
        let dir = TempDir::new().unwrap();
        let db = PlayziDb::open(dir.path().join("playzi.db")).unwrap();
        let now = Local::now().naive_local();
        let t1 = (now - Duration::hours(2)).format("%Y-%m-%d %H:%M:%S").to_string();
        let t2 = (now - Duration::hours(1)).format("%Y-%m-%d %H:%M:%S").to_string();

        db.record_play_event(&make_event("v1", "Reacción épica de humor", "CanalA", "video", 200.0, 600.0, false, &t1)).unwrap();
        db.record_play_event(&make_event("v2", "Tutorial Rust", "CanalB", "video", 180.0, 600.0, false, &t1)).unwrap();
        db.record_play_event(&make_event("v2", "Tutorial Rust", "CanalB", "video", 590.0, 600.0, true, &t2)).unwrap();

        let profile = build_user_habit_profile(&db, "default", now).unwrap();
        assert_eq!(profile.unfinished_videos.len(), 1);
        assert_eq!(profile.unfinished_videos[0].video_id, "v1");
        assert_eq!(profile.unfinished_videos[0].position_secs, 200);
        assert!(profile.top_topics.iter().any(|t| t.topic == "reactions" || t.topic == "humor"));

        let settings = db.load_companion_habit_settings("default").unwrap();
        let greeting = build_personalized_greeting(&profile, &settings, now);
        assert_eq!(greeting.source, "unfinished_video");
        assert_eq!(greeting.chips[0].action, "resume_video");
        assert!(greeting.text.contains("3:20"));
    }

    #[test]
    fn detects_timeslot_playlist_routine() {
        let dir = TempDir::new().unwrap();
        let db = PlayziDb::open(dir.path().join("playzi.db")).unwrap();
        let mut state = crate::state::AppState::default();
        state.playlists.push(json!({ "id": "pl_focus", "name": "Lo-Fi Noche" }));
        db.save_app_state(&state, false).unwrap();

        let now = Local::now().naive_local();
        let t1 = (now - Duration::days(1)).format("%Y-%m-%d %H:%M:%S").to_string();
        let t2 = (now - Duration::days(2)).format("%Y-%m-%d %H:%M:%S").to_string();
        db.record_play_event(&make_event("m1", "Rainy Beats", "Lofi Girl", "playlist:pl_focus", 210.0, 220.0, true, &t1)).unwrap();
        db.record_play_event(&make_event("m2", "Night Study", "Lofi Girl", "playlist:pl_focus", 200.0, 205.0, true, &t2)).unwrap();

        let profile = build_user_habit_profile(&db, "default", now).unwrap();
        let slot = profile.current_slot_habit.as_ref().unwrap();
        assert_eq!(slot.dominant_mode, "music_playlist");
        assert_eq!(slot.top_playlist.as_deref(), Some("Lo-Fi Noche"));

        let settings = db.load_companion_habit_settings("default").unwrap();
        let greeting = build_personalized_greeting(&profile, &settings, now);
        assert_eq!(greeting.source, "timeslot_playlist");
        assert_eq!(greeting.chips[0].action, "play_playlist");
    }

    #[test]
    fn style_matches_whole_words() {
        assert!(!contains_any("esta noche leo un libro", &["che", "bro"]));
        assert!(contains_any("¡bro!", &["bro"]));
        assert!(contains_any("jajajaja", &["jaja"]));
    }

    #[test]
    fn style_ema_drifts_friendly_and_respects_learning_disabled() {
        let dir = TempDir::new().unwrap();
        let db = PlayziDb::open(dir.path().join("playzi.db")).unwrap();

        for _ in 0..5 {
            observe_user_message_style(&db, "default", "¡Hola bro! Gracias, jajaja qué genial :)").unwrap();
        }
        let style = summarize_style(&db.load_interaction_style("default").unwrap());
        assert_eq!(style.messages_analyzed, 5);
        assert!(style.warmth > 0.65);
        assert!(style.casualness > 0.65);
        assert!(style.playfulness > 0.6);
        assert!(style.prompt_directive.is_some());

        let mut settings = db.load_companion_habit_settings("default").unwrap();
        settings.learning_enabled = false;
        db.save_companion_habit_settings(&settings).unwrap();
        assert!(observe_user_message_style(&db, "default", "hola").unwrap().is_none());
    }

    #[test]
    fn reset_excludes_same_second_and_mixed_timestamps_sort_chronologically() {
        let dir = TempDir::new().unwrap();
        let db = PlayziDb::open(dir.path().join("playzi.db")).unwrap();
        let now = NaiveDateTime::parse_from_str("2026-12-27 12:00:00", "%Y-%m-%d %H:%M:%S").unwrap();

        let mut settings = db.load_companion_habit_settings("default").unwrap();
        settings.reset_at = Some("2026-12-27 11:00:00".to_string());
        db.save_companion_habit_settings(&settings).unwrap();

        let t_completed_rfc3339 = chrono::TimeZone::from_local_datetime(
            &chrono::Local,
            &NaiveDateTime::parse_from_str("2026-12-27 11:30:00", "%Y-%m-%d %H:%M:%S").unwrap(),
        )
        .unwrap()
        .to_rfc3339();
        db.record_play_event(&make_event("same_sec", "Same Sec", "Chan", "video", 60.0, 300.0, false, "2026-12-27 11:00:00")).unwrap();
        // Older unfinished SQLite timestamp vs newer completed RFC3339 timestamp
        db.record_play_event(&make_event("mixed_vid", "Mixed", "Chan", "video", 100.0, 300.0, false, "2026-12-27 11:20:00")).unwrap();
        db.record_play_event(&make_event("mixed_vid", "Mixed", "Chan", "video", 300.0, 300.0, true, &t_completed_rfc3339)).unwrap();

        let profile = build_user_habit_profile(&db, "default", now).unwrap();
        assert_eq!(profile.total_recent_events, 2);
        assert!(profile.unfinished_videos.is_empty());
    }

    #[test]
    fn top_playlists_combines_explicit_contexts_mixes_and_track_overlap() {
        let dir = TempDir::new().unwrap();
        let db = PlayziDb::open(dir.path().join("playzi.db")).unwrap();
        let mut state = crate::state::AppState::default();
        state.playlists.push(json!({
            "id": "pl_explicit",
            "name": "Ruta Nocturna",
            "items": [{ "videoId": "x1", "url": "https://www.youtube.com/watch?v=x1", "title": "X1" }]
        }));
        state.playlists.push(json!({
            "id": "pl_overlap",
            "name": "Synthwave Favorito",
            "items": [
                { "videoId": "s1", "url": "https://www.youtube.com/watch?v=s1", "title": "S1" },
                { "videoId": "s2", "url": "https://www.youtube.com/watch?v=s2", "title": "S2" }
            ]
        }));
        state.playlists.push(json!({
            "id": "pl_later",
            "name": "Ver más tarde",
            "items": [
                { "videoId": "s1", "url": "https://www.youtube.com/watch?v=s1", "title": "S1" },
                { "videoId": "s2", "url": "https://www.youtube.com/watch?v=s2", "title": "S2" }
            ]
        }));
        db.save_app_state(&state, false).unwrap();

        let now = Local::now().naive_local();
        let t1 = (now - Duration::hours(3)).format("%Y-%m-%d %H:%M:%S").to_string();
        let t2 = (now - Duration::hours(2)).format("%Y-%m-%d %H:%M:%S").to_string();
        // Explicit playlist context (2 events * recency 2.0 = 4.0)
        db.record_play_event(&make_event("x1", "X1", "ArtistA", "playlist:pl_explicit", 180.0, 200.0, true, &t1)).unwrap();
        db.record_play_event(&make_event("x2", "X2", "ArtistA", "playlist:pl_explicit", 180.0, 200.0, true, &t2)).unwrap();
        // Explicit mix context (1 event * recency 2.0 = 2.0)
        db.record_play_event(&make_event("mx1", "MX1", "ArtistB", "mix:My Supermix", 180.0, 200.0, true, &t2)).unwrap();
        // Plain history matching tracks inside pl_overlap (2 * 2.0 * 0.45 = 1.8)
        db.record_play_event(&make_event("s1", "S1", "ArtistC", "music", 180.0, 200.0, true, &t1)).unwrap();
        db.record_play_event(&make_event("s2", "S2", "ArtistC", "music", 180.0, 200.0, true, &t2)).unwrap();

        let profile = build_user_habit_profile(&db, "default", now).unwrap();
        let names: Vec<&str> = profile.top_playlists.iter().map(|p| p.name.as_str()).collect();
        assert_eq!(names, vec!["Ruta Nocturna", "My Supermix", "Synthwave Favorito"]);
        assert_eq!(profile.top_playlists[1].kind, "mix");
        assert!(!names.contains(&"Ver más tarde"));

        let brief = build_habit_brief(&profile);
        assert_eq!(brief.top_playlists, vec!["Ruta Nocturna", "My Supermix", "Synthwave Favorito"]);

        // Disabled learning returns empty top_playlists
        let mut hs = db.load_companion_habit_settings("default").unwrap();
        hs.learning_enabled = false;
        db.save_companion_habit_settings(&hs).unwrap();
        let disabled = build_user_habit_profile(&db, "default", now).unwrap();
        assert!(disabled.top_playlists.is_empty());
    }
}
