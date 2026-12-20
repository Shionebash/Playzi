use std::collections::hash_map::RandomState;
use std::hash::{BuildHasher, Hasher};
use std::sync::{Arc, RwLock};

use chrono::Local;
use serde::{Deserialize, Serialize};
use tokio::sync::broadcast;

use crate::db::PlayziDb;
use crate::error::Result;

pub const DEFAULT_PROFILE_ID: &str = "default";
pub const PERSISTED_SESSION_SCHEMA_VERSION: u32 = 1;

fn session_kv_key(profile_id: &str) -> String {
    let clean = profile_id.trim();
    let id = if clean.is_empty() {
        DEFAULT_PROFILE_ID
    } else {
        clean
    };
    format!("session_snapshot:{id}")
}

fn default_playback_rate() -> f64 {
    1.0
}

fn sanitize_position(secs: f64) -> f64 {
    if secs.is_finite() && secs > 0.0 {
        secs
    } else {
        0.0
    }
}

fn sanitize_rate(rate: f64) -> f64 {
    if rate.is_finite() {
        rate.clamp(0.25, 4.0)
    } else {
        1.0
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct QueueEntry {
    pub url: String,
    pub title: String,
    pub thumbnail: String,
    pub channel: String,
    pub channel_url: String,
    pub duration: Option<f64>,
    pub duration_text: String,
    pub source: String,
    pub result_type: String,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum RepeatMode {
    #[default]
    None,
    One,
    All,
}

impl RepeatMode {
    pub fn cycle(self) -> Self {
        match self {
            Self::None => Self::One,
            Self::One => Self::All,
            Self::All => Self::None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::One => "one",
            Self::All => "all",
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PlaybackSessionSnapshot {
    pub queue: Vec<QueueEntry>,
    pub index: usize,
    pub current: Option<QueueEntry>,
    pub position_secs: f64,
    pub duration_secs: f64,
    #[serde(default = "default_playback_rate")]
    pub playback_rate: f64,
    pub shuffle: bool,
    pub repeat: RepeatMode,
    pub autoplay: bool,
    pub source_context: String,
    pub audio_only: bool,
    pub revision: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PersistedSessionSnapshot {
    pub schema_version: u32,
    pub profile_id: String,
    pub queue: Vec<QueueEntry>,
    pub index: usize,
    pub current: Option<QueueEntry>,
    pub position_secs: f64,
    pub duration_secs: f64,
    #[serde(default = "default_playback_rate")]
    pub playback_rate: f64,
    pub shuffle: bool,
    pub repeat: RepeatMode,
    pub autoplay: bool,
    pub source_context: String,
    pub audio_only: bool,
    pub saved_at: String,
}

#[derive(Debug, Clone)]
pub enum AdvanceOutcome {
    Play {
        entry: QueueEntry,
        snapshot: PlaybackSessionSnapshot,
    },
    NeedsAutoplayRadio {
        seed_url: String,
    },
    EndOfQueue,
}

#[derive(Debug, Default)]
struct SessionInner {
    queue: Vec<QueueEntry>,
    original_queue: Vec<QueueEntry>,
    index: usize,
    position_secs: f64,
    duration_secs: f64,
    playback_rate: f64,
    shuffle: bool,
    repeat: RepeatMode,
    autoplay: bool,
    source_context: String,
    audio_only: bool,
    revision: u64,
}

impl SessionInner {
    fn snapshot(&self) -> PlaybackSessionSnapshot {
        let current = self.queue.get(self.index).cloned();
        PlaybackSessionSnapshot {
            queue: self.queue.clone(),
            index: self.index,
            current,
            position_secs: self.position_secs,
            duration_secs: self.duration_secs,
            playback_rate: sanitize_rate(self.playback_rate),
            shuffle: self.shuffle,
            repeat: self.repeat,
            autoplay: self.autoplay,
            source_context: self.source_context.clone(),
            audio_only: self.audio_only,
            revision: self.revision,
        }
    }
}

/// Autonomous Rust playback queue & session state (H1).
///
/// Serves as the single source of truth for queue ordering, current index,
/// shuffle/repeat/autoplay modes, and track advancement even when the
/// WebView2 window is suspended or destroyed in the system tray.
#[derive(Clone)]
pub struct PlaybackSessionManager {
    inner: Arc<RwLock<SessionInner>>,
    tx: broadcast::Sender<PlaybackSessionSnapshot>,
}

/// Immutable reservation for the next decoder. Only the ordinary EOF owner
/// may select the item and publish history/presence.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NextAudio {
    pub revision: u64,
    pub index: usize,
    pub url: String,
}

impl NextAudio {
    pub fn reserve(s: &PlaybackSessionSnapshot, current: &str, next: &str) -> Option<Self> {
        if s.repeat == RepeatMode::One || s.shuffle || s.current.as_ref()?.url != current
            || next.is_empty() || s.queue.get(s.index + 1)?.url != next {
            return None;
        }
        Some(Self { revision:s.revision, index:s.index+1, url:next.into() })
    }

    pub fn selected(&self, s: &PlaybackSessionSnapshot) -> bool {
        s.revision == self.revision + 1 && self.index == s.index
            && s.current.as_ref().is_some_and(|e| e.url == self.url)
    }
}

#[cfg(test)]
#[test]
fn prepared_audio_is_invalidated_by_edits_and_consumed_once() {
    let manager = PlaybackSessionManager::new();
    let items = ["first","second","third"].map(|url| QueueEntry{url:url.into(),..Default::default()});
    let snap = manager.set_queue(items.to_vec(),0,"music".into(),true);
    let prepared = NextAudio::reserve(&snap,"first","second").unwrap();
    assert!(!prepared.selected(&snap));
    let changed = manager.remove_index(1);
    assert!(NextAudio::reserve(&changed,"first","second").is_none());
    let current = NextAudio::reserve(&changed,"first","third").unwrap();
    let AdvanceOutcome::Play {snapshot,..}=manager.advance_next(false) else {panic!()};
    assert!(!prepared.selected(&snapshot));
    assert!(current.selected(&snapshot));
    assert!(!current.selected(&manager.select_index(1).unwrap()));
}

impl Default for PlaybackSessionManager {
    fn default() -> Self {
        Self::new()
    }
}

impl PlaybackSessionManager {
    pub fn new() -> Self {
        let (tx, _) = broadcast::channel(64);
        Self {
            inner: Arc::new(RwLock::new(SessionInner {
                autoplay: true,
                playback_rate: 1.0,
                ..SessionInner::default()
            })),
            tx,
        }
    }

    pub fn snapshot(&self) -> PlaybackSessionSnapshot {
        self.inner.read().unwrap().snapshot()
    }

    pub fn subscribe(&self) -> broadcast::Receiver<PlaybackSessionSnapshot> {
        self.tx.subscribe()
    }

    fn emit(&self, snap: &PlaybackSessionSnapshot) {
        let _ = self.tx.send(snap.clone());
    }

    pub fn set_queue(
        &self,
        items: Vec<QueueEntry>,
        index: usize,
        source_context: String,
        audio_only: bool,
    ) -> PlaybackSessionSnapshot {
        let snap = {
            let mut g = self.inner.write().unwrap();
            let clamped = if items.is_empty() {
                0
            } else {
                index.min(items.len() - 1)
            };
            g.queue = items;
            g.original_queue.clear();
            g.shuffle = false;
            g.index = clamped;
            g.source_context = source_context;
            g.audio_only = audio_only;
            g.revision += 1;
            g.snapshot()
        };
        self.emit(&snap);
        snap
    }

    pub fn select_index(&self, index: usize) -> Option<PlaybackSessionSnapshot> {
        let snap = {
            let mut g = self.inner.write().unwrap();
            if index >= g.queue.len() {
                return None;
            }
            g.index = index;
            g.revision += 1;
            g.snapshot()
        };
        self.emit(&snap);
        Some(snap)
    }

    pub fn add_items(&self, items: Vec<QueueEntry>, play_next: bool) -> PlaybackSessionSnapshot {
        if items.is_empty() {
            return self.snapshot();
        }
        let snap = {
            let mut g = self.inner.write().unwrap();
            if g.queue.is_empty() {
                g.queue = items;
                g.index = 0;
            } else if play_next {
                let insert_at = (g.index + 1).min(g.queue.len());
                if g.shuffle {
                    g.original_queue.extend(items.iter().cloned());
                }
                g.queue.splice(insert_at..insert_at, items);
            } else {
                if g.shuffle {
                    g.original_queue.extend(items.iter().cloned());
                }
                g.queue.extend(items);
            }
            g.revision += 1;
            g.snapshot()
        };
        self.emit(&snap);
        snap
    }

    pub fn remove_index(&self, index: usize) -> PlaybackSessionSnapshot {
        let snap = {
            let mut g = self.inner.write().unwrap();
            if index < g.queue.len() {
                let removed = g.queue.remove(index);
                if g.shuffle {
                    if let Some(pos) = g.original_queue.iter().position(|e| e.url == removed.url) {
                        g.original_queue.remove(pos);
                    }
                }
                if g.queue.is_empty() {
                    g.index = 0;
                } else if index < g.index {
                    g.index = g.index.saturating_sub(1);
                } else if g.index >= g.queue.len() {
                    g.index = g.queue.len() - 1;
                }
                g.revision += 1;
            }
            g.snapshot()
        };
        self.emit(&snap);
        snap
    }

    pub fn clear(&self) -> PlaybackSessionSnapshot {
        let snap = {
            let mut g = self.inner.write().unwrap();
            g.queue.clear();
            g.original_queue.clear();
            g.index = 0;
            g.shuffle = false;
            g.revision += 1;
            g.snapshot()
        };
        self.emit(&snap);
        snap
    }

    pub fn toggle_shuffle(&self) -> PlaybackSessionSnapshot {
        let snap = {
            let mut g = self.inner.write().unwrap();
            if !g.shuffle {
                g.original_queue = g.queue.clone();
                if g.queue.len() > 1 {
                    let cur_idx = g.index.min(g.queue.len() - 1);
                    let current = g.queue.remove(cur_idx);
                    shuffle_slice(&mut g.queue);
                    g.queue.insert(0, current);
                    g.index = 0;
                }
                g.shuffle = true;
            } else {
                let current_url = g.queue.get(g.index).map(|e| e.url.clone());
                if !g.original_queue.is_empty() {
                    g.queue = std::mem::take(&mut g.original_queue);
                }
                g.index = current_url
                    .as_deref()
                    .and_then(|u| g.queue.iter().position(|e| e.url == u))
                    .unwrap_or(0);
                g.shuffle = false;
            }
            g.revision += 1;
            g.snapshot()
        };
        self.emit(&snap);
        snap
    }

    pub fn cycle_repeat(&self) -> PlaybackSessionSnapshot {
        let snap = {
            let mut g = self.inner.write().unwrap();
            g.repeat = g.repeat.cycle();
            g.revision += 1;
            g.snapshot()
        };
        self.emit(&snap);
        snap
    }

    pub fn set_repeat(&self, repeat: RepeatMode) -> PlaybackSessionSnapshot {
        let snap = {
            let mut g = self.inner.write().unwrap();
            g.repeat = repeat;
            g.revision += 1;
            g.snapshot()
        };
        self.emit(&snap);
        snap
    }

    pub fn set_autoplay(&self, enabled: bool) -> PlaybackSessionSnapshot {
        let snap = {
            let mut g = self.inner.write().unwrap();
            g.autoplay = enabled;
            g.revision += 1;
            g.snapshot()
        };
        self.emit(&snap);
        snap
    }

    pub fn set_audio_only(&self, audio_only: bool) -> PlaybackSessionSnapshot {
        let snap = {
            let mut g = self.inner.write().unwrap();
            g.audio_only = audio_only;
            g.revision += 1;
            g.snapshot()
        };
        self.emit(&snap);
        snap
    }

    /// Advances to the next track following repeat/queue/autoplay semantics.
    /// When `manual` is true (user pressed Next), `RepeatMode::One` does not trap
    /// the user on the same song.
    pub fn advance_next(&self, manual: bool) -> AdvanceOutcome {
        let outcome = {
            let mut g = self.inner.write().unwrap();
            if g.queue.is_empty() {
                return AdvanceOutcome::EndOfQueue;
            }
            if !manual && g.repeat == RepeatMode::One {
                if let Some(entry) = g.queue.get(g.index).cloned() {
                    g.revision += 1;
                    AdvanceOutcome::Play {
                        entry,
                        snapshot: g.snapshot(),
                    }
                } else {
                    AdvanceOutcome::EndOfQueue
                }
            } else if g.index + 1 < g.queue.len() {
                g.index += 1;
                g.revision += 1;
                let entry = g.queue[g.index].clone();
                AdvanceOutcome::Play {
                    entry,
                    snapshot: g.snapshot(),
                }
            } else if g.repeat == RepeatMode::All {
                g.index = 0;
                g.revision += 1;
                let entry = g.queue[0].clone();
                AdvanceOutcome::Play {
                    entry,
                    snapshot: g.snapshot(),
                }
            } else if g.autoplay {
                if let Some(seed) = g.queue.get(g.index).map(|e| e.url.clone()).filter(|u| !u.is_empty()) {
                    AdvanceOutcome::NeedsAutoplayRadio { seed_url: seed }
                } else {
                    AdvanceOutcome::EndOfQueue
                }
            } else {
                AdvanceOutcome::EndOfQueue
            }
        };
        if let AdvanceOutcome::Play { ref snapshot, .. } = outcome {
            self.emit(snapshot);
        }
        outcome
    }

    pub fn advance_prev(&self) -> Option<(QueueEntry, PlaybackSessionSnapshot)> {
        let res = {
            let mut g = self.inner.write().unwrap();
            if g.queue.is_empty() {
                return None;
            }
            if g.index > 0 {
                g.index -= 1;
            } else if g.repeat == RepeatMode::All {
                g.index = g.queue.len() - 1;
            } else {
                return None;
            }
            g.revision += 1;
            let entry = g.queue[g.index].clone();
            (entry, g.snapshot())
        };
        self.emit(&res.1);
        Some(res)
    }

    pub fn append_autoplay_items_and_advance(
        &self,
        items: Vec<QueueEntry>,
    ) -> Option<(QueueEntry, PlaybackSessionSnapshot)> {
        if items.is_empty() {
            return None;
        }
        let res = {
            let mut g = self.inner.write().unwrap();
            let next_idx = g.queue.len();
            if g.shuffle {
                g.original_queue.extend(items.iter().cloned());
            }
            g.queue.extend(items);
            g.index = next_idx;
            g.revision += 1;
            let entry = g.queue.get(g.index)?.clone();
            (entry, g.snapshot())
        };
        self.emit(&res.1);
        Some(res)
    }

    pub fn upcoming_urls(&self, count: usize) -> Vec<String> {
        let g = self.inner.read().unwrap();
        if count == 0 || g.queue.is_empty() {
            return Vec::new();
        }
        g.queue
            .iter()
            .skip(g.index + 1)
            .take(count)
            .map(|e| e.url.clone())
            .filter(|u| !u.is_empty())
            .collect()
    }

    pub fn update_progress(&self, position_secs: f64, duration_secs: f64, playback_rate: f64) {
        let mut g = self.inner.write().unwrap();
        g.position_secs = sanitize_position(position_secs);
        let dur = sanitize_position(duration_secs);
        if dur > 0.0 {
            g.duration_secs = dur;
        }
        g.playback_rate = sanitize_rate(playback_rate);
    }

    pub fn to_persisted(&self, profile_id: &str) -> Option<PersistedSessionSnapshot> {
        let g = self.inner.read().unwrap();
        let current = g.queue.get(g.index).cloned()?;
        if g.queue.is_empty() {
            return None;
        }
        let clean_profile = profile_id.trim();
        let profile = if clean_profile.is_empty() {
            DEFAULT_PROFILE_ID.to_string()
        } else {
            clean_profile.to_string()
        };
        let duration_secs = if g.duration_secs > 0.0 {
            g.duration_secs
        } else {
            current.duration.unwrap_or(0.0)
        };
        Some(PersistedSessionSnapshot {
            schema_version: PERSISTED_SESSION_SCHEMA_VERSION,
            profile_id: profile,
            queue: g.queue.clone(),
            index: g.index,
            current: Some(current),
            position_secs: sanitize_position(g.position_secs),
            duration_secs: sanitize_position(duration_secs),
            playback_rate: sanitize_rate(g.playback_rate),
            shuffle: g.shuffle,
            repeat: g.repeat,
            autoplay: g.autoplay,
            source_context: g.source_context.clone(),
            audio_only: g.audio_only,
            saved_at: Local::now().format("%Y-%m-%d %H:%M:%S").to_string(),
        })
    }

    /// Saves the current non-empty session snapshot to SQLite `kv_state`.
    /// Never overwrites an existing persisted snapshot with an empty queue.
    pub fn save_persisted(&self, db: &PlayziDb, profile_id: &str) -> Result<bool> {
        let Some(persisted) = self.to_persisted(profile_id) else {
            return Ok(false);
        };
        let key = session_kv_key(profile_id);
        let json = serde_json::to_string(&persisted)?;
        db.set_kv_json(&key, &json)?;
        Ok(true)
    }

    /// Loads a previously persisted session snapshot from SQLite `kv_state`.
    /// Returns `None` gracefully when missing, empty, or corrupted.
    pub fn load_persisted(db: &PlayziDb, profile_id: &str) -> Option<PersistedSessionSnapshot> {
        let key = session_kv_key(profile_id);
        let raw = db.get_kv_json(&key).ok().flatten()?;
        let mut parsed = serde_json::from_str::<PersistedSessionSnapshot>(&raw).ok()?;
        if parsed.queue.is_empty() {
            return None;
        }
        if parsed.index >= parsed.queue.len() {
            parsed.index = 0;
        }
        parsed.current = parsed.queue.get(parsed.index).cloned();
        parsed.position_secs = sanitize_position(parsed.position_secs);
        parsed.duration_secs = sanitize_position(parsed.duration_secs);
        parsed.playback_rate = sanitize_rate(parsed.playback_rate);
        if parsed.profile_id.trim().is_empty() {
            parsed.profile_id = DEFAULT_PROFILE_ID.to_string();
        }
        Some(parsed)
    }

    pub fn clear_persisted(db: &PlayziDb, profile_id: &str) -> Result<()> {
        db.delete_kv(&session_kv_key(profile_id))
    }
}

fn shuffle_slice<T>(items: &mut [T]) {
    if items.len() <= 1 {
        return;
    }
    let state = RandomState::new();
    for i in (1..items.len()).rev() {
        let mut h = state.build_hasher();
        h.write_usize(i);
        let j = (h.finish() as usize) % (i + 1);
        items.swap(i, j);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(id: &str) -> QueueEntry {
        QueueEntry {
            url: format!("https://music.youtube.com/watch?v={id}"),
            title: format!("Track {id}"),
            channel: "Artist".into(),
            ..QueueEntry::default()
        }
    }

    #[test]
    fn queue_advance_repeat_and_prev() {
        let mgr = PlaybackSessionManager::new();
        let snap = mgr.set_queue(vec![entry("a"), entry("b")], 0, "music".into(), true);
        assert_eq!(snap.index, 0);
        assert_eq!(snap.current.as_ref().unwrap().title, "Track a");
        assert_eq!(mgr.upcoming_urls(2), vec!["https://music.youtube.com/watch?v=b"]);

        // Repeat One keeps same track on EOF, advances on manual next
        mgr.set_repeat(RepeatMode::One);
        match mgr.advance_next(false) {
            AdvanceOutcome::Play { entry, .. } => assert_eq!(entry.title, "Track a"),
            other => panic!("expected RepeatMode::One replay, got {other:?}"),
        }
        match mgr.advance_next(true) {
            AdvanceOutcome::Play { entry, snapshot } => {
                assert_eq!(entry.title, "Track b");
                assert_eq!(snapshot.index, 1);
            }
            other => panic!("expected manual next to Track b, got {other:?}"),
        }

        // Repeat All wraps to 0
        mgr.set_repeat(RepeatMode::All);
        match mgr.advance_next(false) {
            AdvanceOutcome::Play { entry, snapshot } => {
                assert_eq!(entry.title, "Track a");
                assert_eq!(snapshot.index, 0);
            }
            other => panic!("expected wrap to Track a, got {other:?}"),
        }

        // Prev from 0 under Repeat All wraps to last
        let (prev_entry, prev_snap) = mgr.advance_prev().expect("prev wrap");
        assert_eq!(prev_entry.title, "Track b");
        assert_eq!(prev_snap.index, 1);
    }

    #[test]
    fn shuffle_preserves_current_and_restores_original_order() {
        let mgr = PlaybackSessionManager::new();
        mgr.set_queue(
            vec![entry("a"), entry("b"), entry("c"), entry("d")],
            2,
            "music".into(),
            true,
        );
        let shuffled = mgr.toggle_shuffle();
        assert!(shuffled.shuffle);
        assert_eq!(shuffled.index, 0);
        assert_eq!(shuffled.current.as_ref().unwrap().title, "Track c");
        assert_eq!(shuffled.queue.len(), 4);

        let restored = mgr.toggle_shuffle();
        assert!(!restored.shuffle);
        assert_eq!(restored.index, 2);
        assert_eq!(restored.current.as_ref().unwrap().title, "Track c");
        assert_eq!(restored.queue[0].title, "Track a");
        assert_eq!(restored.queue[3].title, "Track d");
    }

    #[test]
    fn autoplay_and_add_play_next() {
        let mgr = PlaybackSessionManager::new();
        mgr.set_queue(vec![entry("a")], 0, "music".into(), true);
        mgr.set_autoplay(true);
        match mgr.advance_next(false) {
            AdvanceOutcome::NeedsAutoplayRadio { seed_url } => {
                assert!(seed_url.ends_with("v=a"));
            }
            other => panic!("expected NeedsAutoplayRadio, got {other:?}"),
        }
        let (next_entry, snap) = mgr
            .append_autoplay_items_and_advance(vec![entry("r1"), entry("r2")])
            .expect("autoplay advance");
        assert_eq!(next_entry.title, "Track r1");
        assert_eq!(snap.index, 1);

        let after_add = mgr.add_items(vec![entry("urgent")], true);
        assert_eq!(after_add.queue[2].title, "Track urgent");
    }

    #[test]
    fn persisted_session_roundtrip_and_empty_guard() {
        let tmp = std::env::temp_dir().join(format!(
            "playzi_session_persist_{}.db",
            uuid::Uuid::new_v4()
        ));
        let db = PlayziDb::open(&tmp).expect("open temp db");

        let mgr = PlaybackSessionManager::new();
        // Empty queue must not write anything
        assert!(!mgr.save_persisted(&db, DEFAULT_PROFILE_ID).unwrap());
        assert!(PlaybackSessionManager::load_persisted(&db, DEFAULT_PROFILE_ID).is_none());

        mgr.set_queue(vec![entry("a"), entry("b"), entry("c")], 1, "video".into(), false);
        mgr.set_repeat(RepeatMode::All);
        mgr.update_progress(720.5, 1800.0, 1.25);
        assert!(mgr.save_persisted(&db, DEFAULT_PROFILE_ID).unwrap());

        // Clearing in-memory queue and calling save_persisted must NOT overwrite stored snapshot
        let empty_mgr = PlaybackSessionManager::new();
        assert!(!empty_mgr.save_persisted(&db, DEFAULT_PROFILE_ID).unwrap());

        let loaded = PlaybackSessionManager::load_persisted(&db, DEFAULT_PROFILE_ID)
            .expect("persisted snapshot should load");
        assert_eq!(loaded.schema_version, PERSISTED_SESSION_SCHEMA_VERSION);
        assert_eq!(loaded.profile_id, DEFAULT_PROFILE_ID);
        assert_eq!(loaded.queue.len(), 3);
        assert_eq!(loaded.index, 1);
        assert_eq!(loaded.current.as_ref().unwrap().title, "Track b");
        assert!((loaded.position_secs - 720.5).abs() < 0.01);
        assert!((loaded.duration_secs - 1800.0).abs() < 0.01);
        assert!((loaded.playback_rate - 1.25).abs() < 0.01);
        assert_eq!(loaded.repeat, RepeatMode::All);

        // Corrupted JSON falls back cleanly to None
        db.set_kv_json(&session_kv_key(DEFAULT_PROFILE_ID), "{broken-json")
            .unwrap();
        assert!(PlaybackSessionManager::load_persisted(&db, DEFAULT_PROFILE_ID).is_none());

        // Clear removes key cleanly
        assert!(mgr.save_persisted(&db, DEFAULT_PROFILE_ID).unwrap());
        PlaybackSessionManager::clear_persisted(&db, DEFAULT_PROFILE_ID).unwrap();
        assert!(PlaybackSessionManager::load_persisted(&db, DEFAULT_PROFILE_ID).is_none());

        let _ = std::fs::remove_file(&tmp);
    }
}
