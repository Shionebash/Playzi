//! Trim only the packaged PNG copies. Coordinates in rig.json stay in editor space.
use std::{fs, io::Cursor, path::Path};

pub fn pack(root: &Path) {
    let manifest = root.join("rig.json");
    let mut rig: serde_json::Value =
        serde_json::from_slice(&fs::read(&manifest).expect("read mascot rig")).expect("parse rig");
    let layers = rig["layers"].as_object_mut().expect("mascot layers");
    for layer in layers.values_mut() {
        let file = Path::new(layer["file"].as_str().expect("mascot layer path"));
        assert_eq!(file.parent(), Some(Path::new("layers")));
        let path = root.join(file);
        if let Some(bounds) = trim(&path) {
            layer["crop"] = bounds.into();
        }
    }
    fs::write(manifest, serde_json::to_vec(&rig).unwrap()).expect("write packaged rig");
}

fn trim(path: &Path) -> Option<[usize; 6]> {
    let bytes = fs::read(path).expect("read mascot PNG");
    let mut reader = png::Decoder::new(Cursor::new(bytes))
        .read_info()
        .expect("PNG header");
    let info = reader.info();
    if info.color_type != png::ColorType::Rgba || info.bit_depth != png::BitDepth::Eight {
        return None;
    }
    let (w, h) = (info.width as usize, info.height as usize);
    let mut rgba = vec![0; reader.output_buffer_size().expect("PNG size")];
    reader.next_frame(&mut rgba).expect("decode mascot PNG");
    let (mut left, mut top, mut right, mut bottom) = (w, h, 0, 0);
    for (i, pixel) in rgba.chunks_exact(4).enumerate() {
        if pixel[3] != 0 {
            left = left.min(i % w);
            top = top.min(i / w);
            right = right.max(i % w + 1);
            bottom = bottom.max(i / w + 1);
        }
    }
    if right == 0 {
        return None;
    }
    // Leave a transparent border for bilinear filtering on rotated and scaled layers.
    // Align to the source sampling grid when Canvas downsamples by 2x or 4x.
    left = left.saturating_sub(2) / 4 * 4;
    top = top.saturating_sub(2) / 4 * 4;
    right = (right + 2).next_multiple_of(4).min(w);
    bottom = (bottom + 2).next_multiple_of(4).min(h);
    let (width, height) = (right - left, bottom - top);
    if (width, height) == (w, h) {
        return None;
    }
    let mut pixels = Vec::with_capacity(width * height * 4);
    for y in top..bottom {
        pixels.extend_from_slice(&rgba[(y * w + left) * 4..(y * w + right) * 4]);
    }
    let mut encoded = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut encoded, width as u32, height as u32);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().expect("write PNG header");
        writer
            .write_image_data(&pixels)
            .expect("encode mascot layer");
        writer.finish().expect("finish mascot layer");
    }
    fs::write(path, encoded).expect("write packaged layer");
    Some([left, top, width, height, w, h])
}
