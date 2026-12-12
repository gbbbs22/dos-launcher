//! Spiel-Overlay: Während ein Spiel läuft, öffnet *Select + Start* (bzw. die Guide-/PS-Taste) am Gamepad
//! oder *Strg + Alt + Leertaste* ein Fenster über DOSBox – mit Bildschirmtastatur, Schnelltasten,
//! Handbuch und Schnellaktionen. Gewählte Tasten werden danach an das DOSBox-Fenster geschickt.
//!
//! Das Gamepad wird im Hintergrund gelesen (gilrs), damit es auch funktioniert, während DOSBox den
//! Fokus hat. Solange das Overlay offen ist, werden die Gamepad-Eingaben an das Overlay weitergereicht.

use serde::Deserialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

pub const LABEL: &str = "overlay";

/// Welches Spiel das Overlay gerade bedient
pub static CURRENT: Mutex<Option<(String, u32)>> = Mutex::new(None);
static VISIBLE: AtomicBool = AtomicBool::new(false);
pub static ENABLED: AtomicBool = AtomicBool::new(true);

// ---------------------------------------------------------------------------
// Overlay ein-/ausblenden
// ---------------------------------------------------------------------------
pub fn is_visible() -> bool {
    VISIBLE.load(Ordering::SeqCst)
}

/// Öffnet das Overlay für das zuletzt gestartete laufende Spiel
pub fn open(app: &AppHandle) {
    if !ENABLED.load(Ordering::SeqCst) || is_visible() {
        return;
    }
    let Some(st) = app.try_state::<crate::AppState>() else { return };
    // Laufendes Spiel finden (das zuletzt gestartete)
    let running = crate::dosbox::running_ids(&st.running);
    let Some(id) = running.last().cloned() else { return };
    let pid = st.running.lock().ok().and_then(|m| m.get(&id).and_then(|c| c.lock().ok().map(|c| c.id()))).unwrap_or(0);
    *CURRENT.lock().unwrap_or_else(|e| e.into_inner()) = Some((id.clone(), pid));
    let Some(win) = app.get_webview_window(LABEL) else { return };
    if let Ok(Some(m)) = win.primary_monitor() {
        let _ = win.set_position(*m.position());
        let _ = win.set_size(*m.size());
    }
    VISIBLE.store(true, Ordering::SeqCst);
    let _ = win.show();
    let _ = win.set_always_on_top(true);
    let _ = win.set_focus();
    let _ = app.emit_to(LABEL, "overlay-open", id);
}

/// Schließt das Overlay und gibt den Fokus an DOSBox zurück
pub fn close(app: &AppHandle) {
    // Erst das Spiel nach vorn holen, dann das Overlay ausblenden – sonst landet der Fokus
    // kurz woanders und DOSBox im Vollbild bleibt minimiert.
    if let Some((_, pid)) = CURRENT.lock().unwrap_or_else(|e| e.into_inner()).clone() {
        focus_process(pid);
    }
    if let Some(win) = app.get_webview_window(LABEL) {
        let _ = win.hide();
    }
    VISIBLE.store(false, Ordering::SeqCst);
    if let Some((_, pid)) = CURRENT.lock().unwrap_or_else(|e| e.into_inner()).clone() {
        focus_process(pid);
    }
}

pub fn toggle(app: &AppHandle) {
    if is_visible() {
        close(app)
    } else {
        open(app)
    }
}

// ---------------------------------------------------------------------------
// Tastenkombination Strg+Alt+Leertaste (nur registriert, solange ein Spiel läuft)
// ---------------------------------------------------------------------------
pub fn shortcut() -> tauri_plugin_global_shortcut::Shortcut {
    use tauri_plugin_global_shortcut::{Code, Modifiers, Shortcut};
    Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::Space)
}

pub fn sync_shortcut(app: &AppHandle) {
    use tauri_plugin_global_shortcut::GlobalShortcutExt;
    let Some(st) = app.try_state::<crate::AppState>() else { return };
    let any = !crate::dosbox::running_ids(&st.running).is_empty() && ENABLED.load(Ordering::SeqCst);
    let gs = app.global_shortcut();
    let registered = gs.is_registered(shortcut());
    if any && !registered {
        let _ = gs.register(shortcut());
    } else if !any && registered {
        let _ = gs.unregister(shortcut());
        if is_visible() {
            close(app);
        }
    }
}

// ---------------------------------------------------------------------------
// Gamepad im Hintergrund
// ---------------------------------------------------------------------------
pub fn start_gamepad(app: AppHandle) {
    thread::spawn(move || {
        let Ok(mut gilrs) = gilrs::Gilrs::new() else { return };
        let mut last_toggle = Instant::now() - Duration::from_secs(5);
        // Stick als Richtungstasten (mit Wiederholung)
        let mut stick: Option<(&'static str, Instant)> = None;
        loop {
            while let Some(gilrs::Event { id, event, .. }) = gilrs.next_event() {
                use gilrs::{Axis, Button, EventType};
                match event {
                    EventType::ButtonPressed(b, _) => {
                        let pad = gilrs.gamepad(id);
                        let combo = (b == Button::Start && pad.is_pressed(Button::Select))
                            || (b == Button::Select && pad.is_pressed(Button::Start))
                            || b == Button::Mode;
                        if combo && last_toggle.elapsed() > Duration::from_millis(600) {
                            last_toggle = Instant::now();
                            let a = app.clone();
                            let _ = app.run_on_main_thread(move || toggle(&a));
                            continue;
                        }
                        if is_visible() {
                            let name = match b {
                                Button::South => "a",
                                Button::East => "b",
                                Button::West => "x",
                                Button::North => "y",
                                Button::LeftTrigger => "lb",
                                Button::RightTrigger => "rb",
                                Button::DPadUp => "up",
                                Button::DPadDown => "down",
                                Button::DPadLeft => "left",
                                Button::DPadRight => "right",
                                Button::Start => "start",
                                _ => "",
                            };
                            if !name.is_empty() {
                                let _ = app.emit_to(LABEL, "pad", name);
                            }
                        }
                    }
                    EventType::AxisChanged(axis, v, _) if is_visible() => {
                        let dir = match axis {
                            Axis::LeftStickX if v > 0.6 => Some("right"),
                            Axis::LeftStickX if v < -0.6 => Some("left"),
                            Axis::LeftStickY if v > 0.6 => Some("up"),
                            Axis::LeftStickY if v < -0.6 => Some("down"),
                            Axis::LeftStickX | Axis::LeftStickY => None,
                            _ => continue,
                        };
                        match (dir, stick) {
                            (Some(d), Some((cur, _))) if d == cur => {}
                            (Some(d), _) => {
                                let _ = app.emit_to(LABEL, "pad", d);
                                stick = Some((d, Instant::now() + Duration::from_millis(400)));
                            }
                            (None, _) => stick = None,
                        }
                    }
                    _ => {}
                }
            }
            if let Some((d, at)) = stick {
                if is_visible() && Instant::now() > at {
                    let _ = app.emit_to(LABEL, "pad", d);
                    stick = Some((d, Instant::now() + Duration::from_millis(120)));
                }
            }
            thread::sleep(Duration::from_millis(12));
        }
    });
}

// ---------------------------------------------------------------------------
// Tasten an DOSBox senden
// ---------------------------------------------------------------------------
#[derive(Deserialize, Debug, Clone)]
pub struct Stroke {
    /// Taste nach US-Tastaturbelegung, z. B. „a“, „1“, „F5“, „Enter“, „Up“
    pub key: String,
    #[serde(default)]
    pub shift: bool,
    #[serde(default)]
    pub ctrl: bool,
    #[serde(default)]
    pub alt: bool,
}

/// Scancode (Set 1) und ob es eine „erweiterte“ Taste ist
pub fn scancode(key: &str) -> Option<(u16, bool)> {
    let k = key.to_lowercase();
    let simple: &[(&str, u16)] = &[
        ("esc", 0x01), ("1", 0x02), ("2", 0x03), ("3", 0x04), ("4", 0x05), ("5", 0x06), ("6", 0x07), ("7", 0x08),
        ("8", 0x09), ("9", 0x0A), ("0", 0x0B), ("-", 0x0C), ("=", 0x0D), ("backspace", 0x0E), ("tab", 0x0F),
        ("q", 0x10), ("w", 0x11), ("e", 0x12), ("r", 0x13), ("t", 0x14), ("y", 0x15), ("u", 0x16), ("i", 0x17),
        ("o", 0x18), ("p", 0x19), ("[", 0x1A), ("]", 0x1B), ("enter", 0x1C), ("ctrl", 0x1D), ("a", 0x1E),
        ("s", 0x1F), ("d", 0x20), ("f", 0x21), ("g", 0x22), ("h", 0x23), ("j", 0x24), ("k", 0x25), ("l", 0x26),
        (";", 0x27), ("'", 0x28), ("`", 0x29), ("shift", 0x2A), ("\\", 0x2B), ("z", 0x2C), ("x", 0x2D),
        ("c", 0x2E), ("v", 0x2F), ("b", 0x30), ("n", 0x31), ("m", 0x32), (",", 0x33), (".", 0x34), ("/", 0x35),
        ("alt", 0x38), ("space", 0x39), ("capslock", 0x3A), ("f1", 0x3B), ("f2", 0x3C), ("f3", 0x3D),
        ("f4", 0x3E), ("f5", 0x3F), ("f6", 0x40), ("f7", 0x41), ("f8", 0x42), ("f9", 0x43), ("f10", 0x44),
        ("f11", 0x57), ("f12", 0x58), ("<", 0x56),
    ];
    let extended: &[(&str, u16)] = &[
        ("up", 0x48), ("left", 0x4B), ("right", 0x4D), ("down", 0x50), ("home", 0x47), ("end", 0x4F),
        ("pageup", 0x49), ("pagedown", 0x51), ("insert", 0x52), ("delete", 0x53),
    ];
    simple.iter().find(|(n, _)| *n == k).map(|(_, c)| (*c, false)).or_else(|| extended.iter().find(|(n, _)| *n == k).map(|(_, c)| (*c, true)))
}

/// Schließt das Overlay, holt DOSBox nach vorne und tippt die Tasten
pub fn send(app: &AppHandle, strokes: Vec<Stroke>) -> Result<(), String> {
    for s in &strokes {
        if scancode(&s.key).is_none() {
            return Err(format!("Unbekannte Taste: {}", s.key));
        }
    }
    close(app);
    if strokes.is_empty() {
        return Ok(());
    }
    thread::spawn(move || {
        thread::sleep(Duration::from_millis(250)); // DOSBox Zeit geben, den Fokus zu übernehmen
        for s in strokes {
            press(&s);
            thread::sleep(Duration::from_millis(45));
        }
    });
    Ok(())
}

#[cfg(windows)]
mod win {
    use windows_sys::Win32::Foundation::{BOOL, HWND, LPARAM};
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, KEYEVENTF_SCANCODE,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        BringWindowToTop, EnumWindows, GetForegroundWindow, GetWindowThreadProcessId, IsIconic, IsWindowVisible,
        SetForegroundWindow, ShowWindow, SW_RESTORE,
    };
    use windows_sys::Win32::System::Threading::{AttachThreadInput, GetCurrentThreadId};

    pub fn key(scan: u16, extended: bool, up: bool) {
        let mut flags = KEYEVENTF_SCANCODE;
        if extended {
            flags |= KEYEVENTF_EXTENDEDKEY;
        }
        if up {
            flags |= KEYEVENTF_KEYUP;
        }
        let input = INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: 0, wScan: scan, dwFlags: flags, time: 0, dwExtraInfo: 0 } },
        };
        unsafe {
            SendInput(1, &input, std::mem::size_of::<INPUT>() as i32);
        }
    }

    struct Search {
        pid: u32,
        found: HWND,
    }

    unsafe extern "system" fn each(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let s = &mut *(lparam as *mut Search);
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, &mut pid);
        if pid == s.pid && IsWindowVisible(hwnd) != 0 {
            s.found = hwnd;
            return 0; // gefunden – Suche beenden
        }
        1
    }

    pub fn focus(pid: u32) {
        let mut s = Search { pid, found: std::ptr::null_mut() };
        unsafe {
            EnumWindows(Some(each), &mut s as *mut Search as LPARAM);
            if !s.found.is_null() {
                if IsIconic(s.found) != 0 {
                    ShowWindow(s.found, SW_RESTORE);
                }
                // Windows erlaubt den Fokuswechsel nur dem Vordergrund-Thread: kurz anhängen
                let me = GetCurrentThreadId();
                let fg = GetWindowThreadProcessId(GetForegroundWindow(), std::ptr::null_mut());
                let attached = fg != 0 && fg != me && AttachThreadInput(me, fg, 1) != 0;
                BringWindowToTop(s.found);
                SetForegroundWindow(s.found);
                if attached {
                    AttachThreadInput(me, fg, 0);
                }
            }
        }
    }
}

#[cfg(windows)]
fn press(s: &Stroke) {
    let Some((scan, ext)) = scancode(&s.key) else { return };
    let mods: Vec<u16> = [(s.ctrl, 0x1D), (s.alt, 0x38), (s.shift, 0x2A)].iter().filter(|(on, _)| *on).map(|(_, c)| *c).collect();
    for m in &mods {
        win::key(*m, false, false);
        thread::sleep(Duration::from_millis(15));
    }
    win::key(scan, ext, false);
    thread::sleep(Duration::from_millis(40)); // DOS-Spiele fragen die Tastatur teils nur selten ab
    win::key(scan, ext, true);
    for m in mods.iter().rev() {
        thread::sleep(Duration::from_millis(15));
        win::key(*m, false, true);
    }
}

#[cfg(windows)]
pub fn focus_process(pid: u32) {
    if pid != 0 {
        win::focus(pid);
    }
}

// Unter Linux/macOS: Tasten über xdotool, falls vorhanden
#[cfg(not(windows))]
fn press(s: &Stroke) {
    let name = match s.key.to_lowercase().as_str() {
        "esc" => "Escape".to_string(),
        "enter" => "Return".into(),
        "space" => "space".into(),
        "backspace" => "BackSpace".into(),
        "tab" => "Tab".into(),
        "pageup" => "Prior".into(),
        "pagedown" => "Next".into(),
        "up" | "down" | "left" | "right" | "home" | "end" | "insert" | "delete" => {
            let k = s.key.to_lowercase();
            k[..1].to_uppercase() + &k[1..]
        }
        k if k.starts_with('f') && k.len() > 1 && k[1..].chars().all(|c| c.is_ascii_digit()) => k.to_uppercase(),
        "-" => "minus".into(),
        "." => "period".into(),
        "," => "comma".into(),
        "/" => "slash".into(),
        k => k.to_string(),
    };
    let mut combo = String::new();
    if s.ctrl {
        combo.push_str("ctrl+");
    }
    if s.alt {
        combo.push_str("alt+");
    }
    if s.shift {
        combo.push_str("shift+");
    }
    combo.push_str(&name);
    let _ = std::process::Command::new("xdotool").args(["key", "--delay", "40", &combo]).status();
}

#[cfg(not(windows))]
pub fn focus_process(_pid: u32) {}

#[cfg(test)]
mod tests {
    #[test]
    fn scancodes() {
        assert_eq!(super::scancode("a"), Some((0x1E, false)));
        assert_eq!(super::scancode("F12"), Some((0x58, false)));
        assert_eq!(super::scancode("Up"), Some((0x48, true)));
        assert_eq!(super::scancode("enter"), Some((0x1C, false)));
        assert!(super::scancode("unbekannt").is_none());
    }
}
