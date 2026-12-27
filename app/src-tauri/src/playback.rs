//! Playback resume state ("continue where you left off").
//!
//! The shell mirrors the last resumable media snapshot into
//! `playback.json` (throttled to one write every 30 s plus a final write
//! on close/restart), and applies it once per app launch: after the first
//! stable `bridge-ready` of the run the bridge seeks to the saved position,
//! loads the saved video if YouTube Music restored a different one, and
//! restores the play/pause state. Gated by `config.resume_playback`.

use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use crate::logging::log_error;
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// How often the in-playback mirror is written to disk.
const SAVE_THROTTLE: Duration = Duration::from_secs(30);

static LAST_SAVE: Mutex<Option<Instant>> = Mutex::new(None);

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackState {
    /// YouTube video id of the track that was playing.
    #[serde(alias = "video_id")]
    pub video_id: String,
    /// Playback position in seconds.
    pub position: f64,
    /// Whether playback was paused when the state was captured.
    pub paused: bool,
    /// Track title (diagnostics only).
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context: Option<SessionContext>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub section: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionContext {
    pub list: Option<String>,
    pub index: Option<u32>,
    pub rate: Option<f64>,
    pub shuffle: Option<bool>,
    pub repeat_mode: Option<String>,
}
impl SessionContext {
    fn from_report(data: &Value) -> Option<Self> {
        if !data.is_object() {
            return None;
        }
        let list = data["list"]
            .as_str()
            .filter(|s| {
                !s.is_empty()
                    && s.len() <= 256
                    && s.bytes()
                        .all(|c| c.is_ascii_alphanumeric() || b"_-.".contains(&c))
            })
            .map(str::to_owned);
        let index = list
            .as_ref()
            .and_then(|_| data["index"].as_u64())
            .filter(|&i| (1..=100000).contains(&i))
            .map(|i| i as u32);
        Some(Self {
            list,
            index,
            rate: data["rate"].as_f64().filter(|r| (0.25..=2.0).contains(r)),
            shuffle: data["shuffle"].as_bool(),
            repeat_mode: data["repeatMode"]
                .as_str()
                .filter(|m| matches!(*m, "OFF" | "ALL" | "ONE"))
                .map(str::to_owned),
        })
    }
}

impl PlaybackState {
    pub fn limit(&mut self, context: bool, section: bool) {
        if !context {
            self.context = None;
        }
        if !section {
            self.section = None;
        }
    }
}

fn path() -> PathBuf {
    crate::config::app_data_dir().join("playback.json")
}

/// The timer needs the current snapshot (including ads and ended tracks).
/// An exit during an ad or a page load should still save the last song.
#[derive(Default)]
pub struct PlayerState {
    pub current: Option<Value>,
    pub resumable: Option<PlaybackState>,
}

pub(crate) fn is_media_report(kind: &str) -> bool {
    matches!(
        kind,
        "time-changed"
            | "play-or-paused"
            | "video-src-changed"
            | "player-api-loaded"
            | "navigation"
            | "volume-changed"
            | "seeked"
            | "track-loaded"
    )
}

impl PlayerState {
    pub fn is_playing(&self) -> bool {
        self.current
            .as_ref()
            .is_some_and(|v| v["paused"] == false && v["ended"] != true)
    }

    pub fn tray_changed(&self, kind: &str, data: &Value) -> bool {
        if kind == "bridge-ready" {
            return true;
        }
        is_media_report(kind)
            && self.current.as_ref().map_or(true, |old| {
                ["paused", "ended", "title", "isAd"]
                    .iter()
                    .any(|k| old[*k] != data[*k])
            })
    }

    pub fn report(&mut self, kind: &str, data: Value, remember: bool) -> Option<&PlaybackState> {
        if !remember {
            self.resumable = None;
        }
        match kind {
            "bridge-ready" => {
                self.current = None;
                return None;
            }
            _ if is_media_report(kind) => self.current = Some(data),
            _ => return None, // Control messages never replace media snapshots.
        }
        // The tray and sleep timer still need the current track in a discreet
        // session. Never build a resumable snapshot during that session.
        if !remember {
            return None;
        }
        let snapshot = from_player_state(self.current.as_ref()?)?;
        Some(self.resumable.insert(snapshot))
    }
}

fn from_player_state(data: &Value) -> Option<PlaybackState> {
    let video_id = data.get("videoId")?.as_str()?;
    let position = data.get("time")?.as_f64()?;
    if video_id.is_empty()
        || position < 0.0
        || data["isAd"] == true
        || data["ended"] == true
        || data
            .get("duration")
            .is_some_and(|d| d.as_f64().unwrap_or_default() <= 0.0)
    {
        return None;
    }
    Some(PlaybackState {
        context: SessionContext::from_report(&data["context"]),
        section: data["section"]
            .as_str()
            .filter(|p| {
                matches!(
                    *p,
                    "/" | "/explore"
                        | "/library"
                        | "/library/playlists"
                        | "/library/albums"
                        | "/library/songs"
                        | "/library/artists"
                )
            })
            .map(str::to_owned),
        video_id: video_id.to_owned(),
        position,
        paused: data.get("paused")?.as_bool()?,
        title: data
            .get("title")
            .and_then(Value::as_str)
            .map(str::to_string),
    })
}

/// Writes the state unconditionally (close/restart paths).
pub fn save(state: &PlaybackState) {
    let json = match serde_json::to_string_pretty(state) {
        Ok(json) => json,
        Err(err) => {
            log_error!("playback: could not serialize state: {err}");
            return;
        }
    };
    if let Err(err) = std::fs::write(path(), json) {
        log_error!("playback: could not write state: {err}");
    }
}

/// Only copy a snapshot out of the player lock when a write is due.
pub fn save_due() -> bool {
    LAST_SAVE
        .lock()
        .map(|mut last| {
            let now = Instant::now();
            if last.map_or(true, |previous| {
                now.duration_since(previous) >= SAVE_THROTTLE
            }) {
                *last = Some(now);
                true
            } else {
                false
            }
        })
        .unwrap_or(false)
}

/// Reads the saved resume state, if any (missing/invalid files return None).
pub fn load() -> Option<PlaybackState> {
    let text = std::fs::read_to_string(path()).ok()?;
    serde_json::from_str(&text).ok()
}

#[cfg(test)]
mod tests {
    use super::{from_player_state, PlaybackState, PlayerState};
    use serde_json::json;

    #[test]
    fn tray_tracks_status_and_metadata_without_polling_position() {
        let mut state = PlayerState::default();
        let mut song = serde_json::json!({"title":"One","time":1,"paused":false});
        assert!(state.tray_changed("play-or-paused", &song));
        state.report("play-or-paused", song.clone(), false);
        assert!(state.is_playing());
        song["time"] = serde_json::json!(2);
        assert!(!state.tray_changed("time-changed", &song));
        song["ended"] = json!(true);
        assert!(state.tray_changed("time-changed", &song));
        state.report("time-changed", song.clone(), false);
        assert!(!state.is_playing());
        song["title"] = json!("Two");
        assert!(state.tray_changed("time-changed", &song));
        assert!(!state.tray_changed("resume-done", &song));
        state.report("bridge-ready", song.clone(), false);
        assert!(!state.is_playing());
    }

    #[test]
    fn media_reports_move_the_payload_and_borrow_the_saved_snapshot() {
        let mut player = PlayerState::default();
        let song = json!({"videoId":"id","title":"sample","time":4,"paused":false});
        let title = song["title"].as_str().unwrap().as_ptr();
        let saved = player
            .report("time-changed", song, true)
            .unwrap()
            .video_id
            .as_ptr();
        assert_eq!(
            player.current.as_ref().unwrap()["title"]
                .as_str()
                .unwrap()
                .as_ptr(),
            title
        );
        assert_eq!(player.resumable.as_ref().unwrap().video_id.as_ptr(), saved);
    }

    #[test]
    fn parses_a_full_payload() {
        let state = from_player_state(&json!({
            "videoId": "abc123",
            "time": 42.5,
            "paused": true,
            "title": "A song",
        }))
        .expect("should parse");
        assert_eq!(state.video_id, "abc123");
        assert_eq!(state.position, 42.5);
        assert!(state.paused);
        assert_eq!(state.title.as_deref(), Some("A song"));
    }

    #[test]
    fn rejects_payloads_without_a_video_id() {
        assert!(from_player_state(&json!({ "time": 1.0 })).is_none());
        assert!(from_player_state(&json!({ "videoId": "" })).is_none());
        assert!(from_player_state(&json!({ "videoId": null })).is_none());
    }

    #[test]
    fn incomplete_media_does_not_invent_a_playing_position() {
        for data in [
            json!({"videoId": "x"}),
            json!({"videoId": "x", "time": 0}),
            json!({"videoId": "x", "time": -1, "paused": true}),
            json!({"videoId": "x", "time": 0, "paused": true, "duration": null}),
        ] {
            assert!(from_player_state(&data).is_none());
        }
    }

    #[test]
    fn discreet_playback_keeps_the_track_timer_but_never_produces_a_save() {
        let mut player = PlayerState::default();
        let mut timer = crate::sleep_timer::SleepTimer::default();
        let normal = json!({"videoId":"normal","time":23,"duration":90,"paused":true});
        let private = json!({"videoId":"private","time":12,"duration":90,"paused":false});
        assert!(player
            .report("track-loaded", normal.clone(), true)
            .is_some());
        for kind in ["track-loaded", "time-changed", "play-or-paused", "seeked"] {
            assert!(player.report(kind, private.clone(), false).is_none());
            assert!(player.resumable.is_none());
        }
        let snapshot = timer.set("track", player.current.as_ref(), 0).unwrap();
        assert_eq!(snapshot["videoId"], "private");
        assert!(player
            .report("resume-done", private.clone(), true)
            .is_none());
        assert!(player.resumable.is_none());
        assert!(player
            .report("time-changed", normal.clone(), true)
            .is_some());
    }

    #[test]
    fn control_reports_preserve_the_paused_song_and_timer_eligibility() {
        let mut player = PlayerState::default();
        let mut timer = crate::sleep_timer::SleepTimer::default();
        let song = json!({"videoId": "song", "time": 94, "paused": true, "duration": 210});
        let saved = player
            .report("play-or-paused", song.clone(), true)
            .unwrap()
            .clone();
        assert_eq!(saved.position, 94.0);
        assert!(saved.paused);
        let ack = json!({"videoId": "song", "ok": true, "reason": "done"});
        assert!(player.report("resume-done", ack, true).is_none());
        assert!(player.report("unknown", song.clone(), true).is_none());
        assert_eq!(player.current.as_ref(), Some(&song));
        assert!(timer.set("track", player.current.as_ref(), 0).is_ok());
        for (kind, data) in [
            (
                "time-changed",
                json!({"videoId":"ad", "isAd":true, "time":2, "duration":15, "paused":false}),
            ),
            (
                "video-src-changed",
                json!({"videoId":"song", "ended":true, "time":210, "duration":210, "paused":true}),
            ),
            ("bridge-ready", json!({})),
        ] {
            assert!(player.report(kind, data, true).is_none());
            assert!(timer.set("track", player.current.as_ref(), 0).is_err());
            assert_eq!(player.resumable.as_ref(), Some(&saved));
        }
        assert!(player.current.is_none());
    }

    #[test]
    fn session_context_is_bounded_and_can_be_discarded() {
        let mut data = json!({"videoId":"one","time":20,"paused":true,"section":"/library","context":{"list":"PL_demo-1","index":4,"rate":1.25,"shuffle":false,"repeatMode":"ONE"}});
        let mut saved = from_player_state(&data).unwrap();
        assert_eq!(saved.context.as_ref().unwrap().index, Some(4));
        assert_eq!(saved.section.as_deref(), Some("/library"));
        saved.limit(false, false);
        assert!(saved.context.is_none() && saved.section.is_none());
        data["context"] = json!({"list":"a&b","index":1,"rate":30,"repeatMode":"other"});
        data["section"] = json!("/search?q=private");
        let saved = from_player_state(&data).unwrap();
        let ctx = saved.context.unwrap();
        assert!(
            ctx.list.is_none()
                && ctx.index.is_none()
                && ctx.rate.is_none()
                && ctx.repeat_mode.is_none()
                && saved.section.is_none()
        );
    }
    #[test]
    fn wire_format_is_camel_case_and_legacy_files_still_load() {
        let state = PlaybackState {
            video_id: "x".to_string(),
            position: 1.5,
            paused: false,
            title: None,
            context: None,
            section: None,
        };
        let json = serde_json::to_string(&state).expect("serializes");
        assert!(
            json.contains("\"videoId\""),
            "camelCase for the bridge: {json}"
        );

        // Files written by older builds used snake_case.
        let legacy: PlaybackState =
            serde_json::from_str(r#"{"video_id":"x","position":1.5,"paused":false,"title":null}"#)
                .expect("legacy file loads");
        assert_eq!(legacy.video_id, "x");
    }
}
