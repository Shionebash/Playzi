use std::collections::{BTreeMap, HashMap, HashSet};

use chrono::{Datelike, Local, NaiveDateTime, Timelike};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::db::{PlayziDb, RadioFeedbackRow, StoredPlayEventRow, StoredTrackRow, parse_timestamp};
use crate::error::{CoreError, Result};
use crate::playback_session::DEFAULT_PROFILE_ID;
use crate::state::StateStore;
use crate::youtube::extract_video_id;

pub const WEEKLY_REDISCOVERY_MIN_DAYS: i64 = 45;
pub const WEEKLY_REDISCOVERY_LIMIT: usize = 10;
pub const DEFAULT_RADIO_LIMIT: usize = 20;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TimeSlot {
    Morning,
    Afternoon,
    Evening,
    Night,
}

impl TimeSlot {
    pub fn from_naive(dt: NaiveDateTime) -> Self {
        match dt.hour() {
            5..=11 => Self::Morning,
            12..=16 => Self::Afternoon,
            17..=20 => Self::Evening,
            _ => Self::Night,
        }
    }

    pub fn title(self) -> &'static str {
        match self {
            Self::Morning => "Tu radio de la mañana",
            Self::Afternoon => "Tu radio de la tarde",
            Self::Evening => "Tu radio del atardecer",
            Self::Night => "Tu radio de la noche",
        }
    }

    pub fn phrase(self) -> &'static str {
        match self {
            Self::Morning => "por la mañana",
            Self::Afternoon => "por la tarde",
            Self::Evening => "al atardecer",
            Self::Night => "por la noche",
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Morning => "morning",
            Self::Afternoon => "afternoon",
            Self::Evening => "evening",
            Self::Night => "night",
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PausedInterval {
    pub start: String,
    #[serde(default)]
    pub end: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RadioLearningState {
    #[serde(default)]
    pub paused: bool,
    #[serde(default)]
    pub reset_at: Option<String>,
    #[serde(default)]
    pub paused_intervals: Vec<PausedInterval>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RadioLearningMeta {
    #[serde(default)]
    reset_at: Option<String>,
    #[serde(default)]
    paused_intervals: Vec<PausedInterval>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CandidateTrack {
    pub item_key: String,
    pub artist_key: String,
    pub video_id: String,
    pub title: String,
    pub channel: String,
    pub url: String,
    pub thumb_url: String,
    pub duration_secs: f64,
    pub is_favorite: bool,
}

#[derive(Debug, Clone)]
pub struct StoredPlayEvent {
    pub item_key: String,
    pub artist_key: String,
    pub played_at: NaiveDateTime,
    pub listened_secs: f64,
    pub duration_secs: f64,
    pub completed: bool,
    pub end_reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RadioFeedback {
    pub item_key: String,
    pub artist_key: String,
    pub signal: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RadioItem {
    pub item_key: String,
    pub artist_key: String,
    pub video_id: String,
    pub title: String,
    pub channel: String,
    pub url: String,
    pub thumb_url: String,
    pub duration_secs: f64,
    pub score: i32,
    pub reason: String,
    pub signals: Vec<String>,
    pub feedback: Option<String>,
    pub is_favorite: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RediscoveryItem {
    pub item_key: String,
    pub artist_key: String,
    pub video_id: String,
    pub title: String,
    pub channel: String,
    pub url: String,
    pub thumb_url: String,
    pub duration_secs: f64,
    pub reason: String,
    pub days_since_last_played: i64,
    pub good_listens: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WeeklyRediscoveryPayload {
    pub week_key: String,
    pub generated_at: String,
    pub items: Vec<RediscoveryItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalRadioPayload {
    pub title: String,
    pub time_slot: String,
    pub learning_paused: bool,
    #[serde(default)]
    pub dj_affinity: BTreeMap<String, i32>,
    #[serde(default)]
    pub dj_feedback: Vec<RadioFeedback>,
    pub items: Vec<RadioItem>,
    pub rediscovery: WeeklyRediscoveryPayload,
}

fn clean_profile(profile_id: &str) -> &str {
    let trimmed = profile_id.trim();
    if trimmed.is_empty() {
        DEFAULT_PROFILE_ID
    } else {
        trimmed
    }
}

fn paused_kv_key(profile_id: &str) -> String {
    format!("radio_learning_paused:{}", clean_profile(profile_id))
}

fn meta_kv_key(profile_id: &str) -> String {
    format!("radio_learning_meta:{}", clean_profile(profile_id))
}

pub fn iso_week_key(dt: NaiveDateTime) -> String {
    let iso = dt.date().iso_week();
    format!("{:04}-W{:02}", iso.year(), iso.week())
}

pub fn canonical_artist_key(channel: &str) -> String {
    let mut normalized = channel
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase();
    if let Some(stripped) = normalized.strip_suffix(" - topic") {
        normalized = stripped.trim().to_string();
    }
    normalized
}

pub fn canonical_item_key(video_id: &str, url: &str, title: &str, channel: &str) -> String {
    let vid = video_id.trim();
    if !vid.is_empty() {
        return format!("vid:{vid}");
    }
    let clean_url = url.trim();
    if !clean_url.is_empty() {
        if let Some(extracted) = extract_video_id(clean_url) {
            return format!("vid:{extracted}");
        }
        return format!("url:{clean_url}");
    }
    let title_norm = title
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase();
    let artist = canonical_artist_key(channel);
    format!("meta:{title_norm}|{artist}")
}

fn is_non_error_reason(reason: &str) -> bool {
    !matches!(reason, "network_error" | "app_close" | "device_change")
}

fn is_good_listen(ev: &StoredPlayEvent, fallback_duration: f64) -> bool {
    if !is_non_error_reason(&ev.end_reason) {
        return false;
    }
    if ev.completed {
        return true;
    }
    let dur = if ev.duration_secs > 0.0 {
        ev.duration_secs
    } else {
        fallback_duration
    };
    dur > 0.0 && (ev.listened_secs / dur) > 0.80
}

fn is_early_skip(ev: &StoredPlayEvent, fallback_duration: f64) -> bool {
    if ev.end_reason != "skip" || ev.completed {
        return false;
    }
    let dur = if ev.duration_secs > 0.0 {
        ev.duration_secs
    } else {
        fallback_duration
    };
    if dur > 0.0 {
        (ev.listened_secs / dur) < 0.50 || ev.listened_secs < 30.0
    } else {
        ev.listened_secs < 30.0
    }
}

fn is_event_ignored_for_learning(ev: &StoredPlayEvent, learning: &RadioLearningState) -> bool {
    if let Some(reset_dt) = learning.reset_at.as_deref().and_then(parse_timestamp) {
        if ev.played_at <= reset_dt {
            return true;
        }
    }
    for interval in &learning.paused_intervals {
        let Some(start) = parse_timestamp(&interval.start) else {
            continue;
        };
        if ev.played_at < start {
            continue;
        }
        match interval.end.as_deref().and_then(parse_timestamp) {
            Some(end) if ev.played_at <= end => return true,
            None => return true,
            _ => {}
        }
    }
    false
}

fn interleave_artists<T, F>(mut sorted: Vec<T>, artist_of: F) -> Vec<T>
where
    F: Fn(&T) -> &str,
{
    let mut out = Vec::with_capacity(sorted.len());
    let mut last_artist = String::new();
    while !sorted.is_empty() {
        let pick_idx = if last_artist.is_empty() {
            0
        } else {
            sorted
                .iter()
                .position(|item| {
                    let a = artist_of(item);
                    a.is_empty() || a != last_artist
                })
                .unwrap_or(0)
        };
        let picked = sorted.remove(pick_idx);
        let a = artist_of(&picked);
        last_artist = a.to_string();
        out.push(picked);
    }
    out
}

fn build_reason(
    candidate: &CandidateTrack,
    slot: TimeSlot,
    is_fav: bool,
    good_track: bool,
    slot_match: bool,
    more_track: bool,
    more_artist: bool,
    seed_match: bool,
) -> String {
    let artist_display = candidate.channel.trim();
    if more_track || more_artist {
        return "Elegida porque pediste más como esta".to_string();
    }
    if seed_match && !artist_display.is_empty() {
        return format!("Similar a la pista inicial ({artist_display})");
    }
    if is_fav && good_track && slot_match {
        return format!("Favorita que sueles terminar {}", slot.phrase());
    }
    if slot_match && !artist_display.is_empty() {
        return format!(
            "Sueles terminar canciones de {artist_display} {}",
            slot.phrase()
        );
    }
    if slot_match {
        return format!("Sueles escucharla {}", slot.phrase());
    }
    if is_fav {
        return "De tus favoritas guardadas".to_string();
    }
    if good_track {
        return "Sueles escucharla completa".to_string();
    }
    "De tu biblioteca local".to_string()
}

pub fn build_local_radio(
    now: NaiveDateTime,
    candidates: &[CandidateTrack],
    events: &[StoredPlayEvent],
    feedback: &[RadioFeedback],
    learning: &RadioLearningState,
    seed_key: Option<&str>,
    limit: usize,
) -> Vec<RadioItem> {
    let slot = TimeSlot::from_naive(now);
    let today = now.date();
    let effective_limit = limit.clamp(1, 100);

    let mut excluded_items: HashSet<&str> = HashSet::new();
    let mut excluded_artists: HashSet<&str> = HashSet::new();
    let mut item_feedback: HashMap<&str, &str> = HashMap::new();
    let mut artist_feedback: HashMap<&str, &str> = HashMap::new();
    for fb in feedback {
        match fb.signal.as_str() {
            "exclude" => {
                if !fb.item_key.is_empty() {
                    excluded_items.insert(fb.item_key.as_str());
                } else if !fb.artist_key.is_empty() {
                    excluded_artists.insert(fb.artist_key.as_str());
                }
            }
            "more" | "less" => {
                if !fb.item_key.is_empty() {
                    item_feedback.insert(fb.item_key.as_str(), fb.signal.as_str());
                } else if !fb.artist_key.is_empty() {
                    artist_feedback.insert(fb.artist_key.as_str(), fb.signal.as_str());
                }
            }
            _ => {}
        }
    }

    let mut duration_by_item: HashMap<&str, f64> = HashMap::new();
    let mut seed_artist = String::new();
    for c in candidates {
        duration_by_item.insert(c.item_key.as_str(), c.duration_secs);
        if seed_key.is_some_and(|s| s == c.item_key) {
            seed_artist = c.artist_key.clone();
        }
    }

    let mut events_by_item: HashMap<&str, Vec<&StoredPlayEvent>> = HashMap::new();
    let mut good_slot_artists: HashSet<&str> = HashSet::new();
    for ev in events {
        if !is_event_ignored_for_learning(ev, learning) {
            events_by_item
                .entry(ev.item_key.as_str())
                .or_default()
                .push(ev);
            let fallback_dur = duration_by_item.get(ev.item_key.as_str()).copied().unwrap_or(0.0);
            if !ev.artist_key.is_empty()
                && is_good_listen(ev, fallback_dur)
                && TimeSlot::from_naive(ev.played_at) == slot
            {
                good_slot_artists.insert(ev.artist_key.as_str());
            }
        }
    }

    let mut scored: Vec<(i32, bool, usize, RadioItem)> = Vec::new();
    for c in candidates {
        if excluded_items.contains(c.item_key.as_str())
            || (!c.artist_key.is_empty() && excluded_artists.contains(c.artist_key.as_str()))
        {
            continue;
        }

        let item_events = events_by_item
            .get(c.item_key.as_str())
            .map(Vec::as_slice)
            .unwrap_or(&[]);

        let mut score = 0i32;
        let mut signals = Vec::new();

        if c.is_favorite {
            score += 3;
            signals.push("favorite".to_string());
        }

        let good_listen_count = item_events
            .iter()
            .filter(|ev| is_good_listen(ev, c.duration_secs))
            .count();
        let has_good_listen = good_listen_count > 0;
        if has_good_listen {
            score += 2;
            signals.push("high_completion".to_string());
        }

        let track_slot_match = item_events.iter().any(|ev| {
            is_good_listen(ev, c.duration_secs) && TimeSlot::from_naive(ev.played_at) == slot
        });
        let artist_slot_match =
            !c.artist_key.is_empty() && good_slot_artists.contains(c.artist_key.as_str());
        let slot_match = track_slot_match || artist_slot_match;
        if slot_match {
            score += 1;
            signals.push("time_slot".to_string());
        }

        let has_early_skip = item_events
            .iter()
            .any(|ev| is_early_skip(ev, c.duration_secs));
        if has_early_skip {
            score -= 2;
            signals.push("early_skip".to_string());
        }

        let played_today = item_events
            .iter()
            .any(|ev| is_non_error_reason(&ev.end_reason) && ev.played_at.date() == today);
        if played_today {
            score -= 3;
            signals.push("played_today".to_string());
        }

        let item_fb = item_feedback.get(c.item_key.as_str()).copied();
        let artist_fb = if !c.artist_key.is_empty() {
            artist_feedback.get(c.artist_key.as_str()).copied()
        } else {
            None
        };
        let more_track = item_fb == Some("more");
        let more_artist = artist_fb == Some("more");
        if more_track {
            score += 2;
            signals.push("feedback_more_track".to_string());
        } else if item_fb == Some("less") {
            score -= 3;
            signals.push("feedback_less_track".to_string());
        }
        if more_artist {
            score += 1;
            signals.push("feedback_more_artist".to_string());
        } else if artist_fb == Some("less") {
            score -= 2;
            signals.push("feedback_less_artist".to_string());
        }

        let seed_match = seed_key.is_some_and(|s| {
            s == c.item_key || (!seed_artist.is_empty() && c.artist_key == seed_artist)
        });
        if seed_match {
            score += 2;
            signals.push("seed_match".to_string());
        }

        let reason = build_reason(
            c,
            slot,
            c.is_favorite,
            has_good_listen,
            slot_match,
            more_track,
            more_artist,
            seed_match,
        );

        let effective_fb = item_fb.or(artist_fb).map(ToString::to_string);
        scored.push((
            score,
            c.is_favorite,
            good_listen_count,
            RadioItem {
                item_key: c.item_key.clone(),
                artist_key: c.artist_key.clone(),
                video_id: c.video_id.clone(),
                title: c.title.clone(),
                channel: c.channel.clone(),
                url: c.url.clone(),
                thumb_url: c.thumb_url.clone(),
                duration_secs: c.duration_secs,
                score,
                reason,
                signals,
                feedback: effective_fb,
                is_favorite: c.is_favorite,
            },
        ));
    }

    scored.sort_by(|a, b| {
        b.0.cmp(&a.0)
            .then_with(|| b.1.cmp(&a.1))
            .then_with(|| b.2.cmp(&a.2))
            .then_with(|| a.3.item_key.cmp(&b.3.item_key))
    });

    let ordered: Vec<RadioItem> = scored.into_iter().map(|entry| entry.3).collect();
    let mut interleaved = interleave_artists(ordered, |item| item.artist_key.as_str());
    interleaved.truncate(effective_limit);
    interleaved
}

pub fn build_weekly_rediscovery(
    now: NaiveDateTime,
    candidates: &[CandidateTrack],
    events: &[StoredPlayEvent],
    feedback: &[RadioFeedback],
    learning: &RadioLearningState,
) -> Vec<RediscoveryItem> {
    let mut excluded_items: HashSet<&str> = HashSet::new();
    let mut excluded_artists: HashSet<&str> = HashSet::new();
    for fb in feedback {
        if fb.signal == "exclude" {
            if !fb.item_key.is_empty() {
                excluded_items.insert(fb.item_key.as_str());
            } else if !fb.artist_key.is_empty() {
                excluded_artists.insert(fb.artist_key.as_str());
            }
        }
    }

    let mut events_by_item: HashMap<&str, Vec<&StoredPlayEvent>> = HashMap::new();
    for ev in events {
        if !is_event_ignored_for_learning(ev, learning) && is_non_error_reason(&ev.end_reason) {
            events_by_item
                .entry(ev.item_key.as_str())
                .or_default()
                .push(ev);
        }
    }

    let mut eligible: Vec<(bool, usize, i64, RediscoveryItem)> = Vec::new();
    for c in candidates {
        if excluded_items.contains(c.item_key.as_str())
            || (!c.artist_key.is_empty() && excluded_artists.contains(c.artist_key.as_str()))
        {
            continue;
        }
        let Some(item_events) = events_by_item.get(c.item_key.as_str()) else {
            continue;
        };
        let good_listens = item_events
            .iter()
            .filter(|ev| is_good_listen(ev, c.duration_secs))
            .count();
        if good_listens == 0 {
            continue;
        }
        let Some(last_played) = item_events.iter().map(|ev| ev.played_at).max() else {
            continue;
        };
        let days = (now.date() - last_played.date()).num_days();
        if days < WEEKLY_REDISCOVERY_MIN_DAYS {
            continue;
        }
        let plural = if good_listens == 1 {
            "escucha completa"
        } else {
            "escuchas completas"
        };
        let reason = format!("Hace {days} días que no la escuchas · {good_listens} {plural}");
        eligible.push((
            c.is_favorite,
            good_listens,
            days,
            RediscoveryItem {
                item_key: c.item_key.clone(),
                artist_key: c.artist_key.clone(),
                video_id: c.video_id.clone(),
                title: c.title.clone(),
                channel: c.channel.clone(),
                url: c.url.clone(),
                thumb_url: c.thumb_url.clone(),
                duration_secs: c.duration_secs,
                reason,
                days_since_last_played: days,
                good_listens,
            },
        ));
    }

    eligible.sort_by(|a, b| {
        b.0.cmp(&a.0)
            .then_with(|| b.1.cmp(&a.1))
            .then_with(|| b.2.cmp(&a.2))
            .then_with(|| a.3.item_key.cmp(&b.3.item_key))
    });

    let ordered: Vec<RediscoveryItem> = eligible.into_iter().map(|e| e.3).collect();
    let mut interleaved = interleave_artists(ordered, |item| item.artist_key.as_str());
    interleaved.truncate(WEEKLY_REDISCOVERY_LIMIT);
    interleaved
}

pub fn load_learning_state(db: &PlayziDb, profile_id: &str) -> Result<RadioLearningState> {
    let paused = db
        .get_kv_json(&paused_kv_key(profile_id))?
        .and_then(|raw| serde_json::from_str::<bool>(&raw).ok())
        .unwrap_or(false);
    let meta = db
        .get_kv_json(&meta_kv_key(profile_id))?
        .and_then(|raw| serde_json::from_str::<RadioLearningMeta>(&raw).ok())
        .unwrap_or_default();
    Ok(RadioLearningState {
        paused,
        reset_at: meta.reset_at,
        paused_intervals: meta.paused_intervals,
    })
}

pub fn set_radio_learning_paused(
    db: &PlayziDb,
    profile_id: &str,
    paused: bool,
    now: NaiveDateTime,
) -> Result<RadioLearningState> {
    let now_str = now.format("%Y-%m-%d %H:%M:%S").to_string();
    let mut meta = db
        .get_kv_json(&meta_kv_key(profile_id))?
        .and_then(|raw| serde_json::from_str::<RadioLearningMeta>(&raw).ok())
        .unwrap_or_default();

    if paused {
        let has_open = meta.paused_intervals.iter().any(|i| i.end.is_none());
        if !has_open {
            meta.paused_intervals.push(PausedInterval {
                start: now_str,
                end: None,
            });
        }
    } else {
        for interval in &mut meta.paused_intervals {
            if interval.end.is_none() {
                interval.end = Some(now_str.clone());
            }
        }
    }

    db.set_kv_json(&paused_kv_key(profile_id), &serde_json::to_string(&paused)?)?;
    db.set_kv_json(&meta_kv_key(profile_id), &serde_json::to_string(&meta)?)?;
    Ok(RadioLearningState {
        paused,
        reset_at: meta.reset_at,
        paused_intervals: meta.paused_intervals,
    })
}

pub fn reset_inferred_preferences(
    db: &PlayziDb,
    profile_id: &str,
    now: NaiveDateTime,
) -> Result<RadioLearningState> {
    db.clear_radio_feedback(profile_id)?;
    reset_listening_signals(db, profile_id, now)
}

pub fn reset_listening_signals(
    db: &PlayziDb, profile_id: &str, now: NaiveDateTime,
) -> Result<RadioLearningState> {
    let now_str = now.format("%Y-%m-%d %H:%M:%S").to_string();
    let paused = db
        .get_kv_json(&paused_kv_key(profile_id))?
        .and_then(|raw| serde_json::from_str::<bool>(&raw).ok())
        .unwrap_or(false);
    let mut meta = RadioLearningMeta {
        reset_at: Some(now_str.clone()),
        paused_intervals: Vec::new(),
    };
    if paused {
        meta.paused_intervals.push(PausedInterval {
            start: now_str,
            end: None,
        });
    }
    db.set_kv_json(&meta_kv_key(profile_id), &serde_json::to_string(&meta)?)?;
    Ok(RadioLearningState {
        paused,
        reset_at: meta.reset_at,
        paused_intervals: meta.paused_intervals,
    })
}

pub fn set_radio_feedback(
    db: &PlayziDb,
    profile_id: &str,
    item_key: &str,
    artist_key: &str,
    signal: &str,
    now: NaiveDateTime,
) -> Result<()> {
    let clean_item = item_key.trim();
    let clean_artist = canonical_artist_key(artist_key);
    let (target_item, target_artist) = if !clean_item.is_empty() {
        (clean_item, "")
    } else if !clean_artist.is_empty() {
        ("", clean_artist.as_str())
    } else {
        return Err(CoreError::Validation(
            "Se requiere itemKey o artistKey".into(),
        ));
    };
    let clean_signal = signal.trim().to_ascii_lowercase();
    let now_str = now.format("%Y-%m-%d %H:%M:%S").to_string();
    match clean_signal.as_str() {
        "clear" | "none" | "" => db.delete_radio_feedback(profile_id, target_item, target_artist),
        "more" | "less" | "exclude" => {
            db.upsert_radio_feedback(profile_id, target_item, target_artist, &clean_signal, &now_str)
        }
        other => Err(CoreError::Validation(format!(
            "Señal de radio inválida: {other}"
        ))),
    }
}

fn str_field<'a>(v: &'a Value, keys: &[&str]) -> &'a str {
    keys.iter()
        .find_map(|k| v.get(*k).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()))
        .unwrap_or("")
}

fn duration_field(v: &Value) -> f64 {
    for key in ["durationSecs", "duration_secs", "duration"] {
        if let Some(n) = v.get(key).and_then(Value::as_f64) {
            if n.is_finite() && n > 0.0 {
                return n;
            }
        }
    }
    0.0
}

fn merge_candidate(map: &mut BTreeMap<String, CandidateTrack>, incoming: CandidateTrack) {
    if incoming.title.trim().is_empty() {
        return;
    }
    match map.get_mut(&incoming.item_key) {
        Some(existing) => {
            if incoming.is_favorite {
                existing.is_favorite = true;
            }
            if existing.video_id.is_empty() && !incoming.video_id.is_empty() {
                existing.video_id = incoming.video_id;
            }
            if existing.channel.is_empty() && !incoming.channel.is_empty() {
                existing.channel = incoming.channel;
                existing.artist_key = incoming.artist_key;
            }
            if existing.url.is_empty() && !incoming.url.is_empty() {
                existing.url = incoming.url;
            }
            if existing.thumb_url.is_empty() && !incoming.thumb_url.is_empty() {
                existing.thumb_url = incoming.thumb_url;
            }
            if existing.duration_secs <= 0.0 && incoming.duration_secs > 0.0 {
                existing.duration_secs = incoming.duration_secs;
            }
        }
        None => {
            map.insert(incoming.item_key.clone(), incoming);
        }
    }
}

fn is_valid_radio_candidate(title: &str, url: &str, video_id: &str) -> bool {
    let clean_title = title.trim();
    if clean_title.is_empty() {
        return false;
    }
    let title_lower = clean_title.to_ascii_lowercase();
    if title_lower.starts_with("http://") || title_lower.starts_with("https://") {
        return false;
    }
    let url_lower = url.to_ascii_lowercase();
    let is_playlist_url = url_lower.contains("/playlist?list=")
        || (url_lower.contains("playlist?") && url_lower.contains("list="));
    if is_playlist_url && video_id.trim().is_empty() {
        return false;
    }
    true
}

fn is_music_history_entry(v: &Value) -> bool {
    let source = str_field(v, &["source"]);
    if source.eq_ignore_ascii_case("music") {
        return true;
    }
    let kind = str_field(v, &["kind"]);
    if kind.eq_ignore_ascii_case("audio") {
        return true;
    }
    let url = str_field(v, &["url", "target"]).to_ascii_lowercase();
    url.contains("music.youtube.com")
}

fn is_non_music_db_source(source: &str, url: &str) -> bool {
    if url.to_ascii_lowercase().contains("music.youtube.com") {
        return false;
    }
    let src = source.trim();
    src.eq_ignore_ascii_case("history")
        || src.eq_ignore_ascii_case("youtube")
        || src.eq_ignore_ascii_case("migrated_history")
}

fn candidate_from_value(v: &Value, is_favorite: bool) -> Option<CandidateTrack> {
    let title = str_field(v, &["title", "name"]).to_string();
    if title.is_empty() {
        return None;
    }
    let channel = str_field(v, &["channel", "artist", "sourceChannelName"]).to_string();
    let url = str_field(v, &["url", "target"]).to_string();
    let raw_vid = str_field(v, &["videoId", "video_id"]);
    let video_id = if !raw_vid.is_empty() {
        raw_vid.to_string()
    } else {
        extract_video_id(&url).unwrap_or_default()
    };
    if !is_valid_radio_candidate(&title, &url, &video_id) {
        return None;
    }
    let thumb_url = str_field(v, &["thumbnail", "thumbUrl", "thumb_url"]).to_string();
    let artist_key = canonical_artist_key(&channel);
    let item_key = canonical_item_key(&video_id, &url, &title, &channel);
    Some(CandidateTrack {
        item_key,
        artist_key,
        video_id,
        title,
        channel,
        url,
        thumb_url,
        duration_secs: duration_field(v),
        is_favorite,
    })
}

fn candidate_from_track_row(row: StoredTrackRow) -> CandidateTrack {
    let video_id = if !row.video_id.trim().is_empty() {
        row.video_id.trim().to_string()
    } else {
        extract_video_id(&row.url).unwrap_or_default()
    };
    let artist_key = canonical_artist_key(&row.channel);
    let item_key = canonical_item_key(&video_id, &row.url, &row.title, &row.channel);
    CandidateTrack {
        item_key,
        artist_key,
        video_id,
        title: row.title,
        channel: row.channel,
        url: row.url,
        thumb_url: row.thumb_url,
        duration_secs: row.duration_secs.unwrap_or(0.0).max(0.0),
        is_favorite: false,
    }
}

fn event_from_row(row: StoredPlayEventRow) -> Option<(StoredPlayEvent, CandidateTrack)> {
    let played_at = parse_timestamp(&row.played_at)?;
    let video_id = if !row.video_id.trim().is_empty() {
        row.video_id.trim().to_string()
    } else {
        extract_video_id(&row.url).unwrap_or_default()
    };
    let artist_key = canonical_artist_key(&row.channel);
    let item_key = canonical_item_key(&video_id, &row.url, &row.title, &row.channel);
    let ev = StoredPlayEvent {
        item_key: item_key.clone(),
        artist_key: artist_key.clone(),
        played_at,
        listened_secs: row.listened_secs.max(0.0),
        duration_secs: row.duration_secs.max(0.0),
        completed: row.completed,
        end_reason: row.end_reason,
    };
    let cand = CandidateTrack {
        item_key,
        artist_key,
        video_id,
        title: row.title,
        channel: row.channel,
        url: row.url,
        thumb_url: row.thumb_url,
        duration_secs: row.duration_secs.max(0.0),
        is_favorite: false,
    };
    Some((ev, cand))
}

fn feedback_from_row(row: RadioFeedbackRow) -> RadioFeedback {
    RadioFeedback {
        item_key: row.item_key,
        artist_key: row.artist_key,
        signal: row.signal,
    }
}

pub fn collect_candidates_from_state_and_db(
    store: &StateStore,
    db: &PlayziDb,
    profile_id: &str,
) -> Result<(Vec<CandidateTrack>, Vec<StoredPlayEvent>)> {
    let mut map: BTreeMap<String, CandidateTrack> = BTreeMap::new();
    store.read_with(|s| {
        for v in &s.music_library.liked {
            if let Some(c) = candidate_from_value(v, true) {
                merge_candidate(&mut map, c);
            }
        }
        for v in &s.music_library.songs {
            if let Some(c) = candidate_from_value(v, false) {
                merge_candidate(&mut map, c);
            }
        }
        for v in &s.library {
            if let Some(c) = candidate_from_value(v, false) {
                merge_candidate(&mut map, c);
            }
        }
        for v in &s.downloads {
            if let Some(c) = candidate_from_value(v, false) {
                merge_candidate(&mut map, c);
            }
        }
        for pl in &s.playlists {
            if let Some(items) = pl.get("items").and_then(Value::as_array) {
                for v in items {
                    if let Some(c) = candidate_from_value(v, false) {
                        merge_candidate(&mut map, c);
                    }
                }
            }
        }
        for v in &s.history {
            if !is_music_history_entry(v) {
                continue;
            }
            if let Some(c) = candidate_from_value(v, false) {
                merge_candidate(&mut map, c);
            }
        }
        for v in &s.music_history {
            if let Some(c) = candidate_from_value(v, false) {
                merge_candidate(&mut map, c);
            }
        }
    })?;

    for row in db.load_tracks_for_radio()? {
        if is_non_music_db_source(&row.source, &row.url) {
            continue;
        }
        let cand = candidate_from_track_row(row);
        if is_valid_radio_candidate(&cand.title, &cand.url, &cand.video_id) {
            merge_candidate(&mut map, cand);
        }
    }

    let mut events = Vec::new();
    for row in db.load_play_events_for_profile(profile_id)? {
        let non_music = is_non_music_db_source(&row.source_context, &row.url);
        if let Some((ev, cand)) = event_from_row(row) {
            if !non_music && is_valid_radio_candidate(&cand.title, &cand.url, &cand.video_id) {
                merge_candidate(&mut map, cand);
            }
            events.push(ev);
        }
    }

    Ok((map.into_values().collect(), events))
}

fn filter_excluded_rediscovery(
    items: Vec<RediscoveryItem>,
    feedback: &[RadioFeedback],
) -> Vec<RediscoveryItem> {
    let mut excluded_items: HashSet<&str> = HashSet::new();
    let mut excluded_artists: HashSet<&str> = HashSet::new();
    for fb in feedback {
        if fb.signal == "exclude" {
            if !fb.item_key.is_empty() {
                excluded_items.insert(fb.item_key.as_str());
            } else if !fb.artist_key.is_empty() {
                excluded_artists.insert(fb.artist_key.as_str());
            }
        }
    }
    items
        .into_iter()
        .filter(|item| {
            !excluded_items.contains(item.item_key.as_str())
                && (item.artist_key.is_empty()
                    || !excluded_artists.contains(item.artist_key.as_str()))
        })
        .collect()
}

pub fn get_or_build_weekly_rediscovery_at(
    db: &PlayziDb,
    profile_id: &str,
    now: NaiveDateTime,
    candidates: &[CandidateTrack],
    events: &[StoredPlayEvent],
    feedback: &[RadioFeedback],
    learning: &RadioLearningState,
) -> Result<WeeklyRediscoveryPayload> {
    let week_key = iso_week_key(now);
    if let Some(existing) = db.load_weekly_rediscovery(profile_id, &week_key)? {
        if learning.reset_at.as_deref().is_none_or(|reset| existing.generated_at.as_str() > reset)
            && let Ok(items) = serde_json::from_str::<Vec<RediscoveryItem>>(&existing.items_json) {
            return Ok(WeeklyRediscoveryPayload {
                week_key,
                generated_at: existing.generated_at,
                items: filter_excluded_rediscovery(items, feedback),
            });
        }
    }
    let items = build_weekly_rediscovery(now, candidates, events, feedback, learning);
    let generated_at = now.format("%Y-%m-%d %H:%M:%S").to_string();
    if !items.is_empty() {
        let items_json = serde_json::to_string(&items)?;
        db.save_weekly_rediscovery(profile_id, &week_key, &items_json, &generated_at)?;
    }
    Ok(WeeklyRediscoveryPayload {
        week_key,
        generated_at,
        items,
    })
}

// Derive bounded per-creator weights from existing events. Never persist a second history.
fn dj_affinity(events: &[StoredPlayEvent], learning: &RadioLearningState, now: NaiveDateTime) -> BTreeMap<String, i32> {
    let mut weights = BTreeMap::new();
    for ev in events {
        let age = (now - ev.played_at).num_days();
        if ev.artist_key.is_empty() || ev.played_at > now || age >= 90 || is_event_ignored_for_learning(ev, learning) {
            continue;
        }
        let points = if is_good_listen(ev, 0.0) {
            1 + i32::from(age < 30) + i32::from(TimeSlot::from_naive(now) == TimeSlot::from_naive(ev.played_at))
        } else if is_early_skip(ev, 0.0) {
            if age < 30 { -2 } else { -1 }
        } else { continue };
        *weights.entry(ev.artist_key.clone()).or_insert(0i32) += points;
    }
    weights.retain(|_, score| {
        *score = (*score).clamp(-8, 8);
        *score != 0
    });
    weights
}

pub fn compute_local_radio_payload(
    store: &StateStore,
    db: &PlayziDb,
    profile_id: &str,
    seed_key: Option<&str>,
    limit: usize,
) -> Result<LocalRadioPayload> {
    compute_local_radio_payload_at(store, db, profile_id, Local::now().naive_local(), seed_key, limit)
}

pub fn compute_local_radio_payload_at(
    store: &StateStore,
    db: &PlayziDb,
    profile_id: &str,
    now: NaiveDateTime,
    seed_key: Option<&str>,
    limit: usize,
) -> Result<LocalRadioPayload> {
    let (candidates, events) = collect_candidates_from_state_and_db(store, db, profile_id)?;
    let feedback: Vec<RadioFeedback> = db
        .load_radio_feedback(profile_id)?
        .into_iter()
        .map(feedback_from_row)
        .collect();
    let learning = load_learning_state(db, profile_id)?;
    let slot = TimeSlot::from_naive(now);
    let items = build_local_radio(now, &candidates, &events, &feedback, &learning, seed_key, limit);
    let rediscovery = get_or_build_weekly_rediscovery_at(
        db,
        profile_id,
        now,
        &candidates,
        &events,
        &feedback,
        &learning,
    )?;
    Ok(LocalRadioPayload {
        title: slot.title().to_string(),
        time_slot: slot.as_str().to_string(),
        learning_paused: learning.paused,
        dj_affinity: dj_affinity(&events, &learning, now),
        dj_feedback: feedback,
        items,
        rediscovery,
    })
}

pub fn compute_rediscovery_payload(
    store: &StateStore,
    db: &PlayziDb,
    profile_id: &str,
) -> Result<WeeklyRediscoveryPayload> {
    let now = Local::now().naive_local();
    let (candidates, events) = collect_candidates_from_state_and_db(store, db, profile_id)?;
    let feedback: Vec<RadioFeedback> = db
        .load_radio_feedback(profile_id)?
        .into_iter()
        .map(feedback_from_row)
        .collect();
    let learning = load_learning_state(db, profile_id)?;
    get_or_build_weekly_rediscovery_at(db, profile_id, now, &candidates, &events, &feedback, &learning)
}

pub fn rediscovery_items_to_playlist_values(items: &[RediscoveryItem]) -> Vec<Value> {
    items
        .iter()
        .map(|item| {
            let id = if !item.video_id.is_empty() {
                item.video_id.clone()
            } else {
                item.item_key.clone()
            };
            let url = if !item.url.is_empty() {
                item.url.clone()
            } else if !item.video_id.is_empty() {
                format!("https://www.youtube.com/watch?v={}", item.video_id)
            } else {
                String::new()
            };
            json!({
                "id": id,
                "url": url,
                "title": item.title,
                "channel": item.channel,
                "thumbnail": item.thumb_url,
                "duration": item.duration_secs,
                "source": "rediscovery",
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::PlayEventInput;
    use chrono::{Duration, NaiveDate};
    use rusqlite::{Connection, params};
    use tempfile::TempDir;

    fn dt(y: i32, m: u32, d: u32, h: u32, min: u32) -> NaiveDateTime {
        NaiveDate::from_ymd_opt(y, m, d)
            .unwrap()
            .and_hms_opt(h, min, 0)
            .unwrap()
    }

    fn cand(id: &str, title: &str, artist: &str, fav: bool) -> CandidateTrack {
        CandidateTrack {
            item_key: format!("vid:{id}"),
            artist_key: canonical_artist_key(artist),
            video_id: id.into(),
            title: title.into(),
            channel: artist.into(),
            url: format!("https://www.youtube.com/watch?v={id}"),
            thumb_url: String::new(),
            duration_secs: 200.0,
            is_favorite: fav,
        }
    }

    fn ev(
        id: &str,
        artist: &str,
        played_at: NaiveDateTime,
        listened_secs: f64,
        completed: bool,
        end_reason: &str,
    ) -> StoredPlayEvent {
        StoredPlayEvent {
            item_key: format!("vid:{id}"),
            artist_key: canonical_artist_key(artist),
            played_at,
            listened_secs,
            duration_secs: 200.0,
            completed,
            end_reason: end_reason.into(),
        }
    }

    #[test]
    fn dj_respects_pause_reset_skip_and_time_slot() {
        let now = dt(2026, 12, 19, 22, 0);
        let mut events = vec![
            ev("a","A",now,200.0,true,"natural"),
            ev("b","B",now,4.0,false,"skip"),
            ev("c","C",now,2.0,false,"network_error"),
            ev("d","D",now - Duration::days(91),200.0,true,"natural"),
        ];
        let weights = dj_affinity(&events, &RadioLearningState::default(), now);
        assert_eq!(weights["a"], 3);
        assert_eq!(weights["b"], -2);
        assert_eq!(weights.len(), 2);
        events.extend(vec![events[0].clone(); 10]);
        assert_eq!(dj_affinity(&events, &Default::default(), now)["a"], 8);
        let dir = TempDir::new().unwrap();
        let db = PlayziDb::open(dir.path().join("dj.db")).unwrap();
        set_radio_feedback(&db, "p", "vid:a", "", "exclude", now).unwrap();
        let paused = set_radio_learning_paused(&db, "p", true, now).unwrap();
        assert!(dj_affinity(&events, &paused, now).is_empty());
        let reset = reset_listening_signals(&db, "p", now + Duration::seconds(1)).unwrap();
        assert!(reset.paused);
        assert!(dj_affinity(&events, &reset, now).is_empty());
        assert_eq!(db.load_radio_feedback("p").unwrap().len(), 1);
    }

    #[test]
    fn scoring_matches_documented_example_and_caps_each_signal() {
        let now = dt(2026, 12, 19, 22, 0);
        let cands = vec![
            cand("fav_today", "Midnight Song", "Artist A", true),
            cand("alt_four", "Evening Breeze", "Artist B", true),
            cand("fav_night", "Starlight", "Artist C", true),
        ];
        let events = vec![
            // Repeated good night listens for fav_today still apply +2 and +1 only once, minus -3 today => 3
            ev("fav_today", "Artist A", dt(2026, 12, 18, 22, 30), 190.0, true, "natural"),
            ev("fav_today", "Artist A", dt(2026, 12, 17, 23, 0), 185.0, false, "natural"),
            ev("fav_today", "Artist A", dt(2026, 12, 19, 10, 0), 180.0, true, "natural"),
            // fav_night: +3 fav +2 good +1 night = 6
            ev("fav_night", "Artist C", dt(2026, 12, 10, 21, 30), 170.0, false, "natural"),
            ev("fav_night", "Artist C", dt(2026, 12, 11, 22, 10), 195.0, true, "natural"),
            // alt_four: +3 fav +1 night (no direct good listen, artist B has one below? Let's test directly)
        ];
        let a = build_local_radio(now, &cands, &events, &[], &RadioLearningState::default(), None, 10);
        let b = build_local_radio(now, &cands, &events, &[], &RadioLearningState::default(), None, 10);
        assert_eq!(serde_json::to_string(&a).unwrap(), serde_json::to_string(&b).unwrap());

        let score_of = |id: &str| a.iter().find(|i| i.video_id == id).unwrap().score;
        assert_eq!(score_of("fav_night"), 6);
        assert_eq!(score_of("fav_today"), 3);
        assert_eq!(score_of("alt_four"), 3);
        assert_eq!(a[0].video_id, "fav_night");
        assert!(a[0].reason.contains("por la noche"));
    }

    #[test]
    fn non_error_reasons_never_penalize_and_skip_penalizes() {
        let now = dt(2026, 12, 19, 22, 0);
        let cands = vec![
            cand("net", "Net Fail", "Artist A", false),
            cand("close", "App Close", "Artist B", false),
            cand("dev", "Device Change", "Artist C", false),
            cand("skip", "Early Skip", "Artist D", false),
        ];
        let events = vec![
            ev("net", "Artist A", dt(2026, 12, 19, 20, 0), 5.0, false, "network_error"),
            ev("close", "Artist B", dt(2026, 12, 19, 20, 5), 5.0, false, "app_close"),
            ev("dev", "Artist C", dt(2026, 12, 19, 20, 10), 5.0, false, "device_change"),
            ev("skip", "Artist D", dt(2026, 12, 18, 20, 15), 10.0, false, "skip"),
        ];
        let items = build_local_radio(now, &cands, &events, &[], &RadioLearningState::default(), None, 10);
        let score_of = |id: &str| items.iter().find(|i| i.video_id == id).unwrap().score;
        assert_eq!(score_of("net"), 0);
        assert_eq!(score_of("close"), 0);
        assert_eq!(score_of("dev"), 0);
        assert_eq!(score_of("skip"), -2);
    }

    #[test]
    fn excludes_and_anti_consecutive_artist_interleaving() {
        let now = dt(2026, 12, 19, 22, 0);
        let cands = vec![
            cand("a1", "A1", "Artist A", true),
            cand("a2", "A2", "Artist A", true),
            cand("b1", "B1", "Artist B", true),
            cand("x1", "Blocked", "Artist X", true),
        ];
        let fb = vec![RadioFeedback {
            item_key: String::new(),
            artist_key: canonical_artist_key("Artist X"),
            signal: "exclude".into(),
        }];
        let items = build_local_radio(now, &cands, &[], &fb, &RadioLearningState::default(), None, 10);
        assert_eq!(items.len(), 3);
        assert!(items.iter().all(|i| i.video_id != "x1"));
        assert_ne!(items[0].artist_key, items[1].artist_key);
        assert_ne!(items[1].artist_key, items[2].artist_key);
    }

    #[test]
    fn paused_interval_and_reset_keep_favorites() {
        let now = dt(2026, 12, 19, 22, 0);
        let cands = vec![cand("t1", "Track 1", "Artist A", true)];
        let events = vec![ev("t1", "Artist A", dt(2026, 12, 18, 22, 0), 10.0, false, "skip")];
        let paused = RadioLearningState {
            paused: true,
            reset_at: None,
            paused_intervals: vec![PausedInterval {
                start: "2026-12-18 21:00:00".into(),
                end: Some("2026-12-18 23:00:00".into()),
            }],
        };
        let items = build_local_radio(now, &cands, &events, &[], &paused, None, 10);
        // Early skip inside paused interval is ignored, favorite +3 stays
        assert_eq!(items[0].score, 3);

        let reset = RadioLearningState {
            paused: false,
            reset_at: Some("2026-12-19 00:00:00".into()),
            paused_intervals: vec![],
        };
        let items_after_reset = build_local_radio(now, &cands, &events, &[], &reset, None, 10);
        assert_eq!(items_after_reset[0].score, 3);
    }

    #[test]
    fn weekly_rediscovery_filters_45_days_caps_10_and_stays_stable() {
        let dir = TempDir::new().unwrap();
        let db = PlayziDb::open(dir.path().join("playzi.db")).unwrap();
        let now = dt(2026, 12, 19, 22, 0);
        let mut cands = Vec::new();
        let mut events = Vec::new();
        for i in 0..12 {
            let id = format!("old{i:02}");
            let artist = format!("Artist {i}");
            cands.push(cand(&id, &format!("Old {i}"), &artist, false));
            events.push(ev(
                &id,
                &artist,
                now - Duration::days(50 + i as i64),
                190.0,
                true,
                "natural",
            ));
        }
        // Too recent (30 days)
        cands.push(cand("recent", "Recent", "Artist R", false));
        events.push(ev("recent", "Artist R", now - Duration::days(30), 190.0, true, "natural"));
        // Only network error
        cands.push(cand("err_old", "Err Old", "Artist E", false));
        events.push(ev("err_old", "Artist E", now - Duration::days(60), 190.0, true, "network_error"));

        let first = get_or_build_weekly_rediscovery_at(
            &db,
            DEFAULT_PROFILE_ID,
            now,
            &cands,
            &events,
            &[],
            &RadioLearningState::default(),
        )
        .unwrap();
        assert_eq!(first.items.len(), 10);
        assert!(first.items.iter().all(|i| i.video_id != "recent" && i.video_id != "err_old"));

        // Mid-week: add a favorite older track; cached week list must stay identical
        cands.push(cand("late_fav", "Late Fav", "Artist Z", true));
        events.push(ev("late_fav", "Artist Z", now - Duration::days(200), 190.0, true, "natural"));
        let second = get_or_build_weekly_rediscovery_at(
            &db,
            DEFAULT_PROFILE_ID,
            now,
            &cands,
            &events,
            &[],
            &RadioLearningState::default(),
        )
        .unwrap();
        assert_eq!(first.week_key, second.week_key);
        assert_eq!(first.items.len(), second.items.len());
        assert_eq!(
            first.items.iter().map(|i| &i.item_key).collect::<Vec<_>>(),
            second.items.iter().map(|i| &i.item_key).collect::<Vec<_>>()
        );
    }

    #[test]
    fn migration_v3_upgrades_v2_database_additively() {
        let dir = TempDir::new().unwrap();
        let db_path = dir.path().join("legacy_v2.db");
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(
                "CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
                 CREATE TABLE kv_state (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL);
                 CREATE TABLE play_events (
                     id INTEGER PRIMARY KEY AUTOINCREMENT,
                     track_id TEXT NOT NULL DEFAULT '',
                     video_id TEXT NOT NULL DEFAULT '',
                     title TEXT NOT NULL,
                     channel TEXT NOT NULL DEFAULT '',
                     thumb_url TEXT NOT NULL DEFAULT '',
                     url TEXT NOT NULL DEFAULT '',
                     played_at TEXT NOT NULL,
                     listened_secs REAL NOT NULL DEFAULT 0,
                     completed INTEGER NOT NULL DEFAULT 0,
                     source_context TEXT NOT NULL DEFAULT ''
                 );
                 CREATE TABLE content_filters (
                     id INTEGER PRIMARY KEY AUTOINCREMENT, profile_id TEXT NOT NULL DEFAULT 'default',
                     kind TEXT NOT NULL, value TEXT NOT NULL, scopes_json TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
                     created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
                 );
                 CREATE TABLE channel_preferences (
                     profile_id TEXT NOT NULL DEFAULT 'default', channel_id TEXT NOT NULL, quality TEXT,
                     audio_lang TEXT, subtitle_lang TEXT, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                     PRIMARY KEY(profile_id,channel_id)
                 );
                 INSERT INTO schema_migrations(version, applied_at) VALUES(1, '2026-01-01');
                 INSERT INTO schema_migrations(version, applied_at) VALUES(2, '2026-01-02');",
            )
            .unwrap();
            conn.execute(
                "INSERT INTO play_events (track_id, video_id, title, played_at, listened_secs, completed)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params!["v1", "v1", "Legacy Track", "2026-10-01 20:00:00", 120.0, 1],
            )
            .unwrap();
        }
        let db = PlayziDb::open(&db_path).unwrap();
        let rows = db.load_play_events_for_profile(DEFAULT_PROFILE_ID).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].title, "Legacy Track");
        assert_eq!(rows[0].end_reason, "unknown");
        assert_eq!(rows[0].profile_id, "default");
        assert_eq!(rows[0].duration_secs, 0.0);

        db.record_play_event(&PlayEventInput {
            track_id: "v2".into(),
            video_id: "v2".into(),
            title: "New Track".into(),
            channel: "Artist".into(),
            thumb_url: String::new(),
            url: String::new(),
            listened_secs: 200.0,
            duration_secs: 210.0,
            completed: true,
            source_context: "music".into(),
            played_at: Some("2026-12-19 22:00:00".into()),
            end_reason: Some("natural".into()),
            profile_id: None,
        })
        .unwrap();
        let rows = db.load_play_events_for_profile(DEFAULT_PROFILE_ID).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[1].end_reason, "natural");
        assert_eq!(rows[1].duration_secs, 210.0);
    }

    #[test]
    fn filters_raw_urls_playlists_and_non_music_history_entries() {
        assert!(!is_valid_radio_candidate(
            "https://music.youtube.com/playlist?list=PL123",
            "https://music.youtube.com/playlist?list=PL123",
            "",
        ));
        assert!(!is_valid_radio_candidate(
            "Mi playlist",
            "https://www.youtube.com/playlist?list=PL123",
            "",
        ));
        assert!(is_valid_radio_candidate(
            "Good Track",
            "https://music.youtube.com/watch?v=abc123def45",
            "abc123def45",
        ));

        let dir = TempDir::new().unwrap();
        let store = StateStore::new(dir.path().join("state.json"));
        let db = PlayziDb::open(dir.path().join("playzi.db")).unwrap();

        store
            .update(|s| {
                s.history.push(json!({
                    "title": "Gameplay Episode 12",
                    "channel": "Gamer Channel",
                    "url": "https://www.youtube.com/watch?v=gameplay123",
                    "videoId": "gameplay123",
                    "source": "youtube",
                    "kind": "video",
                }));
                s.history.push(json!({
                    "title": "https://music.youtube.com/playlist?list=PLraw",
                    "channel": "Unknown",
                    "url": "https://music.youtube.com/playlist?list=PLraw",
                    "source": "music",
                }));
                s.history.push(json!({
                    "title": "Named Playlist",
                    "channel": "Unknown",
                    "url": "https://music.youtube.com/playlist?list=PLnamed",
                    "source": "music",
                }));
                s.history.push(json!({
                    "title": "Late Night Synth",
                    "channel": "Synth Artist",
                    "url": "https://music.youtube.com/watch?v=music000001",
                    "videoId": "music000001",
                }));
                s.history.push(json!({
                    "title": "Audio Essay Track",
                    "channel": "Audio Creator",
                    "url": "https://www.youtube.com/watch?v=audio000002",
                    "videoId": "audio000002",
                    "kind": "audio",
                }));
                s.history.push(json!({
                    "title": "Tagged Music Entry",
                    "channel": "Music Band",
                    "url": "https://www.youtube.com/watch?v=music000003",
                    "videoId": "music000003",
                    "source": "Music",
                }));
                s.music_library.liked.push(json!({
                    "title": "https://www.youtube.com/watch?v=rawurl00004",
                    "url": "https://www.youtube.com/watch?v=rawurl00004",
                    "videoId": "rawurl00004",
                }));
                Ok(())
            })
            .unwrap();

        let (cands, _events) =
            collect_candidates_from_state_and_db(&store, &db, DEFAULT_PROFILE_ID).unwrap();
        let titles: HashSet<&str> = cands.iter().map(|c| c.title.as_str()).collect();
        assert!(!titles.contains("Gameplay Episode 12"));
        assert!(!titles.contains("https://music.youtube.com/playlist?list=PLraw"));
        assert!(!titles.contains("Named Playlist"));
        assert!(!titles.contains("https://www.youtube.com/watch?v=rawurl00004"));
        assert!(titles.contains("Late Night Synth"));
        assert!(titles.contains("Audio Essay Track"));
        assert!(titles.contains("Tagged Music Entry"));
    }
}
