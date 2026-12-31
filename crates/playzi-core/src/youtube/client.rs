use super::*;

#[derive(Debug, Clone)]
pub struct YouTubeClient {
    http: reqwest::Client,
    base_url: String,
    hl: String,
    gl: String,
    search_cache: Arc<TtlCache<YouTubeSearchPage>>,
    metadata_cache: Arc<TtlCache<MediaItem>>,
    browse_cache: Arc<TtlCache<ChannelBrowseResult>>,
    tracking_cache: Arc<TtlCache<PlaybackTrackingUrls>>,
    details_cache: Arc<TtlCache<VideoDetails>>,
}

impl YouTubeClient {
    pub fn new() -> Result<Self> {
        let mut headers = HeaderMap::new();
        headers.insert(USER_AGENT, HeaderValue::from_static(DEFAULT_USER_AGENT));
        headers.insert(ORIGIN, HeaderValue::from_static(DEFAULT_YT_BASE_URL));
        headers.insert(REFERER, HeaderValue::from_static("https://www.youtube.com/"));

        let http = reqwest::Client::builder()
            .default_headers(headers)
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(20))
            .pool_max_idle_per_host(10)
            .build()?;

        Ok(Self::with_client(http, DEFAULT_YT_BASE_URL))
    }

    pub fn with_client(http: reqwest::Client, base_url: impl Into<String>) -> Self {
        Self {
            http,
            base_url: base_url.into().trim_end_matches('/').to_string(),
            hl: "es".into(),
            gl: "EC".into(),
            search_cache: Arc::new(TtlCache::new(SEARCH_CACHE_TTL, SEARCH_CACHE_MAX)),
            metadata_cache: Arc::new(TtlCache::new(SEARCH_CACHE_TTL, SEARCH_CACHE_MAX)),
            browse_cache: Arc::new(TtlCache::new(BROWSE_CACHE_TTL, BROWSE_CACHE_MAX)),
            tracking_cache: Arc::new(TtlCache::new(Duration::from_secs(600), 128)),
            details_cache: Arc::new(TtlCache::new(BROWSE_CACHE_TTL, 64)),
        }
    }

    pub(super) fn web_context(&self) -> Value {
        json!({
            "client": {
                "clientName": "WEB",
                "clientVersion": DEFAULT_WEB_CLIENT_VERSION,
                "hl": self.hl,
                "gl": self.gl,
            }
        })
    }

    pub(super) async fn post_innertube(&self, endpoint: &str, body: Value) -> Result<Value> {
        self.post_innertube_with_cookies_and_user(endpoint, body, None, 0)
            .await
    }

    pub(super) async fn post_innertube_with_cookies(
        &self,
        endpoint: &str,
        body: Value,
        cookies: Option<&CookieJar>,
    ) -> Result<Value> {
        self.post_innertube_with_cookies_and_user(endpoint, body, cookies, 0)
            .await
    }

    pub(super) async fn post_innertube_with_cookies_and_user(
        &self,
        endpoint: &str,
        mut body: Value,
        cookies: Option<&CookieJar>,
        auth_user: u8,
    ) -> Result<Value> {
        if let Some(obj) = body.as_object_mut() {
            obj.insert("context".into(), self.web_context());
        }
        let url = format!("{}/youtubei/v1/{}?prettyPrint=false", self.base_url, endpoint);
        let mut req = self.http.post(url).json(&body);
        if let Some(jar) = cookies {
            if let Some(headers) = jar.ytmusic_auth_headers_for_user(&self.base_url, auth_user) {
                for (k, v) in headers {
                    req = req.header(k, v);
                }
            } else {
                let raw_cookie = jar.cookie_header_for_host("www.youtube.com");
                if !raw_cookie.is_empty() {
                    req = req.header("Cookie", raw_cookie);
                }
            }
        }
        let resp = req.send().await?.error_for_status()?;
        Ok(resp.json::<Value>().await?)
    }

    /// Searches YouTube via InnerTube `/youtubei/v1/search` (or fetches metadata if `query` is a YouTube URL).
    pub async fn search(&self, query: &str, limit: usize) -> Result<Vec<MediaItem>> {
        self.search_candidates_with_recency(query, limit, None, |_| false).await
    }

    pub async fn search_candidates(&self, query: &str, limit: usize, needs_more: impl Fn(&[MediaItem]) -> bool) -> Result<Vec<MediaItem>> {
        self.search_candidates_with_recency(query, limit, None, needs_more).await
    }

    pub async fn search_candidates_with_recency(
        &self,
        query: &str,
        limit: usize,
        recency: Option<&str>,
        needs_more: impl Fn(&[MediaItem]) -> bool,
    ) -> Result<Vec<MediaItem>> {
        self.search_page_with_options(query, limit, recency, None, None, 0, needs_more)
            .await
            .map(|page| page.items)
    }

    async fn post_search_with_optional_cookies(
        &self,
        body: Value,
        cookies: Option<&CookieJar>,
        auth_user: u8,
    ) -> Result<Value> {
        if cookies.is_some() {
            if let Ok(data) = self
                .post_innertube_with_cookies_and_user("search", body.clone(), cookies, auth_user)
                .await
            {
                return Ok(data);
            }
        }
        self.post_innertube("search", body).await
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn search_page_with_options(
        &self,
        query: &str,
        limit: usize,
        recency: Option<&str>,
        continuation: Option<&str>,
        cookies: Option<&CookieJar>,
        auth_user: u8,
        needs_more: impl Fn(&[MediaItem]) -> bool,
    ) -> Result<YouTubeSearchPage> {
        let query = query.trim();
        let limit = limit.clamp(1, 100);
        let cont_token = continuation.map(str::trim).filter(|s| !s.is_empty());

        if let Some(tok) = cont_token {
            let mut last_page = self
                .post_search_with_optional_cookies(
                    json!({ "continuation": tok }),
                    cookies,
                    auth_user,
                )
                .await?;
            let mut items = parse_search_items(&last_page, usize::MAX);
            for _ in 0..2 {
                if !needs_more(&items) {
                    break;
                }
                let Some(next_tok) = extract_yt_continuation(&last_page) else {
                    break;
                };
                let Ok(next) = self
                    .post_search_with_optional_cookies(
                        json!({ "continuation": next_tok }),
                        cookies,
                        auth_user,
                    )
                    .await
                else {
                    break;
                };
                last_page = next;
                for item in parse_search_items(&last_page, usize::MAX) {
                    if !items.iter().any(|old| old.id == item.id) {
                        items.push(item);
                    }
                }
            }
            let next_continuation = extract_yt_continuation(&last_page);
            return Ok(YouTubeSearchPage {
                items,
                next_continuation,
            });
        }

        if query.is_empty() {
            return Ok(YouTubeSearchPage::default());
        }
        let recency_key = recency
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| search_recency_params(Some(s.as_str())).is_some());
        let auth_flag = if cookies.is_some() {
            format!("auth:{auth_user}")
        } else {
            "anon".to_string()
        };
        let cache_key = format!(
            "{query}|{limit}|{}|{auth_flag}",
            recency_key.as_deref().unwrap_or("")
        );
        if let Some(cached) = self.search_cache.get(&cache_key) {
            if !needs_more(&cached.items) {
                return Ok(cached);
            }
        }

        let page_result = if is_youtube_url(query) {
            YouTubeSearchPage {
                items: vec![self.metadata_for_url(query).await?],
                next_continuation: None,
            }
        } else {
            let mut body = json!({ "query": query });
            if let Some(sp) = search_recency_params(recency_key.as_deref()) {
                body["params"] = Value::String(sp.to_string());
            }
            let mut last_page = self
                .post_search_with_optional_cookies(body, cookies, auth_user)
                .await?;
            let mut items = parse_search_items(&last_page, usize::MAX);
            for _ in 0..3 {
                if !needs_more(&items) {
                    break;
                }
                let Some(token) = extract_yt_continuation(&last_page) else {
                    break;
                };
                let Ok(next) = self
                    .post_search_with_optional_cookies(
                        json!({ "continuation": token }),
                        cookies,
                        auth_user,
                    )
                    .await
                else {
                    break;
                };
                last_page = next;
                for item in parse_search_items(&last_page, usize::MAX) {
                    if !items.iter().any(|old| old.id == item.id) {
                        items.push(item);
                    }
                }
            }
            // If a "today" filter yields too few videos (e.g. recap uploaded ~26h ago), widen once to "week".
            if recency_key.as_deref().is_some_and(|r| r == "today" || r == "day") && items.len() < 2 {
                if let Some(week_sp) = search_recency_params(Some("week")) {
                    if let Ok(week_data) = self
                        .post_search_with_optional_cookies(
                            json!({ "query": query, "params": week_sp }),
                            cookies,
                            auth_user,
                        )
                        .await
                    {
                        for item in parse_search_items(&week_data, limit) {
                            if !items.iter().any(|old| old.id == item.id) {
                                items.push(item);
                                if items.len() >= limit {
                                    break;
                                }
                            }
                        }
                        last_page = week_data;
                    }
                }
            }
            let next_continuation = extract_yt_continuation(&last_page);
            YouTubeSearchPage {
                items,
                next_continuation,
            }
        };

        if !page_result.items.is_empty() {
            self.search_cache.set(cache_key, page_result.clone());
        }
        Ok(page_result)
    }

    /// Fetches video metadata for a YouTube URL or 11-char video ID via `/youtubei/v1/player`.
    pub async fn metadata_for_url(&self, url: &str) -> Result<MediaItem> {
        let trimmed = url.trim();
        if let Some(cached) = self.metadata_cache.get(trimmed) {
            return Ok(cached);
        }
        let video_id = extract_video_id(trimmed)
            .ok_or_else(|| CoreError::Validation(format!("Invalid YouTube video URL: {trimmed}")))?;

        let data = self
            .post_innertube("player", json!({ "videoId": video_id }))
            .await?;

        let details = data.get("videoDetails").ok_or_else(|| {
            CoreError::External(format!("Missing videoDetails for video {video_id}"))
        })?;

        let id = details
            .get("videoId")
            .and_then(Value::as_str)
            .unwrap_or(&video_id)
            .to_string();
        let title = details
            .get("title")
            .and_then(Value::as_str)
            .unwrap_or("Sin titulo")
            .to_string();
        let channel = details
            .get("author")
            .and_then(Value::as_str)
            .unwrap_or("YouTube")
            .to_string();
        let channel_id = details
            .get("channelId")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty());
        let duration = details
            .get("lengthSeconds")
            .and_then(|v| v.as_str().and_then(|s| s.parse::<u64>().ok()).or_else(|| v.as_u64()));
        let view_count = details
            .get("viewCount")
            .and_then(|v| v.as_str().and_then(|s| s.parse::<u64>().ok()).or_else(|| v.as_u64()));
        let live = details
            .get("isLiveContent")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let thumbnail = last_thumbnail_url(details.get("thumbnail"))
            .or_else(|| Some(default_thumbnail(&id)));

        let is_short = trimmed.to_ascii_lowercase().contains("/shorts/");
        let item = MediaItem {
            url: if is_short {
                format!("https://www.youtube.com/shorts/{id}")
            } else {
                format!("https://www.youtube.com/watch?v={id}")
            },
            id,
            title,
            channel,
            channel_url: channel_id.map(|cid| format!("https://www.youtube.com/channel/{cid}")),
            duration,
            duration_text: if live {
                "EN VIVO".into()
            } else if is_short && duration.is_none() {
                "Short".into()
            } else {
                format_duration(duration)
            },
            thumbnail,
            view_count,
            live,
            members_only: is_members_only_playability(&data),
            result_type: if is_short { Some("short".into()) } else { None },
            watched_percent: None,
            published_time_text: None,
            description_snippet: None,
        };

        self.metadata_cache.set(trimmed.to_string(), item.clone());
        Ok(item)
    }

    /// Fetches YouTube home recommendations (`FEwhat_to_watch`) via InnerTube `/youtubei/v1/browse`.
    pub async fn fetch_recommendations(
        &self,
        store: Option<&StateStore>,
    ) -> Result<Vec<MediaItem>> {
        self.fetch_recommendations_with_cookies_and_user(None, 0, store)
            .await
    }

    pub async fn fetch_recommendations_with_cookies(
        &self,
        cookies: Option<&CookieJar>,
        store: Option<&StateStore>,
    ) -> Result<Vec<MediaItem>> {
        self.fetch_recommendations_with_cookies_and_user(cookies, 0, store)
            .await
    }

    pub async fn fetch_recommendations_with_cookies_and_user(
        &self,
        cookies: Option<&CookieJar>,
        auth_user: u8,
        store: Option<&StateStore>,
    ) -> Result<Vec<MediaItem>> {
        self.fetch_recommendations_pages(cookies, auth_user, store, 2, false)
            .await
    }

    /// Fetches additional YouTube home recommendations via InnerTube continuation tokens
    /// and merges them into the persisted recommendation list.
    pub async fn fetch_recommendations_more_with_cookies_and_user(
        &self,
        cookies: Option<&CookieJar>,
        auth_user: u8,
        store: Option<&StateStore>,
    ) -> Result<Vec<MediaItem>> {
        self.fetch_recommendations_pages(cookies, auth_user, store, 3, true)
            .await
    }

    pub(super) async fn fetch_recommendations_pages(
        &self,
        cookies: Option<&CookieJar>,
        auth_user: u8,
        store: Option<&StateStore>,
        max_pages: usize,
        merge_existing: bool,
    ) -> Result<Vec<MediaItem>> {
        let mut data = self
            .post_innertube_with_cookies_and_user(
                "browse",
                json!({ "browseId": "FEwhat_to_watch" }),
                cookies,
                auth_user,
            )
            .await?;

        let mut mixes = parse_recommended_mixes(&data);
        let mut items = parse_channel_videos(&data, "", "");
        let mut seen: HashSet<String> = items.iter().map(|i| i.id.clone()).collect();
        for item in parse_lockup_videos(&data) {
            if seen.insert(item.id.clone()) {
                items.push(item);
            }
        }

        let mut page = 1usize;
        while page < max_pages || (page < 3 && crate::db::content::needs_refill(store, &items)) {
            let Some(token) = extract_yt_continuation(&data) else {
                break;
            };
            let Ok(next_data) = self
                .post_innertube_with_cookies_and_user(
                    "browse",
                    json!({ "continuation": token }),
                    cookies,
                    auth_user,
                )
                .await
            else {
                break;
            };
            mixes.extend(parse_recommended_mixes(&next_data));
            for item in parse_channel_videos(&next_data, "", "") {
                if seen.insert(item.id.clone()) {
                    items.push(item);
                }
            }
            for item in parse_lockup_videos(&next_data) {
                if seen.insert(item.id.clone()) {
                    items.push(item);
                }
            }
            data = next_data;
            page += 1;
        }

        // Filter out already-watched videos (from local history or YouTube's watched overlay)
        // so recommendations keep surfacing fresh content instead of re-suggesting watched videos.
        let watched_ids: HashSet<String> = store
            .and_then(|st| st.read().ok())
            .map(|s| {
                s.history
                    .iter()
                    .take(250)
                    .filter_map(|h| {
                        h.get("url")
                            .or_else(|| h.get("target"))
                            .and_then(Value::as_str)
                            .and_then(extract_video_id)
                    })
                    .collect()
            })
            .unwrap_or_default();

        let is_watched = |item: &MediaItem| -> bool {
            watched_ids.contains(&item.id) || item.watched_percent.unwrap_or(0) >= 80
        };

        let fresh: Vec<MediaItem> = items.iter().filter(|item| !is_watched(item)).cloned().collect();
        if !fresh.is_empty() {
            items = fresh;
        }

        let mut combined: Vec<MediaItem> = Vec::new();
        let mut combined_ids: HashSet<String> = HashSet::new();

        if merge_existing {
            if let Some(st) = store {
                if let Ok(guard) = st.read() {
                    for val in &guard.recommendations {
                        if let Ok(existing) = serde_json::from_value::<MediaItem>(val.clone()) {
                            let is_mix = existing.result_type.as_deref().is_some_and(|t| t == "mix" || t == "playlist");
                            if !is_mix && is_watched(&existing) {
                                continue;
                            }
                            if combined_ids.insert(existing.id.clone()) {
                                combined.push(existing);
                            }
                        }
                    }
                }
            }
        }

        for mix in mixes.into_iter().take(20) {
            if combined_ids.insert(mix.id.clone()) {
                combined.push(mix);
            }
        }
        let video_cap = if merge_existing || page > max_pages { 120 } else { 60 };
        for item in items.into_iter().take(video_cap) {
            if combined_ids.insert(item.id.clone()) {
                combined.push(item);
            }
        }

        if let Some(st) = store {
            if !combined.is_empty() {
                let now = Local::now().format("%Y-%m-%d %H:%M:%S").to_string();
                let serialized: Vec<Value> = combined
                    .iter()
                    .filter_map(|i| serde_json::to_value(i).ok())
                    .collect();
                st.update(|s| {
                    s.recommendations = serialized;
                    s.recommendations_last_sync = now;
                    Ok(())
                })?;
            }
        }

        Ok(combined)
    }

    /// Reports video playback and watchtime directly to YouTube's official playback tracking endpoints
    /// (`/api/stats/playback` and `/api/stats/watchtime`) using authenticated cookies so YouTube's
    /// Watch History and recommendation algorithm stay updated when watching in Playzi.
    pub async fn report_watch_event(
        &self,
        video_id: &str,
        event_type: &str,
        current_time: f64,
        start_time: Option<f64>,
        duration: Option<f64>,
        cpn: &str,
        cookies: Option<&CookieJar>,
        auth_user: u8,
    ) -> Result<bool> {
        let Some(jar) = cookies else {
            return Ok(false);
        };
        let Some(vid) = extract_video_id(video_id) else {
            return Ok(false);
        };
        let cookie_header = jar.cookie_header_for_host("www.youtube.com");
        if cookie_header.is_empty() {
            return Ok(false);
        }

        let tracking = if let Some(cached) = self.tracking_cache.get(&vid) {
            cached
        } else {
            let player = self
                .post_innertube_with_cookies_and_user(
                    "player",
                    json!({ "videoId": vid }),
                    Some(jar),
                    auth_user,
                )
                .await?;
            let playback_url = player
                .pointer("/playbackTracking/videostatsPlaybackUrl/baseUrl")
                .and_then(Value::as_str)
                .map(ToString::to_string);
            let watchtime_url = player
                .pointer("/playbackTracking/videostatsWatchtimeUrl/baseUrl")
                .and_then(Value::as_str)
                .map(ToString::to_string);
            let length_seconds = player
                .pointer("/videoDetails/lengthSeconds")
                .and_then(|v| {
                    v.as_str()
                        .and_then(|s| s.parse::<f64>().ok())
                        .or_else(|| v.as_f64())
                });
            let info = PlaybackTrackingUrls {
                playback_url,
                watchtime_url,
                length_seconds,
            };
            self.tracking_cache.set(vid.clone(), info.clone());
            info
        };

        let cpn_clean = if cpn.trim().len() >= 8 {
            cpn.trim().to_string()
        } else {
            format!("playzi{:010x}", chrono::Utc::now().timestamp_millis() & 0xffff_ffff_ff)
        };
        let len_secs = duration.or(tracking.length_seconds).unwrap_or(0.0).max(0.0);
        let cmt = current_time.max(0.0);
        let referer = format!("https://www.youtube.com/watch?v={vid}");

        let mut reported = false;

        if event_type == "start" {
            if let Some(base_url) = tracking.playback_url.as_deref() {
                if let Ok(mut parsed) = reqwest::Url::parse(base_url) {
                    let existing_keys: HashSet<String> = parsed
                        .query_pairs()
                        .map(|(k, _)| k.into_owned())
                        .collect();
                    {
                        let mut qp = parsed.query_pairs_mut();
                        qp.append_pair("cpn", &cpn_clean);
                        if !existing_keys.contains("ver") {
                            qp.append_pair("ver", "2");
                        }
                        qp.append_pair("fmt", "251");
                        qp.append_pair("fs", "0");
                        qp.append_pair("rt", "0.5");
                        qp.append_pair("euri", "");
                        if !existing_keys.contains("el") {
                            qp.append_pair("el", "detailpage");
                        }
                        qp.append_pair("c", "WEB");
                        qp.append_pair("cver", DEFAULT_WEB_CLIENT_VERSION);
                        qp.append_pair("hl", &self.hl);
                        qp.append_pair("gl", &self.gl);
                    }
                    let mut req = self
                        .http
                        .get(parsed)
                        .header("Cookie", &cookie_header)
                        .header("Referer", &referer)
                        .header("Origin", "https://www.youtube.com")
                        .header("X-Goog-AuthUser", auth_user.to_string());
                    if let Some(auth) = jar.authorization_header("https://www.youtube.com", chrono::Utc::now().timestamp()) {
                        req = req.header("Authorization", auth);
                    }
                    if let Ok(resp) = req.send().await {
                        if resp.status().is_success() {
                            reported = true;
                        }
                    }
                }
            }
        }

        if let Some(base_url) = tracking.watchtime_url.as_deref() {
            if let Ok(mut parsed) = reqwest::Url::parse(base_url) {
                let state_str = match event_type {
                    "ended" | "pause" => "paused",
                    _ => "playing",
                };
                let et_val = if event_type == "start" {
                    cmt.max(0.5)
                } else {
                    cmt.max(1.0)
                };
                let st_val = if event_type == "start" {
                    0.0
                } else if let Some(st) = start_time {
                    st.clamp(0.0, et_val)
                } else {
                    (et_val - 15.0).max(0.0)
                };
                let existing_keys: HashSet<String> = parsed
                    .query_pairs()
                    .map(|(k, _)| k.into_owned())
                    .collect();
                {
                    let mut qp = parsed.query_pairs_mut();
                    qp.append_pair("cpn", &cpn_clean);
                    if !existing_keys.contains("ver") {
                        qp.append_pair("ver", "2");
                    }
                    qp.append_pair("fmt", "251");
                    qp.append_pair("fs", "0");
                    qp.append_pair("rt", &format!("{:.1}", et_val.max(0.5)));
                    qp.append_pair("cmt", &format!("{:.1}", et_val));
                    qp.append_pair("st", &format!("{:.1}", st_val));
                    qp.append_pair("et", &format!("{:.1}", et_val));
                    if len_secs > 0.0 {
                        qp.append_pair("len", &format!("{:.1}", len_secs));
                    }
                    qp.append_pair("state", state_str);
                    qp.append_pair("final", if event_type == "ended" || event_type == "pause" { "1" } else { "0" });
                    if !existing_keys.contains("el") {
                        qp.append_pair("el", "detailpage");
                    }
                    qp.append_pair("c", "WEB");
                    qp.append_pair("cver", DEFAULT_WEB_CLIENT_VERSION);
                    qp.append_pair("hl", &self.hl);
                    qp.append_pair("gl", &self.gl);
                }
                let mut req = self
                    .http
                    .get(parsed)
                    .header("Cookie", &cookie_header)
                    .header("Referer", &referer)
                    .header("Origin", "https://www.youtube.com")
                    .header("X-Goog-AuthUser", auth_user.to_string());
                if let Some(auth) = jar.authorization_header("https://www.youtube.com", chrono::Utc::now().timestamp()) {
                    req = req.header("Authorization", auth);
                }
                if let Ok(resp) = req.send().await {
                    if resp.status().is_success() {
                        reported = true;
                    }
                }
            }
        }

        Ok(reported)
    }

    /// Fetches YouTube Radio Mix (`RD<videoId>`) items via `/youtubei/v1/next`, skipping the seed video.
    pub async fn fetch_radio_items(&self, url: &str, limit: usize) -> Result<Vec<MediaItem>> {
        let Some(video_id) = extract_video_id(url) else {
            return Ok(Vec::new());
        };
        let playlist_id = format!("RD{video_id}");
        self.fetch_next_playlist_items(Some(&video_id), &playlist_id, limit, true, None)
            .await
    }

    /// Fetches items for a YouTube Mix / Radio playlist URL (`list=RD...`, `RDMM`, etc.)
    /// via InnerTube `/youtubei/v1/next` using optional cookies, keeping the seed track.
    pub async fn fetch_mix_items_with_cookies(
        &self,
        url: &str,
        limit: usize,
        cookies: Option<&CookieJar>,
    ) -> Result<Vec<MediaItem>> {
        let Some(playlist_id) = extract_playlist_id_from_url(url) else {
            return Ok(Vec::new());
        };
        let video_id = extract_video_id(url)
            .or_else(|| extract_seed_video_from_playlist_id(&playlist_id));
        self.fetch_next_playlist_items(video_id.as_deref(), &playlist_id, limit, false, cookies)
            .await
    }

    pub(super) async fn fetch_next_playlist_items(
        &self,
        video_id: Option<&str>,
        playlist_id: &str,
        limit: usize,
        skip_seed: bool,
        cookies: Option<&CookieJar>,
    ) -> Result<Vec<MediaItem>> {
        let mut payload = json!({ "playlistId": playlist_id });
        if let Some(vid) = video_id.filter(|v| !v.is_empty()) {
            payload["videoId"] = Value::String(vid.to_string());
        }
        let data = self
            .post_innertube_with_cookies("next", payload, cookies)
            .await?;

        let mut items = Vec::new();
        let mut seen = HashSet::new();
        if skip_seed {
            if let Some(vid) = video_id {
                seen.insert(vid.to_string());
            }
        }

        for renderer in walk_renderers(&data, "playlistPanelVideoRenderer") {
            let Some(vid) = renderer.get("videoId").and_then(Value::as_str) else {
                continue;
            };
            if vid.is_empty() || !seen.insert(vid.to_string()) {
                continue;
            }
            if is_ad_renderer(renderer) {
                continue;
            }
            let title = text_from_node(renderer.get("title")).unwrap_or_else(|| "Sin titulo".into());
            let channel = text_from_node(renderer.get("shortBylineText"))
                .or_else(|| text_from_node(renderer.get("longBylineText")))
                .unwrap_or_else(|| "YouTube".into());
            let (duration, duration_text_raw, live) = extract_duration_and_live(renderer);
            let channel_url = extract_browse_channel_url(renderer);
            let thumbnail = last_thumbnail_url(renderer.get("thumbnail"))
                .or_else(|| Some(default_thumbnail(vid)));

            items.push(MediaItem {
                id: vid.to_string(),
                url: format!("https://www.youtube.com/watch?v={vid}"),
                title,
                channel,
                channel_url,
                duration,
                duration_text: duration_text_raw.unwrap_or_else(|| {
                    if live {
                        "EN VIVO".into()
                    } else {
                        format_duration(duration)
                    }
                }),
                thumbnail,
                view_count: None,
                live,
                members_only: is_members_only_renderer(renderer),
                result_type: None,
                watched_percent: extract_watched_percent(renderer),
                published_time_text: text_from_node(renderer.get("publishedTimeText")),
                description_snippet: None,
            });
            if items.len() >= limit.max(1) {
                break;
            }
        }

        Ok(items)
    }

    /// Resolves any channel handle/URL to its `UC...` browse ID via `/youtubei/v1/navigation/resolve_url`.
    pub async fn resolve_channel_id(&self, url: &str) -> Result<String> {
        let base = resolve_channel_base(url)?;
        if let Some(id) = extract_uc_id(&base) {
            return Ok(id);
        }
        let data = self
            .post_innertube("navigation/resolve_url", json!({ "url": base }))
            .await?;
        let browse_id = data
            .pointer("/endpoint/browseEndpoint/browseId")
            .and_then(Value::as_str)
            .filter(|s| s.starts_with("UC"))
            .map(ToString::to_string)
            .ok_or_else(|| {
                CoreError::NotFound(format!("Could not resolve YouTube channel ID for {base}"))
            })?;
        Ok(browse_id)
    }

    /// Browses a YouTube channel tab (`videos`, `shorts`, `streams`, `playlists`, `releases`).
    pub async fn browse_channel(
        &self,
        url: &str,
        tab: &str,
        page: usize,
        page_size: usize,
        state: Option<&StateStore>,
    ) -> Result<ChannelBrowseResult> {
        let tab = if tab.trim().is_empty() {
            "videos".to_string()
        } else {
            tab.trim().to_ascii_lowercase()
        };
        if !SUPPORTED_CHANNEL_TABS.contains(&tab.as_str()) {
            return Err(CoreError::Validation(format!("Unsupported channel tab: {tab}")));
        }
        let page = page.max(1);
        let page_size = page_size.clamp(5, 60);
        let resolved_input = if extract_video_id(url).is_some() && !url.contains("/channel/") && !url.contains("/@") {
            let meta = self.metadata_for_url(url).await?;
            meta.channel_url.ok_or_else(|| {
                CoreError::NotFound("No se pudo identificar el canal de este video".into())
            })?
        } else {
            url.to_string()
        };
        let base = resolve_channel_base(&resolved_input)?;

        let cache_key = format!("{base}|{tab}|{page}|{page_size}");
        if let Some(mut cached) = self.browse_cache.get(&cache_key) {
            if let Some(store) = state {
                let followed = find_followed_channel(store, &base, &cached.url, &cached.handle);
                cached.already_followed = followed.is_some();
                cached.followed_channel_id = followed;
            }
            return Ok(cached);
        }

        let channel_id = self.resolve_channel_id(&base).await?;
        let mut payload = json!({ "browseId": channel_id });
        if let Some(params) = tab_params(&tab) {
            payload["params"] = Value::String(params.to_string());
        }

        let data = self.post_innertube("browse", payload).await?;
        let (name, handle, avatar, subscriber_count) = extract_channel_header(&data);

        let mut all_items = if tab == "playlists" {
            parse_channel_playlists(&data)
        } else {
            parse_channel_videos(&data, &name, &channel_id)
        };
        if tab == "shorts" {
            for item in &mut all_items {
                item.result_type = Some("short".into());
                if !item.id.is_empty() {
                    item.url = format!("https://www.youtube.com/shorts/{}", item.id);
                }
                if item.duration_text.is_empty() || item.duration_text == "--:--" {
                    item.duration_text = "Short".into();
                }
            }
        }

        let start = (page - 1) * page_size;
        let has_more = all_items.len() > start + page_size;
        let items: Vec<MediaItem> = all_items.into_iter().skip(start).take(page_size).collect();
        let tab_error = if items.is_empty() {
            "Este canal no tiene contenido en esta pestaña.".to_string()
        } else {
            String::new()
        };

        let canonical = format!("https://www.youtube.com/channel/{channel_id}");
        let followed = state
            .and_then(|s| find_followed_channel(s, &base, &canonical, &handle));

        let result = ChannelBrowseResult {
            name,
            url: canonical.clone(),
            channel_id,
            handle,
            avatar,
            subscriber_count,
            tab: tab.clone(),
            page,
            page_size,
            has_more,
            items,
            tab_error,
            already_followed: followed.is_some(),
            followed_channel_id: followed,
        };

        self.browse_cache.set(cache_key, result.clone());
        if canonical != base {
            self.browse_cache
                .set(format!("{canonical}|{tab}|{page}|{page_size}"), result.clone());
        }
        Ok(result)
    }

    /// Adds a channel to `StateStore` and immediately refreshes its feed.
    pub async fn add_channel(
        &self,
        store: &StateStore,
        url: &str,
        name: Option<&str>,
    ) -> Result<Value> {
        let normalized = channel_videos_url(url)?;
        let existing_state = store.read()?;
        if let Some(existing) = existing_state
            .channels
            .iter()
            .find(|c| c.get("url").and_then(Value::as_str) == Some(normalized.as_str()))
        {
            let existing_name = existing
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or(&normalized);
            return Err(CoreError::Validation(format!(
                "Canal ya agregado: {existing_name}"
            )));
        }

        let channel_id = Uuid::new_v4().to_string();
        let channel = json!({
            "id": channel_id,
            "name": name.filter(|s| !s.trim().is_empty()).unwrap_or(url),
            "url": normalized,
            "thumbnail": "",
            "lastSync": "",
            "error": "",
        });

        store.update(|s| {
            s.channels.insert(0, channel);
            Ok(())
        })?;

        self.refresh_channel(store, &channel_id).await
    }

    /// Refreshes a single followed channel's feed items in `StateStore`.
    pub async fn refresh_channel(&self, store: &StateStore, channel_id: &str) -> Result<Value> {
        let state = store.read()?;
        let channel = state
            .channels
            .iter()
            .find(|c| c.get("id").and_then(Value::as_str) == Some(channel_id))
            .cloned()
            .ok_or_else(|| CoreError::NotFound("Canal no encontrado".into()))?;

        let channel_url = channel
            .get("url")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let fallback_name = channel
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("YouTube")
            .to_string();

        match self
            .browse_channel(&channel_url, "videos", 1, 20, Some(store))
            .await
        {
            Ok(browsed) => {
                let channel_name = if browsed.name.is_empty() {
                    fallback_name
                } else {
                    browsed.name
                };
                let now = Local::now().format("%Y-%m-%d %H:%M:%S").to_string();

                let mut feed_items = Vec::new();
                for item in browsed.items {
                    let mut obj = serde_json::to_value(&item)?;
                    if let Some(map) = obj.as_object_mut() {
                        let feed_id = format!(
                            "{channel_id}:{}",
                            if item.id.is_empty() {
                                &item.url
                            } else {
                                &item.id
                            }
                        );
                        map.insert("feedId".into(), Value::String(feed_id));
                        map.insert("sourceChannelId".into(), Value::String(channel_id.into()));
                        map.insert(
                            "sourceChannelName".into(),
                            Value::String(channel_name.clone()),
                        );
                        map.insert("seenAt".into(), Value::String(now.clone()));
                    }
                    feed_items.push(obj);
                }

                let avatar = browsed.avatar;
                store.update(|s| {
                    for saved in &mut s.channels {
                        if saved.get("id").and_then(Value::as_str) == Some(channel_id) {
                            if let Some(map) = saved.as_object_mut() {
                                map.insert("name".into(), Value::String(channel_name.clone()));
                                map.insert("lastSync".into(), Value::String(now.clone()));
                                map.insert("error".into(), Value::String(String::new()));
                                if !avatar.is_empty() {
                                    map.insert("thumbnail".into(), Value::String(avatar.clone()));
                                }
                            }
                            break;
                        }
                    }

                    let mut by_feed_id: HashMap<String, Value> = HashMap::new();
                    let mut order: Vec<String> = Vec::new();
                    for item in &s.feed {
                        if let Some(fid) = item.get("feedId").and_then(Value::as_str) {
                            if !by_feed_id.contains_key(fid) {
                                order.push(fid.to_string());
                            }
                            by_feed_id.insert(fid.to_string(), item.clone());
                        }
                    }
                    for item in feed_items {
                        if let Some(fid) = item.get("feedId").and_then(Value::as_str) {
                            if !by_feed_id.contains_key(fid) {
                                order.insert(0, fid.to_string());
                            }
                            by_feed_id.insert(fid.to_string(), item);
                        }
                    }
                    s.feed = order
                        .into_iter()
                        .filter_map(|fid| by_feed_id.remove(&fid))
                        .take(200)
                        .collect();
                    Ok(())
                })?;
            }
            Err(err) => {
                let err_msg = err.to_string();
                let _ = store.update(|s| {
                    for saved in &mut s.channels {
                        if saved.get("id").and_then(Value::as_str) == Some(channel_id) {
                            if let Some(map) = saved.as_object_mut() {
                                map.insert("error".into(), Value::String(err_msg.clone()));
                            }
                            break;
                        }
                    }
                    Ok(())
                });
                return Err(err);
            }
        }

        let updated = store.read()?;
        updated
            .channels
            .into_iter()
            .find(|c| c.get("id").and_then(Value::as_str) == Some(channel_id))
            .ok_or_else(|| CoreError::NotFound("Canal no encontrado".into()))
    }

    /// Concurrently refreshes all followed channels (bounded to 4 concurrent requests).
    pub async fn refresh_all_channels(&self, store: &StateStore) -> Result<Vec<Value>> {
        let channels = list_channels(store)?;
        if channels.is_empty() {
            return Ok(Vec::new());
        }
        let sem = Arc::new(Semaphore::new(4));
        let mut handles = Vec::with_capacity(channels.len());

        for ch in channels {
            let Some(cid) = ch.get("id").and_then(Value::as_str).map(ToString::to_string) else {
                continue;
            };
            let sem_clone = Arc::clone(&sem);
            let client = self.clone();
            let store_clone = store.clone();
            handles.push(tokio::spawn(async move {
                let _permit = sem_clone.acquire_owned().await.ok()?;
                match client.refresh_channel(&store_clone, &cid).await {
                    Ok(v) => Some(v),
                    Err(_) => store_clone
                        .read()
                        .ok()?
                        .channels
                        .into_iter()
                        .find(|c| c.get("id").and_then(Value::as_str) == Some(cid.as_str())),
                }
            }));
        }

        let mut results = Vec::new();
        for handle in handles {
            if let Ok(Some(val)) = handle.await {
                results.push(val);
            }
        }
        Ok(results)
    }

    /// Concurrently refreshes only manually-followed channels (not synced from YouTube subscriptions).
    pub async fn refresh_manual_channels(&self, store: &StateStore) -> Result<Vec<Value>> {
        let channels: Vec<Value> = list_channels(store)?
            .into_iter()
            .filter(|c| !c.get("syncedFromYoutube").and_then(Value::as_bool).unwrap_or(false))
            .take(30)
            .collect();
        if channels.is_empty() {
            return Ok(Vec::new());
        }
        let sem = Arc::new(Semaphore::new(4));
        let mut handles = Vec::with_capacity(channels.len());

        for ch in channels {
            let Some(cid) = ch.get("id").and_then(Value::as_str).map(ToString::to_string) else {
                continue;
            };
            let sem_clone = Arc::clone(&sem);
            let client = self.clone();
            let store_clone = store.clone();
            handles.push(tokio::spawn(async move {
                let _permit = sem_clone.acquire_owned().await.ok()?;
                match client.refresh_channel(&store_clone, &cid).await {
                    Ok(v) => Some(v),
                    Err(_) => store_clone
                        .read()
                        .ok()?
                        .channels
                        .into_iter()
                        .find(|c| c.get("id").and_then(Value::as_str) == Some(cid.as_str())),
                }
            }));
        }

        let mut results = Vec::new();
        for handle in handles {
            if let Ok(Some(val)) = handle.await {
                results.push(val);
            }
        }
        Ok(results)
    }

    /// Fetches the signed-in user's YouTube channel subscriptions via InnerTube `FEchannels`
    /// (paginating through continuations) with a fallback to `/youtubei/v1/guide`.
    /// Returns `(channels, pagination_complete)`.
    pub async fn fetch_subscriptions_with_cookies_and_user(
        &self,
        cookies: Option<&CookieJar>,
        auth_user: u8,
    ) -> Result<(Vec<SubscribedChannel>, bool)> {
        let Some(jar) = cookies else {
            return Ok((Vec::new(), false));
        };
        if jar.sapisid().is_none() {
            return Ok((Vec::new(), false));
        }

        let mut subs = Vec::new();
        let mut seen_ids: HashSet<String> = HashSet::new();
        let mut seen_tokens: HashSet<String> = HashSet::new();
        let mut pagination_complete = false;

        if let Ok(mut data) = self
            .post_innertube_with_cookies_and_user(
                "browse",
                json!({ "browseId": "FEchannels" }),
                Some(jar),
                auth_user,
            )
            .await
        {
            for ch in parse_subscribed_channels(&data) {
                let key = ch.channel_id.to_ascii_lowercase();
                if !key.is_empty() && seen_ids.insert(key) {
                    subs.push(ch);
                }
            }

            for _ in 1..10usize {
                let Some(token) = extract_yt_continuation(&data) else {
                    pagination_complete = true;
                    break;
                };
                if !seen_tokens.insert(token.clone()) {
                    pagination_complete = true;
                    break;
                }
                match self
                    .post_innertube_with_cookies_and_user(
                        "browse",
                        json!({ "continuation": token }),
                        Some(jar),
                        auth_user,
                    )
                    .await
                {
                    Ok(next_data) => {
                        let before = subs.len();
                        for ch in parse_subscribed_channels(&next_data) {
                            let key = ch.channel_id.to_ascii_lowercase();
                            if !key.is_empty() && seen_ids.insert(key) {
                                subs.push(ch);
                            }
                        }
                        data = next_data;
                        if subs.len() == before {
                            pagination_complete = true;
                            break;
                        }
                    }
                    Err(_) => {
                        pagination_complete = false;
                        break;
                    }
                }
            }
            if !pagination_complete && extract_yt_continuation(&data).is_none() {
                pagination_complete = true;
            }
        }

        if subs.is_empty() {
            if let Ok(guide_data) = self
                .post_innertube_with_cookies_and_user("guide", json!({}), Some(jar), auth_user)
                .await
            {
                for ch in parse_guide_subscriptions(&guide_data) {
                    let key = ch.channel_id.to_ascii_lowercase();
                    if !key.is_empty() && seen_ids.insert(key) {
                        subs.push(ch);
                    }
                }
                pagination_complete = false;
            }
        }

        Ok((subs, pagination_complete))
    }

    /// Fetches the signed-in user's YouTube Subscriptions video feed (`FEsubscriptions`)
    /// in a single InnerTube request and merges recent items into `StateStore.feed`.
    pub async fn fetch_subscription_feed_with_cookies_and_user(
        &self,
        cookies: Option<&CookieJar>,
        auth_user: u8,
        store: &StateStore,
    ) -> Result<usize> {
        let Some(jar) = cookies else {
            return Ok(0);
        };
        if jar.sapisid().is_none() {
            return Ok(0);
        }

        let data = self
            .post_innertube_with_cookies_and_user(
                "browse",
                json!({ "browseId": "FEsubscriptions" }),
                Some(jar),
                auth_user,
            )
            .await?;

        let mut items = parse_channel_videos(&data, "", "");
        let mut seen: HashSet<String> = items.iter().map(|i| i.id.clone()).collect();
        for item in parse_lockup_videos(&data) {
            if seen.insert(item.id.clone()) {
                items.push(item);
            }
        }
        if items.is_empty() {
            return Ok(0);
        }

        let now = Local::now().format("%Y-%m-%d %H:%M:%S").to_string();
        let count = items.len();
        store.update(|s| {
            // Build lookup maps from channelId / handle / lowercase name -> (id, name)
            let mut by_uc: HashMap<String, (String, String)> = HashMap::new();
            let mut by_handle: HashMap<String, (String, String)> = HashMap::new();
            let mut by_name: HashMap<String, (String, String)> = HashMap::new();
            for ch in &s.channels {
                let Some(local_id) = ch.get("id").and_then(Value::as_str) else {
                    continue;
                };
                let cname = ch
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                if let Some(uc) = ch
                    .get("channelId")
                    .and_then(Value::as_str)
                    .map(ToString::to_string)
                    .or_else(|| ch.get("url").and_then(Value::as_str).and_then(extract_uc_id))
                {
                    by_uc.insert(uc.to_ascii_lowercase(), (local_id.to_string(), cname.clone()));
                }
                if let Some(handle) = ch.get("handle").and_then(Value::as_str).filter(|h| !h.is_empty()) {
                    by_handle.insert(
                        handle.trim_start_matches('@').to_ascii_lowercase(),
                        (local_id.to_string(), cname.clone()),
                    );
                }
                if !cname.is_empty() {
                    by_name.insert(cname.to_ascii_lowercase(), (local_id.to_string(), cname));
                }
            }

            let mut by_feed_id: HashMap<String, Value> = HashMap::new();
            let mut order: Vec<String> = Vec::new();
            for existing in &s.feed {
                if let Some(fid) = existing.get("feedId").and_then(Value::as_str) {
                    if !by_feed_id.contains_key(fid) {
                        order.push(fid.to_string());
                    }
                    by_feed_id.insert(fid.to_string(), existing.clone());
                }
            }

            let mut touched_channels: HashSet<String> = HashSet::new();
            for item in items.into_iter().rev() {
                let matched = item
                    .channel_url
                    .as_deref()
                    .and_then(extract_uc_id)
                    .and_then(|uc| by_uc.get(&uc.to_ascii_lowercase()))
                    .or_else(|| {
                        item.channel_url
                            .as_deref()
                            .and_then(extract_handle_from_url)
                            .and_then(|h| by_handle.get(&h))
                    })
                    .or_else(|| by_name.get(&item.channel.to_ascii_lowercase()));

                let (source_id, source_name) = match matched {
                    Some((id, name)) => {
                        touched_channels.insert(id.clone());
                        (id.clone(), name.clone())
                    }
                    None => ("youtube_subscriptions".to_string(), item.channel.clone()),
                };

                if let Ok(mut obj) = serde_json::to_value(&item) {
                    if let Some(map) = obj.as_object_mut() {
                        let feed_id = format!(
                            "{source_id}:{}",
                            if item.id.is_empty() { &item.url } else { &item.id }
                        );
                        map.insert("feedId".into(), Value::String(feed_id.clone()));
                        map.insert("sourceChannelId".into(), Value::String(source_id));
                        map.insert("sourceChannelName".into(), Value::String(source_name));
                        map.insert("seenAt".into(), Value::String(now.clone()));
                        if !by_feed_id.contains_key(&feed_id) {
                            order.insert(0, feed_id.clone());
                        }
                        by_feed_id.insert(feed_id, obj);
                    }
                }
            }

            for ch in &mut s.channels {
                if let Some(id) = ch.get("id").and_then(Value::as_str) {
                    if touched_channels.contains(id) {
                        if let Some(map) = ch.as_object_mut() {
                            map.insert("lastSync".into(), Value::String(now.clone()));
                            map.insert("error".into(), Value::String(String::new()));
                        }
                    }
                }
            }

            s.feed = order
                .into_iter()
                .filter_map(|fid| by_feed_id.remove(&fid))
                .take(200)
                .collect();
            Ok(())
        })?;

        Ok(count)
    }

    /// Synchronizes the signed-in user's YouTube channel subscriptions into `StateStore.channels`
    /// and refreshes the subscription feed.
    pub async fn sync_subscriptions_with_cookies_and_user(
        &self,
        cookies: Option<&CookieJar>,
        auth_user: u8,
        store: &StateStore,
    ) -> Result<SubscriptionSyncResult> {
        let Some(jar) = cookies else {
            let total = list_channels(store)?.len();
            return Ok(SubscriptionSyncResult {
                authenticated: false,
                total_channels: total,
                ..Default::default()
            });
        };
        if jar.sapisid().is_none() {
            let total = list_channels(store)?.len();
            return Ok(SubscriptionSyncResult {
                authenticated: false,
                total_channels: total,
                ..Default::default()
            });
        }

        let (subs, pagination_complete) = self
            .fetch_subscriptions_with_cookies_and_user(Some(jar), auth_user)
            .await?;

        let now = Local::now().format("%Y-%m-%d %H:%M:%S").to_string();
        let synced_count = subs.len();
        let mut added_count = 0usize;
        let mut updated_count = 0usize;
        let mut removed_count = 0usize;
        let mut total_channels = 0usize;

        let active_uc_ids: HashSet<String> = subs
            .iter()
            .map(|s| s.channel_id.to_ascii_lowercase())
            .collect();

        store.update(|s| {
            for sub in &subs {
                let sub_uc = sub.channel_id.to_ascii_lowercase();
                let sub_handle = sub.handle.trim_start_matches('@').to_ascii_lowercase();
                let sub_url_lower = sub.url.to_ascii_lowercase();

                let existing_idx = s.channels.iter().position(|ch| {
                    let ch_uc = ch
                        .get("channelId")
                        .and_then(Value::as_str)
                        .map(|v| v.to_ascii_lowercase())
                        .or_else(|| {
                            ch.get("url")
                                .and_then(Value::as_str)
                                .and_then(extract_uc_id)
                                .map(|v| v.to_ascii_lowercase())
                        });
                    if ch_uc.as_deref() == Some(sub_uc.as_str()) {
                        return true;
                    }
                    let ch_url = ch
                        .get("url")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_ascii_lowercase();
                    if ch_url == sub_url_lower {
                        return true;
                    }
                    if !sub_handle.is_empty() {
                        let ch_handle = ch
                            .get("handle")
                            .and_then(Value::as_str)
                            .map(|h| h.trim_start_matches('@').to_ascii_lowercase())
                            .or_else(|| extract_handle_from_url(&ch_url));
                        if ch_handle.as_deref() == Some(sub_handle.as_str()) {
                            return true;
                        }
                    }
                    false
                });

                if let Some(idx) = existing_idx {
                    if let Some(map) = s.channels[idx].as_object_mut() {
                        if !sub.name.is_empty() {
                            map.insert("name".into(), Value::String(sub.name.clone()));
                        }
                        if !sub.thumbnail.is_empty() {
                            map.insert("thumbnail".into(), Value::String(sub.thumbnail.clone()));
                        }
                        if !sub.channel_id.is_empty() {
                            map.insert("channelId".into(), Value::String(sub.channel_id.clone()));
                        }
                        if !sub.handle.is_empty() {
                            map.insert("handle".into(), Value::String(sub.handle.clone()));
                        }
                        if let Some(ref sc) = sub.subscriber_count {
                            map.insert("subscriberCount".into(), Value::String(sc.clone()));
                        }
                        map.insert("syncedFromYoutube".into(), Value::Bool(true));
                    }
                    updated_count += 1;
                } else {
                    let mut obj = json!({
                        "id": Uuid::new_v4().to_string(),
                        "name": sub.name,
                        "url": sub.url,
                        "channelId": sub.channel_id,
                        "handle": sub.handle,
                        "thumbnail": sub.thumbnail,
                        "syncedFromYoutube": true,
                        "lastSync": "",
                        "error": "",
                    });
                    if let Some(ref sc) = sub.subscriber_count {
                        obj["subscriberCount"] = Value::String(sc.clone());
                    }
                    s.channels.push(obj);
                    added_count += 1;
                }
            }

            if pagination_complete && !subs.is_empty() {
                let before = s.channels.len();
                let mut removed_ids: HashSet<String> = HashSet::new();
                s.channels.retain(|ch| {
                    let is_synced = ch
                        .get("syncedFromYoutube")
                        .and_then(Value::as_bool)
                        .unwrap_or(false);
                    if !is_synced {
                        return true;
                    }
                    let ch_uc = ch
                        .get("channelId")
                        .and_then(Value::as_str)
                        .map(|v| v.to_ascii_lowercase())
                        .or_else(|| {
                            ch.get("url")
                                .and_then(Value::as_str)
                                .and_then(extract_uc_id)
                                .map(|v| v.to_ascii_lowercase())
                        });
                    let keep = ch_uc
                        .as_deref()
                        .is_some_and(|uc| active_uc_ids.contains(uc));
                    if !keep {
                        if let Some(id) = ch.get("id").and_then(Value::as_str) {
                            removed_ids.insert(id.to_string());
                        }
                    }
                    keep
                });
                removed_count = before.saturating_sub(s.channels.len());
                if !removed_ids.is_empty() {
                    s.feed.retain(|f| {
                        f.get("sourceChannelId")
                            .and_then(Value::as_str)
                            .is_none_or(|id| !removed_ids.contains(id))
                    });
                }
            }

            s.channels_last_sync = now.clone();
            total_channels = s.channels.len();
            Ok(())
        })?;

        let feed_count = self
            .fetch_subscription_feed_with_cookies_and_user(Some(jar), auth_user, store)
            .await
            .unwrap_or(0);

        Ok(SubscriptionSyncResult {
            authenticated: true,
            synced_count,
            added_count,
            updated_count,
            removed_count,
            total_channels,
            feed_count,
            last_sync: now,
        })
    }

    async fn post_innertube_android_player(&self, video_id: &str) -> Result<Value> {
        let url = format!("{}/youtubei/v1/player?prettyPrint=false", self.base_url);
        let body = json!({
            "videoId": video_id,
            "context": {
                "client": {
                    "clientName": "ANDROID",
                    "clientVersion": "20.10.38",
                    "androidSdkVersion": 34,
                    "hl": self.hl,
                    "gl": self.gl,
                }
            }
        });
        let resp = self
            .http
            .post(url)
            .header(
                USER_AGENT,
                "com.google.android.youtube/20.10.38 (Linux; U; Android 14)",
            )
            .json(&body)
            .send()
            .await?
            .error_for_status()?;
        Ok(resp.json::<Value>().await?)
    }

    /// Fetches rich watch-page video details (description, publish date, relative time,
    /// chapters, caption tracks, storyboard spec, and comments continuation) via InnerTube.
    pub async fn fetch_video_details(
        &self,
        url_or_id: &str,
        cookies: Option<&CookieJar>,
        auth_user: u8,
    ) -> Result<VideoDetails> {
        let video_id = extract_video_id(url_or_id).ok_or_else(|| {
            CoreError::Validation(format!("Invalid YouTube video URL or ID: {url_or_id}"))
        })?;
        if let Some(cached) = self.details_cache.get(&video_id) {
            return Ok(cached);
        }

        let (player_res, android_player_res, next_res) = tokio::join!(
            self.post_innertube_with_cookies_and_user(
                "player",
                json!({ "videoId": video_id }),
                cookies,
                auth_user,
            ),
            self.post_innertube_android_player(&video_id),
            self.post_innertube_with_cookies_and_user(
                "next",
                json!({ "videoId": video_id }),
                cookies,
                auth_user,
            ),
        );

        let player_data = player_res.unwrap_or(Value::Null);
        let android_player_data = android_player_res.unwrap_or(Value::Null);
        let next_data = next_res.unwrap_or(Value::Null);
        if player_data.is_null() && android_player_data.is_null() && next_data.is_null() {
            return Err(CoreError::External(format!(
                "Could not fetch video details for {video_id}"
            )));
        }

        let mut details = parse_video_details(&video_id, &player_data, &next_data);
        // Prefer ANDROID player caption tracks because WEB timedtext URLs frequently
        // return empty bodies without a PO token (pot) or fail with UNPLAYABLE.
        if !android_player_data.is_null() {
            let (android_tracks, android_langs) = parse_caption_tracks(&android_player_data);
            if !android_tracks.is_empty() {
                details.caption_tracks = android_tracks;
                if !android_langs.is_empty() {
                    details.translation_languages = android_langs;
                }
            }
            if details.storyboard.is_none() {
                let android_details =
                    parse_video_details(&video_id, &android_player_data, &Value::Null);
                details.storyboard = android_details.storyboard;
                if details.description.is_empty() {
                    details.description = android_details.description;
                }
            }
        }
        self.details_cache.set(video_id, details.clone());
        Ok(details)
    }

    /// Fetches a page of comments (or replies) using an InnerTube continuation token.
    pub async fn fetch_comments(
        &self,
        continuation: &str,
        cookies: Option<&CookieJar>,
        auth_user: u8,
    ) -> Result<CommentsPage> {
        let token = continuation.trim();
        if token.is_empty() {
            return Err(CoreError::Validation(
                "Missing comments continuation token".into(),
            ));
        }
        let data = self
            .post_innertube_with_cookies_and_user(
                "next",
                json!({ "continuation": token }),
                cookies,
                auth_user,
            )
            .await?;
        Ok(parse_comments_response(&data))
    }

    /// Fetches a YouTube subtitle track as WebVTT, optionally auto-translated via `tlang`.
    pub async fn fetch_subtitle_vtt(
        &self,
        base_url: &str,
        tlang: Option<&str>,
        cookies: Option<&CookieJar>,
    ) -> Result<String> {
        let target_url = build_timedtext_vtt_url(base_url, tlang)?;
        let mut req = self.http.get(&target_url);
        if let Some(jar) = cookies {
            let raw_cookie = jar.cookie_header_for_host("www.youtube.com");
            if !raw_cookie.is_empty() {
                req = req.header("Cookie", raw_cookie);
            }
        }
        let resp = req.send().await?.error_for_status()?;
        let body = resp.text().await?;
        let trimmed = body.trim();
        if trimmed.starts_with("WEBVTT") {
            return Ok(body);
        }
        if let Some(vtt) = convert_xml_subtitles_to_vtt(trimmed) {
            return Ok(vtt);
        }
        if trimmed.is_empty() {
            return Err(CoreError::External(
                "YouTube returned empty subtitles".into(),
            ));
        }
        Err(CoreError::External(
            "Unsupported subtitle format returned by YouTube".into(),
        ))
    }
}
