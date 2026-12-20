use rodio::{Decoder, OutputStreamBuilder, Sink, Source};
use std::{fs::File, path::Path, time::Instant};

pub fn run(path: &Path, decode_only: bool) -> Result<(), Box<dyn std::error::Error>> {
    let start = Instant::now();
    let source = Decoder::try_from(File::open(path)?)?;
    let rate = source.sample_rate();
    let channels = source.channels();
    eprintln!("[P7] {rate} Hz, {channels} channels");
    if decode_only {
        let samples = source.count();
        if samples == 0 {
            return Err("empty audio".into());
        }
        eprintln!(
            "[P7] decoded {:.3}s",
            samples as f64 / rate as f64 / channels as f64
        );
    } else {
        let mut stream = OutputStreamBuilder::open_default_stream()?;
        stream.log_on_drop(false);
        let sink = Sink::connect_new(stream.mixer());
        sink.set_volume(0.1);
        sink.append(source);
        eprintln!("[P7] queued after {:?}", start.elapsed());
        sink.sleep_until_end();
        eprintln!("[P7] finished after {:?}", start.elapsed());
    }
    Ok(())
}
