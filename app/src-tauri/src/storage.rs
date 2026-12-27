//! Local Settings only. No paths come from IPC, and no browser files
//! are deleted directly. Scans run on demand off the window thread.
use crate::{config, AppState};
use serde::Deserialize;
use serde_json::{json, Value};
use std::fs;
use std::path::Path;
use tauri::{AppHandle, Manager};

const TEMP: &[&str] = &[
    "config.json.tmp",
    "settings-library.json.tmp",
    "music-library.json.tmp",
    "window-state.json.tmp",
];
const LOGS: &[&str] = &["logs/mirlo.log", "logs/mirlo.log.old"];
const FAILED: &str = "Could not complete storage cleanup.";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Action {
    Inspect,
    Cache,
    Logs,
    Temporary,
    LyricOffsets,
    LyricChoices,
}

fn link(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        // Includes junctions and other reparse points.
        meta.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    meta.is_symlink()
}

fn remove_files(root: &Path, files: &[&str]) -> std::io::Result<()> {
    for name in files {
        let path = root.join(name);
        match fs::symlink_metadata(&path) {
            Ok(m) if m.is_file() && !link(&m) => fs::remove_file(path)?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            _ => return Err(std::io::ErrorKind::InvalidData.into()),
        }
    }
    Ok(())
}

pub(crate) fn remove_logs(root: &Path) -> std::io::Result<()> {
    let logs = fs::symlink_metadata(root.join("logs"))?;
    if !logs.is_dir() || link(&logs) {
        return Err(std::io::ErrorKind::InvalidData.into());
    }
    remove_files(root, LOGS)
}

fn inspect(root: &Path, extra_cache: Option<u64>) -> Value {
    let mut total = extra_cache.unwrap_or(0);
    let mut cache = total;
    let (mut logs, mut settings, mut temp, mut library) = (0, 0, 0, 0);
    let mut music = 0;
    let mut partial = extra_cache.is_none();
    let mut stack = vec![root.to_owned()];
    while let Some(folder) = stack.pop() {
        let Ok(items) = fs::read_dir(folder) else {
            partial = true;
            continue;
        };
        for item in items {
            let Ok(item) = item else {
                partial = true;
                continue;
            };
            let file = item.path();
            let Ok(meta) = fs::symlink_metadata(&file) else {
                partial = true;
                continue;
            };
            if link(&meta) {
                continue;
            }
            if meta.is_dir() {
                stack.push(file);
                continue;
            }
            if !meta.is_file() {
                continue;
            }
            let size = meta.len();
            total += size;
            let relative = file.strip_prefix(root).unwrap();
            if relative.starts_with("webview2-profile/EBWebView/Default/Cache") {
                cache += size;
            } else if TEMP.iter().any(|name| relative == Path::new(name)) {
                temp += size;
            } else if LOGS.iter().any(|name| relative == Path::new(name)) {
                logs += size;
            } else if relative == Path::new("config.json") {
                settings += size;
            } else if relative == Path::new("settings-library.json") {
                library += size;
            } else if relative == Path::new("music-library.json") {
                music += size;
            }
        }
    }
    json!({"total":total,"cache":cache,"logs":logs,"temporary":temp,"settings":settings,
        "library":library,"music":music,"other":total-cache-logs-temp-settings-library-music,"partial":partial})
}

#[cfg(windows)]
fn clear_cache(app: &AppHandle) -> Result<(), &'static str> {
    use webview2_com::{
        ClearBrowsingDataCompletedHandler,
        Microsoft::Web::WebView2::Win32::{
            ICoreWebView2Profile2, ICoreWebView2_13, COREWEBVIEW2_BROWSING_DATA_KINDS_DISK_CACHE,
        },
    };
    use windows::core::Interface;
    let window = app.get_webview_window(crate::MAIN_WINDOW).ok_or(FAILED)?;
    let (tx, rx) = std::sync::mpsc::channel();
    window
        .with_webview(move |platform| {
            let completed = ClearBrowsingDataCompletedHandler::create(Box::new(move |result| {
                let _ = tx.send(result.is_ok());
                Ok(())
            }));
            // SAFETY: all COM calls stay on the WebView2 controller thread.
            let clear = || unsafe {
                let core = platform
                    .controller()
                    .CoreWebView2()?
                    .cast::<ICoreWebView2_13>()?;
                core.Profile()?
                    .cast::<ICoreWebView2Profile2>()?
                    .ClearBrowsingData(COREWEBVIEW2_BROWSING_DATA_KINDS_DISK_CACHE, &completed)
            };
            if clear().is_err() {
                crate::logging::log_error!("storage: WebView2 disk cache unavailable");
            }
        })
        .map_err(|_| FAILED)?;
    if rx.recv_timeout(std::time::Duration::from_secs(20)) == Ok(true) {
        Ok(())
    } else {
        Err(FAILED)
    }
}

#[cfg(target_os = "linux")]
fn webkit_cache(app: &AppHandle, clear: bool) -> Result<u64, &'static str> {
    use webkit2gtk::{gio, WebContextExt, WebViewExt, WebsiteDataManagerExt, WebsiteDataTypes};
    let window = app.get_webview_window(crate::MAIN_WINDOW).ok_or(FAILED)?;
    let (tx, rx) = std::sync::mpsc::channel();
    window
        .with_webview(move |platform| {
            let view = platform.inner();
            if clear {
                if let Some(ctx) = view.context() {
                    ctx.clear_cache();
                    let _ = tx.send(0);
                }
            } else if let Some(manager) = view.website_data_manager() {
                let disk = WebsiteDataTypes::DISK_CACHE;
                manager.fetch(disk, None::<&gio::Cancellable>, move |result| {
                    if let Ok(entries) = result {
                        let _ = tx.send(entries.iter().map(|entry| entry.size(disk)).sum());
                    }
                });
            }
        })
        .map_err(|_| FAILED)?;
    rx.recv_timeout(std::time::Duration::from_secs(10))
        .map_err(|_| FAILED)
}

fn run(app: AppHandle, action: Action) -> Result<Value, &'static str> {
    let state = app.state::<AppState>();
    let root = config::app_data_dir();
    if !root.is_absolute() || !fs::symlink_metadata(&root).is_ok_and(|m| m.is_dir() && !link(&m)) {
        return Err(FAILED);
    }
    match action {
        Action::Inspect => (),
        Action::Cache => {
            #[cfg(windows)]
            clear_cache(&app)?;
            #[cfg(target_os = "linux")]
            webkit_cache(&app, true)?;
        }
        Action::Logs => crate::logging::clear().map_err(|_| FAILED)?,
        Action::Temporary => {
            let _config = state.config.lock().map_err(|_| FAILED)?;
            let _window = crate::window_state::FILE_LOCK.lock().map_err(|_| FAILED)?;
            let _music = state.library.lock().map_err(|_| FAILED)?;
            remove_files(&root, TEMP).map_err(|_| FAILED)?;
        }
        Action::LyricChoices => {
            // No site data or song identifiers are returned to Settings.
            let player = crate::main_window(&app).ok_or(FAILED)?;
            if !player
                .url()
                .is_ok_and(|u| u.origin().ascii_serialization() == "https://music.youtube.com")
                || !state.session.lock().is_ok_and(|s| !s.discreet && !s.safe)
            {
                return Err("Open the player outside discreet and recovery modes.");
            }
            player
                .eval(
                    r#"if (location.origin === 'https://music.youtube.com' &&
                window.__MIRLO_PLUGINS__?.isDiscreet() === false) {
                localStorage.removeItem('mirlo.lyrics.choices.v1');
            }"#,
                )
                .map_err(|_| FAILED)?;
        }
        Action::LyricOffsets => {
            let mut current = state.config.lock().map_err(|_| FAILED)?;
            let mut next = current.clone();
            next.lyric_offsets.clear();
            config::save(&next).map_err(|_| FAILED)?;
            *current = next;
            if let Ok(mut session) = state.session.lock() {
                session.reload_pending = true;
            }
        }
    }
    #[cfg(target_os = "linux")]
    let extra_cache = webkit_cache(&app, false).ok();
    #[cfg(not(target_os = "linux"))]
    let extra_cache = Some(0);
    let mut report = inspect(&root, extra_cache);
    let current = state.config.lock().map_err(|_| FAILED)?;
    report["offsets"] = json!(current.lyric_offsets.len());
    report["extensions"] = json!(current
        .plugins
        .iter()
        .filter(|(id, _)| crate::plugins::PLUGINS.iter().any(|p| p.id == *id))
        .map(|(id, prefs)| json!({"id":id,"bytes":prefs.to_string().len()}))
        .collect::<Vec<_>>());
    Ok(report)
}

#[tauri::command]
pub async fn manage_storage(app: AppHandle, action: Action) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || run(app, action))
        .await
        .map_err(|_| FAILED)?
        .map_err(String::from)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn inventory_and_cleanup_only_target_known_disposable_files() {
        let root = std::env::temp_dir().join(format!("mirlo-storage-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let browser = root.join("webview2-profile/EBWebView/Default");
        fs::create_dir_all(browser.join("Cache/Cache_Data")).unwrap();
        fs::create_dir(root.join("logs")).unwrap();
        let cookies = browser.join("Cookies");
        fs::write(&cookies, b"private").unwrap();
        fs::write(browser.join("Cache/Cache_Data/data_0"), b"cached").unwrap();
        for name in TEMP.iter().chain(LOGS) {
            fs::write(root.join(name), b"abc").unwrap();
        }
        for name in [
            "config.json",
            "playback.json",
            "settings-library.json",
            "music-library.json",
            "other.tmp",
            "config.invalid-1.json",
        ] {
            fs::write(root.join(name), b"ok").unwrap();
        }
        #[cfg(unix)]
        std::os::unix::fs::symlink(&browser, root.join("linked")).unwrap();
        let before = inspect(&root, Some(0));
        assert_eq!(before["total"], 43);
        assert_eq!(before["cache"], 6);
        assert_eq!(before["logs"], 6);
        assert_eq!(before["temporary"], 12);
        remove_files(&root, TEMP).unwrap();
        remove_logs(&root).unwrap();
        let after = inspect(&root, Some(11));
        assert_eq!(after["total"], 36);
        assert_eq!(after["music"], 2);
        assert_eq!(after["temporary"], 0);
        assert_eq!(after["logs"], 0);
        assert_eq!(fs::read_to_string(cookies).unwrap(), "private");
        assert!(root.join("other.tmp").is_file());
        assert_eq!(inspect(&root, None)["partial"], true);
        fs::remove_dir_all(root).unwrap();
    }
}
