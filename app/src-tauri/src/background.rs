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
    // Never hide the controller during playback. A hidden WebView2 can
    // pause muted media, even though the outer window alone does not.
    fn can_apply(&self, idle: bool, now: Instant) -> bool {
        self.idle == idle
            && (!idle
                || self
                    .eligible_since
                    .is_some_and(|since| now.saturating_duration_since(since) >= GRACE))
    }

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

    pub fn focused(&self, visible: Option<bool>, minimized: Option<bool>) {
        if visible == Some(true) && minimized == Some(false) {
            self.hidden(false);
        }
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
        if !state
            .background
            .policy
            .lock()
            .is_ok_and(|p| p.can_apply(idle, Instant::now()))
        {
            return;
        }
        #[cfg(windows)]
        if !idle {
            sync_webview_visibility(&handle, true);
        }
        eval_in_player(&handle, &format!("window.__mirlo?.setIdle({idle})"));
        log_info!("background: idle={idle}");
        #[cfg(windows)]
        if idle {
            sync_webview_visibility(&handle, false);
        }
    });
}

// Hiding the outer Tauri window alone does not set the child controller's
// visibility. Keep scripts and playback live without rendering a hidden view.
#[cfg(windows)]
fn sync_webview_visibility(app: &AppHandle, visible: bool) {
    let Some(window) = crate::main_window(app) else {
        return;
    };
    let handle = app.clone();
    let _ = window.with_webview(move |platform| {
        let state = handle.state::<AppState>();
        if !state
            .background
            .policy
            .lock()
            .is_ok_and(|p| p.can_apply(!visible, Instant::now()))
        {
            return;
        }
        // SAFETY: with_webview runs on the controller's owning thread.
        if unsafe { platform.controller().SetIsVisible(visible) }.is_err() {
            log_info!("background: controller visibility unavailable");
        } else {
            log_info!("background: visible={visible}");
        }
    });
}

// Query only on entry, outside the UI thread. A failed query uses the
// shorter, ordinary idle window.
#[cfg(windows)]
fn low_physical_memory() -> bool {
    use windows::core::{Owned, BOOL};
    use windows::Win32::System::Memory::{
        CreateMemoryResourceNotification, LowMemoryResourceNotification,
        QueryMemoryResourceNotification,
    };
    // SAFETY: the fresh handle is owned here and closed on drop. The
    // synchronous query writes to a live BOOL and retains no pointers.
    unsafe {
        let Ok(handle) = CreateMemoryResourceNotification(LowMemoryResourceNotification) else {
            return false;
        };
        let handle = Owned::new(handle);
        let mut low = BOOL::default();
        QueryMemoryResourceNotification(*handle, &mut low).is_ok() && low.as_bool()
    }
}

#[cfg(windows)]
fn set_memory_target(app: &AppHandle, low: bool) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
    };
    use windows::core::Interface;
    let Some(window) = crate::main_window(app) else {
        return;
    };
    let handle = app.clone();
    let _ = window.with_webview(move |platform| {
        if low
            && !handle
                .state::<AppState>()
                .background
                .policy
                .lock()
                .is_ok_and(|p| p.can_apply(true, Instant::now()))
        {
            return;
        }
        let target = if low {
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
        } else {
            log_info!("background: low memory target={low}");
        }
    });
}

// Repeated trimming can make the browser page memory back in for its own
// scripts. Give WebView2 a bounded window to reclaim resources, then let the
// reduced renderer activity continue without sustained memory pressure.
#[cfg(any(windows, test))]
const TRIM_WINDOW: Duration = Duration::from_secs(15);
#[cfg(any(windows, test))]
const PRESSURE_WINDOW: Duration = Duration::from_secs(50);

#[cfg(any(windows, test))]
#[derive(Default)]
struct MemoryTrim(Option<Instant>);

#[cfg(any(windows, test))]
impl MemoryTrim {
    // Only an actual idle transition can request a lower memory target.
    // A timer or tray update must never restart the trim interval.
    fn step(
        &mut self,
        now: Instant,
        transition: Option<bool>,
        pressure: impl FnOnce() -> bool,
    ) -> (Option<bool>, Option<Duration>) {
        let was_low = self.0.is_some();
        if let Some(idle) = transition {
            self.0 = idle.then(|| {
                now + if pressure() {
                    PRESSURE_WINDOW
                } else {
                    TRIM_WINDOW
                }
            });
        }
        if self.0.is_some_and(|at| at <= now) {
            self.0 = None;
        }
        let low = self.0.is_some();
        (
            (low != was_low).then_some(low),
            self.0.map(|at| at.saturating_duration_since(now)),
        )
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
            let Ok(mut policy) = state.background.policy.lock() else {
                return;
            };
            let (transition, grace) = policy.evaluate(now);
            drop(policy);
            if let Some(idle) = transition {
                apply(&app, idle);
            }
            #[cfg(windows)]
            let grace = {
                let (target, wait) = trim.step(now, transition, low_physical_memory);
                if let Some(low) = target {
                    set_memory_target(&app, low);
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
    fn controller_hides_only_after_grace_and_stale_hides_are_cancelled() {
        let now = Instant::now();
        let mut p = Policy::default();
        p.update(
            now,
            |a| {
                a.enabled = true;
                a.playing = true;
                a.hidden = true;
            },
            false,
        );
        assert_eq!(p.evaluate(now + GRACE), (None, None));
        assert!(!p.can_apply(true, now + GRACE));
        p.update(now + GRACE, |a| a.playing = false, false);
        assert!(!p.can_apply(true, now + GRACE + SECOND));
        assert_eq!(p.evaluate(now + GRACE * 2), (Some(true), None));
        assert!(p.can_apply(true, now + GRACE * 2));
        // A play event arrived while the native callback was queued.
        p.update(now + GRACE * 2, |a| a.playing = true, false);
        assert!(!p.can_apply(true, now + GRACE * 2));
        assert_eq!(p.evaluate(now + GRACE * 2), (Some(false), None));
        assert!(p.can_apply(false, now + GRACE * 2));
        p.update(now + GRACE * 2, |a| a.playing = false, false);
        p.evaluate(now + GRACE * 3);
        p.update(now + GRACE * 3, |a| a.hidden = false, false);
        assert!(!p.can_apply(true, now + GRACE * 3));
    }

    #[test]
    fn focus_from_a_hidden_child_does_not_fake_a_restore_or_reset_grace() {
        let (b, rx) = Background::new(true);
        b.hidden(true);
        rx.try_recv().unwrap();
        let since = b.policy.lock().unwrap().eligible_since.unwrap();
        for (visible, minimized) in [
            (Some(false), Some(false)),
            (Some(true), Some(true)),
            (None, Some(false)),
            (Some(true), None),
        ] {
            b.focused(visible, minimized);
            assert!(rx.try_recv().is_err());
        }
        assert_eq!(
            b.policy.lock().unwrap().evaluate(since + GRACE),
            (Some(true), None)
        );
        b.focused(Some(true), Some(false));
        rx.try_recv().unwrap();
        assert_eq!(
            b.policy.lock().unwrap().evaluate(since + GRACE),
            (Some(false), None)
        );
    }

    #[test]
    fn memory_pressure_is_bounded_and_cancelled_on_early_activation() {
        let t = Instant::now();
        let mut trim = MemoryTrim::default();
        let no_query = || panic!("unexpected memory query");
        assert_eq!(trim.step(t, None, no_query), (None, None));
        assert_eq!(
            trim.step(t, Some(true), || true),
            (Some(true), Some(PRESSURE_WINDOW))
        );
        assert_eq!(
            trim.step(t + SECOND, None, no_query),
            (None, Some(PRESSURE_WINDOW - SECOND))
        );
        assert_eq!(
            trim.step(t + PRESSURE_WINDOW, None, no_query),
            (Some(false), None)
        );
        assert_eq!(trim.step(t + PRESSURE_WINDOW, None, no_query), (None, None));
        trim.step(t + PRESSURE_WINDOW, Some(true), || true);
        assert_eq!(
            trim.step(t + PRESSURE_WINDOW + SECOND, Some(false), no_query),
            (Some(false), None)
        );
        assert_eq!(
            trim.step(t + PRESSURE_WINDOW * 2, None, no_query),
            (None, None)
        );
    }

    #[test]
    fn ordinary_idle_trims_once_then_sleeps_until_activation() {
        let t = Instant::now();
        let mut trim = MemoryTrim::default();
        let no_query = || panic!("unexpected memory query");
        assert_eq!(
            trim.step(t, Some(true), || false),
            (Some(true), Some(TRIM_WINDOW))
        );
        for elapsed in 1..TRIM_WINDOW.as_secs() {
            let delta = SECOND * elapsed as u32;
            assert_eq!(
                trim.step(t + delta, None, no_query),
                (None, Some(TRIM_WINDOW - delta))
            );
        }
        assert_eq!(
            trim.step(t + TRIM_WINDOW, None, no_query),
            (Some(false), None)
        );
        assert_eq!(trim.step(t + GRACE * 100, None, no_query), (None, None));
        assert_eq!(
            trim.step(t + GRACE * 101, Some(false), no_query),
            (None, None)
        );
    }

    #[test]
    fn early_restore_cancels_the_deadline_even_across_a_second_idle_period() {
        let t = Instant::now();
        let mut trim = MemoryTrim::default();
        let no_query = || panic!("unexpected memory query");
        trim.step(t, Some(true), || false);
        assert_eq!(
            trim.step(t + SECOND, Some(false), no_query),
            (Some(false), None)
        );
        assert_eq!(trim.step(t + TRIM_WINDOW, None, no_query), (None, None));
        let later = t + TRIM_WINDOW + GRACE;
        assert_eq!(
            trim.step(later, Some(true), || true),
            (Some(true), Some(PRESSURE_WINDOW))
        );
        assert_eq!(
            trim.step(later + PRESSURE_WINDOW + SECOND, None, no_query),
            (Some(false), None)
        );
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
