//! Per-user login registration. Only local Settings can change it.
use crate::config::Config;
use std::io;

pub struct Launch {
    pub hidden: bool,
    pub pause: bool,
    pub link: Option<String>,
}
impl Launch {
    pub fn new(cfg: &Config, args: &[String]) -> Self {
        let login = args.iter().any(|s| s == "--login");
        let link = link_from(args);
        let foreground = link.is_some()
            || args
                .iter()
                .any(|s| matches!(s.as_str(), "--safe-mode" | "--show" | "--settings"));
        Self {
            hidden: cfg.start_hidden && !foreground,
            pause: login && !cfg.login_resume && link.is_none(),
            link,
        }
    }
}

pub fn link_from(args: &[String]) -> Option<String> {
    args.iter().skip(1).find_map(|arg| music_link(arg))
}

pub fn music_search(raw: &str) -> Option<tauri::Url> {
    let text = raw.trim();
    if text.is_empty() || text.chars().count() > 200 || raw.chars().any(char::is_control) {
        return None;
    }
    let mut url = tauri::Url::parse(crate::PLAYER_URL).ok()?;
    url.set_path("/search");
    url.query_pairs_mut().append_pair("q", text);
    Some(url)
}

pub fn music_link(raw: &str) -> Option<String> {
    if raw.len() > 4096 || raw.chars().any(char::is_control) {
        return None;
    }
    let url = tauri::Url::parse(raw.trim()).ok()?;
    if url.scheme() != "https"
        || url.host_str() != Some("music.youtube.com")
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return None;
    }
    let valid = |s: &str| {
        !s.is_empty()
            && s.len() <= 256
            && s.bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"_-.".contains(&c))
            && s != "."
            && s != ".."
    };
    let get = |key: &str| {
        url.query_pairs()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v.into_owned())
            .filter(|v| valid(v))
    };
    let mut result = tauri::Url::parse(crate::PLAYER_URL).ok()?;
    result.set_path(url.path());
    match url.path() {
        "/watch" => {
            let id = get("v")?;
            let mut q = result.query_pairs_mut();
            q.append_pair("v", &id);
            if let Some(list) = get("list") {
                q.append_pair("list", &list);
            }
            if let Some(t) = get("t").or_else(|| get("start")) {
                let secs = t.strip_suffix('s').unwrap_or(&t).parse::<u32>().ok()?;
                q.append_pair("t", &format!("{secs}s"));
            }
        }
        "/playlist" => {
            result.query_pairs_mut().append_pair("list", &get("list")?);
        }
        path => {
            let (kind, id) = path.strip_prefix('/')?.split_once('/')?;
            if !matches!(kind, "browse" | "channel" | "album" | "artist") || !valid(id) {
                return None;
            }
        }
    }
    Some(result.into())
}

#[cfg(any(target_os = "linux", test))]
fn entry(path: &str) -> io::Result<String> {
    if !path.starts_with('/') || path.chars().any(char::is_control) {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let mut escaped = String::new();
    for c in path.chars() {
        if matches!(c, '"' | '$' | '\\' | '`') {
            escaped.push_str("\\\\");
        }
        if c == '\\' {
            escaped.push_str("\\\\");
            continue;
        }
        if c == '%' {
            escaped.push('%');
        }
        escaped.push(c);
    }
    Ok(format!("[Desktop Entry]\nType=Application\nName=Mirlo\nExec=\"{escaped}\" --login\nTerminal=false\n"))
}

#[cfg(target_os = "linux")]
pub fn register(enabled: bool) -> io::Result<()> {
    use std::{env, fs, path::PathBuf};
    let root = env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .or_else(|| env::var_os("HOME").map(|p| PathBuf::from(p).join(".config")))
        .ok_or(io::ErrorKind::NotFound)?;
    let dir = root.join("autostart");
    let file = dir.join("mirlo.desktop");
    if !enabled {
        return match fs::remove_file(file) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
            r => r,
        };
    }
    let exe = env::var_os("APPIMAGE")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute() && p.is_file())
        .unwrap_or(env::current_exe()?);
    let data = entry(exe.to_str().ok_or(io::ErrorKind::InvalidInput)?)?;
    fs::create_dir_all(&dir)?;
    let tmp = dir.join(format!(".mirlo-{}.tmp", std::process::id()));
    use std::io::Write;
    let mut output = fs::File::create_new(&tmp)?;
    let result = output
        .write_all(data.as_bytes())
        .and_then(|_| fs::rename(&tmp, file));
    if result.is_err() {
        let _ = fs::remove_file(tmp);
    }
    result
}

#[cfg(windows)]
pub fn register(enabled: bool) -> io::Result<()> {
    use winreg::{enums::HKEY_CURRENT_USER, RegKey};
    let (key, _) = RegKey::predef(HKEY_CURRENT_USER)
        .create_subkey(r"Software\Microsoft\Windows\CurrentVersion\Run")?;
    if enabled {
        let exe = std::env::current_exe()?;
        let command = format!("\"{}\" --login", exe.display());
        if command.encode_utf16().count() > 259 {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        key.set_value("Mirlo", &command)
    } else {
        match key.delete_value("Mirlo") {
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
            r => r,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn catalog_search_uses_one_encoded_parameter_on_the_official_origin() {
        let q = "canción & otras?list=private#x+/https://example.org";
        let url = music_search(&format!(" {q} ")).unwrap();
        assert_eq!(
            url.origin().ascii_serialization(),
            "https://music.youtube.com"
        );
        assert_eq!(url.path(), "/search");
        assert_eq!(url.query_pairs().count(), 1);
        let (name, value) = url.query_pairs().next().unwrap();
        assert_eq!(name, "q");
        assert_eq!(value, q);
        assert!(url.fragment().is_none());
        assert!(music_link(url.as_str()).is_none());
        for bad in [" ", "a\nb", "\0", &"a".repeat(201)] {
            assert!(music_search(bad).is_none());
        }
    }
    #[test]
    fn routes() {
        let base = crate::PLAYER_URL;
        for path in [
            "playlist?list=PL1",
            "browse/MPRE-a",
            "channel/UC1",
            "watch?v=a_b&list=b&t=25s",
        ] {
            let url = format!("{base}{path}");
            assert_eq!(music_link(&url), Some(url));
        }
        assert_eq!(
            music_link(&format!("{base}watch?v=id&si=private&start=12")),
            Some(format!("{base}watch?v=id&t=12s"))
        );
        for bad in [
            "http://music.youtube.com/watch?v=a",
            "https://music.youtube.com.evil/watch?v=a",
            "https://x@music.youtube.com/playlist?list=b",
            "https://music.youtube.com/redirect?q=x",
            "https://music.youtube.com/watch?v=%2F",
            "https://music.youtube.com/browse/a/b",
            "javascript:alert(1)",
        ] {
            assert!(music_link(bad).is_none())
        }
    }
    #[test]
    fn login_is_quiet_and_explicit_links_win() {
        let mut cfg = Config::default()
            .patched(serde_json::json!({"start_hidden":true}))
            .unwrap();
        let mut args = vec!["mirlo".into(), "--login".into()];
        let plan = Launch::new(&cfg, &args);
        assert!(plan.pause && plan.hidden);
        cfg.login_resume = true;
        assert!(!Launch::new(&cfg, &args).pause);
        cfg.login_resume = false;
        args.push(format!("{}watch?v=x", crate::PLAYER_URL));
        let plan = Launch::new(&cfg, &args);
        assert!(!plan.pause && !plan.hidden && plan.link.is_some());
        args[2] = "--safe-mode".into();
        assert!(!Launch::new(&cfg, &args).hidden);
    }
    #[test]
    fn desktop_escaping() {
        assert!(entry("/opt/a b/100%")
            .unwrap()
            .contains("Exec=\"/opt/a b/100%%\" --login"));
        assert!(entry("/opt/bad\nExec=x").is_err());
    }
}
