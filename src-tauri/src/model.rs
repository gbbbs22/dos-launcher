//! Datenmodell: Spiele, DOSBox-Installationen, Einstellungen – und deren Prüfung.

use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::BTreeMap;
use std::sync::OnceLock;

pub const VARIANTS: [(&str, &str); 3] = [
    ("staging", "DOSBox Staging"),
    ("x", "DOSBox-X"),
    ("classic", "DOSBox (Original 0.74)"),
];
pub const MACHINES: [&str; 16] = [
    "svga_s3", "vgaonly", "vga", "svga_et4000", "svga_et3000", "svga_paradise", "vesa_nolfb", "vesa_oldvbe",
    "ega", "mcga", "cga", "cga_mono", "tandy", "pcjr", "hercules", "mda",
];
pub const CORES: [&str; 5] = ["auto", "dynamic", "normal", "simple", "full"];
pub const SBTYPES: [&str; 7] = ["sb16", "sbpro2", "sbpro1", "sb2", "sb1", "gb", "none"];
pub const MPU: [&str; 3] = ["intelligent", "uart", "none"];

pub fn variant_name(v: &str) -> &'static str {
    VARIANTS.iter().find(|(k, _)| *k == v).map(|(_, n)| *n).unwrap_or("DOSBox")
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct Game {
    pub id: String,
    pub name: String,
    pub folder: String,
    pub exe: String,
    pub setup_exe: String,
    pub cd_image: String,
    /// ID einer DOSBox-Installation, leer = Standard
    pub dosbox: String,
    pub genre: String,
    pub year: String,
    pub developer: String,
    pub publisher: String,
    pub description: String,
    pub notes: String,
    pub favorite: bool,
    pub machine: String,
    pub core: String,
    pub cycles: String,
    pub memsize: i64,
    pub sbtype: String,
    pub gus: bool,
    pub mpu401: String,
    pub fullscreen: bool,
    pub aspect: bool,
    pub exit_after: bool,
    pub autoexec_before: String,
    pub autoexec_after: String,
    pub extra_conf: String,
    // Anzeige (leer = DOSBox-Standard)
    pub output: String,
    pub frameskip: String,
    pub scaler: String,
    pub scaler_forced: bool,
    pub fullresolution: String,
    pub windowresolution: String,
    pub fulldouble: bool,
    pub shader: String,
    pub integer_scaling: String,
    // Start
    pub exe_params: String,
    pub loadfix: bool,
    pub loadfix_kb: i64,
    /// Zusätzliche Laufwerke
    pub mounts: Vec<Mount>,
    /// Weitere DOSBox-Einstellungen als „abschnitt.einstellung“ → Wert (leer = DOSBox-Standard)
    pub opts: BTreeMap<String, String>,
    /// Weblinks (z. B. MobyGames-Seite)
    pub links: Vec<Link>,
    /// Eigene Felder: Bezeichnung → Wert
    pub custom: BTreeMap<String, String>,
    /// Ordner mit Screenshots/Scans (z. B. aus DBGL)
    pub captures: String,
    // Statistik
    pub cover: String,
    pub playtime: i64,
    pub play_count: i64,
    pub last_played: Option<i64>,
    pub added: Option<i64>,
}

impl Default for Game {
    fn default() -> Self {
        Game {
            id: String::new(),
            name: String::new(),
            folder: String::new(),
            exe: String::new(),
            setup_exe: String::new(),
            cd_image: String::new(),
            dosbox: String::new(),
            genre: String::new(),
            year: String::new(),
            developer: String::new(),
            publisher: String::new(),
            description: String::new(),
            notes: String::new(),
            favorite: false,
            machine: "svga_s3".into(),
            core: "auto".into(),
            cycles: "auto".into(),
            memsize: 16,
            sbtype: "sb16".into(),
            gus: false,
            mpu401: "intelligent".into(),
            fullscreen: false,
            aspect: true,
            exit_after: true,
            autoexec_before: String::new(),
            autoexec_after: String::new(),
            extra_conf: String::new(),
            output: String::new(),
            frameskip: String::new(),
            scaler: String::new(),
            scaler_forced: false,
            fullresolution: String::new(),
            windowresolution: String::new(),
            fulldouble: false,
            shader: String::new(),
            integer_scaling: String::new(),
            exe_params: String::new(),
            loadfix: false,
            loadfix_kb: 64,
            mounts: Vec::new(),
            opts: BTreeMap::new(),
            links: Vec::new(),
            custom: BTreeMap::new(),
            captures: String::new(),
            cover: String::new(),
            playtime: 0,
            play_count: 0,
            last_played: None,
            added: None,
        }
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Mount {
    /// Laufwerksbuchstabe A–Z
    pub drive: String,
    /// dir | cdrom | floppy | iso | floppyimg
    pub kind: String,
    pub path: String,
    pub label: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Link {
    pub title: String,
    pub url: String,
}

pub const MOUNT_KINDS: [&str; 5] = ["dir", "cdrom", "floppy", "iso", "floppyimg"];

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Install {
    pub id: String,
    pub name: String,
    pub path: String,
    pub variant: String,
    pub args: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct SavedFilter {
    pub id: String,
    pub name: String,
    pub search: String,
    pub filter: String,
    pub genre: String,
    pub field: String,
    pub value: String,
}

/// Eigene Vorlage: Name + Einstellungen (gleiche Schlüssel wie beim Bearbeiten eines Spiels)
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Template {
    pub id: String,
    pub name: String,
    pub values: Map<String, Value>,
}

/// Felder, die eine Vorlage setzen darf (Technik, keine Infos wie Name oder Ordner)
pub const TEMPLATE_KEYS: [&str; 24] = [
    "dosbox", "machine", "core", "cycles", "memsize", "sbtype", "gus", "mpu401", "fullscreen", "aspect",
    "output", "frameskip", "scaler", "scaler_forced", "fullresolution", "windowresolution", "fulldouble",
    "shader", "integer_scaling", "loadfix", "loadfix_kb", "exit_after", "extra_conf", "opts",
];

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    pub installs: Vec<Install>,
    pub templates: Vec<Template>,
    /// Gespeicherte Filter („Filter-Reiter“)
    pub filters: Vec<SavedFilter>,
    /// Spielstand-Zeitmaschine ausgeschaltet
    pub saves_off: bool,
    /// Spiel-Overlay ausgeschaltet
    pub overlay_off: bool,
    /// Eigener Sicherungsordner (z. B. in OneDrive); leer = im Datenordner
    pub saves_dir: String,
    pub default_install: String,
    pub igdb_client_id: String,
    pub igdb_client_secret: String,
    pub moby_api_key: String,
}

// ---------------------------------------------------------------------------
// Hilfen zum Lesen von JSON-Werten aus der Oberfläche
// ---------------------------------------------------------------------------
pub fn val_str(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}
pub fn val_bool(v: &Value) -> bool {
    match v {
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().unwrap_or(0.0) != 0.0,
        Value::String(s) => !s.is_empty() && s != "false" && s != "0",
        _ => false,
    }
}
pub fn val_i64(v: &Value) -> Option<i64> {
    match v {
        Value::Number(n) => n.as_i64().or_else(|| n.as_f64().map(|f| f as i64)),
        Value::String(s) => s.trim().parse().ok(),
        _ => None,
    }
}

fn single_line(s: &str) -> String {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| Regex::new(r"[\r\n\t]+").unwrap());
    re.replace_all(s, " ").trim().to_string()
}
fn multi_line(s: &str) -> String {
    s.replace("\r\n", "\n").replace('\r', "\n")
}

/// Übernimmt die bearbeitbaren Felder aus `patch` und prüft das Ergebnis.
pub fn apply_patch(g: &mut Game, patch: &Map<String, Value>) -> Result<(), String> {
    macro_rules! s {
        ($($f:ident),*) => { $( if let Some(v) = patch.get(stringify!($f)) { g.$f = val_str(v); } )* };
    }
    macro_rules! b {
        ($($f:ident),*) => { $( if let Some(v) = patch.get(stringify!($f)) { g.$f = val_bool(v); } )* };
    }
    s!(name, folder, exe, setup_exe, cd_image, dosbox, genre, year, developer, publisher,
       description, notes, machine, core, cycles, sbtype, mpu401, autoexec_before, autoexec_after, extra_conf,
       output, frameskip, scaler, fullresolution, windowresolution, shader, integer_scaling, exe_params);
    b!(favorite, gus, fullscreen, aspect, exit_after, scaler_forced, fulldouble, loadfix);
    if let Some(v) = patch.get("memsize") {
        g.memsize = val_i64(v).unwrap_or(16);
    }
    if let Some(v) = patch.get("loadfix_kb") {
        g.loadfix_kb = val_i64(v).unwrap_or(64);
    }
    if let Some(Value::Object(o)) = patch.get("opts") {
        for (k, v) in o {
            let v = single_line(&val_str(v));
            if v.is_empty() {
                g.opts.remove(k);
            } else {
                g.opts.insert(k.clone(), v);
            }
        }
    }
    if let Some(v) = patch.get("captures") {
        g.captures = single_line(&val_str(v));
    }
    if let Some(Value::Array(list)) = patch.get("links") {
        g.links = list
            .iter()
            .filter_map(|l| {
                let o = l.as_object()?;
                let get = |k: &str| o.get(k).map(val_str).map(|s| single_line(&s)).unwrap_or_default();
                Some(Link { title: get("title"), url: get("url") })
            })
            .filter(|l| l.url.starts_with("http://") || l.url.starts_with("https://"))
            .collect();
    }
    if let Some(Value::Object(o)) = patch.get("custom") {
        for (k, v) in o {
            let (k, v) = (single_line(k), single_line(&val_str(v)));
            if k.is_empty() {
                continue;
            }
            if v.is_empty() {
                g.custom.remove(&k);
            } else {
                g.custom.insert(k, v);
            }
        }
    }
    if let Some(Value::Array(list)) = patch.get("mounts") {
        g.mounts = list
            .iter()
            .filter_map(|m| {
                let o = m.as_object()?;
                let get = |k: &str| o.get(k).map(val_str).unwrap_or_default();
                Some(Mount { drive: get("drive"), kind: get("kind"), path: get("path"), label: get("label") })
            })
            .filter(|m| !m.path.trim().is_empty())
            .collect();
    }
    clean_game(g)
}

pub fn clean_game(g: &mut Game) -> Result<(), String> {
    for f in [
        &mut g.name, &mut g.folder, &mut g.exe, &mut g.setup_exe, &mut g.cd_image, &mut g.dosbox,
        &mut g.genre, &mut g.year, &mut g.developer, &mut g.publisher, &mut g.cycles,
    ] {
        *f = single_line(f);
    }
    for f in [
        &mut g.description, &mut g.notes, &mut g.autoexec_before, &mut g.autoexec_after, &mut g.extra_conf,
    ] {
        *f = multi_line(f);
    }
    let d = Game::default();
    if !MACHINES.contains(&g.machine.as_str()) { g.machine = d.machine; }
    if !CORES.contains(&g.core.as_str()) { g.core = d.core; }
    if !SBTYPES.contains(&g.sbtype.as_str()) { g.sbtype = d.sbtype; }
    if !MPU.contains(&g.mpu401.as_str()) { g.mpu401 = d.mpu401; }
    g.memsize = g.memsize.clamp(1, 256);

    let c = g.cycles.to_lowercase().replace("fixed", "");
    let c = c.trim();
    g.cycles = if c.is_empty() || c == "auto" {
        "auto".into()
    } else if c == "max" {
        "max".into()
    } else if let Ok(n) = c.parse::<i64>() {
        n.clamp(100, 2_000_000).to_string()
    } else {
        return Err("CPU-Zyklen: erlaubt sind „auto“, „max“ oder eine Zahl (z. B. 20000).".into());
    };

    // Anzeige-Werte landen direkt in der .conf – nur einfache Zeichen zulassen
    static DISPLAY_RE: OnceLock<Regex> = OnceLock::new();
    let display_re = DISPLAY_RE.get_or_init(|| Regex::new(r"^[A-Za-z0-9_.\-]*$").unwrap());
    for (label, f) in [
        ("Ausgabe", &mut g.output), ("Scaler", &mut g.scaler), ("Vollbild-Auflösung", &mut g.fullresolution),
        ("Fenstergröße", &mut g.windowresolution), ("Shader", &mut g.shader), ("Integer-Skalierung", &mut g.integer_scaling),
    ] {
        *f = single_line(f).replace(' ', "");
        if !display_re.is_match(f) {
            return Err(format!("{label}: ungültiger Wert „{f}“."));
        }
    }
    g.frameskip = match single_line(&g.frameskip).as_str() {
        "" => String::new(),
        v => v.parse::<u32>().map(|n| n.min(10).to_string()).map_err(|_| "Frameskip: bitte eine Zahl von 0 bis 10.".to_string())?,
    };

    // Weitere Einstellungen: nur gültige Namen, Werte einzeilig
    static KEY_RE: OnceLock<Regex> = OnceLock::new();
    let key_re = KEY_RE.get_or_init(|| Regex::new(r"^[a-z0-9_]+\.[a-z0-9_]+$").unwrap());
    let opts = std::mem::take(&mut g.opts);
    for (k, v) in opts {
        let k = k.trim().to_lowercase();
        if !key_re.is_match(&k) || k.starts_with("autoexec.") {
            return Err(format!("Ungültige Einstellung „{k}“."));
        }
        let v = single_line(&v);
        if !v.is_empty() {
            g.opts.insert(k, v);
        }
    }
    g.exe_params = single_line(&g.exe_params);
    g.loadfix_kb = g.loadfix_kb.clamp(1, 640);
    for m in g.mounts.iter_mut() {
        m.drive = m.drive.trim().to_uppercase();
        m.path = single_line(&m.path);
        m.label = single_line(&m.label).chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_').take(11).collect();
        if m.drive.len() != 1 || !m.drive.chars().all(|c| c.is_ascii_uppercase()) || m.drive == "C" {
            return Err(format!("Laufwerk „{}“: bitte einen Buchstaben A–Z außer C angeben.", m.drive));
        }
        if !MOUNT_KINDS.contains(&m.kind.as_str()) {
            m.kind = "dir".into();
        }
        if m.path.contains('"') {
            return Err("Pfade dürfen keine Anführungszeichen enthalten.".into());
        }
    }

    if g.name.is_empty() {
        return Err("Bitte einen Namen eingeben.".into());
    }
    for p in [&g.folder, &g.exe, &g.setup_exe, &g.cd_image] {
        if p.contains('"') {
            return Err("Pfade dürfen keine Anführungszeichen enthalten.".into());
        }
    }
    for f in [&mut g.exe, &mut g.setup_exe] {
        *f = f.replace('/', "\\").trim_start_matches('\\').to_string();
    }
    Ok(())
}

pub fn guess_variant(path: &str) -> &'static str {
    let p = path.to_lowercase();
    if p.contains("staging") {
        "staging"
    } else if p.contains("dosbox-x") || p.contains("dosbox_x") {
        "x"
    } else if Regex::new(r"0\.7\d").unwrap().is_match(&p) {
        "classic"
    } else {
        "staging"
    }
}

pub fn clean_settings(body: &Map<String, Value>, current: &Settings) -> Settings {
    let mut s = current.clone();
    if let Some(Value::Array(list)) = body.get("installs") {
        let id_re = Regex::new(r"\W").unwrap();
        s.installs = list
            .iter()
            .filter_map(|i| {
                let o = i.as_object()?;
                let get = |k: &str| o.get(k).map(val_str).unwrap_or_default();
                let path = get("path").replace(['\r', '\n'], "").trim().to_string();
                if path.is_empty() {
                    return None;
                }
                let v = get("variant");
                let variant = if VARIANTS.iter().any(|(k, _)| *k == v) { v } else { guess_variant(&path).to_string() };
                let mut id = id_re.replace_all(&get("id"), "").to_string();
                if id.is_empty() {
                    id = uuid::Uuid::new_v4().simple().to_string()[..8].to_string();
                }
                let name = single_line(&get("name"));
                Some(Install {
                    id,
                    name: if name.is_empty() { variant_name(&variant).to_string() } else { name },
                    path,
                    variant,
                    args: single_line(&get("args")),
                })
            })
            .collect();
    }
    if let Some(Value::Array(list)) = body.get("templates") {
        s.templates = list
            .iter()
            .filter_map(|t| {
                let o = t.as_object()?;
                let name = single_line(&o.get("name").map(val_str).unwrap_or_default());
                if name.is_empty() {
                    return None;
                }
                let mut id = Regex::new(r"\W").unwrap().replace_all(&o.get("id").map(val_str).unwrap_or_default(), "").to_string();
                if id.is_empty() {
                    id = uuid::Uuid::new_v4().simple().to_string()[..8].to_string();
                }
                let values = o
                    .get("values")
                    .and_then(|v| v.as_object())
                    .map(|m| m.iter().filter(|(k, _)| TEMPLATE_KEYS.contains(&k.as_str())).map(|(k, v)| (k.clone(), v.clone())).collect())
                    .unwrap_or_default();
                // Vorlage muss gültige Werte ergeben
                let mut probe = Game { name: "x".into(), ..Default::default() };
                apply_patch(&mut probe, &values).ok()?;
                Some(Template { id, name, values })
            })
            .collect();
    }
    if let Some(Value::Array(list)) = body.get("filters") {
        s.filters = list
            .iter()
            .filter_map(|f| {
                let o = f.as_object()?;
                let get = |k: &str| single_line(&o.get(k).map(val_str).unwrap_or_default());
                let name = get("name");
                if name.is_empty() {
                    return None;
                }
                let id = match get("id") {
                    i if i.chars().all(|c| c.is_ascii_alphanumeric()) && !i.is_empty() => i,
                    _ => uuid::Uuid::new_v4().simple().to_string()[..8].to_string(),
                };
                Some(SavedFilter { id, name, search: get("search"), filter: get("filter"), genre: get("genre"), field: get("field"), value: get("value") })
            })
            .collect();
    }
    if let Some(v) = body.get("overlay_off") {
        s.overlay_off = val_bool(v);
    }
    if let Some(v) = body.get("saves_off") {
        s.saves_off = val_bool(v);
    }
    if let Some(v) = body.get("saves_dir") {
        s.saves_dir = single_line(&val_str(v));
    }
    if let Some(v) = body.get("default_install") {
        s.default_install = val_str(v);
    }
    if !s.installs.iter().any(|i| i.id == s.default_install) {
        s.default_install = s.installs.first().map(|i| i.id.clone()).unwrap_or_default();
    }
    for (k, f) in [
        ("igdb_client_id", &mut s.igdb_client_id),
        ("igdb_client_secret", &mut s.igdb_client_secret),
        ("moby_api_key", &mut s.moby_api_key),
    ] {
        if let Some(v) = body.get(k) {
            *f = val_str(v).trim().to_string();
        }
    }
    s
}
