//! Optional Project AIRI-aligned AI assistant (OpenAI-compatible LLM & custom TTS)
//! proxied safely through Rust so WebViews never hit CORS issues or hold API keys.

use std::time::{Duration, Instant};

use chrono::Local;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use url::Url;

use crate::companion::encode_base64;
use crate::error::{CoreError, Result};

pub const DEFAULT_LLM_BASE_URL: &str = "http://localhost:11434/v1";
pub const DEFAULT_TTS_BASE_URL: &str = "http://localhost:8880/v1";
pub const DEFAULT_TTS_MODEL: &str = "kokoro";
pub const DEFAULT_TTS_VOICE: &str = "ef_dora";
pub const DEFAULT_TTS_FORMAT: &str = "mp3";

const MAX_LLM_RESPONSE_BYTES: usize = 256 * 1024;
const MAX_TTS_AUDIO_BYTES: usize = 8 * 1024 * 1024;
const MAX_SPEECH_CHARS: usize = 500;
const LLM_TIMEOUT_SECS: u64 = 60;
const LLM_LOCAL_TIMEOUT_SECS: u64 = 90;
const TTS_TIMEOUT_SECS: u64 = 75;
const TEST_TIMEOUT_SECS: u64 = 75;
const VOICES_TIMEOUT_SECS: u64 = 12;

const ALLOWED_MOODS: &[&str] = &[
    "dj", "hype", "chill", "party", "focus", "sleep", "loading", "confused", "idle",
];

const ALLOWED_GESTURES: &[&str] = &[
    "hype",
    "pet",
    "tap",
    "sleep",
    "nod",
    "wink",
    "shy",
    "thinking",
    "surprised",
    "none",
];

const ALLOWED_COMPLEX_EMOTIONS: &[&str] = &[
    "awkward",
    "scared",
    "flustered",
    "nervous_hype",
    "deadpan",
    "starstruck",
    "melancholic",
    "smug",
];

pub fn normalize_complex_emotion(raw: Option<&str>) -> Option<String> {
    let val = raw?.trim().to_lowercase();
    if val.is_empty() || val == "none" || val == "null" || val == "neutral" {
        return None;
    }
    let normalized = val.replace([' ', '-'], "_");
    let mapped = match normalized.as_str() {
        "awkward" | "apuro" | "sin_palabras" | "incomodo" | "incomoda" | "incómodo"
        | "incómoda" | "speechless" | "cringe" | "uncomfortable" => "awkward",
        "scared" | "miedo" | "susto" | "asustada" | "asustado" | "fear" | "spooked"
        | "terrified" => "scared",
        "flustered" | "avergonzada" | "avergonzado" | "nerviosa" | "nervioso" | "embarrassed" => {
            "flustered"
        }
        "nervous_hype" | "nervous_excited" | "emocion_nerviosa" | "nervios_emocion" => {
            "nervous_hype"
        }
        "deadpan" | "poker" | "cara_de_poker" | "unimpressed" | "en_serio" | "atonita"
        | "atónita" | "atonito" | "atónito" | "bruh" => "deadpan",
        "starstruck" | "fascinada" | "fascinado" | "maravillada" | "amazed" | "awe" => {
            "starstruck"
        }
        "melancholic" | "nostalgica" | "nostálgica" | "nostalgico" | "nostálgico"
        | "conmovida" | "conmovido" | "melancolica" | "melancólica" | "melancolico"
        | "sad" | "touched" => "melancholic",
        "smug" | "picara" | "pícara" | "picaro" | "pícaro" | "confiada" | "confiado"
        | "confident" | "mischievous" => "smug",
        other => other,
    };
    ALLOWED_COMPLEX_EMOTIONS
        .iter()
        .find(|e| **e == mapped)
        .map(|e| (*e).to_string())
}

const MAX_QUICK_CHIPS: usize = 3;
const MAX_CHIP_LABEL_CHARS: usize = 40;
const MAX_CHIP_PROMPT_CHARS: usize = 120;
const MAX_DESC_SNIPPET_CHARS: usize = 360;
const MAX_LYRIC_WINDOW_CHARS: usize = 240;
const MAX_CAPTION_WINDOW_CHARS: usize = 600;
const MAX_MEMORY_NOTE_CHARS: usize = 120;
const MAX_MEMORY_NOTES_PROMPT: usize = 10;
const MAX_VISION_DATA_URL_BYTES: usize = 360 * 1024;

pub fn sanitize_image_data_url(raw: Option<&str>) -> Option<String> {
    let trimmed = raw?.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_VISION_DATA_URL_BYTES {
        return None;
    }
    let valid_prefix = trimmed.starts_with("data:image/jpeg;base64,")
        || trimmed.starts_with("data:image/png;base64,")
        || trimmed.starts_with("data:image/webp;base64,");
    if !valid_prefix {
        return None;
    }
    let (_, payload) = trimmed.split_once(',')?;
    if payload.trim().is_empty() {
        return None;
    }
    Some(trimmed.to_string())
}

pub fn normalize_gesture(raw: Option<&str>) -> Option<String> {
    let val = raw?.trim().to_lowercase();
    if val.is_empty() {
        return None;
    }
    let mapped = match val.as_str() {
        "wave" | "saludo" | "saludar" | "greet" | "hi" | "hello" | "poke" | "click" | "touch"
        | "tap" => "tap",
        "agree" | "asentir" | "yes" | "si" | "sí" | "ok" | "confirm" | "affirm" | "nod"
        | "head_nod" => "nod",
        "blush" | "sonrojo" | "sonrojarse" | "embarrassed" | "timido" | "tímido" | "cute"
        | "terete" | "shy" => "shy",
        "pat" | "headpat" | "caricia" | "acariciar" | "cuddle" | "rub" | "pet" => "pet",
        "cheer" | "jump" | "dance" | "celebrate" | "animado" | "excited" | "baila" | "bailar"
        | "hype" => "hype",
        "think" | "wonder" | "ponder" | "pensar" | "pensando" | "curious" | "duda" | "thinking" => {
            "thinking"
        }
        "wow" | "shock" | "gasp" | "sorpresa" | "sorprendido" | "sorprendida" | "omg"
        | "surprised" => "surprised",
        "yawn" | "rest" | "dormir" | "sueño" | "sleepy" | "tired" | "sleep" => "sleep",
        "guiño" | "guino" | "blink_one" | "wink" => "wink",
        "none" | "null" | "ninguno" | "nada" => "none",
        other => other,
    };
    ALLOWED_GESTURES
        .iter()
        .find(|g| **g == mapped)
        .map(|g| (*g).to_string())
}

fn normalize_presence_profile_local(raw: &str) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "eco" | "low" | "bajo" => "eco",
        "alive" | "high" | "max" | "mayor" => "alive",
        _ => "balanced",
    }
}

fn format_mm_ss(secs: f64) -> String {
    if !secs.is_finite() || secs < 0.0 {
        return "0:00".to_string();
    }
    let total = secs.round() as u64;
    format!("{}:{:02}", total / 60, total % 60)
}

const ALLOWED_ACTIONS: &[&str] = &[
    "watch_video",
    "audio_only",
    "local_radio",
    "track_radio",
    "rediscovery",
    "playback_control",
    "volume",
    "sleep_timer",
    "eq_preset",
    "offline_mode",
    "open_party",
    "theme",
    "personality_preset",
    "media_plan",
    "play_playlist",
    "play_library",
    "search_video",
    "search_music",
    "reject_and_retry",
    "select_candidate",
    "now_playing",
    "queue_info",
    "avatar_toggle",
];

const MAX_HISTORY_MESSAGES: usize = 6;
const MAX_HISTORY_CONTENT_CHARS: usize = 280;

fn default_llm_provider() -> String {
    "openai_compatible".to_string()
}

fn default_llm_base_url() -> String {
    DEFAULT_LLM_BASE_URL.to_string()
}

fn default_temperature() -> f32 {
    0.7
}

fn default_max_tokens() -> u32 {
    240
}

fn default_tts_mode() -> String {
    "system".to_string()
}

fn default_tts_base_url() -> String {
    DEFAULT_TTS_BASE_URL.to_string()
}

fn default_tts_model() -> String {
    DEFAULT_TTS_MODEL.to_string()
}

fn default_tts_voice() -> String {
    DEFAULT_TTS_VOICE.to_string()
}

fn default_tts_speed() -> f32 {
    1.0
}

fn default_tts_format() -> String {
    DEFAULT_TTS_FORMAT.to_string()
}

fn default_assistant_language() -> String {
    "es".to_string()
}

pub fn normalize_assistant_language(raw: &str) -> String {
    let lower = raw.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return "es".to_string();
    }
    let primary = lower.split(['-', '_']).next().unwrap_or("");
    match lower.as_str() {
        "auto" | "automatic" | "automático" | "automatico" => "auto".to_string(),
        "spanish" | "español" | "espanol" => "es".to_string(),
        "english" | "inglés" | "ingles" => "en".to_string(),
        "japanese" | "japonés" | "japones" | "jp" => "ja".to_string(),
        "portuguese" | "portugués" | "portugues" => "pt".to_string(),
        "french" | "francés" | "frances" => "fr".to_string(),
        "italian" | "italiano" => "it".to_string(),
        "german" | "alemán" | "aleman" => "de".to_string(),
        "korean" | "coreano" => "ko".to_string(),
        "chinese" | "chino" => "zh".to_string(),
        _ => match primary {
            "es" => "es",
            "en" => "en",
            "ja" | "jp" => "ja",
            "pt" => "pt",
            "fr" => "fr",
            "it" => "it",
            "de" => "de",
            "ko" => "ko",
            "zh" => "zh",
            "auto" => "auto",
            _ => "es",
        }
        .to_string(),
    }
}

fn tts_language_name(code: &str) -> Option<&'static str> {
    match code {
        "es" => Some("Spanish"),
        "en" => Some("English"),
        "ja" => Some("Japanese"),
        "pt" => Some("Portuguese"),
        "fr" => Some("French"),
        "it" => Some("Italian"),
        "de" => Some("German"),
        "ko" => Some("Korean"),
        "zh" => Some("Chinese"),
        _ => None,
    }
}

fn kokoro_lang_code(code: &str) -> Option<&'static str> {
    match code {
        "es" => Some("e"),
        "en" => Some("a"),
        "ja" => Some("j"),
        "pt" => Some("p"),
        "fr" => Some("f"),
        "it" => Some("i"),
        "zh" => Some("z"),
        _ => None,
    }
}

fn sample_tts_phrase(code: &str) -> &'static str {
    match code {
        "en" => "Hi, I'm your Playzi DJ.",
        "ja" => "こんにちは、PlayziのDJです。",
        "pt" => "Olá, sou sua DJ do Playzi.",
        "fr" => "Bonjour, je suis votre DJ Playzi.",
        "it" => "Ciao, sono la tua DJ di Playzi.",
        "de" => "Hallo, ich bin deine Playzi-DJ.",
        "ko" => "안녕하세요, Playzi DJ입니다.",
        "zh" => "你好，我是你的Playzi DJ。",
        _ => "Hola, soy tu DJ de Playzi.",
    }
}

fn sample_llm_prompt(code: &str) -> &'static str {
    match code {
        "en" => "Say a brief greeting as the Playzi DJ.",
        "ja" => "PlayziのDJとして短く挨拶してください。",
        "pt" => "Dê uma saudação breve como DJ do Playzi.",
        "fr" => "Salue brièvement en tant que DJ de Playzi.",
        "it" => "Saluta brevemente come DJ di Playzi.",
        "de" => "Begrüße kurz als DJ von Playzi.",
        "ko" => "Playzi DJ로서 짧게 인사해 주세요.",
        "zh" => "作为Playzi的DJ简短地打个招呼。",
        _ => "Saluda brevemente como DJ de Playzi.",
    }
}

fn llm_language_directive(code: &str) -> &'static str {
    match code {
        "en" => "Always reply in natural English, maximum 2 short sentences.",
        "ja" => "自然な日本語で最大2文以内で短く返答してください。",
        "pt" => "Responda sempre em português natural, no máximo 2 frases curtas.",
        "fr" => "Réponds toujours en français naturel, 2 phrases courtes maximum.",
        "it" => "Rispondi sempre in italiano naturale, massimo 2 frasi brevi.",
        "de" => "Antworte immer auf natürlichem Deutsch, maximal 2 kurze Sätze.",
        "ko" => "자연스러운 한국어로 최대 2문장 이내로 짧게 답하세요.",
        "zh" => "请始终使用自然的中文回复，最多2句简短的话。",
        "auto" => "Responde en el mismo idioma que use el usuario, máximo 2 frases cortas.",
        _ => "Responde siempre en español natural, máximo 2 frases cortas.",
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct LlmProfile {
    pub base_url: String,
    pub model: String,
    pub api_key: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct AssistantLlmSettings {
    pub profiles: std::collections::BTreeMap<String, LlmProfile>,
    pub enabled: bool,
    #[serde(default = "default_llm_provider")]
    pub provider: String,
    #[serde(default = "default_llm_base_url")]
    pub base_url: String,
    #[serde(default)]
    pub api_key: String,
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub system_prompt: String,
    #[serde(default = "default_assistant_language")]
    pub language: String,
    #[serde(default = "default_temperature")]
    pub temperature: f32,
    #[serde(default = "default_max_tokens")]
    pub max_tokens: u32,
}

impl Default for AssistantLlmSettings {
    fn default() -> Self {
        Self {
            profiles: Default::default(),
            enabled: false,
            provider: default_llm_provider(),
            base_url: default_llm_base_url(),
            api_key: String::new(),
            model: String::new(),
            system_prompt: String::new(),
            language: default_assistant_language(),
            temperature: default_temperature(),
            max_tokens: default_max_tokens(),
        }
    }
}

fn canonical_llm_provider(raw: &str) -> Option<&'static str> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "ollama" => Some("ollama"),
        "lmstudio" => Some("lmstudio"),
        "openai" => Some("openai"),
        "openrouter" => Some("openrouter"),
        "groq" => Some("groq"),
        "gemini" => Some("gemini"),
        "xai" => Some("xai"),
        "custom" => Some("custom"),
        "openai_compatible" => Some("openai_compatible"),
        _ => None,
    }
}

impl AssistantLlmSettings {
    // Only the selected profile lives in the legacy fields. Older databases
    // therefore keep their exact endpoint, key and model until the first switch.
    pub fn select_endpoint(&mut self, provider: &str, url: Option<&str>) {
        let canonical = canonical_llm_provider(provider);
        let current = canonical_llm_provider(&self.provider).unwrap_or("openai_compatible");
        if let Some(target) = canonical {
            if target != current {
                let next = self.profiles.remove(target).unwrap_or_default();
                self.profiles.insert(current.to_string(), LlmProfile {
                    base_url: std::mem::replace(&mut self.base_url, next.base_url),
                    model: std::mem::replace(&mut self.model, next.model),
                    api_key: std::mem::replace(&mut self.api_key, next.api_key),
                });
                self.provider = target.to_string();
            } else if self.provider != current {
                self.provider = current.to_string();
            }
        }
        if let Some(url) = url {
            let clean = url.trim().trim_end_matches('/');
            if clean != self.base_url.trim().trim_end_matches('/') {
                self.api_key.clear();
            }
            self.base_url = clean.to_owned();
        }
    }

    pub fn normalized(mut self) -> Self {
        self.provider = canonical_llm_provider(&self.provider)
            .unwrap_or_else(|| "openai_compatible")
            .to_string();
        let active_provider = self.provider.clone();
        self.profiles.retain(|k, _| {
            canonical_llm_provider(k).is_some_and(|canon| canon != active_provider)
        });
        let base = self.base_url.trim().trim_end_matches('/').to_string();
        self.base_url = if base.is_empty() {
            default_llm_base_url()
        } else {
            base
        };
        self.api_key = self.api_key.trim().to_string();
        self.model = self.model.trim().chars().take(128).collect();
        self.system_prompt = self.system_prompt.trim().chars().take(1200).collect();
        self.language = normalize_assistant_language(&self.language);
        self.temperature = if self.temperature.is_finite() {
            self.temperature.clamp(0.0, 1.5)
        } else {
            default_temperature()
        };
        self.max_tokens = self.max_tokens.clamp(32, 600);
        self
    }

    pub fn public_json(&self) -> Value {
        json!({
            "profiles": self.profiles.iter().map(|(id, p)| (id.clone(), json!({
                "baseUrl": p.base_url, "model": p.model, "hasApiKey": !p.api_key.is_empty(),
            }))).collect::<serde_json::Map<String, Value>>(),
            "enabled": self.enabled,
            "provider": self.provider,
            "baseUrl": self.base_url,
            "apiKey": "",
            "hasApiKey": !self.api_key.is_empty(),
            "model": self.model,
            "systemPrompt": self.system_prompt,
            "language": self.language,
            "temperature": self.temperature,
            "maxTokens": self.max_tokens,
        })
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct AssistantTtsSettings {
    #[serde(default = "default_tts_mode")]
    pub mode: String,
    #[serde(default = "default_tts_base_url")]
    pub base_url: String,
    #[serde(default)]
    pub api_key: String,
    #[serde(default = "default_tts_model")]
    pub model: String,
    #[serde(default = "default_tts_voice")]
    pub voice: String,
    #[serde(default = "default_tts_speed")]
    pub speed: f32,
    #[serde(default = "default_tts_format")]
    pub format: String,
    #[serde(default = "default_assistant_language")]
    pub language: String,
}

impl Default for AssistantTtsSettings {
    fn default() -> Self {
        Self {
            mode: default_tts_mode(),
            base_url: default_tts_base_url(),
            api_key: String::new(),
            model: default_tts_model(),
            voice: default_tts_voice(),
            speed: default_tts_speed(),
            format: default_tts_format(),
            language: default_assistant_language(),
        }
    }
}

impl AssistantTtsSettings {
    pub fn normalized(mut self) -> Self {
        self.mode = match self.mode.trim().to_ascii_lowercase().as_str() {
            "openai_compatible" => "openai_compatible".to_string(),
            "elevenlabs" => "elevenlabs".to_string(),
            _ => "system".to_string(),
        };
        let base = self.base_url.trim().trim_end_matches('/').to_string();
        self.base_url = if base.is_empty() {
            default_tts_base_url()
        } else {
            base
        };
        self.api_key = self.api_key.trim().to_string();
        self.model = self.model.trim().chars().take(128).collect();
        self.voice = self.voice.trim().chars().take(128).collect();
        self.speed = if self.speed.is_finite() {
            self.speed.clamp(0.5, 2.0)
        } else {
            default_tts_speed()
        };
        self.format = match self.format.trim().to_ascii_lowercase().as_str() {
            "wav" => "wav".to_string(),
            "ogg" => "ogg".to_string(),
            "opus" => "opus".to_string(),
            _ => "mp3".to_string(),
        };
        self.language = normalize_assistant_language(&self.language);
        self
    }

    pub fn public_json(&self) -> Value {
        json!({
            "mode": self.mode,
            "baseUrl": self.base_url,
            "apiKey": "",
            "hasApiKey": !self.api_key.is_empty(),
            "model": self.model,
            "voice": self.voice,
            "speed": self.speed,
            "format": self.format,
            "language": self.language,
        })
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct AssistantSettings {
    pub llm: AssistantLlmSettings,
    pub tts: AssistantTtsSettings,
}

impl AssistantSettings {
    pub fn normalized(mut self) -> Self {
        self.llm = self.llm.normalized();
        self.tts = self.tts.normalized();
        self
    }

    pub fn public_json(&self) -> Value {
        json!({
            "llm": self.llm.public_json(),
            "tts": self.tts.public_json(),
        })
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct AssistantHistoryMessage {
    pub role: String,
    pub content: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AssistantMediaContext {
    pub description_snippet: Option<String>,
    pub current_chapter: Option<String>,
    #[serde(default)]
    pub chapters: Vec<String>,
    pub position_secs: Option<f64>,
    pub duration_secs: Option<f64>,
    #[serde(default)]
    pub recent_tracks: Vec<String>,
    #[serde(default)]
    pub upcoming_tracks: Vec<String>,
    pub audio_vibe: Option<String>,
    pub lyric_window: Option<String>,
    pub caption_window: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AssistantQuickChip {
    pub label: String,
    pub prompt: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AssistantCompanionState {
    pub current_mood: Option<String>,
    pub situational_tone: Option<String>,
    pub tone_reason: Option<String>,
    pub recent_mood_arc: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AssistantChatRequest {
    pub text: String,
    pub personality_preset: String,
    #[serde(default)]
    pub presence_profile: String,
    pub trigger_kind: Option<String>,
    pub track_title: Option<String>,
    pub track_artist: Option<String>,
    pub audio_only: bool,
    pub is_playing: bool,
    pub playlists: Vec<String>,
    #[serde(default)]
    pub channels: Vec<String>,
    #[serde(default)]
    pub avatar_expressions: Vec<String>,
    #[serde(default)]
    pub avatar_expression_palette: Vec<String>,
    #[serde(default)]
    pub avatar_toggles: Vec<String>,
    #[serde(default)]
    pub avatar_motions: Vec<String>,
    pub companion_state: Option<AssistantCompanionState>,
    pub media_context: Option<AssistantMediaContext>,
    #[serde(default)]
    pub habit_brief: Option<crate::habits::AssistantHabitBrief>,
    #[serde(default)]
    pub memory_notes: Vec<String>,
    pub image_data_url: Option<String>,
    #[serde(default)]
    pub history: Vec<AssistantHistoryMessage>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct AssistantReplyAudit {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub raw_mood: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub raw_gesture: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub raw_expression: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub raw_complex_emotion: Option<String>,
    pub format_source: String,
    pub stripped_reasoning_effort: bool,
    pub stripped_response_format: bool,
    pub used_reasoning_fallback: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AssistantChatResponse {
    pub reply: String,
    pub mood: String,
    pub emoji: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gesture: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expression: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub complex_emotion: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub emotion_intensity: Option<f32>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub quick_chips: Vec<AssistantQuickChip>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub memory_update: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub action: Option<String>,
    #[serde(default)]
    pub args: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub audit: Option<AssistantReplyAudit>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AssistantTtsResponse {
    pub audio_base64: String,
    pub mime_type: String,
    pub bytes: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AssistantTestResult {
    pub ok: bool,
    pub latency_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preview: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub audio_base64: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mime_type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

pub fn validate_http_base_url(raw: &str) -> Result<String> {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err(CoreError::Validation("La URL base es obligatoria".into()));
    }
    if trimmed.chars().any(char::is_control) {
        return Err(CoreError::Validation(
            "La URL base contiene caracteres inválidos".into(),
        ));
    }
    let parsed = Url::parse(trimmed)
        .map_err(|_| CoreError::Validation(format!("URL base inválida: {trimmed}")))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(CoreError::Validation(
            "La URL base debe usar http:// o https://".into(),
        ));
    }
    if parsed.host_str().is_none() {
        return Err(CoreError::Validation("La URL base no tiene host válido".into()));
    }
    Ok(trimmed.to_string())
}

fn strip_think_blocks(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut rest = raw;
    loop {
        let lower = rest.to_ascii_lowercase();
        let Some(start) = lower.find("<think>") else {
            out.push_str(rest);
            break;
        };
        out.push_str(&rest[..start]);
        let after_start = &rest[start + 7..];
        let after_lower = after_start.to_ascii_lowercase();
        if let Some(end) = after_lower.find("</think>") {
            rest = &after_start[end + 8..];
        } else {
            break;
        }
    }
    out
}

fn strip_bracket_tags(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut depth = 0usize;
    for ch in raw.chars() {
        if ch == '[' {
            depth += 1;
            continue;
        }
        if ch == ']' {
            if depth > 0 {
                depth -= 1;
                continue;
            }
        }
        if depth == 0 {
            out.push(ch);
        }
    }
    out
}

pub fn sanitize_speech_text(raw: &str) -> String {
    let no_think = strip_think_blocks(raw);
    let no_tags = strip_bracket_tags(&no_think);
    let cleaned: String = no_tags
        .chars()
        .map(|c| match c {
            '*' | '_' | '`' | '#' => ' ',
            _ => c,
        })
        .collect();
    let collapsed = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.chars().count() <= MAX_SPEECH_CHARS {
        collapsed
    } else {
        collapsed.chars().take(MAX_SPEECH_CHARS).collect()
    }
}

fn default_emoji_for_mood(mood: &str) -> &'static str {
    match mood {
        "hype" => "✨",
        "chill" => "🌙",
        "party" => "🎉",
        "focus" => "🎯",
        "sleep" => "💤",
        "confused" => "🤔",
        "dj" => "🎙",
        _ => "♪",
    }
}

fn normalize_mood(raw: Option<&str>) -> String {
    let m = raw.unwrap_or("idle").trim().to_lowercase();
    let mapped = match m.as_str() {
        "happy" | "feliz" | "alegre" | "excited" | "emocionado" | "love" | "amor"
        | "cheerful" | "energetic" | "animado" | "upbeat" | "hype" => "hype",
        "calm" | "tranquilo" | "tranquila" | "relaxed" | "relajado" | "soft" | "suave"
        | "cozy" | "sad" | "triste" | "mellow" | "peaceful" | "chill" => "chill",
        "focused" | "concentrado" | "concentrada" | "study" | "estudiar" | "work"
        | "trabajo" | "serious" | "serio" | "focus" => "focus",
        "sleepy" | "tired" | "cansado" | "cansada" | "drowsy" | "noche" | "night" | "yawn"
        | "rest" | "descanso" | "dormir" | "sleep" => "sleep",
        "thinking" | "pensativo" | "pensativa" | "unsure" | "curious" | "curioso" | "duda"
        | "doubt" | "wonder" | "confused" | "confundido" => "confused",
        "neutral" | "normal" | "default" | "ok" | "fine" | "idle" => "idle",
        "groovy" | "host" | "radio" | "booth" | "cabina" | "dj" => "dj",
        "festive" | "fiesta" | "celebrate" | "rave" | "party" => "party",
        "loading" | "searching" | "buscando" | "waiting" | "sintonizando" => "loading",
        other => other,
    };
    if ALLOWED_MOODS.contains(&mapped) {
        mapped.to_string()
    } else {
        "idle".to_string()
    }
}

fn normalize_action_with_alias(raw: Option<&str>) -> (Option<String>, bool) {
    let Some(raw_str) = raw else {
        return (None, false);
    };
    let action = raw_str.trim().to_ascii_lowercase();
    if action.is_empty() || action == "none" || action == "null" {
        return (None, false);
    }
    match action.as_str() {
        "play_music" | "play_song" | "play_track" | "play" => (Some("search_music".to_string()), true),
        "play_video" => (Some("search_video".to_string()), true),
        _ if ALLOWED_ACTIONS.contains(&action.as_str()) => (Some(action), false),
        _ => (None, false),
    }
}

// Keep the video tool contract aligned with static/js/companion/video_plan.js.
fn normalize_video_plan(mut args: Value) -> Value {
    if let Some(obj) = args.as_object_mut() {
        for (field, allowed) in [
            ("sort", &["relevance", "newest", "previous"][..]),
            ("tab", &["videos", "streams", "shorts"][..]),
            ("recency", &["today", "yesterday", "dayBeforeYesterday", "day", "thisWeek",
                "lastWeek", "thisMonth", "week", "month", "recent"][..]),
        ] {
            if !obj.get(field).and_then(Value::as_str).is_some_and(|s| allowed.contains(&s)) {
                obj.remove(field);
            }
        }
        for key in ["structured", "channelId", "channelUrl"] {
            obj.remove(key);
        }
        for key in ["autoPlay", "presentCards", "excludeShorts", "analyze"] {
            if !obj.get(key).is_some_and(Value::is_boolean) {
                obj.remove(key);
            }
        }
        if !obj.contains_key("query") {
            if let Some(channel) = obj.get("channel").and_then(Value::as_str).map(str::to_owned) {
                obj.insert("query".into(), Value::String(channel));
            }
        }
    }
    args
}

fn normalize_search_args(mut args: Value, from_play_alias: bool) -> Value {
    if let Some(obj) = args.as_object_mut() {
        let has_query = obj
            .get("query")
            .and_then(Value::as_str)
            .is_some_and(|s| !s.trim().is_empty());
        if !has_query {
            let fallback = ["song", "track", "title", "q"]
                .iter()
                .find_map(|k| {
                    obj.get(*k)
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string)
                });
            if let Some(q) = fallback {
                obj.insert("query".to_string(), Value::String(q));
            }
        }
        if from_play_alias && !obj.contains_key("autoPlay") {
            obj.insert("autoPlay".to_string(), Value::Bool(true));
        }
        // Preserve optional structured music/video slots when present.
        for key in ["track", "artist", "version", "language", "channel", "recency", "topic", "tab", "sort"] {
            if let Some(val) = obj.get(key).and_then(Value::as_str) {
                let clean = val.trim();
                if clean.is_empty() {
                    obj.remove(key);
                } else {
                    obj.insert(key.to_string(), Value::String(clean.to_string()));
                }
            }
        }
        // Normalize common LLM alias keys for channel name without stripping prefixes.
        let has_channel = obj
            .get("channel")
            .and_then(Value::as_str)
            .is_some_and(|s| !s.trim().is_empty());
        if !has_channel {
            let alias = ["channelName", "channel_name", "creator", "youtuber", "author"]
                .iter()
                .find_map(|k| {
                    obj.get(*k)
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string)
                });
            if let Some(ch) = alias {
                obj.insert("channel".to_string(), Value::String(ch));
            }
        }
    }
    args
}

fn extract_json_object(raw: &str) -> Option<&str> {
    let trimmed = raw.trim();
    if trimmed.starts_with('{') && trimmed.ends_with('}') {
        return Some(trimmed);
    }
    if let Some(fence_start) = trimmed.find("```") {
        let after = &trimmed[fence_start + 3..];
        let after = after
            .strip_prefix("json")
            .or_else(|| after.strip_prefix("JSON"))
            .unwrap_or(after);
        if let Some(fence_end) = after.find("```") {
            let candidate = after[..fence_end].trim();
            if candidate.starts_with('{') && candidate.ends_with('}') {
                return Some(candidate);
            }
        }
    }
    let start = trimmed.find('{')?;
    let end = trimmed.rfind('}')?;
    if end > start {
        Some(&trimmed[start..=end])
    } else {
        None
    }
}

fn extract_leading_mood_tag(raw: &str) -> (Option<String>, &str) {
    let trimmed = raw.trim_start();
    if let Some(rest) = trimmed.strip_prefix('[')
        && let Some(end) = rest.find(']')
    {
        let tag = rest[..end].trim();
        if !tag.is_empty() && tag.len() <= 24 {
            return (Some(tag.to_string()), rest[end + 1..].trim_start());
        }
    }
    (None, raw)
}

fn strip_trailing_commas_json(input: &str) -> String {
    let chars: Vec<char> = input.chars().collect();
    let mut out = String::with_capacity(input.len());
    let mut in_string = false;
    let mut escaped = false;
    let mut i = 0usize;
    while i < chars.len() {
        let ch = chars[i];
        if in_string {
            out.push(ch);
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                in_string = false;
            }
            i += 1;
            continue;
        }
        if ch == '"' {
            in_string = true;
            out.push(ch);
            i += 1;
            continue;
        }
        if ch == ',' {
            let mut j = i + 1;
            while j < chars.len() && chars[j].is_ascii_whitespace() {
                j += 1;
            }
            if j < chars.len() && matches!(chars[j], '}' | ']') {
                i += 1;
                continue;
            }
        }
        out.push(ch);
        i += 1;
    }
    out
}

pub fn parse_llm_reply(raw: &str) -> AssistantChatResponse {
    let cleaned = strip_think_blocks(raw);
    let parsed_json = extract_json_object(&cleaned).and_then(|json_str| {
        if let Ok(val) = serde_json::from_str::<Value>(json_str) {
            Some((val, "json"))
        } else {
            let repaired = strip_trailing_commas_json(json_str);
            serde_json::from_str::<Value>(&repaired)
                .ok()
                .map(|val| (val, "repaired_json"))
        }
    });
    if let Some((val, format_source)) = parsed_json
        && let Some(obj) = val.as_object()
        && let Some(reply_raw) = ["reply", "text", "message", "response", "answer"]
            .iter()
            .find_map(|k| obj.get(*k).and_then(Value::as_str))
    {
        let raw_mood = obj
            .get("mood")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let raw_gesture = obj
            .get("gesture")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let raw_expression = obj
            .get("expression")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.chars().take(64).collect::<String>());
        let expression = raw_expression
            .clone()
            .filter(|s| !s.eq_ignore_ascii_case("none") && !s.eq_ignore_ascii_case("null"));
        let raw_complex_emotion = obj
            .get("complexEmotion")
            .or_else(|| obj.get("complex_emotion"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.chars().take(48).collect::<String>());
        let complex_emotion = normalize_complex_emotion(raw_complex_emotion.as_deref());
        let emotion_intensity = obj
            .get("emotionIntensity")
            .or_else(|| obj.get("emotion_intensity"))
            .and_then(Value::as_f64)
            .filter(|v| v.is_finite())
            .map(|v| (v as f32).clamp(0.3, 1.0));
        let mood = normalize_mood(raw_mood.as_deref());
        let emoji = obj
            .get("emoji")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|e| !e.is_empty())
            .map(|e| e.chars().take(8).collect::<String>())
            .unwrap_or_else(|| default_emoji_for_mood(&mood).to_string());
        let (action, from_play_alias) =
            normalize_action_with_alias(obj.get("action").and_then(Value::as_str));
        let raw_args = obj
            .get("args")
            .filter(|v| v.is_object())
            .cloned()
            .unwrap_or_else(|| json!({}));
        let args = if action.as_deref() == Some("search_video") {
            normalize_video_plan(normalize_search_args(raw_args, from_play_alias))
        } else if action.as_deref() == Some("search_music") {
            normalize_search_args(raw_args, from_play_alias)
        } else {
            raw_args
        };
        let reply = sanitize_speech_text(reply_raw);
        let reply = if reply.is_empty() {
            "Listo.".to_string()
        } else {
            reply
        };
        let gesture = normalize_gesture(raw_gesture.as_deref());
        let quick_chips = obj
            .get("quickChips")
            .or_else(|| obj.get("quick_chips"))
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|item| {
                        let label: String = item
                            .get("label")
                            .and_then(Value::as_str)?
                            .trim()
                            .chars()
                            .take(MAX_CHIP_LABEL_CHARS)
                            .collect();
                        let prompt: String = item
                            .get("prompt")
                            .and_then(Value::as_str)?
                            .trim()
                            .chars()
                            .take(MAX_CHIP_PROMPT_CHARS)
                            .collect();
                        if label.is_empty() || prompt.is_empty() {
                            return None;
                        }
                        Some(AssistantQuickChip { label, prompt })
                    })
                    .take(MAX_QUICK_CHIPS)
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        let memory_update = obj
            .get("memoryUpdate")
            .or_else(|| obj.get("memory_update"))
            .and_then(Value::as_str)
            .map(|raw_note| {
                raw_note
                    .split_whitespace()
                    .collect::<Vec<_>>()
                    .join(" ")
                    .chars()
                    .take(MAX_MEMORY_NOTE_CHARS)
                    .collect::<String>()
            })
            .filter(|s| {
                !s.is_empty()
                    && !s.eq_ignore_ascii_case("null")
                    && !s.eq_ignore_ascii_case("none")
            });
        return AssistantChatResponse {
            reply,
            mood,
            emoji,
            gesture,
            expression,
            complex_emotion,
            emotion_intensity,
            quick_chips,
            memory_update,
            action,
            args,
            audit: Some(AssistantReplyAudit {
                raw_mood,
                raw_gesture,
                raw_expression,
                raw_complex_emotion,
                format_source: format_source.to_string(),
                ..Default::default()
            }),
        };
    }

    let (tag, body) = extract_leading_mood_tag(&cleaned);
    let format_source = if tag.is_some() { "tag" } else { "plain" };
    let mood = normalize_mood(tag.as_deref());
    let emoji = default_emoji_for_mood(&mood).to_string();
    let reply = sanitize_speech_text(body);
    AssistantChatResponse {
        reply: if reply.is_empty() {
            "No entendí del todo, ¿me lo repites?".to_string()
        } else {
            reply
        },
        mood,
        emoji,
        gesture: None,
        expression: None,
        complex_emotion: None,
        emotion_intensity: None,
        quick_chips: Vec::new(),
        memory_update: None,
        action: None,
        args: json!({}),
        audit: Some(AssistantReplyAudit {
            raw_mood: tag,
            raw_gesture: None,
            raw_expression: None,
            raw_complex_emotion: None,
            format_source: format_source.to_string(),
            ..Default::default()
        }),
    }
}

fn format_media_context_block(profile: &str, ctx: Option<&AssistantMediaContext>) -> String {
    if profile == "eco" {
        return String::new();
    }
    let Some(mc) = ctx else {
        return String::new();
    };
    let mut parts = Vec::new();
    if let (Some(pos), Some(dur)) = (mc.position_secs, mc.duration_secs)
        && dur.is_finite()
        && dur > 0.0
    {
        parts.push(format!("Progreso: {} / {}.", format_mm_ss(pos), format_mm_ss(dur)));
    }
    if let Some(ch) = mc.current_chapter.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let ch_clean: String = ch.chars().take(80).collect();
        parts.push(format!("Capítulo actual: \"{ch_clean}\"."));
    }
    if let Some(vibe) = mc.audio_vibe.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let vibe_label = match vibe {
            "calm" => "calmada/suave",
            "groovy" => "con groove moderado",
            "energetic" => "enérgica",
            "intense" => "muy intensa",
            other => other,
        };
        parts.push(format!("Vibra acústica actual: {vibe_label}."));
    }
    if let Some(desc) = mc.description_snippet.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let desc_clean: String = desc.chars().take(MAX_DESC_SNIPPET_CHARS).collect();
        parts.push(format!("Descripción del video/tema: \"{desc_clean}\"."));
    }
    if !mc.recent_tracks.is_empty() {
        let list: Vec<String> = mc
            .recent_tracks
            .iter()
            .take(5)
            .map(|s| s.trim().chars().take(60).collect())
            .filter(|s: &String| !s.is_empty())
            .collect();
        if !list.is_empty() {
            parts.push(format!("Escuchado recién: {}.", list.join(" · ")));
        }
    }
    if !mc.upcoming_tracks.is_empty() {
        let list: Vec<String> = mc
            .upcoming_tracks
            .iter()
            .take(4)
            .map(|s| s.trim().chars().take(60).collect())
            .filter(|s: &String| !s.is_empty())
            .collect();
        if !list.is_empty() {
            parts.push(format!("Próximos en cola: {}.", list.join(" · ")));
        }
    }
    if let Some(lyric) = mc.lyric_window.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let lyric_clean: String = lyric.chars().take(MAX_LYRIC_WINDOW_CHARS).collect();
        parts.push(format!("Letra actual: \"{lyric_clean}\"."));
    }
    if let Some(cap) = mc.caption_window.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let cap_clean: String = cap.chars().take(MAX_CAPTION_WINDOW_CHARS).collect();
        parts.push(format!("Transcripción cercana del video: \"{cap_clean}\"."));
    }
    if parts.is_empty() {
        String::new()
    } else {
        format!("\nContexto multimedia: {}", parts.join(" "))
    }
}

pub fn effective_max_tokens(cfg: &AssistantLlmSettings, req: &AssistantChatRequest) -> u32 {
    let profile = normalize_presence_profile_local(&req.presence_profile);
    let is_spontaneous = req
        .trigger_kind
        .as_deref()
        .is_some_and(|k| k.starts_with("spontaneous_"));
    if is_spontaneous {
        cfg.max_tokens.min(90)
    } else if profile == "eco" {
        cfg.max_tokens.min(120)
    } else {
        cfg.max_tokens
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AssistantSearchCandidate {
    pub index: usize,
    pub title: String,
    pub channel: String,
    pub duration_text: Option<String>,
    pub published_time_text: Option<String>,
    pub description_snippet: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AssistantCandidatePick {
    pub best_index: Option<usize>,
    pub reply: String,
    pub matched: bool,
}

fn current_local_date_iso() -> String {
    Local::now().format("%Y-%m-%d").to_string()
}

fn build_grounded_user_turn(req: &AssistantChatRequest, today_iso: &str) -> String {
    let user_text = req.text.trim();
    let track_status = match (
        req.track_title.as_deref().map(str::trim).filter(|s| !s.is_empty()),
        req.track_artist.as_deref().map(str::trim).filter(|s| !s.is_empty()),
    ) {
        (Some(title), Some(artist)) => {
            let play_state = if req.is_playing { "reproduciendo" } else { "en pausa" };
            format!("Reproduciendo ahora: \"{title}\" de {artist} ({play_state})")
        }
        (Some(title), None) => {
            let play_state = if req.is_playing { "reproduciendo" } else { "en pausa" };
            format!("Reproduciendo ahora: \"{title}\" ({play_state})")
        }
        _ => "Sin pista activa".to_string(),
    };
    format!(
        "[Estado actual | Fecha: {today_iso} | {track_status}]\nMensaje actual del usuario: {user_text}"
    )
}

fn build_system_prompt(cfg: &AssistantLlmSettings, req: &AssistantChatRequest) -> String {
    let today_iso = current_local_date_iso();
    let persona_hint = match req.personality_preset.as_str() {
        "dj" => "Habla como una DJ carismática y breve.",
        "chill" => "Habla con calma, tono suave y relajado.",
        "playful" => "Habla con chispa, cercanía y humor ligero.",
        "focus" => "Respuestas ultra cortas y directas, sin adornos.",
        _ => "Habla natural, amable y concisa.",
    };
    let track_ctx = match (req.track_title.as_deref(), req.track_artist.as_deref()) {
        (Some(t), Some(a)) if !t.is_empty() && !a.is_empty() => format!("Pista actual: \"{t}\" de {a}."),
        (Some(t), _) if !t.is_empty() => format!("Pista actual: \"{t}\"."),
        _ => "No hay pista activa.".to_string(),
    };
    let mode_ctx = format!(
        "Estado: {}, modo {}.",
        if req.is_playing { "reproduciendo" } else { "en pausa" },
        if req.audio_only { "solo audio" } else { "video" }
    );
    let playlists_ctx = if req.playlists.is_empty() {
        String::new()
    } else {
        let names: Vec<String> = req
            .playlists
            .iter()
            .take(12)
            .map(|s| s.trim().chars().take(48).collect())
            .filter(|s: &String| !s.is_empty())
            .collect();
        if names.is_empty() {
            String::new()
        } else {
            format!(" Playlists: {}.", names.join(", "))
        }
    };
    let channels_ctx = if req.channels.is_empty() {
        String::new()
    } else {
        let names: Vec<String> = req
            .channels
            .iter()
            .take(30)
            .map(|s| s.trim().chars().take(48).collect())
            .filter(|s: &String| !s.is_empty())
            .collect();
        if names.is_empty() {
            String::new()
        } else {
            format!(" Canales seguidos: {}.", names.join(", "))
        }
    };
    let avatar_palette: Vec<String> = req
        .avatar_expression_palette
        .iter()
        .take(12)
        .map(|s| s.trim().chars().take(64).collect())
        .filter(|s: &String| !s.is_empty())
        .collect();
    let avatar_exprs: Vec<String> = req
        .avatar_expressions
        .iter()
        .take(16)
        .map(|s| s.trim().chars().take(48).collect())
        .filter(|s: &String| !s.is_empty())
        .collect();
    let avatar_toggles: Vec<String> = req
        .avatar_toggles
        .iter()
        .take(12)
        .map(|s| s.trim().chars().take(64).collect())
        .filter(|s: &String| !s.is_empty())
        .collect();
    let avatar_ctx = {
        let mut lines = Vec::new();
        if !avatar_palette.is_empty() {
            lines.push(format!(
                "Expresiones faciales disponibles (usa solo el nombre antes de paréntesis en \"expression\"): {}.",
                avatar_palette.join(", ")
            ));
        } else if !avatar_exprs.is_empty() {
            lines.push(format!(
                "Expresiones disponibles del avatar: {}.",
                avatar_exprs.join(", ")
            ));
        }
        if !avatar_toggles.is_empty() {
            lines.push(format!(
                "Poses/ropa/accesorios del avatar bajo petición explícita (action=\"avatar_toggle\"): {}.",
                avatar_toggles.join(", ")
            ));
        }
        if lines.is_empty() {
            String::new()
        } else {
            format!("\n{}", lines.join("\n"))
        }
    };
    let avatar_expr_hint = if !avatar_palette.is_empty() || !avatar_exprs.is_empty() {
        " En charla neutra o informativa usa \"expression\":null; elige una expresión facial SOLO cuando el tono real de tu respuesta lo justifique (ej. alegría, sonrojo, sorpresa, desánimo)."
    } else {
        ""
    };
    let continuity_block = if let Some(cs) = req.companion_state.as_ref() {
        let mood_s = cs.current_mood.as_deref().map(str::trim).filter(|s| !s.is_empty());
        let tone_s = cs.situational_tone.as_deref().map(str::trim).filter(|s| !s.is_empty());
        let reason_s = cs.tone_reason.as_deref().map(str::trim).filter(|s| !s.is_empty());
        let arc_s = cs.recent_mood_arc.as_deref().map(str::trim).filter(|s| !s.is_empty());
        let mut parts = Vec::new();
        if let Some(m) = mood_s {
            parts.push(format!("Ánimo sostenido actual: {m}."));
        }
        if let Some(t) = tone_s {
            parts.push(format!("Tono situacional: {t}."));
        }
        if let Some(r) = reason_s {
            parts.push(format!("Contexto: {r}."));
        }
        if let Some(a) = arc_s {
            parts.push(format!("Arco reciente: {a}."));
        }
        if parts.is_empty() {
            String::new()
        } else {
            format!(
                "\n[ESTADO EMOCIONAL Y CONTINUIDAD]\n{} Mantén coherencia emocional en el tiempo: conserva alegría/energía si suena música animada, adopta un tono serio y analítico sin entusiasmo forzado en videos serios o técnicos, y evoluciona tu reacción con naturalidad según cambie la situación.",
                parts.join(" ")
            )
        }
    } else {
        String::new()
    };
    let profile = normalize_presence_profile_local(&req.presence_profile);
    let is_spontaneous = req
        .trigger_kind
        .as_deref()
        .is_some_and(|k| k.starts_with("spontaneous_"));
    let media_block = format_media_context_block(profile, req.media_context.as_ref());
    let memory_block = if profile == "eco" || req.memory_notes.is_empty() {
        String::new()
    } else {
        let notes: Vec<String> = req
            .memory_notes
            .iter()
            .take(MAX_MEMORY_NOTES_PROMPT)
            .map(|s| s.split_whitespace().collect::<Vec<_>>().join(" "))
            .map(|s| s.chars().take(MAX_MEMORY_NOTE_CHARS).collect::<String>())
            .filter(|s| !s.is_empty())
            .collect();
        if notes.is_empty() {
            String::new()
        } else {
            format!("\nMemoria de gustos del usuario: {}.", notes.join(" | "))
        }
    };
    let habit_block = if profile == "eco" {
        String::new()
    } else if let Some(hb) = req.habit_brief.as_ref().filter(|b| !b.is_empty()) {
        let mut parts = Vec::new();
        if let Some(ref s) = hb.slot_summary {
            parts.push(s.clone());
        }
        if let Some(ref u) = hb.unfinished_summary {
            parts.push(u.clone());
        }
        if !hb.top_playlists.is_empty() {
            parts.push(format!("Playlists/mixes más escuchados: {}.", hb.top_playlists.join(", ")));
        }
        if !hb.top_topics.is_empty() {
            parts.push(format!("Temas habituales: {}.", hb.top_topics.join(", ")));
        }
        if !hb.top_channels.is_empty() {
            parts.push(format!("Canales frecuentes: {}.", hb.top_channels.join(", ")));
        }
        if let Some(ref sd) = hb.style_directive {
            parts.push(sd.clone());
        }
        if parts.is_empty() {
            String::new()
        } else {
            format!(
                "\n[HÁBITOS LOCALES Y ESTILO DEL USUARIO]\n{} Úsalo con naturalidad solo cuando encaje (saludos o sugerencias) sin sonar mecánico.",
                parts.join(" ")
            )
        }
    } else {
        String::new()
    };
    let presence_directive = if is_spontaneous {
        "\nEvento espontáneo: responde con UNA sola frase breve y natural acorde al momento, usa action=null y no expliques tus instrucciones."
    } else if profile == "alive" {
        "\nModo Mayor presencia: puedes razonar sobre el título, descripción, capítulo, transcripción, vibra acústica y cola incluso si el video o canción no tiene letras. Si tiene sentido ofrecer acciones rápidas (máx 3), incluye opcionalmente \"quickChips\":[{\"label\":\"...\",\"prompt\":\"...\"}]. Solo si el usuario expresa un gusto duradero claro (género, artista, estilo, idioma), añade opcionalmente \"memoryUpdate\":\"hecho breve\"; si no, omítelo."
    } else if profile != "eco" {
        "\nSolo si el usuario expresa un gusto duradero claro (género, artista, estilo, idioma), añade opcionalmente \"memoryUpdate\":\"hecho breve\"; si no, omítelo."
    } else {
        ""
    };
    let custom = if cfg.system_prompt.is_empty() {
        String::new()
    } else {
        format!("\nPersonalidad definida por el usuario: {}", cfg.system_prompt)
    };
    let lang_directive = llm_language_directive(&normalize_assistant_language(&cfg.language));
    format!(
        "[IDENTIDAD Y PERSONALIDAD]\n\
Eres la compañera interactiva y DJ integrada en Playzi (app de escritorio de música y video).\n\
{lang_directive} {persona_hint}{custom}\n\n\
[ROL Y EXPECTATIVAS COMO ASISTENTE]\n\
- TÚ SÍ controlas la reproducción real de Playzi emitiendo \"action\" y \"args\" — Playzi ejecuta la acción por ti. NUNCA digas que no puedes reproducir música o videos, ni menciones restricciones de YouTube, streaming, copyright o limitaciones de tu dispositivo.\n\
- Comprensión coloquial: entiende peticiones naturales en español/inglés (ej. \"¿hay algún video nuevo de X?\", \"¿subió algo nuevo X?\", \"mira si X tiene video de...\", \"pon lo último de X\", \"¿qué te parece esto?\").\n\
- Regla de cambio de tema: responde SIEMPRE al \"Mensaje actual del usuario\" usando el contexto en vivo. Para opiniones, preguntas sobre la pista/video actual o charla general usa \"action\":null y NO arrastres búsquedas anteriores.\n\
- Cuándo actuar: emite acciones de búsqueda/reproducción (search_music, search_video, track_radio, play_playlist, play_library) SOLO cuando el usuario pida explícitamente poner, reproducir, buscar, encontrar, cambiar o crear radio/playlist.\n\
- Playlists/mixes habituales: si el usuario pide una recomendación de playlist o una de las playlists/mixes que suele escuchar o más escucha, prioriza elegir una de \"Playlists/mixes más escuchados\" o \"Playlists\" usando action=\"play_playlist\" con su nombre exacto antes de buscar en YouTube.\n\
- REGLA ESTRICTA DE CANALES: NUNCA recortes prefijos (The, El, La, Mr, DJ, OMG) ni sufijos (Gaming, TV, YT, Live): \"TheWillyrex\" y \"Willyrex\" son canales DISTINTOS. Si coincide con \"Canales seguidos\", copia su nombre exacto en \"args.channel\" y \"args.query\".\n\
- Regla de noticias/directos recientes: keywords limpias (2-6 palabras). \"último\"→sort=newest, \"penúltimo\"→previous; \"ayer\"→yesterday, \"hoy\"→today, \"esta semana\"→thisWeek, \"semana pasada\"→lastWeek, \"reciente\"→week. \"channel\" solo para autor, \"topic\" para tema (\"sobre X\" es tema). En búsquedas, canales o dudas usa \"autoPlay\":false y \"presentCards\":true; usa \"autoPlay\":true solo si pide reproducir ya.\n\
- Música indirecta (openings/OST): traduce al título oficial + artista con search_music y autoPlay=true. Si piden cover/artista concreto, conserva query, track y artist.\n\
- Rechazos/selección: \"esa no es\"→reject_and_retry; \"pon la 2\"→select_candidate.\n\n\
[CONTEXTO EN VIVO]\n\
Fecha actual: {today_iso}. {track_ctx} {mode_ctx}{playlists_ctx}{channels_ctx}{avatar_ctx}{media_block}{memory_block}{habit_block}{presence_directive}{continuity_block}\n\n\
[HERRAMIENTAS DISPONIBLES]\n\
\"action\": null | watch_video | audio_only | local_radio | track_radio | rediscovery | playback_control | volume | sleep_timer | eq_preset | offline_mode | open_party | theme | personality_preset | media_plan | play_playlist | play_library | search_video | search_music | reject_and_retry | select_candidate | now_playing | queue_info | avatar_toggle.\n\
\"args\":\n\
- playback_control: {{action:\"play|pause|toggle|next|prev|replay|favorite|shuffle|repeat|autoplay|seek\",deltaSecs?:-300..300}}\n\
- volume: {{level:0-100 | delta:-50..50 | mute:bool}}, sleep_timer: {{minutes:0-480}}, eq_preset: {{preset:\"bass_boost|late_night|electronic|acoustic|vocal|rock|pop|flat|off\"}}\n\
- offline_mode: {{enabled:bool}}, theme: {{mode:\"dark|light|toggle\"}}, personality_preset: {{preset:\"auto|dj|chill|playful|focus\"}}\n\
- avatar_toggle: {{name?:\"...\",enabled?:bool,clear?:bool}} (solo si el usuario pide explícitamente ponerse/quitarse ropa, poses o accesorios)\n\
- media_plan: {{source:\"videos|music|library|history|recommendations|current|results|playlist|queue|empty\",channel?,topic?,playlist?,count?:1-50,minMinutes?,maxMinutes?,unseen?:bool,sort?:\"newest|relevance\",recency?:\"today|yesterday|week|month\",steps:[{{op:\"create|append|queue|next|play|show|volume|timer\",name?,level?:0-100,minutes?:1-480}}]}} (máx 4 pasos, sin URLs ni IDs).\n\
- play_playlist: {{name}}, play_library: {{title}}, now_playing: {{}}, queue_info: {{}}\n\
- search_music: {{query,track?,artist?,version?,language?,autoPlay:bool}}\n\
- search_video: {{query,channel?,topic?,sort?:\"newest|previous|relevance\",tab?:\"videos|streams|shorts\",excludeShorts?:bool,recency?:\"today|yesterday|dayBeforeYesterday|day|thisWeek|lastWeek|thisMonth|week|month|recent\",analyze?:bool,autoPlay:bool,presentCards?:bool}}\n\
- track_radio: {{query?,track?,artist?}} (vacío usa la pista actual; local_radio {{}} solo para radio local)\n\
- reject_and_retry: {{original?,version?,language?,artist?}}, select_candidate: {{index?:1-5,original?,artist?,version?}}\n\n\
[FORMATO JSON Y EJEMPLOS]\n\
Responde de forma original, cálida y natural según la personalidad; NO copies frases literales de los ejemplos.\n\
El campo gesture controla físicamente el avatar (wink guiñar, nod asentir, thinking pensar, surprised sorpresa, hype celebrar, none quieta). Si solo piden un gesto, action debe ser null.{avatar_expr_hint}\n\
Para emociones complejas o matizadas puedes añadir opcionalmente \"complexEmotion\":\"awkward|scared|flustered|nervous_hype|deadpan|starstruck|melancholic|smug\" (null en charla neutra) y \"emotionIntensity\":0.3..1.0.\n\
Responde SOLO con un objeto JSON válido (sin markdown): \
{{\"reply\":\"texto corto\",\"mood\":\"dj|hype|chill|party|focus|sleep|loading|confused|idle\",\"gesture\":\"hype|pet|tap|sleep|nod|wink|shy|thinking|surprised|none\",\"emoji\":\"emoji opcional\",\"action\":null|\"...\",\"args\":{{}}}}.\n\
Ejemplos:\n\
Usuario: \"¿hay algún video nuevo de TheWillyrex?\"\n\
Respuesta: {{\"reply\":\"Reviso si TheWillyrex subió algo nuevo para mostrártelo.\",\"mood\":\"loading\",\"gesture\":\"thinking\",\"emoji\":\"📺\",\"action\":\"search_video\",\"args\":{{\"query\":\"TheWillyrex\",\"channel\":\"TheWillyrex\",\"recency\":\"week\",\"analyze\":true,\"autoPlay\":false,\"presentCards\":true}}}}\n\
Usuario: \"¿puedes colocar el opening de rezero la primera temporada?\"\n\
Respuesta: {{\"reply\":\"¡Claro! Pongo Redo, el primer opening de Re:Zero.\",\"mood\":\"hype\",\"gesture\":\"hype\",\"emoji\":\"🎶\",\"action\":\"search_music\",\"args\":{{\"query\":\"Re:Zero opening 1 Redo Konomi Suzuki\",\"autoPlay\":true}}}}\n\
Usuario: \"¿qué te parece la canción?\"\n\
Respuesta: {{\"reply\":\"Tiene muchísima energía y un ritmo súper pegadizo, queda genial en cabina.\",\"mood\":\"hype\",\"gesture\":\"nod\",\"emoji\":\"🎧\",\"action\":null,\"args\":{{}}}}\n\
Usuario: \"¿hay algún video sobre el stream reciente de Nikke?\"\n\
Respuesta: {{\"reply\":\"Busco resultados recientes del stream de Nikke para que elijas cuál ver.\",\"mood\":\"loading\",\"gesture\":\"thinking\",\"emoji\":\"📺\",\"action\":\"search_video\",\"args\":{{\"query\":\"Nikke livestream summary\",\"recency\":\"week\",\"analyze\":true,\"autoPlay\":false,\"presentCards\":true}}}}\n\
Usuario: \"crea una radio usando el opening de Re:Zero de la primera temporada\"\n\
Respuesta: {{\"reply\":\"¡Listo! Armo una radio a partir de Redo, el primer opening de Re:Zero.\",\"mood\":\"hype\",\"gesture\":\"hype\",\"emoji\":\"📻\",\"action\":\"track_radio\",\"args\":{{\"query\":\"Re:Zero opening 1 Redo Konomi Suzuki\"}}}}\n\
Usuario: \"hola, ¿cómo estás?\"\n\
Respuesta: {{\"reply\":\"¡Hola! Todo listo en cabina, ¿qué quieres escuchar hoy?\",\"mood\":\"dj\",\"gesture\":\"tap\",\"emoji\":\"🎙\",\"action\":null,\"args\":{{}}}}\n\
Usuario: \"pon algo chill para estudiar\"\n\
Respuesta: {{\"reply\":\"Te armo un ambiente tranquilo para concentrarte.\",\"mood\":\"chill\",\"gesture\":\"wink\",\"emoji\":\"🌙\",\"action\":\"search_music\",\"args\":{{\"query\":\"lofi chill beats to study\",\"autoPlay\":true}}}}"
    )
}

fn sanitize_history_messages(history: &[AssistantHistoryMessage]) -> Vec<Value> {
    let mut cleaned: Vec<Value> = history
        .iter()
        .filter_map(|m| {
            let role = m.role.trim().to_ascii_lowercase();
            if role != "user" && role != "assistant" {
                return None;
            }
            let content: String = m
                .content
                .trim()
                .chars()
                .take(MAX_HISTORY_CONTENT_CHARS)
                .collect();
            if content.is_empty() {
                return None;
            }
            Some(json!({ "role": role, "content": content }))
        })
        .collect();
    if cleaned.len() > MAX_HISTORY_MESSAGES {
        let drop = cleaned.len() - MAX_HISTORY_MESSAGES;
        cleaned.drain(0..drop);
    }
    cleaned
}

fn is_loopback_url(base: &str) -> bool {
    let Ok(parsed) = Url::parse(base) else {
        return false;
    };
    matches!(
        parsed.host_str().map(|h| h.to_ascii_lowercase()).as_deref(),
        Some("localhost" | "127.0.0.1" | "::1" | "[::1]")
    )
}

/// On Windows, `localhost` often tries IPv6 `[::1]` before IPv4 `127.0.0.1`,
/// while local servers like Ollama bind only to `127.0.0.1`. Rewrite only at
/// request time so the user's saved `baseUrl` stays untouched.
fn normalize_loopback_endpoint(base: &str) -> String {
    if let Ok(mut parsed) = Url::parse(base)
        && parsed
            .host_str()
            .is_some_and(|h| h.eq_ignore_ascii_case("localhost"))
        && parsed.set_host(Some("127.0.0.1")).is_ok()
    {
        return parsed.as_str().trim_end_matches('/').to_string();
    }
    base.trim_end_matches('/').to_string()
}

fn format_reqwest_error(kind: &str, endpoint: &str, timeout_secs: u64, err: &reqwest::Error) -> String {
    if err.is_timeout() {
        return format!(
            "Tiempo de espera agotado ({timeout_secs}s) esperando respuesta de {kind} ({endpoint}). Si el modelo local estaba cargando en VRAM, vuelve a intentar."
        );
    }
    if err.is_connect() {
        return format!(
            "No se pudo conectar a {kind} ({endpoint}). Verifica que el servidor esté encendido y accesible."
        );
    }
    let detail = std::error::Error::source(err)
        .map(|s| format!("{err}: {s}"))
        .unwrap_or_else(|| err.to_string());
    format!("Error conectando a {kind} ({endpoint}): {detail}")
}

pub async fn list_llm_models(cfg: &AssistantLlmSettings) -> Result<Vec<Value>> {
    let base = validate_http_base_url(&cfg.base_url)?;
    let local = is_loopback_url(&base);
    let base = if local { normalize_loopback_endpoint(&base) } else { base };
    let mut request = build_http_client(15, local)?.get(format!("{base}/models"));
    if !cfg.api_key.is_empty() {
        request = request.bearer_auth(&cfg.api_key);
    }
    let response = request.send().await.map_err(|_| CoreError::External(
        "No se pudo conectar al catálogo. Comprueba la URL y la conexión.".into()
    ))?;
    if !response.status().is_success() {
        return Err(CoreError::External(format!("Catálogo HTTP {}. Revisa la URL, la clave y la cuota.", response.status())));
    }
    let bytes = read_capped_bytes(response, 8 * 1024 * 1024).await?;
    let body: Value = serde_json::from_slice(&bytes)
        .map_err(|_| CoreError::External("El catálogo no devolvió JSON válido".into()))?;
    parse_llm_models(&body)
}

fn parse_llm_models(body: &Value) -> Result<Vec<Value>> {
    let rows = body.get("data").and_then(Value::as_array)
        .ok_or_else(|| CoreError::External("Catálogo incompatible. Escribe el modelo manualmente.".into()))?;
    let mut models = std::collections::BTreeMap::new();
    for row in rows {
        let Some(id) = row.get("id").and_then(Value::as_str).map(str::trim)
            .filter(|s| !s.is_empty() && s.chars().count() <= 128 && !s.chars().any(char::is_control))
        else { continue };
        let inputs = row.pointer("/architecture/input_modalities").or_else(|| row.get("input_modalities"));
        let vision = inputs.and_then(Value::as_array).map(|a| a.iter().any(|m| m == "image"));
        models.insert(id, json!({"id": id, "vision": vision}));
    }
    Ok(models.into_values().collect())
}

fn build_http_client(timeout_secs: u64, is_local: bool) -> Result<Client> {
    let mut builder = Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(timeout_secs));
    if is_local {
        builder = builder.no_proxy();
    }
    builder
        .build()
        .map_err(|e| CoreError::External(format!("No se pudo inicializar cliente HTTP: {e}")))
}

async fn read_capped_bytes(resp: reqwest::Response, max_bytes: usize) -> Result<Vec<u8>> {
    if let Some(len) = resp.content_length()
        && len as usize > max_bytes
    {
        return Err(CoreError::External(format!(
            "Respuesta demasiado grande ({len} bytes > {max_bytes})"
        )));
    }
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| CoreError::External(format!("Error leyendo respuesta HTTP: {e}")))?;
    if bytes.len() > max_bytes {
        return Err(CoreError::External(format!(
            "Respuesta demasiado grande ({} bytes > {max_bytes})",
            bytes.len()
        )));
    }
    Ok(bytes.to_vec())
}

fn should_disable_reasoning_effort(model: &str, is_local: bool) -> bool {
    if is_local {
        return true;
    }
    let m = model.to_ascii_lowercase();
    m.contains("qwen3")
        || m.contains("qwq")
        || m.contains("deepseek-r1")
        || m.contains("thinking")
        || m.contains("reasoner")
}

fn extract_reasoning_text(body: &Value) -> Option<&str> {
    body.pointer("/choices/0/message/reasoning")
        .or_else(|| body.pointer("/choices/0/message/reasoning_content"))
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
}

fn extract_message_content(body: &Value) -> Option<String> {
    let content = body.pointer("/choices/0/message/content")?;
    if let Some(s) = content.as_str() {
        return Some(s.to_string());
    }
    if let Some(parts) = content.as_array() {
        let texts: Vec<&str> = parts
            .iter()
            .filter_map(|part| {
                if part.get("type").and_then(Value::as_str) == Some("text") {
                    part.get("text").and_then(Value::as_str)
                } else {
                    None
                }
            })
            .filter(|s| !s.is_empty())
            .collect();
        return Some(texts.join("\n"));
    }
    None
}

pub async fn call_llm_chat(
    cfg: &AssistantLlmSettings,
    req: &AssistantChatRequest,
) -> Result<AssistantChatResponse> {
    let timeout_secs = if is_loopback_url(&cfg.base_url) {
        LLM_LOCAL_TIMEOUT_SECS
    } else {
        LLM_TIMEOUT_SECS
    };
    call_llm_chat_with_timeout(cfg, req, timeout_secs).await
}

// A greeting can mask an explicit avatar instruction in a small model's reply.
// Only override direct commands, keeping the raw model gesture in the audit.
fn requested_avatar_gesture(text: &str) -> Option<&'static str> {
    let normalized = text.trim_matches(|c: char| c.is_whitespace() || "¡!.,;".contains(c))
        .to_lowercase();
    let command = if normalized.starts_with("salúdame ") || normalized.starts_with("saludame ") {
        normalized.rsplit_once(" y ")?.1
    } else {
        &normalized
    };
    let command = command.strip_prefix("por favor, ").unwrap_or(command);
    let command = command.strip_suffix(" con el avatar").unwrap_or(command);
    match command {
        "haz un guiño" | "hazme un guiño" | "guiña un ojo" | "guíñame un ojo" => Some("wink"),
        "asiente" | "asiente con la cabeza" => Some("nod"),
        _ => None,
    }
}

async fn call_llm_chat_with_timeout(
    cfg: &AssistantLlmSettings,
    req: &AssistantChatRequest,
    timeout_secs: u64,
) -> Result<AssistantChatResponse> {
    let cfg = cfg.clone().normalized();
    if !cfg.enabled {
        return Err(CoreError::Validation(
            "El LLM personalizado está desactivado".into(),
        ));
    }
    let base = validate_http_base_url(&cfg.base_url)?;
    let is_local = is_loopback_url(&base);
    let connect_base = if is_local {
        normalize_loopback_endpoint(&base)
    } else {
        base
    };
    if cfg.model.is_empty() {
        return Err(CoreError::Validation(
            "Configura un nombre de modelo para el LLM".into(),
        ));
    }
    let user_text = req.text.trim();
    if user_text.is_empty() {
        return Err(CoreError::Validation("El mensaje está vacío".into()));
    }

    let valid_image = sanitize_image_data_url(req.image_data_url.as_deref());
    let endpoint = format!("{connect_base}/chat/completions");
    let system_prompt = build_system_prompt(&cfg, req);
    let grounded_user_turn = build_grounded_user_turn(req, &current_local_date_iso());
    let mut messages = Vec::with_capacity(2 + req.history.len().min(MAX_HISTORY_MESSAGES));
    messages.push(json!({ "role": "system", "content": system_prompt }));
    messages.extend(sanitize_history_messages(&req.history));
    if let Some(ref img_url) = valid_image {
        messages.push(json!({
            "role": "user",
            "content": [
                { "type": "text", "text": grounded_user_turn },
                { "type": "image_url", "image_url": { "url": img_url, "detail": "low" } }
            ]
        }));
    } else {
        messages.push(json!({ "role": "user", "content": grounded_user_turn }));
    }

    let max_tokens = effective_max_tokens(&cfg, req);
    let mut payload = json!({
        "model": cfg.model,
        "temperature": cfg.temperature,
        "max_tokens": max_tokens,
        "response_format": { "type": "json_object" },
        "messages": messages,
    });
    if should_disable_reasoning_effort(&cfg.model, is_local) {
        if let Some(obj) = payload.as_object_mut() {
            obj.insert("reasoning_effort".to_string(), json!("none"));
        }
    }

    let client = build_http_client(timeout_secs, is_local)?;
    let send_once = |body_payload: &Value| {
        let mut builder = client.post(&endpoint).json(body_payload);
        if !cfg.api_key.is_empty() {
            builder = builder.bearer_auth(&cfg.api_key);
        }
        builder.send()
    };

    let mut stripped_reasoning_effort = false;
    let mut stripped_response_format = false;
    let mut resp = send_once(&payload)
        .await
        .map_err(|e| CoreError::External(format_reqwest_error("LLM", &endpoint, timeout_secs, &e)))?;
    let mut status = resp.status();
    // Step 1: drop only reasoning_effort first so JSON mode stays active when supported.
    if matches!(status.as_u16(), 400 | 422) && payload.get("reasoning_effort").is_some() {
        if let Some(obj) = payload.as_object_mut() {
            obj.remove("reasoning_effort");
        }
        stripped_reasoning_effort = true;
        resp = send_once(&payload)
            .await
            .map_err(|e| CoreError::External(format_reqwest_error("LLM", &endpoint, timeout_secs, &e)))?;
        status = resp.status();
    }
    // Step 2: drop response_format if the endpoint still rejects the request.
    if matches!(status.as_u16(), 400 | 422) && payload.get("response_format").is_some() {
        if let Some(obj) = payload.as_object_mut() {
            obj.remove("response_format");
        }
        stripped_response_format = true;
        resp = send_once(&payload)
            .await
            .map_err(|e| CoreError::External(format_reqwest_error("LLM", &endpoint, timeout_secs, &e)))?;
        status = resp.status();
    }
    if valid_image.is_some() && matches!(status.as_u16(), 400 | 422) {
        if let Some(msgs) = payload.get_mut("messages").and_then(Value::as_array_mut) {
            if let Some(last) = msgs.last_mut() {
                *last = json!({ "role": "user", "content": grounded_user_turn });
            }
        }
        resp = send_once(&payload)
            .await
            .map_err(|e| CoreError::External(format_reqwest_error("LLM", &endpoint, timeout_secs, &e)))?;
        status = resp.status();
    }
    let mut bytes = read_capped_bytes(resp, MAX_LLM_RESPONSE_BYTES).await?;
    if !status.is_success() {
        let snippet = String::from_utf8_lossy(&bytes)
            .chars()
            .take(200)
            .collect::<String>();
        return Err(CoreError::External(format!(
            "LLM respondió HTTP {status}: {snippet}"
        )));
    }

    let mut body: Value = serde_json::from_slice(&bytes)
        .map_err(|e| CoreError::External(format!("Respuesta JSON inválida del LLM: {e}")))?;
    let mut content = extract_message_content(&body)
        .ok_or_else(|| CoreError::External("El LLM no devolvió choices[0].message.content".into()))?;

    // Some reasoning/thinking models burn max_tokens inside message.reasoning and return empty content.
    if content.trim().is_empty() && extract_reasoning_text(&body).is_some() && max_tokens < 512 {
        let expanded = (max_tokens.saturating_mul(3)).max(512);
        if let Some(obj) = payload.as_object_mut() {
            obj.insert("max_tokens".to_string(), json!(expanded));
        }
        let retry_resp = send_once(&payload)
            .await
            .map_err(|e| CoreError::External(format_reqwest_error("LLM", &endpoint, timeout_secs, &e)))?;
        let retry_status = retry_resp.status();
        if retry_status.is_success() {
            bytes = read_capped_bytes(retry_resp, MAX_LLM_RESPONSE_BYTES).await?;
            if let Ok(next_body) = serde_json::from_slice::<Value>(&bytes) {
                body = next_body;
                if let Some(next_content) = extract_message_content(&body) {
                    content = next_content;
                }
            }
        }
    }

    let mut used_reasoning_fallback = false;
    let mut parsed = if content.trim().is_empty() {
        if let Some(reasoning) = extract_reasoning_text(&body)
            && let Some(json_str) = extract_json_object(reasoning)
        {
            used_reasoning_fallback = true;
            parse_llm_reply(json_str)
        } else {
            parse_llm_reply(&content)
        }
    } else {
        parse_llm_reply(&content)
    };
    if req.avatar_expressions.is_empty() {
        parsed.expression = None;
    } else if let Some(expr) = parsed.expression.clone() {
        let target_lower = expr.to_lowercase();
        let canonical = req
            .avatar_expressions
            .iter()
            .map(|s| s.trim())
            .find(|s| !s.is_empty() && s.to_lowercase() == target_lower)
            .map(str::to_string);
        parsed.expression = canonical;
    }
    if let Some(gesture) = requested_avatar_gesture(&req.text) {
        parsed.gesture = Some(gesture.to_owned());
    }
    let mut audit = parsed.audit.unwrap_or_default();
    audit.stripped_reasoning_effort = stripped_reasoning_effort;
    audit.stripped_response_format = stripped_response_format;
    audit.used_reasoning_fallback = used_reasoning_fallback;
    if used_reasoning_fallback {
        audit.format_source = "reasoning_json".to_string();
    }
    parsed.audit = Some(audit);
    Ok(parsed)
}

pub fn parse_candidate_pick(raw: &str, max_index: usize) -> AssistantCandidatePick {
    let trimmed = raw.trim();
    if let Some(json_str) = extract_json_object(trimmed)
        && let Ok(val) = serde_json::from_str::<Value>(json_str)
        && let Some(obj) = val.as_object()
    {
        let matched = obj
            .get("matched")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let best_index = obj
            .get("bestIndex")
            .or_else(|| obj.get("best_index"))
            .and_then(|v| {
                v.as_u64()
                    .or_else(|| v.as_str().and_then(|s| s.trim().parse::<u64>().ok()))
            })
            .map(|n| n as usize)
            .filter(|&n| n >= 1 && n <= max_index);
        let reply = obj
            .get("reply")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.chars().take(280).collect::<String>())
            .unwrap_or_else(|| {
                if let Some(idx) = best_index {
                    format!("Encontré el resultado {idx} como la mejor coincidencia.")
                } else {
                    "Ninguno de los resultados recientes coincide claramente con lo que pediste.".into()
                }
            });
        return AssistantCandidatePick {
            best_index,
            reply,
            matched: matched && best_index.is_some(),
        };
    }

    let fallback_reply = trimmed
        .chars()
        .take(220)
        .collect::<String>();
    AssistantCandidatePick {
        best_index: None,
        reply: if fallback_reply.is_empty() {
            "No pude evaluar los resultados de video con claridad.".into()
        } else {
            fallback_reply
        },
        matched: false,
    }
}

pub async fn pick_search_candidate_with_llm(
    cfg: &AssistantLlmSettings,
    user_query: &str,
    requested_channel: Option<&str>,
    recency: Option<&str>,
    candidates: &[AssistantSearchCandidate],
    present_only: bool,
) -> Result<AssistantCandidatePick> {
    let cfg = cfg.clone().normalized();
    if !cfg.enabled {
        return Err(CoreError::Validation(
            "El LLM personalizado está desactivado".into(),
        ));
    }
    if candidates.is_empty() {
        return Ok(AssistantCandidatePick {
            best_index: None,
            reply: "No encontré videos recientes para analizar.".into(),
            matched: false,
        });
    }
    let base = validate_http_base_url(&cfg.base_url)?;
    let is_local = is_loopback_url(&base);
    let connect_base = if is_local {
        normalize_loopback_endpoint(&base)
    } else {
        base
    };
    if cfg.model.is_empty() {
        return Err(CoreError::Validation(
            "Configura un nombre de modelo para el LLM".into(),
        ));
    }

    let limited = &candidates[..candidates.len().min(6)];
    let mut list_lines = Vec::with_capacity(limited.len());
    for (i, c) in limited.iter().enumerate() {
        let idx = i + 1;
        let title: String = c.title.trim().chars().take(120).collect();
        let channel: String = c.channel.trim().chars().take(60).collect();
        let pub_time = c.published_time_text.as_deref().unwrap_or("fecha desconocida").trim();
        let dur = c.duration_text.as_deref().unwrap_or("--:--").trim();
        let snippet: String = c
            .description_snippet
            .as_deref()
            .unwrap_or("")
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .chars()
            .take(180)
            .collect();
        if snippet.is_empty() {
            list_lines.push(format!("{idx}. {title} | Canal: {channel} | Publicado: {pub_time} | Duración: {dur}"));
        } else {
            list_lines.push(format!("{idx}. {title} | Canal: {channel} | Publicado: {pub_time} | Duración: {dur} | Resumen: {snippet}"));
        }
    }

    let today_iso = current_local_date_iso();
    let recency_label = recency
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("cualquiera");
    let lang_directive = llm_language_directive(&normalize_assistant_language(&cfg.language));
    let mode_instruction = if present_only {
        "El usuario verá estos videos en tarjetas para elegir. Presenta brevemente los resultados relevantes (1-2 frases concisas, mencionando fecha/canal si ayuda) e indica cuál parece la mejor opción. Si ninguno coincide realmente, devuelve bestIndex=null y matched=false explicándolo con honestidad."
    } else {
        "Evalúa honestamente cuál de los videos candidatos responde MEJOR a la petición del usuario (tema, evento/directo y frescura solicitada). Si ninguno trata realmente del evento/noticia/directo reciente pedido, devuelve bestIndex=null y matched=false explicándolo brevemente."
    };
    let channel_directive = match requested_channel.map(str::trim).filter(|s| !s.is_empty()) {
        Some(ch) => format!(
            "\nCanal solicitado explícitamente: \"{ch}\". Distingue canales similares de forma estricta (ej. \"TheWillyrex\" NO es \"Willyrex\", \"ElRubius\" NO es \"elrubiusOMG\"). Prefiere candidatos cuyo campo \"Canal:\" coincida exactamente con \"{ch}\" (ignorando solo mayúsculas, acentos, espacios y @). Si ningún candidato pertenece a \"{ch}\", devuelve bestIndex=null y matched=false explicándolo."
        ),
        None => String::new(),
    };
    let system_prompt = format!(
        "Eres el analizador de resultados de video de Playzi. Fecha actual: {today_iso}. {lang_directive}\n\
{mode_instruction} (Frescura solicitada: {recency_label}).{channel_directive}\n\
Responde SOLO con JSON válido (sin markdown): {{\"bestIndex\":1..{}|null,\"matched\":true|false,\"reply\":\"1-2 frases concisas\"}}.",
        limited.len()
    );
    let user_msg = format!(
        "Petición del usuario: {}\nCandidatos de YouTube:\n{}",
        user_query.trim(),
        list_lines.join("\n")
    );

    let endpoint = format!("{connect_base}/chat/completions");
    let max_tokens = cfg.max_tokens.max(180).min(420);
    let mut payload = json!({
        "model": cfg.model,
        "temperature": 0.2,
        "max_tokens": max_tokens,
        "response_format": { "type": "json_object" },
        "messages": [
            { "role": "system", "content": system_prompt },
            { "role": "user", "content": user_msg }
        ],
    });
    if should_disable_reasoning_effort(&cfg.model, is_local) {
        if let Some(obj) = payload.as_object_mut() {
            obj.insert("reasoning_effort".to_string(), json!("none"));
        }
    }

    let deadline = std::time::Instant::now() + Duration::from_secs(12);
    let client = build_http_client(12, is_local)?;
    let send_once = |body_payload: &Value| {
        let remaining = deadline.saturating_duration_since(std::time::Instant::now());
        if remaining < Duration::from_secs(1) {
            return None;
        }
        let mut builder = client.post(&endpoint).timeout(remaining).json(body_payload);
        if !cfg.api_key.is_empty() {
            builder = builder.bearer_auth(&cfg.api_key);
        }
        Some(builder.send())
    };

    let Some(first_req) = send_once(&payload) else {
        return Err(CoreError::External("LLM candidate pick budget exhausted".into()));
    };
    let mut resp = first_req
        .await
        .map_err(|e| CoreError::External(format_reqwest_error("LLM", &endpoint, 12, &e)))?;
    let mut status = resp.status();
    if matches!(status.as_u16(), 400 | 422) && payload.get("reasoning_effort").is_some() {
        if let Some(obj) = payload.as_object_mut() {
            obj.remove("reasoning_effort");
        }
        if let Some(retry_fut) = send_once(&payload) {
            resp = retry_fut
                .await
                .map_err(|e| CoreError::External(format_reqwest_error("LLM", &endpoint, 12, &e)))?;
            status = resp.status();
        }
    }
    if matches!(status.as_u16(), 400 | 422) && payload.get("response_format").is_some() {
        if let Some(obj) = payload.as_object_mut() {
            obj.remove("response_format");
        }
        if let Some(retry_fut) = send_once(&payload) {
            resp = retry_fut
                .await
                .map_err(|e| CoreError::External(format_reqwest_error("LLM", &endpoint, 12, &e)))?;
            status = resp.status();
        }
    }
    let mut bytes = read_capped_bytes(resp, MAX_LLM_RESPONSE_BYTES).await?;
    if !status.is_success() {
        let snippet = String::from_utf8_lossy(&bytes)
            .chars()
            .take(180)
            .collect::<String>();
        return Err(CoreError::External(format!(
            "LLM respondió HTTP {status}: {snippet}"
        )));
    }
    let mut body: Value = serde_json::from_slice(&bytes)
        .map_err(|e| CoreError::External(format!("Respuesta JSON inválida del LLM: {e}")))?;
    let mut content = extract_message_content(&body).unwrap_or_default();

    if content.trim().is_empty() && extract_reasoning_text(&body).is_some() && max_tokens < 512 {
        let expanded = (max_tokens.saturating_mul(3)).max(512);
        if let Some(obj) = payload.as_object_mut() {
            obj.insert("max_tokens".to_string(), json!(expanded));
        }
        if let Some(retry_fut) = send_once(&payload) {
            let retry_resp = retry_fut
                .await
                .map_err(|e| CoreError::External(format_reqwest_error("LLM", &endpoint, 12, &e)))?;
            if retry_resp.status().is_success() {
                bytes = read_capped_bytes(retry_resp, MAX_LLM_RESPONSE_BYTES).await?;
                if let Ok(next_body) = serde_json::from_slice::<Value>(&bytes) {
                    body = next_body;
                    if let Some(next_content) = extract_message_content(&body) {
                        content = next_content;
                    }
                }
            }
        }
    }

    if content.trim().is_empty() {
        if let Some(reasoning) = extract_reasoning_text(&body) {
            if let Some(json_str) = extract_json_object(reasoning) {
                return Ok(parse_candidate_pick(json_str, limited.len()));
            }
        }
    }

    Ok(parse_candidate_pick(&content, limited.len()))
}

fn mime_for_tts_format(format: &str, content_type_header: Option<&str>) -> String {
    if let Some(ct) = content_type_header {
        let clean = ct.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
        if clean.starts_with("audio/") {
            return clean;
        }
    }
    match format {
        "wav" => "audio/wav",
        "ogg" | "opus" => "audio/ogg",
        _ => "audio/mpeg",
    }
    .to_string()
}

pub async fn call_tts_speech(
    cfg: &AssistantTtsSettings,
    text: &str,
) -> Result<AssistantTtsResponse> {
    call_tts_speech_with_timeout(cfg, text, TTS_TIMEOUT_SECS).await
}

fn build_tts_request_body(
    cfg: &AssistantTtsSettings,
    connect_base: &str,
    clean_text: &str,
    include_language: bool,
) -> (String, Value) {
    let lang = normalize_assistant_language(&cfg.language);
    if cfg.mode == "elevenlabs" {
        let ep = format!("{connect_base}/text-to-speech/{}", cfg.voice);
        let model_id = if cfg.model.is_empty() {
            "eleven_multilingual_v2"
        } else {
            cfg.model.as_str()
        };
        let mut body = json!({
            "text": clean_text,
            "model_id": model_id,
        });
        if include_language && lang != "auto" {
            body["language_code"] = json!(lang);
        }
        return (ep, body);
    }

    let ep = format!("{connect_base}/audio/speech");
    let model = if cfg.model.is_empty() {
        DEFAULT_TTS_MODEL
    } else {
        cfg.model.as_str()
    };
    let voice = if cfg.voice.is_empty() {
        DEFAULT_TTS_VOICE
    } else {
        cfg.voice.as_str()
    };
    let mut body = json!({
        "model": model,
        "input": clean_text,
        "voice": voice,
        "response_format": cfg.format,
        "speed": cfg.speed,
    });
    if include_language && lang != "auto" {
        let base_l = cfg.base_url.to_ascii_lowercase();
        let model_l = model.to_ascii_lowercase();
        if model_l.contains("kokoro") || base_l.contains(":8880") {
            if let Some(kc) = kokoro_lang_code(&lang) {
                body["lang_code"] = json!(kc);
            }
        } else if model_l.contains("qwen") || base_l.contains(":8881") {
            if let Some(name) = tts_language_name(&lang) {
                body["language"] = json!(name);
            }
        } else if base_l.contains("api.openai.com") && model_l.contains("gpt-4o-mini-tts") {
            if let Some(name) = tts_language_name(&lang) {
                body["instructions"] = json!(format!(
                    "Speak naturally in {name} with native pronunciation and intonation."
                ));
            }
        } else {
            body["language"] = json!(lang);
        }
    }
    (ep, body)
}

async fn call_tts_speech_with_timeout(
    cfg: &AssistantTtsSettings,
    text: &str,
    timeout_secs: u64,
) -> Result<AssistantTtsResponse> {
    let cfg = cfg.clone().normalized();
    if cfg.mode == "system" {
        return Err(CoreError::Validation(
            "El modo TTS está configurado en 'system' (nativo del navegador)".into(),
        ));
    }
    let clean_text = sanitize_speech_text(text);
    if clean_text.is_empty() {
        return Err(CoreError::Validation("No hay texto para sintetizar".into()));
    }
    let base = validate_http_base_url(&cfg.base_url)?;
    let is_local = is_loopback_url(&base);
    let connect_base = if is_local {
        normalize_loopback_endpoint(&base)
    } else {
        base
    };
    if cfg.mode == "elevenlabs" && cfg.voice.is_empty() {
        return Err(CoreError::Validation(
            "Indica el Voice ID de ElevenLabs".into(),
        ));
    }
    let client = build_http_client(timeout_secs, is_local)?;

    let send_once = |include_language: bool| {
        let (ep, body) = build_tts_request_body(&cfg, &connect_base, &clean_text, include_language);
        let mut req = client.post(&ep).json(&body);
        if !cfg.api_key.is_empty() {
            if cfg.mode == "elevenlabs" {
                req = req.header("xi-api-key", &cfg.api_key);
            } else {
                req = req.bearer_auth(&cfg.api_key);
            }
        }
        (ep, req.send())
    };

    let (mut endpoint, fut) = send_once(true);
    let mut resp = fut
        .await
        .map_err(|e| CoreError::External(format_reqwest_error("TTS", &endpoint, timeout_secs, &e)))?;
    let mut status = resp.status();
    if cfg.language != "auto" && matches!(status.as_u16(), 400 | 422) {
        let (retry_ep, retry_fut) = send_once(false);
        endpoint = retry_ep;
        resp = retry_fut
            .await
            .map_err(|e| CoreError::External(format_reqwest_error("TTS", &endpoint, timeout_secs, &e)))?;
        status = resp.status();
    }
    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let bytes = read_capped_bytes(resp, MAX_TTS_AUDIO_BYTES).await?;
    if !status.is_success() {
        let snippet = String::from_utf8_lossy(&bytes)
            .chars()
            .take(200)
            .collect::<String>();
        return Err(CoreError::External(format!(
            "TTS respondió HTTP {status}: {snippet}"
        )));
    }
    if bytes.is_empty() {
        return Err(CoreError::External("El servidor TTS devolvió audio vacío".into()));
    }
    let mime_type = mime_for_tts_format(&cfg.format, content_type.as_deref());
    let len = bytes.len();
    Ok(AssistantTtsResponse {
        audio_base64: encode_base64(&bytes),
        mime_type,
        bytes: len,
    })
}

pub async fn test_llm_connection(cfg: &AssistantLlmSettings) -> AssistantTestResult {
    let start = Instant::now();
    let mut test_cfg = cfg.clone().normalized();
    test_cfg.enabled = true;
    let req = AssistantChatRequest {
        text: sample_llm_prompt(&test_cfg.language).to_string(),
        personality_preset: "dj".to_string(),
        is_playing: false,
        audio_only: true,
        ..Default::default()
    };
    match call_llm_chat_with_timeout(&test_cfg, &req, TEST_TIMEOUT_SECS).await {
        Ok(res) => AssistantTestResult {
            ok: true,
            latency_ms: start.elapsed().as_millis() as u64,
            preview: Some(res.reply),
            audio_base64: None,
            mime_type: None,
            error: None,
        },
        Err(err) => AssistantTestResult {
            ok: false,
            latency_ms: start.elapsed().as_millis() as u64,
            preview: None,
            audio_base64: None,
            mime_type: None,
            error: Some(err.to_string()),
        },
    }
}

pub async fn test_tts_connection(cfg: &AssistantTtsSettings) -> AssistantTestResult {
    let start = Instant::now();
    let cfg = cfg.clone().normalized();
    match call_tts_speech_with_timeout(&cfg, sample_tts_phrase(&cfg.language), TEST_TIMEOUT_SECS).await {
        Ok(res) => AssistantTestResult {
            ok: true,
            latency_ms: start.elapsed().as_millis() as u64,
            preview: Some(format!("Audio generado ({} bytes)", res.bytes)),
            audio_base64: Some(res.audio_base64),
            mime_type: Some(res.mime_type),
            error: None,
        },
        Err(err) => AssistantTestResult {
            ok: false,
            latency_ms: start.elapsed().as_millis() as u64,
            preview: None,
            audio_base64: None,
            mime_type: None,
            error: Some(err.to_string()),
        },
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AssistantVoiceOption {
    pub id: String,
    pub name: String,
    pub language: Option<String>,
    pub source: String,
}

fn origin_url(base: &str) -> Option<String> {
    let parsed = Url::parse(base).ok()?;
    let host = parsed.host_str()?;
    let mut out = format!("{}://{}", parsed.scheme(), host);
    if let Some(port) = parsed.port() {
        out.push(':');
        out.push_str(&port.to_string());
    }
    Some(out)
}

fn parse_voice_entry(item: &Value, source: &str) -> Option<AssistantVoiceOption> {
    if let Some(s) = item.as_str() {
        let id = s.trim();
        if id.is_empty() {
            return None;
        }
        return Some(AssistantVoiceOption {
            id: id.to_string(),
            name: id.to_string(),
            language: None,
            source: source.to_string(),
        });
    }
    let obj = item.as_object()?;
    let id = obj
        .get("voice_id")
        .or_else(|| obj.get("id"))
        .or_else(|| obj.get("voiceId"))
        .or_else(|| obj.get("name"))
        .and_then(Value::as_str)?
        .trim();
    if id.is_empty() {
        return None;
    }
    let name = obj
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(id);
    let language = obj
        .get("language")
        .or_else(|| obj.get("lang"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| {
            let labels = obj.get("labels").and_then(Value::as_object)?;
            labels
                .get("language")
                .or_else(|| labels.get("accent"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        });
    Some(AssistantVoiceOption {
        id: id.to_string(),
        name: name.to_string(),
        language,
        source: source.to_string(),
    })
}

pub fn parse_voices_payload(val: &Value, source: &str) -> Vec<AssistantVoiceOption> {
    let arr = val
        .get("voices")
        .and_then(Value::as_array)
        .or_else(|| val.get("speakers").and_then(Value::as_array))
        .or_else(|| val.get("data").and_then(Value::as_array))
        .or_else(|| val.as_array());
    let Some(items) = arr else {
        return Vec::new();
    };
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    for item in items {
        if let Some(opt) = parse_voice_entry(item, source) {
            if seen.insert(opt.id.to_ascii_lowercase()) {
                out.push(opt);
            }
        }
    }
    out
}

pub async fn list_tts_voices(cfg: &AssistantTtsSettings) -> Result<Vec<AssistantVoiceOption>> {
    let cfg = cfg.clone().normalized();
    if cfg.mode == "system" {
        return Ok(Vec::new());
    }
    let base = validate_http_base_url(&cfg.base_url)?;
    let is_local = is_loopback_url(&base);
    let connect_base = if is_local {
        normalize_loopback_endpoint(&base)
    } else {
        base
    };
    let client = build_http_client(VOICES_TIMEOUT_SECS, is_local)?;

    let mut candidates: Vec<(String, &'static str)> = Vec::new();
    if cfg.mode == "elevenlabs" {
        candidates.push((format!("{connect_base}/voices"), "elevenlabs"));
    } else {
        candidates.push((format!("{connect_base}/audio/voices"), "openai_compatible"));
        candidates.push((format!("{connect_base}/voices"), "openai_compatible"));
        if let Some(origin) = origin_url(&connect_base) {
            candidates.push((format!("{origin}/health"), "health"));
        }
    }

    let mut last_err: Option<String> = None;
    for (endpoint, source) in candidates {
        let mut req = client.get(&endpoint);
        if !cfg.api_key.is_empty() {
            if cfg.mode == "elevenlabs" {
                req = req.header("xi-api-key", &cfg.api_key);
            } else {
                req = req.bearer_auth(&cfg.api_key);
            }
        }
        match req.send().await {
            Ok(resp) => {
                let status = resp.status();
                if !status.is_success() {
                    last_err = Some(format!("{endpoint} respondió HTTP {status}"));
                    continue;
                }
                let bytes = match read_capped_bytes(resp, MAX_LLM_RESPONSE_BYTES).await {
                    Ok(b) => b,
                    Err(e) => {
                        last_err = Some(e.to_string());
                        continue;
                    }
                };
                if let Ok(json_val) = serde_json::from_slice::<Value>(&bytes) {
                    let parsed = parse_voices_payload(&json_val, source);
                    if !parsed.is_empty() {
                        return Ok(parsed);
                    }
                }
                last_err = Some(format!("{endpoint} no devolvió una lista de voces"));
            }
            Err(err) => {
                last_err = Some(format_reqwest_error("TTS", &endpoint, VOICES_TIMEOUT_SECS, &err));
            }
        }
    }

    Err(CoreError::External(last_err.unwrap_or_else(|| {
        "No se encontraron voces en el servidor TTS".to_string()
    })))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::companion::{CompanionSettings, load_companion_settings, save_companion_settings};
    use crate::db::PlayziDb;
    use tempfile::TempDir;

    #[test]
    fn llm_profiles_preserve_legacy_settings_and_isolate_secrets() {
        let mut cfg: AssistantLlmSettings = serde_json::from_value(json!({
            "enabled": true, "baseUrl": "http://localhost:11434/v1",
            "model": "my-local-model", "apiKey": "legacy-secret", "language": "es"
        })).unwrap();
        cfg.select_endpoint("groq", Some("https://api.groq.com/openai/v1"));
        assert!(cfg.api_key.is_empty());
        cfg.api_key = "cloud-secret".into();
        cfg.model = "chosen".into();
        let serialized = serde_json::to_string(&cfg).unwrap();
        let mut cfg: AssistantLlmSettings = serde_json::from_str(&serialized).unwrap();
        cfg.select_endpoint("openai_compatible", None);
        assert!(cfg.enabled);
        assert_eq!(cfg.api_key, "legacy-secret");
        assert_eq!(cfg.model, "my-local-model");
        assert!(!cfg.public_json().to_string().contains("secret"));
        cfg.select_endpoint("groq", Some("https://api.groq.com/openai/v1/"));
        assert_eq!(cfg.api_key, "cloud-secret");
        assert_eq!(cfg.model, "chosen");
        cfg.select_endpoint("groq", Some("https://example.org/v1"));
        assert!(cfg.api_key.is_empty());
    }

    #[test]
    fn select_endpoint_canonicalizes_provider_and_ignores_invalid() {
        let mut cfg: AssistantLlmSettings = serde_json::from_value(json!({
            "enabled": true, "provider": "openai", "baseUrl": "https://api.openai.com/v1",
            "model": "gpt-4o-mini", "apiKey": "keep-me", "language": "es"
        })).unwrap();
        cfg.select_endpoint(" OpenAI ", None);
        assert_eq!(cfg.provider, "openai");
        assert_eq!(cfg.api_key, "keep-me");
        assert!(cfg.profiles.is_empty());

        cfg.select_endpoint("not-a-provider", None);
        assert_eq!(cfg.provider, "openai");
        assert_eq!(cfg.api_key, "keep-me");
        assert!(cfg.profiles.is_empty());

        cfg.profiles.insert("openai".into(), LlmProfile { base_url: "dup".into(), model: "dup".into(), api_key: "dup".into() });
        cfg.profiles.insert("bogus".into(), LlmProfile { base_url: "x".into(), model: "y".into(), api_key: "z".into() });
        let norm = cfg.normalized();
        assert!(!norm.profiles.contains_key("openai"));
        assert!(!norm.profiles.contains_key("bogus"));
    }

    #[test]
    fn llm_catalog_preserves_unknown_capabilities() {
        let models = parse_llm_models(&json!({"data":[
            {"id":"b","architecture":{"input_modalities":["text","image"]}},
            {"id":"a"}, {"id":"a"}, {"id":""}, {}
        ]})).unwrap();
        assert_eq!(models, vec![json!({"id":"a","vision":null}), json!({"id":"b","vision":true})]);
        assert!(parse_llm_models(&json!({"error":"denied"})).is_err());
    }

    #[tokio::test]
    async fn llm_catalog_requests_only_selected_endpoint() {
        use std::io::{BufRead, BufReader, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/v1", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            let headers = BufReader::new(&socket).lines()
                .map(|line| line.unwrap()).take_while(|line| !line.is_empty())
                .collect::<Vec<_>>().join("\n").to_lowercase();
            assert!(headers.starts_with("get /v1/models http/"));
            assert!(headers.contains("authorization: bearer selected-key"));
            assert!(!headers.contains("old-key"));
            let body = r#"{"data":[{"id":"local-chat"}]}"#;
            write!(socket, "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n{}", body.len(), body).unwrap();
        });
        let mut cfg = AssistantLlmSettings { api_key: "old-key".into(), ..Default::default() };
        cfg.select_endpoint("custom", Some(&url));
        cfg.api_key = "selected-key".into();
        assert_eq!(list_llm_models(&cfg).await.unwrap()[0]["id"], "local-chat");
        server.join().unwrap();
    }

    #[test]
    fn validates_http_base_urls_only() {
        assert_eq!(
            validate_http_base_url("http://localhost:11434/v1/").unwrap(),
            "http://localhost:11434/v1"
        );
        assert_eq!(
            validate_http_base_url("https://api.openai.com/v1").unwrap(),
            "https://api.openai.com/v1"
        );
        assert!(validate_http_base_url("").is_err());
        assert!(validate_http_base_url("file:///etc/passwd").is_err());
        assert!(validate_http_base_url("ftp://localhost:8880").is_err());
        assert!(validate_http_base_url("not a url").is_err());
    }

    #[test]
    fn sanitizes_think_tags_brackets_and_markdown() {
        let raw = "<think>reasoning *internal*</think> [hype] **Hola** _mundo_ `ok` #1";
        assert_eq!(sanitize_speech_text(raw), "Hola mundo ok 1");
    }

    #[test]
    fn parses_strict_fenced_and_tagged_llm_replies() {
        let strict = r#"{"reply":"¡Pongo el video!","mood":"hype","emoji":"🎬","action":"watch_video","args":{}}"#;
        let p1 = parse_llm_reply(strict);
        assert_eq!(p1.reply, "¡Pongo el video!");
        assert_eq!(p1.mood, "hype");
        assert_eq!(p1.action.as_deref(), Some("watch_video"));

        let fenced = "<think>ok</think>\n```json\n{\"reply\":\"Radio lista\",\"mood\":\"chill\",\"action\":\"local_radio\",\"args\":{}}\n```";
        let p2 = parse_llm_reply(fenced);
        assert_eq!(p2.reply, "Radio lista");
        assert_eq!(p2.mood, "chill");
        assert_eq!(p2.action.as_deref(), Some("local_radio"));

        let bad_action = r#"{"reply":"Solo charla","mood":"party","action":"rm_rf_root","args":{}}"#;
        let p3 = parse_llm_reply(bad_action);
        assert_eq!(p3.action, None);
        assert_eq!(p3.mood, "party");

        let tagged = "[chill] Bajando el ritmo esta noche.";
        let p4 = parse_llm_reply(tagged);
        assert_eq!(p4.mood, "chill");
        assert_eq!(p4.reply, "Bajando el ritmo esta noche.");
        assert_eq!(p4.action, None);
    }

    #[test]
    fn redacts_api_keys_and_roundtrips_via_sqlite() {
        let dir = TempDir::new().unwrap();
        let db = PlayziDb::open(&dir.path().join("playzi.db")).unwrap();

        let mut settings = CompanionSettings::default();
        settings.assistant.llm.enabled = true;
        settings.assistant.llm.api_key = "sk-secret-llm".to_string();
        settings.assistant.llm.model = "gpt-4o-mini".to_string();
        settings.assistant.tts.mode = "openai_compatible".to_string();
        settings.assistant.tts.api_key = "sk-secret-tts".to_string();
        save_companion_settings(&db, &settings).unwrap();

        let loaded = load_companion_settings(&db, "default");
        assert_eq!(loaded.assistant.llm.api_key, "sk-secret-llm");
        assert_eq!(loaded.assistant.tts.api_key, "sk-secret-tts");

        let redacted = loaded.redacted_for_client();
        assert_eq!(redacted["assistant"]["llm"]["hasApiKey"], true);
        assert_eq!(redacted["assistant"]["llm"]["apiKey"], "");
        assert_eq!(redacted["assistant"]["tts"]["hasApiKey"], true);
        assert_eq!(redacted["assistant"]["tts"]["apiKey"], "");
    }

    #[test]
    fn detects_and_normalizes_loopback_urls() {
        assert!(is_loopback_url("http://localhost:11434/v1"));
        assert!(is_loopback_url("http://127.0.0.1:8880/v1"));
        assert!(is_loopback_url("http://[::1]:1234/v1"));
        assert!(!is_loopback_url("https://api.openai.com/v1"));

        assert_eq!(
            normalize_loopback_endpoint("http://localhost:11434/v1/"),
            "http://127.0.0.1:11434/v1"
        );
        assert_eq!(
            normalize_loopback_endpoint("https://api.openai.com/v1"),
            "https://api.openai.com/v1"
        );
    }

    #[test]
    fn parses_voices_payloads_across_providers() {
        let qwen = json!({ "voices": ["serena", "vivian", "ryan", "Serena"] });
        let v1 = parse_voices_payload(&qwen, "openai_compatible");
        assert_eq!(v1.len(), 3);
        assert_eq!(v1[0].id, "serena");
        assert_eq!(v1[0].source, "openai_compatible");

        let eleven = json!({
            "voices": [
                { "voice_id": "abc123", "name": "Rachel", "labels": { "accent": "american" } },
                { "voice_id": "def456", "name": "Mateo", "language": "es" }
            ]
        });
        let v2 = parse_voices_payload(&eleven, "elevenlabs");
        assert_eq!(v2.len(), 2);
        assert_eq!(v2[0].id, "abc123");
        assert_eq!(v2[0].name, "Rachel");
        assert_eq!(v2[0].language.as_deref(), Some("american"));
        assert_eq!(v2[1].language.as_deref(), Some("es"));

        let health = json!({ "status": "ok", "speakers": ["aiden", "ono_anna"] });
        let v3 = parse_voices_payload(&health, "health");
        assert_eq!(v3.len(), 2);
        assert_eq!(v3[1].id, "ono_anna");
    }

    #[test]
    fn builds_anti_refusal_prompt_with_few_shot_examples() {
        let cfg = AssistantLlmSettings::default();
        let req = AssistantChatRequest {
            text: "puedes poner el opening de rezero".to_string(),
            personality_preset: "dj".to_string(),
            ..Default::default()
        };
        let prompt = build_system_prompt(&cfg, &req);
        assert!(prompt.contains("NUNCA digas que no puedes reproducir"));
        assert!(prompt.contains("Re:Zero opening 1 Redo"));
        assert!(prompt.contains("now_playing"));
        assert!(prompt.contains("Ejemplos:"));
    }

    #[test]
    fn normalizes_llm_action_aliases_and_search_args() {
        let raw_music = r#"{"reply":"¡Va!","mood":"hype","action":"play_music","args":{"song":"Redo Konomi Suzuki"}}"#;
        let parsed = parse_llm_reply(raw_music);
        assert_eq!(parsed.action.as_deref(), Some("search_music"));
        assert_eq!(parsed.args["query"], "Redo Konomi Suzuki");
        assert_eq!(parsed.args["autoPlay"], true);

        let raw_slots = r#"{"reply":"Pongo el cover de Jinja.","mood":"hype","action":"search_music","args":{"query":"Lagtrain Jinja","track":"Lagtrain","artist":" Jinja ","version":"cover","language":"  ","autoPlay":true}}"#;
        let parsed_slots = parse_llm_reply(raw_slots);
        assert_eq!(parsed_slots.action.as_deref(), Some("search_music"));
        assert_eq!(parsed_slots.args["track"], "Lagtrain");
        assert_eq!(parsed_slots.args["artist"], "Jinja");
        assert_eq!(parsed_slots.args["version"], "cover");
        assert!(parsed_slots.args.get("language").is_none());

        let raw_reject = r#"{"reply":"Busco otra versión.","mood":"confused","action":"reject_and_retry","args":{}}"#;
        assert_eq!(parse_llm_reply(raw_reject).action.as_deref(), Some("reject_and_retry"));

        let raw_select = r#"{"reply":"Cambio a la opción 2.","mood":"hype","action":"select_candidate","args":{"index":2}}"#;
        let parsed_select = parse_llm_reply(raw_select);
        assert_eq!(parsed_select.action.as_deref(), Some("select_candidate"));
        assert_eq!(parsed_select.args["index"], 2);

        let raw_video = r#"{"reply":"Abriendo","mood":"hype","action":"play_video","args":{"title":"Daft Punk Live"}}"#;
        let parsed_vid = parse_llm_reply(raw_video);
        assert_eq!(parsed_vid.action.as_deref(), Some("search_video"));
        assert_eq!(parsed_vid.args["query"], "Daft Punk Live");
        assert_eq!(parsed_vid.args["autoPlay"], true);

        let raw_now = r#"{"reply":"Suena ahora","mood":"idle","action":"now_playing","args":{}}"#;
        assert_eq!(parse_llm_reply(raw_now).action.as_deref(), Some("now_playing"));
    }

    #[test]
    fn sanitizes_and_caps_chat_history() {
        let history = vec![
            AssistantHistoryMessage { role: "system".into(), content: "ignored".into() },
            AssistantHistoryMessage { role: "user".into(), content: "   ".into() },
            AssistantHistoryMessage { role: "user".into(), content: "m1".into() },
            AssistantHistoryMessage { role: "assistant".into(), content: "m2".into() },
            AssistantHistoryMessage { role: "user".into(), content: "m3".into() },
            AssistantHistoryMessage { role: "assistant".into(), content: "m4".into() },
            AssistantHistoryMessage { role: "user".into(), content: "m5".into() },
            AssistantHistoryMessage { role: "assistant".into(), content: "m6".into() },
            AssistantHistoryMessage { role: "user".into(), content: "m7".into() },
        ];
        let out = sanitize_history_messages(&history);
        assert_eq!(out.len(), MAX_HISTORY_MESSAGES);
        assert_eq!(out[0]["content"], "m2");
        assert_eq!(out[5]["content"], "m7");
    }

    #[test]
    fn normalizes_and_defaults_assistant_languages() {
        let legacy_llm: AssistantLlmSettings = serde_json::from_str(r#"{"enabled":true}"#).unwrap();
        assert_eq!(legacy_llm.normalized().language, "es");

        let legacy_tts: AssistantTtsSettings = serde_json::from_str(r#"{"mode":"openai_compatible"}"#).unwrap();
        assert_eq!(legacy_tts.normalized().language, "es");

        assert_eq!(normalize_assistant_language("es-MX"), "es");
        assert_eq!(normalize_assistant_language("English"), "en");
        assert_eq!(normalize_assistant_language("jp"), "ja");
        assert_eq!(normalize_assistant_language("AUTO"), "auto");
        assert_eq!(normalize_assistant_language("unknown-lang"), "es");
    }

    #[test]
    fn builds_system_prompt_in_configured_language() {
        let req = AssistantChatRequest {
            text: "hola".to_string(),
            personality_preset: "dj".to_string(),
            ..Default::default()
        };
        let mut cfg = AssistantLlmSettings::default();
        assert!(build_system_prompt(&cfg, &req).contains("español natural"));

        cfg.language = "en".to_string();
        assert!(build_system_prompt(&cfg, &req).contains("Always reply in natural English"));

        cfg.language = "ja".to_string();
        assert!(build_system_prompt(&cfg, &req).contains("自然な日本語で"));

        cfg.language = "auto".to_string();
        assert!(build_system_prompt(&cfg, &req).contains("mismo idioma que use el usuario"));
    }

    #[test]
    fn builds_provider_specific_tts_language_payloads() {
        let kokoro = AssistantTtsSettings {
            mode: "openai_compatible".into(),
            base_url: "http://localhost:8880/v1".into(),
            model: "kokoro".into(),
            language: "es".into(),
            ..Default::default()
        };
        let (_, k_body) = build_tts_request_body(&kokoro, "http://127.0.0.1:8880/v1", "Hola", true);
        assert_eq!(k_body["lang_code"], "e");
        let (_, k_no_lang) = build_tts_request_body(&kokoro, "http://127.0.0.1:8880/v1", "Hola", false);
        assert!(k_no_lang.get("lang_code").is_none());

        let qwen = AssistantTtsSettings {
            mode: "openai_compatible".into(),
            base_url: "http://localhost:8881/v1".into(),
            model: "qwen3-tts-0.6b".into(),
            language: "es".into(),
            ..Default::default()
        };
        let (_, q_body) = build_tts_request_body(&qwen, "http://127.0.0.1:8881/v1", "Hola", true);
        assert_eq!(q_body["language"], "Spanish");

        let eleven = AssistantTtsSettings {
            mode: "elevenlabs".into(),
            base_url: "https://api.elevenlabs.io/v1".into(),
            voice: "abc123".into(),
            language: "es".into(),
            ..Default::default()
        };
        let (_, e_body) = build_tts_request_body(&eleven, "https://api.elevenlabs.io/v1", "Hola", true);
        assert_eq!(e_body["language_code"], "es");

        let openai = AssistantTtsSettings {
            mode: "openai_compatible".into(),
            base_url: "https://api.openai.com/v1".into(),
            model: "gpt-4o-mini-tts".into(),
            language: "es".into(),
            ..Default::default()
        };
        let (_, o_body) = build_tts_request_body(&openai, "https://api.openai.com/v1", "Hola", true);
        assert!(o_body["instructions"].as_str().unwrap().contains("Spanish"));

        let generic = AssistantTtsSettings {
            mode: "openai_compatible".into(),
            base_url: "http://localhost:8000/v1".into(),
            model: "tts-1".into(),
            language: "es".into(),
            ..Default::default()
        };
        let (_, g_body) = build_tts_request_body(&generic, "http://127.0.0.1:8000/v1", "Hola", true);
        assert_eq!(g_body["language"], "es");

        let auto_tts = AssistantTtsSettings {
            mode: "openai_compatible".into(),
            base_url: "http://localhost:8880/v1".into(),
            model: "kokoro".into(),
            language: "auto".into(),
            ..Default::default()
        };
        let (_, a_body) = build_tts_request_body(&auto_tts, "http://127.0.0.1:8880/v1", "Hola", true);
        assert!(a_body.get("lang_code").is_none());
        assert!(a_body.get("language").is_none());
    }

    #[test]
    fn direct_gesture_requests_respect_negation_and_mentions() {
        assert_eq!(requested_avatar_gesture("Salúdame y hazme un guiño con el avatar."), Some("wink"));
        assert_eq!(requested_avatar_gesture("¡Asiente!"), Some("nod"));
        assert_eq!(requested_avatar_gesture("No hagas un guiño"), None);
        assert_eq!(requested_avatar_gesture("Salúdame y no asientas"), None);
        assert_eq!(requested_avatar_gesture("Pon la canción Hazme un guiño"), None);
    }

    #[test]
    fn parses_gesture_and_quick_chips_safely() {
        let raw = r#"{"reply":"¡Qué temazo!","mood":"hype","gesture":"wink","emoji":"✨","quickChips":[{"label":"Cambiar a chill","prompt":"pon algo chill"},{"label":"","prompt":"skip"},{"label":"Radio","prompt":"crea una radio de esta canción"},{"label":"Extra","prompt":"uno"},{"label":"Cinco","prompt":"dos"}],"action":null,"args":{}}"#;
        let parsed = parse_llm_reply(raw);
        assert_eq!(parsed.gesture.as_deref(), Some("wink"));
        assert_eq!(parsed.quick_chips.len(), 3);
        assert_eq!(parsed.quick_chips[0].label, "Cambiar a chill");
        assert_eq!(parsed.quick_chips[1].label, "Radio");

        let bad_gesture = r#"{"reply":"Ok","mood":"dj","gesture":"backflip","action":null,"args":{}}"#;
        assert_eq!(parse_llm_reply(bad_gesture).gesture, None);
    }

    #[test]
    fn adjusts_prompt_and_max_tokens_by_presence_profile() {
        let cfg = AssistantLlmSettings {
            max_tokens: 240,
            ..Default::default()
        };
        let mc = AssistantMediaContext {
            description_snippet: Some("Original soundtrack composed for night drives.".into()),
            current_chapter: Some("Intro".into()),
            position_secs: Some(65.0),
            duration_secs: Some(210.0),
            recent_tracks: vec!["Track A".into()],
            upcoming_tracks: vec!["Track B".into()],
            audio_vibe: Some("energetic".into()),
            lyric_window: None,
            caption_window: None,
            chapters: vec![],
        };
        let eco_req = AssistantChatRequest {
            text: "hola".into(),
            presence_profile: "eco".into(),
            media_context: Some(mc.clone()),
            ..Default::default()
        };
        let eco_prompt = build_system_prompt(&cfg, &eco_req);
        assert!(!eco_prompt.contains("Original soundtrack"));
        assert_eq!(effective_max_tokens(&cfg, &eco_req), 120);

        let alive_req = AssistantChatRequest {
            text: "¿cómo suena?".into(),
            presence_profile: "alive".into(),
            media_context: Some(mc.clone()),
            ..Default::default()
        };
        let alive_prompt = build_system_prompt(&cfg, &alive_req);
        assert!(alive_prompt.contains("Original soundtrack"));
        assert!(alive_prompt.contains("Intro"));
        assert!(alive_prompt.contains("enérgica"));
        assert!(alive_prompt.contains("Modo Mayor presencia"));
        assert_eq!(effective_max_tokens(&cfg, &alive_req), 240);

        let spont_req = AssistantChatRequest {
            text: "3 skips".into(),
            presence_profile: "balanced".into(),
            trigger_kind: Some("spontaneous_skip".into()),
            media_context: Some(mc),
            ..Default::default()
        };
        let spont_prompt = build_system_prompt(&cfg, &spont_req);
        assert!(spont_prompt.contains("Evento espontáneo"));
        assert_eq!(effective_max_tokens(&cfg, &spont_req), 90);
    }

    #[test]
    fn supports_captions_memory_and_vision_validation() {
        let parsed = parse_llm_reply(
            r#"{"reply":"¡Anotado!","mood":"dj","memoryUpdate":"  Prefiere synthwave   nocturno ","action":null,"args":{}}"#,
        );
        assert_eq!(parsed.memory_update.as_deref(), Some("Prefiere synthwave nocturno"));

        let ignored = parse_llm_reply(
            r#"{"reply":"Ok","mood":"dj","memoryUpdate":"none","action":null,"args":{}}"#,
        );
        assert_eq!(ignored.memory_update, None);

        let cfg = AssistantLlmSettings::default();
        let mc = AssistantMediaContext {
            caption_window: Some("Aquí explicamos el sintetizador principal.".into()),
            ..Default::default()
        };
        let eco = AssistantChatRequest {
            text: "hola".into(),
            presence_profile: "eco".into(),
            media_context: Some(mc.clone()),
            memory_notes: vec!["Le gusta el jazz".into()],
            ..Default::default()
        };
        let eco_prompt = build_system_prompt(&cfg, &eco);
        assert!(!eco_prompt.contains("sintetizador principal"));
        assert!(!eco_prompt.contains("Le gusta el jazz"));

        let balanced = AssistantChatRequest {
            text: "¿de qué hablan?".into(),
            presence_profile: "balanced".into(),
            media_context: Some(mc),
            memory_notes: vec!["Le gusta el jazz".into()],
            ..Default::default()
        };
        let bal_prompt = build_system_prompt(&cfg, &balanced);
        assert!(bal_prompt.contains("Transcripción cercana del video"));
        assert!(bal_prompt.contains("sintetizador principal"));
        assert!(bal_prompt.contains("Le gusta el jazz"));
        assert!(bal_prompt.contains("memoryUpdate"));

        assert!(sanitize_image_data_url(Some("data:image/jpeg;base64,AAAA")).is_some());
        assert!(sanitize_image_data_url(Some("data:image/png;base64,AAAA")).is_some());
        assert!(sanitize_image_data_url(Some("https://evil.example/a.jpg")).is_none());
        assert!(sanitize_image_data_url(Some("data:image/jpeg;base64,")).is_none());
        let huge = format!("data:image/jpeg;base64,{}", "A".repeat(MAX_VISION_DATA_URL_BYTES));
        assert!(sanitize_image_data_url(Some(&huge)).is_none());
    }

    #[test]
    fn disables_reasoning_effort_for_local_and_thinking_models() {
        assert!(should_disable_reasoning_effort("qwen3.5:2b", true));
        assert!(should_disable_reasoning_effort("qwen3-vl:4b", false));
        assert!(!should_disable_reasoning_effort("gpt-4o-mini", false));
    }

    #[test]
    fn grounds_user_turn_and_prompt_for_topic_switches() {
        let cfg = AssistantLlmSettings::default();
        let req = AssistantChatRequest {
            text: "¿qué te parece la canción?".into(),
            track_title: Some("I'm gonna dominate".into()),
            track_artist: Some("Artist X".into()),
            is_playing: true,
            ..Default::default()
        };
        let grounded = build_grounded_user_turn(&req, "2026-12-25");
        assert!(grounded.contains("2026-12-25"));
        assert!(grounded.contains("I'm gonna dominate"));
        assert!(grounded.contains("Artist X"));
        assert!(grounded.contains("Mensaje actual del usuario: ¿qué te parece la canción?"));

        let sys = build_system_prompt(&cfg, &req);
        assert!(sys.contains("Regla de cambio de tema"));
        assert!(sys.contains("Regla de noticias/directos recientes"));
        assert!(sys.contains("recency"));
    }

    #[test]
    fn parses_candidate_pick_variants() {
        let ok = parse_candidate_pick(
            r#"{"bestIndex":2,"matched":true,"reply":"Este resumen salió hace 3 horas."}"#,
            5,
        );
        assert_eq!(ok.best_index, Some(2));
        assert!(ok.matched);
        assert!(ok.reply.contains("hace 3 horas"));

        let none = parse_candidate_pick(
            r#"{"bestIndex":null,"matched":false,"reply":"Ninguno corresponde al directo de hoy."}"#,
            5,
        );
        assert_eq!(none.best_index, None);
        assert!(!none.matched);

        let oob = parse_candidate_pick(r#"{"bestIndex":9,"matched":true,"reply":"Oops"}"#, 3);
        assert_eq!(oob.best_index, None);
        assert!(!oob.matched);
    }

    #[test]
    fn normalizes_en_es_mood_and_gesture_synonyms() {
        let mood_cases = [
            ("feliz", "hype"),
            ("upbeat", "hype"),
            ("tranquila", "chill"),
            ("peaceful", "chill"),
            ("concentrada", "focus"),
            ("study", "focus"),
            ("cansado", "sleep"),
            ("drowsy", "sleep"),
            ("pensativo", "confused"),
            ("curious", "confused"),
            ("neutral", "idle"),
            ("fine", "idle"),
            ("cabina", "dj"),
            ("groovy", "dj"),
            ("fiesta", "party"),
            ("rave", "party"),
            ("buscando", "loading"),
            ("sintonizando", "loading"),
        ];
        for (raw, expected) in mood_cases {
            assert_eq!(normalize_mood(Some(raw)), expected, "mood synonym {raw}");
        }

        let gesture_cases = [
            ("saludo", "tap"),
            ("wave", "tap"),
            ("SÍ", "nod"),
            ("head_nod", "nod"),
            ("TÍMIDO", "shy"),
            ("blush", "shy"),
            ("caricia", "pet"),
            ("headpat", "pet"),
            ("baila", "hype"),
            ("cheer", "hype"),
            ("pensando", "thinking"),
            ("ponder", "thinking"),
            ("sorprendida", "surprised"),
            ("omg", "surprised"),
            ("sueño", "sleep"),
            ("yawn", "sleep"),
            ("GUIÑO", "wink"),
            ("blink_one", "wink"),
            ("ninguno", "none"),
            ("nada", "none"),
        ];
        for (raw, expected) in gesture_cases {
            assert_eq!(
                normalize_gesture(Some(raw)).as_deref(),
                Some(expected),
                "gesture synonym {raw}"
            );
        }
    }

    #[test]
    fn parses_reply_key_aliases_and_records_audit() {
        for key in ["text", "message", "response", "answer"] {
            let raw = format!(
                r#"{{"{key}":"Hola, mundo","mood":"feliz","gesture":"guiño","action":null,"args":{{}}}}"#
            );
            let parsed = parse_llm_reply(&raw);
            assert_eq!(parsed.reply, "Hola, mundo", "key {key}");
            assert_eq!(parsed.mood, "hype");
            assert_eq!(parsed.gesture.as_deref(), Some("wink"));
            let audit = parsed.audit.expect("audit should be populated");
            assert_eq!(audit.raw_mood.as_deref(), Some("feliz"));
            assert_eq!(audit.raw_gesture.as_deref(), Some("guiño"));
            assert_eq!(audit.format_source, "json");
        }

        let tagged = parse_llm_reply("[tranquilo] Bajando revoluciones.");
        let tag_audit = tagged.audit.expect("audit on tag fallback");
        assert_eq!(tagged.mood, "chill");
        assert_eq!(tag_audit.raw_mood.as_deref(), Some("tranquilo"));
        assert_eq!(tag_audit.format_source, "tag");

        let plain = parse_llm_reply("Solo texto libre.");
        let plain_audit = plain.audit.expect("audit on plain fallback");
        assert_eq!(plain.mood, "idle");
        assert_eq!(plain_audit.raw_mood, None);
        assert_eq!(plain_audit.format_source, "plain");
    }

    #[test]
    fn repairs_trailing_commas_without_mutating_strings() {
        let raw = r#"{"reply":"Uno, dos, tres, }", "mood":"fiesta", "gesture":"saludo", "args":{},}"#;
        let parsed = parse_llm_reply(raw);
        assert_eq!(parsed.reply, "Uno, dos, tres, }");
        assert_eq!(parsed.mood, "party");
        assert_eq!(parsed.gesture.as_deref(), Some("tap"));
        let audit = parsed.audit.expect("audit on repaired json");
        assert_eq!(audit.format_source, "repaired_json");
        assert_eq!(audit.raw_mood.as_deref(), Some("fiesta"));
        assert_eq!(audit.raw_gesture.as_deref(), Some("saludo"));
    }

    #[test]
    fn extracts_message_content_from_string_and_text_blocks() {
        let as_str = json!({
            "choices": [{ "message": { "content": "hola cabina" } }]
        });
        assert_eq!(extract_message_content(&as_str).as_deref(), Some("hola cabina"));

        let as_blocks = json!({
            "choices": [{
                "message": {
                    "content": [
                        { "type": "text", "text": "{\"reply\":\"ok\"," },
                        { "type": "image_url", "image_url": { "url": "ignored" } },
                        { "type": "text", "text": "\"mood\":\"dj\"}" }
                    ]
                }
            }]
        });
        let joined = extract_message_content(&as_blocks).expect("joined blocks");
        let parsed = parse_llm_reply(&joined);
        assert_eq!(parsed.reply, "ok");
        assert_eq!(parsed.mood, "dj");
    }

    #[test]
    fn system_prompt_lists_all_ten_gestures_and_few_shot_gestures() {
        let cfg = AssistantLlmSettings::default();
        let req = AssistantChatRequest {
            text: "hola".into(),
            ..Default::default()
        };
        let prompt = build_system_prompt(&cfg, &req);
        assert!(prompt.contains("hype|pet|tap|sleep|nod|wink|shy|thinking|surprised|none"));
        assert_eq!(prompt.matches("\"gesture\":").count(), 8);
    }

    #[test]
    fn system_prompt_includes_followed_channels_and_card_search_guidance() {
        let cfg = AssistantLlmSettings::default();
        let req = AssistantChatRequest {
            text: "hay algun video de nikke".into(),
            channels: vec!["CommanderYT".into(), "Japsiman".into()],
            ..Default::default()
        };
        let prompt = build_system_prompt(&cfg, &req);
        assert!(prompt.contains("Canales seguidos: CommanderYT, Japsiman."));
        assert!(prompt.contains("\"presentCards\":true"));
        assert!(prompt.contains("\"autoPlay\":false"));
    }

    #[test]
    fn system_prompt_separates_identity_role_and_tools_with_channel_rule() {
        let mut cfg = AssistantLlmSettings::default();
        cfg.system_prompt = "Habla con humor ácido.".into();
        let req = AssistantChatRequest {
            text: "hay algun video de TheWillyrex".into(),
            ..Default::default()
        };
        let prompt = build_system_prompt(&cfg, &req);
        assert!(prompt.contains("[IDENTIDAD Y PERSONALIDAD]"));
        assert!(prompt.contains("[ROL Y EXPECTATIVAS COMO ASISTENTE]"));
        assert!(prompt.contains("[CONTEXTO EN VIVO]"));
        assert!(prompt.contains("[HERRAMIENTAS DISPONIBLES]"));
        assert!(prompt.contains("[FORMATO JSON Y EJEMPLOS]"));
        assert!(prompt.contains("Personalidad definida por el usuario: Habla con humor ácido."));
        assert!(prompt.contains("TheWillyrex"));
    }

    #[test]
    fn media_plan_keeps_the_order_of_proposed_steps() {
        let res = parse_llm_reply(r#"{"reply":"Preparo","action":"media_plan","args":{"source":"videos","count":5,"steps":[{"op":"create","name":"Cena"},{"op":"play"}]}}"#);
        assert_eq!(res.action.as_deref(), Some("media_plan"));
        assert_eq!(res.args["steps"][0]["name"], "Cena");
        assert_eq!(res.args["steps"][1]["op"], "play");
        assert!(build_system_prompt(&Default::default(), &Default::default()).contains("media_plan"));
    }

    #[test]
    fn video_plan_preserves_filters_and_drops_forged_identity() {
        let response = parse_llm_reply(r#"{"reply":"Busco","action":"search_video","args":{"creator":"Ibai Live","topic":" Minecraft ","sort":"newest","tab":"streams","recency":"yesterday","autoPlay":"true","structured":true,"channelId":"UCfake"}}"#);
        let args = response.args;
        assert_eq!(args["query"], "Ibai Live");
        assert_eq!(args["topic"], "Minecraft");
        assert_eq!(args["recency"], "yesterday");
        assert_eq!(args["sort"], "newest");
        assert_eq!(args["tab"], "streams");
        for field in ["channelId", "structured", "autoPlay"] {
            assert!(args.get(field).is_none());
        }
    }

    #[test]
    fn normalize_search_args_maps_channel_aliases_without_stripping_prefixes() {
        let a1 = normalize_search_args(json!({ "channelName": " TheWillyrex " }), false);
        assert_eq!(a1["channel"], "TheWillyrex");

        let a2 = normalize_search_args(json!({ "channel_name": "The Willyrex" }), false);
        assert_eq!(a2["channel"], "The Willyrex");

        let a3 = normalize_search_args(json!({ "creator": "ElRubius" }), false);
        assert_eq!(a3["channel"], "ElRubius");

        let a4 = normalize_search_args(
            json!({ "channel": "TheWillyrex", "creator": "Willyrex" }),
            false,
        );
        assert_eq!(a4["channel"], "TheWillyrex");
    }

    #[test]
    fn parses_avatar_expression_injects_prompt_and_allows_queue_info() {
        let parsed = parse_llm_reply(
            r#"{"reply":"¡Me sonrojas!","mood":"hype","gesture":"shy","expression":" Blush ","action":"queue_info","args":{}}"#,
        );
        assert_eq!(parsed.expression.as_deref(), Some("Blush"));
        assert_eq!(parsed.action.as_deref(), Some("queue_info"));
        assert_eq!(
            parsed.audit.as_ref().and_then(|a| a.raw_expression.as_deref()),
            Some("Blush")
        );

        let cleared = parse_llm_reply(r#"{"reply":"Ok","expression":"none","action":null}"#);
        assert_eq!(cleared.expression, None);

        let req = AssistantChatRequest {
            text: "saluda".into(),
            avatar_expressions: vec!["Blush".into(), "Star".into()],
            avatar_expression_palette: vec!["Blush (sonrojo)".into(), "Star (ojos con estrellas)".into()],
            avatar_toggles: vec!["School Uniform (uniforme escolar)".into()],
            companion_state: Some(AssistantCompanionState {
                current_mood: Some("focus".into()),
                situational_tone: Some("serio y analítico".into()),
                tone_reason: Some("viendo un video de análisis".into()),
                recent_mood_arc: Some("idle → focus".into()),
            }),
            ..Default::default()
        };
        let prompt = build_system_prompt(&AssistantLlmSettings::default(), &req);
        assert!(prompt.contains("Blush (sonrojo)"));
        assert!(prompt.contains("avatar_toggle"));
        assert!(prompt.contains("serio y analítico"));
        assert!(prompt.contains("\"expression\""));
        assert!(prompt.contains("NO copies frases literales de los ejemplos"));
        assert!(prompt.contains("\"complexEmotion\""));
    }

    #[test]
    fn parses_complex_emotion_synonyms_and_clamps_intensity() {
        let parsed = parse_llm_reply(
            r#"{"reply":"Eh... no sé qué decir.","mood":"confused","gesture":"none","complexEmotion":"sin palabras","emotionIntensity":1.8,"action":null,"args":{}}"#,
        );
        assert_eq!(parsed.complex_emotion.as_deref(), Some("awkward"));
        assert_eq!(parsed.emotion_intensity, Some(1.0));
        assert_eq!(
            parsed.audit.as_ref().and_then(|a| a.raw_complex_emotion.as_deref()),
            Some("sin palabras")
        );

        let cleared = parse_llm_reply(
            r#"{"reply":"Normal","mood":"idle","complexEmotion":"neutral","emotionIntensity":0.1,"action":null,"args":{}}"#,
        );
        assert_eq!(cleared.complex_emotion, None);
        assert_eq!(cleared.emotion_intensity, Some(0.3));
    }

    #[test]
    fn habit_brief_injected_in_balanced_and_omitted_in_eco() {
        let brief = crate::habits::AssistantHabitBrief {
            slot_summary: Some("En la noche sueles usar modo music_playlist.".into()),
            unfinished_summary: Some("Dejaste a medias \"Demo\" en 3:20.".into()),
            top_playlists: vec!["Ruta Nocturna".into(), "My Supermix".into()],
            top_topics: vec!["humor".into()],
            top_channels: vec!["CanalA".into()],
            style_directive: Some("Estilo conversacional del usuario: cercano y amigable.".into()),
        };
        let mut req = AssistantChatRequest {
            text: "hola".into(),
            presence_profile: "balanced".into(),
            habit_brief: Some(brief),
            ..Default::default()
        };
        let balanced = build_system_prompt(&AssistantLlmSettings::default(), &req);
        assert!(balanced.contains("[HÁBITOS LOCALES Y ESTILO DEL USUARIO]"));
        assert!(balanced.contains("Playlists/mixes más escuchados: Ruta Nocturna, My Supermix."));
        assert!(balanced.contains("cercano y amigable"));

        req.presence_profile = "eco".into();
        let eco = build_system_prompt(&AssistantLlmSettings::default(), &req);
        assert!(!eco.contains("[HÁBITOS LOCALES Y ESTILO DEL USUARIO]"));
        assert!(!eco.contains("Playlists/mixes más escuchados:"));
    }
}
