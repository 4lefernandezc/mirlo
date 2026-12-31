//! Persistent application configuration.
//!
//! Stored as JSON under the app-data root (`config.json`). The same root
//! hosts the persistent WebView2 profile (`webview2-profile/`), so all
//! app-owned state lives in one app-private location — the installed default
//! is `%LOCALAPPDATA%\Mirlo`, portable copies use `<exe_dir>\data` (see
//! `data_root.rs` and `docs/architecture.md`).

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use crate::logging::log_error;

/// Bumped when the on-disk shape changes in a way that needs migration.
/// v2 adds the per-plugin configuration map (`plugins`).
pub const CONFIG_VERSION: u32 = 4;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct MediaShortcuts {
    pub play_pause: String,
    pub next: String,
    pub previous: String,
}

impl Default for MediaShortcuts {
    fn default() -> Self {
        Self {
            play_pause: "Ctrl+Alt+Space".into(),
            next: "Ctrl+Alt+ArrowRight".into(),
            previous: "Ctrl+Alt+ArrowLeft".into(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Config {
    /// On-disk schema version.
    pub version: u32,
    /// Optional script/network ad blocking. Ships OFF by default.
    pub adblock: bool,
    /// Whether the global media hotkeys are registered.
    pub hotkeys_enabled: bool,
    pub autostart: bool,
    pub start_hidden: bool,
    pub login_resume: bool,
    pub desktop_shortcuts: BTreeMap<String, String>,
    pub local_shortcuts: BTreeMap<String, bool>,
    /// Empty accelerator strings disable individual playback shortcuts.
    pub media_shortcuts: MediaShortcuts,
    /// Track-change toast notifications (shown only while the player window
    /// is not focused).
    pub notifications: bool,
    /// Discord Rich Presence (shows what you are listening to; works with
    /// the project's built-in Discord application, can be overridden below).
    pub discord_rpc: bool,
    /// Discord application client id override (empty = the built-in one).
    pub discord_client_id: String,
    /// Silent update check on startup (the tray always offers a manual one).
    pub update_check: bool,
    /// Hide the player window to the tray when the user minimizes it
    /// (the tray "Show / Hide" item and the single-instance handler bring
    /// it back).
    pub minimize_to_tray: bool,
    /// Hide the player window to the tray when the user closes it instead
    /// of quitting (quit from the tray menu to exit).
    pub close_to_tray: bool,
    /// Remember the playing track/position on close and resume it on the
    /// next launch.
    pub resume_playback: bool,
    pub resume_paused: bool,
    pub pause_lock: bool,
    pub pause_sleep: bool,
    pub pause_output: bool,
    pub resume_unlock: bool,
    pub resume_wake: bool,
    pub resume_output: bool,
    pub restore_context: bool,
    pub restore_section: bool,
    pub language: String,
    pub high_contrast: bool,
    pub reduce_motion: bool,
    pub settings_scale: u8,
    /// Only set on creation, never imported from a settings snapshot.
    pub guide_pending: bool,
    pub update_after: u64,
    pub tray_title: bool,
    pub keep_active: bool,
    pub reduce_background_usage: bool,
    /// Only tracks with an explicit correction, never exposed as a collection.
    pub lyric_offsets: BTreeMap<String, i32>,
    /// Per-plugin settings: `{ "<plugin-id>": { "enabled": bool, ...options } }`.
    /// Plugin option schemas and defaults live in the bridge (`plugins/*.js`);
    /// the shell stores only what the user changed.
    pub plugins: BTreeMap<String, Value>,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            version: CONFIG_VERSION,
            adblock: false,
            hotkeys_enabled: true,
            autostart: false,
            start_hidden: false,
            login_resume: false,
            desktop_shortcuts: BTreeMap::new(),
            local_shortcuts: BTreeMap::new(),
            media_shortcuts: MediaShortcuts::default(),
            notifications: true,
            discord_rpc: true,
            discord_client_id: String::new(),
            update_check: true,
            minimize_to_tray: false,
            close_to_tray: true,
            resume_playback: true,
            resume_paused: false,
            pause_lock: false,
            pause_sleep: false,
            pause_output: false,
            resume_unlock: false,
            resume_wake: false,
            resume_output: false,
            restore_context: false,
            restore_section: false,
            language: "system".into(),
            high_contrast: false,
            reduce_motion: false,
            settings_scale: 100,
            guide_pending: false,
            update_after: 0,
            tray_title: false,
            keep_active: true,
            reduce_background_usage: true,
            lyric_offsets: BTreeMap::new(),
            plugins: BTreeMap::new(),
        }
    }
}

impl Config {
    pub fn player_patch(&self, id: &str, patch: Value) -> Result<Self, String> {
        crate::preferences::validate(id, &patch, true)?;
        let mut next = self.clone();
        let options = next
            .plugins
            .entry(id.to_owned())
            .or_insert_with(|| serde_json::json!({}));
        let target = options.as_object_mut().ok_or("invalid stored plugin")?;
        target.extend(patch.as_object().ok_or("invalid patch")?.clone());
        Ok(next)
    }

    pub fn reset_plugin(&self, id: &str) -> Result<Self, String> {
        if !crate::plugins::PLUGINS.iter().any(|p| p.id == id) {
            return Err("unknown plugin".into());
        }
        let mut next = self.clone();
        next.plugins.remove(id);
        if id == "synced-lyrics" {
            next.lyric_offsets.clear();
        }
        Ok(next)
    }

    pub fn playback_options(&self) -> Value {
        serde_json::json!({
        "lock":self.pause_lock,"sleep":self.pause_sleep,"output":self.pause_output,
        "unlock":self.resume_unlock,"wake":self.resume_wake,"reconnect":self.resume_output,
        "context":self.resume_playback && self.restore_context, "section":self.resume_playback && self.restore_section,
        "webOutputs":cfg!(target_os="linux")
        })
    }

    pub fn for_player(&self, discreet: bool, safe: bool) -> Value {
        let mut plugins = self.plugins.clone();
        for (id, key) in [
            ("precise-volume", "globalShortcuts"),
            ("equalizer", "profiles"),
        ] {
            if let Some(fields) = plugins.get_mut(id).and_then(Value::as_object_mut) {
                fields.remove(key);
            }
        }
        if safe {
            plugins.clear();
        }
        serde_json::json!({"plugins":plugins, "adblock":self.adblock, "keepActive": self.keep_active,
            "guidePending":self.guide_pending && !safe,
            "discreet":discreet, "safeMode":safe,"playback":self.playback_options()})
    }

    /// Merge only fields editable by the local settings page, not stale snapshots.
    pub fn patched(&self, patch: Value) -> Result<Self, String> {
        let fields = patch
            .as_object()
            .ok_or("settings patch must be an object")?;
        for (key, value) in fields {
            match key.as_str() {
                "adblock"
                | "autostart"
                | "start_hidden"
                | "login_resume"
                | "hotkeys_enabled"
                | "notifications"
                | "discord_rpc"
                | "update_check"
                | "minimize_to_tray"
                | "close_to_tray"
                | "resume_playback"
                | "resume_paused"
                | "pause_lock"
                | "pause_sleep"
                | "pause_output"
                | "resume_unlock"
                | "resume_wake"
                | "resume_output"
                | "restore_context"
                | "restore_section"
                | "tray_title"
                | "keep_active"
                | "high_contrast"
                | "reduce_motion"
                | "reduce_background_usage"
                    if value.is_boolean() => {}
                "settings_scale" if matches!(value.as_u64(), Some(100 | 110 | 125 | 150)) => {}
                "language" if matches!(value.as_str(), Some("es" | "en" | "system")) => {}
                "desktop_shortcuts"
                    if value.as_object().is_some_and(|m| {
                        m.iter().all(|(k, v)| {
                            crate::desktop::known(k) && v.as_str().is_some_and(|s| s.len() <= 128)
                        })
                    }) => {}
                "local_shortcuts"
                    if value.as_object().is_some_and(|m| {
                        m.iter().all(|(k, v)| {
                            (crate::desktop::known(k)
                                || matches!(k.as_str(), "next" | "previous" | "play_pause"))
                                && v.is_boolean()
                        })
                    }) => {}
                "media_shortcuts"
                    if value.as_object().is_some_and(|m| {
                        m.iter().all(|(key, value)| {
                            matches!(key.as_str(), "play_pause" | "previous" | "next")
                                && value.as_str().is_some_and(|s| s.len() <= 128)
                        })
                    }) => {}
                "plugins" => {
                    let plugins = value.as_object().ok_or("plugins patch must be an object")?;
                    for (id, options) in plugins {
                        crate::preferences::validate(id, options, false)?;
                    }
                }
                _ => return Err(format!("invalid settings field: {key}")),
            }
        }
        fn merge(target: &mut Value, patch: Value) {
            if let Value::Object(fields) = patch {
                if !target.is_object() {
                    *target = serde_json::json!({});
                }
                for (key, value) in fields {
                    merge(&mut target[&key], value);
                }
            } else {
                *target = patch;
            }
        }
        let mut next = serde_json::to_value(self).map_err(|e| e.to_string())?;
        merge(&mut next, patch);
        serde_json::from_value(next).map_err(|e| e.to_string())
    }
}

/// The app-data root (installed: `%LOCALAPPDATA%\Mirlo`; portable:
/// `<exe_dir>\data`; override: `MIRLO_DATA_DIR`). See `data_root.rs`.
pub fn app_data_dir() -> PathBuf {
    crate::data_root::root()
}

pub fn config_path() -> PathBuf {
    app_data_dir().join("config.json")
}

/// Persistent WebView2 user-data folder (keeps the Google session across runs).
pub fn profile_dir() -> PathBuf {
    app_data_dir().join("webview2-profile")
}

/// Loads the config from disk; falls back to defaults (logging the problem)
/// when the file is missing or invalid. Older versions are normalized in
/// memory (additive changes only; no field renames yet).
pub fn load() -> Config {
    load_from(&config_path())
}

fn load_from(path: &Path) -> Config {
    match std::fs::read_to_string(path) {
        Ok(text) => match serde_json::from_str::<Config>(&text) {
            Ok(mut config) => {
                // Older Settings allowed zero, which always behaved like 1%.
                if let Some(volume) = config.plugins.get_mut("precise-volume") {
                    if volume["steps"] == 0 {
                        volume["steps"] = Value::from(1);
                    }
                }
                if config.version < CONFIG_VERSION {
                    config = migrate(config);
                }
                config
            }
            Err(err) => {
                log_error!("config.json invalid ({err}); using defaults");
                Config::default()
            }
        },
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Config {
            guide_pending: true,
            ..Config::default()
        },
        Err(_) => Config::default(),
    }
}

/// Version upgrades for stored configs. v3: Discord Rich Presence now works
/// with the project's built-in application, so users who never configured
/// their own client id (the feature could not have worked for them) get it
/// enabled; anyone with a custom id keeps their choice.
fn migrate(mut config: Config) -> Config {
    if config.version < 3 && config.discord_client_id.trim().is_empty() {
        config.discord_rpc = true;
    }
    if config.version < 4 {
        // v4: closing the window hides it to the tray (quit from the tray
        // menu to exit); minimizing is a normal minimize again.
        config.minimize_to_tray = false;
        config.close_to_tray = true;
    }
    config.version = CONFIG_VERSION;
    config
}

/// Persists the config atomically (write to a temp file, then rename).
pub fn save(config: &Config) -> Result<(), String> {
    let dir = app_data_dir();
    std::fs::create_dir_all(&dir).map_err(|e| format!("create dir: {e}"))?;
    save_to(&config_path(), config)
}

fn save_to(path: &Path, config: &Config) -> Result<(), String> {
    let text = serde_json::to_string_pretty(config).map_err(|e| format!("serialize: {e}"))?;
    // A malformed file falls back to defaults at startup. Preserve its exact
    // bytes before even an automatic volume save can replace it.
    match std::fs::read(path) {
        Ok(data) if serde_json::from_slice::<Config>(&data).is_err() => {
            preserve_invalid(path, &data).map_err(|e| format!("back up invalid config: {e}"))?;
        }
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(format!("read: {e}")),
        _ => {}
    }
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, text).map_err(|e| format!("write: {e}"))?;
    std::fs::rename(&tmp, path).map_err(|e| format!("rename: {e}"))?;
    Ok(())
}

fn preserve_invalid(path: &Path, data: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let mut index = 1;
    loop {
        let backup = path.with_extension(format!("invalid-{index}.json"));
        match std::fs::File::create_new(&backup) {
            Ok(mut file) => {
                file.write_all(data)?;
                return file.sync_all();
            }
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
                if std::fs::read(&backup).is_ok_and(|saved| saved == data) {
                    return Ok(());
                }
                index += 1;
            }
            Err(err) => return Err(err),
        }
    }
}

/// Writes the config file on first run so users can discover and edit it.
/// Existing files are left untouched.
pub fn ensure_stored(config: &Config) -> Result<(), String> {
    if config_path().exists() {
        return Ok(());
    }
    save(config)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn guide_only_starts_for_new_profiles_and_accessibility_is_local() {
        let dir = std::env::temp_dir().join(format!("mirlo-new-{}", std::process::id()));
        std::fs::create_dir(&dir).unwrap();
        let path = dir.join("config.json");
        let initial = load_from(&path);
        assert!(initial.guide_pending);
        assert_eq!(initial.for_player(false, false)["guidePending"], true);
        assert_eq!(initial.for_player(false, true)["guidePending"], false);
        std::fs::write(&path, br#"{"version":4}"#).unwrap();
        let existing = load_from(&path);
        assert!(!existing.guide_pending);
        let cfg = existing
            .patched(
                serde_json::json!({"high_contrast":true,"reduce_motion":true,"settings_scale":125}),
            )
            .unwrap();
        save_to(&path, &cfg).unwrap();
        assert_eq!(load_from(&path), cfg);
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir(dir).unwrap();
        for bad in [
            serde_json::json!({"update_after":0}),
            serde_json::json!({"guide_pending":true}),
            serde_json::json!({"settings_scale":0}),
            serde_json::json!({"settings_scale":101}),
            serde_json::json!({"high_contrast":"yes"}),
        ] {
            assert!(cfg.patched(bad).is_err());
        }
        let player = cfg.for_player(false, false);
        for k in [
            "settings_scale",
            "reduce_motion",
            "high_contrast",
            "update_after",
        ] {
            assert!(player.get(k).is_none());
        }
    }

    #[test]
    fn background_savings_is_live_local_and_backwards_compatible() {
        let old: Config = serde_json::from_value(serde_json::json!({"version":4})).unwrap();
        assert!(old.reduce_background_usage);
        let off = old
            .patched(serde_json::json!({"reduce_background_usage":false}))
            .unwrap();
        assert!(!off.reduce_background_usage);
        assert!(off
            .for_player(false, false)
            .get("reduce_background_usage")
            .is_none());
        assert!(off
            .patched(serde_json::json!({"reduce_background_usage":"false"}))
            .is_err());
    }

    #[test]
    fn automatic_saves_preserve_invalid_files_without_overwriting_previous_backups() {
        let dir = std::env::temp_dir().join(format!("mirlo-config-{}", std::process::id()));
        std::fs::create_dir(&dir).unwrap();
        let path = dir.join("config.json");
        let first = dir.join("config.invalid-1.json");
        let second = dir.join("config.invalid-2.json");
        let config = Config::default();
        save_to(&path, &config).unwrap();
        save_to(&path, &config).unwrap();
        assert!(!first.exists());
        std::fs::write(&path, b"{broken").unwrap();
        save_to(&path, &config).unwrap();
        std::fs::write(&path, [0xff, 0xfe]).unwrap();
        save_to(&path, &config).unwrap();
        assert_eq!(std::fs::read(&first).unwrap(), b"{broken");
        assert_eq!(std::fs::read(&second).unwrap(), [0xff, 0xfe]);
        let restored: Config = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(restored.plugins, config.plugins);
        for file in [first, second, path] {
            std::fs::remove_file(file).unwrap();
        }
        std::fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn settings_patches_preserve_toggles_siblings_and_renderer_updates() {
        let mut config = Config::default();
        config.plugins.insert(
            "precise-volume".into(),
            serde_json::json!({
                "enabled": false, "steps": 1, "savedVolume": 37,
                "globalShortcuts": {"volumeUp": "Ctrl+Alt+ArrowUp", "volumeDown": ""}
            }),
        );
        for patch in [
            serde_json::json!({"plugins": {"precise-volume": {"enabled": true}}}),
            serde_json::json!({"plugins": {"precise-volume": {"steps": 2}}}),
            serde_json::json!({"plugins": {"precise-volume": {"globalShortcuts": {"volumeDown": "Ctrl+Alt+ArrowDown"}}}}),
            serde_json::json!({"notifications": false}),
        ] {
            config = config.patched(patch).unwrap();
        }
        assert_eq!(
            config.plugins["precise-volume"],
            serde_json::json!({
                "enabled": true, "steps": 2, "savedVolume": 37,
                "globalShortcuts": {"volumeUp": "Ctrl+Alt+ArrowUp", "volumeDown": "Ctrl+Alt+ArrowDown"}
            })
        );
        assert!(!config.notifications);
        assert!(config.hotkeys_enabled);
    }

    #[test]
    fn invalid_settings_patches_do_not_modify_the_original() {
        let config = Config::default();
        for patch in [
            serde_json::json!([]),
            serde_json::json!({"version": 0}),
            serde_json::json!({"notifications": "false"}),
            serde_json::json!({"plugins": null}),
            serde_json::json!({"plugins": {"unknown": {}}}),
            serde_json::json!({"plugins": {"precise-volume": false}}),
        ] {
            assert!(config.patched(patch).is_err());
            assert_eq!(config, Config::default());
        }
    }

    #[test]
    fn volume_steps_match_the_renderer_range() {
        for value in [
            serde_json::json!(0),
            serde_json::json!(101),
            serde_json::json!(1.5),
            serde_json::json!("1"),
        ] {
            assert!(Config::default()
                .patched(serde_json::json!({"plugins":{"precise-volume":{"steps": value}}}))
                .is_err());
        }
        for value in [1, 100] {
            assert!(Config::default()
                .patched(serde_json::json!({"plugins":{"precise-volume":{"steps": value}}}))
                .is_ok());
        }
    }

    #[test]
    fn defaults_are_conservative() {
        let config = Config::default();
        assert_eq!(config.version, CONFIG_VERSION);
        assert!(!config.adblock, "ad-block must ship off");
        assert!(config.hotkeys_enabled);
        assert!(config.notifications);
        assert!(
            config.discord_rpc,
            "presence works out of the box (built-in app)"
        );
        assert!(config.discord_client_id.is_empty());
        assert!(config.update_check);
        assert!(!config.minimize_to_tray, "minimize stays a normal minimize");
        assert!(config.close_to_tray, "closing hides to the tray by default");
        assert!(config.resume_playback);
    }

    #[test]
    fn migration_v4_moves_tray_behavior_to_close() {
        let old: Config = serde_json::from_str(
            r#"{"version": 3, "minimize_to_tray": true, "close_to_tray": false}"#,
        )
        .unwrap();
        let migrated = super::migrate(old);
        assert!(!migrated.minimize_to_tray);
        assert!(migrated.close_to_tray);
        assert_eq!(migrated.version, CONFIG_VERSION);
    }

    #[test]
    fn migration_v3_enables_discord_for_never_configured_users() {
        // Old config, no custom client id: the feature could not have
        // worked for this user, so it gets enabled.
        let old: Config = serde_json::from_str(
            r#"{"version": 2, "discord_rpc": false, "discord_client_id": ""}"#,
        )
        .unwrap();
        let migrated = super::migrate(old);
        assert!(migrated.discord_rpc);
        assert_eq!(migrated.version, CONFIG_VERSION);

        // A custom id means the user configured it: keep their choice.
        let configured: Config = serde_json::from_str(
            r#"{"version": 2, "discord_rpc": false, "discord_client_id": "123"}"#,
        )
        .unwrap();
        let migrated = super::migrate(configured);
        assert!(!migrated.discord_rpc);
    }

    #[test]
    fn partial_json_fills_defaults() {
        let config: Config = serde_json::from_str("{}").unwrap();
        assert_eq!(config, Config::default());

        let config: Config = serde_json::from_str(r#"{"adblock": true}"#).unwrap();
        assert!(config.adblock);
        assert_eq!(config.version, CONFIG_VERSION);
        assert!(config.hotkeys_enabled);
        assert!(config.plugins.is_empty());
    }

    #[test]
    fn plugin_map_roundtrips() {
        let config: Config = serde_json::from_str(
            r#"{
                "plugins": {
                    "video-toggle": { "enabled": true, "mode": "native" },
                    "blur-nav-bar": { "enabled": false }
                }
            }"#,
        )
        .unwrap();
        assert_eq!(config.plugins.len(), 2);
        assert_eq!(config.plugins["video-toggle"]["mode"], "native");

        let text = serde_json::to_string(&config).unwrap();
        let back: Config = serde_json::from_str(&text).unwrap();
        assert_eq!(config, back);
    }

    #[test]
    fn roundtrips_through_json() {
        let config = Config {
            version: CONFIG_VERSION,
            adblock: true,
            hotkeys_enabled: false,
            ..Config::default()
        };
        let text = serde_json::to_string(&config).unwrap();
        let back: Config = serde_json::from_str(&text).unwrap();
        assert_eq!(config, back);
    }
}
