mod activity_server;
mod audio;
mod commands;
mod config;
mod hub_bridge;
mod panel;
mod rooms;
mod state;

use std::sync::Arc;

use anyhow::Result;
use serenity::all::{ClientBuilder, FullEvent, GatewayIntents, GuildId, Interaction};
use songbird::SerenityInit;
use tracing::{error, info};

use crate::config::BotConfig;
use crate::state::BotState;

#[tokio::main]
async fn main() -> Result<()> {
    let filter = std::env::var("DISCORD_BOT_LOG").unwrap_or_else(|_| "info,playzi_discord_bot=debug".into());
    tracing_subscriber::fmt().with_env_filter(filter).init();

    let bot_config = BotConfig::load()?;
    bot_config.activate_venv_path();
    if let Some(venv_bin) = &bot_config.venv_bin_dir {
        info!("Usando dependencias del .venv: {}", venv_bin.display());
    }
    info!("FFmpeg resuelto: {}", bot_config.ffmpeg_path);
    info!("yt-dlp resuelto: {}", bot_config.ytdlp_path);

    let token = bot_config.token.clone();
    let dev_guild_id = bot_config.dev_guild_id;

    let bot_state = Arc::new(BotState::new(bot_config)?);

    let all_commands = vec![
        commands::setup(),
        commands::sala(),
        commands::join(),
        commands::play(),
        commands::pause(),
        commands::skip(),
        commands::seek(),
        commands::stop(),
        commands::queue(),
        commands::shuffle(),
        commands::repeat(),
        commands::lyrics(),
        commands::vincular(),
        commands::watchparty(),
        commands::activity(),
        commands::video_calidad(),
    ];

    let state_for_setup = bot_state.clone();
    let framework = poise::Framework::builder()
        .options(poise::FrameworkOptions {
            commands: all_commands,
            event_handler: |ctx, event, _framework, data| {
                Box::pin(async move {
                    match event {
                        FullEvent::VoiceStateUpdate { old, new } => {
                            rooms::handle_voice_state_update(ctx, data, old.as_ref(), new).await;
                        }
                        FullEvent::InteractionCreate {
                            interaction: Interaction::Component(comp),
                        } => {
                            panel::handle_component_interaction(ctx, data, comp).await;
                        }
                        _ => {}
                    }
                    Ok(())
                })
            },
            on_error: |err| {
                Box::pin(async move {
                    match err {
                        poise::FrameworkError::Command { error, ctx, .. } => {
                            error!(
                                "Poise command error in `/{}`: {error:#}",
                                ctx.command().qualified_name
                            );
                            let _ = ctx
                                .send(
                                    poise::CreateReply::default()
                                        .content(format!("❌ {error:#}"))
                                        .ephemeral(true),
                                )
                                .await;
                        }
                        other => {
                            error!("Poise framework error: {other}");
                        }
                    }
                })
            },
            ..Default::default()
        })
        .setup(move |ctx, ready, framework| {
            Box::pin(async move {
                info!(
                    "Playzi Discord Bot conectado como {} ({})",
                    ready.user.name, ready.user.id
                );
                state_for_setup.set_serenity_ctx(ctx.clone()).await;
                activity_server::spawn_activity_server(state_for_setup.clone());
                if let Some(gid) = dev_guild_id {
                    poise::builtins::register_in_guild(
                        ctx,
                        &framework.options().commands,
                        GuildId::new(gid),
                    )
                    .await?;
                    info!("Slash commands registrados instantáneamente en guild {gid}");
                } else {
                    poise::builtins::register_globally(ctx, &framework.options().commands).await?;
                    info!("Slash commands registrados globalmente");
                }
                Ok(state_for_setup)
            })
        })
        .build();

    // Non-privileged intents only: we use slash commands, voice states, and guild metadata.
    let intents = GatewayIntents::GUILDS | GatewayIntents::GUILD_VOICE_STATES;

    let mut client = ClientBuilder::new(token, intents)
        .framework(framework)
        .register_songbird()
        .await?;

    let shard_manager = client.shard_manager.clone();
    tokio::spawn(async move {
        if tokio::signal::ctrl_c().await.is_ok() {
            info!("Apagando Playzi Discord Bot...");
            shard_manager.shutdown_all().await;
        }
    });

    client.start().await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use playzi_core::sponsorblock::SponsorSegment;
    use serenity::all::{ChannelId, UserId};
    use tempfile::TempDir;

    use crate::audio::adjust_seek_past_segment;
    use crate::config::{
        GuildConfigStore, parse_dotenv_str, resolve_activity_bridge_url, resolve_ffmpeg_path,
    };
    use crate::state::{
        GuildSession, QueuedTrack, RepeatMode, RoomControlMode, VideoQuality, parse_timestamp_secs,
        vote_skip_threshold,
    };

    fn dummy_track(title: &str, user_id: u64) -> QueuedTrack {
        QueuedTrack {
            video_id: Some("dQw4w9WgXcQ".into()),
            url: format!("https://www.youtube.com/watch?v={title}"),
            title: title.to_string(),
            channel: "Channel".to_string(),
            duration_secs: Some(180),
            duration_text: "3:00".to_string(),
            thumbnail: None,
            requested_by: UserId::new(user_id),
            requested_by_name: format!("User{user_id}"),
        }
    }

    #[test]
    fn round_robin_fair_queue_interleaves_requesters() {
        let mut session = GuildSession::new(
            ChannelId::new(1),
            UserId::new(10),
            true,
            RoomControlMode::Open,
        );
        session.enqueue(dummy_track("A1", 10));
        session.enqueue(dummy_track("A2", 10));
        session.enqueue(dummy_track("A3", 10));
        let pos_b1 = session.enqueue(dummy_track("B1", 20));
        assert_eq!(pos_b1, 2);

        let titles: Vec<&str> = session.queue.iter().map(|t| t.title.as_str()).collect();
        assert_eq!(titles, vec!["A1", "B1", "A2", "A3"]);
    }

    #[test]
    fn repeat_modes_and_permissions() {
        let mut session = GuildSession::new(
            ChannelId::new(1),
            UserId::new(10),
            true,
            RoomControlMode::DjOnly,
        );
        assert!(session.can_control(UserId::new(10), false));
        assert!(!session.can_control(UserId::new(20), false));
        assert!(session.can_control(UserId::new(20), true));

        session.current = Some(dummy_track("Now", 10));
        session.repeat_mode = RepeatMode::Track;
        assert_eq!(
            session.pop_next_track(true).map(|t| t.title),
            Some("Now".to_string())
        );

        session.repeat_mode = RepeatMode::Queue;
        session.enqueue(dummy_track("Next", 20));
        assert_eq!(
            session.pop_next_track(true).map(|t| t.title),
            Some("Next".to_string())
        );
        assert_eq!(
            session.queue.back().map(|t| t.title.as_str()),
            Some("Now")
        );
    }

    #[test]
    fn parse_timestamps_and_vote_thresholds() {
        assert_eq!(parse_timestamp_secs("90"), Some(90.0));
        assert_eq!(parse_timestamp_secs("1:30"), Some(90.0));
        assert_eq!(parse_timestamp_secs("1:02:15"), Some(3735.0));
        assert_eq!(parse_timestamp_secs("invalid"), None);
        assert_eq!(parse_timestamp_secs("-5"), None);

        assert_eq!(vote_skip_threshold(0), 1);
        assert_eq!(vote_skip_threshold(1), 1);
        assert_eq!(vote_skip_threshold(2), 2);
        assert_eq!(vote_skip_threshold(3), 2);
        assert_eq!(vote_skip_threshold(4), 3);
    }

    #[test]
    fn sponsorblock_seek_skips_overlapping_segments() {
        let segs = vec![
            SponsorSegment {
                uuid: "1".into(),
                category: "intro".into(),
                start_secs: 0.0,
                end_secs: 12.0,
                action_type: "skip".into(),
            },
            SponsorSegment {
                uuid: "2".into(),
                category: "sponsor".into(),
                start_secs: 12.0,
                end_secs: 30.0,
                action_type: "skip".into(),
            },
        ];
        assert_eq!(adjust_seek_past_segment(0.0, &segs), 30.0);
        assert_eq!(adjust_seek_past_segment(45.0, &segs), 45.0);
    }

    #[test]
    fn guild_config_store_persists_roundtrip() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("guilds.json");
        let store = GuildConfigStore::load(&path);
        store
            .update(12345, |cfg| {
                cfg.category_id = Some(999);
                cfg.lobby_channel_id = Some(888);
                cfg.sponsorblock_enabled = false;
                cfg.default_mode = RoomControlMode::VoteSkip;
            })
            .unwrap();

        let reloaded = GuildConfigStore::load(&path).get(12345);
        assert_eq!(reloaded.category_id, Some(999));
        assert_eq!(reloaded.lobby_channel_id, Some(888));
        assert!(!reloaded.sponsorblock_enabled);
        assert_eq!(reloaded.default_mode, RoomControlMode::VoteSkip);
    }

    #[test]
    fn dotenv_parser_tolerates_unquoted_windows_paths() {
        let sample = "\u{feff}APP_HOST=127.0.0.1\r\nVLC_PATH=C:\\Program Files\\VideoLAN\\VLC\\vlc.exe\r\n# comment\r\nDISCORD_BOT_TOKEN=abc.def.ghi\r\nDISCORD_BOT_GUILD_ID=\"123456789\"\r\n";
        let map = parse_dotenv_str(sample);
        assert_eq!(
            map.get("VLC_PATH").map(String::as_str),
            Some("C:\\Program Files\\VideoLAN\\VLC\\vlc.exe")
        );
        assert_eq!(
            map.get("DISCORD_BOT_TOKEN").map(String::as_str),
            Some("abc.def.ghi")
        );
        assert_eq!(
            map.get("DISCORD_BOT_GUILD_ID").map(String::as_str),
            Some("123456789")
        );
    }

    #[test]
    fn ffmpeg_resolution_prefers_venv_and_ignores_missing_configured_path() {
        let dir = TempDir::new().unwrap();
        let venv_bin = dir.path().join("Scripts");
        std::fs::create_dir_all(&venv_bin).unwrap();
        let exe_name = if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" };
        let fake_ffmpeg = venv_bin.join(exe_name);
        std::fs::write(&fake_ffmpeg, b"").unwrap();

        // Even with a stale configured path, venv binary wins
        let resolved = resolve_ffmpeg_path(
            Some(&venv_bin),
            Some("C:\\nonexistent\\chocolatey\\bin\\ffmpeg.exe"),
            dir.path(),
        );
        assert_eq!(resolved, fake_ffmpeg.to_string_lossy());

        // Without venv, stale configured path is ignored instead of returned verbatim
        let fallback = resolve_ffmpeg_path(
            None,
            Some("C:\\nonexistent\\chocolatey\\bin\\ffmpeg.exe"),
            dir.path(),
        );
        assert_ne!(fallback, "C:\\nonexistent\\chocolatey\\bin\\ffmpeg.exe");
    }

    #[test]
    fn activity_bridge_url_rejects_hex_secret_and_falls_back_to_social_hub() {
        let resolved = resolve_activity_bridge_url(
            Some("e94431149779a5b60e721e793eb3d3b78153589e37fc13b2114a586f1c3d2e50"),
            None,
            Some("https://playzi-vercel-hub.vercel.app"),
        );
        assert_eq!(
            resolved.as_deref(),
            Some("https://playzi-vercel-hub.vercel.app")
        );

        let local = resolve_activity_bridge_url(Some("http://localhost:8770"), None, None);
        assert_eq!(local.as_deref(), Some("http://localhost:8770"));
    }

    #[test]
    fn video_quality_defaults_to_720p_and_detects_lower_fallbacks() {
        assert_eq!(VideoQuality::default(), VideoQuality::P720);
        assert_eq!(VideoQuality::from_key("720p"), Some(VideoQuality::P720));
        assert_eq!(VideoQuality::from_key("1080p"), Some(VideoQuality::P1080));
        assert_eq!(VideoQuality::from_key("1440p"), Some(VideoQuality::P1440));
        assert_eq!(VideoQuality::from_key("4k"), Some(VideoQuality::P2160));
        assert_eq!(VideoQuality::from_key("superior"), Some(VideoQuality::P2160));
        assert_eq!(VideoQuality::from_key("invalid"), None);

        // Meeting requested tier produces no fallback notice
        assert_eq!(VideoQuality::P720.fallback_notice(Some(720)), None);
        assert_eq!(VideoQuality::P1080.fallback_notice(Some(1080)), None);
        assert_eq!(VideoQuality::P1440.fallback_notice(Some(1440)), None);
        assert_eq!(VideoQuality::P2160.fallback_notice(Some(2160)), None);

        // Lower resolved height produces a clear Spanish fallback notice
        let msg_1080 = VideoQuality::P1080.fallback_notice(Some(720)).unwrap();
        assert!(msg_1080.contains("1080p"));
        assert!(msg_1080.contains("720p"));

        let msg_4k = VideoQuality::P2160.fallback_notice(Some(1080)).unwrap();
        assert!(msg_4k.contains("4K"));
        assert!(msg_4k.contains("1080p"));

        // Persists in GuildConfigStore alongside existing fields
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("guilds-video.json");
        let store = GuildConfigStore::load(&path);
        assert_eq!(store.get(42).video_quality, VideoQuality::P720);
        store
            .update(42, |cfg| cfg.video_quality = VideoQuality::P1080)
            .unwrap();
        assert_eq!(
            GuildConfigStore::load(&path).get(42).video_quality,
            VideoQuality::P1080
        );
    }
}
