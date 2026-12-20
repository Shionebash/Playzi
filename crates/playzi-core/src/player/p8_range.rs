//! Serve a single open-ended local request with bounded upstream ranges.
//! Keep the byte offsets mpv sees unchanged, including after a seek.
use super::loopback_proxy::fetch_upstream;
use crate::player::PlayerManager;
use tokio::{io::AsyncWriteExt, net::TcpStream};

fn offset(range: Option<&str>) -> Option<u64> {
    match range {
        None => Some(0),
        Some(r) => r.strip_prefix("bytes=")?.strip_suffix('-')?.parse().ok(),
    }
}
fn checked_span(value: &str, start: u64, last: u64, total: u64) -> Option<u64> {
    let (span, len) = value.strip_prefix("bytes ")?.split_once('/')?;
    let (a, b) = span.split_once('-')?;
    let end = b.parse::<u64>().ok()?;
    (len.parse::<u64>().ok()? == total
        && a.parse::<u64>().ok()? == start
        && start <= end
        && end <= last
        && end < total)
        .then_some(end)
}

// Ok(false) is only allowed before emitting headers, so the original relay can take over.
pub(super) async fn relay(
    socket: &mut TcpStream,
    player: &PlayerManager,
    client: &reqwest::Client,
    vid: &str,
    itag: &str,
    range: Option<&str>,
    total: u64,
) -> Result<bool, String> {
    let Some(mut pos) = offset(range).filter(|p| *p < total) else {
        return Ok(false);
    };
    let mut started = false;
    while pos < total {
        let Some(entry) = player.resolve_yt_stream_entry(vid, itag) else {
            return Ok(started);
        };
        if entry.content_length != Some(total) || entry.len_mismatch {
            return Ok(started);
        }
        let size = if started { 1024 * 1024 } else { 256 * 1024 };
        let last = pos.saturating_add(size - 1).min(total - 1);
        let requested = format!("bytes={pos}-{last}");
        let mut resp = fetch_upstream(
            client,
            &entry.url,
            Some(&requested),
            entry.user_agent.as_deref(),
        )
        .await
        .map_err(|_| "P8 upstream request failed")?;
        if !started && resp.status() != 206 {
            return Ok(false);
        }
        if matches!(resp.status().as_u16(), 403 | 410) && entry.can_refresh_on_403() {
            let watch = format!("https://www.youtube.com/watch?v={vid}");
            player
                .ensure_yt_stream_upgraded(vid, &watch)
                .await
                .map_err(|_| "P8 refresh failed")?;
            let fresh = player
                .resolve_yt_stream_entry(vid, itag)
                .ok_or("P8 missing stream")?;
            if fresh.content_length != Some(total) || fresh.len_mismatch {
                return Err("P8 source length changed".into());
            }
            resp = fetch_upstream(
                client,
                &fresh.url,
                Some(&requested),
                fresh.user_agent.as_deref(),
            )
            .await
            .map_err(|_| "P8 retry failed")?;
        }
        let end = resp
            .headers()
            .get("content-range")
            .and_then(|v| v.to_str().ok())
            .and_then(|s| checked_span(s, pos, last, total))
            .filter(|_| resp.status() == 206);
        let Some(end) = end else { return Ok(started) };
        if !started {
            let status = if range.is_some() {
                format!(
                    "206 Partial Content\r\nContent-Range: bytes {pos}-{}/{total}",
                    total - 1
                )
            } else {
                "200 OK".into()
            };
            let mime = resp
                .headers()
                .get("content-type")
                .and_then(|v| v.to_str().ok())
                .unwrap_or("application/octet-stream");
            let head = format!(
                "HTTP/1.1 {status}\r\nContent-Type: {mime}\r\nContent-Length: {}\r\nAccept-Ranges: bytes\r\nConnection: close\r\n\r\n",
                total - pos
            );
            socket
                .write_all(head.as_bytes())
                .await
                .map_err(|e| e.to_string())?;
            started = true;
        }
        while let Some(chunk) = resp.chunk().await.map_err(|_| "P8 read failed")? {
            if chunk.len() as u64 > end + 1 - pos {
                return Err("P8 oversized response".into());
            }
            socket.write_all(&chunk).await.map_err(|e| e.to_string())?;
            pos += chunk.len() as u64;
        }
        if pos != end + 1 {
            return Err("P8 truncated response".into());
        }
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn p8_open_ranges() {
        assert_eq!(offset(None), Some(0));
        assert_eq!(offset(Some("bytes=145-")), Some(145));
        for s in ["bytes=-15", "bytes=0-99", "bytes=0-,3-", "other"] {
            assert_eq!(offset(Some(s)), None)
        }
    }
    #[test]
    fn p8_reject_wrong_offsets() {
        assert_eq!(checked_span("bytes 50-99/100", 50, 99, 100), Some(99));
        for s in [
            "bytes 0-99/100",
            "bytes 50-100/100",
            "bytes 50-49/100",
            "bytes 50-99/101",
            "bytes 50-99/*",
        ] {
            assert_eq!(checked_span(s, 50, 99, 100), None)
        }
    }
}
