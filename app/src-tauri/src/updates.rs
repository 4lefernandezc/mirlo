//! Auto-update (Tauri updater + signed GitHub releases).
//!
//! The shell checks the release manifest on startup (silently, honoring the
//! `update_check` config flag) and on demand from the tray. When a newer
//! version is published, the bundle is downloaded, verified against the
//! public key in `tauri.conf.json` and installed after user confirmation.
//! Windows portable, Linux packages and unpacked copies update manually.

use crate::{sleep_timer::now_ms, AppState, SettingsPage, SETTINGS_WINDOW};
use serde_json::{json, Value};
use std::sync::Mutex;
use std::time::Duration;

use crate::logging::{log_error, log_info};
use crate::{data_root, locale};
use tauri::{AppHandle, Manager};
use tauri_plugin_updater::UpdaterExt;

/// Lets the first page load settle before competing for bandwidth.
const STARTUP_DELAY: Duration = Duration::from_secs(30);

const RELEASES_URL: &str = "https://github.com/4lefernandezc/mirlo/releases/latest";
// Serialize Settings, tray and delayed startup without holding a lock across
// network requests or dialogs. A manual check also covers this launch.
enum CheckState {
    Idle,
    Running,
    Finished,
}

impl CheckState {
    fn begin(&mut self, interactive: bool) -> bool {
        if matches!(self, Self::Running) || (!interactive && matches!(self, Self::Finished)) {
            return false;
        }
        *self = Self::Running;
        true
    }
}

static CHECK: Mutex<CheckState> = Mutex::new(CheckState::Idle);

const DAY: u64 = 86_400_000;
static PROGRESS: Mutex<(&str, Option<u8>)> = Mutex::new(("idle", None));

pub fn installed_notes() -> &'static str {
    static NOTES: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    NOTES.get_or_init(|| {
        let notes: Value = serde_json::from_str(include_str!("../../ui/release-notes.json"))
            .expect("embedded release notes");
        release_notes(notes[locale::settings_language()].as_str())
    })
}

pub fn snapshot(after: u64) -> Value {
    let (phase, percent) = *PROGRESS.lock().unwrap_or_else(|e| e.into_inner());
    json!({"phase":phase, "percent":percent, "after":after})
}

fn progress(app: &AppHandle, phase: &'static str, percent: Option<u8>) {
    // Only publish transitions or whole percentage points to local Settings.
    let mut last = PROGRESS.lock().unwrap_or_else(|e| e.into_inner());
    if *last == (phase, percent) {
        return;
    }
    *last = (phase, percent);
    drop(last);
    if let Some(window) = app.get_webview_window(SETTINGS_WINDOW) {
        let payload = json!({"phase":phase,"percent":percent});
        let _ = window.eval(format!("window.mirloUpdateProgress?.({payload})"));
    }
}

fn percentage(received: u64, total: Option<u64>) -> Option<u8> {
    total
        .filter(|n| *n > 0)
        .map(|n| ((received as u128 * 100 / n as u128).min(100)) as u8)
}

fn due(config: &crate::Config, now: u64) -> bool {
    config.update_check && config.update_after <= now
}

fn defer(app: &AppHandle, later: bool) -> Result<u64, ()> {
    let state = app.state::<AppState>();
    let mut current = state.config.lock().map_err(|_| ())?;
    let mut next = current.clone();
    next.update_after = if later {
        now_ms().saturating_add(DAY)
    } else {
        0
    };
    crate::config::save(&next).map_err(|_| ())?;
    *current = next;
    Ok(current.update_after)
}

#[tauri::command]
pub async fn update_action(app: AppHandle, action: String) -> Result<Value, ()> {
    match action.as_str() {
        "check" => {
            // A simultaneous tray check can already own the updater. Return
            // its current state even if no new progress event is dispatched.
            check(app.clone(), true).await;
            let after = app
                .state::<AppState>()
                .config
                .lock()
                .map_err(|_| ())?
                .update_after;
            Ok(snapshot(after))
        }
        "later" | "resume" => Ok(snapshot(defer(&app, action == "later")?)),
        _ => Err(()),
    }
}

fn release_notes(body: Option<&str>) -> String {
    let notes: String = body
        .unwrap_or_default()
        .chars()
        .filter(|c| !c.is_control() || *c == '\n')
        .take(900)
        .collect();
    if notes.trim().is_empty() {
        RELEASES_URL.to_owned()
    } else {
        notes.trim().to_owned()
    }
}

// Tauri uses the APPIMAGE path as the replacement target. A .deb or source
// build must never install an image, even with an inherited APPIMAGE variable.
#[cfg(any(target_os = "linux", test))]
fn can_replace_appimage(
    bundle: Option<tauri::utils::config::BundleType>,
    image: Option<&std::ffi::OsStr>,
) -> bool {
    matches!(bundle, Some(tauri::utils::config::BundleType::AppImage))
        && image.is_some_and(|path| std::path::Path::new(path).is_file())
}

fn dialog_title() -> &'static str {
    if locale::settings_language() == "es" {
        "Actualización de Mirlo"
    } else {
        "Mirlo update"
    }
}

fn manual_instructions(_app: &AppHandle, es: bool) -> Option<&'static str> {
    if data_root::is_portable() {
        return Some(if es {
            "Descarga el ZIP portátil y sustituye los archivos del programa. Conserva la carpeta de datos."
        } else {
            "Download the new portable ZIP and replace the program files. Keep your data folder."
        });
    }
    #[cfg(target_os = "linux")]
    if !can_replace_appimage(
        tauri::utils::platform::bundle_type(),
        _app.env().appimage.as_deref(),
    ) {
        return Some(if es {
            "Actualiza esta instalación manualmente con el paquete de Linux correspondiente."
        } else {
            "Update this installation manually using the matching Linux package."
        });
    }
    None
}

/// Silent startup check (only prompts when an update is actually available).
pub fn check_on_startup(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(STARTUP_DELAY);
        let enabled = app
            .state::<AppState>()
            .config
            .lock()
            .is_ok_and(|cfg| due(&cfg, now_ms()));
        if enabled {
            tauri::async_runtime::spawn(check(app, false));
        }
    });
}

/// Tray-triggered check: always reports the outcome.
pub fn check_now(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(check(app, true));
}

async fn check(app: AppHandle, interactive: bool) {
    if !CHECK
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .begin(interactive)
    {
        return;
    }
    progress(&app, "checking", None);
    if let Err(err) = run(&app, interactive).await {
        progress(&app, "checkFailed", None);
        log_error!("update check failed: {err}");
        if let Some(message) = check_notice(
            interactive,
            locale::settings_language() == "es",
            Err(if locale::settings_language() == "es" {
                "Comprueba tu conexión y vuelve a intentarlo."
            } else {
                "Check your connection and try again."
            }),
        ) {
            prompt(&app, &message, false).await;
        }
    }
    *CHECK.lock().unwrap_or_else(|e| e.into_inner()) = CheckState::Finished;
}

// At startup only announce an available version. A manual check always
// shows the outcome, including a network failure.
fn check_notice(interactive: bool, es: bool, status: Result<&str, &str>) -> Option<String> {
    if !interactive {
        return None;
    }
    Some(match (status, es) {
        (Ok(current), true) => format!("Mirlo {current} es la versión más reciente."),
        (Ok(current), false) => format!("Mirlo {current} is the latest version."),
        (Err(error), true) => format!("No se pudieron buscar actualizaciones.\n\n{error}"),
        (Err(error), false) => format!("Could not check for updates.\n\n{error}"),
    })
}

async fn install_if_confirmed<T, E>(
    confirmed: bool,
    download: impl std::future::Future<Output = Result<T, E>>,
    save: impl FnOnce(),
    install: impl FnOnce(T) -> Result<(), E>,
    restart: impl FnOnce(),
) -> Result<(), E> {
    if confirmed {
        // download() verifies the signature. A Windows installer can exit
        // the process from install(), so flush state before the handoff.
        let bytes = download.await?;
        save();
        install(bytes)?;
        restart();
    }
    Ok(())
}

async fn run(
    app: &AppHandle,
    interactive: bool,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let es = locale::settings_language() == "es";
    let current = app.package_info().version.to_string();
    let Some(update) = app.updater()?.check().await? else {
        progress(app, "current", None);
        log_info!("update check: {current} is up to date");
        if let Some(message) = check_notice(interactive, es, Ok(&current)) {
            prompt(app, &message, false).await;
        }
        return Ok(());
    };

    log_info!("update available: {} (current {current})", update.version);
    let available = if es {
        format!(
            "Mirlo {} está disponible (versión actual {current}).",
            update.version
        )
    } else {
        format!(
            "Mirlo {} is available (you have {current}).",
            update.version
        )
    };
    let notes = release_notes(
        update.raw_json["mirloNotes"][locale::settings_language()]
            .as_str()
            .or(update.body.as_deref()),
    );
    let available = format!("{available}\n\n{notes}");
    progress(app, "available", None);
    if let Some(instructions) = manual_instructions(app, es) {
        prompt(
            app,
            &format!("{available}\n\n{instructions}\n{RELEASES_URL}"),
            false,
        )
        .await;
        return Ok(());
    }
    let question = if es {
        "¿Quieres descargar e instalar la actualización ahora? Mirlo se reiniciará."
    } else {
        "Download and install it now? The app will restart."
    };
    let confirmed = prompt(app, &format!("{available}\n\n{question}"), true).await;
    if !confirmed {
        return Ok(());
    }
    crate::open_settings_page(app, SettingsPage::Updates);
    progress(app, "downloading", None);
    let mut received = 0_u64;
    let result = install_if_confirmed(
        confirmed,
        update.download(
            |bytes, total| {
                received = received.saturating_add(bytes as u64);
                progress(app, "downloading", percentage(received, total));
            },
            || progress(app, "verifying", None),
        ),
        || {
            crate::save_playback(&app.state::<crate::AppState>());
            crate::window_state::persist();
        },
        |bytes| {
            progress(app, "installing", None);
            update.install(bytes)
        },
        || {
            log_info!("update {} installed; restarting", update.version);
            app.restart();
        },
    )
    .await;
    if let Err(err) = result {
        log_error!("update installation failed: {err}");
        let installing = PROGRESS.lock().is_ok_and(|s| s.0 == "installing");
        progress(
            app,
            if installing {
                "installFailed"
            } else {
                "downloadFailed"
            },
            None,
        );
        let message = match (installing, es) {
            (true, true) => {
                "No se pudo instalar la actualización. Comprueba los permisos y el espacio libre."
            }
            (true, false) => "Could not install the update. Check permissions and free space.",
            (false, true) => {
                "Falló la descarga o la firma. Comprueba la conexión. No se instaló nada."
            }
            (false, false) => {
                "Download or signature check failed. Check your connection. Nothing was installed."
            }
        };
        prompt(app, message, false).await;
    }
    Ok(())
}

#[cfg(target_os = "windows")]
async fn prompt(app: &AppHandle, text: &str, confirm: bool) -> bool {
    let hwnd = app
        .get_webview_window(SETTINGS_WINDOW)
        .filter(|w| w.is_visible().unwrap_or(false))
        .or_else(|| app.get_webview_window(crate::MAIN_WINDOW))
        .and_then(|window| window.hwnd().ok());
    if confirm {
        return crate::dialog::confirm(hwnd, text, dialog_title());
    }
    crate::dialog::info(hwnd, text, dialog_title());
    false
}

#[cfg(target_os = "linux")]
async fn show_dialog(text: &str, confirm: bool) -> bool {
    use gtk::prelude::*;
    use gtk::{ButtonsType, DialogFlags, MessageDialog, MessageType, ResponseType};

    let (kind, buttons) = if confirm {
        (MessageType::Question, ButtonsType::YesNo)
    } else {
        (MessageType::Info, ButtonsType::Ok)
    };
    let dialog = MessageDialog::new(
        None::<&gtk::Window>,
        DialogFlags::MODAL,
        kind,
        buttons,
        text,
    );
    dialog.set_title(dialog_title());
    if confirm {
        dialog.set_default_response(ResponseType::No);
    }
    let answer = dialog.run_future().await;
    dialog.close();
    confirm && answer == ResponseType::Yes
}

#[cfg(target_os = "linux")]
async fn prompt(app: &AppHandle, text: &str, confirm: bool) -> bool {
    // GTK objects stay on the event loop. Neither closing the dialog nor a
    // failed dispatch can be mistaken for permission to install an update.
    let (tx, rx) = futures::channel::oneshot::channel();
    let text = text.to_owned();
    if let Err(err) = app.run_on_main_thread(move || {
        gtk::glib::MainContext::default().spawn_local(async move {
            let _ = tx.send(show_dialog(&text, confirm).await);
        });
    }) {
        log_error!("could not display update dialog: {err}");
        return false;
    }
    rx.await.unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::{can_replace_appimage, check_notice, install_if_confirmed};

    #[test]
    fn a_manual_check_supersedes_delayed_startup_but_allows_manual_retries() {
        use super::CheckState;
        for interactive in [true, false] {
            let mut state = CheckState::Idle;
            assert!(state.begin(interactive));
            assert!(!state.begin(true));
            assert!(!state.begin(false));
            state = CheckState::Finished;
            assert!(!state.begin(false));
            assert!(state.begin(true));
        }
    }

    #[test]
    fn postponement_progress_and_untrusted_notes_are_bounded() {
        let notes: serde_json::Value =
            serde_json::from_str(include_str!("../../ui/release-notes.json")).unwrap();
        assert_eq!(notes["version"], env!("CARGO_PKG_VERSION"));
        for language in ["es", "en"] {
            assert!(notes[language].as_str().unwrap().chars().count() > 40);
        }
        let cfg = crate::Config {
            update_after: 500,
            ..Default::default()
        };
        assert!(!super::due(&cfg, 499));
        assert!(super::due(&cfg, 500));
        assert!(!super::due(
            &crate::Config {
                update_check: false,
                ..cfg
            },
            501
        ));
        assert_eq!(super::percentage(5, Some(20)), Some(25));
        assert_eq!(super::percentage(u64::MAX, Some(3)), Some(100));
        assert_eq!(super::percentage(1, Some(0)), None);
        assert_eq!(super::percentage(5, None), None);
        assert_eq!(super::release_notes(Some("é\0\nA")), "é\nA");
        assert_eq!(super::release_notes(None), super::RELEASES_URL);
        assert_eq!(
            super::release_notes(Some(&"ñ".repeat(1000)))
                .chars()
                .count(),
            900
        );
    }

    #[test]
    fn current_version_and_check_errors_are_shown_only_on_request() {
        for status in [Ok("1.0"), Err("offline")] {
            assert_eq!(check_notice(false, true, status), None);
            for spanish in [true, false] {
                let text = check_notice(true, spanish, status).unwrap();
                assert!(text.contains(status.unwrap_or_else(|e| e)));
                assert_eq!(
                    text.contains("versión") || text.contains("actualizaciones"),
                    spanish
                );
            }
        }
    }

    #[test]
    fn confirmation_download_and_install_gate_state_saving_and_restart() {
        use std::cell::RefCell;
        for (confirmed, fail, expected) in [
            (false, "", ""),
            (true, "download", "download"),
            (true, "install", "download,save,install"),
            (true, "", "download,save,install,restart"),
        ] {
            let steps = RefCell::new(Vec::new());
            let result = tauri::async_runtime::block_on(install_if_confirmed(
                confirmed,
                async {
                    steps.borrow_mut().push("download");
                    if fail == "download" {
                        Err(fail)
                    } else {
                        Ok(42)
                    }
                },
                || steps.borrow_mut().push("save"),
                |bytes| {
                    assert_eq!(bytes, 42);
                    steps.borrow_mut().push("install");
                    if fail == "install" {
                        Err(fail)
                    } else {
                        Ok(())
                    }
                },
                || steps.borrow_mut().push("restart"),
            ));
            assert_eq!(result.is_ok(), fail.is_empty());
            assert_eq!(steps.into_inner().join(","), expected);
        }
    }
    use tauri::utils::config::BundleType;

    #[cfg(target_os = "linux")]
    #[test]
    #[ignore = "requires a GTK display, exercised separately under Xvfb"]
    fn gtk_update_requires_explicit_confirmation() {
        use gtk::prelude::*;
        use gtk::{glib, MessageDialog, ResponseType, Window};

        gtk::init().unwrap();
        let context = glib::MainContext::default();
        for (confirm, response, expected) in [
            (true, ResponseType::No, false),
            (true, ResponseType::DeleteEvent, false),
            (false, ResponseType::Ok, false),
            (true, ResponseType::Yes, true),
        ] {
            glib::idle_add_local_once(move || {
                let dialog = Window::list_toplevels()
                    .into_iter()
                    .filter_map(|w| w.downcast::<MessageDialog>().ok())
                    .find(|w| w.is_visible())
                    .expect("a visible update dialog");
                dialog.response(response);
            });
            assert_eq!(
                context.block_on(super::show_dialog("Test update", confirm)),
                expected
            );
        }
    }

    #[test]
    fn only_a_packaged_appimage_with_an_existing_target_can_self_update_on_linux() {
        let file = std::env::current_exe().unwrap();
        let target = Some(file.as_os_str());
        assert!(can_replace_appimage(Some(BundleType::AppImage), target));
        assert!(!can_replace_appimage(Some(BundleType::Deb), target));
        assert!(!can_replace_appimage(None, target));
        assert!(!can_replace_appimage(Some(BundleType::AppImage), None));
        assert!(!can_replace_appimage(
            Some(BundleType::AppImage),
            Some(file.parent().unwrap().as_os_str())
        ));
    }
}
