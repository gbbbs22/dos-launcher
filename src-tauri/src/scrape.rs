//! Spielinfos und Cover aus Online-Datenbanken (IGDB, MobyGames-API) sowie Bild-Download.
//!
//! Jede Quelle liefert bei `search` eine Trefferliste und bei `details` Infos plus Bilder.

use crate::model::Settings;
use regex::Regex;
use serde::Serialize;
use serde_json::{json, Value};
use std::io::Read;
use std::sync::Mutex;
use std::time::{Duration, Instant};

const UA: &str = "DOS-Launcher/0.2 (DOSBox frontend)";
pub const MAX_IMAGE: u64 = 20 * 1024 * 1024;

#[derive(Serialize)]
pub struct Hit {
    #[serde(rename = "ref")]
    pub reference: String,
    pub title: String,
    pub year: String,
    pub platform: String,
    pub thumb: String,
}

#[derive(Serialize)]
pub struct Image {
    pub url: String,
    pub thumb: String,
    pub label: String,
}

#[derive(Serialize)]
pub struct Details {
    pub title: String,
    pub year: String,
    pub genre: String,
    pub developer: String,
    pub publisher: String,
    pub description: String,
    pub images: Vec<Image>,
}

fn agent() -> ureq::Agent {
    ureq::AgentBuilder::new().timeout(Duration::from_secs(25)).user_agent(UA).build()
}

fn http_err(e: ureq::Error) -> String {
    match e {
        ureq::Error::Status(401 | 403, _) => "Zugang abgelehnt – bitte Zugangsdaten in den Einstellungen prüfen.".into(),
        ureq::Error::Status(404, _) => "Nicht gefunden (404).".into(),
        ureq::Error::Status(429, _) => "Zu viele Anfragen – bitte kurz warten und erneut versuchen.".into(),
        ureq::Error::Status(c, _) => format!("Fehler vom Server: HTTP {c}"),
        ureq::Error::Transport(t) => format!("Keine Verbindung: {t}"),
    }
}

fn json_of(r: Result<ureq::Response, ureq::Error>) -> Result<Value, String> {
    r.map_err(http_err)?
        .into_json::<Value>()
        .map_err(|_| "Antwort des Servers ist kein gültiges JSON.".to_string())
}

fn s(v: &Value) -> String {
    v.as_str().unwrap_or_default().to_string()
}

pub fn download_image(url: &str) -> Result<Vec<u8>, String> {
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err("Nur http(s)-Adressen sind erlaubt.".into());
    }
    let resp = agent().get(url).call().map_err(|e| match e {
        ureq::Error::Status(c, _) => format!("Bild konnte nicht geladen werden (HTTP {c})"),
        ureq::Error::Transport(t) => format!("Bild konnte nicht geladen werden ({t})"),
    })?;
    let mut data = Vec::new();
    resp.into_reader()
        .take(MAX_IMAGE + 1)
        .read_to_end(&mut data)
        .map_err(|e| format!("Bild konnte nicht geladen werden ({e})"))?;
    if data.len() as u64 > MAX_IMAGE {
        return Err("Bild ist zu groß (max. 20 MB).".into());
    }
    Ok(data)
}

/// Jahr aus einem Unix-Zeitstempel (ohne Zusatzbibliothek).
fn year_of(ts: i64) -> String {
    let days = ts.div_euclid(86_400);
    // Algorithmus „civil_from_days“ (H. Hinnant)
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    y.to_string()
}

fn strip_html(text: &str) -> String {
    let t = Regex::new(r"(?i)<br\s*/?>|</p>").unwrap().replace_all(text, "\n");
    let t = Regex::new(r"<[^>]+>").unwrap().replace_all(&t, "");
    let t = t
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&nbsp;", " ");
    Regex::new(r"\n{3,}").unwrap().replace_all(&t, "\n\n").trim().to_string()
}

// ---------------------------------------------------------------------------
// IGDB – kostenlos über einen Twitch-Developer-Account
// ---------------------------------------------------------------------------
mod igdb {
    use super::*;

    const DOS: i64 = 13;
    static TOKEN: Mutex<Option<(String, Instant, String)>> = Mutex::new(None);

    pub fn configured(st: &Settings) -> bool {
        !st.igdb_client_id.is_empty() && !st.igdb_client_secret.is_empty()
    }

    fn token(st: &Settings) -> Result<String, String> {
        let mut t = TOKEN.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((tok, until, client)) = t.as_ref() {
            if *client == st.igdb_client_id && *until > Instant::now() {
                return Ok(tok.clone());
            }
        }
        let r = json_of(
            agent()
                .post("https://id.twitch.tv/oauth2/token")
                .query("client_id", &st.igdb_client_id)
                .query("client_secret", &st.igdb_client_secret)
                .query("grant_type", "client_credentials")
                .call(),
        )?;
        let tok = r["access_token"]
            .as_str()
            .ok_or("IGDB/Twitch-Anmeldung fehlgeschlagen – Client-ID und Secret prüfen.")?
            .to_string();
        let secs = r["expires_in"].as_u64().unwrap_or(3600).saturating_sub(120);
        *t = Some((tok.clone(), Instant::now() + Duration::from_secs(secs), st.igdb_client_id.clone()));
        Ok(tok)
    }

    fn query(st: &Settings, body: &str) -> Result<Vec<Value>, String> {
        let tok = token(st)?;
        let r = json_of(
            agent()
                .post("https://api.igdb.com/v4/games")
                .set("Client-ID", &st.igdb_client_id)
                .set("Authorization", &format!("Bearer {tok}"))
                .set("Content-Type", "text/plain")
                .send_string(body),
        )?;
        Ok(r.as_array().cloned().unwrap_or_default())
    }

    fn img(id: &Value, size: &str) -> String {
        format!("https://images.igdb.com/igdb/image/upload/{size}/{}.jpg", s(id))
    }

    pub fn search(st: &Settings, q: &str) -> Result<Vec<Hit>, String> {
        let q = q.replace(['"', '\\'], " ");
        let fields = "fields name,first_release_date,cover.image_id,platforms.name;";
        let mut rows = query(st, &format!("search \"{q}\"; {fields} where platforms = ({DOS}); limit 30;"))?;
        if rows.is_empty() {
            rows = query(st, &format!("search \"{q}\"; {fields} limit 30;"))?;
        }
        Ok(rows
            .iter()
            .map(|r| {
                let plats: Vec<String> = r["platforms"].as_array().map(|a| a.iter().map(|p| s(&p["name"])).collect()).unwrap_or_default();
                Hit {
                    reference: r["id"].to_string(),
                    title: s(&r["name"]),
                    year: r["first_release_date"].as_i64().map(year_of).unwrap_or_default(),
                    platform: if plats.iter().any(|p| p.contains("DOS")) { "DOS".into() } else { plats.iter().take(3).cloned().collect::<Vec<_>>().join(", ") },
                    thumb: if r["cover"].is_object() { img(&r["cover"]["image_id"], "t_cover_small") } else { String::new() },
                }
            })
            .collect())
    }

    pub fn details(st: &Settings, id: &str) -> Result<Details, String> {
        if id.is_empty() || !id.chars().all(|c| c.is_ascii_digit()) {
            return Err("Ungültige IGDB-ID".into());
        }
        let rows = query(st, &format!(
            "fields name,first_release_date,summary,genres.name,cover.image_id,artworks.image_id,screenshots.image_id,\
             involved_companies.company.name,involved_companies.developer,involved_companies.publisher; where id = {id};"
        ))?;
        let r = rows.first().ok_or("Spiel nicht gefunden.")?;
        let mut images = Vec::new();
        if r["cover"].is_object() {
            images.push(Image { url: img(&r["cover"]["image_id"], "t_original"), thumb: img(&r["cover"]["image_id"], "t_cover_big"), label: "Cover".into() });
        }
        for (key, label) in [("artworks", "Artwork"), ("screenshots", "Screenshot")] {
            for a in r[key].as_array().into_iter().flatten() {
                images.push(Image { url: img(&a["image_id"], "t_original"), thumb: img(&a["image_id"], "t_screenshot_med"), label: label.into() });
            }
        }
        let comps = r["involved_companies"].as_array().cloned().unwrap_or_default();
        let names = |role: &str| comps.iter().filter(|c| c[role].as_bool() == Some(true)).map(|c| s(&c["company"]["name"])).collect::<Vec<_>>().join(", ");
        Ok(Details {
            title: s(&r["name"]),
            year: r["first_release_date"].as_i64().map(year_of).unwrap_or_default(),
            genre: r["genres"].as_array().map(|a| a.iter().take(2).map(|g| s(&g["name"])).collect::<Vec<_>>().join(", ")).unwrap_or_default(),
            developer: names("developer"),
            publisher: names("publisher"),
            description: s(&r["summary"]),
            images,
        })
    }
}

// ---------------------------------------------------------------------------
// MobyGames-API – nur mit (kostenpflichtigem) API-Schlüssel
// ---------------------------------------------------------------------------
mod moby {
    use super::*;

    const DOS: i64 = 2;
    const BASE: &str = "https://api.mobygames.com/v1";
    static LAST: Mutex<Option<Instant>> = Mutex::new(None);

    pub fn configured(st: &Settings) -> bool {
        !st.moby_api_key.is_empty()
    }

    fn get(st: &Settings, path: &str, params: &[(&str, &str)]) -> Result<Value, String> {
        {
            // MobyGames möchte mindestens eine Sekunde Abstand zwischen Anfragen
            let mut last = LAST.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(t) = *last {
                let wait = Duration::from_millis(1100).saturating_sub(t.elapsed());
                std::thread::sleep(wait);
            }
            *last = Some(Instant::now());
        }
        let mut req = agent().get(&format!("{BASE}{path}"));
        for (k, v) in params {
            req = req.query(k, v);
        }
        json_of(req.query("api_key", &st.moby_api_key).call())
    }

    fn platform_info(g: &Value) -> (i64, String, String) {
        let plats = g["platforms"].as_array().cloned().unwrap_or_default();
        let p = plats.iter().find(|p| p["platform_id"].as_i64() == Some(DOS)).or(plats.first()).cloned().unwrap_or(json!({}));
        (
            p["platform_id"].as_i64().unwrap_or(0),
            s(&p["platform_name"]),
            s(&p["first_release_date"]).chars().take(4).collect(),
        )
    }

    pub fn search(st: &Settings, q: &str) -> Result<Vec<Hit>, String> {
        let dos = DOS.to_string();
        let mut games = get(st, "/games", &[("title", q), ("platform", &dos), ("format", "normal"), ("limit", "30")])?["games"].as_array().cloned().unwrap_or_default();
        if games.is_empty() {
            games = get(st, "/games", &[("title", q), ("format", "normal"), ("limit", "30")])?["games"].as_array().cloned().unwrap_or_default();
        }
        Ok(games
            .iter()
            .map(|g| {
                let (pid, pname, year) = platform_info(g);
                Hit { reference: format!("{}:{}", g["game_id"], pid), title: s(&g["title"]), year, platform: pname, thumb: s(&g["sample_cover"]["thumbnail_image"]) }
            })
            .collect())
    }

    pub fn details(st: &Settings, reference: &str) -> Result<Details, String> {
        let (gid, pid) = reference.split_once(':').unwrap_or((reference, ""));
        if gid.is_empty() || !gid.chars().all(|c| c.is_ascii_digit()) {
            return Err("Ungültige MobyGames-ID".into());
        }
        let r = get(st, "/games", &[("id", gid), ("format", "full")])?;
        let g = r["games"].as_array().and_then(|a| a.first()).cloned().ok_or("Spiel nicht gefunden.")?;
        let (first_pid, _, year) = platform_info(&g);
        let pid = if pid.chars().all(|c| c.is_ascii_digit()) && !pid.is_empty() && pid != "0" { pid.to_string() } else { first_pid.max(DOS).to_string() };

        let genres: Vec<String> = g["genres"].as_array().into_iter().flatten()
            .filter(|x| matches!(x["genre_category"].as_str(), Some("Basic Genres") | Some("Gameplay")))
            .map(|x| s(&x["genre_name"])).take(2).collect();

        let (mut dev, mut publ) = (Vec::<String>::new(), Vec::<String>::new());
        if let Ok(p) = get(st, &format!("/games/{gid}/platforms/{pid}"), &[]) {
            for rel in p["releases"].as_array().into_iter().flatten() {
                for c in rel["companies"].as_array().into_iter().flatten() {
                    let role = s(&c["role"]).to_lowercase();
                    let name = s(&c["company_name"]);
                    if role.contains("develop") && !dev.contains(&name) { dev.push(name); }
                    else if role.contains("publish") && !publ.contains(&name) { publ.push(name); }
                }
            }
        }

        let mut images = Vec::new();
        if let Ok(c) = get(st, &format!("/games/{gid}/platforms/{pid}/covers"), &[]) {
            for grp in c["cover_groups"].as_array().into_iter().flatten() {
                let countries: Vec<String> = grp["countries"].as_array().into_iter().flatten().take(2).map(s).collect();
                for cv in grp["covers"].as_array().into_iter().flatten() {
                    let mut label = s(&cv["scan_of"]);
                    if label.is_empty() { label = "Cover".into(); }
                    if !countries.is_empty() { label = format!("{label} ({})", countries.join(", ")); }
                    images.push(Image { url: s(&cv["image"]), thumb: s(&cv["thumbnail_image"]), label });
                }
            }
        }
        images.sort_by_key(|i| if i.label.to_lowercase().starts_with("front") { 0 } else { 1 });
        if let Ok(sh) = get(st, &format!("/games/{gid}/platforms/{pid}/screenshots"), &[]) {
            for x in sh["screenshots"].as_array().into_iter().flatten().take(12) {
                images.push(Image { url: s(&x["image"]), thumb: s(&x["thumbnail_image"]), label: "Screenshot".into() });
            }
        }
        if images.is_empty() && g["sample_cover"].is_object() {
            images.push(Image { url: s(&g["sample_cover"]["image"]), thumb: s(&g["sample_cover"]["thumbnail_image"]), label: "Cover".into() });
        }
        Ok(Details {
            title: s(&g["title"]),
            year,
            genre: genres.join(", "),
            developer: dev.into_iter().take(2).collect::<Vec<_>>().join(", "),
            publisher: publ.into_iter().take(2).collect::<Vec<_>>().join(", "),
            description: strip_html(&s(&g["description"])),
            images,
        })
    }
}

pub fn available(st: &Settings) -> Value {
    json!([
        {"id": "igdb", "name": "IGDB", "configured": igdb::configured(st)},
        {"id": "moby", "name": "MobyGames-API", "configured": moby::configured(st)},
    ])
}

fn check(source: &str, st: &Settings) -> Result<(), String> {
    let ok = match source {
        "igdb" => igdb::configured(st),
        "moby" => moby::configured(st),
        _ => return Err("Unbekannte Quelle.".into()),
    };
    if ok { Ok(()) } else { Err("Diese Quelle ist nicht eingerichtet – Zugangsdaten unter Einstellungen eintragen.".into()) }
}

pub fn search(source: &str, st: &Settings, q: &str) -> Result<Vec<Hit>, String> {
    let q = q.trim();
    if q.is_empty() {
        return Err("Bitte einen Suchbegriff eingeben.".into());
    }
    check(source, st)?;
    if source == "igdb" { igdb::search(st, q) } else { moby::search(st, q) }
}

pub fn details(source: &str, st: &Settings, reference: &str) -> Result<Details, String> {
    check(source, st)?;
    if source == "igdb" { igdb::details(st, reference) } else { moby::details(st, reference) }
}

#[cfg(test)]
mod tests {
    #[test]
    fn year() {
        assert_eq!(super::year_of(0), "1970");
        assert_eq!(super::year_of(755_222_400), "1993"); // 10.12.1993 (Doom)
    }
}
