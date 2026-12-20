//! The UI owns the active session. Resolution runs on Iced's Tokio executor.
use playzi_core::{
    config::ConfigStore,
    player::{
        PlayerManager,
        libmpv::{
            LibmpvConfig, LibmpvEngine, LibmpvEvent, discover_libmpv_library, loopback_proxy,
        },
    },
    state::StateStore,
    youtube::{
        extract_playlist_id_from_url, extract_seed_video_from_playlist_id, extract_video_id,
    },
};
use std::{collections::HashMap, path::PathBuf, sync::Arc};
use tokio::sync::OnceCell;

#[derive(Clone)]
pub struct Backend {
    root: PathBuf,
    service: Arc<OnceCell<(PlayerManager, loopback_proxy::ProxyHandle)>>,
}
#[derive(Clone)]
pub struct Ready {
    engine: Arc<LibmpvEngine>,
    primary: String,
    audio: Option<String>,
}
impl std::fmt::Debug for Ready {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Prepared media")
    }
}
impl Backend {
    pub fn new(root: PathBuf) -> Self {
        Self {
            root,
            service: Default::default(),
        }
    }
    pub async fn prepare(
        self,
        url: String,
        music: bool,
        quality: String,
        audio_lang: Option<String>,
    ) -> Result<Ready, String> {
        let playlist = extract_playlist_id_from_url(&url);
        let seed = extract_video_id(&url).or_else(|| {
            playlist
                .as_deref()
                .and_then(extract_seed_video_from_playlist_id)
        });
        let library = discover_libmpv_library(Some(&self.root.join("data")))
            .ok_or("Indica PLAYZI_LIBMPV_PATH para reproducir.")?;
        let (player, proxy) = self
            .service
            .get_or_try_init(|| async {
                let config = ConfigStore::load_from_root(&self.root);
                let player =
                    PlayerManager::new(StateStore::new(&config.snapshot().state_file), config);
                let proxy = loopback_proxy::start(player.clone())
                    .await
                    .map_err(|_| "No se pudo iniciar el proxy local.")?;
                Ok::<_, String>((player, proxy))
            })
            .await?;
        let id = if let Some(id) = seed {
            id
        } else if let Some(list) = playlist {
            let playlist_url = format!("https://www.youtube.com/playlist?list={list}");
            player
                .resolve_playlist(&playlist_url, Some(1))
                .await
                .ok()
                .and_then(|items| {
                    items
                        .into_iter()
                        .find_map(|item| extract_video_id(&item.url))
                })
                .ok_or("No se encontró una pista disponible en esta lista.")?
        } else {
            return Err("Selecciona una pista o un video de YouTube.".into());
        };
        let watch = format!("https://www.youtube.com/watch?v={id}");
        let info = player
            .resolve_stream_with_prefetch(
                &watch,
                Some(&quality),
                music,
                false,
                audio_lang.as_deref(),
                false,
            )
            .await
            .map_err(|_| "No se pudo resolver la pista. Comprueba tu conexión.")?;
        let source = |itag: &str| -> Result<String, String> {
            if itag.is_empty()
                || !itag.bytes().all(|c| c.is_ascii_digit())
                || player.resolve_yt_stream_entry(&id, itag).is_none()
            {
                return Err("El prototipo solo admite pistas DASH registradas.".into());
            }
            Ok(format!("{}&p8=1", proxy.yt_stream_url(&id, itag)))
        };
        let audio = source(
            &info
                .audio
                .as_ref()
                .ok_or("Audio DASH no disponible.")?
                .format_id,
        )?;
        let (primary, audio) = if music {
            (audio, None)
        } else {
            (
                source(
                    &info
                        .video
                        .as_ref()
                        .ok_or("Video DASH no disponible.")?
                        .format_id,
                )?,
                Some(audio),
            )
        };
        let cfg = LibmpvConfig {
            library_path: Some(library),
            audio_only: music,
            compact_video: !music,
            demuxer_max_bytes: "6MiB".into(),
            demuxer_max_back_bytes: "2MiB".into(),
            vo: "gpu-next".into(),
            keep_open: false,
            initial_volume: 0.,
            ..Default::default()
        };
        let engine = tokio::task::spawn_blocking(move || LibmpvEngine::new(&cfg))
            .await
            .map_err(|_| "Falló la inicialización.")?
            .map_err(|_| "No se pudo abrir libmpv.")?;
        // Never use the local stream URL as the video window title.
        engine
            .set_property_string("title", "Playzi · Video")
            .map_err(|_| "No se pudo configurar la ventana.")?;
        Ok(Ready {
            engine: Arc::new(engine),
            primary,
            audio,
        })
    }
}

pub struct Session {
    engine: Arc<LibmpvEngine>,
    pub position: f64,
    pub duration: f64,
    pub paused: bool,
}
impl Ready {
    pub fn play(self, volume: f64) -> Result<Session, String> {
        self.engine
            .set_volume(volume)
            .map_err(|_| "No se pudo fijar el volumen.")?;
        self.engine
            .load_url(&self.primary, self.audio.as_deref(), &HashMap::new())
            .map_err(|_| "No se pudo abrir la pista.")?;
        Ok(Session {
            engine: self.engine,
            position: 0.,
            duration: 0.,
            paused: false,
        })
    }
}
impl Session {
    pub fn pause(&mut self) {
        if self.engine.set_pause(!self.paused).is_ok() {
            self.paused = !self.paused
        }
    }
    pub fn seek(&self, seconds: f64) {
        let _ = self.engine.seek_absolute(seconds);
    }
    pub fn volume(&self, level: f64) {
        let _ = self.engine.set_volume(level);
    }
    pub fn poll(&mut self) -> Result<bool, String> {
        for _ in 0..32 {
            match self.engine.poll_event(0.) {
                LibmpvEvent::None => break,
                LibmpvEvent::EndFile { reason: 4, .. } => {
                    return Err("La fuente dejó de responder.".into());
                }
                LibmpvEvent::EndFile { .. } | LibmpvEvent::Shutdown => return Ok(false),
                _ => {}
            }
        }
        let snap = self.engine.snapshot();
        self.position = snap.position_secs;
        self.duration = snap.duration_secs;
        self.paused = snap.paused;
        Ok(true)
    }
}
impl Drop for Session {
    fn drop(&mut self) {
        let _ = self.engine.stop();
    }
}
