use tauri::{webview::WebviewWindowBuilder, Url};
use tauri_plugin_opener::OpenerExt;

fn app_url(url: &Url) -> bool {
    let local_origin = matches!((url.scheme(), url.host_str()), ("https", Some("tauri.localhost")) | ("tauri", Some("localhost")));
    local_origin && url.port().is_none() && url.username().is_empty() && url.password().is_none()
}

fn external_url(input: &str) -> Option<Url> {
    if input.len() > 4096 || input.chars().any(|c| c.is_control()) { return None; }
    let url = Url::parse(input).ok()?;
    match url.scheme() {
        "https" if url.host_str().is_some() && url.username().is_empty() &&
            url.password().is_none() && url.host_str() != Some("tauri.localhost") => Some(url),
        "mailto" if url.host_str().is_none() && !url.path().is_empty() => Some(url),
        _ => None,
    }
}

fn is_local_document(path: &str) -> bool {
    matches!(path, "/" | "/index.html" | "/settings" | "/install" | "/blog" |
        "/blog.html" | "/privacy.html" | "/terms.html" | "/projects/jarvis.html")
        || path.strip_prefix("/blog/").is_some_and(|id| {
            id.len() == 36 && id.chars().enumerate().all(|(i,c)| {
                if matches!(i, 8 | 13 | 18 | 23) { c == '-' } else { c.is_ascii_hexdigit() }
            })
        })
}

fn navigation_target(url: &Url) -> Option<Url> {
    if !app_url(url) { return external_url(url.as_str()); }
    if is_local_document(url.path()) { return None; }
    // An app link can hand off a path, not account callback credentials.
    let mut remote = Url::parse("https://www.arnite.me/").ok()?;
    remote.set_path(url.path());
    Some(remote)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let config = &app.config().app.windows[0];
            let handle = app.handle().clone();
            WebviewWindowBuilder::from_config(app, config)?
                .initialization_script(include_str!("links.js"))
                .on_navigation(move |url| {
                    if app_url(url) && is_local_document(url.path()) { return true; }
                    if let Some(external) = navigation_target(url) {
                        let _ = handle.opener().open_url(external.as_str(), None::<&str>);
                    }
                    false
                })
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("Could not start Arnite");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_local_origin_is_embedded() {
        assert!(app_url(&Url::parse("https://tauri.localhost/settings").unwrap()));
        assert!(!app_url(&Url::parse("https://www.arnite.me/").unwrap()));
        assert!(!app_url(&Url::parse("http://tauri.localhost/").unwrap()));
    }

    #[test]
    fn opener_restricts_urls() {
        assert_eq!(navigation_target(&Url::parse("https://tauri.localhost/account?secret=ignored").unwrap()).unwrap().as_str(), "https://www.arnite.me/account");
        assert!(external_url("https://www.arnite.me/signin").is_some());
        assert!(external_url("mailto:hello@arnite.me").is_some());
        for value in ["file:///secret", "intent://test", "javascript:alert(1)", "https://user@arnite.me", "https://tauri.localhost/"] {
            assert!(external_url(value).is_none(), "{value}");
        }
    }
}
