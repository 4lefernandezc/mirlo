//! Commands shared by the tray and native accelerators. No remote IPC.
use crate::{config::Config, logging::log_error, AppState};
use serde_json::{json, Value};
use tauri::{
    menu::{MenuItem, Submenu},
    AppHandle, Manager,
};

pub const ACTIONS: &[(&str, &str, &str)] = &[
    ("volumeUp", "Volume up", "Subir volumen"),
    ("volumeDown", "Volume down", "Bajar volumen"),
    ("markA", "Set point A", "Marcar punto A"),
    ("markB", "Set point B", "Marcar punto B"),
    ("clearAB", "Clear A-B loop", "Quitar bucle A-B"),
    ("mute", "Mute / unmute", "Silenciar / activar sonido"),
    ("repeat", "Cycle repeat mode", "Cambiar modo de repetición"),
    ("back", "Back 10 seconds", "Retroceder 10 segundos"),
    ("forward", "Forward 10 seconds", "Avanzar 10 segundos"),
    ("copyLink", "Copy song link", "Copiar enlace de la canción"),
    (
        "copyTitle",
        "Copy title and artist",
        "Copiar título y artista",
    ),
    ("album", "Open album", "Abrir álbum"),
    ("artist", "Open artist", "Abrir artista"),
    ("eq", "Toggle equalizer", "Alternar ecualizador"),
    (
        "profile",
        "Next EQ profile",
        "Siguiente perfil de ecualización",
    ),
    ("extend", "Add 10 min", "Añadir 10 min"),
    ("lyrics", "Show / hide lyrics", "Mostrar u ocultar letras"),
    ("slower", "Decrease speed", "Reducir velocidad"),
    ("faster", "Increase speed", "Aumentar velocidad"),
    ("favorite", "Like song", "Marcar Me gusta"),
    (
        "privacy",
        "Toggle discreet session",
        "Alternar modo discreto",
    ),
    ("window", "Show / hide Mirlo", "Mostrar u ocultar Mirlo"),
    ("settings", "Open Settings", "Abrir ajustes"),
    ("palette", "Command palette", "Paleta de comandos"),
];
pub fn known(id: &str) -> bool {
    ACTIONS.iter().any(|a| a.0 == id)
}
pub fn menu(app: &tauri::App, es: bool) -> tauri::Result<Submenu<tauri::Wry>> {
    let menu = Submenu::new(app, if es { "Reproductor" } else { "Player" }, true)?;
    for &(id, en, sp) in ACTIONS {
        if matches!(
            id,
            "extend" | "privacy" | "window" | "settings" | "favorite" | "palette"
        ) {
            continue;
        }
        menu.append(&MenuItem::with_id(
            app,
            format!("action-{id}"),
            if es { sp } else { en },
            true,
            None::<&str>,
        )?)?;
    }
    Ok(menu)
}
fn copy_text(data: &Value, link: bool) -> Option<String> {
    if data["isAd"] == true {
        return None;
    }
    if link {
        let id = data["videoId"].as_str()?;
        if id.len() > 128
            || id.is_empty()
            || !id
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"-_".contains(&c))
        {
            return None;
        }
        return Some(format!("{}watch?v={id}", crate::PLAYER_URL));
    }
    let mut text = data["title"].as_str()?.trim().to_owned();
    if text.is_empty() {
        return None;
    }
    if let Some(artist) = data["artist"]
        .as_str()
        .and_then(|s| s.split('•').next())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        text.push_str(" — ");
        text.push_str(artist);
    }
    Some(text.chars().filter(|c| !c.is_control()).take(512).collect())
}
#[cfg(windows)]
fn copy(text: &str) -> windows::core::Result<()> {
    use windows::ApplicationModel::DataTransfer::{Clipboard, DataPackage};
    let data = DataPackage::new()?;
    data.SetText(&windows::core::HSTRING::from(text))?;
    Clipboard::SetContent(&data)?;
    Clipboard::Flush()
}
#[cfg(target_os = "linux")]
fn copy(text: &str) -> Result<(), ()> {
    gtk::Clipboard::get(&gtk::gdk::SELECTION_CLIPBOARD).set_text(text);
    Ok(())
}
fn eq_patch(cfg: &Config, cycle: bool) -> Option<Value> {
    let eq = cfg.plugins.get("equalizer").unwrap_or(&Value::Null);
    let options = if cycle {
        let list = eq["profiles"].as_array()?;
        let index = list
            .iter()
            .position(|p| {
                p["bands"] == eq["bands"]
                    && p["preamp"] == eq["preamp"]
                    && p["bass"] == eq["presets"]["bass-booster"]
            })
            .map_or(0, |i| if i + 1 == list.len() { 0 } else { i + 1 });
        let profile = list.get(index)?;
        json!({"enabled":true,"bypass":false,"bands":profile["bands"],"preamp":profile["preamp"],"presets":{"bass-booster":profile["bass"]}})
    } else {
        json!({"enabled":true,"bypass":eq["enabled"]==true && eq["bypass"]!=true})
    };
    Some(json!({"plugins":{"equalizer":options}}))
}
pub fn palette_player_action(id: &str) -> bool {
    matches!(
        id,
        "play_pause"
            | "previous"
            | "next"
            | "repeat"
            | "back"
            | "forward"
            | "volumeUp"
            | "volumeDown"
            | "mute"
            | "slower"
            | "faster"
            | "markA"
            | "markB"
            | "clearAB"
            | "lyrics"
            | "copyLink"
            | "copyTitle"
            | "album"
            | "artist"
    )
}

pub fn run(app: &AppHandle, id: &str) {
    let state = app.state::<AppState>();
    match id {
        "window" => crate::toggle_main_window(app),
        "settings" => crate::open_settings_detached(app),
        "palette" => crate::open_settings_page(app, crate::SettingsPage::Commands),
        "privacy" => crate::quick_settings::handle(app, "quick-discreet"),
        "extend" => {
            if crate::set_sleep_timer(app.clone(), state, "extend".into(), None).is_ok() {
                notify(app);
            }
        }
        "copyLink" | "copyTitle" => {
            let text = state
                .player
                .lock()
                .ok()
                .and_then(|p| copy_text(p.current.as_ref()?, id == "copyLink"));
            if let Some(text) = text {
                let _ = app.run_on_main_thread(move || {
                    if copy(&text).is_err() {
                        log_error!("desktop: clipboard unavailable");
                    }
                });
            }
        }
        "eq" | "profile" => {
            if !state.session.lock().is_ok_and(|s| !s.safe) {
                return;
            }
            let Ok(mut cfg) = state.config.lock() else {
                return;
            };
            let Some(patch) = eq_patch(&cfg, id == "profile") else {
                drop(cfg);
                crate::open_settings_detached(app);
                return;
            };
            let Ok(next) = cfg.patched(patch) else { return };
            let result = crate::store_config(app, &mut cfg, next);
            drop(cfg);
            if result.is_ok() {
                notify(app)
            } else {
                log_error!("desktop: could not save equalizer");
            }
        }
        "play_pause" | "previous" | "next" => {
            if let Some(js) =
                crate::session::action(if id == "play_pause" { "play-pause" } else { id })
            {
                crate::eval_in_player(app, js);
            }
        }
        _ if known(id) => {
            if matches!(id, "album" | "artist" | "lyrics") {
                crate::focus_main_window(app);
            }
            crate::eval_in_player(app, &format!("window.__mirlo?.player.desktop('{id}')"));
        }
        _ => {}
    }
}
fn notify(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(crate::SETTINGS_WINDOW) {
        let _ = window.eval("window.dispatchEvent(new Event('mirlo:desktop'))");
    }
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn palette_dispatch_is_limited_to_reviewed_player_commands() {
        for id in [
            "play_pause",
            "previous",
            "next",
            "repeat",
            "lyrics",
            "volumeDown",
            "markA",
        ] {
            assert!(palette_player_action(id));
        }
        for id in [
            "favorite", "palette", "restart", "privacy", "window", "eq", "alert(1)", "",
        ] {
            assert!(!palette_player_action(id));
        }
    }
    #[test]
    fn clipboard_only_uses_clean_metadata() {
        let mut v =
            json!({"title":"Track","artist":"Artist • Album","videoId":"ab_C-1","url":"private"});
        assert_eq!(copy_text(&v, false).unwrap(), "Track — Artist");
        assert_eq!(
            copy_text(&v, true).unwrap(),
            "https://music.youtube.com/watch?v=ab_C-1"
        );
        v["videoId"] = json!("a&other=1");
        assert!(copy_text(&v, true).is_none());
        v["isAd"] = json!(true);
        assert!(copy_text(&v, false).is_none());
    }
    #[test]
    fn profile_cycles_and_preserves_profiles() {
        let mut cfg = Config::default();
        assert!(eq_patch(&cfg, true).is_none());
        cfg.plugins.insert("equalizer".into(),json!({"profiles":[{"name":"A","bands":[0,0,0,0,0],"preamp":0,"bass":false},{"name":"B","bands":[1,0,0,0,0],"preamp":1,"bass":true}]}));
        for n in [0, 1, 0] {
            cfg = cfg.patched(eq_patch(&cfg, true).unwrap()).unwrap();
            assert_eq!(cfg.plugins["equalizer"]["preamp"], n);
        }
        cfg = cfg.patched(eq_patch(&cfg, false).unwrap()).unwrap();
        assert_eq!(cfg.plugins["equalizer"]["bypass"], true);
    }
}
