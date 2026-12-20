use super::LibmpvEngine;
use crate::{
    db::PlayziDb,
    diagnostics::EngineCapabilities,
    playback_session::DEFAULT_PROFILE_ID as PROFILE,
    player::advanced::{BANDS, OutputProfile, capture_png},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::path::Path;

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
pub enum Adjustment {
    Device { id: String },
    Audio { id: i64 },
    Subtitle { id: i64 },
    Caption { vtt: String, lang: String },
    Delay { subtitle: bool, steps: i32 },
    ResetDelay,
    Frame { back: bool },
    Screenshot { subtitles: bool, title: String },
    Equalizer { gains: [i8; 10] },
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::player::libmpv::{LibmpvConfig, LibmpvEvent};
    #[test]
    fn local_dll_playlist_handoff() {
        let Some(path) = std::env::var_os("PLAYZI_TEST_CLIP") else {
            return;
        };
        let dll = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../target/libmpv/libmpv-2.dll");
        if !dll.is_file() {
            return;
        }
        let m = LibmpvEngine::new(&LibmpvConfig {
            library_path: Some(dll),
            audio_only: true,
            initial_volume: 0.,
            ..Default::default()
        })
        .unwrap();
        m.set_property_string("ao", "null").unwrap();
        let path = path.to_str().unwrap();
        m.set_pause(true).unwrap();
        m.load_url(path, None, &Default::default()).unwrap();
        m.command(&["loadfile", path, "append"]).unwrap();
        m.command(&["playlist-clear"]).unwrap();
        assert_eq!(m.get_property_i64("playlist-count"), Some(1));
        m.command(&["loadfile", path, "append"]).unwrap();
        assert_eq!(m.get_property_i64("playlist-count"), Some(2));
        m.set_pause(false).unwrap();
        let until = std::time::Instant::now() + std::time::Duration::from_secs(10);
        let mut ended = None;
        while std::time::Instant::now() < until {
            match m.poll_event(0.1) {
                LibmpvEvent::EndFile { reason: 0, .. } => {
                    assert!(ended.is_none());
                    ended = Some(std::time::Instant::now());
                }
                LibmpvEvent::PlaybackRestart if ended.is_some() => {
                    eprintln!(
                        "EOF to PlaybackRestart on null output: {:?}",
                        ended.unwrap().elapsed()
                    );
                    assert_eq!(m.get_property_i64("playlist-pos"), Some(1));
                    m.command(&["playlist-clear"]).unwrap();
                    assert_eq!(m.get_property_i64("playlist-count"), Some(1));
                    return;
                }
                _ => {}
            }
        }
        panic!("missing playlist handoff");
    }

    #[test]
    fn local_dll_controls_and_seek() {
        let dll = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../target/libmpv/libmpv-2.dll");
        if !dll.is_file() {
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        let db = PlayziDb::open(dir.path().join("prefs.db")).unwrap();
        let m = LibmpvEngine::new(&LibmpvConfig {
            library_path: Some(dll),
            vo: "null".into(),
            hwdec: "no".into(),
            initial_volume: 0.,
            ..Default::default()
        })
        .unwrap();
        m.set_property_string("ao", "null").unwrap();
        m.set_pause(true).unwrap();
        let mut output = Output::new(&m, db, 0.);
        // Simulate the device disappearing without changing any system output.
        output.id = "missing-usb".into();
        output.volume(&m, 75.).unwrap();
        output.check_disconnect(&m);
        assert_eq!(output.id, "auto");
        assert_eq!(m.get_property_f64("volume"), Some(25.));
        assert_eq!(
            OutputProfile::read(&output.db, PROFILE, "missing-usb").volume,
            Some(75.)
        );
        output.volume(&m, 0.).unwrap();
        let panel = output.panel(&m, false);
        eprintln!(
            "Capabilities: {} devices: {}",
            panel["engineCapabilities"],
            panel["devices"].as_array().unwrap().len()
        );
        let mut adjust = |action| output.adjust(&m, false, action, dir.path()).unwrap();
        adjust(Adjustment::Delay {
            subtitle: false,
            steps: 1,
        });
        adjust(Adjustment::Delay {
            subtitle: true,
            steps: -1,
        });
        adjust(Adjustment::Equalizer { gains: [1; 10] });
        let Some(path) = std::env::var_os("PLAYZI_TEST_CLIP") else {
            return;
        };
        m.load_url(
            Path::new(&path).to_str().unwrap(),
            None,
            &Default::default(),
        )
        .unwrap();
        let ready = || {
            for _ in 0..120 {
                if matches!(m.poll_event(0.05), LibmpvEvent::PlaybackRestart) {
                    return;
                }
            }
            panic!("clip did not start")
        };
        ready();
        assert!(tracks(&m).iter().any(|v| v["kind"] == "audio"));
        adjust(Adjustment::Caption {
            vtt: "WEBVTT\n\n00:00:00.000 --> 00:00:03.000\nPlayzi\n".into(),
            lang: "es".into(),
        });
        assert!(tracks(&m).iter().any(|v| v["kind"] == "sub"));
        let list = tracks(&m);
        let id = |kind: &str| {
            list.iter().find(|t| t["kind"] == kind).unwrap()["id"]
                .as_i64()
                .unwrap()
        };
        adjust(Adjustment::Audio { id: id("audio") });
        adjust(Adjustment::Subtitle { id: 0 });
        adjust(Adjustment::Subtitle { id: id("sub") });
        m.seek_absolute(1.).unwrap();
        ready();
        assert_eq!(m.get_property_f64("audio-delay"), Some(0.05));
        assert_eq!(m.get_property_f64("sub-delay"), Some(-0.05));
        adjust(Adjustment::ResetDelay);
        for subtitles in [false, true] {
            let file = adjust(Adjustment::Screenshot {
                title: "A/B".into(),
                subtitles,
            })
            .unwrap();
            assert_eq!(&std::fs::read(file).unwrap()[..8], b"\x89PNG\r\n\x1a\n");
        }
        let before = m.snapshot().position_secs;
        for back in [false, true] {
            let start = m.snapshot().position_secs;
            adjust(Adjustment::Frame { back });
            let mut moved = false;
            for _ in 0..100 {
                let _ = m.poll_event(0.025);
                let snap = m.snapshot();
                if snap.paused
                    && if back {
                        snap.position_secs < start
                    } else {
                        snap.position_secs > start
                    }
                {
                    moved = true;
                    break;
                }
            }
            assert!(
                moved,
                "frame step did not move (back={back}, start={start})"
            );
        }
        assert!((m.snapshot().position_secs - before).abs() < 0.1);
    }
}

pub struct Output {
    db: PlayziDb,
    pub id: String,
    settings: OutputProfile,
    known: Vec<String>,
    pub notice: Option<String>,
}

fn devices(m: &LibmpvEngine) -> Vec<(String, String)> {
    let n = m
        .get_property_i64("audio-device-list/count")
        .unwrap_or(0)
        .clamp(0, 256);
    (0..n)
        .filter_map(|i| {
            let id = m.get_property_string(&format!("audio-device-list/{i}/name"))?;
            let label = m
                .get_property_string(&format!("audio-device-list/{i}/description"))
                .unwrap_or_else(|| id.clone());
            Some((id, label))
        })
        .collect()
}

fn tracks(m: &LibmpvEngine) -> Vec<Value> {
    let n = m
        .get_property_i64("track-list/count")
        .unwrap_or(0)
        .clamp(0, 512);
    (0..n).filter_map(|i|{
        let get=|key:&str|m.get_property_string(&format!("track-list/{i}/{key}"));
        let kind=get("type")?;
        if !matches!(kind.as_str(),"audio"|"sub"){return None}
        let id=m.get_property_i64(&format!("track-list/{i}/id"))?;
        Some(json!({"kind":kind,"id":id,"lang":get("lang"),"title":get("title"),"selected":m.get_property_bool(&format!("track-list/{i}/selected")).unwrap_or(false)}))
    }).collect()
}

fn err(e: impl std::fmt::Display) -> String {
    format!("El motor no pudo aplicar el cambio: {e}")
}

impl Output {
    pub fn new(m: &LibmpvEngine, db: PlayziDb, initial: f64) -> Self {
        let known: Vec<_> = devices(m).into_iter().map(|d| d.0).collect();
        let previous = db
            .get_kv_json(&format!("output-selected:{PROFILE}"))
            .ok()
            .flatten()
            .and_then(|s| serde_json::from_str::<String>(&s).ok())
            .unwrap_or_else(|| "auto".into());
        let unavailable = previous != "auto"
            && (!known.contains(&previous)
                || m.set_property_string("audio-device", &previous).is_err());
        let id = if unavailable { "auto".into() } else { previous };
        let settings = OutputProfile::read(&db, PROFILE, &id);
        let volume = settings.safe_volume(initial, unavailable);
        let _ = m.set_volume(volume);
        let mut notice = unavailable.then(|| "Salida desconectada. Volumen limitado.".to_string());
        if settings.eq != [0; 10] && m.set_property_string("af", &settings.filters()).is_err() {
            notice = Some("Ecualizador no disponible en este motor".into());
        }
        Self {
            db,
            id,
            settings,
            known,
            notice,
        }
    }

    pub fn volume(&mut self, m: &LibmpvEngine, value: f64) -> Result<(), String> {
        let v = value.clamp(0., 100.);
        m.set_volume(v).map_err(err)?;
        self.settings.volume = Some(v);
        self.settings.save(&self.db, PROFILE, &self.id)
    }

    fn switch(&mut self, m: &LibmpvEngine, id: String, disconnected: bool) -> Result<(), String> {
        if id != "auto" && !devices(m).iter().any(|d| d.0 == id) {
            return Err("Salida no disponible".into());
        }
        let position = m.get_property_f64("time-pos");
        let old = m.get_property_f64("volume").unwrap_or(0.);
        let settings = OutputProfile::read(&self.db, PROFILE, &id);
        let volume = settings.safe_volume(old, disconnected);
        m.set_volume(0.).map_err(err)?;
        if let Err(e) = m.set_property_string("audio-device", &id) {
            let _ = m.set_volume(if disconnected { 0. } else { old });
            return Err(err(e));
        }
        self.notice = if disconnected {
            Some("Salida desconectada. Volumen limitado.".into())
        } else if settings.volume.is_some_and(|v| v > volume) {
            Some("Volumen limitado al nivel anterior. Puedes subirlo manualmente.".into())
        } else {
            None
        };
        if m.set_property_string("af", &settings.filters()).is_err() {
            let _ = m.set_property_string("af", "");
            self.notice = Some("No se pudo restaurar el ecualizador.".into());
        }
        if let (Some(before), Some(after)) = (position, m.get_property_f64("time-pos")) {
            if before > 1. && after < 0.1 {
                let _ = m.seek_absolute(before);
            }
        }
        self.id = id;
        self.settings = settings;
        m.set_volume(volume).map_err(err)?;
        if disconnected {
            // A subsequent audio/video engine recreation must not restore a louder gain.
            self.settings.volume = Some(volume);
            self.settings.save(&self.db, PROFILE, &self.id)?;
        }
        self.db
            .set_kv_json(
                &format!("output-selected:{PROFILE}"),
                &json!(self.id).to_string(),
            )
            .map_err(err)
    }

    pub fn check_disconnect(&mut self, m: &LibmpvEngine) {
        let now: Vec<_> = devices(m).into_iter().map(|d| d.0).collect();
        let lost = if self.id == "auto" {
            self.known.iter().any(|id| !now.contains(id))
        } else {
            !now.contains(&self.id)
        };
        self.known = now;
        if lost && self.switch(m, "auto".into(), true).is_err() {
            let _ = m.set_volume(0.);
            self.notice = Some("Salida desconectada. Audio silenciado.".into());
        }
    }

    pub fn capabilities(&self, m: &LibmpvEngine, audio_only: bool) -> EngineCapabilities {
        let mut caps = EngineCapabilities::for_session("libmpv", audio_only);
        caps.audio_device_selection = m
            .get_property_i64("audio-device-list/count")
            .is_some_and(|n| n > 0);
        caps.av_sync_offset = m.get_property_f64("audio-delay").is_some();
        caps.per_device_eq = m.get_property_string("af").is_some();
        caps.screenshot &= m.get_property_string("screenshot-format").as_deref() == Some("png");
        caps.gapless &= m.get_property_string("gapless-audio").is_some();
        caps
    }

    pub fn panel(&self, m: &LibmpvEngine, audio_only: bool) -> Value {
        json!({"engineCapabilities":self.capabilities(m,audio_only),"devices":devices(m),"device":self.id,
            "tracks":tracks(m),"paused":m.get_property_bool("pause"),"volume":m.get_property_f64("volume"),
            "audioDelay":m.get_property_f64("audio-delay"),"subDelay":m.get_property_f64("sub-delay"),
            "notice":self.notice,"bands":BANDS,"eq":self.settings.eq})
    }

    pub fn adjust(
        &mut self,
        m: &LibmpvEngine,
        audio_only: bool,
        action: Adjustment,
        dir: &Path,
    ) -> Result<Option<String>, String> {
        use Adjustment::*;
        self.notice = None;
        match action {
            Device { id } => self.switch(m, id, false)?,
            Equalizer { gains } => {
                if gains.iter().any(|g| !(-12..=12).contains(g)) {
                    return Err("Ganancia fuera de rango".into());
                }
                let mut next = self.settings.clone();
                next.eq = gains;
                m.set_property_string("af", &next.filters()).map_err(err)?;
                self.settings = next;
                self.settings.save(&self.db, PROFILE, &self.id)?;
            }
            Audio { id } | Subtitle { id } => {
                let sub = matches!(action, Subtitle { .. });
                let kind = if sub { "sub" } else { "audio" };
                if !(sub && id == 0)
                    && !tracks(m).iter().any(|t| t["kind"] == kind && t["id"] == id)
                {
                    return Err("Pista no disponible".into());
                }
                let value = if sub && id == 0 {
                    "no".to_string()
                } else {
                    id.to_string()
                };
                m.set_property_string(if sub { "sid" } else { "aid" }, &value)
                    .map_err(err)?;
            }
            Caption { vtt, lang } => {
                if audio_only
                    || !vtt.trim_start_matches('\u{feff}').starts_with("WEBVTT")
                    || vtt.len() > 4 * 1024 * 1024
                    || lang.len() > 40
                {
                    return Err("Subtítulos no compatibles".into());
                }
                m.command(&[
                    "sub-add",
                    &format!("memory://{vtt}"),
                    "select",
                    "Playzi",
                    &lang,
                ])
                .map_err(err)?;
            }
            Delay { subtitle, steps } => {
                if !matches!(steps, -1 | 1) {
                    return Err("Paso no válido".into());
                }
                let key = if subtitle { "sub-delay" } else { "audio-delay" };
                let old = m
                    .get_property_f64(key)
                    .ok_or("Sincronización no disponible")?;
                let next = ((old * 20.).round() + steps as f64).clamp(-600., 600.) / 20.;
                m.set_property_f64(key, next).map_err(err)?;
            }
            ResetDelay => {
                m.set_property_f64("audio-delay", 0.).map_err(err)?;
                if !audio_only && m.get_property_f64("sub-delay").is_some() {
                    m.set_property_f64("sub-delay", 0.).map_err(err)?;
                }
            }
            Frame { back } => {
                if audio_only || m.get_property_bool("pause") != Some(true) {
                    return Err("Pausa el video para avanzar por cuadros".into());
                }
                m.command(&[if back {
                    "frame-back-step"
                } else {
                    "frame-step"
                }])
                .map_err(err)?;
            }
            Screenshot { subtitles, title } => {
                if !self.capabilities(m, audio_only).screenshot {
                    return Err("Captura PNG no disponible".into());
                }
                let file = capture_png(dir, &title, |path| {
                    m.command(&[
                        "screenshot-to-file",
                        path.to_str().ok_or("Ruta no válida")?,
                        if subtitles { "subtitles" } else { "video" },
                    ])
                    .map_err(err)
                })?;
                return Ok(Some(file.to_string_lossy().into_owned()));
            }
        }
        Ok(None)
    }
}
