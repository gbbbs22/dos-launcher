'use strict';
/* DOS-Launcher – Oberfläche */

const IS_WINDOWS = navigator.userAgent.includes('Windows');
const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const state = {
  games: [], settings: null, status: { running: [], dosbox_ok: true, scrapers: [] },
  search: '', filter: 'all', genre: '', sort: 'name', openDetail: null,
};

/* ---------------------------------------------------------------- Backend (Tauri) */
const { invoke } = window.__TAURI__.core;

// Übersetzt die bisherigen REST-artigen Aufrufe auf die Rust-Befehle in src-tauri/src/lib.rs.
const ROUTES = [
  ['GET', /^\/games$/, () => ['list_games']],
  ['POST', /^\/games$/, (m, b) => ['create_game', { data: b }]],
  ['PUT', /^\/games\/([\w-]+)$/, (m, b) => ['update_game', { id: m[1], data: b }]],
  ['DELETE', /^\/games\/([\w-]+)$/, (m) => ['delete_game', { id: m[1] }]],
  ['POST', /^\/games\/([\w-]+)\/launch$/, (m, b) => ['launch_game', { id: m[1], mode: b.mode }, (name) => ({ dosbox: name })]],
  ['POST', /^\/games\/([\w-]+)\/stop$/, (m) => ['stop_game', { id: m[1] }]],
  ['POST', /^\/games\/([\w-]+)\/open-folder$/, (m) => ['open_game_folder', { id: m[1] }]],
  ['POST', /^\/games\/([\w-]+)\/cover$/, (m, b) => ['set_cover', { id: m[1], body: b }]],
  ['DELETE', /^\/games\/([\w-]+)\/cover$/, (m) => ['remove_cover', { id: m[1] }]],
  ['GET', /^\/games\/([\w-]+)\/conf\?mode=(\w+)$/, (m) => ['get_conf', { id: m[1], mode: m[2] }, (conf) => ({ conf })]],
  ['GET', /^\/settings$/, () => ['get_settings']],
  ['PUT', /^\/settings$/, (m, b) => ['save_settings', { data: b }]],
  ['POST', /^\/detect$/, () => ['detect_installs', {}, (installs) => ({ installs })]],
  ['GET', /^\/status$/, () => ['get_status']],
  ['POST', /^\/pick$/, (m, b) => ['pick', { kind: b.kind, start: b.start || '' }, (path) => ({ path })]],
  ['POST', /^\/scan$/, (m, b) => ['scan_folder', { folder: b.folder }, (added) => ({ added })]],
  ['POST', /^\/scrape\/search$/, (m, b) => ['scrape_search', { source: b.source, query: b.query }, (results) => ({ results })]],
  ['POST', /^\/scrape\/details$/, (m, b) => ['scrape_details', { source: b.source, gameref: b.ref }]],
];

async function api(method, path, body = {}) {
  for (const [meth, re, fn] of ROUTES) {
    const m = method === meth && path.match(re);
    if (!m) continue;
    const [cmd, args = {}, wrap = (x) => x] = fn(m, body);
    try {
      return wrap(await invoke(cmd, args));
    } catch (e) {
      throw new Error(typeof e === 'string' ? e : (e?.message || String(e)));
    }
  }
  throw new Error('Unbekannter Aufruf: ' + method + ' ' + path);
}

const coverUrl = (name) => (IS_WINDOWS ? 'http://cover.localhost/' : 'cover://localhost/') + encodeURIComponent(name);
const openExternal = (url) => invoke('open_url', { url }).catch((e) => toast(String(e), 'error'));

function toast(msg, kind = 'info') {
  const t = document.createElement('div');
  t.className = 'toast ' + kind;
  t.textContent = msg;
  $('#toasts').append(t);
  setTimeout(() => t.classList.add('out'), kind === 'error' ? 6000 : 3200);
  setTimeout(() => t.remove(), kind === 'error' ? 6400 : 3600);
}
const fail = (e) => toast(e.message || String(e), 'error');

/* ---------------------------------------------------------------- Helfer */
function fmtTime(sec) {
  sec = sec || 0;
  if (sec < 60) return sec ? '< 1 Min' : '—';
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60);
  return h ? `${h} Std ${m} Min` : `${m} Min`;
}
function fmtDate(ts) {
  if (!ts) return 'nie';
  const d = new Date(ts * 1000), now = new Date();
  const days = Math.floor((now - d) / 86400000);
  if (days === 0 && d.getDate() === now.getDate()) return 'heute, ' + d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  if (days <= 1) return 'gestern';
  if (days < 7) return `vor ${days} Tagen`;
  return d.toLocaleDateString('de-DE');
}
function hue(s) { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) % 360; return h; }
function initials(name) {
  const w = name.replace(/[^\p{L}\p{N} ]/gu, ' ').split(/\s+/).filter(Boolean);
  if (!w.length) return '?';
  return (w.length === 1 ? w[0].slice(0, 2) : w[0][0] + w[1][0]).toUpperCase();
}
function coverHTML(g, withName = false) {
  if (g.cover) {
    return `<img src="${coverUrl(g.cover)}" alt="" loading="lazy">`;
  }
  return `<div class="ph" style="--h:${hue(g.name)}">${esc(initials(g.name))}${withName ? `<small>${esc(g.name)}</small>` : ''}</div>`;
}
const isRunning = (id) => state.status.running.includes(id);
const gameById = (id) => state.games.find((g) => g.id === id);
const norm = (p) => (p || '').replace(/\\/g, '/').replace(/\/+$/, '');
function relTo(base, p) {
  const b = norm(base), q = norm(p);
  if (b && q.toLowerCase().startsWith(b.toLowerCase() + '/')) return q.slice(b.length + 1).replace(/\//g, '\\');
  return null;
}
const dirname = (p) => p.replace(/[\\/][^\\/]*$/, '');
const basename = (p) => p.replace(/^.*[\\/]/, '');

/* ---------------------------------------------------------------- Laden */
async function loadAll() {
  const [games, settings, status] = await Promise.all([api('GET', '/games'), api('GET', '/settings'), api('GET', '/status')]);
  state.games = games; state.settings = settings; state.status = status;
  renderGenres(); render(); renderBanner();
}
async function reloadGames() {
  state.games = await api('GET', '/games');
  renderGenres(); render();
  if (state.openDetail && gameById(state.openDetail)) openDetail(state.openDetail);
}

async function poll() {
  try {
    const st = await api('GET', '/status');
    const changed = st.running.join() !== state.status.running.join();
    state.status = st;
    renderBanner();
    if (changed) await reloadGames();
  } catch { /* Server evtl. beendet */ }
}

/* ---------------------------------------------------------------- Bibliothek */
function renderBanner() {
  const b = $('#banner');
  if (!state.status.dosbox_ok) {
    b.innerHTML = 'Keine funktionierende DOSBox gefunden. <a id="bannerLink">Jetzt in den Einstellungen eintragen</a>.';
    b.classList.remove('hidden');
    $('#bannerLink').onclick = openSettings;
  } else b.classList.add('hidden');
}

function renderGenres() {
  const sel = $('#genre'), cur = sel.value;
  const genres = [...new Set(state.games.flatMap((g) => (g.genre || '').split(',').map((s) => s.trim()).filter(Boolean)))].sort((a, b) => a.localeCompare(b, 'de'));
  sel.innerHTML = '<option value="">Alle Genres</option>' + genres.map((g) => `<option${g === cur ? ' selected' : ''}>${esc(g)}</option>`).join('');
}

function visibleGames() {
  const q = state.search.toLowerCase().trim();
  let list = state.games.filter((g) => {
    if (q && ![g.name, g.genre, g.developer, g.publisher, g.year].join(' ').toLowerCase().includes(q)) return false;
    if (state.genre && !(g.genre || '').split(',').map((s) => s.trim()).includes(state.genre)) return false;
    if (state.filter === 'fav' && !g.favorite) return false;
    if (state.filter === 'recent' && !g.last_played) return false;
    if (state.filter === 'never' && g.play_count) return false;
    return true;
  });
  const byName = (a, b) => a.name.localeCompare(b.name, 'de', { numeric: true });
  const sorts = {
    name: byName,
    recent: (a, b) => (b.last_played || 0) - (a.last_played || 0) || byName(a, b),
    playtime: (a, b) => (b.playtime || 0) - (a.playtime || 0) || byName(a, b),
    year: (a, b) => (parseInt(a.year) || 9999) - (parseInt(b.year) || 9999) || byName(a, b),
    added: (a, b) => (b.added || 0) - (a.added || 0) || byName(a, b),
  };
  const sortKey = state.filter === 'recent' ? 'recent' : state.sort;
  return list.sort(sorts[sortKey] || byName);
}

function render() {
  const list = visibleGames();
  const grid = $('#grid'), empty = $('#empty');
  $('#count').textContent = `${list.length} von ${state.games.length}`;
  if (!state.games.length) {
    grid.innerHTML = '';
    empty.innerHTML = `<h2>C:\\&gt; DIR<br>Keine Spiele gefunden</h2>
      <p>Füge dein erstes DOS-Spiel hinzu oder lass einen Ordner mit Spielen durchsuchen.</p>
      <button class="btn primary" id="emptyAdd">+ Spiel hinzufügen</button>
      <button class="btn" id="emptyScan">Ordner scannen</button>`;
    $('#emptyAdd').onclick = () => openEditor();
    $('#emptyScan').onclick = openScan;
    empty.classList.remove('hidden');
    return;
  }
  if (!list.length) {
    grid.innerHTML = '';
    empty.innerHTML = '<p>Keine Treffer für diese Filter.</p>';
    empty.classList.remove('hidden');
    return;
  }
  empty.classList.add('hidden');
  grid.innerHTML = list.map((g) => {
    const run = isRunning(g.id);
    const sub = [g.year, (g.genre || '').split(',')[0]].filter(Boolean).join(' · ');
    return `<div class="card${run ? ' running' : ''}" data-id="${g.id}" tabindex="0">
      <div class="cover">${coverHTML(g, true)}
        ${run ? '<span class="badge-run">● läuft</span>' : ''}
        ${g.favorite ? '<span class="badge-fav">★</span>' : ''}
        <div class="play-overlay"><button class="play-btn" data-play="${g.id}" title="Spielen">▶</button></div>
      </div>
      <div class="meta"><div class="title" title="${esc(g.name)}">${esc(g.name)}</div>
        <div class="sub">${esc(sub) || '&nbsp;'}</div>
        <div class="sub">${g.playtime ? '⏱ ' + fmtTime(g.playtime) : 'noch nicht gespielt'}</div></div>
    </div>`;
  }).join('');
}

async function launch(id, mode = 'play') {
  try {
    const r = await api('POST', `/games/${id}/launch`, { mode });
    toast(`${gameById(id)?.name || 'Spiel'} startet mit ${r.dosbox} …`, 'ok');
    state.status.running = [...new Set([...state.status.running, id])];
    render();
    if (state.openDetail === id) openDetail(id);
  } catch (e) { fail(e); }
}

/* ---------------------------------------------------------------- Modal */
function modal(html, cls = '') {
  const box = $('#modalBox');
  box.className = 'modal-box ' + cls;
  box.innerHTML = html;
  state.openDetail = null;
  $('#modal').classList.remove('hidden');
  document.body.style.overflow = 'hidden';
  $$('[data-close]', box).forEach((b) => (b.onclick = closeModal));
  return box;
}
function closeModal() {
  $('#modal').classList.add('hidden');
  document.body.style.overflow = '';
  state.openDetail = null;
}

/* ---------------------------------------------------------------- Detailansicht */
function installName(id) {
  const inst = state.settings?.installs || [];
  const i = inst.find((x) => x.id === id) || inst.find((x) => x.id === state.settings.default_install);
  return i ? i.name + (id ? '' : ' (Standard)') : '—';
}

function openDetail(id) {
  const g = gameById(id);
  if (!g) return;
  const run = isRunning(id);
  const sub = [g.year, g.genre, g.developer].filter(Boolean).join(' · ');
  const box = modal(`
    <div class="m-head"><h2>${esc(g.name)}</h2>
      <button class="fav-toggle${g.favorite ? ' on' : ''}" id="dFav" title="Favorit">${g.favorite ? '★' : '☆'}</button>
      <button class="x" data-close>×</button></div>
    <div class="m-body"><div class="detail">
      <div>
        <div class="cover" id="dCover" title="Bild hierher ziehen, um das Cover zu ändern">${coverHTML(g, true)}<div class="drop-hint">Cover hier ablegen</div></div>
        <div class="cover-actions">
          <button class="btn" id="dScrape">🔍 Cover &amp; Infos</button>
          ${g.cover ? '<button class="btn" id="dNoCover" title="Cover entfernen">✕</button>' : ''}
        </div>
      </div>
      <div>
        <div class="d-sub">${esc(sub) || '&nbsp;'}</div>
        <div class="d-actions">
          ${run ? '<button class="btn big stop" id="dStop">■ Beenden</button>'
                : '<button class="btn big primary" id="dPlay">▶ Spielen</button>'}
          ${g.setup_exe ? '<button class="btn" id="dSetup">⚙ Setup</button>' : ''}
          <button class="btn" id="dDos" title="DOSBox mit gemountetem Spielordner, ohne Spiel zu starten">C:\\&gt; DOS-Eingabe</button>
          <button class="btn" id="dFolder">📁 Ordner</button>
        </div>
        <div class="stats">
          <div class="stat"><b>${fmtTime(g.playtime)}</b><span>Spielzeit</span></div>
          <div class="stat"><b>${g.play_count || 0}×</b><span>gestartet</span></div>
          <div class="stat"><b>${fmtDate(g.last_played)}</b><span>zuletzt gespielt</span></div>
        </div>
        ${g.description ? `<div class="d-desc">${esc(g.description)}</div>` : ''}
        <dl class="kv">
          ${g.publisher ? `<dt>Publisher</dt><dd style="font-family:var(--sans);font-size:13px">${esc(g.publisher)}</dd>` : ''}
          <dt>DOSBox</dt><dd style="font-family:var(--sans);font-size:13px">${esc(installName(g.dosbox))}</dd>
          <dt>Ordner (C:)</dt><dd>${esc(g.folder) || '—'}</dd>
          <dt>Start-Datei</dt><dd>${esc(g.exe) || '—'}</dd>
          ${g.cd_image ? `<dt>CD/Image</dt><dd>${esc(g.cd_image)}</dd>` : ''}
          ${g.notes ? `<dt>Notizen</dt><dd style="font-family:var(--sans);font-size:13px;white-space:pre-wrap">${esc(g.notes)}</dd>` : ''}
        </dl>
      </div>
    </div></div>
    <div class="m-foot">
      <button class="btn left" id="dOk">OK</button>
      <button class="btn danger" id="dDelete">Löschen</button>
      <button class="btn" id="dConf">Konfiguration ansehen</button>
      <button class="btn primary" id="dEdit">Bearbeiten</button>
    </div>`, 'wide');
  state.openDetail = id;

  $('#dPlay', box)?.addEventListener('click', () => launch(id, 'play'));
  $('#dSetup', box)?.addEventListener('click', () => launch(id, 'setup'));
  $('#dDos', box).onclick = () => launch(id, 'dos');
  $('#dStop', box)?.addEventListener('click', async () => {
    try { await api('POST', `/games/${id}/stop`); toast('DOSBox wird beendet …'); setTimeout(poll, 600); } catch (e) { fail(e); }
  });
  $('#dFolder', box).onclick = () => api('POST', `/games/${id}/open-folder`).catch(fail);
  $('#dFav', box).onclick = async () => {
    try { await api('PUT', `/games/${id}`, { favorite: !g.favorite }); await reloadGames(); } catch (e) { fail(e); }
  };
  $('#dScrape', box).onclick = () => openScraper(id);
  makeDropTarget($('#dCover', box), id);
  $('#dNoCover', box)?.addEventListener('click', async () => {
    try { await api('DELETE', `/games/${id}/cover`); await reloadGames(); } catch (e) { fail(e); }
  });
  $('#dEdit', box).onclick = () => openEditor(g);
  $('#dOk', box).onclick = closeModal;
  $('#dConf', box).onclick = () => openConf(id);
  $('#dDelete', box).onclick = async () => {
    if (!confirm(`„${g.name}“ aus dem Launcher entfernen?\n\nDie Spieldateien selbst werden NICHT gelöscht.`)) return;
    try { await api('DELETE', `/games/${id}`); closeModal(); toast('Spiel entfernt'); await reloadGames(); } catch (e) { fail(e); }
  };
}

async function openConf(id) {
  const g = gameById(id);
  const box = modal(`<div class="m-head"><h2>Konfiguration – ${esc(g.name)}</h2><button class="x" data-close>×</button></div>
    <div class="m-body">
      <div class="scrape-bar"><select class="select" id="cMode">
        <option value="play">Spielen</option><option value="setup">Setup</option><option value="dos">DOS-Eingabe</option></select>
        <span class="help" style="align-self:center">So sieht die .conf aus, die beim Start an DOSBox übergeben wird.</span></div>
      <pre class="conf" id="cText">…</pre></div>
    <div class="m-foot"><button class="btn left" id="cBack">← Zurück zum Spiel</button><button class="btn primary" data-close>OK</button></div>`);
  const load = async () => {
    try { $('#cText', box).textContent = (await api('GET', `/games/${id}/conf?mode=${$('#cMode', box).value}`)).conf; } catch (e) { fail(e); }
  };
  $('#cMode', box).onchange = load;
  $('#cBack', box).onclick = () => openDetail(id);
  load();
}

/* ---------------------------------------------------------------- Editor */
const MACHINES = [['svga_s3', 'SVGA (S3) – Standard'], ['vgaonly', 'VGA'], ['svga_et4000', 'SVGA (Tseng ET4000)'], ['svga_paradise', 'SVGA (Paradise)'], ['ega', 'EGA'], ['cga', 'CGA'], ['tandy', 'Tandy'], ['pcjr', 'PCjr'], ['hercules', 'Hercules']];
const CORES = [['auto', 'Automatisch'], ['dynamic', 'Dynamisch (schnell)'], ['normal', 'Normal (genau)'], ['simple', 'Einfach']];
const SBTYPES = [['sb16', 'Sound Blaster 16'], ['sbpro2', 'Sound Blaster Pro 2'], ['sbpro1', 'Sound Blaster Pro'], ['sb2', 'Sound Blaster 2.0'], ['sb1', 'Sound Blaster 1.0'], ['gb', 'Game Blaster'], ['none', 'Keine']];
const OUTPUTS_CLASSIC = [['', 'Standard'], ['surface', 'surface'], ['overlay', 'overlay'], ['opengl', 'opengl'], ['openglnb', 'openglnb'], ['ddraw', 'ddraw']];
const OUTPUTS_X = [['', 'Standard'], ['surface', 'surface'], ['opengl', 'opengl'], ['openglnb', 'openglnb'], ['openglpp', 'openglpp'], ['direct3d', 'direct3d'], ['ttf', 'ttf (Textmodus)']];
const OUTPUTS_STAGING = [['', 'Standard'], ['opengl', 'opengl'], ['texture', 'texture'], ['texturenb', 'texturenb']];
const SCALERS = [['', 'Standard'], ...['none', 'normal2x', 'normal3x', 'advmame2x', 'advmame3x', 'advinterp2x', 'advinterp3x', 'hq2x', 'hq3x', '2xsai', 'super2xsai', 'supereagle', 'tv2x', 'tv3x', 'rgb2x', 'rgb3x', 'scan2x', 'scan3x'].map((x) => [x, x])];
const MPU = [['intelligent', 'Intelligent (Standard)'], ['uart', 'UART'], ['none', 'Aus']];

function editorFields() {
  const inst = state.settings?.installs || [];
  return {
    'Allgemein': [
      { key: 'name', label: 'Name', full: true },
      { key: 'folder', label: 'Spielordner (wird zu Laufwerk C:)', type: 'path', pick: 'folder', full: true },
      { key: 'exe', label: 'Start-Datei', type: 'path', pick: 'exe', hint: 'Relativ zum Spielordner, z. B. DOOM.EXE oder GAME\\START.BAT' },
      { key: 'setup_exe', label: 'Setup-Datei (optional)', type: 'path', pick: 'exe', hint: 'Z. B. SETUP.EXE für die Soundkarten-Einrichtung' },
      { key: 'cd_image', label: 'CD-/Disketten-Image (optional)', type: 'path', pick: 'image', full: true, hint: '.iso/.cue wird zu D:, .img zu A:. Ein Ordner wird als CD-Laufwerk D: eingebunden.' },
      { key: 'dosbox', label: 'DOSBox-Version', type: 'select', options: [['', 'Standard (' + installName('') + ')'], ...inst.map((i) => [i.id, i.name])] },
      { key: 'favorite', label: '★ Favorit', type: 'check' },
    ],
    'Infos': [
      { key: 'year', label: 'Jahr' },
      { key: 'genre', label: 'Genre', hint: 'Mehrere mit Komma trennen' },
      { key: 'developer', label: 'Entwickler' },
      { key: 'publisher', label: 'Publisher' },
      { key: 'description', label: 'Beschreibung', type: 'textarea', prose: true, full: true },
      { key: 'notes', label: 'Eigene Notizen', type: 'textarea', prose: true, full: true },
    ],
    'Hardware': [
      { section: 'Grafik' },
      { key: 'machine', label: 'Grafikkarte', type: 'select', options: MACHINES },
      { section: 'CPU & Speicher' },
      { key: 'core', label: 'CPU-Kern', type: 'select', options: CORES },
      { key: 'cycles', label: 'CPU-Zyklen (Geschwindigkeit)', type: 'combo', options: ['auto', 'max', '3000', '8000', '20000', '50000'], hint: 'auto, max oder eine Zahl. Läuft ein Spiel zu schnell → kleinere Zahl.' },
      { key: 'memsize', label: 'Arbeitsspeicher (MB)', type: 'number', min: 1, max: 256 },
      { section: 'Sound' },
      { key: 'sbtype', label: 'Soundkarte', type: 'select', options: SBTYPES },
      { key: 'mpu401', label: 'MIDI (MPU-401)', type: 'select', options: MPU },
      { key: 'gus', label: 'Gravis Ultrasound aktivieren', type: 'check' },
    ],
    'Anzeige': [
      { section: 'Allgemein' },
      { key: 'fullscreen', label: 'Im Vollbild starten', type: 'check' },
      { key: 'aspect', label: 'Seitenverhältnis 4:3 korrigieren', type: 'check' },
      { key: 'output', label: 'Ausgabe', type: 'select', options: OUTPUTS_CLASSIC, variants: ['classic'] },
      { key: 'output', label: 'Ausgabe', type: 'select', options: OUTPUTS_X, variants: ['x'] },
      { key: 'output', label: 'Ausgabe', type: 'select', options: OUTPUTS_STAGING, variants: ['staging'] },
      { key: 'fulldouble', label: 'Doppelte Pufferung (Vollbild)', type: 'check', variants: ['classic', 'x'] },
      { section: 'Skalierung', variants: ['classic', 'x'] },
      { key: 'scaler', label: 'Scaler', type: 'select', options: SCALERS, variants: ['classic', 'x'] },
      { key: 'scaler_forced', label: 'Scaler erzwingen („forced“)', type: 'check', variants: ['classic', 'x'] },
      { key: 'frameskip', label: 'Frameskip', type: 'select', options: [['', 'Standard'], ...[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => [String(n), String(n)])], variants: ['classic', 'x'] },
      { section: 'Bildqualität', variants: ['staging'] },
      { key: 'shader', label: 'Shader', type: 'combo', options: ['crt-auto', 'crt-auto-machine', 'crt-auto-arcade', 'sharp', 'bilinear', 'nearest'], variants: ['staging'], hint: 'crt-auto = Röhrenmonitor-Look (Standard), sharp = scharfe Pixel. Leer = Standard.' },
      { key: 'integer_scaling', label: 'Integer-Skalierung', type: 'select', options: [['', 'Standard'], ['auto', 'Automatisch'], ['vertical', 'Vertikal'], ['horizontal', 'Horizontal'], ['off', 'Aus']], variants: ['staging'] },
      { section: 'Auflösung' },
      { key: 'fullresolution', label: 'Vollbild-Auflösung', type: 'combo', options: ['original', 'desktop', '640x480', '800x600', '1024x768', '1280x960', '1280x1024', '1600x1200', '1920x1080'], hint: 'Leer = Standard. Eigene Werte als BreitexHöhe, z. B. 1440x1080.' },
      { key: 'windowresolution', label: 'Fenstergröße', type: 'combo', options: ['original', '640x480', '800x600', '1024x768', '1280x960', '1600x1200'], variants: ['classic', 'x'], hint: 'Wirkt nur, wenn die Ausgabe nicht „surface“ ist.' },
      { key: 'windowresolution', label: 'Fenstergröße', type: 'combo', options: ['default', 'small', 'medium', 'large', '1280x960', '1600x1200'], variants: ['staging'], hint: 'small/medium/large = relativ zur Bildschirmgröße.' },
    ],
    'Erweitert': [
      { key: 'autoexec_before', label: 'Befehle vor dem Spielstart', type: 'textarea', full: true, hint: 'Z. B. zusätzliche Laufwerke: mount e "C:\\Daten"  ·  oder loadfix' },
      { key: 'autoexec_after', label: 'Befehle nach dem Spiel', type: 'textarea', full: true },
      { key: 'exit_after', label: 'DOSBox nach Spielende automatisch schließen', type: 'check', full: true },
      { key: 'extra_conf', label: 'Zusätzliche DOSBox-Einstellungen (.conf-Zeilen)', type: 'textarea', full: true, hint: 'Für alles, was oben fehlt. Abschnitte in eckigen Klammern, z. B.\n[sdl]\nfullresolution = desktop' },
    ],
  };
}

function fieldHTML(f, g) {
  const vattr = f.variants ? ` data-variants="${f.variants.join(' ')}"` : '';
  if (f.section) return `<div class="section-title"${vattr}>${esc(f.section)}</div>`;
  return fieldInner(f, g).replace(/^<div class="([^"]*)"/, `<div class="$1"${vattr}`);
}
const fieldId = (f) => 'f_' + f.key + (f.variants ? '_' + f.variants.join('_') : '');

function fieldInner(f, g) {
  const v = g[f.key] ?? '';
  const id = fieldId(f);
  const hint = f.hint ? `<div class="hint">${esc(f.hint).replace(/\n/g, '<br>')}</div>` : '';
  const cls = 'field' + (f.full ? ' full' : '');
  switch (f.type) {
    case 'check':
      return `<div class="${cls}"><label class="check" style="font-size:14px;color:var(--text);font-weight:400"><input type="checkbox" id="${id}" ${v ? 'checked' : ''}> ${esc(f.label)}</label></div>`;
    case 'select':
      return `<div class="${cls}"><label for="${id}">${esc(f.label)}</label><select id="${id}">${f.options.map(([val, lab]) => `<option value="${esc(val)}"${String(v) === val ? ' selected' : ''}>${esc(lab)}</option>`).join('')}</select>${hint}</div>`;
    case 'textarea':
      return `<div class="${cls}"><label for="${id}">${esc(f.label)}</label><textarea id="${id}"${f.prose ? ' class="prose"' : ''} spellcheck="false">${esc(v)}</textarea>${hint}</div>`;
    case 'path':
      return `<div class="${cls}"><label for="${id}">${esc(f.label)}</label><div class="path-row"><input class="input" id="${id}" value="${esc(v)}" spellcheck="false"><button class="btn" type="button" data-pick="${f.key}" data-kind="${f.pick}">…</button></div>${hint}</div>`;
    case 'combo':
      return `<div class="${cls}"><label for="${id}">${esc(f.label)}</label><input class="input" id="${id}" list="${id}_l" value="${esc(v)}"><datalist id="${id}_l">${f.options.map((o) => `<option value="${esc(o)}">`).join('')}</datalist>${hint}</div>`;
    case 'number':
      return `<div class="${cls}"><label for="${id}">${esc(f.label)}</label><input class="input" type="number" id="${id}" value="${esc(v)}" min="${f.min}" max="${f.max}">${hint}</div>`;
    default:
      return `<div class="${cls}"><label for="${id}">${esc(f.label)}</label><input class="input" id="${id}" value="${esc(v)}">${hint}</div>`;
  }
}

const DEFAULTS = { output: '', scaler: '', frameskip: '', shader: '', integer_scaling: '', fullresolution: '', windowresolution: '', machine: 'svga_s3', core: 'auto', cycles: 'auto', memsize: 16, sbtype: 'sb16', mpu401: 'intelligent', aspect: true, exit_after: true, dosbox: '' };

function openEditor(game) {
  const isNew = !game || !game.id;
  const g = { ...DEFAULTS, ...(game || {}) };
  const tabs = editorFields();
  const names = Object.keys(tabs);
  const box = modal(`
    <div class="m-head"><h2>${isNew ? 'Spiel hinzufügen' : 'Bearbeiten – ' + esc(g.name)}</h2><button class="x" data-close>×</button></div>
    <div class="tabs">${names.map((n, i) => `<button class="tab${i ? '' : ' active'}" data-tab="${i}">${n}</button>`).join('')}</div>
    <div class="m-body">${names.map((n, i) => `<div class="form" data-pane="${i}"${i ? ' style="display:none"' : ''}>${tabs[n].map((f) => fieldHTML(f, g)).join('')}</div>`).join('')}</div>
    <div class="m-foot">
      <button class="btn left" id="eCancel">Abbrechen</button>
      <button class="btn primary" id="eSave">${isNew ? 'Hinzufügen' : 'Speichern'}</button>
    </div>`);

  $$('.tab', box).forEach((t) => (t.onclick = () => {
    $$('.tab', box).forEach((x) => x.classList.toggle('active', x === t));
    $$('[data-pane]', box).forEach((p) => (p.style.display = p.dataset.pane === t.dataset.tab ? '' : 'none'));
  }));

  // Je nach gewählter DOSBox-Variante nur die passenden Anzeige-Optionen zeigen
  const currentVariant = () => {
    const inst = state.settings?.installs || [];
    const sel = $('#f_dosbox', box).value;
    const i = inst.find((x) => x.id === sel) || inst.find((x) => x.id === state.settings.default_install) || inst[0];
    return i ? i.variant : 'staging';
  };
  const applyVariant = () => {
    const v = currentVariant();
    $$('[data-variants]', box).forEach((el) => (el.style.display = el.dataset.variants.split(' ').includes(v) ? '' : 'none'));
  };
  $('#f_dosbox', box).addEventListener('change', applyVariant);
  applyVariant();

  $$('[data-pick]', box).forEach((b) => (b.onclick = async () => {
    const key = b.dataset.pick, input = $('#f_' + key, box), folder = $('#f_folder', box).value.trim();
    b.disabled = true;
    try {
      const start = key === 'folder' ? input.value : (key === 'cd_image' ? dirname(input.value) || folder : folder);
      const { path } = await api('POST', '/pick', { kind: b.dataset.kind, start });
      if (!path) return;
      if (key === 'exe' || key === 'setup_exe') {
        if (!folder) {
          $('#f_folder', box).value = dirname(path);
          input.value = basename(path);
        } else {
          const rel = relTo(folder, path);
          if (rel === null) return toast('Die Datei muss im Spielordner (oder einem Unterordner) liegen.', 'error');
          input.value = rel;
        }
      } else input.value = path;
      if (key === 'folder' && !$('#f_name', box).value.trim()) $('#f_name', box).value = basename(path);
    } catch (e) { fail(e); } finally { b.disabled = false; }
  }));

  $('#eCancel', box).onclick = () => (isNew ? closeModal() : openDetail(g.id));
  $('#eSave', box).onclick = async () => {
    const data = {};
    const variant = currentVariant();
    Object.values(tabs).flat().forEach((f) => {
      if (!f.key || (f.variants && !f.variants.includes(variant))) return;
      const el = $('#' + fieldId(f), box);
      data[f.key] = f.type === 'check' ? el.checked : f.type === 'number' ? Number(el.value) : el.value;
    });
    try {
      const saved = isNew ? await api('POST', '/games', data) : await api('PUT', `/games/${g.id}`, data);
      toast(isNew ? 'Spiel hinzugefügt' : 'Gespeichert', 'ok');
      await reloadGames();
      if (isNew) openScraper(saved.id);
      else openDetail(saved.id);
    } catch (e) { fail(e); }
  };
  setTimeout(() => $('#f_name', box).focus(), 50);
}

/* ---------------------------------------------------------------- Cover per Datei / Ziehen */
async function applyCover(id, body) {
  toast('Cover wird übernommen …');
  try {
    await api('POST', `/games/${id}/cover`, body);
    toast('Cover übernommen', 'ok');
    await reloadGames();
    openDetail(id);
  } catch (e) { fail(e); }
}
function coverFromFile(id, file) {
  if (!file || !file.type.startsWith('image/')) return toast('Bitte eine Bilddatei wählen.', 'error');
  const r = new FileReader();
  r.onload = () => applyCover(id, { data: r.result });
  r.readAsDataURL(file);
}
const IMG_RE = /\.(jpe?g|png|gif|webp)([?#]|$)/i;
function imageFromDrop(dt) {
  if (dt.files && dt.files.length) return { file: dt.files[0] };
  const uris = (dt.getData('text/uri-list') || dt.getData('text/plain') || '')
    .split(/\r?\n/).map((u) => u.trim()).filter((u) => u && !u.startsWith('#'));
  // Ein gezogenes Bild, das in einem Link steckt, liefert als Adresse die Link-Seite –
  // das eigentliche Bild steht dann im mitgelieferten HTML.
  let src = '';
  const html = dt.getData('text/html');
  if (html) {
    const img = new DOMParser().parseFromString(html, 'text/html').querySelector('img');
    src = img?.getAttribute('src') || '';
    if (src.startsWith('//')) src = 'https:' + src;
    if (!/^https?:/i.test(src)) src = '';
  }
  if (uris[0] && IMG_RE.test(uris[0])) return { url: uris[0] };
  if (src) return { url: src };
  if (uris[0]) return { url: uris[0] };
  return null;
}
function makeDropTarget(el, id) {
  let depth = 0;
  el.addEventListener('dragenter', (e) => { e.preventDefault(); depth++; el.classList.add('over'); });
  el.addEventListener('dragover', (e) => e.preventDefault());
  el.addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; el.classList.remove('over'); } });
  el.addEventListener('drop', (e) => {
    e.preventDefault(); depth = 0; el.classList.remove('over');
    const got = imageFromDrop(e.dataTransfer);
    if (!got) return toast('Hier konnte kein Bild erkannt werden.', 'error');
    if (got.file) coverFromFile(id, got.file);
    else applyCover(id, { url: got.url });
  });
}

/* ---------------------------------------------------------------- Scraper / Cover */
function openScraper(id) {
  const g = gameById(id);
  const srcs = state.status.scrapers || [];
  const configured = srcs.filter((s) => s.configured);
  const box = modal(`
    <div class="m-head"><h2>Cover &amp; Infos – ${esc(g.name)}</h2><button class="x" data-close>×</button></div>
    <div class="tabs">
      <button class="tab active" data-t="moby">MobyGames &amp; eigenes Bild</button>
      <button class="tab" data-t="web">Automatische Suche${configured.length ? '' : ' (nicht eingerichtet)'}</button>
    </div>
    <div class="m-body">
      <div data-p="moby">
        <div class="moby-steps">
          <div class="step"><b>1</b><div>Spiel auf MobyGames suchen<div class="scrape-bar" style="margin:8px 0 0">
            <input class="input" id="mQ" value="${esc(g.name)}">
            <button class="btn primary" id="mGo">MobyGames öffnen ↗</button></div></div></div>
          <div class="step"><b>2</b><div>Dort das Spiel und unter <i>Covers</i> das gewünschte Bild öffnen<div class="help">Für die beste Qualität das Cover anklicken, damit es groß angezeigt wird.</div></div></div>
          <div class="step"><b>3</b><div>Das Bild mit der Maus hierher ziehen</div></div>
        </div>
        <div class="drop" id="drop"><div class="drop-icon">⤓</div>Bild hierher ziehen<br>
          <span class="help">oder <button class="btn" id="oFile" type="button">Datei auswählen …</button></span>
          <input type="file" id="oInput" accept="image/*" hidden></div>
        <div class="scrape-bar" style="margin-top:14px">
          <input class="input" id="oUrl" placeholder="… oder Bild-Adresse einfügen (Rechtsklick aufs Bild → Bildadresse kopieren)">
          <button class="btn" id="oUrlGo">Übernehmen</button>
        </div>
        <p class="help">Klappt das Ziehen nicht, speichere das Bild (Rechtsklick → „Bild speichern unter“) und zieh die gespeicherte Datei hierher.</p>
      </div>
      <div data-p="web" style="display:none">
        ${configured.length ? `
          <div class="scrape-bar">
            <select class="select" id="sSrc">${configured.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select>
            <input class="input" id="sQ" value="${esc(g.name)}" placeholder="Spielname">
            <button class="btn primary" id="sGo">Suchen</button>
          </div>
          <div id="sOut" class="help">Suche starten, dann das richtige Spiel anklicken.</div>`
        : `<div class="box"><h3>Keine automatische Quelle eingerichtet</h3>
            <p class="help">Optional: Mit einem kostenlosen IGDB-Zugang (über einen Twitch-Account) sucht der Launcher Cover und Infos wie Jahr, Genre und Entwickler automatisch. Die Zugangsdaten trägst du einmalig unter Einstellungen ein.</p>
            <button class="btn primary" id="sSettings">Zu den Einstellungen</button></div>`}
      </div>
    </div>
    <div class="m-foot"><button class="btn" id="sBack">← Zurück zum Spiel</button></div>`, 'wide');

  let searched = false;
  $$('.tab', box).forEach((t) => (t.onclick = () => {
    $$('.tab', box).forEach((x) => x.classList.toggle('active', x === t));
    $$('[data-p]', box).forEach((p) => (p.style.display = p.dataset.p === t.dataset.t ? '' : 'none'));
    if (t.dataset.t === 'web' && configured.length && !searched) { searched = true; doSearch(); }
  }));
  $('#sBack', box).onclick = () => openDetail(id);
  $('#sSettings', box)?.addEventListener('click', openSettings);

  // ---- MobyGames & eigenes Bild
  const openMoby = () => {
    const q = $('#mQ', box).value.trim() || g.name;
    openExternal('https://www.mobygames.com/search/?q=' + encodeURIComponent(q) + '&type=game');
  };
  $('#mGo', box).onclick = openMoby;
  $('#mQ', box).onkeydown = (e) => { if (e.key === 'Enter') openMoby(); };
  $('#oFile', box).onclick = () => $('#oInput', box).click();
  $('#oInput', box).onchange = (e) => coverFromFile(id, e.target.files[0]);
  makeDropTarget($('#drop', box), id);
  $('#oUrlGo', box).onclick = () => {
    const url = $('#oUrl', box).value.trim();
    if (url) applyCover(id, { url });
  };

  // ---- Automatische Suche
  if (!configured.length) return;
  const out = $('#sOut', box);
  async function doSearch() {
    out.className = '';
    out.innerHTML = '<div class="spinner"></div>';
    try {
      const { results } = await api('POST', '/scrape/search', { source: $('#sSrc', box).value, query: $('#sQ', box).value });
      if (!results.length) { out.innerHTML = '<p class="help">Nichts gefunden. Anderen Suchbegriff versuchen (z. B. ohne Untertitel).</p>'; return; }
      out.innerHTML = `<div class="results">${results.map((r, i) => `
        <div class="result" data-i="${i}">
          ${r.thumb ? `<img src="${esc(r.thumb)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : '<div class="noimg"></div>'}
          <div><div class="r-title">${esc(r.title)}</div><div class="r-sub">${esc([r.year, r.platform].filter(Boolean).join(' · '))}</div></div>
        </div>`).join('')}</div>`;
      $$('.result', out).forEach((el) => (el.onclick = () => showDetails(results[+el.dataset.i])));
    } catch (e) { out.innerHTML = `<p class="bad">${esc(e.message)}</p>`; }
  }

  const showDetails = async (hit) => {
    out.innerHTML = '<div class="spinner"></div>';
    try {
      const d = await api('POST', '/scrape/details', { source: $('#sSrc', box).value, ref: hit.ref });
      let sel = d.images.length ? 0 : -1;
      const takeRows = [
        ['name', 'Name', d.title], ['year', 'Jahr', d.year], ['genre', 'Genre', d.genre],
        ['developer', 'Entwickler', d.developer], ['publisher', 'Publisher', d.publisher],
        ['description', 'Beschreibung', d.description],
      ].filter((r) => r[2]);
      out.innerHTML = `
        <button class="back" id="sBackList">← zurück zur Trefferliste</button>
        <div class="r-title" style="margin-bottom:10px">${esc(d.title)} ${d.year ? `<span class="help">(${esc(d.year)})</span>` : ''}
          <span class="help"> – Bild anklicken zum Auswählen</span></div>
        ${d.images.length ? `<div class="gallery">${d.images.map((im, i) => `
          <div class="gimg${i === sel ? ' sel' : ''}" data-i="${i}" title="${esc(im.label)}">
            <img src="${esc(im.thumb || im.url)}" alt="" loading="lazy" referrerpolicy="no-referrer"><span>${esc(im.label)}</span></div>`).join('')}</div>`
          : '<p class="help">Für dieses Spiel gibt es keine Bilder.</p>'}
        ${takeRows.length ? `<div class="help" style="margin-top:14px">Infos übernehmen:</div><div class="take">${takeRows.map(([k, lab, val]) => `
          <label class="check"><input type="checkbox" data-take="${k}" ${k === 'name' || (k === 'description' && g.description) ? '' : 'checked'}>
            <span>${lab}:</span> <em title="${esc(val)}">${esc(val.length > 60 ? val.slice(0, 60) + '…' : val)}</em></label>`).join('')}</div>` : ''}
        <div style="display:flex;justify-content:flex-end;margin-top:16px"><button class="btn primary" id="sApply">Übernehmen</button></div>`;
      $('#sBackList', out).onclick = doSearch;
      $$('.gimg', out).forEach((el) => (el.onclick = () => {
        const i = +el.dataset.i;
        sel = sel === i ? -1 : i;
        $$('.gimg', out).forEach((x) => x.classList.toggle('sel', +x.dataset.i === sel));
      }));
      $('#sApply', out).onclick = async () => {
        const btn = $('#sApply', out);
        btn.disabled = true; btn.textContent = 'Wird übernommen …';
        try {
          const upd = {};
          $$('[data-take]', out).forEach((c) => {
            if (!c.checked) return;
            const k = c.dataset.take;
            upd[k] = { name: d.title, year: d.year, genre: d.genre, developer: d.developer, publisher: d.publisher, description: d.description }[k];
          });
          if (Object.keys(upd).length) await api('PUT', `/games/${id}`, upd);
          if (sel >= 0) await api('POST', `/games/${id}/cover`, { url: d.images[sel].url });
          toast('Übernommen', 'ok');
          await reloadGames();
          openDetail(id);
        } catch (e) { fail(e); btn.disabled = false; btn.textContent = 'Übernehmen'; }
      };
    } catch (e) { out.innerHTML = `<button class="back" id="sBackList">← zurück</button><p class="bad">${esc(e.message)}</p>`; $('#sBackList', out).onclick = doSearch; }
  };

  $('#sGo', box).onclick = doSearch;
  $('#sQ', box).onkeydown = (e) => { if (e.key === 'Enter') doSearch(); };
}

/* ---------------------------------------------------------------- Einstellungen */
function openSettings() {
  const s = JSON.parse(JSON.stringify(state.settings));
  const variants = s.variants || { staging: 'DOSBox Staging', x: 'DOSBox-X', classic: 'DOSBox (Original 0.74)' };
  const box = modal(`
    <div class="m-head"><h2>Einstellungen</h2><button class="x" data-close>×</button></div>
    <div class="m-body">
      <div class="box">
        <h3>DOSBox-Installationen</h3>
        <p class="help">Trage hier alle DOSBox-Varianten ein, die du nutzen willst. Der Punkt links markiert die Standard-Version; pro Spiel kannst du im Bearbeiten-Dialog eine andere wählen.</p>
        <div class="installs" id="inst"></div>
        <button class="btn" id="iAdd">+ DOSBox hinzufügen</button>
        <button class="btn ghost" id="iDetect">Automatisch suchen</button>
      </div>
      <div class="box">
        <h3>MobyGames-API <span class="help">(optional)</span></h3>
        <p class="help">Nur nötig, wenn du ein MobyGames-Abo mit API-Zugang hast. Ohne Abo nutzt du MobyGames einfach über den Button „MobyGames öffnen“ im Cover-Dialog.</p>
        <div class="field"><input class="input" id="sMoby" value="${esc(s.moby_api_key)}" placeholder="API-Schlüssel" spellcheck="false"></div>
      </div>
      <div class="box">
        <h3>IGDB</h3>
        <p class="help">Kostenlos über einen Twitch-Account: auf dev.twitch.tv eine Anwendung registrieren, dann Client-ID und Client-Secret hier eintragen.</p>
        <div class="form">
          <div class="field"><label>Client-ID</label><input class="input" id="sIgdbId" value="${esc(s.igdb_client_id)}" spellcheck="false"></div>
          <div class="field"><label>Client-Secret</label><input class="input" type="password" id="sIgdbSec" value="${esc(s.igdb_client_secret)}" spellcheck="false"></div>
        </div>
      </div>
      <div class="box">
        <h3>Programm</h3>
        <div class="path-row" style="align-items:center"><span class="help" style="flex:1">Version <b id="sVer">…</b></span><button class="btn" id="sUpd">Nach Updates suchen</button></div>
      </div>
      <div class="box">
        <h3>Datenordner</h3>
        <p class="help">Hier liegen deine Spieleliste, Cover und Einstellungen. Zum Sichern einfach diesen Ordner kopieren.</p>
        <div class="path-row"><input class="input" value="${esc(s.data_dir || '')}" readonly><button class="btn" id="sData">Öffnen</button></div>
      </div>
    </div>
    <div class="m-foot"><button class="btn left" data-close>Abbrechen</button><button class="btn primary" id="sSave">Speichern</button></div>`, 'narrow');
  $('#sData', box).onclick = () => invoke('open_data_dir').catch((e) => toast(String(e), 'error'));
  invoke('app_version').then((v) => ($('#sVer', box).textContent = v)).catch(() => {});
  $('#sUpd', box).onclick = () => checkUpdate(true);

  const renderInst = () => {
    const el = $('#inst', box);
    if (!s.installs.length) { el.innerHTML = '<p class="help">Noch keine DOSBox eingetragen.</p>'; return; }
    el.innerHTML = s.installs.map((i, n) => `
      <div class="install" data-n="${n}">
        <input type="radio" name="def" title="Als Standard verwenden" ${i.id === s.default_install ? 'checked' : ''}>
        <input class="input" data-k="name" value="${esc(i.name)}" placeholder="Name, z. B. Staging 0.83">
        <select class="select" data-k="variant">${Object.entries(variants).map(([k, v]) => `<option value="${k}"${i.variant === k ? ' selected' : ''}>${esc(v)}</option>`).join('')}</select>
        <button class="btn danger" data-del title="Entfernen">✕</button>
        <div class="path-row wide"><input class="input" data-k="path" value="${esc(i.path)}" placeholder="Pfad zur DOSBox-Programmdatei" spellcheck="false"><button class="btn" data-pickd>…</button></div>
        <input class="input wide" data-k="args" value="${esc(i.args || '')}" placeholder="Zusätzliche Startparameter (optional)" spellcheck="false">
      </div>`).join('');
    $$('.install', el).forEach((row) => {
      const i = s.installs[+row.dataset.n];
      $$('[data-k]', row).forEach((inp) => (inp.oninput = inp.onchange = () => (i[inp.dataset.k] = inp.value)));
      $('input[type=radio]', row).onchange = () => (s.default_install = i.id);
      $('[data-del]', row).onclick = () => { s.installs.splice(+row.dataset.n, 1); renderInst(); };
      $('[data-pickd]', row).onclick = async () => {
        try {
          const { path } = await api('POST', '/pick', { kind: 'dosbox', start: dirname(i.path) });
          if (path) { i.path = path; $('[data-k=path]', row).value = path; }
        } catch (e) { fail(e); }
      };
    });
  };
  renderInst();

  $('#iAdd', box).onclick = () => {
    s.installs.push({ id: Math.random().toString(36).slice(2, 10), name: '', path: '', variant: 'staging', args: '' });
    if (!s.default_install) s.default_install = s.installs[0].id;
    renderInst();
  };
  $('#iDetect', box).onclick = async () => {
    try {
      const { installs } = await api('POST', '/detect');
      const known = new Set(s.installs.map((i) => i.path.toLowerCase()));
      const fresh = installs.filter((i) => !known.has(i.path.toLowerCase()));
      s.installs.push(...fresh);
      if (!s.default_install && s.installs.length) s.default_install = s.installs[0].id;
      renderInst();
      toast(fresh.length ? `${fresh.length} DOSBox-Installation(en) gefunden` : 'Keine weiteren Installationen gefunden', fresh.length ? 'ok' : 'info');
    } catch (e) { fail(e); }
  };
  $('#sSave', box).onclick = async () => {
    try {
      state.settings = await api('PUT', '/settings', {
        installs: s.installs, default_install: s.default_install,
        moby_api_key: $('#sMoby', box).value, igdb_client_id: $('#sIgdbId', box).value, igdb_client_secret: $('#sIgdbSec', box).value,
      });
      state.status = await api('GET', '/status');
      renderBanner();
      toast('Einstellungen gespeichert', 'ok');
      closeModal();
    } catch (e) { fail(e); }
  };
}

/* ---------------------------------------------------------------- Ordner scannen */
function openScan() {
  const box = modal(`
    <div class="m-head"><h2>Ordner scannen</h2><button class="x" data-close>×</button></div>
    <div class="m-body">
      <p class="help">Wähle einen Ordner, in dem jedes Spiel einen eigenen Unterordner hat (z. B. <code>C:\\DOS\\DOOM</code>, <code>C:\\DOS\\MONKEY</code>). Jeder Unterordner mit einer .EXE/.COM/.BAT wird als Spiel angelegt; die Start-Datei wird geraten und kann danach angepasst werden. Bereits vorhandene Spiele werden übersprungen.</p>
      <div class="path-row"><input class="input" id="scPath" placeholder="Ordner mit deinen DOS-Spielen" spellcheck="false"><button class="btn" id="scPick">…</button></div>
    </div>
    <div class="m-foot"><button class="btn left" data-close>Abbrechen</button><button class="btn primary" id="scGo">Scannen</button></div>`, 'narrow');
  $('#scPick', box).onclick = async () => {
    try { const { path } = await api('POST', '/pick', { kind: 'folder', start: $('#scPath', box).value }); if (path) $('#scPath', box).value = path; } catch (e) { fail(e); }
  };
  $('#scGo', box).onclick = async () => {
    const btn = $('#scGo', box);
    btn.disabled = true; btn.textContent = 'Scanne …';
    try {
      const { added } = await api('POST', '/scan', { folder: $('#scPath', box).value.trim() });
      closeModal();
      await reloadGames();
      toast(added.length ? `${added.length} Spiel(e) hinzugefügt` : 'Keine neuen Spiele gefunden', added.length ? 'ok' : 'info');
    } catch (e) { fail(e); btn.disabled = false; btn.textContent = 'Scannen'; }
  };
}

/* ---------------------------------------------------------------- Events */
$('#grid').addEventListener('click', (e) => {
  const play = e.target.closest('[data-play]');
  if (play) { e.stopPropagation(); return isRunning(play.dataset.play) ? openDetail(play.dataset.play) : launch(play.dataset.play); }
  const card = e.target.closest('.card');
  if (card) openDetail(card.dataset.id);
});
$('#grid').addEventListener('keydown', (e) => {
  const card = e.target.closest('.card');
  if (card && e.key === 'Enter') openDetail(card.dataset.id);
});
$('#search').addEventListener('input', (e) => { state.search = e.target.value; render(); });
$('#genre').addEventListener('change', (e) => { state.genre = e.target.value; render(); });
$('#sort').addEventListener('change', (e) => { state.sort = e.target.value; save('sort', state.sort); render(); });
$('#chips').addEventListener('click', (e) => {
  const c = e.target.closest('.chip');
  if (!c) return;
  state.filter = c.dataset.filter;
  $$('.chip').forEach((x) => x.classList.toggle('active', x === c));
  render();
});
$('#size').addEventListener('input', (e) => { document.documentElement.style.setProperty('--card', e.target.value + 'px'); save('size', e.target.value); });
$('#btnAdd').onclick = () => openEditor();
$('#btnScan').onclick = openScan;
$('#btnSettings').onclick = openSettings;
$('#modal').addEventListener('mousedown', (e) => { if (e.target.id === 'modal') closeModal(); });
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('#modal').classList.contains('hidden')) closeModal();
  if (e.key === '/' && document.activeElement.tagName !== 'INPUT' && document.activeElement.tagName !== 'TEXTAREA') { e.preventDefault(); $('#search').focus(); }
});

function save(k, v) { try { localStorage.setItem('dl_' + k, v); } catch { /* egal */ } }
function restore(k) { try { return localStorage.getItem('dl_' + k); } catch { return null; } }
(() => {
  const size = restore('size'), sort = restore('sort');
  if (size) { $('#size').value = size; document.documentElement.style.setProperty('--card', size + 'px'); }
  if (sort) { $('#sort').value = sort; state.sort = sort; }
})();

/* ---------------------------------------------------------------- Updates */
async function checkUpdate(manual = false) {
  if (manual) toast('Suche nach Updates …');
  try {
    const u = await invoke('check_update');
    const card = $('#updateCard');
    $('#btnSettings').classList.toggle('has-update', !!u);
    $('#btnSettings').title = u ? `Einstellungen – Update auf ${u.version} verfügbar` : 'Einstellungen';
    if (!u) {
      card.classList.add('hidden');
      if (manual) toast('Du hast die neueste Version.', 'ok');
      return;
    }
    const note = (u.notes || '').split('\n')[0];
    card.innerHTML = `<b>Update verfügbar: Version ${esc(u.version)}</b>
      <span class="help" title="${esc(note)}">${esc(note) || 'Neue Version des DOS-Launchers'}</span>
      <div class="row"><button class="btn primary" id="uInstall">Jetzt installieren</button><button class="btn ghost" id="uLater">Später</button></div>`;
    card.classList.remove('hidden');
    $('#uLater').onclick = () => card.classList.add('hidden');
    $('#uInstall').onclick = async () => {
      const btn = $('#uInstall');
      btn.disabled = true; btn.textContent = 'Wird geladen …';
      try { await invoke('install_update'); } catch (e) { toast(String(e), 'error'); btn.disabled = false; btn.textContent = 'Jetzt installieren'; }
    };
  } catch (e) {
    if (manual) toast(String(e), 'error');
  }
}

loadAll().catch(fail);
setTimeout(() => checkUpdate(false), 3000);
// Das Programm meldet sich, wenn ein Spiel startet oder endet; zur Sicherheit zusätzlich alle 5 s nachsehen.
window.__TAURI__.event.listen('status-changed', () => poll());
setInterval(poll, 5000);
