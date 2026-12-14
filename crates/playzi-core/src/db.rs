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

const SCHEMA_VERSION: i64 = 1;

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

        if current < SCHEMA_VERSION {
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
                params![SCHEMA_VERSION, now],
            )
            .map_err(db_err)?;
        }

        tx.commit().map_err(db_err)?;
        Ok(())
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

        let conn = self.conn.lock().expect("sqlite lock poisoned");
        conn.execute(
            "INSERT INTO play_events (track_id, video_id, title, channel, thumb_url, url, played_at, listened_secs, completed, source_context)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                track_id,
                video_id,
                title,
                input.channel.trim(),
                input.thumb_url.trim(),
                input.url.trim(),
                played_at,
                listened,
                if input.completed { 1 } else { 0 },
                input.source_context.trim(),
            ],
        )
        .map_err(db_err)?;
        Ok(conn.last_insert_rowid())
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

fn parse_timestamp(raw: &str) -> Option<NaiveDateTime> {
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
}
