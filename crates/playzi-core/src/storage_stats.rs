use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::config::AppConfig;
use crate::error::{CoreError, Result};

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StorageBucket {
    pub bytes: u64,
    pub files: usize,
    pub path: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StorageStats {
    pub downloads: StorageBucket,
    pub thumbs: StorageBucket,
    pub cache: StorageBucket,
    pub logs: StorageBucket,
    pub total_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ClearStorageResult {
    pub target: String,
    pub freed_bytes: u64,
    pub removed_files: usize,
    pub stats: StorageStats,
}

fn dir_usage(path: &Path) -> (u64, usize) {
    if !path.exists() {
        return (0, 0);
    }
    if path.is_file() {
        let len = fs::metadata(path).map(|m| m.len()).unwrap_or(0);
        return (len, 1);
    }
    let mut bytes = 0u64;
    let mut files = 0usize;
    let mut stack = vec![path.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_dir() {
                stack.push(p);
            } else if let Ok(meta) = entry.metadata() {
                bytes = bytes.saturating_add(meta.len());
                files += 1;
            }
        }
    }
    (bytes, files)
}

fn clear_dir_contents(dir: &Path) -> (u64, usize) {
    if !dir.exists() || !dir.is_dir() {
        return (0, 0);
    }
    let (bytes, files) = dir_usage(dir);
    let Ok(entries) = fs::read_dir(dir) else {
        return (0, 0);
    };
    for entry in entries.flatten() {
        let p = entry.path();
        if p.is_dir() {
            let _ = fs::remove_dir_all(&p);
        } else {
            let _ = fs::remove_file(&p);
        }
    }
    let (rem_bytes, rem_files) = dir_usage(dir);
    (bytes.saturating_sub(rem_bytes), files.saturating_sub(rem_files))
}

/// Computes disk usage statistics across Playzi's media, thumbnail, cache, and log directories.
pub fn compute_storage_stats(cfg: &AppConfig) -> StorageStats {
    // Deduplicate nested roots (e.g., default media/Videos and media/Musica inside media_root)
    // so files are never double-counted.
    let mut canonical_roots: Vec<PathBuf> = Vec::new();
    for root in cfg.allowed_media_roots() {
        let resolved = root.canonicalize().unwrap_or(root);
        if !resolved.exists() {
            continue;
        }
        if canonical_roots
            .iter()
            .any(|existing| resolved.starts_with(existing))
        {
            continue;
        }
        canonical_roots.retain(|existing| !existing.starts_with(&resolved));
        canonical_roots.push(resolved);
    }

    let mut dl_bytes = 0u64;
    let mut dl_files = 0usize;
    for root in &canonical_roots {
        let (b, f) = dir_usage(root);
        dl_bytes = dl_bytes.saturating_add(b);
        dl_files += f;
    }

    let thumbs_dir = cfg.data_dir.join("thumbs");
    let (th_bytes, th_files) = dir_usage(&thumbs_dir);

    let cache_dirs = [
        cfg.data_dir.join("ytdlp_cache"),
        cfg.data_dir.join("playback-cache"),
        cfg.data_dir.join("lyrics_cache"),
    ];
    let mut cache_bytes = 0u64;
    let mut cache_files = 0usize;
    for d in &cache_dirs {
        let (b, f) = dir_usage(d);
        cache_bytes = cache_bytes.saturating_add(b);
        cache_files += f;
    }

    let log_file = cfg.data_dir.join("web-player.log");
    let (log_bytes, log_files) = dir_usage(&log_file);

    let total_bytes = dl_bytes
        .saturating_add(th_bytes)
        .saturating_add(cache_bytes)
        .saturating_add(log_bytes);

    StorageStats {
        downloads: StorageBucket {
            bytes: dl_bytes,
            files: dl_files,
            path: cfg.media_root.to_string_lossy().to_string(),
        },
        thumbs: StorageBucket {
            bytes: th_bytes,
            files: th_files,
            path: thumbs_dir.to_string_lossy().to_string(),
        },
        cache: StorageBucket {
            bytes: cache_bytes,
            files: cache_files,
            path: cfg.data_dir.to_string_lossy().to_string(),
        },
        logs: StorageBucket {
            bytes: log_bytes,
            files: log_files,
            path: log_file.to_string_lossy().to_string(),
        },
        total_bytes,
    }
}

/// Clears a specific safe storage target (`"thumbs"`, `"cache"`, `"logs"`, or `"all_temp"`).
pub fn clear_storage_target(cfg: &AppConfig, target: &str) -> Result<ClearStorageResult> {
    let normalized = target.trim().to_ascii_lowercase();
    let (mut freed_bytes, mut removed_files) = (0u64, 0usize);

    match normalized.as_str() {
        "thumbs" => {
            let (b, f) = clear_dir_contents(&cfg.data_dir.join("thumbs"));
            freed_bytes += b;
            removed_files += f;
        }
        "cache" => {
            for sub in ["ytdlp_cache", "playback-cache", "lyrics_cache"] {
                let (b, f) = clear_dir_contents(&cfg.data_dir.join(sub));
                freed_bytes += b;
                removed_files += f;
            }
        }
        "logs" => {
            let log_file = cfg.data_dir.join("web-player.log");
            if log_file.exists() {
                let len = fs::metadata(&log_file).map(|m| m.len()).unwrap_or(0);
                if fs::write(&log_file, b"").is_ok() {
                    freed_bytes += len;
                    removed_files += 1;
                }
            }
        }
        "all_temp" => {
            let (b1, f1) = clear_dir_contents(&cfg.data_dir.join("thumbs"));
            freed_bytes += b1;
            removed_files += f1;
            for sub in ["ytdlp_cache", "playback-cache", "lyrics_cache"] {
                let (b, f) = clear_dir_contents(&cfg.data_dir.join(sub));
                freed_bytes += b;
                removed_files += f;
            }
            let log_file = cfg.data_dir.join("web-player.log");
            if log_file.exists() {
                let len = fs::metadata(&log_file).map(|m| m.len()).unwrap_or(0);
                if fs::write(&log_file, b"").is_ok() {
                    freed_bytes += len;
                    removed_files += 1;
                }
            }
        }
        _ => {
            return Err(CoreError::Validation(format!(
                "Unsupported storage clear target: {target}"
            )));
        }
    }

    let stats = compute_storage_stats(cfg);
    Ok(ClearStorageResult {
        target: normalized,
        freed_bytes,
        removed_files,
        stats,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::ConfigStore;
    use tempfile::TempDir;

    #[test]
    fn stats_and_clear_temp_targets_preserve_downloads() {
        let dir = TempDir::new().unwrap();
        let store = ConfigStore::load_from_root(dir.path());
        let cfg = store.snapshot();
        cfg.ensure_dirs().unwrap();

        fs::write(cfg.media_root.join("song.opus"), vec![1u8; 2048]).unwrap();
        fs::create_dir_all(cfg.data_dir.join("thumbs")).unwrap();
        fs::write(cfg.data_dir.join("thumbs").join("a.webp"), vec![2u8; 512]).unwrap();
        fs::create_dir_all(cfg.data_dir.join("ytdlp_cache")).unwrap();
        fs::write(cfg.data_dir.join("ytdlp_cache").join("c.json"), vec![3u8; 256]).unwrap();
        fs::write(cfg.data_dir.join("web-player.log"), vec![4u8; 128]).unwrap();

        let stats = compute_storage_stats(&cfg);
        assert_eq!(stats.downloads.bytes, 2048);
        assert_eq!(stats.thumbs.bytes, 512);
        assert_eq!(stats.cache.bytes, 256);
        assert_eq!(stats.logs.bytes, 128);
        assert_eq!(stats.total_bytes, 2048 + 512 + 256 + 128);

        let cleared = clear_storage_target(&cfg, "thumbs").unwrap();
        assert_eq!(cleared.freed_bytes, 512);
        assert_eq!(cleared.stats.thumbs.bytes, 0);
        assert_eq!(cleared.stats.downloads.bytes, 2048);

        let cleared_all = clear_storage_target(&cfg, "all_temp").unwrap();
        assert_eq!(cleared_all.stats.cache.bytes, 0);
        assert_eq!(cleared_all.stats.logs.bytes, 0);
        assert_eq!(cleared_all.stats.downloads.bytes, 2048);
    }
}
