use super::*;

pub(super) fn persist_cookie_jar(jar: &CookieJar, runtime: &AppRuntime) -> Result<(), String> {
    let cookie_store = runtime.cookie_store();
    let target = cookie_store.managed_browser_cookies_path();
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let tmp = target.with_extension("txt.tmp");
    fs::write(&tmp, jar.to_netscape_string()).map_err(|e| e.to_string())?;
    fs::rename(&tmp, &target).map_err(|e| e.to_string())?;

    if !looks_like_netscape_cookie_file(&target) {
        return Err("El archivo de cookies generado no es valido.".into());
    }
    let _ = cookie_store.invalidate_cache();
    let _ = cookie_store.cache_from_file(&target);
    Ok(())
}

pub(super) async fn check_and_emit_auth(runtime: &AppRuntime, app: &AppHandle) -> Result<Value, String> {
    let ytm = runtime.build_ytmusic_client().map_err(|e| e.to_string())?;
    let auth = ytm
        .check_auth(Some(&runtime.state))
        .await
        .map_err(|e| e.to_string())?;

    let payload = json!({
        "ok": auth.state == "ok",
        "authState": auth.state,
        "accountName": auth.account_name,
        "checkedAt": auth.checked_at,
    });
    let _ = app.emit("auth-status", &payload);
    Ok(payload)
}

pub(super) async fn try_import_cookies_from_system_browser(
    runtime: &AppRuntime,
) -> (Option<String>, Option<String>) {
    let cfg = runtime.config.snapshot();
    let ytdlp_bin = runtime.player.resolve_ytdlp_bin();
    let temp_dir = runtime.cookie_store().private_dir();
    let candidates = candidates_for_config(&cfg.cookies_browser);
    let mut dpapi_or_lock_hint: Option<String> = None;

    for candidate in candidates {
        match export_cookies_from_browser(&ytdlp_bin, &candidate.ytdlp_spec, &temp_dir).await {
            Ok(jar) => {
                if jar.sapisid().is_some() && persist_cookie_jar(&jar, runtime).is_ok() {
                    return (Some(candidate.label), None);
                }
            }
            Err(err) => {
                let msg = err.to_string().to_ascii_lowercase();
                if dpapi_or_lock_hint.is_none()
                    && (msg.contains("could not copy")
                        || msg.contains("dpapi")
                        || msg.contains("app-bound")
                        || msg.contains("decrypt"))
                {
                    dpapi_or_lock_hint = Some(format!(
                        "No se pudieron leer las cookies de {} (navegador bloqueado o cifrado por Windows). Cierra {} e intenta de nuevo, usa Firefox/Zen o importa un archivo cookies.txt en Configuración.",
                        candidate.label, candidate.label
                    ));
                }
            }
        }
    }
    (None, dpapi_or_lock_hint)
}

fn extract_cookies_from_auth_webview(window: &WebviewWindow) -> Option<CookieJar> {
    let urls = [
        "https://music.youtube.com/",
        "https://www.youtube.com/",
        "https://accounts.google.com/",
    ];
    let mut seen = std::collections::BTreeMap::<(String, String, String), NetscapeCookie>::new();
    for raw in urls {
        let Ok(parsed) = Url::parse(raw) else {
            continue;
        };
        let Ok(cookies) = window.cookies_for_url(parsed) else {
            continue;
        };
        for c in cookies {
            let domain = c
                .domain()
                .map(|d| d.trim().to_string())
                .filter(|d| !d.is_empty())
                .unwrap_or_else(|| ".youtube.com".to_string());
            let include_subdomains = domain.starts_with('.');
            let path = c
                .path()
                .map(|p| p.trim().to_string())
                .filter(|p| !p.is_empty())
                .unwrap_or_else(|| "/".to_string());
            let expires = c
                .expires_datetime()
                .map(|dt| dt.unix_timestamp())
                .unwrap_or(0);
            let name = c.name().to_string();
            let value = c.value().to_string();
            if name.is_empty() {
                continue;
            }
            seen.insert(
                (domain.to_ascii_lowercase(), path.clone(), name.clone()),
                NetscapeCookie {
                    domain,
                    include_subdomains,
                    path,
                    secure: c.secure().unwrap_or(false),
                    expires,
                    name,
                    value,
                    http_only: c.http_only().unwrap_or(false),
                },
            );
        }
    }
    let jar = CookieJar::new(seen.into_values().collect()).filter_youtube_and_google();
    if jar.sapisid_for_host("music.youtube.com").is_some() {
        Some(jar)
    } else {
        None
    }
}

fn auth_webview_on_youtube(window: &WebviewWindow) -> bool {
    let Ok(url) = window.url() else {
        return false;
    };
    matches!(
        url.host_str().map(|h| h.to_ascii_lowercase()).as_deref(),
        Some("music.youtube.com") | Some("www.youtube.com") | Some("youtube.com")
    )
}

pub fn open_auth_window_inner(app: &AppHandle) -> Result<(), String> {
    let login_url = Url::parse(AUTH_LOGIN_URL)
        .map_err(|e| format!("URL de inicio de sesión inválida: {e}"))?;

    if let Some(existing) = app.get_webview_window(AUTH_WINDOW_LABEL) {
        let _ = existing.unminimize();
        let _ = existing.show();
        let _ = existing.set_focus();
    } else {
        let runtime = app.state::<AppRuntime>();
        let profile_dir = runtime.config.snapshot().data_dir.join("auth-webview");
        let _ = fs::create_dir_all(&profile_dir);

        WebviewWindowBuilder::new(app, AUTH_WINDOW_LABEL, WebviewUrl::External(login_url))
            .title("Iniciar sesión en YouTube Music — Playzi")
            .inner_size(520.0, 720.0)
            .min_inner_size(420.0, 560.0)
            .center()
            .resizable(true)
            .user_agent(AUTH_WEBVIEW_USER_AGENT)
            .data_directory(profile_dir)
            .build()
            .map_err(|e| format!("No se pudo abrir la ventana de inicio de sesión: {e}"))?;
    }

    let poll_gen = AUTH_POLL_GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    let app_handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let runtime = app_handle.state::<AppRuntime>().inner().clone();
        // Poll the embedded auth webview for up to ~5 minutes until redirected to YouTube Music with valid cookies.
        for _ in 0..200 {
            if AUTH_POLL_GENERATION.load(Ordering::SeqCst) != poll_gen {
                break;
            }
            let Some(win) = app_handle.get_webview_window(AUTH_WINDOW_LABEL) else {
                break;
            };
            if auth_webview_on_youtube(&win) {
                if let Some(jar) = extract_cookies_from_auth_webview(&win) {
                    if persist_cookie_jar(&jar, &runtime).is_ok() {
                        if let Ok(status) = check_and_emit_auth(&runtime, &app_handle).await {
                            if status.get("ok").and_then(Value::as_bool) == Some(true) {
                                let _ = win.close();
                                break;
                            }
                        }
                    }
                }
            }
            tokio::time::sleep(Duration::from_millis(1500)).await;
        }
    });

    Ok(())
}
