//! The shell knows whether the main window is hidden. The renderer only
//! supplies media state. Never suspend the official player, even in the tray.
use crate::{eval_in_player, logging::log_info, session, sleep_timer, sync_sleep_timer, AppState};
use std::{
    sync::{mpsc, Mutex},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};

const GRACE: Duration = Duration::from_secs(30);
const SECOND: Duration = Duration::from_secs(1);

#[derive(Clone, Copy, Default, PartialEq, Eq)]
struct Activity {
    enabled: bool,
    hidden: bool,
    playing: bool,
}

#[derive(Default)]
struct Policy {
    activity: Activity,
    eligible_since: Option<Instant>,
    idle: bool,
}

impl Policy {
    fn update(&mut self, now: Instant, change: impl FnOnce(&mut Activity), reload: bool) -> bool {
        let previous = self.activity;
        change(&mut self.activity);
        if self.activity == previous && !reload {
            return false;
        }
        let a = self.activity;
        self.eligible_since = (a.enabled && a.hidden && !a.playing).then_some(now);
        true
    }

    fn evaluate(&mut self, now: Instant) -> (Option<bool>, Option<Duration>) {
        let remaining = self
            .eligible_since
            .map(|since| GRACE.saturating_sub(now.duration_since(since)));
        let idle = remaining == Some(Duration::ZERO);
        let transition = (self.idle != idle).then_some(idle);
        self.idle = idle;
        (transition, remaining.filter(|d| !d.is_zero()))
    }
}

pub struct Background {
    policy: Mutex<Policy>,
    // A wakeup means "read the latest state". One pending notification suffices.
    tx: mpsc::SyncSender<()>,
}

impl Background {
    pub fn new(enabled: bool) -> (Self, mpsc::Receiver<()>) {
        let (tx, rx) = mpsc::sync_channel(1);
        let mut policy = Policy::default();
        policy.activity.enabled = enabled;
        (
            Self {
                policy: Mutex::new(policy),
                tx,
            },
            rx,
        )
    }

    pub fn wake(&self) {
        let _ = self.tx.try_send(());
    }

    fn update(&self, change: impl FnOnce(&mut Activity), reload: bool) {
        if self
            .policy
            .lock()
            .is_ok_and(|mut policy| policy.update(Instant::now(), change, reload))
        {
            self.wake();
        }
    }

    pub fn enable(&self, enabled: bool) {
        self.update(|state| state.enabled = enabled, false);
    }

    pub fn hidden(&self, hidden: bool) {
        self.update(|state| state.hidden = hidden, false);
    }

    pub fn playback(&self, playing: bool, reload: bool) {
        self.update(|state| state.playing = playing, reload);
    }
}

fn apply(app: &AppHandle, idle: bool) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let state = handle.state::<AppState>();
        // A play/show event can arrive while this callback is queued.
        if !state.background.policy.lock().is_ok_and(|p| {
            p.idle == idle
                && (!idle
                    || p.eligible_since
                        .is_some_and(|since| since.elapsed() >= GRACE))
        }) {
            return;
        }
        eval_in_player(&handle, &format!("window.__mirlo?.setIdle({idle})"));
        log_info!("background: idle={idle}");
        #[cfg(windows)]
        if let Some(window) = crate::main_window(&handle) {
            set_memory_target(&window, idle);
        }
    });
}

#[cfg(windows)]
fn set_memory_target(window: &tauri::WebviewWindow, idle: bool) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
    };
    use windows::core::Interface;
    let _ = window.with_webview(move |platform| {
        let target = if idle {
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW
        } else {
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
        };
        // SAFETY: with_webview runs on the owning UI thread. Older runtimes
        // without this interface still get the renderer-side savings.
        let result = unsafe {
            platform
                .controller()
                .CoreWebView2()
                .and_then(|core| core.cast::<ICoreWebView2_19>())
                .and_then(|view| view.SetMemoryUsageTargetLevel(target))
        };
        if result.is_err() {
            log_info!("background: WebView2 memory target unavailable");
        }
    });
}

// Repeated trimming can make the browser page memory back in for its own
// scripts. Give WebView2 a bounded window to reclaim resources, then let the
// reduced renderer activity continue without sustained memory pressure.
#[cfg(any(windows, test))]
const TRIM_WINDOW: Duration = Duration::from_secs(50);

#[cfg(any(windows, test))]
#[derive(Default)]
struct MemoryTrim(Option<Instant>);

#[cfg(any(windows, test))]
impl MemoryTrim {
    // Normal activation already restores the target in apply().
    fn step(&mut self, now: Instant, transition: Option<bool>) -> (bool, Option<Duration>) {
        if let Some(idle) = transition {
            self.0 = idle.then_some(now + TRIM_WINDOW);
        }
        if self.0.is_some_and(|at| at <= now) {
            self.0 = None;
            return (true, None);
        }
        (false, self.0.map(|at| at.saturating_duration_since(now)))
    }
}

// A track timer is event-driven. Only a wall-clock timer or a pending pause
// acknowledgement needs a one-second clock (including tray countdown updates).
fn next_wait(clock: Option<Duration>, grace: Option<Duration>) -> Option<Duration> {
    clock.into_iter().chain(grace).min()
}

pub fn start(app: AppHandle, rx: mpsc::Receiver<()>) {
    std::thread::spawn(move || {
        let state = app.state::<AppState>();
        let mut next_tick = None;
        #[cfg(windows)]
        let mut trim = MemoryTrim::default();
        loop {
            let now = Instant::now();
            let mut snapshot = None;
            if let Ok(mut timer) = state.sleep_timer.lock() {
                if timer.needs_tick() {
                    let at = next_tick.get_or_insert(now + SECOND);
                    if *at <= now {
                        if timer.tick(sleep_timer::now_ms()) {
                            snapshot = Some(timer.snapshot());
                        }
                        *at = now + SECOND;
                    }
                } else {
                    next_tick = None;
                }
            }
            if let Some(snapshot) = snapshot {
                sync_sleep_timer(&app, &snapshot);
            }
            let Ok((transition, grace)) =
                state.background.policy.lock().map(|mut p| p.evaluate(now))
            else {
                return;
            };
            if let Some(idle) = transition {
                apply(&app, idle);
            }
            #[cfg(windows)]
            let grace = {
                let (restore, wait) = trim.step(now, transition);
                if restore {
                    if let Some(window) = crate::main_window(&app) {
                        set_memory_target(&window, false);
                        log_info!("background: memory trim finished");
                    }
                }
                next_wait(grace, wait)
            };
            session::refresh_tray(&app);
            // Anchor the deadlines so a burst of player events doesn't delay them.
            let timeout = next_wait(next_tick.map(|t| t.saturating_duration_since(now)), grace);
            let disconnected = if let Some(delay) = timeout {
                matches!(
                    rx.recv_timeout(delay.saturating_sub(now.elapsed())),
                    Err(mpsc::RecvTimeoutError::Disconnected)
                )
            } else {
                rx.recv().is_err()
            };
            if disconnected {
                break;
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_hidden_inactive_windows_enter_once_and_wake_immediately() {
        let t = Instant::now();
        let mut p = Policy::default();
        p.update(t, |s| s.enabled = true, false);
        assert_eq!(p.evaluate(t), (None, None));
        p.update(
            t,
            |s| {
                s.playing = true;
                s.hidden = true;
            },
            false,
        );
        assert_eq!(p.evaluate(t + GRACE), (None, None));
        p.update(t + GRACE, |s| s.playing = false, false);
        assert!(!p.update(t + GRACE + SECOND, |s| s.hidden = true, false));
        assert_eq!(p.evaluate(t + GRACE + SECOND), (None, Some(GRACE - SECOND)));
        assert_eq!(p.evaluate(t + GRACE * 2), (Some(true), None));
        assert_eq!(p.evaluate(t + GRACE * 3), (None, None));
        p.update(t + GRACE * 3, |s| s.playing = true, false);
        assert_eq!(p.evaluate(t + GRACE * 3), (Some(false), None));
    }

    #[test]
    fn restoring_disabling_and_document_replacement_cancel_or_rearm_savings() {
        let t = Instant::now();
        let mut p = Policy::default();
        p.update(t, |s| s.hidden = true, false);
        assert_eq!(p.evaluate(t + GRACE), (None, None));
        p.update(t + GRACE, |s| s.enabled = true, false);
        p.update(t + GRACE + SECOND, |s| s.hidden = false, false);
        assert_eq!(p.evaluate(t + GRACE * 2), (None, None));
        p.update(t + GRACE * 2, |s| s.hidden = true, false);
        assert_eq!(p.evaluate(t + GRACE * 3), (Some(true), None));
        p.update(t + GRACE * 3, |_| {}, true);
        assert_eq!(p.evaluate(t + GRACE * 3), (Some(false), Some(GRACE)));
        assert_eq!(p.evaluate(t + GRACE * 4), (Some(true), None));
        p.update(t + GRACE * 4, |s| s.enabled = false, false);
        assert_eq!(p.evaluate(t + GRACE * 4), (Some(false), None));
    }

    #[test]
    fn memory_pressure_is_bounded_and_cancelled_on_early_activation() {
        let t = Instant::now();
        let mut trim = MemoryTrim::default();
        assert_eq!(trim.step(t, None), (false, None));
        assert_eq!(trim.step(t, Some(true)), (false, Some(TRIM_WINDOW)));
        assert_eq!(
            trim.step(t + SECOND, None),
            (false, Some(TRIM_WINDOW - SECOND))
        );
        assert_eq!(trim.step(t + TRIM_WINDOW, None), (true, None));
        assert_eq!(trim.step(t + TRIM_WINDOW, None), (false, None));
        trim.step(t + TRIM_WINDOW, Some(true));
        assert_eq!(
            trim.step(t + TRIM_WINDOW + SECOND, Some(false)),
            (false, None)
        );
        assert_eq!(trim.step(t + TRIM_WINDOW * 2, None), (false, None));
    }

    #[test]
    fn wakeups_are_coalesced_and_idle_waits_indefinitely() {
        let (b, rx) = Background::new(true);
        b.hidden(true);
        b.playback(true, false);
        assert!(rx.try_recv().is_ok());
        assert!(rx.try_recv().is_err());
        b.playback(true, false);
        assert!(rx.try_recv().is_err());
        assert_eq!(next_wait(None, None), None);
        assert_eq!(next_wait(None, Some(GRACE)), Some(GRACE));
        assert_eq!(next_wait(Some(SECOND), Some(GRACE)), Some(SECOND));
    }
}
