//! Small native actions that don't need a second WebView. Use the same
//! persistence, privacy and timer paths as the local Settings window.
use crate::{
    change_mode, logging::log_error, set_sleep_timer, store_config, AppState, SETTINGS_WINDOW,
};
use serde_json::json;
use tauri::{
    menu::{MenuItem, PredefinedMenuItem, Submenu},
    AppHandle, Manager, Wry,
};

const SAVINGS: &str = "quick-savings";
const DISCREET: &str = "quick-discreet";
const TIMERS: [(&str, &str); 3] = [("quick-15", "15"), ("quick-30", "30"), ("quick-60", "60")];

pub struct Controls {
    savings: MenuItem<Wry>,
    discreet: MenuItem<Wry>,
}

#[derive(PartialEq)]
pub struct Labels {
    savings: &'static str,
    discreet: &'static str,
}

pub fn labels(es: bool, savings: bool, discreet: bool) -> Labels {
    Labels {
        savings: match (es, savings) {
            (true, true) => "Desactivar ahorro en segundo plano",
            (true, false) => "Activar ahorro en segundo plano",
            (false, true) => "Disable background savings",
            (false, false) => "Enable background savings",
        },
        discreet: match (es, discreet) {
            (true, true) => "Salir del modo discreto",
            (true, false) => "Activar modo discreto",
            (false, true) => "Leave discreet mode",
            (false, false) => "Enable discreet mode",
        },
    }
}

pub fn create(app: &tauri::App, es: bool) -> tauri::Result<(Submenu<Wry>, Controls)> {
    let state = app.state::<AppState>();
    let initial = labels(
        es,
        state.config.lock().is_ok_and(|c| c.reduce_background_usage),
        false,
    );
    let savings = MenuItem::with_id(app, SAVINGS, initial.savings, true, None::<&str>)?;
    let discreet = MenuItem::with_id(app, DISCREET, initial.discreet, true, None::<&str>)?;
    let menu = Submenu::with_items(
        app,
        if es {
            "Ajustes rápidos"
        } else {
            "Quick settings"
        },
        true,
        &[&savings, &discreet],
    )?;
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    for (id, minutes) in TIMERS {
        let label = if es {
            format!("Pausar en {minutes} min")
        } else {
            format!("Pause in {minutes} min")
        };
        menu.append(&MenuItem::with_id(app, id, label, true, None::<&str>)?)?;
    }
    Ok((menu, Controls { savings, discreet }))
}

impl Controls {
    pub fn refresh(&self, previous: Option<&Labels>, current: &Labels) -> tauri::Result<()> {
        if previous.map(|p| p.savings) != Some(current.savings) {
            self.savings.set_text(current.savings)?;
        }
        if previous.map(|p| p.discreet) != Some(current.discreet) {
            self.discreet.set_text(current.discreet)?;
        }
        Ok(())
    }
}

fn toggle_savings(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<AppState>();
    let mut config = state.config.lock().map_err(|_| "config lock poisoned")?;
    let next =
        config.patched(json!({"reduce_background_usage": !config.reduce_background_usage}))?;
    store_config(app, &mut config, next).map_err(|_| "could not save background preferences")?;
    Ok(())
}

pub fn handle(app: &AppHandle, id: &str) {
    let state = app.state::<AppState>();
    let result = match id {
        SAVINGS => toggle_savings(app),
        DISCREET => {
            let Ok(enabled) = state.session.lock().map(|s| !s.discreet) else {
                return;
            };
            change_mode(app, "discreet", enabled)
        }
        _ => {
            let Some((_, minutes)) = TIMERS.iter().find(|(key, _)| *key == id) else {
                return;
            };
            set_sleep_timer(app.clone(), state, minutes.to_string(), Some(false)).map(|_| ())
        }
    };
    if let Err(err) = result {
        log_error!("quick settings: {err}");
    } else if let Some(window) = app.get_webview_window(SETTINGS_WINDOW) {
        let _ = window.eval("window.dispatchEvent(new Event('mirlo:quick-settings'))");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn actions_are_localized_and_use_supported_timer_durations() {
        assert_eq!(
            labels(true, true, false).savings,
            "Desactivar ahorro en segundo plano"
        );
        assert_eq!(labels(false, false, true).discreet, "Leave discreet mode");
        for es in [true, false] {
            let normal = labels(es, false, false);
            let changed = labels(es, true, true);
            assert_ne!(normal.savings, changed.savings);
            assert_ne!(normal.discreet, changed.discreet);
        }
        let mut timer = crate::sleep_timer::SleepTimer::default();
        for (id, minutes) in TIMERS {
            assert_eq!(id, format!("quick-{minutes}"));
            let state = timer.set_with_fade(minutes, None, 123, false).unwrap();
            assert_eq!(
                state["endsAt"],
                123 + minutes.parse::<u64>().unwrap() * 60_000
            );
            assert_eq!(state["fade"], false);
        }
    }
}
