use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use chrono::{DateTime, Duration, Local, NaiveDate, NaiveDateTime, Timelike};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::{CoreError, Result};
use crate::state::AppState;
use crate::youtube::extract_video_id;

#[path = "content.rs"]
pub mod content;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FtsTrackHit {
    pub id: String,
    pub video_id: String,
    pub title: String,
    pub channel: String,
    pub duration_secs: Option<f64>,
    pub thumb_url: String,
    pub url: String,
    pub source: String,
    pub local_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayEventInput {
    #[serde(default)]
    pub track_id: String,
    #[serde(default)]
    pub video_id: String,
    pub title: String,
    #[serde(default)]
    pub channel: String,
    #[serde(default)]
    pub thumb_url: String,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub listened_secs: f64,
    #[serde(default)]
    pub duration_secs: f64,
    #[serde(default)]
    pub completed: bool,
    #[serde(default)]
    pub source_context: String,
    #[serde(default)]
    pub played_at: Option<String>,
    #[serde(default)]
    pub end_reason: Option<String>,
    #[serde(default)]
    pub profile_id: Option<String>,
}

/// Normalizes a playback `end_reason` into the persisted Phase 4 vocabulary.
pub fn normalize_end_reason(raw: Option<&str>) -> &'static str {
    match raw
        .map(str::trim)
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("natural") => "natural",
        Some("skip") => "skip",
        Some("network_error") => "network_error",
        Some("app_close") => "app_close",
        Some("device_change") => "device_change",
        _ => "unknown",
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredPlayEventRow {
    pub id: i64,
    pub track_id: String,
    pub video_id: String,
    pub title: String,
    pub channel: String,
    pub thumb_url: String,
    pub url: String,
    pub played_at: String,
    pub listened_secs: f64,
    pub duration_secs: f64,
    pub completed: bool,
    pub source_context: String,
    pub end_reason: String,
    pub profile_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredTrackRow {
    pub id: String,
    pub video_id: String,
    pub title: String,
    pub channel: String,
    pub duration_secs: Option<f64>,
    pub thumb_url: String,
    pub url: String,
    pub source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RadioFeedbackRow {
    pub profile_id: String,
    pub item_key: String,
    pub artist_key: String,
    pub signal: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WeeklyRediscoveryRow {
    pub profile_id: String,
    pub week_key: String,
    pub items_json: String,
    pub generated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CompanionHabitSettingsRow {
    pub profile_id: String,
    pub learning_enabled: bool,
    pub style_adaptation_enabled: bool,
    pub personalized_greeting_enabled: bool,
    pub reset_at: Option<String>,
    pub updated_at: String,
}

impl Default for CompanionHabitSettingsRow {
    fn default() -> Self {
        Self {
            profile_id: "default".to_string(),
            learning_enabled: true,
            style_adaptation_enabled: true,
            personalized_greeting_enabled: true,
            reset_at: None,
            updated_at: String::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CompanionInteractionStyleRow {
    pub profile_id: String,
    pub messages_analyzed: u64,
    pub warmth_score: f64,
    pub casualness_score: f64,
    pub playfulness_score: f64,
    pub conciseness_score: f64,
    pub emoji_affinity: f64,
    pub last_greeting_at: Option<String>,
    pub updated_at: String,
}

impl Default for CompanionInteractionStyleRow {
    fn default() -> Self {
        Self {
            profile_id: "default".to_string(),
            messages_analyzed: 0,
            warmth_score: 0.5,
            casualness_score: 0.5,
            playfulness_score: 0.4,
            conciseness_score: 0.5,
            emoji_affinity: 0.3,
            last_greeting_at: None,
            updated_at: String::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CompanionHabitMemoryRow {
    pub id: i64,
    pub profile_id: String,
    pub kind: String,
    pub key: String,
    pub summary: String,
    pub confidence: f64,
    pub evidence_count: u64,
    pub last_seen_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PairedDeviceRow {
    pub device_id: String,
    pub profile_id: String,
    pub name: String,
    pub role: String,
    pub token_hash: String,
    pub created_at: String,
    pub last_seen: String,
    pub revoked_at: Option<String>,
}

/// Normalizes a Connect v2 device role into the persisted vocabulary.
pub fn normalize_device_role(raw: &str) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "viewer" => "viewer",
        "contributor" => "contributor",
        _ => "controller",
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WrappedTrackStat {
    pub video_id: String,
    pub title: String,
    pub channel: String,
    pub thumb_url: String,
    pub url: String,
    pub plays: u64,
    pub total_secs: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WrappedArtistStat {
    pub artist: String,
    pub plays: u64,
    pub total_secs: f64,
    pub thumb_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WrappedStats {
    pub range: String,
    pub total_plays: u64,
    pub total_minutes: u64,
    pub unique_tracks: u64,
    pub unique_artists: u64,
    pub streak_days: u64,
    pub top_tracks: Vec<WrappedTrackStat>,
    pub top_artists: Vec<WrappedArtistStat>,
    pub hourly_distribution: Vec<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueuedScrobble {
    pub id: i64,
    pub provider: String,
    pub payload_json: String,
    pub attempts: i64,
    pub last_error: String,
    pub created_at: String,
}

#[derive(Clone)]
pub struct PlayziDb {
    path: PathBuf,
    conn: Arc<Mutex<Connection>>,
}

fn db_err(e: rusqlite::Error) -> CoreError {
    CoreError::External(format!("SQLite error: {e}"))
}

impl PlayziDb {
    pub fn open(path: impl AsRef<Path>) -> Result<Self> {
        let path = path.as_ref().to_path_buf();
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        let conn = Connection::open(&path).map_err(db_err)?;
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA foreign_keys = ON;
             PRAGMA busy_timeout = 5000;",
        )
        .map_err(db_err)?;

        let db = Self {
            path,
            conn: Arc::new(Mutex::new(conn)),
        };
        db.run_migrations()?;
        Ok(db)
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    fn run_migrations(&self) -> Result<()> {
        let mut conn = self.conn.lock().expect("sqlite lock poisoned");
        let tx = conn.transaction().map_err(db_err)?;
        tx.execute_batch(
            "CREATE TABLE IF NOT EXISTS schema_migrations (
                version INTEGER PRIMARY KEY,
                applied_at TEXT NOT NULL
            );",
        )
        .map_err(db_err)?;

        let current: i64 = tx
            .query_row(
                "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
                [],
                |row| row.get(0),
            )
            .map_err(db_err)?;

        if current < 1 {
            tx.execute_batch(
                "CREATE TABLE IF NOT EXISTS kv_state (
                    key TEXT PRIMARY KEY,
                    value_json TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS tracks (
                    rowid INTEGER PRIMARY KEY AUTOINCREMENT,
                    id TEXT UNIQUE NOT NULL,
                    video_id TEXT NOT NULL DEFAULT '',
                    title TEXT NOT NULL,
                    channel TEXT NOT NULL DEFAULT '',
                    duration_secs REAL,
                    thumb_url TEXT NOT NULL DEFAULT '',
                    url TEXT NOT NULL DEFAULT '',
                    source TEXT NOT NULL DEFAULT '',
                    local_path TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL
                );

                CREATE VIRTUAL TABLE IF NOT EXISTS tracks_fts USING fts5(
                    title,
                    channel,
                    content='tracks',
                    content_rowid='rowid'
                );

                CREATE TRIGGER IF NOT EXISTS tracks_ai AFTER INSERT ON tracks BEGIN
                    INSERT INTO tracks_fts(rowid, title, channel) VALUES (new.rowid, new.title, new.channel);
                END;

                CREATE TRIGGER IF NOT EXISTS tracks_ad AFTER DELETE ON tracks BEGIN
                    INSERT INTO tracks_fts(tracks_fts, rowid, title, channel) VALUES('delete', old.rowid, old.title, old.channel);
                END;

                CREATE TRIGGER IF NOT EXISTS tracks_au AFTER UPDATE ON tracks BEGIN
                    INSERT INTO tracks_fts(tracks_fts, rowid, title, channel) VALUES('delete', old.rowid, old.title, old.channel);
                    INSERT INTO tracks_fts(rowid, title, channel) VALUES (new.rowid, new.title, new.channel);
                END;

                CREATE TABLE IF NOT EXISTS play_events (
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

                CREATE INDEX IF NOT EXISTS idx_play_events_played_at ON play_events(played_at);
                CREATE INDEX IF NOT EXISTS idx_play_events_video_id ON play_events(video_id);

                CREATE TABLE IF NOT EXISTS playlists (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    source TEXT NOT NULL DEFAULT 'playzi',
                    external_url TEXT NOT NULL DEFAULT '',
                    external_id TEXT NOT NULL DEFAULT '',
                    import_mode TEXT NOT NULL DEFAULT 'local',
                    offline_sync INTEGER NOT NULL DEFAULT 0,
                    thumbnail TEXT NOT NULL DEFAULT '',
                    last_sync TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL DEFAULT ''
                );

                CREATE TABLE IF NOT EXISTS playlist_items (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    playlist_id TEXT NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
                    position INTEGER NOT NULL,
                    video_id TEXT NOT NULL DEFAULT '',
                    url TEXT NOT NULL DEFAULT '',
                    title TEXT NOT NULL DEFAULT '',
                    channel TEXT NOT NULL DEFAULT '',
                    payload_json TEXT NOT NULL
                );

                CREATE INDEX IF NOT EXISTS idx_playlist_items_pl ON playlist_items(playlist_id, position);

                CREATE TABLE IF NOT EXISTS scrobble_queue (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    provider TEXT NOT NULL,
                    payload_json TEXT NOT NULL,
                    attempts INTEGER NOT NULL DEFAULT 0,
                    last_error TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL
                );",
            )
            .map_err(db_err)?;

            let now = Local::now().format("%Y-%m-%d %H:%M:%S").to_string();
            tx.execute(
                "INSERT OR REPLACE INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
                params![1, now],
            )
            .map_err(db_err)?;
        }

        if current < 2 {
            tx.execute_batch("
                CREATE TABLE content_filters (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, profile_id TEXT NOT NULL DEFAULT 'default',
                    kind TEXT NOT NULL CHECK(kind IN ('channel_id','keyword','shorts')),
                    value TEXT NOT NULL, scopes_json TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
                    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
                );
                CREATE INDEX content_by_profile ON content_filters(profile_id);
                CREATE TABLE channel_preferences (
                    profile_id TEXT NOT NULL DEFAULT 'default', channel_id TEXT NOT NULL, quality TEXT,
                    audio_lang TEXT, subtitle_lang TEXT, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    PRIMARY KEY(profile_id,channel_id)
                );
                INSERT INTO schema_migrations(version,applied_at) VALUES(2,CURRENT_TIMESTAMP);
            ").map_err(db_err)?;
        }

        if current < 3 {
            tx.execute_batch("
                ALTER TABLE play_events ADD COLUMN end_reason TEXT NOT NULL DEFAULT 'unknown';
                ALTER TABLE play_events ADD COLUMN profile_id TEXT NOT NULL DEFAULT 'default';
                ALTER TABLE play_events ADD COLUMN duration_secs REAL NOT NULL DEFAULT 0;
                CREATE INDEX IF NOT EXISTS idx_play_events_profile_played ON play_events(profile_id, played_at);
                CREATE TABLE IF NOT EXISTS radio_feedback (
                    profile_id TEXT NOT NULL DEFAULT 'default',
                    item_key TEXT NOT NULL DEFAULT '',
                    artist_key TEXT NOT NULL DEFAULT '',
                    signal TEXT NOT NULL CHECK(signal IN ('more','less','exclude')),
                    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    PRIMARY KEY(profile_id, item_key, artist_key)
                );
                CREATE TABLE IF NOT EXISTS weekly_rediscovery (
                    profile_id TEXT NOT NULL DEFAULT 'default',
                    week_key TEXT NOT NULL,
                    items_json TEXT NOT NULL,
                    generated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    PRIMARY KEY(profile_id, week_key)
                );
                INSERT INTO schema_migrations(version, applied_at) VALUES(3, CURRENT_TIMESTAMP);
            ").map_err(db_err)?;
        }

        if current < 4 {
            tx.execute_batch("
                CREATE TABLE IF NOT EXISTS paired_devices (
                    device_id TEXT NOT NULL,
                    profile_id TEXT NOT NULL DEFAULT 'default',
                    name TEXT NOT NULL,
                    role TEXT NOT NULL CHECK(role IN ('viewer','contributor','controller')) DEFAULT 'controller',
                    token_hash TEXT NOT NULL,
                    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    last_seen TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    revoked_at TEXT,
                    PRIMARY KEY(profile_id, device_id)
                );
                CREATE INDEX IF NOT EXISTS idx_paired_devices_token_hash ON paired_devices(token_hash);
                INSERT INTO schema_migrations(version, applied_at) VALUES(4, CURRENT_TIMESTAMP);
            ").map_err(db_err)?;
        }

        if current < 5 {
            tx.execute_batch("
                CREATE TABLE IF NOT EXISTS companion_habit_settings (
                    profile_id TEXT PRIMARY KEY DEFAULT 'default',
                    learning_enabled INTEGER NOT NULL DEFAULT 1,
                    style_adaptation_enabled INTEGER NOT NULL DEFAULT 1,
                    personalized_greeting_enabled INTEGER NOT NULL DEFAULT 1,
                    reset_at TEXT,
                    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
                );
                CREATE TABLE IF NOT EXISTS companion_interaction_style (
                    profile_id TEXT PRIMARY KEY DEFAULT 'default',
                    messages_analyzed INTEGER NOT NULL DEFAULT 0,
                    warmth_score REAL NOT NULL DEFAULT 0.5,
                    casualness_score REAL NOT NULL DEFAULT 0.5,
                    playfulness_score REAL NOT NULL DEFAULT 0.4,
                    conciseness_score REAL NOT NULL DEFAULT 0.5,
                    emoji_affinity REAL NOT NULL DEFAULT 0.3,
                    last_greeting_at TEXT,
                    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
                );
                CREATE TABLE IF NOT EXISTS companion_habit_memories (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    profile_id TEXT NOT NULL DEFAULT 'default',
                    kind TEXT NOT NULL CHECK(kind IN ('topic','preference','routine','fact')),
                    key TEXT NOT NULL,
                    summary TEXT NOT NULL,
                    confidence REAL NOT NULL DEFAULT 0.5,
                    evidence_count INTEGER NOT NULL DEFAULT 1,
                    last_seen_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    UNIQUE(profile_id, kind, key)
                );
                CREATE INDEX IF NOT EXISTS idx_companion_habit_memories_profile
                    ON companion_habit_memories(profile_id, confidence DESC);
                INSERT INTO schema_migrations(version, applied_at) VALUES(5, CURRENT_TIMESTAMP);
            ").map_err(db_err)?;
        }

        tx.commit().map_err(db_err)?;
        Ok(())
    }

    pub fn get_kv_json(&self, key: &str) -> Result<Option<String>> {
        let conn = self.conn.lock().expect("sqlite lock poisoned");
        conn.query_row(
            "SELECT value_json FROM kv_state WHERE key = ?1",
            params![key],
            |row| row.get(0),
        )
        .optional()
        .map_err(db_err)
    }

    pub fn set_kv_json(&self, key: &str, value_json: &str) -> Result<()> {
        let now = Local::now().format("%Y-%m-%d %H:%M:%S").to_string();
        let conn = self.conn.lock().expect("sqlite lock poisoned");
        conn.execute(
            "INSERT INTO kv_state (key, value_json, updated_at)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
            params![key, value_json, now],
        )
        .map_err(db_err)?;
        Ok(())
    }

    pub fn delete_kv(&self, key: &str) -> Result<()> {
        let conn = self.conn.lock().expect("sqlite lock poisoned");
        conn.execute("DELETE FROM kv_state WHERE key = ?1", params![key])
            .map_err(db_err)?;
        Ok(())
    }

    pub fn upsert_paired_device(
        &self,
        profile_id: &str,
        device_id: &str,
        name: &str,
        role: &str,
        token_hash: &str,
    ) -> Result<PairedDeviceRow> {
        let profile_id = normalize_profile_id(profile_id);
        let role = normalize_device_role(role);
        let conn = self.conn.lock().expect("sqlite lock poisoned");
        conn.execute(
            "INSERT INTO paired_devices (device_id, profile_id, name, role, token_hash, created_at, last_seen, revoked_at)
             VALUES (?1, ?2, ?3, ?4, ?5, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, NULL)
             ON CONFLICT(profile_id, device_id) DO UPDATE SET
                name = excluded.name,
                role = excluded.role,
                token_hash = excluded.token_hash,
                last_seen = CURRENT_TIMESTAMP,
                revoked_at = NULL",
            params![device_id, profile_id, name, role, token_hash],
        )
        .map_err(db_err)?;
        drop(conn);
        self.get_paired_device(profile_id, device_id)?
            .ok_or_else(|| CoreError::External("No se pudo leer el dispositivo guardado".into()))
    }

    pub fn find_active_paired_device_by_token_hash(
        &self,
        profile_id: &str,
        token_hash: &str,
    ) -> Result<Option<PairedDeviceRow>> {
        let profile_id = normalize_profile_id(profile_id);
        let conn = self.conn.lock().expect("sqlite lock poisoned");
        conn.query_row(
            "SELECT device_id, profile_id, name, role, token_hash, created_at, last_seen, revoked_at
             FROM paired_devices
             WHERE profile_id = ?1 AND token_hash = ?2 AND revoked_at IS NULL",
            params![profile_id, token_hash],
            map_paired_device_row,
        )
        .optional()
        .map_err(db_err)
    }

    pub fn get_paired_device(
        &self,
        profile_id: &str,
        device_id: &str,
    ) -> Result<Option<PairedDeviceRow>> {
        let profile_id = normalize_profile_id(profile_id);
        let conn = self.conn.lock().expect("sqlite lock poisoned");
        conn.query_row(
            "SELECT device_id, profile_id, name, role, token_hash, created_at, last_seen, revoked_at
             FROM paired_devices
             WHERE profile_id = ?1 AND device_id = ?2",
            params![profile_id, device_id],
            map_paired_device_row,
        )
        .optional()
        .map_err(db_err)
    }

    pub fn list_paired_devices(&self, profile_id: &str) -> Result<Vec<PairedDeviceRow>> {
        let profile_id = normalize_profile_id(profile_id);
        let conn = self.conn.lock().expect("sqlite lock poisoned");
        let mut stmt = conn
            .prepare(
                "SELECT device_id, profile_id, name, role, token_hash, created_at, last_seen, revoked_at
                 FROM paired_devices
                 WHERE profile_id = ?1
                 ORDER BY (revoked_at IS NOT NULL) ASC, last_seen DESC, created_at DESC",
            )
            .map_err(db_err)?;
        let rows = stmt
            .query_map(params![profile_id], map_paired_device_row)
            .map_err(db_err)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(db_err)?);
        }
        Ok(out)
    }

    pub fn update_paired_device_role(
        &self,
        profile_id: &str,
        device_id: &str,
        role: &str,
    ) -> Result<Option<PairedDeviceRow>> {
        let profile_id = normalize_profile_id(profile_id);
        let role = normalize_device_role(role);
        let conn = self.conn.lock().expect("sqlite lock poisoned");
        let changed = conn
            .execute(
                "UPDATE paired_devices
                 SET role = ?3
                 WHERE profile_id = ?1 AND device_id = ?2",
                params![profile_id, device_id, role],
            )
            .map_err(db_err)?;
        drop(conn);
        if changed == 0 {
            return Ok(None);
        }
        self.get_paired_device(profile_id, device_id)
    }

    pub fn touch_paired_device_last_seen(&self, profile_id: &str, device_id: &str) -> Result<()> {
        let profile_id = normalize_profile_id(profile_id);
        let conn = self.conn.lock().expect("sqlite lock poisoned");
        conn.execute(
            "UPDATE paired_devices
             SET last_seen = CURRENT_TIMESTAMP
             WHERE profile_id = ?1 AND device_id = ?2",
            params![profile_id, device_id],
        )
        .map_err(db_err)?;
        Ok(())
    }

    pub fn revoke_paired_device(&self, profile_id: &str, device_id: &str) -> Result<bool> {
        let profile_id = normalize_profile_id(profile_id);
        let conn = self.conn.lock().expect("sqlite lock poisoned");
        let changed = conn
            .execute(
                "UPDATE paired_devices
                 SET revoked_at = CURRENT_TIMESTAMP
                 WHERE profile_id = ?1 AND device_id = ?2 AND revoked_at IS NULL",
                params![profile_id, device_id],
            )
            .map_err(db_err)?;
        Ok(changed > 0)
    }

    pub fn delete_paired_device(&self, profile_id: &str, device_id: &str) -> Result<bool> {
        let profile_id = normalize_profile_id(profile_id);
        let conn = self.conn.lock().expect("sqlite lock poisoned");
        let changed = conn
            .execute(
                "DELETE FROM paired_devices
                 WHERE profile_id = ?1 AND device_id = ?2",
                params![profile_id, device_id],
            )
            .map_err(db_err)?;
        Ok(changed > 0)
    }

    pub fn load_companion_habit_settings(&self, profile_id: &str) -> Result<CompanionHabitSettingsRow> {
        let profile_id = normalize_profile_id(profile_id);
        let conn = self.conn.lock().expect("sqlite lock poisoned");
        let row = conn
            .query_row(
                "SELECT profile_id, learning_enabled, style_adaptation_enabled, personalized_greeting_enabled, reset_at, updated_at
                 FROM companion_habit_settings WHERE profile_id = ?1",
                params![profile_id],
                |r| {
                    Ok(CompanionHabitSettingsRow {
                        profile_id: r.get(0)?,
                        learning_enabled: r.get::<_, i64>(1)? != 0,
                        style_adaptation_enabled: r.get::<_, i64>(2)? != 0,
                        personalized_greeting_enabled: r.get::<_, i64>(3)? != 0,
                        reset_at: r.get(4)?,
                        updated_at: r.get(5)?,
                    })
                },
            )
            .optional()
            .map_err(db_err)?;
        Ok(row.unwrap_or_else(|| CompanionHabitSettingsRow {
            profile_id: profile_id.to_string(),
            ..Default::default()
        }))
    }

    pub fn save_companion_habit_settings(&self, row: &CompanionHabitSettingsRow) -> Result<()> {
        let profile_id = normalize_profile_id(&row.profile_id);
        let now = Local::now().format("%Y-%m-%d %H:%M:%S").to_string();
        let conn = self.conn.lock().expect("sqlite lock poisoned");
        conn.execute(
            "INSERT INTO companion_habit_settings
                (profile_id, learning_enabled, style_adaptation_enabled, personalized_greeting_enabled, reset_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(profile_id) DO UPDATE SET
                learning_enabled = excluded.learning_enabled,
                style_adaptation_enabled = excluded.style_adaptation_enabled,
                personalized_greeting_enabled = excluded.personalized_greeting_enabled,
                reset_at = excluded.reset_at,
                updated_at = excluded.updated_at",
            params![
                profile_id,
                if row.learning_enabled { 1 } else { 0 },
                if row.style_adaptation_enabled { 1 } else { 0 },
                if row.personalized_greeting_enabled { 1 } else { 0 },
                row.reset_at,
                now
            ],
        )
        .map_err(db_err)?;
        Ok(())
    }

    pub fn load_interaction_style(&self, profile_id: &str) -> Result<CompanionInteractionStyleRow> {
        let profile_id = normalize_profile_id(profile_id);
        let conn = self.conn.lock().expect("sqlite lock poisoned");
        let row = conn
            .query_row(
                "SELECT profile_id, messages_analyzed, warmth_score, casualness_score, playfulness_score, conciseness_score, emoji_affinity, last_greeting_at, updated_at
                 FROM companion_interaction_style WHERE profile_id = ?1",
                params![profile_id],
                |r| {
                    Ok(CompanionInteractionStyleRow {
                        profile_id: r.get(0)?,
                        messages_analyzed: r.get::<_, i64>(1)?.max(0) as u64,
                        warmth_score: r.get(2)?,
                        casualness_score: r.get(3)?,
                        playfulness_score: r.get(4)?,
                        conciseness_score: r.get(5)?,
                        emoji_affinity: r.get(6)?,
                        last_greeting_at: r.get(7)?,
                        updated_at: r.get(8)?,
                    })
                },
            )
            .optional()
            .map_err(db_err)?;
        Ok(row.unwrap_or_else(|| CompanionInteractionStyleRow {
            profile_id: profile_id.to_string(),
            ..Default::default()
        }))
    }

    pub fn save_interaction_style(&self, row: &CompanionInteractionStyleRow) -> Result<()> {
        let profile_id = normalize_profile_id(&row.profile_id);
        let now = Local::now().format("%Y-%m-%d %H:%M:%S").to_string();
        let conn = self.conn.lock().expect("sqlite lock poisoned");
        conn.execute(
            "INSERT INTO companion_interaction_style
                (profile_id, messages_analyzed, warmth_score, casualness_score, playfulness_score, conciseness_score, emoji_affinity, last_greeting_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
             ON CONFLICT(profile_id) DO UPDATE SET
                messages_analyzed = excluded.messages_analyzed,
                warmth_score = excluded.warmth_score,
                casualness_score = excluded.casualness_score,
                playfulness_score = excluded.playfulness_score,
                conciseness_score = excluded.conciseness_score,
                emoji_affinity = excluded.emoji_affinity,
                last_greeting_at = excluded.last_greeting_at,
                updated_at = excluded.updated_at",
            params![
                profile_id,
                row.messages_analyzed as i64,
                row.warmth_score.clamp(0.0, 1.0),
                row.casualness_score.clamp(0.0, 1.0),
                row.playfulness_score.clamp(0.0, 1.0),
                row.conciseness_score.clamp(0.0, 1.0),
                row.emoji_affinity.clamp(0.0, 1.0),
                row.last_greeting_at,
                now
            ],
        )
        .map_err(db_err)?;
        Ok(())
    }

    pub fn touch_last_greeting_at(&self, profile_id: &str) -> Result<()> {
        let mut style = self.load_interaction_style(profile_id)?;
        style.last_greeting_at = Some(Local::now().format("%Y-%m-%d %H:%M:%S").to_string());
        self.save_interaction_style(&style)
    }

    pub fn list_companion_habit_memories(&self, profile_id: &str, limit: usize) -> Result<Vec<CompanionHabitMemoryRow>> {
        let profile_id = normalize_profile_id(profile_id);
        let conn = self.conn.lock().expect("sqlite lock poisoned");
        let mut stmt = conn
            .prepare(
                "SELECT id, profile_id, kind, key, summary, confidence, evidence_count, last_seen_at
                 FROM companion_habit_memories
                 WHERE profile_id = ?1
                 ORDER BY confidence DESC, last_seen_at DESC
                 LIMIT ?2",
            )
            .map_err(db_err)?;
        let rows = stmt
            .query_map(params![profile_id, limit.max(1) as i64], |r| {
                Ok(CompanionHabitMemoryRow {
                    id: r.get(0)?,
                    profile_id: r.get(1)?,
                    kind: r.get(2)?,
                    key: r.get(3)?,
                    summary: r.get(4)?,
                    confidence: r.get(5)?,
                    evidence_count: r.get::<_, i64>(6)?.max(0) as u64,
                    last_seen_at: r.get(7)?,
                })
            })
            .map_err(db_err)?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(db_err)?);
        }
        Ok(out)
    }

    pub fn upsert_companion_habit_memory(
        &self,
        profile_id: &str,
        kind: &str,
        key: &str,
        summary: &str,
        confidence: f64,
    ) -> Result<()> {
        let profile_id = normalize_profile_id(profile_id);
        let norm_kind = match kind.trim().to_ascii_lowercase().as_str() {
            "topic" | "preference" | "routine" | "fact" => kind.trim().to_ascii_lowercase(),
            _ => "fact".to_string(),
        };
        let now = Local::now().format("%Y-%m-%d %H:%M:%S").to_string();
        let conn = self.conn.lock().expect("sqlite lock poisoned");
        conn.execute(
            "INSERT INTO companion_habit_memories
                (profile_id, kind, key, summary, confidence, evidence_count, last_seen_at)
             VALUES (?1, ?2, ?3, ?4, ?5, 1, ?6)
             ON CONFLICT(profile_id, kind, key) DO UPDATE SET
                summary = excluded.summary,
                confidence = MIN(1.0, MAX(companion_habit_memories.confidence, excluded.confidence)),
                evidence_count = companion_habit_memories.evidence_count + 1,
                last_seen_at = excluded.last_seen_at",
            params![
                profile_id,
                norm_kind,
                key.trim(),
                summary.trim(),
                confidence.clamp(0.0, 1.0),
                now
            ],
        )
        .map_err(db_err)?;
        Ok(())
    }

    pub fn delete_companion_habit_memory(&self, profile_id: &str, memory_id: i64) -> Result<bool> {
        let profile_id = normalize_profile_id(profile_id);
        let conn = self.conn.lock().expect("sqlite lock poisoned");
        let affected = conn
            .execute(
                "DELETE FROM companion_habit_memories WHERE profile_id = ?1 AND id = ?2",
                params![profile_id, memory_id],
            )
            .map_err(db_err)?;
        Ok(affected > 0)
    }

    pub fn reset_companion_learning(&self, profile_id: &str) -> Result<CompanionHabitSettingsRow> {
        let profile_id = normalize_profile_id(profile_id);
        let now = Local::now().format("%Y-%m-%d %H:%M:%S").to_string();
        let mut settings = self.load_companion_habit_settings(profile_id)?;
        settings.reset_at = Some(now);
        {
            let conn = self.conn.lock().expect("sqlite lock poisoned");
            conn.execute(
                "DELETE FROM companion_interaction_style WHERE profile_id = ?1",
                params![profile_id],
            )
            .map_err(db_err)?;
            conn.execute(
                "DELETE FROM companion_habit_memories WHERE profile_id = ?1",
                params![profile_id],
            )
            .map_err(db_err)?;
        }
        self.save_companion_habit_settings(&settings)?;
        Ok(settings)
    }

    pub fn load_playlist_names_map(&self) -> Result<HashMap<String, String>> {
        let conn = self.conn.lock().expect("sqlite lock poisoned");
        let mut stmt = conn
            .prepare("SELECT id, name FROM playlists")
            .map_err(db_err)?;
        let rows = stmt
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
            .map_err(db_err)?;
        let mut map = HashMap::new();
        for r in rows {
            let (id, name) = r.map_err(db_err)?;
            if !id.trim().is_empty() && !name.trim().is_empty() {
                map.insert(id, name);
            }
        }
        Ok(map)
    }

    pub fn load_playlist_track_membership(&self) -> Result<Vec<(String, String, Vec<String>)>> {
        let conn = self.conn.lock().expect("sqlite lock poisoned");
        let mut stmt = conn
            .prepare(
                "SELECT p.id, p.name, pi.video_id, pi.url
                 FROM playlists p
                 INNER JOIN playlist_items pi ON pi.playlist_id = p.id
                 ORDER BY p.id, pi.position",
            )
            .map_err(db_err)?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                ))
            })
            .map_err(db_err)?;
        let mut by_id: HashMap<String, (String, Vec<String>)> = HashMap::new();
        let mut order: Vec<String> = Vec::new();
        for r in rows {
            let (id, name, video_id, url) = r.map_err(db_err)?;
            let id_t = id.trim();
            let name_t = name.trim();
            if id_t.is_empty() || name_t.is_empty() {
                continue;
            }
            let key = if !video_id.trim().is_empty() {
                video_id.trim().to_string()
            } else if !url.trim().is_empty() {
                url.trim().to_string()
            } else {
                continue;
            };
            if !by_id.contains_key(id_t) {
                order.push(id_t.to_string());
                by_id.insert(id_t.to_string(), (name_t.to_string(), Vec::new()));
            }
            if let Some((_, keys)) = by_id.get_mut(id_t) {
                if !keys.contains(&key) {
                    keys.push(key);
                }
            }
        }
        Ok(order
            .into_iter()
            .filter_map(|id| {
                let (name, keys) = by_id.remove(&id)?;
                if keys.is_empty() {
                    None
                } else {
                    Some((id, name, keys))
                }
            })
            .collect())
    }

    pub fn load_app_state(&self) -> Result<Option<AppState>> {
        let conn = self.conn.lock().expect("sqlite lock poisoned");
        let raw: Option<String> = conn
            .query_row(
                "SELECT value_json FROM kv_state WHERE key = 'app_state'",
                [],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_err)?;

        match raw {
            Some(json_str) => {
                let state = serde_json::from_str::<AppState>(&json_str)?;
                Ok(Some(state))
            }
            None => Ok(None),
        }
    }

    /// Saves `AppState` into `kv_state` and keeps normalized `tracks` (with FTS5) and `playlists`
    /// synchronized inside a single atomic transaction.
    pub fn save_app_state(&self, state: &AppState, seed_play_events: bool) -> Result<()> {
        let json_str = serde_json::to_string(state)?;
        let now = Local::now().format("%Y-%m-%d %H:%M:%S").to_string();

        let mut conn = self.conn.lock().expect("sqlite lock poisoned");
        let tx = conn.transaction().map_err(db_err)?;

        tx.execute(
            "INSERT INTO kv_state (key, value_json, updated_at)
             VALUES ('app_state', ?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
            params![json_str, now],
        )
        .map_err(db_err)?;

        sync_normalized_playlists(&tx, &state.playlists)?;
        sync_normalized_tracks(&tx, state, &now)?;

        if seed_play_events {
            let existing_events: i64 = tx
                .query_row("SELECT COUNT(*) FROM play_events", [], |row| row.get(0))
                .map_err(db_err)?;
            if existing_events == 0 {
                seed_play_events_from_history(&tx, &state.history, &now)?;
            }
        }

        tx.commit().map_err(db_err)?;
        Ok(())
    }

    pub fn search_tracks_fts(&self, query: &str, limit: usize) -> Result<Vec<FtsTrackHit>> {
        let fts_query = build_fts_query(query);
        if fts_query.is_empty() {
            return Ok(Vec::new());
        }
        let limit = limit.clamp(1, 100) as i64;
        let conn = self.conn.lock().expect("sqlite lock poisoned");
        let mut stmt = conn
            .prepare(
                "SELECT t.id, t.video_id, t.title, t.channel, t.duration_secs, t.thumb_url, t.url, t.source, t.local_path
                 FROM tracks_fts f
                 JOIN tracks t ON t.rowid = f.rowid
                 WHERE tracks_fts MATCH ?1
                 ORDER BY bm25(tracks_fts)
                 LIMIT ?2",
            )
            .map_err(db_err)?;

        let rows = stmt
            .query_map(params![fts_query, limit], |row| {
                Ok(FtsTrackHit {
                    id: row.get(0)?,
                    video_id: row.get(1)?,
                    title: row.get(2)?,
                    channel: row.get(3)?,
                    duration_secs: row.get(4)?,
                    thumb_url: row.get(5)?,
                    url: row.get(6)?,
                    source: row.get(7)?,
                    local_path: row.get(8)?,
                })
            })
            .map_err(db_err)?;

        let mut hits = Vec::new();
        for row in rows {
            hits.push(row.map_err(db_err)?);
        }
        Ok(hits)
    }

    pub fn record_play_event(&self, input: &PlayEventInput) -> Result<i64> {
        let title = input.title.trim();
        if title.is_empty() {
            return Err(CoreError::Validation("Play event title is required".into()));
        }
        let video_id = if !input.video_id.trim().is_empty() {
            input.video_id.trim().to_string()
        } else {
            extract_video_id(&input.url).unwrap_or_default()
        };
        let track_id = if !input.track_id.trim().is_empty() {
            input.track_id.trim().to_string()
        } else if !video_id.is_empty() {
            video_id.clone()
        } else {
            format!("title:{}", title.to_lowercase())
        };
        let played_at = input
            .played_at
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .unwrap_or_else(|| Local::now().format("%Y-%m-%d %H:%M:%S").to_string());
        let listened = input.listened_secs.max(0.0);
        let duration = input.duration_secs.max(0.0);
        let end_reason = normalize_end_reason(input.end_reason.as_deref());
        let profile_id = input
            .profile_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(crate::playback_session::DEFAULT_PROFILE_ID);

        let conn = self.conn.lock().expect("sqlite lock poisoned");
        conn.execute(
            "INSERT INTO play_events (track_id, video_id, title, channel, thumb_url, url, played_at, listened_secs, duration_secs, completed, source_context, end_reason, profile_id)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
            params![
                track_id,
                video_id,
                title,
                input.channel.trim(),
                input.thumb_url.trim(),
                input.url.trim(),
                played_at,
                listened,
                duration,
                if input.completed { 1 } else { 0 },
                input.source_context.trim(),
                end_reason,
                profile_id,
            ],
        )
        .map_err(db_err)?;
        Ok(conn.last_insert_rowid())
    }

    pub fn load_play_events_for_profile(&self, profile_id: &str) -> Result<Vec<StoredPlayEventRow>> {
        let profile = normalize_profile_id(profile_id);
        let conn = self.conn.lock().expect("sqlite lock poisoned");
        let mut stmt = conn
            .prepare(
                "SELECT id, track_id, video_id, title, channel, thumb_url, url, played_at, listened_secs, duration_secs, completed, source_context, end_reason, profile_id
                 FROM play_events
                 WHERE profile_id = ?1
                 ORDER BY id ASC",
            )
            .map_err(db_err)?;
        let rows = stmt
            .query_map(params![profile], |r| {
                Ok(StoredPlayEventRow {
                    id: r.get(0)?,
                    track_id: r.get(1)?,
                    video_id: r.get(2)?,
                    title: r.get(3)?,
                    channel: r.get(4)?,
                    thumb_url: r.get(5)?,
                    url: r.get(6)?,
                    played_at: r.get(7)?,
                    listened_secs: r.get(8)?,
                    duration_secs: r.get(9)?,
                    completed: r.get::<_, i64>(10)? != 0,
                    source_context: r.get(11)?,
                    end_reason: r.get(12)?,
                    profile_id: r.get(13)?,
                })
            })
            .map_err(db_err)?;
        rows.collect::<std::result::Result<Vec<_>, _>>().map_err(db_err)
    }

    pub fn load_tracks_for_radio(&self) -> Result<Vec<StoredTrackRow>> {
        let conn = self.conn.lock().expect("sqlite lock poisoned");
        let mut stmt = conn
            .prepare(
                "SELECT id, video_id, title, channel, duration_secs, thumb_url, url, source
                 FROM tracks
                 ORDER BY rowid ASC",
            )
            .map_err(db_err)?;
        let rows = stmt
            .query_map([], |r| {
                Ok(StoredTrackRow {
                    id: r.get(0)?,
                    video_id: r.get(1)?,
                    title: r.get(2)?,
                    channel: r.get(3)?,
                    duration_secs: r.get(4)?,
                    thumb_url: r.get(5)?,
                    url: r.get(6)?,
                    source: r.get(7)?,
                })
            })
            .map_err(db_err)?;
        rows.collect::<std::result::Result<Vec<_>, _>>().map_err(db_err)
    }

    pub fn load_radio_feedback(&self, profile_id: &str) -> Result<Vec<RadioFeedbackRow>> {
        let profile = normalize_profile_id(profile_id);
        let conn = self.conn.lock().expect("sqlite lock poisoned");
        let mut stmt = conn
            .prepare(
                "SELECT profile_id, item_key, artist_key, signal, updated_at
                 FROM radio_feedback
                 WHERE profile_id = ?1
                 ORDER BY item_key ASC, artist_key ASC",
            )
            .map_err(db_err)?;
        let rows = stmt
            .query_map(params![profile], |r| {
                Ok(RadioFeedbackRow {
                    profile_id: r.get(0)?,
                    item_key: r.get(1)?,
                    artist_key: r.get(2)?,
                    signal: r.get(3)?,
                    updated_at: r.get(4)?,
                })
            })
            .map_err(db_err)?;
        rows.collect::<std::result::Result<Vec<_>, _>>().map_err(db_err)
    }

    pub fn upsert_radio_feedback(
        &self,
        profile_id: &str,
        item_key: &str,
        artist_key: &str,
        signal: &str,
        updated_at: &str,
    ) -> Result<()> {
        if !matches!(signal, "more" | "less" | "exclude") {
            return Err(CoreError::Validation(format!("Invalid radio signal: {signal}")));
        }
        let profile = normalize_profile_id(profile_id);
        let conn = self.conn.lock().expect("sqlite lock poisoned");
        conn.execute(
            "INSERT INTO radio_feedback (profile_id, item_key, artist_key, signal, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(profile_id, item_key, artist_key)
             DO UPDATE SET signal = excluded.signal, updated_at = excluded.updated_at",
            params![profile, item_key, artist_key, signal, updated_at],
        )
        .map_err(db_err)?;
        Ok(())
    }

    pub fn delete_radio_feedback(
        &self,
        profile_id: &str,
        item_key: &str,
        artist_key: &str,
    ) -> Result<()> {
        let profile = normalize_profile_id(profile_id);
        let conn = self.conn.lock().expect("sqlite lock poisoned");
        conn.execute(
            "DELETE FROM radio_feedback WHERE profile_id = ?1 AND item_key = ?2 AND artist_key = ?3",
            params![profile, item_key, artist_key],
        )
        .map_err(db_err)?;
        Ok(())
    }

    pub fn clear_radio_feedback(&self, profile_id: &str) -> Result<()> {
        let profile = normalize_profile_id(profile_id);
        let conn = self.conn.lock().expect("sqlite lock poisoned");
        conn.execute(
            "DELETE FROM radio_feedback WHERE profile_id = ?1",
            params![profile],
        )
        .map_err(db_err)?;
        Ok(())
    }

    pub fn load_weekly_rediscovery(
        &self,
        profile_id: &str,
        week_key: &str,
    ) -> Result<Option<WeeklyRediscoveryRow>> {
        let profile = normalize_profile_id(profile_id);
        let conn = self.conn.lock().expect("sqlite lock poisoned");
        conn.query_row(
            "SELECT profile_id, week_key, items_json, generated_at
             FROM weekly_rediscovery
             WHERE profile_id = ?1 AND week_key = ?2",
            params![profile, week_key],
            |r| {
                Ok(WeeklyRediscoveryRow {
                    profile_id: r.get(0)?,
                    week_key: r.get(1)?,
                    items_json: r.get(2)?,
                    generated_at: r.get(3)?,
                })
            },
        )
        .optional()
        .map_err(db_err)
    }

    pub fn save_weekly_rediscovery(
        &self,
        profile_id: &str,
        week_key: &str,
        items_json: &str,
        generated_at: &str,
    ) -> Result<()> {
        let profile = normalize_profile_id(profile_id);
        let conn = self.conn.lock().expect("sqlite lock poisoned");
        conn.execute(
            "INSERT INTO weekly_rediscovery (profile_id, week_key, items_json, generated_at)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(profile_id, week_key)
             DO UPDATE SET items_json = excluded.items_json, generated_at = excluded.generated_at",
            params![profile, week_key, items_json, generated_at],
        )
        .map_err(db_err)?;
        Ok(())
    }

    pub fn query_wrapped(&self, range: &str) -> Result<WrappedStats> {
        let norm_range = match range.trim().to_ascii_lowercase().as_str() {
            "7d" => "7d",
            "30d" => "30d",
            "year" | "365d" => "year",
            _ => "all",
        };
        let cutoff: Option<String> = match norm_range {
            "7d" => Some((Local::now() - Duration::days(7)).format("%Y-%m-%d %H:%M:%S").to_string()),
            "30d" => Some((Local::now() - Duration::days(30)).format("%Y-%m-%d %H:%M:%S").to_string()),
            "year" => Some((Local::now() - Duration::days(365)).format("%Y-%m-%d %H:%M:%S").to_string()),
            _ => None,
        };

        let conn = self.conn.lock().expect("sqlite lock poisoned");
        let mut rows_data: Vec<(String, String, String, String, String, String, f64)> = Vec::new();

        if let Some(ref since) = cutoff {
            let mut stmt = conn
                .prepare(
                    "SELECT video_id, title, channel, thumb_url, url, played_at, listened_secs
                     FROM play_events
                     WHERE played_at >= ?1
                     ORDER BY played_at DESC",
                )
                .map_err(db_err)?;
            let mapped = stmt
                .query_map(params![since], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, String>(3)?,
                        row.get::<_, String>(4)?,
                        row.get::<_, String>(5)?,
                        row.get::<_, f64>(6)?,
                    ))
                })
                .map_err(db_err)?;
            for r in mapped {
                rows_data.push(r.map_err(db_err)?);
            }
        } else {
            let mut stmt = conn
                .prepare(
                    "SELECT video_id, title, channel, thumb_url, url, played_at, listened_secs
                     FROM play_events
                     ORDER BY played_at DESC",
                )
                .map_err(db_err)?;
            let mapped = stmt
                .query_map([], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, String>(3)?,
                        row.get::<_, String>(4)?,
                        row.get::<_, String>(5)?,
                        row.get::<_, f64>(6)?,
                    ))
                })
                .map_err(db_err)?;
            for r in mapped {
                rows_data.push(r.map_err(db_err)?);
            }
        }

        let mut total_plays = 0u64;
        let mut total_secs = 0.0f64;
        let mut hourly = vec![0u64; 24];
        let mut active_days: BTreeSet<NaiveDate> = BTreeSet::new();
        let mut track_map: HashMap<String, WrappedTrackStat> = HashMap::new();
        let mut artist_map: HashMap<String, WrappedArtistStat> = HashMap::new();

        for (video_id, title, channel, thumb_url, url, played_at, listened_secs) in rows_data {
            total_plays += 1;
            let effective_secs = if listened_secs > 0.0 { listened_secs } else { 180.0 };
            total_secs += effective_secs;

            if let Some(dt) = parse_timestamp(&played_at) {
                let h = dt.hour() as usize;
                if h < 24 {
                    hourly[h] += 1;
                }
                active_days.insert(dt.date());
            }

            let track_key = if !video_id.is_empty() {
                video_id.clone()
            } else {
                format!("{}::{}", title.to_lowercase(), channel.to_lowercase())
            };
            let entry = track_map.entry(track_key).or_insert_with(|| WrappedTrackStat {
                video_id: video_id.clone(),
                title: title.clone(),
                channel: channel.clone(),
                thumb_url: thumb_url.clone(),
                url: url.clone(),
                plays: 0,
                total_secs: 0.0,
            });
            entry.plays += 1;
            entry.total_secs += effective_secs;
            if entry.thumb_url.is_empty() && !thumb_url.is_empty() {
                entry.thumb_url = thumb_url.clone();
            }
            if entry.url.is_empty() && !url.is_empty() {
                entry.url = url.clone();
            }

            let artist_name = if !channel.trim().is_empty() {
                channel.trim().to_string()
            } else {
                "Artista desconocido".to_string()
            };
            let artist_key = artist_name.to_lowercase();
            let a_entry = artist_map.entry(artist_key).or_insert_with(|| WrappedArtistStat {
                artist: artist_name,
                plays: 0,
                total_secs: 0.0,
                thumb_url: thumb_url.clone(),
            });
            a_entry.plays += 1;
            a_entry.total_secs += effective_secs;
            if a_entry.thumb_url.is_empty() && !thumb_url.is_empty() {
                a_entry.thumb_url = thumb_url;
            }
        }

        let unique_tracks = track_map.len() as u64;
        let unique_artists = artist_map.len() as u64;

        let mut top_tracks: Vec<WrappedTrackStat> = track_map.into_values().collect();
        top_tracks.sort_by(|a, b| {
            b.plays
                .cmp(&a.plays)
                .then_with(|| b.total_secs.total_cmp(&a.total_secs))
        });
        top_tracks.truncate(10);

        let mut top_artists: Vec<WrappedArtistStat> = artist_map.into_values().collect();
        top_artists.sort_by(|a, b| {
            b.plays
                .cmp(&a.plays)
                .then_with(|| b.total_secs.total_cmp(&a.total_secs))
        });
        top_artists.truncate(10);

        let streak_days = compute_streak_days(&active_days);

        Ok(WrappedStats {
            range: norm_range.to_string(),
            total_plays,
            total_minutes: (total_secs / 60.0).round() as u64,
            unique_tracks,
            unique_artists,
            streak_days,
            top_tracks,
            top_artists,
            hourly_distribution: hourly,
        })
    }

    pub fn enqueue_scrobble(&self, provider: &str, payload_json: &str) -> Result<i64> {
        let now = Local::now().format("%Y-%m-%d %H:%M:%S").to_string();
        let conn = self.conn.lock().expect("sqlite lock poisoned");
        conn.execute(
            "INSERT INTO scrobble_queue (provider, payload_json, attempts, last_error, created_at)
             VALUES (?1, ?2, 0, '', ?3)",
            params![provider, payload_json, now],
        )
        .map_err(db_err)?;
        Ok(conn.last_insert_rowid())
    }

    pub fn list_pending_scrobbles(&self, limit: usize) -> Result<Vec<QueuedScrobble>> {
        let limit = limit.clamp(1, 200) as i64;
        let conn = self.conn.lock().expect("sqlite lock poisoned");
        let mut stmt = conn
            .prepare(
                "SELECT id, provider, payload_json, attempts, last_error, created_at
                 FROM scrobble_queue
                 WHERE attempts < 10
                 ORDER BY id ASC
                 LIMIT ?1",
            )
            .map_err(db_err)?;
        let rows = stmt
            .query_map(params![limit], |row| {
                Ok(QueuedScrobble {
                    id: row.get(0)?,
                    provider: row.get(1)?,
                    payload_json: row.get(2)?,
                    attempts: row.get(3)?,
                    last_error: row.get(4)?,
                    created_at: row.get(5)?,
                })
            })
            .map_err(db_err)?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(db_err)?);
        }
        Ok(out)
    }

    pub fn pending_scrobble_count(&self) -> Result<usize> {
        let conn = self.conn.lock().expect("sqlite lock poisoned");
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM scrobble_queue WHERE attempts < 10", [], |r| r.get(0))
            .map_err(db_err)?;
        Ok(count.max(0) as usize)
    }

    pub fn delete_scrobble(&self, id: i64) -> Result<()> {
        let conn = self.conn.lock().expect("sqlite lock poisoned");
        conn.execute("DELETE FROM scrobble_queue WHERE id = ?1", params![id])
            .map_err(db_err)?;
        Ok(())
    }

    pub fn mark_scrobble_failed(&self, id: i64, err_msg: &str) -> Result<()> {
        let conn = self.conn.lock().expect("sqlite lock poisoned");
        conn.execute(
            "UPDATE scrobble_queue SET attempts = attempts + 1, last_error = ?2 WHERE id = ?1",
            params![id, err_msg],
        )
        .map_err(db_err)?;
        Ok(())
    }
}

fn sync_normalized_playlists(tx: &rusqlite::Transaction<'_>, playlists: &[Value]) -> Result<()> {
    tx.execute("DELETE FROM playlist_items", []).map_err(db_err)?;
    tx.execute("DELETE FROM playlists", []).map_err(db_err)?;

    let mut pl_stmt = tx
        .prepare(
            "INSERT OR REPLACE INTO playlists
             (id, name, source, external_url, external_id, import_mode, offline_sync, thumbnail, last_sync, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        )
        .map_err(db_err)?;

    let mut item_stmt = tx
        .prepare(
            "INSERT INTO playlist_items
             (playlist_id, position, video_id, url, title, channel, payload_json)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        )
        .map_err(db_err)?;

    for pl in playlists {
        let Some(id) = pl.get("id").and_then(Value::as_str).filter(|s| !s.is_empty()) else {
            continue;
        };
        let name = str_val(pl, "name");
        let source = str_val_or(pl, "source", "playzi");
        let external_url = str_val(pl, "externalUrl");
        let external_id = str_val(pl, "externalId");
        let import_mode = str_val_or(pl, "importMode", "local");
        let offline_sync = if pl.get("offlineSync").and_then(Value::as_bool).unwrap_or(false) {
            1i64
        } else {
            0i64
        };
        let thumbnail = str_val(pl, "thumbnail");
        let last_sync = str_val(pl, "lastSync");
        let created_at = str_val(pl, "createdAt");

        pl_stmt
            .execute(params![
                id,
                name,
                source,
                external_url,
                external_id,
                import_mode,
                offline_sync,
                thumbnail,
                last_sync,
                created_at
            ])
            .map_err(db_err)?;

        if let Some(items) = pl.get("items").and_then(Value::as_array) {
            for (idx, item) in items.iter().enumerate() {
                let url = str_val(item, "url");
                let video_id = item
                    .get("id")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string)
                    .or_else(|| extract_video_id(url))
                    .unwrap_or_default();
                let title = str_val(item, "title");
                let channel = item
                    .get("channel")
                    .or_else(|| item.get("sourceChannelName"))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let payload = serde_json::to_string(item)?;
                item_stmt
                    .execute(params![id, idx as i64, video_id, url, title, channel, payload])
                    .map_err(db_err)?;
            }
        }
    }
    Ok(())
}

fn sync_normalized_tracks(
    tx: &rusqlite::Transaction<'_>,
    state: &AppState,
    now: &str,
) -> Result<()> {
    let mut dedup: BTreeMap<String, (String, String, String, Option<f64>, String, String, String, String)> =
        BTreeMap::new();

    let mut collect_item = |item: &Value, default_source: &str| {
        let title = str_val(item, "title").trim();
        if title.is_empty() {
            return;
        }
        let url = str_val(item, "url").trim();
        let local_path = item
            .get("filePath")
            .or_else(|| item.get("path"))
            .or_else(|| item.get("localPath"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        let video_id = item
            .get("videoId")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .or_else(|| extract_video_id(url))
            .unwrap_or_default();
        let id = item
            .get("id")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .or_else(|| {
                if !video_id.is_empty() {
                    Some(format!("vid:{video_id}"))
                } else if !local_path.is_empty() {
                    Some(format!("path:{local_path}"))
                } else {
                    None
                }
            })
            .unwrap_or_else(|| format!("title:{}", title.to_lowercase()));
        let channel = item
            .get("channel")
            .or_else(|| item.get("artist"))
            .or_else(|| item.get("sourceChannelName"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        let duration = item.get("duration").and_then(Value::as_f64);
        let thumb_url = str_val(item, "thumbnail").trim().to_string();
        let source = str_val_or(item, "source", default_source).to_string();

        dedup.entry(id).or_insert((
            video_id,
            title.to_string(),
            channel,
            duration,
            thumb_url,
            url.to_string(),
            source,
            local_path.to_string(),
        ));
    };

    for item in &state.library {
        collect_item(item, "library");
    }
    for item in &state.downloads {
        collect_item(item, "download");
    }
    for pl in &state.playlists {
        if let Some(items) = pl.get("items").and_then(Value::as_array) {
            for item in items {
                collect_item(item, "playlist");
            }
        }
    }
    for item in &state.history {
        collect_item(item, "history");
    }

    tx.execute("DELETE FROM tracks", []).map_err(db_err)?;
    let mut stmt = tx
        .prepare(
            "INSERT INTO tracks (id, video_id, title, channel, duration_secs, thumb_url, url, source, local_path, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        )
        .map_err(db_err)?;

    for (id, (video_id, title, channel, duration, thumb_url, url, source, local_path)) in dedup {
        stmt.execute(params![
            id,
            video_id,
            title,
            channel,
            duration,
            thumb_url,
            url,
            source,
            local_path,
            now
        ])
        .map_err(db_err)?;
    }
    Ok(())
}

fn seed_play_events_from_history(
    tx: &rusqlite::Transaction<'_>,
    history: &[Value],
    fallback_now: &str,
) -> Result<()> {
    let mut stmt = tx
        .prepare(
            "INSERT INTO play_events (track_id, video_id, title, channel, thumb_url, url, played_at, listened_secs, completed, source_context)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 1, 'migrated_history')",
        )
        .map_err(db_err)?;

    for item in history {
        let action = str_val(item, "action");
        if !action.is_empty()
            && !action.eq_ignore_ascii_case("play")
            && !action.eq_ignore_ascii_case("reproducir")
            && !action.eq_ignore_ascii_case("stream")
        {
            continue;
        }
        let title = str_val(item, "title").trim();
        if title.is_empty() {
            continue;
        }
        let url = str_val(item, "url").trim();
        let video_id = extract_video_id(url).unwrap_or_default();
        let track_id = if !video_id.is_empty() {
            video_id.clone()
        } else {
            str_val_or(item, "id", title).to_string()
        };
        let channel = item
            .get("channel")
            .or_else(|| item.get("sourceChannelName"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        let thumb_url = str_val(item, "thumbnail").trim();
        let played_at = item
            .get("date")
            .or_else(|| item.get("createdAt"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(fallback_now);

        stmt.execute(params![
            track_id,
            video_id,
            title,
            channel,
            thumb_url,
            url,
            played_at,
            180.0f64
        ])
        .map_err(db_err)?;
    }
    Ok(())
}

fn build_fts_query(raw: &str) -> String {
    let tokens: Vec<String> = raw
        .split_whitespace()
        .map(|t| {
            t.chars()
                .filter(|c| c.is_alphanumeric() || *c == '_' || *c == '-')
                .collect::<String>()
        })
        .filter(|t| !t.is_empty())
        .map(|t| format!("\"{t}\"*"))
        .collect();
    tokens.join(" ")
}

pub(crate) fn parse_timestamp(raw: &str) -> Option<NaiveDateTime> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(dt) = NaiveDateTime::parse_from_str(trimmed, "%Y-%m-%d %H:%M:%S") {
        return Some(dt);
    }
    if let Ok(dt) = DateTime::parse_from_rfc3339(trimmed) {
        return Some(dt.with_timezone(&Local).naive_local());
    }
    if let Ok(d) = NaiveDate::parse_from_str(trimmed, "%Y-%m-%d") {
        return d.and_hms_opt(12, 0, 0);
    }
    None
}

fn compute_streak_days(days: &BTreeSet<NaiveDate>) -> u64 {
    if days.is_empty() {
        return 0;
    }
    let today = Local::now().date_naive();
    let mut cursor = if days.contains(&today) {
        today
    } else if days.contains(&(today - Duration::days(1))) {
        today - Duration::days(1)
    } else {
        return 0;
    };
    let mut streak = 0u64;
    while days.contains(&cursor) {
        streak += 1;
        cursor -= Duration::days(1);
    }
    streak
}

fn normalize_profile_id(raw: &str) -> &str {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        crate::playback_session::DEFAULT_PROFILE_ID
    } else {
        trimmed
    }
}

fn map_paired_device_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<PairedDeviceRow> {
    Ok(PairedDeviceRow {
        device_id: row.get(0)?,
        profile_id: row.get(1)?,
        name: row.get(2)?,
        role: row.get(3)?,
        token_hash: row.get(4)?,
        created_at: row.get(5)?,
        last_seen: row.get(6)?,
        revoked_at: row.get(7)?,
    })
}

fn str_val<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

fn str_val_or<'a>(v: &'a Value, key: &str, default: &'a str) -> &'a str {
    v.get(key)
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .unwrap_or(default)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use tempfile::TempDir;

    #[test]
    fn fts5_search_and_wrapped_and_scrobble_queue() {
        let dir = TempDir::new().unwrap();
        let db = PlayziDb::open(dir.path().join("playzi.db")).unwrap();

        let mut state = AppState::default();
        state.library.push(json!({
            "id": "lib-1",
            "title": "Daft Punk - Instant Crush",
            "channel": "Daft Punk",
            "url": "https://www.youtube.com/watch?v=a5uQMwRMHcs",
            "thumbnail": "https://i.ytimg.com/vi/a5uQMwRMHcs/hqdefault.jpg",
            "filePath": "C:/Music/instant_crush.opus"
        }));
        state.library.push(json!({
            "id": "lib-2",
            "title": "Nujabes - Feather",
            "channel": "Nujabes",
            "url": "https://www.youtube.com/watch?v=hQ5x8pHoSv0"
        }));
        db.save_app_state(&state, false).unwrap();

        let hits = db.search_tracks_fts("instant daft", 10).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].video_id, "a5uQMwRMHcs");
        assert_eq!(hits[0].local_path, "C:/Music/instant_crush.opus");

        let today = Local::now().format("%Y-%m-%d %H:%M:%S").to_string();
        let yesterday = (Local::now() - Duration::days(1))
            .format("%Y-%m-%d %H:%M:%S")
            .to_string();
        db.record_play_event(&PlayEventInput {
            track_id: "a5uQMwRMHcs".into(),
            video_id: "a5uQMwRMHcs".into(),
            title: "Instant Crush".into(),
            channel: "Daft Punk".into(),
            thumb_url: "https://i.ytimg.com/vi/a5uQMwRMHcs/hqdefault.jpg".into(),
            url: "https://www.youtube.com/watch?v=a5uQMwRMHcs".into(),
            listened_secs: 240.0,
            duration_secs: 337.0,
            completed: true,
            source_context: "music".into(),
            played_at: Some(today),
            end_reason: None,
            profile_id: None,
        })
        .unwrap();
        db.record_play_event(&PlayEventInput {
            track_id: "a5uQMwRMHcs".into(),
            video_id: "a5uQMwRMHcs".into(),
            title: "Instant Crush".into(),
            channel: "Daft Punk".into(),
            thumb_url: String::new(),
            url: String::new(),
            listened_secs: 180.0,
            duration_secs: 337.0,
            completed: false,
            source_context: "music".into(),
            played_at: Some(yesterday),
            end_reason: None,
            profile_id: None,
        })
        .unwrap();

        let wrapped = db.query_wrapped("7d").unwrap();
        assert_eq!(wrapped.total_plays, 2);
        assert_eq!(wrapped.total_minutes, 7);
        assert_eq!(wrapped.unique_tracks, 1);
        assert_eq!(wrapped.streak_days, 2);
        assert_eq!(wrapped.top_tracks[0].title, "Instant Crush");
        assert_eq!(wrapped.top_artists[0].artist, "Daft Punk");

        let qid = db
            .enqueue_scrobble("listenbrainz", r#"{"track":"Instant Crush"}"#)
            .unwrap();
        assert_eq!(db.pending_scrobble_count().unwrap(), 1);
        db.mark_scrobble_failed(qid, "network timeout").unwrap();
        let pending = db.list_pending_scrobbles(10).unwrap();
        assert_eq!(pending[0].attempts, 1);
        assert_eq!(pending[0].last_error, "network timeout");
        db.delete_scrobble(qid).unwrap();
        assert_eq!(db.pending_scrobble_count().unwrap(), 0);
    }

    #[test]
    fn migration_v4_paired_devices_crud_revocation_and_reopen() {
        let dir = TempDir::new().unwrap();
        let db_path = dir.path().join("playzi.db");
        {
            let db = PlayziDb::open(&db_path).unwrap();
            let saved = db
                .upsert_paired_device("default", "dev-phone-1", "Pixel 9", "viewer", "hash_abc")
                .unwrap();
            assert_eq!(saved.role, "viewer");
            assert!(saved.revoked_at.is_none());

            let found = db
                .find_active_paired_device_by_token_hash("default", "hash_abc")
                .unwrap()
                .unwrap();
            assert_eq!(found.device_id, "dev-phone-1");

            let updated = db
                .update_paired_device_role("default", "dev-phone-1", "contributor")
                .unwrap()
                .unwrap();
            assert_eq!(updated.role, "contributor");

            db.touch_paired_device_last_seen("default", "dev-phone-1")
                .unwrap();

            assert!(db.revoke_paired_device("default", "dev-phone-1").unwrap());
            assert!(!db.revoke_paired_device("default", "dev-phone-1").unwrap());
            assert!(
                db.find_active_paired_device_by_token_hash("default", "hash_abc")
                    .unwrap()
                    .is_none()
            );

            // Re-pairing clears revoked_at
            let repaired = db
                .upsert_paired_device("default", "dev-phone-1", "Pixel 9 Pro", "controller", "hash_xyz")
                .unwrap();
            assert!(repaired.revoked_at.is_none());
            assert_eq!(repaired.role, "controller");
        }

        // Reopen database and confirm persistence
        let db = PlayziDb::open(&db_path).unwrap();
        let devices = db.list_paired_devices("default").unwrap();
        assert_eq!(devices.len(), 1);
        assert_eq!(devices[0].name, "Pixel 9 Pro");
        assert!(
            db.find_active_paired_device_by_token_hash("default", "hash_xyz")
                .unwrap()
                .is_some()
        );
        assert!(db.delete_paired_device("default", "dev-phone-1").unwrap());
        assert!(db.list_paired_devices("default").unwrap().is_empty());
    }

    #[test]
    fn migration_v5_companion_habits_and_reset_preserves_play_events() {
        let dir = TempDir::new().unwrap();
        let db = PlayziDb::open(dir.path().join("playzi.db")).unwrap();

        db.record_play_event(&PlayEventInput {
            track_id: "vid123".into(),
            video_id: "vid123".into(),
            title: "Mi Video".into(),
            channel: "Canal Test".into(),
            thumb_url: String::new(),
            url: "https://www.youtube.com/watch?v=vid123".into(),
            listened_secs: 120.0,
            duration_secs: 600.0,
            completed: false,
            source_context: "video".into(),
            played_at: None,
            end_reason: None,
            profile_id: Some("default".into()),
        })
        .unwrap();

        let mut settings = db.load_companion_habit_settings("default").unwrap();
        assert!(settings.learning_enabled);
        settings.style_adaptation_enabled = false;
        db.save_companion_habit_settings(&settings).unwrap();
        let reloaded = db.load_companion_habit_settings("default").unwrap();
        assert!(!reloaded.style_adaptation_enabled);

        let mut style = db.load_interaction_style("default").unwrap();
        style.messages_analyzed = 5;
        style.warmth_score = 0.85;
        db.save_interaction_style(&style).unwrap();
        db.upsert_companion_habit_memory("default", "topic", "humor", "Disfruta vídeos de humor", 0.8)
            .unwrap();
        assert_eq!(db.list_companion_habit_memories("default", 10).unwrap().len(), 1);

        let after_reset = db.reset_companion_learning("default").unwrap();
        assert!(after_reset.reset_at.is_some());
        assert_eq!(db.load_interaction_style("default").unwrap().messages_analyzed, 0);
        assert!(db.list_companion_habit_memories("default", 10).unwrap().is_empty());
        // History in play_events MUST remain untouched.
        assert_eq!(db.load_play_events_for_profile("default").unwrap().len(), 1);
    }

    #[test]
    fn load_playlist_track_membership_returns_ids_names_and_keys() {
        let dir = TempDir::new().unwrap();
        let db = PlayziDb::open(dir.path().join("playzi.db")).unwrap();
        let mut state = AppState::default();
        state.playlists.push(serde_json::json!({
            "id": "pl_1",
            "name": "Favoritos",
            "items": [
                { "id": "vid_a", "videoId": "vid_a", "url": "https://www.youtube.com/watch?v=vid_a", "title": "Track A" },
                { "url": "https://local/track_b.mp3", "title": "Track B" }
            ]
        }));
        state.playlists.push(serde_json::json!({
            "id": "pl_empty",
            "name": "Vacía",
            "items": []
        }));
        db.save_app_state(&state, false).unwrap();

        let membership = db.load_playlist_track_membership().unwrap();
        assert_eq!(membership.len(), 1);
        let (id, name, keys) = &membership[0];
        assert_eq!(id, "pl_1");
        assert_eq!(name, "Favoritos");
        assert_eq!(keys, &vec!["vid_a".to_string(), "https://local/track_b.mp3".to_string()]);
    }
}
