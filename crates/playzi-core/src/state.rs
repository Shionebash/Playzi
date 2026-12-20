use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::db::PlayziDb;
use crate::error::Result;

pub const MAX_HISTORY: usize = 500;
pub const MAX_FEED: usize = 200;
pub const MAX_LIBRARY: usize = 2000;
pub const MAX_DOWNLOADS: usize = 500;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct MusicLibraryState {
    pub songs: Vec<Value>,
    pub liked: Vec<Value>,
    pub albums: Vec<Value>,
    pub artists: Vec<Value>,
    pub playlists: Vec<Value>,
    pub last_sync: String,
    pub error: String,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SyncStatusState {
    pub running: bool,
    pub section: String,
    pub last_attempt: String,
    pub last_success: String,
    pub last_error: String,
    pub used_stale_cookies: bool,
    pub warning: String,
    pub sections: BTreeMap<String, Value>,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct UserProfile {
    pub user_id: String,
    pub display_name: String,
    pub google_account_name: String,
    pub auth_token: String,
}

impl UserProfile {
    pub fn public_json(&self) -> Value {
        serde_json::json!({
            "userId": self.user_id,
            "displayName": self.display_name,
            "googleAccountName": self.google_account_name,
        })
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct FriendRecord {
    pub user_id: String,
    pub display_name: String,
    pub google_account_name: String,
    pub note: String,
    pub default_allow_queue: bool,
    pub added_at: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AppState {
    pub downloads: Vec<Value>,
    pub library: Vec<Value>,
    pub history: Vec<Value>,
    pub channels: Vec<Value>,
    pub feed: Vec<Value>,
    pub collections: Vec<Value>,
    pub playlists: Vec<Value>,
    pub recommendations: Vec<Value>,
    pub recommendations_last_sync: String,
    pub music_recommendations: Vec<Value>,
    pub music_recom_last_sync: String,
    pub music_playlists: Vec<Value>,
    pub music_playlists_last_sync: String,
    pub channels_last_sync: String,
    pub music_auth_state: String,
    pub music_auth_checked_at: String,
    pub music_account_name: String,
    pub music_auth_user: u8,
    pub music_library: MusicLibraryState,
    pub music_history: Vec<Value>,
    pub imported_playlists: Vec<Value>,
    pub sync_status: SyncStatusState,
    pub user_profile: UserProfile,
    pub friends: Vec<FriendRecord>,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}

impl AppState {
    pub fn trim(&mut self) {
        self.history.truncate(MAX_HISTORY);
        self.music_history.truncate(MAX_HISTORY);
        self.feed.truncate(MAX_FEED);
        self.library.truncate(MAX_LIBRARY);
        self.downloads.truncate(MAX_DOWNLOADS);
    }
}

struct InnerState {
    path: PathBuf,
    db_path: PathBuf,
    db: Option<PlayziDb>,
    cache: Option<AppState>,
    dirty: bool,
}

#[derive(Clone)]
pub struct StateStore {
    inner: Arc<RwLock<InnerState>>,
}

impl StateStore {
    pub fn new(state_file: impl AsRef<Path>) -> Self {
        let path = state_file.as_ref().to_path_buf();
        let db_path = if path
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("db") || e.eq_ignore_ascii_case("sqlite"))
        {
            path.clone()
        } else {
            path.with_file_name("playzi.db")
        };
        Self {
            inner: Arc::new(RwLock::new(InnerState {
                path,
                db_path,
                db: None,
                cache: None,
                dirty: false,
            })),
        }
    }

    pub fn path(&self) -> PathBuf {
        self.inner.read().expect("state lock poisoned").path.clone()
    }

    pub fn db_path(&self) -> PathBuf {
        self.inner.read().expect("state lock poisoned").db_path.clone()
    }

    /// Returns a handle to the underlying SQLite database, ensuring any one-time
    /// migration from legacy `state.json` has already completed.
    pub fn db(&self) -> Result<PlayziDb> {
        {
            let guard = self.inner.read().expect("state lock poisoned");
            if guard.cache.is_some() {
                if let Some(ref db) = guard.db {
                    return Ok(db.clone());
                }
            }
        }
        let mut guard = self.inner.write().expect("state lock poisoned");
        Self::ensure_loaded(&mut guard)?;
        Ok(guard.db.as_ref().expect("sqlite db initialized").clone())
    }

    /// Borrow the cached state under a shared read lock without cloning the entire `AppState`.
    pub fn read_with<F, R>(&self, reader: F) -> Result<R>
    where
        F: FnOnce(&AppState) -> R,
    {
        {
            let guard = self.inner.read().expect("state lock poisoned");
            if let Some(ref state) = guard.cache {
                return Ok(reader(state));
            }
        }
        let mut guard = self.inner.write().expect("state lock poisoned");
        Self::ensure_loaded(&mut guard)?;
        Ok(reader(guard.cache.as_ref().expect("state loaded")))
    }

    pub fn read(&self) -> Result<AppState> {
        self.read_with(Clone::clone)
    }

    pub fn write(&self, mut data: AppState) -> Result<()> {
        let mut guard = self.inner.write().expect("state lock poisoned");
        data.trim();
        Self::persist_state(&mut guard, &data, false)?;
        guard.cache = Some(data);
        guard.dirty = false;
        Ok(())
    }

    pub fn update<F, R>(&self, mutator: F) -> Result<R>
    where
        F: FnOnce(&mut AppState) -> Result<R>,
    {
        let mut guard = self.inner.write().expect("state lock poisoned");
        Self::ensure_loaded(&mut guard)?;
        let mut working = guard.cache.as_ref().cloned().unwrap_or_default();
        let outcome = mutator(&mut working)?;
        working.trim();
        Self::persist_state(&mut guard, &working, false)?;
        guard.cache = Some(working);
        guard.dirty = false;
        Ok(outcome)
    }

    /// Mutate the in-memory state without immediately flushing to disk.
    /// Call `flush()` (or a regular `update()`) to persist accumulated changes.
    pub fn update_in_memory<F, R>(&self, mutator: F) -> Result<R>
    where
        F: FnOnce(&mut AppState) -> Result<R>,
    {
        let mut guard = self.inner.write().expect("state lock poisoned");
        Self::ensure_loaded(&mut guard)?;
        let state = guard.cache.get_or_insert_with(AppState::default);
        let outcome = mutator(state)?;
        state.trim();
        guard.dirty = true;
        Ok(outcome)
    }

    /// Persist pending in-memory changes to disk if the cache is dirty.
    pub fn flush(&self) -> Result<()> {
        let mut guard = self.inner.write().expect("state lock poisoned");
        if !guard.dirty {
            return Ok(());
        }
        if let Some(state) = guard.cache.clone() {
            Self::persist_state(&mut guard, &state, false)?;
        }
        guard.dirty = false;
        Ok(())
    }

    fn ensure_db(guard: &mut InnerState) -> Result<&PlayziDb> {
        if guard.db.is_none() {
            let db = PlayziDb::open(&guard.db_path)?;
            guard.db = Some(db);
        }
        Ok(guard.db.as_ref().expect("db opened"))
    }

    fn persist_state(
        guard: &mut InnerState,
        state: &AppState,
        seed_play_events: bool,
    ) -> Result<()> {
        let db = Self::ensure_db(guard)?;
        db.save_app_state(state, seed_play_events)
    }

    fn ensure_loaded(guard: &mut InnerState) -> Result<()> {
        if guard.cache.is_some() {
            return Ok(());
        }

        let db_existed = guard.db_path.exists();
        if let Ok(db) = Self::ensure_db(guard) {
            if let Ok(Some(mut loaded)) = db.load_app_state() {
                loaded.trim();
                guard.cache = Some(loaded);
                guard.dirty = false;
                return Ok(());
            }
        }

        // One-time safe migration from legacy `state.json` if present.
        if guard.path.exists() {
            let raw = fs::read_to_string(&guard.path)?;
            let mut state = match serde_json::from_str::<AppState>(&raw) {
                Ok(parsed) => {
                    let bak = guard.path.with_file_name("state.json.pre-sqlite.bak");
                    if !bak.exists() {
                        let _ = fs::copy(&guard.path, &bak);
                    }
                    parsed
                }
                Err(_) => {
                    let backup = guard.path.with_extension("json.bak");
                    let _ = fs::rename(&guard.path, backup);
                    AppState::default()
                }
            };
            state.trim();
            if let Err(err) = Self::persist_state(guard, &state, true) {
                // Roll back partial DB file if newly created so legacy JSON stays intact.
                if !db_existed {
                    guard.db = None;
                    let _ = fs::remove_file(&guard.db_path);
                }
                eprintln!("[playzi-db] SQLite migration failed, falling back to JSON: {err}");
                let _ = write_atomic_json(&guard.path, &state);
            }
            guard.cache = Some(state);
            guard.dirty = false;
            return Ok(());
        }

        let default_state = AppState::default();
        Self::persist_state(guard, &default_state, false)?;
        guard.cache = Some(default_state);
        guard.dirty = false;
        Ok(())
    }
}

fn write_atomic_json(path: &Path, state: &AppState) -> Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp = PathBuf::from(format!("{}.tmp", path.display()));
    let json = serde_json::to_string(state)?;
    fs::write(&tmp, json)?;
    fs::rename(&tmp, path)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use tempfile::TempDir;

    #[test]
    fn read_with_reads_without_cloning_and_persists_to_sqlite() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("state.json");
        let store = StateStore::new(&path);

        store
            .update(|s| {
                s.music_account_name = "Tester".into();
                s.history.push(json!({"id": "h1", "title": "Song A"}));
                Ok(())
            })
            .unwrap();

        let (name, count) = store
            .read_with(|s| (s.music_account_name.clone(), s.history.len()))
            .unwrap();
        assert_eq!(name, "Tester");
        assert_eq!(count, 1);

        assert!(store.db_path().exists(), "playzi.db should be created");
        let reloaded = StateStore::new(&path).read().unwrap();
        assert_eq!(reloaded.music_account_name, "Tester");
        assert_eq!(reloaded.history.len(), 1);
    }

    #[test]
    fn migrates_legacy_state_json_with_backup_and_seeds_play_events() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("state.json");
        let legacy = json!({
            "musicAccountName": "LegacyUser",
            "history": [
                {
                    "id": "h1",
                    "action": "play",
                    "title": "Daft Punk - Voyager",
                    "channel": "Daft Punk",
                    "url": "https://www.youtube.com/watch?v=tEJpLDEOivA",
                    "date": "2026-12-10 18:30:00"
                }
            ]
        });
        fs::write(&path, serde_json::to_string(&legacy).unwrap()).unwrap();

        let store = StateStore::new(&path);
        let state = store.read().unwrap();
        assert_eq!(state.music_account_name, "LegacyUser");
        assert!(dir.path().join("state.json.pre-sqlite.bak").exists());
        assert!(dir.path().join("playzi.db").exists());

        let db = store.db().unwrap();
        let wrapped = db.query_wrapped("all").unwrap();
        assert_eq!(wrapped.total_plays, 1);
        assert_eq!(wrapped.top_tracks[0].title, "Daft Punk - Voyager");
    }

    #[test]
    fn update_in_memory_batches_until_flush() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("state.json");
        let store = StateStore::new(&path);
        let _ = store.read().unwrap();

        store
            .update_in_memory(|s| {
                s.music_account_name = "Pending".into();
                Ok(())
            })
            .unwrap();

        assert_eq!(
            store.read_with(|s| s.music_account_name.clone()).unwrap(),
            "Pending"
        );
        // Disk still has the initial state until flush()
        let on_disk_before = StateStore::new(&path).read().unwrap();
        assert_eq!(on_disk_before.music_account_name, "");

        store.flush().unwrap();
        let on_disk_after = StateStore::new(&path).read().unwrap();
        assert_eq!(on_disk_after.music_account_name, "Pending");
    }

    #[test]
    fn corrupt_state_json_is_backed_up_and_recovered() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("state.json");
        fs::write(&path, "{not valid json").unwrap();

        let store = StateStore::new(&path);
        let loaded = store.read().unwrap();
        assert!(loaded.history.is_empty());
        assert!(path.with_extension("json.bak").exists());
    }
}
