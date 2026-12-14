use super::*;

// ── PartyManager Implementation ─────────────────────────────────────────────

impl PartyManager {
    pub fn new(state_store: StateStore) -> Self {
        let (events_tx, _) = broadcast::channel(128);
        Self {
            inner: Arc::new(PartyManagerInner {
                state_store,
                config: None,
                mode: RwLock::new(SessionMode::Idle),
                events_tx,
            }),
        }
    }

    pub fn with_config(state_store: StateStore, config: ConfigStore) -> Self {
        let (events_tx, _) = broadcast::channel(128);
        Self {
            inner: Arc::new(PartyManagerInner {
                state_store,
                config: Some(config),
                mode: RwLock::new(SessionMode::Idle),
                events_tx,
            }),
        }
    }

    pub fn subscribe(&self) -> broadcast::Receiver<PartyEvent> {
        self.inner.events_tx.subscribe()
    }

    pub(super) fn emit_snapshot(&self, snapshot: PartyRoomSnapshot) {
        let _ = self.inner.events_tx.send(PartyEvent::State { snapshot });
    }

    pub(super) fn emit_notice(&self, level: &str, message: impl Into<String>) {
        let _ = self.inner.events_tx.send(PartyEvent::Notice {
            level: level.to_string(),
            message: message.into(),
        });
    }

    pub async fn status(&self) -> PartyRoomSnapshot {
        let mode = self.inner.mode.read().await;
        match &*mode {
            SessionMode::Idle => {
                let profile = ensure_user_profile(&self.inner.state_store).unwrap_or_default();
                PartyRoomSnapshot {
                    self_user_id: profile.user_id,
                    ..Default::default()
                }
            }
            SessionMode::Host(h) => h.snapshot(),
            SessionMode::Guest(g) => g.snapshot(),
        }
    }

    pub async fn start_host(&self, req: StartHostRequest) -> Result<PartyRoomSnapshot> {
        // Close any previous session cleanly
        self.leave_or_stop().await;

        let profile = ensure_user_profile(&self.inner.state_store)?;
        let host_user = PartyUserRef::from(&profile);
        let requested_port = req.port.unwrap_or(DEFAULT_PARTY_PORT);

        let listener = TcpListener::bind(("0.0.0.0", requested_port))
            .await
            .map_err(|e| {
                CoreError::Io(std::io::Error::new(
                    e.kind(),
                    format!("No se pudo abrir el puerto {requested_port}: {e}"),
                ))
            })?;
        let actual_port = listener.local_addr()?.port();

        let room_code = req
            .room_code
            .map(|c| c.trim().to_uppercase())
            .filter(|c| !c.is_empty())
            .unwrap_or_else(generate_room_code);

        let lan_ip = detect_lan_ip();
        let local_ws_url = format!("ws://{lan_ip}:{actual_port}/ws?room={room_code}");
        let public_ws_url = req
            .public_host
            .as_deref()
            .map(|h| build_ws_url_from_host(h, actual_port, &room_code))
            .unwrap_or_default();

        let mut allowed_set: HashSet<String> = HashSet::new();
        if let Some(ids) = req.allowed_queue_user_ids {
            for id in ids {
                if !id.trim().is_empty() {
                    allowed_set.insert(id.trim().to_string());
                }
            }
        } else if let Ok(friends) = list_friends(&self.inner.state_store) {
            for f in friends {
                if f.default_allow_queue {
                    allowed_set.insert(f.user_id);
                }
            }
        }

        let mut queue = Vec::new();
        if let Some(initial) = req.initial_queue {
            for item in initial {
                if item.url.trim().is_empty() {
                    continue;
                }
                queue.push(PartyQueueItem {
                    id: Uuid::new_v4().to_string(),
                    url: item.url.trim().to_string(),
                    title: if item.title.trim().is_empty() {
                        item.url.trim().to_string()
                    } else {
                        item.title.trim().to_string()
                    },
                    thumbnail: item.thumbnail,
                    channel: item.channel,
                    duration_text: item.duration_text,
                    source_context: if item.source_context.is_empty() {
                        "search".to_string()
                    } else {
                        item.source_context
                    },
                    added_by: host_user.clone(),
                    added_at: Utc::now().to_rfc3339(),
                });
            }
        }

        let current_index = if queue.is_empty() {
            None
        } else {
            Some(req.initial_index.unwrap_or(0).min(queue.len() - 1))
        };

        let playback = PartyPlaybackState {
            current_index,
            is_playing: req.initial_is_playing.unwrap_or(false) && current_index.is_some(),
            position_secs: req.initial_position_secs.unwrap_or(0.0).max(0.0),
            updated_at_ms: Utc::now().timestamp_millis(),
            updated_by: host_user.user_id.clone(),
            playback_rate: 1.0,
            repeat: "none".to_string(),
            shuffle: false,
            version: 1,
        };

        let (shutdown_tx, mut shutdown_rx) = watch::channel(false);
        let relay_shutdown_rx = shutdown_tx.subscribe();
        let room_access = normalize_room_access(req.room_access.as_deref());
        let host_secret = generate_secret_token();

        let host_state = HostSessionState {
            room_code: room_code.clone(),
            host_user,
            bind_port: actual_port,
            local_ws_url,
            public_ws_url: public_ws_url.clone(),
            queue_policy: req.queue_policy.unwrap_or(QueuePolicy::All),
            allowed_queue_user_ids: allowed_set,
            user_permissions: HashMap::new(),
            queue,
            playback,
            clients: HashMap::new(),
            shutdown_tx,
            tunnel_child: None,
            tunnel_running: false,
            tunnel_error: String::new(),
            relay_connected: false,
            relay_error: String::new(),
            room_access,
            http_room_endpoint: None,
            host_secret: host_secret.clone(),
        };

        let snap = host_state.snapshot();
        {
            let mut mode = self.inner.mode.write().await;
            *mode = SessionMode::Host(host_state);
        }
        self.emit_snapshot(snap.clone());

        // Spawn accept loop
        let manager = self.clone();
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = shutdown_rx.changed() => {
                        if *shutdown_rx.borrow() {
                            break;
                        }
                    }
                    accepted = listener.accept() => {
                        match accepted {
                            Ok((stream, peer_addr)) => {
                                let mgr = manager.clone();
                                tokio::spawn(async move {
                                    mgr.handle_incoming_connection(stream, peer_addr).await;
                                });
                            }
                            Err(_) => break,
                        }
                    }
                }
            }
        });

        let configured_hub = self
            .inner
            .config
            .as_ref()
            .map(|c| c.snapshot().social_hub_url)
            .unwrap_or_default();

        let using_relay = req.use_relay.unwrap_or(true)
            && !configured_hub.trim().is_empty()
            && public_ws_url.is_empty();

        if using_relay {
            self.spawn_host_relay(configured_hub, room_code, host_secret, relay_shutdown_rx);
        }

        // If no online relay or public host is configured, auto-start Cloudflare Tunnel by default
        // (unless the caller explicitly passed start_tunnel: Some(false)).
        let should_start_tunnel = match req.start_tunnel {
            Some(v) => v,
            None => !using_relay && public_ws_url.is_empty(),
        };

        if should_start_tunnel {
            let _ = self.start_cloudflare_tunnel().await;
            return Ok(self.status().await);
        }

        Ok(self.status().await)
    }

    pub async fn set_room_access(&self, room_access: String) -> Result<PartyRoomSnapshot> {
        let normalized = normalize_room_access(Some(&room_access));
        let mut mode = self.inner.mode.write().await;
        let SessionMode::Host(host) = &mut *mode else {
            return Err(CoreError::Validation(
                "Solo el host puede cambiar el acceso a la sala".to_string(),
            ));
        };
        host.room_access = normalized;
        let snap = host.snapshot();
        drop(mode);
        self.emit_snapshot(snap.clone());
        Ok(snap)
    }

    pub(super) async fn ensure_cloudflared_installed(&self) -> Result<PathBuf> {
        let (data_dir, root_dir) = self
            .inner
            .config
            .as_ref()
            .map(|c| {
                let s = c.snapshot();
                (Some(s.data_dir), Some(s.root))
            })
            .unwrap_or((None, None));

        if let Some(existing) = resolve_cloudflared_bin(data_dir.as_deref(), root_dir.as_deref()) {
            return Ok(existing);
        }

        let Some(url) = cloudflared_download_url() else {
            return Err(CoreError::External(
                "No se encontró 'cloudflared' y no hay descarga automática para esta arquitectura."
                    .to_string(),
            ));
        };

        let target_dir = data_dir
            .unwrap_or_else(|| std::env::temp_dir().join("playzi"))
            .join("bin");
        tokio::fs::create_dir_all(&target_dir).await?;

        let exe_name = if cfg!(windows) {
            "cloudflared.exe"
        } else {
            "cloudflared"
        };
        let target_path = target_dir.join(exe_name);
        let tmp_path = target_dir.join(format!("{exe_name}.downloading"));

        self.emit_notice("info", "Descargando cloudflared automáticamente...");

        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(120))
            .user_agent("Playzi/1.0")
            .build()
            .map_err(|e| CoreError::External(format!("Error HTTP descargando cloudflared: {e}")))?;

        let resp = client.get(url).send().await.map_err(|e| {
            CoreError::External(format!("No se pudo descargar cloudflared automáticamente: {e}"))
        })?;
        if !resp.status().is_success() {
            return Err(CoreError::External(format!(
                "Error descargando cloudflared (HTTP {})",
                resp.status()
            )));
        }
        let bytes = resp.bytes().await.map_err(|e| {
            CoreError::External(format!("Error leyendo descarga de cloudflared: {e}"))
        })?;
        if bytes.len() < 1_000_000 {
            return Err(CoreError::External(
                "La descarga de cloudflared resultó incompleta.".to_string(),
            ));
        }

        tokio::fs::write(&tmp_path, &bytes).await?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&tmp_path, std::fs::Permissions::from_mode(0o755));
        }
        let _ = tokio::fs::remove_file(&target_path).await;
        tokio::fs::rename(&tmp_path, &target_path).await?;

        self.emit_notice("ok", "cloudflared instalado automáticamente.");
        Ok(target_path)
    }

    pub(super) fn spawn_host_relay(
        &self,
        hub_url: String,
        room_code: String,
        host_secret: String,
        mut shutdown_rx: watch::Receiver<bool>,
    ) {
        let manager = self.clone();

        tokio::spawn(async move {
            let http_client = reqwest::Client::builder()
                .timeout(Duration::from_secs(12))
                .build()
                .unwrap_or_default();

            if let Some(http_base) = detect_http_hub(&http_client, &hub_url).await {
                let room_endpoint = format!("{http_base}/api/room");
                let public_room_url = format!("{room_endpoint}?room={room_code}");
                {
                    let mut mode = manager.inner.mode.write().await;
                    if let SessionMode::Host(host) = &mut *mode {
                        host.http_room_endpoint = Some(room_endpoint.clone());
                    }
                }
                let mut since_seq = 0u64;
                let mut relay_guests: HashMap<
                    String,
                    (mpsc::UnboundedSender<ServerMessage>, Option<String>),
                > = HashMap::new();
                let (relay_out_tx, mut relay_out_rx) = mpsc::unbounded_channel::<Value>();
                let mut marked_connected = false;
                let mut poll_interval = tokio::time::interval(Duration::from_millis(450));

                loop {
                    tokio::select! {
                        _ = shutdown_rx.changed() => {
                            if *shutdown_rx.borrow() {
                                break;
                            }
                        }
                        _ = poll_interval.tick() => {
                            let mut outgoing = Vec::new();
                            while let Ok(item) = relay_out_rx.try_recv() {
                                outgoing.push(item);
                            }
                            let resp = http_client
                                .post(&room_endpoint)
                                .header("X-Playzi-Host-Secret", &host_secret)
                                .json(&json!({
                                    "action": "host_poll",
                                    "room": room_code,
                                    "hostSecret": host_secret,
                                    "since": since_seq,
                                    "messages": outgoing,
                                }))
                                .send()
                                .await;
                            match resp {
                                Ok(r) if r.status().is_success() => {
                                    if !marked_connected {
                                        marked_connected = true;
                                        let mut mode = manager.inner.mode.write().await;
                                        if let SessionMode::Host(host) = &mut *mode {
                                            host.relay_connected = true;
                                            host.relay_error.clear();
                                            if host.public_ws_url.is_empty() || host.public_ws_url == public_room_url {
                                                host.public_ws_url = public_room_url.clone();
                                            }
                                            let snap = host.snapshot();
                                            drop(mode);
                                            manager.emit_snapshot(snap);
                                        } else {
                                            break;
                                        }
                                    }
                                    if let Ok(body) = r.json::<Value>().await {
                                        if let Some(seq) = body.get("seq").and_then(Value::as_u64) {
                                            since_seq = seq;
                                        }
                                        if let Some(events) = body.get("events").and_then(Value::as_array) {
                                            for val in events {
                                                if let Some(conn_id) = val.get("relayOpen").and_then(Value::as_str) {
                                                    let cid = conn_id.to_string();
                                                    let (guest_tx, mut guest_rx) = mpsc::unbounded_channel::<ServerMessage>();
                                                    let rtx = relay_out_tx.clone();
                                                    let cid_clone = cid.clone();
                                                    tokio::spawn(async move {
                                                        while let Some(smsg) = guest_rx.recv().await {
                                                            if let Ok(payload) = serde_json::to_string(&smsg) {
                                                                if rtx.send(json!({ "relayTo": cid_clone, "payload": payload })).is_err() {
                                                                    break;
                                                                }
                                                            }
                                                        }
                                                    });
                                                    relay_guests.insert(cid, (guest_tx, None));
                                                } else if let Some(conn_id) = val.get("relayFrom").and_then(Value::as_str)
                                                    && let Some(payload) = val.get("payload").and_then(Value::as_str)
                                                {
                                                    if !relay_guests.contains_key(conn_id) {
                                                        let cid = conn_id.to_string();
                                                        let (guest_tx, mut guest_rx) = mpsc::unbounded_channel::<ServerMessage>();
                                                        let rtx = relay_out_tx.clone();
                                                        let cid_clone = cid.clone();
                                                        tokio::spawn(async move {
                                                            while let Some(smsg) = guest_rx.recv().await {
                                                                if let Ok(p) = serde_json::to_string(&smsg) {
                                                                    if rtx.send(json!({ "relayTo": cid_clone, "payload": p })).is_err() {
                                                                        break;
                                                                    }
                                                                }
                                                            }
                                                        });
                                                        relay_guests.insert(cid, (guest_tx, None));
                                                    }
                                                    if let Ok(client_msg) = serde_json::from_str::<ClientMessage>(payload)
                                                        && let Some((guest_tx, reg_uid)) = relay_guests.get_mut(conn_id)
                                                    {
                                                        let _ = manager
                                                            .handle_client_message(client_msg, guest_tx, reg_uid)
                                                            .await;
                                                    }
                                                } else if let Some(conn_id) = val.get("relayClose").or_else(|| val.get("relayClosed")).and_then(Value::as_str)
                                                    && let Some((_, reg_uid)) = relay_guests.remove(conn_id)
                                                    && let Some(uid) = reg_uid
                                                {
                                                    manager.unregister_client(&uid).await;
                                                }
                                            }
                                        }
                                    }
                                }
                                Ok(r) => {
                                    if marked_connected {
                                        marked_connected = false;
                                    }
                                    let mut mode = manager.inner.mode.write().await;
                                    if let SessionMode::Host(host) = &mut *mode {
                                        host.relay_connected = false;
                                        host.relay_error = format!("Relay Vercel HTTP error ({})", r.status());
                                        let snap = host.snapshot();
                                        drop(mode);
                                        manager.emit_snapshot(snap);
                                    } else {
                                        break;
                                    }
                                }
                                Err(e) => {
                                    if marked_connected {
                                        marked_connected = false;
                                    }
                                    let mut mode = manager.inner.mode.write().await;
                                    if let SessionMode::Host(host) = &mut *mode {
                                        host.relay_connected = false;
                                        host.relay_error = format!("Relay Vercel desconectado: {e}");
                                        let snap = host.snapshot();
                                        drop(mode);
                                        manager.emit_snapshot(snap);
                                    } else {
                                        break;
                                    }
                                }
                            }
                        }
                    }
                }

                for (_, (_, reg_uid)) in relay_guests.drain() {
                    if let Some(uid) = reg_uid {
                        manager.unregister_client(&uid).await;
                    }
                }
                let mut mode = manager.inner.mode.write().await;
                if let SessionMode::Host(host) = &mut *mode {
                    host.relay_connected = false;
                    let snap = host.snapshot();
                    drop(mode);
                    manager.emit_snapshot(snap);
                }
                return;
            }

            let Some(host_relay_url) = build_relay_ws_url(&hub_url, &room_code, Some("host")) else {
                return;
            };
            let Some(guest_relay_url) = build_relay_ws_url(&hub_url, &room_code, None) else {
                return;
            };

            loop {
                if *shutdown_rx.borrow() {
                    break;
                }

                let mut ws_req = match host_relay_url.as_str().into_client_request() {
                    Ok(req) => req,
                    Err(_) => break,
                };
                if let Ok(val) = HeaderValue::from_str(&host_secret) {
                    ws_req.headers_mut().insert("X-Playzi-Host-Secret", val);
                }

                let connect_res = tokio::time::timeout(
                    Duration::from_secs(12),
                    tokio_tungstenite::connect_async(ws_req),
                )
                .await;

                let ws_stream = match connect_res {
                    Ok(Ok((stream, _))) => stream,
                    Ok(Err(e)) => {
                        let mut mode = manager.inner.mode.write().await;
                        if let SessionMode::Host(host) = &mut *mode {
                            host.relay_connected = false;
                            host.relay_error = format!("Relay online desconectado: {e}");
                            let snap = host.snapshot();
                            drop(mode);
                            manager.emit_snapshot(snap);
                        } else {
                            break;
                        }
                        tokio::select! {
                            _ = tokio::time::sleep(Duration::from_secs(5)) => {}
                            _ = shutdown_rx.changed() => {
                                if *shutdown_rx.borrow() { break; }
                            }
                        }
                        continue;
                    }
                    Err(_) => {
                        let mut mode = manager.inner.mode.write().await;
                        if let SessionMode::Host(host) = &mut *mode {
                            host.relay_connected = false;
                            host.relay_error =
                                "Tiempo de espera agotado conectando al Relay online.".to_string();
                            let snap = host.snapshot();
                            drop(mode);
                            manager.emit_snapshot(snap);
                        } else {
                            break;
                        }
                        tokio::select! {
                            _ = tokio::time::sleep(Duration::from_secs(5)) => {}
                            _ = shutdown_rx.changed() => {
                                if *shutdown_rx.borrow() { break; }
                            }
                        }
                        continue;
                    }
                };

                {
                    let mut mode = manager.inner.mode.write().await;
                    if let SessionMode::Host(host) = &mut *mode {
                        host.relay_connected = true;
                        host.relay_error.clear();
                        if host.public_ws_url.is_empty() || host.public_ws_url == guest_relay_url {
                            host.public_ws_url = guest_relay_url.clone();
                        }
                        let snap = host.snapshot();
                        drop(mode);
                        manager.emit_snapshot(snap);
                    } else {
                        break;
                    }
                }

                let (mut ws_sink, mut ws_source) = ws_stream.split();
                let (relay_out_tx, mut relay_out_rx) = mpsc::unbounded_channel::<String>();

                let writer = tokio::spawn(async move {
                    while let Some(txt) = relay_out_rx.recv().await {
                        if ws_sink.send(Message::Text(txt.into())).await.is_err() {
                            break;
                        }
                    }
                    let _ = ws_sink.close().await;
                });

                // conn_id -> (ServerMessage tx, registered_user_id)
                let mut relay_guests: HashMap<
                    String,
                    (mpsc::UnboundedSender<ServerMessage>, Option<String>),
                > = HashMap::new();
                let mut ping_interval = tokio::time::interval(Duration::from_secs(25));
                ping_interval.tick().await;

                loop {
                    tokio::select! {
                        _ = ping_interval.tick() => {
                            let _ = relay_out_tx.send(json!({ "relayPing": true }).to_string());
                        }
                        _ = shutdown_rx.changed() => {
                            if *shutdown_rx.borrow() {
                                break;
                            }
                        }
                        frame = ws_source.next() => {
                            match frame {
                                Some(Ok(Message::Text(text))) => {
                                    let Ok(val) = serde_json::from_str::<Value>(&text) else {
                                        continue;
                                    };
                                    if let Some(conn_id) = val.get("relayOpen").and_then(Value::as_str) {
                                        let cid = conn_id.to_string();
                                        let (guest_tx, mut guest_rx) = mpsc::unbounded_channel::<ServerMessage>();
                                        let rtx = relay_out_tx.clone();
                                        let cid_clone = cid.clone();
                                        tokio::spawn(async move {
                                            while let Some(smsg) = guest_rx.recv().await {
                                                if let Ok(payload) = serde_json::to_string(&smsg) {
                                                    let envelope = json!({
                                                        "relayTo": cid_clone,
                                                        "payload": payload,
                                                    }).to_string();
                                                    if rtx.send(envelope).is_err() {
                                                        break;
                                                    }
                                                }
                                            }
                                        });
                                        relay_guests.insert(cid, (guest_tx, None));
                                    } else if let Some(conn_id) = val.get("relayFrom").and_then(Value::as_str)
                                        && let Some(payload) = val.get("payload").and_then(Value::as_str)
                                    {
                                        if !relay_guests.contains_key(conn_id) {
                                            let cid = conn_id.to_string();
                                            let (guest_tx, mut guest_rx) = mpsc::unbounded_channel::<ServerMessage>();
                                            let rtx = relay_out_tx.clone();
                                            let cid_clone = cid.clone();
                                            tokio::spawn(async move {
                                                while let Some(smsg) = guest_rx.recv().await {
                                                    if let Ok(p) = serde_json::to_string(&smsg) {
                                                        let envelope = json!({
                                                            "relayTo": cid_clone,
                                                            "payload": p,
                                                        }).to_string();
                                                        if rtx.send(envelope).is_err() {
                                                            break;
                                                        }
                                                    }
                                                }
                                            });
                                            relay_guests.insert(cid, (guest_tx, None));
                                        }
                                        if let Ok(client_msg) = serde_json::from_str::<ClientMessage>(payload)
                                            && let Some((guest_tx, reg_uid)) = relay_guests.get_mut(conn_id)
                                        {
                                            let keep_open = manager
                                                .handle_client_message(client_msg, guest_tx, reg_uid)
                                                .await;
                                            if !keep_open {
                                                let _ = relay_out_tx.send(json!({ "relayKick": conn_id }).to_string());
                                            }
                                        }
                                    } else if let Some(conn_id) = val.get("relayClosed").and_then(Value::as_str)
                                        && let Some((_, reg_uid)) = relay_guests.remove(conn_id)
                                        && let Some(uid) = reg_uid
                                    {
                                        manager.unregister_client(&uid).await;
                                    }
                                }
                                Some(Ok(Message::Close(_))) | None => break,
                                Some(Err(_)) => break,
                                _ => {}
                            }
                        }
                    }
                }

                writer.abort();
                for (_, (_, reg_uid)) in relay_guests.drain() {
                    if let Some(uid) = reg_uid {
                        manager.unregister_client(&uid).await;
                    }
                }

                {
                    let mut mode = manager.inner.mode.write().await;
                    if let SessionMode::Host(host) = &mut *mode {
                        host.relay_connected = false;
                        let snap = host.snapshot();
                        drop(mode);
                        manager.emit_snapshot(snap);
                    } else {
                        break;
                    }
                }

                if *shutdown_rx.borrow() {
                    break;
                }
                tokio::select! {
                    _ = tokio::time::sleep(Duration::from_secs(4)) => {}
                    _ = shutdown_rx.changed() => {
                        if *shutdown_rx.borrow() { break; }
                    }
                }
            }
        });
    }

    pub async fn start_cloudflare_tunnel(&self) -> Result<PartyRoomSnapshot> {
        let (port, room_code) = {
            let mut mode = self.inner.mode.write().await;
            let SessionMode::Host(host) = &mut *mode else {
                return Err(CoreError::Validation(
                    "Debes iniciar una sesión como host antes de activar el túnel".to_string(),
                ));
            };
            if host.tunnel_running {
                return Ok(host.snapshot());
            }
            host.tunnel_error.clear();
            (host.bind_port, host.room_code.clone())
        };

        let cf_bin = match self.ensure_cloudflared_installed().await {
            Ok(bin) => bin,
            Err(e) => {
                let msg = e.to_string();
                let mut mode = self.inner.mode.write().await;
                if let SessionMode::Host(host) = &mut *mode {
                    host.tunnel_error = msg.clone();
                    let snap = host.snapshot();
                    drop(mode);
                    self.emit_snapshot(snap);
                }
                return Err(CoreError::External(msg));
            }
        };

        let mut cmd = Command::new(&cf_bin);
        cmd.args([
            "tunnel",
            "--url",
            &format!("http://127.0.0.1:{port}"),
            "--no-autoupdate",
        ])
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

        #[cfg(target_os = "windows")]
        {
            const CREATE_NO_WINDOW: u32 = 0x08000000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                let msg = format!(
                    "No se pudo iniciar cloudflared ({e}). Usa el Hub Online (Cloudflare) o Dirección Pública."
                );
                let mut mode = self.inner.mode.write().await;
                if let SessionMode::Host(host) = &mut *mode {
                    host.tunnel_error = msg.clone();
                    let snap = host.snapshot();
                    drop(mode);
                    self.emit_snapshot(snap);
                }
                return Err(CoreError::External(msg));
            }
        };

        let stderr = child.stderr.take();
        {
            let mut mode = self.inner.mode.write().await;
            if let SessionMode::Host(host) = &mut *mode {
                host.tunnel_child = Some(child);
                host.tunnel_running = true;
                host.tunnel_error.clear();
                let snap = host.snapshot();
                drop(mode);
                self.emit_snapshot(snap);
            }
        }

        if let Some(stderr) = stderr {
            let manager = self.clone();
            tokio::spawn(async move {
                let re = Regex::new(r"https://[a-zA-Z0-9-]+\.trycloudflare\.com").ok();
                let mut lines = BufReader::new(stderr).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    if let Some(regex) = &re
                        && let Some(m) = regex.find(&line)
                    {
                        let https_url = m.as_str();
                        let ws_url = format!(
                            "{}/ws?room={}",
                            https_url.replacen("https://", "wss://", 1),
                            room_code
                        );
                        let mut mode = manager.inner.mode.write().await;
                        if let SessionMode::Host(host) = &mut *mode {
                            host.public_ws_url = ws_url;
                            host.tunnel_error.clear();
                            let snap = host.snapshot();
                            drop(mode);
                            manager.emit_snapshot(snap);
                            manager.emit_notice("ok", "Túnel público de internet listo.");
                        }
                        break;
                    }
                }
            });
        }

        Ok(self.status().await)
    }

    pub async fn set_public_host(&self, public_host: String) -> Result<PartyRoomSnapshot> {
        let mut mode = self.inner.mode.write().await;
        let SessionMode::Host(host) = &mut *mode else {
            return Err(CoreError::Validation(
                "Solo el host puede configurar la dirección pública".to_string(),
            ));
        };
        host.public_ws_url = build_ws_url_from_host(&public_host, host.bind_port, &host.room_code);
        let snap = host.snapshot();
        drop(mode);
        self.emit_snapshot(snap.clone());
        Ok(snap)
    }

    pub(super) async fn handle_client_message(
        &self,
        client_msg: ClientMessage,
        out_tx: &mpsc::UnboundedSender<ServerMessage>,
        registered_user_id: &mut Option<String>,
    ) -> bool {
        match client_msg {
            ClientMessage::Hello { room_code, mut user } => {
                let mut mode = self.inner.mode.write().await;
                let SessionMode::Host(host) = &mut *mode else {
                    let _ = out_tx.send(ServerMessage::RoomClosed {
                        reason: "La sesión ya no está activa".to_string(),
                    });
                    return false;
                };

                if !host.room_code.eq_ignore_ascii_case(room_code.trim()) {
                    let _ = out_tx.send(ServerMessage::RoomClosed {
                        reason: "Código de sala incorrecto".to_string(),
                    });
                    return false;
                }

                if user.user_id.trim().is_empty() {
                    user.user_id = generate_user_id();
                } else {
                    user.user_id = user.user_id.trim().to_string();
                }
                if user.user_id.eq_ignore_ascii_case(&host.host_user.user_id) {
                    let _ = out_tx.send(ServerMessage::RoomClosed {
                        reason: "Identidad inválida: no puedes usar el ID del anfitrión".to_string(),
                    });
                    return false;
                }
                if host
                    .clients
                    .keys()
                    .any(|existing| existing.eq_ignore_ascii_case(&user.user_id))
                {
                    let _ = out_tx.send(ServerMessage::RoomClosed {
                        reason: "Ese usuario ya está conectado en la sala".to_string(),
                    });
                    return false;
                }
                if user.display_name.trim().is_empty() {
                    user.display_name = if !user.google_account_name.is_empty() {
                        user.google_account_name.clone()
                    } else {
                        user.user_id.clone()
                    };
                }

                let uid = user.user_id.clone();
                let uname = user.display_name.clone();
                host.clients.insert(
                    uid.clone(),
                    ConnectedClient {
                        user,
                        joined_at: Utc::now().to_rfc3339(),
                        tx: out_tx.clone(),
                    },
                );
                *registered_user_id = Some(uid.clone());

                let wire = host.wire_state();
                let _ = out_tx.send(ServerMessage::Welcome {
                    room_code: host.room_code.clone(),
                    self_user_id: uid,
                    state: wire,
                });
                host.broadcast_state();
                let snap = host.snapshot();
                drop(mode);
                self.emit_snapshot(snap);
                self.emit_notice("info", format!("{uname} se unió a la sesión"));
                true
            }
            ClientMessage::AddQueue { item, play_next } => {
                let Some(uid) = registered_user_id.clone() else {
                    return true;
                };
                let mut mode = self.inner.mode.write().await;
                let SessionMode::Host(host) = &mut *mode else {
                    return false;
                };
                if !host.can_user_queue(&uid) {
                    let _ = out_tx.send(ServerMessage::ActionResult {
                        ok: false,
                        action: "add_queue".to_string(),
                        message: "El host no ha habilitado permisos de cola para tu usuario"
                            .to_string(),
                    });
                    return true;
                }
                let Some(user_ref) = host.clients.get(&uid).map(|c| c.user.clone()) else {
                    return true;
                };
                match host.enqueue_item(item, play_next, user_ref.clone()) {
                    Ok(added) => {
                        let _ = out_tx.send(ServerMessage::ActionResult {
                            ok: true,
                            action: "add_queue".to_string(),
                            message: format!("Agregado a la cola: {}", added.title),
                        });
                        host.broadcast_state();
                        let snap = host.snapshot();
                        drop(mode);
                        self.emit_snapshot(snap);
                        self.emit_notice(
                            "info",
                            format!(
                                "{} agregó \"{}\" a la cola",
                                user_ref.display_name, added.title
                            ),
                        );
                    }
                    Err(e) => {
                        let _ = out_tx.send(ServerMessage::ActionResult {
                            ok: false,
                            action: "add_queue".to_string(),
                            message: e.to_string(),
                        });
                    }
                }
                true
            }
            ClientMessage::RemoveQueue { index } => {
                let Some(uid) = registered_user_id.clone() else {
                    return true;
                };
                let mut mode = self.inner.mode.write().await;
                let SessionMode::Host(host) = &mut *mode else {
                    return false;
                };
                if !host.can_user_remove_queue(&uid) {
                    let _ = out_tx.send(ServerMessage::ActionResult {
                        ok: false,
                        action: "remove_queue".to_string(),
                        message: "El host no ha habilitado permisos para quitar videos de la cola"
                            .to_string(),
                    });
                    return true;
                }
                let uname = host
                    .clients
                    .get(&uid)
                    .map(|c| c.user.display_name.clone())
                    .unwrap_or_else(|| uid.clone());
                match host.remove_queue_at(index, &uid) {
                    Ok(removed) => {
                        let _ = out_tx.send(ServerMessage::ActionResult {
                            ok: true,
                            action: "remove_queue".to_string(),
                            message: format!("Quitado de la cola: {}", removed.title),
                        });
                        host.broadcast_state();
                        let snap = host.snapshot();
                        drop(mode);
                        self.emit_snapshot(snap);
                        self.emit_notice(
                            "info",
                            format!("{uname} quitó \"{}\" de la cola", removed.title),
                        );
                    }
                    Err(e) => {
                        let _ = out_tx.send(ServerMessage::ActionResult {
                            ok: false,
                            action: "remove_queue".to_string(),
                            message: e.to_string(),
                        });
                    }
                }
                true
            }
            ClientMessage::PlaybackControl {
                is_playing,
                position_secs,
            } => {
                let Some(uid) = registered_user_id.clone() else {
                    return true;
                };
                let mut mode = self.inner.mode.write().await;
                let SessionMode::Host(host) = &mut *mode else {
                    return false;
                };
                if is_playing.is_some() && !host.can_user_play_pause(&uid) {
                    let _ = out_tx.send(ServerMessage::ActionResult {
                        ok: false,
                        action: "playback".to_string(),
                        message: "El host no te ha dado permiso para pausar o reproducir"
                            .to_string(),
                    });
                    return true;
                }
                if position_secs.is_some() && !host.can_user_seek(&uid) {
                    let _ = out_tx.send(ServerMessage::ActionResult {
                        ok: false,
                        action: "playback".to_string(),
                        message: "El host no te ha dado permiso para adelantar o retroceder"
                            .to_string(),
                    });
                    return true;
                }
                let now_ms = Utc::now().timestamp_millis();
                let mut changed = false;
                if let Some(pos) = position_secs
                    && pos.is_finite()
                {
                    host.playback.position_secs = pos.max(0.0);
                    changed = true;
                } else if is_playing.is_some()
                    && host.playback.is_playing
                    && host.playback.updated_at_ms > 0
                {
                    let elapsed_secs = ((now_ms - host.playback.updated_at_ms).max(0) as f64
                        / 1000.0)
                        * host.playback.playback_rate.max(0.1);
                    host.playback.position_secs =
                        (host.playback.position_secs + elapsed_secs).max(0.0);
                }
                if let Some(playing) = is_playing
                    && host.playback.is_playing != playing
                {
                    host.playback.is_playing = playing;
                    changed = true;
                }
                if changed {
                    host.playback.updated_at_ms = now_ms;
                    host.playback.updated_by = uid;
                    host.playback.version += 1;
                    host.broadcast_state();
                    let snap = host.snapshot();
                    drop(mode);
                    self.emit_snapshot(snap);
                }
                true
            }
            ClientMessage::Ping { sent_at_ms } => {
                let _ = out_tx.send(ServerMessage::Pong {
                    sent_at_ms,
                    server_time_ms: Utc::now().timestamp_millis(),
                });
                true
            }
            ClientMessage::Reaction { emoji, mood } => {
                let clean_emoji: String = emoji.trim().chars().take(8).collect();
                if clean_emoji.is_empty() {
                    return true;
                }
                let clean_mood = match mood.trim() {
                    "hype" | "party" | "sleep" | "dj" => mood.trim().to_string(),
                    _ => "party".to_string(),
                };
                let mode = self.inner.mode.read().await;
                if let SessionMode::Host(host) = &*mode
                    && let Some(uid) = registered_user_id.as_deref()
                    && let Some(sender) = host.clients.get(uid)
                {
                    let from_user_id = sender.user.user_id.clone();
                    let from_name = sender.user.display_name.clone();
                    let msg = ServerMessage::Reaction {
                        from_user_id: from_user_id.clone(),
                        from_name: from_name.clone(),
                        emoji: clean_emoji.clone(),
                        mood: clean_mood.clone(),
                    };
                    for client in host.clients.values() {
                        let _ = client.tx.send(msg.clone());
                    }
                    drop(mode);
                    let _ = self.inner.events_tx.send(PartyEvent::Reaction {
                        from_user_id,
                        from_name,
                        emoji: clean_emoji,
                        mood: clean_mood,
                    });
                }
                true
            }
        }
    }

    pub(super) async fn unregister_client(&self, uid: &str) {
        let mut mode = self.inner.mode.write().await;
        if let SessionMode::Host(host) = &mut *mode
            && let Some(removed) = host.clients.remove(uid)
        {
            host.broadcast_state();
            let snap = host.snapshot();
            drop(mode);
            self.emit_snapshot(snap);
            self.emit_notice(
                "info",
                format!("{} salió de la sesión", removed.user.display_name),
            );
        }
    }

    pub(super) async fn handle_incoming_connection(
        &self,
        stream: tokio::net::TcpStream,
        _peer_addr: SocketAddr,
    ) {
        let Ok(ws_stream) = tokio_tungstenite::accept_async(stream).await else {
            return;
        };
        let (mut ws_sink, mut ws_source) = ws_stream.split();
        let (out_tx, mut out_rx) = mpsc::unbounded_channel::<ServerMessage>();

        let writer_task = tokio::spawn(async move {
            while let Some(msg) = out_rx.recv().await {
                if let Ok(txt) = serde_json::to_string(&msg)
                    && ws_sink.send(Message::Text(txt.into())).await.is_err()
                {
                    break;
                }
            }
            let _ = ws_sink.close().await;
        });

        let mut registered_user_id: Option<String> = None;

        while let Some(frame) = ws_source.next().await {
            let Ok(msg) = frame else { break };
            let Message::Text(text) = msg else {
                if matches!(msg, Message::Close(_)) {
                    break;
                }
                continue;
            };
            let Ok(client_msg) = serde_json::from_str::<ClientMessage>(&text) else {
                continue;
            };

            if !self
                .handle_client_message(client_msg, &out_tx, &mut registered_user_id)
                .await
            {
                break;
            }
        }

        if let Some(uid) = registered_user_id {
            self.unregister_client(&uid).await;
        }

        writer_task.abort();
    }

    pub async fn join_session(&self, req: JoinSessionRequest) -> Result<PartyRoomSnapshot> {
        self.leave_or_stop().await;

        let raw_invite = req.invite.trim();
        let is_bare_room_code = !raw_invite.is_empty()
            && raw_invite.len() <= 12
            && raw_invite.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');

        let http_client = reqwest::Client::builder()
            .timeout(Duration::from_secs(12))
            .build()
            .unwrap_or_default();

        // Check if joining via a Vercel HTTP room relay (either by bare code with Vercel hub, or full /api/room URL)
        let http_room_target: Option<(String, String)> = if is_bare_room_code {
            let hub_url = self
                .inner
                .config
                .as_ref()
                .map(|c| c.snapshot().social_hub_url)
                .unwrap_or_default();
            if let Some(http_base) = detect_http_hub(&http_client, &hub_url).await {
                Some((format!("{http_base}/api/room"), raw_invite.to_uppercase()))
            } else {
                None
            }
        } else if raw_invite.contains("/api/room") || raw_invite.to_ascii_lowercase().contains(".vercel.app") {
            let parsed_url = Url::parse(raw_invite).ok();
            let code_from_query = parsed_url
                .as_ref()
                .and_then(|u| {
                    u.query_pairs()
                        .find(|(k, _)| k == "room")
                        .map(|(_, v)| v.trim().to_uppercase())
                })
                .filter(|s| !s.is_empty())
                .or_else(|| req.room_code.as_deref().map(|s| s.trim().to_uppercase()));
            if let (Some(base), Some(code)) = (normalize_hub_http_base(raw_invite), code_from_query) {
                Some((format!("{base}/api/room"), code))
            } else {
                None
            }
        } else {
            None
        };

        if let Some((room_endpoint, room_code)) = http_room_target {
            let profile = ensure_user_profile(&self.inner.state_store)?;
            let user_ref = PartyUserRef::from(&profile);
            let invite_url = format!("{room_endpoint}?room={room_code}");

            let join_resp = http_client
                .post(&room_endpoint)
                .json(&json!({
                    "action": "guest_join",
                    "room": room_code,
                }))
                .send()
                .await
                .map_err(|e| CoreError::External(format!("No se pudo conectar al Hub Vercel: {e}")))?;
            if !join_resp.status().is_success() {
                let status = join_resp.status();
                let err_msg = join_resp
                    .json::<Value>()
                    .await
                    .ok()
                    .and_then(|v| v.get("error").and_then(Value::as_str).map(String::from))
                    .unwrap_or_else(|| format!("Hub Vercel rechazó la conexión (HTTP {status})"));
                return Err(CoreError::External(err_msg));
            }
            let join_body = join_resp
                .json::<Value>()
                .await
                .map_err(|e| CoreError::External(format!("Respuesta inválida del Hub Vercel: {e}")))?;
            if join_body.get("hostOnline").and_then(Value::as_bool) == Some(false) {
                return Err(CoreError::External(
                    "La sesión ya no existe o el host cerró la sala.".into(),
                ));
            }
            let conn_id = join_body
                .get("connId")
                .and_then(Value::as_str)
                .ok_or_else(|| CoreError::External("Hub Vercel no devolvió connId".into()))?
                .to_string();
            let mut since_seq = join_body.get("seq").and_then(Value::as_u64).unwrap_or(0);

            let (outbound_tx, mut outbound_rx) = mpsc::unbounded_channel::<ClientMessage>();
            let (shutdown_tx, mut shutdown_rx) = watch::channel(false);

            let _ = outbound_tx.send(ClientMessage::Hello {
                room_code: room_code.clone(),
                user: user_ref.clone(),
            });

            let guest = GuestSessionState {
                room_code: room_code.clone(),
                invite_url: invite_url.clone(),
                self_user_id: user_ref.user_id.clone(),
                connected: true,
                wire_state: WireRoomState {
                    room_code: room_code.clone(),
                    ..Default::default()
                },
                last_error: String::new(),
                outbound_tx,
                shutdown_tx,
            };
            let initial_snap = guest.snapshot();
            {
                let mut mode = self.inner.mode.write().await;
                *mode = SessionMode::Guest(guest);
            }
            self.emit_snapshot(initial_snap.clone());

            let manager = self.clone();
            tokio::spawn(async move {
                let mut poll_interval = tokio::time::interval(Duration::from_millis(450));
                loop {
                    tokio::select! {
                        _ = shutdown_rx.changed() => {
                            if *shutdown_rx.borrow() {
                                break;
                            }
                        }
                        _ = poll_interval.tick() => {
                            let mut outgoing = Vec::new();
                            while let Ok(msg) = outbound_rx.try_recv() {
                                if let Ok(txt) = serde_json::to_string(&msg) {
                                    outgoing.push(txt);
                                }
                            }
                            let resp = http_client
                                .post(&room_endpoint)
                                .json(&json!({
                                    "action": "guest_poll",
                                    "room": room_code,
                                    "connId": conn_id,
                                    "since": since_seq,
                                    "messages": outgoing,
                                }))
                                .send()
                                .await;
                            let Ok(r) = resp else { continue; };
                            if r.status() == reqwest::StatusCode::NOT_FOUND
                                || r.status() == reqwest::StatusCode::GONE
                            {
                                let mut mode = manager.inner.mode.write().await;
                                *mode = SessionMode::Idle;
                                drop(mode);
                                let idle = manager.status().await;
                                manager.emit_snapshot(idle);
                                manager.emit_notice("error", "La sesión ha finalizado.");
                                return;
                            }
                            if !r.status().is_success() {
                                continue;
                            }
                            let Ok(body) = r.json::<Value>().await else { continue; };
                            if body.get("roomClosed").and_then(Value::as_bool) == Some(true) {
                                let mut mode = manager.inner.mode.write().await;
                                *mode = SessionMode::Idle;
                                drop(mode);
                                let idle = manager.status().await;
                                manager.emit_snapshot(idle);
                                manager.emit_notice("error", "El host cerró la sesión.");
                                return;
                            }
                            if let Some(seq) = body.get("seq").and_then(Value::as_u64) {
                                since_seq = seq;
                            }
                            if let Some(msgs) = body.get("messages").and_then(Value::as_array) {
                                for m in msgs {
                                    let Some(text) = m.as_str() else { continue; };
                                    if let Ok(server_msg) = serde_json::from_str::<ServerMessage>(text) {
                                        match server_msg {
                                            ServerMessage::Welcome { self_user_id, state, .. } => {
                                                let mut mode = manager.inner.mode.write().await;
                                                if let SessionMode::Guest(g) = &mut *mode {
                                                    g.self_user_id = self_user_id;
                                                    g.connected = true;
                                                    g.wire_state = state;
                                                    g.last_error.clear();
                                                    let snap = g.snapshot();
                                                    drop(mode);
                                                    manager.emit_snapshot(snap);
                                                }
                                            }
                                            ServerMessage::StateSync { state } => {
                                                let mut mode = manager.inner.mode.write().await;
                                                if let SessionMode::Guest(g) = &mut *mode {
                                                    g.wire_state = state;
                                                    let snap = g.snapshot();
                                                    drop(mode);
                                                    manager.emit_snapshot(snap);
                                                }
                                            }
                                            ServerMessage::ActionResult { ok, message, .. } => {
                                                manager.emit_notice(if ok { "ok" } else { "error" }, message);
                                            }
                                            ServerMessage::RoomClosed { reason } => {
                                                let mut mode = manager.inner.mode.write().await;
                                                *mode = SessionMode::Idle;
                                                drop(mode);
                                                let idle = manager.status().await;
                                                manager.emit_snapshot(idle);
                                                manager.emit_notice("error", reason);
                                                return;
                                            }
                                            ServerMessage::Pong { .. } => {}
                                            ServerMessage::Reaction {
                                                from_user_id,
                                                from_name,
                                                emoji,
                                                mood,
                                            } => {
                                                let _ = manager.inner.events_tx.send(
                                                    PartyEvent::Reaction {
                                                        from_user_id,
                                                        from_name,
                                                        emoji,
                                                        mood,
                                                    },
                                                );
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                let _ = http_client
                    .post(&room_endpoint)
                    .json(&json!({
                        "action": "guest_leave",
                        "room": room_code,
                        "connId": conn_id,
                    }))
                    .send()
                    .await;
            });

            return Ok(initial_snap);
        }

        let (ws_url, room_code) = if is_bare_room_code {
            let hub_url = self
                .inner
                .config
                .as_ref()
                .map(|c| c.snapshot().social_hub_url)
                .unwrap_or_default();
            if let Some(relay_url) = build_relay_ws_url(&hub_url, raw_invite, None) {
                (relay_url, raw_invite.to_uppercase())
            } else {
                return Err(CoreError::Validation(
                    "Para unirte solo con el código de sala necesitas estar conectado al servicio online, o pega el enlace completo de la sala."
                        .to_string(),
                ));
            }
        } else {
            parse_invite_input(raw_invite, req.room_code.as_deref())?
        };
        let profile = ensure_user_profile(&self.inner.state_store)?;
        let user_ref = PartyUserRef::from(&profile);

        let connect_result = tokio::time::timeout(
            Duration::from_secs(12),
            tokio_tungstenite::connect_async(&ws_url),
        )
        .await;

        let (ws_stream, _) = match connect_result {
            Ok(Ok(pair)) => pair,
            Ok(Err(e)) => {
                if is_private_lan_ws_url(&ws_url) {
                    return Err(CoreError::External(format!(
                        "No se pudo conectar a la sesión ({ws_url}): esa dirección es una IP privada de red local (LAN) y no funciona por internet. Pide al host que use el Hub Online (Cloudflare) o active el Túnel Cloudflare. Detalle: {e}"
                    )));
                }
                return Err(CoreError::External(format!(
                    "No se pudo conectar a la sesión ({ws_url}): {e}"
                )));
            }
            Err(_) => {
                if is_private_lan_ws_url(&ws_url) {
                    return Err(CoreError::External(format!(
                        "Tiempo de espera agotado al conectar a {ws_url}: esa dirección es una IP privada de red local (LAN) y no es accesible desde otra red. Pide al host que active el Hub Online (Cloudflare) o el Túnel Cloudflare."
                    )));
                }
                return Err(CoreError::External(format!(
                    "Tiempo de espera agotado al conectar a la sesión ({ws_url}). Verifica que la sala siga abierta."
                )));
            }
        };

        let (mut ws_sink, mut ws_source) = ws_stream.split();
        let (outbound_tx, mut outbound_rx) = mpsc::unbounded_channel::<ClientMessage>();
        let (shutdown_tx, mut shutdown_rx) = watch::channel(false);

        let _ = outbound_tx.send(ClientMessage::Hello {
            room_code: room_code.clone(),
            user: user_ref.clone(),
        });

        let guest = GuestSessionState {
            room_code: room_code.clone(),
            invite_url: ws_url.clone(),
            self_user_id: user_ref.user_id.clone(),
            connected: true,
            wire_state: WireRoomState {
                room_code: room_code.clone(),
                ..Default::default()
            },
            last_error: String::new(),
            outbound_tx,
            shutdown_tx,
        };
        let initial_snap = guest.snapshot();
        {
            let mut mode = self.inner.mode.write().await;
            *mode = SessionMode::Guest(guest);
        }
        self.emit_snapshot(initial_snap.clone());

        let manager = self.clone();
        tokio::spawn(async move {
            let writer = tokio::spawn(async move {
                while let Some(msg) = outbound_rx.recv().await {
                    if let Ok(txt) = serde_json::to_string(&msg)
                        && ws_sink.send(Message::Text(txt.into())).await.is_err()
                    {
                        break;
                    }
                }
                let _ = ws_sink.close().await;
            });

            loop {
                tokio::select! {
                    _ = shutdown_rx.changed() => {
                        if *shutdown_rx.borrow() {
                            break;
                        }
                    }
                    frame = ws_source.next() => {
                        match frame {
                            Some(Ok(Message::Text(text))) => {
                                if let Ok(server_msg) = serde_json::from_str::<ServerMessage>(&text) {
                                    match server_msg {
                                        ServerMessage::Welcome { self_user_id, state, .. } => {
                                            let mut mode = manager.inner.mode.write().await;
                                            if let SessionMode::Guest(g) = &mut *mode {
                                                g.self_user_id = self_user_id;
                                                g.connected = true;
                                                g.wire_state = state;
                                                g.last_error.clear();
                                                let snap = g.snapshot();
                                                drop(mode);
                                                manager.emit_snapshot(snap);
                                            }
                                        }
                                        ServerMessage::StateSync { state } => {
                                            let mut mode = manager.inner.mode.write().await;
                                            if let SessionMode::Guest(g) = &mut *mode {
                                                g.wire_state = state;
                                                let snap = g.snapshot();
                                                drop(mode);
                                                manager.emit_snapshot(snap);
                                            }
                                        }
                                        ServerMessage::ActionResult { ok, message, .. } => {
                                            manager.emit_notice(if ok { "ok" } else { "error" }, message);
                                        }
                                        ServerMessage::RoomClosed { reason } => {
                                            let mut mode = manager.inner.mode.write().await;
                                            *mode = SessionMode::Idle;
                                            drop(mode);
                                            let idle = manager.status().await;
                                            manager.emit_snapshot(idle);
                                            manager.emit_notice("error", reason);
                                            break;
                                        }
                                        ServerMessage::Pong { .. } => {}
                                        ServerMessage::Reaction {
                                            from_user_id,
                                            from_name,
                                            emoji,
                                            mood,
                                        } => {
                                            let _ = manager.inner.events_tx.send(
                                                PartyEvent::Reaction {
                                                    from_user_id,
                                                    from_name,
                                                    emoji,
                                                    mood,
                                                },
                                            );
                                        }
                                    }
                                }
                            }
                            Some(Ok(Message::Close(_))) | None => {
                                let mut mode = manager.inner.mode.write().await;
                                if let SessionMode::Guest(g) = &mut *mode {
                                    g.connected = false;
                                    g.last_error = "Desconectado del host".to_string();
                                    let snap = g.snapshot();
                                    drop(mode);
                                    manager.emit_snapshot(snap);
                                    manager.emit_notice("error", "Conexión cerrada con el host");
                                }
                                break;
                            }
                            Some(Err(e)) => {
                                let mut mode = manager.inner.mode.write().await;
                                if let SessionMode::Guest(g) = &mut *mode {
                                    g.connected = false;
                                    g.last_error = format!("Error de conexión: {e}");
                                    let snap = g.snapshot();
                                    drop(mode);
                                    manager.emit_snapshot(snap);
                                }
                                break;
                            }
                            _ => {}
                        }
                    }
                }
            }

            writer.abort();
        });

        Ok(initial_snap)
    }

    pub async fn leave_or_stop(&self) -> PartyRoomSnapshot {
        let mut http_close_target: Option<(String, String, String)> = None;
        let mut mode = self.inner.mode.write().await;
        match std::mem::replace(&mut *mode, SessionMode::Idle) {
            SessionMode::Idle => {}
            SessionMode::Host(mut host) => {
                if let Some(ep) = host.http_room_endpoint.take() {
                    http_close_target = Some((ep, host.room_code.clone(), host.host_secret.clone()));
                }
                let _ = host.shutdown_tx.send(true);
                for client in host.clients.values() {
                    let _ = client.tx.send(ServerMessage::RoomClosed {
                        reason: "El host cerró la sesión".to_string(),
                    });
                }
                if let Some(mut child) = host.tunnel_child.take() {
                    let _ = child.kill().await;
                }
            }
            SessionMode::Guest(guest) => {
                let _ = guest.shutdown_tx.send(true);
            }
        }
        drop(mode);
        if let Some((endpoint, code, host_secret)) = http_close_target {
            let client = reqwest::Client::builder()
                .timeout(Duration::from_millis(1800))
                .build()
                .unwrap_or_default();
            let _ = client
                .post(&endpoint)
                .header("X-Playzi-Host-Secret", &host_secret)
                .json(&json!({
                    "action": "host_close",
                    "room": code,
                    "hostSecret": host_secret,
                }))
                .send()
                .await;
        }
        let snap = self.status().await;
        self.emit_snapshot(snap.clone());
        snap
    }

    pub async fn add_to_queue(
        &self,
        item: AddQueueItemInput,
        play_next: bool,
    ) -> Result<PartyRoomSnapshot> {
        let mut mode = self.inner.mode.write().await;
        match &mut *mode {
            SessionMode::Idle => Err(CoreError::Validation(
                "No estás en una sesión compartida".to_string(),
            )),
            SessionMode::Host(host) => {
                let added_by = host.host_user.clone();
                host.enqueue_item(item, play_next, added_by)?;
                host.broadcast_state();
                let snap = host.snapshot();
                drop(mode);
                self.emit_snapshot(snap.clone());
                Ok(snap)
            }
            SessionMode::Guest(guest) => {
                let snap = guest.snapshot();
                if !snap.can_self_queue {
                    return Err(CoreError::Validation(
                        "El host no ha habilitado permisos de cola para tu usuario".to_string(),
                    ));
                }
                guest
                    .outbound_tx
                    .send(ClientMessage::AddQueue { item, play_next })
                    .map_err(|_| {
                        CoreError::External("No se pudo enviar la solicitud al host".to_string())
                    })?;
                Ok(snap)
            }
        }
    }

    pub async fn remove_queue_item(&self, index: usize) -> Result<PartyRoomSnapshot> {
        let mut mode = self.inner.mode.write().await;
        match &mut *mode {
            SessionMode::Idle => Err(CoreError::Validation(
                "No estás en una sesión compartida".to_string(),
            )),
            SessionMode::Host(host) => {
                let host_uid = host.host_user.user_id.clone();
                host.remove_queue_at(index, &host_uid)?;
                host.broadcast_state();
                let snap = host.snapshot();
                drop(mode);
                self.emit_snapshot(snap.clone());
                Ok(snap)
            }
            SessionMode::Guest(guest) => {
                let snap = guest.snapshot();
                if !snap.can_self_remove_queue {
                    return Err(CoreError::Validation(
                        "El host no te ha dado permiso para quitar videos de la cola".to_string(),
                    ));
                }
                guest
                    .outbound_tx
                    .send(ClientMessage::RemoveQueue { index })
                    .map_err(|_| {
                        CoreError::External("No se pudo enviar la solicitud al host".to_string())
                    })?;
                Ok(snap)
            }
        }
    }

    pub async fn sync_playback(&self, update: PlaybackSyncUpdate) -> Result<PartyRoomSnapshot> {
        let mut mode = self.inner.mode.write().await;
        match &mut *mode {
            SessionMode::Idle => Err(CoreError::Validation(
                "No estás en una sesión compartida".to_string(),
            )),
            SessionMode::Host(host) => {
                if let Some(idx) = update.current_index {
                    if idx < host.queue.len() {
                        host.playback.current_index = Some(idx);
                    }
                }
                if let Some(playing) = update.is_playing {
                    host.playback.is_playing = playing;
                }
                if let Some(pos) = update.position_secs
                    && pos.is_finite()
                {
                    host.playback.position_secs = pos.max(0.0);
                }
                if let Some(rate) = update.playback_rate
                    && rate.is_finite()
                    && rate > 0.0
                {
                    host.playback.playback_rate = rate;
                }
                if let Some(repeat) = update.repeat {
                    host.playback.repeat = repeat;
                }
                if let Some(shuffle) = update.shuffle {
                    host.playback.shuffle = shuffle;
                }
                host.playback.updated_at_ms = Utc::now().timestamp_millis();
                host.playback.updated_by = host.host_user.user_id.clone();
                host.playback.version += 1;
                host.broadcast_state();
                let snap = host.snapshot();
                drop(mode);
                self.emit_snapshot(snap.clone());
                Ok(snap)
            }
            SessionMode::Guest(guest) => {
                let snap = guest.snapshot();
                if update.is_playing.is_some() && !snap.can_self_play_pause {
                    return Err(CoreError::Validation(
                        "El host no te ha dado permiso para pausar o reproducir".to_string(),
                    ));
                }
                if update.position_secs.is_some() && !snap.can_self_seek {
                    return Err(CoreError::Validation(
                        "El host no te ha dado permiso para adelantar o retroceder".to_string(),
                    ));
                }
                if update.is_playing.is_none() && update.position_secs.is_none() {
                    return Err(CoreError::Validation(
                        "Solo el host puede cambiar esa opción de reproducción".to_string(),
                    ));
                }
                guest
                    .outbound_tx
                    .send(ClientMessage::PlaybackControl {
                        is_playing: update.is_playing,
                        position_secs: update.position_secs,
                    })
                    .map_err(|_| {
                        CoreError::External("No se pudo enviar la solicitud al host".to_string())
                    })?;
                Ok(snap)
            }
        }
    }

    pub async fn update_policy(&self, req: PolicyUpdateRequest) -> Result<PartyRoomSnapshot> {
        let mut mode = self.inner.mode.write().await;
        let SessionMode::Host(host) = &mut *mode else {
            return Err(CoreError::Validation(
                "Solo el host puede cambiar los permisos de la cola".to_string(),
            ));
        };
        host.queue_policy = req.queue_policy;
        if let Some(ids) = req.allowed_queue_user_ids {
            host.allowed_queue_user_ids = ids
                .into_iter()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect();
        }
        host.playback.version += 1;
        host.broadcast_state();
        let snap = host.snapshot();
        drop(mode);
        self.emit_snapshot(snap.clone());
        Ok(snap)
    }

    pub async fn update_participant_permissions(
        &self,
        req: ParticipantPermissionsUpdateRequest,
    ) -> Result<PartyRoomSnapshot> {
        let mut mode = self.inner.mode.write().await;
        let SessionMode::Host(host) = &mut *mode else {
            return Err(CoreError::Validation(
                "Solo el host puede cambiar los permisos de los usuarios".to_string(),
            ));
        };
        let uid = req.user_id.trim().to_string();
        if uid.is_empty() || uid == host.host_user.user_id {
            return Err(CoreError::Validation("Usuario inválido".to_string()));
        }
        let perms = host.user_permissions.entry(uid).or_default();
        if let Some(v) = req.can_seek {
            perms.can_seek = v;
        }
        if let Some(v) = req.can_play_pause {
            perms.can_play_pause = v;
        }
        if let Some(v) = req.can_remove_queue {
            perms.can_remove_queue = v;
        }
        host.playback.version += 1;
        host.broadcast_state();
        let snap = host.snapshot();
        drop(mode);
        self.emit_snapshot(snap.clone());
        Ok(snap)
    }

    pub async fn kick_participant(&self, user_id: &str) -> Result<PartyRoomSnapshot> {
        let mut mode = self.inner.mode.write().await;
        let SessionMode::Host(host) = &mut *mode else {
            return Err(CoreError::Validation(
                "Solo el host puede expulsar participantes".to_string(),
            ));
        };
        if let Some(removed) = host.clients.remove(user_id.trim()) {
            let _ = removed.tx.send(ServerMessage::RoomClosed {
                reason: "Fuiste removido de la sesión por el host".to_string(),
            });
            host.broadcast_state();
        }
        let snap = host.snapshot();
        drop(mode);
        self.emit_snapshot(snap.clone());
        Ok(snap)
    }

    pub async fn send_reaction(&self, emoji: String, mood: String) -> Result<()> {
        let clean_emoji: String = emoji.trim().chars().take(8).collect();
        if clean_emoji.is_empty() {
            return Err(CoreError::Validation("Reacción vacía".to_string()));
        }
        let clean_mood = match mood.trim() {
            "hype" | "party" | "sleep" | "dj" => mood.trim().to_string(),
            _ => "party".to_string(),
        };
        let mode = self.inner.mode.read().await;
        match &*mode {
            SessionMode::Host(host) => {
                let from_user_id = host.host_user.user_id.clone();
                let from_name = host.host_user.display_name.clone();
                let msg = ServerMessage::Reaction {
                    from_user_id: from_user_id.clone(),
                    from_name: from_name.clone(),
                    emoji: clean_emoji.clone(),
                    mood: clean_mood.clone(),
                };
                for client in host.clients.values() {
                    let _ = client.tx.send(msg.clone());
                }
                drop(mode);
                let _ = self.inner.events_tx.send(PartyEvent::Reaction {
                    from_user_id,
                    from_name,
                    emoji: clean_emoji,
                    mood: clean_mood,
                });
                Ok(())
            }
            SessionMode::Guest(guest) => {
                guest
                    .outbound_tx
                    .send(ClientMessage::Reaction {
                        emoji: clean_emoji,
                        mood: clean_mood,
                    })
                    .map_err(|_| CoreError::Validation("Sin conexión con la sala Party".to_string()))?;
                Ok(())
            }
            SessionMode::Idle => Err(CoreError::Validation(
                "No estás en una sesión Party activa".to_string(),
            )),
        }
    }
}
