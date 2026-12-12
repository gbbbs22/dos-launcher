//! DOSBox finden, starten, beenden und Spielzeit messen.

use crate::conf::build_conf;
use crate::model::{guess_variant, variant_name, Install, Settings};
use crate::store::{find, now, Store};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Child, Command};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

pub type Running = Arc<Mutex<HashMap<String, Arc<Mutex<Child>>>>>;

/// Sucht ein Programm im PATH (wie `which`).
pub fn which(name: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path) {
        let p = dir.join(name);
        if p.is_file() {
            return Some(p);
        }
        if cfg!(windows) {
            let p = dir.join(format!("{name}.exe"));
            if p.is_file() {
                return Some(p);
            }
        }
    }
    None
}

pub fn install_exists(path: &str) -> bool {
    !path.is_empty() && (Path::new(path).is_file() || which(path).is_some())
}

pub fn detect_installs() -> Vec<Install> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if cfg!(windows) {
        let env = |k: &str, d: &str| std::env::var(k).unwrap_or_else(|_| d.to_string());
        let mut roots = vec![
            PathBuf::from(env("ProgramFiles", r"C:\Program Files")),
            PathBuf::from(env("ProgramFiles(x86)", r"C:\Program Files (x86)")),
            PathBuf::from(r"C:\"),
        ];
        if let Ok(l) = std::env::var("LOCALAPPDATA") {
            roots.push(Path::new(&l).join("Programs"));
        }
        for root in roots {
            let Ok(entries) = fs::read_dir(&root) else { continue };
            for e in entries.flatten() {
                if !e.file_name().to_string_lossy().to_lowercase().contains("dosbox") {
                    continue;
                }
                for exe in ["dosbox.exe", "DOSBox.exe", "dosbox-x.exe", "dosbox-staging.exe"] {
                    candidates.push(e.path().join(exe));
                    candidates.push(e.path().join("bin").join(exe));
                }
            }
        }
    }
    for name in ["dosbox-staging", "dosbox-x", "dosbox"] {
        if let Some(p) = which(name) {
            candidates.push(p);
        }
    }
    if let Ok(home) = std::env::var("HOME") {
        candidates.push(Path::new(&home).join(".local/share/flatpak/exports/bin/io.github.dosbox-staging"));
    }
    candidates.push("/var/lib/flatpak/exports/bin/io.github.dosbox-staging".into());
    candidates.push("/var/lib/flatpak/exports/bin/com.dosbox_x.DOSBox-X".into());

    let mut seen = HashSet::new();
    let mut found = Vec::new();
    for c in candidates {
        if !c.is_file() {
            continue;
        }
        let key = fs::canonicalize(&c).unwrap_or(c.clone()).to_string_lossy().to_lowercase();
        if !seen.insert(key) {
            continue;
        }
        let path = c.to_string_lossy().to_string();
        let variant = guess_variant(&path);
        found.push(Install {
            id: uuid::Uuid::new_v4().simple().to_string()[..8].to_string(),
            name: variant_name(variant).into(),
            path,
            variant: variant.into(),
            args: String::new(),
        });
    }
    found
}

pub fn resolve_install(s: &Settings, id: &str) -> Result<Install, String> {
    if s.installs.is_empty() {
        return Err("Keine DOSBox eingetragen. Bitte unter Einstellungen (⚙) eine DOSBox-Installation hinzufügen.".into());
    }
    let chosen = s
        .installs
        .iter()
        .find(|i| !id.is_empty() && i.id == id)
        .or_else(|| s.installs.iter().find(|i| i.id == s.default_install))
        .unwrap_or(&s.installs[0])
        .clone();
    if !install_exists(&chosen.path) {
        return Err(format!("DOSBox nicht gefunden: „{}“. Bitte Pfad in den Einstellungen prüfen.", chosen.path));
    }
    Ok(chosen)
}

/// Prüft, ob eine DOS-Datei existiert – ohne Groß-/Kleinschreibung (DOS kennt keine).
pub fn exists_ci(folder: &str, rel: &str) -> bool {
    let mut cur = PathBuf::from(folder);
    for part in rel.split('\\').filter(|p| !p.is_empty()) {
        let Ok(entries) = fs::read_dir(&cur) else { return false };
        let hit = entries
            .flatten()
            .find(|e| e.file_name().to_string_lossy().eq_ignore_ascii_case(part));
        match hit {
            Some(e) => cur = e.path(),
            None => return false,
        }
    }
    cur.is_file()
}

/// Zerlegt zusätzliche Startparameter, Anführungszeichen halten Teile zusammen.
fn split_args(s: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut quoted = false;
    let mut any = false;
    for ch in s.chars() {
        match ch {
            '"' => {
                quoted = !quoted;
                any = true;
            }
            c if c.is_whitespace() && !quoted => {
                if any {
                    out.push(std::mem::take(&mut cur));
                    any = false;
                }
            }
            c => {
                cur.push(c);
                any = true;
            }
        }
    }
    if any {
        out.push(cur);
    }
    out
}

pub fn is_running(running: &Running, id: &str) -> bool {
    let map = running.lock().unwrap_or_else(|e| e.into_inner());
    match map.get(id) {
        Some(child) => matches!(child.lock().map(|mut c| c.try_wait()), Ok(Ok(None))),
        None => false,
    }
}

pub fn running_ids(running: &Running) -> Vec<String> {
    let ids: Vec<String> = running.lock().unwrap_or_else(|e| e.into_inner()).keys().cloned().collect();
    let mut v: Vec<String> = ids.into_iter().filter(|id| is_running(running, id)).collect();
    v.sort();
    v
}

/// Startet DOSBox. `on_exit` wird aufgerufen, wenn DOSBox beendet wurde.
/// Mehrspieler über IPX: Spiel hosten oder einem Host beitreten
#[derive(serde::Deserialize, Clone, Debug)]
pub struct Net {
    pub role: String,
    #[serde(default)]
    pub address: String,
    #[serde(default)]
    pub port: u16,
}

impl Net {
    /// DOSBox-Befehl für die Autoexec
    fn command(&self) -> Result<String, String> {
        let port = if self.port == 0 { 213 } else { self.port };
        match self.role.as_str() {
            "host" => Ok(format!("ipxnet startserver {port}")),
            "join" => {
                let a = self.address.trim();
                if a.is_empty() || a.len() > 253 || !a.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-') {
                    return Err("Bitte eine gültige Adresse eingeben (IP-Adresse oder Hostname, ohne Port).".into());
                }
                Ok(format!("ipxnet connect {a} {port}"))
            }
            _ => Err("Unbekannte Mehrspieler-Rolle".into()),
        }
    }
}

pub fn launch(
    store: &Arc<Store>,
    running: &Running,
    id: &str,
    mode: &str,
    net: Option<Net>,
    on_exit: impl Fn() + Send + 'static,
) -> Result<String, String> {
    let settings = store.settings();
    let saves_root = (!settings.saves_off).then(|| crate::saves_root(store, &settings));
    if !["play", "setup", "dos"].contains(&mode) {
        return Err("Unbekannter Startmodus".into());
    }
    if is_running(running, id) {
        return Err("Das Spiel läuft bereits.".into());
    }
    let game = store.games().into_iter().find(|g| g.id == id).ok_or("Spiel nicht gefunden")?;
    if mode == "play" && game.exe.is_empty() {
        return Err("Keine Start-Datei eingetragen – bitte im Bearbeiten-Dialog angeben.".into());
    }
    if mode == "setup" && game.setup_exe.is_empty() {
        return Err("Keine Setup-Datei eingetragen.".into());
    }
    if game.folder.is_empty() || !Path::new(&game.folder).is_dir() {
        return Err(format!("Spielordner nicht gefunden: „{}“", game.folder));
    }
    if mode == "play" && !exists_ci(&game.folder, &game.exe) {
        return Err(format!("Start-Datei nicht gefunden: {}", game.exe));
    }

    let inst = resolve_install(&settings, &game.dosbox)?;
    if let Some(root) = &saves_root {
        crate::saves::before_session(root, &game);
    }
    let conf = store.confs().join(format!("{id}-{mode}.conf"));
    // Screenshots landen im Bilderordner des Spiels (aus DBGL übernommen oder eigener)
    let mut game_conf = game.clone();
    let cap_dir = captures_dir(store, &game);
    let _ = fs::create_dir_all(&cap_dir);
    game_conf.captures = cap_dir.to_string_lossy().to_string();
    if let Some(n) = &net {
        game_conf.opts.insert("ipx.ipx".into(), "true".into());
        let cmd = n.command()?;
        game_conf.autoexec_before = if game_conf.autoexec_before.trim().is_empty() { cmd } else { format!("{cmd}\n{}", game_conf.autoexec_before) };
    }
    fs::write(&conf, build_conf(&game_conf, mode, &inst.variant))
        .map_err(|e| format!("Konfiguration konnte nicht geschrieben werden: {e}"))?;

    let mut cmd = Command::new(&inst.path);
    cmd.arg("-conf").arg(&conf).args(split_args(&inst.args));
    // SDL minimiert Vollbild-Fenster, sobald sie den Fokus verlieren (z. B. wenn das Overlay
    // aufgeht). Das wird hier abgeschaltet – gilt für alle SDL2-Versionen (Staging, DOSBox-X).
    cmd.env("SDL_VIDEO_MINIMIZE_ON_FOCUS_LOSS", "0");
    if let Some(dir) = Path::new(&inst.path).parent().filter(|d| d.is_dir()) {
        cmd.current_dir(dir);
    }
    // DOSBox-Ausgabe für den Spiele-Doktor mitschneiden
    let logs = store.dir.join("logs");
    let _ = fs::create_dir_all(&logs);
    let log_path = logs.join(format!("{id}.log"));
    if let Ok(f) = fs::File::create(&log_path) {
        if let Ok(f2) = f.try_clone() {
            cmd.stdout(f).stderr(f2);
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // kein zusätzliches Konsolenfenster
    }
    let child = cmd.spawn().map_err(|e| format!("DOSBox konnte nicht gestartet werden: {e}"))?;
    let child = Arc::new(Mutex::new(child));
    running
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(id.to_string(), child.clone());

    if mode == "play" {
        store.with_games(|games| {
            let g = find(games, id)?;
            g.play_count += 1;
            g.last_played = Some(now());
            Ok(())
        })?;
    }

    // Auf das Ende warten, ohne die Sperre dauerhaft zu halten (damit „Beenden“ möglich bleibt)
    let (store, running, id, mode) = (store.clone(), running.clone(), id.to_string(), mode.to_string());
    let (dosbox_dir, variant, started) = (Path::new(&inst.path).parent().map(Path::to_path_buf), inst.variant.clone(), now());
    thread::spawn(move || {
        let start = Instant::now();
        let mut code = None;
        loop {
            thread::sleep(Duration::from_millis(400));
            let done = match child.lock() {
                Ok(mut c) => match c.try_wait() {
                    Ok(None) => false,
                    Ok(Some(st)) => {
                        code = st.code();
                        true
                    }
                    Err(_) => true,
                },
                Err(_) => true,
            };
            if done {
                break;
            }
        }
        let secs = start.elapsed().as_secs() as i64;
        // Ältere DOSBox-Versionen schreiben ihre Ausgabe in stdout.txt/stderr.txt im Programmordner
        if let Some(dir) = &dosbox_dir {
            for f in ["stdout.txt", "stderr.txt"] {
                let p = dir.join(f);
                let fresh = fs::metadata(&p).ok().and_then(|m| m.modified().ok()).and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_secs() as i64 >= started - 2).unwrap_or(false);
                if fresh {
                    if let Ok(text) = fs::read_to_string(&p) {
                        let log = store.dir.join("logs").join(format!("{id}.log"));
                        let mut all = fs::read_to_string(&log).unwrap_or_default();
                        all.push_str(&text);
                        let _ = fs::write(&log, all);
                    }
                }
            }
        }
        let info = serde_json::json!({ "mode": mode, "seconds": secs, "exit_code": code, "started": started, "variant": variant });
        let _ = fs::write(store.dir.join("logs").join(format!("{id}.json")), info.to_string());
        {
            let mut map = running.lock().unwrap_or_else(|e| e.into_inner());
            if map.get(&id).is_some_and(|c| Arc::ptr_eq(c, &child)) {
                map.remove(&id);
            }
        }
        if mode == "play" && secs > 0 {
            let _ = store.with_games(|games| {
                if let Some(g) = games.iter_mut().find(|g| g.id == id) {
                    g.playtime += secs;
                }
                Ok(())
            });
        }
        // Zeitmaschine: geänderte Dateien (Spielstände) sichern
        if let Some(root) = &saves_root {
            let _ = crate::saves::snapshot(root, &game, "session", secs);
        }
        on_exit();
    });
    Ok(inst.name)
}

/// Bilderordner eines Spiels (Screenshots von DOSBox, Scans aus DBGL)
pub fn captures_dir(store: &Store, g: &crate::model::Game) -> PathBuf {
    if g.captures.trim().is_empty() { store.dir.join("captures").join(&g.id) } else { PathBuf::from(g.captures.trim()) }
}

pub fn stop(running: &Running, id: &str) -> Result<(), String> {
    let child = running.lock().unwrap_or_else(|e| e.into_inner()).get(id).cloned();
    match child {
        Some(c) => c.lock().map_err(|_| "Fehler".to_string())?.kill().map_err(|e| e.to_string()),
        None => Err("Das Spiel läuft nicht.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::Net;
    #[test]
    fn ipx_befehle() {
        let host = Net { role: "host".into(), address: String::new(), port: 0 };
        assert_eq!(host.command().unwrap(), "ipxnet startserver 213");
        let join = Net { role: "join".into(), address: "192.168.1.20".into(), port: 2130 };
        assert_eq!(join.command().unwrap(), "ipxnet connect 192.168.1.20 2130");
        let bad = Net { role: "join".into(), address: "1.2.3.4\nmount x c:\\".into(), port: 213 };
        assert!(bad.command().is_err());
    }
}
