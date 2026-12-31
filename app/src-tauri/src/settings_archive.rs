//! Portable preferences, named profiles and automatic restore points.
//! Never serialize the entire Config into an exchange file or the catalog.
use crate::{config::Config, hotkeys, plugins, store_config, AppState};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::Path;
use tauri::{AppHandle, Manager};

const FORMAT: &str = "mirlo-settings-1";
const MAX_BYTES: usize = 256 * 1024;
const INVALID: &str = "Invalid or unsupported settings file.";
const LIBRARY_ERROR: &str = "Could not open the local profile and backup library.";
const WRITE_ERROR: &str = "Could not save the local profile and backup library.";
const MISSING: &str = "This profile or backup is no longer available.";
const CATEGORY_FIELDS: &[(&str, &[&str])] = &[
    (
        "General",
        &[
            "language",
            "autostart",
            "start_hidden",
            "reduce_background_usage",
            "update_check",
            "hotkeys_enabled",
            "media_shortcuts",
            "desktop_shortcuts",
        ],
    ),
    (
        "Playback",
        &[
            "adblock",
            "keep_active",
            "login_resume",
            "resume_playback",
            "resume_paused",
            "pause_lock",
            "pause_sleep",
            "pause_output",
            "resume_unlock",
            "resume_wake",
            "resume_output",
            "restore_context",
            "restore_section",
        ],
    ),
    ("Sound", &[]),
    (
        "Appearance",
        &[
            "tray_title",
            "minimize_to_tray",
            "close_to_tray",
            "high_contrast",
            "reduce_motion",
            "settings_scale",
        ],
    ),
    ("Integrations", &["notifications", "discord_rpc"]),
];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct Snapshot {
    format: String,
    settings: Value,
}

fn portable_keys(entry: &Value) -> Vec<&str> {
    let mut keys = Vec::new();
    if entry["always"] != true {
        keys.push("enabled");
    }
    if entry["id"] == "equalizer" {
        keys.extend(["bands", "preamp", "bypass"]);
    }
    if let Some(options) = entry["options"].as_array() {
        for option in options {
            let key = option["path"][0].as_str().unwrap();
            if !matches!(key, "apiURL" | "customCss") && !keys.contains(&key) {
                keys.push(key);
            }
        }
    }
    keys
}

impl Snapshot {
    fn capture(config: &Config, manifest: &[Value]) -> Self {
        let raw = serde_json::to_value(config).expect("serializable config");
        let mut settings = json!({"plugins":{}});
        for (_, keys) in CATEGORY_FIELDS {
            for &key in *keys {
                settings[key] = raw[key].clone();
            }
        }
        settings["local_shortcuts"] = raw["local_shortcuts"].clone();
        for entry in manifest {
            let id = entry["id"].as_str().unwrap();
            for key in portable_keys(entry) {
                if let Some(value) = raw["plugins"][id].get(key) {
                    settings["plugins"][id][key] = value.clone();
                }
            }
        }
        Self {
            format: FORMAT.into(),
            settings,
        }
    }

    // Reject unknown or missing fields instead of silently resetting preferences.
    fn validate(&self, manifest: &[Value]) -> Result<(), Value> {
        if self.format != FORMAT || serde_json::to_vec(self).map_err(|_| INVALID)?.len() > MAX_BYTES
        {
            return Err(INVALID.into());
        }
        let config = Config::default()
            .patched(self.settings.clone())
            .map_err(|_| INVALID)?;
        // Snapshots written through 0.1.16 predate the three accessibility fields.
        let mut expected = Self::capture(&config, manifest);
        for key in ["high_contrast", "reduce_motion", "settings_scale"] {
            if self.settings.get(key).is_none() {
                expected.settings.as_object_mut().unwrap().remove(key);
            }
        }
        if config
            .desktop_shortcuts
            .keys()
            .any(|key| matches!(key.as_str(), "volumeUp" | "volumeDown"))
            || expected != *self
        {
            return Err(INVALID.into());
        }
        hotkeys::validate_bindings(&config)
    }

    fn plan(
        &self,
        current: &Config,
        categories: &[String],
        manifest: &[Value],
    ) -> Result<(Config, Value), Value> {
        self.validate(manifest)?;
        let selected = |name: &str| categories.iter().any(|c| c == name);
        if categories.is_empty()
            || categories.len() != CATEGORY_FIELDS.iter().filter(|(c, _)| selected(c)).count()
        {
            return Err("Choose at least one category.".into());
        }
        let mut next = serde_json::to_value(current).map_err(|_| INVALID)?;
        let mut changes = Vec::new();
        for &(category, keys) in CATEGORY_FIELDS {
            if !selected(category) {
                continue;
            }
            for &key in keys {
                if self.settings.get(key).is_none() {
                    continue;
                }
                diff(category, key, &next[key], &self.settings[key], &mut changes);
                next[key] = self.settings[key].clone();
            }
        }
        // A volume key and its scope belong to Sound, even though the
        // scope map is shared with the General shortcut editor.
        for &(category, volume) in &[("General", false), ("Sound", true)] {
            if !selected(category) {
                continue;
            }
            let belongs = |key: &str| matches!(key, "volumeUp" | "volumeDown") == volume;
            let mut scopes = next["local_shortcuts"].clone();
            let map = scopes.as_object_mut().ok_or(INVALID)?;
            map.retain(|key, _| !belongs(key));
            for (key, value) in self.settings["local_shortcuts"]
                .as_object()
                .ok_or(INVALID)?
            {
                if belongs(key) {
                    map.insert(key.clone(), value.clone());
                }
            }
            diff(
                category,
                "local_shortcuts",
                &next["local_shortcuts"],
                &scopes,
                &mut changes,
            );
            next["local_shortcuts"] = scopes;
        }
        // Replace the selected overrides (absence means default), while keeping
        // private and renderer-maintained fields even in the same extension.
        for entry in manifest {
            let category = entry["category"].as_str().unwrap();
            if !selected(category) {
                continue;
            }
            let id = entry["id"].as_str().unwrap();
            let target = &mut next["plugins"][id];
            if target.is_null() {
                *target = json!({});
            }
            let fields = target.as_object_mut().ok_or(INVALID)?;
            for key in portable_keys(entry) {
                let old = fields.remove(key);
                let value = self.settings["plugins"][id].get(key);
                diff(
                    category,
                    &format!("{id}.{key}"),
                    old.as_ref().unwrap_or(&Value::Null),
                    value.unwrap_or(&Value::Null),
                    &mut changes,
                );
                if let Some(v) = value {
                    fields.insert(key.into(), v.clone());
                }
            }
            if fields.is_empty() {
                next["plugins"].as_object_mut().unwrap().remove(id);
            }
        }
        let next = serde_json::from_value(next).map_err(|_| INVALID)?;
        hotkeys::validate_bindings(&next)?;
        Ok((next, Value::Array(changes)))
    }
}

fn diff(category: &str, path: &str, before: &Value, after: &Value, out: &mut Vec<Value>) {
    if before == after {
        return;
    }
    if before.is_object() || after.is_object() {
        let keys: std::collections::BTreeSet<_> = [before, after]
            .into_iter()
            .filter_map(Value::as_object)
            .flat_map(|o| o.keys())
            .collect();
        for key in keys {
            diff(
                category,
                &format!("{path}.{key}"),
                &before[key],
                &after[key],
                out,
            );
        }
    } else {
        out.push(json!({"category":category,"path":path,"before":before,"after":after}));
    }
}

#[derive(Serialize, Deserialize, Default)]
#[serde(deny_unknown_fields)]
struct Library {
    profiles: BTreeMap<String, Snapshot>,
    backups: BTreeMap<u64, Snapshot>,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Source {
    File { text: String },
    Profile { name: String },
    Backup { time: u64 },
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    List,
    Export,
    Create {
        name: String,
    },
    Rename {
        name: String,
        new: String,
    },
    Update {
        name: String,
    },
    Delete {
        source: Source,
    },
    Backup,
    Preview {
        source: Source,
        categories: Vec<String>,
    },
    Apply {
        source: Source,
        categories: Vec<String>,
        expected: Value,
    },
}

fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.trim() == name
        && name.chars().count() <= 40
        && !name.chars().any(char::is_control)
}

impl Library {
    fn load(path: &Path) -> Result<Self, Value> {
        let file = match File::open(path) {
            Ok(file) => file,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Self::default()),
            Err(_) => return Err(LIBRARY_ERROR.into()),
        };
        let mut bytes = Vec::new();
        let limit = MAX_BYTES * 27;
        file.take((limit + 1) as u64)
            .read_to_end(&mut bytes)
            .map_err(|_| LIBRARY_ERROR)?;
        if bytes.len() > limit {
            return Err(LIBRARY_ERROR.into());
        }
        let result: Self = serde_json::from_slice(&bytes).map_err(|_| LIBRARY_ERROR)?;
        if result.profiles.len() > 16
            || result.backups.len() > 10
            || result.profiles.keys().any(|s| !valid_name(s))
        {
            return Err(LIBRARY_ERROR.into());
        }
        Ok(result)
    }

    fn list(&self) -> Value {
        json!({"profiles":self.profiles.keys().collect::<Vec<_>>(),
            "backups":self.backups.keys().rev().collect::<Vec<_>>()})
    }

    fn save(&self, path: &Path) -> Result<(), Value> {
        let tmp = path.with_extension("json.tmp");
        let bytes = serde_json::to_vec(self).map_err(|_| WRITE_ERROR)?;
        let mut file = File::create_new(&tmp).map_err(|_| WRITE_ERROR)?;
        let result = file.write_all(&bytes).and_then(|_| file.sync_all());
        drop(file);
        if result.and_then(|_| fs::rename(&tmp, path)).is_err() {
            let _ = fs::remove_file(&tmp);
            return Err(WRITE_ERROR.into());
        }
        Ok(())
    }

    fn get(&self, source: Source) -> Result<Snapshot, Value> {
        match source {
            Source::File { text } if text.len() <= MAX_BYTES => {
                serde_json::from_str(&text).map_err(|_| INVALID.into())
            }
            Source::File { .. } => Err(INVALID.into()),
            Source::Profile { name } => self
                .profiles
                .get(&name)
                .cloned()
                .ok_or_else(|| MISSING.into()),
            Source::Backup { time } => self
                .backups
                .get(&time)
                .cloned()
                .ok_or_else(|| MISSING.into()),
        }
    }

    fn put(&mut self, name: String, snapshot: Snapshot) -> Result<(), Value> {
        if self.profiles.len() >= 16
            || !valid_name(&name)
            || self
                .profiles
                .keys()
                .any(|k| k.to_lowercase() == name.to_lowercase())
        {
            return Err("Choose a unique name. Up to 16 profiles are supported.".into());
        }
        self.profiles.insert(name, snapshot);
        Ok(())
    }

    fn backup(&mut self, snapshot: Snapshot) -> u64 {
        let time = now().max(
            self.backups
                .keys()
                .next_back()
                .copied()
                .unwrap_or(0)
                .saturating_add(1),
        );
        self.backups.insert(time, snapshot);
        if self.backups.len() > 10 {
            self.backups.pop_first();
        }
        time
    }

    fn apply(
        &mut self,
        path: &Path,
        snapshot: Snapshot,
        write: impl FnOnce() -> Result<(), Value>,
    ) -> Result<(), Value> {
        let previous = self.backups.clone();
        self.backup(snapshot);
        self.save(path)?;
        if let Err(error) = write() {
            self.backups = previous;
            self.save(path)?;
            return Err(error);
        }
        Ok(())
    }
}

fn export(dir: &Path, snapshot: &Snapshot) -> Result<Value, Value> {
    let name = format!("Mirlo-settings-{}.json", now());
    let path = dir.join(&name);
    let bytes = serde_json::to_vec(snapshot).map_err(|_| INVALID)?;
    let mut file = File::create_new(&path).map_err(|_| "Could not write to Downloads.")?;
    if file
        .write_all(&bytes)
        .and_then(|_| file.sync_all())
        .is_err()
    {
        drop(file);
        let _ = fs::remove_file(path);
        return Err("Could not write to Downloads.".into());
    }
    Ok(json!({"name":name}))
}

#[tauri::command]
pub fn manage_settings(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    request: Request,
) -> Result<Value, Value> {
    let mut current = state.config.lock().map_err(|_| "config lock poisoned")?;
    let path = crate::config::app_data_dir().join("settings-library.json");
    if matches!(request, Request::Export) {
        let dir = app
            .path()
            .download_dir()
            .map_err(|_| "Could not write to Downloads.")?;
        return export(
            &dir,
            &capture(&current, plugins::manifest().as_array().unwrap())?,
        );
    }
    manage(&path, &mut current, request, |current, next| {
        let reload = current.plugins != next.plugins;
        store_config(&app, current, next)?;
        if reload {
            if let Ok(mut session) = state.session.lock() {
                session.reload_pending = true;
            }
        }
        Ok(())
    })
}

fn capture(config: &Config, manifest: &[Value]) -> Result<Snapshot, Value> {
    let snapshot = Snapshot::capture(config, manifest);
    snapshot.validate(manifest)?;
    Ok(snapshot)
}

fn manage(
    path: &Path,
    current: &mut Config,
    request: Request,
    write: impl FnOnce(&mut Config, Config) -> Result<(), Value>,
) -> Result<Value, Value> {
    let entries = plugins::manifest();
    let manifest = entries.as_array().unwrap();
    let snapshot = || capture(current, manifest);
    let mut library = Library::load(path)?;
    match request {
        Request::List => return Ok(library.list()),
        Request::Export => unreachable!(),
        Request::Create { name } => library.put(name, snapshot()?)?,
        Request::Rename { name, new } => {
            let snapshot = library.profiles.remove(&name).ok_or(MISSING)?;
            library.put(new, snapshot)?;
        }
        Request::Update { name } => {
            *library.profiles.get_mut(&name).ok_or(MISSING)? = snapshot()?;
        }
        Request::Delete { source } => match source {
            Source::Profile { name } => {
                library.profiles.remove(&name).ok_or(MISSING)?;
            }
            Source::Backup { time } => {
                library.backups.remove(&time).ok_or(MISSING)?;
            }
            _ => return Err(MISSING.into()),
        },
        Request::Backup => {
            library.backup(snapshot()?);
        }
        Request::Preview { source, categories } => {
            let (_, changes) = library.get(source)?.plan(current, &categories, manifest)?;
            return Ok(changes);
        }
        Request::Apply {
            source,
            categories,
            expected,
        } => {
            let (next, changes) = library.get(source)?.plan(current, &categories, manifest)?;
            if expected != changes || changes == json!([]) {
                return Err("Settings changed. Preview again.".into());
            }
            library.apply(path, snapshot()?, || write(current, next))?;
            return Ok(Value::Null);
        }
    }
    library.save(path)?;
    Ok(library.list())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> Config {
        let mut config=Config::default().patched(json!({
            "language":"es","autostart":true,"pause_lock":true,"tray_title":true,
            "local_shortcuts":{"mute":true,"volumeUp":true},
            "notifications":false,"desktop_shortcuts":{"mute":"Ctrl+F5"},
            "plugins":{
                "precise-volume":{"steps":8,"globalShortcuts":{"volumeUp":"Ctrl+F6"}},
                "user-theme":{"preset":"forest","customCss":"private-css"},
                "sponsorblock":{"enabled":true,"apiURL":"https://example.com/private-path"},
                "equalizer":{"bands":[0,1,2,3,4],"preamp":-2,"profiles":[{"name":"private-name","bands":[0,1,2,3,4],"preamp":0,"bass":false}]}
            }
        })).unwrap().player_patch("precise-volume",json!({"savedVolume":37})).unwrap();
        config.discord_client_id = "private-id".into();
        config.lyric_offsets.insert("private-song".into(), 250);
        config
    }

    fn temp() -> std::path::PathBuf {
        let root = std::env::temp_dir().join(format!(
            "mirlo-archive-{}-{}",
            std::process::id(),
            std::thread::current()
                .name()
                .unwrap()
                .split("::")
                .last()
                .unwrap()
        ));
        fs::create_dir(&root).unwrap();
        root
    }

    #[test]
    fn accessibility_is_portable_without_overwriting_new_fields_from_legacy_files() {
        let manifest = plugins::manifest();
        let manifest = manifest.as_array().unwrap();
        let cfg = Config {
            high_contrast: true,
            settings_scale: 150,
            reduce_motion: true,
            guide_pending: true,
            update_after: 123,
            ..Default::default()
        };
        let mut snap = Snapshot::capture(&cfg, manifest);
        let categories = ["Appearance".to_string()];
        let (next, changes) = snap
            .plan(&Config::default(), &categories, manifest)
            .unwrap();
        assert_eq!(changes.as_array().unwrap().len(), 3);
        assert_eq!(next.settings_scale, 150);
        assert!(!next.guide_pending && next.update_after == 0);
        for k in ["high_contrast", "reduce_motion", "settings_scale"] {
            snap.settings.as_object_mut().unwrap().remove(k);
        }
        assert_eq!(snap.plan(&cfg, &categories, manifest).unwrap().0, cfg);
    }

    #[test]
    fn selective_restore_preserves_runtime_data_and_resets_missing_overrides() {
        let entries = plugins::manifest();
        let manifest = entries.as_array().unwrap();
        let config = fixture();
        let snapshot = Snapshot::capture(&config, manifest);
        let text = serde_json::to_string(&snapshot).unwrap();
        for private in [
            "private-",
            "lyric_offsets",
            "savedVolume",
            "customCss",
            "apiURL",
            "profiles",
            "discord_client_id",
        ] {
            assert!(!text.contains(private));
        }
        let (sound, _) = snapshot
            .plan(&Config::default(), &["Sound".into()], manifest)
            .unwrap();
        assert_eq!(
            sound.local_shortcuts,
            BTreeMap::from([("volumeUp".into(), true)])
        );
        let (next, changes) = snapshot
            .plan(
                &Config::default(),
                &["General".into(), "Sound".into()],
                manifest,
            )
            .unwrap();
        assert_eq!(next.language, "es");
        assert!(next.autostart && !next.tray_title && !next.pause_lock && next.notifications);
        assert_eq!(next.plugins["precise-volume"]["steps"], 8);
        assert_eq!(next.plugins["equalizer"]["preamp"], -2);
        assert!(!next.plugins.contains_key("user-theme"));
        assert!(changes
            .as_array()
            .unwrap()
            .iter()
            .all(|row| matches!(row["category"].as_str(), Some("General" | "Sound"))));
        let empty = Snapshot::capture(&Config::default(), manifest);
        let all = CATEGORY_FIELDS
            .iter()
            .map(|(key, _)| key.to_string())
            .collect::<Vec<_>>();
        let (reset, _) = empty.plan(&config, &all, manifest).unwrap();
        assert_eq!(reset.plugins["precise-volume"], json!({"savedVolume":37}));
        assert_eq!(
            reset.plugins["user-theme"],
            json!({"customCss":"private-css"})
        );
        assert_eq!(
            reset.plugins["sponsorblock"]["apiURL"],
            "https://example.com/private-path"
        );
        assert!(reset.desktop_shortcuts.is_empty());
        assert_eq!(reset.lyric_offsets, config.lyric_offsets);
        let (restored, _) = snapshot.plan(&reset, &all, manifest).unwrap();
        assert_eq!(restored, config);
        let (_, empty_diff) = snapshot.plan(&config, &all, manifest).unwrap();
        assert_eq!(empty_diff, json!([]));
    }

    #[test]
    fn imports_reject_private_unknown_oversized_and_conflicting_data() {
        let entries = plugins::manifest();
        let manifest = entries.as_array().unwrap();
        let config = Config::default();
        let snap = Snapshot::capture(&config, manifest);
        for mutation in [
            json!({"plugins":{"user-theme":{"customCss":"*{}"}}}),
            json!({"plugins":{"sponsorblock":{"apiURL":"https://example.org"}}}),
            json!({"plugins":{"precise-volume":{"steps":200}}}),
            json!({"cookies":[]}),
            json!({"autostart":"true"}),
            json!({"desktop_shortcuts":{"mute":"Ctrl+Alt+Space"}}),
            json!({"desktop_shortcuts":{"mute":"??"}}),
        ] {
            let mut input = snap.clone();
            input
                .settings
                .as_object_mut()
                .unwrap()
                .extend(mutation.as_object().unwrap().clone());
            assert!(input.validate(manifest).is_err(), "{mutation}");
        }
        for groups in [
            vec![],
            vec!["General".into(), "General".into()],
            vec!["Other".into()],
        ] {
            assert!(snap.plan(&config, &groups, manifest).is_err());
        }
        let mut wrong = snap.clone();
        wrong.format = "mirlo-settings-2".into();
        assert!(wrong.validate(manifest).is_err());
        wrong = snap;
        wrong.settings.as_object_mut().unwrap().remove("autostart");
        assert!(wrong.validate(manifest).is_err());
        for text in ["{".into(), " ".repeat(MAX_BYTES + 1)] {
            assert!(Library::default().get(Source::File { text }).is_err());
        }
    }

    #[test]
    fn preview_is_read_only_and_restore_checks_for_stale_changes() {
        let root = temp();
        let path = root.join("settings-library.json");
        let mut current = Config::default();
        let run = |cfg: &mut Config, request: Value| {
            manage(
                &path,
                cfg,
                serde_json::from_value(request).unwrap(),
                |cfg, next| {
                    *cfg = next;
                    Ok(())
                },
            )
        };
        run(&mut current, json!({"action":"create","name":"Work"})).unwrap();
        run(
            &mut current,
            json!({"action":"rename","name":"Work","new":"Office"}),
        )
        .unwrap();
        assert!(run(&mut current, json!({"action":"create","name":"office"})).is_err());
        current.tray_title = true;
        let source = json!({"kind":"profile","name":"Office"});
        let preview = json!({"action":"preview","source":source,"categories":["Appearance"]});
        let expected = run(&mut current, preview.clone()).unwrap();
        assert_eq!(
            expected,
            json!([{"category":"Appearance","path":"tray_title","before":true,"after":false}])
        );
        assert!(current.tray_title && Library::load(&path).unwrap().backups.is_empty());
        let apply = json!({"action":"apply","source":source,"categories":["Appearance"],"expected":expected});
        current.minimize_to_tray = true;
        assert!(run(&mut current, apply.clone()).is_err());
        assert!(current.tray_title && Library::load(&path).unwrap().backups.is_empty());
        current.minimize_to_tray = false;
        current.pause_lock = true;
        run(&mut current, apply).unwrap();
        assert!(!current.tray_title && current.pause_lock);
        let time = run(&mut current, json!({"action":"list"})).unwrap()["backups"][0].clone();
        let mut restore = json!({"action":"preview","source":{"kind":"backup","time":time},"categories":["Appearance"]});
        let changes = run(&mut current, restore.clone()).unwrap();
        restore["action"] = json!("apply");
        restore["expected"] = changes;
        run(&mut current, restore).unwrap();
        assert!(current.tray_title && current.pause_lock);
        run(&mut current, json!({"action":"update","name":"Office"})).unwrap();
        assert_eq!(run(&mut current, preview).unwrap(), json!([]));
        run(&mut current, json!({"action":"delete","source":source})).unwrap();
        assert!(Library::load(&path).unwrap().profiles.is_empty());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn profiles_exports_and_backups_survive_reopen_and_rotation() {
        let root = temp();
        let path = root.join("settings-library.json");
        let entries = plugins::manifest();
        let snap = Snapshot::capture(&fixture(), entries.as_array().unwrap());
        let name = export(&root, &snap).unwrap();
        let text = fs::read_to_string(root.join(name["name"].as_str().unwrap())).unwrap();
        let mut library = Library::load(&path).unwrap();
        assert_eq!(library.get(Source::File { text }).unwrap(), snap);
        for name in ["", "  ", " x", "a\nb", &"a".repeat(41)] {
            assert!(library.put(name.into(), snap.clone()).is_err());
        }
        library.put("Home".into(), snap.clone()).unwrap();
        assert!(library.put("HOME".into(), snap.clone()).is_err());
        for n in 1..16 {
            library.put(n.to_string(), snap.clone()).unwrap();
        }
        assert!(library.put("extra".into(), snap.clone()).is_err());
        let first = library.backup(snap.clone());
        for _ in 0..10 {
            library.backup(snap.clone());
        }
        library.save(&path).unwrap();
        let mut loaded = Library::load(&path).unwrap();
        assert_eq!(
            loaded
                .get(Source::Profile {
                    name: "Home".into()
                })
                .unwrap(),
            snap
        );
        assert_eq!(loaded.backups.len(), 10);
        assert!(!loaded.backups.contains_key(&first));
        let previous = loaded.list();
        assert!(loaded
            .apply(&path, snap.clone(), || Err("failed".into()))
            .is_err());
        assert_eq!(Library::load(&path).unwrap().list(), previous);
        loaded
            .apply(&path, snap.clone(), || {
                assert_ne!(Library::load(&path).unwrap().list(), previous);
                Ok(())
            })
            .unwrap();
        fs::write(path.with_extension("json.tmp"), "busy").unwrap();
        assert!(loaded
            .apply(&path, snap, || panic!("must not apply without backup"))
            .is_err());
        fs::write(&path, "broken").unwrap();
        assert!(Library::load(&path).is_err());
        fs::remove_dir_all(root).unwrap();
    }
}
