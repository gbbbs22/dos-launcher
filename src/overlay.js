'use strict';
/* Spiel-Overlay: Bildschirmtastatur, Schnelltasten, Handbuch, Aktionen – steuerbar mit Gamepad und Tastatur. */

const { invoke } = window.__TAURI__.core;
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const IS_WINDOWS = navigator.userAgent.includes('Windows');
const shotUrl = (id, name) => (IS_WINDOWS ? 'http://shot.localhost/' : 'shot://localhost/') + encodeURIComponent(id) + '/' + encodeURIComponent(name);

const TABS = ['Tastatur', 'Tasten', 'Handbuch', 'Aktionen', 'Notizen'];
const ov = { data: null, tab: 0, text: '', shift: false, layout: 'de', viewer: -1, zoom: false, stopArmed: false };

/* ---------------------------------------------------------------- Tastaturbelegung */
// Tasten werden nach ihrer Position auf einer US-Tastatur geschickt. Bei deutscher DOS-Belegung
// liegt z. B. „z“ auf der Position von „y“ – das wird hier umgerechnet.
const LAYOUTS = {
  de: { rows: ['1234567890ß', 'qwertzuiopü', 'asdfghjklöä', 'yxcvbnm,.-'], map: { z: 'y', y: 'z', 'ß': '-', 'ü': '[', 'ö': ';', 'ä': "'", '-': '/' }, shifted: { '_': ['/', true], '!': ['1', true], '?': ['-', true], ':': ['.', true] } },
  us: { rows: ['1234567890-', 'qwertyuiop', 'asdfghjkl', 'zxcvbnm,.'], map: {}, shifted: { '_': ['-', true], '!': ['1', true], '?': ['/', true], ':': [';', true] } },
};
function charStroke(ch) {
  const L = LAYOUTS[ov.layout];
  if (ch === ' ') return { key: 'space' };
  if (L.shifted[ch]) return { key: L.shifted[ch][0], shift: L.shifted[ch][1] };
  const lower = ch.toLowerCase();
  const upper = ch !== lower;
  const key = L.map[lower] ?? lower;
  return { key, shift: upper };
}

/* ---------------------------------------------------------------- Senden */
async function send(strokes) {
  try { await invoke('overlay_send', { strokes }); } catch (e) { toast(String(e)); }
}
const K = (key, label = key, mods = {}) => ({ key, label, ...mods });

/* ---------------------------------------------------------------- Darstellung */
function render() {
  const d = ov.data;
  if (!d) return;
  $('#gName').textContent = d.game.name;
  $('#tabs').innerHTML = TABS.map((t, i) => `<span class="tab${i === ov.tab ? ' on' : ''}" data-tab="${i}">${t}</span>`).join('');
  $$('[data-tab]').forEach((t) => (t.onclick = () => switchTab(+t.dataset.tab)));
  const c = $('#content');
  const foot = $('#foot');
  const classic = d.variant !== 'staging';

  if (ov.tab === 0) {
    const L = LAYOUTS[ov.layout];
    const key = (ch) => {
      const show = ov.shift ? ch.toUpperCase() : ch;
      return `<button class="key" data-nav data-ch="${esc(ch)}">${esc(show)}</button>`;
    };
    c.innerHTML = `
      <div class="textline"><span class="txt">${esc(ov.text)}<span class="cur"></span></span><span class="layout">Belegung: ${ov.layout === 'de' ? 'Deutsch' : 'US'}</span></div>
      <div class="kbd">
        ${L.rows.map((r) => `<div class="row">${[...r].map(key).join('')}</div>`).join('')}
        <div class="row">
          <button class="key wide${ov.shift ? ' on' : ''}" data-nav data-do="shift">⇧ Groß</button>
          <button class="key xwide" data-nav data-ch=" ">Leertaste</button>
          <button class="key wide" data-nav data-do="bs">⌫ Löschen</button>
          <button class="key wide" data-nav data-do="layout">${ov.layout === 'de' ? 'DE → US' : 'US → DE'}</button>
        </div>
        <div class="row">
          <button class="key wide" data-nav data-do="send">Tippen</button>
          <button class="key wide primary" data-nav data-do="sendenter">Tippen + Enter</button>
          <button class="key wide" data-nav data-do="clear">Alles löschen</button>
        </div>
      </div>`;
    foot.innerHTML = `<span><b class="pad a">A</b> Taste</span><span><b class="pad x">X</b> Löschen</span><span><b class="pad y">Y</b> Groß</span><span><b class="pad st">Start</b> Tippen + Enter</span><span>Der Text wird ins Spiel getippt, sobald das Overlay schließt.</span>`;
  } else if (ov.tab === 1) {
    const lc = (ch) => charStroke(ch);
    const groups = [
      ['Häufig', [K('esc', 'Esc'), K('enter', 'Enter'), K('space', 'Leertaste'), { ...lc('j'), label: 'J' }, { ...lc('n'), label: 'N' }, { ...lc('y'), label: 'Y' }, K('tab', 'Tab'), K('backspace', '⌫')]],
      ['Funktionstasten', Array.from({ length: 12 }, (_, i) => K('F' + (i + 1), 'F' + (i + 1)))],
      ['Pfeile & Navigation', [K('up', '↑'), K('down', '↓'), K('left', '←'), K('right', '→'), K('pageup', 'Bild ↑'), K('pagedown', 'Bild ↓'), K('home', 'Pos1'), K('end', 'Ende'), K('insert', 'Einfg'), K('delete', 'Entf')]],
      ['Ziffern', '1234567890'.split('').map((n) => K(n, n))],
      ['Kombinationen', [K('x', 'Alt+X', { alt: true }), K('q', 'Alt+Q', { alt: true }), { ...lc('q'), ctrl: true, label: 'Strg+Q' }, { ...lc('c'), ctrl: true, label: 'Strg+C' }, { ...lc('s'), ctrl: true, label: 'Strg+S' }, K('enter', 'Alt+Enter', { alt: true })]],
    ];
    ov.quick = groups.flatMap((g) => g[1]);
    let n = 0;
    c.innerHTML = `<div class="groups">${groups.map(([title, keys]) => `<div class="group"><h3>${title}</h3><div class="keys">${keys.map((k) => `<button class="key" data-nav data-quick="${n++}">${esc(k.label)}</button>`).join('')}</div></div>`).join('')}</div>`;
    foot.innerHTML = `<span><b class="pad a">A</b> Taste ins Spiel schicken</span><span>Alt+Enter schaltet DOSBox zwischen Fenster und Vollbild um.</span>`;
  } else if (ov.tab === 2) {
    const pages = d.manual || [];
    if (!pages.length) {
      c.innerHTML = '<div class="empty">Für dieses Spiel gibt es keine Handbuch-Seiten.<br>Lege Scans (z. B. „Manual 01.jpg“) in den Bilderordner des Spiels – dann erscheinen sie hier.</div>';
    } else if (ov.viewer >= 0) {
      c.innerHTML = `<div class="viewer${ov.zoom ? ' zoom' : ''}" id="viewer" data-nav><img src="${shotUrl(d.game.id, pages[ov.viewer])}"></div>`;
    } else {
      c.innerHTML = `<div class="thumbs">${pages.map((p, i) => `<div class="thumb" data-nav data-page="${i}"><img src="${shotUrl(d.game.id, p)}" loading="lazy"><span>${esc(p)}</span></div>`).join('')}</div>`;
    }
    foot.innerHTML = ov.viewer >= 0
      ? `<span>Seite ${ov.viewer + 1}/${pages.length}</span><span><b class="pad lb">←</b><b class="pad rb">→</b> blättern${ov.zoom ? ' / verschieben' : ''}</span><span><b class="pad a">A</b> ${ov.zoom ? 'Ganze Seite' : 'Vergrößern'}</span><span><b class="pad b">B</b> Übersicht</span>`
      : `<span><b class="pad a">A</b> Seite öffnen</span><span>Ideal für Kopierschutz-Abfragen („Welches Wort steht auf Seite 12?“)</span>`;
  } else if (ov.tab === 3) {
    const acts = [
      ['back', '▶ Weiterspielen', 'Overlay schließen'],
      ['save', '⏳ Jetzt sichern', 'Spielstände in der Zeitmaschine sichern'],
      ['fullscreen', '⛶ Vollbild / Fenster', 'Alt+Enter an DOSBox'],
      ...(classic ? [['faster', '⏩ Schneller', 'Mehr CPU-Zyklen (Strg+F12)'], ['slower', '⏪ Langsamer', 'Weniger CPU-Zyklen (Strg+F11)'], ['shot', '📷 Screenshot', 'Bild in den Bilderordner (Strg+F5)']] : []),
      ['stop', ov.stopArmed ? '■ Wirklich beenden?' : '■ Spiel beenden', ov.stopArmed ? 'Noch einmal drücken zum Beenden' : 'DOSBox schließen – nicht gespeicherter Fortschritt geht verloren'],
    ];
    c.innerHTML = `<div class="actions">${acts.map(([a, t, s]) => `<div class="action${a === 'stop' ? ' danger' : ''}" data-nav data-act="${a}"><b>${t}</b><span>${s}</span></div>`).join('')}</div>`;
    foot.innerHTML = `<span><b class="pad a">A</b> Ausführen</span>`;
  } else {
    const g = d.game;
    const custom = Object.entries(g.custom || {});
    c.innerHTML = `<div class="notes" data-nav id="notes">
      ${g.notes ? `<h3>Deine Notizen</h3><p>${esc(g.notes)}</p>` : ''}
      ${custom.length ? `<h3>Eigene Felder</h3><dl>${custom.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>` : ''}
      ${g.description ? `<h3>Beschreibung</h3><p>${esc(g.description)}</p>` : ''}
      ${!g.notes && !custom.length && !g.description ? '<div class="empty">Keine Notizen. Im Launcher unter „Bearbeiten → Infos“ kannst du Notizen, Cheats oder Codes eintragen.</div>' : ''}
    </div>`;
    foot.innerHTML = `<span><b class="pad lb">↑</b><b class="pad rb">↓</b> blättern</span>`;
  }
  wire();
  focusFirst();
}

function wire() {
  $$('[data-ch]').forEach((b) => (b.onclick = () => { const ch = b.dataset.ch; ov.text += ov.shift ? ch.toUpperCase() : ch; if (ov.shift) { ov.shift = false; rerender(b); } else updateText(); }));
  $$('[data-do]').forEach((b) => (b.onclick = () => doKey(b.dataset.do, b)));
  $$('[data-quick]').forEach((b) => (b.onclick = () => { const k = ov.quick[+b.dataset.quick]; send([{ key: k.key, shift: !!k.shift, ctrl: !!k.ctrl, alt: !!k.alt }]); }));
  $$('[data-page]').forEach((b) => (b.onclick = () => { ov.viewer = +b.dataset.page; ov.zoom = false; render(); }));
  $$('[data-act]').forEach((b) => (b.onclick = () => action(b.dataset.act)));
  const v = $('#viewer');
  if (v) v.onclick = () => { ov.zoom = !ov.zoom; render(); };
}

function updateText() { const t = $('.txt'); if (t) t.innerHTML = `${esc(ov.text)}<span class="cur"></span>`; }
// Neu zeichnen, aber den Fokus auf derselben Taste behalten
function rerender(btn) {
  const sel = btn?.dataset.ch !== undefined ? `[data-ch="${CSS.escape(btn.dataset.ch)}"]` : btn?.dataset.do ? `[data-do="${btn.dataset.do}"]` : null;
  render();
  if (sel) { const el = $(sel); if (el) setFocus(el); }
}
function doKey(what, btn) {
  if (what === 'shift') { ov.shift = !ov.shift; rerender(btn); return; }
  if (what === 'bs') { ov.text = ov.text.slice(0, -1); updateText(); return; }
  if (what === 'clear') { ov.text = ''; updateText(); return; }
  if (what === 'layout') { ov.layout = ov.layout === 'de' ? 'us' : 'de'; try { localStorage.setItem('ovLayout', ov.layout); } catch { /* egal */ } rerender(btn); return; }
  if (what === 'send' || what === 'sendenter') {
    const strokes = [...ov.text].map(charStroke);
    if (what === 'sendenter') strokes.push({ key: 'enter' });
    ov.text = '';
    send(strokes);
  }
}
async function action(a) {
  const classicKeys = { faster: { key: 'F12', ctrl: true }, slower: { key: 'F11', ctrl: true }, shot: { key: 'F5', ctrl: true }, fullscreen: { key: 'enter', alt: true } };
  if (a === 'back') return invoke('overlay_close');
  if (classicKeys[a]) return send([classicKeys[a]]);
  if (a === 'stop') {
    if (!ov.stopArmed) { ov.stopArmed = true; render(); setFocus($('[data-act="stop"]')); return; }
    ov.stopArmed = false;
  }
  try { const msg = await invoke('overlay_action', { action: a }); if (a !== 'stop') toast(msg); } catch (e) { toast(String(e)); }
}

/* ---------------------------------------------------------------- Fokus & Navigation */
let focused = null;
function setFocus(el) {
  if (focused) focused.classList.remove('focus');
  focused = el;
  if (el) { el.classList.add('focus'); el.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }
}
function focusFirst() {
  const first = $('#content [data-nav]');
  setFocus(ov.tab === 0 ? ($('[data-do="sendenter"]') && ov.text ? $('[data-ch="q"]') || first : $('[data-ch="q"]') || first) : first);
}
function move(dir) {
  // Im Handbuch: blättern bzw. vergrößerte Seite verschieben
  if (ov.tab === 2 && ov.viewer >= 0) {
    const v = $('#viewer');
    if (ov.zoom) { const st = { up: [0, -120], down: [0, 120], left: [-120, 0], right: [120, 0] }[dir]; v.scrollBy(st[0], st[1]); return; }
    if (dir === 'left' || dir === 'right') { const n = ov.data.manual.length; ov.viewer = (ov.viewer + (dir === 'right' ? 1 : n - 1)) % n; render(); }
    return;
  }
  if (ov.tab === 4) { $('#notes')?.scrollBy(0, dir === 'down' ? 140 : dir === 'up' ? -140 : 0); return; }
  const items = $$('#content [data-nav]');
  if (!focused || !items.includes(focused)) return setFocus(items[0]);
  const r = focused.getBoundingClientRect();
  const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
  let best = null, bestScore = Infinity;
  for (const el of items) {
    if (el === focused) continue;
    const q = el.getBoundingClientRect();
    const x = q.left + q.width / 2, y = q.top + q.height / 2;
    const dx = x - cx, dy = y - cy;
    const ok = { left: dx < -4, right: dx > 4, up: dy < -4, down: dy > 4 }[dir];
    if (!ok) continue;
    const primary = dir === 'left' || dir === 'right' ? Math.abs(dx) : Math.abs(dy);
    const secondary = dir === 'left' || dir === 'right' ? Math.abs(dy) : Math.abs(dx);
    const score = primary + secondary * 2.5;
    if (score < bestScore) { bestScore = score; best = el; }
  }
  if (best) setFocus(best);
}
function switchTab(i) {
  ov.tab = (i + TABS.length) % TABS.length;
  ov.viewer = -1; ov.zoom = false; ov.stopArmed = false;
  render();
}
function back() {
  if (ov.tab === 2 && ov.viewer >= 0) { ov.viewer = -1; ov.zoom = false; render(); return; }
  invoke('overlay_close');
}
function input(btn) {
  switch (btn) {
    case 'up': case 'down': case 'left': case 'right': move(btn); break;
    case 'a': if (focused) focused.click(); break;
    case 'b': back(); break;
    case 'lb': switchTab(ov.tab - 1); break;
    case 'rb': switchTab(ov.tab + 1); break;
    case 'x': if (ov.tab === 0) doKey('bs'); break;
    case 'y': if (ov.tab === 0) doKey('shift', $('[data-do="shift"]')); break;
    case 'start': if (ov.tab === 0) doKey('sendenter'); break;
  }
}

/* ---------------------------------------------------------------- Ereignisse */
window.__TAURI__.event.listen('pad', (e) => input(e.payload));
window.__TAURI__.event.listen('overlay-open', () => load());
document.addEventListener('keydown', (e) => {
  // Mit echter Tastatur direkt in das Textfeld tippen
  if (ov.tab === 0 && e.key.length === 1 && !e.ctrlKey && !e.altKey) { ov.text += e.key; updateText(); e.preventDefault(); return; }
  const map = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', Enter: 'a', Escape: 'b', PageUp: 'lb', PageDown: 'rb' };
  if (e.key === 'Backspace' && ov.tab === 0) { doKey('bs'); e.preventDefault(); return; }
  if (e.key === 'Tab') { switchTab(ov.tab + (e.shiftKey ? -1 : 1)); e.preventDefault(); return; }
  if (map[e.key]) { e.preventDefault(); input(map[e.key]); }
});

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.add('hidden'), 2600);
}

async function load() {
  try {
    const d = await invoke('overlay_state');
    if (!d) return;
    const prevGame = ov.data?.game?.id;
    ov.data = d;
    // Belegung: aus den Spiel-Einstellungen, sonst zuletzt gewählt, sonst nach Systemsprache
    const lay = (d.layout || '').toLowerCase();
    let saved = null;
    try { saved = localStorage.getItem('ovLayout'); } catch { /* egal */ }
    ov.layout = lay.startsWith('gr') || lay.startsWith('de') ? 'de' : lay.startsWith('us') ? 'us' : saved || (navigator.language.startsWith('de') ? 'de' : 'us');
    if (prevGame !== d.game.id) { ov.text = ''; ov.tab = 0; }
    ov.viewer = -1; ov.stopArmed = false;
    render();
  } catch (e) { toast(String(e)); }
}
load();
