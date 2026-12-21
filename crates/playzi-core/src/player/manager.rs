use super::*;

#[derive(Clone)]
pub struct PlayerManager {
    pub(super) state_store: StateStore,
    pub(super) config: ConfigStore,
    pub(super) ytdlp_override: Option<String>,
    pub(super) raw_cache: Arc<Mutex<HashMap<String, CachedRawVideo>>>,
    pub(super) in_flight: Arc<Mutex<InFlightMap>>,
    pub(super) stream_urls: Arc<Mutex<HashMap<(String, String), UpstreamStreamEntry>>>,
    pub(super) upgrade_in_flight: Arc<Mutex<UpgradeInFlightMap>>,
    pub(super) bg_upgrade_sem: Arc<Semaphore>,
    pub(super) bot_check_until: Arc<Mutex<Option<Instant>>>,
    pub(super) loudness_cache: Arc<Mutex<HashMap<String, Option<f64>>>>,
    pub(super) loudness_client: reqwest::Client,
    pub(super) innertube_client: reqwest::Client,
    pub(super) yt_worker: YtWorkerClient,
    pub(super) playback: Arc<Mutex<PlaybackState>>,
    pub(super) last_timings: Arc<Mutex<crate::diagnostics::PlaybackTimings>>,
    pub(super) session: Arc<Mutex<ManagedSession>>,
    pub(super) events: broadcast::Sender<PlayerEvent>,
}

impl PlayerManager {
    pub fn new(state_store: StateStore, config: ConfigStore) -> Self {
        let (events, _) = broadcast::channel(EVENT_CHANNEL_CAPACITY);
        let loudness_client = reqwest::Client::builder()
            .user_agent(DEFAULT_USER_AGENT)
            .timeout(Duration::from_secs(4))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        let innertube_client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(4))
            .timeout(Duration::from_secs(6))
            .pool_max_idle_per_host(8)
            .tcp_nodelay(true)
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        let yt_worker = YtWorkerClient::new(config.clone());
        Self {
            state_store,
            config,
            ytdlp_override: None,
            raw_cache: Arc::new(Mutex::new(HashMap::new())),
            in_flight: Arc::new(Mutex::new(HashMap::new())),
            stream_urls: Arc::new(Mutex::new(HashMap::new())),
            upgrade_in_flight: Arc::new(Mutex::new(HashMap::new())),
            bg_upgrade_sem: Arc::new(Semaphore::new(BG_UPGRADE_MAX_CONCURRENT)),
            bot_check_until: Arc::new(Mutex::new(None)),
            loudness_cache: Arc::new(Mutex::new(HashMap::new())),
            loudness_client,
            innertube_client,
            yt_worker,
            playback: Arc::new(Mutex::new(PlaybackState::default())),
            last_timings: Arc::new(Mutex::new(crate::diagnostics::PlaybackTimings::default())),
            session: Arc::new(Mutex::new(ManagedSession {
                child: None,
                ipc_endpoint: None,
            })),
            events,
        }
    }

    pub fn with_ytdlp_bin(mut self, bin: impl Into<String>) -> Self {
        self.ytdlp_override = Some(bin.into());
        self
    }

    pub fn subscribe(&self) -> broadcast::Receiver<PlayerEvent> {
        self.events.subscribe()
    }

    pub fn playback_state(&self) -> PlaybackState {
        let mut guard = self.playback.lock().expect("playback lock");
        // Refresh active status if child exited
        if guard.active {
            let mut sess = self.session.lock().expect("session lock");
            if let Some(child) = sess.child.as_mut() {
                if let Ok(Some(_)) = child.try_wait() {
                    sess.child = None;
                    sess.ipc_endpoint = None;
                    guard.active = false;
                    guard.paused = false;
                    guard.ipc_endpoint = None;
                }
            }
        }
        guard.clone()
    }

    pub fn last_playback_timings(&self) -> crate::diagnostics::PlaybackTimings {
        self.last_timings
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default()
    }

    pub(super) fn record_resolve_timing(
        &self,
        video_id: Option<String>,
        source_tier: &str,
        resolve_ms: u64,
        fallback_reason: Option<String>,
    ) {
        if let Ok(mut guard) = self.last_timings.lock() {
            guard.video_id = video_id;
            guard.source_tier = Some(source_tier.to_string());
            guard.resolve_ms = Some(resolve_ms);
            guard.fallback_reason = fallback_reason;
            guard.updated_at = Some(chrono::Utc::now().timestamp());
        }
    }

    /// Appends a single timestamped diagnostic line to `data/web-player.log` (auto-rotated at 1 MiB).
    pub fn log_web_player(&self, source: &str, event: &str, details: &str) {
        let cfg = self.config.snapshot();
        let log_path = cfg.data_dir.join("web-player.log");
        append_web_player_log(&log_path, source, event, details);
    }

    pub fn capabilities(&self) -> PlayerCapabilities {
        let cfg = self.config.snapshot();
        let mpv_path = resolve_player_binary(PlayerBackend::Mpv, &cfg.mpv_path, &cfg.root);
        let vlc_path = resolve_player_binary(PlayerBackend::Vlc, &cfg.vlc_path, &cfg.root);
        let ytdlp_path = self.resolve_ytdlp_bin();
        PlayerCapabilities {
            mpv_available: binary_exists(&mpv_path),
            mpv_path,
            vlc_available: binary_exists(&vlc_path),
            vlc_path,
            ytdlp_available: binary_exists(&ytdlp_path),
            ytdlp_path,
            hwdec_mode: "auto-safe".into(),
        }
    }

    pub fn resolve_ytdlp_bin(&self) -> String {
        if let Some(custom) = &self.ytdlp_override {
            if !custom.trim().is_empty() {
                return custom.clone();
            }
        }
        let cfg = self.config.snapshot();
        discover_ytdlp_binary(&cfg.root)
    }

    pub(super) fn resolve_cookie_file(&self) -> Option<PathBuf> {
        let cfg = self.config.snapshot();
        let store = CookieStore::new(&cfg.root, &cfg.data_dir);
        let configured = if cfg.cookies_file.trim().is_empty() {
            None
        } else {
            Some(cfg.cookies_file.as_str())
        };
        store.resolve_cookie_file(configured).ok()
    }

    pub(super) fn is_bot_check_active(&self) -> bool {
        let mut guard = self.bot_check_until.lock().expect("bot_check_until lock");
        match *guard {
            Some(until) if Instant::now() < until => true,
            Some(_) => {
                *guard = None;
                false
            }
            None => false,
        }
    }

    pub(super) fn mark_bot_check_active(&self) {
        let mut guard = self.bot_check_until.lock().expect("bot_check_until lock");
        *guard = Some(Instant::now() + Duration::from_secs(BOT_CHECK_COOLDOWN_SECS));
    }

    /// Launches playback in `mpv` (with GPU hwdec + JSON IPC + optional `--wid`) or `vlc`,
    /// validates local paths against `MEDIA_ROOT`, and records a play event in history.
    pub fn play(&self, req: PlayRequest) -> Result<PlayResponse> {
        let cfg = self.config.snapshot();
        let selected_name = req
            .player
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(&cfg.default_player);
        let backend = PlayerBackend::parse(selected_name)
            .ok_or_else(|| CoreError::Validation(format!("Unsupported player: {selected_name}")))?;

        let exe = match backend {
            PlayerBackend::Mpv => resolve_player_binary(PlayerBackend::Mpv, &cfg.mpv_path, &cfg.root),
            PlayerBackend::Vlc => resolve_player_binary(PlayerBackend::Vlc, &cfg.vlc_path, &cfg.root),
        };
        if exe.trim().is_empty() {
            return Err(CoreError::Validation(format!(
                "Player executable is not configured for {}",
                backend.as_str()
            )));
        }
        if !binary_exists(&exe) {
            return Err(CoreError::External(format!(
                "Configured {} executable was not found: {}",
                backend.as_str(),
                exe
            )));
        }

        let target = validate_play_target_in_roots(&req.target, &cfg.allowed_media_roots())?;
        let quality = req
            .quality
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(&cfg.playback_quality);

        // Stop any previous managed session cleanly before spawning a new one
        let _ = self.stop();

        let session_id = format!("play-{}", Uuid::new_v4());
        let ipc_endpoint = if backend == PlayerBackend::Mpv {
            Some(build_ipc_endpoint(&session_id))
        } else {
            None
        };

        let ytdlp_bin = self.resolve_ytdlp_bin();
        let cookie_file = self.resolve_cookie_file();
        let ytdlp_cache = cfg.data_dir.join("ytdlp_cache");
        let js_runtime = resolve_js_runtime();
        let title_for_player = req
            .title
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());

        let log_path = cfg.data_dir.join("player.log");

        let args = if backend == PlayerBackend::Vlc && is_youtube_url(&target) {
            match resolve_vlc_stream_urls(
                &ytdlp_bin,
                &ytdlp_cache,
                js_runtime.as_ref(),
                cookie_file.as_deref(),
                &target,
                quality,
                req.audio_only,
            ) {
                Ok((stream_url, audio_slave)) => build_vlc_args(
                    &stream_url,
                    req.audio_only,
                    audio_slave.as_deref(),
                    title_for_player,
                ),
                Err(err) => {
                    append_player_log(
                        &log_path,
                        &format!("[playzi] VLC yt-dlp resolution failed for {target}: {err}\n"),
                    );
                    return Err(err);
                }
            }
        } else if backend == PlayerBackend::Mpv {
            let mut mpv_args = build_mpv_args_with_ytdlp(
                &target,
                quality,
                req.audio_only,
                req.wid,
                ipc_endpoint.as_deref(),
                &ytdlp_bin,
                Some(&ytdlp_cache),
                js_runtime.as_ref(),
                None,
            );
            mpv_args.insert(
                0,
                format!("--log-file={}", cfg.data_dir.join("mpv.log").display()),
            );
            mpv_args
        } else {
            build_player_args(
                backend,
                &target,
                quality,
                req.audio_only,
                req.wid,
                ipc_endpoint.as_deref(),
                &ytdlp_bin,
                cookie_file.as_deref(),
            )
        };

        let (stdout_cfg, stderr_cfg) = prepare_player_log_stdio(&log_path, backend, &exe, &args);

        let mut cmd = StdCommand::new(&exe);
        cmd.args(&args)
            .stdin(Stdio::null())
            .stdout(stdout_cfg)
            .stderr(stderr_cfg);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        let child = cmd
            .spawn()
            .map_err(|err| {
                CoreError::External(format!(
                    "Failed to launch {} ({}): {}",
                    backend.as_str(),
                    exe,
                    err
                ))
            })?;

        {
            let mut sess = self.session.lock().expect("session lock");
            sess.child = Some(child);
            sess.ipc_endpoint = ipc_endpoint.clone();
        }

        let title = req
            .title
            .clone()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| target.clone());

        let new_state = {
            let mut st = self.playback.lock().expect("playback lock");
            st.active = true;
            st.paused = false;
            st.position_secs = 0.0;
            st.duration_secs = 0.0;
            st.title = title.clone();
            st.target = target.clone();
            st.backend = backend.as_str().to_string();
            st.hwdec = if backend == PlayerBackend::Mpv {
                "auto-safe".into()
            } else {
                "external".into()
            };
            st.audio_only = req.audio_only;
            st.session_id = Some(session_id.clone());
            st.ipc_endpoint = ipc_endpoint.clone();
            st.error = None;
            st.clone()
        };

        self.emit_event("started", new_state);

        let url_field = if target.starts_with("http://") || target.starts_with("https://") {
            target.clone()
        } else {
            String::new()
        };
        let _ = add_history_event(
            &self.state_store,
            json!({
                "id": session_id,
                "action": "play",
                "title": title,
                "url": url_field,
                "target": target,
                "player": backend.as_str(),
                "thumbnail": req.thumbnail.unwrap_or_default(),
                "channel": req.channel.unwrap_or_default(),
            }),
        );

        Ok(PlayResponse {
            ok: true,
            player: backend.as_str().to_string(),
            executable: exe,
            target,
            session_id,
            ipc_endpoint,
        })
    }

    /// Stops any active managed player process and resets playback state.
    pub fn stop(&self) -> Result<PlaybackState> {
        {
            let mut sess = self.session.lock().expect("session lock");
            if let Some(ref endpoint) = sess.ipc_endpoint {
                let _ = send_mpv_ipc_json(endpoint, &json!({ "command": ["quit"] }));
            }
            if let Some(mut child) = sess.child.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
            sess.ipc_endpoint = None;
        }

        let updated = {
            let mut st = self.playback.lock().expect("playback lock");
            st.active = false;
            st.paused = false;
            st.position_secs = 0.0;
            st.ipc_endpoint = None;
            st.clone()
        };

        self.emit_event("stopped", updated.clone());
        Ok(updated)
    }

    /// Gracefully stops any managed external player and the persistent yt-worker process.
    pub async fn shutdown(&self) {
        let _ = self.stop();
        self.yt_worker.shutdown().await;
    }

    /// Sends a control command to the active `mpv` JSON IPC server and updates local state.
    pub fn control(&self, cmd: PlayerControlCommand) -> Result<PlaybackState> {
        if matches!(cmd, PlayerControlCommand::Stop) {
            return self.stop();
        }

        let endpoint = {
            let sess = self.session.lock().expect("session lock");
            sess.ipc_endpoint.clone()
        };

        let Some(endpoint) = endpoint else {
            return Err(CoreError::Validation(
                "No active mpv IPC session to control".into(),
            ));
        };

        let ipc_payload = build_mpv_ipc_command(&cmd);
        send_mpv_ipc_json(&endpoint, &ipc_payload)?;

        let updated = {
            let mut st = self.playback.lock().expect("playback lock");
            match cmd {
                PlayerControlCommand::Pause { paused } => st.paused = paused,
                PlayerControlCommand::TogglePause => st.paused = !st.paused,
                PlayerControlCommand::Seek { seconds, relative } => {
                    if relative {
                        st.position_secs = (st.position_secs + seconds).max(0.0);
                    } else {
                        st.position_secs = seconds.max(0.0);
                    }
                }
                PlayerControlCommand::SetVolume { volume } => {
                    st.volume = volume.clamp(0.0, 150.0);
                }
                PlayerControlCommand::SetMute { muted } => st.muted = muted,
                PlayerControlCommand::LoadFile {
                    url,
                    title,
                    audio_only,
                } => {
                    st.target = url.clone();
                    st.title = title.unwrap_or(url);
                    st.audio_only = audio_only;
                    st.paused = false;
                    st.position_secs = 0.0;
                }
                PlayerControlCommand::SetAudioTrack { .. } | PlayerControlCommand::Stop => {}
            }
            st.clone()
        };

        self.emit_event("updated", updated.clone());
        Ok(updated)
    }

    /// Resolves direct video/audio streams and metadata via `yt-dlp --dump-single-json`,
    /// with expiry-aware in-memory caching.
    pub async fn resolve_stream(
        &self,
        url: &str,
        quality: Option<&str>,
        audio_only: bool,
    ) -> Result<ResolvedStreamInfo> {
        self.resolve_stream_with_refresh(url, quality, audio_only, false)
            .await
    }

    /// Resolves direct video/audio streams, optionally bypassing and replacing any cached entry.
    pub async fn resolve_stream_with_refresh(
        &self,
        url: &str,
        quality: Option<&str>,
        audio_only: bool,
        force_refresh: bool,
    ) -> Result<ResolvedStreamInfo> {
        self.resolve_stream_with_options(url, quality, audio_only, force_refresh, None)
            .await
    }

    /// Resolves direct video/audio streams with optional cache bypass and audio language selection.
    pub async fn resolve_stream_with_options(
        &self,
        url: &str,
        quality: Option<&str>,
        audio_only: bool,
        force_refresh: bool,
        audio_lang: Option<&str>,
    ) -> Result<ResolvedStreamInfo> {
        self.resolve_stream_with_prefetch(
            url,
            quality,
            audio_only,
            force_refresh,
            audio_lang,
            false,
        )
        .await
    }

    /// Resolves direct video/audio streams, optionally marking the request as a background prefetch
    /// (which warms the fast InnerTube cache without spawning heavy `yt-dlp` upgrade subprocesses).
    pub async fn resolve_stream_with_prefetch(
        &self,
        url: &str,
        quality: Option<&str>,
        audio_only: bool,
        force_refresh: bool,
        audio_lang: Option<&str>,
        is_prefetch: bool,
    ) -> Result<ResolvedStreamInfo> {
        let trimmed = url.trim();
        validate_http_url(trimmed)?;
        let cfg = self.config.snapshot();
        let qual = quality
            .filter(|q| !q.trim().is_empty())
            .unwrap_or(&cfg.playback_quality);
        let norm_lang = audio_lang.map(str::trim).filter(|s| !s.is_empty());
        let raw = self
            .resolve_raw_video(trimmed, force_refresh, is_prefetch)
            .await?;
        Ok(raw.project_with_audio_lang(qual, audio_only, norm_lang))
    }

    /// Generates an in-memory DASH `.mpd` manifest for a video URL using the cached or resolved formats.
    /// When `quality` is `"audio"`, emits an audio-only DASH manifest (no video AdaptationSet).
    pub async fn resolve_dash_manifest(
        &self,
        url: &str,
        quality: Option<&str>,
        proxy_prefix: &str,
    ) -> Result<String> {
        self.resolve_dash_manifest_with_lang(url, quality, proxy_prefix, None)
            .await
    }

    /// Generates an in-memory DASH `.mpd` manifest with an optional preferred `audio_lang`.
    pub async fn resolve_dash_manifest_with_lang(
        &self,
        url: &str,
        quality: Option<&str>,
        proxy_prefix: &str,
        audio_lang: Option<&str>,
    ) -> Result<String> {
        let audio_only = quality.is_some_and(|q| q.eq_ignore_ascii_case("audio"));
        let info = self
            .resolve_stream_with_options(url, quality, audio_only, false, audio_lang)
            .await?;
        let video_id = extract_video_id(url);
        let audio = info.audio.as_ref().ok_or_else(|| {
            CoreError::External("No audio stream available for DASH manifest".into())
        })?;
        if audio_only {
            self.log_web_player(
                "resolver",
                "dash_manifest",
                &format!(
                    "vid={} mode=audio lang={} a_itag={} a_len={:?}",
                    video_id.as_deref().unwrap_or("-"),
                    audio_lang.unwrap_or("default"),
                    audio.format_id,
                    audio.content_length
                ),
            );
            return build_dash_audio_mpd_manifest_for_video(
                info.duration,
                audio,
                proxy_prefix,
                video_id.as_deref(),
            );
        }
        let video = info.video.as_ref().ok_or_else(|| {
            CoreError::External("No video stream available for DASH manifest".into())
        })?;
        self.log_web_player(
            "resolver",
            "dash_manifest",
            &format!(
                "vid={} mode=video q={} lang={} v_itag={} {}p v_len={:?} a_itag={} a_len={:?}",
                video_id.as_deref().unwrap_or("-"),
                quality.unwrap_or("best"),
                audio_lang.unwrap_or("default"),
                video.format_id,
                video.height.unwrap_or(0),
                video.content_length,
                audio.format_id,
                audio.content_length
            ),
        );
        build_dash_mpd_manifest_for_video(
            info.duration,
            video,
            audio,
            proxy_prefix,
            video_id.as_deref(),
        )
    }

    pub(super) async fn resolve_raw_video(
        &self,
        url: &str,
        force_refresh: bool,
        is_prefetch: bool,
    ) -> Result<CachedRawVideo> {
        let vid_opt = extract_video_id(url);
        let cache_key = vid_opt
            .as_ref()
            .map(|id| format!("yt:{id}"))
            .unwrap_or_else(|| url.to_string());

        if force_refresh {
            if let Some(ref vid) = vid_opt {
                let had_len_mismatch = self.has_len_mismatch_for_video(vid);
                if had_len_mismatch
                    && let Some(cached) = self.get_cached_raw(&cache_key)
                    && cached.from_ytdlp
                    && cached.cached_at.elapsed() < Duration::from_secs(300)
                {
                    self.clear_stream_urls_for_video(vid);
                    self.register_stream_urls(vid, &cached.formats, true);
                    self.log_web_player(
                        "resolver",
                        "resolve_ok",
                        &format!(
                            "tier=yt_dlp_cached_recovery vid={} ms=0 formats={} refresh=true",
                            vid,
                            cached.formats.len()
                        ),
                    );
                    if !is_prefetch {
                        self.record_resolve_timing(
                            Some(vid.clone()),
                            "yt_dlp_cached_recovery",
                            0,
                            Some("len_mismatch_recovery".into()),
                        );
                    }
                    return Ok(cached);
                }
                self.clear_stream_urls_for_video(vid);
            }
            if let Ok(mut cache) = self.raw_cache.lock() {
                cache.remove(&cache_key);
            }
        } else if let Some(cached) = self.get_cached_raw(&cache_key) {
            if is_youtube_url(url)
                && let Some(ref vid) = vid_opt
            {
                // Rehydrate evicted/expired stream_urls from still-valid raw_cache without
                // downgrading existing upgraded or len_mismatch entries.
                self.register_stream_urls(vid, &cached.formats, cached.from_ytdlp);
                if !is_prefetch {
                    self.maybe_spawn_bg_upgrade_for_video(vid, url);
                }
            }
            if !is_prefetch {
                self.record_resolve_timing(vid_opt.clone(), "cache", 0, None);
            }
            return Ok(cached);
        }

        // Single-flight deduplication: if another task (e.g. hover prefetch) is already
        // resolving the same video, await its result instead of firing a duplicate request.
        let mut rx_opt = None;
        if !force_refresh {
            let mut inflight = self.in_flight.lock().expect("in_flight lock");
            if let Some(tx) = inflight.get(&cache_key) {
                rx_opt = Some(tx.subscribe());
            } else {
                let (tx, _) = broadcast::channel(8);
                inflight.insert(cache_key.clone(), tx);
            }
        }

        if let Some(mut rx) = rx_opt {
            return match rx.recv().await {
                Ok(Ok(raw)) => {
                    if is_youtube_url(url)
                        && let Some(ref vid) = vid_opt
                    {
                        self.register_stream_urls(vid, &raw.formats, raw.from_ytdlp);
                        if !is_prefetch {
                            self.maybe_spawn_bg_upgrade_for_video(vid, url);
                        }
                    }
                    Ok(raw)
                }
                Ok(Err(msg)) => Err(CoreError::External(msg)),
                Err(_) => {
                    // Sender dropped unexpectedly; fall back to fresh resolution.
                    self.fetch_raw_video_uncached(url, &cache_key, force_refresh, is_prefetch)
                        .await
                }
            };
        }

        let result = self
            .fetch_raw_video_uncached(url, &cache_key, force_refresh, is_prefetch)
            .await;

        if !force_refresh {
            let tx_opt = self
                .in_flight
                .lock()
                .expect("in_flight lock")
                .remove(&cache_key);
            if let Some(tx) = tx_opt {
                let _ = tx.send(result.as_ref().cloned().map_err(|e| e.to_string()));
            }
        }

        result
    }

    pub(super) async fn fetch_raw_video_uncached(
        &self,
        url: &str,
        cache_key: &str,
        force_refresh: bool,
        is_prefetch: bool,
    ) -> Result<CachedRawVideo> {
        // Fast path: direct InnerTube IOS /youtubei/v1/player (~240-350ms warm vs ~5.8s yt-dlp).
        // Skip fast path on explicit force_refresh (auto-recovery after playback error) so
        // recovery transparently switches to yt-dlp HLS, or during an active IP bot-check
        // cooldown when cookies are available for yt-dlp.
        let t0 = Instant::now();
        let vid_for_log = extract_video_id(url).unwrap_or_else(|| "-".to_string());
        let skip_ios_for_bot_check =
            self.is_bot_check_active() && self.resolve_cookie_file().is_some();
        if !force_refresh && !skip_ios_for_bot_check && is_youtube_url(url) {
            if let Some(vid) = extract_video_id(url) {
                match self
                    .resolve_via_innertube_ios(&vid, url, is_prefetch)
                    .await
                {
                    Ok(mut fast_raw) => {
                        if let Some(db) = fast_raw.loudness_db {
                            if let Ok(mut lcache) = self.loudness_cache.lock() {
                                lcache.insert(vid.clone(), Some(db));
                            }
                        } else if let Ok(lcache) = self.loudness_cache.lock()
                            && let Some(Some(db)) = lcache.get(&vid)
                        {
                            fast_raw.loudness_db = Some(*db);
                        }
                        let elapsed_ms = t0.elapsed().as_millis() as u64;
                        self.log_web_player(
                            "resolver",
                            "resolve_ok",
                            &format!(
                                "tier=innertube_ios vid={} ms={} formats={} refresh={} prefetch={}",
                                vid,
                                elapsed_ms,
                                fast_raw.formats.len(),
                                force_refresh,
                                is_prefetch
                            ),
                        );
                        if !is_prefetch {
                            self.record_resolve_timing(
                                Some(vid.clone()),
                                "innertube_ios",
                                elapsed_ms,
                                None,
                            );
                        }
                        self.put_cached_raw(cache_key.to_string(), fast_raw.clone());
                        return Ok(fast_raw);
                    }
                    Err(err) => {
                        let bot = is_bot_check_error(&err.to_string());
                        if bot {
                            self.mark_bot_check_active();
                        }
                        self.log_web_player(
                            "resolver",
                            "tier_fallback",
                            &format!(
                                "tier=innertube_ios vid={} ms={} bot_check={} err={}",
                                vid,
                                t0.elapsed().as_millis(),
                                bot,
                                err
                            ),
                        );
                    }
                }
            }
        }

        // Tier 2 fast path: persistent MIT YouTube.js + BgUtils Node worker (~0.5-2s warm
        // even under IP bot-check with cookies). Registers DASH formats immediately via
        // /yt-stream?v=<vid>&itag=<itag> and upgrades tail URLs in background before 60s cutoff.
        if !force_refresh && is_youtube_url(url) {
            if let Some(vid) = extract_video_id(url) {
                let cookie_file = self.resolve_cookie_file();
                let t_worker = Instant::now();
                match self
                    .yt_worker
                    .resolve_video(&vid, url, cookie_file.as_deref())
                    .await
                {
                    Ok(mut worker_raw) => {
                        if let Some(db) = worker_raw.loudness_db {
                            if let Ok(mut lcache) = self.loudness_cache.lock() {
                                lcache.insert(vid.clone(), Some(db));
                            }
                        } else if let Ok(lcache) = self.loudness_cache.lock()
                            && let Some(Some(db)) = lcache.get(&vid)
                        {
                            worker_raw.loudness_db = Some(*db);
                        }
                        self.register_stream_urls(&vid, &worker_raw.formats, false);
                        if !is_prefetch {
                            self.spawn_bg_ytdlp_upgrade(vid.clone(), url.to_string());
                        }
                        let worker_ms = t_worker.elapsed().as_millis() as u64;
                        self.log_web_player(
                            "resolver",
                            "resolve_ok",
                            &format!(
                                "tier=yt_worker vid={} ms={} formats={} refresh={} prefetch={}",
                                vid,
                                worker_ms,
                                worker_raw.formats.len(),
                                force_refresh,
                                is_prefetch
                            ),
                        );
                        if !is_prefetch {
                            let reason = if skip_ios_for_bot_check {
                                Some("innertube_bot_check_cooldown".into())
                            } else {
                                Some("innertube_fallback_to_yt_worker".into())
                            };
                            self.record_resolve_timing(
                                Some(vid.clone()),
                                "yt_worker",
                                t0.elapsed().as_millis() as u64,
                                reason,
                            );
                        }
                        self.put_cached_raw(cache_key.to_string(), worker_raw.clone());
                        return Ok(worker_raw);
                    }
                    Err(err) => {
                        self.log_web_player(
                            "resolver",
                            "tier_fallback",
                            &format!(
                                "tier=yt_worker vid={} ms={} err={}",
                                vid,
                                t_worker.elapsed().as_millis(),
                                err
                            ),
                        );
                    }
                }
            }
        }

        let t_ytdlp = Instant::now();
        let cached_loudness = extract_video_id(url).and_then(|vid| {
            self.loudness_cache
                .lock()
                .ok()
                .and_then(|c| c.get(&vid).copied().flatten())
        });
        let (raw_res, fetched_loudness) = if cached_loudness.is_some() {
            (self.run_ytdlp_json(url, false, None).await, cached_loudness)
        } else {
            tokio::join!(
                self.run_ytdlp_json(url, false, None),
                self.fetch_loudness_db(url),
            )
        };
        let raw = match raw_res {
            Ok(raw) => raw,
            Err(err) => {
                self.log_web_player(
                    "resolver",
                    "resolve_err",
                    &format!(
                        "tier=yt_dlp vid={} ms={} refresh={} err={}",
                        vid_for_log,
                        t_ytdlp.elapsed().as_millis(),
                        force_refresh,
                        err
                    ),
                );
                return Err(err);
            }
        };
        let mut cached = parse_ytdlp_raw_video(&raw, url);
        if cached.loudness_db.is_none() {
            cached.loudness_db = fetched_loudness;
        }
        if let Some(vid) = extract_video_id(url) {
            self.register_stream_urls(&vid, &cached.formats, true);
        }
        let total_ms = t0.elapsed().as_millis() as u64;
        self.log_web_player(
            "resolver",
            "resolve_ok",
            &format!(
                "tier=yt_dlp vid={} ms={} total_ms={} formats={} refresh={}",
                vid_for_log,
                t_ytdlp.elapsed().as_millis(),
                total_ms,
                cached.formats.len(),
                force_refresh
            ),
        );
        if !is_prefetch {
            let reason = if force_refresh {
                Some("force_refresh_yt_dlp".into())
            } else if is_youtube_url(url) {
                Some("fallback_to_yt_dlp".into())
            } else {
                None
            };
            self.record_resolve_timing(extract_video_id(url), "yt_dlp", total_ms, reason);
        }
        self.put_cached_raw(cache_key.to_string(), cached.clone());
        Ok(cached)
    }

    pub(super) async fn resolve_via_innertube_ios(
        &self,
        video_id: &str,
        original_url: &str,
        is_prefetch: bool,
    ) -> Result<CachedRawVideo> {
        let yt_hl = std::env::var("PLAYZI_YT_LANG")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "es".to_string());
        let yt_gl = std::env::var("PLAYZI_YT_REGION")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "EC".to_string());
        let body = json!({
            "videoId": video_id,
            "context": {
                "client": {
                    "clientName": "IOS",
                    "clientVersion": IOS_INNERTUBE_CLIENT_VERSION,
                    "deviceMake": "Apple",
                    "deviceModel": "iPhone16,2",
                    "osName": "iPhone",
                    "osVersion": "18.3.2.22D82",
                    "hl": yt_hl,
                    "gl": yt_gl,
                }
            },
            "contentCheckOk": true,
            "racyCheckOk": true,
        });

        let resp = self
            .innertube_client
            .post(INNERTUBE_PLAYER_URL)
            .header("User-Agent", IOS_INNERTUBE_USER_AGENT)
            .header("X-YouTube-Client-Name", "5")
            .header("X-YouTube-Client-Version", IOS_INNERTUBE_CLIENT_VERSION)
            .json(&body)
            .send()
            .await
            .map_err(|e| CoreError::External(format!("InnerTube IOS request failed: {e}")))?;

        if !resp.status().is_success() {
            return Err(CoreError::External(format!(
                "InnerTube IOS returned HTTP {}",
                resp.status()
            )));
        }

        let data: Value = resp
            .json()
            .await
            .map_err(|e| CoreError::External(format!("InnerTube IOS JSON parse failed: {e}")))?;

        let raw = parse_innertube_player_json(&data, video_id, original_url)?;

        // Register IOS adaptive formats immediately so playback starts in ~250-450ms via
        // stable /yt-stream?v=<vid>&itag=<itag> proxy URLs. YouTube enforces GVS PO tokens
        // past ~60s on IOS streams; when this is an active playback (not a background prefetch),
        // silently swap (vid, itag) to identical-byte yt-dlp URLs before the 60s cutoff.
        self.register_stream_urls(video_id, &raw.formats, false);

        if !is_prefetch {
            self.spawn_bg_ytdlp_upgrade(video_id.to_string(), original_url.to_string());
        }

        Ok(raw)
    }

    pub(super) fn spawn_bg_ytdlp_upgrade(&self, video_id: String, original_url: String) {
        let mgr = self.clone();
        tokio::spawn(async move {
            let _permit = mgr.bg_upgrade_sem.clone().acquire_owned().await.ok();
            // Re-check after waiting on the semaphore: a foreground 403 refresh may have
            // already upgraded this video or marked it len_mismatch while we were queued.
            if !mgr.has_unupgraded_stream_for_video(&video_id) {
                return;
            }
            let _ = mgr.ensure_yt_stream_upgraded(&video_id, &original_url).await;
        });
    }

    pub(super) fn has_unupgraded_stream_for_video(&self, video_id: &str) -> bool {
        let map = self.stream_urls.lock().expect("stream_urls lock");
        map.iter().any(|((vid, _), e)| {
            vid == video_id && !e.upgraded && !e.len_mismatch && !e.is_expired()
        })
    }

    /// Triggers a background `yt-dlp` upgrade if a previously prefetched video is now being played
    /// and still has un-upgraded stream entries.
    pub(super) fn maybe_spawn_bg_upgrade_for_video(&self, video_id: &str, original_url: &str) {
        if !self.has_unupgraded_stream_for_video(video_id) {
            return;
        }
        let already_in_flight = self
            .upgrade_in_flight
            .lock()
            .expect("upgrade_in_flight lock")
            .contains_key(video_id);
        if !already_in_flight {
            self.spawn_bg_ytdlp_upgrade(video_id.to_string(), original_url.to_string());
        }
    }

    pub(super) fn clear_stream_urls_for_video(&self, video_id: &str) {
        let mut map = self.stream_urls.lock().expect("stream_urls lock");
        map.retain(|(vid, _), _| vid != video_id);
    }

    pub(super) fn has_len_mismatch_for_video(&self, video_id: &str) -> bool {
        let map = self.stream_urls.lock().expect("stream_urls lock");
        map.iter()
            .any(|((vid, _), entry)| vid == video_id && entry.len_mismatch && !entry.is_expired())
    }

    pub fn resolve_yt_stream_entry(&self, video_id: &str, itag: &str) -> Option<UpstreamStreamEntry> {
        let mut map = self.stream_urls.lock().expect("stream_urls lock");
        let key = (video_id.to_string(), itag.to_string());
        let expired = map.get(&key)?.is_expired();
        if expired {
            map.remove(&key);
            return None;
        }
        let entry = map.get_mut(&key)?;
        entry.last_accessed = Instant::now();
        Some(entry.clone())
    }

    pub async fn ensure_yt_stream_upgraded(&self, video_id: &str, original_url: &str) -> Result<()> {
        let mut rx_opt = None;
        {
            let mut inflight = self
                .upgrade_in_flight
                .lock()
                .expect("upgrade_in_flight lock");
            if let Some(tx) = inflight.get(video_id) {
                rx_opt = Some(tx.subscribe());
            } else {
                let (tx, _) = broadcast::channel(8);
                inflight.insert(video_id.to_string(), tx);
            }
        }

        if let Some(mut rx) = rx_opt {
            return match rx.recv().await {
                Ok(Ok(())) => Ok(()),
                Ok(Err(msg)) => Err(CoreError::External(msg)),
                Err(_) => Err(CoreError::External(
                    "Background stream upgrade channel closed".into(),
                )),
            };
        }

        let t0 = Instant::now();
        let upgrade_res = async {
            let raw = self.run_ytdlp_json(original_url, false, None).await?;
            let mut cached = parse_ytdlp_raw_video(&raw, original_url);
            if cached.loudness_db.is_none() {
                if let Ok(lcache) = self.loudness_cache.lock() {
                    if let Some(Some(db)) = lcache.get(video_id) {
                        cached.loudness_db = Some(*db);
                    }
                }
            }
            if cached.loudness_db.is_none() {
                if let Ok(rcache) = self.raw_cache.lock() {
                    if let Some(prev) = rcache.get(&format!("yt:{video_id}")) {
                        cached.loudness_db = prev.loudness_db;
                    }
                }
            }
            self.register_stream_urls(video_id, &cached.formats, true);
            let itags: Vec<&str> = cached
                .formats
                .iter()
                .filter(|f| !f.format_id.is_empty() && !is_hls_url(&f.url))
                .map(|f| f.format_id.as_str())
                .take(16)
                .collect();
            self.log_web_player(
                "upgrade",
                "ytdlp_upgrade_ok",
                &format!(
                    "vid={} ms={} non_hls_itags=[{}]",
                    video_id,
                    t0.elapsed().as_millis(),
                    itags.join(",")
                ),
            );
            self.put_cached_raw(format!("yt:{video_id}"), cached);
            Ok::<(), CoreError>(())
        }
        .await;

        if let Err(ref err) = upgrade_res {
            self.log_web_player(
                "upgrade",
                "ytdlp_upgrade_err",
                &format!(
                    "vid={} ms={} err={}",
                    video_id,
                    t0.elapsed().as_millis(),
                    err
                ),
            );
        }

        let tx_opt = self
            .upgrade_in_flight
            .lock()
            .expect("upgrade_in_flight lock")
            .remove(video_id);
        if let Some(tx) = tx_opt {
            let _ = tx.send(upgrade_res.as_ref().map(|_| ()).map_err(|e| e.to_string()));
        }

        upgrade_res
    }

    pub(super) fn register_stream_urls(&self, video_id: &str, formats: &[StreamFormat], upgraded: bool) {
        if video_id.is_empty() {
            return;
        }
        let now = Instant::now();
        let mut map = self.stream_urls.lock().expect("stream_urls lock");
        if map.len() >= 1024 {
            map.retain(|_, v| !v.is_expired());
            if map.len() >= 1024 {
                let mut entries: Vec<((String, String), Instant)> = map
                    .iter()
                    .map(|(k, v)| (k.clone(), v.last_accessed))
                    .collect();
                entries.sort_by_key(|(_, ts)| *ts);
                let remove_count = entries.len().saturating_sub(768);
                for (k, _) in entries.into_iter().take(remove_count) {
                    map.remove(&k);
                }
            }
        }
        let mut skipped_len_mismatch: Vec<String> = Vec::new();
        let mut aliased_upgrades: Vec<String> = Vec::new();
        // Track highest audio_track_priority seen per format_id in this batch so multi-audio
        // InnerTube responses that share one format_id never let a dubbed track clobber the original.
        let mut batch_audio_prio: HashMap<String, u8> = HashMap::new();
        for fmt in formats {
            if fmt.format_id.is_empty()
                || is_hls_url(&fmt.url)
                || fmt.format_id.starts_with("sb")
                || ((fmt.vcodec.is_empty() || fmt.vcodec == "none")
                    && (fmt.acodec.is_empty() || fmt.acodec == "none"))
            {
                continue;
            }
            let prio = audio_track_priority(fmt);
            if let Some(&prev_prio) = batch_audio_prio.get(&fmt.format_id)
                && prio < prev_prio
            {
                continue;
            }
            batch_audio_prio.insert(fmt.format_id.clone(), prio);
            let key = (video_id.to_string(), fmt.format_id.clone());
            if let Some(existing) = map.get_mut(&key) {
                let existing_fresh = !existing.is_expired();
                if !upgraded && existing_fresh {
                    // Never downgrade or clobber a fresh entry (upgraded, verified, or len_mismatch)
                    // when rehydrating from raw_cache.
                    existing.last_accessed = now;
                    continue;
                }
                if upgraded
                    && existing_fresh
                    && let (Some(old_len), Some(new_len)) =
                        (existing.content_length, fmt.content_length)
                    && old_len != new_len
                {
                    // Guard DASH sidx byte-offset integrity: mark mismatch so 403 handler
                    // does not re-spawn yt-dlp in a loop against the same incompatible manifest.
                    existing.len_mismatch = true;
                    skipped_len_mismatch.push(format!(
                        "{}:{}!={}",
                        fmt.format_id, old_len, new_len
                    ));
                    continue;
                }
            }
            map.insert(
                key,
                UpstreamStreamEntry {
                    url: fmt.url.clone(),
                    content_length: fmt.content_length,
                    user_agent: extract_user_agent_header(&fmt.http_headers),
                    upgraded,
                    verified: upgraded,
                    len_mismatch: false,
                    expires_at: extract_url_expire(&fmt.url),
                    updated_at: now,
                    last_accessed: now,
                },
            );
        }

        // For multi-audio videos, InnerTube/yt-worker register base itags (e.g. "140" or "140-es")
        // while yt-dlp names them "140-0", "140-1", "140-2", "140-3". Bridge any remaining
        // un-upgraded entry for this video to its yt-dlp counterpart.
        if upgraded && !formats.is_empty() {
            let pending_keys: Vec<(String, Option<u64>)> = map
                .iter()
                .filter(|((vid, _), e)| {
                    vid == video_id && !e.upgraded && !e.len_mismatch && !e.is_expired()
                })
                .map(|((_, id), e)| (id.clone(), e.content_length))
                .collect();
            for (existing_id, existing_len) in pending_keys {
                let base_itag = existing_id.split('-').next().unwrap_or(&existing_id);
                let lang_hint = existing_id
                    .strip_prefix(&format!("{base_itag}-"))
                    .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("drc"));
                let is_existing_drc = existing_id.to_ascii_lowercase().ends_with("-drc");
                let candidates: Vec<&StreamFormat> = formats
                    .iter()
                    .filter(|f| {
                        !f.format_id.is_empty()
                            && !is_hls_url(&f.url)
                            && is_drc_format(f) == is_existing_drc
                            && (f.format_id == base_itag
                                || f.format_id.starts_with(&format!("{base_itag}-")))
                    })
                    .collect();
                let matched = if candidates.is_empty() {
                    None
                } else if let Some(hint) = lang_hint {
                    // Prioritize language match over content_length so CBR tracks (e.g. itag 140)
                    // with identical byte lengths across languages do not all collapse to 140-0.
                    let lang_matches: Vec<&StreamFormat> = candidates
                        .iter()
                        .copied()
                        .filter(|f| format_matches_audio_lang(f, hint))
                        .collect();
                    existing_len
                        .and_then(|len| {
                            lang_matches
                                .iter()
                                .copied()
                                .find(|f| f.content_length == Some(len))
                        })
                        .or_else(|| lang_matches.first().copied())
                } else {
                    existing_len
                        .and_then(|len| {
                            candidates
                                .iter()
                                .copied()
                                .find(|f| f.content_length == Some(len))
                        })
                        .or_else(|| {
                            if existing_len.is_none() {
                                candidates
                                    .iter()
                                    .copied()
                                    .max_by(|a, b| compare_audio_preference(a, b))
                            } else {
                                None
                            }
                        })
                };
                if let Some(fmt) = matched {
                    map.insert(
                        (video_id.to_string(), existing_id.clone()),
                        UpstreamStreamEntry {
                            url: fmt.url.clone(),
                            content_length: fmt.content_length.or(existing_len),
                            user_agent: extract_user_agent_header(&fmt.http_headers),
                            upgraded: true,
                            verified: true,
                            len_mismatch: false,
                            expires_at: extract_url_expire(&fmt.url),
                            updated_at: now,
                            last_accessed: now,
                        },
                    );
                    aliased_upgrades.push(format!("{existing_id}->{}", fmt.format_id));
                } else if let Some(existing) =
                    map.get_mut(&(video_id.to_string(), existing_id.clone()))
                    && !existing.upgraded
                {
                    // Guard against repeated 403 yt-dlp refresh loops when yt-dlp does not
                    // return a compatible non-HLS stream for this itag (e.g. IOS 4K itag 401).
                    existing.len_mismatch = true;
                    skipped_len_mismatch.push(format!("{existing_id}:missing_in_ytdlp"));
                }
            }
        }
        drop(map);
        if !aliased_upgrades.is_empty() {
            self.log_web_player(
                "upgrade",
                "ytdlp_upgrade_aliased",
                &format!("vid={} mapped=[{}]", video_id, aliased_upgrades.join(",")),
            );
        }
        if !skipped_len_mismatch.is_empty() {
            self.log_web_player(
                "upgrade",
                "register_len_mismatch",
                &format!(
                    "vid={} skipped=[{}]",
                    video_id,
                    skipped_len_mismatch.join(",")
                ),
            );
        }
    }

    #[cfg(test)]
    pub(super) fn mark_stream_urls_verified(&self, video_id: &str) {
        let mut map = self.stream_urls.lock().expect("stream_urls lock");
        for ((vid, _), entry) in map.iter_mut() {
            if vid == video_id {
                entry.verified = true;
            }
        }
    }

    pub(super) async fn fetch_loudness_db(&self, url: &str) -> Option<f64> {
        let vid = extract_video_id(url)?;
        {
            let cache = self.loudness_cache.lock().expect("loudness cache lock");
            if let Some(cached) = cache.get(&vid) {
                return *cached;
            }
        }
        let watch_url = format!("https://www.youtube.com/watch?v={vid}");
        let result = match self.loudness_client.get(&watch_url).send().await {
            Ok(resp) if resp.status().is_success() => match resp.text().await {
                Ok(html) => parse_loudness_db_from_html(&html),
                Err(_) => None,
            },
            _ => None,
        };
        let mut cache = self.loudness_cache.lock().expect("loudness cache lock");
        if cache.len() >= 512 {
            cache.clear();
        }
        cache.insert(vid, result);
        result
    }

    /// Resolves audio-only stream payload compatible with `/api/player/audio`.
    pub async fn resolve_audio(&self, url: &str) -> Result<Value> {
        self.resolve_audio_with_refresh(url, false).await
    }

    /// Resolves audio-only stream payload, optionally bypassing the stream cache.
    pub async fn resolve_audio_with_refresh(
        &self,
        url: &str,
        force_refresh: bool,
    ) -> Result<Value> {
        self.resolve_audio_with_options(url, force_refresh, false)
            .await
    }

    /// Resolves audio-only stream payload with optional cache bypass and prefetch mode.
    pub async fn resolve_audio_with_options(
        &self,
        url: &str,
        force_refresh: bool,
        is_prefetch: bool,
    ) -> Result<Value> {
        self.resolve_audio_for_language(url, force_refresh, is_prefetch, None).await
    }

    pub async fn resolve_audio_for_language(
        &self,
        url: &str,
        force_refresh: bool,
        is_prefetch: bool,
        language: Option<&str>,
    ) -> Result<Value> {
        let info = self
            .resolve_stream_with_prefetch(url, Some("audio"), true, force_refresh, language, is_prefetch)
            .await?;
        let audio = info
            .audio
            .as_ref()
            .ok_or_else(|| CoreError::External("No audio stream found for URL".into()))?;
        Ok(json!({
            "item": info.item,
            "duration": info.duration,
            "audio": audio,
            "audioTracks": info.audio_tracks,
            "streamUrl": audio.url,
            "proxyUrl": audio.url,
            "loudnessDb": info.loudness_db,
            "expiresAt": info.expires_at,
        }))
    }

    /// Lists available audio tracks for a video URL (`/api/player/audio-tracks`).
    pub async fn resolve_audio_tracks(&self, url: &str) -> Result<Vec<AudioTrack>> {
        let info = self.resolve_stream(url, None, false).await?;
        Ok(info.audio_tracks)
    }

    /// Resolves playlist entries cleanly via `yt-dlp --flat-playlist --dump-single-json`.
    /// Pass `limit: None` to fetch all entries in the playlist without a cap.
    pub async fn resolve_playlist(
        &self,
        url: &str,
        limit: Option<usize>,
    ) -> Result<Vec<PlaylistItem>> {
        let trimmed = url.trim();
        validate_http_url(trimmed)?;
        let playlist_end = limit.map(|l| l.max(1));
        let raw = self.run_ytdlp_json(trimmed, true, playlist_end).await?;
        Ok(parse_ytdlp_playlist_json(&raw, trimmed))
    }

    pub(super) async fn run_ytdlp_json(
        &self,
        url: &str,
        flat_playlist: bool,
        playlist_end: Option<usize>,
    ) -> Result<Value> {
        let ytdlp = self.resolve_ytdlp_bin();
        let cfg = self.config.snapshot();
        let cache_dir = cfg.data_dir.join("ytdlp_cache");
        let js_runtime = resolve_js_runtime();

        if flat_playlist {
            let cookie_file = self.resolve_cookie_file();
            let args = build_ytdlp_json_args(
                &cache_dir,
                js_runtime.as_ref(),
                cookie_file.as_deref(),
                url,
                true,
                playlist_end,
            );
            return self.run_ytdlp_json_once(&ytdlp, &args).await;
        }

        // For YouTube, prefer authenticated cookies first when available so IP bot-checks
        // and login-gated videos resolve in a single yt-dlp invocation (~6s faster on Windows),
        // falling back to unauthenticated if cookies are stale or restricted.
        // Never send YouTube cookies to non-YouTube domains.
        let unauth_args = build_ytdlp_json_args(
            &cache_dir,
            js_runtime.as_ref(),
            None,
            url,
            false,
            None,
        );
        if is_youtube_url(url) {
            if let Some(cookie_file) = self.resolve_cookie_file() {
                let auth_args = build_ytdlp_json_args(
                    &cache_dir,
                    js_runtime.as_ref(),
                    Some(cookie_file.as_path()),
                    url,
                    false,
                    None,
                );
                return match self.run_ytdlp_json_once(&ytdlp, &auth_args).await {
                    Ok(val) => Ok(val),
                    Err(_) => self.run_ytdlp_json_once(&ytdlp, &unauth_args).await,
                };
            }
        }

        let res = self.run_ytdlp_json_once(&ytdlp, &unauth_args).await;
        if let Err(ref err) = res {
            if is_bot_check_error(&err.to_string()) {
                self.mark_bot_check_active();
            }
        }
        res
    }

    pub(super) async fn run_ytdlp_json_once(&self, ytdlp: &str, args: &[String]) -> Result<Value> {
        let mut cmd = TokioCommand::new(ytdlp);
        cmd.args(args);
        cmd.stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);

        let output = cmd.output().await.map_err(|err| {
            CoreError::External(format!("Failed to execute yt-dlp ({ytdlp}): {err}"))
        })?;

        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            return Err(CoreError::External(if stderr.is_empty() {
                format!("yt-dlp exited with status {}", output.status)
            } else {
                stderr
            }));
        }

        let stdout = String::from_utf8_lossy(&output.stdout);
        serde_json::from_str::<Value>(stdout.trim())
            .map_err(|err| CoreError::External(format!("Invalid yt-dlp JSON output: {err}")))
    }

    pub(super) fn get_cached_raw(&self, key: &str) -> Option<CachedRawVideo> {
        let now_unix = now_unix_secs();
        let mut cache = self.raw_cache.lock().expect("raw_cache lock");
        let entry = cache.get(key)?;
        if entry.cached_at.elapsed() > Duration::from_secs(DEFAULT_STREAM_CACHE_TTL_SECS) {
            cache.remove(key);
            return None;
        }
        if let Some(exp) = entry.expires_at {
            if now_unix >= exp - EXPIRE_SAFETY_MARGIN_SECS {
                cache.remove(key);
                return None;
            }
        }
        Some(entry.clone())
    }

    pub(super) fn put_cached_raw(&self, key: String, entry: CachedRawVideo) {
        let mut cache = self.raw_cache.lock().expect("raw_cache lock");
        // Keep the most recent queue items, including their format lists and headers.
        if cache.len() >= 48 && !cache.contains_key(&key) {
            let mut entries: Vec<(String, Instant)> =
                cache.iter().map(|(k, v)| (k.clone(), v.cached_at)).collect();
            entries.sort_by_key(|(_, ts)| *ts);
            let remove_count = entries.len().saturating_sub(36);
            for (k, _) in entries.into_iter().take(remove_count) {
                cache.remove(&k);
            }
        }
        cache.insert(key, entry);
    }

    pub(super) fn emit_event(&self, kind: &str, state: PlaybackState) {
        let _ = self.events.send(PlayerEvent {
            kind: kind.to_string(),
            state,
        });
    }
}
