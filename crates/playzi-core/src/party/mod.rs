use std::collections::{HashMap, HashSet};
use std::net::{IpAddr, SocketAddr, UdpSocket};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use chrono::Utc;
use futures_util::{SinkExt, StreamExt};
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::net::TcpListener;
use tokio::process::{Child, Command};
use tokio::sync::{RwLock, broadcast, mpsc, watch};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use url::Url;
use uuid::Uuid;

use crate::config::ConfigStore;
use crate::error::{CoreError, Result};
use crate::social::{build_relay_ws_url, detect_http_hub, normalize_hub_http_base};
use crate::state::{FriendRecord, StateStore, UserProfile};


mod manager;
mod network;
mod session;
mod types;
#[cfg(test)]
mod tests;

use self::network::*;
use self::types::*;

pub use self::network::{detect_lan_ip, is_private_lan_ws_url, parse_invite_input};
pub use self::types::{
    AddQueueItemInput, DEFAULT_PARTY_PORT, FriendUpsertRequest,
    ParticipantPermissions, ParticipantPermissionsUpdateRequest, PartyEvent, PartyManager,
    PartyParticipant, PartyPlaybackState, PartyQueueItem, PartyRole, PartyRoomSnapshot,
    PartyUserRef, PlaybackSyncUpdate, PolicyUpdateRequest, ProfileUpdateRequest, QueuePolicy,
    StartHostRequest, JoinSessionRequest, WireRoomState,
};

// ── Profile & Friends Persistence ───────────────────────────────────────────

fn generate_user_id() -> String {
    let raw = Uuid::new_v4().simple().to_string().to_uppercase();
    format!("PZ-{}-{}", &raw[0..4], &raw[4..8])
}

fn generate_room_code() -> String {
    let bytes = *Uuid::new_v4().as_bytes();
    (0..6)
        .map(|i| {
            let idx = (bytes[i] as usize) % ROOM_CODE_ALPHABET.len();
            ROOM_CODE_ALPHABET[idx] as char
        })
        .collect()
}

pub fn generate_secret_token() -> String {
    format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple())
}

pub fn ensure_user_profile(store: &StateStore) -> Result<UserProfile> {
    store.update(|s| {
        if s.user_profile.user_id.trim().is_empty() {
            s.user_profile.user_id = generate_user_id();
        }
        if s.user_profile.auth_token.trim().is_empty() {
            s.user_profile.auth_token = generate_secret_token();
        }
        let google_name = s.music_account_name.trim().to_string();
        if !google_name.is_empty() && s.user_profile.google_account_name != google_name {
            s.user_profile.google_account_name = google_name.clone();
        }
        if s.user_profile.display_name.trim().is_empty() {
            if !s.user_profile.google_account_name.is_empty() {
                s.user_profile.display_name = s.user_profile.google_account_name.clone();
            } else {
                let suffix = s
                    .user_profile
                    .user_id
                    .chars()
                    .rev()
                    .take(4)
                    .collect::<String>()
                    .chars()
                    .rev()
                    .collect::<String>();
                s.user_profile.display_name = format!("Usuario-{suffix}");
            }
        }
        Ok(s.user_profile.clone())
    })
}

pub fn update_user_profile(store: &StateStore, req: ProfileUpdateRequest) -> Result<UserProfile> {
    let name = req.display_name.trim().to_string();
    if name.is_empty() {
        return Err(CoreError::Validation(
            "El nombre visible no puede estar vacío".to_string(),
        ));
    }
    ensure_user_profile(store)?;
    store.update(|s| {
        s.user_profile.display_name = name.chars().take(48).collect();
        if !s.music_account_name.trim().is_empty() {
            s.user_profile.google_account_name = s.music_account_name.trim().to_string();
        }
        Ok(s.user_profile.clone())
    })
}

pub fn list_friends(store: &StateStore) -> Result<Vec<FriendRecord>> {
    let s = store.read()?;
    Ok(s.friends)
}

pub fn upsert_friend(store: &StateStore, req: FriendUpsertRequest) -> Result<Vec<FriendRecord>> {
    let user_id = req.user_id.trim().to_string();
    if user_id.is_empty() {
        return Err(CoreError::Validation(
            "El ID del amigo es obligatorio".to_string(),
        ));
    }
    let display_name = if req.display_name.trim().is_empty() {
        user_id.clone()
    } else {
        req.display_name.trim().chars().take(48).collect()
    };
    let google_name = req.google_account_name.unwrap_or_default().trim().to_string();
    let note: String = req.note.unwrap_or_default().trim().chars().take(120).collect();

    store.update(|s| {
        if let Some(existing) = s
            .friends
            .iter_mut()
            .find(|f| f.user_id.eq_ignore_ascii_case(&user_id))
        {
            existing.display_name = display_name;
            if !google_name.is_empty() {
                existing.google_account_name = google_name;
            }
            if !note.is_empty() {
                existing.note = note;
            }
            if let Some(allow) = req.default_allow_queue {
                existing.default_allow_queue = allow;
            }
        } else {
            s.friends.push(FriendRecord {
                user_id,
                display_name,
                google_account_name: google_name,
                note,
                default_allow_queue: req.default_allow_queue.unwrap_or(true),
                added_at: Utc::now().to_rfc3339(),
            });
        }
        Ok(s.friends.clone())
    })
}

pub fn remove_friend(store: &StateStore, user_id: &str) -> Result<Vec<FriendRecord>> {
    let target = user_id.trim();
    store.update(|s| {
        s.friends
            .retain(|f| !f.user_id.eq_ignore_ascii_case(target));
        Ok(s.friends.clone())
    })
}
