#[path = "../src/rust_audio_bench.rs"]
mod bench;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args_os().skip(1);
    let path = args.next().ok_or("usage: p7_audio FILE [--decode-only]")?;
    let decode = match args.next() {
        None => false,
        Some(arg) if arg == "--decode-only" => true,
        _ => return Err("unknown option".into()),
    };
    bench::run(std::path::Path::new(&path), decode)
}
