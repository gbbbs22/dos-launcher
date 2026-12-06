//! Spielstand-Zeitmaschine.
//!
//! Vor dem ersten Start wird ein Abbild des Spielordners angelegt (Dateiname → Größe + Änderungszeit).
//! Nach jeder Sitzung werden alle neuen oder geänderten Dateien in eine Sicherung kopiert.
//! Ein früherer Stand wird wiederhergestellt, indem für jede Datei die neueste Version bis zu
//! diesem Zeitpunkt zurückkopiert wird – vorher wird der aktuelle Stand automatisch gesichert.
//!
//! Aufbau:  <saves>/<Spielname>/index.json
//!          <saves>/<Spielname>/<Zeitstempel>/snapshot.json + files/<relativer Pfad>

use crate::model::Game;
use crate::store::{now, now_ms};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

/// Einzelne Datei größer als das wird nicht gesichert (Spielstände sind klein).
const MAX_FILE: u64 = 25 * 1024 * 1024;
/// Pro Sitzung höchstens so viel sichern.
const MAX_TOTAL: u64 = 250 * 1024 * 1024;
/// Ordner mit mehr Dateien werden nicht durchsucht.
const MAX_FILES: usize = 30_000;
/// So viele Sicherungen pro Spiel aufheben (ältere werden zusammengeführt).
pub const KEEP: usize = 40;

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(default)]
pub struct FileEntry {
    pub path: String,
    pub size: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(default)]
pub struct Snapshot {
    pub id: String,
    pub time: i64,
    /// session | manual | before-restore
    pub kind: String,
    pub seconds: i64,
    pub files: Vec<FileEntry>,
    pub skipped: Vec<String>,
}

type Index = BTreeMap<String, (u64, i64)>;

/// Ordnername für ein Spiel: lesbar und gleich auf allen PCs (für Cloud-Ordner).
pub fn game_dir(root: &Path, g: &Game) -> PathBuf {
    let name: String = g
        .name
        .chars()
        .map(|c| if c.is_alphanumeric() || " -_.()".contains(c) { c } else { '_' })
        .collect::<String>()
        .trim()
        .trim_end_matches('.')
        .to_string();
    root.join(if name.is_empty() { g.id.clone() } else { name })
}

/// Alle Dateien des Spielordners mit Größe und Änderungszeit.
fn scan(folder: &Path) -> Result<Index, String> {
    let mut out = Index::new();
    let mut stack = vec![folder.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(rd) = fs::read_dir(&dir) else { continue };
        for e in rd.flatten() {
            let Ok(meta) = e.metadata() else { continue };
            if meta.is_dir() {
                stack.push(e.path());
            } else if meta.is_file() {
                let rel = e.path().strip_prefix(folder).unwrap_or(&e.path()).to_string_lossy().replace('\\', "/");
                let mtime = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_secs() as i64).unwrap_or(0);
                out.insert(rel, (meta.len(), mtime));
                if out.len() > MAX_FILES {
                    return Err("Spielordner hat zu viele Dateien für die Zeitmaschine.".into());
                }
            }
        }
    }
    Ok(out)
}

fn read_index(dir: &Path) -> Option<Index> {
    serde_json::from_str(&fs::read_to_string(dir.join("index.json")).ok()?).ok()
}

fn write_index(dir: &Path, idx: &Index) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    fs::write(dir.join("index.json"), serde_json::to_string(idx).unwrap_or_default()).map_err(|e| e.to_string())
}

/// Vor dem Start: Ausgangszustand festhalten, falls es noch keinen gibt.
pub fn before_session(root: &Path, g: &Game) {
    let dir = game_dir(root, g);
    if read_index(&dir).is_none() {
        if let Ok(idx) = scan(Path::new(&g.folder)) {
            let _ = write_index(&dir, &idx);
        }
    }
}

fn copy_into(src_folder: &Path, snap_dir: &Path, rel: &str) -> std::io::Result<u64> {
    let src = src_folder.join(rel);
    let dst = snap_dir.join("files").join(rel);
    if let Some(p) = dst.parent() {
        fs::create_dir_all(p)?;
    }
    fs::copy(&src, &dst)
}

/// Sichert alle seit dem letzten Abbild geänderten Dateien. Gibt die neue Sicherung zurück (oder None, wenn nichts geändert wurde).
pub fn snapshot(root: &Path, g: &Game, kind: &str, seconds: i64) -> Result<Option<Snapshot>, String> {
    let folder = Path::new(&g.folder);
    if !folder.is_dir() {
        return Err("Spielordner nicht gefunden.".into());
    }
    let dir = game_dir(root, g);
    let current = scan(folder)?;
    let Some(old) = read_index(&dir) else {
        write_index(&dir, &current)?;
        return Ok(None);
    };
    let changed: Vec<&String> = current.iter().filter(|(k, v)| old.get(*k) != Some(*v)).map(|(k, _)| k).collect();
    if changed.is_empty() {
        return Ok(None);
    }
    let mut snap = Snapshot { id: format!("{}", now_ms()), time: now(), kind: kind.into(), seconds, ..Default::default() };
    let snap_dir = dir.join(&snap.id);
    let mut total = 0u64;
    for rel in changed {
        let size = current[rel].0;
        if size > MAX_FILE || total + size > MAX_TOTAL {
            snap.skipped.push(rel.clone());
            continue;
        }
        match copy_into(folder, &snap_dir, rel) {
            Ok(n) => {
                total += n;
                snap.files.push(FileEntry { path: rel.clone(), size });
            }
            Err(_) => snap.skipped.push(rel.clone()),
        }
    }
    if snap.files.is_empty() {
        let _ = fs::remove_dir_all(&snap_dir);
        write_index(&dir, &current)?;
        return Ok(None);
    }
    fs::write(snap_dir.join("snapshot.json"), serde_json::to_string_pretty(&snap).unwrap_or_default()).map_err(|e| e.to_string())?;
    write_index(&dir, &current)?;
    prune(&dir);
    Ok(Some(snap))
}

/// Alle Sicherungen eines Spiels, neueste zuerst.
pub fn list(root: &Path, g: &Game) -> Vec<Snapshot> {
    let dir = game_dir(root, g);
    let mut v: Vec<Snapshot> = fs::read_dir(&dir)
        .map(|rd| {
            rd.flatten()
                .filter_map(|e| serde_json::from_str::<Snapshot>(&fs::read_to_string(e.path().join("snapshot.json")).ok()?).ok())
                .collect()
        })
        .unwrap_or_default();
    v.sort_by(|a, b| b.id.cmp(&a.id));
    v
}

/// Älteste Sicherungen in die nächstjüngere einfließen lassen, damit Wiederherstellen weiter funktioniert.
fn prune(dir: &Path) {
    let mut snaps: Vec<Snapshot> = fs::read_dir(dir)
        .map(|rd| rd.flatten().filter_map(|e| serde_json::from_str(&fs::read_to_string(e.path().join("snapshot.json")).ok()?).ok()).collect())
        .unwrap_or_default();
    snaps.sort_by(|a, b| a.id.cmp(&b.id));
    while snaps.len() > KEEP {
        let oldest = snaps.remove(0);
        let next = &mut snaps[0];
        let (old_dir, next_dir) = (dir.join(&oldest.id), dir.join(&next.id));
        for f in &oldest.files {
            if !next.files.iter().any(|x| x.path == f.path) {
                let dst = next_dir.join("files").join(&f.path);
                if let Some(p) = dst.parent() {
                    let _ = fs::create_dir_all(p);
                }
                if fs::rename(old_dir.join("files").join(&f.path), &dst).is_ok() || fs::copy(old_dir.join("files").join(&f.path), &dst).is_ok() {
                    next.files.push(f.clone());
                }
            }
        }
        let _ = fs::write(next_dir.join("snapshot.json"), serde_json::to_string_pretty(&*next).unwrap_or_default());
        let _ = fs::remove_dir_all(&old_dir);
    }
}

/// Stellt den Stand nach der Sicherung `id` wieder her. Vorher wird der aktuelle Stand gesichert.
pub fn restore(root: &Path, g: &Game, id: &str) -> Result<usize, String> {
    let dir = game_dir(root, g);
    let folder = Path::new(&g.folder);
    let snaps = list(root, g);
    if !snaps.iter().any(|s| s.id == id) {
        return Err("Sicherung nicht gefunden.".into());
    }
    // Neueste Version jeder Datei bis einschließlich der gewählten Sicherung
    let mut latest: BTreeMap<String, String> = BTreeMap::new();
    for s in snaps.iter().rev().filter(|s| s.id.as_str() <= id) {
        for f in &s.files {
            latest.insert(f.path.clone(), s.id.clone());
        }
    }
    // Aktuellen Stand sichern (inkl. aller Dateien, die gleich überschrieben werden)
    let _ = snapshot(root, g, "before-restore", 0);
    let mut guard = Snapshot { id: format!("{}", now_ms()), time: now(), kind: "before-restore".into(), ..Default::default() };
    let guard_dir = dir.join(&guard.id);
    for rel in latest.keys() {
        if folder.join(rel).is_file() && copy_into(folder, &guard_dir, rel).is_ok() {
            guard.files.push(FileEntry { path: rel.clone(), size: fs::metadata(folder.join(rel)).map(|m| m.len()).unwrap_or(0) });
        }
    }
    if !guard.files.is_empty() {
        fs::write(guard_dir.join("snapshot.json"), serde_json::to_string_pretty(&guard).unwrap_or_default()).map_err(|e| e.to_string())?;
    }
    // Zurückkopieren
    let mut n = 0;
    for (rel, sid) in &latest {
        let src = dir.join(sid).join("files").join(rel);
        let dst = folder.join(rel);
        if let Some(p) = dst.parent() {
            fs::create_dir_all(p).map_err(|e| e.to_string())?;
        }
        fs::copy(&src, &dst).map_err(|e| format!("{rel}: {e}"))?;
        n += 1;
    }
    if let Ok(idx) = scan(folder) {
        let _ = write_index(&dir, &idx);
    }
    Ok(n)
}

pub fn delete(root: &Path, g: &Game, id: &str) -> Result<(), String> {
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_digit()) {
        return Err("Ungültige Sicherung".into());
    }
    fs::remove_dir_all(game_dir(root, g).join(id)).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sichern_und_wiederherstellen() {
        let base = std::env::temp_dir().join(format!("saves-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let folder = base.join("game");
        fs::create_dir_all(folder.join("SAVES")).unwrap();
        fs::write(folder.join("GAME.EXE"), b"exe").unwrap();
        let g = Game { id: "g1".into(), name: "Test: Spiel?".into(), folder: folder.to_string_lossy().into(), ..Default::default() };
        let root = base.join("saves");

        before_session(&root, &g);
        assert!(game_dir(&root, &g).join("index.json").exists());
        assert_eq!(game_dir(&root, &g).file_name().unwrap(), "Test_ Spiel_");

        // Sitzung 1: Spielstand angelegt
        std::thread::sleep(std::time::Duration::from_millis(1100));
        fs::write(folder.join("SAVES/SAVE1.DAT"), b"level 1").unwrap();
        let s1 = snapshot(&root, &g, "session", 60).unwrap().unwrap();
        assert_eq!(s1.files.len(), 1);
        assert!(snapshot(&root, &g, "manual", 0).unwrap().is_none(), "nichts geändert");

        // Sitzung 2: Spielstand überschrieben + zweiter Stand
        std::thread::sleep(std::time::Duration::from_millis(1100));
        fs::write(folder.join("SAVES/SAVE1.DAT"), b"level 5").unwrap();
        fs::write(folder.join("SAVES/SAVE2.DAT"), b"neu").unwrap();
        let s2 = snapshot(&root, &g, "session", 30).unwrap().unwrap();
        assert_eq!(s2.files.len(), 2);
        assert_eq!(list(&root, &g).len(), 2);

        // Zurück zu Sitzung 1
        let n = restore(&root, &g, &s1.id).unwrap();
        assert_eq!(n, 1);
        assert_eq!(fs::read(folder.join("SAVES/SAVE1.DAT")).unwrap(), b"level 1");
        // Sicherheitskopie vor dem Wiederherstellen enthält „level 5“
        let guard = list(&root, &g).into_iter().find(|s| s.kind == "before-restore").unwrap();
        let saved = fs::read(game_dir(&root, &g).join(&guard.id).join("files/SAVES/SAVE1.DAT")).unwrap();
        assert_eq!(saved, b"level 5");
        let _ = fs::remove_dir_all(&base);
    }
}
