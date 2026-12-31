//! On-demand checks for the local Settings page. The player can only
//! acknowledge a pending first run. Never forward arbitrary renderer output.
use crate::{config, focus_main_window, main_window, plugins, AppState};
use serde_json::{json, Value};
use std::sync::mpsc;
use std::time::Duration;
use tauri::AppHandle;

pub fn acknowledge(state: &AppState) {
    let Ok(mut cfg) = state.config.lock() else {
        return;
    };
    if !cfg.guide_pending || !state.session.lock().is_ok_and(|s| !s.safe) {
        return;
    }
    let mut next = cfg.clone();
    next.guide_pending = false;
    if config::save(&next).is_ok() {
        *cfg = next;
    } else {
        crate::logging::log_error!("could not save guide completion");
    }
}

async fn query(app: &AppHandle, script: &'static str) -> Result<Value, ()> {
    let (tx, rx) = mpsc::sync_channel(1);
    main_window(app)
        .ok_or(())?
        .eval_with_callback(script, move |reply| {
            if reply.len() <= 4096 {
                let _ = tx.try_send(reply);
            }
        })
        .map_err(|_| ())?;
    let reply =
        tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(Duration::from_secs(3)))
            .await
            .map_err(|_| ())?
            .map_err(|_| ())?;
    serde_json::from_str(&reply).map_err(|_| ())
}

#[tauri::command]
pub async fn show_guide(app: AppHandle) -> Result<(), ()> {
    if query(&app, "window.__mirlo?.guideAvailable() === true").await? != true {
        return Err(());
    }
    focus_main_window(&app);
    if query(&app, "window.__mirlo?.showGuide() === true").await? != true {
        return Err(());
    }
    Ok(())
}

fn statuses(raw: &Value) -> Value {
    let mut output = json!({});
    for plugin in plugins::PLUGINS {
        if let Some(status @ ("started" | "missing" | "starting" | "off" | "waiting")) =
            raw[plugin.id].as_str()
        {
            output[plugin.id] = json!(status);
        }
    }
    output
}

#[tauri::command]
pub async fn inspect_extensions(app: AppHandle) -> Value {
    let reply = query(&app, "window.__mirlo?.extensionHealth()")
        .await
        .unwrap_or_default();
    statuses(&reply)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_known_ids_and_states_reach_settings() {
        let input = json!({"settings-button":"missing","equalizer":"started","private":"started","navigation":"a title","synced-lyrics":{"url":"private"}});
        assert_eq!(
            statuses(&input),
            json!({"settings-button":"missing","equalizer":"started"})
        );
        assert_eq!(statuses(&Value::Null), json!({}));
    }
}
