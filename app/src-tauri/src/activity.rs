//! Event-driven desktop signals. The player owns the paused media identity.
use crate::{eval_in_player, logging::log_error};
use std::sync::atomic::{AtomicU8, Ordering};
use tauri::AppHandle;

const LOCK: u8 = 1;
const SLEEP: u8 = 2;
const OUTPUT: u8 = 4;
static ENABLED: AtomicU8 = AtomicU8::new(0);

pub fn configure(c: &crate::config::Config) {
    let mut flags = 0;
    if c.pause_lock {
        flags |= LOCK;
    }
    if c.pause_sleep {
        flags |= SLEEP;
    }
    if c.pause_output {
        flags |= OUTPUT;
    }
    ENABLED.store(flags, Ordering::Relaxed);
}

fn dispatch(app: &AppHandle, args: String) {
    eval_in_player(
        app,
        &format!(
            "if (location.origin === 'https://music.youtube.com') window.__mirlo?.activity({args})"
        ),
    );
}

fn send(app: &AppHandle, kind: &str, active: bool) {
    let flag = if kind == "lock" { LOCK } else { SLEEP };
    if ENABLED.load(Ordering::Relaxed) & flag != 0 {
        dispatch(app, format!("'{kind}',{active}"));
    }
}

#[cfg(windows)]
pub use win::install;

#[cfg(windows)]
mod win {
    use super::*;
    use std::{cell::RefCell, collections::hash_map::RandomState, hash::BuildHasher, sync::Mutex};
    use windows::{
        core::{IInspectable, HSTRING},
        Foundation::TypedEventHandler,
        Media::Devices::{AudioDeviceRole, DefaultAudioRenderDeviceChangedEventArgs, MediaDevice},
        Win32::{
            Foundation::{HWND, LPARAM, LRESULT, WPARAM},
            System::RemoteDesktop::{
                WTSRegisterSessionNotification, WTSUnRegisterSessionNotification,
            },
            UI::{
                Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
                WindowsAndMessaging::{WM_NCDESTROY, WM_POWERBROADCAST, WM_WTSSESSION_CHANGE},
            },
        },
    };
    thread_local! {static OWNER:RefCell<Option<(AppHandle,Option<i64>)>>=const{RefCell::new(None)};}
    const ID: usize = 0x4d4952;
    unsafe extern "system" fn events(
        hwnd: HWND,
        msg: u32,
        w: WPARAM,
        l: LPARAM,
        _id: usize,
        _data: usize,
    ) -> LRESULT {
        // SAFETY: installed on the owning thread until WM_NCDESTROY. Never
        // retain the window pointer or borrow thread state across dispatch.
        if msg == WM_NCDESTROY {
            let _ = RemoveWindowSubclass(hwnd, Some(events), ID);
            let _ = WTSUnRegisterSessionNotification(hwnd);
            if let Some((_, Some(cookie))) = OWNER.with(|o| o.take()) {
                let _ = MediaDevice::RemoveDefaultAudioRenderDeviceChanged(cookie);
            }
        }
        let signal = match (msg, w.0) {
            (WM_WTSSESSION_CHANGE, 7) => Some(("lock", true)),
            (WM_WTSSESSION_CHANGE, 8) => Some(("lock", false)),
            (WM_POWERBROADCAST, 4) => Some(("sleep", true)),
            (WM_POWERBROADCAST, 7 | 18) => Some(("sleep", false)),
            _ => None,
        };
        if let Some((kind, active)) = signal {
            if let Some(app) = OWNER.with(|o| o.borrow().as_ref().map(|p| p.0.clone())) {
                send(&app, kind, active);
            }
        }
        DefSubclassProc(hwnd, msg, w, l)
    }

    fn outputs(app: AppHandle) -> windows::core::Result<i64> {
        let initial =
            MediaDevice::GetDefaultAudioRenderId(AudioDeviceRole::Default).unwrap_or_default();
        // The renderer sees only session-local numbers, never device names or IDs.
        let session = RandomState::new();
        let routes = Mutex::new(session.hash_one(initial));
        let handler =
            TypedEventHandler::<IInspectable, DefaultAudioRenderDeviceChangedEventArgs>::new(
                move |_, args| {
                    let Some(args) = args.as_ref() else {
                        return Ok(());
                    };
                    if args.Role()? != AudioDeviceRole::Default {
                        return Ok(());
                    }
                    let next: HSTRING = args.Id()?;
                    if let Ok(mut state) = routes.lock() {
                        let id = session.hash_one(next);
                        let old = std::mem::replace(&mut *state, id);
                        drop(state);
                        if old != id && ENABLED.load(Ordering::Relaxed) & OUTPUT != 0 {
                            dispatch(&app, format!("'output',true,'{old}','{id}'"));
                        }
                    }
                    Ok(())
                },
            );
        MediaDevice::DefaultAudioRenderDeviceChanged(&handler)
    }

    pub fn install(app: &AppHandle) {
        let Some(hwnd) = crate::main_window(app).and_then(|w| w.hwnd().ok()) else {
            return;
        };
        // SAFETY: setup runs on the UI thread that owns the main window.
        unsafe {
            if !SetWindowSubclass(hwnd, Some(events), ID, 0).as_bool() {
                log_error!("activity: window signals unavailable");
                return;
            }
            if WTSRegisterSessionNotification(hwnd, 0).is_err() {
                log_error!("activity: lock events unavailable");
            }
        }
        let token = outputs(app.clone())
            .map_err(|_| log_error!("activity: output events unavailable"))
            .ok();
        OWNER.with(|o| o.replace(Some((app.clone(), token))));
    }
}

#[cfg(target_os = "linux")]
pub fn install(app: &AppHandle) {
    use tauri::Manager;
    use webkit2gtk::gio::{self, BusType, DBusSignalFlags};
    struct Buses(std::sync::Mutex<Vec<gio::DBusConnection>>);
    app.manage(Buses(Default::default()));
    for (bus, service, path, interface, name, kind) in [
        (
            BusType::System,
            "org.freedesktop.login1",
            "/org/freedesktop/login1",
            "org.freedesktop.login1.Manager",
            "PrepareForSleep",
            "sleep",
        ),
        (
            BusType::Session,
            "org.freedesktop.ScreenSaver",
            "/org/freedesktop/ScreenSaver",
            "org.freedesktop.ScreenSaver",
            "ActiveChanged",
            "lock",
        ),
        (
            BusType::Session,
            "org.gnome.ScreenSaver",
            "/org/gnome/ScreenSaver",
            "org.gnome.ScreenSaver",
            "ActiveChanged",
            "lock",
        ),
    ] {
        let handle = app.clone();
        gio::bus_get(bus, None::<&gio::Cancellable>, move |result| {
            let Ok(connection) = result else {
                log_error!("activity: desktop signal bus unavailable");
                return;
            };
            let bus_handle = handle.clone();
            connection.signal_subscribe(
                Some(service),
                Some(interface),
                Some(name),
                Some(path),
                None,
                DBusSignalFlags::NONE,
                move |_, _, _, _, _, args| {
                    if let Some((active,)) = args.get::<(bool,)>() {
                        send(&handle, kind, active);
                    }
                },
            );
            // Keep the shared bus alive for the lifetime of the shell.
            if let Ok(mut connections) = bus_handle.state::<Buses>().0.lock() {
                connections.push(connection);
            };
        });
    }
}
