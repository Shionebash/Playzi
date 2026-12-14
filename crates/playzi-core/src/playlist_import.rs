use std::time::Duration;

use regex::Regex;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::{CoreError, Result};
use crate::youtube::extract_video_id;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ImportCandidate {
    pub title: String,
    #[serde(default)]
    pub artist: String,
    pub query: String,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub duration_secs: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsedImportPlaylist {
    pub suggested_name: String,
    pub format: String,
    pub candidates: Vec<ImportCandidate>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedImportItem {
    pub query: String,
    pub original_title: String,
    pub original_artist: String,
    pub matched: bool,
    pub confidence: f32,
    pub item: Option<Value>,
}

/// Parses `.m3u` / `.m3u8`, JSON track lists, or plain `Artist - Title` / URL lines.
pub fn parse_import_text(raw: &str, fallback_name: Option<&str>) -> ParsedImportPlaylist {
    let trimmed = raw.trim().trim_start_matches('\u{feff}');
    let default_name = fallback_name
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Playlist importada")
        .to_string();

    if trimmed.is_empty() {
        return ParsedImportPlaylist {
            suggested_name: default_name,
            format: "empty".into(),
            candidates: Vec::new(),
        };
    }

    // 1. JSON array or object with `items` / `tracks`
    if trimmed.starts_with('[') || trimmed.starts_with('{') {
        if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
            let name = val
                .get("name")
                .or_else(|| val.get("title"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
                .unwrap_or_else(|| default_name.clone());
            let arr = val
                .as_array()
                .or_else(|| val.get("tracks").and_then(Value::as_array))
                .or_else(|| val.get("items").and_then(Value::as_array));
            if let Some(entries) = arr {
                let mut candidates = Vec::new();
                for e in entries {
                    let title = e
                        .get("title")
                        .or_else(|| e.get("name"))
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim()
                        .to_string();
                    let artist = e
                        .get("artist")
                        .or_else(|| e.get("channel"))
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim()
                        .to_string();
                    let url = e
                        .get("url")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim()
                        .to_string();
                    if title.is_empty() && url.is_empty() {
                        continue;
                    }
                    let query = if !artist.is_empty() && !title.is_empty() {
                        format!("{artist} - {title}")
                    } else if !title.is_empty() {
                        title.clone()
                    } else {
                        url.clone()
                    };
                    candidates.push(ImportCandidate {
                        title: if title.is_empty() { query.clone() } else { title },
                        artist,
                        query,
                        url,
                        duration_secs: e.get("duration").and_then(Value::as_f64),
                    });
                }
                if !candidates.is_empty() {
                    return ParsedImportPlaylist {
                        suggested_name: name,
                        format: "json".into(),
                        candidates,
                    };
                }
            }
        }
    }

    // 2. M3U / M3U8 format
    if trimmed.contains("#EXTM3U") || trimmed.contains("#EXTINF:") {
        let mut suggested_name = default_name;
        let mut candidates = Vec::new();
        let mut pending_meta: Option<(Option<f64>, String, String)> = None;

        for line in trimmed.lines() {
            let line = line.trim();
            if line.is_empty() {
                continue;
            }
            if let Some(pl_name) = line.strip_prefix("#PLAYLIST:") {
                let cleaned = pl_name.trim();
                if !cleaned.is_empty() {
                    suggested_name = cleaned.to_string();
                }
                continue;
            }
            if let Some(ext) = line.strip_prefix("#EXTINF:") {
                let (dur_str, label) = ext.split_once(',').unwrap_or(("", ext));
                let dur = dur_str.trim().parse::<f64>().ok().filter(|d| *d > 0.0);
                let (artist, title) = split_artist_title(label.trim());
                pending_meta = Some((dur, artist, title));
                continue;
            }
            if line.starts_with('#') {
                continue;
            }

            let url = if line.starts_with("http://") || line.starts_with("https://") {
                line.to_string()
            } else {
                String::new()
            };
            if let Some((dur, artist, title)) = pending_meta.take() {
                let query = if !artist.is_empty() {
                    format!("{artist} - {title}")
                } else {
                    title.clone()
                };
                candidates.push(ImportCandidate {
                    title,
                    artist,
                    query,
                    url,
                    duration_secs: dur,
                });
            } else {
                let label = if !url.is_empty() {
                    url.clone()
                } else {
                    std::path::Path::new(line)
                        .file_stem()
                        .and_then(|s| s.to_str())
                        .unwrap_or(line)
                        .to_string()
                };
                let (artist, title) = split_artist_title(&label);
                let query = if !artist.is_empty() {
                    format!("{artist} - {title}")
                } else {
                    title.clone()
                };
                candidates.push(ImportCandidate {
                    title,
                    artist,
                    query,
                    url,
                    duration_secs: None,
                });
            }
        }

        if let Some((dur, artist, title)) = pending_meta.take() {
            let query = if !artist.is_empty() {
                format!("{artist} - {title}")
            } else {
                title.clone()
            };
            candidates.push(ImportCandidate {
                title,
                artist,
                query,
                url: String::new(),
                duration_secs: dur,
            });
        }

        return ParsedImportPlaylist {
            suggested_name,
            format: "m3u".into(),
            candidates,
        };
    }

    // 3. Plain text lines ("Artist - Title" or direct URLs)
    let mut candidates = Vec::new();
    for line in trimmed.lines() {
        let line = line.trim().trim_start_matches(|c: char| c == '-' || c == '*' || c == '•').trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let is_url = line.starts_with("http://") || line.starts_with("https://");
        let (artist, title) = if is_url {
            (String::new(), line.to_string())
        } else {
            split_artist_title(line)
        };
        let query = if !artist.is_empty() {
            format!("{artist} - {title}")
        } else {
            title.clone()
        };
        candidates.push(ImportCandidate {
            title,
            artist,
            query,
            url: if is_url { line.to_string() } else { String::new() },
            duration_secs: None,
        });
    }

    ParsedImportPlaylist {
        suggested_name: default_name,
        format: "text".into(),
        candidates,
    }
}

/// Best-effort public web playlist parser (extracts title + track candidates from public HTML
/// metadata such as Spotify/SoundCloud/Apple Music OpenGraph & JSON-LD tags).
pub async fn fetch_public_playlist_url(url: &str) -> Result<ParsedImportPlaylist> {
    let clean = url.trim();
    if !(clean.starts_with("http://") || clean.starts_with("https://")) {
        return Err(CoreError::Validation("URL inválida para importar playlist".into()));
    }
    let client = Client::builder()
        .timeout(Duration::from_secs(15))
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Playzi/1.4")
        .build()
        .map_err(|e| CoreError::External(format!("HTTP client error: {e}")))?;

    let resp = client
        .get(clean)
        .send()
        .await
        .map_err(|e| CoreError::External(format!("No se pudo descargar la URL: {e}")))?;
    if !resp.status().is_success() {
        return Err(CoreError::External(format!(
            "La página respondió con HTTP {}",
            resp.status()
        )));
    }
    let html = resp
        .text()
        .await
        .map_err(|e| CoreError::External(format!("Error leyendo respuesta HTML: {e}")))?;

    // If the URL actually returned an M3U or JSON playlist directly
    if html.trim_start().starts_with("#EXTM3U")
        || html.trim_start().starts_with('[')
        || html.trim_start().starts_with('{')
    {
        return Ok(parse_import_text(&html, None));
    }

    let title_re = Regex::new(r#"(?i)<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']"#).unwrap();
    let suggested_name = title_re
        .captures(&html)
        .and_then(|c| c.get(1))
        .map(|m| decode_html_entities(m.as_str()))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "Playlist importada".to_string());

    let mut candidates = Vec::new();

    // Parse JSON-LD MusicPlaylist / ItemList if present
    let ld_re = Regex::new(r#"(?is)<script[^>]+type=["']application/ld\+json["'][^>]*>(.*?)</script>"#).unwrap();
    for cap in ld_re.captures_iter(&html) {
        if let Some(raw_json) = cap.get(1).map(|m| m.as_str().trim()) {
            if let Ok(val) = serde_json::from_str::<Value>(raw_json) {
                extract_json_ld_tracks(&val, &mut candidates);
            }
        }
    }

    // Fallback: Spotify / generic track aria-labels or meta music:song_disc
    if candidates.is_empty() {
        let desc_re = Regex::new(r#"(?i)<meta[^>]+name=["']music:song["'][^>]+content=["']([^"']+)["']"#).unwrap();
        for cap in desc_re.captures_iter(&html).take(100) {
            if let Some(song_url) = cap.get(1).map(|m| m.as_str().trim()) {
                candidates.push(ImportCandidate {
                    title: song_url.to_string(),
                    artist: String::new(),
                    query: song_url.to_string(),
                    url: song_url.to_string(),
                    duration_secs: None,
                });
            }
        }
    }

    if candidates.is_empty() {
        return Err(CoreError::External(
            "No se pudieron extraer canciones automáticamente de esa URL pública (puede requerir sesión o JS). Exporta la playlist a .m3u/.m3u8 o pega la lista en formato 'Artista - Canción'.".into(),
        ));
    }

    Ok(ParsedImportPlaylist {
        suggested_name,
        format: "url".into(),
        candidates,
    })
}

pub fn score_candidate_match(candidate: &ImportCandidate, item: &Value) -> f32 {
    if !candidate.url.is_empty() {
        if let (Some(a), Some(b)) = (
            extract_video_id(&candidate.url),
            item.get("url")
                .and_then(Value::as_str)
                .and_then(extract_video_id),
        ) {
            if a == b {
                return 1.0;
            }
        }
    }
    let item_title = item
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_lowercase();
    let item_channel = item
        .get("channel")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_lowercase();
    let q_words: Vec<String> = candidate
        .query
        .to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| w.len() >= 2)
        .map(ToString::to_string)
        .collect();
    if q_words.is_empty() {
        return 0.5;
    }
    let haystack = format!("{item_title} {item_channel}");
    let hits = q_words.iter().filter(|w| haystack.contains(w.as_str())).count();
    (hits as f32 / q_words.len() as f32).clamp(0.1, 0.99)
}

fn extract_json_ld_tracks(val: &Value, out: &mut Vec<ImportCandidate>) {
    if let Some(arr) = val.as_array() {
        for item in arr {
            extract_json_ld_tracks(item, out);
        }
        return;
    }
    let Some(obj) = val.as_object() else {
        return;
    };
    if let Some(tracks) = obj.get("track").and_then(Value::as_array) {
        for t in tracks {
            let title = t
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string();
            if title.is_empty() {
                continue;
            }
            let artist = t
                .get("byArtist")
                .and_then(|a| {
                    a.get("name")
                        .and_then(Value::as_str)
                        .or_else(|| a.as_array().and_then(|arr| arr.first()).and_then(|x| x.get("name")).and_then(Value::as_str))
                        .or_else(|| a.as_str())
                })
                .unwrap_or("")
                .trim()
                .to_string();
            let query = if !artist.is_empty() {
                format!("{artist} - {title}")
            } else {
                title.clone()
            };
            out.push(ImportCandidate {
                title,
                artist,
                query,
                url: String::new(),
                duration_secs: None,
            });
        }
    }
}

fn split_artist_title(raw: &str) -> (String, String) {
    if let Some((left, right)) = raw.split_once(" - ") {
        let a = left.trim();
        let t = right.trim();
        if !a.is_empty() && !t.is_empty() {
            return (a.to_string(), t.to_string());
        }
    }
    (String::new(), raw.trim().to_string())
}

fn decode_html_entities(s: &str) -> String {
    s.replace("&amp;", "&")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_m3u8_json_and_plain_text() {
        let m3u = "#EXTM3U\n#PLAYLIST:Synthwave Mix\n#EXTINF:215,Kavinsky - Nightcall\nhttps://example.com/1.mp3\n#EXTINF:190,Timecop1983 - On the Run\nlocal_file.mp3\n";
        let parsed = parse_import_text(m3u, None);
        assert_eq!(parsed.format, "m3u");
        assert_eq!(parsed.suggested_name, "Synthwave Mix");
        assert_eq!(parsed.candidates.len(), 2);
        assert_eq!(parsed.candidates[0].artist, "Kavinsky");
        assert_eq!(parsed.candidates[0].title, "Nightcall");
        assert_eq!(parsed.candidates[0].duration_secs, Some(215.0));

        let plain = "Daft Punk - Instant Crush\nhttps://www.youtube.com/watch?v=a5uQMwRMHcs\n";
        let parsed_plain = parse_import_text(plain, Some("Mi Lista"));
        assert_eq!(parsed_plain.format, "text");
        assert_eq!(parsed_plain.candidates.len(), 2);
        assert_eq!(parsed_plain.candidates[0].query, "Daft Punk - Instant Crush");
        assert!(parsed_plain.candidates[1].url.contains("a5uQMwRMHcs"));
    }
}
