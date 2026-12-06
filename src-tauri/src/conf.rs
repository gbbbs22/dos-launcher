//! Erzeugt die DOSBox-Konfiguration (.conf) passend zur gewählten Variante.

use crate::model::{variant_name, Game};
use std::path::Path;

fn onoff(v: bool, variant: &str) -> &'static str {
    match (variant, v) {
        ("staging", true) => "on",
        ("staging", false) => "off",
        (_, true) => "true",
        (_, false) => "false",
    }
}
fn tf(v: bool) -> &'static str {
    if v { "true" } else { "false" }
}

pub fn build_conf(g: &Game, mode: &str, variant: &str) -> String {
    let mut l: Vec<String> = vec![
        format!("# Erzeugt von DOS-Launcher für {}", variant_name(variant)),
        "# Wird bei jedem Start neu geschrieben – Änderungen bitte im Launcher vornehmen.".into(),
        String::new(),
        "[sdl]".into(),
        format!("fullscreen = {}", tf(g.fullscreen)),
        String::new(),
        "[dosbox]".into(),
        format!("machine = {}", g.machine),
        format!("memsize = {}", g.memsize),
        String::new(),
        "[render]".into(),
        format!("aspect = {}", onoff(g.aspect, variant)),
        String::new(),
        "[cpu]".into(),
        format!("core = {}", g.core),
    ];
    let cyc = g.cycles.as_str();
    if variant == "staging" {
        // DOSBox Staging (ab 0.82) nutzt cpu_cycles statt cycles
        match cyc {
            "auto" => {}
            "max" => l.push("cpu_cycles = max".into()),
            n => {
                l.push(format!("cpu_cycles = {n}"));
                l.push(format!("cpu_cycles_protected = {n}"));
            }
        }
    } else {
        match cyc {
            "auto" | "max" => l.push(format!("cycles = {cyc}")),
            n => l.push(format!("cycles = fixed {n}")),
        }
    }
    l.push(String::new());
    l.extend(["[sblaster]".into(), format!("sbtype = {}", g.sbtype), String::new()]);
    l.extend(["[gus]".into(), format!("gus = {}", tf(g.gus)), String::new()]);
    l.extend(["[midi]".into(), format!("mpu401 = {}", g.mpu401), String::new()]);

    let extra = g.extra_conf.trim();
    if !extra.is_empty() {
        l.push("# --- Zusätzliche Einstellungen ---".into());
        l.push(extra.to_string());
        l.push(String::new());
    }

    l.push("[autoexec]".into());
    l.push("@echo off".into());
    l.push(format!("mount c \"{}\"", g.folder));
    if !g.cd_image.is_empty() {
        let cd = &g.cd_image;
        let ext = Path::new(cd)
            .extension()
            .map(|e| e.to_string_lossy().to_lowercase())
            .unwrap_or_default();
        if Path::new(cd).is_dir() {
            l.push(format!("mount d \"{cd}\" -t cdrom"));
        } else if ["img", "ima", "vfd", "flp"].contains(&ext.as_str()) {
            l.push(format!("imgmount a \"{cd}\" -t floppy"));
        } else {
            l.push(format!("imgmount d \"{cd}\" -t iso"));
        }
    }
    let lines = |s: &str| s.lines().filter(|x| !x.trim().is_empty()).map(String::from).collect::<Vec<_>>();
    l.extend(lines(&g.autoexec_before));
    l.push("c:".into());

    let target = match mode {
        "play" => g.exe.as_str(),
        "setup" => g.setup_exe.as_str(),
        _ => "",
    };
    if !target.is_empty() {
        let (dir, file) = match target.rfind('\\') {
            Some(i) => (&target[..i], &target[i + 1..]),
            None => ("", target),
        };
        if !dir.is_empty() {
            l.push(format!("cd \\{dir}"));
        }
        let call = if file.to_lowercase().ends_with(".bat") { "call " } else { "" };
        l.push(format!("{call}{file}"));
        if mode == "play" {
            l.extend(lines(&g.autoexec_after));
        }
        if g.exit_after {
            l.push("exit".into());
        }
    }
    l.join("\n") + "\n"
}
