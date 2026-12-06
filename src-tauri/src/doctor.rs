//! Spiele-Doktor: wertet die letzte DOSBox-Sitzung aus und schlägt Lösungen vor.
//! Die Lösungen sind Änderungen am Spiel („patch“), die die Oberfläche mit einem Klick anwenden kann.

use crate::model::Game;
use serde::Serialize;
use serde_json::{json, Value};
use std::fs;
use std::path::Path;

#[derive(Serialize)]
pub struct Finding {
    pub title: String,
    pub detail: String,
    /// Änderung, die das Problem beheben könnte (null = nur Hinweis)
    pub fix: Option<Value>,
    pub fix_label: String,
}

#[derive(Serialize)]
pub struct Report {
    pub has_run: bool,
    pub seconds: i64,
    pub exit_code: Option<i64>,
    pub mode: String,
    pub log: String,
    pub findings: Vec<Finding>,
}

fn f(title: &str, detail: &str, fix: Option<Value>, fix_label: &str) -> Finding {
    Finding { title: title.into(), detail: detail.into(), fix, fix_label: fix_label.into() }
}

pub fn diagnose(logs: &Path, g: &Game) -> Report {
    let info: Value = fs::read_to_string(logs.join(format!("{}.json", g.id))).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(Value::Null);
    let log = fs::read_to_string(logs.join(format!("{}.log", g.id))).unwrap_or_default();
    let seconds = info["seconds"].as_i64().unwrap_or(0);
    let exit_code = info["exit_code"].as_i64();
    let mode = info["mode"].as_str().unwrap_or("").to_string();
    let variant = info["variant"].as_str().unwrap_or("staging").to_string();
    let lower = log.to_lowercase();
    let mut out = Vec::new();

    if info.is_null() {
        return Report { has_run: false, seconds: 0, exit_code: None, mode, log, findings: out };
    }

    // DOSBox selbst ist abgestürzt
    if let Some(line) = log.lines().find(|l| l.contains("Exit to error")) {
        out.push(f("DOSBox wurde mit einem Fehler beendet", line.trim(), Some(json!({"core": "normal", "cycles": "auto"})), "CPU-Kern „normal“ verwenden"));
    }
    let crashed = out.len() == 1;
    if !crashed && (lower.contains("illegal unhandled interrupt") || lower.contains("illegal opcode") || lower.contains("illegal descriptor")) {
        out.push(f(
            "Das Spiel hat unerwartete Prozessor-Befehle ausgeführt",
            "Oft hilft der genauere CPU-Kern oder eine andere DOSBox-Variante.",
            Some(json!({"core": "normal"})),
            "CPU-Kern „normal“ verwenden",
        ));
    }
    // Ungültige Einstellungen in der .conf
    let bad: Vec<&str> = log
        .lines()
        .filter(|l| {
            let x = l.to_lowercase();
            (x.contains("config") && (x.contains("invalid") || x.contains("unknown") || x.contains("deprecated"))) || x.contains("is not a valid")
        })
        .take(6)
        .collect();
    if !bad.is_empty() {
        out.push(f(
            "DOSBox meldet unbekannte oder ungültige Einstellungen",
            &format!("{}\nDiese Einstellungen gehören vermutlich zu einer anderen DOSBox-Variante. Prüfe die Reiter Anzeige/Sound/Eingabe oder die eigenen .conf-Zeilen.", bad.join("\n")),
            None,
            "",
        ));
    }
    if lower.contains("could not open") && lower.contains("midi") || lower.contains("midi:opened device:none") {
        out.push(f("Kein MIDI-Gerät gefunden", "Für MIDI-Musik braucht DOSBox ein MIDI-Ausgabegerät. Unter Windows ist das normalerweise vorhanden.", Some(json!({"opts": {"midi.mididevice": "default"}})), "MIDI-Gerät auf Standard setzen"));
    }
    // Sehr kurze Sitzung → Spiel startet nicht
    if mode == "play" && seconds < 5 {
        let fix = if g.exit_after { Some(json!({"exit_after": false})) } else { None };
        out.push(f(
            "DOSBox hat sich sofort wieder geschlossen",
            "Wahrscheinlich ist das Spiel beim Start abgebrochen. Lass DOSBox nach dem Spiel offen, dann siehst du die Fehlermeldung des Spiels – und kannst unten das passende Symptom wählen (z. B. „Packed file is corrupt“ oder „Nicht genug Speicher“).",
            fix,
            "DOSBox nach Spielende offen lassen",
        ));
    }
    if let Some(c) = exit_code.filter(|c| *c != 0) {
        out.push(f("DOSBox wurde mit Fehlercode beendet", &format!("Fehlercode {c}. Wenn DOSBox gar nicht erst startet: Pfad und Variante unter Einstellungen prüfen."), None, ""));
    }
    if out.is_empty() {
        out.push(f(
            "In der letzten Sitzung wurden keine Fehler gefunden",
            &format!("Gespielt: {} Sekunden mit {}. Läuft etwas nicht richtig, wähle unten das passende Symptom.", seconds, crate::model::variant_name(&variant)),
            None,
            "",
        ));
    }
    // Log auf ein lesbares Maß kürzen
    let tail: Vec<&str> = log.lines().rev().take(120).collect();
    let log = tail.into_iter().rev().collect::<Vec<_>>().join("\n");
    Report { has_run: true, seconds, exit_code, mode, log, findings: out }
}
