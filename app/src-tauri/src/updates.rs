//! Auto-update (Tauri updater + signed GitHub releases).
//!
//! The shell checks the release manifest on startup (silently, honoring the
//! `update_check` config flag) and on demand from the tray. When a newer
//! version is published, the bundle is downloaded, verified against the
//! public key in `tauri.conf.json` and installed after user confirmation.
//! Windows portable, Linux packages and unpacked copies update manually.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use crate::data_root;
use crate::logging::{log_error, log_info};
use tauri::{AppHandle, Manager};
use tauri_plugin_updater::UpdaterExt;

/// Lets the first page load settle before competing for bandwidth.
const STARTUP_DELAY: Duration = Duration::from_secs(30);

const RELEASES_URL: &str = "https://github.com/4lefernandezc/mirlo/releases/latest";
static CHECKING: AtomicBool = AtomicBool::new(false);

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

fn manual_instructions(_app: &AppHandle) -> Option<&'static str> {
    if data_root::is_portable() {
        return Some(
            "Download the new portable ZIP and replace the program files. Keep your data folder.",
        );
    }
    #[cfg(target_os = "linux")]
    if !can_replace_appimage(
        tauri::utils::platform::bundle_type(),
        _app.env().appimage.as_deref(),
    ) {
        return Some("Update this installation manually using the matching Linux package.");
    }
    None
}

/// Silent startup check (only prompts when an update is actually available).
pub fn check_on_startup(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(STARTUP_DELAY);
        tauri::async_runtime::spawn(check(app, false));
    });
}

/// Tray-triggered check: always reports the outcome.
pub fn check_now(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(check(app, true));
}

async fn check(app: AppHandle, interactive: bool) {
    if CHECKING.swap(true, Ordering::AcqRel) {
        return;
    }
    if let Err(err) = run(&app, interactive).await {
        log_error!("update check failed: {err}");
        if interactive {
            prompt(
                &app,
                &format!("Could not check for updates:\n\n{err}"),
                false,
            )
            .await;
        }
    }
    CHECKING.store(false, Ordering::Release);
}

async fn run(
    app: &AppHandle,
    interactive: bool,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let current = app.package_info().version.clone();
    let Some(update) = app.updater()?.check().await? else {
        log_info!("update check: {current} is up to date");
        if interactive {
            prompt(
                app,
                &format!("Mirlo {current} is the latest version."),
                false,
            )
            .await;
        }
        return Ok(());
    };

    log_info!("update available: {} (current {current})", update.version);
    if let Some(instructions) = manual_instructions(app) {
        prompt(
            app,
            &format!(
                "Mirlo {} is available (you have {current}).\n\n{instructions}\n{RELEASES_URL}",
                update.version
            ),
            false,
        )
        .await;
        return Ok(());
    }
    let question = format!(
        "Mirlo {} is available (you have {current}).\n\nDownload and install it now? The app will restart.",
        update.version
    );
    if !prompt(app, &question, true).await {
        return Ok(());
    }

    // download() verifies the signature. A Windows installer can exit the
    // process from install(), so flush the final state before the handoff.
    let install = async {
        let bytes = update.download(|_, _| {}, || {}).await?;
        crate::save_playback(&app.state::<crate::AppState>());
        crate::window_state::persist();
        update.install(bytes)
    };
    if let Err(err) = install.await {
        log_error!("update installation failed: {err}");
        prompt(
            app,
            &format!("Could not install the update.\n\n{err}"),
            false,
        )
        .await;
        return Ok(());
    }
    log_info!("update {} installed; restarting", update.version);
    app.restart();
}

#[cfg(target_os = "windows")]
async fn prompt(app: &AppHandle, text: &str, confirm: bool) -> bool {
    let hwnd = app
        .get_webview_window(crate::MAIN_WINDOW)
        .and_then(|window| window.hwnd().ok());
    if confirm {
        return crate::dialog::confirm(hwnd, text, "Mirlo update");
    }
    crate::dialog::info(hwnd, text, "Mirlo update");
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
    dialog.set_title("Mirlo update");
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
    use super::can_replace_appimage;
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
