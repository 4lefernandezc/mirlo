//! Session-only sleep timer. Wall-clock deadlines include time spent suspended.

use serde_json::{json, Value};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug)]
enum Mode {
    Deadline(u64),
    Track(String),
}

#[derive(Debug, Default)]
pub struct SleepTimer {
    id: u32,
    mode: Option<Mode>,
    pause_pending: bool,
    fade: bool,
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

impl SleepTimer {
    pub fn needs_tick(&self) -> bool {
        matches!(self.mode, Some(Mode::Deadline(_))) || self.pause_pending
    }

    pub fn snapshot(&self) -> Value {
        let (mode, ends_at, video_id) = match &self.mode {
            Some(Mode::Deadline(at)) => ("minutes", Some(*at), None),
            Some(Mode::Track(id)) => ("track", None, Some(id)),
            None if self.pause_pending => ("expired", None, None),
            None => ("off", None, None),
        };
        json!({"id": self.id, "mode": mode, "endsAt": ends_at, "videoId": video_id, "fade": self.fade && self.mode.is_some()})
    }

    pub fn set(&mut self, preset: &str, player: Option<&Value>, now: u64) -> Result<Value, String> {
        self.set_with_fade(preset, player, now, false)
    }

    pub fn set_with_fade(
        &mut self,
        preset: &str,
        player: Option<&Value>,
        now: u64,
        fade: bool,
    ) -> Result<Value, String> {
        let mode = match preset {
            "off" => None,
            "extend" => match self.mode {
                Some(Mode::Deadline(at)) if at > now && at - now <= 1430 * 60_000 => Some(
                    Mode::Deadline(at.checked_add(600_000).ok_or("Invalid timer deadline.")?),
                ),
                _ => return Err("Only running timers up to 1430 minutes can be extended.".into()),
            },
            value if value.parse::<u64>().is_ok_and(|n| (1..=1440).contains(&n)) => {
                let minutes: u64 = preset.parse().map_err(|_| "Invalid timer duration.")?;
                Some(Mode::Deadline(
                    now.checked_add(minutes * 60_000)
                        .ok_or("Invalid timer deadline.")?,
                ))
            }
            "track" => {
                let player = player.ok_or("Choose a loaded track first.")?;
                let id = player["videoId"].as_str().filter(|id| !id.is_empty());
                let duration = player["duration"].as_f64().unwrap_or(0.0);
                if id.is_none()
                    || duration <= 0.0
                    || player["isAd"] == true
                    || player["ended"] == true
                {
                    return Err("Choose a loaded track first.".into());
                }
                Some(Mode::Track(id.unwrap().to_string()))
            }
            _ => return Err("Invalid timer duration.".into()),
        };
        self.id = self
            .id
            .checked_add(1)
            .ok_or("Timer identifier exhausted.")?;
        self.mode = mode;
        if preset != "extend" {
            self.fade = fade && self.mode.is_some();
        }
        self.pause_pending = false;
        Ok(self.snapshot())
    }

    fn finish(&mut self) {
        self.mode = None;
        self.pause_pending = true;
    }

    /// Retry an expired pause until the renderer acknowledges it (also after reconnect).
    pub fn tick(&mut self, now: u64) -> bool {
        if matches!(self.mode, Some(Mode::Deadline(at)) if now >= at) {
            self.finish();
        }
        self.pause_pending
    }

    pub fn on_state(&mut self, kind: &str, data: &Value) -> bool {
        if kind == "sleep-timer-ended" {
            if data["timerId"].as_u64() == Some(self.id as u64)
                && matches!(self.mode, Some(Mode::Track(_)))
            {
                self.finish();
                return true;
            }
        } else if kind == "sleep-timer-paused" {
            if data["timerId"].as_u64() == Some(self.id as u64) {
                self.pause_pending = false;
            }
        } else if matches!(
            kind,
            "time-changed" | "video-src-changed" | "player-api-loaded" | "track-loaded"
        ) && data["isAd"] != true
        {
            if let (Some(Mode::Track(target)), Some(current)) =
                (&self.mode, data["videoId"].as_str())
            {
                if !current.is_empty() && target != current {
                    // A manual track change cancels "this track"; never pause the user's new choice.
                    let _ = self.set("off", None, 0);
                    return true;
                }
            }
        }
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clock_only_runs_for_deadlines_and_unacknowledged_pauses() {
        let mut timer = SleepTimer::default();
        assert!(!timer.needs_tick());
        timer.set("1", None, 1).unwrap();
        assert!(timer.needs_tick());
        timer.set("off", None, 1).unwrap();
        assert!(!timer.needs_tick());
        let state = timer.set("track", Some(&track()), 1).unwrap();
        assert!(!timer.needs_tick());
        let ack = json!({"timerId":state["id"]});
        assert!(timer.on_state("sleep-timer-ended", &ack));
        assert!(timer.needs_tick());
        timer.on_state("sleep-timer-paused", &ack);
        assert!(!timer.needs_tick());
    }

    fn track() -> Value {
        json!({"videoId": "song", "duration": 180, "isAd": false})
    }

    #[test]
    fn custom_deadlines_extend_from_the_original_time_and_keep_fade() {
        let mut timer = SleepTimer::default();
        let first = timer.set_with_fade("7", None, 1000, true).unwrap();
        let later = timer.set("extend", None, 420_000).unwrap();
        assert_eq!(later["endsAt"], 1_021_000);
        assert_eq!(later["fade"], true);
        assert_ne!(later["id"], first["id"]);
        for bad in ["0", "1.5", "1441", "-5"] {
            assert!(timer.set(bad, None, 0).is_err());
        }
        assert_eq!(timer.snapshot(), later);
        assert!(timer.set("extend", None, 1_021_000).is_err());
        assert!(timer.tick(1_021_000));
        assert_eq!(timer.snapshot()["fade"], false);
        timer.set("track", Some(&track()), 0).unwrap();
        assert!(timer.set("extend", None, 0).is_err());
        assert_eq!(timer.snapshot()["mode"], "track");
        timer.set("1440", None, 0).unwrap();
        assert!(timer.set("extend", None, 0).is_err());
    }

    #[test]
    fn deadline_expires_once_acknowledged_and_includes_suspension() {
        let mut timer = SleepTimer::default();
        assert!(!timer.tick(1_000));
        let state = timer.set("15", None, 1_000).unwrap();
        assert_eq!(state["endsAt"], 901_000);
        assert!(!timer.tick(900_999));
        assert!(timer.tick(2_000_000));
        assert_eq!(timer.snapshot()["mode"], "expired");
        assert!(
            timer.tick(2_000_001),
            "keep retrying while the page is unavailable"
        );
        timer.on_state("sleep-timer-paused", &json!({"timerId": state["id"]}));
        assert!(!timer.tick(2_000_002));
        assert_eq!(timer.snapshot()["mode"], "off");
    }

    #[test]
    fn cancel_and_replace_invalidate_old_callbacks() {
        let mut timer = SleepTimer::default();
        let old = timer.set("track", Some(&track()), 0).unwrap();
        timer.set("off", None, 0).unwrap();
        assert!(!timer.on_state("sleep-timer-ended", &json!({"timerId": old["id"]})));
        timer.set("30", None, 0).unwrap();
        assert!(timer.tick(1_800_000));
        timer.on_state("sleep-timer-paused", &json!({"timerId": old["id"]}));
        assert!(timer.tick(1_800_001));
    }

    #[test]
    fn track_timer_ignores_ads_and_cancels_on_another_song() {
        for kind in ["time-changed", "video-src-changed", "player-api-loaded"] {
            let mut timer = SleepTimer::default();
            timer.set("track", Some(&track()), 0).unwrap();
            assert!(!timer.on_state(kind, &json!({"videoId": "ad", "isAd": true})));
            assert_eq!(timer.snapshot()["mode"], "track");
            assert!(timer.on_state(
                kind,
                &json!({"videoId": "new-song", "isAd": false, "paused": true})
            ));
            assert_eq!(timer.snapshot()["mode"], "off");
        }
    }

    #[test]
    fn end_of_track_finishes_only_the_matching_timer() {
        let mut timer = SleepTimer::default();
        let state = timer.set("track", Some(&track()), 0).unwrap();
        assert!(timer.on_state("sleep-timer-ended", &json!({"timerId": state["id"]})));
        assert!(timer.tick(0));
        assert!(!timer.on_state("sleep-timer-ended", &json!({"timerId": state["id"]})));
    }

    #[test]
    fn invalid_requests_leave_the_active_timer_unchanged() {
        let mut timer = SleepTimer::default();
        let original = timer.set("60", None, 0).unwrap();
        for (preset, player) in [
            ("-1", None),
            ("0", None),
            ("99999999999", None),
            ("track", None),
            (
                "track",
                Some(json!({"videoId": "ad", "duration": 30, "isAd": true})),
            ),
            ("track", Some(json!({"videoId": "song", "duration": 0}))),
        ] {
            assert!(timer.set(preset, player.as_ref(), 0).is_err());
            assert_eq!(timer.snapshot(), original);
        }
    }
}
