use super::*;

#[derive(Debug, Clone)]
pub(super) struct CacheEntry<T> {
    pub(super) inserted_at: Instant,
    pub(super) value: T,
}

#[derive(Debug)]
pub(super) struct TtlCache<T> {
    pub(super) ttl: Duration,
    pub(super) max_entries: usize,
    pub(super) entries: Mutex<HashMap<String, CacheEntry<T>>>,
}

impl<T: Clone> TtlCache<T> {
    pub(super) fn new(ttl: Duration, max_entries: usize) -> Self {
        Self {
            ttl,
            max_entries,
            entries: Mutex::new(HashMap::new()),
        }
    }

    pub(super) fn get(&self, key: &str) -> Option<T> {
        let mut guard = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        let entry = guard.get(key)?;
        if entry.inserted_at.elapsed() > self.ttl {
            guard.remove(key);
            return None;
        }
        Some(entry.value.clone())
    }

    pub(super) fn set(&self, key: String, value: T) {
        let mut guard = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        if guard.len() >= self.max_entries {
            if let Some(oldest_key) = guard
                .iter()
                .min_by_key(|(_, e)| e.inserted_at)
                .map(|(k, _)| k.clone())
            {
                guard.remove(&oldest_key);
            }
        }
        guard.insert(
            key,
            CacheEntry {
                inserted_at: Instant::now(),
                value,
            },
        );
    }
}

