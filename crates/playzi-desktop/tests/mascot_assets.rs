use std::{fs, io::Cursor, path::Path};

fn decode(path: &Path) -> (usize, usize, Vec<u8>) {
    let mut reader = png::Decoder::new(Cursor::new(fs::read(path).unwrap()))
        .read_info()
        .unwrap();
    let mut rgba = vec![0; reader.output_buffer_size().unwrap()];
    let info = reader.next_frame(&mut rgba).unwrap();
    assert_eq!(info.color_type, png::ColorType::Rgba);
    assert_eq!(info.bit_depth, png::BitDepth::Eight);
    (info.width as usize, info.height as usize, rgba)
}

#[test]
fn packaged_layers_preserve_all_visible_pixels() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"));
    let source = root.join("../../static/assets/mascot-rig");
    let dist = root.join("dist/assets/mascot-rig");
    let manifest = |base: &Path| -> serde_json::Value {
        serde_json::from_slice(&fs::read(base.join("rig.json")).unwrap()).unwrap()
    };
    let mut packaged = manifest(&dist);
    let mut raw_bytes = 0;
    let mut packed_bytes = 0;
    for (id, layer) in packaged["layers"].as_object_mut().unwrap() {
        let crop = layer.as_object_mut().unwrap().remove("crop");
        let file = layer["file"].as_str().unwrap();
        let (w, h, original) = decode(&source.join(file));
        let (cw, ch, trimmed) = decode(&dist.join(file));
        raw_bytes += original.len();
        packed_bytes += trimmed.len();
        let [x, y, width, height, sw, sh]: [usize; 6] = crop
            .map(|v| serde_json::from_value(v).unwrap())
            .unwrap_or([0, 0, w, h, w, h]);
        assert_eq!((width, height, sw, sh), (cw, ch, w, h));
        assert!(x + cw <= w && y + ch <= h);
        for (i, pixel) in original.chunks_exact(4).enumerate() {
            let (px, py) = (i % w, i / w);
            if (x..x + cw).contains(&px) && (y..y + ch).contains(&py) {
                let j = ((py - y) * cw + px - x) * 4;
                assert_eq!(pixel, &trimmed[j..j + 4], "{id} at {px},{py}");
            } else {
                assert_eq!(pixel[3], 0, "{id} lost pixel at {px},{py}");
            }
        }
    }
    assert_eq!(manifest(&source), packaged);
    println!("RGBA bytes: {raw_bytes} -> {packed_bytes}");
    assert!(packed_bytes < raw_bytes);
}
