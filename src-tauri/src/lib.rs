//! DOS-Launcher – Tauri-Anwendung. Die Oberfläche (src/) ruft die Befehle hier per `invoke` auf.

mod community;
mod conf;
mod dbgl;
mod doctor;
mod dosbox;
mod model;
mod overlay;
mod pack;
mod saves;
mod scan;
mod scrape;
mod store;

use base64::Engine;
use dosbox::Running;
use model::{apply_patch, clean_settings, Game, VARIANTS};
use regex::Regex;
use serde_json::{json, Map, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use store::{find, now, now_ms, Store};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_updater::UpdaterExt;

/// Ordner für die Spielstand-Sicherungen
pub(crate) fn saves_root(store: &Store, s: &model::Settings) -> PathBuf {
    if s.saves_dir.trim().is_empty() { store.dir.join("saves") } else { PathBuf::from(s.saves_dir.trim()) }
}

#[derive(Clone)]
pub(crate) struct AppState {
    store: Arc<Store>,
    running: Running,
}

type Res<T> = Result<T, String>;

fn obj(v: Value) -> Res<Map<String, Value>> {
    match v {
        Value::Object(m) => Ok(m),
        _ => Err("Ungültige Daten".into()),
    }
}

fn public(st: &AppState, g: &Game) -> Value {
    let mut v = serde_json::to_value(g).unwrap_or(json!({}));
    v["running"] = json!(dosbox::is_running(&st.running, &g.id));
    v
}

fn notify(app: &AppHandle) {
    let _ = app.emit("status-changed", ());
}

// ---------------------------------------------------------------------------
// Spiele
// ---------------------------------------------------------------------------
#[tauri::command]
fn list_games(state: State<AppState>) -> Vec<Value> {
    state.store.games().iter().map(|g| public(&state, g)).collect()
}

#[tauri::command]
fn create_game(state: State<AppState>, data: Value) -> Res<Value> {
    let data = obj(data)?;
    let mut g = Game::default();
    apply_patch(&mut g, &data)?;
    g.id = uuid::Uuid::new_v4().simple().to_string()[..12].to_string();
    g.added = Some(now());
    let g2 = g.clone();
    state.store.with_games(|games| {
        games.push(g);
        Ok(())
    })?;
    Ok(public(&state, &g2))
}

#[tauri::command]
fn update_game(state: State<AppState>, id: String, data: Value) -> Res<Value> {
    let data = obj(data)?;
    let g = state.store.with_games(|games| {
        let g = find(games, &id)?;
        let mut copy = g.clone();
        apply_patch(&mut copy, &data)?;
        *g = copy.clone();
        Ok(copy)
    })?;
    Ok(public(&state, &g))
}

/// Mehrfachbearbeitung: dieselben Änderungen auf mehrere Spiele anwenden (alles oder nichts)
#[tauri::command]
fn update_games(state: State<AppState>, ids: Vec<String>, data: Value) -> Res<usize> {
    let data = obj(data)?;
    state.store.with_games(|games| {
        let mut changed = Vec::new();
        for id in &ids {
            let g = games.iter().find(|g| &g.id == id).ok_or("Spiel nicht gefunden")?;
            let mut copy = g.clone();
            apply_patch(&mut copy, &data).map_err(|e| format!("{}: {e}", g.name))?;
            changed.push(copy);
        }
        for c in &changed {
            if let Some(g) = games.iter_mut().find(|g| g.id == c.id) {
                *g = c.clone();
            }
        }
        Ok(changed.len())
    })
}

#[tauri::command]
fn delete_games(state: State<AppState>, ids: Vec<String>) -> Res<usize> {
    let removed = state.store.with_games(|games| {
        let (gone, keep): (Vec<Game>, Vec<Game>) = std::mem::take(games).into_iter().partition(|g| ids.contains(&g.id));
        *games = keep;
        Ok(gone)
    })?;
    for g in &removed {
        if !g.cover.is_empty() {
            let _ = fs::remove_file(state.store.covers().join(&g.cover));
        }
        for mode in ["play", "setup", "dos"] {
            let _ = fs::remove_file(state.store.confs().join(format!("{}-{mode}.conf", g.id)));
        }
    }
    Ok(removed.len())
}

#[tauri::command]
fn delete_game(state: State<AppState>, id: String) -> Res<()> {
    let g = state.store.with_games(|games| {
        let pos = games.iter().position(|g| g.id == id).ok_or("Spiel nicht gefunden")?;
        Ok(games.remove(pos))
    })?;
    if !g.cover.is_empty() {
        let _ = fs::remove_file(state.store.covers().join(&g.cover));
    }
    for mode in ["play", "setup", "dos"] {
        let _ = fs::remove_file(state.store.confs().join(format!("{id}-{mode}.conf")));
    }
    Ok(())
}

#[tauri::command]
fn get_conf(state: State<AppState>, id: String, mode: String) -> Res<String> {
    let g = state.store.games().into_iter().find(|g| g.id == id).ok_or("Spiel nicht gefunden")?;
    let variant = dosbox::resolve_install(&state.store.settings(), &g.dosbox)
        .map(|i| i.variant)
        .unwrap_or_else(|_| "staging".into());
    Ok(conf::build_conf(&g, &mode, &variant))
}

// ---------------------------------------------------------------------------
// Starten / Beenden
// ---------------------------------------------------------------------------
#[tauri::command]
fn launch_game(app: AppHandle, state: State<AppState>, id: String, mode: String, net: Option<dosbox::Net>) -> Res<String> {
    let app2 = app.clone();
    let name = dosbox::launch(&state.store, &state.running, &id, &mode, net, move || {
        notify(&app2);
        let a = app2.clone();
        let _ = app2.run_on_main_thread(move || overlay::sync_shortcut(&a));
    })?;
    // Overlay bedient das zuletzt gestartete Spiel
    let pid = state.running.lock().ok().and_then(|m| m.get(&id).and_then(|c| c.lock().ok().map(|c| c.id()))).unwrap_or(0);
    *overlay::CURRENT.lock().unwrap_or_else(|e| e.into_inner()) = Some((id.clone(), pid));
    overlay::sync_shortcut(&app);
    notify(&app);
    Ok(name)
}

// ---------------------------------------------------------------------------
// Spiel-Overlay
// ---------------------------------------------------------------------------
#[tauri::command]
fn overlay_state(state: State<AppState>) -> Res<Value> {
    let cur = overlay::CURRENT.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let Some((id, _)) = cur else { return Ok(json!(null)) };
    let g = game_of(&state, &id)?;
    let variant = dosbox::resolve_install(&state.store.settings(), &g.dosbox).map(|i| i.variant).unwrap_or_else(|_| "staging".into());
    // Handbuch-Seiten: Bilder mit „Manual“/„Handbuch“/„Anleitung“ im Namen, sonst alle Bilder
    let all: Vec<String> = list_captures(state.clone(), id.clone())?.iter().filter_map(|v| v["name"].as_str().map(String::from)).collect();
    let manual: Vec<String> = all
        .iter()
        .filter(|n| {
            let l = n.to_lowercase();
            ["manual", "handbuch", "anleitung", "booklet", "reference", "codewheel", "code wheel", "codes"].iter().any(|k| l.contains(k))
        })
        .cloned()
        .collect();
    let layout = g.opts.get("dos.keyboardlayout").or_else(|| g.opts.get("dos.keyboard_layout")).cloned().unwrap_or_default();
    Ok(json!({ "game": public(&state, &g), "variant": variant, "manual": if manual.is_empty() { all.clone() } else { manual }, "images": all, "layout": layout }))
}

#[tauri::command]
fn overlay_close(app: AppHandle) {
    overlay::close(&app);
}

#[tauri::command]
fn overlay_send(app: AppHandle, strokes: Vec<overlay::Stroke>) -> Res<()> {
    overlay::send(&app, strokes)
}

#[tauri::command]
async fn overlay_action(app: AppHandle, state: State<'_, AppState>, action: String) -> Res<String> {
    let cur = overlay::CURRENT.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let Some((id, _)) = cur else { return Err("Kein Spiel aktiv.".into()) };
    match action.as_str() {
        "stop" => {
            overlay::close(&app);
            dosbox::stop(&state.running, &id)?;
            Ok("Spiel beendet".into())
        }
        "save" => {
            let st = state.inner().clone();
            let snap = tauri::async_runtime::spawn_blocking(move || {
                let g = game_of(&st, &id)?;
                saves::snapshot(&saves_root(&st.store, &st.store.settings()), &g, "manual", 0)
            })
            .await
            .map_err(|e| e.to_string())??;
            Ok(match snap {
                Some(s) => format!("{} Datei(en) gesichert", s.files.len()),
                None => "Seit der letzten Sicherung hat sich nichts geändert".into(),
            })
        }
        _ => Err("Unbekannte Aktion".into()),
    }
}

#[tauri::command]
fn stop_game(state: State<AppState>, id: String) -> Res<()> {
    dosbox::stop(&state.running, &id)
}

#[tauri::command]
fn open_game_folder(app: AppHandle, state: State<AppState>, id: String) -> Res<()> {
    let g = state.store.games().into_iter().find(|g| g.id == id).ok_or("Spiel nicht gefunden")?;
    if g.folder.is_empty() || !Path::new(&g.folder).is_dir() {
        return Err("Ordner nicht gefunden.".into());
    }
    app.opener().open_path(g.folder, None::<&str>).map_err(|e| e.to_string())
}

#[tauri::command]
fn open_data_dir(app: AppHandle, state: State<AppState>) -> Res<()> {
    app.opener()
        .open_path(state.store.dir.to_string_lossy().to_string(), None::<&str>)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn open_url(app: AppHandle, url: String) -> Res<()> {
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err("Nur Web-Adressen werden geöffnet.".into());
    }
    app.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())
}

// ---------------------------------------------------------------------------
// Cover
// ---------------------------------------------------------------------------
fn image_ext(d: &[u8]) -> Option<&'static str> {
    if d.starts_with(b"\x89PNG") {
        Some("png")
    } else if d.starts_with(b"\xff\xd8") {
        Some("jpg")
    } else if d.starts_with(b"GIF87a") || d.starts_with(b"GIF89a") {
        Some("gif")
    } else if d.len() > 12 && &d[..4] == b"RIFF" && &d[8..12] == b"WEBP" {
        Some("webp")
    } else {
        None
    }
}

fn store_cover(st: &AppState, id: &str, data: Vec<u8>) -> Res<Value> {
    let ext = image_ext(&data).ok_or("Das ist kein unterstütztes Bild (PNG, JPG, GIF, WebP).")?;
    let name = format!("{id}-{}.{ext}", now_ms());
    fs::write(st.store.covers().join(&name), &data).map_err(|e| e.to_string())?;
    let (g, old) = st.store.with_games(|games| {
        let g = find(games, id)?;
        let old = std::mem::replace(&mut g.cover, name.clone());
        Ok((g.clone(), old))
    })?;
    if !old.is_empty() && old != name {
        let _ = fs::remove_file(st.store.covers().join(old));
    }
    Ok(public(st, &g))
}

#[tauri::command]
async fn set_cover(state: State<'_, AppState>, id: String, body: Value) -> Res<Value> {
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let data = if let Some(url) = body["url"].as_str().filter(|u| !u.is_empty()) {
            let d = scrape::download_image(url).map_err(|e| {
                format!("{e} – Tipp: Bild speichern (Rechtsklick → „Bild speichern unter“) und die Datei hierher ziehen.")
            })?;
            if image_ext(&d).is_none() {
                return Err("Unter dieser Adresse liegt kein Bild, sondern eine Webseite. Tipp: Das Cover auf MobyGames \
                            erst anklicken, damit es groß angezeigt wird, und dann dieses große Bild ziehen."
                    .to_string());
            }
            d
        } else if let Some(b64) = body["data"].as_str() {
            let raw = b64.split_once(";base64,").map(|x| x.1).unwrap_or(b64);
            base64::engine::general_purpose::STANDARD.decode(raw.trim()).map_err(|_| "Bilddaten ungültig.")?
        } else if let Some(p) = body["path"].as_str() {
            let meta = fs::metadata(p).map_err(|_| "Bilddatei nicht gefunden.")?;
            if meta.len() > scrape::MAX_IMAGE {
                return Err("Bild ist zu groß (max. 20 MB).".into());
            }
            fs::read(p).map_err(|e| e.to_string())?
        } else {
            return Err("Kein Bild angegeben.".into());
        };
        store_cover(&st, &id, data)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn remove_cover(state: State<AppState>, id: String) -> Res<Value> {
    let (g, old) = state.store.with_games(|games| {
        let g = find(games, &id)?;
        let old = std::mem::take(&mut g.cover);
        Ok((g.clone(), old))
    })?;
    if !old.is_empty() {
        let _ = fs::remove_file(state.store.covers().join(old));
    }
    Ok(public(&state, &g))
}

// ---------------------------------------------------------------------------
// Einstellungen & Status
// ---------------------------------------------------------------------------
fn settings_json(st: &AppState) -> Value {
    let mut v = serde_json::to_value(st.store.settings()).unwrap_or(json!({}));
    v["variants"] = json!(VARIANTS.iter().map(|(k, n)| (k.to_string(), json!(n))).collect::<Map<_, _>>());
    v["data_dir"] = json!(st.store.dir.to_string_lossy());
    v["saves_default"] = json!(st.store.dir.join("saves").to_string_lossy());
    v
}

#[tauri::command]
fn get_settings(state: State<AppState>) -> Value {
    settings_json(&state)
}

#[tauri::command]
fn save_settings(state: State<AppState>, data: Value) -> Res<Value> {
    let s = clean_settings(&obj(data)?, &state.store.settings());
    state.store.save_settings(&s)?;
    overlay::ENABLED.store(!s.overlay_off, std::sync::atomic::Ordering::SeqCst);
    Ok(settings_json(&state))
}

#[tauri::command]
fn detect_installs() -> Vec<model::Install> {
    dosbox::detect_installs()
}

#[tauri::command]
fn get_status(state: State<AppState>) -> Value {
    let s = state.store.settings();
    json!({
        "running": dosbox::running_ids(&state.running),
        "dosbox_ok": s.installs.iter().any(|i| dosbox::install_exists(&i.path)),
        "scrapers": scrape::available(&s),
    })
}

// ---------------------------------------------------------------------------
// Dateiauswahl, Scan, Online-Suche
// ---------------------------------------------------------------------------
#[tauri::command]
async fn pick(app: AppHandle, kind: String, start: String) -> Res<String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut d = app.dialog().file();
        if !start.is_empty() && Path::new(&start).is_dir() {
            d = d.set_directory(&start);
        }
        let all = ["*"];
        let picked = match kind.as_str() {
            "folder" => d.blocking_pick_folder(),
            "exe" => d.add_filter("DOS-Programme", &["exe", "EXE", "com", "COM", "bat", "BAT"]).add_filter("Alle Dateien", &all).blocking_pick_file(),
            "image" => d.add_filter("CD-/Disketten-Images", &["iso", "ISO", "cue", "CUE", "img", "IMG", "ima", "IMA"]).add_filter("Alle Dateien", &all).blocking_pick_file(),
            "dosbox" if cfg!(windows) => d.add_filter("Programme", &["exe"]).blocking_pick_file(),
            "cover" => d.add_filter("Bilder", &["png", "jpg", "jpeg", "webp", "gif"]).blocking_pick_file(),
            "zip" => d.add_filter("Gamepack (ZIP)", &["zip", "ZIP"]).blocking_pick_file(),
            _ => d.blocking_pick_file(),
        };
        Ok(picked
            .and_then(|p| p.into_path().ok())
            .map(|p: PathBuf| p.to_string_lossy().to_string())
            .unwrap_or_default())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn scan_folder(state: State<'_, AppState>, folder: String) -> Res<Vec<String>> {
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || scan::scan_folder(&st.store, folder.trim()))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn scrape_search(state: State<'_, AppState>, source: String, query: String) -> Res<Vec<scrape::Hit>> {
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || scrape::search(&source, &st.store.settings(), &query))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn scrape_details(state: State<'_, AppState>, source: String, gameref: String) -> Res<scrape::Details> {
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || scrape::details(&source, &st.store.settings(), &gameref))
        .await
        .map_err(|e| e.to_string())?
}

// ---------------------------------------------------------------------------
// Gamepacks
// ---------------------------------------------------------------------------
#[tauri::command]
async fn pick_save(app: AppHandle, name: String) -> Res<String> {
    tauri::async_runtime::spawn_blocking(move || {
        let p = app.dialog().file().set_file_name(&name).add_filter("Gamepack (ZIP)", &["zip"]).blocking_save_file();
        Ok(p.and_then(|p| p.into_path().ok()).map(|p: PathBuf| p.to_string_lossy().to_string()).unwrap_or_default())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn export_pack(state: State<'_, AppState>, id: String, path: String, captures: bool) -> Res<usize> {
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let g = game_of(&st, &id)?;
        let cover = (!g.cover.is_empty()).then(|| st.store.covers().join(&g.cover)).filter(|p| p.is_file());
        let caps = captures.then(|| dosbox::captures_dir(&st.store, &g));
        let mut target = PathBuf::from(path.trim());
        if target.extension().is_none() {
            target.set_extension("zip");
        }
        pack::export(&g, cover, caps, &target)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn import_pack(state: State<'_, AppState>, path: String, target: String) -> Res<Value> {
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let dir = PathBuf::from(target.trim());
        if !dir.is_dir() {
            return Err("Zielordner nicht gefunden.".to_string());
        }
        let (mut g, cover) = pack::import(Path::new(path.trim()), &dir)?;
        g.id = uuid::Uuid::new_v4().simple().to_string()[..12].to_string();
        g.added = Some(now());
        let id = g.id.clone();
        st.store.with_games(|games| {
            games.push(g);
            Ok(())
        })?;
        if let Some(c) = cover {
            if let Ok(d) = fs::read(&c) {
                let _ = store_cover(&st, &id, d);
            }
        }
        let g = game_of(&st, &id)?;
        Ok(public(&st, &g))
    })
    .await
    .map_err(|e| e.to_string())?
}

// ---------------------------------------------------------------------------
// Community-Konfigurationen
// ---------------------------------------------------------------------------
#[tauri::command]
async fn community_search(query: String) -> Res<Vec<community::Entry>> {
    tauri::async_runtime::spawn_blocking(move || community::search(&query)).await.map_err(|e| e.to_string())?
}

/// Prüft eine Konfiguration (auch die eigene vor dem Teilen) und gibt nur die erlaubten Werte zurück
#[tauri::command]
fn community_sanitize(values: Value) -> Res<Map<String, Value>> {
    community::sanitize(&values).ok_or_else(|| "Keine teilbaren Einstellungen gefunden.".to_string())
}

#[tauri::command]
fn community_info() -> Value {
    json!({ "repo": community::REPO, "prefix": community::TITLE_PREFIX })
}

// ---------------------------------------------------------------------------
// Mehrspieler: eigene Adressen anzeigen
// ---------------------------------------------------------------------------
#[tauri::command]
async fn my_addresses() -> Value {
    tauri::async_runtime::spawn_blocking(|| {
        // Lokale Adresse: Route ins Internet bestimmen (es werden keine Daten gesendet)
        let local = std::net::UdpSocket::bind("0.0.0.0:0")
            .and_then(|s| s.connect("8.8.8.8:80").map(|_| s))
            .and_then(|s| s.local_addr())
            .map(|a| a.ip().to_string())
            .ok();
        // Öffentliche Adresse über einen einfachen Dienst
        let public = ureq::AgentBuilder::new()
            .timeout(std::time::Duration::from_secs(6))
            .build()
            .get("https://api.ipify.org")
            .call()
            .ok()
            .and_then(|r| r.into_string().ok())
            .map(|s| s.trim().to_string())
            .filter(|s| s.len() < 50 && s.chars().all(|c| c.is_ascii_hexdigit() || c == '.' || c == ':'));
        json!({ "local": local, "public": public })
    })
    .await
    .unwrap_or(json!({}))
}

// ---------------------------------------------------------------------------
// Spiele-Doktor & Screenshots
// ---------------------------------------------------------------------------
#[tauri::command]
fn diagnose(state: State<AppState>, id: String) -> Res<doctor::Report> {
    let g = game_of(&state, &id)?;
    Ok(doctor::diagnose(&state.store.dir.join("logs"), &g))
}

const SHOT_EXT: [&str; 5] = ["png", "jpg", "jpeg", "gif", "bmp"];

#[tauri::command]
fn list_captures(state: State<AppState>, id: String) -> Res<Vec<Value>> {
    let g = game_of(&state, &id)?;
    let dir = dosbox::captures_dir(&state.store, &g);
    let mut v: Vec<(String, u64, i64)> = fs::read_dir(&dir)
        .map(|rd| {
            rd.flatten()
                .filter_map(|e| {
                    let name = e.file_name().to_string_lossy().to_string();
                    let ext = Path::new(&name).extension()?.to_string_lossy().to_lowercase();
                    let meta = e.metadata().ok()?;
                    let mtime = meta.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_secs() as i64;
                    (SHOT_EXT.contains(&ext.as_str()) && meta.is_file()).then_some((name, meta.len(), mtime))
                })
                .collect()
        })
        .unwrap_or_default();
    v.sort_by(|a, b| a.0.to_lowercase().cmp(&b.0.to_lowercase()));
    Ok(v.into_iter().map(|(name, size, mtime)| json!({"name": name, "size": size, "mtime": mtime})).collect())
}

#[tauri::command]
fn open_captures_dir(app: AppHandle, state: State<AppState>, id: String) -> Res<()> {
    let g = game_of(&state, &id)?;
    let dir = dosbox::captures_dir(&state.store, &g);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    app.opener().open_path(dir.to_string_lossy().to_string(), None::<&str>).map_err(|e| e.to_string())
}

/// Bild aus dem Bilderordner als Cover verwenden
#[tauri::command]
fn cover_from_capture(state: State<AppState>, id: String, name: String) -> Res<Value> {
    let g = game_of(&state, &id)?;
    if name.contains(['/', '\\']) || name.contains("..") {
        return Err("Ungültiger Dateiname".into());
    }
    let data = fs::read(dosbox::captures_dir(&state.store, &g).join(&name)).map_err(|e| e.to_string())?;
    store_cover(&state, &id, data)
}

// ---------------------------------------------------------------------------
// Spielstand-Zeitmaschine
// ---------------------------------------------------------------------------
fn game_of(st: &AppState, id: &str) -> Res<Game> {
    st.store.games().into_iter().find(|g| g.id == id).ok_or_else(|| "Spiel nicht gefunden".to_string())
}

#[tauri::command]
fn list_saves(state: State<AppState>, id: String) -> Res<Vec<saves::Snapshot>> {
    let g = game_of(&state, &id)?;
    Ok(saves::list(&saves_root(&state.store, &state.store.settings()), &g))
}

#[tauri::command]
async fn save_now(state: State<'_, AppState>, id: String) -> Res<Option<saves::Snapshot>> {
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let g = game_of(&st, &id)?;
        saves::snapshot(&saves_root(&st.store, &st.store.settings()), &g, "manual", 0)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn restore_save(state: State<'_, AppState>, id: String, snap: String) -> Res<usize> {
    let st = state.inner().clone();
    if dosbox::is_running(&st.running, &id) {
        return Err("Das Spiel läuft gerade – bitte erst beenden.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let g = game_of(&st, &id)?;
        saves::restore(&saves_root(&st.store, &st.store.settings()), &g, &snap)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn delete_save(state: State<AppState>, id: String, snap: String) -> Res<()> {
    let g = game_of(&state, &id)?;
    saves::delete(&saves_root(&state.store, &state.store.settings()), &g, &snap)
}

#[tauri::command]
fn open_saves_dir(app: AppHandle, state: State<AppState>, id: String) -> Res<()> {
    let g = game_of(&state, &id)?;
    let dir = saves::game_dir(&saves_root(&state.store, &state.store.settings()), &g);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    app.opener().open_path(dir.to_string_lossy().to_string(), None::<&str>).map_err(|e| e.to_string())
}

// ---------------------------------------------------------------------------
// Import aus DBGL
// ---------------------------------------------------------------------------
#[tauri::command]
async fn dbgl_preview(dir: String) -> Res<dbgl::Preview> {
    tauri::async_runtime::spawn_blocking(move || dbgl::preview(Path::new(dir.trim())))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn dbgl_import(state: State<'_, AppState>, dir: String) -> Res<Value> {
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut settings = st.store.settings();
        let imp = dbgl::convert(Path::new(dir.trim()), &settings)?;

        // Neue DOSBox-Versionen übernehmen
        let installs_added = imp.installs.len();
        if installs_added > 0 {
            settings.installs.extend(imp.installs.clone());
            if settings.default_install.is_empty() {
                settings.default_install = settings.installs[0].id.clone();
            }
            st.store.save_settings(&settings)?;
        }

        // Spiele übernehmen (bereits vorhandene – gleicher Name und Ordner – überspringen)
        let key = |g: &Game| (g.name.to_lowercase(), g.folder.replace('/', "\\").to_lowercase());
        let mut new_with_cover = Vec::new();
        let (added, skipped) = st.store.with_games(|games| {
            let known: std::collections::HashSet<_> = games.iter().map(key).collect();
            let (mut added, mut skipped) = (0, 0);
            for (mut g, cover) in imp.games {
                if known.contains(&key(&g)) {
                    skipped += 1;
                    continue;
                }
                g.id = uuid::Uuid::new_v4().simple().to_string()[..12].to_string();
                if g.added.is_none() {
                    g.added = Some(now());
                }
                if let Some(c) = cover {
                    new_with_cover.push((g.id.clone(), c));
                }
                games.push(g);
                added += 1;
            }
            Ok((added, skipped))
        })?;

        // Cover kopieren
        let mut covers = 0;
        let mut warnings = imp.warnings;
        for (id, path) in new_with_cover {
            match fs::read(&path).map_err(|e| e.to_string()).and_then(|d| store_cover(&st, &id, d)) {
                Ok(_) => covers += 1,
                Err(e) => warnings.push(format!("Cover {}: {e}", path.display())),
            }
        }
        Ok(json!({ "added": added, "skipped": skipped, "covers": covers, "installs_added": installs_added, "warnings": warnings }))
    })
    .await
    .map_err(|e| e.to_string())?
}

// ---------------------------------------------------------------------------
// Updates (über GitHub-Releases, signiert)
// ---------------------------------------------------------------------------
#[tauri::command]
fn app_version(app: AppHandle) -> String {
    app.package_info().version.to_string()
}

/// Liefert die neue Version, wenn ein Update bereitsteht – sonst null.
#[tauri::command]
async fn check_update(app: AppHandle) -> Res<Option<Value>> {
    let update = app
        .updater_builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())?
        .check()
        .await
        .map_err(|e| format!("Update-Prüfung fehlgeschlagen: {e}"))?;
    Ok(update.map(|u| json!({ "version": u.version, "notes": u.body.unwrap_or_default() })))
}

/// Lädt das Update, installiert es und startet das Programm neu.
#[tauri::command]
async fn install_update(app: AppHandle) -> Res<()> {
    let update = app
        .updater_builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())?
        .check()
        .await
        .map_err(|e| format!("Update-Prüfung fehlgeschlagen: {e}"))?
        .ok_or("Kein Update verfügbar.")?;
    update
        .download_and_install(|_, _| {}, || {})
        .await
        .map_err(|e| format!("Update fehlgeschlagen: {e}"))?;
    app.restart();
}

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------
fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

/// Datenordner: neben der .exe, wenn dort eine Datei „portable.txt“ liegt – sonst im Benutzerprofil.
fn data_dir(app: &AppHandle) -> PathBuf {
    if let Some(dir) = std::env::current_exe().ok().and_then(|p| p.parent().map(Path::to_path_buf)) {
        if dir.join("portable.txt").exists() {
            return dir.join("data");
        }
    }
    app.path().app_data_dir().unwrap_or_else(|_| PathBuf::from("data"))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let cover_name = Regex::new(r"^[\w-]+\.(png|jpg|gif|webp)$").unwrap();
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state() == tauri_plugin_global_shortcut::ShortcutState::Pressed {
                        overlay::toggle(app);
                    }
                })
                .build(),
        )
        // Cover-Bilder aus dem Datenordner: cover://localhost/<datei> (Windows: http://cover.localhost/<datei>)
        .register_uri_scheme_protocol("cover", move |ctx, req| {
            let name = req.uri().path().trim_start_matches('/').to_string();
            let file = ctx
                .app_handle()
                .try_state::<AppState>()
                .filter(|_| cover_name.is_match(&name))
                .and_then(|st| fs::read(st.store.covers().join(&name)).ok());
            match file {
                Some(bytes) => {
                    let mime = match name.rsplit('.').next() {
                        Some("png") => "image/png",
                        Some("gif") => "image/gif",
                        Some("webp") => "image/webp",
                        _ => "image/jpeg",
                    };
                    tauri::http::Response::builder()
                        .header("Content-Type", mime)
                        .header("Cache-Control", "max-age=31536000, immutable")
                        .body(bytes)
                        .unwrap()
                }
                None => tauri::http::Response::builder().status(404).body(Vec::new()).unwrap(),
            }
        })
        // Bilder aus dem Bilderordner eines Spiels: shot://localhost/<spiel-id>/<datei>
        .register_uri_scheme_protocol("shot", |ctx, req| {
            let path = req.uri().path().trim_start_matches('/').to_string();
            let decoded = percent_decode(&path);
            let file = decoded.split_once('/').and_then(|(id, name)| {
                if name.contains(['/', '\\']) || name.contains("..") || id.chars().any(|c| !c.is_ascii_alphanumeric()) {
                    return None;
                }
                let st = ctx.app_handle().try_state::<AppState>()?;
                let g = st.store.games().into_iter().find(|g| g.id == id)?;
                fs::read(dosbox::captures_dir(&st.store, &g).join(name)).ok().map(|b| (b, name.to_lowercase()))
            });
            match file {
                Some((bytes, name)) => {
                    let mime = match name.rsplit('.').next() {
                        Some("png") => "image/png",
                        Some("gif") => "image/gif",
                        Some("bmp") => "image/bmp",
                        _ => "image/jpeg",
                    };
                    tauri::http::Response::builder().header("Content-Type", mime).body(bytes).unwrap()
                }
                None => tauri::http::Response::builder().status(404).body(Vec::new()).unwrap(),
            }
        })
        .setup(|app| {
            let dir = data_dir(app.handle());
            let store = Store::new(dir.clone())
                .map_err(|e| format!("Datenordner {} konnte nicht angelegt werden: {e}", dir.display()))?;
            let settings = store.settings(); // legt beim ersten Start die Einstellungen an und sucht DOSBox
            overlay::ENABLED.store(!settings.overlay_off, std::sync::atomic::Ordering::SeqCst);
            app.manage(AppState { store: Arc::new(store), running: Default::default() });
            // Overlay-Fenster vorbereiten (unsichtbar) und Gamepad im Hintergrund lesen
            let _ = tauri::WebviewWindowBuilder::new(app, overlay::LABEL, tauri::WebviewUrl::App("overlay.html".into()))
                .title("DOS-Launcher Overlay")
                .decorations(false)
                .transparent(true)
                .always_on_top(true)
                .skip_taskbar(true)
                .resizable(false)
                .shadow(false)
                .visible(false)
                .focused(false)
                .build();
            overlay::start_gamepad(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_games, create_game, update_game, update_games, delete_game, delete_games, get_conf,
            launch_game, stop_game, open_game_folder, open_data_dir, open_url,
            set_cover, remove_cover,
            get_settings, save_settings, detect_installs, get_status,
            pick, scan_folder, scrape_search, scrape_details,
            app_version, check_update, install_update,
            dbgl_preview, dbgl_import,
            list_saves, save_now, restore_save, delete_save, open_saves_dir,
            diagnose, list_captures, open_captures_dir, cover_from_capture, my_addresses,
            community_search, community_sanitize, community_info,
            pick_save, export_pack, import_pack,
            overlay_state, overlay_close, overlay_send, overlay_action
        ])
        .run(tauri::generate_context!())
        .expect("Fehler beim Starten des DOS-Launchers");
}
