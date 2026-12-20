use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, LazyLock};
use tokio::sync::{Notify, Semaphore, watch};

use super::*;

pub const MAX_PROXY_BODY_BYTES: usize = 16 * 1024 * 1024;
pub const MAX_AGGREGATE_PROXY_BYTES: usize = 48 * 1024 * 1024;
pub const MAX_CONCURRENT_PROXY_REQUESTS: usize = 8;
const PROXY_BUDGET_WAIT_TIMEOUT: Duration = Duration::from_secs(2);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyMetricsSnapshot {
    pub active_requests: usize,
    pub reserved_bytes: usize,
    pub peak_reserved_bytes: usize,
    pub total_cancelled: u64,
    pub total_budget_rejections: u64,
    pub max_aggregate_bytes: usize,
    pub max_per_response_bytes: usize,
    pub max_concurrent_requests: usize,
}

struct ProxyBudget {
    max_aggregate_bytes: usize,
    max_per_response_bytes: usize,
    max_concurrent: usize,
    concurrency: Arc<Semaphore>,
    active_requests: AtomicUsize,
    reserved_bytes: AtomicUsize,
    peak_reserved_bytes: AtomicUsize,
    total_cancelled: AtomicU64,
    total_budget_rejections: AtomicU64,
    notify: Notify,
    cancel_tx: watch::Sender<u64>,
}

impl ProxyBudget {
    fn new(max_aggregate_bytes: usize, max_per_response_bytes: usize, max_concurrent: usize) -> Self {
        let (cancel_tx, _) = watch::channel(0u64);
        Self {
            max_aggregate_bytes,
            max_per_response_bytes,
            max_concurrent,
            concurrency: Arc::new(Semaphore::new(max_concurrent)),
            active_requests: AtomicUsize::new(0),
            reserved_bytes: AtomicUsize::new(0),
            peak_reserved_bytes: AtomicUsize::new(0),
            total_cancelled: AtomicU64::new(0),
            total_budget_rejections: AtomicU64::new(0),
            notify: Notify::new(),
            cancel_tx,
        }
    }

    fn subscribe_cancel(&self) -> (u64, watch::Receiver<u64>) {
        let rx = self.cancel_tx.subscribe();
        let epoch = *rx.borrow();
        (epoch, rx)
    }

    fn cancel_inflight(&self) -> u64 {
        let next = *self.cancel_tx.borrow() + 1;
        let _ = self.cancel_tx.send(next);
        next
    }

    fn record_cancelled(&self) {
        self.total_cancelled.fetch_add(1, Ordering::Relaxed);
    }

    fn try_reserve_bytes(&self, amount: usize) -> bool {
        if amount == 0 {
            return true;
        }
        let mut cur = self.reserved_bytes.load(Ordering::Relaxed);
        loop {
            let next = cur.saturating_add(amount);
            if next > self.max_aggregate_bytes {
                return false;
            }
            match self.reserved_bytes.compare_exchange_weak(
                cur,
                next,
                Ordering::AcqRel,
                Ordering::Relaxed,
            ) {
                Ok(_) => {
                    self.peak_reserved_bytes.fetch_max(next, Ordering::Relaxed);
                    return true;
                }
                Err(actual) => cur = actual,
            }
        }
    }

    fn release_bytes(&self, amount: usize) {
        if amount == 0 {
            return;
        }
        self.reserved_bytes.fetch_sub(amount, Ordering::AcqRel);
        self.notify.notify_waiters();
    }

    async fn reserve_bytes_or_wait(
        &self,
        amount: usize,
        cancel_epoch: u64,
        cancel_rx: &mut watch::Receiver<u64>,
    ) -> Result<()> {
        if amount > self.max_per_response_bytes {
            self.total_budget_rejections.fetch_add(1, Ordering::Relaxed);
            return Err(CoreError::External(format!(
                "Stream proxy response too large ({amount} bytes)"
            )));
        }
        if self.try_reserve_bytes(amount) {
            return Ok(());
        }
        let deadline = tokio::time::Instant::now() + PROXY_BUDGET_WAIT_TIMEOUT;
        loop {
            if *cancel_rx.borrow() != cancel_epoch {
                self.record_cancelled();
                return Err(CoreError::External("Stream proxy request cancelled".into()));
            }
            let notified = self.notify.notified();
            if self.try_reserve_bytes(amount) {
                return Ok(());
            }
            let now = tokio::time::Instant::now();
            if now >= deadline {
                self.total_budget_rejections.fetch_add(1, Ordering::Relaxed);
                return Err(CoreError::External(
                    "Stream proxy aggregate memory budget exceeded".into(),
                ));
            }
            tokio::select! {
                _ = notified => {}
                _ = tokio::time::sleep_until(deadline) => {
                    self.total_budget_rejections.fetch_add(1, Ordering::Relaxed);
                    return Err(CoreError::External(
                        "Stream proxy aggregate memory budget exceeded".into(),
                    ));
                }
                changed = cancel_rx.changed() => {
                    if changed.is_ok() && *cancel_rx.borrow() != cancel_epoch {
                        self.record_cancelled();
                        return Err(CoreError::External("Stream proxy request cancelled".into()));
                    }
                }
            }
        }
    }

    fn metrics(&self) -> ProxyMetricsSnapshot {
        ProxyMetricsSnapshot {
            active_requests: self.active_requests.load(Ordering::Relaxed),
            reserved_bytes: self.reserved_bytes.load(Ordering::Relaxed),
            peak_reserved_bytes: self.peak_reserved_bytes.load(Ordering::Relaxed),
            total_cancelled: self.total_cancelled.load(Ordering::Relaxed),
            total_budget_rejections: self.total_budget_rejections.load(Ordering::Relaxed),
            max_aggregate_bytes: self.max_aggregate_bytes,
            max_per_response_bytes: self.max_per_response_bytes,
            max_concurrent_requests: self.max_concurrent,
        }
    }
}

struct ActiveRequestGuard<'a> {
    budget: &'a ProxyBudget,
    _permit: tokio::sync::OwnedSemaphorePermit,
}

impl<'a> Drop for ActiveRequestGuard<'a> {
    fn drop(&mut self) {
        self.budget.active_requests.fetch_sub(1, Ordering::Relaxed);
    }
}

struct MemoryReservation<'a> {
    budget: &'a ProxyBudget,
    reserved: usize,
}

impl<'a> MemoryReservation<'a> {
    fn new(budget: &'a ProxyBudget) -> Self {
        Self {
            budget,
            reserved: 0,
        }
    }

    async fn reserve(
        &mut self,
        amount: usize,
        cancel_epoch: u64,
        cancel_rx: &mut watch::Receiver<u64>,
    ) -> Result<()> {
        self.budget
            .reserve_bytes_or_wait(amount, cancel_epoch, cancel_rx)
            .await?;
        self.reserved += amount;
        Ok(())
    }

    fn release_all(&mut self) {
        if self.reserved > 0 {
            self.budget.release_bytes(self.reserved);
            self.reserved = 0;
        }
    }
}

impl Drop for MemoryReservation<'_> {
    fn drop(&mut self) {
        self.release_all();
    }
}

static PROXY_BUDGET: LazyLock<ProxyBudget> = LazyLock::new(|| {
    ProxyBudget::new(
        MAX_AGGREGATE_PROXY_BYTES,
        MAX_PROXY_BODY_BYTES,
        MAX_CONCURRENT_PROXY_REQUESTS,
    )
});

/// Cancels all in-flight proxied stream reads (e.g. on track switch or player teardown).
pub fn cancel_inflight_proxy_requests() -> u64 {
    PROXY_BUDGET.cancel_inflight()
}

/// Returns current stream proxy concurrency, memory budget, and cancellation counters.
pub fn proxy_metrics_snapshot() -> ProxyMetricsSnapshot {
    PROXY_BUDGET.metrics()
}

#[derive(Debug, Clone)]
pub struct ProxiedStreamResponse {
    pub status: u16,
    pub content_type: String,
    pub content_range: Option<String>,
    pub accept_ranges: Option<String>,
    pub bytes: Vec<u8>,
}

/// Builds a reusable `reqwest::Client` configured for proxying YouTube HLS/DASH playlists and segments.
pub fn build_stream_proxy_client() -> Result<reqwest::Client> {
    reqwest::Client::builder()
        .user_agent(DEFAULT_USER_AGENT)
        .pool_max_idle_per_host(12)
        .tcp_nodelay(true)
        .connect_timeout(Duration::from_secs(5))
        .read_timeout(Duration::from_secs(12))
        .timeout(Duration::from_secs(30))
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            if attempt.previous().len() >= 10 {
                return attempt.error("too many redirects");
            }
            if !is_allowed_stream_proxy_host(attempt.url()) {
                return attempt.error("redirect to disallowed stream proxy host");
            }
            attempt.follow()
        }))
        .build()
        .map_err(|err| CoreError::External(format!("Failed to build stream proxy client: {err}")))
}

pub(super) fn xml_escape(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + 16);
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
    out
}

/// Builds a static DASH `isoff-on-demand:2011` `.mpd` manifest combining a video-only and
/// audio-only adaptive stream through the local `playzi-stream` proxy.
pub fn build_dash_mpd_manifest(
    duration: f64,
    video: &StreamFormat,
    audio: &StreamFormat,
    proxy_prefix: &str,
) -> Result<String> {
    build_dash_mpd_manifest_for_video(duration, video, audio, proxy_prefix, None)
}

/// Builds a static DASH `.mpd` manifest using stable `/yt-stream?v=<vid>&itag=<itag>` proxy
/// URLs when `video_id` is supplied, allowing transparent upstream upgrades mid-playback.
pub fn build_dash_mpd_manifest_for_video(
    duration: f64,
    video: &StreamFormat,
    audio: &StreamFormat,
    proxy_prefix: &str,
    video_id: Option<&str>,
) -> Result<String> {
    if !is_isobmff_container(video) || !is_isobmff_container(audio) {
        return Err(CoreError::External(
            "DASH manifest requires ISOBMFF (mp4/m4a) video and audio streams".into(),
        ));
    }
    let v_init = video
        .init_range
        .as_deref()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| CoreError::External("Video stream missing DASH initRange".into()))?;
    let v_index = video
        .index_range
        .as_deref()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| CoreError::External("Video stream missing DASH indexRange".into()))?;
    let a_init = audio
        .init_range
        .as_deref()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| CoreError::External("Audio stream missing DASH initRange".into()))?;
    let a_index = audio
        .index_range
        .as_deref()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| CoreError::External("Audio stream missing DASH indexRange".into()))?;

    let dur = if duration > 0.0 && duration.is_finite() {
        duration
    } else {
        36000.0
    };
    let video_mime = video.mime_type.as_deref().unwrap_or_else(|| {
        if video.ext.eq_ignore_ascii_case("webm") {
            "video/webm"
        } else {
            "video/mp4"
        }
    });
    let audio_mime = audio.mime_type.as_deref().unwrap_or_else(|| {
        if audio.ext.eq_ignore_ascii_case("webm") {
            "audio/webm"
        } else {
            "audio/mp4"
        }
    });
    let video_codec = xml_escape(if video.vcodec.is_empty() || video.vcodec == "none" {
        "avc1.640028"
    } else {
        &video.vcodec
    });
    let audio_codec = xml_escape(if audio.acodec.is_empty() || audio.acodec == "none" {
        "mp4a.40.2"
    } else {
        &audio.acodec
    });
    let video_url = xml_escape(&encode_dash_base_url(proxy_prefix, video_id, video));
    let audio_url = xml_escape(&encode_dash_base_url(proxy_prefix, video_id, audio));
    let width = video.width.unwrap_or(1280);
    let height = video.height.unwrap_or(720);
    let fps = video.fps.unwrap_or(30.0).round().max(1.0) as u32;
    let bw_v = ((video.tbr.unwrap_or(2000.0) * 1000.0).round() as u64).max(100_000);
    let bw_a = ((audio.abr.or(audio.tbr).unwrap_or(128.0) * 1000.0).round() as u64).max(32_000);
    let asr = audio.asr.unwrap_or(44100);
    let channels = audio.audio_channels.unwrap_or(2);
    let v_id = xml_escape(if video.format_id.is_empty() {
        "video"
    } else {
        &video.format_id
    });
    let a_id = xml_escape(if audio.format_id.is_empty() {
        "audio"
    } else {
        &audio.format_id
    });

    Ok(format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT{dur:.3}S" minBufferTime="PT2S" profiles="urn:mpeg:dash:profile:isoff-on-demand:2011">
  <Period duration="PT{dur:.3}S">
    <AdaptationSet id="video" contentType="video" mimeType="{video_mime}" codecs="{video_codec}" width="{width}" height="{height}" frameRate="{fps}" startWithSAP="1" subsegmentAlignment="true">
      <Representation id="{v_id}" bandwidth="{bw_v}" width="{width}" height="{height}">
        <BaseURL>{video_url}</BaseURL>
        <SegmentBase indexRange="{v_index}" indexRangeExact="true">
          <Initialization range="{v_init}" />
        </SegmentBase>
      </Representation>
    </AdaptationSet>
    <AdaptationSet id="audio" contentType="audio" mimeType="{audio_mime}" codecs="{audio_codec}" startWithSAP="1" subsegmentAlignment="true">
      <Representation id="{a_id}" bandwidth="{bw_a}" audioSamplingRate="{asr}">
        <AudioChannelConfiguration schemeIdUri="urn:mpeg:dash:23003:3:audio_channel_configuration:2011" value="{channels}" />
        <BaseURL>{audio_url}</BaseURL>
        <SegmentBase indexRange="{a_index}" indexRangeExact="true">
          <Initialization range="{a_init}" />
        </SegmentBase>
      </Representation>
    </AdaptationSet>
  </Period>
</MPD>
"#
    ))
}

/// Builds an audio-only ISO-BMFF on-demand DASH `.mpd` manifest for an adaptive audio stream
/// proxied through the local `playzi-stream` custom protocol.
pub fn build_dash_audio_mpd_manifest(
    duration: f64,
    audio: &StreamFormat,
    proxy_prefix: &str,
) -> Result<String> {
    build_dash_audio_mpd_manifest_for_video(duration, audio, proxy_prefix, None)
}

/// Builds an audio-only DASH `.mpd` manifest using stable `/yt-stream?v=<vid>&itag=<itag>` proxy
/// URLs when `video_id` is supplied.
pub fn build_dash_audio_mpd_manifest_for_video(
    duration: f64,
    audio: &StreamFormat,
    proxy_prefix: &str,
    video_id: Option<&str>,
) -> Result<String> {
    if !is_isobmff_container(audio) {
        return Err(CoreError::External(
            "DASH audio manifest requires an ISOBMFF (mp4/m4a) audio stream".into(),
        ));
    }
    let a_init = audio
        .init_range
        .as_deref()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| CoreError::External("Audio stream missing DASH initRange".into()))?;
    let a_index = audio
        .index_range
        .as_deref()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| CoreError::External("Audio stream missing DASH indexRange".into()))?;

    let dur = if duration > 0.0 && duration.is_finite() {
        duration
    } else {
        36000.0
    };
    let audio_mime = audio.mime_type.as_deref().unwrap_or("audio/mp4");
    let audio_codec = xml_escape(if audio.acodec.is_empty() || audio.acodec == "none" {
        "mp4a.40.2"
    } else {
        &audio.acodec
    });
    let audio_url = xml_escape(&encode_dash_base_url(proxy_prefix, video_id, audio));
    let bw_a = ((audio.abr.or(audio.tbr).unwrap_or(128.0) * 1000.0).round() as u64).max(32_000);
    let asr = audio.asr.unwrap_or(44100);
    let channels = audio.audio_channels.unwrap_or(2);
    let a_id = xml_escape(if audio.format_id.is_empty() {
        "audio"
    } else {
        &audio.format_id
    });

    Ok(format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT{dur:.3}S" minBufferTime="PT2S" profiles="urn:mpeg:dash:profile:isoff-on-demand:2011">
  <Period duration="PT{dur:.3}S">
    <AdaptationSet id="audio" contentType="audio" mimeType="{audio_mime}" codecs="{audio_codec}" startWithSAP="1" subsegmentAlignment="true">
      <Representation id="{a_id}" bandwidth="{bw_a}" audioSamplingRate="{asr}">
        <AudioChannelConfiguration schemeIdUri="urn:mpeg:dash:23003:3:audio_channel_configuration:2011" value="{channels}" />
        <BaseURL>{audio_url}</BaseURL>
        <SegmentBase indexRange="{a_index}" indexRangeExact="true">
          <Initialization range="{a_init}" />
        </SegmentBase>
      </Representation>
    </AdaptationSet>
  </Period>
</MPD>
"#
    ))
}

pub(super) fn encode_dash_base_url(
    proxy_prefix: &str,
    video_id: Option<&str>,
    fmt: &StreamFormat,
) -> String {
    if let Some(vid) = video_id.filter(|s| !s.is_empty()) {
        if !fmt.format_id.is_empty() && !is_hls_url(&fmt.url) {
            let v_enc: String = url::form_urlencoded::byte_serialize(vid.as_bytes()).collect();
            let i_enc: String =
                url::form_urlencoded::byte_serialize(fmt.format_id.as_bytes()).collect();
            return format!("{proxy_prefix}yt-stream?v={v_enc}&itag={i_enc}");
        }
    }
    encode_proxy_url(proxy_prefix, &fmt.url)
}

pub(super) fn encode_proxy_url(proxy_prefix: &str, absolute_url: &str) -> String {
    let encoded: String = url::form_urlencoded::byte_serialize(absolute_url.as_bytes()).collect();
    format!("{proxy_prefix}?url={encoded}")
}

/// Optional stream metadata embedded into the synthetic HLS Master Playlist
/// (`CODECS`, `RESOLUTION`, `BANDWIDTH`) so Video.js VHS configures MSE properly
/// for fMP4 VP9/AV1 streams above 1080p.
#[derive(Debug, Clone, Default)]
pub struct HlsMasterMeta {
    pub vcodec: Option<String>,
    pub acodec: Option<String>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub bandwidth: Option<u64>,
}

pub(super) fn sanitize_hls_codec(raw: Option<&str>) -> Option<String> {
    let s = raw?.trim();
    if s.is_empty() || s.eq_ignore_ascii_case("none") || s.eq_ignore_ascii_case("unknown") {
        return None;
    }
    let cleaned: String = s
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
        .collect();
    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned)
    }
}

/// Builds a synthetic HLS Master Playlist combining separate video-only and audio-only HLS
/// media playlists through the local `playzi-stream` proxy so Video.js plays both tracks together.
pub fn build_hls_master_playlist(
    video_url: &str,
    audio_url: &str,
    proxy_prefix: &str,
) -> String {
    build_hls_master_playlist_with_meta(
        video_url,
        audio_url,
        proxy_prefix,
        &HlsMasterMeta::default(),
    )
}

/// Builds a synthetic HLS Master Playlist with explicit `CODECS`, `RESOLUTION`, and `BANDWIDTH`
/// attributes. Without `CODECS`, Video.js VHS falls back to probing the fMP4 `stsd` box which
/// yields bare `vp09` (rejected by Chromium MSE), breaking 1440p/2160p playback.
pub fn build_hls_master_playlist_with_meta(
    video_url: &str,
    audio_url: &str,
    proxy_prefix: &str,
    meta: &HlsMasterMeta,
) -> String {
    let proxied_audio = encode_proxy_url(proxy_prefix, audio_url);
    let proxied_video = encode_proxy_url(proxy_prefix, video_url);
    let bandwidth = meta.bandwidth.filter(|&b| b > 0).unwrap_or(5_000_000);

    let mut stream_inf = format!("BANDWIDTH={bandwidth}");
    if let (Some(w), Some(h)) = (
        meta.width.filter(|&v| v > 0),
        meta.height.filter(|&v| v > 0),
    ) {
        stream_inf.push_str(&format!(",RESOLUTION={w}x{h}"));
    }
    if let Some(vc) = sanitize_hls_codec(meta.vcodec.as_deref()) {
        let ac = sanitize_hls_codec(meta.acodec.as_deref())
            .unwrap_or_else(|| "mp4a.40.2".to_string());
        stream_inf.push_str(&format!(",CODECS=\"{vc},{ac}\""));
    }
    stream_inf.push_str(",AUDIO=\"aud\"");

    format!(
        "#EXTM3U\n\
         #EXT-X-VERSION:6\n\
         #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"aud\",NAME=\"Default\",DEFAULT=YES,AUTOSELECT=YES,URI=\"{proxied_audio}\"\n\
         #EXT-X-STREAM-INF:{stream_inf}\n\
         {proxied_video}\n"
    )
}

/// Detects YouTube muxed HLS (`itag 91..96`) trailing segments that start at or after the end of
/// the video track (`sgovp` `dur`) so they contain only trailing AAC audio packets and 0 video
/// packets. Video.js VHS (`checkForIllegalMediaSwitch`) treats such a segment in a muxed video
/// playlist as a fatal `playlistExclusionDuration: Infinity` error ("Playback cannot continue").
pub(super) fn is_youtube_muxed_audio_only_tail_segment(
    seg_url: &str,
    extinf_secs: Option<f64>,
    is_last_vod_segment: bool,
) -> bool {
    let lower = seg_url.to_ascii_lowercase();
    if !lower.contains("sgovp/") || !lower.contains("sgoap/") {
        return false;
    }

    // Extract video track duration from `sgovp/...dur%3D<secs>` or `dur=<secs>`.
    let video_dur_ms = lower.find("sgovp/").and_then(|pos| {
        let rest = &lower[pos + 6..];
        let seg = rest.split('/').next()?;
        let dur_part = seg
            .find("dur%3d")
            .map(|i| &seg[i + 6..])
            .or_else(|| seg.find("dur=").map(|i| &seg[i + 4..]))?;
        let num_str: String = dur_part
            .chars()
            .take_while(|c| c.is_ascii_digit() || *c == '.')
            .collect();
        num_str.parse::<f64>().ok().map(|s| s * 1000.0)
    });

    // Extract segment start offset from `/begin/<ms>/`.
    let begin_ms = lower.find("/begin/").and_then(|pos| {
        let rest = &lower[pos + 7..];
        let num_str = rest.split('/').next()?;
        num_str.parse::<f64>().ok()
    });

    if let (Some(v_ms), Some(b_ms)) = (video_dur_ms, begin_ms) {
        if b_ms + 1.0 >= v_ms {
            return true;
        }
    }

    // Fallback: if this is the final VOD segment of a YouTube muxed playlist and is sub-250ms,
    // it is an audio-overhang tail with 0 video frames.
    is_last_vod_segment && extinf_secs.is_some_and(|d| d < 0.25)
}

pub(super) fn parse_extinf_duration(line: &str) -> Option<f64> {
    let rest = line.trim().strip_prefix("#EXTINF:")?;
    let dur_str = rest.split(',').next()?.trim();
    dur_str.parse::<f64>().ok()
}

/// Rewrites every segment URI and `URI="..."` tag attribute inside an HLS `.m3u8` playlist
/// so WebView2 fetches all sub-playlists and media segments through `playzi-stream://` without CORS errors.
/// Also strips YouTube muxed HLS trailing audio-only tail segments that trigger fatal VHS decode switches.
pub fn rewrite_m3u8_playlist(body: &str, base_url: &str, proxy_prefix: &str) -> String {
    let base = Url::parse(base_url).ok();
    let resolve_abs = |raw: &str| -> String {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return String::new();
        }
        if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
            trimmed.to_string()
        } else if let Some(b) = &base {
            b.join(trimmed)
                .map(|u| u.to_string())
                .unwrap_or_else(|_| trimmed.to_string())
        } else {
            trimmed.to_string()
        }
    };
    let resolve = |raw: &str| -> String {
        let abs = resolve_abs(raw);
        if abs.is_empty() {
            return String::new();
        }
        encode_proxy_url(proxy_prefix, &abs)
    };

    let raw_lines: Vec<&str> = body.lines().collect();
    let is_vod = raw_lines
        .iter()
        .any(|l| l.trim().eq_ignore_ascii_case("#EXT-X-ENDLIST"));
    let media_uri_indices: Vec<usize> = raw_lines
        .iter()
        .enumerate()
        .filter_map(|(idx, l)| {
            let t = l.trim();
            (!t.is_empty() && !t.starts_with('#')).then_some(idx)
        })
        .collect();
    let last_media_idx = if is_vod && media_uri_indices.len() >= 2 {
        media_uri_indices.last().copied()
    } else {
        None
    };

    // Identify line indices to drop (trailing audio-only segment URI + its preceding #EXTINF).
    let mut skip_lines = std::collections::HashSet::new();
    if media_uri_indices.len() >= 2 {
        for &uri_idx in &media_uri_indices {
            let abs_uri = resolve_abs(raw_lines[uri_idx]);
            let prev_extinf_idx = (0..uri_idx)
                .rev()
                .find(|&i| !raw_lines[i].trim().is_empty())
                .filter(|&i| raw_lines[i].trim().starts_with("#EXTINF:"));
            let extinf_secs = prev_extinf_idx.and_then(|i| parse_extinf_duration(raw_lines[i]));
            let is_last_vod = last_media_idx == Some(uri_idx);
            if is_youtube_muxed_audio_only_tail_segment(&abs_uri, extinf_secs, is_last_vod) {
                skip_lines.insert(uri_idx);
                if let Some(ext_idx) = prev_extinf_idx {
                    skip_lines.insert(ext_idx);
                }
            }
        }
    }

    let mut out = String::with_capacity(body.len() + 512);
    for (idx, line) in raw_lines.into_iter().enumerate() {
        if skip_lines.contains(&idx) {
            continue;
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            out.push('\n');
            continue;
        }
        if trimmed.starts_with('#') {
            if let Some(uri_pos) = line.find("URI=\"") {
                let value_start = uri_pos + 5;
                if let Some(rel_end) = line[value_start..].find('"') {
                    let value_end = value_start + rel_end;
                    let orig_uri = &line[value_start..value_end];
                    let rewritten = resolve(orig_uri);
                    out.push_str(&line[..value_start]);
                    out.push_str(&rewritten);
                    out.push_str(&line[value_end..]);
                    out.push('\n');
                    continue;
                }
            }
            out.push_str(line);
            out.push('\n');
        } else {
            out.push_str(&resolve(trimmed));
            out.push('\n');
        }
    }
    out
}

pub(super) fn is_allowed_stream_proxy_host(parsed: &Url) -> bool {
    if !matches!(parsed.scheme(), "http" | "https") {
        return false;
    }
    let Some(host) = parsed.host_str().map(|h| h.to_ascii_lowercase()) else {
        return false;
    };
    // Reject raw IP literals (prevents loopback/LAN/metadata SSRF).
    if host.parse::<std::net::IpAddr>().is_ok()
        || (host.starts_with('[') && host.ends_with(']'))
    {
        return false;
    }
    const ALLOWED_EXACT: &[&str] = &[
        "googlevideo.com",
        "youtube.com",
        "ytimg.com",
        "ggpht.com",
        "googleusercontent.com",
    ];
    ALLOWED_EXACT
        .iter()
        .any(|d| host == *d || host.ends_with(&format!(".{d}")))
}

pub(super) fn extract_user_agent_header(headers: &HashMap<String, String>) -> Option<String> {
    headers
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case("user-agent"))
        .map(|(_, v)| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

/// Fetches an upstream media URL or HLS playlist for the `playzi-stream://` custom protocol.
pub async fn fetch_proxied_stream(
    client: &reqwest::Client,
    raw_url: &str,
    range_header: Option<&str>,
    proxy_prefix: &str,
) -> Result<ProxiedStreamResponse> {
    fetch_proxied_stream_with_ua(client, raw_url, range_header, proxy_prefix, None).await
}

/// Fetches an upstream media URL or HLS playlist with an optional upstream `User-Agent` override.
pub async fn fetch_proxied_stream_with_ua(
    client: &reqwest::Client,
    raw_url: &str,
    range_header: Option<&str>,
    proxy_prefix: &str,
    user_agent: Option<&str>,
) -> Result<ProxiedStreamResponse> {
    let parsed = validate_http_url(raw_url)?;
    if !is_allowed_stream_proxy_host(&parsed) {
        return Err(CoreError::Validation(
            "Host no permitido para el proxy de stream".into(),
        ));
    }

    let budget = &*PROXY_BUDGET;
    let (cancel_epoch, mut cancel_rx) = budget.subscribe_cancel();
    let permit = tokio::select! {
        res = budget.concurrency.clone().acquire_owned() => {
            res.map_err(|_| CoreError::External("Stream proxy concurrency limiter closed".into()))?
        }
        changed = cancel_rx.changed() => {
            if changed.is_ok() && *cancel_rx.borrow() != cancel_epoch {
                budget.record_cancelled();
                return Err(CoreError::External("Stream proxy request cancelled".into()));
            }
            budget
                .concurrency
                .clone()
                .acquire_owned()
                .await
                .map_err(|_| CoreError::External("Stream proxy concurrency limiter closed".into()))?
        }
    };
    budget.active_requests.fetch_add(1, Ordering::Relaxed);
    let _active_guard = ActiveRequestGuard {
        budget,
        _permit: permit,
    };

    const MAX_ATTEMPTS: usize = 3;
    const BACKOFF_MS: [u64; 2] = [200, 500];
    let mut attempt = 0usize;

    let (status, final_url, content_type, content_range, accept_ranges, bytes) = loop {
        if *cancel_rx.borrow() != cancel_epoch {
            budget.record_cancelled();
            return Err(CoreError::External("Stream proxy request cancelled".into()));
        }
        attempt += 1;
        let is_ios_videoplayback = parsed.path().contains("/videoplayback")
            && parsed.query().is_some_and(|q| q.contains("c=IOS"));
        let mut req = client.get(parsed.clone()).header("Accept", "*/*");
        if is_ios_videoplayback {
            req = req.header("User-Agent", IOS_INNERTUBE_USER_AGENT);
        } else if let Some(ua) = user_agent.map(str::trim).filter(|s| !s.is_empty()) {
            req = req.header("User-Agent", ua);
        }
        if let Some(range) = range_header.filter(|r| !r.trim().is_empty()) {
            req = req.header("Range", range);
        } else if is_ios_videoplayback {
            // Video.js VHS probes DASH SegmentBase URLs without a Range header to detect the
            // container type (mp4 vs webm), and YouTube's c=IOS videoplayback endpoints return
            // HTTP 403 when Range is omitted. A 64 KiB head range satisfies both the container
            // probe and the sidx index in a single 206 response without buffering the whole file.
            req = req.header("Range", "bytes=0-65535");
        }

        let resp = tokio::select! {
            res = req.send() => match res {
                Ok(r) => r,
                Err(err) => {
                    if attempt < MAX_ATTEMPTS {
                        tokio::time::sleep(Duration::from_millis(BACKOFF_MS[attempt - 1])).await;
                        continue;
                    }
                    return Err(CoreError::External(format!(
                        "Stream proxy request failed: {err}"
                    )));
                }
            },
            changed = cancel_rx.changed() => {
                if changed.is_ok() && *cancel_rx.borrow() != cancel_epoch {
                    budget.record_cancelled();
                    return Err(CoreError::External("Stream proxy request cancelled".into()));
                }
                continue;
            }
        };

        if !is_allowed_stream_proxy_host(resp.url()) {
            return Err(CoreError::Validation(
                "Redirección a host no permitido en el proxy de stream".into(),
            ));
        }

        let status = resp.status().as_u16();
        let retryable_status = status == 429 || (500..=504).contains(&status);
        if retryable_status && attempt < MAX_ATTEMPTS {
            tokio::time::sleep(Duration::from_millis(BACKOFF_MS[attempt - 1])).await;
            continue;
        }

        let final_url = resp.url().to_string();
        let content_type = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("application/octet-stream")
            .to_string();
        let content_range = resp
            .headers()
            .get(reqwest::header::CONTENT_RANGE)
            .and_then(|v| v.to_str().ok())
            .map(ToString::to_string);
        let accept_ranges = resp
            .headers()
            .get(reqwest::header::ACCEPT_RANGES)
            .and_then(|v| v.to_str().ok())
            .map(ToString::to_string);

        if let Some(cl) = resp.content_length()
            && cl as usize > MAX_PROXY_BODY_BYTES
        {
            budget.total_budget_rejections.fetch_add(1, Ordering::Relaxed);
            return Err(CoreError::External(format!(
                "Stream proxy response too large ({cl} bytes)"
            )));
        }

        let mut resp = resp;
        let mut mem_guard = MemoryReservation::new(budget);
        let mut buf = Vec::with_capacity(
            resp.content_length()
                .map(|n| (n as usize).min(MAX_PROXY_BODY_BYTES))
                .unwrap_or(0),
        );
        let mut read_err = None;
        loop {
            let next_chunk = tokio::select! {
                chunk = resp.chunk() => chunk,
                changed = cancel_rx.changed() => {
                    if changed.is_ok() && *cancel_rx.borrow() != cancel_epoch {
                        budget.record_cancelled();
                        return Err(CoreError::External("Stream proxy request cancelled".into()));
                    }
                    continue;
                }
            };
            match next_chunk.transpose() {
                None => break,
                Some(Ok(chunk)) => {
                    if buf.len().saturating_add(chunk.len()) > MAX_PROXY_BODY_BYTES {
                        budget.total_budget_rejections.fetch_add(1, Ordering::Relaxed);
                        return Err(CoreError::External(
                            "Stream proxy response exceeded maximum allowed size".into(),
                        ));
                    }
                    mem_guard
                        .reserve(chunk.len(), cancel_epoch, &mut cancel_rx)
                        .await?;
                    buf.extend_from_slice(&chunk);
                }
                Some(Err(err)) => {
                    read_err = Some(err);
                    break;
                }
            }
        }
        match read_err {
            None => {
                break (
                    status,
                    final_url,
                    content_type,
                    content_range,
                    accept_ranges,
                    buf,
                );
            }
            Some(err) => {
                mem_guard.release_all();
                if attempt < MAX_ATTEMPTS {
                    tokio::time::sleep(Duration::from_millis(BACKOFF_MS[attempt - 1])).await;
                    continue;
                }
                return Err(CoreError::External(format!(
                    "Stream proxy body read failed: {err}"
                )));
            }
        }
    };

    let looks_like_m3u8 = content_type.to_lowercase().contains("mpegurl")
        || is_hls_url(&final_url)
        || bytes.starts_with(b"#EXTM3U");

    if looks_like_m3u8 && (200..300).contains(&status) {
        let text = String::from_utf8_lossy(&bytes);
        if text.trim_start().starts_with("#EXTM3U") {
            let rewritten = rewrite_m3u8_playlist(&text, &final_url, proxy_prefix);
            return Ok(ProxiedStreamResponse {
                status,
                content_type: "application/vnd.apple.mpegurl".to_string(),
                content_range: None,
                accept_ranges: None,
                bytes: rewritten.into_bytes(),
            });
        }
    }

    let normalized_ct = if content_type.eq_ignore_ascii_case("application/octet-stream")
        && (final_url.contains(".ts") || final_url.contains("/seg.ts"))
    {
        "video/mp2t".to_string()
    } else {
        content_type
    };

    Ok(ProxiedStreamResponse {
        status,
        content_type: normalized_ct,
        content_range,
        accept_ranges,
        bytes,
    })
}

#[cfg(test)]
mod proxy_budget_tests {
    use super::*;

    #[tokio::test]
    async fn aggregate_budget_enforces_cap_and_releases_on_drop() {
        let budget = ProxyBudget::new(1024, 512, 4);
        let (epoch, mut rx) = budget.subscribe_cancel();
        {
            let mut g1 = MemoryReservation::new(&budget);
            let mut g2 = MemoryReservation::new(&budget);
            g1.reserve(512, epoch, &mut rx).await.expect("first 512 fits");
            g2.reserve(512, epoch, &mut rx).await.expect("second 512 fits");
            assert_eq!(budget.metrics().reserved_bytes, 1024);
            assert_eq!(budget.metrics().peak_reserved_bytes, 1024);
            assert!(!budget.try_reserve_bytes(1), "aggregate cap should block 1025th byte");
        }
        assert_eq!(budget.metrics().reserved_bytes, 0, "RAII drop must release reserved bytes");
        assert!(budget.try_reserve_bytes(512));
        budget.release_bytes(512);
    }

    #[tokio::test]
    async fn cancel_inflight_wakes_blocked_reservation_immediately() {
        let budget = Arc::new(ProxyBudget::new(512, 512, 4));
        let (epoch, mut rx) = budget.subscribe_cancel();
        let mut holder = MemoryReservation::new(&budget);
        holder.reserve(512, epoch, &mut rx).await.unwrap();

        let b_clone = budget.clone();
        let waiter = tokio::spawn(async move {
            let (ep, mut r) = b_clone.subscribe_cancel();
            let mut g = MemoryReservation::new(&b_clone);
            g.reserve(128, ep, &mut r).await
        });

        tokio::time::sleep(Duration::from_millis(20)).await;
        budget.cancel_inflight();
        let res = waiter.await.unwrap();
        assert!(res.is_err(), "cancelled waiter must return error");
        assert_eq!(budget.metrics().total_cancelled, 1);
        drop(holder);
        assert_eq!(budget.metrics().reserved_bytes, 0);
    }

    #[tokio::test]
    async fn per_response_cap_rejects_oversized_chunk() {
        let budget = ProxyBudget::new(2048, 512, 4);
        let (epoch, mut rx) = budget.subscribe_cancel();
        let mut g = MemoryReservation::new(&budget);
        let err = g.reserve(513, epoch, &mut rx).await.unwrap_err();
        assert!(err.to_string().contains("too large"));
        assert_eq!(budget.metrics().total_budget_rejections, 1);
        assert_eq!(budget.metrics().reserved_bytes, 0);
    }
}
