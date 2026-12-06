//! Ordner mit Spielen durchsuchen und automatisch anlegen.

use crate::model::{clean_game, Game};
use crate::store::{now, Store};
use regex::Regex;
use std::fs;
use std::path::Path;

fn pretty_name(folder: &str) -> String {
    let n = Regex::new(r"[_.]+").unwrap().replace_all(folder, " ").trim().to_string();
    let all_upper = n == n.to_uppercase();
    let all_lower = n == n.to_lowercase();
    if all_upper || all_lower {
        n.split(' ')
            .map(|w| {
                let mut c = w.chars();
                match c.next() {
                    Some(f) => f.to_uppercase().collect::<String>() + &c.as_str().to_lowercase(),
                    None => String::new(),
                }
            })
            .collect::<Vec<_>>()
            .join(" ")
    } else {
        n
    }
}

fn norm(p: &str) -> String {
    p.replace('\\', "/").trim_end_matches('/').to_lowercase()
}

pub fn scan_folder(store: &Store, folder: &str) -> Result<Vec<String>, String> {
    let root = Path::new(folder);
    if folder.is_empty() || !root.is_dir() {
        return Err("Ordner nicht gefunden.".into());
    }
    let setup_re = Regex::new(r"(?i)^(setup\w*|install|instal|setsound|sound|config|setmain|setblast|soundset)$").unwrap();
    let skip_re = Regex::new(r"(?i)^(uninst\w*|readme|dos4gw|cwsdpmi|pkunzip|unzip|lha|arj)$").unwrap();

    let mut subs: Vec<_> = fs::read_dir(root)
        .map_err(|e| e.to_string())?
        .flatten()
        .filter(|e| e.path().is_dir())
        .collect();
    subs.sort_by_key(|e| e.file_name().to_string_lossy().to_lowercase());

    store.with_games(|games| {
        let known: Vec<String> = games.iter().map(|g| norm(&g.folder)).collect();
        let mut added = Vec::new();
        for sub in subs {
            let path = sub.path();
            let path_s = path.to_string_lossy().to_string();
            if known.contains(&norm(&path_s)) {
                continue;
            }
            let Ok(entries) = fs::read_dir(&path) else { continue };
            let mut exes: Vec<(String, String, String)> = entries
                .flatten()
                .filter(|e| e.path().is_file())
                .filter_map(|e| {
                    let name = e.file_name().to_string_lossy().to_string();
                    let p = Path::new(&name);
                    let ext = p.extension()?.to_string_lossy().to_lowercase();
                    let stem = p.file_stem()?.to_string_lossy().to_string();
                    (["exe", "com", "bat"].contains(&ext.as_str()) && !skip_re.is_match(&stem)).then_some((name, stem, ext))
                })
                .collect();
            if exes.is_empty() {
                continue;
            }
            exes.sort_by_key(|(n, _, ext)| (match ext.as_str() { "exe" => 0, "com" => 1, _ => 2 }, n.to_lowercase()));
            let setup = exes.iter().find(|(_, s, _)| setup_re.is_match(s)).map(|x| x.0.clone());
            let mains: Vec<_> = exes.iter().filter(|(_, s, _)| !setup_re.is_match(s)).collect();
            let dir_name = sub.file_name().to_string_lossy().to_lowercase();
            let short: String = dir_name.chars().take(8).collect();
            let main = mains
                .iter()
                .find(|(_, s, _)| s.to_lowercase() == short)
                .or(mains.first())
                .map(|x| x.0.clone());

            let mut g = Game {
                id: uuid::Uuid::new_v4().simple().to_string()[..12].to_string(),
                name: pretty_name(&sub.file_name().to_string_lossy()),
                folder: path_s,
                exe: main.unwrap_or_default(),
                setup_exe: setup.unwrap_or_default(),
                added: Some(now()),
                ..Default::default()
            };
            if clean_game(&mut g).is_ok() {
                added.push(g.name.clone());
                games.push(g);
            }
        }
        Ok(added)
    })
}
