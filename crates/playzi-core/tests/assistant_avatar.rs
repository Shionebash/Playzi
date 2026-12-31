use playzi_core::assistant::{call_llm_chat, AssistantChatRequest, AssistantLlmSettings};

#[tokio::test]
#[ignore = "Requiere Ollama local con qwen3.5:2b"]
async fn ollama_avatar_gesture() {
    let port = std::env::var("PLAYZI_TEST_OLLAMA_PORT")
        .ok()
        .and_then(|p| p.parse::<u16>().ok())
        .unwrap_or(11434);
    let settings = AssistantLlmSettings {
        enabled: true,
        provider: "ollama".into(),
        base_url: format!("http://127.0.0.1:{port}/v1"),
        model: "qwen3.5:2b".into(),
        temperature: 0.0,
        ..Default::default()
    };
    let req = AssistantChatRequest {
        text: "Salúdame con una frase breve y hazme un guiño con el avatar.".into(),
        ..Default::default()
    };
    let answer = call_llm_chat(&settings, &req).await.unwrap();
    println!("{}", serde_json::to_string(&answer).unwrap());
    assert!(!answer.reply.trim().is_empty());
    assert_eq!(answer.gesture.as_deref(), Some("wink"));
    assert_eq!(answer.action, None);
}
