//! Process-only modes, privacy-safe diagnostics and tray state.
use crate::{config::Config, data_root, locale, plugins, AppState};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use tauri::{menu::MenuItem, AppHandle, Manager};

#[derive(Default)]
pub struct Session {
    pub discreet: bool,
    pub safe: bool,
    pub failed_keys: Vec<&'static str>,
    pub reload_pending: bool,
    failed_plugins: BTreeSet<&'static str>,
    failures: BTreeMap<&'static str, u16>,
    codecs: Option<[bool; 4]>,
}

impl Session {
    pub fn new(safe: bool) -> Self {
        Self {
            safe,
            ..Self::default()
        }
    }

    pub fn report(&mut self, kind: &str, data: &Value) {
        match kind {
            "bridge-ready" => {
                self.failed_plugins.clear();
                self.codecs = data
                    .get("caps")
                    .filter(|v| v["ms"].is_boolean())
                    .map(|v| ["ms", "aac", "opus", "h264"].map(|key| v[key] == true));
            }
            "plugin-failed" => {
                if let Some(plugin) = plugins::PLUGINS.iter().find(|p| data["id"] == p.id) {
                    self.failed_plugins.insert(plugin.id);
                    let count = self.failures.entry(plugin.id).or_default();
                    *count = count.saturating_add(1);
                }
            }
            "plugins-ready" if !self.safe => {
                self.reload_pending = false;
            }
            _ => {}
        }
    }

    pub fn diagnostics(&self, shortcuts: usize) -> Value {
        // Only constants, booleans, counts and known action/plugin names cross
        // this boundary. Never include a URL, raw exception, key or media data.
        json!({
            "version": env!("CARGO_PKG_VERSION"),
            "installation": installation(),
            "engine": if cfg!(windows) {"WebView2"} else {"WebKitGTK"},
            "display": display(),
            "sandboxFallback": sandbox_fallback(),
            "codecs": self.codecs,
            "shortcuts": shortcuts.saturating_sub(self.failed_keys.len()),
            "failedKeys": self.failed_keys,
            "failedPlugins": self.failed_plugins,
            "failureCounts": self.failures,
        })
    }
}

pub fn sandbox_fallback() -> bool {
    cfg!(target_os = "linux")
        && std::env::var("WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS").as_deref() == Ok("1")
}

fn display() -> &'static str {
    if cfg!(windows) {
        return "Windows";
    }
    if std::env::var_os("WAYLAND_DISPLAY").is_some()
        || std::env::var("XDG_SESSION_TYPE").as_deref() == Ok("wayland")
    {
        "Wayland"
    } else if std::env::var_os("DISPLAY").is_some() {
        "X11"
    } else {
        "Unknown"
    }
}

fn installation() -> &'static str {
    use tauri::utils::config::BundleType;
    if data_root::is_portable() {
        return "Portable";
    }
    match tauri::utils::platform::bundle_type() {
        Some(BundleType::AppImage) => "AppImage",
        Some(BundleType::Deb) => "deb",
        Some(BundleType::Nsis) => "NSIS",
        Some(BundleType::Msi) => "MSI",
        _ if cfg!(debug_assertions) => "Debug",
        _ => "Other",
    }
}

pub fn resume(
    config: &Config,
    saved: Option<crate::playback::PlaybackState>,
) -> Option<crate::playback::PlaybackState> {
    saved.filter(|_| config.resume_playback).map(|mut s| {
        s.paused |= config.resume_paused;
        s.limit(config.restore_context, config.restore_section);
        s
    })
}

pub fn timing(
    config: &mut Config,
    current: Option<&Value>,
    id: &str,
    offset: Option<i32>,
    discreet: bool,
) -> Result<i32, String> {
    if id.is_empty()
        || id.len() > 64
        || !id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
        || discreet
        || !current.is_some_and(|s| s["videoId"] == id && s["isAd"] != true)
    {
        return Err("No matching active track.".into());
    }
    if let Some(ms) = offset {
        if !(-30_000..=30_000).contains(&ms) || ms % 250 != 0 {
            return Err("Invalid timing adjustment.".into());
        }
        if ms == 0 {
            config.lyric_offsets.remove(id);
        } else {
            if config.lyric_offsets.len() >= 1000 && !config.lyric_offsets.contains_key(id) {
                return Err("Timing storage is full.".into());
            }
            config.lyric_offsets.insert(id.into(), ms);
        }
    }
    Ok(*config.lyric_offsets.get(id).unwrap_or(&0))
}

pub struct TrayStatus {
    pub quick: crate::quick_settings::Controls,
    pub playback: MenuItem<tauri::Wry>,
    pub timer: MenuItem<tauri::Wry>,
    pub extend: MenuItem<tauri::Wry>,
    pub recovery: MenuItem<tauri::Wry>,
    pub updates: std::sync::Mutex<TrayUpdates>,
}

#[derive(Default)]
pub struct TrayUpdates {
    applied: Option<TrayLabels>,
    pending: Option<TrayLabels>,
}

impl TrayUpdates {
    // A queued title can become private before the UI thread runs. Always
    // replace the pending labels, even when returning to the applied state.
    fn queue(&mut self, next: TrayLabels) -> bool {
        if self.pending.is_none() && self.applied.as_ref() == Some(&next) {
            return false;
        }
        self.pending.replace(next).is_none()
    }
}

#[derive(PartialEq)]
struct TrayLabels {
    quick: crate::quick_settings::Labels,
    playback: String,
    recovery: &'static str,
    timer: (String, bool),
    extend: bool,
}

pub fn action(id: &str) -> Option<&'static str> {
    match id {
        "previous" => Some("window.__mirlo?.player.previous()"),
        "play-pause" => Some("window.__mirlo?.player.playPause()"),
        "next" => Some("window.__mirlo?.player.next()"),
        _ => None,
    }
}

fn playback_label(es: bool, show_title: bool, current: Option<&Value>) -> String {
    let playing = current.is_some_and(|v| v["paused"] == false && v["ended"] != true);
    let action = match (es, playing) {
        (true, true) => "Pausar",
        (true, false) => "Reproducir",
        (false, true) => "Pause",
        (false, false) => "Play",
    };
    if let Some(title) = current
        .filter(|v| show_title && v["isAd"] != true)
        .and_then(|v| v["title"].as_str())
        .filter(|s| !s.is_empty())
    {
        let text = title
            .chars()
            .filter(|c| !c.is_control())
            .take(54)
            .collect::<String>()
            .replace('&', "&&");
        format!("{action} · {text}")
    } else {
        action.into()
    }
}

fn timer_label(es: bool, snapshot: &Value, now: u64) -> (String, bool) {
    let cancel = if es {
        "Cancelar temporizador"
    } else {
        "Cancel timer"
    };
    match snapshot["mode"].as_str() {
        Some("minutes") => {
            let seconds = snapshot["endsAt"]
                .as_u64()
                .unwrap_or(now)
                .saturating_sub(now)
                .div_ceil(1000);
            (
                format!("{cancel} · {}:{:02}", seconds / 60, seconds % 60),
                true,
            )
        }
        Some("track") => (
            format!(
                "{cancel} · {}",
                if es {
                    "Fin de canción"
                } else {
                    "End of track"
                }
            ),
            true,
        ),
        Some("expired") => (cancel.into(), true),
        _ => (
            (if es {
                "Sin temporizador"
            } else {
                "No timer running"
            })
            .into(),
            false,
        ),
    }
}

fn can_extend(timer: &Value, now: u64) -> bool {
    timer["mode"] == "minutes"
        && timer["endsAt"]
            .as_u64()
            .is_some_and(|at| at > now && at - now <= 1430 * 60_000)
}

pub fn refresh_tray(app: &AppHandle) {
    let Some(tray) = app.try_state::<TrayStatus>() else {
        return;
    };
    let state = app.state::<AppState>();
    let es = locale::settings_language() == "es";
    let Ok((title, savings)) = state
        .config
        .lock()
        .map(|c| (c.tray_title, c.reduce_background_usage))
    else {
        return;
    };
    let (discreet, safe) = state
        .session
        .lock()
        .map(|s| (s.discreet, s.safe))
        .unwrap_or((true, true));
    let playback = match state.player.lock() {
        Ok(player) => playback_label(es, title && !discreet, player.current.as_ref()),
        Err(_) => return,
    };
    let recovery = match (es, safe) {
        (true, false) => "Recargar sin extensiones",
        (true, true) => "Volver a activar extensiones",
        (false, false) => "Reload without extensions",
        (false, true) => "Re-enable extensions",
    };
    let snapshot = state
        .sleep_timer
        .lock()
        .map(|t| t.snapshot())
        .unwrap_or_default();
    let now = crate::sleep_timer::now_ms();
    let labels = TrayLabels {
        extend: can_extend(&snapshot, now),
        quick: crate::quick_settings::labels(es, savings, discreet),
        playback,
        recovery,
        timer: timer_label(es, &snapshot, now),
    };
    // Native menu getters also require a round trip to the UI thread. Avoid
    // polling them while idle, and never hold a lock across a menu call.
    if !tray
        .updates
        .lock()
        .is_ok_and(|mut updates| updates.queue(labels))
    {
        return;
    }
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let tray = handle.state::<TrayStatus>();
        let Some((labels, previous)) = tray.updates.lock().ok().and_then(|mut updates| {
            let labels = updates.pending.take()?;
            Some((labels, updates.applied.take()))
        }) else {
            return;
        };
        let old = previous.as_ref();
        if tray
            .quick
            .refresh(old.map(|p| &p.quick), &labels.quick)
            .is_err()
        {
            return;
        }
        if old.map(|p| &p.playback) != Some(&labels.playback)
            && tray.playback.set_text(&labels.playback).is_err()
        {
            return;
        }
        if old.map(|p| p.recovery) != Some(labels.recovery)
            && tray.recovery.set_text(labels.recovery).is_err()
        {
            return;
        }
        if old.map(|p| p.extend) != Some(labels.extend)
            && tray.extend.set_enabled(labels.extend).is_err()
        {
            return;
        }
        if old.map(|p| &p.timer.0) != Some(&labels.timer.0)
            && tray.timer.set_text(&labels.timer.0).is_err()
        {
            return;
        }
        if old.map(|p| p.timer.1) != Some(labels.timer.1)
            && tray.timer.set_enabled(labels.timer.1).is_err()
        {
            return;
        }
        if let Ok(mut updates) = tray.updates.lock() {
            updates.applied = Some(labels);
        };
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn tray_controls_only_show_titles_by_choice_and_timer_is_cancelable() {
        let playing = json!({"paused":false,"title":"My track"});
        assert_eq!(playback_label(true, false, Some(&playing)), "Pausar");
        assert!(playback_label(false, true, Some(&playing)).contains("My track"));
        assert!(
            !playback_label(false, true, Some(&json!({"isAd":true,"title":"Ad"}))).contains("Ad")
        );
        for id in ["previous", "play-pause", "next"] {
            assert!(action(id).is_some());
        }
        assert!(action("unknown").is_none());
        assert_eq!(
            timer_label(false, &json!({"mode":"minutes","endsAt":61999}), 1000),
            ("Cancel timer · 1:01".into(), true)
        );
        assert!(!timer_label(true, &json!({"mode":"off"}), 0).1);
    }
    #[test]
    fn extension_is_only_available_for_eligible_deadlines() {
        let timer = json!({"mode":"minutes","endsAt":1440*60000});
        assert!(!can_extend(&timer, 0));
        assert!(can_extend(&timer, 600000));
        assert!(!can_extend(&timer, 1440 * 60000));
        assert!(!can_extend(&json!({"mode":"track"}), 0));
    }

    #[test]
    fn discreet_mode_supersedes_queued_titles_before_the_menu_updates() {
        let labels = |discreet| TrayLabels {
            quick: crate::quick_settings::labels(false, true, discreet),
            playback: playback_label(false, !discreet, Some(&json!({"title":"Private"}))),
            recovery: "Reload",
            timer: ("Cancel".into(), false),
            extend: false,
        };
        let mut updates = TrayUpdates {
            applied: Some(labels(true)),
            pending: None,
        };
        assert!(!updates.queue(labels(true)));
        assert!(updates.queue(labels(false)));
        assert!(updates
            .pending
            .as_ref()
            .unwrap()
            .playback
            .contains("Private"));
        assert!(!updates.queue(labels(true)));
        assert!(!updates.pending.unwrap().playback.contains("Private"));
    }

    #[test]
    fn recovery_reload_keeps_pending_edits_until_extensions_run() {
        let mut session = Session::new(true);
        session.reload_pending = true;
        session.report("bridge-ready", &json!({}));
        session.report("plugins-ready", &json!({}));
        assert!(session.reload_pending);
        session.safe = false;
        session.report("plugins-ready", &json!({}));
        assert!(!session.reload_pending);
    }

    #[test]
    fn diagnostics_ignore_untrusted_strings_and_reset_each_load() {
        let mut s = Session::default();
        s.report(
            "bridge-ready",
            &json!({"caps":{"aac":true,"ms":true,"other":"secret"},"url":"secret"}),
        );
        s.report("plugin-failed", &json!({"id":"secret"}));
        s.report("plugin-failed", &json!({"id":"equalizer","error":"secret"}));
        let summary = s.diagnostics(3);
        assert!(!summary.to_string().contains("secret"));
        assert_eq!(summary["failedPlugins"], json!(["equalizer"]));
        s.report("bridge-ready", &json!({}));
        assert_eq!(s.diagnostics(0)["failedPlugins"], json!([]));
        s.report("plugin-failed", &json!({"id":"equalizer"}));
        assert_eq!(s.diagnostics(0)["failureCounts"], json!({"equalizer":2}));
        s.failures.insert("equalizer", u16::MAX);
        s.report("plugin-failed", &json!({"id":"equalizer"}));
        assert_eq!(s.failures["equalizer"], u16::MAX);
    }
    #[test]
    fn timing_is_bounded_per_current_song_and_disabled_in_discreet_sessions() {
        let mut cfg = Config::default();
        let song = json!({"videoId":"song"});
        for (id, ms, private) in [
            ("other", 250, false),
            ("song", 1, false),
            ("song", 30250, false),
            ("song", 250, true),
        ] {
            assert!(timing(&mut cfg, Some(&song), id, Some(ms), private).is_err());
        }
        assert!(cfg.lyric_offsets.is_empty());
        assert_eq!(
            timing(&mut cfg, Some(&song), "song", Some(-500), false).unwrap(),
            -500
        );
        assert_eq!(
            timing(&mut cfg, Some(&song), "song", None, false).unwrap(),
            -500
        );
        timing(&mut cfg, Some(&song), "song", Some(0), false).unwrap();
        assert!(cfg.lyric_offsets.is_empty());
    }
    #[test]
    fn restore_modes_keep_existing_preferences() {
        let saved = Some(crate::playback::PlaybackState {
            video_id: "song".into(),
            paused: false,
            title: None,
            section: None,
            context: None,
            position: 23.,
        });
        let mut cfg = Config::default();
        assert!(!resume(&cfg, saved.clone()).unwrap().paused);
        cfg.resume_paused = true;
        assert!(resume(&cfg, saved.clone()).unwrap().paused);
        cfg.resume_playback = false;
        assert!(resume(&cfg, saved).is_none());
    }
}
