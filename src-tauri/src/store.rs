//! Speichern und Laden von Spielen und Einstellungen als JSON.

use crate::model::{Game, Settings};
use serde::{de::DeserializeOwned, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

pub fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}
pub fn now_ms() -> u128 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0)
}

pub struct Store {
    pub dir: PathBuf,
    lock: Mutex<()>,
}

impl Store {
    pub fn new(dir: PathBuf) -> std::io::Result<Self> {
        fs::create_dir_all(dir.join("covers"))?;
        fs::create_dir_all(dir.join("confs"))?;
        Ok(Store { dir, lock: Mutex::new(()) })
    }
    pub fn covers(&self) -> PathBuf {
        self.dir.join("covers")
    }
    pub fn confs(&self) -> PathBuf {
        self.dir.join("confs")
    }
    fn games_file(&self) -> PathBuf {
        self.dir.join("games.json")
    }
    fn settings_file(&self) -> PathBuf {
        self.dir.join("settings.json")
    }

    fn read<T: DeserializeOwned>(path: &Path) -> Option<T> {
        let text = fs::read_to_string(path).ok()?;
        match serde_json::from_str(&text) {
            Ok(v) => Some(v),
            Err(_) => {
                // Beschädigte Datei sichern statt überschreiben
                let backup = path.with_extension(format!("json.kaputt-{}", now()));
                let _ = fs::copy(path, backup);
                None
            }
        }
    }

    fn write<T: Serialize>(path: &Path, data: &T) -> Result<(), String> {
        let tmp = path.with_extension("json.tmp");
        let text = serde_json::to_string_pretty(data).map_err(|e| e.to_string())?;
        fs::write(&tmp, text).map_err(|e| format!("Speichern fehlgeschlagen: {e}"))?;
        fs::rename(&tmp, path).map_err(|e| format!("Speichern fehlgeschlagen: {e}"))
    }

    pub fn games(&self) -> Vec<Game> {
        let _l = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        Self::read(&self.games_file()).unwrap_or_default()
    }

    /// Liest die Spieleliste, lässt `f` sie ändern und speichert sie wieder – alles unter einer Sperre.
    pub fn with_games<R>(&self, f: impl FnOnce(&mut Vec<Game>) -> Result<R, String>) -> Result<R, String> {
        let _l = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut games: Vec<Game> = Self::read(&self.games_file()).unwrap_or_default();
        let r = f(&mut games)?;
        Self::write(&self.games_file(), &games)?;
        Ok(r)
    }

    pub fn settings(&self) -> Settings {
        let _l = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(s) = Self::read::<Settings>(&self.settings_file()) {
            return s;
        }
        // Erster Start: DOSBox suchen
        let installs = crate::dosbox::detect_installs();
        let s = Settings {
            default_install: installs.first().map(|i| i.id.clone()).unwrap_or_default(),
            installs,
            ..Default::default()
        };
        let _ = Self::write(&self.settings_file(), &s);
        s
    }

    pub fn save_settings(&self, s: &Settings) -> Result<(), String> {
        let _l = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        Self::write(&self.settings_file(), s)
    }
}

pub fn find<'a>(games: &'a mut [Game], id: &str) -> Result<&'a mut Game, String> {
    games.iter_mut().find(|g| g.id == id).ok_or_else(|| "Spiel nicht gefunden".to_string())
}
