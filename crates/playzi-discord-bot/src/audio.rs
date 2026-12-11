use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::process::{Command as StdCommand, Stdio};
use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::{Context, Result, anyhow};
use playzi_core::sponsorblock::SponsorSegment;
use serenity::all::{Context as SerenityContext, GuildId, UserId};
use serenity::async_trait;
use songbird::events::{Event, EventContext, EventHandler, TrackEvent};
use songbird::input::core::io::ReadOnlySource;
use songbird::input::{ChildContainer, Input, RawAdapter};
use tracing::{info, warn};

use crate::panel;
use crate::state::{BotState, HubOutboundEvent, QueuedTrack, ResolvedAudioStream};

/// Resolves a user query (YouTube URL, playlist URL, or search terms) into 1+ `QueuedTrack`s.
pub async fn resolve_query_tracks(
    state: &BotState,
    query: &str,
    requested_by: UserId,
    requested_by_name: &str,
) -> Result<Vec<QueuedTrack>> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Err(anyhow!("Escribe una búsqueda o pega una URL de YouTube."));
    }

    // Check if it's a YouTube playlist URL (without a specific video or explicit playlist)
    if playzi_core::youtube::is_youtube_url(trimmed)
        && playzi_core::youtube::extract_video_id(trimmed).is_none()
        && playzi_core::youtube::extract_playlist_id_from_url(trimmed).is_some()
    {
        if let Ok(entries) = state.player.resolve_playlist(trimmed, Some(25)).await {
            let tracks: Vec<QueuedTrack> = entries
                .into_iter()
                .map(|p| {
                    let video_id = playzi_core::youtube::extract_video_id(&p.url)
                        .or_else(|| (!p.id.trim().is_empty()).then(|| p.id.clone()));
                    let duration_secs = playzi_core::youtube::parse_duration_text(&p.duration_text);
                    let duration_text = if p.duration_text.trim().is_empty() {
                        "—".to_string()
                    } else {
                        p.duration_text.clone()
                    };
                    let thumbnail = (!p.thumbnail.trim().is_empty()).then_some(p.thumbnail);
                    QueuedTrack {
                        video_id,
                        url: p.url,
                        title: p.title,
                        channel: p.channel,
                        duration_secs,
                        duration_text,
                        thumbnail,
                        requested_by,
                        requested_by_name: requested_by_name.to_string(),
                    }
                })
                .collect();
            if !tracks.is_empty() {
                return Ok(tracks);
            }
        }
    }

    // Direct YouTube video URL: fetch exact video metadata first instead of relying on search
    if playzi_core::youtube::is_youtube_url(trimmed)
        && playzi_core::youtube::extract_video_id(trimmed).is_some()
    {
        if let Ok(item) = state.youtube.metadata_for_url(trimmed).await {
            return Ok(vec![QueuedTrack::from_media_item(
                item,
                requested_by,
                requested_by_name.to_string(),
            )]);
        }
    }

    let results = state
        .youtube
        .search(trimmed, 1)
        .await
        .context("Error al buscar en YouTube")?;
    let first = results
        .into_iter()
        .next()
        .ok_or_else(|| anyhow!("No se encontraron resultados para '{trimmed}'."))?;

    Ok(vec![QueuedTrack::from_media_item(
        first,
        requested_by,
        requested_by_name.to_string(),
    )])
}

/// Validates that `raw_url` is a genuine YouTube video URL (rejecting CLI flags,
/// non-YouTube hosts, and non-HTTP(S) schemes) and returns a canonical watch URL.
pub fn canonicalize_youtube_track_url(raw_url: &str) -> Result<String> {
    let trimmed = raw_url.trim();
    if trimmed.is_empty() || trimmed.starts_with('-') {
        return Err(anyhow!("URL de pista inválida."));
    }
    let parsed = url::Url::parse(trimmed).map_err(|_| anyhow!("URL de pista inválida."))?;
    if !matches!(parsed.scheme(), "https" | "http") {
        return Err(anyhow!("Solo se permiten enlaces HTTP(S) de YouTube."));
    }
    if !playzi_core::youtube::is_youtube_url(trimmed) {
        return Err(anyhow!("Solo se permiten enlaces de YouTube."));
    }
    let video_id = playzi_core::youtube::extract_video_id(trimmed)
        .ok_or_else(|| anyhow!("No se pudo extraer un ID de video de YouTube válido."))?;
    Ok(format!("https://www.youtube.com/watch?v={video_id}"))
}

fn validate_resolved_stream_url(stream_url: &str) -> Result<()> {
    let trimmed = stream_url.trim();
    if trimmed.is_empty() || trimmed.starts_with('-') {
        return Err(anyhow!("URL de stream resuelta inválida."));
    }
    let parsed = url::Url::parse(trimmed).map_err(|_| anyhow!("URL de stream resuelta inválida."))?;
    if !matches!(parsed.scheme(), "https" | "http") {
        return Err(anyhow!("Esquema de stream no permitido: {}", parsed.scheme()));
    }
    Ok(())
}

async fn resolve_ytdlp_stream(
    state: &BotState,
    canonical_url: &str,
    format_selector: &str,
) -> Result<ResolvedAudioStream> {
    let output = tokio::process::Command::new(&state.config.ytdlp_path)
        .args([
            "--no-playlist",
            "--no-warnings",
            "-f",
            format_selector,
            "-j",
            "--",
            canonical_url,
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .await
        .with_context(|| format!("No se pudo ejecutar yt-dlp en '{}'", state.config.ytdlp_path))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(anyhow!(
            "yt-dlp falló al resolver stream ({}): {}",
            output.status,
            stderr.trim()
        ));
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    let json_line = stdout
        .lines()
        .find(|line| line.trim_start().starts_with('{'))
        .ok_or_else(|| anyhow!("yt-dlp no devolvió metadatos JSON válidos"))?;
    let value: serde_json::Value =
        serde_json::from_str(json_line).context("Error al parsear JSON de yt-dlp")?;

    let stream_url = value
        .get("url")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| anyhow!("yt-dlp no devolvió una URL de stream directa"))?
        .to_string();
    validate_resolved_stream_url(&stream_url)?;

    let http_headers: HashMap<String, String> = value
        .get("http_headers")
        .and_then(|v| v.as_object())
        .map(|map| {
            map.iter()
                .filter_map(|(k, v)| v.as_str().map(|s| (k.clone(), s.to_string())))
                .collect()
        })
        .unwrap_or_default();

    let height = value
        .get("height")
        .and_then(|v| v.as_u64())
        .and_then(|h| u32::try_from(h).ok());

    Ok(ResolvedAudioStream {
        stream_url,
        http_headers,
        height,
        expires_at: Instant::now() + Duration::from_secs(20 * 60),
    })
}

/// Resolves a direct ffmpeg-compatible audio stream URL via the bot's `.venv` `yt-dlp`.
/// Uses the OS default IP family (no `--force-ipv4`) so `yt-dlp` and `ffmpeg` bind the same
/// IPv4/IPv6 address and avoid YouTube `403 Forbidden` IP-mismatch rejections.
pub async fn resolve_direct_audio_stream(
    state: &BotState,
    track_url: &str,
) -> Result<ResolvedAudioStream> {
    let canonical_url = canonicalize_youtube_track_url(track_url)?;
    let now = Instant::now();
    {
        let cache = state.resolved_streams.read().await;
        if let Some(entry) = cache.get(&canonical_url) {
            if entry.expires_at > now {
                return Ok(entry.clone());
            }
        }
    }

    let resolved = resolve_ytdlp_stream(state, &canonical_url, "bestaudio/best").await?;

    {
        let mut cache = state.resolved_streams.write().await;
        if cache.len() > 64 {
            cache.retain(|_, v| v.expires_at > now);
        }
        cache.insert(canonical_url, resolved.clone());
    }

    Ok(resolved)
}

/// Resolves a browser-playable video stream URL at the requested `quality` (default 720p)
/// for the Discord Activity HTML5 `<video>` player. Shares the host's IP with
/// `video_proxy_handler` to avoid 403s.
pub async fn resolve_direct_video_stream(
    state: &BotState,
    video_id: &str,
    quality: crate::state::VideoQuality,
) -> Result<ResolvedAudioStream> {
    let canonical_url =
        canonicalize_youtube_track_url(&format!("https://www.youtube.com/watch?v={video_id}"))?;
    let cache_key = format!("{video_id}:{}", quality.key());
    let now = Instant::now();
    {
        let cache = state.resolved_videos.read().await;
        if let Some(entry) = cache.get(&cache_key) {
            if entry.expires_at > now {
                return Ok(entry.clone());
            }
        }
    }

    let resolved = resolve_ytdlp_stream(state, &canonical_url, quality.format_selector()).await?;

    {
        let mut cache = state.resolved_videos.write().await;
        if cache.len() > 32 {
            cache.retain(|_, v| v.expires_at > now);
        }
        cache.insert(cache_key, resolved.clone());
    }

    Ok(resolved)
}

pub async fn invalidate_resolved_video(
    state: &BotState,
    video_id: &str,
    quality: Option<crate::state::VideoQuality>,
) {
    let mut cache = state.resolved_videos.write().await;
    match quality {
        Some(q) => {
            cache.remove(&format!("{video_id}:{}", q.key()));
        }
        None => {
            let prefix = format!("{video_id}:");
            cache.retain(|k, _| !k.starts_with(&prefix));
        }
    }
}

/// Starts playing `track` in `guild_id` from `seek_secs` using `.venv` `yt-dlp` direct stream resolution
/// piped through `ffmpeg` into Songbird's `RawAdapter` (48kHz stereo f32le).
pub async fn start_track_playback(
    ctx: &SerenityContext,
    state: &Arc<BotState>,
    guild_id: GuildId,
    track: QueuedTrack,
    seek_secs: f64,
) -> Result<()> {
    let resolved = resolve_direct_audio_stream(state, &track.url)
        .await
        .with_context(|| format!("No se pudo resolver el audio de '{}'", track.title))?;
    let stream_url = resolved.stream_url;
    let http_headers = resolved.http_headers;

    // Fetch SponsorBlock segments if enabled for this guild
    let settings = state.guild_configs.get(guild_id.get());
    let segments = if settings.sponsorblock_enabled {
        if let Some(vid) = track.video_id.as_deref() {
            state
                .sponsorblock
                .fetch_segments(vid, &settings.sponsorblock_categories)
                .await
        } else {
            Vec::new()
        }
    } else {
        Vec::new()
    };

    // If starting right inside a SponsorBlock segment (e.g. intro), jump past it immediately
    let effective_seek = adjust_seek_past_segment(seek_secs.max(0.0), &segments);

    let cache_key = canonicalize_youtube_track_url(&track.url).ok();
    let input = build_ffmpeg_input(
        &state.config.ffmpeg_path,
        &stream_url,
        &http_headers,
        effective_seek,
        Some((state.clone(), cache_key)),
    )?;

    let manager = songbird::get(ctx)
        .await
        .ok_or_else(|| anyhow!("Songbird voice client no inicializado"))?;
    let call_lock = manager
        .get(guild_id)
        .ok_or_else(|| anyhow!("El bot no está conectado a un canal de voz en este servidor."))?;

    let session_arc = state
        .get_session(guild_id)
        .await
        .ok_or_else(|| anyhow!("No hay una sesión activa de Playzi en este servidor."))?;

    let generation = {
        let mut guard = session_arc.lock().await;
        guard.generation = guard.generation.wrapping_add(1);
        if let Some(task) = guard.sponsor_task.take() {
            task.abort();
        }
        guard.generation
    };

    let handle = {
        let mut call = call_lock.lock().await;
        call.play_only_input(input)
    };

    // Update session state before attaching TrackEndHandler so fast-failing tracks cannot race it
    let next_to_prefetch = {
        let mut guard = session_arc.lock().await;
        guard.current = Some(track.clone());
        guard.current_handle = Some(handle.clone());
        guard.current_segments = segments.clone();
        guard.track_start_seek_secs = effective_seek;
        guard.playback_offset_secs = effective_seek;
        guard.playback_started_at = Some(Instant::now());
        guard.paused = false;
        guard.vote_skip_users.clear();
        guard.video_quality_notice = None;

        if !segments.is_empty() {
            guard.sponsor_task = Some(spawn_sponsorblock_watcher(
                ctx.clone(),
                state.clone(),
                guild_id,
                generation,
            ));
        }

        guard.notify_hub(HubOutboundEvent::SyncState);
        guard.queue.front().map(|t| t.url.clone())
    };

    let error_handler = TrackErrorHandler {
        guild_id,
        title: track.title.clone(),
    };
    let _ = handle.add_event(Event::Track(TrackEvent::Error), error_handler);

    let end_handler = TrackEndHandler {
        ctx: ctx.clone(),
        state: state.clone(),
        guild_id,
        generation,
    };
    let _ = handle.add_event(Event::Track(TrackEvent::End), end_handler);

    panel::upsert_panel(ctx, state, guild_id).await;
    state.notify_activity(guild_id);
    info!(
        "Playing '{}' in guild {} (seek {:.1}s, {} SponsorBlock segments)",
        track.title,
        guild_id,
        effective_seek,
        segments.len()
    );

    // Background prefetch next track so transitions are instant
    if let Some(next_url) = next_to_prefetch {
        let state_prefetch = state.clone();
        tokio::spawn(async move {
            let _ = resolve_direct_audio_stream(&state_prefetch, &next_url).await;
        });
    }

    Ok(())
}

/// Advances to the next queued track (or stops playback if queue is empty).
pub async fn advance_queue(
    ctx: &SerenityContext,
    state: &Arc<BotState>,
    guild_id: GuildId,
    natural_end: bool,
) -> Result<Option<QueuedTrack>> {
    let Some(session_arc) = state.get_session(guild_id).await else {
        return Ok(None);
    };

    let next_track = {
        let mut guard = session_arc.lock().await;
        if let Some(task) = guard.sponsor_task.take() {
            task.abort();
        }
        let next = guard.pop_next_track(natural_end);
        if next.is_none() {
            guard.generation = guard.generation.wrapping_add(1);
            if let Some(handle) = guard.current_handle.take() {
                let _ = handle.stop();
            }
            guard.current = None;
            guard.current_segments.clear();
            guard.track_start_seek_secs = 0.0;
            guard.playback_offset_secs = 0.0;
            guard.playback_started_at = None;
            guard.paused = false;
            guard.video_quality_notice = None;
            guard.notify_hub(HubOutboundEvent::SyncState);
        }
        next
    };

    if let Some(track) = next_track {
        start_track_playback(ctx, state, guild_id, track.clone(), 0.0).await?;
        Ok(Some(track))
    } else {
        panel::upsert_panel(ctx, state, guild_id).await;
        state.notify_activity(guild_id);
        Ok(None)
    }
}

pub async fn toggle_pause(
    ctx: &SerenityContext,
    state: &Arc<BotState>,
    guild_id: GuildId,
) -> Result<bool> {
    let session_arc = state
        .get_session(guild_id)
        .await
        .ok_or_else(|| anyhow!("No hay una sala activa."))?;

    let is_now_paused = {
        let mut guard = session_arc.lock().await;
        let handle = guard
            .current_handle
            .clone()
            .ok_or_else(|| anyhow!("No hay nada reproduciéndose ahora mismo."))?;

        let now_paused = if guard.paused {
            handle
                .play()
                .map_err(|e| anyhow!("No se pudo reanudar: {e:?}"))?;
            guard.paused = false;
            guard.playback_started_at = Some(Instant::now());
            false
        } else {
            guard.playback_offset_secs = guard.current_position_secs();
            guard.playback_started_at = None;
            guard.paused = true;
            handle
                .pause()
                .map_err(|e| anyhow!("No se pudo pausar: {e:?}"))?;
            true
        };
        let pos = guard.current_position_secs();
        guard.notify_hub(HubOutboundEvent::PlaybackControl {
            is_playing: Some(!now_paused),
            position_secs: Some(pos),
        });
        now_paused
    };

    panel::upsert_panel(ctx, state, guild_id).await;
    state.notify_activity(guild_id);
    Ok(is_now_paused)
}

pub async fn seek_current(
    ctx: &SerenityContext,
    state: &Arc<BotState>,
    guild_id: GuildId,
    target_secs: f64,
) -> Result<()> {
    let session_arc = state
        .get_session(guild_id)
        .await
        .ok_or_else(|| anyhow!("No hay una sala activa."))?;

    let current = session_arc
        .lock()
        .await
        .current
        .clone()
        .ok_or_else(|| anyhow!("No hay nada reproduciéndose ahora mismo."))?;

    start_track_playback(ctx, state, guild_id, current, target_secs.max(0.0)).await
}

pub async fn stop_playback(
    ctx: &SerenityContext,
    state: &Arc<BotState>,
    guild_id: GuildId,
) -> Result<()> {
    let Some(session_arc) = state.get_session(guild_id).await else {
        return Ok(());
    };
    {
        let mut guard = session_arc.lock().await;
        guard.generation = guard.generation.wrapping_add(1);
        if let Some(task) = guard.sponsor_task.take() {
            task.abort();
        }
        if let Some(handle) = guard.current_handle.take() {
            let _ = handle.stop();
        }
        guard.current = None;
        guard.current_segments.clear();
        guard.queue.clear();
        guard.track_start_seek_secs = 0.0;
        guard.playback_offset_secs = 0.0;
        guard.playback_started_at = None;
        guard.paused = false;
        guard.vote_skip_users.clear();
        guard.video_quality_notice = None;
        guard.notify_hub(HubOutboundEvent::SyncState);
    }
    panel::upsert_panel(ctx, state, guild_id).await;
    state.notify_activity(guild_id);
    Ok(())
}

fn build_ffmpeg_input(
    ffmpeg_path: &str,
    stream_url: &str,
    http_headers: &HashMap<String, String>,
    seek_secs: f64,
    cache_evict: Option<(Arc<BotState>, Option<String>)>,
) -> Result<Input> {
    validate_resolved_stream_url(stream_url)?;
    let mut cmd = StdCommand::new(ffmpeg_path);
    cmd.args([
        "-hide_banner",
        "-loglevel",
        "error",
        "-reconnect",
        "1",
        "-reconnect_streamed",
        "1",
        "-reconnect_delay_max",
        "5",
    ]);

    if let Some(ua) = http_headers
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case("user-agent"))
        .map(|(_, v)| v.trim())
        .filter(|v| !v.is_empty())
    {
        cmd.args(["-user_agent", ua]);
    }

    let extra_headers: String = http_headers
        .iter()
        .filter(|(k, v)| {
            !k.eq_ignore_ascii_case("user-agent")
                && !k.eq_ignore_ascii_case("accept-encoding")
                && !v.trim().is_empty()
        })
        .map(|(k, v)| format!("{k}: {}\r\n", v.trim()))
        .collect();
    if !extra_headers.is_empty() {
        cmd.args(["-headers", &extra_headers]);
    }

    if seek_secs > 0.5 {
        cmd.args(["-ss", &format!("{seek_secs:.2}")]);
    }

    cmd.args([
        "-i",
        stream_url,
        "-vn",
        "-f",
        "f32le",
        "-ac",
        "2",
        "-ar",
        "48000",
        "pipe:1",
    ]);

    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = cmd
        .spawn()
        .with_context(|| format!("No se pudo ejecutar ffmpeg en '{ffmpeg_path}'"))?;

    if let Some(stderr) = child.stderr.take() {
        std::thread::spawn(move || {
            let reader = BufReader::new(stderr);
            let mut evicted = false;
            for line in reader.lines().map_while(Result::ok) {
                let trimmed = line.trim();
                if !trimmed.is_empty() {
                    warn!("ffmpeg stderr: {trimmed}");
                    if !evicted
                        && (trimmed.contains("403 Forbidden") || trimmed.contains("404 Not Found"))
                    {
                        evicted = true;
                        if let Some((state, Some(key))) = &cache_evict {
                            state.resolved_streams.blocking_write().remove(key);
                        }
                    }
                }
            }
        });
    }

    let container = ChildContainer::from(child);
    let raw = RawAdapter::new(ReadOnlySource::new(container), 48_000, 2);
    Ok(Input::from(raw))
}

pub fn adjust_seek_past_segment(pos_secs: f64, segments: &[SponsorSegment]) -> f64 {
    let mut current = pos_secs;
    for _ in 0..segments.len() {
        if let Some(seg) = segments
            .iter()
            .find(|s| current >= s.start_secs && current + 0.5 < s.end_secs)
        {
            current = seg.end_secs;
        } else {
            break;
        }
    }
    current
}

fn spawn_sponsorblock_watcher(
    ctx: SerenityContext,
    state: Arc<BotState>,
    guild_id: GuildId,
    generation: u64,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(1));
        loop {
            interval.tick().await;
            let Some(session_arc) = state.get_session(guild_id).await else {
                break;
            };
            let jump_target = {
                let guard = session_arc.lock().await;
                if guard.generation != generation {
                    break;
                }
                if guard.paused {
                    continue;
                }
                let pos = guard.current_position_secs();
                guard
                    .current_segments
                    .iter()
                    .find(|s| pos >= s.start_secs && pos + 1.0 < s.end_secs)
                    .map(|s| (s.end_secs, s.category.clone(), guard.current.clone()))
            };

            if let Some((end_secs, category, Some(track))) = jump_target {
                info!(
                    "SponsorBlock skipping '{}' segment in guild {} -> {:.1}s",
                    category, guild_id, end_secs
                );
                if let Err(err) = start_track_playback(&ctx, &state, guild_id, track, end_secs).await
                {
                    warn!("SponsorBlock skip failed in guild {guild_id}: {err}");
                }
                break;
            }
        }
    })
}

struct TrackErrorHandler {
    guild_id: GuildId,
    title: String,
}

#[async_trait]
impl EventHandler for TrackErrorHandler {
    async fn act(&self, ctx: &EventContext<'_>) -> Option<Event> {
        warn!(
            "Songbird track error for '{}' in guild {}: {:?}",
            self.title, self.guild_id, ctx
        );
        None
    }
}

struct TrackEndHandler {
    ctx: SerenityContext,
    state: Arc<BotState>,
    guild_id: GuildId,
    generation: u64,
}

#[async_trait]
impl EventHandler for TrackEndHandler {
    async fn act(&self, _ctx: &EventContext<'_>) -> Option<Event> {
        let Some(session_arc) = self.state.get_session(self.guild_id).await else {
            return None;
        };
        let is_current_gen = session_arc.lock().await.generation == self.generation;
        if !is_current_gen {
            return None;
        }

        let ctx = self.ctx.clone();
        let state = self.state.clone();
        let guild_id = self.guild_id;
        tokio::spawn(async move {
            if let Err(err) = advance_queue(&ctx, &state, guild_id, true).await {
                warn!("Error advancing queue in guild {guild_id}: {err}");
            }
        });
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;
    use songbird::input::codecs::{get_codec_registry, get_probe};
    use songbird::input::core::codecs::DecoderOptions;
    use songbird::input::core::formats::FormatOptions;
    use songbird::input::core::io::MediaSourceStream;
    use songbird::input::core::meta::MetadataOptions;
    use songbird::input::core::probe::Hint;

    #[test]
    fn raw_adapter_pcm_f32le_is_decodable_by_songbird_registry() {
        // 20ms of stereo 48kHz f32le silence (960 frames * 2 channels * 4 bytes)
        let pcm_bytes = vec![0u8; 960 * 2 * 4];
        let raw = RawAdapter::new(ReadOnlySource::new(Cursor::new(pcm_bytes)), 48_000, 2);
        let mss = MediaSourceStream::new(Box::new(raw), Default::default());

        let mut probed = get_probe()
            .format(
                &Hint::new(),
                mss,
                &FormatOptions::default(),
                &MetadataOptions::default(),
            )
            .expect("RawAdapter stream must probe as Songbird rawf32");

        let track = probed
            .format
            .default_track()
            .expect("rawf32 must expose a default track");
        let mut decoder = get_codec_registry()
            .make(&track.codec_params, &DecoderOptions::default())
            .expect("Symphonia PCM codec must be enabled for CODEC_TYPE_PCM_F32LE");

        let packet = probed
            .format
            .next_packet()
            .expect("rawf32 must yield a PCM packet");
        let decoded = decoder
            .decode(&packet)
            .expect("PCM decoder must decode raw f32le packet");
        assert!(decoded.frames() > 0);
    }
}
