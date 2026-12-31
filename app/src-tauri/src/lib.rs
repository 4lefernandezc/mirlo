//! Mirlo application shell.

// The Settings manifest expands all extension options in a single serde_json macro.
#![recursion_limit = "256"]
//!
//! Owns the main window (which loads the official YouTube Music player), the
//! injected bridge, the settings store, global hotkeys, single-instance
//! behavior and the tray icon. See `docs/architecture.md`.

mod activity;
mod adblock;
mod background;
mod config;
mod data_root;
mod desktop;
#[cfg(target_os = "windows")]
mod dialog;
mod discord;
mod experience;
mod hotkeys;
mod library;
mod locale;
mod logging;
mod media_controls;
mod mpris;
mod notifications;
mod offline;
mod playback;
mod plugins;
mod preferences;
mod quick_settings;
mod session;
mod settings_archive;
mod sleep_timer;
mod startup;
mod storage;
mod updates;
mod window_state;

use std::path::Path;
use std::sync::Mutex;

use config::Config;
use logging::{log_error, log_info};
use serde_json::Value;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

const MAIN_WINDOW: &str = "main";
const SETTINGS_WINDOW: &str = "settings";
const PLAYER_URL: &str = "https://music.youtube.com/";
const BRIDGE_JS: &str = include_str!("bridge.js");

/// Shared shell state managed by Tauri.
struct AppState {
    config: Mutex<Config>,
    library: Mutex<library::Library>,
    startup_language: String,
    session: Mutex<session::Session>,
    startup_bindings: Vec<String>,
    player: Mutex<playback::PlayerState>,
    /// Saved playback to apply once after launch.
    previous_session: Option<playback::PlaybackState>,
    resume_target: Mutex<Option<playback::PlaybackState>>,
    /// When the latest `bridge-ready` arrived (the resume waits for the
    /// page to settle: YouTube Music can reload it during boot).
    bridge_ready_at: Mutex<Option<std::time::Instant>>,
    /// How many times the resume was handed to the page this run (cap so a
    /// broken page cannot loop forever).
    resume_attempts: Mutex<u32>,
    sleep_timer: Mutex<sleep_timer::SleepTimer>,
    background: background::Background,
}

fn main_window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window(MAIN_WINDOW)
}

fn focus_main_window(app: &AppHandle) {
    if let Some(window) = main_window(app) {
        let _ = window.show();
        let _ = window.unminimize();
        app.state::<AppState>().background.hidden(false);
        let _ = window.set_focus();
    }
}

fn toggle_main_window(app: &AppHandle) {
    if let Some(window) = main_window(app) {
        if window.is_visible().unwrap_or(false) {
            if window.hide().is_ok() {
                app.state::<AppState>().background.hidden(true);
            }
        } else {
            focus_main_window(app);
        }
    }
}

pub(crate) fn eval_in_player(app: &AppHandle, js: &str) {
    if let Some(window) = main_window(app) {
        let _ = window.eval(js);
    }
}

/// Whether the player window is the foreground window. tao's `is_focused()`
/// tracks `WM_SETFOCUS` on the top-level window, but the WebView2 child never
/// forwards that message, so the flag stays false; the Win32 check is the
/// truth (GetForegroundWindow returns the top-level root).
fn player_is_focused(app: &AppHandle) -> bool {
    #[cfg(target_os = "windows")]
    {
        if let Some(window) = main_window(app) {
            if let Ok(hwnd) = window.hwnd() {
                return hwnd
                    == unsafe { windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow() };
            }
        }
        false
    }
    #[cfg(not(target_os = "windows"))]
    {
        main_window(app)
            .and_then(|window| window.is_focused().ok())
            .unwrap_or(false)
    }
}

fn create_tray(app: &tauri::App) -> tauri::Result<()> {
    let [settings, check, toggle, quit] = locale::tray_labels(locale::settings_language());
    let settings = MenuItem::with_id(app, "settings", settings, true, None::<&str>)?;
    let check_updates = MenuItem::with_id(app, "check-updates", check, true, None::<&str>)?;
    let toggle = MenuItem::with_id(app, "toggle", toggle, true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", quit, true, None::<&str>)?;
    let es = locale::settings_language() == "es";
    let library = MenuItem::with_id(
        app,
        "library",
        if es { "Mi biblioteca" } else { "My library" },
        true,
        None::<&str>,
    )?;
    let commands = MenuItem::with_id(
        app,
        "action-palette",
        if es {
            "Paleta de comandos"
        } else {
            "Command palette"
        },
        true,
        None::<&str>,
    )?;
    let previous = MenuItem::with_id(
        app,
        "previous",
        if es { "Anterior" } else { "Previous" },
        true,
        None::<&str>,
    )?;
    let playback = MenuItem::with_id(
        app,
        "play-pause",
        if es { "Reproducir" } else { "Play" },
        true,
        None::<&str>,
    )?;
    let next = MenuItem::with_id(
        app,
        "next",
        if es { "Siguiente" } else { "Next" },
        true,
        None::<&str>,
    )?;
    let timer = MenuItem::with_id(
        app,
        "cancel-timer",
        if es {
            "Sin temporizador"
        } else {
            "No timer running"
        },
        false,
        None::<&str>,
    )?;
    let recovery = MenuItem::with_id(
        app,
        "recovery",
        if es {
            "Recargar sin extensiones"
        } else {
            "Reload without extensions"
        },
        true,
        None::<&str>,
    )?;
    let extend = MenuItem::with_id(
        app,
        "action-extend",
        if es { "Añadir 10 min" } else { "Add 10 min" },
        false,
        None::<&str>,
    )?;
    let actions = desktop::menu(app, es)?;
    let (quick_menu, quick) = quick_settings::create(app, es)?;
    let sep = tauri::menu::PredefinedMenuItem::separator(app)?;
    let menu = Menu::with_items(
        app,
        &[
            &previous,
            &playback,
            &next,
            &timer,
            &extend,
            &sep,
            &actions,
            &quick_menu,
            &commands,
            &library,
            &settings,
            &recovery,
            &check_updates,
            &toggle,
            &quit,
        ],
    )?;
    app.manage(session::TrayStatus {
        quick,
        playback,
        timer,
        extend,
        recovery,
        updates: Default::default(),
    });

    let mut builder = TrayIconBuilder::with_id("main-tray")
        .tooltip("Mirlo")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "settings" => open_settings_detached(app),
            "library" => open_settings_page(app, SettingsPage::Library),
            id if id.starts_with("action-") => desktop::run(app, &id[7..]),
            id if id.starts_with("quick-") => quick_settings::handle(app, id),
            "check-updates" => updates::check_now(app),
            "cancel-timer" => {
                let _ = set_sleep_timer(app.clone(), app.state::<AppState>(), "off".into(), None);
            }
            "recovery" => {
                let safe = app.state::<AppState>().session.lock().is_ok_and(|s| s.safe);
                if let Err(e) = change_mode(app, "safeMode", !safe) {
                    log_error!("recovery: {e}");
                }
            }
            id @ ("previous" | "play-pause" | "next") => {
                if let Some(js) = session::action(id) {
                    eval_in_player(app, js);
                }
            }
            "toggle" => toggle_main_window(app),
            "quit" => {
                window_state::persist();
                save_playback(&app.state::<AppState>());
                app.exit(0)
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                toggle_main_window(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    Ok(())
}

fn debug_browser_args() -> Option<String> {
    std::env::var("MIRLO_DEBUG_PORT")
        .ok()
        .filter(|port| port.parse::<u16>().is_ok())
        .map(|port| format!("--remote-debugging-port={port}"))
}

enum SettingsPage {
    Preferences,
    Library,
    Commands,
    Welcome,
    Updates,
}

/// Opens (or focuses) the local settings window served from `ui/`.
/// It shares the WebView2 environment with the player window (same
/// `data_directory` + browser args), which WebView2 requires for webviews
/// with identical environment options.
fn open_settings_window(app: &AppHandle, destination: SettingsPage) {
    let fragment = match destination {
        SettingsPage::Preferences => "",
        SettingsPage::Library => "#library",
        SettingsPage::Commands => "#commands",
        SettingsPage::Welcome => "#welcome",
        SettingsPage::Updates => "#updates",
    };
    if let Some(window) = app.get_webview_window(SETTINGS_WINDOW) {
        let _ = window.eval(format!("window.mirloRoute?.('{fragment}')"));
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
        return;
    }
    let page = format!("settings.html{fragment}");
    let mut builder = WebviewWindowBuilder::new(
        app,
        SETTINGS_WINDOW,
        WebviewUrl::App("settings.html".into()),
    )
    .title(if locale::settings_language() == "es" {
        "Mirlo - Ajustes"
    } else {
        "Mirlo - Settings"
    })
    .inner_size(960.0, 700.0)
    .min_inner_size(640.0, 480.0)
    .background_color(tauri::window::Color(18, 18, 18, 255));

    #[cfg(target_os = "windows")]
    {
        builder = builder.data_directory(config::profile_dir());
    }
    if let Some(args) = debug_browser_args() {
        builder = builder.additional_browser_args(&args);
    }

    match builder.build() {
        Ok(window) => {
            // WebviewUrl::App is not applied when the window is created off
            // the event loop; navigating explicitly loads the embedded page.
            let base = if cfg!(windows) {
                "http://tauri.localhost"
            } else {
                "tauri://localhost"
            };
            match tauri::Url::parse(&format!("{base}/{page}")) {
                Ok(url) => {
                    if let Err(err) = window.navigate(url) {
                        log_error!("could not load the settings window: {err}");
                    }
                }
                Err(err) => log_error!("invalid settings url: {err}"),
            }
        }
        Err(err) => log_error!("could not open the settings window: {err}"),
    }
}

/// Creates the settings window off the event-loop thread. `build()` posts the
/// creation to the loop and waits for the result, so calling it inline from a
/// command/menu handler deadlocks and leaves the window on about:blank.
fn open_settings_page(app: &AppHandle, destination: SettingsPage) {
    let handle = app.clone();
    std::thread::spawn(move || open_settings_window(&handle, destination));
}

fn open_settings_detached(app: &AppHandle) {
    open_settings_page(app, SettingsPage::Preferences);
}

/// WebView2 script dialogs (alert/confirm/prompt, and Chromium's reload
/// confirmation) have no place in the wrapper and a pending one blocks page
/// scripts. The bridge neutralizes `beforeunload` in JS; this is the WebView2
/// layer's belt and braces.
#[cfg(target_os = "windows")]
fn disable_script_dialogs(window: &tauri::WebviewWindow) {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller;
    let _ = window.with_webview(|platform| {
        let controller: ICoreWebView2Controller = platform.controller();
        // SAFETY: COM calls on the controller created for this webview.
        unsafe {
            if let Ok(core) = controller.CoreWebView2() {
                if let Ok(settings) = core.Settings() {
                    let _ = settings.SetAreDefaultScriptDialogsEnabled(false);
                }
            }
        }
    });
}

fn create_main_window(
    app: &tauri::App,
    config: &Config,
    profile_dir: &Path,
    launch: startup::Launch,
) -> Result<(), Box<dyn std::error::Error>> {
    let boot = serde_json::json!({
        "version": env!("CARGO_PKG_VERSION"),
        "language": locale::settings_language(),
        "config": {"adblock": config.adblock,"keepActive":config.keep_active},
        "pauseLogin":launch.pause,
        "loginBootUntil":sleep_timer::now_ms()+60_000,
        "sandboxFallback":session::sandbox_fallback(),
    });
    // The host checks session mode before evaluating any extension code.
    if let Ok(root) = std::env::var("MIRLO_DEV_SRC") {
        log_info!("dev: reading renderer sources from {root}");
    }
    let script = format!(
        "if (location.hostname === 'music.youtube.com') {{\nwindow.__MIRLO_BOOT__ = {boot};\n{core}\nwindow.__MIRLO_PLUGINS__.init(() => {{\n{plugins}\n}});\n}}",
        core = plugins::dev_read("src/bridge.js").unwrap_or_else(|| BRIDGE_JS.to_string()),
        plugins = plugins::combined_script(),
    );
    // Register failure handlers before starting the network navigation.
    let url = WebviewUrl::External("about:blank".parse()?);

    // Restore the geometry of the last session (fresh installs maximize).
    let saved = window_state::load();
    window_state::seed(saved.clone());
    let mut builder = WebviewWindowBuilder::new(app, MAIN_WINDOW, url)
        .focused(!launch.hidden)
        .visible(!launch.hidden)
        .title("Mirlo")
        .inner_size(1280.0, 800.0)
        .min_inner_size(900.0, 600.0)
        // YouTube Music reloads the page during boot; a dark window
        // background avoids white flashes between those loads.
        .background_color(tauri::window::Color(3, 3, 3, 255))
        .initialization_script(script);
    if let Some(saved) = &saved {
        builder = builder.inner_size(saved.width.max(900.0), saved.height.max(600.0));
        if let (Some(x), Some(y)) = (saved.x, saved.y) {
            builder = builder.position(x, y);
        }
    }

    // Optional CDP endpoint for local debugging/inspection:
    //   $env:MIRLO_DEBUG_PORT = "9222"
    if let Some(args) = debug_browser_args() {
        builder = builder.additional_browser_args(&args);
    }

    // Persistent WebView2 user-data folder: keeps the Google session across
    // restarts.
    #[cfg(target_os = "windows")]
    {
        builder = builder.data_directory(profile_dir.to_path_buf());
    }
    #[cfg(not(target_os = "windows"))]
    let _ = profile_dir;

    let window = builder.build()?;
    // Window state: maximize (the saved/default state) or keep the restored
    // placement when it still lands on a monitor.
    if !launch.hidden {
        match &saved {
            Some(geometry) if !geometry.maximized => {
                if !window_state::position_is_visible(&window) {
                    let _ = window.center();
                }
            }
            _ => {
                let _ = window.maximize();
            }
        }
    } else {
        app.state::<AppState>().background.hidden(true);
    }
    // Network-level ad-block v1 on the WebView2 controller (Windows). The
    // handler is always registered and gated by the live `config.adblock`
    // flag so the settings toggle applies without a reload (see adblock.rs).
    adblock::install(&window);
    #[cfg(target_os = "windows")]
    disable_script_dialogs(&window);
    offline::install(
        &window,
        launch.link.unwrap_or_else(|| PLAYER_URL.to_owned()),
    );
    // Windows media session (taskbar flyout, lock screen, media keys).
    media_controls::init(&window, app.handle().clone());
    // Linux desktop media controls (MPRIS); no-op on Windows.
    mpris::init(app.handle().clone());
    Ok(())
}

// --- Commands exposed to the injected bridge (renderer -> shell) ---

#[tauri::command]
fn get_plugin_manifest() -> Value {
    plugins::manifest()
}

#[tauri::command]
fn get_settings_locale() -> &'static str {
    locale::settings_language()
}

#[tauri::command]
fn get_settings_runtime(state: tauri::State<'_, AppState>) -> Result<Value, String> {
    let config = state.config.lock().map_err(|_| "config lock poisoned")?;
    let session = state.session.lock().map_err(|_| "session lock poisoned")?;
    let restart_pending = state.startup_bindings != hotkeys::active_bindings(&config)
        || state.startup_language != config.language;
    let shortcuts = state
        .startup_bindings
        .iter()
        .filter(|key| !key.is_empty())
        .count();
    Ok(serde_json::json!({
        "windows": cfg!(windows),
        "restartPending": restart_pending,
        "paletteKey": hotkeys::palette_key(&config),
        "canRestore":config.resume_playback && !session.discreet && state.previous_session.is_some(),
        "reduceBackgroundUsage": config.reduce_background_usage,
        "reloadPending": session.reload_pending,
        "safeMode": session.safe,
        "discreet": session.discreet,
        "installedNotes": updates::installed_notes(),
        "update": updates::snapshot(config.update_after),
        "diagnostics": session.diagnostics(shortcuts)
    }))
}

fn change_mode(app: &AppHandle, mode: &str, enabled: bool) -> Result<(), String> {
    let state = app.state::<AppState>();
    match mode {
        "discreet" => {
            let config = state.config.lock().map_err(|_| "config lock poisoned")?;
            {
                let mut session = state.session.lock().map_err(|_| "session lock poisoned")?;
                if session.discreet == enabled {
                    return Ok(());
                }
                if let Ok(mut library) = state.library.lock() {
                    library.interrupt();
                }
                session.discreet = enabled;
                if let Ok(mut player) = state.player.lock() {
                    player.resumable = None;
                }
            }
            if enabled {
                if let Ok(mut target) = state.resume_target.lock() {
                    *target = None;
                }
            }
            eval_in_player(app, &format!("window.__mirlo?.setDiscreet({enabled})"));
            discord::set_config(
                config.discord_rpc && !enabled,
                config.discord_client_id.clone(),
            );
        }
        "safeMode" => {
            let previous = {
                let mut session = state.session.lock().map_err(|_| "session lock poisoned")?;
                std::mem::replace(&mut session.safe, enabled)
            };
            if let Err(err) = reload_player(app.clone()) {
                if let Ok(mut session) = state.session.lock() {
                    session.safe = previous;
                }
                return Err(err);
            }
        }
        _ => return Err("Unknown session option.".into()),
    }
    state.background.wake();
    Ok(())
}

#[tauri::command]
fn set_session_mode(app: AppHandle, mode: String, enabled: bool) -> Result<(), String> {
    change_mode(&app, &mode, enabled)
}

#[tauri::command]
fn reset_plugin(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    plugin_id: String,
) -> Result<Config, Value> {
    let mut current = state.config.lock().map_err(|_| "config lock poisoned")?;
    let next = current.reset_plugin(&plugin_id)?;
    let result = store_config(&app, &mut current, next)?;
    if let Ok(mut s) = state.session.lock() {
        s.reload_pending = true;
    }
    Ok(result)
}

#[tauri::command]
fn lyrics_timing(
    state: tauri::State<'_, AppState>,
    video_id: String,
    offset_ms: Option<i32>,
) -> Result<i32, String> {
    let mut config = state.config.lock().map_err(|_| "config lock poisoned")?;
    let blocked = state
        .session
        .lock()
        .map(|s| s.discreet || s.safe)
        .unwrap_or(true);
    let current = state.player.lock().ok().and_then(|p| p.current.clone());
    let mut next = config.clone();
    let ms = session::timing(&mut next, current.as_ref(), &video_id, offset_ms, blocked)?;
    if offset_ms.is_some() {
        config::save(&next)?;
        *config = next;
    }
    Ok(ms)
}

#[tauri::command]
fn get_player_config(state: tauri::State<'_, AppState>) -> Result<Value, String> {
    let cfg = state.config.lock().map_err(|_| "config lock poisoned")?;
    let session = state.session.lock().map_err(|_| "session lock poisoned")?;
    Ok(cfg.for_player(session.discreet, session.safe))
}

fn store_config(app: &AppHandle, current: &mut Config, next: Config) -> Result<Config, Value> {
    hotkeys::check_changes(app, current, &next)?;
    let login_changed = current.autostart != next.autostart;
    if login_changed {
        startup::register(next.autostart).map_err(|_| "Could not update login settings")?;
    }
    if let Err(err) = config::save(&next) {
        if login_changed && startup::register(current.autostart).is_err() {
            log_error!("startup: rollback failed");
        }
        return Err(err.into());
    }

    let discreet = app
        .state::<AppState>()
        .session
        .lock()
        .map(|s| s.discreet)
        .unwrap_or(true);
    if current.plugins.get("equalizer") != next.plugins.get("equalizer") {
        let settings = next.for_player(discreet, false);
        let eq = &settings["plugins"]["equalizer"];
        eval_in_player(app, &format!("window.__mirlo?.applyEqualizer({eq})"));
    }
    if current.keep_active != next.keep_active {
        eval_in_player(
            app,
            &format!("window.__mirlo?.setKeepActive({})", next.keep_active),
        );
    }
    if current.playback_options() != next.playback_options() {
        activity::configure(&next);
        eval_in_player(
            app,
            &format!(
                "window.__mirlo?.configurePlayback({})",
                next.playback_options()
            ),
        );
        if let Ok(mut guard) = app.state::<AppState>().resume_target.lock() {
            if let Some(target) = guard.as_mut() {
                target.limit(next.restore_context, next.restore_section);
            }
        }
    }
    if current.resume_playback && !next.resume_playback {
        if let Ok(mut target) = app.state::<AppState>().resume_target.lock() {
            *target = None;
        }
        eval_in_player(app, "window.__mirlo?.cancelResume()");
    }
    if current.adblock != next.adblock {
        adblock::set_enabled(next.adblock);
        eval_in_player(
            app,
            &format!("window.__mirlo?.setAdblock({})", next.adblock),
        );
    }
    if current.discord_rpc != next.discord_rpc
        || current.discord_client_id != next.discord_client_id
    {
        discord::set_config(
            next.discord_rpc && !discreet,
            next.discord_client_id.clone(),
        );
    }
    let background = &app.state::<AppState>().background;
    if current.reduce_background_usage != next.reduce_background_usage {
        background.enable(next.reduce_background_usage);
    }
    if current.tray_title != next.tray_title {
        background.wake();
    }
    *current = next;
    Ok(current.clone())
}

#[tauri::command]
fn patch_settings(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    patch: Value,
) -> Result<Config, Value> {
    let mut current = state
        .config
        .lock()
        .map_err(|_| "config lock poisoned".to_string())?;
    let reload = patch["plugins"].as_object().is_some_and(|plugins| {
        plugins.iter().any(|(id, opts)| {
            opts.as_object().is_some_and(|fields| {
                fields.keys().any(|key| match id.as_str() {
                    "precise-volume" => key != "globalShortcuts",
                    "equalizer" => key == "enabled",
                    _ => true,
                })
            })
        })
    });
    let next = current.patched(patch)?;
    let result = store_config(&app, &mut current, next)?;
    if reload {
        if let Ok(mut session) = state.session.lock() {
            session.reload_pending = true;
        }
    }
    Ok(result)
}

fn sync_sleep_timer(app: &AppHandle, timer: &Value) {
    app.state::<AppState>().background.wake();
    eval_in_player(
        app,
        &format!("window.__mirlo?.sleepTimer.configure({timer})"),
    );
}

#[tauri::command]
fn get_sleep_timer(state: tauri::State<'_, AppState>) -> Result<Value, String> {
    state
        .sleep_timer
        .lock()
        .map(|timer| timer.snapshot())
        .map_err(|_| "timer lock poisoned".into())
}

#[tauri::command]
fn set_sleep_timer(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    preset: String,
    fade: Option<bool>,
) -> Result<Value, String> {
    let player = state
        .player
        .lock()
        .map_err(|_| "player lock poisoned")?
        .current
        .clone();
    let snapshot = state
        .sleep_timer
        .lock()
        .map_err(|_| "timer lock poisoned")?
        .set_with_fade(
            &preset,
            player.as_ref(),
            sleep_timer::now_ms(),
            fade.unwrap_or(false),
        )?;
    sync_sleep_timer(&app, &snapshot);
    Ok(snapshot)
}

#[tauri::command]
fn get_config(state: tauri::State<'_, AppState>) -> Result<Config, String> {
    state
        .config
        .lock()
        .map(|c| c.clone())
        .map_err(|_| "config lock poisoned".to_string())
}

#[tauri::command]
fn set_plugin_config(
    state: tauri::State<'_, AppState>,
    plugin_id: String,
    config: Value,
) -> Result<Value, String> {
    let mut current = state.config.lock().map_err(|_| "config lock poisoned")?;
    let (discreet, safe) = state
        .session
        .lock()
        .map(|s| (s.discreet, s.safe))
        .map_err(|_| "session lock poisoned")?;
    if safe {
        return Err("Extensions are suspended.".into());
    }
    let next = current.player_patch(&plugin_id, config)?;
    config::save(&next)?;
    *current = next;
    Ok(current.for_player(discreet, safe))
}

#[tauri::command]
fn report_player_state(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    kind: String,
    data: Value,
) {
    if kind == "guide-shown" {
        experience::acknowledge(&state);
        return;
    }
    if matches!(
        kind.as_str(),
        "bridge-ready" | "plugin-failed" | "plugins-ready"
    ) {
        if let Ok(mut session) = state.session.lock() {
            session.report(&kind, &data);
        }
        if kind != "bridge-ready" {
            return;
        }
    }
    let timer_snapshot = state.sleep_timer.lock().ok().and_then(|mut timer| {
        (timer.on_state(&kind, &data) || kind == "bridge-ready").then(|| timer.snapshot())
    });
    if let Some(snapshot) = timer_snapshot {
        sync_sleep_timer(&app, &snapshot);
    }
    if kind.starts_with("sleep-timer-") {
        state.background.wake();
        return;
    }
    match kind.as_str() {
        "time-changed" => {}
        "bridge-ready" => {
            // Surface the media capabilities: on Linux, WebKitGTK's MSE
            // codecs depend on the system GStreamer plugin packages.
            if let Some(caps) = data.get("caps") {
                let flag = |key: &str| caps.get(key).and_then(Value::as_bool).unwrap_or(false);
                let (ms, aac, opus) = (flag("ms"), flag("aac"), flag("opus"));
                if ms && (!aac || !opus) {
                    log_error!(
                        "playback: media codecs missing (aac={aac}, opus={opus}) — \
                         install the GStreamer plugin packages (see docs/user/install.md) \
                         or playback will fail"
                    );
                } else {
                    log_info!("state: bridge-ready (ms={ms} aac={aac} opus={opus})");
                }
            } else {
                log_info!("state: bridge-ready");
            }
        }
        other => log_info!("state: {other}"),
    }
    media_controls::on_player_state(&kind, &data);
    mpris::on_player_state(&kind, &data);
    let discreet = state.session.lock().map(|s| s.discreet).unwrap_or(true);
    if !discreet {
        discord::on_player_state(&kind, &data);
    }

    // Track-change toast, only while enabled and the player is in the
    // background (the media flyout covers the focused case). The dedup
    // bookkeeping in the notifications module runs regardless so focused
    // changes still advance the "last track".
    if kind == "video-src-changed" {
        let enabled = state
            .config
            .lock()
            .map(|c| c.notifications)
            .unwrap_or(false);
        notifications::on_track_change(&data, enabled && !discreet && !player_is_focused(&app));
    }

    if kind == "resume-done" {
        // The bridge applied (or gave up on) the saved playback: stop
        // re-arming it on future page loads.
        if let Ok(mut target) = state.resume_target.lock() {
            *target = None;
        }
        let ok = data.get("ok").and_then(Value::as_bool).unwrap_or(false);
        let reason = data.get("reason").and_then(Value::as_str).unwrap_or("?");
        let ms = data.get("ms").and_then(Value::as_u64).unwrap_or(0);
        log_info!("playback: resume finished (ok={ok}, reason={reason}, {ms} ms)");
    }

    // Mirror the playback state to disk (throttled) so "continue where you
    // left off" survives even a hard kill; the close path writes the final
    // state.
    let (enabled, context, section) = state
        .config
        .lock()
        .map(|c| (c.resume_playback, c.restore_context, c.restore_section))
        .unwrap_or_default();
    let mut data = data;
    if let Some(obj) = data.as_object_mut() {
        if !context {
            obj.remove("context");
        }
        if !section {
            obj.remove("section");
        }
    }
    let mut notify_library = false;
    if let Ok(session) = state.session.lock() {
        if let Ok(mut library) = state.library.lock() {
            notify_library = library.report(&kind, &data, session.discreet);
        }
        let snapshot = state.player.lock().ok().and_then(|mut player| {
            let refresh = player.tray_changed(&kind, &data);
            notify_library |= !session.discreet
                && (kind == "bridge-ready"
                    || (playback::is_media_report(&kind)
                        && player.current.as_ref().map_or(true, |old| {
                            ["videoId", "title", "artist", "isAd", "ended"]
                                .iter()
                                .any(|k| old[*k] != data[*k])
                        })));
            let snapshot = player
                .report(&kind, data, enabled && !session.discreet)
                .filter(|_| playback::save_due())
                .cloned();
            state
                .background
                .playback(player.is_playing(), kind == "bridge-ready");
            if refresh {
                state.background.wake();
            }
            snapshot
        });
        if let Some(playback_state) = snapshot {
            playback::save(&playback_state);
        }
    }

    if notify_library {
        if let Some(window) = app.get_webview_window(SETTINGS_WINDOW) {
            let _ = window.eval("window.dispatchEvent(new Event('mirlo:track'))");
        }
    }
    if kind == "bridge-ready" {
        let ready_at = std::time::Instant::now();
        if let Ok(mut last) = state.bridge_ready_at.lock() {
            *last = Some(ready_at);
        }
        let app_handle = app.clone();
        std::thread::spawn(move || {
            // Short settle: YouTube Music reloads during boot (the player
            // flicker); the target stays armed until the bridge confirms
            // with `resume-done`, so a reload simply re-applies it.
            std::thread::sleep(std::time::Duration::from_millis(500));
            let app_state = app_handle.state::<AppState>();
            let still_latest = app_state
                .bridge_ready_at
                .lock()
                .map(|last| last.is_some_and(|instant| instant == ready_at))
                .unwrap_or(false);
            if !still_latest {
                return;
            }
            let attempt = match app_state.resume_attempts.lock() {
                Ok(mut attempts) => {
                    if *attempts >= 5 {
                        return;
                    }
                    *attempts += 1;
                    *attempts
                }
                Err(_) => return,
            };
            let target = app_state
                .resume_target
                .lock()
                .ok()
                .and_then(|target| target.clone());
            let Some(target) = target else {
                return;
            };
            log_info!(
                "playback: resuming {} at {:.0}s (paused={}, attempt={attempt})",
                target.title.as_deref().unwrap_or("track"),
                target.position,
                target.paused
            );
            if let Ok(json) = serde_json::to_string(&target) {
                eval_in_player(
                    &app_handle,
                    &format!("if (location.origin === 'https://music.youtube.com') window.__mirlo?.resumePlayback({json})"),
                );
            }
        });
    }
}

#[tauri::command]
fn restore_session(app: AppHandle, state: tauri::State<'_, AppState>) -> Result<(), String> {
    let mut target = {
        let config = state
            .config
            .lock()
            .map_err(|_| "configuration unavailable")?;
        if !state.session.lock().is_ok_and(|s| !s.discreet) {
            return Err("private session".into());
        }
        session::resume(&config, state.previous_session.clone()).ok_or("no saved session")?
    };
    target.paused = true;
    *state
        .resume_target
        .lock()
        .map_err(|_| "resume unavailable")? = None;
    let json = serde_json::to_string(&target).map_err(|_| "invalid session")?;
    focus_main_window(&app);
    main_window(&app)
        .ok_or("missing player")?
        .eval(format!("if (location.origin === 'https://music.youtube.com') window.__mirlo?.resumePlayback({json},true)"))
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn open_music_link(app: AppHandle, link: String) -> Result<(), String> {
    let url = startup::music_link(&link).ok_or("Invalid music link")?;
    navigate_music(app, url.parse().map_err(|_| "Invalid music link")?)
}

// Only the local Settings capability may invoke these commands. Neither
// arbitrary JavaScript nor arbitrary navigation targets cross this boundary.
#[tauri::command]
fn palette_action(app: AppHandle, action: String, query: Option<String>) -> Result<(), String> {
    match action.as_str() {
        "search" => navigate_music(
            app,
            startup::music_search(query.as_deref().unwrap_or_default()).ok_or("Invalid search")?,
        ),
        "dismiss" => app
            .get_webview_window(SETTINGS_WINDOW)
            .ok_or("Missing settings")?
            .close()
            .map_err(|e| e.to_string()),
        id if desktop::palette_player_action(id) => {
            if id == "lyrics"
                && !app
                    .state::<AppState>()
                    .session
                    .lock()
                    .is_ok_and(|s| !s.safe)
            {
                return Err("Unavailable in recovery mode.".into());
            }
            desktop::run(&app, id);
            Ok(())
        }
        _ => Err("Invalid command".into()),
    }
}

fn navigate_music(app: AppHandle, target: tauri::Url) -> Result<(), String> {
    let window = main_window(&app).ok_or("Missing player")?;
    if let Ok(mut saved) = app.state::<AppState>().resume_target.lock() {
        *saved = None;
    }
    window
        .eval("window.__mirlo?.cancelResume()")
        .map_err(|e| e.to_string())?;
    window.navigate(target).map_err(|e| e.to_string())?;
    focus_main_window(&app);
    Ok(())
}

#[tauri::command]
fn reload_player(app: AppHandle) -> Result<(), String> {
    let window = main_window(&app).ok_or_else(|| "main window not available".to_string())?;
    window
        .eval("window.location.reload()")
        .map_err(|e| e.to_string())
}

/// Opens the local settings window from the player page (top-bar button).
#[tauri::command]
fn open_settings(app: AppHandle, welcome: Option<bool>) {
    if welcome == Some(true) {
        open_settings_page(&app, SettingsPage::Welcome);
    } else {
        open_settings_detached(&app);
    }
}

#[tauri::command]
fn restart_app(app: AppHandle) {
    save_playback(&app.state::<AppState>());
    window_state::persist();
    app.restart();
}

/// Flush pending listens on close or restart, independently of the
/// "resume playback" preference.
fn save_playback(app_state: &AppState) {
    if let Ok(mut library) = app_state.library.lock() {
        library.flush();
    }
    let (enabled, context, section) = app_state
        .config
        .lock()
        .map(|c| (c.resume_playback, c.restore_context, c.restore_section))
        .unwrap_or_default();
    let Ok(session) = app_state.session.lock() else {
        return;
    };
    if !enabled || session.discreet {
        return;
    }
    let last = app_state
        .player
        .lock()
        .ok()
        .and_then(|player| player.resumable.clone());
    if let Some(mut playback_state) = last {
        playback_state.limit(context, section);
        playback::save(&playback_state);
    }
}

#[cfg(target_os = "linux")]
fn configure_webkit_sandbox() {
    // AppRun explicitly disables the sandbox only when its bwrap probe fails.
    if std::env::var("WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS").as_deref() == Ok("1") {
        std::env::remove_var("WEBKIT_FORCE_SANDBOX");
    } else {
        std::env::remove_var("WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS");
        std::env::set_var("WEBKIT_FORCE_SANDBOX", "1");
    }
}

#[cfg(all(test, target_os = "linux"))]
mod sandbox_tests {
    #[test]
    fn startup_preserves_explicit_fallback_but_otherwise_forces_sandbox() {
        for (disabled, force) in [(None, None), (Some("0"), Some("0")), (Some("1"), Some("1"))] {
            let mut child = std::process::Command::new(std::env::current_exe().unwrap());
            child.args(["--exact", "sandbox_tests::environment_child", "--ignored"]);
            child.env_remove("WEBKIT_FORCE_SANDBOX");
            if let Some(value) = force {
                child.env("WEBKIT_FORCE_SANDBOX", value);
            }
            child.env("MIRLO_TEST_SANDBOX_DISABLED", disabled.unwrap_or(""));
            child.env_remove("WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS");
            if let Some(value) = disabled {
                child.env("WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS", value);
            }
            let output = child.output().unwrap();
            assert!(output.status.success(), "{output:?}");
        }
    }

    #[test]
    #[ignore = "environment changes run in a dedicated child process"]
    fn environment_child() {
        super::configure_webkit_sandbox();
        let disabled = std::env::var("MIRLO_TEST_SANDBOX_DISABLED").unwrap() == "1";
        assert_eq!(
            std::env::var("WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS").ok(),
            disabled.then(|| "1".to_owned())
        );
        assert_eq!(
            std::env::var("WEBKIT_FORCE_SANDBOX").ok(),
            (!disabled).then(|| "1".to_owned())
        );
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(target_os = "linux")]
    configure_webkit_sandbox(); // Before GTK or worker threads read the environment.
    logging::init();
    // Resolved log path (installed vs portable), for the fatal-error boxes.
    #[cfg(target_os = "windows")]
    let log_file = data_root::root().join("logs").join("mirlo.log");
    // Under `windows_subsystem = "windows"` a panic would close the app
    // without any trace: write it to the log and surface a native box.
    let default_hook = std::panic::take_hook();
    #[cfg(target_os = "windows")]
    let log_file_for_panic = log_file.clone();
    std::panic::set_hook(Box::new(move |info| {
        logging::emergency(&format!("panic: {info}"));
        #[cfg(target_os = "windows")]
        crate::dialog::fatal(&format!(
            "Mirlo hit an unexpected error and has to close.\n\n{info}\n\nDetails: {}",
            log_file_for_panic.display()
        ));
        if cfg!(debug_assertions) {
            default_hook(info);
        }
    }));

    let result = tauri::Builder::default()
        // The single-instance plugin must be registered first: a second
        // launch focuses the existing window and exits.
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            if let Some(link) = startup::link_from(&args) {
                if open_music_link(app.clone(), link).is_err() {
                    log_error!("desktop: could not open link");
                }
                return;
            }
            if args.iter().any(|arg| arg == "--login") {
                return;
            }
            if args.iter().any(|arg| arg == "--safe-mode") {
                let _ = change_mode(app, "safeMode", true);
            }
            if args.iter().any(|arg| arg == "--settings") {
                open_settings_detached(app);
            } else {
                focus_main_window(app);
            }
        }))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    hotkeys::handle(app, shortcut, event);
                })
                .build(),
        )
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(move |app| {
            let handle = app.handle().clone();
            let config = config::load();
            locale::initialize(&config.language);
            adblock::set_enabled(config.adblock);
            discord::set_config(config.discord_rpc, config.discord_client_id.clone());

            std::fs::create_dir_all(config::profile_dir())?;
            if let Err(err) = config::ensure_stored(&config) {
                log_error!("could not write initial config: {err}");
            }
            // "Continue where you left off": seed the resume target before the
            // window loads (applied after bridge-ready settles).
            let launch = startup::Launch::new(&config, &std::env::args().collect::<Vec<_>>());
            let previous_session = config.resume_playback.then(playback::load).flatten();
            let resume_target = if config.resume_playback && launch.link.is_none() {
                session::resume(&config, previous_session.clone()).map(|mut song| {
                    song.paused |= launch.pause;
                    song
                })
            } else {
                None
            };
            let session = session::Session::new(std::env::args().any(|a| a == "--safe-mode"));
            let (background, wakeups) = background::Background::new(config.reduce_background_usage);
            app.manage(AppState {
                background,
                startup_language: config.language.clone(),
                session: Mutex::new(session),
                config: Mutex::new(config.clone()),
                startup_bindings: hotkeys::active_bindings(&config),
                library: Mutex::new(library::Library::open(
                    config::app_data_dir().join("music-library.json"),
                )),
                player: Mutex::new(playback::PlayerState::default()),
                previous_session,
                resume_target: Mutex::new(resume_target),
                bridge_ready_at: Mutex::new(None),
                resume_attempts: Mutex::new(0),
                sleep_timer: Mutex::new(sleep_timer::SleepTimer::default()),
            });

            create_main_window(app, &config, &config::profile_dir(), launch)?;

            let failed = hotkeys::register(&handle, &config);
            if let Ok(mut session) = handle.state::<AppState>().session.lock() {
                session.failed_keys = failed;
            }
            create_tray(app)?;
            activity::configure(&config);
            activity::install(&handle);
            background::start(handle.clone(), wakeups);

            // `mirlo.exe --settings` opens the settings window directly
            // (handy for testing and for shortcuts).
            if std::env::args().any(|arg| arg == "--settings") {
                open_settings_window(&handle, SettingsPage::Preferences);
            }

            // Signed-release auto-update: silent check, prompts only when a
            // new version exists.
            if config.update_check {
                updates::check_on_startup(&handle);
            }

            log_info!(
                "ready: profile={} config={}",
                config::profile_dir().display(),
                config::config_path().display()
            );
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_config,
            library::manage_library,
            settings_archive::manage_settings,
            storage::manage_storage,
            open_music_link,
            palette_action,
            restore_session,
            get_player_config,
            set_plugin_config,
            lyrics_timing,
            reset_plugin,
            set_session_mode,
            get_plugin_manifest,
            get_settings_locale,
            get_settings_runtime,
            experience::inspect_extensions,
            experience::show_guide,
            updates::update_action,
            patch_settings,
            get_sleep_timer,
            set_sleep_timer,
            report_player_state,
            reload_player,
            open_settings,
            restart_app
        ])
        .on_window_event(|window, event| {
            match event {
                // Track the player window's geometry so the next launch can
                // reopen with the same size/position/maximized state.
                tauri::WindowEvent::Moved(_) if window.label() == MAIN_WINDOW => {
                    window_state::track(window);
                }
                // Hiding the WebView2 child can transfer focus to its
                // still-hidden parent. Only an actual restore cancels idle.
                tauri::WindowEvent::Focused(true) if window.label() == MAIN_WINDOW => {
                    if let Some(state) = window.app_handle().try_state::<AppState>() {
                        state.background.focused(
                            window.is_visible().ok(),
                            window_state::minimized_now(window),
                        );
                    }
                }
                tauri::WindowEvent::Resized(_) if window.label() == MAIN_WINDOW => {
                    window_state::track(window);
                    // Minimize-to-tray: hide the window instead of leaving
                    // it in the taskbar (`focus_main_window` restores it
                    // from the tray / single-instance paths).
                    let minimized = window_state::minimized_now(window).unwrap_or(false);
                    if minimized
                        && window
                            .app_handle()
                            .state::<AppState>()
                            .config
                            .lock()
                            .map(|config| config.minimize_to_tray)
                            .unwrap_or(false)
                    {
                        let _ = window.hide();
                    }
                    if let Some(state) = window.app_handle().try_state::<AppState>() {
                        state
                            .background
                            .hidden(minimized || !window.is_visible().unwrap_or(true));
                    }
                }
                _ => {}
            }
            // Player close hides to tray or shuts down gracefully; Settings
            // closes independently.
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == MAIN_WINDOW {
                    let app_state = window.app_handle().state::<AppState>();
                    let close_to_tray = app_state
                        .config
                        .lock()
                        .map(|c| c.close_to_tray)
                        .unwrap_or(false);
                    if close_to_tray {
                        // Closing hides to the tray; quitting goes through
                        // the tray menu (or `restart_app`), which persist
                        // everything explicitly.
                        api.prevent_close();
                        if window.hide().is_ok() {
                            app_state.background.hidden(true);
                        }
                    } else {
                        window_state::persist();
                        save_playback(&app_state);
                        window.app_handle().exit(0);
                    }
                }
            }
        })
        .run(tauri::generate_context!());

    if let Err(err) = result {
        log_error!("fatal: {err}");
        #[cfg(target_os = "windows")]
        crate::dialog::fatal(&format!(
            "Mirlo could not start.\n\n{err}\n\nDetails: {}",
            log_file.display()
        ));
        std::process::exit(1);
    }
}
