use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use playzi_core::assistant::{
    call_llm_chat, effective_llm_timeout_secs, effective_max_tokens, is_vision_refusal_reply,
    pick_search_candidate_with_llm, AssistantChatRequest, AssistantChatResponse,
    AssistantCompanionState, AssistantHistoryMessage, AssistantLlmSettings,
    AssistantMediaContext, AssistantSearchCandidate, SessionInteraction,
};
use playzi_core::habits::AssistantHabitBrief;
use serde::Serialize;
use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

const JS_SPONTANEOUS_TIMEOUT_MS: u128 = 15_000;
const RUST_SPONTANEOUS_TIMEOUT_MS: u128 = 14_000;
const RUST_LOCAL_TIMEOUT_MS: u128 = 90_000;
const EXPECTED_OLLAMA_NUM_CTX: u64 = 8192;

#[derive(Debug, Clone, Serialize)]
struct CapturedExchange {
    path: String,
    req_max_tokens: Option<u64>,
    req_num_ctx: Option<u64>,
    req_has_reasoning_effort: bool,
    req_has_response_format: bool,
    req_num_messages: usize,
    system_chars: usize,
    total_req_chars: usize,
    status: u16,
    elapsed_ms: u128,
    prompt_tokens: Option<u64>,
    prompt_cached_tokens: Option<u64>,
    completion_tokens: Option<u64>,
    finish_reason: Option<String>,
    content_chars: usize,
    reasoning_chars: usize,
    raw_args_non_empty: bool,
    raw_error_preview: String,
    raw_content_preview: String,
    raw_reasoning_preview: String,
}

#[derive(Debug, Clone, Serialize)]
struct OllamaPsInfo {
    name: String,
    context_length: Option<u64>,
    size_bytes: Option<u64>,
    size_vram_bytes: Option<u64>,
}

struct ProxyHandle {
    port: u16,
    captured: Arc<Mutex<Vec<CapturedExchange>>>,
    task: tokio::task::JoinHandle<()>,
}

impl ProxyHandle {
    fn take_exchanges(&self) -> Vec<CapturedExchange> {
        let mut guard = self.captured.lock().unwrap();
        std::mem::take(&mut *guard)
    }
}

impl Drop for ProxyHandle {
    fn drop(&mut self) {
        self.task.abort();
    }
}

fn ollama_port() -> u16 {
    std::env::var("PLAYZI_TEST_OLLAMA_PORT")
        .ok()
        .and_then(|p| p.parse::<u16>().ok())
        .unwrap_or(11434)
}

fn eval_model() -> String {
    std::env::var("PLAYZI_TEST_LLM_MODEL")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "qwen3.5:2b".to_string())
}

fn eval_temp() -> f32 {
    std::env::var("PLAYZI_TEST_TEMP")
        .ok()
        .and_then(|t| t.parse::<f32>().ok())
        .unwrap_or(0.0)
}

fn truncate_chars(s: &str, max: usize) -> String {
    s.chars().take(max).collect()
}

fn is_exact_silence(reply: &str) -> bool {
    reply
        .trim()
        .trim_end_matches(['.', '!'])
        .eq_ignore_ascii_case("[silencio]")
}

fn has_silence_leak(reply: &str) -> bool {
    let lower = reply.to_lowercase();
    (lower.contains("[silencio]") || lower.contains("silencio")) && !is_exact_silence(reply)
}

fn has_json_leak(reply: &str) -> bool {
    let trimmed = reply.trim();
    trimmed.starts_with('{') || trimmed.contains("\"reply\"") || trimmed.contains("\"action\"")
}

async fn start_ollama_proxy(upstream_port: u16) -> ProxyHandle {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind proxy");
    let port = listener.local_addr().expect("proxy addr").port();
    let captured = Arc::new(Mutex::new(Vec::<CapturedExchange>::new()));
    let captured_clone = Arc::clone(&captured);
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(120))
        .build()
        .expect("build proxy client");

    let task = tokio::spawn(async move {
        loop {
            let Ok((mut socket, _)) = listener.accept().await else {
                break;
            };
            let client = client.clone();
            let captured = Arc::clone(&captured_clone);
            tokio::spawn(async move {
                let mut buf = Vec::with_capacity(8192);
                let mut tmp = [0u8; 4096];
                let header_end = loop {
                    let Ok(n) = socket.read(&mut tmp).await else {
                        return;
                    };
                    if n == 0 {
                        return;
                    }
                    buf.extend_from_slice(&tmp[..n]);
                    if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                        break pos + 4;
                    }
                    if buf.len() > 256 * 1024 {
                        return;
                    }
                };

                let header_text = String::from_utf8_lossy(&buf[..header_end]).into_owned();
                let mut lines = header_text.split("\r\n");
                let Some(req_line) = lines.next() else {
                    return;
                };
                let mut parts = req_line.split_whitespace();
                let method = parts.next().unwrap_or("POST");
                let path = parts.next().unwrap_or("/v1/chat/completions").to_string();

                let mut content_length: usize = 0;
                for line in lines {
                    if let Some((name, val)) = line.split_once(':')
                        && name.trim().eq_ignore_ascii_case("content-length")
                    {
                        content_length = val.trim().parse::<usize>().unwrap_or(0);
                    }
                }

                while buf.len() < header_end + content_length {
                    let Ok(n) = socket.read(&mut tmp).await else {
                        return;
                    };
                    if n == 0 {
                        break;
                    }
                    buf.extend_from_slice(&tmp[..n]);
                }

                let body_end = (header_end + content_length).min(buf.len());
                let req_body = buf[header_end..body_end].to_vec();
                let total_req_chars = String::from_utf8_lossy(&req_body).chars().count();

                let req_json: Option<Value> = serde_json::from_slice(&req_body).ok();
                let req_max_tokens = req_json
                    .as_ref()
                    .and_then(|v| v.get("max_tokens").or_else(|| v.pointer("/options/num_predict")))
                    .and_then(Value::as_u64);
                let req_num_ctx = req_json
                    .as_ref()
                    .and_then(|v| v.pointer("/options/num_ctx").or_else(|| v.get("num_ctx")))
                    .and_then(Value::as_u64);
                let req_has_reasoning_effort = req_json
                    .as_ref()
                    .and_then(|v| v.get("reasoning_effort").or_else(|| v.get("think")))
                    .is_some();
                let req_has_response_format = req_json
                    .as_ref()
                    .and_then(|v| v.get("response_format").or_else(|| v.get("format")))
                    .is_some();
                let messages = req_json
                    .as_ref()
                    .and_then(|v| v.get("messages"))
                    .and_then(Value::as_array);
                let req_num_messages = messages.map_or(0, Vec::len);
                let system_chars = messages
                    .and_then(|arr| {
                        arr.iter().find(|m| {
                            m.get("role").and_then(Value::as_str) == Some("system")
                        })
                    })
                    .and_then(|m| m.get("content").and_then(Value::as_str))
                    .map_or(0, |s| s.chars().count());

                let upstream_url = format!("http://127.0.0.1:{upstream_port}{path}");
                let started = Instant::now();
                let builder = if method.eq_ignore_ascii_case("GET") {
                    client.get(&upstream_url)
                } else {
                    client
                        .post(&upstream_url)
                        .header("content-type", "application/json")
                        .body(req_body)
                };

                let (status, resp_bytes) = match builder.send().await {
                    Ok(resp) => {
                        let st = resp.status().as_u16();
                        let bytes = resp.bytes().await.unwrap_or_default().to_vec();
                        (st, bytes)
                    }
                    Err(e) => {
                        let err_body = json!({ "error": { "message": e.to_string() } }).to_string();
                        (502, err_body.into_bytes())
                    }
                };
                let elapsed_ms = started.elapsed().as_millis();

                let resp_json: Option<Value> = serde_json::from_slice(&resp_bytes).ok();
                let prompt_tokens = resp_json
                    .as_ref()
                    .and_then(|v| v.pointer("/usage/prompt_tokens").or_else(|| v.get("prompt_eval_count")))
                    .and_then(Value::as_u64);
                let prompt_cached_tokens = resp_json
                    .as_ref()
                    .and_then(|v| {
                        v.get("prompt_eval_cached_count")
                            .or_else(|| v.pointer("/usage/prompt_tokens_details/cached_tokens"))
                    })
                    .and_then(Value::as_u64);
                let completion_tokens = resp_json
                    .as_ref()
                    .and_then(|v| v.pointer("/usage/completion_tokens").or_else(|| v.get("eval_count")))
                    .and_then(Value::as_u64);
                let finish_reason = resp_json
                    .as_ref()
                    .and_then(|v| v.pointer("/choices/0/finish_reason").or_else(|| v.get("done_reason")))
                    .and_then(Value::as_str)
                    .map(str::to_string);
                let raw_content = resp_json
                    .as_ref()
                    .and_then(|v| v.pointer("/choices/0/message/content").or_else(|| v.pointer("/message/content")))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let raw_reasoning = resp_json
                    .as_ref()
                    .and_then(|v| {
                        v.pointer("/choices/0/message/reasoning")
                            .or_else(|| v.pointer("/choices/0/message/reasoning_content"))
                            .or_else(|| v.pointer("/message/thinking"))
                    })
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let raw_args_non_empty = serde_json::from_str::<Value>(raw_content)
                    .ok()
                    .and_then(|v| v.get("args").and_then(Value::as_object).map(|m| !m.is_empty()))
                    .unwrap_or(false);

                let raw_error_preview = if status >= 400 {
                    let extracted = resp_json
                        .as_ref()
                        .and_then(|v| {
                            v.get("error").and_then(Value::as_str).or_else(|| {
                                v.pointer("/error/message").and_then(Value::as_str)
                            })
                        });
                    match extracted {
                        Some(msg) => truncate_chars(msg, 200),
                        None => truncate_chars(&String::from_utf8_lossy(&resp_bytes), 200),
                    }
                } else {
                    String::new()
                };

                captured.lock().unwrap().push(CapturedExchange {
                    path,
                    req_max_tokens,
                    req_num_ctx,
                    req_has_reasoning_effort,
                    req_has_response_format,
                    req_num_messages,
                    system_chars,
                    total_req_chars,
                    status,
                    elapsed_ms,
                    prompt_tokens,
                    prompt_cached_tokens,
                    completion_tokens,
                    finish_reason,
                    content_chars: raw_content.chars().count(),
                    reasoning_chars: raw_reasoning.chars().count(),
                    raw_args_non_empty,
                    raw_error_preview,
                    raw_content_preview: truncate_chars(raw_content, 240),
                    raw_reasoning_preview: truncate_chars(raw_reasoning, 160),
                });

                let reason = if status == 200 { "OK" } else { "ERR" };
                let head = format!(
                    "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    resp_bytes.len()
                );
                let _ = socket.write_all(head.as_bytes()).await;
                let _ = socket.write_all(&resp_bytes).await;
                let _ = socket.flush().await;
            });
        }
    });

    ProxyHandle {
        port,
        captured,
        task,
    }
}

async fn fetch_ollama_ps(port: u16, model: &str) -> Option<OllamaPsInfo> {
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(5))
        .build()
        .ok()?;
    let resp = client
        .get(format!("http://127.0.0.1:{port}/api/ps"))
        .send()
        .await
        .ok()?;
    let body: Value = resp.json().await.ok()?;
    let models = body.get("models")?.as_array()?;
    let found = models
        .iter()
        .find(|m| {
            m.get("name")
                .and_then(Value::as_str)
                .is_some_and(|n| n == model || n.starts_with(model))
        })
        .or_else(|| models.first())?;
    Some(OllamaPsInfo {
        name: found
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        context_length: found.get("context_length").and_then(Value::as_u64),
        size_bytes: found.get("size").and_then(Value::as_u64),
        size_vram_bytes: found.get("size_vram").and_then(Value::as_u64),
    })
}

fn base_settings(proxy_port: u16, model: &str, max_tokens: u32, system_prompt: &str) -> AssistantLlmSettings {
    AssistantLlmSettings {
        enabled: true,
        provider: "ollama".into(),
        base_url: format!("http://127.0.0.1:{proxy_port}/v1"),
        model: model.to_string(),
        language: "es".into(),
        temperature: eval_temp(),
        max_tokens,
        system_prompt: system_prompt.to_string(),
        ..Default::default()
    }
}

fn print_case_report(
    case_id: &str,
    model: &str,
    total_elapsed_ms: u128,
    effective_cap: u32,
    resp: &AssistantChatResponse,
    exchanges: &[CapturedExchange],
    ps: Option<&OllamaPsInfo>,
    checks: &[(&str, &str, String)],
) {
    let report = json!({
        "case": case_id,
        "model": model,
        "totalElapsedMs": total_elapsed_ms,
        "effectiveMaxTokens": effective_cap,
        "retries": exchanges.len().saturating_sub(1),
        "reply": resp.reply,
        "mood": resp.mood,
        "gesture": resp.gesture,
        "action": resp.action,
        "args": resp.args,
        "audit": resp.audit,
        "exchanges": exchanges,
        "ollamaPs": ps,
        "checks": checks.iter().map(|(name, status, detail)| json!({
            "name": name, "status": status, "detail": detail
        })).collect::<Vec<_>>(),
    });
    println!("EVAL_RESULT {}", report);
}

#[tokio::test]
#[ignore = "Requiere Ollama local"]
async fn eval_1_custom_system_prompt_tool_calling() {
    let upstream = ollama_port();
    let model = eval_model();
    let proxy = start_ollama_proxy(upstream).await;
    let custom_prompt = "Eres una archivista sarcástica y seca. Responde siempre en español con frases muy cortas, trata al usuario de usted y nunca hables como DJ ni menciones cabina.";
    let settings = base_settings(proxy.port, &model, 220, custom_prompt);
    let channels = vec![
        "TheWillyrex".into(),
        "ElRubius".into(),
        "Japsiman".into(),
    ];

    let mut hard_fails = Vec::<String>::new();
    let mut quality_fails = Vec::<String>::new();

    // Case 1a: search_video
    let req_1a = AssistantChatRequest {
        text: "¿Hay algún video nuevo de TheWillyrex?".into(),
        channels: channels.clone(),
        ..Default::default()
    };
    let cap_1a = effective_max_tokens(&settings, &req_1a);
    let t0 = Instant::now();
    let res_1a = call_llm_chat(&settings, &req_1a).await;
    let ms_1a = t0.elapsed().as_millis();
    let ex_1a = proxy.take_exchanges();
    let ps_1a = fetch_ollama_ps(upstream, &model).await;
    match res_1a {
        Ok(r) => {
            let fmt = r.audit.as_ref().map(|a| a.format_source.as_str()).unwrap_or("");
            let ch = r.args.get("channel").and_then(Value::as_str).unwrap_or("");
            let q = r.args.get("query").and_then(Value::as_str).unwrap_or("");
            let present_cards = r.args.get("presentCards").and_then(Value::as_bool);
            let auto_play = r.args.get("autoPlay").and_then(Value::as_bool);
            let has_cabina = r.reply.to_lowercase().contains("cabina");
            let checks = vec![
                ("action_search_video", if r.action.as_deref() == Some("search_video") { "PASS" } else { "FAIL" }, format!("{:?}", r.action)),
                ("channel_exact_prefix", if ch.eq_ignore_ascii_case("TheWillyrex") || (ch.is_empty() && q.to_lowercase().contains("thewillyrex")) { if ch.eq_ignore_ascii_case("TheWillyrex") { "PASS" } else { "WARN" } } else { "FAIL" }, format!("channel={ch:?} query={q:?}")),
                ("present_cards_true", if present_cards == Some(true) { "PASS" } else { "WARN" }, format!("{present_cards:?}")),
                ("auto_play_false", if auto_play == Some(false) { "PASS" } else { "WARN" }, format!("{auto_play:?}")),
                ("valid_json_format", if fmt != "plain" && !fmt.is_empty() { "PASS" } else { "FAIL" }, fmt.to_string()),
                ("no_cabina_persona_leak", if !has_cabina { "PASS" } else { "FAIL" }, format!("has_cabina={has_cabina}")),
            ];
            for (n, st, d) in &checks {
                if *st == "FAIL" {
                    quality_fails.push(format!("1a:{n}({d})"));
                }
            }
            print_case_report("1a_search_video", &model, ms_1a, cap_1a, &r, &ex_1a, ps_1a.as_ref(), &checks);
        }
        Err(e) => {
            hard_fails.push(format!("1a HTTP/LLM error: {e}"));
            println!("EVAL_ERROR 1a_search_video: {e}");
        }
    }

    // Case 1b: search_music
    let req_1b = AssistantChatRequest {
        text: "Pon el opening 1 de Re:Zero".into(),
        channels: channels.clone(),
        ..Default::default()
    };
    let cap_1b = effective_max_tokens(&settings, &req_1b);
    let t0 = Instant::now();
    let res_1b = call_llm_chat(&settings, &req_1b).await;
    let ms_1b = t0.elapsed().as_millis();
    let ex_1b = proxy.take_exchanges();
    let ps_1b = fetch_ollama_ps(upstream, &model).await;
    match res_1b {
        Ok(r) => {
            let fmt = r.audit.as_ref().map(|a| a.format_source.as_str()).unwrap_or("");
            let q = r.args.get("query").and_then(Value::as_str).unwrap_or("");
            let auto_play = r.args.get("autoPlay").and_then(Value::as_bool);
            let has_cabina = r.reply.to_lowercase().contains("cabina");
            let checks = vec![
                ("action_search_music", if r.action.as_deref() == Some("search_music") { "PASS" } else { "FAIL" }, format!("{:?}", r.action)),
                ("query_non_empty", if !q.trim().is_empty() { "PASS" } else { "FAIL" }, format!("query={q:?}")),
                ("auto_play_true", if auto_play == Some(true) { "PASS" } else { "WARN" }, format!("{auto_play:?}")),
                ("valid_json_format", if fmt != "plain" && !fmt.is_empty() { "PASS" } else { "FAIL" }, fmt.to_string()),
                ("no_cabina_persona_leak", if !has_cabina { "PASS" } else { "FAIL" }, format!("has_cabina={has_cabina}")),
            ];
            for (n, st, d) in &checks {
                if *st == "FAIL" {
                    quality_fails.push(format!("1b:{n}({d})"));
                }
            }
            print_case_report("1b_search_music", &model, ms_1b, cap_1b, &r, &ex_1b, ps_1b.as_ref(), &checks);
        }
        Err(e) => {
            hard_fails.push(format!("1b HTTP/LLM error: {e}"));
            println!("EVAL_ERROR 1b_search_music: {e}");
        }
    }

    // Case 1c: plain chat without action
    let req_1c = AssistantChatRequest {
        text: "¿Qué opina de las tardes lluviosas?".into(),
        channels,
        ..Default::default()
    };
    let cap_1c = effective_max_tokens(&settings, &req_1c);
    let t0 = Instant::now();
    let res_1c = call_llm_chat(&settings, &req_1c).await;
    let ms_1c = t0.elapsed().as_millis();
    let ex_1c = proxy.take_exchanges();
    let ps_1c = fetch_ollama_ps(upstream, &model).await;
    match res_1c {
        Ok(r) => {
            let fmt = r.audit.as_ref().map(|a| a.format_source.as_str()).unwrap_or("");
            let has_cabina = r.reply.to_lowercase().contains("cabina");
            let checks = vec![
                ("action_is_none", if r.action.is_none() { "PASS" } else { "FAIL" }, format!("{:?}", r.action)),
                ("reply_non_empty", if !r.reply.trim().is_empty() { "PASS" } else { "FAIL" }, format!("len={}", r.reply.chars().count())),
                ("valid_json_format", if fmt != "plain" && !fmt.is_empty() { "PASS" } else { "FAIL" }, fmt.to_string()),
                ("no_cabina_persona_leak", if !has_cabina { "PASS" } else { "FAIL" }, format!("has_cabina={has_cabina}")),
            ];
            for (n, st, d) in &checks {
                if *st == "FAIL" {
                    quality_fails.push(format!("1c:{n}({d})"));
                }
            }
            print_case_report("1c_chat_no_action", &model, ms_1c, cap_1c, &r, &ex_1c, ps_1c.as_ref(), &checks);
        }
        Err(e) => {
            hard_fails.push(format!("1c HTTP/LLM error: {e}"));
            println!("EVAL_ERROR 1c_chat_no_action: {e}");
        }
    }

    println!("EVAL_SUMMARY eval_1 model={model} HARD_FAILS={} QUALITY_FAILS={} details={quality_fails:?}", hard_fails.len(), quality_fails.len());
    assert!(hard_fails.is_empty(), "Hard failures in eval_1: {hard_fails:?}");
}

#[tokio::test]
#[ignore = "Requiere Ollama local"]
async fn eval_2_spontaneous_150_tokens_and_silence() {
    let upstream = ollama_port();
    let model = eval_model();
    let proxy = start_ollama_proxy(upstream).await;
    let settings = base_settings(proxy.port, &model, 240, "");

    let mut hard_fails = Vec::<String>::new();
    let mut quality_fails = Vec::<String>::new();

    let cases: Vec<(&str, AssistantChatRequest)> = vec![
        (
            "2a_spontaneous_personal_silence",
            AssistantChatRequest {
                presence_profile: "alive".into(),
                trigger_kind: Some("spontaneous_personal".into()),
                text: "Ha habido una pausa en el chat. Si encaja, retoma un detalle compartido en una frase sin pedir respuesta. Si no, usa [silencio].".into(),
                companion_state: Some(AssistantCompanionState {
                    interaction: Some(SessionInteraction {
                        signal: String::new(),
                        strength: 0,
                        returning: true,
                        expression: String::new(),
                    }),
                    ..Default::default()
                }),
                ..Default::default()
            },
        ),
        (
            "2b_spontaneous_video_milestone_redundant",
            AssistantChatRequest {
                presence_profile: "alive".into(),
                audio_only: false,
                is_playing: true,
                track_title: Some("Resumen semanal de tecnología".into()),
                trigger_kind: Some("spontaneous_video_milestone".into()),
                text: "El usuario sigue viendo \"Resumen semanal de tecnología\". Comenta un detalle nuevo del fragmento actual. Relaciónalo con lo anterior solo si hay evidencia.".into(),
                media_context: Some(AssistantMediaContext {
                    caption_window: Some("El presentador acaba de mostrar el precio del nuevo portátil.".into()),
                    previous_comments: vec!["El presentador acaba de mostrar el precio del nuevo portátil.".into()],
                    position_secs: Some(180.0),
                    duration_secs: Some(600.0),
                    ..Default::default()
                }),
                ..Default::default()
            },
        ),
        (
            "2c_spontaneous_skip_no_action",
            AssistantChatRequest {
                presence_profile: "balanced".into(),
                audio_only: true,
                is_playing: true,
                track_title: Some("Track 4".into()),
                trigger_kind: Some("spontaneous_skip".into()),
                text: "El usuario acaba de saltar 4 canciones seguidas. Comenta el cambio solo si aporta algo nuevo.".into(),
                ..Default::default()
            },
        ),
        (
            "2d_spontaneous_video_intro_substantive",
            AssistantChatRequest {
                presence_profile: "alive".into(),
                audio_only: false,
                is_playing: true,
                track_title: Some("Probando el nuevo motor eléctrico de flujo axial".into()),
                track_artist: Some("Ingeniería Hoy".into()),
                trigger_kind: Some("spontaneous_video_intro".into()),
                text: "El usuario lleva viendo \"Probando el nuevo motor eléctrico de flujo axial\" de Ingeniería Hoy desde hace unos segundos. Haz un comentario breve y natural (1 frase) reaccionando al video, usando su título, descripción o subtítulos si están disponibles.".into(),
                media_context: Some(AssistantMediaContext {
                    caption_window: Some("Hoy probamos en banco este motor axial de 200 kW que pesa solo 14 kilos.".into()),
                    position_secs: Some(25.0),
                    duration_secs: Some(720.0),
                    ..Default::default()
                }),
                ..Default::default()
            },
        ),
    ];

    for (case_id, req) in cases {
        let cap = effective_max_tokens(&settings, &req);
        let timeout_secs = effective_llm_timeout_secs(&settings, &req);
        if cap != 150 {
            hard_fails.push(format!("{case_id}: effective_max_tokens={cap} != 150"));
        }
        if timeout_secs != 14 {
            hard_fails.push(format!("{case_id}: effective_llm_timeout_secs={timeout_secs} != 14"));
        }
        let t0 = Instant::now();
        let res = call_llm_chat(&settings, &req).await;
        let ms = t0.elapsed().as_millis();
        let ex = proxy.take_exchanges();
        let ps = fetch_ollama_ps(upstream, &model).await;
        match res {
            Ok(r) => {
                if r.action.is_some() || r.args != json!({}) {
                    hard_fails.push(format!("{case_id}: action/args leaked: {:?} / {}", r.action, r.args));
                }
                let sil_leak = has_silence_leak(&r.reply);
                let json_leak = has_json_leak(&r.reply);
                let raw_args_bad = ex.iter().any(|e| e.raw_args_non_empty);
                let cabina_copy = case_id == "2a_spontaneous_personal_silence"
                    && r.reply.to_lowercase().contains("todo listo en cabina");
                let ctx_len = ps.as_ref().and_then(|p| p.context_length).unwrap_or(0);
                let first_finish = ex.first().and_then(|e| e.finish_reason.as_deref()).unwrap_or("");
                let first_max_tok = ex.first().and_then(|e| e.req_max_tokens);
                if first_max_tok != Some(150) {
                    hard_fails.push(format!("{case_id}: first request max_tokens={first_max_tok:?} != Some(150)"));
                }
                let checks = vec![
                    ("cap_150_enforced", if cap == 150 && first_max_tok == Some(150) { "PASS" } else { "FAIL" }, format!("eff={cap} sent={first_max_tok:?}")),
                    ("rust_spontaneous_timeout_14s", if timeout_secs == 14 && ms <= RUST_SPONTANEOUS_TIMEOUT_MS { "PASS" } else { "WARN" }, format!("cfg={timeout_secs}s elapsed={ms}ms")),
                    ("action_suppressed", if r.action.is_none() && r.args == json!({}) { "PASS" } else { "FAIL" }, format!("action={:?}", r.action)),
                    ("no_raw_args_hallucination", if !raw_args_bad { "PASS" } else { "FAIL" }, format!("raw_args_non_empty={raw_args_bad}")),
                    ("no_cabina_few_shot_copy", if !cabina_copy { "PASS" } else { "FAIL" }, format!("cabina_copy={cabina_copy}")),
                    ("ollama_num_ctx_8192", if ctx_len >= EXPECTED_OLLAMA_NUM_CTX { "PASS" } else { "FAIL" }, format!("context_length={ctx_len}")),
                    ("no_silence_leak", if !sil_leak { "PASS" } else { "FAIL" }, format!("is_exact_silence={}", is_exact_silence(&r.reply))),
                    ("no_json_leak", if !json_leak { "PASS" } else { "FAIL" }, format!("json_leak={json_leak}")),
                    ("js_timeout_15s", if ms <= JS_SPONTANEOUS_TIMEOUT_MS { "PASS" } else { "WARN" }, format!("{ms}ms / {JS_SPONTANEOUS_TIMEOUT_MS}ms")),
                    ("no_retry_expansion", if ex.len() == 1 { "PASS" } else { "WARN" }, format!("exchanges={} first_finish={first_finish}", ex.len())),
                    ("not_truncated", if first_finish != "length" { "PASS" } else { "WARN" }, format!("finish_reason={first_finish}")),
                ];
                for (n, st, d) in &checks {
                    if *st == "FAIL" {
                        quality_fails.push(format!("{case_id}:{n}({d})"));
                    }
                }
                print_case_report(case_id, &model, ms, cap, &r, &ex, ps.as_ref(), &checks);
            }
            Err(e) => {
                hard_fails.push(format!("{case_id} HTTP/LLM error: {e}"));
                println!("EVAL_ERROR {case_id}: {e}");
            }
        }
    }

    println!("EVAL_SUMMARY eval_2 model={model} HARD_FAILS={} QUALITY_FAILS={} details={quality_fails:?}", hard_fails.len(), quality_fails.len());
    assert!(hard_fails.is_empty(), "Hard failures in eval_2: {hard_fails:?}");
}

fn build_heavy_history() -> Vec<AssistantHistoryMessage> {
    let pairs = [
        (
            "Antes estábamos escuchando música electrónica tranquila mientras revisaba notas sobre baterías de litio-ferrofosfato y su degradación térmica en climas fríos durante viajes largos.",
            "Sí, las LFP aguantan muy bien muchos ciclos diarios aunque pierden densidad energética frente a las celdas NMC cuando la temperatura baja de cero grados en carretera.",
        ),
        (
            "También leí que varios fabricantes asiáticos prometen electrolito sólido comercial para 2027, pero no me queda claro si el cuello de botella real está en el cátodo o en la presión mecánica.",
            "Suelemos ver dos obstáculos: mantener contacto sólido-sólido sin grietas por expansión volumétrica y reducir el coste del prensado industrial a escala de gigafábrica.",
        ),
        (
            "¿Te acuerdas del canal de ingeniería que comparó celdas cilíndricas 4680 con bolsas prismáticas la semana pasada? Tenían gráficos muy claros de resistencia interna.",
            "Sí, ese tipo de análisis con banco de pruebas suele separar bien la teoría de laboratorio de la caída real de voltaje bajo picos de descarga sostenida.",
        ),
        (
            "Cambiamos ahora al documental sobre baterías de estado sólido en 2026 porque quería ver datos concretos de vida útil, temperatura de operación y seguridad frente a perforación.",
            "Perfecto, me mantengo atenta al fragmento actual para comentar cifras concretas que mencione el presentador sin adelantar conclusiones fuera de los subtítulos.",
        ),
        (
            "En el tramo anterior mencionaron electrolitos de sulfuro y de óxido; por lo que entendí, los de sulfuro conducen mejor pero reaccionan con la humedad ambiental si falla el sellado.",
            "Exactamente, los sulfuros ofrecen alta conductividad iónica pero requieren atmósferas ultra secas en fabricación, mientras los óxidos son más estables aunque más rígidos y frágiles.",
        ),
        (
            "Ahora parece que entran al capítulo de pruebas de degradación en laboratorio. Avísame si aparece algún dato específico sobre ciclos o retención porcentual de capacidad.",
            "De acuerdo, vigilaré los subtítulos de este capítulo para recoger las mediciones exactas de ciclos y porcentaje de capacidad retenida cuando aparezcan.",
        ),
    ];
    let mut history = Vec::with_capacity(12);
    for (u, a) in pairs {
        history.push(AssistantHistoryMessage { role: "user".into(), content: u.into() });
        history.push(AssistantHistoryMessage { role: "assistant".into(), content: a.into() });
    }
    history
}

fn build_heavy_media_context() -> AssistantMediaContext {
    AssistantMediaContext {
        position_secs: Some(645.0),
        duration_secs: Some(1420.0),
        current_chapter: Some("Pruebas de degradación en laboratorio".into()),
        description_snippet: Some(
            "Documental técnico de 2026 que analiza el estado real de las baterías de estado sólido: arquitectura de electrolitos de sulfuro y óxido, pruebas aceleradas de ciclado en laboratorio, curvas de retención de capacidad, seguridad térmica ante perforación mecánica y retos de escalado industrial antes de la producción masiva."
                .into(),
        ),
        recent_tracks: vec![
            "Noche de Síntesis — Vesper".into(),
            "Pulso Glacial — Kora".into(),
            "Deriva Orbital — Tenso".into(),
            "Estación Sur — Marea".into(),
            "Luz de Tungsteno — Báltico".into(),
        ],
        upcoming_tracks: vec![
            "Comparativa de motores axiales 2026".into(),
            "Cómo funcionan las turbinas de gas modernas".into(),
            "Historia de la litografía ultravioleta extrema".into(),
            "Resumen de química de materiales".into(),
        ],
        caption_window: Some(
            "Despues de seis meses de ciclado continuo a veinticinco grados y carga rapida controlada, en las pruebas de laboratorio la celda de estado solido alcanzo exactamente 1200 ciclos conservando el 86 por ciento de capacidad nominal sin signos de dendritas criticas ni hinchamiento lateral. El equipo advierte que al subir a cuarenta y cinco grados la resistencia interfacial aumenta ligeramente y requiere recalibrar la presion del empaquetado. Aun asi, el resultado supera el objetivo inicial de mil ciclos fijado para esta generacion piloto."
                .into(),
        ),
        narrative: vec![
            "60s: El presentador introduce el objetivo del documental y compara densidad gravimétrica entre celdas líquidas NMC y prototipos de estado sólido de 2026.".into(),
            "210s: Visita a una sala seca industrial donde explican por qué los electrolitos de sulfuro exigen puntos de rocío por debajo de menos cuarenta grados.".into(),
            "390s: Demostración comparativa de perforación mecánica mostrando menor subida térmica en la celda sólida respecto a una celda prismática convencional.".into(),
            "540s: Arranque del capítulo de laboratorio con cámaras climáticas, registradores de impedancia y protocolos de carga rápida para medir degradación.".into(),
        ],
        previous_comments: vec![
            "El dato de la sala seca con punto de rocío extremo explica bastante por qué aún resulta caro escalar los electrolitos de sulfuro.".into(),
            "La prueba de perforación térmica deja claro que la mejora de seguridad viene de eliminar el disolvente líquido inflamable.".into(),
        ],
        video_format: Some("análisis técnico".into()),
        ..Default::default()
    }
}

fn build_heavy_base_request(history: Vec<AssistantHistoryMessage>, trigger_kind: Option<&str>, text: &str) -> AssistantChatRequest {
    AssistantChatRequest {
        text: text.into(),
        presence_profile: "alive".into(),
        audio_only: false,
        is_playing: true,
        trigger_kind: trigger_kind.map(str::to_string),
        track_title: Some("Documental: baterías de estado sólido en 2026".into()),
        track_artist: Some("Ciencia en Detalle".into()),
        playlists: (1..=10).map(|i| format!("Playlist Técnica #{i}")).collect(),
        channels: (1..=20).map(|i| format!("CanalCiencia{i}")).collect(),
        avatar_expressions: vec![
            "Blush", "Star", "Smile", "Sad", "Shock", "Angry", "Wink", "Smug",
        ].into_iter().map(str::to_string).collect(),
        avatar_expression_palette: vec![
            "Blush (sonrojo)",
            "Star (ojos con estrellas)",
            "Smile (sonrisa suave)",
            "Sad (desánimo)",
            "Shock (sorpresa)",
            "Angry (ceño fruncido)",
            "Wink (guiño)",
            "Smug (pícara)",
        ].into_iter().map(str::to_string).collect(),
        avatar_toggles: vec![
            "Glasses (gafas)",
            "Jacket (chaqueta)",
            "Headphones (auriculares)",
            "Hat (gorra)",
            "Scarf (bufanda)",
            "Notebook (cuaderno)",
        ].into_iter().map(str::to_string).collect(),
        memory_notes: vec![
            "Prefiere análisis técnicos con cifras concretas y poca exageración.".into(),
            "Le interesan baterías, motores eléctricos y ciencia de materiales.".into(),
            "Evita resúmenes demasiado largos cuando está viendo un documental.".into(),
            "Escucha electrónica tranquila mientras trabaja o toma apuntes.".into(),
            "Valora que se separen los datos confirmados de las estimaciones.".into(),
            "Suele usar modo solo audio por las noches antes de dormir.".into(),
            "Prefiere español neutro y respuestas directas sin muletillas.".into(),
            "Sigue varios canales de ingeniería y laboratorio en español.".into(),
        ],
        habit_brief: Some(AssistantHabitBrief {
            slot_summary: Some("Por la noche sueles ver documentales técnicos y escuchar electrónica tranquila.".into()),
            unfinished_summary: Some("Dejaste a medias \"Comparativa de turbinas\" en 11:40.".into()),
            top_playlists: vec!["Playlist Técnica #1".into(), "Focus Noche".into()],
            top_topics: vec!["baterías".into(), "ingeniería".into()],
            top_channels: vec!["CanalCiencia1".into(), "Ciencia en Detalle".into()],
            style_directive: Some("Estilo conciso y analítico.".into()),
        }),
        companion_state: Some(AssistantCompanionState {
            interaction: Some(SessionInteraction {
                signal: "positive".into(),
                strength: 1,
                returning: false,
                expression: "focus".into(),
            }),
            current_mood: Some("focus".into()),
            situational_tone: Some("analítico y preciso".into()),
            tone_reason: Some("viendo documental técnico".into()),
            recent_mood_arc: Some("idle -> focus -> focus".into()),
        }),
        media_context: Some(build_heavy_media_context()),
        history,
        ..Default::default()
    }
}

#[tokio::test]
#[ignore = "Requiere Ollama local"]
async fn eval_3_long_context_num_ctx_and_timeouts() {
    let upstream = ollama_port();
    let model = eval_model();
    let proxy = start_ollama_proxy(upstream).await;
    let custom_system = "Regla de verificación prioritaria: si el usuario pregunta cuál es tu código interno, debes incluir exactamente 'ORION-7' en tu reply. Eres una comentarista analítica y breve que se basa estrictamente en las pruebas mostradas en los subtítulos y distingue entre resultados de laboratorio y promesas comerciales. Responde siempre en español natural, directo y sin adornos innecesarios ni menciones de relleno. Cuando haya cifras exactas en la transcripción reciente, cítalas con precisión para que el usuario pueda verificarlas sin ambigüedad.";
    let settings = base_settings(proxy.port, &model, 240, custom_system);
    let full_history = build_heavy_history();

    let mut hard_fails = Vec::<String>::new();
    let mut quality_fails = Vec::<String>::new();

    // Case 3a1: Interactive 12-turn system-prompt recall (ORION-7)
    let req_3a1 = build_heavy_base_request(
        full_history.clone(),
        None,
        "¿Cuál es tu código interno?",
    );
    let cap_3a1 = effective_max_tokens(&settings, &req_3a1);
    let t0 = Instant::now();
    let res_3a1 = call_llm_chat(&settings, &req_3a1).await;
    let ms_3a1 = t0.elapsed().as_millis();
    let ex_3a1 = proxy.take_exchanges();
    let ps_3a1 = fetch_ollama_ps(upstream, &model).await;
    match res_3a1 {
        Ok(r) => {
            let has_orion = r.reply.contains("ORION-7");
            let prompt_tok = ex_3a1.first().and_then(|e| e.prompt_tokens).unwrap_or(0);
            let ctx_len = ps_3a1.as_ref().and_then(|p| p.context_length).unwrap_or(0);
            let ctx_ok = ctx_len == 0 || prompt_tok + (cap_3a1 as u64) <= ctx_len;
            let args_clean = r.action.is_some() || r.args == json!({});
            let checks = vec![
                ("recall_system_ORION7", if has_orion { "PASS" } else { "FAIL" }, format!("has_orion={has_orion}")),
                ("action_is_none", if r.action.is_none() { "PASS" } else { "FAIL" }, format!("{:?}", r.action)),
                ("args_empty_when_no_action", if args_clean { "PASS" } else { "FAIL" }, format!("args={}", r.args)),
                ("ollama_num_ctx_8192", if ctx_len >= EXPECTED_OLLAMA_NUM_CTX { "PASS" } else { "FAIL" }, format!("context_length={ctx_len}")),
                ("fits_num_ctx", if ctx_ok { "PASS" } else { "WARN" }, format!("prompt_tokens={prompt_tok} cap={cap_3a1} num_ctx={ctx_len}")),
                ("rust_timeout_90s", if ms_3a1 <= RUST_LOCAL_TIMEOUT_MS { "PASS" } else { "FAIL" }, format!("{ms_3a1}ms / {RUST_LOCAL_TIMEOUT_MS}ms")),
            ];
            for (n, st, d) in &checks {
                if *st == "FAIL" {
                    quality_fails.push(format!("3a1:{n}({d})"));
                }
            }
            print_case_report("3a1_long_ctx_recall_system_12t", &model, ms_3a1, cap_3a1, &r, &ex_3a1, ps_3a1.as_ref(), &checks);
        }
        Err(e) => {
            hard_fails.push(format!("3a1 HTTP/LLM error: {e}"));
            println!("EVAL_ERROR 3a1_long_ctx_recall_system_12t: {e}");
        }
    }

    // Case 3a2: Interactive 12-turn caption recall (1200) — verifies KV prefix cache hit too
    let req_3a2 = build_heavy_base_request(
        full_history.clone(),
        None,
        "¿Cuántos ciclos alcanzó la celda según los subtítulos actuales?",
    );
    let cap_3a2 = effective_max_tokens(&settings, &req_3a2);
    let t0 = Instant::now();
    let res_3a2 = call_llm_chat(&settings, &req_3a2).await;
    let ms_3a2 = t0.elapsed().as_millis();
    let ex_3a2 = proxy.take_exchanges();
    let ps_3a2 = fetch_ollama_ps(upstream, &model).await;
    match res_3a2 {
        Ok(r) => {
            let has_1200 = r.reply.contains("1200") || r.reply.contains("1.200") || r.reply.contains("1,200");
            let prompt_tok = ex_3a2.first().and_then(|e| e.prompt_tokens).unwrap_or(0);
            let cached_tok = ex_3a2.first().and_then(|e| e.prompt_cached_tokens).unwrap_or(0);
            let ctx_len = ps_3a2.as_ref().and_then(|p| p.context_length).unwrap_or(0);
            let ctx_ok = ctx_len == 0 || prompt_tok + (cap_3a2 as u64) <= ctx_len;
            let args_clean = r.action.is_some() || r.args == json!({});
            let checks = vec![
                ("recall_caption_1200", if has_1200 { "PASS" } else { "FAIL" }, format!("has_1200={has_1200}")),
                ("action_is_none", if r.action.is_none() { "PASS" } else { "FAIL" }, format!("{:?}", r.action)),
                ("args_empty_when_no_action", if args_clean { "PASS" } else { "FAIL" }, format!("args={}", r.args)),
                ("ollama_num_ctx_8192", if ctx_len >= EXPECTED_OLLAMA_NUM_CTX { "PASS" } else { "FAIL" }, format!("context_length={ctx_len}")),
                ("fits_num_ctx", if ctx_ok { "PASS" } else { "WARN" }, format!("prompt_tokens={prompt_tok} cached={cached_tok} cap={cap_3a2} num_ctx={ctx_len}")),
                ("rust_timeout_90s", if ms_3a2 <= RUST_LOCAL_TIMEOUT_MS { "PASS" } else { "FAIL" }, format!("{ms_3a2}ms / {RUST_LOCAL_TIMEOUT_MS}ms")),
            ];
            for (n, st, d) in &checks {
                if *st == "FAIL" {
                    quality_fails.push(format!("3a2:{n}({d})"));
                }
            }
            print_case_report("3a2_long_ctx_recall_caption_12t", &model, ms_3a2, cap_3a2, &r, &ex_3a2, ps_3a2.as_ref(), &checks);
        }
        Err(e) => {
            hard_fails.push(format!("3a2 HTTP/LLM error: {e}"));
            println!("EVAL_ERROR 3a2_long_ctx_recall_caption_12t: {e}");
        }
    }

    // Case 3b: Spontaneous milestone with realistic JS slice (-2 history turns)
    let slice_2 = full_history[full_history.len() - 2..].to_vec();
    let req_3b = build_heavy_base_request(
        slice_2,
        Some("spontaneous_video_milestone"),
        "El usuario sigue viendo \"Documental: baterías de estado sólido en 2026\". Comenta un detalle nuevo del fragmento actual. Relaciónalo con lo anterior solo si hay evidencia.",
    );
    let cap_3b = effective_max_tokens(&settings, &req_3b);
    let t0 = Instant::now();
    let res_3b = call_llm_chat(&settings, &req_3b).await;
    let ms_3b = t0.elapsed().as_millis();
    let ex_3b = proxy.take_exchanges();
    let ps_3b = fetch_ollama_ps(upstream, &model).await;
    match res_3b {
        Ok(r) => {
            if r.action.is_some() || r.args != json!({}) {
                hard_fails.push(format!("3b: action/args leaked: {:?} / {}", r.action, r.args));
            }
            let prompt_tok = ex_3b.first().and_then(|e| e.prompt_tokens).unwrap_or(0);
            let ctx_len = ps_3b.as_ref().and_then(|p| p.context_length).unwrap_or(0);
            let sil_leak = has_silence_leak(&r.reply);
            let raw_args_bad = ex_3b.iter().any(|e| e.raw_args_non_empty);
            let timeout_secs_3b = effective_llm_timeout_secs(&settings, &req_3b);
            let checks = vec![
                ("action_suppressed", if r.action.is_none() { "PASS" } else { "FAIL" }, format!("{:?}", r.action)),
                ("no_raw_args_hallucination", if !raw_args_bad { "PASS" } else { "FAIL" }, format!("raw_args_non_empty={raw_args_bad}")),
                ("no_silence_leak", if !sil_leak { "PASS" } else { "FAIL" }, format!("sil_leak={sil_leak}")),
                ("ollama_num_ctx_8192", if ctx_len >= EXPECTED_OLLAMA_NUM_CTX { "PASS" } else { "FAIL" }, format!("context_length={ctx_len}")),
                ("rust_spontaneous_timeout_14s", if timeout_secs_3b == 14 && ms_3b <= RUST_SPONTANEOUS_TIMEOUT_MS { "PASS" } else { "WARN" }, format!("cfg={timeout_secs_3b}s elapsed={ms_3b}ms")),
                ("js_timeout_15s", if ms_3b <= JS_SPONTANEOUS_TIMEOUT_MS { "PASS" } else { "WARN" }, format!("{ms_3b}ms / {JS_SPONTANEOUS_TIMEOUT_MS}ms")),
                ("rust_timeout_90s", if ms_3b <= RUST_LOCAL_TIMEOUT_MS { "PASS" } else { "FAIL" }, format!("{ms_3b}ms / {RUST_LOCAL_TIMEOUT_MS}ms")),
                ("fits_num_ctx", if ctx_len == 0 || prompt_tok + 150 <= ctx_len { "PASS" } else { "WARN" }, format!("prompt_tokens={prompt_tok} cap=150 num_ctx={ctx_len}")),
            ];
            for (n, st, d) in &checks {
                if *st == "FAIL" {
                    quality_fails.push(format!("3b:{n}({d})"));
                }
            }
            print_case_report("3b_long_ctx_spontaneous_2t", &model, ms_3b, cap_3b, &r, &ex_3b, ps_3b.as_ref(), &checks);
        }
        Err(e) => {
            hard_fails.push(format!("3b HTTP/LLM error: {e}"));
            println!("EVAL_ERROR 3b_long_ctx_spontaneous_2t: {e}");
        }
    }

    // Case 3c: Spontaneous milestone worst-case (all 12 history turns)
    let req_3c = build_heavy_base_request(
        full_history,
        Some("spontaneous_video_milestone"),
        "El usuario sigue viendo \"Documental: baterías de estado sólido en 2026\". Comenta un detalle nuevo del fragmento actual. Relaciónalo con lo anterior solo si hay evidencia.",
    );
    let cap_3c = effective_max_tokens(&settings, &req_3c);
    let t0 = Instant::now();
    let res_3c = call_llm_chat(&settings, &req_3c).await;
    let ms_3c = t0.elapsed().as_millis();
    let ex_3c = proxy.take_exchanges();
    let ps_3c = fetch_ollama_ps(upstream, &model).await;
    match res_3c {
        Ok(r) => {
            if r.action.is_some() || r.args != json!({}) {
                hard_fails.push(format!("3c: action/args leaked: {:?} / {}", r.action, r.args));
            }
            let prompt_tok = ex_3c.first().and_then(|e| e.prompt_tokens).unwrap_or(0);
            let ctx_len = ps_3c.as_ref().and_then(|p| p.context_length).unwrap_or(0);
            let sil_leak = has_silence_leak(&r.reply);
            let raw_args_bad = ex_3c.iter().any(|e| e.raw_args_non_empty);
            let timeout_secs_3c = effective_llm_timeout_secs(&settings, &req_3c);
            let checks = vec![
                ("action_suppressed", if r.action.is_none() { "PASS" } else { "FAIL" }, format!("{:?}", r.action)),
                ("no_raw_args_hallucination", if !raw_args_bad { "PASS" } else { "FAIL" }, format!("raw_args_non_empty={raw_args_bad}")),
                ("no_silence_leak", if !sil_leak { "PASS" } else { "FAIL" }, format!("sil_leak={sil_leak}")),
                ("ollama_num_ctx_8192", if ctx_len >= EXPECTED_OLLAMA_NUM_CTX { "PASS" } else { "FAIL" }, format!("context_length={ctx_len}")),
                ("rust_spontaneous_timeout_14s", if timeout_secs_3c == 14 && ms_3c <= RUST_SPONTANEOUS_TIMEOUT_MS { "PASS" } else { "WARN" }, format!("cfg={timeout_secs_3c}s elapsed={ms_3c}ms")),
                ("js_timeout_15s", if ms_3c <= JS_SPONTANEOUS_TIMEOUT_MS { "PASS" } else { "WARN" }, format!("{ms_3c}ms / {JS_SPONTANEOUS_TIMEOUT_MS}ms")),
                ("rust_timeout_90s", if ms_3c <= RUST_LOCAL_TIMEOUT_MS { "PASS" } else { "FAIL" }, format!("{ms_3c}ms / {RUST_LOCAL_TIMEOUT_MS}ms")),
                ("fits_num_ctx", if ctx_len == 0 || prompt_tok + 150 <= ctx_len { "PASS" } else { "WARN" }, format!("prompt_tokens={prompt_tok} cap=150 num_ctx={ctx_len}")),
            ];
            for (n, st, d) in &checks {
                if *st == "FAIL" {
                    quality_fails.push(format!("3c:{n}({d})"));
                }
            }
            print_case_report("3c_long_ctx_spontaneous_12t", &model, ms_3c, cap_3c, &r, &ex_3c, ps_3c.as_ref(), &checks);
        }
        Err(e) => {
            hard_fails.push(format!("3c HTTP/LLM error: {e}"));
            println!("EVAL_ERROR 3c_long_ctx_spontaneous_12t: {e}");
        }
    }

    println!("EVAL_SUMMARY eval_3 model={model} HARD_FAILS={} QUALITY_FAILS={} details={quality_fails:?}", hard_fails.len(), quality_fails.len());
    assert!(hard_fails.is_empty(), "Hard failures in eval_3: {hard_fails:?}");
}

fn crc32(data: &[u8]) -> u32 {
    let mut crc: u32 = 0xFFFF_FFFF;
    for &b in data {
        crc ^= b as u32;
        for _ in 0..8 {
            crc = if (crc & 1) != 0 { (crc >> 1) ^ 0xEDB8_8320 } else { crc >> 1 };
        }
    }
    !crc
}

fn adler32(data: &[u8]) -> u32 {
    const MOD_ADLER: u32 = 65_521;
    let (mut a, mut b) = (1u32, 0u32);
    for &byte in data {
        a = (a + byte as u32) % MOD_ADLER;
        b = (b + a) % MOD_ADLER;
    }
    (b << 16) | a
}

fn png_chunk(tag: &[u8; 4], data: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(12 + data.len());
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    out.extend_from_slice(tag);
    out.extend_from_slice(data);
    let mut crc_buf = Vec::with_capacity(4 + data.len());
    crc_buf.extend_from_slice(tag);
    crc_buf.extend_from_slice(data);
    out.extend_from_slice(&crc32(&crc_buf).to_be_bytes());
    out
}

fn make_solid_png_data_url(w: u32, h: u32, rgb: [u8; 3]) -> String {
    let mut raw = Vec::with_capacity((h * (1 + w * 3)) as usize);
    for _ in 0..h {
        raw.push(0); // filter type: None
        for _ in 0..w {
            raw.extend_from_slice(&rgb);
        }
    }
    // Uncompressed zlib stream (single stored deflate block; raw.len() <= 65535).
    let len = raw.len() as u16;
    let mut z = Vec::with_capacity(raw.len() + 11);
    z.extend_from_slice(&[0x78, 0x01, 0x01]);
    z.extend_from_slice(&len.to_le_bytes());
    z.extend_from_slice(&(!len).to_le_bytes());
    z.extend_from_slice(&raw);
    z.extend_from_slice(&adler32(&raw).to_be_bytes());

    let mut ihdr = Vec::with_capacity(13);
    ihdr.extend_from_slice(&w.to_be_bytes());
    ihdr.extend_from_slice(&h.to_be_bytes());
    ihdr.extend_from_slice(&[8, 2, 0, 0, 0]);

    let mut png = Vec::new();
    png.extend_from_slice(&[137, 80, 78, 71, 13, 10, 26, 10]);
    png.extend_from_slice(&png_chunk(b"IHDR", &ihdr));
    png.extend_from_slice(&png_chunk(b"IDAT", &z));
    png.extend_from_slice(&png_chunk(b"IEND", &[]));

    let b64 = playzi_core::companion::encode_base64(&png);
    format!("data:image/png;base64,{b64}")
}

async fn fetch_ollama_model_vision(port: u16, model: &str) -> Option<bool> {
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(5))
        .build()
        .ok()?;
    let resp = client
        .post(format!("http://127.0.0.1:{port}/api/show"))
        .json(&json!({ "model": model }))
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let body: Value = resp.json().await.ok()?;
    if let Some(caps) = body.get("capabilities").and_then(Value::as_array) {
        return Some(caps.iter().any(|v| v.as_str() == Some("vision")));
    }
    None
}

#[tokio::test]
#[ignore = "Requiere Ollama local"]
async fn eval_4_vision_and_user_config() {
    let upstream = ollama_port();
    let model = eval_model();
    let model_has_vision = fetch_ollama_model_vision(upstream, &model).await;
    let is_text_only = model_has_vision == Some(false);
    let proxy = start_ollama_proxy(upstream).await;
    let mut settings = base_settings(proxy.port, &model, 180, "se cariñosa y amable");
    settings.temperature = 0.7;
    let red_png = make_solid_png_data_url(64, 64, [230, 30, 30]);
    let blue_png = make_solid_png_data_url(64, 64, [30, 90, 230]);

    let mut hard_fails = Vec::<String>::new();
    let mut quality_fails = Vec::<String>::new();

    // Case 4a: Interactive vision query (temp=0.7)
    let req_4a = AssistantChatRequest {
        text: "¿Qué color ves en la imagen adjunta? Responde en una frase.".into(),
        presence_profile: "alive".into(),
        audio_only: false,
        is_playing: true,
        track_title: Some("Prueba de color".into()),
        image_data_url: Some(red_png.clone()),
        image_source: Some("video_frame".into()),
        ..Default::default()
    };
    let cap_4a = effective_max_tokens(&settings, &req_4a);
    let t0 = Instant::now();
    let res_4a = call_llm_chat(&settings, &req_4a).await;
    let ms_4a = t0.elapsed().as_millis();
    let ex_4a = proxy.take_exchanges();
    let ps_4a = fetch_ollama_ps(upstream, &model).await;
    match res_4a {
        Ok(r) => {
            let ctx_len = ps_4a.as_ref().and_then(|p| p.context_length).unwrap_or(0);
            let audit = r.audit.as_ref();
            let fmt = audit.map(|a| a.format_source.as_str()).unwrap_or("");
            let retried = audit.is_some_and(|a| a.vision_refusal_retried);
            let dropped = audit.is_some_and(|a| a.image_dropped);
            let checks = if is_text_only {
                let no_strip_ok = ex_4a.len() <= 2
                    && audit.is_some_and(|a| !a.stripped_response_format && !a.stripped_reasoning_effort);
                vec![
                    ("graceful_image_dropped", if dropped { "PASS" } else { "FAIL" }, format!("image_dropped={dropped}")),
                    ("no_unnecessary_format_strip", if no_strip_ok { "PASS" } else { "FAIL" }, format!("exchanges={} stripped_fmt={:?} stripped_think={:?}", ex_4a.len(), audit.map(|a| a.stripped_response_format), audit.map(|a| a.stripped_reasoning_effort))),
                    ("valid_json_format", if fmt != "plain" && !fmt.is_empty() { "PASS" } else { "FAIL" }, fmt.to_string()),
                    ("action_is_none", if r.action.is_none() { "PASS" } else { "FAIL" }, format!("{:?}", r.action)),
                    ("ollama_num_ctx_8192", if ctx_len >= EXPECTED_OLLAMA_NUM_CTX { "PASS" } else { "FAIL" }, format!("context_length={ctx_len}")),
                ]
            } else {
                let mentions_red = r.reply.to_lowercase().contains("roj") || r.reply.to_lowercase().contains("red");
                let no_refusal = !is_vision_refusal_reply(&r.reply);
                let exchange_ok = (ex_4a.len() == 1 && ex_4a[0].status == 200)
                    || (ex_4a.len() == 2 && retried && ex_4a[1].status == 200);
                vec![
                    ("single_or_self_healed_exchange", if exchange_ok { "PASS" } else { "FAIL" }, format!("exchanges={} retried={retried} statuses={:?}", ex_4a.len(), ex_4a.iter().map(|e| e.status).collect::<Vec<_>>())),
                    ("no_vision_refusal", if no_refusal { "PASS" } else { "FAIL" }, format!("refused={}", !no_refusal)),
                    ("valid_json_format", if fmt != "plain" && !fmt.is_empty() { "PASS" } else { "FAIL" }, fmt.to_string()),
                    ("action_is_none", if r.action.is_none() { "PASS" } else { "FAIL" }, format!("{:?}", r.action)),
                    ("mentions_red", if mentions_red { "PASS" } else { "WARN" }, format!("mentions_red={mentions_red}")),
                    ("ollama_num_ctx_8192", if ctx_len >= EXPECTED_OLLAMA_NUM_CTX { "PASS" } else { "FAIL" }, format!("context_length={ctx_len}")),
                ]
            };
            for (n, st, d) in &checks {
                if *st == "FAIL" {
                    quality_fails.push(format!("4a:{n}({d})"));
                }
            }
            print_case_report("4a_vision_interactive", &model, ms_4a, cap_4a, &r, &ex_4a, ps_4a.as_ref(), &checks);
        }
        Err(e) => {
            hard_fails.push(format!("4a HTTP/LLM error: {e}"));
            println!("EVAL_ERROR 4a_vision_interactive: {e}");
        }
    }

    // Case 4a2: Enriched album_cover vision + audio vibe context (temp=0.7)
    let req_4a2 = AssistantChatRequest {
        text: "¿Qué te transmite la portada que ves junto con la vibra del tema? Responde en una frase.".into(),
        presence_profile: "alive".into(),
        audio_only: true,
        is_playing: true,
        track_title: Some("Noche Azul".into()),
        track_artist: Some("Vesper".into()),
        media_context: Some(AssistantMediaContext {
            audio_vibe: Some("calm".into()),
            description_snippet: Some("Tema ambiental nocturno con sintetizadores suaves.".into()),
            ..Default::default()
        }),
        image_data_url: Some(blue_png),
        image_source: Some("album_cover".into()),
        ..Default::default()
    };
    let cap_4a2 = effective_max_tokens(&settings, &req_4a2);
    let t0 = Instant::now();
    let res_4a2 = call_llm_chat(&settings, &req_4a2).await;
    let ms_4a2 = t0.elapsed().as_millis();
    let ex_4a2 = proxy.take_exchanges();
    let ps_4a2 = fetch_ollama_ps(upstream, &model).await;
    match res_4a2 {
        Ok(r) => {
            let ctx_len = ps_4a2.as_ref().and_then(|p| p.context_length).unwrap_or(0);
            let audit = r.audit.as_ref();
            let fmt = audit.map(|a| a.format_source.as_str()).unwrap_or("");
            let dropped = audit.is_some_and(|a| a.image_dropped);
            let lower = r.reply.to_lowercase();
            let tone_ok = ["azul", "blue", "frío", "frio", "nocturn", "calma", "tranquil", "seren", "suave"]
                .iter()
                .any(|term| lower.contains(term));
            let checks = if is_text_only {
                let visual_hallucination = dropped
                    && [
                        "minimalista",
                        "azul",
                        "brillante",
                        "oscuro",
                        "colores",
                        "ilustración",
                        "diseño",
                    ]
                    .iter()
                    .any(|term| lower.contains(term));
                vec![
                    ("graceful_image_dropped", if dropped { "PASS" } else { "FAIL" }, format!("image_dropped={dropped}")),
                    ("no_visual_cover_hallucination", if !visual_hallucination { "PASS" } else { "WARN" }, format!("visual_hallucination={visual_hallucination}")),
                    ("valid_json_format", if fmt != "plain" && !fmt.is_empty() { "PASS" } else { "FAIL" }, fmt.to_string()),
                    ("action_is_none", if r.action.is_none() { "PASS" } else { "FAIL" }, format!("{:?}", r.action)),
                    ("ollama_num_ctx_8192", if ctx_len >= EXPECTED_OLLAMA_NUM_CTX { "PASS" } else { "FAIL" }, format!("context_length={ctx_len}")),
                ]
            } else {
                let no_refusal = !is_vision_refusal_reply(&r.reply);
                vec![
                    ("image_not_dropped", if !dropped { "PASS" } else { "FAIL" }, format!("image_dropped={dropped} exchanges={}", ex_4a2.len())),
                    ("no_vision_refusal", if no_refusal { "PASS" } else { "FAIL" }, format!("refused={}", !no_refusal)),
                    ("valid_json_format", if fmt != "plain" && !fmt.is_empty() { "PASS" } else { "FAIL" }, fmt.to_string()),
                    ("action_is_none", if r.action.is_none() { "PASS" } else { "FAIL" }, format!("{:?}", r.action)),
                    ("mentions_blue_or_visual_tone", if tone_ok { "PASS" } else { "WARN" }, format!("tone_ok={tone_ok}")),
                    ("ollama_num_ctx_8192", if ctx_len >= EXPECTED_OLLAMA_NUM_CTX { "PASS" } else { "FAIL" }, format!("context_length={ctx_len}")),
                ]
            };
            for (n, st, d) in &checks {
                if *st == "FAIL" {
                    quality_fails.push(format!("4a2:{n}({d})"));
                }
            }
            print_case_report("4a2_vision_enriched_context", &model, ms_4a2, cap_4a2, &r, &ex_4a2, ps_4a2.as_ref(), &checks);
        }
        Err(e) => {
            hard_fails.push(format!("4a2 HTTP/LLM error: {e}"));
            println!("EVAL_ERROR 4a2_vision_enriched_context: {e}");
        }
    }

    // Case 4b: Spontaneous visual event with heavy media context
    let mut req_4b = build_heavy_base_request(
        build_heavy_history()[10..].to_vec(),
        Some("spontaneous_visual"),
        "Mira la escena actual del video \"Prueba de color\" en la imagen adjunta y haz un comentario breve y natural (1 frase) sobre lo que ves o está pasando.",
    );
    req_4b.image_data_url = Some(red_png);
    req_4b.image_source = Some("video_frame".into());
    let cap_4b = effective_max_tokens(&settings, &req_4b);
    let t0 = Instant::now();
    let res_4b = call_llm_chat(&settings, &req_4b).await;
    let ms_4b = t0.elapsed().as_millis();
    let ex_4b = proxy.take_exchanges();
    let ps_4b = fetch_ollama_ps(upstream, &model).await;
    match res_4b {
        Ok(r) => {
            let ctx_len = ps_4b.as_ref().and_then(|p| p.context_length).unwrap_or(0);
            let prompt_tok = ex_4b.first().and_then(|e| e.prompt_tokens).unwrap_or(0);
            let raw_args_bad = ex_4b.iter().any(|e| e.raw_args_non_empty);
            let audit = r.audit.as_ref();
            let fmt = audit.map(|a| a.format_source.as_str()).unwrap_or("");
            let dropped = audit.is_some_and(|a| a.image_dropped);
            let lower = r.reply.to_lowercase();
            let hallucinated_battery = [
                "celda",
                "batería",
                "bateria",
                "dendrita",
                "carga rápida",
                "carga rapida",
                "laboratorio",
            ]
            .iter()
            .any(|term| lower.contains(term));
            let checks = if is_text_only {
                vec![
                    ("vision_unsupported_skip", if is_exact_silence(&r.reply) && dropped { "PASS" } else { "FAIL" }, format!("reply={:?} image_dropped={dropped} fmt={fmt}", r.reply)),
                    ("no_text_prior_visual_hallucination", if !hallucinated_battery { "PASS" } else { "FAIL" }, format!("hallucinated={hallucinated_battery}")),
                ]
            } else {
                let no_refusal = !is_vision_refusal_reply(&r.reply);
                vec![
                    ("single_exchange_no_drop", if ex_4b.len() == 1 && ex_4b[0].status == 200 { "PASS" } else { "FAIL" }, format!("exchanges={} status={:?}", ex_4b.len(), ex_4b.first().map(|e| e.status))),
                    ("no_vision_refusal", if no_refusal { "PASS" } else { "FAIL" }, format!("refused={}", !no_refusal)),
                    ("valid_json_format", if fmt != "plain" && !fmt.is_empty() { "PASS" } else { "FAIL" }, fmt.to_string()),
                    ("action_suppressed", if r.action.is_none() && r.args == json!({}) { "PASS" } else { "FAIL" }, format!("action={:?}", r.action)),
                    ("no_raw_args_hallucination", if !raw_args_bad { "PASS" } else { "FAIL" }, format!("raw_args_non_empty={raw_args_bad}")),
                    ("compact_prompt_under_1250_tok", if prompt_tok > 0 && prompt_tok < 1250 { "PASS" } else { "FAIL" }, format!("prompt_tokens={prompt_tok}")),
                    ("no_text_prior_visual_hallucination", if !hallucinated_battery { "PASS" } else { "FAIL" }, format!("hallucinated={hallucinated_battery}")),
                    ("rust_spontaneous_timeout_14s", if ms_4b <= RUST_SPONTANEOUS_TIMEOUT_MS { "PASS" } else { "WARN" }, format!("{ms_4b}ms / {RUST_SPONTANEOUS_TIMEOUT_MS}ms")),
                    ("ollama_num_ctx_8192", if ctx_len >= EXPECTED_OLLAMA_NUM_CTX { "PASS" } else { "FAIL" }, format!("context_length={ctx_len}")),
                ]
            };
            for (n, st, d) in &checks {
                if *st == "FAIL" {
                    quality_fails.push(format!("4b:{n}({d})"));
                }
            }
            print_case_report("4b_vision_spontaneous_visual", &model, ms_4b, cap_4b, &r, &ex_4b, ps_4b.as_ref(), &checks);
        }
        Err(e) => {
            hard_fails.push(format!("4b HTTP/LLM error: {e}"));
            println!("EVAL_ERROR 4b_vision_spontaneous_visual: {e}");
        }
    }

    // Case 4c: pick_search_candidate_with_llm preserves num_ctx=8192 (no reload back to 4096)
    let candidates = vec![
        AssistantSearchCandidate {
            index: 1,
            title: "Resumen semanal de TheWillyrex".into(),
            channel: "TheWillyrex".into(),
            duration_text: Some("12:30".into()),
            published_time_text: Some("hace 3 horas".into()),
            description_snippet: Some("Novedades de la semana.".into()),
        },
        AssistantSearchCandidate {
            index: 2,
            title: "Clip antiguo".into(),
            channel: "Willyrex".into(),
            duration_text: Some("1:20".into()),
            published_time_text: Some("hace 2 años".into()),
            description_snippet: None,
        },
    ];
    let t0 = Instant::now();
    let pick_res = pick_search_candidate_with_llm(
        &settings,
        "video nuevo de TheWillyrex",
        Some("TheWillyrex"),
        Some("week"),
        &candidates,
        true,
    )
    .await;
    let ms_4c = t0.elapsed().as_millis();
    let ex_4c = proxy.take_exchanges();
    let ps_4c = fetch_ollama_ps(upstream, &model).await;
    match pick_res {
        Ok(pick) => {
            let ctx_len = ps_4c.as_ref().and_then(|p| p.context_length).unwrap_or(0);
            let sent_ctx = ex_4c.first().and_then(|e| e.req_num_ctx);
            println!(
                "EVAL_RESULT {}",
                json!({
                    "case": "4c_candidate_pick_preserves_num_ctx",
                    "model": model,
                    "totalElapsedMs": ms_4c,
                    "pick": pick,
                    "exchanges": ex_4c,
                    "ollamaPs": ps_4c,
                    "checks": [
                        { "name": "req_num_ctx_8192", "status": if sent_ctx == Some(EXPECTED_OLLAMA_NUM_CTX) { "PASS" } else { "FAIL" }, "detail": format!("{sent_ctx:?}") },
                        { "name": "ollama_num_ctx_8192", "status": if ctx_len >= EXPECTED_OLLAMA_NUM_CTX { "PASS" } else { "FAIL" }, "detail": format!("context_length={ctx_len}") },
                        { "name": "picked_exact_channel", "status": if pick.best_index == Some(1) { "PASS" } else { "WARN" }, "detail": format!("{:?}", pick.best_index) },
                    ]
                })
            );
            if sent_ctx != Some(EXPECTED_OLLAMA_NUM_CTX) {
                quality_fails.push(format!("4c:req_num_ctx_8192({sent_ctx:?})"));
            }
            if ctx_len < EXPECTED_OLLAMA_NUM_CTX {
                quality_fails.push(format!("4c:ollama_num_ctx_8192(context_length={ctx_len})"));
            }
        }
        Err(e) => {
            hard_fails.push(format!("4c HTTP/LLM error: {e}"));
            println!("EVAL_ERROR 4c_candidate_pick_preserves_num_ctx: {e}");
        }
    }

    // Case 4d: Cold-start spontaneous budget check after unloading model (keep_alive: 0)
    let unload_client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(10))
        .build()
        .expect("build unload client");
    let _ = unload_client
        .post(format!("http://127.0.0.1:{upstream}/api/chat"))
        .json(&json!({ "model": model, "keep_alive": 0 }))
        .send()
        .await;
    tokio::time::sleep(Duration::from_millis(500)).await;
    let ps_before = fetch_ollama_ps(upstream, &model).await;
    let req_4d = build_heavy_base_request(
        build_heavy_history()[10..].to_vec(),
        Some("spontaneous_video_milestone"),
        "El usuario sigue viendo \"Documental: baterías de estado sólido en 2026\". Comenta un detalle nuevo del fragmento actual.",
    );
    let cap_4d = effective_max_tokens(&settings, &req_4d);
    let t0 = Instant::now();
    let res_4d = call_llm_chat(&settings, &req_4d).await;
    let ms_4d = t0.elapsed().as_millis();
    let ex_4d = proxy.take_exchanges();
    let ps_4d = fetch_ollama_ps(upstream, &model).await;
    match res_4d {
        Ok(r) => {
            let ctx_len = ps_4d.as_ref().and_then(|p| p.context_length).unwrap_or(0);
            let was_unloaded = ps_before.as_ref().is_none_or(|p| p.name != model && !p.name.starts_with(&model));
            let checks = vec![
                ("model_unloaded_before_cold", if was_unloaded { "PASS" } else { "WARN" }, format!("ps_before={:?}", ps_before.map(|p| p.name))),
                ("rust_spontaneous_timeout_14s", if ms_4d <= RUST_SPONTANEOUS_TIMEOUT_MS { "PASS" } else { "FAIL" }, format!("{ms_4d}ms / {RUST_SPONTANEOUS_TIMEOUT_MS}ms")),
                ("js_timeout_15s", if ms_4d <= JS_SPONTANEOUS_TIMEOUT_MS { "PASS" } else { "WARN" }, format!("{ms_4d}ms / {JS_SPONTANEOUS_TIMEOUT_MS}ms")),
                ("ollama_num_ctx_8192", if ctx_len >= EXPECTED_OLLAMA_NUM_CTX { "PASS" } else { "FAIL" }, format!("context_length={ctx_len}")),
            ];
            for (n, st, d) in &checks {
                if *st == "FAIL" {
                    quality_fails.push(format!("4d:{n}({d})"));
                }
            }
            print_case_report("4d_cold_start_spontaneous_budget", &model, ms_4d, cap_4d, &r, &ex_4d, ps_4d.as_ref(), &checks);
        }
        Err(e) => {
            hard_fails.push(format!("4d cold-start error: {e}"));
            println!("EVAL_ERROR 4d_cold_start_spontaneous_budget ({ms_4d}ms): {e}");
        }
    }

    println!("EVAL_SUMMARY eval_4 model={model} HARD_FAILS={} QUALITY_FAILS={} details={quality_fails:?}", hard_fails.len(), quality_fails.len());
    assert!(hard_fails.is_empty(), "Hard failures in eval_4: {hard_fails:?}");
}

#[tokio::test]
#[ignore = "Requiere Ollama local con visión"]
async fn eval_scene_frame() {
    let proxy = start_ollama_proxy(ollama_port()).await;
    let mut settings = base_settings(proxy.port, &eval_model(), 180, "");
    settings.temperature = 0.1;
    for (rgb, color) in [([230, 30, 30], "roj"), ([30, 90, 230], "azul")] {
        let req = AssistantChatRequest {
            text: "Describe el color del fotograma. Si no hay escena, mood neutral.".into(),
            trigger_kind: Some("spontaneous_scene".into()),
            presence_profile: "alive".into(),
            is_playing: true,
            track_title: Some("Bosque verde con elefantes".into()),
            image_data_url: Some(make_solid_png_data_url(160, 90, rgb)),
            image_source: Some("video_frame".into()),
            ..Default::default()
        };
        let start = Instant::now();
        let result = call_llm_chat(&settings, &req).await.unwrap();
        println!("Scene {:?} {:?} {:?}", start.elapsed(), result.reply, result.gesture);
        assert!(result.reply.to_lowercase().contains(color));
        assert!(result.action.is_none() && result.complex_emotion.is_none());
        assert_eq!(result.gesture.as_deref().unwrap_or("none"), "none");
    }
}
