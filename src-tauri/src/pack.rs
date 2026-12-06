//! Gamepacks: ein Spiel samt Einstellungen, Cover und (optional) Bildern als .zip-Datei.
//!
//! Aufbau der Datei:
//!   dos-launcher-pack.json   Spiel-Eintrag, Pfade relativ zum Paket
//!   game/…                   Inhalt des Spielordners (Laufwerk C:)
//!   extra/<n>/…              Images oder Ordner, die außerhalb des Spielordners liegen
//!   cover.<ext>              Cover
//!   captures/…               Screenshots und Scans (optional)

use crate::model::{clean_game, Game};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use zip::write::SimpleFileOptions;

const MANIFEST: &str = "dos-launcher-pack.json";

fn add_file(zip: &mut zip::ZipWriter<File>, src: &Path, name: &str) -> Result<(), String> {
    let opts = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated).large_file(true);
    zip.start_file(name, opts).map_err(|e| e.to_string())?;
    let mut f = File::open(src).map_err(|e| format!("{}: {e}", src.display()))?;
    let mut buf = vec![0u8; 1 << 16];
    loop {
        let n = f.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        zip.write_all(&buf[..n]).map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn add_dir(zip: &mut zip::ZipWriter<File>, src: &Path, prefix: &str) -> Result<usize, String> {
    let mut count = 0;
    let mut stack = vec![src.to_path_buf()];
    while let Some(dir) = stack.pop() {
        for e in fs::read_dir(&dir).map_err(|e| e.to_string())?.flatten() {
            let p = e.path();
            if p.is_dir() {
                stack.push(p);
            } else if p.is_file() {
                let rel = p.strip_prefix(src).unwrap().to_string_lossy().replace('\\', "/");
                add_file(zip, &p, &format!("{prefix}/{rel}"))?;
                count += 1;
            }
        }
    }
    Ok(count)
}

/// Pfad im Paket für eine Datei/einen Ordner: innerhalb des Spielordners → game/…, sonst → extra/n/…
fn pack_path(folder: &Path, p: &str, extras: &mut Vec<(PathBuf, String)>) -> String {
    if p.trim().is_empty() {
        return String::new();
    }
    let path = Path::new(p);
    if let Ok(rel) = path.strip_prefix(folder) {
        return format!("game/{}", rel.to_string_lossy().replace('\\', "/"));
    }
    let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| "data".into());
    let target = format!("extra/{}/{}", extras.len(), name);
    extras.push((path.to_path_buf(), target.clone()));
    target
}

pub fn export(g: &Game, cover: Option<PathBuf>, captures: Option<PathBuf>, target: &Path) -> Result<usize, String> {
    let folder = Path::new(&g.folder);
    if !folder.is_dir() {
        return Err("Spielordner nicht gefunden.".into());
    }
    let file = File::create(target).map_err(|e| format!("Datei kann nicht angelegt werden: {e}"))?;
    let mut zip = zip::ZipWriter::new(file);

    // Spiel-Eintrag mit Paket-Pfaden
    let mut m = g.clone();
    let mut extras = Vec::new();
    m.folder = "game".into();
    m.cd_image = pack_path(folder, &g.cd_image, &mut extras);
    for mt in m.mounts.iter_mut() {
        mt.path = pack_path(folder, &mt.path, &mut extras);
    }
    m.dosbox = String::new();
    m.captures = if captures.is_some() { "captures".into() } else { String::new() };
    m.cover = cover.as_ref().and_then(|c| c.extension()).map(|e| format!("cover.{}", e.to_string_lossy())).unwrap_or_default();
    m.playtime = 0;
    m.play_count = 0;
    m.last_played = None;
    let manifest = serde_json::json!({ "format": 1, "app": "dos-launcher", "game": m });

    let opts = SimpleFileOptions::default();
    zip.start_file(MANIFEST, opts).map_err(|e| e.to_string())?;
    zip.write_all(serde_json::to_string_pretty(&manifest).unwrap().as_bytes()).map_err(|e| e.to_string())?;

    let mut count = add_dir(&mut zip, folder, "game")?;
    for (src, name) in &extras {
        if src.is_dir() {
            count += add_dir(&mut zip, src, name)?;
        } else if src.is_file() {
            add_file(&mut zip, src, name)?;
            count += 1;
        }
    }
    if let Some(c) = &cover {
        add_file(&mut zip, c, &m.cover)?;
    }
    if let Some(dir) = captures.filter(|d| d.is_dir()) {
        count += add_dir(&mut zip, &dir, "captures")?;
    }
    zip.finish().map_err(|e| e.to_string())?;
    Ok(count)
}

fn safe_name(s: &str) -> String {
    let n: String = s.chars().map(|c| if c.is_alphanumeric() || " -_.()".contains(c) { c } else { '_' }).collect();
    let n = n.trim().trim_end_matches('.').to_string();
    if n.is_empty() { "Spiel".into() } else { n }
}

/// Entpackt ein Gamepack nach `target_dir/<Spielname>` und gibt den neuen Spiel-Eintrag zurück (ohne ID).
pub fn import(pack: &Path, target_dir: &Path) -> Result<(Game, Option<PathBuf>), String> {
    let file = File::open(pack).map_err(|e| e.to_string())?;
    let mut zip = zip::ZipArchive::new(file).map_err(|_| "Das ist keine gültige ZIP-Datei.".to_string())?;
    let manifest: serde_json::Value = {
        let mut f = zip.by_name(MANIFEST).map_err(|_| "Kein DOS-Launcher-Gamepack (dos-launcher-pack.json fehlt).".to_string())?;
        let mut s = String::new();
        f.read_to_string(&mut s).map_err(|e| e.to_string())?;
        serde_json::from_str(&s).map_err(|_| "Gamepack-Beschreibung ist beschädigt.".to_string())?
    };
    let mut g: Game = serde_json::from_value(manifest["game"].clone()).map_err(|_| "Gamepack-Beschreibung ist beschädigt.".to_string())?;

    // Zielordner (nicht überschreiben)
    let base = safe_name(&g.name);
    let mut dest = target_dir.join(&base);
    let mut i = 2;
    while dest.exists() {
        dest = target_dir.join(format!("{base} ({i})"));
        i += 1;
    }
    fs::create_dir_all(&dest).map_err(|e| e.to_string())?;

    for idx in 0..zip.len() {
        let mut entry = zip.by_index(idx).map_err(|e| e.to_string())?;
        // Schutz vor „../“-Pfaden (Zip-Slip)
        let Some(rel) = entry.enclosed_name() else { continue };
        if rel.as_os_str() == MANIFEST {
            continue;
        }
        let out = dest.join(&rel);
        if entry.is_dir() {
            fs::create_dir_all(&out).map_err(|e| e.to_string())?;
            continue;
        }
        if let Some(p) = out.parent() {
            fs::create_dir_all(p).map_err(|e| e.to_string())?;
        }
        let mut f = File::create(&out).map_err(|e| e.to_string())?;
        std::io::copy(&mut entry, &mut f).map_err(|e| e.to_string())?;
    }

    // Paket-Pfade in echte Pfade umwandeln
    let abs = |p: &str| -> String {
        if p.is_empty() || p.contains("..") { String::new() } else { dest.join(p.replace('/', std::path::MAIN_SEPARATOR_STR)).to_string_lossy().to_string() }
    };
    g.folder = abs("game");
    g.cd_image = abs(&g.cd_image);
    for m in g.mounts.iter_mut() {
        m.path = abs(&m.path);
    }
    g.mounts.retain(|m| !m.path.is_empty());
    g.captures = if dest.join("captures").is_dir() { abs("captures") } else { String::new() };
    let cover = (!g.cover.is_empty() && !g.cover.contains(['/', '\\'])).then(|| dest.join(&g.cover)).filter(|p| p.is_file());
    g.cover = String::new();
    g.dosbox = String::new();
    g.id = String::new();
    clean_game(&mut g)?;
    Ok((g, cover))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Mount;

    #[test]
    fn export_und_import() {
        let base = std::env::temp_dir().join(format!("pack-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let folder = base.join("src/Doom");
        fs::create_dir_all(folder.join("SAVES")).unwrap();
        fs::write(folder.join("DOOM.EXE"), b"exe").unwrap();
        fs::write(folder.join("SAVES/S1.DSG"), b"save").unwrap();
        let iso = base.join("isos/doom.iso");
        fs::create_dir_all(iso.parent().unwrap()).unwrap();
        fs::write(&iso, b"iso").unwrap();
        fs::write(base.join("cover.png"), b"\x89PNG").unwrap();
        let g = Game {
            name: "Doom: Collector's Edition".into(),
            folder: folder.to_string_lossy().into(),
            exe: "DOOM.EXE".into(),
            cd_image: iso.to_string_lossy().into(),
            mounts: vec![Mount { drive: "E".into(), kind: "dir".into(), path: folder.join("SAVES").to_string_lossy().into(), label: String::new() }],
            cycles: "25000".into(),
            playtime: 999,
            ..Default::default()
        };
        let zipf = base.join("doom.zip");
        let n = export(&g, Some(base.join("cover.png")), None, &zipf).unwrap();
        assert_eq!(n, 3);

        let target = base.join("import");
        fs::create_dir_all(&target).unwrap();
        let (h, cover) = import(&zipf, &target).unwrap();
        assert!(h.folder.ends_with("game"), "{}", h.folder);
        assert!(Path::new(&h.folder).join("DOOM.EXE").is_file());
        assert!(Path::new(&h.cd_image).is_file(), "{}", h.cd_image);
        assert!(Path::new(&h.mounts[0].path).ends_with("game/SAVES"));
        assert_eq!(h.cycles, "25000");
        assert_eq!(h.playtime, 0);
        assert!(cover.unwrap().is_file());
        assert!(h.folder.contains("Doom_ Collector's Edition") || h.folder.contains("Doom_ Collector_s Edition"));
        // Zweiter Import landet in neuem Ordner
        let (h2, _) = import(&zipf, &target).unwrap();
        assert_ne!(h.folder, h2.folder);
        let _ = fs::remove_dir_all(&base);
    }
}
