//! Validate individual changes without rewriting unrelated hand-edited settings.
use serde_json::Value;
use std::sync::OnceLock;

fn number(value: &Value, min: f64, max: f64, step: f64) -> bool {
    value.as_f64().is_some_and(|n| {
        let ticks = (n - min) / step;
        (min..=max).contains(&n) && (ticks - ticks.round()).abs() < 1e-6
    })
}

fn bands(value: &Value) -> bool {
    value
        .as_array()
        .is_some_and(|gains| gains.len() == 5 && gains.iter().all(|n| number(n, -12., 12., 0.5)))
}

fn profiles(value: &Value) -> bool {
    let Some(list) = value.as_array() else {
        return false;
    };
    let mut names = std::collections::BTreeSet::new();
    list.len() <= 16
        && list.iter().all(|p| {
            p.as_object().is_some_and(|map| map.len() == 4)
                && p["name"].as_str().is_some_and(|s| {
                    !s.trim().is_empty()
                        && s.chars().count() <= 40
                        && !s.chars().any(char::is_control)
                        && names.insert(s.trim().to_lowercase())
                })
                && bands(&p["bands"])
                && number(&p["preamp"], -12., 12., 0.5)
                && p["bass"].is_boolean()
        })
}

fn option_matches(option: &Value, path: &[&str], value: &Value) -> bool {
    if option["path"] != serde_json::json!(path) {
        return false;
    }
    match option["type"].as_str() {
        Some("boolean") => value.is_boolean(),
        Some("select") => option["choices"]
            .as_array()
            .is_some_and(|items| items.contains(value)),
        Some("number") => number(
            value,
            option["min"].as_f64().unwrap(),
            option["max"].as_f64().unwrap(),
            option["step"].as_f64().unwrap(),
        ),
        Some("textarea") => value.as_str().is_some_and(|s| s.len() <= 128 * 1024),
        Some("string") if path == ["accent"] => value.as_str().is_some_and(|s| {
            s.len() == 7 && s.starts_with('#') && s[1..].bytes().all(|b| b.is_ascii_hexdigit())
        }),
        Some("string") if path == ["apiURL"] => value.as_str().is_some_and(|s| {
            s.len() <= 2048
                && tauri::Url::parse(s).is_ok_and(|url| {
                    matches!(url.scheme(), "http" | "https")
                        && url.host_str().is_some()
                        && url.username().is_empty()
                        && url.password().is_none()
                        && url.query().is_none()
                        && url.fragment().is_none()
                })
        }),
        Some("string") => value.as_str().is_some_and(|s| s.len() <= 128),
        _ => false,
    }
}

fn local_field(entry: &Value, key: &str, value: &Value) -> bool {
    if key == "enabled" {
        return value.is_boolean() && entry["always"] != true;
    }
    if entry["id"] == "equalizer" {
        match key {
            "bands" => return bands(value),
            "preamp" => return number(value, -12., 12., 0.5),
            "bypass" => return value.is_boolean(),
            "profiles" => return profiles(value),
            _ => {}
        }
    }
    let Some(options) = entry["options"].as_array() else {
        return false;
    };
    if let Some(fields) = value.as_object() {
        !fields.is_empty()
            && fields
                .iter()
                .all(|(sub, v)| options.iter().any(|o| option_matches(o, &[key, sub], v)))
    } else {
        options.iter().any(|o| option_matches(o, &[key], value))
    }
}

pub fn validate(id: &str, patch: &Value, player: bool) -> Result<(), String> {
    static MANIFEST: OnceLock<Value> = OnceLock::new();
    let entries = MANIFEST.get_or_init(crate::plugins::manifest);
    let entry = entries
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["id"] == id)
        .ok_or("unknown plugin")?;
    let fields = patch
        .as_object()
        .filter(|fields| !fields.is_empty())
        .ok_or("expected plugin fields")?;
    for (key, value) in fields {
        let valid = if player {
            match (id, key.as_str()) {
                ("precise-volume", "savedVolume") => {
                    value.as_f64().is_some_and(|n| (0.0..=100.).contains(&n))
                }
                ("captions-selector", "lastCaptionsCode") => value.as_str().is_some_and(|s| {
                    s.len() <= 64
                        && s.bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
                }),
                ("video-toggle", "hideVideo") => value.is_boolean(),
                _ => false,
            }
        } else {
            local_field(entry, key, value)
        };
        if !valid {
            return Err(format!("invalid option for {id}"));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::Config;
    use serde_json::json;
    #[test]
    fn visual_options_are_bounded_and_local() {
        let valid = json!({"preset":"light","accent":"#00Fa10","useAccent":true,
            "radius":-1,"blur":24,"transparency":80,"density":"compact",
            "textScale":105,"hideGuide":true});
        assert!(validate("user-theme", &valid, false).is_ok());
        assert!(validate("user-theme", &valid, true).is_err());
        for invalid in [
            json!({"accent":"#ABCDEF;"}),
            json!({"accent":"#zzzzzz"}),
            json!({"blur":25}),
            json!({"textScale":102}),
            json!({"radius":-2}),
            json!({"hideRelated":1}),
            json!({"density":"invalid"}),
        ] {
            assert!(validate("user-theme", &invalid, false).is_err());
        }
    }

    #[test]
    fn renderer_writes_are_narrow_and_resets_are_local() {
        let mut config = Config::default()
            .patched(json!({
                "plugins": {
                    "precise-volume": {"globalShortcuts": {"volumeUp": "Ctrl+Alt+U"}},
                    "synced-lyrics": {"fontSize": 18},
                    "equalizer": {"profiles": [{
                        "name": "Private profile", "preamp": 0, "bands": [0,0,0,0,0], "bass": false
                    }]}
                }
            }))
            .unwrap();
        config.lyric_offsets.insert("sample".into(), 250);
        let cfg = config
            .player_patch("precise-volume", json!({"savedVolume":48}))
            .unwrap()
            .player_patch("video-toggle", json!({"hideVideo":true}))
            .unwrap()
            .player_patch("captions-selector", json!({"lastCaptionsCode":"es-419"}))
            .unwrap();
        for bad in [
            json!({"enabled":true}),
            json!({"savedVolume":51,"globalShortcuts":{}}),
            json!({"savedVolume":101}),
            json!({"steps":4}),
        ] {
            assert!(cfg.player_patch("precise-volume", bad).is_err());
        }
        let safe = cfg.for_player(false, true);
        assert_eq!(safe["plugins"], json!({}));
        let remote = cfg.for_player(false, false).to_string();
        for private in [
            "Ctrl+",
            "globalShortcuts",
            "discord",
            "media_shortcuts",
            "sample",
            "Private profile",
        ] {
            assert!(!remote.contains(private));
        }
        let reset = cfg.reset_plugin("synced-lyrics").unwrap();
        assert!(reset.lyric_offsets.is_empty());
        assert_eq!(reset.plugins["precise-volume"]["savedVolume"], 48);
        assert_eq!(
            reset.plugins["precise-volume"]["globalShortcuts"]["volumeUp"],
            "Ctrl+Alt+U"
        );
        assert!(cfg.reset_plugin("unknown").is_err());
    }
    #[test]
    fn validates_manifest_options_and_profiles() {
        for (name, value) in [
            ("equalizer", json!({"bands":[1,2,3]})),
            ("equalizer", json!({"preamp":12.5})),
            ("equalizer", json!({"profiles":[{"name":"empty"}]})),
            ("sponsorblock", json!({"apiURL":"file:///bad"})),
            ("user-theme", json!({"preset":"invalid"})),
            ("compact-sidebar", json!({"enabled":"yes"})),
            ("synced-lyrics", json!({"fontSize":37})),
            ("album-color-theme", json!({"ratio":0.05})),
            ("precise-volume", json!({"globalShortcuts":{"other":""}})),
            ("captions-selector", json!({"unknown":true})),
        ] {
            assert!(validate(name, &value, false).is_err(), "{name}");
        }
        let profile = json!({"name":"Neutral","bands":[0,-1.5,0,3,0],"preamp":-3,"bass":false});
        assert!(validate("equalizer", &json!({"profiles":[profile]}), false).is_ok());
        assert!(validate("equalizer", &json!({"profiles":[profile,profile]}), false).is_err());
        for p in crate::plugins::manifest().as_array().unwrap() {
            for opt in p["options"].as_array().into_iter().flatten() {
                let mut v = opt["default"].clone();
                for field in opt["path"].as_array().unwrap().iter().rev() {
                    v = json!({(field.as_str().unwrap()):v});
                }
                assert!(
                    validate(p["id"].as_str().unwrap(), &v, false).is_ok(),
                    "{v}"
                );
            }
        }
    }
}
