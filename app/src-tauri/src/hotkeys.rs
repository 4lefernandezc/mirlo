//! Configurable playback/volume shortcuts, applied at startup.

use std::str::FromStr;
use std::sync::{Mutex, OnceLock};

use serde_json::{json, Value};
use tauri::AppHandle;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutEvent, ShortcutState};

use crate::config::Config;
use crate::logging::{log_error, log_info};

struct Binding {
    name: &'static str,
    shortcut: Shortcut,
    id: &'static str,
    enabled: bool,
}

fn table() -> &'static Mutex<Vec<Binding>> {
    static TABLE: OnceLock<Mutex<Vec<Binding>>> = OnceLock::new();
    TABLE.get_or_init(|| Mutex::new(Vec::new()))
}

type Assignment<'a> = (&'static str, &'a str, &'static str, bool);
fn local(cfg: &Config, id: &str) -> bool {
    cfg.local_shortcuts
        .get(id)
        .copied()
        .unwrap_or(id == "palette")
}
fn configured(config: &Config) -> Vec<Assignment<'_>> {
    let mut result = Vec::new();
    for (id, label, key) in [
        (
            "play_pause",
            "Play / pause",
            &config.media_shortcuts.play_pause,
        ),
        ("next", "Next track", &config.media_shortcuts.next),
        (
            "previous",
            "Previous track",
            &config.media_shortcuts.previous,
        ),
    ] {
        result.push((
            label,
            key.as_str(),
            id,
            config.hotkeys_enabled || local(config, id),
        ));
    }
    for &(id, label, _) in crate::desktop::ACTIONS {
        let (key, enabled) = if matches!(id, "volumeUp" | "volumeDown") {
            let vol = config.plugins.get("precise-volume").unwrap_or(&Value::Null);
            (
                vol["globalShortcuts"][id].as_str().unwrap_or(""),
                vol["enabled"] != false,
            )
        } else {
            (
                config.desktop_shortcuts.get(id).map_or("", String::as_str),
                config.hotkeys_enabled || local(config, id),
            )
        };
        result.push((label, key, id, enabled));
    }
    // Keep the proposed local default out of the way of earlier assignments.
    // An explicitly assigned palette key goes through normal conflict checks.
    if !config.desktop_shortcuts.contains_key("palette") {
        let default: Shortcut = "Ctrl+K".parse().unwrap();
        let taken = result.iter().any(|(_, key, _, enabled)| {
            *enabled && key.trim().parse::<Shortcut>().ok() == Some(default)
        });
        if !taken {
            if let Some(row) = result.iter_mut().find(|row| row.2 == "palette") {
                row.1 = "Ctrl+K";
            }
        }
    }
    result
}

pub fn palette_key(config: &Config) -> &str {
    configured(config)
        .into_iter()
        .find(|row| row.2 == "palette")
        .map_or("", |row| row.1)
}

pub fn active_bindings(config: &Config) -> Vec<String> {
    configured(config)
        .into_iter()
        .map(|(_, key, id, enabled)| {
            if enabled && !key.trim().is_empty() {
                format!("{}:{}", local(config, id), key.trim())
            } else {
                String::new()
            }
        })
        .collect()
}

fn parse(
    name: &'static str,
    accelerator: &str,
    id: &'static str,
    enabled: bool,
) -> Result<Option<Binding>, Value> {
    if accelerator.trim().is_empty() {
        return Ok(None);
    }
    let shortcut = (accelerator.len() <= 128)
        .then(|| Shortcut::from_str(accelerator.trim()).ok())
        .flatten()
        .ok_or_else(|| json!({"kind": "invalid-shortcut", "action": name}))?;
    Ok(Some(Binding {
        name,
        shortcut,
        id,
        enabled,
    }))
}

fn bindings(config: &Config) -> Result<Vec<Binding>, Value> {
    if let Some(shortcuts) = config
        .plugins
        .get("precise-volume")
        .and_then(|p| p.get("globalShortcuts"))
    {
        if !shortcuts.is_object() {
            return Err(json!({"kind": "invalid-shortcut", "action": "Volume shortcuts"}));
        }
        for (key, name) in [("volumeUp", "Volume up"), ("volumeDown", "Volume down")] {
            if shortcuts.get(key).is_some_and(|value| !value.is_string()) {
                return Err(json!({"kind": "invalid-shortcut", "action": name}));
            }
        }
    }
    let mut result: Vec<Binding> = Vec::new();
    for (name, accelerator, id, enabled) in configured(config) {
        if let Some(binding) = parse(name, accelerator, id, enabled)? {
            if let Some(other) = result
                .iter()
                .find(|other| enabled && other.enabled && other.shortcut == binding.shortcut)
            {
                return Err(json!({
                    "kind": "duplicate-shortcut", "action": name, "other": other.name
                }));
            }
            result.push(binding);
        }
    }
    Ok(result)
}

pub fn validate_bindings(config: &Config) -> Result<(), Value> {
    bindings(config).map(|_| ())
}

pub fn check_changes(app: &AppHandle, current: &Config, next: &Config) -> Result<(), Value> {
    let volume_shortcuts = |config: &Config| {
        config
            .plugins
            .get("precise-volume")
            .and_then(|p| p.get("globalShortcuts"))
            .cloned()
    };
    if current.local_shortcuts == next.local_shortcuts
        && configured(current) == configured(next)
        && volume_shortcuts(current) == volume_shortcuts(next)
    {
        return Ok(());
    }
    let manager = app.global_shortcut();
    for binding in bindings(next)?.iter().filter(|binding| binding.enabled) {
        if local(next, binding.id) || manager.is_registered(binding.shortcut) {
            continue;
        }
        // Probe only new combinations; the running bindings stay untouched until restart.
        manager.register(binding.shortcut).map_err(|err| {
            log_error!("shortcut unavailable for {}: {err}", binding.name);
            json!({"kind": "unavailable-shortcut", "action": binding.name})
        })?;
        manager.unregister(binding.shortcut).map_err(|err| {
            log_error!("shortcut probe cleanup failed for {}: {err}", binding.name);
            json!({"kind": "shortcut-cleanup-failed", "action": binding.name})
        })?;
    }
    Ok(())
}

pub fn register(app: &AppHandle, config: &Config) -> Vec<&'static str> {
    let mut failed = vec![];
    let mut local_items = vec![];
    for (name, accelerator, id, enabled) in configured(config) {
        if !enabled {
            continue;
        }
        match parse(name, accelerator, id, enabled) {
            Ok(Some(_)) if local(config, id) => local_items.push((name, accelerator, id)),
            Ok(Some(binding)) => match app.global_shortcut().register(binding.shortcut) {
                Ok(()) => {
                    if let Ok(mut table) = table().lock() {
                        table.push(binding);
                    }
                }
                Err(err) => {
                    failed.push(name);
                    log_error!("could not register shortcut {name}: {err}");
                }
            },
            Ok(None) => {}
            Err(err) => {
                failed.push(name);
                log_error!("invalid shortcut for {name}: {err}");
            }
        }
    }
    if !local_items.is_empty() && local_menu(app, &local_items).is_err() {
        failed.extend(local_items.iter().map(|x| x.0));
    }
    failed
}

fn local_menu(app: &AppHandle, items: &[(&str, &str, &str)]) -> tauri::Result<()> {
    use tauri::menu::{Menu, MenuItem, Submenu};
    let Some(window) = crate::main_window(app) else {
        return Ok(());
    };
    let menu = Menu::new(app)?;
    let group = Submenu::new(app, "Mirlo", true)?;
    for &(label, key, id) in items {
        group.append(&MenuItem::with_id(
            app,
            format!("action-{id}"),
            label,
            true,
            Some(key.trim()),
        )?)?;
    }
    menu.append(&group)?;
    window.set_menu(menu)?;
    window.hide_menu()?;
    Ok(())
}

pub fn handle(app: &AppHandle, shortcut: &Shortcut, event: ShortcutEvent) {
    if event.state() != ShortcutState::Pressed {
        return;
    }
    let action = table().lock().ok().and_then(|table| {
        table
            .iter()
            .find(|binding| binding.shortcut == *shortcut)
            .map(|binding| (binding.name, binding.id))
    });
    if let Some((name, id)) = action {
        log_info!("hotkey: {name}");
        crate::desktop::run(app, id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pending_restart_tracks_enabled_assignments_and_reverts() {
        let base = Config::default();
        let volume = base
            .patched(json!({
                "plugins": {"precise-volume": {"globalShortcuts": {"volumeUp":"Ctrl+Alt+ArrowUp"}}}
            }))
            .unwrap();
        let disabled = volume
            .patched(json!({"plugins":{"precise-volume":{"enabled":false}}}))
            .unwrap();
        assert_ne!(active_bindings(&volume), active_bindings(&disabled));
        assert_eq!(active_bindings(&base), active_bindings(&disabled));
        let next = volume.patched(json!({"notifications":false})).unwrap();
        assert_eq!(active_bindings(&volume), active_bindings(&next));
        let off = next.patched(json!({"hotkeys_enabled":false})).unwrap();
        assert_ne!(active_bindings(&volume), active_bindings(&off));
    }

    #[test]
    fn defaults_and_existing_partial_configs_keep_playback_shortcuts() {
        let config: Config = serde_json::from_str(r#"{"version":4}"#).unwrap();
        let bindings = bindings(&config).unwrap();
        assert_eq!(bindings.len(), 4);
        assert_eq!(bindings[0].shortcut, "Ctrl+Alt+Space".parse().unwrap());
        assert_eq!(bindings[1].shortcut, "Ctrl+Alt+ArrowRight".parse().unwrap());
        assert_eq!(bindings[2].shortcut, "Ctrl+Alt+ArrowLeft".parse().unwrap());
    }

    #[test]
    fn partial_patches_preserve_other_keys_and_empty_disables_one_action() {
        let config = Config::default()
            .patched(json!({"media_shortcuts": {"next": ""}}))
            .unwrap();
        assert_eq!(bindings(&config).unwrap().len(), 3);
        assert_eq!(config.media_shortcuts.play_pause, "Ctrl+Alt+Space");
        assert_eq!(config.media_shortcuts.previous, "Ctrl+Alt+ArrowLeft");
        for patch in [
            json!({"media_shortcuts": {"unknown": "Ctrl+K"}}),
            json!({"media_shortcuts": {"next": 7}}),
            json!({"media_shortcuts": null}),
        ] {
            assert!(config.patched(patch).is_err());
        }
    }

    #[test]
    fn duplicate_aliases_are_rejected_across_playback_and_volume() {
        let config = Config::default().patched(json!({
            "plugins": {"precise-volume": {"globalShortcuts": {"volumeUp": "Alt+Control+Space"}}}
        })).unwrap();
        let error = bindings(&config).err().unwrap();
        assert_eq!(error["kind"], "duplicate-shortcut");
        assert_eq!(error["action"], "Volume up");
        assert_eq!(error["other"], "Play / pause");
        let disabled = config.patched(json!({"hotkeys_enabled": false})).unwrap();
        assert!(bindings(&disabled).is_ok());
    }

    #[test]
    fn palette_defaults_to_player_only_and_respects_existing_assignments() {
        let base = Config::default()
            .patched(json!({"hotkeys_enabled":false}))
            .unwrap();
        assert!(local(&base, "palette"));
        assert_eq!(palette_key(&base), "Ctrl+K");
        assert!(bindings(&base)
            .unwrap()
            .iter()
            .any(|b| b.enabled && b.id == "palette"));
        let previous = base
            .patched(
                json!({"desktop_shortcuts":{"mute":"Control+K"},"local_shortcuts":{"mute":true}}),
            )
            .unwrap();
        assert_eq!(palette_key(&previous), "");
        assert!(bindings(&previous).is_ok());
        let conflict = previous
            .patched(json!({"desktop_shortcuts":{"palette":"Ctrl+K"}}))
            .unwrap();
        assert_eq!(
            bindings(&conflict).err().unwrap()["kind"],
            "duplicate-shortcut"
        );
        let custom = previous
            .patched(json!({"desktop_shortcuts":{"palette":"F9"}}))
            .unwrap();
        assert_eq!(palette_key(&custom), "F9");
        assert_ne!(active_bindings(&base), active_bindings(&custom));
        let off = base
            .patched(json!({"desktop_shortcuts":{"palette":""}}))
            .unwrap();
        assert_eq!(palette_key(&off), "");
        assert!(bindings(&off).unwrap().iter().all(|b| b.id != "palette"));
    }

    #[test]
    fn invalid_accelerators_are_rejected_without_mutating_config() {
        let original = Config::default();
        assert!(original
            .patched(json!({"media_shortcuts": {"next":"X".repeat(129)}}))
            .is_err());
        for accelerator in ["Ctrl+", "Alt+UnknownKey", "Ctrl+K+L"] {
            let config = original
                .patched(json!({"media_shortcuts": {"next": accelerator}}))
                .unwrap();
            assert_eq!(bindings(&config).err().unwrap()["kind"], "invalid-shortcut");
        }
        assert_eq!(original, Config::default());
    }

    #[test]
    fn volume_defaults_on_and_its_disable_flag_is_respected() {
        let config = Config::default()
            .patched(json!({
                "plugins": {"precise-volume": {"globalShortcuts": {"volumeUp": "Ctrl+Alt+ArrowUp"}}}
            }))
            .unwrap();
        let result = bindings(&config).unwrap();
        assert!(
            result
                .iter()
                .find(|b| b.name == "Volume up")
                .unwrap()
                .enabled
        );
        let off = config
            .patched(json!({"plugins": {"precise-volume": {"enabled": false}}}))
            .unwrap();
        assert!(
            !bindings(&off)
                .unwrap()
                .iter()
                .find(|b| b.name == "Volume up")
                .unwrap()
                .enabled
        );
    }

    #[test]
    fn volume_persistence_does_not_change_shortcut_configuration() {
        let config = Config::default()
            .patched(json!({
                "plugins": {"precise-volume": {"globalShortcuts": {"volumeUp": "Ctrl+Alt+ArrowUp"}}}
            }))
            .unwrap();
        let next = config
            .player_patch("precise-volume", json!({"savedVolume":42}))
            .unwrap();
        assert_eq!(configured(&config), configured(&next));
    }

    #[test]
    fn non_string_volume_bindings_are_not_silently_disabled() {
        for value in [json!(false), json!({"volumeUp": 123})] {
            let invalid = json!({"plugins":{"precise-volume":{"globalShortcuts":value}}});
            assert!(Config::default().patched(invalid.clone()).is_err());
            // Previously saved files must still fail shortcut validation.
            let config: Config = serde_json::from_value(invalid).unwrap();
            assert_eq!(bindings(&config).err().unwrap()["kind"], "invalid-shortcut");
        }
    }

    #[test]
    fn local_keys_are_independent_and_conflicts_are_rejected() {
        let base = Config::default();
        let scoped=base.patched(json!({"desktop_shortcuts":{"mute":"Control+M"},"local_shortcuts":{"mute":true},"hotkeys_enabled":false})).unwrap();
        assert_eq!(
            bindings(&scoped)
                .unwrap()
                .iter()
                .filter(|b| b.enabled)
                .count(),
            2
        );
        assert_ne!(active_bindings(&scoped), active_bindings(&base));
        let duplicate = scoped
            .patched(json!({"hotkeys_enabled":true,"media_shortcuts":{"next":"Ctrl+M"}}))
            .unwrap();
        assert_eq!(
            bindings(&duplicate).err().unwrap()["kind"],
            "duplicate-shortcut"
        );
        for patch in [
            json!({"local_shortcuts":{"other":true}}),
            json!({"desktop_shortcuts":{"mute":1}}),
            json!({"login_resume":"yes"}),
        ] {
            assert!(base.patched(patch).is_err());
        }
        let remote = scoped.for_player(false, false);
        assert!(
            remote.get("desktop_shortcuts").is_none() && remote.get("local_shortcuts").is_none()
        );
    }
}
