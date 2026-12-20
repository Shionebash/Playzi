#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn restart_refill_and_undo() {
        let path = std::env::temp_dir().join(format!("playzi-content-{}.db", std::process::id()));
        let db = PlayziDb::open(&path).unwrap();
        let catalog = crate::state::AppState {
            recommendations: vec![
                json!({"channelUrl":"/channel/UC1/videos"}),
                json!({"channel":"UC1","duration":10}),
                json!({"channelId":"UC1"}),
                json!({"id":4}),
            ],
            ..Default::default()
        };
        db.save_app_state(&catalog, false).unwrap();
        let added = db
            .content(
                "a",
                &json!({"action":"add","kind":"channel_id","value":"UC1","scopes":["home"]}),
            )
            .unwrap();
        db.content(
            "a",
            &json!({"action":"save","channelId":"UC1","quality":"720p"}),
        )
        .unwrap();
        drop(db);
        let db = PlayziDb::open(&path).unwrap();
        let settings = db.content("a", &Value::Null).unwrap();
        assert_eq!(settings["preferences"]["UC1"]["quality"], "720p");
        assert_eq!(db.content("b", &Value::Null).unwrap()["rules"], json!([]));
        let items = db.load_app_state().unwrap().unwrap().recommendations;
        assert_eq!(items, catalog.recommendations);
        let page = |s: &Value, scope, bypass| {
            filtered(
                items.clone(),
                s["rules"].as_array().unwrap(),
                scope,
                true,
                bypass,
                2,
            )
        };
        assert_eq!(page(&settings, "home", false)["items"][1]["id"], 4);
        assert_eq!(page(&settings, "home", false)["hidden_count"], 2);
        assert_eq!(page(&settings, "search", false)["hidden_count"], 0);
        assert_eq!(page(&settings, "home", true)["hidden_count"], 0);
        let after = db
            .content("a", &json!({"action":"delete","id":added["added"]}))
            .unwrap();
        assert_eq!(page(&after, "home", false)["items"][0], items[0]);
        assert_eq!(db.load_app_state().unwrap().unwrap().recommendations, items);
        drop(db);
        std::fs::remove_file(path).unwrap();
    }
    #[test]
    fn preference_priority_is_per_field() {
        let global = json!({"playbackQuality":"best","audioLang":"en"});
        let channel = json!({"quality":"720p","subtitleLang":"es"});
        let selected = playback_preferences(
            &json!({"quality":"480p","subtitleLang":""}),
            &channel,
            &global,
        );
        assert_eq!(
            selected,
            json!({"quality":"480p","audioLang":"en","subtitleLang":""})
        );
        assert_eq!(
            playback_preferences(&Value::Null, &channel, &global)["quality"],
            "720p"
        );
        assert_eq!(
            playback_preferences(&Value::Null, &Value::Null, &global)["quality"],
            "best"
        );
    }

    #[test]
    fn keywords_and_shorts() {
        let items = vec![
            json!({"title":"NOTICIAS"}),
            json!({"duration":9}),
            json!({"url":"/shorts/123"}),
            json!({"resultType":"short"}),
        ];
        let rules =
            [json!({"kind":"keyword","value":"noticias","enabled":true,"scopes":["search"]})];
        assert_eq!(
            filtered(items, &rules, "search", false, false, 4)["items"],
            json!([{"duration":9}])
        );
    }
}
use super::{PlayziDb, Value, params};
use serde_json::json;

fn field<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or("").trim()
}

fn channel(v: &Value) -> &str {
    let id = field(v, "channelId");
    if !id.is_empty() {
        return id;
    }
    field(v, "channelUrl")
        .split_once("/channel/")
        .map(|(_, s)| s.split(['/', '?', '#']).next().unwrap_or(""))
        .unwrap_or("")
}

fn short(v: &Value) -> bool {
    v["isShort"] == true
        || ["durationText", "resultType"].iter().any(|k| {
            matches!(
                field(v, k).to_ascii_lowercase().as_str(),
                "short" | "shorts"
            )
        })
        || ["url", "target"]
            .iter()
            .any(|k| field(v, k).contains("/shorts/"))
}

pub fn filtered(
    mut items: Vec<Value>,
    rules: &[Value],
    scope: &str,
    show: bool,
    bypass: bool,
    limit: usize,
) -> Value {
    let count = items.len();
    if !bypass {
        let active: Vec<_> = rules
            .iter()
            .filter(|r| {
                r["enabled"] == true
                    && r["scopes"]
                        .as_array()
                        .is_some_and(|s| s.iter().any(|x| x == scope))
            })
            .collect();
        items.retain(|v| {
            (show || !short(v))
                && !active.iter().any(|r| {
                    let value = field(r, "value");
                    match field(r, "kind") {
                        "channel_id" => channel(v) == value,
                        "shorts" => short(v),
                        "keyword" => ["title", "name", "channel"]
                            .iter()
                            .any(|k| field(v, k).to_lowercase().contains(&value.to_lowercase())),
                        _ => false,
                    }
                })
        });
    }
    let hidden = count - items.len();
    items.truncate(limit);
    json!({"items":items,"hidden_count":hidden})
}

/// Keep the stored catalog intact. Request extra pages only when a rule
/// would leave the initial eight-card section short in either view.
pub(crate) fn needs_refill(
    store: Option<&crate::state::StateStore>,
    items: &[crate::youtube::MediaItem],
) -> bool {
    let Some(db) = store.and_then(|s| s.db().ok()) else {
        return false;
    };
    let Ok(settings) = db.content(crate::playback_session::DEFAULT_PROFILE_ID, &Value::Null) else {
        return false;
    };
    let Some(rules) = settings["rules"].as_array() else {
        return false;
    };
    let rows: Vec<Value> = items.iter().map(|i| json!(i)).collect();
    ["home", "recommendations"].iter().any(|scope| {
        let page = filtered(rows.clone(), rules, scope, true, false, 8);
        page["hidden_count"] != 0 && page["items"].as_array().is_some_and(|a| a.len() < 8)
    })
}

pub fn playback_preferences(manual: &Value, channel: &Value, global: &Value) -> Value {
    let choose = |key: &str, fallback: &str| {
        [
            field(manual, key),
            field(channel, key),
            field(global, fallback),
        ]
        .into_iter()
        .find(|s| !s.is_empty())
        .map(str::to_owned)
    };
    json!({
        "quality": choose("quality","playbackQuality").unwrap_or_else(||"best".into()),
        "audioLang": choose("audioLang","audioLang"),
        "subtitleLang": manual["subtitleLang"].as_str().map(str::to_owned)
            .or_else(|| choose("subtitleLang","subtitleLang"))
    })
}

pub fn read_settings(conn: &rusqlite::Connection, profile: &str) -> rusqlite::Result<Value> {
    let mut stmt = conn.prepare("SELECT id,kind,value,scopes_json,enabled FROM content_filters WHERE profile_id=? ORDER BY id DESC")?;
    let rules = stmt.query_map([profile], |r| {
        Ok(json!({
            "id": r.get::<_, i64>(0)?,
            "kind": r.get::<_, String>(1)?,
            "value": r.get::<_, String>(2)?,
            "scopes": serde_json::from_str::<Value>(&r.get::<_, String>(3)?).unwrap_or_default(),
            "enabled": r.get::<_, bool>(4)?
        }))
    })?.collect::<rusqlite::Result<Vec<_>>>()?;
    let mut prefs = json!({});
    let mut stmt = conn.prepare("SELECT channel_id,quality,audio_lang,subtitle_lang FROM channel_preferences WHERE profile_id=?")?;
    let mut rows = stmt.query([profile])?;
    while let Some(r) = rows.next()? {
        prefs[r.get::<_, String>(0)?] = json!({
            "quality": r.get::<_, Option<String>>(1)?,
            "audioLang": r.get::<_, Option<String>>(2)?,
            "subtitleLang": r.get::<_, Option<String>>(3)?
        });
    }
    Ok(json!({"rules":rules,"preferences":prefs}))
}

/// Read-only projection used by catalog clients that cannot run migrations.
pub struct CatalogPolicy {
    settings: Value,
    show_shorts: bool,
    global: Value,
}

impl CatalogPolicy {
    pub fn load(
        conn: &rusqlite::Connection,
        show_shorts: bool,
        quality: &str,
    ) -> rusqlite::Result<Self> {
        let migrated: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='content_filters')",
            [], |row| row.get(0),
        )?;
        let settings = if migrated {
            read_settings(conn, crate::playback_session::DEFAULT_PROFILE_ID)?
        } else {
            json!({"rules":[],"preferences":{}})
        };
        Ok(Self {
            settings,
            show_shorts,
            global: json!({"playbackQuality":quality}),
        })
    }

    pub fn project(&self, raw: &str, scope: Option<&str>) -> Option<(String, Option<String>)> {
        let item: Value = serde_json::from_str(raw).ok()?;
        let id = channel(&item);
        let pref = playback_preferences(
            &Value::Null,
            &self.settings["preferences"][id],
            &self.global,
        );
        if let Some(scope) = scope {
            let rules = self.settings["rules"].as_array()?;
            if filtered(vec![item], rules, scope, self.show_shorts, false, 1)["hidden_count"] != 0 {
                return None;
            }
        }
        Some((
            field(&pref, "quality").to_owned(),
            pref["audioLang"].as_str().map(str::to_owned),
        ))
    }
}

impl PlayziDb {
    pub fn content(&self, profile: &str, b: &Value) -> Result<Value, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let run = || -> rusqlite::Result<Value> {
            let mut added = None;
            match field(b, "action") {
                "add" => {
                    let kind = field(b, "kind");
                    let value = field(b, "value");
                    if !matches!(kind, "keyword" | "channel_id" | "shorts")
                        || (kind != "shorts" && value.is_empty())
                        || !b["scopes"].as_array().is_some_and(|a| {
                            !a.is_empty()
                                && a.iter().all(|x| {
                                    matches!(
                                        x.as_str(),
                                        Some("home" | "search" | "recommendations")
                                    )
                                })
                        })
                    {
                        return Err(rusqlite::Error::InvalidQuery);
                    }
                    conn.execute("INSERT INTO content_filters(profile_id,kind,value,scopes_json) VALUES(?,?,?,?)",params![profile,kind,value,b["scopes"].to_string()])?;
                    added = Some(conn.last_insert_rowid());
                }
                "delete" => {
                    conn.execute(
                        "DELETE FROM content_filters WHERE profile_id=? AND id=?",
                        params![profile, b["id"].as_i64()],
                    )?;
                }
                "toggle" => {
                    conn.execute(
                        "UPDATE content_filters SET enabled=1-enabled WHERE profile_id=? AND id=?",
                        params![profile, b["id"].as_i64()],
                    )?;
                }
                "save" => {
                    let id = field(b, "channelId");
                    if id.is_empty() {
                        return Err(rusqlite::Error::InvalidQuery);
                    }
                    conn.execute("INSERT OR REPLACE INTO channel_preferences(profile_id,channel_id,quality,audio_lang,subtitle_lang) VALUES(?,?,?,?,?)",params![profile,id,field(b,"quality"),field(b,"audioLang"),field(b,"subtitleLang")])?;
                }
                _ => {}
            }
            let mut settings = read_settings(&conn, profile)?;
            settings["added"] = json!(added);
            Ok(settings)
        };
        run().map_err(|e| e.to_string())
    }
}
