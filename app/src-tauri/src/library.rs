//! Local references only. Never retain player URLs, cookies or media sources.
use crate::{logging::log_error, startup, AppState};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeSet, HashMap};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const MAX_SAVED: usize = 2000;
const MAX_HISTORY: usize = 5000;
const MAX_COLLECTIONS: usize = 64;
const MAX_BYTES: u64 = 24 * 1024 * 1024;
const PAGE: usize = 25;
const INVALID: &str = "Invalid library item.";
const MISSING: &str = "This item is no longer available.";
const FULL: &str = "The local library limit has been reached.";
const WRITE: &str = "Could not save the local library.";
const READ: &str = "Could not read the local library. The original file was preserved.";

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn clean(text: &str, length: usize) -> String {
    text.trim()
        .chars()
        .filter(|c| !c.is_control())
        .take(length)
        .collect::<String>()
        .trim()
        .to_owned()
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Item {
    link: String,
    kind: String,
    title: String,
    artist: String,
}

impl Item {
    fn new(link: &str, title: &str, artist: &str, hint: &str) -> Option<Self> {
        let title = clean(title, 180);
        if title.is_empty() {
            return None;
        }
        let url = tauri::Url::parse(&startup::music_link(link)?).ok()?;
        let param = |key: &str| {
            url.query_pairs()
                .find(|(name, _)| name == key)
                .map(|(_, id)| id.into_owned())
        };
        let (kind, path) = match url.path() {
            "/watch" => {
                let id = param("v")?;
                if !valid_id(&id) {
                    return None;
                }
                ("track", format!("/watch?v={id}"))
            }
            "/playlist" => {
                let id = param("list")?;
                let album = hint == "album" || (hint != "playlist" && id.starts_with("OLAK5uy"));
                (
                    if album { "album" } else { "playlist" },
                    format!("/playlist?list={id}"),
                )
            }
            path => {
                let (section, id) = path.strip_prefix('/')?.split_once('/')?;
                let kind = match section {
                    "channel" | "artist" => "artist",
                    "album" => "album",
                    "browse" if matches!(hint, "album" | "artist" | "playlist") => hint,
                    "browse" if id.starts_with("UC") => "artist",
                    "browse" if id.starts_with("VL") => "playlist",
                    "browse" => "album",
                    _ => return None,
                };
                (kind, path.to_owned())
            }
        };
        Some(Self {
            link: format!("https://music.youtube.com{path}"),
            kind: kind.into(),
            title,
            artist: clean(artist, 120),
        })
    }

    fn current(data: &Value) -> Option<Self> {
        let id = media_id(data)?;
        Self::new(
            &format!("https://music.youtube.com/watch?v={id}"),
            data["title"].as_str()?,
            data["artist"].as_str().unwrap_or_default(),
            "track",
        )
    }

    fn valid(&self) -> bool {
        Self::new(&self.link, &self.title, &self.artist, &self.kind).as_ref() == Some(self)
    }
}

fn valid_id(id: &str) -> bool {
    id.len() == 11
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
}

fn media_id(data: &Value) -> Option<&str> {
    let id = data["videoId"].as_str()?;
    (data["isAd"] == false && valid_id(id)).then_some(id)
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Saved {
    item: Item,
    favorite: bool,
    later: bool,
    collections: BTreeSet<String>,
}

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
enum Outcome {
    Partial,
    Finished,
    Skipped,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Listen {
    id: u64,
    item: Item,
    started: u64,
    milliseconds: u64,
    outcome: Outcome,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Catalog {
    version: u8,
    recording: bool,
    days: u16,
    serial: u64,
    collections: BTreeSet<String>,
    saved: Vec<Saved>,
    history: Vec<Listen>,
}

impl Default for Catalog {
    fn default() -> Self {
        Self {
            version: 1,
            recording: false,
            days: 30,
            serial: 0,
            collections: BTreeSet::new(),
            saved: vec![],
            history: vec![],
        }
    }
}

fn valid_name(name: &str) -> bool {
    !name.is_empty() && clean(name, 48) == name
}

impl Catalog {
    fn valid(&self) -> bool {
        let mut links = BTreeSet::new();
        let mut previous = 0;
        self.version == 1
            && matches!(self.days, 0 | 7 | 30 | 90)
            && self.serial < (1 << 53)
            && self.saved.len() <= MAX_SAVED
            && self.history.len() <= MAX_HISTORY
            && self.collections.len() <= MAX_COLLECTIONS
            && self.collections.iter().all(|s| valid_name(s))
            && self.saved.iter().all(|s| {
                s.item.valid()
                    && links.insert(&s.item.link)
                    && s.collections.is_subset(&self.collections)
            })
            && self.history.iter().all(|h| {
                let ok = h.id > previous
                    && h.id <= self.serial
                    && h.item.kind == "track"
                    && h.item.valid();
                previous = h.id;
                ok
            })
    }

    fn read(path: &Path) -> Option<Self> {
        let file = match fs::File::open(path) {
            Ok(file) => file,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Some(Self::default()),
            Err(_) => return None,
        };
        let mut bytes = Vec::new();
        file.take(MAX_BYTES + 1).read_to_end(&mut bytes).ok()?;
        if bytes.len() as u64 > MAX_BYTES {
            return None;
        }
        serde_json::from_slice::<Self>(&bytes)
            .ok()
            .filter(Self::valid)
    }

    fn write(&self, path: &Path) -> Result<(), &'static str> {
        let bytes = serde_json::to_vec(self).map_err(|_| WRITE)?;
        if bytes.len() as u64 > MAX_BYTES {
            return Err(FULL);
        }
        let tmp = path.with_extension("json.tmp");
        // A previous interrupted write is never the authoritative copy.
        if tmp.exists() {
            fs::remove_file(&tmp).map_err(|_| WRITE)?;
        }
        let mut file = fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&tmp)
            .map_err(|_| WRITE)?;
        let result = file.write_all(&bytes).and_then(|_| file.sync_all());
        drop(file);
        if result.and_then(|_| fs::rename(&tmp, path)).is_err() {
            let _ = fs::remove_file(tmp);
            return Err(WRITE);
        }
        Ok(())
    }

    fn prune(&mut self, now: u64) -> bool {
        if self.days == 0 {
            return false;
        }
        let before = self.history.len();
        let cutoff = now.saturating_sub(u64::from(self.days) * 86_400_000);
        self.history.retain(|h| h.started >= cutoff);
        before != self.history.len()
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", tag = "action", deny_unknown_fields)]
pub enum Request {
    List,
    Save {
        link: String,
        title: String,
        artist: String,
        kind: String,
    },
    Mark {
        link: String,
        mark: String,
        enabled: bool,
        listen: Option<u64>,
        #[serde(default)]
        playing: bool,
    },
    Forget {
        link: String,
        #[serde(default)]
        playing: bool,
    },
    Create {
        name: String,
    },
    Rename {
        name: String,
        to: String,
    },
    RemoveCollection {
        name: String,
    },
    Recording {
        enabled: bool,
    },
    Retention {
        days: u16,
    },
    DeleteListen {
        id: u64,
    },
    ClearHistory,
}

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct Query {
    view: String,
    filter: String,
    search: String,
    page: usize,
}

impl Catalog {
    fn add(&mut self, item: Item) -> Result<&mut Saved, &'static str> {
        if self.saved.len() >= MAX_SAVED {
            return Err(FULL);
        }
        self.saved.push(Saved {
            item,
            favorite: false,
            later: false,
            collections: BTreeSet::new(),
        });
        Ok(self.saved.last_mut().unwrap())
    }

    fn edit(&mut self, request: Request, current: Option<&Item>) -> Result<(), &'static str> {
        match request {
            Request::Save {
                link,
                title,
                artist,
                kind,
            } => {
                let item = Item::new(&link, &title, &artist, &kind).ok_or(INVALID)?;
                if let Some(saved) = self.saved.iter_mut().find(|s| s.item.link == item.link) {
                    saved.item = item;
                } else {
                    self.add(item)?;
                }
            }
            Request::Mark {
                link,
                mark,
                enabled,
                listen,
                ..
            } => {
                let collection = mark
                    .strip_prefix("collection:")
                    .filter(|name| self.collections.contains(*name));
                if !matches!(mark.as_str(), "favorite" | "later" | "saved") && collection.is_none()
                {
                    return Err(MISSING);
                }
                let saved = if let Some(i) = self.saved.iter().position(|s| s.item.link == link) {
                    &mut self.saved[i]
                } else {
                    let item = match listen {
                        Some(id) => self.history.iter().find(|h| h.id == id).map(|h| &h.item),
                        None => current,
                    };
                    self.add(
                        item.filter(|i| enabled && i.link == link)
                            .ok_or(MISSING)?
                            .clone(),
                    )?
                };
                match mark.as_str() {
                    "favorite" => saved.favorite = enabled,
                    "later" => saved.later = enabled,
                    "saved" => {}
                    _ => {
                        let name = collection.unwrap();
                        if enabled {
                            saved.collections.insert(name.into());
                        } else {
                            saved.collections.remove(name);
                        }
                    }
                }
            }
            Request::Forget { link, .. } => self.saved.retain(|s| s.item.link != link),
            Request::Create { name } => {
                if self.collections.len() >= MAX_COLLECTIONS {
                    return Err(FULL);
                }
                self.insert_name(name)?;
            }
            Request::Rename { name, to } => {
                if !self.collections.remove(&name) {
                    return Err(MISSING);
                }
                if let Err(err) = self.insert_name(to.clone()) {
                    self.collections.insert(name);
                    return Err(err);
                }
                for saved in &mut self.saved {
                    if saved.collections.remove(&name) {
                        saved.collections.insert(to.clone());
                    }
                }
            }
            Request::RemoveCollection { name } => {
                self.collections.remove(&name);
                for saved in &mut self.saved {
                    saved.collections.remove(&name);
                }
            }
            Request::Recording { enabled } => self.recording = enabled,
            Request::Retention { days } if matches!(days, 0 | 7 | 30 | 90) => self.days = days,
            Request::DeleteListen { id } => self.history.retain(|h| h.id != id),
            Request::ClearHistory => self.history.clear(),
            _ => return Err(INVALID),
        }
        Ok(())
    }

    fn insert_name(&mut self, name: String) -> Result<(), &'static str> {
        if !valid_name(&name)
            || self
                .collections
                .iter()
                .any(|n| n.to_lowercase() == name.to_lowercase())
        {
            return Err("Choose a unique collection name (1–48 characters).");
        }
        self.collections.insert(name);
        Ok(())
    }
}

// Keep quick search separate from the paginated library. It needs no
// play counts, timestamps or collection memberships for each result.
fn search_key(text: &str) -> String {
    text.chars()
        .flat_map(char::to_lowercase)
        .map(|c| match c {
            'á' => 'a',
            'é' => 'e',
            'í' => 'i',
            'ó' => 'o',
            'ú' | 'ü' => 'u',
            'ñ' => 'n',
            _ => c,
        })
        .collect()
}

impl Catalog {
    fn quick(&self, search: &str, current: Option<&Item>, discreet: bool) -> Value {
        let key = search_key(search);
        let words: Vec<_> = key.split_whitespace().collect();
        let matches = |value: &str| {
            let normalized = search_key(value);
            words.iter().all(|word| normalized.contains(word))
        };
        let mut entries = Vec::new();
        let mut seen = BTreeSet::new();
        let limit = if words.is_empty() { 4 } else { 10 };
        let recent = self
            .history
            .iter()
            .rev()
            .take(if discreet || words.is_empty() {
                0
            } else {
                MAX_HISTORY
            });
        for (item, history) in self
            .saved
            .iter()
            .rev()
            .map(|s| (&s.item, false))
            .chain(recent.map(|h| (&h.item, true)))
        {
            if !seen.contains(&item.link)
                && (words.is_empty() || matches(&format!("{} {}", item.title, item.artist)))
            {
                seen.insert(&item.link);
                entries.push(json!({"item":item,"history":history}));
                if entries.len() == limit {
                    break;
                }
            }
        }
        let collections: Vec<_> = self
            .collections
            .iter()
            .filter(|name| matches(name))
            .take(5)
            .collect();
        let playing=current.filter(|_|!discreet).map(|item|{
            let marks=self.saved.iter().find(|s|s.item.link==item.link);
            json!({"item":item,"favorite":marks.is_some_and(|s|s.favorite),"later":marks.is_some_and(|s|s.later)})
        });
        json!({"entries":entries,"collections":collections,"current":playing})
    }

    fn view(&self, query: Query, current: Option<&Item>, discreet: bool) -> Value {
        if query.view == "quick" {
            return self.quick(&query.search, current, discreet);
        }
        let mut counts = HashMap::new();
        for h in &self.history {
            *counts.entry(&h.item.link).or_insert(0) += 1;
        }
        let saved: HashMap<_, _> = self.saved.iter().map(|s| (&s.item.link, s)).collect();
        let row = |item: &Item, listen: Option<&Listen>| {
            let marks = saved.get(&item.link);
            json!({"item":item,"saved":marks.is_some(),"favorite":marks.is_some_and(|s|s.favorite),
                "later":marks.is_some_and(|s|s.later),"collections":marks.map(|s|&s.collections),
                "plays":counts.get(&item.link).unwrap_or(&0),
                "listen":listen.map(|h|json!({"id":h.id,"started":h.started,"milliseconds":h.milliseconds,"outcome":h.outcome}))})
        };
        let search = query.search.trim().to_lowercase();
        let matches = |item: &Item| {
            search.is_empty()
                || item.title.to_lowercase().contains(&search)
                || item.artist.to_lowercase().contains(&search)
        };
        let mut rows = Vec::new();
        if query.view == "history" {
            for h in self.history.iter().rev() {
                let show = match query.filter.as_str() {
                    "skipped" => h.outcome == Outcome::Skipped,
                    "finished" => h.outcome == Outcome::Finished,
                    "partial" => h.outcome == Outcome::Partial,
                    _ => true,
                };
                if show && matches(&h.item) {
                    rows.push((&h.item, Some(h)));
                }
            }
        } else {
            for s in self.saved.iter().rev() {
                let show = match query.view.as_str() {
                    "favorite" => s.favorite,
                    "later" => s.later,
                    name if name.starts_with("collection:") => s.collections.contains(&name[11..]),
                    _ => true,
                };
                if show
                    && (query.filter.is_empty() || query.filter == s.item.kind)
                    && matches(&s.item)
                {
                    rows.push((&s.item, None));
                }
            }
        }
        let total = rows.len();
        let page = query.page.min(total.saturating_sub(1) / PAGE);
        let entries: Vec<_> = rows
            .into_iter()
            .skip(page * PAGE)
            .take(PAGE)
            .map(|(i, h)| row(i, h))
            .collect();
        json!({"entries":entries,"page":page,"pages":total.div_ceil(PAGE),"total":total,
            "current":current.map(|i|row(i,None)), "collections":self.collections,
            "history":self.history.len(),"recording":self.recording,"days":self.days,"discreet":discreet})
    }
}

// A listen only starts after observed progress. A pause, seek or ad breaks
// the timing sample, not the listen. Never infer elapsed time from a seek.
struct Active {
    video: String,
    sample: Option<(Instant, f64)>,
    id: Option<u64>,
    near_end: bool,
}

#[derive(Default)]
struct Tracker {
    active: Option<Active>,
}

impl Tracker {
    fn observe(
        &mut self,
        data: &mut Catalog,
        kind: &str,
        event: &Value,
        at: Instant,
        now: u64,
    ) -> bool {
        if kind == "bridge-ready" {
            self.active = None;
            return false;
        }
        if !crate::playback::is_media_report(kind) {
            return false;
        }
        let Some(video) = media_id(event) else {
            if let Some(active) = &mut self.active {
                active.sample = None;
            }
            return false;
        };
        let mut changed = false;
        if let Some(old) = &self.active {
            let ended = event["ended"] == true;
            if old.video != video || ended {
                if let Some(last) = data
                    .history
                    .last_mut()
                    .filter(|last| Some(last.id) == old.id)
                {
                    last.outcome = if old.near_end || (ended && old.video == video) {
                        Outcome::Finished
                    } else {
                        Outcome::Skipped
                    };
                    changed = true;
                }
                self.active = None;
            }
        }
        if event["ended"] == true {
            return changed;
        }
        let active = self.active.get_or_insert_with(|| Active {
            video: video.into(),
            sample: None,
            id: None,
            near_end: false,
        });
        let pos = event["time"].as_f64().filter(|v| *v >= 0.);
        if event["paused"] != false || kind == "seeked" || pos.is_none() {
            active.sample = None;
            return changed;
        }
        let pos = pos.unwrap();
        if kind != "time-changed" {
            if kind == "play-or-paused" {
                active.sample = Some((at, pos));
            }
            return changed;
        }
        active.near_end = event["duration"]
            .as_f64()
            .is_some_and(|d| d > 0. && pos >= 0.9 * d);
        let Some((before, previous)) = active.sample.replace((at, pos)) else {
            return changed;
        };
        let delta = at.saturating_duration_since(before);
        if delta.is_zero()
            || delta > Duration::from_secs(5)
            || pos <= previous
            || pos - previous > delta.as_secs_f64() * 4. + 0.25
        {
            return changed;
        }
        if active.id.is_none() {
            let Some(item) = Item::current(event) else {
                return changed;
            };
            if data.serial >= (1 << 53) - 1 {
                return changed;
            }
            data.serial += 1;
            active.id = Some(data.serial);
            if data.history.len() == MAX_HISTORY {
                data.history.remove(0);
            }
            data.history.push(Listen {
                id: data.serial,
                item,
                started: now,
                milliseconds: 0,
                outcome: Outcome::Partial,
            });
        }
        // If a user deleted this play, don't recreate it at the next tick.
        if let Some(last) = data
            .history
            .last_mut()
            .filter(|last| Some(last.id) == active.id)
        {
            last.milliseconds = last.milliseconds.saturating_add(delta.as_millis() as u64);
            return true;
        }
        changed
    }
}

pub struct Library {
    path: PathBuf,
    data: Option<Catalog>,
    tracker: Tracker,
    dirty: bool,
    last_write: Option<Instant>,
    last_prune: Instant,
    save_failed: bool,
}

impl Library {
    pub fn open(path: PathBuf) -> Self {
        let mut data = Catalog::read(&path);
        let dirty = data.as_mut().is_some_and(|d| d.prune(now_ms()));
        let mut library = Self {
            path,
            data,
            dirty,
            tracker: Tracker::default(),
            last_write: None,
            last_prune: Instant::now(),
            save_failed: false,
        };
        library.flush();
        library
    }

    pub fn flush(&mut self) {
        if !self.dirty {
            return;
        }
        self.last_write = Some(Instant::now());
        if self
            .data
            .as_ref()
            .is_some_and(|data| data.write(&self.path).is_ok())
        {
            self.dirty = false;
            self.save_failed = false;
        } else {
            self.save_failed = true;
            log_error!("could not save local history");
        }
    }

    pub fn interrupt(&mut self) {
        self.tracker.active = None;
        self.flush();
    }

    pub fn report(&mut self, kind: &str, event: &Value, discreet: bool) -> bool {
        if discreet {
            return false;
        }
        let Some(data) = &mut self.data else {
            return false;
        };
        if !data.recording && data.history.is_empty() {
            return false;
        }
        let serial = data.serial;
        let at = Instant::now();
        let now = now_ms();
        if self.last_prune.elapsed() >= Duration::from_secs(3600) {
            self.last_prune = at;
            self.dirty |= data.prune(now);
        }
        if data.recording {
            self.dirty |= self.tracker.observe(data, kind, event, at, now);
        }
        let changed = serial != data.serial;
        if self.dirty
            && self
                .last_write
                .map_or(true, |t| t.elapsed() >= Duration::from_secs(60))
        {
            self.flush();
        }
        changed
    }

    fn manage(
        &mut self,
        request: Request,
        query: Query,
        current: Option<&Item>,
        discreet: bool,
    ) -> Result<Value, &'static str> {
        let data = self.data.as_mut().ok_or(READ)?;
        // A track change or a discreet session can invalidate a visible
        // Now playing row even when the same song is already in Saved.
        let playing_link = match &request {
            Request::Mark { link, playing, .. } if *playing || query.view == "quick" => Some(link),
            Request::Forget {
                link,
                playing: true,
            } => Some(link),
            _ => None,
        };
        if let Some(link) = playing_link {
            if discreet || !current.is_some_and(|item| item.link == *link) {
                return Err(MISSING);
            }
        }
        let now = now_ms();
        if !matches!(request, Request::List) {
            let mut next = data.clone();
            next.prune(now);
            next.edit(request, current)?;
            next.prune(now);
            next.write(&self.path)?;
            if data.recording != next.recording {
                self.tracker.active = None;
            }
            *data = next;
            self.dirty = false;
            self.save_failed = false;
            self.last_write = Some(Instant::now());
        } else if data.prune(now) {
            self.dirty = true;
            if !discreet {
                self.save_failed = data.write(&self.path).is_err();
                self.dirty = self.save_failed;
            }
        }
        let mut view = data.view(query, current, discreet);
        view["saveFailed"] = json!(self.save_failed);
        Ok(view)
    }
}

#[tauri::command]
pub async fn manage_library(
    state: tauri::State<'_, AppState>,
    request: Request,
    query: Query,
) -> Result<Value, &'static str> {
    let session = state.session.lock().map_err(|_| READ)?;
    let current = if session.discreet {
        None
    } else {
        state
            .player
            .lock()
            .map_err(|_| READ)?
            .current
            .as_ref()
            .and_then(Item::current)
    };
    state.library.lock().map_err(|_| READ)?.manage(
        request,
        query,
        current.as_ref(),
        session.discreet,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    const A: &str = "abcdefghijk";
    const B: &str = "zyxwvutsrqp";
    fn song(id: &str, pos: u64) -> Value {
        json!({"videoId":id,"title":"Test","artist":"One","time":pos,"duration":100,
           "paused":false,"ended":false,"isAd":false,"src":"private","url":"private"})
    }
    fn request(data: Value) -> Request {
        serde_json::from_value(data).unwrap()
    }
    fn fixture(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "mirlo-library-{}-{name}-{}",
            std::process::id(),
            now_ms()
        ));
        fs::create_dir(&root).unwrap();
        root.join("music-library.json")
    }

    #[test]
    fn only_canonical_music_references_and_bounded_metadata_are_saved() {
        for (path, expected) in [
            ("watch?v=abcdefghijk&list=another&t=5s&si=private", "track"),
            ("channel/UC123", "artist"),
            ("browse/UC123", "artist"),
            ("browse/MPRE123", "album"),
            ("playlist?list=PL01&token=private", "playlist"),
            ("playlist?list=OLAK5uy123", "album"),
            ("album/test", "album"),
            ("artist/test", "artist"),
        ] {
            let i = Item::new(
                &format!("https://music.youtube.com/{path}"),
                &"x".repeat(200),
                " One\n",
                "",
            )
            .unwrap();
            assert_eq!(i.kind, expected);
            assert_eq!(i.title.len(), 180);
            assert_eq!(i.artist, "One");
            assert!(!i.link.contains('&'));
            assert!(i.valid());
        }
        for link in [
            "https://music.youtube.com/watch?v=bad",
            "https://other.example/album/x",
            "https://music.youtube.com/browse/%2F",
            "javascript:alert(1)",
            "https://music.youtube.com/watch?v=abc.defg123",
        ] {
            assert!(Item::new(link, "Track", "", "").is_none());
        }
        for (field, value) in [
            ("title", json!(" ")),
            ("isAd", json!(true)),
            ("isAd", Value::Null),
            ("videoId", json!("x&list=abcd")),
        ] {
            let mut event = song(A, 0);
            event[field] = value;
            assert!(Item::current(&event).is_none());
        }
    }

    #[test]
    fn quick_search_matches_multiple_words_deduplicates_and_respects_discreet_mode() {
        let mut data = Catalog::default();
        let mut item = Item::current(&song(A, 1)).unwrap();
        item.title = "Canción".into();
        item.artist = "Peña".into();
        let entry = data.add(item.clone()).unwrap();
        entry.favorite = true;
        data.collections.insert("Canción de Peña".into());
        let other = Item {
            link: Item::current(&song(B, 1)).unwrap().link,
            ..item.clone()
        };
        for (index, track) in [item.clone(), other.clone(), other].into_iter().enumerate() {
            data.history.push(Listen {
                id: index as u64 + 1,
                item: track,
                started: 10,
                milliseconds: 42,
                outcome: Outcome::Partial,
            });
        }
        let view = |s: &str, discreet| {
            data.view(
                Query {
                    view: "quick".into(),
                    search: s.into(),
                    ..Default::default()
                },
                Some(&item),
                discreet,
            )
        };
        let result = view("pena CANCION", false);
        assert_eq!(result["entries"].as_array().unwrap().len(), 2);
        assert_eq!(result["entries"][0]["history"], false);
        assert_eq!(result["entries"][1]["history"], true);
        assert!(result["entries"][1].get("started").is_none());
        assert_eq!(result["current"]["favorite"], true);
        assert_eq!(result["collections"].as_array().unwrap().len(), 1);
        assert_eq!(view("", false)["entries"].as_array().unwrap().len(), 1);
        let private = view("canción", true);
        assert!(private["current"].is_null());
        assert_eq!(private["entries"].as_array().unwrap().len(), 1);
        assert!(view("unknown", false)["entries"]
            .as_array()
            .unwrap()
            .is_empty());
    }

    #[test]
    fn now_playing_rejects_stale_edits_without_blocking_the_saved_list() {
        let path = fixture("now-playing");
        let mut lib = Library::open(path.clone());
        let first = Item::current(&song(A, 1)).unwrap();
        let second = Item::current(&song(B, 1)).unwrap();
        lib.data.as_mut().unwrap().add(first.clone()).unwrap();
        for action in [
            json!({"action":"mark","link":first.link,"playing":true,"mark":"later","enabled":true}),
            json!({"action":"forget","link":first.link,"playing":true}),
        ] {
            assert_eq!(
                lib.manage(
                    request(action.clone()),
                    Query::default(),
                    Some(&second),
                    false
                ),
                Err(MISSING)
            );
            assert_eq!(
                lib.manage(request(action), Query::default(), None, true),
                Err(MISSING)
            );
        }
        assert!(!path.exists());
        let mark = request(
            json!({"action":"mark","link":first.link,"playing":false,"mark":"later","enabled":true}),
        );
        lib.manage(mark, Query::default(), None, true).unwrap();
        assert!(Catalog::read(&path).unwrap().saved[0].later);
        fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }

    #[test]
    fn palette_marks_recheck_the_track_and_discreet_mode_before_writing() {
        let path = fixture("palette");
        let mut lib = Library::open(path.clone());
        let first = Item::current(&song(A, 1)).unwrap();
        let second = Item::current(&song(B, 1)).unwrap();
        lib.data.as_mut().unwrap().add(first.clone()).unwrap();
        let mut mark = |current: Option<&Item>, discreet| {
            lib.manage(
                Request::Mark {
                    link: first.link.clone(),
                    mark: "favorite".into(),
                    enabled: true,
                    listen: None,
                    playing: false,
                },
                Query {
                    view: "quick".into(),
                    ..Default::default()
                },
                current,
                discreet,
            )
        };
        assert_eq!(mark(Some(&second), false), Err(MISSING));
        assert_eq!(mark(None, false), Err(MISSING));
        assert_eq!(mark(Some(&first), true), Err(MISSING));
        assert!(!path.exists());
        assert_eq!(
            mark(Some(&first), false).unwrap()["current"]["favorite"],
            true
        );
        assert!(Catalog::read(&path).unwrap().saved[0].favorite);
        fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }

    #[test]
    fn marks_are_independent_and_collection_changes_preserve_saved_items() {
        let item = Item::current(&song(A, 0)).unwrap();
        let mut data = Catalog::default();
        let mut edit = |action| data.edit(request(action), Some(&item));
        edit(json!({"action":"create","name":"Road"})).unwrap();
        assert!(edit(json!({"action":"create","name":"road"})).is_err());
        assert!(edit(json!({"action":"create","name":"  "})).is_err());
        for mark in ["favorite", "later", "collection:Road", "favorite"] {
            edit(json!({"action":"mark","mark":mark,"enabled":true,"link":item.link})).unwrap();
        }
        edit(json!({"action":"save","link":format!("{}&t=6",item.link),"kind":"","artist":"One","title":"Edited"})).unwrap();
        edit(json!({"action":"rename","name":"Road","to":"Trip"})).unwrap();
        edit(json!({"action":"mark","mark":"later","enabled":false,"link":item.link})).unwrap();
        let query = Query {
            view: "collection:Trip".into(),
            search: "ONE".into(),
            ..Default::default()
        };
        let result = data.view(query, None, false);
        assert_eq!(result["total"], 1);
        let row = &result["entries"][0];
        assert_eq!(row["favorite"], true);
        assert_eq!(row["later"], false);
        assert_eq!(row["item"]["title"], "Edited");
        data.edit(
            request(json!({"action":"removeCollection","name":"Trip"})),
            None,
        )
        .unwrap();
        assert!(data.saved[0].collections.is_empty());
        assert!(data.saved[0].favorite);
        data.edit(
            Request::Forget {
                link: item.link.clone(),
                playing: false,
            },
            None,
        )
        .unwrap();
        assert!(data.saved.is_empty());
        assert!(data
            .edit(
                request(json!({"action":"mark","link":item.link,"mark":"saved","enabled":true})),
                None
            )
            .is_err());
    }

    #[test]
    fn history_requires_progress_and_does_not_count_ads_pauses_stalls_or_seeks() {
        let mut tracker = Tracker::default();
        let mut data = Catalog::default();
        let start = Instant::now();
        let mut tick = |second, kind, event: Value| {
            tracker.observe(
                &mut data,
                kind,
                &event,
                start + Duration::from_secs(second),
                second * 1000,
            )
        };
        let mut paused = song(A, 0);
        paused["paused"] = json!(true);
        let mut ad = song(B, 3);
        ad["isAd"] = json!(true);
        assert!(!tick(0, "volume-changed", song(A, 0)));
        assert!(!tick(1, "time-changed", paused.clone()));
        assert!(!tick(2, "time-changed", ad.clone()));
        assert!(!tick(3, "time-changed", song(A, 0)));
        assert!(!tick(4, "time-changed", song(A, 0)));
        assert!(tick(5, "time-changed", song(A, 1)));
        assert!(!tick(6, "plugins-ready", song(B, 0)));
        assert!(!tick(7, "time-changed", ad));
        assert!(!tick(8, "time-changed", song(A, 2)));
        assert!(!tick(9, "seeked", song(A, 80)));
        assert!(!tick(10, "time-changed", song(A, 81)));
        assert!(!tick(11, "play-or-paused", paused));
        assert!(!tick(12, "play-or-paused", song(A, 81)));
        assert!(tick(13, "time-changed", song(A, 82)));
        assert!(!tick(80, "time-changed", song(A, 83)));
        assert!(tick(81, "time-changed", song(B, 0)));
        assert!(tick(82, "time-changed", song(B, 1)));
        let mut end = song(B, 100);
        end["ended"] = json!(true);
        assert!(tick(83, "play-or-paused", end));
        assert!(!tick(84, "time-changed", song(B, 0)));
        assert!(tick(85, "time-changed", song(B, 1)));
        assert_eq!(data.history.len(), 3);
        assert_eq!(data.history[0].milliseconds, 2000);
        assert_eq!(data.history[0].outcome, Outcome::Skipped);
        assert_eq!(data.history[1].outcome, Outcome::Finished);
        let result = data.view(
            Query {
                view: "history".into(),
                filter: "finished".into(),
                ..Default::default()
            },
            None,
            false,
        );
        assert_eq!(result["total"], 1);
        assert_eq!(result["entries"][0]["plays"], 2);
        assert!(!result.to_string().contains("private"));
    }

    #[test]
    fn deleting_during_play_does_not_recreate_the_listen_or_lose_favorites() {
        let mut data = Catalog::default();
        let mut t = Tracker::default();
        let at = Instant::now();
        for i in 0..2 {
            t.observe(
                &mut data,
                "time-changed",
                &song(A, i),
                at + Duration::from_secs(i),
                123,
            );
        }
        let link = &data.history[0].item.link;
        let mark = request(
            json!({"action":"mark","link":link,"listen":1,"enabled":true,"mark":"favorite"}),
        );
        data.edit(mark, None).unwrap();
        data.edit(Request::DeleteListen { id: 1 }, None).unwrap();
        t.observe(
            &mut data,
            "time-changed",
            &song(A, 2),
            at + Duration::from_secs(2),
            456,
        );
        assert!(data.history.is_empty());
        t.observe(&mut data, "bridge-ready", &Value::Null, at, 0);
        assert!(t.active.is_none());
        for i in 0..2 {
            t.observe(
                &mut data,
                "time-changed",
                &song(A, i),
                at + Duration::from_secs(i),
                999,
            );
        }
        assert_eq!(data.history[0].id, 2);
        data.edit(Request::ClearHistory, None).unwrap();
        assert!(data.history.is_empty());
        assert!(data.saved[0].favorite);
    }

    #[test]
    fn retention_paging_and_history_cap_are_bounded() {
        let mut data = Catalog::default();
        let item = Item::current(&song(A, 0)).unwrap();
        let day = 86_400_000;
        for i in 1..=MAX_HISTORY as u64 {
            data.history.push(Listen {
                id: i,
                item: item.clone(),
                started: i * day,
                milliseconds: 4000,
                outcome: Outcome::Partial,
            });
        }
        data.serial = MAX_HISTORY as u64;
        let mut tracker = Tracker::default();
        let now = (data.serial + 1) * day;
        let at = Instant::now();
        for i in 0..2 {
            tracker.observe(
                &mut data,
                "time-changed",
                &song(A, i),
                at + Duration::from_secs(i),
                now,
            );
        }
        assert_eq!(data.history.len(), MAX_HISTORY);
        assert_eq!(data.history[0].id, 2);
        assert!(data.edit(Request::Retention { days: 3 }, None).is_err());
        for days in [0, 90, 30, 7] {
            data.edit(Request::Retention { days }, None).unwrap();
            data.prune(now);
            assert_eq!(
                data.history.len(),
                if days == 0 {
                    MAX_HISTORY
                } else {
                    days as usize + 1
                }
            );
            let result = data.view(
                Query {
                    view: "history".into(),
                    page: usize::MAX,
                    ..Default::default()
                },
                None,
                false,
            );
            assert!(result["entries"].as_array().unwrap().len() <= PAGE);
            assert_eq!(
                result["entries"].as_array().unwrap().last().unwrap()["listen"]["id"],
                data.history[0].id
            );
        }
    }

    #[test]
    fn opt_in_discreet_mode_and_persistence_do_not_depend_on_resume() {
        let path = fixture("record");
        let mut lib = Library::open(path.clone());
        lib.report("play-or-paused", &song(A, 0), false);
        assert!(lib.tracker.active.is_none());
        assert!(!path.exists());
        lib.manage(
            Request::Recording { enabled: true },
            Query::default(),
            None,
            false,
        )
        .unwrap();
        lib.report("play-or-paused", &song(A, 0), false);
        let at = Instant::now();
        let first_write = lib.last_write;
        lib.tracker.active.as_mut().unwrap().sample = Some((at - Duration::from_secs(1), 0.));
        assert!(lib.report("time-changed", &song(A, 1), false));
        assert_eq!(lib.last_write, first_write);
        assert!(lib.dirty);
        assert!(Catalog::read(&path).unwrap().history.is_empty());
        lib.interrupt();
        lib.report("time-changed", &song(B, 0), true);
        lib.report("time-changed", &song(B, 1), true);
        assert!(lib.tracker.active.is_none());
        let reopened = Catalog::read(&path).unwrap();
        assert!(reopened.recording);
        assert_eq!(reopened.history.len(), 1);
        assert!(reopened.history[0].item.link.ends_with(A));
        lib.manage(
            Request::Recording { enabled: false },
            Query::default(),
            None,
            false,
        )
        .unwrap();
        assert_eq!(Catalog::read(&path).unwrap().history.len(), 1);
        fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }

    #[test]
    fn metadata_cut_at_whitespace_still_reopens_and_expiry_keeps_saved_references() {
        let path = fixture("metadata");
        let mut event = song(A, 0);
        event["title"] = json!(format!("{} additional text", "x".repeat(179)));
        event["artist"] = json!(format!("{} second line", "a".repeat(119)));
        let item = Item::current(&event).unwrap();
        let mut data = Catalog::default();
        data.add(item.clone()).unwrap();
        data.serial = 1;
        data.history.push(Listen {
            id: 1,
            item: item.clone(),
            started: 1,
            milliseconds: 1000,
            outcome: Outcome::Finished,
        });
        data.write(&path).unwrap();
        let lib = Library::open(path.clone());
        assert_eq!(lib.data.unwrap().saved[0].item, item);
        assert!(Catalog::read(&path).unwrap().history.is_empty());
        fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }

    #[test]
    fn corrupt_or_unwritable_libraries_preserve_the_original_and_live_data() {
        let path = fixture("bad");
        let mut lib = Library::open(path.clone());
        fs::create_dir(path.with_extension("json.tmp")).unwrap();
        assert_eq!(
            lib.manage(
                Request::Recording { enabled: true },
                Query::default(),
                None,
                false
            ),
            Err(WRITE)
        );
        assert!(!lib.data.as_ref().unwrap().recording);
        lib.dirty = true;
        lib.flush();
        assert!(lib.dirty && lib.save_failed);
        assert_eq!(
            lib.manage(Request::List, Query::default(), None, false)
                .unwrap()["saveFailed"],
            true
        );
        fs::write(&path, b"{bad").unwrap();
        let mut broken = Library::open(path.clone());
        assert_eq!(
            broken.manage(Request::ClearHistory, Query::default(), None, false),
            Err(READ)
        );
        assert_eq!(fs::read(&path).unwrap(), b"{bad");
        let mut data = Catalog::default();
        let mut item = Item::current(&song(A, 0)).unwrap();
        item.link = "https://example.org/".into();
        data.add(item).unwrap();
        fs::write(&path, serde_json::to_vec(&data).unwrap()).unwrap();
        assert!(Catalog::read(&path).is_none());
        fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }
}
