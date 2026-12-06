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
    ];
    let set = |l: &mut Vec<String>, key: &str, v: &str| {
        if !v.is_empty() {
            l.push(format!("{key} = {v}"));
        }
    };
    set(&mut l, "output", &g.output);
    set(&mut l, "fullresolution", &g.fullresolution);
    set(&mut l, "windowresolution", &g.windowresolution);
    if variant != "staging" && g.fulldouble {
        l.push("fulldouble = true".into());
    }
    l.extend([String::new(), "[dosbox]".into(), format!("machine = {}", g.machine), format!("memsize = {}", g.memsize)]);
    if !g.captures.is_empty() && variant != "staging" {
        l.push(format!("captures = {}", g.captures));
    }
    l.push(String::new());
    if !g.captures.is_empty() && variant == "staging" {
        l.extend(["[capture]".into(), format!("capture_dir = {}", g.captures), String::new()]);
    }

    l.extend(["[render]".into(), format!("aspect = {}", onoff(g.aspect, variant))]);
    if variant == "staging" {
        if !g.shader.is_empty() {
            // „glshader“ bis 0.82, „shader“ ab 0.83 – beide schreiben, die jeweils andere wird ignoriert
            l.push(format!("glshader = {}", g.shader));
            l.push(format!("shader = {}", g.shader));
        }
        set(&mut l, "integer_scaling", &g.integer_scaling);
    } else {
        set(&mut l, "frameskip", &g.frameskip);
        if !g.scaler.is_empty() {
            let forced = if g.scaler_forced && g.scaler != "none" { " forced" } else { "" };
            l.push(format!("scaler = {}{forced}", g.scaler));
        }
    }
    l.push(String::new());
    l.extend([
        "[cpu]".into(),
        format!("core = {}", g.core),
    ]);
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

    // Weitere Einstellungen, nach Abschnitten gruppiert
    let mut current = "";
    for (key, value) in &g.opts {
        let (section, name) = key.split_once('.').unwrap_or(("dosbox", key));
        if section != current {
            if !current.is_empty() {
                l.push(String::new());
            }
            l.push(format!("[{section}]"));
            current = section;
        }
        l.push(format!("{name} = {value}"));
    }
    if !current.is_empty() {
        l.push(String::new());
    }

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
    for m in &g.mounts {
        let label = if m.label.is_empty() { String::new() } else { format!(" -label {}", m.label) };
        let (d, p) = (&m.drive, &m.path);
        l.push(match m.kind.as_str() {
            "cdrom" => format!("mount {d} \"{p}\" -t cdrom{label}"),
            "floppy" => format!("mount {d} \"{p}\" -t floppy{label}"),
            "iso" => format!("imgmount {d} \"{p}\" -t iso"),
            "floppyimg" => format!("imgmount {d} \"{p}\" -t floppy"),
            _ => format!("mount {d} \"{p}\"{label}"),
        });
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
        let is_bat = file.to_lowercase().ends_with(".bat");
        let prefix = if is_bat {
            "call ".to_string()
        } else if g.loadfix && mode == "play" {
            format!("loadfix -{} ", g.loadfix_kb)
        } else {
            String::new()
        };
        let params = if mode == "play" && !g.exe_params.is_empty() { format!(" {}", g.exe_params) } else { String::new() };
        l.push(format!("{prefix}{file}{params}"));
        if mode == "play" {
            l.extend(lines(&g.autoexec_after));
        }
        if g.exit_after {
            l.push("exit".into());
        }
    }
    l.join("\n") + "\n"
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::apply_patch;

    fn game(patch: serde_json::Value) -> Game {
        let mut g = Game { name: "Test".into(), folder: "C:\\Spiele\\Test".into(), exe: "GAME.EXE".into(), ..Default::default() };
        apply_patch(&mut g, patch.as_object().unwrap()).unwrap();
        g
    }

    #[test]
    fn anzeige_classic() {
        let g = game(serde_json::json!({"output": "openglnb", "scaler": "normal2x", "scaler_forced": true,
            "frameskip": "2", "fullresolution": "1280x960", "windowresolution": "800x600", "fulldouble": true}));
        let c = build_conf(&g, "play", "classic");
        for line in ["output = openglnb", "scaler = normal2x forced", "frameskip = 2", "fullresolution = 1280x960",
                     "windowresolution = 800x600", "fulldouble = true", "aspect = true"] {
            assert!(c.contains(line), "fehlt: {line}\n{c}");
        }
        assert!(!c.contains("shader"));
    }

    #[test]
    fn anzeige_staging() {
        let g = game(serde_json::json!({"output": "texture", "scaler": "hq2x", "shader": "sharp",
            "integer_scaling": "off", "fulldouble": true, "windowresolution": "large"}));
        let c = build_conf(&g, "play", "staging");
        for line in ["output = texture", "shader = sharp", "glshader = sharp", "integer_scaling = off",
                     "windowresolution = large", "aspect = on"] {
            assert!(c.contains(line), "fehlt: {line}\n{c}");
        }
        assert!(!c.contains("scaler =") && !c.contains("fulldouble"));
    }

    #[test]
    fn standard_schreibt_nichts() {
        let c = build_conf(&game(serde_json::json!({})), "play", "classic");
        for key in ["output", "scaler", "frameskip", "fullresolution", "windowresolution", "fulldouble"] {
            assert!(!c.contains(&format!("{key} =")), "{key} sollte fehlen");
        }
    }

    #[test]
    fn weitere_einstellungen_und_laufwerke() {
        let g = game(serde_json::json!({
            "opts": {"sblaster.irq": "5", "sblaster.dma": "1", "joystick.joysticktype": "none", "dos.keyboardlayout": "gr", "ipx.ipx": "true"},
            "mounts": [{"drive": "d", "kind": "iso", "path": "C:\\CD\\game.iso"}, {"drive": "A", "kind": "floppy", "path": "C:\\DISK", "label": "DISK1"}],
            "exe_params": "-nosound", "loadfix": true, "loadfix_kb": 32}));
        let c = build_conf(&g, "play", "classic");
        for line in ["[sblaster]\ndma = 1\nirq = 5", "[joystick]\njoysticktype = none", "[dos]\nkeyboardlayout = gr",
                     "imgmount D \"C:\\CD\\game.iso\" -t iso", "mount A \"C:\\DISK\" -t floppy -label DISK1",
                     "loadfix -32 GAME.EXE -nosound", "[ipx]\nipx = true"] {
            assert!(c.contains(line), "fehlt: {line}\n{c}");
        }
    }

    #[test]
    fn ungueltige_einstellungen() {
        let mut g = Game { name: "X".into(), ..Default::default() };
        for bad in [serde_json::json!({"opts": {"autoexec.x": "1"}}), serde_json::json!({"opts": {"sb laster.irq": "5"}}),
                    serde_json::json!({"mounts": [{"drive": "C", "path": "x"}]})] {
            assert!(apply_patch(&mut g, bad.as_object().unwrap()).is_err(), "{bad}");
        }
        // Zeilenumbrüche in Werten werden entfernt, nichts kann eingeschleust werden
        let mut g = Game { name: "X".into(), ..Default::default() };
        apply_patch(&mut g, serde_json::json!({"opts": {"dos.xms": "true\n[autoexec]\ndel"}}).as_object().unwrap()).unwrap();
        assert!(!build_conf(&g, "play", "classic").contains("\n[autoexec]\ndel"));
    }

    #[test]
    fn keine_einschleusung() {
        let mut g = Game { name: "X".into(), ..Default::default() };
        let bad = serde_json::json!({"output": "opengl\n[autoexec]\ndel *.*"});
        assert!(apply_patch(&mut g, bad.as_object().unwrap()).is_err());
    }
}
