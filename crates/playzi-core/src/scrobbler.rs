use std::collections::BTreeMap;
use std::time::Duration;

use chrono::Utc;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::config::ConfigStore;
use crate::error::{CoreError, Result};
use crate::state::StateStore;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScrobbleTrack {
    pub title: String,
    #[serde(default)]
    pub artist: String,
    #[serde(default)]
    pub album: String,
    #[serde(default)]
    pub duration_secs: f64,
    #[serde(default)]
    pub listened_secs: f64,
    #[serde(default)]
    pub timestamp_unix: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScrobbleStatus {
    pub enabled: bool,
    pub listenbrainz_configured: bool,
    pub lastfm_configured: bool,
    pub pending_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlushOutcome {
    pub sent: usize,
    pub failed: usize,
    pub remaining: usize,
}

#[derive(Clone)]
pub struct ScrobblerManager {
    state: StateStore,
    config: ConfigStore,
    http: Client,
}

pub fn should_scrobble(listened_secs: f64, duration_secs: f64) -> bool {
    if listened_secs >= 240.0 {
        return true;
    }
    if duration_secs >= 30.0 {
        return listened_secs >= (duration_secs * 0.5);
    }
    listened_secs >= 30.0
}

impl ScrobblerManager {
    pub fn new(state: StateStore, config: ConfigStore) -> Self {
        let http = Client::builder()
            .timeout(Duration::from_secs(12))
            .user_agent("PlayziDesktop/1.4")
            .build()
            .unwrap_or_else(|_| Client::new());
        Self {
            state,
            config,
            http,
        }
    }

    pub fn status(&self) -> ScrobbleStatus {
        let cfg = self.config.snapshot();
        let pending_count = self
            .state
            .db()
            .and_then(|db| db.pending_scrobble_count())
            .unwrap_or(0);
        ScrobbleStatus {
            enabled: cfg.scrobbling_enabled,
            listenbrainz_configured: !cfg.listenbrainz_token.trim().is_empty(),
            lastfm_configured: !cfg.lastfm_api_key.trim().is_empty()
                && !cfg.lastfm_api_secret.trim().is_empty()
                && !cfg.lastfm_session_key.trim().is_empty(),
            pending_count,
        }
    }

    /// Evaluates scrobbling eligibility, enqueues to SQLite `scrobble_queue` for each configured
    /// provider, and immediately attempts to flush the queue (retaining failed items offline).
    pub async fn maybe_scrobble(&self, mut track: ScrobbleTrack) -> Result<FlushOutcome> {
        let cfg = self.config.snapshot();
        if !cfg.scrobbling_enabled || !should_scrobble(track.listened_secs, track.duration_secs) {
            return Ok(FlushOutcome {
                sent: 0,
                failed: 0,
                remaining: self.status().pending_count,
            });
        }
        if track.title.trim().is_empty() {
            return Ok(FlushOutcome {
                sent: 0,
                failed: 0,
                remaining: self.status().pending_count,
            });
        }
        if track.timestamp_unix <= 0 {
            track.timestamp_unix = Utc::now().timestamp();
        }
        if track.artist.trim().is_empty() {
            track.artist = "Unknown Artist".to_string();
        }

        let payload = serde_json::to_string(&track)?;
        let db = self.state.db()?;
        if !cfg.listenbrainz_token.trim().is_empty() {
            let _ = db.enqueue_scrobble("listenbrainz", &payload);
        }
        if !cfg.lastfm_api_key.trim().is_empty()
            && !cfg.lastfm_api_secret.trim().is_empty()
            && !cfg.lastfm_session_key.trim().is_empty()
        {
            let _ = db.enqueue_scrobble("lastfm", &payload);
        }

        self.flush_queue().await
    }

    pub async fn flush_queue(&self) -> Result<FlushOutcome> {
        let cfg = self.config.snapshot();
        let db = self.state.db()?;
        let pending = db.list_pending_scrobbles(50)?;
        let mut sent = 0usize;
        let mut failed = 0usize;

        for item in pending {
            let parsed: ScrobbleTrack = match serde_json::from_str(&item.payload_json) {
                Ok(t) => t,
                Err(_) => {
                    let _ = db.delete_scrobble(item.id);
                    continue;
                }
            };

            let res = match item.provider.as_str() {
                "listenbrainz" => {
                    if cfg.listenbrainz_token.trim().is_empty() {
                        Err(CoreError::Validation("ListenBrainz token missing".into()))
                    } else {
                        self.send_listenbrainz(&cfg.listenbrainz_token, &parsed)
                            .await
                    }
                }
                "lastfm" => {
                    if cfg.lastfm_api_key.trim().is_empty()
                        || cfg.lastfm_api_secret.trim().is_empty()
                        || cfg.lastfm_session_key.trim().is_empty()
                    {
                        Err(CoreError::Validation("Last.fm credentials missing".into()))
                    } else {
                        self.send_lastfm(
                            &cfg.lastfm_api_key,
                            &cfg.lastfm_api_secret,
                            &cfg.lastfm_session_key,
                            &parsed,
                        )
                        .await
                    }
                }
                _ => {
                    let _ = db.delete_scrobble(item.id);
                    continue;
                }
            };

            match res {
                Ok(()) => {
                    let _ = db.delete_scrobble(item.id);
                    sent += 1;
                }
                Err(err) => {
                    let _ = db.mark_scrobble_failed(item.id, &err.to_string());
                    failed += 1;
                }
            }
        }

        let remaining = db.pending_scrobble_count().unwrap_or(0);
        Ok(FlushOutcome {
            sent,
            failed,
            remaining,
        })
    }

    async fn send_listenbrainz(&self, token: &str, track: &ScrobbleTrack) -> Result<()> {
        let mut meta = json!({
            "artist_name": track.artist.trim(),
            "track_name": track.title.trim(),
        });
        if !track.album.trim().is_empty() {
            meta["release_name"] = json!(track.album.trim());
        }
        let body = json!({
            "listen_type": "single",
            "payload": [{
                "listened_at": track.timestamp_unix,
                "track_metadata": meta,
            }]
        });

        let resp = self
            .http
            .post("https://api.listenbrainz.org/1/submit-listens")
            .header("Authorization", format!("Token {}", token.trim()))
            .json(&body)
            .send()
            .await
            .map_err(|e| CoreError::External(format!("ListenBrainz request failed: {e}")))?;

        if !resp.status().is_success() {
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            return Err(CoreError::External(format!(
                "ListenBrainz HTTP {status}: {text}"
            )));
        }
        Ok(())
    }

    async fn send_lastfm(
        &self,
        api_key: &str,
        api_secret: &str,
        session_key: &str,
        track: &ScrobbleTrack,
    ) -> Result<()> {
        let mut params = BTreeMap::new();
        params.insert("api_key".to_string(), api_key.trim().to_string());
        params.insert("artist".to_string(), track.artist.trim().to_string());
        params.insert("method".to_string(), "track.scrobble".to_string());
        params.insert("sk".to_string(), session_key.trim().to_string());
        params.insert("timestamp".to_string(), track.timestamp_unix.to_string());
        params.insert("track".to_string(), track.title.trim().to_string());
        if !track.album.trim().is_empty() {
            params.insert("album".to_string(), track.album.trim().to_string());
        }

        let mut sig_input = String::new();
        for (k, v) in &params {
            sig_input.push_str(k);
            sig_input.push_str(v);
        }
        sig_input.push_str(api_secret.trim());
        let api_sig = md5_hex(sig_input.as_bytes());
        params.insert("api_sig".to_string(), api_sig);
        params.insert("format".to_string(), "json".to_string());

        let resp = self
            .http
            .post("https://ws.audioscrobbler.com/2.0/")
            .form(&params)
            .send()
            .await
            .map_err(|e| CoreError::External(format!("Last.fm request failed: {e}")))?;

        if !resp.status().is_success() {
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            return Err(CoreError::External(format!("Last.fm HTTP {status}: {text}")));
        }
        let body: serde_json::Value = resp
            .json()
            .await
            .map_err(|e| CoreError::External(format!("Last.fm invalid JSON: {e}")))?;
        if let Some(code) = body.get("error").and_then(|v| v.as_i64()) {
            let msg = body
                .get("message")
                .and_then(|v| v.as_str())
                .unwrap_or("Unknown Last.fm error");
            return Err(CoreError::External(format!("Last.fm error {code}: {msg}")));
        }
        Ok(())
    }
}

/// Minimal RFC 1321 MD5 digest for Last.fm `api_sig` (no extra crate dependency).
pub fn md5_hex(data: &[u8]) -> String {
    const S: [u32; 64] = [
        7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5,
        9, 14, 20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10,
        15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
    ];
    const K: [u32; 64] = [
        0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613,
        0xfd469501, 0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193,
        0xa679438e, 0x49b40821, 0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d,
        0x02441453, 0xd8a1e681, 0xe7d3fbc8, 0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed,
        0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a, 0xfffa3942, 0x8771f681, 0x6d9d6122,
        0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70, 0x289b7ec6, 0xeaa127fa,
        0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665, 0xf4292244,
        0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
        0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb,
        0xeb86d391,
    ];

    let mut msg = data.to_vec();
    let bit_len = (data.len() as u64).wrapping_mul(8);
    msg.push(0x80);
    while (msg.len() % 64) != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_le_bytes());

    let mut a0: u32 = 0x67452301;
    let mut b0: u32 = 0xefcdab89;
    let mut c0: u32 = 0x98badcfe;
    let mut d0: u32 = 0x10325476;

    for chunk in msg.chunks_exact(64) {
        let mut m = [0u32; 16];
        for (i, word) in m.iter_mut().enumerate() {
            *word = u32::from_le_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }
        let (mut a, mut b, mut c, mut d) = (a0, b0, c0, d0);
        for i in 0..64 {
            let (f, g) = match i {
                0..=15 => ((b & c) | ((!b) & d), i),
                16..=31 => ((d & b) | ((!d) & c), (5 * i + 1) % 16),
                32..=47 => (b ^ c ^ d, (3 * i + 5) % 16),
                _ => (c ^ (b | (!d)), (7 * i) % 16),
            };
            let temp = d;
            d = c;
            c = b;
            let sum = a.wrapping_add(f).wrapping_add(K[i]).wrapping_add(m[g]);
            b = b.wrapping_add(sum.rotate_left(S[i]));
            a = temp;
        }
        a0 = a0.wrapping_add(a);
        b0 = b0.wrapping_add(b);
        c0 = c0.wrapping_add(c);
        d0 = d0.wrapping_add(d);
    }

    let mut out = [0u8; 16];
    out[0..4].copy_from_slice(&a0.to_le_bytes());
    out[4..8].copy_from_slice(&b0.to_le_bytes());
    out[8..12].copy_from_slice(&c0.to_le_bytes());
    out[12..16].copy_from_slice(&d0.to_le_bytes());
    hex::encode(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn md5_matches_rfc1321_vectors() {
        assert_eq!(md5_hex(b""), "d41d8cd98f00b204e9800998ecf8427e");
        assert_eq!(md5_hex(b"abc"), "900150983cd24fb0d6963f7d28e17f72");
        assert_eq!(
            md5_hex(b"message digest"),
            "f96b697d7cb7938d525a2f31aaf161d0"
        );
    }

    #[test]
    fn scrobble_threshold_rules() {
        assert!(!should_scrobble(25.0, 180.0));
        assert!(should_scrobble(90.0, 180.0));
        assert!(should_scrobble(240.0, 900.0));
        assert!(should_scrobble(35.0, 0.0));
    }
}
