//! Import aus DBGL (DOSBox Game Launcher).
//!
//! DBGL speichert seine Daten in einer HSQLDB-Datenbank. Bei „MEMORY“-Tabellen steht alles als
//! SQL-Text in `db/database.script`; Änderungen seit dem letzten Speichern in `db/database.log`.
//! Pro Spiel gibt es ein DOSBox-Profil (`profiles/<id>.conf`) und einen Bilderordner (`captures/<id>`).
//! Die Spaltennamen werden aus den CREATE-TABLE-Zeilen gelesen, damit verschiedene DBGL-Versionen funktionieren.

use crate::dosbox::exists_ci;
use crate::model::{clean_game, guess_variant, variant_name, Game, Install, Link, Mount, Settings};
use serde::Serialize;
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::{Path, PathBuf};

// ---------------------------------------------------------------------------
// HSQLDB-Script lesen
// ---------------------------------------------------------------------------
#[derive(Clone, Debug, PartialEq)]
pub enum Val {
    Null,
    Bool(bool),
    Num(String),
    Str(String),
}

impl Val {
    pub fn s(&self) -> String {
        match self {
            Val::Str(s) | Val::Num(s) => s.clone(),
            Val::Bool(b) => b.to_string(),
            Val::Null => String::new(),
        }
    }
    pub fn i(&self) -> Option<i64> {
        match self {
            Val::Num(n) => n.parse().ok(),
            Val::Str(s) => s.trim().parse().ok(),
            _ => None,
        }
    }
    pub fn b(&self) -> bool {
        matches!(self, Val::Bool(true)) || matches!(self, Val::Num(n) if n != "0")
    }
}

pub type Row = HashMap<String, Val>;

#[derive(Default)]
pub struct Db {
    pub columns: HashMap<String, Vec<String>>,
    pub tables: HashMap<String, Vec<Row>>,
}

/// Teilt eine Liste an Kommas der obersten Ebene (Klammern und Strings werden beachtet).
fn split_top(s: &str) -> Vec<String> {
    let (mut out, mut cur, mut depth, mut in_str) = (Vec::new(), String::new(), 0i32, false);
    let chars: Vec<char> = s.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if in_str {
            cur.push(c);
            if c == '\'' {
                if chars.get(i + 1) == Some(&'\'') {
                    cur.push('\'');
                    i += 1;
                } else {
                    in_str = false;
                }
            }
        } else {
            match c {
                '\'' => {
                    in_str = true;
                    cur.push(c)
                }
                '(' => {
                    depth += 1;
                    cur.push(c)
                }
                ')' => {
                    depth -= 1;
                    cur.push(c)
                }
                ',' if depth == 0 => out.push(std::mem::take(&mut cur)),
                _ => cur.push(c),
            }
        }
        i += 1;
    }
    if !cur.trim().is_empty() {
        out.push(cur);
    }
    out
}

/// Inhalt zwischen der ersten „(“ und der passenden „)“.
fn paren_body(s: &str) -> Option<&str> {
    let start = s.find('(')?;
    let (mut depth, mut in_str) = (0i32, false);
    for (i, c) in s[start..].char_indices() {
        match c {
            '\'' => in_str = !in_str,
            '(' if !in_str => depth += 1,
            ')' if !in_str => {
                depth -= 1;
                if depth == 0 {
                    return Some(&s[start + 1..start + i]);
                }
            }
            _ => {}
        }
    }
    None
}

/// HSQLDB schreibt Nicht-ASCII-Zeichen als \uXXXX.
fn unescape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut it = s.chars().peekable();
    while let Some(c) = it.next() {
        if c == '\\' && it.peek() == Some(&'u') {
            let hex: String = it.clone().skip(1).take(4).collect();
            if hex.len() == 4 {
                if let Ok(code) = u32::from_str_radix(&hex, 16) {
                    if let Some(ch) = char::from_u32(code) {
                        out.push(ch);
                        for _ in 0..5 {
                            it.next();
                        }
                        continue;
                    }
                }
            }
        }
        out.push(c);
    }
    out
}

fn parse_value(raw: &str) -> Val {
    let t = raw.trim();
    if t.eq_ignore_ascii_case("NULL") {
        Val::Null
    } else if t.eq_ignore_ascii_case("TRUE") {
        Val::Bool(true)
    } else if t.eq_ignore_ascii_case("FALSE") {
        Val::Bool(false)
    } else if t.len() >= 2 && t.starts_with('\'') && t.ends_with('\'') {
        Val::Str(unescape(&t[1..t.len() - 1].replace("''", "'")))
    } else {
        Val::Num(t.to_string())
    }
}

fn table_name(s: &str) -> String {
    s.trim().trim_start_matches("PUBLIC.").trim_matches('"').to_uppercase()
}

impl Db {
    pub fn apply_line(&mut self, line: &str) {
        // Kommentare wie /*C1*/ am Zeilenanfang (database.log)
        let mut line = line.trim();
        while line.starts_with("/*") {
            match line.find("*/") {
                Some(i) => line = line[i + 2..].trim_start(),
                None => return,
            }
        }
        let upper = line.to_uppercase();
        if upper.starts_with("CREATE MEMORY TABLE") || upper.starts_with("CREATE CACHED TABLE") || upper.starts_with("CREATE TABLE") {
            let after = &line[line.to_uppercase().find("TABLE").unwrap() + 5..];
            let name = table_name(after.split('(').next().unwrap_or(""));
            if let Some(body) = paren_body(after) {
                let cols = split_top(body)
                    .iter()
                    .filter_map(|d| {
                        let first = d.split_whitespace().next()?.trim_matches('"').to_uppercase();
                        (!["FOREIGN", "PRIMARY", "UNIQUE", "CONSTRAINT", "CHECK"].contains(&first.as_str())).then_some(first)
                    })
                    .collect();
                self.columns.insert(name, cols);
            }
        } else if upper.starts_with("INSERT INTO ") {
            let rest = &line[12..];
            let name = table_name(rest.split(|c: char| c == ' ' || c == '(').next().unwrap_or(""));
            let Some(vpos) = rest.to_uppercase().find("VALUES") else { return };
            let Some(body) = paren_body(&rest[vpos..]) else { return };
            let Some(cols) = self.columns.get(&name) else { return };
            let vals: Vec<Val> = split_top(body).iter().map(|v| parse_value(v)).collect();
            let row: Row = cols.iter().cloned().zip(vals).collect();
            let rows = self.tables.entry(name).or_default();
            if let Some(id) = row.get("ID").cloned() {
                rows.retain(|r| r.get("ID") != Some(&id));
            }
            rows.push(row);
        } else if upper.starts_with("DELETE FROM ") {
            // Im Log: „DELETE FROM GAMES WHERE ID=5“ (Änderungen = Löschen + neu Einfügen)
            let rest = &line[12..];
            let name = table_name(rest.split_whitespace().next().unwrap_or(""));
            let up = rest.to_uppercase();
            if let Some(p) = up.find("WHERE ID=") {
                let id: String = rest[p + 9..].chars().take_while(|c| c.is_ascii_digit()).collect();
                if let Some(rows) = self.tables.get_mut(&name) {
                    rows.retain(|r| r.get("ID").map(|v| v.s()) != Some(id.clone()));
                }
            }
        }
    }

    pub fn load(dir: &Path) -> Result<Db, String> {
        let script = dir.join("database.script");
        let text = fs::read_to_string(&script)
            .map_err(|_| format!("DBGL-Datenbank nicht gefunden: {}", script.display()))?;
        let mut db = Db::default();
        for line in text.lines() {
            db.apply_line(line);
        }
        if let Ok(log) = fs::read_to_string(dir.join("database.log")) {
            for line in log.lines() {
                db.apply_line(line);
            }
        }
        if !db.columns.contains_key("GAMES") {
            return Err("Die Datei sieht nicht wie eine DBGL-Datenbank aus (keine Tabelle GAMES). \
                        Hinweis: Nur Datenbanken im Textformat (database.script) werden unterstützt."
                .into());
        }
        Ok(db)
    }

    pub fn rows(&self, table: &str) -> &[Row] {
        self.tables.get(table).map(|v| v.as_slice()).unwrap_or(&[])
    }

    /// Wert aus einer Nachschlagetabelle (z. B. GENRES), anhand der ID.
    fn lookup(&self, table: &str, id: Option<&Val>, col: &str) -> String {
        let Some(id) = id.and_then(|v| v.i()) else { return String::new() };
        self.rows(table)
            .iter()
            .find(|r| r.get("ID").and_then(|v| v.i()) == Some(id))
            .and_then(|r| r.get(col).map(|v| v.s()))
            .unwrap_or_default()
    }
}

// ---------------------------------------------------------------------------
// DBGL-Ordner und Einstellungen
// ---------------------------------------------------------------------------
fn ini(text: &str) -> BTreeMap<String, Vec<(String, String)>> {
    let mut out: BTreeMap<String, Vec<(String, String)>> = BTreeMap::new();
    let mut section = String::new();
    for raw in text.lines() {
        let line = raw.trim_end_matches('\r');
        let t = line.trim();
        if t.starts_with('[') && t.ends_with(']') {
            section = t[1..t.len() - 1].trim().to_lowercase();
            out.entry(section.clone()).or_default();
        } else if section == "autoexec" {
            out.entry(section.clone()).or_default().push((String::new(), line.to_string()));
        } else if let Some((k, v)) = t.split_once('=') {
            if !t.starts_with('#') && !t.starts_with(';') {
                out.entry(section.clone()).or_default().push((k.trim().to_lowercase(), v.trim().to_string()));
            }
        }
    }
    out
}

/// Löst Pfade aus DBGL auf: absolut bleibt, relativ wird an `base` gehängt.
fn resolve(base: &Path, p: &str) -> PathBuf {
    let p = p.trim().trim_matches('"');
    let path = Path::new(p);
    if path.is_absolute() || p.starts_with('\\') || (p.len() > 1 && &p[1..2] == ":") {
        PathBuf::from(p)
    } else {
        base.join(p.replace('\\', std::path::MAIN_SEPARATOR_STR))
    }
}

fn clean_path(p: &Path) -> String {
    // „a\.\b\..\c“ → „a\c“, ohne den Pfad auf der Platte aufzulösen
    let mut parts: Vec<std::path::Component> = Vec::new();
    for c in p.components() {
        match c {
            std::path::Component::CurDir => {}
            std::path::Component::ParentDir if matches!(parts.last(), Some(std::path::Component::Normal(_))) => {
                parts.pop();
            }
            c => parts.push(c),
        }
    }
    parts.iter().collect::<PathBuf>().to_string_lossy().to_string()
}

pub struct Dbgl {
    pub root: PathBuf,
    pub data: PathBuf,
    pub dosroot: PathBuf,
    pub custom_labels: Vec<String>,
    pub db: Db,
}

impl Dbgl {
    pub fn open(root: &Path) -> Result<Dbgl, String> {
        if !root.is_dir() {
            return Err("Ordner nicht gefunden.".into());
        }
        let settings = fs::read_to_string(root.join("settings.conf")).unwrap_or_default();
        let conf = ini(&settings);
        let get = |sec: &str, key: &str| {
            conf.get(sec).and_then(|v| v.iter().find(|(k, _)| k == key).map(|(_, v)| v.clone())).unwrap_or_default()
        };
        let data = match get("directory", "data") {
            d if d.is_empty() => root.to_path_buf(),
            d => resolve(root, &d),
        };
        // Datenbank-Pfad aus „jdbc:hsqldb:file:./db/database“
        let cs = get("database", "connectionstring");
        let db_file = cs
            .split("file:")
            .nth(1)
            .map(|s| s.split(';').next().unwrap_or(s).to_string())
            .unwrap_or_else(|| "./db/database".into());
        let db_path = resolve(root, &db_file);
        let db_dir = db_path.parent().map(Path::to_path_buf).unwrap_or_else(|| root.join("db"));
        if !db_dir.join("database.script").exists() && !root.join("db").join("database.script").exists() {
            return Err("In diesem Ordner wurde keine DBGL-Datenbank gefunden. Bitte den DBGL-Hauptordner wählen \
                        (der Ordner mit settings.conf und den Unterordnern db, profiles, captures)."
                .into());
        }
        let db_dir = if db_dir.join("database.script").exists() { db_dir } else { root.join("db") };
        let db = Db::load(&db_dir)?;
        let custom_labels = (1..=14)
            .map(|i| match get("gui", &format!("custom{i}")) {
                l if l.is_empty() => format!("Custom{i}"),
                l => l,
            })
            .collect();
        Ok(Dbgl { root: root.to_path_buf(), dosroot: data.join("dosroot"), data, custom_labels, db })
    }
}

// ---------------------------------------------------------------------------
// Profile übersetzen
// ---------------------------------------------------------------------------
fn tokens(line: &str) -> Vec<String> {
    let (mut out, mut cur, mut q, mut any) = (Vec::new(), String::new(), false, false);
    for c in line.chars() {
        match c {
            '"' => {
                q = !q;
                any = true
            }
            c if c.is_whitespace() && !q => {
                if any {
                    out.push(std::mem::take(&mut cur));
                    any = false
                }
            }
            c => {
                cur.push(c);
                any = true
            }
        }
    }
    if any {
        out.push(cur);
    }
    out
}

fn opt_after(tok: &[String], flag: &str) -> Option<String> {
    tok.iter().position(|t| t.eq_ignore_ascii_case(flag)).and_then(|i| tok.get(i + 1).cloned())
}

/// Übernimmt die DOSBox-Einstellungen aus einem DBGL-Profil.
fn apply_settings(g: &mut Game, conf: &BTreeMap<String, Vec<(String, String)>>, variant: &str) {
    for (section, entries) in conf {
        if section == "autoexec" {
            continue;
        }
        for (key, value) in entries {
            let v = value.trim().to_string();
            let lv = v.to_lowercase();
            let truthy = matches!(lv.as_str(), "true" | "on" | "1" | "yes");
            match (section.as_str(), key.as_str()) {
                ("sdl", "fullscreen") => g.fullscreen = truthy,
                ("sdl", "fulldouble") => g.fulldouble = truthy,
                ("sdl", "output") => g.output = v,
                ("sdl", "fullresolution") => g.fullresolution = v.replace(' ', ""),
                ("sdl", "windowresolution") => g.windowresolution = v.replace(' ', ""),
                ("render", "aspect") => g.aspect = truthy || lv == "auto",
                ("render", "frameskip") => g.frameskip = v,
                ("render", "scaler") => {
                    let mut it = v.split_whitespace();
                    g.scaler = it.next().unwrap_or("").to_string();
                    g.scaler_forced = it.any(|x| x.eq_ignore_ascii_case("forced"));
                }
                ("render", "glshader" | "shader") if variant == "staging" => g.shader = v,
                ("render", "integer_scaling") => g.integer_scaling = v,
                ("dosbox", "memsize") => g.memsize = v.parse().unwrap_or(16),
                ("dosbox", "captures") | ("dosbox", "language") => {}
                ("cpu", "cycles") | ("cpu", "cpu_cycles") => {
                    g.cycles = if lv.starts_with("max") {
                        "max".into()
                    } else if let Some(n) = lv.split_whitespace().find_map(|x| x.parse::<i64>().ok()) {
                        if lv.starts_with("auto") { "auto".into() } else { n.to_string() }
                    } else {
                        "auto".into()
                    }
                }
                ("sblaster", "sbtype") if crate::model::SBTYPES.contains(&lv.as_str()) => g.sbtype = lv,
                ("dosbox", "machine") if crate::model::MACHINES.contains(&lv.as_str()) => g.machine = lv,
                ("cpu", "core") if crate::model::CORES.contains(&lv.as_str()) => g.core = lv,
                ("midi", "mpu401") if crate::model::MPU.contains(&lv.as_str()) => g.mpu401 = lv,
                ("gus", "gus") => g.gus = truthy,
                // Alles andere (auch unbekannte Werte der Felder oben) als weitere Einstellung übernehmen
                (s, k) => {
                    let key = format!("{s}.{k}");
                    let ok = key.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '.')
                        && key.matches('.').count() == 1;
                    if ok && !v.is_empty() {
                        g.opts.insert(key, v);
                    }
                }
            }
        }
    }
}

/// Liest die [autoexec]-Zeilen: Spielordner (C:), weitere Laufwerke, Start-Datei, Parameter, Vor-/Nach-Befehle.
fn apply_autoexec(g: &mut Game, lines: &[String], dosroot: &Path, warnings: &mut Vec<String>) {
    let (mut before, mut after) = (Vec::<String>::new(), Vec::<String>::new());
    let (mut drive, mut cwd, mut found_exe, mut has_exit) = ('Z', String::new(), false, false);
    for raw in lines {
        let line = raw.trim();
        if line.is_empty() {
            continue;
        }
        let tok = tokens(line);
        let cmd = tok[0].to_lowercase();
        let lower = line.to_lowercase();
        match cmd.as_str() {
            "@echo" | "echo" if lower == "@echo off" || lower == "echo off" => continue,
            "exit" => {
                has_exit = true;
                continue;
            }
            "mount" if tok.len() >= 3 && tok[1].len() == 1 => {
                let d = tok[1].to_uppercase();
                let path = clean_path(&resolve(dosroot, &tok[2]));
                let kind = match opt_after(&tok, "-t").map(|t| t.to_lowercase()).as_deref() {
                    Some("cdrom") => "cdrom",
                    Some("floppy") => "floppy",
                    _ => "dir",
                };
                if d == "C" && g.folder.is_empty() {
                    g.folder = path;
                } else {
                    let label = opt_after(&tok, "-label").unwrap_or_default();
                    g.mounts.push(Mount { drive: d, kind: kind.into(), path, label });
                }
                continue;
            }
            "imgmount" if tok.len() >= 3 && tok[1].len() == 1 => {
                let d = tok[1].to_uppercase();
                let t = opt_after(&tok, "-t").map(|t| t.to_lowercase()).unwrap_or_else(|| "iso".into());
                let images: Vec<&String> = tok[2..].iter().take_while(|x| !x.starts_with('-')).collect();
                if t == "hdd" || d.chars().all(|c| c.is_ascii_digit()) {
                    before.push(line.to_string()); // Festplatten-Images/Booter unverändert übernehmen
                    continue;
                }
                if images.len() > 1 {
                    warnings.push(format!("{}: mehrere Images für {d}: eingebunden – nur das erste übernommen", g.name));
                }
                if let Some(img) = images.first() {
                    let path = clean_path(&resolve(dosroot, img));
                    let kind = if t == "floppy" { "floppyimg" } else { "iso" };
                    g.mounts.push(Mount { drive: d, kind: kind.into(), path, label: String::new() });
                }
                continue;
            }
            _ => {}
        }
        // Laufwerkswechsel „C:“
        if line.len() == 2 && line.ends_with(':') {
            drive = line.chars().next().unwrap().to_ascii_uppercase();
            cwd.clear();
            continue;
        }
        if cmd == "cd" && tok.len() >= 2 && !found_exe {
            let p = tok[1].replace('/', "\\");
            cwd = if p.starts_with('\\') { p.trim_matches('\\').to_string() } else if cwd.is_empty() { p } else { format!("{cwd}\\{p}") };
            continue;
        }
        if !found_exe && drive == 'C' && !g.folder.is_empty() {
            // Mögliche Start-Zeile: [loadfix -N] [call] PROGRAMM [Parameter]
            let mut i = 0;
            let mut loadfix = None;
            if tok[0].eq_ignore_ascii_case("loadfix") {
                i = 1;
                loadfix = Some(64);
                if let Some(n) = tok.get(1).and_then(|t| t.strip_prefix('-')).and_then(|n| n.parse::<i64>().ok()) {
                    loadfix = Some(n);
                    i = 2;
                }
            }
            if tok.get(i).is_some_and(|t| t.eq_ignore_ascii_case("call")) {
                i += 1;
            }
            if let Some(prog) = tok.get(i) {
                let rel = |name: &str| if cwd.is_empty() { name.to_string() } else { format!("{cwd}\\{name}") };
                let has_ext = [".exe", ".com", ".bat"].iter().any(|e| prog.to_lowercase().ends_with(e));
                let candidate = if has_ext {
                    Some(rel(prog))
                } else {
                    [".EXE", ".COM", ".BAT"].iter().map(|e| rel(&format!("{prog}{e}"))).find(|c| exists_ci(&g.folder, c))
                };
                if let Some(exe) = candidate.filter(|c| has_ext || exists_ci(&g.folder, c)) {
                    g.exe = exe;
                    g.exe_params = tok[i + 1..].join(" ");
                    if let Some(n) = loadfix {
                        g.loadfix = true;
                        g.loadfix_kb = n;
                    }
                    found_exe = true;
                    continue;
                }
            }
        }
        if found_exe { after.push(line.to_string()) } else { before.push(line.to_string()) }
    }
    g.autoexec_before = before.join("\n");
    g.autoexec_after = after.join("\n");
    g.exit_after = has_exit || !found_exe;
    // Erstes CD-Image als Schnellwahl führen, wenn es auf D: liegt (wie bisher im Launcher)
    if let Some(pos) = g.mounts.iter().position(|m| m.drive == "D" && m.kind == "iso") {
        g.cd_image = g.mounts.remove(pos).path;
    }
}

/// DBGL speichert Setup-Pfade relativ zum dosroot (z. B. „Wolfenstein 3D\WOLF3D\SETUP.EXE“).
fn setup_relative(g: &Game, dosroot: &Path, setup: &str) -> String {
    if setup.trim().is_empty() {
        return String::new();
    }
    let full = clean_path(&resolve(dosroot, setup));
    let folder = g.folder.replace('/', "\\").to_lowercase();
    let f = full.replace('/', "\\");
    if !folder.is_empty() && f.to_lowercase().starts_with(&(folder.clone() + "\\")) {
        return f[folder.len() + 1..].to_string();
    }
    // DOS-Pfad „C:\…“
    if f.len() > 3 && f[1..3].eq_ignore_ascii_case(":\\") && f[..1].eq_ignore_ascii_case("c") && !Path::new(&f).exists() {
        return f[3..].to_string();
    }
    Path::new(&f).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default()
}

/// „2021-04-17 18:42:00“ → Unix-Zeit
fn timestamp(s: &str) -> Option<i64> {
    let (date, time) = s.trim().split_once(' ').unwrap_or((s.trim(), "0:0:0"));
    let d: Vec<i64> = date.split('-').filter_map(|x| x.parse().ok()).collect();
    let t: Vec<i64> = time.split(':').filter_map(|x| x.split('.').next()?.parse().ok()).collect();
    if d.len() != 3 {
        return None;
    }
    let (y, m, day) = (d[0] - if d[1] <= 2 { 1 } else { 0 }, d[1], d[2]);
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    Some(days * 86_400 + t.first().unwrap_or(&0) * 3600 + t.get(1).unwrap_or(&0) * 60 + t.get(2).unwrap_or(&0))
}

fn image_files(dir: &Path) -> Vec<PathBuf> {
    let mut v: Vec<PathBuf> = fs::read_dir(dir)
        .map(|r| {
            r.flatten()
                .map(|e| e.path())
                .filter(|p| {
                    p.extension()
                        .map(|e| ["png", "jpg", "jpeg", "gif", "webp"].contains(&e.to_string_lossy().to_lowercase().as_str()))
                        .unwrap_or(false)
                })
                .collect()
        })
        .unwrap_or_default();
    v.sort();
    v
}

/// Bestes Cover: „Front Cover“ im Dateinamen, sonst das erste Bild.
pub fn pick_cover(dir: &Path) -> Option<PathBuf> {
    let files = image_files(dir);
    files
        .iter()
        .find(|p| {
            let n = p.file_name().unwrap().to_string_lossy().to_lowercase().replace(['_', '-'], " ");
            n.contains("front cover") || n.contains("box front") || n.contains("cover front")
        })
        .or(files.first())
        .cloned()
}

// ---------------------------------------------------------------------------
// Vorschau und Import
// ---------------------------------------------------------------------------
#[derive(Serialize, Default)]
pub struct Preview {
    pub games: usize,
    pub titles: Vec<String>,
    pub dosbox: Vec<String>,
    pub custom_labels: Vec<String>,
}

pub fn preview(root: &Path) -> Result<Preview, String> {
    let d = Dbgl::open(root)?;
    let mut titles: Vec<String> = d.db.rows("GAMES").iter().map(|r| r.get("TITLE").map(|v| v.s()).unwrap_or_default()).collect();
    titles.sort_by_key(|t| t.to_lowercase());
    Ok(Preview {
        games: titles.len(),
        titles,
        dosbox: d
            .db
            .rows("DOSBOXVERSIONS")
            .iter()
            .map(|r| format!("{} ({})", r.get("TITLE").map(|v| v.s()).unwrap_or_default(), r.get("FAMILY").map(|v| v.s()).unwrap_or_default()))
            .collect(),
        custom_labels: d.custom_labels.clone(),
    })
}

pub struct Imported {
    pub games: Vec<(Game, Option<PathBuf>)>,
    pub installs: Vec<Install>,
    pub warnings: Vec<String>,
}

fn family_variant(family: &str, path: &str) -> String {
    let f = family.to_lowercase();
    if f.contains("staging") {
        "staging".into()
    } else if f.contains("dosbox-x") || f == "x" || f.contains("x20") {
        "x".into()
    } else if f.contains("official") || f.contains("svn") || f.contains("ece") || f.contains("daum") {
        "classic".into()
    } else {
        guess_variant(path).into()
    }
}

/// Wandelt die DBGL-Sammlung um. Bestehende DOSBox-Installationen werden über den Pfad wiedererkannt.
pub fn convert(root: &Path, settings: &Settings) -> Result<Imported, String> {
    let d = Dbgl::open(root)?;
    let mut warnings = Vec::new();

    // DOSBox-Versionen zuordnen
    let mut installs: Vec<Install> = Vec::new();
    let mut version_map: HashMap<i64, String> = HashMap::new();
    let norm = |p: &str| p.replace('/', "\\").trim_end_matches('\\').to_lowercase();
    for r in d.db.rows("DOSBOXVERSIONS") {
        let id = r.get("ID").and_then(|v| v.i()).unwrap_or(-1);
        let dir = resolve(&d.root, &r.get("PATH").map(|v| v.s()).unwrap_or_default());
        let family = r.get("FAMILY").map(|v| v.s()).unwrap_or_default();
        let mut exe = r.get("EXEFILE").map(|v| v.s()).unwrap_or_default();
        let variant = family_variant(&family, &dir.to_string_lossy());
        if exe.is_empty() {
            exe = ["dosbox.exe", "DOSBox.exe", "dosbox-x.exe", "dosbox"]
                .iter()
                .find(|e| dir.join(e).is_file())
                .unwrap_or(&if variant == "x" { "dosbox-x.exe" } else { "dosbox.exe" })
                .to_string();
        }
        let path = clean_path(&dir.join(&exe));
        let existing = settings.installs.iter().chain(installs.iter()).find(|i| norm(&i.path) == norm(&path)).map(|i| i.id.clone());
        let our_id = match existing {
            Some(id) => id,
            None => {
                let title = r.get("TITLE").map(|v| v.s()).filter(|t| !t.is_empty()).unwrap_or_else(|| variant_name(&variant).into());
                if !Path::new(&path).is_file() {
                    warnings.push(format!("DOSBox „{title}“ nicht gefunden unter {path} – bitte in den Einstellungen prüfen"));
                }
                let inst = Install {
                    id: format!("dbgl{id}"),
                    name: format!("{title} (DBGL)"),
                    path,
                    variant: variant.clone(),
                    args: r.get("PARAMETERS").map(|v| v.s()).unwrap_or_default(),
                };
                let new_id = inst.id.clone();
                installs.push(inst);
                new_id
            }
        };
        version_map.insert(id, our_id);
    }
    let variant_of = |inst_id: &str| {
        settings.installs.iter().chain(installs.iter()).find(|i| i.id == inst_id).map(|i| i.variant.clone()).unwrap_or_else(|| "classic".into())
    };

    let mut games = Vec::new();
    for r in d.db.rows("GAMES") {
        let s = |k: &str| r.get(k).map(|v| v.s()).unwrap_or_default();
        let mut g = Game { name: s("TITLE").trim().to_string(), ..Default::default() };
        if g.name.is_empty() {
            continue;
        }
        g.developer = d.db.lookup("DEVELOPERS", r.get("DEV_ID"), "NAME");
        g.publisher = d.db.lookup("PUBLISHERS", r.get("PUBL_ID"), "NAME");
        g.genre = d.db.lookup("GENRES", r.get("GENRE_ID"), "NAME");
        g.year = d.db.lookup("PUBLYEARS", r.get("YEAR_ID"), "YEAR");
        g.notes = s("NOTES").replace("\r\n", "\n");
        g.favorite = r.get("FAVORITE").map(|v| v.b()).unwrap_or(false);
        g.play_count = r.get("STATS_RUNS").and_then(|v| v.i()).unwrap_or(0);
        g.last_played = timestamp(&s("STATS_LASTRUN"));
        g.added = timestamp(&s("STATS_CREATED"));

        let status = d.db.lookup("STATUS", r.get("STAT_ID"), "STAT");
        if !status.trim().is_empty() {
            g.custom.insert("Status".into(), status);
        }
        for i in 1..=4 {
            let v = d.db.lookup(&format!("CUSTOM{i}"), r.get(&format!("CUST{i}_ID")), "VALUE");
            if !v.trim().is_empty() {
                g.custom.insert(d.custom_labels[i - 1].clone(), v);
            }
        }
        for i in 5..=14 {
            let v = s(&format!("CUSTOM{i}"));
            if !v.trim().is_empty() && !(i >= 9 && i <= 10 && v == "0") {
                g.custom.insert(d.custom_labels[i - 1].clone(), v);
            }
        }
        for i in 1..=8 {
            let url = s(&format!("LINK{i}"));
            if url.starts_with("http") {
                g.links.push(Link { title: s(&format!("LINK{i}_TITLE")), url });
            }
        }

        let inst_id = r.get("DBVERSION_ID").and_then(|v| v.i()).and_then(|id| version_map.get(&id).cloned()).unwrap_or_default();
        let variant = if inst_id.is_empty() { "classic".to_string() } else { variant_of(&inst_id) };
        // Nur setzen, wenn es nicht ohnehin die Standard-DOSBox ist
        if !inst_id.is_empty() && inst_id != settings.default_install {
            g.dosbox = inst_id;
        }

        // Profil (.conf)
        let conf_rel = s("CONFFILE");
        let conf_path = resolve(&d.data, &conf_rel);
        match fs::read_to_string(&conf_path).or_else(|_| fs::read(&conf_path).map(|b| String::from_utf8_lossy(&b).to_string())) {
            Ok(text) => {
                let conf = ini(&text);
                apply_settings(&mut g, &conf, &variant);
                let lines: Vec<String> = conf.get("autoexec").map(|v| v.iter().map(|(_, l)| l.clone()).collect()).unwrap_or_default();
                apply_autoexec(&mut g, &lines, &d.dosroot, &mut warnings);
                if g.folder.is_empty() {
                    warnings.push(format!("{}: kein Laufwerk C: im Profil gefunden – bitte Spielordner prüfen", g.name));
                } else if g.exe.is_empty() {
                    warnings.push(format!("{}: Start-Datei nicht erkannt – bitte im Spiel eintragen", g.name));
                }
            }
            Err(_) => warnings.push(format!("{}: Profil nicht gefunden ({})", g.name, conf_path.display())),
        }
        g.setup_exe = setup_relative(&g, &d.dosroot, &s("SETUP"));

        // Bilder
        let cap = s("CAPTURES");
        let cap_dir = if cap.is_empty() { None } else { Some(PathBuf::from(clean_path(&resolve(&d.data, &cap)))) };
        let cover = cap_dir.as_deref().and_then(pick_cover);
        if let Some(c) = &cap_dir {
            g.captures = c.to_string_lossy().to_string();
        }

        if let Err(e) = clean_game(&mut g) {
            warnings.push(format!("{}: {e} – Einstellungen teilweise zurückgesetzt", g.name));
            let keep = Game { name: g.name.clone(), folder: g.folder.clone(), exe: g.exe.clone(), developer: g.developer.clone(),
                publisher: g.publisher.clone(), genre: g.genre.clone(), year: g.year.clone(), notes: g.notes.clone(),
                favorite: g.favorite, links: g.links.clone(), custom: g.custom.clone(), captures: g.captures.clone(),
                play_count: g.play_count, last_played: g.last_played, added: g.added, ..Default::default() };
            g = keep;
            if clean_game(&mut g).is_err() {
                warnings.push(format!("{}: konnte nicht übernommen werden", g.name));
                continue;
            }
        }
        games.push((g, cover));
    }
    Ok(Imported { games, installs, warnings })
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCRIPT: &str = r#"CREATE MEMORY TABLE PUBLIC.DEVELOPERS(ID INTEGER GENERATED BY DEFAULT AS IDENTITY(START WITH 0) NOT NULL PRIMARY KEY,NAME VARCHAR(256) NOT NULL)
CREATE MEMORY TABLE PUBLIC.GENRES(ID INTEGER GENERATED BY DEFAULT AS IDENTITY(START WITH 0) NOT NULL PRIMARY KEY,NAME VARCHAR(256) NOT NULL)
CREATE MEMORY TABLE PUBLIC.PUBLYEARS(ID INTEGER GENERATED BY DEFAULT AS IDENTITY(START WITH 0) NOT NULL PRIMARY KEY,YEAR VARCHAR(256) NOT NULL)
CREATE MEMORY TABLE PUBLIC.DOSBOXVERSIONS(ID INTEGER GENERATED BY DEFAULT AS IDENTITY(START WITH 0) NOT NULL PRIMARY KEY,TITLE VARCHAR(256) NOT NULL,PATH VARCHAR(256) NOT NULL,EXEFILE VARCHAR(256) NOT NULL,CONFFILE VARCHAR(256) NOT NULL,MULTICONF BOOLEAN,ISDEFAULT BOOLEAN,PARAMETERS VARCHAR(256) DEFAULT '',VERSION VARCHAR(256) NOT NULL,FAMILY VARCHAR(256) NOT NULL,USINGCURSES BOOLEAN,STATS_CREATED TIMESTAMP(0) DEFAULT CURRENT_TIMESTAMP NOT NULL,STATS_LASTMODIFY TIMESTAMP(0),STATS_LASTRUN TIMESTAMP(0),STATS_RUNS INTEGER DEFAULT 0 NOT NULL,DYNAMIC_OPTIONS OTHER DEFAULT NULL)
CREATE MEMORY TABLE PUBLIC.GAMES(ID INTEGER GENERATED BY DEFAULT AS IDENTITY(START WITH 0) NOT NULL PRIMARY KEY,TITLE VARCHAR(256) NOT NULL,DEV_ID INTEGER,PUBL_ID INTEGER,GENRE_ID INTEGER,YEAR_ID INTEGER,STAT_ID INTEGER,NOTES VARCHAR(16777216),FAVORITE BOOLEAN,SETUP VARCHAR(256),SETUP_PARAMS VARCHAR(256),CONFFILE VARCHAR(256),CAPTURES VARCHAR(256),DBVERSION_ID INTEGER,LINK1 VARCHAR(256),LINK1_TITLE VARCHAR(256) DEFAULT '',STATS_CREATED TIMESTAMP(0) DEFAULT CURRENT_TIMESTAMP NOT NULL,STATS_LASTRUN TIMESTAMP(0),STATS_RUNS INTEGER DEFAULT 0 NOT NULL,FOREIGN KEY(DEV_ID) REFERENCES PUBLIC.DEVELOPERS(ID))
INSERT INTO DEVELOPERS VALUES(0,'id Software')
INSERT INTO GENRES VALUES(0,'Action')
INSERT INTO PUBLYEARS VALUES(0,'1992')
INSERT INTO DOSBOXVERSIONS VALUES(0,'DOSBox 0.74-3','DOSBox-0.74-3','','DOSBox-0.74-3\dosbox.conf',TRUE,TRUE,'','0.74-3','Official',FALSE,'2026-12-06 12:00:39',NULL,NULL,0,NULL)
INSERT INTO GAMES VALUES(0,'Wolfenstein 3D',0,NULL,0,0,NULL,'Notiz mit \u00fcmlaut\u000azweite Zeile',TRUE,'Wolfenstein 3D\WOLF3D\WOLF3D\SETUP.EXE','','profiles\0.conf','captures\0',0,'https://www.mobygames.com/game/wolfenstein-3d','MobyGames','2021-04-17 18:42:00','2021-05-01 20:00:00',7)
INSERT INTO GAMES VALUES(1,'Gelöscht',0,NULL,0,0,NULL,'',FALSE,'','','profiles\1.conf','captures\1',0,'','','2021-04-17 18:42:00',NULL,0)"#;

    fn setup_dir() -> PathBuf {
        let root = std::env::temp_dir().join(format!("dbgl-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("db")).unwrap();
        fs::create_dir_all(root.join("profiles")).unwrap();
        fs::create_dir_all(root.join("captures/0")).unwrap();
        fs::create_dir_all(root.join("dosroot/Wolfenstein 3D/WOLF3D/WOLF3D")).unwrap();
        fs::write(root.join("dosroot/Wolfenstein 3D/WOLF3D/WOLF3D/WOLF3D.EXE"), b"x").unwrap();
        fs::write(root.join("db/database.script"), SCRIPT).unwrap();
        fs::write(root.join("db/database.log"), "/*C1*/DELETE FROM GAMES WHERE ID=1\n").unwrap();
        fs::write(root.join("captures/0/001-Title_screen.png"), b"\x89PNG").unwrap();
        fs::write(root.join("captures/0/002-Front_Cover.png"), b"\x89PNG").unwrap();
        fs::write(root.join("settings.conf"), "[gui]\ncustom1=Sammlung\n[database]\nconnectionstring=jdbc:hsqldb:file:./db/database\n[directory]\ndata=.\n").unwrap();
        fs::write(
            root.join("profiles/0.conf"),
            "[sdl]\r\noutput=openglnb\r\nfullresolution=0x0\r\nfullscreen=true\r\nmapperfile=mapper-SVN.map\r\n\r\n[dosbox]\r\ncaptures=..\\captures\\0\r\n\r\n[render]\r\nscaler=normal2x forced\r\n\r\n[cpu]\r\ncycles=40000\r\n\r\n[sblaster]\r\nirq=5\r\n\r\n[autoexec]\r\nmount C \"Wolfenstein 3D\"\r\nimgmount D \"Wolfenstein 3D\\_CDImage\\Wolfenstein 3D CD.ISO\" -t iso\r\nC:\r\ncd \\WOLF3D\\WOLF3D\r\nWOLF3D.EXE goobers\r\nexit\r\n",
        )
        .unwrap();
        root
    }

    #[test]
    fn import_wolfenstein() {
        let root = setup_dir();
        let p = preview(&root).unwrap();
        assert_eq!(p.games, 1, "gelöschtes Spiel aus dem Log darf nicht auftauchen");
        let imp = convert(&root, &Settings::default()).unwrap();
        assert_eq!(imp.installs.len(), 1);
        assert_eq!(imp.installs[0].variant, "classic");
        let (g, cover) = &imp.games[0];
        assert_eq!(g.name, "Wolfenstein 3D");
        assert_eq!((g.developer.as_str(), g.genre.as_str(), g.year.as_str()), ("id Software", "Action", "1992"));
        assert_eq!(g.notes, "Notiz mit ümlaut\nzweite Zeile");
        assert!(g.favorite);
        assert_eq!(g.play_count, 7);
        assert_eq!(g.added, Some(1_618_684_920));
        assert!(g.folder.ends_with("Wolfenstein 3D"), "{}", g.folder);
        assert_eq!(g.exe, "WOLF3D\\WOLF3D\\WOLF3D.EXE");
        assert_eq!(g.exe_params, "goobers");
        assert_eq!(g.setup_exe, "WOLF3D\\WOLF3D\\SETUP.EXE");
        assert!(g.cd_image.ends_with("Wolfenstein 3D CD.ISO"), "{}", g.cd_image);
        assert!(g.exit_after && g.fullscreen);
        assert_eq!((g.output.as_str(), g.fullresolution.as_str(), g.scaler.as_str()), ("openglnb", "0x0", "normal2x"));
        assert!(g.scaler_forced);
        assert_eq!(g.cycles, "40000");
        assert_eq!(g.opts.get("sblaster.irq").map(String::as_str), Some("5"));
        assert_eq!(g.opts.get("sdl.mapperfile").map(String::as_str), Some("mapper-SVN.map"));
        assert!(!g.opts.contains_key("dosbox.captures"));
        assert_eq!(g.links[0].url, "https://www.mobygames.com/game/wolfenstein-3d");
        assert!(cover.as_ref().unwrap().ends_with("002-Front_Cover.png"));
        assert!(imp.warnings.iter().all(|w| w.starts_with("DOSBox")), "{:?}", imp.warnings);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn zeitstempel() {
        assert_eq!(timestamp("1970-01-01 00:00:00"), Some(0));
        assert_eq!(timestamp("2021-04-17 18:42:00"), Some(1_618_684_920));
    }
}

