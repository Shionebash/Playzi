use std::collections::HashMap;
use std::path::Path;
use std::sync::{Mutex, OnceLock};

use chrono::Local;
use playzi_core::assistant::{
    AssistantChatRequest, AssistantCompanionState, AssistantHistoryMessage, AssistantLlmSettings,
    AssistantMediaContext, AssistantSearchCandidate, AssistantTtsSettings, call_llm_chat, call_tts_speech,
    list_tts_voices, pick_search_candidate_with_llm, test_llm_connection, test_tts_connection,
};
use playzi_core::companion::{
    CompanionPackSummary, CompanionSettings, DEFAULT_PACK_ID, MonitorPlacement, clamp_scale,
    cubism_core_status, decode_base64, delete_custom_pack, encode_base64, export_pack_to_zip,
    install_cubism_core_bytes, install_pack_from_dir, install_pack_from_zip, list_packs,
    load_companion_settings, normalize_cooldown_ms, normalize_hub_keep_alive_minutes, normalize_max_fps, normalize_memory_notes,
    normalize_personality_preset, normalize_presence_profile, save_companion_settings,
    save_pack_preview_png,
};
use playzi_core::habits::{
    build_habit_brief_for_prompt, build_habits_api_payload, observe_user_message_style,
};
use playzi_core::playback_session::DEFAULT_PROFILE_ID;
use playzi_core::youtube::{
    CaptionCue, parse_vtt_cues, select_best_caption_track, recent_caption_window,
};
use serde_json::{Value, json};

use super::*;

const CAPTION_CACHE_MAX_ENTRIES: usize = 24;
const CAPTION_LOOKBACK_SECS: f64 = 45.0;
const CAPTION_WINDOW_MAX_CHARS: usize = 600;

static CAPTION_CACHE: OnceLock<Mutex<HashMap<String, Vec<CaptionCue>>>> = OnceLock::new();

fn store_caption_cache_entry(
    cache: &mut HashMap<String, Vec<CaptionCue>>,
    cache_key: String,
    result: Result<Vec<CaptionCue>, ()>,
) -> Vec<CaptionCue> {
    match result {
        Ok(cues) => {
            if cache.len() >= CAPTION_CACHE_MAX_ENTRIES {
                cache.clear();
            }
            cache.insert(cache_key, cues.clone());
            cues
        }
        Err(()) => Vec::new(),
    }
}

fn caption_cache() -> &'static Mutex<HashMap<String, Vec<CaptionCue>>> {
    CAPTION_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

pub(super) fn companion_state_payload(runtime: &AppRuntime) -> Result<Value, String> {
    let data_dir = runtime.config.snapshot().data_dir;
    let db = runtime.state.db().map_err(|e| e.to_string())?;
    let mut settings = load_companion_settings(&db, DEFAULT_PROFILE_ID);
    let packs = list_packs(&data_dir);
    let active_exists = packs.iter().any(|p| p.id == settings.active_pack_id);
    if !active_exists {
        settings.active_pack_id = DEFAULT_PACK_ID.to_string();
        let _ = save_companion_settings(&db, &settings);
    }
    let active_pack: CompanionPackSummary = packs
        .iter()
        .find(|p| p.id == settings.active_pack_id)
        .cloned()
        .unwrap_or_else(playzi_core::companion::builtin_pack_summary);
    Ok(json!({
        "settings": settings.redacted_for_client(),
        "packs": packs,
        "activePack": active_pack,
        "live2dRuntimeReady": cubism_core_status(&data_dir),
    }))
}

fn merge_llm_settings(base: &mut AssistantLlmSettings, patch: &Value) {
    if let Some(enabled) = patch.get("enabled").and_then(Value::as_bool) {
        base.enabled = enabled;
    }
    let provider = patch.get("provider").and_then(Value::as_str).unwrap_or(&base.provider).to_owned();
    base.select_endpoint(&provider, patch.get("baseUrl").and_then(Value::as_str));
    if patch.get("clearApiKey").and_then(Value::as_bool).unwrap_or(false) {
        base.api_key.clear();
    } else if let Some(key) = patch.get("apiKey").and_then(Value::as_str) {
        let trimmed = key.trim();
        if !trimmed.is_empty() {
            base.api_key = trimmed.to_string();
        }
    }
    if let Some(model) = patch.get("model").and_then(Value::as_str) {
        base.model = model.to_string();
    }
    if let Some(prompt) = patch.get("systemPrompt").and_then(Value::as_str) {
        base.system_prompt = prompt.to_string();
    }
    if let Some(lang) = patch.get("language").and_then(Value::as_str) {
        base.language = lang.to_string();
    }
    if let Some(temp) = patch.get("temperature").and_then(Value::as_f64) {
        base.temperature = temp as f32;
    }
    if let Some(max_tok) = patch.get("maxTokens").and_then(Value::as_u64) {
        base.max_tokens = max_tok as u32;
    }
}

fn merge_tts_settings(base: &mut AssistantTtsSettings, patch: &Value) {
    if let Some(mode) = patch.get("mode").and_then(Value::as_str) {
        base.mode = mode.to_string();
    }
    if let Some(url) = patch.get("baseUrl").and_then(Value::as_str) {
        base.base_url = url.to_string();
    }
    if patch.get("clearApiKey").and_then(Value::as_bool).unwrap_or(false) {
        base.api_key.clear();
    } else if let Some(key) = patch.get("apiKey").and_then(Value::as_str) {
        let trimmed = key.trim();
        if !trimmed.is_empty() {
            base.api_key = trimmed.to_string();
        }
    }
    if let Some(model) = patch.get("model").and_then(Value::as_str) {
        base.model = model.to_string();
    }
    if let Some(voice) = patch.get("voice").and_then(Value::as_str) {
        base.voice = voice.to_string();
    }
    if let Some(speed) = patch.get("speed").and_then(Value::as_f64) {
        base.speed = speed as f32;
    }
    if let Some(fmt) = patch.get("format").and_then(Value::as_str) {
        base.format = fmt.to_string();
    }
    if let Some(lang) = patch.get("language").and_then(Value::as_str) {
        base.language = lang.to_string();
    }
}

pub(super) async fn dispatch_companion_routes(
    runtime: &AppRuntime,
    method: &str,
    path: &str,
    query: &HashMap<String, String>,
    body: Value,
) -> Result<RouteDispatch, String> {
    if method == "DELETE"
        && let Some(pack_id) = path.strip_prefix("/api/companion/packs/")
        && !pack_id.is_empty()
        && !pack_id.contains('/')
    {
        let data_dir = runtime.config.snapshot().data_dir;
        delete_custom_pack(&data_dir, pack_id).map_err(|e| e.to_string())?;
        let db = runtime.state.db().map_err(|e| e.to_string())?;
        let mut settings = load_companion_settings(&db, DEFAULT_PROFILE_ID);
        if settings.active_pack_id.eq_ignore_ascii_case(pack_id) {
            settings.active_pack_id = DEFAULT_PACK_ID.to_string();
            save_companion_settings(&db, &settings).map_err(|e| e.to_string())?;
        }
        let state = companion_state_payload(runtime)?;
        return Ok(RouteDispatch::Matched(json!({
            "ok": true,
            "deletedId": pack_id,
            "state": state,
        })));
    }

    let res = match (method, path) {
        ("GET", "/api/companion/state") => companion_state_payload(runtime),
        ("GET", "/api/companion/habits") => {
            let db = runtime.state.db().map_err(|e| e.to_string())?;
            build_habits_api_payload(&db, DEFAULT_PROFILE_ID).map_err(|e| e.to_string())
        }
        ("POST", "/api/companion/habits/style") => {
            let db = runtime.state.db().map_err(|e| e.to_string())?;
            let text = body.get("text").and_then(Value::as_str).unwrap_or("");
            // Same consent checks and aggregate counters as the LLM chat path.
            observe_user_message_style(&db, DEFAULT_PROFILE_ID, text)
                .map(|summary| json!(summary))
                .map_err(|e| e.to_string())
        }
        ("POST", "/api/companion/habits/settings") => {
            let db = runtime.state.db().map_err(|e| e.to_string())?;
            let mut row = db
                .load_companion_habit_settings(DEFAULT_PROFILE_ID)
                .map_err(|e| e.to_string())?;
            if let Some(v) = body.get("learningEnabled").and_then(Value::as_bool) {
                row.learning_enabled = v;
            }
            if let Some(v) = body.get("styleAdaptationEnabled").and_then(Value::as_bool) {
                row.style_adaptation_enabled = v;
            }
            if let Some(v) = body.get("personalizedGreetingEnabled").and_then(Value::as_bool) {
                row.personalized_greeting_enabled = v;
            }
            db.save_companion_habit_settings(&row)
                .map_err(|e| e.to_string())?;
            build_habits_api_payload(&db, DEFAULT_PROFILE_ID).map_err(|e| e.to_string())
        }
        ("POST", "/api/companion/habits/reset") => {
            let db = runtime.state.db().map_err(|e| e.to_string())?;
            if let Some(memory_id) = body.get("memoryId").and_then(Value::as_i64) {
                let _ = db
                    .delete_companion_habit_memory(DEFAULT_PROFILE_ID, memory_id)
                    .map_err(|e| e.to_string())?;
            } else {
                let _ = db
                    .reset_companion_learning(DEFAULT_PROFILE_ID)
                    .map_err(|e| e.to_string())?;
            }
            build_habits_api_payload(&db, DEFAULT_PROFILE_ID).map_err(|e| e.to_string())
        }
        ("GET", "/api/companion/captions") => {
            let video_id = query
                .get("videoId")
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty() && s.len() <= 32)
                .ok_or_else(|| "videoId inválido".to_string())?;
            let at_secs = query
                .get("at")
                .and_then(|s| s.parse::<f64>().ok())
                .filter(|v| v.is_finite() && *v >= 0.0)
                .unwrap_or(0.0);
            let lang = query
                .get("lang")
                .map(|s| s.trim().to_ascii_lowercase())
                .filter(|s| !s.is_empty() && s.len() <= 16)
                .unwrap_or_else(|| "es".to_string());
            let cache_key = format!("{video_id}:{lang}");
            let cached = caption_cache()
                .lock()
                .ok()
                .and_then(|map| map.get(&cache_key).cloned());
            let cues = if let Some(hit) = cached {
                hit
            } else {
                let cfg = runtime.config.snapshot();
                let configured = if cfg.cookies_file.trim().is_empty() {
                    None
                } else {
                    Some(cfg.cookies_file.as_str())
                };
                let jar = runtime.cookie_store().load_jar(configured).ok();
                let auth_user = runtime
                    .state
                    .read()
                    .map(|s| s.music_auth_user)
                    .unwrap_or(0);
                let parsed_cues: Result<Vec<CaptionCue>, ()> = match runtime
                    .youtube
                    .fetch_video_details(&video_id, jar.as_ref(), auth_user)
                    .await
                {
                    Ok(details) => {
                        if let Some(track) =
                            select_best_caption_track(&details.caption_tracks, Some(&lang))
                        {
                            runtime
                                .youtube
                                .fetch_subtitle_vtt(&track.base_url, None, jar.as_ref())
                                .await
                                .map(|vtt| parse_vtt_cues(&vtt))
                                .map_err(|_| ())
                        } else {
                            Ok(Vec::new())
                        }
                    }
                    Err(_) => Err(()),
                };
                if let Ok(mut map) = caption_cache().lock() {
                    store_caption_cache_entry(&mut map, cache_key, parsed_cues)
                } else {
                    parsed_cues.unwrap_or_default()
                }
            };
            let caption_window = recent_caption_window(
                &cues,
                at_secs,
                CAPTION_LOOKBACK_SECS,
                CAPTION_WINDOW_MAX_CHARS,
            );
            Ok(json!({
                "ok": true,
                "videoId": video_id,
                "at": at_secs,
                "captionWindow": caption_window,
                "cueCount": cues.len(),
            }))
        }
        ("POST", "/api/companion/settings") => {
            let data_dir = runtime.config.snapshot().data_dir;
            let db = runtime.state.db().map_err(|e| e.to_string())?;
            let mut settings: CompanionSettings =
                load_companion_settings(&db, DEFAULT_PROFILE_ID);
            if let Some(pack_id) = body.get("activePackId").and_then(Value::as_str) {
                let packs = list_packs(&data_dir);
                let normalized = pack_id.trim().to_ascii_lowercase();
                if !packs.iter().any(|p| p.id == normalized) {
                    return Err(format!("Paquete de compañera no encontrado: {normalized}"));
                }
                settings.active_pack_id = normalized;
            }
            if let Some(reduced) = body.get("reducedMotion").and_then(Value::as_bool) {
                settings.reduced_motion = reduced;
            }
            if let Some(fps) = body.get("maxFps").and_then(Value::as_u64) {
                settings.max_fps = normalize_max_fps(fps as u32);
            }
            if let Some(enabled) = body.get("reactionsEnabled").and_then(Value::as_bool) {
                settings.reactions_enabled = enabled;
            }
            if let Some(cd) = body.get("reactionCooldownMs").and_then(Value::as_u64) {
                settings.reaction_cooldown_ms = normalize_cooldown_ms(cd);
            }
            if let Some(mins) = body.get("hubKeepAliveMinutes").and_then(Value::as_u64) {
                settings.hub_keep_alive_minutes = normalize_hub_keep_alive_minutes(mins as u32);
            }
            if let Some(preset) = body.get("personalityPreset").and_then(Value::as_str) {
                settings.personality_preset = normalize_personality_preset(preset);
            }
            if let Some(profile) = body.get("presenceProfile").and_then(Value::as_str) {
                settings.presence_profile = normalize_presence_profile(profile);
            }
            if let Some(spont_tts) = body.get("spontaneousTtsEnabled").and_then(Value::as_bool) {
                settings.spontaneous_tts_enabled = spont_tts;
            }
            if let Some(mem_enabled) = body.get("memoryEnabled").and_then(Value::as_bool) {
                settings.memory_enabled = mem_enabled;
            }
            if let Some(notes) = body.get("memoryNotes").and_then(Value::as_array) {
                let raw_notes = notes
                    .iter()
                    .filter_map(|v| v.as_str().map(str::to_string))
                    .collect();
                settings.memory_notes = normalize_memory_notes(raw_notes);
            }
            if let Some(vision) = body.get("visionEnabled").and_then(Value::as_bool) {
                settings.vision_enabled = vision;
            }
            if let Some(enabled) = body.get("sceneReactionsEnabled").and_then(Value::as_bool) {
                settings.scene_reactions_enabled = enabled;
            }
            if let Some(patch) = body.get("dj").and_then(Value::as_object) {
                let mut prefs = json!(settings.dj);
                for (k, v) in patch {
                    if prefs.get(k).is_some() {
                        prefs[k.as_str()] = v.clone();
                    }
                }
                settings.dj = serde_json::from_value(prefs).map_err(|e| e.to_string())?;
            }
            if let Some(dj_voice) = body.get("djVoiceEnabled").and_then(Value::as_bool) {
                settings.dj_voice_enabled = dj_voice;
            }
            if let Some(assistant_patch) = body.get("assistant").and_then(Value::as_object) {
                if let Some(llm_patch) = assistant_patch.get("llm") {
                    merge_llm_settings(&mut settings.assistant.llm, llm_patch);
                }
                if let Some(tts_patch) = assistant_patch.get("tts") {
                    merge_tts_settings(&mut settings.assistant.tts, tts_patch);
                }
            }
            if let Some(overrides_patch) = body.get("packOverrides").and_then(Value::as_object) {
                let merge_map = |target: &mut HashMap<String, String>,
                                 patch: &serde_json::Map<String, Value>| {
                    for (raw_k, raw_v) in patch {
                        let k = raw_k.trim();
                        if k.is_empty() {
                            continue;
                        }
                        if raw_v.is_null() {
                            target.remove(k);
                        } else if let Some(s) = raw_v.as_str() {
                            let val = s.trim();
                            if val.is_empty() {
                                target.remove(k);
                            } else {
                                target.insert(k.to_string(), val.to_string());
                            }
                        }
                    }
                };
                for (raw_pack_id, pack_patch) in overrides_patch {
                    let pack_id = raw_pack_id.trim().to_ascii_lowercase();
                    if pack_id.is_empty() {
                        continue;
                    }
                    if pack_patch.is_null() {
                        settings.pack_overrides.remove(&pack_id);
                        continue;
                    }
                    if let Some(spec) = pack_patch.as_object() {
                        let entry = settings.pack_overrides.entry(pack_id.clone()).or_default();
                        if let Some(expr_patch) =
                            spec.get("expressionMap").and_then(Value::as_object)
                        {
                            merge_map(&mut entry.expression_map, expr_patch);
                        }
                        if let Some(motion_patch) =
                            spec.get("motionMap").and_then(Value::as_object)
                        {
                            merge_map(&mut entry.motion_map, motion_patch);
                        }
                        if entry.expression_map.is_empty() && entry.motion_map.is_empty() {
                            settings.pack_overrides.remove(&pack_id);
                        }
                    }
                }
            }
            save_companion_settings(&db, &settings).map_err(|e| e.to_string())?;
            companion_state_payload(runtime)
        }
        ("POST", "/api/companion/scene-frame") => {
            let settings = {
                let db = runtime.state.db().map_err(|e| e.to_string())?;
                load_companion_settings(&db, DEFAULT_PROFILE_ID)
            };
            if !settings.scene_reactions_enabled || !settings.vision_enabled
                || settings.presence_profile != "alive" || !settings.assistant.llm.enabled {
                return Err("Análisis de escenas desactivado".into());
            }
            let bytes = runtime.native_host.scene_jpeg()?;
            Ok(json!({"jpeg": encode_base64(&bytes)}))
        }
        ("POST", "/api/companion/assistant/chat") => {
            let settings = {
                let db = runtime.state.db().map_err(|e| e.to_string())?;
                load_companion_settings(&db, DEFAULT_PROFILE_ID)
            };
            let ctx = body.get("context").unwrap_or(&Value::Null);
            let playlists = ctx
                .get("playlists")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v.as_str().map(str::to_string))
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            let channels = ctx
                .get("channels")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v.as_str().map(str::to_string))
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            let avatar_obj = ctx.get("avatar").or_else(|| body.get("avatar"));
            let avatar_expressions = avatar_obj
                .and_then(|a| a.get("expressions"))
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v.as_str().map(|s| s.trim().to_string()))
                        .filter(|s| !s.is_empty())
                        .take(16)
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            let avatar_expression_palette = avatar_obj
                .and_then(|a| a.get("expressionPalette"))
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v.as_str().map(|s| s.trim().to_string()))
                        .filter(|s| !s.is_empty())
                        .take(12)
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            let avatar_toggles = avatar_obj
                .and_then(|a| a.get("toggles"))
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v.as_str().map(|s| s.trim().to_string()))
                        .filter(|s| !s.is_empty())
                        .take(12)
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            let companion_state = ctx
                .get("companionState")
                .or_else(|| body.get("companionState"))
                .and_then(|v| serde_json::from_value::<AssistantCompanionState>(v.clone()).ok());
            let avatar_motions = avatar_obj
                .and_then(|a| a.get("motions"))
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v.as_str().map(|s| s.trim().to_string()))
                        .filter(|s| !s.is_empty())
                        .take(8)
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            let history = body
                .get("history")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|item| {
                            let role = item.get("role")?.as_str()?.trim().to_string();
                            let content = item.get("content")?.as_str()?.trim().to_string();
                            if content.is_empty() {
                                return None;
                            }
                            Some(AssistantHistoryMessage { role, content })
                        })
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            let presence_profile = ctx
                .get("presenceProfile")
                .or_else(|| body.get("presenceProfile"))
                .and_then(Value::as_str)
                .map(normalize_presence_profile)
                .unwrap_or_else(|| settings.presence_profile.clone());
            let trigger_kind = body
                .get("triggerKind")
                .or_else(|| ctx.get("triggerKind"))
                .and_then(Value::as_str)
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            if trigger_kind.as_deref() == Some("spontaneous_scene")
                && (!settings.scene_reactions_enabled || settings.presence_profile != "alive" || !settings.vision_enabled) {
                return Err("Análisis de escenas desactivado".into());
            }
            let media_context = ctx
                .get("mediaContext")
                .or_else(|| body.get("mediaContext"))
                .and_then(|v| serde_json::from_value::<AssistantMediaContext>(v.clone()).ok());
            let memory_notes = if settings.memory_enabled && presence_profile != "eco" {
                settings.memory_notes.clone()
            } else {
                Vec::new()
            };
            let image_data_url = if presence_profile == "alive" && settings.vision_enabled {
                body.get("imageDataUrl")
                    .and_then(Value::as_str)
                    .map(str::to_string)
            } else {
                None
            };
            let image_source = if image_data_url.is_some() {
                body.get("imageSource")
                    .and_then(Value::as_str)
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
            } else {
                None
            };
            let user_text = body
                .get("text")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let habit_brief = {
                let is_spont = trigger_kind
                    .as_deref()
                    .is_some_and(|k| k.starts_with("spontaneous_"));
                let is_greeting = trigger_kind.as_deref() == Some("session_greeting");
                if let Ok(db) = runtime.state.db() {
                    if !is_spont && !is_greeting && !user_text.trim().is_empty() {
                        let _ = observe_user_message_style(&db, DEFAULT_PROFILE_ID, &user_text);
                    }
                    if is_greeting {
                        if let Ok(hs) = db.load_companion_habit_settings(DEFAULT_PROFILE_ID) {
                            if hs.learning_enabled && hs.personalized_greeting_enabled {
                                let _ = db.touch_last_greeting_at(DEFAULT_PROFILE_ID);
                            }
                        }
                    }
                    if presence_profile != "eco" {
                        build_habit_brief_for_prompt(
                            &db,
                            DEFAULT_PROFILE_ID,
                            Local::now().naive_local(),
                        )
                    } else {
                        None
                    }
                } else {
                    None
                }
            };
            let req = AssistantChatRequest {
                text: user_text,
                personality_preset: ctx
                    .get("personalityPreset")
                    .and_then(Value::as_str)
                    .unwrap_or(&settings.personality_preset)
                    .to_string(),
                presence_profile: presence_profile.clone(),
                trigger_kind,
                track_title: ctx
                    .get("trackTitle")
                    .and_then(Value::as_str)
                    .map(str::to_string),
                track_artist: ctx
                    .get("trackArtist")
                    .and_then(Value::as_str)
                    .map(str::to_string),
                audio_only: ctx.get("audioOnly").and_then(Value::as_bool).unwrap_or(false),
                is_playing: ctx.get("isPlaying").and_then(Value::as_bool).unwrap_or(false),
                playlists,
                channels,
                avatar_expressions,
                avatar_expression_palette,
                avatar_toggles,
                avatar_motions,
                companion_state,
                media_context,
                habit_brief,
                memory_notes,
                image_data_url,
                image_source,
                history,
            };
            let res = call_llm_chat(&settings.assistant.llm, &req)
                .await
                .map_err(|e| e.to_string())?;
            let mut out = serde_json::to_value(&res).map_err(|e| e.to_string())?;
            if settings.memory_enabled
                && presence_profile != "eco"
                && !req.text.trim().is_empty()
                && !req.trigger_kind.as_deref().is_some_and(|k| {
                    k == "session_greeting" || k.starts_with("spontaneous_")
                })
                && let Some(note) = res
                    .memory_update
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                && let Ok(db) = runtime.state.db()
            {
                // Settings may have changed while the model was responding.
                let mut settings = load_companion_settings(&db, DEFAULT_PROFILE_ID);
                if !settings.memory_enabled {
                    return Ok(RouteDispatch::Matched(out));
                }
                let mut merged = vec![note.to_string()];
                merged.extend(settings.memory_notes.clone());
                let normalized_notes = normalize_memory_notes(merged);
                if normalized_notes != settings.memory_notes {
                    settings.memory_notes = normalized_notes;
                    if save_companion_settings(&db, &settings).is_err() {
                        return Ok(RouteDispatch::Matched(out));
                    }
                }
                if let Some(obj) = out.as_object_mut() {
                    obj.insert("memoryNotes".to_string(), json!(settings.memory_notes));
                }
            }
            Ok(out)
        }
        ("POST", "/api/companion/assistant/pick-candidate") => {
            let settings = {
                let db = runtime.state.db().map_err(|e| e.to_string())?;
                load_companion_settings(&db, DEFAULT_PROFILE_ID)
            };
            let query = body.get("query").and_then(Value::as_str).unwrap_or("");
            let requested_channel = body
                .get("channel")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let recency = body
                .get("recency")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let present_only = body
                .get("presentOnly")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let candidates: Vec<AssistantSearchCandidate> = body
                .get("candidates")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .enumerate()
                        .filter_map(|(i, v)| {
                            let title = v.get("title").and_then(Value::as_str)?.trim().to_string();
                            if title.is_empty() {
                                return None;
                            }
                            let channel = v
                                .get("channel")
                                .or_else(|| v.get("artist"))
                                .and_then(Value::as_str)
                                .unwrap_or("YouTube")
                                .trim()
                                .to_string();
                            Some(AssistantSearchCandidate {
                                index: i + 1,
                                title,
                                channel,
                                duration_text: v
                                    .get("durationText")
                                    .and_then(Value::as_str)
                                    .map(str::to_string),
                                published_time_text: v
                                    .get("publishedTimeText")
                                    .and_then(Value::as_str)
                                    .map(str::to_string),
                                description_snippet: v
                                    .get("descriptionSnippet")
                                    .and_then(Value::as_str)
                                    .map(str::to_string),
                            })
                        })
                        .collect()
                })
                .unwrap_or_default();
            let pick = pick_search_candidate_with_llm(
                &settings.assistant.llm,
                query,
                requested_channel,
                recency,
                &candidates,
                present_only,
            )
            .await
            .map_err(|e| e.to_string())?;
            serde_json::to_value(pick).map_err(|e| e.to_string())
        }
        ("POST", "/api/companion/assistant/tts") => {
            let settings = {
                let db = runtime.state.db().map_err(|e| e.to_string())?;
                load_companion_settings(&db, DEFAULT_PROFILE_ID)
            };
            let text = body.get("text").and_then(Value::as_str).unwrap_or("");
            let res = call_tts_speech(&settings.assistant.tts, text)
                .await
                .map_err(|e| e.to_string())?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        ("POST", "/api/companion/assistant/voices") => {
            let mut settings = {
                let db = runtime.state.db().map_err(|e| e.to_string())?;
                load_companion_settings(&db, DEFAULT_PROFILE_ID)
            };
            if let Some(patch) = body.get("tts") {
                merge_tts_settings(&mut settings.assistant.tts, patch);
            }
            Ok(match list_tts_voices(&settings.assistant.tts).await {
                Ok(voices) => json!({
                    "ok": true,
                    "mode": settings.assistant.tts.mode,
                    "baseUrl": settings.assistant.tts.base_url,
                    "voices": voices,
                }),
                Err(err) => json!({
                    "ok": false,
                    "mode": settings.assistant.tts.mode,
                    "baseUrl": settings.assistant.tts.base_url,
                    "voices": [],
                    "error": err.to_string(),
                }),
            })
        }
        ("POST", "/api/companion/assistant/models") => {
            let mut llm = {
                let db = runtime.state.db().map_err(|e| e.to_string())?;
                load_companion_settings(&db, DEFAULT_PROFILE_ID).assistant.llm
            };
            if let Some(patch) = body.get("llm") {
                merge_llm_settings(&mut llm, patch);
            }
            playzi_core::assistant::list_llm_models(&llm).await
                .map(|models| json!({ "models": models }))
                .map_err(|e| e.to_string())
        }
        ("POST", "/api/companion/assistant/test") => {
            let mut settings = {
                let db = runtime.state.db().map_err(|e| e.to_string())?;
                load_companion_settings(&db, DEFAULT_PROFILE_ID)
            };
            let target = body
                .get("target")
                .and_then(Value::as_str)
                .unwrap_or("llm")
                .trim()
                .to_ascii_lowercase();
            let res = if target == "tts" {
                if let Some(patch) = body.get("tts") {
                    merge_tts_settings(&mut settings.assistant.tts, patch);
                }
                test_tts_connection(&settings.assistant.tts).await
            } else {
                if let Some(patch) = body.get("llm") {
                    merge_llm_settings(&mut settings.assistant.llm, patch);
                }
                test_llm_connection(&settings.assistant.llm).await
            };
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        ("POST", "/api/companion/packs/restore-default") => {
            let db = runtime.state.db().map_err(|e| e.to_string())?;
            let mut settings = load_companion_settings(&db, DEFAULT_PROFILE_ID);
            settings.active_pack_id = DEFAULT_PACK_ID.to_string();
            save_companion_settings(&db, &settings).map_err(|e| e.to_string())?;
            companion_state_payload(runtime)
        }
        ("POST", "/api/companion/packs/preview") => {
            let data_dir = runtime.config.snapshot().data_dir;
            let pack_id = body
                .get("packId")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "packId es requerido".to_string())?;
            let b64 = body
                .get("pngBase64")
                .and_then(Value::as_str)
                .ok_or_else(|| "pngBase64 es requerido".to_string())?;
            let bytes = decode_base64(b64).map_err(|e| e.to_string())?;
            save_pack_preview_png(&data_dir, pack_id, &bytes).map_err(|e| e.to_string())?;
            let state = companion_state_payload(runtime)?;
            Ok(json!({
                "ok": true,
                "state": state,
            }))
        }
        ("POST", "/api/companion/runtime/install") => {
            let data_dir = runtime.config.snapshot().data_dir;
            let bytes = if let Some(b64) = body.get("scriptBase64").and_then(Value::as_str) {
                decode_base64(b64).map_err(|e| e.to_string())?
            } else if let Some(file_path) = body.get("filePath").and_then(Value::as_str) {
                std::fs::read(file_path.trim())
                    .map_err(|e| format!("No se pudo leer el archivo: {e}"))?
            } else {
                return Err("Se requiere scriptBase64 o filePath".into());
            };
            install_cubism_core_bytes(&data_dir, &bytes).map_err(|e| e.to_string())?;
            let state = companion_state_payload(runtime)?;
            Ok(json!({
                "ok": true,
                "live2dRuntimeReady": true,
                "state": state,
            }))
        }
        ("POST", "/api/companion/packs/import") => {
            let data_dir = runtime.config.snapshot().data_dir;
            let preferred_id = body
                .get("packId")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let activate = body.get("activate").and_then(Value::as_bool).unwrap_or(true);

            let pack = if let Some(b64) = body.get("zipBase64").and_then(Value::as_str) {
                let bytes = decode_base64(b64).map_err(|e| e.to_string())?;
                install_pack_from_zip(&data_dir, &bytes, preferred_id)
                    .map_err(|e| e.to_string())?
            } else if let Some(dir_str) = body.get("directoryPath").and_then(Value::as_str) {
                install_pack_from_dir(&data_dir, Path::new(dir_str.trim()), preferred_id)
                    .map_err(|e| e.to_string())?
            } else {
                return Err("Se requiere zipBase64 o directoryPath".into());
            };

            if activate {
                let db = runtime.state.db().map_err(|e| e.to_string())?;
                let mut settings = load_companion_settings(&db, DEFAULT_PROFILE_ID);
                settings.active_pack_id = pack.id.clone();
                save_companion_settings(&db, &settings).map_err(|e| e.to_string())?;
            }
            let state = companion_state_payload(runtime)?;
            Ok(json!({
                "ok": true,
                "pack": pack,
                "state": state,
            }))
        }
        ("POST", "/api/companion/packs/export") => {
            let data_dir = runtime.config.snapshot().data_dir;
            let pack_id = body
                .get("packId")
                .and_then(Value::as_str)
                .unwrap_or(DEFAULT_PACK_ID);
            let builtin_dir = runtime.root_dir.join("static").join("assets").join("mascot-rig");
            let builtin_opt = builtin_dir.is_dir().then_some(builtin_dir.as_path());
            let (file_name, bytes) =
                export_pack_to_zip(&data_dir, builtin_opt, pack_id).map_err(|e| e.to_string())?;
            let size_bytes = bytes.len();
            let zip_base64 = encode_base64(&bytes);
            Ok(json!({
                "ok": true,
                "fileName": file_name,
                "sizeBytes": size_bytes,
                "zipBase64": zip_base64,
            }))
        }
        ("POST", "/api/companion/placement") => {
            let monitor_id = body
                .get("monitorId")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "monitorId es requerido".to_string())?
                .to_string();
            let x = body.get("x").and_then(Value::as_i64).unwrap_or(0) as i32;
            let y = body.get("y").and_then(Value::as_i64).unwrap_or(0) as i32;
            let scale = clamp_scale(body.get("scale").and_then(Value::as_f64).unwrap_or(1.0));
            let width = body
                .get("width")
                .and_then(Value::as_f64)
                .filter(|w| w.is_finite() && *w >= 190.0)
                .unwrap_or(playzi_core::companion::DEFAULT_COMPANION_WIDTH * scale);
            let height = body
                .get("height")
                .and_then(Value::as_f64)
                .filter(|h| h.is_finite() && *h >= 230.0)
                .unwrap_or(playzi_core::companion::DEFAULT_COMPANION_HEIGHT * scale);
            let placement = MonitorPlacement {
                monitor_id: monitor_id.clone(),
                x,
                y,
                width,
                height,
                scale,
                updated_at: Local::now().to_rfc3339(),
            };
            let db = runtime.state.db().map_err(|e| e.to_string())?;
            let mut settings = load_companion_settings(&db, DEFAULT_PROFILE_ID);
            settings.last_monitor_id = Some(monitor_id.clone());
            settings.monitor_placements.insert(monitor_id, placement);
            save_companion_settings(&db, &settings).map_err(|e| e.to_string())?;
            Ok(json!({ "ok": true, "settings": settings.redacted_for_client() }))
        }
        _ => return Ok(RouteDispatch::Unmatched(body)),
    };

    res.map(RouteDispatch::Matched)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn caption_cache_stores_ok_and_skips_errors() {
        let mut cache = HashMap::new();
        let failed = store_caption_cache_entry(&mut cache, "vid1:es".to_string(), Err(()));
        assert!(failed.is_empty());
        assert!(!cache.contains_key("vid1:es"));

        let cues = vec![CaptionCue {
            start_secs: 0.0,
            end_secs: 2.0,
            text: "hola".to_string(),
        }];
        let stored = store_caption_cache_entry(&mut cache, "vid1:es".to_string(), Ok(cues));
        assert_eq!(stored.len(), 1);
        assert!(cache.contains_key("vid1:es"));

        let empty_ok = store_caption_cache_entry(&mut cache, "vid2:es".to_string(), Ok(Vec::new()));
        assert!(empty_ok.is_empty());
        assert!(cache.contains_key("vid2:es"));
    }
}
