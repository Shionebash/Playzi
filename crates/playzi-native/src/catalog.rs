use iced::widget::image::Handle;
use playzi_core::db::content::CatalogPolicy;
use playzi_core::{history::derive_thumbnail, thumbs::ThumbnailCache};
use rusqlite::{Connection, OpenFlags};
use std::path::Path;

#[derive(Clone, Debug)]
pub struct Item {
    pub title: String,
    pub channel: String,
    pub duration: String,
    pub url: String,
    pub thumbnail: String,
    pub quality: String,
    pub audio_lang: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Section {
    Home,
    Music,
    Feed,
    History,
}
impl Section {
    pub const ALL: [Self; 4] = [Self::Home, Self::Music, Self::Feed, Self::History];
    pub fn title(self) -> &'static str {
        match self {
            Self::Home => "Para ti",
            Self::Music => "Música",
            Self::Feed => "Suscripciones",
            Self::History => "Historial",
        }
    }
    fn path(self) -> &'static str {
        match self {
            Self::Home => "$.recommendations",
            Self::Music => "$.musicRecommendations",
            Self::Feed => "$.feed",
            Self::History => "$.history",
        }
    }
}

pub const PAGE: usize = 8;
#[derive(Debug, Clone)]
pub struct Card {
    pub item: Item,
    pub cover: Option<Handle>,
}

fn cover(dir: &Path, url: &str) -> Option<Handle> {
    let path = dir.join(format!("{}.img", ThumbnailCache::cache_key(url)));
    if path.metadata().ok()?.len() > 5 * 1024 * 1024 {
        return None;
    }
    let mut reader = image::ImageReader::open(path)
        .ok()?
        .with_guessed_format()
        .ok()?;
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(4096);
    limits.max_image_height = Some(4096);
    limits.max_alloc = Some(48 * 1024 * 1024);
    reader.limits(limits);
    let rgba = reader
        .decode()
        .ok()?
        .resize_to_fill(320, 180, image::imageops::FilterType::Triangle)
        .into_rgba8();
    Some(Handle::from_rgba(320, 180, rgba.into_raw()))
}

#[cfg(test)]
fn select(db: &Connection, section: Section, query: &str) -> rusqlite::Result<Vec<Item>> {
    let policy = CatalogPolicy::load(db, true, "best")?;
    select_with_policy(db, section, query, &policy)
}

fn select_with_policy(
    db: &Connection,
    section: Section,
    query: &str,
    policy: &CatalogPolicy,
) -> rusqlite::Result<Vec<Item>> {
    // Limit the projection to display fields. Never deserialize the full user profile.
    let mut stmt = db.prepare(
        "SELECT COALESCE(json_extract(j.value,'$.title'), ''),
        COALESCE(json_extract(j.value,'$.channel'), ''),
        COALESCE(json_extract(j.value,'$.durationText'), ''),
        COALESCE(json_extract(j.value,'$.url'), ''),
        COALESCE(json_extract(j.value,'$.thumbnail'), ''), j.value
        FROM kv_state AS kv, json_each(kv.value_json,?1) AS j
        WHERE kv.key='app_state' AND j.type='object' ORDER BY j.key LIMIT 500",
    )?;
    let q = query.trim().to_lowercase();
    let scope = match section {
        Section::Feed | Section::History => None,
        _ if !q.is_empty() => Some("search"),
        Section::Home => Some("home"),
        Section::Music => Some("recommendations"),
    };
    let rows = stmt.query_map([section.path()], |r| {
        let Some((quality, audio_lang)) = policy.project(&r.get::<_, String>(5)?, scope) else {
            return Ok(None);
        };
        Ok(Some(Item {
            quality,
            audio_lang,
            title: r.get(0)?,
            channel: r.get(1)?,
            duration: r.get(2)?,
            url: r.get(3)?,
            thumbnail: r.get(4)?,
        }))
    })?;
    let mut items = vec![];
    for row in rows {
        let Some(mut item) = row? else { continue };
        if item.url.is_empty() {
            continue;
        }
        if item.title.trim().is_empty() {
            item.title = "Sin título".into()
        }
        if item.thumbnail.is_empty() {
            item.thumbnail = derive_thumbnail(&item.url)
        }
        if item.title.to_lowercase().contains(&q) || item.channel.to_lowercase().contains(&q) {
            items.push(item)
        }
    }
    Ok(items)
}
pub fn page(
    data: &Path,
    section: Section,
    query: &str,
    page: usize,
) -> Result<(usize, Vec<Card>), String> {
    let db = Connection::open_with_flags(data.join("playzi.db"), OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|_| "No se encontró playzi.db. Revisa PLAYZI_ROOT y el perfil de pruebas.")?;
    let cfg = playzi_core::config::AppConfig::load_from_root(data.parent().unwrap_or(data));
    let policy = CatalogPolicy::load(&db, cfg.show_shorts, &cfg.playback_quality)
        .map_err(|_| "No se pudieron leer las preferencias.")?;
    let items = select_with_policy(&db, section, query, &policy)
        .map_err(|_| "No se pudo leer el catálogo local.")?;
    drop(db);
    let total = items.len();
    let thumbs = data.join("thumbs");
    let cards = items
        .into_iter()
        .skip(page * PAGE)
        .take(PAGE)
        .map(|item| {
            let cover = cover(&thumbs, &item.thumbnail);
            Card { item, cover }
        })
        .collect();
    Ok((total, cards))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn local_filter_and_sections() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(r#"CREATE TABLE kv_state(key,value_json);
        INSERT INTO kv_state VALUES ('app_state','{"recommendations":[{"title":"Árbol","url":"a"},{"channel":"Canal","url":"b"},{"title":"missing"}],"feed":[{"url":"c"}]}');"#).unwrap();
        assert_eq!(select(&db, Section::Home, " ÁRBOL ").unwrap()[0].url, "a");
        assert_eq!(select(&db, Section::Home, "canal").unwrap()[0].url, "b");
        assert_eq!(select(&db, Section::Home, "").unwrap().len(), 2);
        assert_eq!(select(&db, Section::Feed, "").unwrap()[0].url, "c");
        assert!(select(&db, Section::Music, "").unwrap().is_empty());
    }
}
