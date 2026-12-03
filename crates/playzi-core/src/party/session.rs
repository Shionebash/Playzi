use super::*;

// ── Host State Helpers ──────────────────────────────────────────────────────

impl HostSessionState {
    pub(super) fn can_user_queue(&self, user_id: &str) -> bool {
        if user_id == self.host_user.user_id {
            return true;
        }
        match self.queue_policy {
            QueuePolicy::HostOnly => false,
            QueuePolicy::All => true,
            QueuePolicy::Selected => self.allowed_queue_user_ids.contains(user_id),
        }
    }

    pub(super) fn permissions_for(&self, user_id: &str) -> ParticipantPermissions {
        if user_id == self.host_user.user_id {
            return ParticipantPermissions {
                can_seek: true,
                can_play_pause: true,
                can_remove_queue: true,
            };
        }
        self.user_permissions
            .get(user_id)
            .cloned()
            .unwrap_or_default()
    }

    pub(super) fn can_user_seek(&self, user_id: &str) -> bool {
        self.permissions_for(user_id).can_seek
    }

    pub(super) fn can_user_play_pause(&self, user_id: &str) -> bool {
        self.permissions_for(user_id).can_play_pause
    }

    pub(super) fn can_user_remove_queue(&self, user_id: &str) -> bool {
        self.permissions_for(user_id).can_remove_queue
    }

    pub(super) fn remove_queue_at(&mut self, index: usize, actor_user_id: &str) -> Result<PartyQueueItem> {
        if index >= self.queue.len() {
            return Err(CoreError::Validation("Índice fuera de rango".to_string()));
        }
        let removed = self.queue.remove(index);
        if self.queue.is_empty() {
            self.playback.current_index = None;
            self.playback.is_playing = false;
            self.playback.position_secs = 0.0;
        } else if let Some(cur) = self.playback.current_index {
            if index < cur {
                self.playback.current_index = Some(cur - 1);
            } else if index == cur {
                self.playback.current_index = Some(cur.min(self.queue.len() - 1));
                self.playback.position_secs = 0.0;
            }
        }
        self.playback.updated_at_ms = Utc::now().timestamp_millis();
        self.playback.updated_by = actor_user_id.to_string();
        self.playback.version += 1;
        Ok(removed)
    }

    pub(super) fn wire_state(&self) -> WireRoomState {
        let mut participants = Vec::with_capacity(self.clients.len() + 1);
        participants.push(PartyParticipant {
            user_id: self.host_user.user_id.clone(),
            display_name: self.host_user.display_name.clone(),
            google_account_name: self.host_user.google_account_name.clone(),
            is_host: true,
            can_queue: true,
            can_seek: true,
            can_play_pause: true,
            can_remove_queue: true,
            joined_at: String::new(),
        });

        let mut guests: Vec<&ConnectedClient> = self.clients.values().collect();
        guests.sort_by(|a, b| a.joined_at.cmp(&b.joined_at));
        for client in guests {
            let perms = self.permissions_for(&client.user.user_id);
            participants.push(PartyParticipant {
                user_id: client.user.user_id.clone(),
                display_name: client.user.display_name.clone(),
                google_account_name: client.user.google_account_name.clone(),
                is_host: false,
                can_queue: self.can_user_queue(&client.user.user_id),
                can_seek: perms.can_seek,
                can_play_pause: perms.can_play_pause,
                can_remove_queue: perms.can_remove_queue,
                joined_at: client.joined_at.clone(),
            });
        }

        let mut allowed: Vec<String> = self.allowed_queue_user_ids.iter().cloned().collect();
        allowed.sort();

        WireRoomState {
            room_code: self.room_code.clone(),
            host_user_id: self.host_user.user_id.clone(),
            host_name: self.host_user.display_name.clone(),
            queue_policy: self.queue_policy,
            allowed_queue_user_ids: allowed,
            participants,
            queue: self.queue.clone(),
            playback: self.playback.clone(),
        }
    }

    pub(super) fn snapshot(&self) -> PartyRoomSnapshot {
        let wire = self.wire_state();
        let invite_url = if !self.public_ws_url.is_empty() {
            self.public_ws_url.clone()
        } else {
            self.local_ws_url.clone()
        };
        PartyRoomSnapshot {
            active: true,
            role: PartyRole::Host,
            connected: true,
            room_code: wire.room_code,
            host_user_id: wire.host_user_id.clone(),
            host_name: wire.host_name,
            bind_port: Some(self.bind_port),
            local_ws_url: self.local_ws_url.clone(),
            public_ws_url: self.public_ws_url.clone(),
            invite_url,
            tunnel_running: self.tunnel_running,
            tunnel_error: self.tunnel_error.clone(),
            relay_connected: self.relay_connected,
            relay_error: self.relay_error.clone(),
            room_access: self.room_access.clone(),
            queue_policy: wire.queue_policy,
            allowed_queue_user_ids: wire.allowed_queue_user_ids,
            can_self_queue: true,
            can_self_seek: true,
            can_self_play_pause: true,
            can_self_remove_queue: true,
            self_user_id: self.host_user.user_id.clone(),
            participants: wire.participants,
            queue: wire.queue,
            playback: wire.playback,
            last_error: String::new(),
        }
    }

    pub(super) fn broadcast_state(&self) {
        let msg = ServerMessage::StateSync {
            state: self.wire_state(),
        };
        for client in self.clients.values() {
            let _ = client.tx.send(msg.clone());
        }
    }

    pub(super) fn enqueue_item(
        &mut self,
        input: AddQueueItemInput,
        play_next: bool,
        added_by: PartyUserRef,
    ) -> Result<PartyQueueItem> {
        let url = input.url.trim().to_string();
        crate::player::validate_http_url(&url)?;
        let item = PartyQueueItem {
            id: Uuid::new_v4().to_string(),
            url: url.clone(),
            title: if input.title.trim().is_empty() {
                url
            } else {
                input.title.trim().to_string()
            },
            thumbnail: input.thumbnail.trim().to_string(),
            channel: input.channel.trim().to_string(),
            duration_text: input.duration_text.trim().to_string(),
            source_context: if input.source_context.trim().is_empty() {
                "search".to_string()
            } else {
                input.source_context.trim().to_string()
            },
            added_by,
            added_at: Utc::now().to_rfc3339(),
        };

        let was_empty = self.queue.is_empty() || self.playback.current_index.is_none();
        if play_next && !self.queue.is_empty() {
            let insert_at = self
                .playback
                .current_index
                .map(|i| (i + 1).min(self.queue.len()))
                .unwrap_or(self.queue.len());
            self.queue.insert(insert_at, item.clone());
        } else {
            self.queue.push(item.clone());
        }

        if was_empty {
            self.playback.current_index = Some(0);
            self.playback.position_secs = 0.0;
            self.playback.is_playing = true;
            self.playback.updated_at_ms = Utc::now().timestamp_millis();
        }
        self.playback.version += 1;
        Ok(item)
    }
}

impl GuestSessionState {
    pub(super) fn snapshot(&self) -> PartyRoomSnapshot {
        let self_participant = self
            .wire_state
            .participants
            .iter()
            .find(|p| p.user_id == self.self_user_id);

        let can_self_queue = self_participant
            .map(|p| p.can_queue)
            .unwrap_or_else(|| match self.wire_state.queue_policy {
                QueuePolicy::HostOnly => false,
                QueuePolicy::All => true,
                QueuePolicy::Selected => self
                    .wire_state
                    .allowed_queue_user_ids
                    .iter()
                    .any(|id| id == &self.self_user_id),
            });
        let can_self_seek = self_participant.map(|p| p.can_seek).unwrap_or(false);
        let can_self_play_pause = self_participant.map(|p| p.can_play_pause).unwrap_or(false);
        let can_self_remove_queue = self_participant
            .map(|p| p.can_remove_queue)
            .unwrap_or(false);

        PartyRoomSnapshot {
            active: true,
            role: PartyRole::Guest,
            connected: self.connected,
            room_code: if self.wire_state.room_code.is_empty() {
                self.room_code.clone()
            } else {
                self.wire_state.room_code.clone()
            },
            host_user_id: self.wire_state.host_user_id.clone(),
            host_name: self.wire_state.host_name.clone(),
            bind_port: None,
            local_ws_url: String::new(),
            public_ws_url: String::new(),
            invite_url: self.invite_url.clone(),
            tunnel_running: false,
            tunnel_error: String::new(),
            relay_connected: false,
            relay_error: String::new(),
            room_access: String::new(),
            queue_policy: self.wire_state.queue_policy,
            allowed_queue_user_ids: self.wire_state.allowed_queue_user_ids.clone(),
            can_self_queue,
            can_self_seek,
            can_self_play_pause,
            can_self_remove_queue,
            self_user_id: self.self_user_id.clone(),
            participants: self.wire_state.participants.clone(),
            queue: self.wire_state.queue.clone(),
            playback: self.wire_state.playback.clone(),
            last_error: self.last_error.clone(),
        }
    }
}
