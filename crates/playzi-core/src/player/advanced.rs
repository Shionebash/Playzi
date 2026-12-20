//! Device settings and safe PNG publication shared by native players.
use crate::db::PlayziDb;
use serde::{Deserialize, Serialize};
use std::{
    fs, io,
    path::{Path, PathBuf},
};

pub const BANDS: [u32; 10] = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct OutputProfile {
    pub volume: Option<f64>,
    pub eq: [i8; 10],
}

fn key(profile: &str, device: &str) -> String {
    format!("output:{}:{profile}:{device}", profile.len())
}

impl OutputProfile {
    pub fn read(db: &PlayziDb, profile: &str, device: &str) -> Self {
        let mut saved: Self = db
            .get_kv_json(&key(profile, device))
            .ok()
            .flatten()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        saved.volume = saved.volume.map(|v| v.clamp(0., 100.));
        saved.eq = saved.eq.map(|g| g.clamp(-12, 12));
        saved
    }
    pub fn save(&self, db: &PlayziDb, profile: &str, device: &str) -> Result<(), String> {
        let raw = serde_json::to_string(self).map_err(|e| e.to_string())?;
        db.set_kv_json(&key(profile, device), &raw)
            .map_err(|e| e.to_string())
    }
    pub fn safe_volume(&self, current: f64, disconnected: bool) -> f64 {
        let ceiling = if disconnected {
            current.min(25.)
        } else {
            current
        };
        self.volume.unwrap_or(current).min(ceiling).clamp(0., 100.)
    }
    pub fn filters(&self) -> String {
        let chain = BANDS
            .iter()
            .zip(self.eq)
            .filter(|(_, g)| *g != 0)
            .map(|(f, g)| format!("equalizer=f={f}:t=o:w=1:g={}", g.clamp(-12, 12)))
            .collect::<Vec<_>>()
            .join(",");
        if chain.is_empty() {
            String::new()
        } else {
            format!("lavfi=[{chain}]")
        }
    }
}

pub fn screenshot_stem(title: &str) -> String {
    let clean: String = title
        .chars()
        .map(|c| {
            if c.is_control() || r#"<>:"/\|?*"#.contains(c) {
                '_'
            } else {
                c
            }
        })
        .take(75)
        .collect();
    let name = clean.trim_matches([' ', '.']);
    if name.is_empty() {
        "Playzi".into()
    } else {
        format!("Playzi - {name}")
    }
}

// Never give mpv a caller-controlled path. Publish a complete file without overwriting
// concurrent captures. Both files live on the same filesystem.
pub fn capture_png(
    dir: &Path,
    title: &str,
    write: impl FnOnce(&Path) -> Result<(), String>,
) -> Result<PathBuf, String> {
    fs::create_dir_all(dir).map_err(|e| format!("No se pudo crear la carpeta de capturas: {e}"))?;
    let tmp = dir.join(format!(".{}.png", uuid::Uuid::new_v4()));
    let result = (|| {
        write(&tmp)?;
        let stem = screenshot_stem(title);
        for n in 0..1000 {
            let suffix = if n == 0 {
                String::new()
            } else {
                format!(" ({n})")
            };
            let path = dir.join(format!("{stem}{suffix}.png"));
            match fs::hard_link(&tmp, &path) {
                Ok(()) => return Ok(path),
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(_) => {
                    // Volumes without hard links (e.g. exFAT).
                    let mut src = fs::File::open(&tmp).map_err(|e| e.to_string())?;
                    let mut dst = match fs::File::create_new(&path) {
                        Ok(f) => f,
                        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
                        Err(e) => return Err(format!("No se pudo guardar la captura: {e}")),
                    };
                    if let Err(e) = io::copy(&mut src, &mut dst) {
                        drop(dst);
                        let _ = fs::remove_file(&path);
                        return Err(e.to_string());
                    }
                    return Ok(path);
                }
            }
        }
        Err("Demasiadas capturas con el mismo nombre".into())
    })();
    let _ = fs::remove_file(tmp);
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn profiles_are_isolated_and_bounded() {
        let tmp = tempfile::tempdir().unwrap();
        let db = PlayziDb::open(tmp.path().join("outputs.db")).unwrap();
        let p = OutputProfile {
            volume: Some(90.),
            eq: [14; 10],
        };
        p.save(&db, "a", "auto").unwrap();
        let saved = OutputProfile::read(&db, "a", "auto");
        assert_eq!(saved.eq, [12; 10]);
        assert_eq!(saved.safe_volume(42., false), 42.);
        assert_eq!(saved.safe_volume(42., true), 25.);
        assert_eq!(saved.safe_volume(0., true), 0.);
        assert_eq!(
            OutputProfile::read(&db, "b", "auto"),
            OutputProfile::default()
        );
        assert_eq!(
            OutputProfile::read(&db, "a", "usb"),
            OutputProfile::default()
        );
        assert!(saved.filters().contains("equalizer=f=1000:t=o:w=1:g=12"));
    }
    #[test]
    fn png_names_and_collisions() {
        let dir = tempfile::tempdir().unwrap();
        let capture = |data: &str| {
            capture_png(dir.path(), "../CON:*?|\n.", |p| {
                fs::write(p, data).map_err(|e| e.to_string())
            })
            .unwrap()
        };
        let a = capture("first");
        let b = capture("second");
        assert_eq!(a.parent().unwrap(), dir.path());
        assert_ne!(a, b);
        assert_eq!(fs::read_to_string(&a).unwrap(), "first");
        assert_eq!(screenshot_stem("..."), "Playzi");
        assert!(capture_png(&a, "x", |_| Ok(())).is_err());
    }
}
