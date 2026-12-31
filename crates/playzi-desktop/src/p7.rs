//! P7: bounded DASH reader and PCM queue. No network work on the CPAL callback.
use crate::libmpv_host::{
    LibmpvControlCommand as Cmd, LibmpvLoadRequest, LibmpvStatePayload as State, diag_log,
};
use rodio::{Decoder, OutputStreamBuilder, Sink, Source, buffer::SamplesBuffer};
use std::{
    collections::VecDeque,
    io::{self, Read, Seek, SeekFrom},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter};

const BLOCK: u64 = 256 * 1024;
struct Reader {
    url: String,
    client: reqwest::Client,
    start: u64,
    pos: u64,
    len: u64,
    data: Vec<u8>,
    failed: Arc<AtomicBool>,
    cancelled: Arc<AtomicBool>,
}
fn parse_range(value: &str, pos: u64) -> io::Result<(u64, u64)> {
    let bad = || io::Error::other("invalid DASH range");
    let (span, len) = value
        .strip_prefix("bytes ")
        .and_then(|v| v.split_once('/'))
        .ok_or_else(bad)?;
    let (a, b) = span.split_once('-').ok_or_else(bad)?;
    let num = |s: &str| s.parse::<u64>().map_err(|_| bad());
    let (a, b, len) = (num(a)?, num(b)?, num(len)?);
    if a != pos || b < a || b >= len || b - a >= BLOCK {
        return Err(bad());
    }
    Ok((len, b - a + 1))
}
impl Reader {
    async fn fill(&mut self) -> io::Result<()> {
        let err = || io::Error::other("DASH request failed");
        let mut response = self
            .client
            .get(&self.url)
            .header(
                "Range",
                format!("bytes={}-{}", self.pos, self.pos.saturating_add(BLOCK - 1)),
            )
            .send()
            .await
            .map_err(|e| io::Error::other(e.without_url()))?;
        if response.status() != 206 {
            return Err(io::Error::other(format!(
                "DASH status {}",
                response.status()
            )));
        }
        let (len, size) = parse_range(
            response
                .headers()
                .get("content-range")
                .and_then(|v| v.to_str().ok())
                .ok_or_else(err)?,
            self.pos,
        )?;
        if self.len != 0 && self.len != len {
            return Err(err());
        }
        self.data.clear();
        while let Some(chunk) = response.chunk().await.map_err(|_| err())? {
            if self.data.len() + chunk.len() > size as usize {
                return Err(err());
            }
            self.data.extend_from_slice(&chunk);
        }
        if self.data.len() != size as usize {
            return Err(err());
        }
        self.len = len;
        self.start = self.pos;
        Ok(())
    }
}
impl Read for Reader {
    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
        if self.pos >= self.len || out.is_empty() {
            return Ok(0);
        }
        if self.cancelled.load(Ordering::Acquire) {
            return Err(io::Error::other("cancelled"));
        }
        if self.pos < self.start || self.pos - self.start >= self.data.len() as u64 {
            if let Err(e) = tauri::async_runtime::block_on(self.fill()) {
                self.failed.store(true, Ordering::Release);
                return Err(e);
            }
        }
        let n = (&self.data[(self.pos - self.start) as usize..]).read(out)?;
        self.pos += n as u64;
        Ok(n)
    }
}
impl Seek for Reader {
    fn seek(&mut self, from: SeekFrom) -> io::Result<u64> {
        self.pos = match from {
            SeekFrom::Start(p) => Some(p),
            SeekFrom::Current(d) => self.pos.checked_add_signed(d),
            SeekFrom::End(d) => self.len.checked_add_signed(d),
        }
        .ok_or_else(|| io::Error::other("bad offset"))?;
        Ok(self.pos)
    }
}
pub struct Session {
    tx: mpsc::Sender<Cmd>,
    state: Arc<Mutex<State>>,
    cancelled: Arc<AtomicBool>,
    sink: Arc<Mutex<Option<Arc<Sink>>>>,
}
impl Drop for Session {
    fn drop(&mut self) {
        self.cancelled.store(true, Ordering::Release);
        if let Some(s) = self.sink.lock().unwrap().take() {
            s.pause();
            s.stop()
        }
    }
}
impl Session {
    pub fn control(&self, cmd: Cmd) -> Result<State, String> {
        self.tx
            .send(cmd)
            .map_err(|_| "Rust audio stopped".to_string())?;
        Ok(self.state.lock().unwrap().clone())
    }
}
type Ready = tokio::sync::oneshot::Sender<Result<(), String>>;
pub fn start(
    app: AppHandle,
    url: String,
    req: LibmpvLoadRequest,
) -> Result<(Session, tokio::sync::oneshot::Receiver<Result<(), String>>), String> {
    let (tx, rx) = mpsc::channel();
    let (ready, wait) = tokio::sync::oneshot::channel();
    let state = Arc::new(Mutex::new(State::default()));
    let cancelled = Arc::new(AtomicBool::new(false));
    let sink = Arc::new(Mutex::new(None));
    let session = Session {
        tx,
        state: state.clone(),
        cancelled: cancelled.clone(),
        sink: sink.clone(),
    };
    std::thread::Builder::new()
        .name("p7-stream".into())
        .spawn(move || {
            let mut worker = Worker {
                app,
                rx,
                state,
                cancelled,
                sink,
                ready: Some(ready),
            };
            if let Err(e) = worker.play(url, req) {
                if worker.cancelled.load(Ordering::Acquire) {
                    return;
                }
                diag_log(&format!("P7 error {e}"));
                if let Some(tx) = worker.ready.take() {
                    let _ = tx.send(Err(e));
                } else {
                    let mut st = worker.state.lock().unwrap().clone();
                    st.error = Some(e);
                    let _ = worker.app.emit("libmpv-state", st);
                }
            }
        })
        .map_err(|e| e.to_string())?;
    Ok((session, wait))
}
struct Worker {
    app: AppHandle,
    rx: mpsc::Receiver<Cmd>,
    state: Arc<Mutex<State>>,
    cancelled: Arc<AtomicBool>,
    sink: Arc<Mutex<Option<Arc<Sink>>>>,
    ready: Option<Ready>,
}
impl Worker {
    fn play(&mut self, url: String, req: LibmpvLoadRequest) -> Result<(), String> {
        let failed = Arc::new(AtomicBool::new(false));
        let client = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            // Resolving an expired iOS URL can require a yt-dlp refresh before the first byte.
            .timeout(Duration::from_secs(30))
            .build()
            .map_err(|e| e.to_string())?;
        let mut reader = Reader {
            client,
            url,
            pos: 0,
            start: 0,
            len: 0,
            data: Vec::new(),
            failed: failed.clone(),
            cancelled: self.cancelled.clone(),
        };
        tauri::async_runtime::block_on(reader.fill()).map_err(|e| e.to_string())?;
        let len = reader.len;
        diag_log(&format!("P7 DASH bytes={len}"));
        let mut src = Decoder::builder()
            .with_data(reader)
            .with_byte_len(len)
            .with_seekable(true)
            .with_hint("m4a")
            .build()
            .map_err(|e| e.to_string())?;
        let (rate, ch) = (src.sample_rate(), src.channels());
        let mut st = State {
            active: true,
            audio_only: true,
            paused: req.resume_paused,
            volume: req.volume.unwrap_or(100.).clamp(0., 100.),
            muted: req.muted.unwrap_or(false),
            speed: req.resume_rate.unwrap_or(1.).clamp(0.25, 4.),
            duration_secs: src.total_duration().unwrap_or_default().as_secs_f64(),
            audio_codec: "Rust AAC".into(),
            ..Default::default()
        };
        let mut output = OutputStreamBuilder::open_default_stream().map_err(|e| e.to_string())?;
        output.log_on_drop(false);
        let mut sink = Arc::new(Sink::connect_new(output.mixer()));
        let mut seek = req.resume_time.filter(|s| *s > 0.);
        let mut end = false;
        let mut queued = 0.;
        let mut last = Instant::now() - Duration::from_secs(1);
        let chunk = (rate as usize / 10) * ch as usize;
        let mut level_queue: VecDeque<playzi_core::companion::NativeAudioLevels> = VecDeque::new();
        loop {
            if self.cancelled.load(Ordering::Acquire) {
                return Ok(());
            }
            for cmd in self.rx.try_iter() {
                match cmd {
                    Cmd::Pause { paused } => st.paused = paused,
                    Cmd::TogglePause => st.paused = !st.paused,
                    Cmd::SetMute { muted } => st.muted = muted,
                    Cmd::SetVolume { volume } => st.volume = volume.clamp(0., 100.),
                    Cmd::SetSpeed { speed } => st.speed = speed.clamp(0.25, 4.),
                    Cmd::Seek { seconds } => seek = Some(seconds),
                    Cmd::Stop => return Ok(()),
                }
            }
            if let Some(t) = seek.take() {
                let t = t.clamp(
                    0.,
                    if st.duration_secs > 0. {
                        st.duration_secs
                    } else {
                        86400.
                    },
                );
                sink.stop();
                sink = Arc::new(Sink::connect_new(output.mixer()));
                level_queue.clear();
                src.try_seek(Duration::from_secs_f64(t))
                    .map_err(|e| e.to_string())?;
                queued = t;
                end = false;
            }
            {
                let mut handle = self.sink.lock().unwrap();
                if self.cancelled.load(Ordering::Acquire) {
                    return Ok(());
                }
                *handle = Some(sink.clone());
                sink.set_volume(if st.muted {
                    0.
                } else {
                    st.volume as f32 / 100.
                });
                sink.set_speed(st.speed as f32);
                if st.paused { sink.pause() } else { sink.play() }
            }
            if !end && sink.len() < 20 {
                let samples: Vec<f32> = src.by_ref().take(chunk).collect();
                if failed.load(Ordering::Acquire) {
                    return Err("DASH read error".into());
                }
                if samples.is_empty() {
                    end = true
                } else {
                    if self.cancelled.load(Ordering::Acquire) {
                        return Ok(());
                    }
                    queued += samples.len() as f64 / ch as f64 / rate as f64;
                    let levels = playzi_core::companion::analyze_pcm_levels(&samples, rate, ch);
                    level_queue.push_back(levels);
                    sink.append(SamplesBuffer::new(ch, rate, samples));
                    if let Some(tx) = self.ready.take() {
                        diag_log(&format!(
                            "P7 ready AAC {rate} Hz {ch} ch duration={}",
                            st.duration_secs
                        ));
                        let _ = tx.send(Ok(()));
                    }
                }
            } else {
                std::thread::sleep(Duration::from_millis(20))
            }
            if self.cancelled.load(Ordering::Acquire) {
                return Ok(());
            }
            st.eof = end && sink.empty();
            if st.eof && self.ready.is_some() {
                return Err("empty AAC stream".into());
            }
            if last.elapsed() >= Duration::from_millis(100) || st.eof {
                let queued_chunks = sink.len();
                while level_queue.len() > queued_chunks {
                    level_queue.pop_front();
                }
                st.audio_levels = if st.paused || st.muted || st.volume <= 0.0 || st.eof {
                    Some(playzi_core::companion::NativeAudioLevels::idle())
                } else {
                    level_queue.front().copied()
                };
                st.position_secs = (queued - queued_chunks as f64 * 0.1
                    + sink.get_pos().as_secs_f64())
                .clamp(0., queued);
                *self.state.lock().unwrap() = st.clone();
                let _ = self.app.emit_to("main", "libmpv-state", &st);
                crate::session_controller::handle_libmpv_state_side_effects(&self.app, &st);
                if st.eof {
                    return Ok(());
                }
                last = Instant::now();
            }
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ranges() {
        assert_eq!(parse_range("bytes 10-19/20", 10).unwrap(), (20, 10));
        for v in [
            "bytes 0-19/20",
            "bytes 10-20/20",
            "bytes 10-9/20",
            "bytes 10-300000/400000",
            "bytes 10-19/*",
        ] {
            assert!(parse_range(v, 10).is_err())
        }
    }
}
