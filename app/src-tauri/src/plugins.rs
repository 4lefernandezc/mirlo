//! Renderer plugin sources.
//!
//! Each plugin is a plain JS file under `app/src-tauri/plugins/`. The files are
//! compiled into the injected bridge in this exact order: a plugin may rely on
//! the host (`window.__MIRLO_PLUGINS__`) but must not assume another plugin
//! ran first.
//!
//! Ported from pear-desktop v3.11.0 (MIT, see THIRD_PARTY_NOTICES.md and the
//! attribution header in each file).

pub struct PluginSource {
    pub id: &'static str,
    pub source: &'static str,
}

pub const PLUGINS: &[PluginSource] = &[
    PluginSource {
        id: "blur-nav-bar",
        source: include_str!("../plugins/blur-nav-bar.js"),
    },
    PluginSource {
        id: "compact-sidebar",
        source: include_str!("../plugins/compact-sidebar.js"),
    },
    PluginSource {
        id: "album-color-theme",
        source: include_str!("../plugins/album-color-theme.js"),
    },
    PluginSource {
        id: "video-toggle",
        source: include_str!("../plugins/video-toggle.js"),
    },
    PluginSource {
        id: "unobtrusive-player",
        source: include_str!("../plugins/unobtrusive-player.js"),
    },
    PluginSource {
        id: "disable-autoplay",
        source: include_str!("../plugins/disable-autoplay.js"),
    },
    PluginSource {
        id: "exponential-volume",
        source: include_str!("../plugins/exponential-volume.js"),
    },
    PluginSource {
        id: "playback-speed",
        source: include_str!("../plugins/playback-speed.js"),
    },
    PluginSource {
        id: "skip-silences",
        source: include_str!("../plugins/skip-silences.js"),
    },
    PluginSource {
        id: "equalizer",
        source: include_str!("../plugins/equalizer.js"),
    },
    PluginSource {
        id: "precise-volume",
        source: include_str!("../plugins/precise-volume.js"),
    },
    PluginSource {
        id: "skip-disliked-songs",
        source: include_str!("../plugins/skip-disliked-songs.js"),
    },
    PluginSource {
        id: "captions-selector",
        source: include_str!("../plugins/captions-selector.js"),
    },
    PluginSource {
        id: "quality-changer",
        source: include_str!("../plugins/quality-changer.js"),
    },
    PluginSource {
        id: "navigation",
        source: include_str!("../plugins/navigation.js"),
    },
    PluginSource {
        id: "sponsorblock",
        source: include_str!("../plugins/sponsorblock.js"),
    },
    PluginSource {
        id: "album-actions",
        source: include_str!("../plugins/album-actions.js"),
    },
    PluginSource {
        id: "synced-lyrics",
        source: include_str!("../plugins/synced-lyrics.js"),
    },
    PluginSource {
        id: "user-theme",
        source: include_str!("../plugins/user-theme.js"),
    },
    PluginSource {
        id: "settings-button",
        source: include_str!("../plugins/settings-button.js"),
    },
];

/// Development-only source override: when `MIRLO_DEV_SRC` points at
/// `app/src-tauri`, renderer sources are read from disk so edits apply on a
/// app restart instead of a Rust rebuild. Reload player reuses the script
/// already attached to the window. Unset in release and CI.
pub fn dev_read(rel: &str) -> Option<String> {
    let root = std::env::var("MIRLO_DEV_SRC").ok()?;
    std::fs::read_to_string(std::path::Path::new(&root).join(rel)).ok()
}

/// All plugin sources concatenated in registration order, each with a
/// `/* mirlo-plugin: <id> */` marker so the injected script stays traceable.
pub fn combined_script() -> String {
    use std::fmt::Write;
    // A reload uses the same initialization script but reads the current
    // preferences. Keep disabled bodies in closures until first activation.
    let defaults = manifest();
    let mut script = String::new();
    for (plugin, meta) in PLUGINS.iter().zip(defaults.as_array().unwrap()) {
        let id = plugin.id;
        let enabled = meta["enabled"].as_bool().unwrap_or(false);
        let source = dev_read(&format!("plugins/{id}.js"));
        let source = source.as_deref().unwrap_or(plugin.source);
        writeln!(script, "window.__MIRLO_PLUGINS__.define('{id}', {enabled}, () => {{\n/* mirlo-plugin: {id} */\n{source}\n}});").unwrap();
    }
    script
}

/// UI metadata for the settings window (names, descriptions and editable
/// option paths). The runtime source of truth for option *defaults* is the
/// plugin JS (`defaults` in each register call); the values here only prefill
/// the UI, including `enabled` for plugins whose config has no explicit
/// toggle yet. `always` plugins have no toggle. `options[].path` addresses
/// nested config values. `manifest_ids_match_plugin_sources` keeps this list
/// in sync with PLUGINS.
pub fn manifest() -> serde_json::Value {
    use serde_json::json;

    json!([
        {
            "id": "blur-nav-bar",
            "category": "Appearance", "platform": "all", "reloadNeeded": true,
            "name": "Blur nav bar",
            "description": "Blurs the navigation bar background (glass effect).",
            "enabled": false,
        },
        {
            "id": "compact-sidebar",
            "category": "Appearance", "platform": "all", "reloadNeeded": true,
            "name": "Compact sidebar",
            "description": "Switches the guide to the compact (icon-only) sidebar.",
            "enabled": true,
        },
        {
            "id": "album-color-theme",
            "category": "Appearance", "platform": "all", "reloadNeeded": true,
            "name": "Album color theme",
            "description": "Tints the interface with the colors of the current album art.",
            "enabled": false,
            "options": [
                { "path": ["ratio"], "type": "number", "label": "Color mix (0–1)", "min": 0, "max": 1, "step": 0.1, "default": 0.5 },
            ],
        },
        {
            "id": "video-toggle",
            "category": "Playback", "platform": "all", "reloadNeeded": true,
            "name": "Video toggle",
            "description": "Song/video switch button for tracks that have a music video.",
            "enabled": true,
            "options": [
                { "path": ["mode"], "type": "select", "label": "Mode", "choices": ["custom", "native", "disabled"], "default": "native" },
                { "path": ["align"], "type": "select", "label": "Button alignment", "choices": ["left", "middle", "right"], "default": "left" },
                { "path": ["forceHide"], "type": "boolean", "label": "Force hide the video player", "default": false },
                { "path": ["hideVideo"], "type": "boolean", "label": "Prefer audio when available", "default": true },
            ],
        },
        {
            "id": "unobtrusive-player",
            "category": "Appearance", "platform": "all", "reloadNeeded": true,
            "name": "Unobtrusive player",
            "description": "Hides the player page while browsing; reopens it when a song starts.",
            "enabled": false,
        },
        {
            "id": "disable-autoplay",
            "category": "Playback", "platform": "all", "reloadNeeded": true,
            "name": "Disable autoplay",
            "description": "Pauses playback when a new track loads.",
            "enabled": true,
            "options": [
                { "path": ["applyOnce"], "type": "boolean", "label": "Only apply on the first track", "default": false },
                { "path": ["pauseOnStart"], "type": "boolean", "label": "Pause on first load", "default": true },
            ],
        },
        {
            "id": "exponential-volume",
            "category": "Sound", "platform": "all", "reloadNeeded": true,
            "name": "Exponential volume",
            "description": "PulseAudio-style volume curve for finer control at low levels.",
            "enabled": false,
        },
        {
            "id": "playback-speed",
            "category": "Sound", "platform": "all", "reloadNeeded": true,
            "name": "Playback speed",
            "description": "Adds a speed slider to the song menu (0.07×–16×).",
            "enabled": false,
        },
        {
            "id": "skip-silences",
            "category": "Sound", "platform": "all", "reloadNeeded": true,
            "name": "Skip silences",
            "description": "Skips silent parts of a track (analyser-based).",
            "enabled": false,
            "options": [
                { "path": ["onlySkipBeginning"], "type": "boolean", "label": "Only skip before playback starts", "default": false },
            ],
        },
        {
            "id": "equalizer",
            "category": "Sound", "platform": "all", "reloadNeeded": true,
            "name": "Equalizer",
            "description": "Five bands and local profiles. Enable and reload once to hear edits as you make them.",
            "enabled": false,
            "options": [
                { "apply": "live", "path": ["presets", "bass-booster"], "type": "boolean", "label": "Bass booster preset (+12 dB low shelf)", "default": false },
            ],
        },
        {
            "id": "precise-volume",
            "category": "Sound", "platform": "all", "reloadNeeded": true,
            "name": "Precise volume",
            "description": "Volume HUD, precise steps, wheel/arrow shortcuts and global volume hotkeys.",
            "enabled": true,
            "options": [
                { "path": ["steps"], "type": "number", "label": "Step size (%)", "min": 1, "max": 100, "step": 1, "default": 1 },
                { "path": ["arrowsShortcut"], "type": "boolean", "label": "ArrowUp/ArrowDown shortcuts", "default": true },
                { "apply": "restart", "path": ["globalShortcuts", "volumeUp"], "type": "string", "label": "Global volume up (accelerator, empty = off)", "default": "" },
                { "apply": "restart", "path": ["globalShortcuts", "volumeDown"], "type": "string", "label": "Global volume down (accelerator, empty = off)", "default": "" },
            ],
        },
        {
            "id": "skip-disliked-songs",
            "category": "Playback", "platform": "all", "reloadNeeded": true,
            "name": "Skip disliked songs",
            "description": "Skips to the next track when the current one is disliked.",
            "enabled": false,
        },
        {
            "id": "captions-selector",
            "category": "Playback", "platform": "all", "reloadNeeded": true,
            "name": "Captions selector",
            "description": "Subtitles button to pick a caption track, with optional autoload of the last language.",
            "enabled": true,
            "options": [
                { "path": ["disableCaptions"], "type": "boolean", "label": "Disable captions entirely", "default": false },
                { "path": ["autoload"], "type": "boolean", "label": "Autoload the last used language", "default": false },
            ],
        },
        {
            "id": "quality-changer",
            "category": "Playback", "platform": "all", "reloadNeeded": true,
            "name": "Quality changer",
            "description": "Gear button in the player to pick the streaming quality.",
            "enabled": true,
        },
        {
            "id": "navigation",
            "category": "Appearance", "platform": "all", "reloadNeeded": true,
            "name": "Navigation buttons",
            "description": "Back/forward buttons in the top bar.",
            "enabled": false,
        },
        {
            "id": "sponsorblock",
            "category": "Integrations", "platform": "all", "reloadNeeded": true,
            "name": "SponsorBlock",
            "description": "Skips sponsor segments using the SponsorBlock API (third-party network calls only while enabled).",
            "enabled": false,
            "options": [
                { "path": ["apiURL"], "type": "string", "label": "API base URL", "default": "https://sponsor.ajay.app" },
            ],
        },
        {
            "id": "album-actions",
            "category": "Playback", "platform": "all", "reloadNeeded": true,
            "name": "Album actions",
            "description": "Confirm rating changes for loaded tracks in compatible lists.",
            "enabled": false,
        },
        {
            "id": "synced-lyrics",
            "category": "Playback", "platform": "all", "reloadNeeded": true,
            "name": "Synced lyrics",
            "description": "Lyrics panel with synced highlighting and click-to-seek (LRCLib provider; third-party calls only while enabled).",
            "enabled": true,
            "options": [
                { "path": ["showLyricsEvenIfInexact"], "type": "boolean", "label": "Show approximate matches", "default": false },
                { "path": ["onDemand"], "type": "boolean", "label": "Look up lyrics only when the Mirlo panel is open", "default": false },
                { "path": ["fontSize"], "type": "number", "label": "Lyrics size (px)", "min": 12, "max": 36, "step": 1, "default": 16 },
            ],
        },
        {
            "id": "user-theme",
            "category": "Appearance", "platform": "all", "reloadNeeded": true,
            "name": "Custom theme",
            "description": "Preview the appearance here. Reload the player to apply changes.",
            "enabled": true,
            "always": true,
            "options": [
                { "path": ["preset"], "type": "select", "label": "Palette", "choices": ["native", "light", "dark", "midnight", "amoled", "warm", "forest"], "default": "native" },
                { "path": ["useAccent"], "type": "boolean", "label": "Custom accent", "default": false },
                { "path": ["accent"], "type": "string", "label": "Accent color", "default": "#f5a524" },
                { "path": ["radius"], "type": "number", "label": "Corner radius (px, −1 = original)", "min": -1, "max": 32, "step": 1, "default": -1 },
                { "path": ["transparency"], "type": "number", "label": "Bar transparency (%)", "min": 0, "max": 80, "step": 1, "default": 0 },
                { "path": ["blur"], "type": "number", "label": "Backdrop blur (px)", "min": 0, "max": 24, "step": 1, "default": 0 },
                { "path": ["textScale"], "type": "number", "label": "Text size (%)", "min": 80, "max": 130, "step": 5, "default": 100 },
                { "path": ["density"], "type": "select", "label": "Interface density", "choices": ["standard","compact","spacious"], "default": "standard" },
                { "path": ["hideRecommendations"], "type": "boolean", "label": "Hide home recommendation carousels", "default": false },
                { "path": ["hidePromotions"], "type": "boolean", "label": "Hide promotional banners", "default": false },
                { "path": ["hideExplore"], "type": "boolean", "label": "Hide Explore shortcut", "default": false },
                { "path": ["hideSamples"], "type": "boolean", "label": "Hide Samples shortcut", "default": false },
                { "path": ["hideCast"], "type": "boolean", "label": "Hide Cast button", "default": false },
                { "path": ["hideRatings"], "type": "boolean", "label": "Hide player rating buttons", "default": false },
                { "path": ["hideRelated"], "type": "boolean", "label": "Hide Related tab", "default": false },
                { "path": ["hideGuide"], "type": "boolean", "label": "Hide side navigation", "default": false },
                { "path": ["customCss"], "type": "textarea", "label": "Custom CSS (appended after the palette)", "rows": 8, "default": "" },
            ],
        },
        {
            "id": "settings-button",
            "category": "Appearance", "platform": "all", "reloadNeeded": true,
            "name": "Settings button",
            "description": "Gear button in the top bar that opens this settings window.",
            "enabled": true,
        },
    ])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_source_registers_its_id() {
        for plugin in PLUGINS {
            let needle = format!("__MIRLO_PLUGINS__.register('{}'", plugin.id);
            assert!(
                plugin.source.contains(&needle),
                "{} does not register itself ({needle})",
                plugin.id
            );
        }
    }

    #[test]
    fn plugin_ids_are_unique() {
        let mut seen = std::collections::BTreeSet::new();
        for plugin in PLUGINS {
            assert!(seen.insert(plugin.id), "duplicate plugin id {}", plugin.id);
        }
    }

    #[test]
    fn manifest_ids_match_plugin_sources() {
        let manifest = manifest();
        let entries = manifest.as_array().expect("manifest is an array");
        let manifest_ids: Vec<&str> = entries
            .iter()
            .map(|entry| entry["id"].as_str().expect("id is a string"))
            .collect();
        let source_ids: Vec<&str> = PLUGINS.iter().map(|plugin| plugin.id).collect();
        assert_eq!(manifest_ids, source_ids, "settings manifest out of sync");
    }

    #[test]
    fn dev_source_override_reads_from_disk() {
        let dir = std::env::temp_dir().join(format!("mirlo-dev-src-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("plugins")).unwrap();
        std::fs::write(dir.join("plugins/blur-nav-bar.js"), "// disk copy").unwrap();
        std::env::set_var("MIRLO_DEV_SRC", &dir);
        let script = combined_script();
        std::env::remove_var("MIRLO_DEV_SRC");
        std::fs::remove_dir_all(&dir).ok();
        assert!(script.contains("/* mirlo-plugin: blur-nav-bar */\n// disk copy"));
        assert!(script.contains(".define('blur-nav-bar', false, () => {"));
        assert!(script.contains(".define('compact-sidebar', true, () => {"));
        assert_eq!(
            script.matches("window.__MIRLO_PLUGINS__.define(").count(),
            PLUGINS.len()
        );
    }
}
