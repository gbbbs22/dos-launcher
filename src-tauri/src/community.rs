//! Community-Konfigurationen: geteilt als GitHub-Issues im Projekt, gefunden über die GitHub-Suche.
//!
//! Geteilt wird nur Technik (Grafik, CPU, Sound, Eingabe …) – keine Pfade, keine Befehle.
//! Beim Übernehmen wird alles noch einmal streng geprüft, denn die Daten stammen von Fremden.

use crate::model::{apply_patch, Game};
use serde::Serialize;
use serde_json::{Map, Value};
use std::time::Duration;

pub const REPO: &str = "gbbbs22/dos-launcher";
pub const TITLE_PREFIX: &str = "[Konfiguration]";

/// Felder, die eine geteilte Konfiguration setzen darf
const KEYS: [&str; 20] = [
    "machine", "core", "cycles", "memsize", "sbtype", "gus", "mpu401", "fullscreen", "aspect", "output", "frameskip",
    "scaler", "scaler_forced", "fullresolution", "windowresolution", "fulldouble", "shader", "integer_scaling",
    "loadfix", "loadfix_kb",
];
/// Erlaubte Abschnitte für weitere Einstellungen (keine Pfade, keine Schnittstellen)
const SECTIONS: [&str; 10] = ["sblaster", "gus", "midi", "mixer", "speaker", "joystick", "cpu", "render", "dos", "mouse"];
const BLOCKED_OPTS: [&str; 4] = ["gus.ultradir", "midi.midiconfig", "dos.keyboardlayout_file", "sdl.mapperfile"];

/// Nur erlaubte, gültige Werte übrig lassen
pub fn sanitize(values: &Value) -> Option<Map<String, Value>> {
    let o = values.as_object()?;
    let mut out = Map::new();
    for k in KEYS {
        if let Some(v) = o.get(k) {
            if v.is_string() || v.is_boolean() || v.is_number() {
                out.insert(k.into(), v.clone());
            }
        }
    }
    if let Some(Value::Object(opts)) = o.get("opts") {
        let clean: Map<String, Value> = opts
            .iter()
            .filter(|(k, v)| {
                let sec = k.split('.').next().unwrap_or("");
                SECTIONS.contains(&sec) && !BLOCKED_OPTS.contains(&k.as_str()) && v.is_string() && v.as_str().unwrap().len() < 60
                    && !v.as_str().unwrap().contains(['\\', '/', ':'])
            })
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();
        if !clean.is_empty() {
            out.insert("opts".into(), Value::Object(clean));
        }
    }
    // Probe: ergibt das eine gültige Konfiguration?
    let mut probe = Game { name: "x".into(), ..Default::default() };
    apply_patch(&mut probe, &out).ok()?;
    (!out.is_empty()).then_some(out)
}

/// Inhalt des ersten ```json-Blocks
fn json_block(body: &str) -> Option<Value> {
    let start = body.find("```json")? + 7;
    let end = body[start..].find("```")? + start;
    serde_json::from_str(body[start..end].trim()).ok()
}

/// Freier Text des Issues (ohne den JSON-Block), gekürzt
fn notes(body: &str) -> String {
    let text = match (body.find("```json"), body.rfind("```")) {
        (Some(a), Some(b)) if b > a => format!("{}{}", &body[..a], &body[b + 3..]),
        _ => body.to_string(),
    };
    let t: String = text.lines().map(str::trim).filter(|l| !l.is_empty() && !l.starts_with('#') && !l.starts_with("<!--")).collect::<Vec<_>>().join("\n");
    t.chars().take(600).collect()
}

#[derive(Serialize)]
pub struct Entry {
    pub title: String,
    pub game: String,
    pub author: String,
    pub url: String,
    pub created: String,
    pub likes: i64,
    pub variant: String,
    pub notes: String,
    pub values: Map<String, Value>,
}

pub fn parse_issue(item: &Value) -> Option<Entry> {
    let title = item["title"].as_str()?.to_string();
    if !title.starts_with(TITLE_PREFIX) {
        return None;
    }
    let body = item["body"].as_str().unwrap_or("");
    let data = json_block(body)?;
    if data["app"].as_str() != Some("dos-launcher") {
        return None;
    }
    let values = sanitize(&data["values"])?;
    Some(Entry {
        game: data["game"]["name"].as_str().unwrap_or("").chars().take(120).collect(),
        title: title[TITLE_PREFIX.len()..].trim().chars().take(160).collect(),
        author: item["user"]["login"].as_str().unwrap_or("").to_string(),
        url: item["html_url"].as_str().filter(|u| u.starts_with("https://github.com/")).unwrap_or("").to_string(),
        created: item["created_at"].as_str().unwrap_or("").chars().take(10).collect(),
        likes: item["reactions"]["+1"].as_i64().unwrap_or(0),
        variant: data["variant"].as_str().unwrap_or("").chars().take(30).collect(),
        notes: notes(body),
        values,
    })
}

pub fn search(query: &str) -> Result<Vec<Entry>, String> {
    let words: String = query
        .chars()
        .map(|c| if c.is_alphanumeric() || c == ' ' { c } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .take(6)
        .collect::<Vec<_>>()
        .join(" ");
    let q = format!("repo:{REPO} is:issue in:title \"{TITLE_PREFIX}\" {words}");
    let resp = ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(20))
        .user_agent("DOS-Launcher")
        .build()
        .get("https://api.github.com/search/issues")
        .query("q", &q)
        .query("sort", "reactions-+1")
        .query("per_page", "30")
        .set("Accept", "application/vnd.github+json")
        .call()
        .map_err(|e| match e {
            ureq::Error::Status(403 | 429, _) => "GitHub hat zu viele Anfragen gemeldet – bitte in einer Minute erneut versuchen.".to_string(),
            ureq::Error::Status(c, _) => format!("GitHub-Fehler {c}"),
            ureq::Error::Transport(t) => format!("Keine Verbindung zu GitHub: {t}"),
        })?;
    let v: Value = resp.into_json().map_err(|e| e.to_string())?;
    Ok(v["items"].as_array().map(|a| a.iter().filter_map(parse_issue).collect()).unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn issue_lesen_und_pruefen() {
        let body = "Läuft perfekt mit Sound.\n\n```json\n{\"app\":\"dos-launcher\",\"game\":{\"name\":\"Doom\",\"year\":\"1993\"},\"variant\":\"staging\",\
                    \"values\":{\"cycles\":\"25000\",\"sbtype\":\"sb16\",\"extra_conf\":\"[autoexec]\\ndel *.*\",\"dosbox\":\"x\",\
                    \"opts\":{\"sblaster.irq\":\"7\",\"sdl.mapperfile\":\"C:\\\\x.map\",\"autoexec.x\":\"1\",\"serial.serial1\":\"modem\"}}}\n```\n";
        let item = json!({"title": "[Konfiguration] Doom – perfekt", "body": body, "user": {"login": "anna"},
                          "html_url": "https://github.com/gbbbs22/dos-launcher/issues/3", "created_at": "2026-12-06T10:00:00Z", "reactions": {"+1": 4}});
        let e = parse_issue(&item).unwrap();
        assert_eq!((e.title.as_str(), e.game.as_str(), e.author.as_str(), e.likes), ("Doom – perfekt", "Doom", "anna", 4));
        assert_eq!(e.values.get("cycles"), Some(&json!("25000")));
        assert!(!e.values.contains_key("extra_conf") && !e.values.contains_key("dosbox"), "gefährliche Felder müssen fehlen");
        let opts = e.values["opts"].as_object().unwrap();
        assert_eq!(opts.len(), 1, "nur sblaster.irq ist erlaubt: {opts:?}");
        assert_eq!(e.notes, "Läuft perfekt mit Sound.");
    }

    #[test]
    fn ungueltige_werte_werden_abgelehnt() {
        assert!(sanitize(&json!({"cycles": "schnell"})).is_none());
        assert!(sanitize(&json!({})).is_none());
    }
}
