use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex, OnceLock};

use chrono::Local;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;
use tokio::sync::{Semaphore, broadcast, watch};
use uuid::Uuid;

use crate::config::ConfigStore;
use crate::cookies::CookieStore;
use crate::error::{CoreError, Result};
use crate::state::StateStore;

pub const DEFAULT_MAX_CONCURRENT_DOWNLOADS: usize = 3;
const EVENT_CHANNEL_CAPACITY: usize = 128;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadRequest {
    pub url: String,
    #[serde(default = "default_kind")]
    pub kind: String,
    pub quality: Option<String>,
    #[serde(default)]
    pub audio_format: Option<String>,
    pub collection: Option<String>,
    pub title: Option<String>,
    pub channel: Option<String>,
    pub thumbnail: Option<String>,
}

fn default_kind() -> String {
    "video".into()
}

fn default_audio_kind() -> String {
    "audio".into()
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchDownloadItem {
    pub url: String,
    pub title: Option<String>,
    pub channel: Option<String>,
    pub thumbnail: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchDownloadRequest {
    pub items: Vec<BatchDownloadItem>,
    #[serde(default = "default_audio_kind")]
    pub kind: String,
    pub quality: Option<String>,
    #[serde(default)]
    pub audio_format: Option<String>,
    pub collection: Option<String>,
    pub batch_title: Option<String>,
    #[serde(default = "default_true")]
    pub skip_existing: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchDownloadResult {
    pub batch_id: String,
    pub batch_title: String,
    pub collection: String,
    pub total_items: usize,
    pub enqueued_count: usize,
    pub skipped_existing_count: usize,
    pub skipped_active_count: usize,
    pub invalid_count: usize,
    pub jobs: Vec<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DownloadStatusSummary {
    pub id: String,
    pub status: String,
    pub progress: f64,
    pub speed: String,
    pub eta: String,
    pub error: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DownloadEvent {
    pub job_id: String,
    pub status: String,
    pub progress: f64,
    pub speed: String,
    pub eta: String,
    pub error: String,
    pub path: Option<String>,
    pub updated_at: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ProgressUpdate {
    pub progress: f64,
    pub speed: String,
    pub eta: String,
    pub finished: bool,
}

enum YtdlpAttemptOutcome {
    Success(Option<PathBuf>),
    Cancelled,
    Failed(String),
}

#[derive(Clone)]
pub struct DownloadManager {
    state: StateStore,
    config: ConfigStore,
    semaphore: Arc<Semaphore>,
    max_concurrent: usize,
    events: broadcast::Sender<DownloadEvent>,
    cancellers: Arc<Mutex<HashMap<String, watch::Sender<bool>>>>,
    ytdlp_bin: String,
}

impl DownloadManager {
    pub fn new(state: StateStore, config: ConfigStore, max_concurrent: usize) -> Self {
        let max_concurrent = max_concurrent.max(1);
        let (events, _) = broadcast::channel(EVENT_CHANNEL_CAPACITY);
        Self {
            state,
            config,
            semaphore: Arc::new(Semaphore::new(max_concurrent)),
            max_concurrent,
            events,
            cancellers: Arc::new(Mutex::new(HashMap::new())),
            ytdlp_bin: "yt-dlp".into(),
        }
    }

    pub fn with_ytdlp_bin(mut self, bin: impl Into<String>) -> Self {
        self.ytdlp_bin = bin.into();
        self
    }

    pub fn max_concurrent(&self) -> usize {
        self.max_concurrent
    }

    pub fn available_permits(&self) -> usize {
        self.semaphore.available_permits()
    }

    pub fn subscribe(&self) -> broadcast::Receiver<DownloadEvent> {
        self.events.subscribe()
    }

    pub fn list_downloads(&self) -> Result<Vec<Value>> {
        Ok(self.state.read()?.downloads)
    }

    pub fn list_download_status(&self) -> Result<Vec<DownloadStatusSummary>> {
        let downloads = self.state.read()?.downloads;
        Ok(downloads
            .into_iter()
            .map(|job| {
                let created = job
                    .get("createdAt")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                DownloadStatusSummary {
                    id: job
                        .get("id")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string(),
                    status: job
                        .get("status")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string(),
                    progress: job
                        .get("progress")
                        .and_then(Value::as_f64)
                        .unwrap_or(0.0),
                    speed: job
                        .get("speed")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string(),
                    eta: job
                        .get("eta")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string(),
                    error: job
                        .get("error")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string(),
                    updated_at: job
                        .get("updatedAt")
                        .and_then(Value::as_str)
                        .map(ToString::to_string)
                        .unwrap_or(created),
                }
            })
            .collect())
    }

    pub fn list_library(&self) -> Result<Vec<Value>> {
        let mut library = self.state.read()?.library;
        for item in &mut library {
            if let Some(map) = item.as_object_mut() {
                let path_str = map
                    .get("path")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let path_obj = Path::new(&path_str);
                let exists = !path_str.is_empty() && path_obj.is_file();
                let size_bytes = if exists {
                    fs::metadata(path_obj).map(|m| m.len()).unwrap_or(0)
                } else {
                    0
                };
                map.insert("fileExists".into(), Value::Bool(exists));
                map.insert("sizeBytes".into(), json!(size_bytes));
                if exists {
                    let needs_size = map
                        .get("size")
                        .and_then(Value::as_str)
                        .map(|s| s.trim().is_empty() || s.trim() == "--")
                        .unwrap_or(true);
                    if needs_size {
                        map.insert("size".into(), Value::String(size_text(path_obj)));
                    }
                }
            }
        }
        library.sort_by(|a, b| {
            let ca = a.get("createdAt").and_then(Value::as_str).unwrap_or("");
            let cb = b.get("createdAt").and_then(Value::as_str).unwrap_or("");
            cb.cmp(ca)
        });
        Ok(library)
    }

    /// Removes a library item from state, optionally deleting the underlying media file
    /// and matching yt-dlp sidecars after strictly verifying the path resides inside an
    /// allowed media root.
    pub fn delete_library_item(&self, item_id: &str, delete_file: bool) -> Result<Value> {
        let target_id = item_id.trim();
        if target_id.is_empty() {
            return Err(CoreError::Validation("Library item ID is empty".into()));
        }

        let item = self
            .state
            .read()?
            .library
            .into_iter()
            .find(|it| it.get("id").and_then(Value::as_str) == Some(target_id))
            .ok_or_else(|| CoreError::NotFound(format!("Library item not found: {target_id}")))?;

        let mut deleted_file = false;
        if delete_file {
            let path_str = item
                .get("path")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            if !path_str.is_empty() {
                let candidate = Path::new(path_str);
                if candidate.exists() {
                    let cfg = self.config.snapshot();
                    let allowed_roots: Vec<PathBuf> = cfg
                        .allowed_media_roots()
                        .into_iter()
                        .filter_map(|r| r.canonicalize().ok())
                        .collect();
                    let canonical_target = candidate.canonicalize()?;
                    if !allowed_roots
                        .iter()
                        .any(|root| canonical_target.starts_with(root))
                    {
                        return Err(CoreError::Validation(
                            "Refusing to delete file outside allowed download folders".into(),
                        ));
                    }
                    if canonical_target.is_file() {
                        fs::remove_file(&canonical_target)?;
                        deleted_file = true;
                        remove_ytdlp_sidecars(&canonical_target);
                        if let Some(parent) = canonical_target.parent() {
                            let is_root = allowed_roots.iter().any(|root| root == parent);
                            if !is_root && allowed_roots.iter().any(|root| parent.starts_with(root))
                            {
                                let _ = fs::remove_dir(parent);
                            }
                        }
                    }
                }
            }
        }

        self.state.update(|s| {
            s.library
                .retain(|it| it.get("id").and_then(Value::as_str) != Some(target_id));
            Ok(())
        })?;

        Ok(json!({
            "ok": true,
            "id": target_id,
            "deletedFile": deleted_file,
        }))
    }

    /// Removes library entries whose backing files no longer exist on disk.
    pub fn prune_missing_library_items(&self) -> Result<usize> {
        let mut removed = 0usize;
        self.state.update(|s| {
            let before = s.library.len();
            s.library.retain(|item| {
                item.get("path")
                    .and_then(Value::as_str)
                    .map(|p| {
                        let trimmed = p.trim();
                        !trimmed.is_empty() && Path::new(trimmed).is_file()
                    })
                    .unwrap_or(false)
            });
            removed = before.saturating_sub(s.library.len());
            Ok(())
        })?;
        Ok(removed)
    }

    /// Retries a failed or cancelled download job using its stored metadata.
    pub fn retry_download(&self, job_id: &str) -> Result<Value> {
        let target_id = job_id.trim();
        let existing = self
            .state
            .read()?
            .downloads
            .into_iter()
            .find(|j| j.get("id").and_then(Value::as_str) == Some(target_id))
            .ok_or_else(|| CoreError::NotFound(format!("Download job not found: {target_id}")))?;

        let status = existing
            .get("status")
            .and_then(Value::as_str)
            .unwrap_or("");
        if !matches!(status, "error" | "cancelled") {
            return Err(CoreError::Validation(
                "Only failed or cancelled downloads can be retried".into(),
            ));
        }

        let url = existing
            .get("url")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        let kind = existing
            .get("kind")
            .and_then(Value::as_str)
            .unwrap_or("video")
            .to_string();
        let req = DownloadRequest {
            url,
            kind,
            quality: existing
                .get("quality")
                .and_then(Value::as_str)
                .map(ToString::to_string),
            audio_format: existing
                .get("audioFormat")
                .and_then(Value::as_str)
                .map(ToString::to_string),
            collection: existing
                .get("collection")
                .and_then(Value::as_str)
                .map(ToString::to_string),
            title: existing
                .get("title")
                .and_then(Value::as_str)
                .map(ToString::to_string),
            channel: existing
                .get("channel")
                .and_then(Value::as_str)
                .map(ToString::to_string),
            thumbnail: existing
                .get("thumbnail")
                .and_then(Value::as_str)
                .map(ToString::to_string),
        };

        self.delete_download(target_id)?;
        self.start_download(req)
    }

    /// Enqueues a download job, deduplicating any already active download for the same URL.
    /// Spawns a Tokio task gated by `tokio::sync::Semaphore`.
    pub fn start_download(&self, req: DownloadRequest) -> Result<Value> {
        let url = req.url.trim().to_string();
        crate::player::validate_http_url(&url)?;

        let current = self.state.read()?;
        if let Some(active) = current.downloads.iter().find(|j| {
            j.get("url").and_then(Value::as_str) == Some(url.as_str())
                && !matches!(
                    j.get("status").and_then(Value::as_str),
                    Some("done" | "error" | "cancelled")
                )
        }) {
            return Ok(active.clone());
        }

        let kind = if req.kind.eq_ignore_ascii_case("audio") {
            "audio"
        } else {
            "video"
        };
        let quality = if kind == "audio" {
            Value::Null
        } else {
            Value::String(
                req.quality
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| "1080p".into()),
            )
        };
        let cfg_snap = self.config.snapshot();
        let audio_format = if kind == "audio" {
            Value::String(normalize_audio_format(
                req.audio_format.as_deref(),
                &cfg_snap.audio_format,
            ))
        } else {
            Value::Null
        };
        let collection = req.collection.unwrap_or_default();
        let title = req
            .title
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| url.clone());
        let channel = req
            .channel
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "YouTube".into());
        let thumbnail = req.thumbnail.map(Value::String).unwrap_or(Value::Null);

        let item_id = Uuid::new_v4().to_string();
        let now = now_timestamp();
        let job = json!({
            "id": item_id,
            "url": url,
            "title": title,
            "channel": channel,
            "thumbnail": thumbnail,
            "kind": kind,
            "format": kind,
            "quality": quality,
            "audioFormat": audio_format,
            "collection": collection,
            "progress": 0.0,
            "speed": "",
            "eta": "",
            "status": "queued",
            "error": "",
            "createdAt": now,
            "updatedAt": now,
        });

        let mut history_entry = job.clone();
        if let Some(map) = history_entry.as_object_mut() {
            map.insert("action".into(), Value::String("download".into()));
            map.insert(
                "source".into(),
                Value::String(source_for_url(&url).to_string()),
            );
            map.insert("date".into(), Value::String(now.clone()));
        }

        self.state.update(|s| {
            s.downloads.insert(0, job.clone());
            let _ = crate::history::upsert_history_event_in_vec(&mut s.history, history_entry);
            Ok(())
        })?;

        let (cancel_tx, cancel_rx) = watch::channel(false);
        {
            let mut guard = self.cancellers.lock().unwrap_or_else(|e| e.into_inner());
            guard.insert(item_id.clone(), cancel_tx);
        }

        self.emit_event(DownloadEvent {
            job_id: item_id.clone(),
            status: "queued".into(),
            progress: 0.0,
            speed: String::new(),
            eta: String::new(),
            error: String::new(),
            path: None,
            updated_at: now,
        });

        let manager = self.clone();
        let job_clone = job.clone();
        tokio::spawn(async move {
            manager.run_job(item_id, job_clone, cancel_rx).await;
        });

        Ok(job)
    }

    pub fn cancel_download(&self, job_id: &str) -> Result<()> {
        if let Some(tx) = self
            .cancellers
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(job_id)
        {
            let _ = tx.send(true);
        }
        self.patch_job(
            job_id,
            "cancelled",
            None,
            "",
            "",
            "Cancelado por el usuario",
            None,
        )?;
        Ok(())
    }

    pub fn delete_download(&self, job_id: &str) -> Result<()> {
        if let Some(tx) = self
            .cancellers
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(job_id)
        {
            let _ = tx.send(true);
        }
        self.state.update(|s| {
            s.downloads
                .retain(|j| j.get("id").and_then(Value::as_str) != Some(job_id));
            Ok(())
        })?;
        Ok(())
    }

    /// Enqueues a batch of download jobs (e.g. from a playlist or mix) in a single atomic state
    /// update, optionally skipping tracks already present on disk in the local library.
    pub fn start_batch_download(&self, req: BatchDownloadRequest) -> Result<BatchDownloadResult> {
        let kind = if req.kind.eq_ignore_ascii_case("audio") {
            "audio"
        } else {
            "video"
        };
        let quality = if kind == "audio" {
            Value::Null
        } else {
            Value::String(
                req.quality
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| "1080p".into()),
            )
        };
        let cfg_snap = self.config.snapshot();
        let batch_audio_format = if kind == "audio" {
            Value::String(normalize_audio_format(
                req.audio_format.as_deref(),
                &cfg_snap.audio_format,
            ))
        } else {
            Value::Null
        };
        let collection = req
            .collection
            .map(|s| s.trim().to_string())
            .unwrap_or_default();
        let batch_title = req
            .batch_title
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .or_else(|| {
                if collection.is_empty() {
                    None
                } else {
                    Some(collection.clone())
                }
            })
            .unwrap_or_else(|| "Playlist".into());
        let batch_id = Uuid::new_v4().to_string();

        let current = self.state.read()?;
        let active_urls: HashSet<String> = current
            .downloads
            .iter()
            .filter(|j| {
                !matches!(
                    j.get("status").and_then(Value::as_str),
                    Some("done" | "error" | "cancelled")
                )
            })
            .filter_map(|j| j.get("url").and_then(Value::as_str).map(ToString::to_string))
            .collect();

        let existing_library_urls: HashSet<String> = if req.skip_existing {
            current
                .library
                .iter()
                .filter(|item| {
                    let item_kind = item.get("kind").and_then(Value::as_str).unwrap_or("");
                    let path_ok = item
                        .get("path")
                        .and_then(Value::as_str)
                        .map(|p| !p.trim().is_empty() && Path::new(p).exists())
                        .unwrap_or(false);
                    item_kind.eq_ignore_ascii_case(kind) && path_ok
                })
                .filter_map(|item| {
                    item.get("url")
                        .and_then(Value::as_str)
                        .map(|u| u.trim().to_string())
                })
                .collect()
        } else {
            HashSet::new()
        };

        let total_items = req.items.len();
        let mut seen_in_batch: HashSet<String> = HashSet::new();
        let mut skipped_existing_count = 0usize;
        let mut skipped_active_count = 0usize;
        let mut invalid_count = 0usize;
        let now = now_timestamp();

        let mut prepared: Vec<(String, Value, Value)> = Vec::new();
        for item in req.items {
            let url = item.url.trim().to_string();
            if url.is_empty() || crate::player::validate_http_url(&url).is_err() {
                invalid_count += 1;
                continue;
            }
            if !seen_in_batch.insert(url.clone()) {
                continue;
            }
            if req.skip_existing && existing_library_urls.contains(&url) {
                skipped_existing_count += 1;
                continue;
            }
            if active_urls.contains(&url) {
                skipped_active_count += 1;
                continue;
            }

            let title = item
                .title
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| url.clone());
            let channel = item
                .channel
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| "YouTube".into());
            let thumbnail = item
                .thumbnail
                .filter(|s| !s.trim().is_empty())
                .map(Value::String)
                .unwrap_or(Value::Null);

            let item_id = Uuid::new_v4().to_string();
            let job = json!({
                "id": item_id,
                "url": url,
                "title": title,
                "channel": channel,
                "thumbnail": thumbnail,
                "kind": kind,
                "format": kind,
                "quality": quality,
                "audioFormat": batch_audio_format,
                "collection": collection,
                "batchId": batch_id,
                "batchTitle": batch_title,
                "progress": 0.0,
                "speed": "",
                "eta": "",
                "status": "queued",
                "error": "",
                "createdAt": now,
                "updatedAt": now,
            });

            let mut history_entry = job.clone();
            if let Some(map) = history_entry.as_object_mut() {
                map.insert("action".into(), Value::String("download".into()));
                map.insert(
                    "source".into(),
                    Value::String(source_for_url(&url).to_string()),
                );
                map.insert("date".into(), Value::String(now.clone()));
            }

            prepared.push((item_id, job, history_entry));
        }

        let enqueued_count = prepared.len();
        let jobs: Vec<Value> = prepared.iter().map(|(_, job, _)| job.clone()).collect();

        if !prepared.is_empty() {
            self.state.update(|s| {
                // Insert in reverse so playlist track 1 appears at the top of the batch.
                for (_, job, history_entry) in prepared.iter().rev() {
                    s.downloads.insert(0, job.clone());
                    let _ = crate::history::upsert_history_event_in_vec(
                        &mut s.history,
                        history_entry.clone(),
                    );
                }
                Ok(())
            })?;

            let mut spawn_list: Vec<(String, Value, watch::Receiver<bool>)> =
                Vec::with_capacity(prepared.len());
            {
                let mut guard = self.cancellers.lock().unwrap_or_else(|e| e.into_inner());
                for (item_id, job, _) in prepared {
                    let (cancel_tx, cancel_rx) = watch::channel(false);
                    guard.insert(item_id.clone(), cancel_tx);
                    spawn_list.push((item_id, job, cancel_rx));
                }
            }

            for (item_id, job, cancel_rx) in spawn_list {
                self.emit_event(DownloadEvent {
                    job_id: item_id.clone(),
                    status: "queued".into(),
                    progress: 0.0,
                    speed: String::new(),
                    eta: String::new(),
                    error: String::new(),
                    path: None,
                    updated_at: now.clone(),
                });

                let manager = self.clone();
                tokio::spawn(async move {
                    manager.run_job(item_id, job, cancel_rx).await;
                });
            }
        }

        Ok(BatchDownloadResult {
            batch_id,
            batch_title,
            collection,
            total_items,
            enqueued_count,
            skipped_existing_count,
            skipped_active_count,
            invalid_count,
            jobs,
        })
    }

    pub fn cancel_batch(&self, batch_id: &str) -> Result<usize> {
        let now = now_timestamp();
        let mut cancelled_ids: Vec<(String, f64)> = Vec::new();

        self.state.update(|s| {
            for job in &mut s.downloads {
                let matches_batch = job.get("batchId").and_then(Value::as_str) == Some(batch_id);
                let is_active = !matches!(
                    job.get("status").and_then(Value::as_str),
                    Some("done" | "error" | "cancelled")
                );
                if matches_batch && is_active {
                    let id = job
                        .get("id")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    let progress = job.get("progress").and_then(Value::as_f64).unwrap_or(0.0);
                    if let Some(map) = job.as_object_mut() {
                        map.insert("status".into(), Value::String("cancelled".into()));
                        map.insert("speed".into(), Value::String(String::new()));
                        map.insert("eta".into(), Value::String(String::new()));
                        map.insert(
                            "error".into(),
                            Value::String("Cancelado por el usuario".into()),
                        );
                        map.insert("updatedAt".into(), Value::String(now.clone()));
                    }
                    if !id.is_empty() {
                        cancelled_ids.push((id, progress));
                    }
                }
            }
            Ok(())
        })?;

        {
            let guard = self.cancellers.lock().unwrap_or_else(|e| e.into_inner());
            for (id, _) in &cancelled_ids {
                if let Some(tx) = guard.get(id) {
                    let _ = tx.send(true);
                }
            }
        }

        for (id, progress) in &cancelled_ids {
            self.emit_event(DownloadEvent {
                job_id: id.clone(),
                status: "cancelled".into(),
                progress: *progress,
                speed: String::new(),
                eta: String::new(),
                error: "Cancelado por el usuario".into(),
                path: None,
                updated_at: now.clone(),
            });
        }

        Ok(cancelled_ids.len())
    }

    pub fn clear_finished_downloads(&self) -> Result<usize> {
        let mut removed = 0usize;
        self.state.update(|s| {
            let before = s.downloads.len();
            s.downloads.retain(|j| {
                !matches!(
                    j.get("status").and_then(Value::as_str),
                    Some("done" | "error" | "cancelled")
                )
            });
            removed = before.saturating_sub(s.downloads.len());
            Ok(())
        })?;
        Ok(removed)
    }

    /// Builds `yt-dlp` CLI arguments for a download job.
    pub fn build_ytdlp_args(&self, job: &Value, output_template: &str) -> Vec<String> {
        let cfg = self.config.snapshot();
        let store = CookieStore::new(&cfg.root, &cfg.data_dir);
        let configured = if cfg.cookies_file.trim().is_empty() {
            None
        } else {
            Some(cfg.cookies_file.as_str())
        };
        let cookie_file = store.resolve_cookie_file(configured).ok();
        self.build_ytdlp_args_with_cookies(job, output_template, cookie_file.as_deref())
    }

    /// Builds `yt-dlp` CLI arguments with an explicit optional cookies file.
    pub fn build_ytdlp_args_with_cookies(
        &self,
        job: &Value,
        output_template: &str,
        cookie_file: Option<&Path>,
    ) -> Vec<String> {
        let cfg = self.config.snapshot();
        let kind = job.get("kind").and_then(Value::as_str).unwrap_or("video");
        let url = job.get("url").and_then(Value::as_str).unwrap_or("");
        let cache_dir = cfg.data_dir.join("ytdlp_cache");

        let mut args = vec![
            "--newline".to_string(),
            "--no-playlist".to_string(),
            "--write-thumbnail".to_string(),
            "--write-info-json".to_string(),
            "--cache-dir".to_string(),
            cache_dir.to_string_lossy().to_string(),
            "--progress-template".to_string(),
            "download:PLAYZI_PROG|%(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s"
                .to_string(),
            "--print".to_string(),
            "after_move:PLAYZI_FILE|%(filepath)s".to_string(),
            "-o".to_string(),
            output_template.to_string(),
        ];

        if let Some((rt_name, rt_path)) = crate::player::resolve_js_runtime() {
            args.push("--js-runtimes".to_string());
            args.push(format!("{rt_name}:{rt_path}"));
            args.push("--remote-components".to_string());
            args.push("ejs:github".to_string());
        }

        if source_for_url(url) == "youtube" {
            args.push("--extractor-args".to_string());
            args.push("youtube:player_client=web_safari,default".to_string());
        }

        let ffmpeg_bin = crate::player::discover_ffmpeg_binary(&cfg.ffmpeg_path, &cfg.root);
        if !ffmpeg_bin.trim().is_empty() {
            args.push("--ffmpeg-location".to_string());
            args.push(ffmpeg_bin);
        }

        if kind == "audio" {
            let effective_audio_fmt = normalize_audio_format(
                job.get("audioFormat").and_then(Value::as_str),
                &cfg.audio_format,
            );
            args.push("-f".to_string());
            args.push("bestaudio/best".to_string());
            args.push("-x".to_string());
            args.push("--audio-format".to_string());
            args.push(effective_audio_fmt);
            args.push("--audio-quality".to_string());
            args.push("0".to_string());
        } else {
            let quality = job
                .get("quality")
                .and_then(Value::as_str)
                .unwrap_or("1080p");
            let height = quality_to_height(quality);
            args.push("-f".to_string());
            args.push(format!(
                "bv*[height<={height}][ext=mp4]+ba[ext=m4a]/bv*[height<={height}]+ba/b[height<={height}]/best"
            ));
            args.push("--merge-output-format".to_string());
            args.push("mp4".to_string());
        }

        if let Some(cf) = cookie_file {
            args.push("--cookies".to_string());
            args.push(cf.to_string_lossy().to_string());
        }

        args.push("--".to_string());
        args.push(url.to_string());
        args
    }

    async fn run_job(&self, job_id: String, job: Value, mut cancel_rx: watch::Receiver<bool>) {
        let _permit = match self.semaphore.clone().acquire_owned().await {
            Ok(p) => p,
            Err(_) => {
                self.cleanup_canceller(&job_id);
                return;
            }
        };

        if *cancel_rx.borrow() {
            let _ = self.patch_job(
                &job_id,
                "cancelled",
                None,
                "",
                "",
                "Cancelado por el usuario",
                None,
            );
            self.cleanup_canceller(&job_id);
            return;
        }

        let _ = self.patch_job(&job_id, "starting", Some(0.0), "", "", "", None);

        let cfg = self.config.snapshot();
        let kind = job.get("kind").and_then(Value::as_str).unwrap_or("video");
        let base_dir = cfg.download_dir_for_kind(kind);
        let collection = job.get("collection").and_then(Value::as_str).unwrap_or("");
        let channel = job
            .get("channel")
            .and_then(Value::as_str)
            .unwrap_or("YouTube");
        let out_dir = if !collection.trim().is_empty() {
            base_dir.join(safe_name(collection))
        } else if cfg.download_organize_by_folder {
            base_dir.join(safe_name(channel))
        } else {
            base_dir.to_path_buf()
        };
        if let Err(err) = fs::create_dir_all(&out_dir) {
            let _ = self.patch_job(&job_id, "error", None, "", "", &err.to_string(), None);
            self.cleanup_canceller(&job_id);
            return;
        }

        let out_tmpl = out_dir
            .join("%(title).180B [%(id)s].%(ext)s")
            .to_string_lossy()
            .to_string();

        let store = CookieStore::new(&cfg.root, &cfg.data_dir);
        let configured = if cfg.cookies_file.trim().is_empty() {
            None
        } else {
            Some(cfg.cookies_file.as_str())
        };
        let cookie_file = store.resolve_cookie_file(configured).ok();
        let url = job.get("url").and_then(Value::as_str).unwrap_or("");
        let is_youtube = matches!(source_for_url(url), "youtube" | "ytmusic");

        // For YouTube, prefer cookies first when available so IP bot-checks resolve in a single
        // yt-dlp invocation; fall back to unauthenticated if cookies are stale or restricted.
        // Never send YouTube cookies to non-YouTube domains.
        let first_cookie: Option<&Path> = if is_youtube {
            cookie_file.as_deref()
        } else {
            None
        };
        let first_args = self.build_ytdlp_args_with_cookies(&job, &out_tmpl, first_cookie);
        let mut outcome = self.run_ytdlp_once(&job_id, &first_args, &mut cancel_rx).await;

        if is_youtube && first_cookie.is_some() {
            if matches!(&outcome, YtdlpAttemptOutcome::Failed(_)) {
                let _ = self.patch_job(&job_id, "starting", Some(0.0), "", "", "", None);
                let unauth_args = self.build_ytdlp_args_with_cookies(&job, &out_tmpl, None);
                outcome = self.run_ytdlp_once(&job_id, &unauth_args, &mut cancel_rx).await;
            }
        }

        match outcome {
            YtdlpAttemptOutcome::Success(final_path) => {
                let resolved_path = final_path.unwrap_or_else(|| out_dir.clone());
                let kind = job.get("kind").and_then(Value::as_str).unwrap_or("video");
                let format_label = if kind == "audio" {
                    let effective_audio_fmt = normalize_audio_format(
                        job.get("audioFormat").and_then(Value::as_str),
                        &cfg.audio_format,
                    );
                    effective_audio_fmt.to_ascii_uppercase()
                } else {
                    "MP4".to_string()
                };
                let size_bytes = fs::metadata(&resolved_path).map(|m| m.len()).unwrap_or(0);

                let now = now_timestamp();
                let library_item = json!({
                    "id": job_id,
                    "url": job.get("url").cloned().unwrap_or(Value::Null),
                    "title": job.get("title").cloned().unwrap_or(Value::Null),
                    "channel": job.get("channel").cloned().unwrap_or(Value::Null),
                    "thumbnail": job.get("thumbnail").cloned().unwrap_or(Value::Null),
                    "kind": kind,
                    "format": format_label,
                    "quality": job.get("quality").cloned().unwrap_or(Value::Null),
                    "collection": collection,
                    "durationText": "--:--",
                    "path": resolved_path.to_string_lossy().to_string(),
                    "mediaUrl": media_url(&resolved_path, &cfg.media_root),
                    "size": size_text(&resolved_path),
                    "sizeBytes": size_bytes,
                    "fileExists": resolved_path.is_file(),
                    "createdAt": now,
                });

                let path_str = resolved_path.to_string_lossy().to_string();
                let _ = self.finish_job(&job_id, library_item, &path_str);
            }
            YtdlpAttemptOutcome::Cancelled => {
                let _ = self.patch_job(
                    &job_id,
                    "cancelled",
                    None,
                    "",
                    "",
                    "Cancelado por el usuario",
                    None,
                );
            }
            YtdlpAttemptOutcome::Failed(msg) => {
                let _ = self.patch_job(&job_id, "error", None, "", "", &msg, None);
            }
        }

        self.cleanup_canceller(&job_id);
    }

    async fn run_ytdlp_once(
        &self,
        job_id: &str,
        args: &[String],
        cancel_rx: &mut watch::Receiver<bool>,
    ) -> YtdlpAttemptOutcome {
        let mut cmd = Command::new(&self.ytdlp_bin);
        cmd.args(args)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        #[cfg(windows)]
        cmd.creation_flags(0x0800_0000);

        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(err) => {
                return YtdlpAttemptOutcome::Failed(format!(
                    "Failed to launch {}: {err}",
                    self.ytdlp_bin
                ));
            }
        };

        let stdout = child.stdout.take();
        let stderr = child.stderr.take();
        let mut final_path: Option<PathBuf> = None;
        let mut last_err_line = String::new();

        let stderr_task = tokio::spawn(async move {
            let mut collected = String::new();
            if let Some(err_stream) = stderr {
                let mut lines = BufReader::new(err_stream).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    let trimmed = line.trim();
                    if !trimmed.is_empty() {
                        collected = trimmed.to_string();
                    }
                }
            }
            collected
        });

        let mut cancelled = false;
        if let Some(out_stream) = stdout {
            let mut lines = BufReader::new(out_stream).lines();
            loop {
                tokio::select! {
                    _ = cancel_rx.changed() => {
                        if *cancel_rx.borrow() {
                            cancelled = true;
                            let _ = child.kill().await;
                            break;
                        }
                    }
                    line_res = lines.next_line() => {
                        match line_res {
                            Ok(Some(line)) => {
                                if let Some(path_str) = line.strip_prefix("PLAYZI_FILE|") {
                                    let p = path_str.trim();
                                    if !p.is_empty() {
                                        final_path = Some(PathBuf::from(p));
                                    }
                                } else if let Some(prog) = parse_progress_line(&line) {
                                    if prog.finished {
                                        let _ = self.patch_job(
                                            job_id,
                                            "processing",
                                            Some(99.0),
                                            "",
                                            "procesando",
                                            "",
                                            None,
                                        );
                                    } else {
                                        let _ = self.patch_job(
                                            job_id,
                                            "downloading",
                                            Some(prog.progress),
                                            &prog.speed,
                                            &prog.eta,
                                            "",
                                            None,
                                        );
                                    }
                                }
                            }
                            Ok(None) => break,
                            Err(_) => break,
                        }
                    }
                }
            }
        }

        let status = child.wait().await;
        if let Ok(err_line) = stderr_task.await {
            last_err_line = err_line;
        }

        if cancelled || *cancel_rx.borrow() {
            return YtdlpAttemptOutcome::Cancelled;
        }

        match status {
            Ok(exit) if exit.success() => YtdlpAttemptOutcome::Success(final_path),
            Ok(exit) => YtdlpAttemptOutcome::Failed(if last_err_line.is_empty() {
                format!("yt-dlp exited with status {exit}")
            } else {
                last_err_line
            }),
            Err(err) => YtdlpAttemptOutcome::Failed(err.to_string()),
        }
    }

    fn patch_job(
        &self,
        job_id: &str,
        status: &str,
        progress: Option<f64>,
        speed: &str,
        eta: &str,
        error: &str,
        path: Option<&str>,
    ) -> Result<()> {
        let now = now_timestamp();
        let mut final_progress = progress.unwrap_or(0.0);

        self.state.update(|s| {
            for job in &mut s.downloads {
                if job.get("id").and_then(Value::as_str) == Some(job_id) {
                    if let Some(map) = job.as_object_mut() {
                        map.insert("status".into(), Value::String(status.to_string()));
                        if let Some(p) = progress {
                            map.insert("progress".into(), json!(p));
                            final_progress = p;
                        } else if let Some(existing) = map.get("progress").and_then(Value::as_f64) {
                            final_progress = existing;
                        }
                        map.insert("speed".into(), Value::String(speed.to_string()));
                        map.insert("eta".into(), Value::String(eta.to_string()));
                        map.insert("error".into(), Value::String(error.to_string()));
                        map.insert("updatedAt".into(), Value::String(now.clone()));
                        if let Some(p) = path {
                            map.insert("path".into(), Value::String(p.to_string()));
                        }
                    }
                    break;
                }
            }
            Ok(())
        })?;

        self.emit_event(DownloadEvent {
            job_id: job_id.to_string(),
            status: status.to_string(),
            progress: final_progress,
            speed: speed.to_string(),
            eta: eta.to_string(),
            error: error.to_string(),
            path: path.map(ToString::to_string),
            updated_at: now,
        });

        Ok(())
    }

    fn finish_job(&self, job_id: &str, library_item: Value, path: &str) -> Result<()> {
        let now = now_timestamp();
        self.state.update(|s| {
            for job in &mut s.downloads {
                if job.get("id").and_then(Value::as_str) == Some(job_id) {
                    if let Some(map) = job.as_object_mut() {
                        map.insert("status".into(), Value::String("done".into()));
                        map.insert("progress".into(), json!(100.0));
                        map.insert("speed".into(), Value::String(String::new()));
                        map.insert("eta".into(), Value::String(String::new()));
                        map.insert("error".into(), Value::String(String::new()));
                        map.insert("path".into(), Value::String(path.to_string()));
                        map.insert("updatedAt".into(), Value::String(now.clone()));
                    }
                    break;
                }
            }
            s.library.insert(0, library_item);
            Ok(())
        })?;

        self.emit_event(DownloadEvent {
            job_id: job_id.to_string(),
            status: "done".into(),
            progress: 100.0,
            speed: String::new(),
            eta: String::new(),
            error: String::new(),
            path: Some(path.to_string()),
            updated_at: now,
        });
        Ok(())
    }

    fn emit_event(&self, event: DownloadEvent) {
        let _ = self.events.send(event);
    }

    fn cleanup_canceller(&self, job_id: &str) {
        self.cancellers
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(job_id);
    }
}

pub fn normalize_audio_format(raw: Option<&str>, fallback: &str) -> String {
    for candidate in [raw, Some(fallback)].into_iter().flatten() {
        let lower = candidate.trim().to_ascii_lowercase();
        if matches!(lower.as_str(), "mp3" | "m4a" | "opus") {
            return lower;
        }
    }
    "opus".to_string()
}

fn remove_ytdlp_sidecars(media_path: &Path) {
    let Some(parent) = media_path.parent() else {
        return;
    };
    let Some(stem) = media_path.file_stem().and_then(|s| s.to_str()) else {
        return;
    };
    for suffix in [".info.json", ".webp", ".jpg", ".jpeg", ".png"] {
        let sidecar = parent.join(format!("{stem}{suffix}"));
        if sidecar.is_file() {
            let _ = fs::remove_file(sidecar);
        }
    }
}

pub fn quality_to_height(quality: &str) -> u32 {
    match quality.trim() {
        "4K" | "2160p" => 2160,
        "1440p" => 1440,
        "1080p" => 1080,
        "720p" => 720,
        "480p" => 480,
        "360p" => 360,
        _ => 1080,
    }
}

/// Parses either Playzi's custom `PLAYZI_PROG|pct|speed|eta` line or standard `[download]` output.
pub fn parse_progress_line(line: &str) -> Option<ProgressUpdate> {
    let trimmed = line.trim();
    if let Some(rest) = trimmed.strip_prefix("PLAYZI_PROG|") {
        let parts: Vec<&str> = rest.split('|').collect();
        if parts.len() >= 3 {
            let pct_str = parts[0].trim().trim_end_matches('%');
            let progress = pct_str.parse::<f64>().unwrap_or(0.0).clamp(0.0, 100.0);
            let speed = clean_metric(parts[1]);
            let eta = clean_metric(parts[2]);
            let finished = progress >= 100.0;
            return Some(ProgressUpdate {
                progress: (progress * 10.0).round() / 10.0,
                speed,
                eta,
                finished,
            });
        }
    }

    static STD_RE: OnceLock<Regex> = OnceLock::new();
    let re = STD_RE.get_or_init(|| {
        Regex::new(r"\[download\]\s+(\d+(?:\.\d+)?)%(?:.*?at\s+(\S+))?(?:.*?ETA\s+(\S+))?").unwrap()
    });
    if let Some(caps) = re.captures(trimmed) {
        let progress = caps
            .get(1)
            .and_then(|m| m.as_str().parse::<f64>().ok())
            .unwrap_or(0.0)
            .clamp(0.0, 100.0);
        let speed = caps
            .get(2)
            .map(|m| clean_metric(m.as_str()))
            .unwrap_or_default();
        let eta = caps
            .get(3)
            .map(|m| clean_metric(m.as_str()))
            .unwrap_or_default();
        return Some(ProgressUpdate {
            progress: (progress * 10.0).round() / 10.0,
            speed,
            eta,
            finished: progress >= 100.0,
        });
    }
    None
}

fn clean_metric(raw: &str) -> String {
    let t = raw.trim();
    if t.is_empty() || t.eq_ignore_ascii_case("NA") || t.eq_ignore_ascii_case("N/A") || t == "Unknown" {
        String::new()
    } else {
        t.to_string()
    }
}

pub fn safe_name(value: &str) -> String {
    let raw = if value.trim().is_empty() {
        "YouTube"
    } else {
        value
    };
    let cleaned: String = raw
        .chars()
        .map(|ch| {
            if matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') {
                '_'
            } else {
                ch
            }
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.');
    if trimmed.is_empty() {
        "YouTube".into()
    } else {
        trimmed.to_string()
    }
}

pub fn media_url(path: &Path, media_root: &Path) -> String {
    let resolved_path = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
    let resolved_root = media_root
        .canonicalize()
        .unwrap_or_else(|_| media_root.to_path_buf());
    let Ok(rel) = resolved_path.strip_prefix(&resolved_root) else {
        return String::new();
    };
    let parts: Vec<String> = rel
        .components()
        .map(|c| c.as_os_str().to_string_lossy().to_string())
        .collect();
    format!("/media/{}", parts.join("/"))
}

pub fn size_text(path: &Path) -> String {
    let Ok(meta) = fs::metadata(path) else {
        return "--".into();
    };
    let mut size = meta.len() as f64;
    for unit in ["B", "KB", "MB", "GB"] {
        if size < 1024.0 || unit == "GB" {
            return if unit == "B" {
                format!("{} B", meta.len())
            } else {
                format!("{size:.1} {unit}")
            };
        }
        size /= 1024.0;
    }
    "--".into()
}

pub fn source_for_url(url: &str) -> &'static str {
    let Ok(parsed) = url::Url::parse(url.trim()) else {
        return "other";
    };
    if !matches!(parsed.scheme(), "http" | "https") {
        return "other";
    }
    let Some(host) = parsed.host_str().map(|h| h.to_ascii_lowercase()) else {
        return "other";
    };
    if host == "music.youtube.com" {
        "ytmusic"
    } else if host == "youtube.com"
        || host.ends_with(".youtube.com")
        || host == "youtu.be"
        || host.ends_with(".youtu.be")
    {
        "youtube"
    } else {
        "other"
    }
}

#[cfg(test)]
mod tests {
    use super::{BatchDownloadItem, BatchDownloadRequest, DownloadManager, source_for_url};
    use crate::config::ConfigStore;
    use crate::state::StateStore;
    use serde_json::json;
    use std::fs;
    use tempfile::TempDir;

    #[test]
    fn source_for_url_validates_host_strictly() {
        assert_eq!(source_for_url("https://www.youtube.com/watch?v=abc"), "youtube");
        assert_eq!(source_for_url("https://youtu.be/abc"), "youtube");
        assert_eq!(source_for_url("https://music.youtube.com/watch?v=abc"), "ytmusic");
        assert_eq!(source_for_url("https://evil.com/?r=youtube.com"), "other");
        assert_eq!(source_for_url("https://youtube.com.evil.com/watch?v=abc"), "other");
    }

    #[tokio::test]
    async fn batch_download_skips_existing_and_cancels_and_clears() {
        let dir = TempDir::new().unwrap();
        let state = StateStore::new(dir.path().join("state.json"));
        let cfg = ConfigStore::load_from_root(dir.path());

        // Seed one already-downloaded audio file on disk in library.
        let existing_file = dir.path().join("existing.opus");
        fs::write(&existing_file, b"audio").unwrap();
        state
            .update(|s| {
                s.library.push(json!({
                    "id": "lib-1",
                    "url": "https://music.youtube.com/watch?v=already0001",
                    "kind": "audio",
                    "path": existing_file.to_string_lossy().to_string(),
                }));
                Ok(())
            })
            .unwrap();

        let manager = DownloadManager::new(state.clone(), cfg, 1)
            .with_ytdlp_bin("__nonexistent_ytdlp_for_test__");

        let res = manager
            .start_batch_download(BatchDownloadRequest {
                items: vec![
                    BatchDownloadItem {
                        url: "https://music.youtube.com/watch?v=already0001".into(),
                        title: Some("Already Downloaded".into()),
                        channel: Some("Artist".into()),
                        thumbnail: None,
                    },
                    BatchDownloadItem {
                        url: "https://music.youtube.com/watch?v=track000002".into(),
                        title: Some("Track 2".into()),
                        channel: Some("Artist".into()),
                        thumbnail: None,
                    },
                    BatchDownloadItem {
                        url: "https://music.youtube.com/watch?v=track000002".into(),
                        title: Some("Track 2 Duplicate".into()),
                        channel: Some("Artist".into()),
                        thumbnail: None,
                    },
                    BatchDownloadItem {
                        url: "not-a-valid-url".into(),
                        title: Some("Invalid".into()),
                        channel: None,
                        thumbnail: None,
                    },
                ],
                kind: "audio".into(),
                quality: None,
                audio_format: None,
                collection: Some("YT Mix".into()),
                batch_title: Some("YT Mix".into()),
                skip_existing: true,
            })
            .unwrap();

        assert_eq!(res.total_items, 4);
        assert_eq!(res.enqueued_count, 1);
        assert_eq!(res.skipped_existing_count, 1);
        assert_eq!(res.invalid_count, 1);
        assert_eq!(res.collection, "YT Mix");
        assert_eq!(res.jobs.len(), 1);
        assert_eq!(res.jobs[0]["batchId"], res.batch_id);
        assert_eq!(res.jobs[0]["batchTitle"], "YT Mix");

        let _ = manager.cancel_batch(&res.batch_id).unwrap();
        let removed = manager.clear_finished_downloads().unwrap();
        assert_eq!(removed, 1);
        assert!(manager.list_downloads().unwrap().is_empty());
    }

    #[test]
    fn delete_library_item_and_prune_missing_enforce_roots() {
        let dir = TempDir::new().unwrap();
        let outside = TempDir::new().unwrap();
        let state = StateStore::new(dir.path().join("state.json"));
        let cfg = ConfigStore::load_from_root(dir.path());
        cfg.snapshot().ensure_dirs().unwrap();

        let video_dir = cfg.snapshot().video_download_dir.join("Channel");
        let audio_dir = cfg.snapshot().audio_download_dir.join("Artist");
        fs::create_dir_all(&video_dir).unwrap();
        fs::create_dir_all(&audio_dir).unwrap();

        let vid_file = video_dir.join("clip.mp4");
        let vid_info = video_dir.join("clip.info.json");
        let vid_thumb = video_dir.join("clip.webp");
        let aud_file = audio_dir.join("track.opus");
        let outside_file = outside.path().join("secret.mp4");
        fs::write(&vid_file, b"video-data").unwrap();
        fs::write(&vid_info, b"{}").unwrap();
        fs::write(&vid_thumb, b"img").unwrap();
        fs::write(&aud_file, b"audio-data").unwrap();
        fs::write(&outside_file, b"do-not-delete").unwrap();

        state
            .update(|s| {
                s.library.push(json!({
                    "id": "lib-vid",
                    "title": "Clip",
                    "kind": "video",
                    "path": vid_file.to_string_lossy().to_string(),
                    "createdAt": "2026-01-02 00:00:00",
                }));
                s.library.push(json!({
                    "id": "lib-aud",
                    "title": "Track",
                    "kind": "audio",
                    "path": aud_file.to_string_lossy().to_string(),
                    "createdAt": "2026-01-01 00:00:00",
                }));
                s.library.push(json!({
                    "id": "lib-missing",
                    "title": "Ghost",
                    "kind": "video",
                    "path": video_dir.join("gone.mp4").to_string_lossy().to_string(),
                    "createdAt": "2025-12-31 00:00:00",
                }));
                s.library.push(json!({
                    "id": "lib-outside",
                    "title": "Outside",
                    "kind": "video",
                    "path": outside_file.to_string_lossy().to_string(),
                    "createdAt": "2025-12-30 00:00:00",
                }));
                Ok(())
            })
            .unwrap();

        let manager = DownloadManager::new(state, cfg, 1);

        let list = manager.list_library().unwrap();
        assert_eq!(list.len(), 4);
        assert_eq!(list[0]["fileExists"], true);
        assert_eq!(list[0]["sizeBytes"], 10);
        assert_eq!(list[2]["fileExists"], false);

        // Removing without deleting file preserves file on disk.
        manager.delete_library_item("lib-aud", false).unwrap();
        assert!(aud_file.exists());

        // Removing with delete_file removes media + sidecars + empty parent folder.
        manager.delete_library_item("lib-vid", true).unwrap();
        assert!(!vid_file.exists());
        assert!(!vid_info.exists());
        assert!(!vid_thumb.exists());
        assert!(!video_dir.exists());

        // Deleting outside allowed roots is rejected and keeps file intact.
        assert!(manager.delete_library_item("lib-outside", true).is_err());
        assert!(outside_file.exists());

        // Pruning missing removes the ghost entry.
        let pruned = manager.prune_missing_library_items().unwrap();
        assert_eq!(pruned, 1);
    }

    #[test]
    fn build_ytdlp_args_uses_per_job_audio_format() {
        let dir = TempDir::new().unwrap();
        let state = StateStore::new(dir.path().join("state.json"));
        let cfg = ConfigStore::load_from_root(dir.path());
        let manager = DownloadManager::new(state, cfg, 1);

        let job = json!({
            "url": "https://music.youtube.com/watch?v=abc",
            "kind": "audio",
            "audioFormat": "mp3",
        });
        let args = manager.build_ytdlp_args_with_cookies(&job, "out.%(ext)s", None);
        let idx = args.iter().position(|a| a == "--audio-format").unwrap();
        assert_eq!(args[idx + 1], "mp3");
    }
}

fn now_timestamp() -> String {
    Local::now().format("%Y-%m-%d %H:%M:%S").to_string()
}
