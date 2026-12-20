use super::*;
use playzi_core::{playback_session::NextAudio, youtube::extract_video_id};

pub(super) struct Prepared {
    reservation: NextAudio,
    info: Value,
    source: String,
}

impl ActiveSession {
    pub(super) fn cancel_prepared(&mut self) {
        self.preload_epoch = self.preload_epoch.wrapping_add(1);
        if self.prepared.take().is_some() {
            let _ = self.engine.command(&["playlist-clear"]);
        }
    }

    pub(super) fn adopt(
        &mut self,
        runtime: &AppRuntime,
        req: &LibmpvLoadRequest,
        generation: u64,
    ) -> Option<Value> {
        let pending = self.prepared.as_ref()?;
        if !req.audio_only
            || req.force_refresh
            || req.resume_paused
            || req.resume_time.unwrap_or_default() > 0.
            || pending.reservation.url != req.url
            || !pending.reservation.selected(&runtime.session.snapshot())
            || self.engine.get_property_string("path").as_deref() != Some(&pending.source)
            || self.engine.get_property_bool("idle-active") != Some(false)
        {
            return None;
        }
        let prepared = self.prepared.take()?;
        self.generation = generation;
        // Drop played items. The new item is already playing on this audio output.
        let _ = self.engine.command(&["playlist-clear"]);
        let caps = self.output.lock().ok()?.capabilities(&self.engine, true);
        Some(
            json!({"info":prepared.info,"libmpv":{"active":true,"audioOnly":true,
            "generation":generation,"mode":"gapless","engineCapabilities":caps}}),
        )
    }
}

impl LibmpvHost {
    pub fn invalidate_preload(&self) {
        if let Some(s) = self.inner.lock().unwrap().session.as_mut() {
            s.cancel_prepared();
        }
    }

    /// Resolve just one entry. Only bound loopback audio streams can be appended:
    /// no per-file headers, expiring upstream URLs or untrusted playlist paths.
    pub async fn prepare_audio(&self, runtime: &AppRuntime, body: &Value) -> Result<Value, String> {
        let skip = || Ok(json!({"prepared":false}));
        let cfg = runtime.config.snapshot();
        if cfg.crossfade_secs != 0
            || cfg.queue_prefetch_count == 0
            || runtime.party.status().await.active
        {
            return skip();
        }
        let generation = body["generation"].as_u64().ok_or("Falta la sesión")?;
        let current = body["current"].as_str().unwrap_or_default();
        let next = body["next"].as_str().unwrap_or_default();
        let Some(reservation) = NextAudio::reserve(&runtime.session.snapshot(), current, next)
        else {
            return skip();
        };
        let Some(vid) = extract_video_id(next) else {
            return skip();
        };
        let (proxy, epoch) = {
            let guard = self.inner.lock().unwrap();
            let Some(s) = guard.session.as_ref() else {
                return skip();
            };
            if !s.audio_only
                || s.generation != generation
                || s.prepared.is_some()
                || guard.load_generation != generation
            {
                return skip();
            }
            let Some(proxy) = guard.proxy.clone() else {
                return skip();
            };
            (proxy, s.preload_epoch)
        };
        let info = runtime
            .player
            .resolve_stream_with_prefetch(
                next,
                Some("audio"),
                true,
                false,
                body["audioLang"].as_str(),
                true,
            )
            .await
            .map_err(|e| e.to_string())?;
        let Some(audio) = info.audio.as_ref() else {
            return skip();
        };
        let itag = &audio.format_id;
        if itag.is_empty()
            || !itag.bytes().all(|c| c.is_ascii_digit())
            || is_hls_url(&audio.url)
            || runtime.player.resolve_yt_stream_entry(&vid, itag).is_none()
            || runtime.party.status().await.active
        {
            return skip();
        }
        let source = proxy.yt_stream_url(&vid, itag);
        let mut guard = self.inner.lock().unwrap();
        if guard.load_generation != generation
            || runtime.session.snapshot().revision != reservation.revision
        {
            return skip();
        }
        let Some(s) = guard.session.as_mut() else {
            return skip();
        };
        if s.preload_epoch != epoch
            || s.prepared.is_some()
            || s.engine.get_property_bool("idle-active") != Some(false)
            || s.engine.get_property_i64("playlist-count") != Some(1)
        {
            return skip();
        }
        let _ = s.engine.set_property_string("prefetch-playlist", "yes");
        s.engine
            .command(&["loadfile", &source, "append"])
            .map_err(|e| e.to_string())?;
        s.prepared = Some(Prepared {
            reservation,
            info: json!(info),
            source,
        });
        Ok(json!({"prepared":true}))
    }
}
