'use strict';
/* DOS-Launcher – Oberfläche */

const IS_WINDOWS = navigator.userAgent.includes('Windows');
const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const state = {
  games: [], settings: null, status: { running: [], dosbox_ok: true, scrapers: [] },
  search: '', filter: 'all', genre: '', sort: 'name', sortDesc: false, view: 'grid', openDetail: null, selecting: false, selected: new Set(), cfield: '', cvalue: '', activeSaved: '',
};

/* ---------------------------------------------------------------- Backend (Tauri) */
const { invoke } = window.__TAURI__.core;

// Übersetzt die bisherigen REST-artigen Aufrufe auf die Rust-Befehle in src-tauri/src/lib.rs.
const ROUTES = [
  ['GET', /^\/games$/, () => ['list_games']],
  ['POST', /^\/games$/, (m, b) => ['create_game', { data: b }]],
  ['PUT', /^\/games\/([\w-]+)$/, (m, b) => ['update_game', { id: m[1], data: b }]],
  ['DELETE', /^\/games\/([\w-]+)$/, (m) => ['delete_game', { id: m[1] }]],
  ['POST', /^\/games\/([\w-]+)\/launch$/, (m, b) => ['launch_game', { id: m[1], mode: b.mode, net: b.net || null }, (name) => ({ dosbox: name })]],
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
  renderGenres(); renderCustomFilter(); renderSavedFilters(); render(); renderBanner();
}
async function reloadGames() {
  state.games = await api('GET', '/games');
  renderGenres(); renderCustomFilter(); render();
  if (state.openDetail && gameById(state.openDetail)) openDetail(state.openDetail);
}

async function poll() {
  try {
    const st = await api('GET', '/status');
    const changed = st.running.join() !== state.status.running.join();
    state.status = st;
    renderBanner();
    if (changed) { await reloadGames(); if (couch.on) renderCouch(); }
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

const customLabels = () => [...new Set(state.games.flatMap((g) => Object.keys(g.custom || {})))].sort((a, b) => a.localeCompare(b, 'de'));
function renderCustomFilter() {
  const labels = customLabels();
  const f = $('#cfield'), v = $('#cvalue');
  f.classList.toggle('hidden', !labels.length);
  f.innerHTML = '<option value="">Eigenes Feld …</option>' + labels.map((l) => `<option${l === state.cfield ? ' selected' : ''}>${esc(l)}</option>`).join('');
  if (!state.cfield) { v.classList.add('hidden'); return; }
  const vals = [...new Set(state.games.map((g) => (g.custom || {})[state.cfield]).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'de', { numeric: true }));
  v.innerHTML = '<option value="">(alle mit Wert)</option>' + vals.map((x) => `<option${x === state.cvalue ? ' selected' : ''}>${esc(x)}</option>`).join('');
  v.classList.remove('hidden');
}
function renderSavedFilters() {
  const el = $('#savedChips');
  const list = state.settings?.filters || [];
  el.innerHTML = list.map((f) => `<span class="chip saved${state.activeSaved === f.id ? ' active' : ''}" data-saved="${esc(f.id)}">${esc(f.name)}<button class="chip-x" data-unsave="${esc(f.id)}" title="Reiter löschen">×</button></span>`).join('');
  $$('[data-saved]', el).forEach((c) => (c.onclick = (e) => {
    if (e.target.closest('[data-unsave]')) return;
    const f = list.find((x) => x.id === c.dataset.saved);
    if (state.activeSaved === f.id) { resetFilters(); return; }
    Object.assign(state, { search: f.search || '', filter: f.filter || 'all', genre: f.genre || '', cfield: f.field || '', cvalue: f.value || '', activeSaved: f.id });
    syncFilterControls();
  }));
  $$('[data-unsave]', el).forEach((b) => (b.onclick = async () => {
    try { state.settings = await api('PUT', '/settings', { filters: list.filter((x) => x.id !== b.dataset.unsave) }); if (state.activeSaved === b.dataset.unsave) state.activeSaved = ''; renderSavedFilters(); } catch (e) { fail(e); }
  }));
}
function syncFilterControls() {
  $('#search').value = state.search;
  $$('.chip[data-filter]').forEach((x) => x.classList.toggle('active', x.dataset.filter === state.filter && !(state.activeSaved && state.filter === 'all')));
  renderGenres();
  $('#genre').value = state.genre;
  renderCustomFilter();
  renderSavedFilters();
  render();
}
function resetFilters() {
  Object.assign(state, { search: '', filter: 'all', genre: '', cfield: '', cvalue: '', activeSaved: '' });
  syncFilterControls();
}

function renderGenres() {
  const sel = $('#genre'), cur = sel.value;
  const genres = [...new Set(state.games.flatMap((g) => (g.genre || '').split(',').map((s) => s.trim()).filter(Boolean)))].sort((a, b) => a.localeCompare(b, 'de'));
  sel.innerHTML = '<option value="">Alle Genres</option>' + genres.map((g) => `<option${g === cur ? ' selected' : ''}>${esc(g)}</option>`).join('');
}

function visibleGames() {
  const q = state.search.toLowerCase().trim();
  let list = state.games.filter((g) => {
    if (q && ![g.name, g.genre, g.developer, g.publisher, g.year, ...Object.values(g.custom || {})].join(' ').toLowerCase().includes(q)) return false;
    if (state.genre && !(g.genre || '').split(',').map((s) => s.trim()).includes(state.genre)) return false;
    if (state.filter === 'fav' && !g.favorite) return false;
    if (state.filter === 'recent' && !g.last_played) return false;
    if (state.filter === 'never' && g.play_count) return false;
    if (state.cfield && state.cvalue && (g.custom || {})[state.cfield] !== state.cvalue) return false;
    if (state.cfield && !state.cvalue && !(state.cfield in (g.custom || {}))) return false;
    return true;
  });
  const byName = (a, b) => a.name.localeCompare(b.name, 'de', { numeric: true });
  const sorts = {
    name: byName,
    recent: (a, b) => (b.last_played || 0) - (a.last_played || 0) || byName(a, b),
    playtime: (a, b) => (b.playtime || 0) - (a.playtime || 0) || byName(a, b),
    year: (a, b) => (parseInt(a.year) || 9999) - (parseInt(b.year) || 9999) || byName(a, b),
    added: (a, b) => (b.added || 0) - (a.added || 0) || byName(a, b),
    genre: (a, b) => (a.genre || '~').localeCompare(b.genre || '~', 'de') || byName(a, b),
    developer: (a, b) => (a.developer || '~').localeCompare(b.developer || '~', 'de') || byName(a, b),
    publisher: (a, b) => (a.publisher || '~').localeCompare(b.publisher || '~', 'de') || byName(a, b),
  };
  const sortKey = state.filter === 'recent' ? 'recent' : state.sort;
  list.sort(sorts[sortKey] || byName);
  return state.sortDesc ? list.reverse() : list;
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
      <button class="btn" id="emptyScan">Ordner scannen</button>
      <button class="btn" id="emptyDbgl">Aus DBGL importieren</button>
      <button class="btn" id="emptyPack">Gamepack importieren</button>`;
    $('#emptyAdd').onclick = () => openEditor();
    $('#emptyScan').onclick = openScan;
    $('#emptyDbgl').onclick = openDbglImport;
    $('#emptyPack').onclick = openImportPack;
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
  grid.className = state.view === 'table' ? 'table-wrap' : 'grid';
  renderSelectionBar();
  if (state.view === 'table') return renderTable(list, grid);
  grid.innerHTML = list.map((g) => {
    const run = isRunning(g.id);
    const sub = [g.year, (g.genre || '').split(',')[0]].filter(Boolean).join(' · ');
    return `<div class="card${run ? ' running' : ''}${state.selected.has(g.id) ? ' selected' : ''}" data-id="${g.id}" tabindex="0">
      ${state.selecting ? `<span class="sel-box">${state.selected.has(g.id) ? '✓' : ''}</span>` : ''}
      <div class="cover">${coverHTML(g, true)}
        ${run ? '<span class="badge-run">● läuft</span>' : ''}
        ${g.favorite ? '<span class="badge-fav">★</span>' : ''}
        <div class="play-overlay"><button class="play-btn" data-play="${g.id}" title="Spielen">▶</button></div>
      </div>
      <div class="meta"><div class="title" title="${esc(g.name)}">${esc(g.name)}</div>
        <div class="sub">${esc(sub) || '&nbsp;'}</div>
        <div class="sub">${g.playtime ? '⏱ ' + fmtTime(g.playtime) : g.play_count ? `${g.play_count}× gestartet` : 'noch nicht gespielt'}</div></div>
    </div>`;
  }).join('');
}

const COLUMNS = [
  ['fav', '★', null], ['name', 'Titel', 'name'], ['year', 'Jahr', 'year'], ['genre', 'Genre', 'genre'],
  ['developer', 'Entwickler', 'developer'], ['publisher', 'Publisher', 'publisher'],
  ['playtime', 'Spielzeit', 'playtime'], ['last_played', 'Zuletzt gespielt', 'recent'], ['play', '', null],
];
function renderTable(list, el) {
  const arrow = (k) => (k && state.sort === k ? (state.sortDesc ? ' ▲' : ' ▼') : '');
  el.innerHTML = `<table class="gtable"><thead><tr>${COLUMNS.map(([c, label, sk]) =>
    `<th class="c-${c}${sk ? ' sortable' : ''}"${sk ? ` data-sort="${sk}"` : ''}>${label}${arrow(sk)}</th>`).join('')}</tr></thead>
    <tbody>${list.map((g) => `<tr class="card${isRunning(g.id) ? ' running' : ''}${state.selected.has(g.id) ? ' selected' : ''}" data-id="${g.id}" tabindex="0">
      <td class="c-fav">${state.selecting ? `<span class="sel-box inline">${state.selected.has(g.id) ? '✓' : ''}</span>` : g.favorite ? '★' : ''}</td>
      <td class="c-name"><span class="t-thumb">${g.cover ? `<img src="${coverUrl(g.cover)}" alt="" loading="lazy">` : ''}</span>${esc(g.name)}${isRunning(g.id) ? ' <span class="badge-run inline">● läuft</span>' : ''}</td>
      <td>${esc(g.year)}</td><td>${esc(g.genre)}</td><td>${esc(g.developer)}</td><td>${esc(g.publisher)}</td>
      <td>${g.playtime ? fmtTime(g.playtime) : '—'}</td><td>${g.last_played ? fmtDate(g.last_played) : '—'}</td>
      <td class="c-play"><button class="btn icon play-mini" data-play="${g.id}" title="Spielen">▶</button></td>
    </tr>`).join('')}</tbody></table>`;
  $$('th[data-sort]', el).forEach((th) => (th.onclick = () => {
    const k = th.dataset.sort;
    if (state.sort === k) state.sortDesc = !state.sortDesc;
    else { state.sort = k; state.sortDesc = false; }
    if ([...$('#sort').options].some((o) => o.value === k)) $('#sort').value = k;
    save('sort', state.sort);
    render();
  }));
}

async function launch(id, mode = 'play', net = null) {
  try {
    const r = await api('POST', `/games/${id}/launch`, { mode, net });
    toast(`${gameById(id)?.name || 'Spiel'} startet mit ${r.dosbox} …${state.settings?.overlay_off ? '' : ' · Overlay: Select+Start bzw. Strg+Alt+Leertaste'}`, 'ok');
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
          <button class="btn" id="dSaves" title="Spielstand-Zeitmaschine">⏳ Spielstände</button>
          <button class="btn" id="dDoc" title="Hilfe, wenn ein Spiel nicht richtig läuft">🩺 Doktor</button>
          <button class="btn" id="dNet" title="Mit Freunden über Netzwerk oder Internet spielen (IPX)">🌐 Mehrspieler</button>
          <button class="btn" id="dComm" title="Erprobte Einstellungen anderer Spieler finden oder eigene teilen">👥 Community</button>
          <button class="btn" id="dPack" title="Spiel samt Einstellungen als Gamepack (ZIP) sichern oder weitergeben">📦 Gamepack</button>
        </div>
        ${g.year && eraFor(g.year) && hasDefaultHardware(g) ? `<div class="suggest">
          <div><b>Passende Hardware für ${esc(g.year)}</b><span class="help">${esc(eraFor(g.year).name)}</span></div>
          <button class="btn" id="dEra">Übernehmen</button></div>` : ''}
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
          ${Object.entries(g.custom || {}).map(([k, v]) => `<dt>${esc(k)}</dt><dd style="font-family:var(--sans);font-size:13px">${esc(v)}</dd>`).join('')}
          ${(g.links || []).length ? `<dt>Links</dt><dd class="links">${g.links.map((l, i) => `<a href="#" data-link="${i}">${esc(l.title || l.url.replace(/^https?:\/\/(www\.)?/, '').split('/')[0])}</a>`).join(' · ')}</dd>` : ''}
          ${g.notes ? `<dt>Notizen</dt><dd style="font-family:var(--sans);font-size:13px;white-space:pre-wrap">${esc(g.notes)}</dd>` : ''}
        </dl>
        <div class="shots" id="dShots"></div>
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
  $$('[data-link]', box).forEach((a) => (a.onclick = (e) => { e.preventDefault(); openExternal(g.links[+a.dataset.link].url); }));
  makeDropTarget($('#dCover', box), id);
  $('#dNoCover', box)?.addEventListener('click', async () => {
    try { await api('DELETE', `/games/${id}/cover`); await reloadGames(); } catch (e) { fail(e); }
  });
  $('#dEdit', box).onclick = () => openEditor(g);
  $('#dSaves', box).onclick = () => openSaves(id);
  $('#dDoc', box).onclick = () => openDoctor(id);
  $('#dNet', box).onclick = () => openMultiplayer(id);
  $('#dComm', box).onclick = () => openCommunity(id);
  $('#dPack', box).onclick = () => openExportPack(id);
  loadShots(id, $('#dShots', box));
  $('#dEra', box)?.addEventListener('click', async () => {
    try { await api('PUT', `/games/${id}`, eraFor(g.year).values); toast('Hardware eingestellt', 'ok'); await reloadGames(); } catch (e) { fail(e); }
  });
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
const MACHINES = [['svga_s3', 'SVGA (S3) – Standard'], ['vgaonly', 'VGA (nur VGA)'], ['vga', 'VGA'], ['svga_et4000', 'SVGA (Tseng ET4000)'], ['svga_et3000', 'SVGA (Tseng ET3000)'], ['svga_paradise', 'SVGA (Paradise)'], ['vesa_nolfb', 'VESA ohne LFB'], ['vesa_oldvbe', 'VESA (alte VBE)'], ['ega', 'EGA'], ['mcga', 'MCGA'], ['cga', 'CGA'], ['cga_mono', 'CGA (monochrom)'], ['tandy', 'Tandy'], ['pcjr', 'PCjr'], ['hercules', 'Hercules'], ['mda', 'MDA']];
const CORES = [['auto', 'Automatisch'], ['dynamic', 'Dynamisch (schnell)'], ['normal', 'Normal (genau)'], ['simple', 'Einfach'], ['full', 'Vollständig (full)']];
const SBTYPES = [['sb16', 'Sound Blaster 16'], ['sbpro2', 'Sound Blaster Pro 2'], ['sbpro1', 'Sound Blaster Pro'], ['sb2', 'Sound Blaster 2.0'], ['sb1', 'Sound Blaster 1.0'], ['gb', 'Game Blaster'], ['none', 'Keine']];
const OUTPUTS_CLASSIC = [['', 'Standard'], ['surface', 'surface'], ['overlay', 'overlay'], ['opengl', 'opengl'], ['openglnb', 'openglnb'], ['ddraw', 'ddraw']];
const OUTPUTS_X = [['', 'Standard'], ['surface', 'surface'], ['opengl', 'opengl'], ['openglnb', 'openglnb'], ['openglpp', 'openglpp'], ['direct3d', 'direct3d'], ['ttf', 'ttf (Textmodus)']];
const OUTPUTS_STAGING = [['', 'Standard'], ['opengl', 'opengl'], ['texture', 'texture'], ['texturenb', 'texturenb']];
const SCALERS = [['', 'Standard'], ...['none', 'normal2x', 'normal3x', 'advmame2x', 'advmame3x', 'advinterp2x', 'advinterp3x', 'hq2x', 'hq3x', '2xsai', 'super2xsai', 'supereagle', 'tv2x', 'tv3x', 'rgb2x', 'rgb3x', 'scan2x', 'scan3x'].map((x) => [x, x])];
const MPU = [['intelligent', 'Intelligent (Standard)'], ['uart', 'UART'], ['none', 'Aus']];

// Hilfen für die Felder
const TRI = [['', 'Standard'], ['true', 'An'], ['false', 'Aus']];
const opts = (...vals) => [['', 'Standard'], ...vals.map((v) => (Array.isArray(v) ? v : [String(v), String(v)]))];
const CL = ['classic', 'x'], ST = ['staging'];
const RESOLUTIONS_FULL = ['original', 'desktop', '0x0', '320x200', '640x480', '800x600', '1024x768', '1280x768', '1280x960', '1280x1024', '1600x1200', '1920x1080'];
const RESOLUTIONS_WIN = ['original', 'desktop', '320x200', '640x480', '800x600', '1024x768', '1280x768', '1280x960', '1280x1024', '1600x1200'];
const KEYBOARDS = ['auto', 'none', 'gr', 'gr129', 'gr453', 'de129', 'de453', 'us', 'us103', 'uk', 'uk166', 'fr', 'fr120', 'sg', 'sg150', 'sf', 'sf150', 'it', 'it141', 'sp', 'sp172', 'nl', 'nl143', 'dk', 'dk159', 'sv', 'sv153', 'no', 'no155', 'su', 'su153', 'po', 'po163', 'pl214', 'cz243', 'hu208', 'ru441'];

function editorFields() {
  const inst = state.settings?.installs || [];
  return {
    'Allgemein': [
      { key: 'name', label: 'Name', full: true },
      { key: 'folder', label: 'Spielordner (wird zu Laufwerk C:)', type: 'path', pick: 'folder', full: true },
      { key: 'exe', label: 'Start-Datei', type: 'path', pick: 'exe', hint: 'Relativ zum Spielordner, z. B. DOOM.EXE oder GAME\\START.BAT' },
      { key: 'exe_params', label: 'Startparameter (optional)', hint: 'Werden an die Start-Datei angehängt, z. B. -nosound' },
      { key: 'setup_exe', label: 'Setup-Datei (optional)', type: 'path', pick: 'exe', hint: 'Z. B. SETUP.EXE für die Soundkarten-Einrichtung' },
      { key: 'dosbox', label: 'DOSBox-Version', type: 'select', options: [['', 'Standard (' + installName('') + ')'], ...inst.map((i) => [i.id, i.name])] },
      { key: 'loadfix', label: 'loadfix verwenden („Packed file is corrupt“)', type: 'check' },
      { key: 'loadfix_kb', label: 'loadfix-Speicher (KB)', type: 'number', min: 1, max: 640 },
      { key: 'favorite', label: '★ Favorit', type: 'check' },
    ],
    'Infos': [
      { key: 'year', label: 'Jahr' },
      { key: 'genre', label: 'Genre', hint: 'Mehrere mit Komma trennen' },
      { key: 'developer', label: 'Entwickler' },
      { key: 'publisher', label: 'Publisher' },
      { key: 'description', label: 'Beschreibung', type: 'textarea', prose: true, full: true },
      { key: 'notes', label: 'Eigene Notizen', type: 'textarea', prose: true, full: true },
      { key: 'custom', label: 'Eigene Felder', type: 'custom', full: true },
    ],
    'Hardware': [
      { section: 'Grafik' },
      { key: 'machine', label: 'Grafikkarte', type: 'select', options: MACHINES },
      { section: 'CPU & Speicher' },
      { key: 'core', label: 'CPU-Kern', type: 'select', options: CORES },
      { key: 'cycles', label: 'CPU-Zyklen (Geschwindigkeit)', type: 'combo', options: ['auto', 'max', '350', '500', '750', '1000', '2000', '3000', '4000', '5000', '7500', '10000', '12500', '15000', '17500', '20000', '25000', '30000', '32500', '35000', '40000', '45000', '50000', '55000', '60000'], hint: 'Läuft ein Spiel zu schnell → kleinere Zahl. Eigene Werte über „Eigener Wert …“.' },
      { key: 'memsize', label: 'Arbeitsspeicher (MB)', type: 'number', min: 1, max: 256 },
      { section: 'DOS-Speicher' },
      { key: 'opt:dos.xms', label: 'XMS', type: 'select', options: TRI },
      { key: 'opt:dos.ems', label: 'EMS', type: 'select', options: TRI },
      { key: 'opt:dos.umb', label: 'UMB', type: 'select', options: TRI },
    ],
    'Anzeige': [
      { section: 'Allgemein' },
      { key: 'fullscreen', label: 'Im Vollbild starten', type: 'check' },
      { key: 'aspect', label: 'Seitenverhältnis 4:3 korrigieren', type: 'check' },
      { key: 'output', label: 'Ausgabe', type: 'select', options: OUTPUTS_CLASSIC, variants: ['classic'] },
      { key: 'output', label: 'Ausgabe', type: 'select', options: OUTPUTS_X, variants: ['x'] },
      { key: 'output', label: 'Ausgabe', type: 'select', options: OUTPUTS_STAGING, variants: ST },
      { key: 'fulldouble', label: 'Doppelte Pufferung (Vollbild)', type: 'check', variants: CL },
      { section: 'Skalierung', variants: CL },
      { key: 'scaler', label: 'Scaler', type: 'select', options: SCALERS, variants: CL },
      { key: 'scaler_forced', label: 'Scaler erzwingen („forced“)', type: 'check', variants: CL },
      { key: 'frameskip', label: 'Frameskip', type: 'select', options: opts(0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10), variants: CL },
      { section: 'Bildqualität', variants: ST },
      { key: 'shader', label: 'Shader', type: 'combo', options: ['crt-auto', 'crt-auto-machine', 'crt-auto-arcade', 'sharp', 'bilinear', 'nearest'], variants: ST, hint: 'crt-auto = Röhrenmonitor-Look (Standard), sharp = scharfe Pixel. Leer = Standard.' },
      { key: 'integer_scaling', label: 'Integer-Skalierung', type: 'select', options: [['', 'Standard'], ['auto', 'Automatisch'], ['vertical', 'Vertikal'], ['horizontal', 'Horizontal'], ['off', 'Aus']], variants: ST },
      { section: 'Auflösung' },
      { key: 'fullresolution', label: 'Vollbild-Auflösung', type: 'combo', options: RESOLUTIONS_FULL, hint: '0x0 oder desktop = Auflösung des Bildschirms. Eigene Werte als BreitexHöhe, z. B. 1440x1080.' },
      { key: 'windowresolution', label: 'Fenster-Auflösung', type: 'combo', options: RESOLUTIONS_WIN, variants: CL, hint: 'Wirkt nur, wenn die Ausgabe nicht „surface“ ist.' },
      { key: 'windowresolution', label: 'Fenster-Auflösung', type: 'combo', options: ['default', 'small', 'medium', 'large', ...RESOLUTIONS_WIN.slice(2)], variants: ST, hint: 'small/medium/large = relativ zur Bildschirmgröße.' },
    ],
    'Sound': [
      { section: 'Sound Blaster' },
      { key: 'sbtype', label: 'Soundkarte', type: 'select', options: SBTYPES },
      { key: 'opt:sblaster.sbbase', label: 'Adresse', type: 'select', options: opts(220, 240, 260, 280, '2a0', '2c0', '2e0', 300) },
      { key: 'opt:sblaster.irq', label: 'IRQ', type: 'select', options: opts(3, 5, 7, 9, 10, 11, 12) },
      { key: 'opt:sblaster.dma', label: 'DMA', type: 'select', options: opts(0, 1, 3, 5, 6, 7) },
      { key: 'opt:sblaster.hdma', label: 'High-DMA', type: 'select', options: opts(0, 1, 3, 5, 6, 7) },
      { key: 'opt:sblaster.oplmode', label: 'FM-Chip (OPL)', type: 'select', options: opts('auto', 'cms', 'opl2', 'dualopl2', 'opl3', 'none'), variants: ['classic'] },
      { key: 'opt:sblaster.oplmode', label: 'FM-Chip (OPL)', type: 'select', options: opts('auto', 'cms', 'opl2', 'dualopl2', 'opl3', 'opl3gold', 'esfm', 'none'), variants: ['x', 'staging'] },
      { key: 'opt:sblaster.oplemu', label: 'OPL-Emulation', type: 'select', options: opts('default', 'compat', 'fast', 'mame'), variants: CL },
      { section: 'Gravis Ultrasound' },
      { key: 'gus', label: 'Gravis Ultrasound aktivieren', type: 'check' },
      { key: 'opt:gus.ultradir', label: 'ULTRASND-Verzeichnis', variants: CL, hint: 'Standard: C:\\ULTRASND' },
      { section: 'MIDI' },
      { key: 'mpu401', label: 'MPU-401', type: 'select', options: MPU },
      { key: 'opt:midi.mididevice', label: 'MIDI-Gerät', type: 'combo', options: ['default', 'win32', 'alsa', 'oss', 'coreaudio', 'coremidi', 'mt32', 'fluidsynth', 'none'], variants: CL },
      { key: 'opt:midi.mididevice', label: 'MIDI-Gerät', type: 'combo', options: ['port', 'mt32', 'fluidsynth', 'soundcanvas', 'none'], variants: ST },
      { key: 'opt:midi.midiconfig', label: 'MIDI-Konfiguration', hint: 'Z. B. die Nummer des MIDI-Ports' },
      { section: 'Weitere' },
      { key: 'opt:mixer.rate', label: 'Abtastrate', type: 'select', options: opts(48000, 44100, 22050, 11025) },
      { key: 'opt:mixer.nosound', label: 'Ton komplett aus', type: 'select', options: TRI },
      { key: 'opt:speaker.pcspeaker', label: 'PC-Lautsprecher', type: 'select', options: TRI, variants: CL },
      { key: 'opt:speaker.tandy', label: 'Tandy-Sound', type: 'select', options: opts('auto', 'on', 'off'), variants: CL },
      { key: 'opt:speaker.disney', label: 'Disney Sound Source', type: 'select', options: TRI, variants: CL },
    ],
    'Eingabe': [
      { section: 'Maus' },
      { key: 'opt:sdl.autolock', label: 'Maus beim Klick einfangen', type: 'select', options: TRI, variants: CL },
      { key: 'opt:sdl.sensitivity', label: 'Mausempfindlichkeit (%)', type: 'combo', options: ['50', '100', '150', '200'], variants: CL },
      { key: 'opt:mouse.mouse_capture', label: 'Maus einfangen', type: 'select', options: opts(['seamless', 'Nahtlos'], ['onclick', 'Beim Klick'], ['onstart', 'Beim Start'], ['nomouse', 'Keine Maus']), variants: ST },
      { key: 'opt:mouse.mouse_sensitivity', label: 'Mausempfindlichkeit (%)', type: 'combo', options: ['50', '100', '150', '200'], variants: ST },
      { section: 'Tastatur' },
      { key: 'opt:dos.keyboardlayout', label: 'Tastaturlayout', type: 'combo', options: KEYBOARDS, variants: CL, hint: 'gr = Deutsch, us = Amerikanisch' },
      { key: 'opt:dos.keyboard_layout', label: 'Tastaturlayout', type: 'combo', options: KEYBOARDS, variants: ST, hint: 'gr = Deutsch, us = Amerikanisch' },
      { key: 'opt:sdl.usescancodes', label: 'Scancodes verwenden', type: 'select', options: TRI, variants: CL },
      { key: 'opt:sdl.mapperfile', label: 'Tastenbelegungs-Datei (Mapper)', full: true, hint: 'Eigene Mapper-Datei für dieses Spiel, z. B. C:\\DOSBox\\doom.map' },
      { section: 'Joystick' },
      { key: 'opt:joystick.joysticktype', label: 'Joystick-Typ', type: 'select', options: opts('auto', '2axis', '4axis', '4axis_2', 'fcs', 'ch', 'none'), variants: CL },
      { key: 'opt:joystick.joysticktype', label: 'Joystick-Typ', type: 'select', options: opts('auto', '2axis', '4axis', '4axis_2', 'fcs', 'ch', 'hidden', 'disabled'), variants: ST },
      { key: 'opt:joystick.timed', label: 'Zeitgesteuerte Achsen', type: 'select', options: TRI },
      { key: 'opt:joystick.autofire', label: 'Dauerfeuer', type: 'select', options: TRI },
      { key: 'opt:joystick.swap34', label: 'Achsen 3 und 4 tauschen', type: 'select', options: TRI },
      { key: 'opt:joystick.buttonwrap', label: 'Tasten umbrechen', type: 'select', options: TRI },
    ],
    'Laufwerke': [
      { key: 'cd_image', label: 'CD-/Disketten-Image (Schnellwahl)', type: 'path', pick: 'image', full: true, hint: '.iso/.cue wird zu D:, .img zu A:. Ein Ordner wird als CD-Laufwerk D: eingebunden.' },
      { key: 'mounts', label: 'Weitere Laufwerke', type: 'mounts', full: true },
    ],
    'Erweitert': [
      { section: 'Netzwerk & Schnittstellen' },
      { key: 'opt:ipx.ipx', label: 'IPX-Netzwerk', type: 'select', options: TRI },
      { key: 'opt:serial.serial1', label: 'COM1', type: 'combo', options: ['dummy', 'disabled', 'modem', 'nullmodem', 'directserial realport:COM1'] },
      { key: 'opt:serial.serial2', label: 'COM2', type: 'combo', options: ['dummy', 'disabled', 'modem', 'nullmodem', 'directserial realport:COM2'] },
      { section: 'Autoexec' },
      { key: 'autoexec_before', label: 'Befehle vor dem Spielstart', type: 'textarea', full: true },
      { key: 'autoexec_after', label: 'Befehle nach dem Spiel', type: 'textarea', full: true },
      { key: 'exit_after', label: 'DOSBox nach Spielende automatisch schließen', type: 'check', full: true },
      { section: 'Eigene Einstellungen' },
      { key: 'extra_conf', label: 'Zusätzliche DOSBox-Einstellungen (.conf-Zeilen)', type: 'textarea', full: true, hint: 'Für alles, was oben fehlt. Abschnitte in eckigen Klammern, z. B.\n[sdl]\nfullresolution = desktop' },
    ],
  };
}

function fieldHTML(f, g) {
  const vattr = f.variants ? ` data-variants="${f.variants.join(' ')}"` : '';
  if (f.section) return `<div class="section-title"${vattr}>${esc(f.section)}</div>`;
  return fieldInner(f, g).replace(/^<div class="([^"]*)"/, `<div class="$1"${vattr}`);
}
const fieldId = (f) => 'f_' + f.key.replace(/[:.]/g, '_') + (f.variants ? '_' + f.variants.join('_') : '');
const fieldValue = (f, g) => (f.key.startsWith('opt:') ? (g.opts || {})[f.key.slice(4)] ?? '' : g[f.key] ?? '');

const DRIVES = 'ABDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
const MOUNT_KINDS = [['dir', 'Ordner'], ['cdrom', 'Ordner als CD-Laufwerk'], ['floppy', 'Ordner als Diskette'], ['iso', 'CD-Image (ISO/CUE)'], ['floppyimg', 'Disketten-Image (IMG)']];
function mountRow(m) {
  return `<div class="mount-row">
    <select class="select" data-m="drive">${DRIVES.map((d) => `<option${d === m.drive ? ' selected' : ''}>${d}</option>`).join('')}</select>
    <select class="select" data-m="kind">${MOUNT_KINDS.map(([k, l]) => `<option value="${k}"${k === m.kind ? ' selected' : ''}>${l}</option>`).join('')}</select>
    <div class="path-row"><input class="input" data-m="path" value="${esc(m.path)}" placeholder="Pfad" spellcheck="false"><button class="btn" type="button" data-mpick>…</button></div>
    <input class="input" data-m="label" value="${esc(m.label)}" placeholder="Name (optional)" maxlength="11">
    <button class="btn danger" type="button" data-mdel title="Entfernen">✕</button>
  </div>`;
}

function fieldInner(f, g) {
  const v = fieldValue(f, g);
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
    case 'combo': {
      // Auswahlliste wie in DBGL – plus „Eigener Wert …“ für alles, was nicht in der Liste steht
      const val = String(v);
      const known = val === '' || f.options.includes(val);
      const opt = (o, lab = o) => `<option value="${esc(o)}"${o === val ? ' selected' : ''}>${esc(lab)}</option>`;
      return `<div class="${cls}"><label for="${id}">${esc(f.label)}</label>
        <div class="combo"><select id="${id}" data-combo>${opt('', 'Standard')}${f.options.map((o) => opt(o)).join('')}
          <option value="__custom"${known ? '' : ' selected'}>Eigener Wert …</option></select>
          <input class="input${known ? ' hidden' : ''}" id="${id}_custom" value="${known ? '' : esc(val)}" placeholder="Wert eingeben" spellcheck="false"></div>${hint}</div>`;
    }
    case 'number':
      return `<div class="${cls}"><label for="${id}">${esc(f.label)}</label><input class="input" type="number" id="${id}" value="${esc(v)}" min="${f.min}" max="${f.max}">${hint}</div>`;
    case 'custom': {
      const row = (k = '', v = '') => `<div class="custom-row"><input class="input" data-ck list="customLabels" value="${esc(k)}" placeholder="Feld, z. B. Status"><input class="input" data-cv value="${esc(v)}" placeholder="Wert"><button class="btn danger" type="button" data-cdel>✕</button></div>`;
      return `<div class="${cls}"><label>${esc(f.label)}</label><div class="customs" id="${id}">${Object.entries(g.custom || {}).map(([k, v]) => row(k, v)).join('')}</div>
        <datalist id="customLabels">${customLabels().map((l) => `<option value="${esc(l)}">`).join('')}</datalist>
        <div><button class="btn" type="button" id="cAdd">+ Feld hinzufügen</button></div>
        <div class="hint">Frei benennbare Felder, z. B. „Status: Durchgespielt“ oder „Sammlung: Big Box“. Danach kannst du oben in der Bibliothek danach filtern.</div>
        <template id="cRowTpl">${row()}</template></div>`;
    }
    case 'mounts':
      return `<div class="${cls}"><label>${esc(f.label)}</label><div class="mounts" id="${id}">${(g.mounts || []).map(mountRow).join('')}</div>
        <div><button class="btn" type="button" id="mAdd">+ Laufwerk hinzufügen</button></div>
        <div class="hint">Laufwerk C: ist immer der Spielordner. Ordner und Images werden beim Start eingebunden.</div></div>`;
    default:
      return `<div class="${cls}"><label for="${id}">${esc(f.label)}</label><input class="input" id="${id}" value="${esc(v)}">${hint}</div>`;
  }
}

const TEMPLATE_KEYS = ['dosbox', 'machine', 'core', 'cycles', 'memsize', 'sbtype', 'gus', 'mpu401', 'fullscreen', 'aspect', 'output', 'frameskip', 'scaler', 'scaler_forced', 'fullresolution', 'windowresolution', 'fulldouble', 'shader', 'integer_scaling', 'loadfix', 'loadfix_kb', 'exit_after', 'extra_conf'];
const DEFAULTS = { loadfix_kb: 64, exe_params: '', mounts: [], opts: {}, output: '', scaler: '', frameskip: '', shader: '', integer_scaling: '', fullresolution: '', windowresolution: '', machine: 'svga_s3', core: 'auto', cycles: 'auto', memsize: 16, sbtype: 'sb16', mpu401: 'intelligent', aspect: true, exit_after: true, dosbox: '' };

/* ---------------------------------------------------------------- Vorlagen */
// Eingebaute Epochen-Vorlagen: zeitgemäße Hardware. „from/to“ = Erscheinungsjahre für die automatische Wahl.
const ERAS = [
  { id: 'era-xt', name: 'IBM PC/XT · 8088 4,77 MHz · CGA · PC-Lautsprecher', years: '–1984', from: 0, to: 1984,
    values: { machine: 'cga', core: 'normal', cycles: '300', memsize: 1, sbtype: 'none', gus: false, mpu401: 'none' } },
  { id: 'era-pcjr', name: 'IBM PCjr · 8088 4,77 MHz · PCjr-Grafik & -Sound', years: '1984',
    values: { machine: 'pcjr', core: 'normal', cycles: '300', memsize: 1, sbtype: 'none', gus: false, mpu401: 'none' } },
  { id: 'era-herc', name: 'Turbo-XT · 8088 8 MHz · Hercules · PC-Lautsprecher', years: '1984–87',
    values: { machine: 'hercules', core: 'normal', cycles: '500', memsize: 1, sbtype: 'none', gus: false, mpu401: 'none' } },
  { id: 'era-tandy', name: 'Tandy 1000 · 8088 7 MHz · Tandy-Grafik & -Sound', years: '1985–88',
    values: { machine: 'tandy', core: 'normal', cycles: '500', memsize: 1, sbtype: 'none', gus: false, mpu401: 'none', opts: { 'speaker.tandy': 'on' } } },
  { id: 'era-at', name: 'IBM AT · 286 12 MHz · EGA · AdLib', years: '1985–88', from: 1985, to: 1988,
    values: { machine: 'ega', core: 'normal', cycles: '1800', memsize: 1, sbtype: 'sb1', gus: false, mpu401: 'none', opts: { 'sblaster.oplmode': 'opl2' } } },
  { id: 'era-386sx', name: '386SX 20 MHz · VGA · Sound Blaster 2.0', years: '1989–90', from: 1989, to: 1990,
    values: { machine: 'vgaonly', core: 'normal', cycles: '4000', memsize: 2, sbtype: 'sb2', gus: false, mpu401: 'intelligent' } },
  { id: 'era-386dx', name: '386DX 40 MHz · SVGA · Sound Blaster Pro', years: '1991–92', from: 1991, to: 1992,
    values: { machine: 'svga_s3', core: 'auto', cycles: '9000', memsize: 8, sbtype: 'sbpro2', gus: false, mpu401: 'intelligent' } },
  { id: 'era-486', name: '486DX2 66 MHz · SVGA · Sound Blaster 16', years: '1993–94', from: 1993, to: 1994,
    values: { machine: 'svga_s3', core: 'auto', cycles: '25000', memsize: 16, sbtype: 'sb16', gus: false, mpu401: 'intelligent' } },
  { id: 'era-p75', name: 'Pentium 75 MHz · SVGA · Sound Blaster 16', years: '1995', from: 1995, to: 1995,
    values: { machine: 'svga_s3', core: 'dynamic', cycles: '40000', memsize: 16, sbtype: 'sb16', gus: false, mpu401: 'intelligent' } },
  { id: 'era-p166', name: 'Pentium 166 MHz · SVGA · Sound Blaster 16', years: 'ab 1996', from: 1996, to: 9999,
    values: { machine: 'svga_s3', core: 'dynamic', cycles: 'max', memsize: 32, sbtype: 'sb16', gus: false, mpu401: 'intelligent' } },
];
const eraFor = (year) => {
  const y = parseInt(String(year || '').match(/\d{4}/)?.[0]);
  return y ? ERAS.find((e) => e.from !== undefined && y >= e.from && y <= e.to) : null;
};
const allTemplates = () => [...ERAS, ...(state.settings?.templates || [])];
const templateById = (id) => allTemplates().find((t) => t.id === id);
// Hat ein Spiel noch die Hardware-Standardwerte? Dann lohnt der Vorschlag nach Jahr.
const hasDefaultHardware = (g) => g.machine === 'svga_s3' && g.cycles === 'auto' && g.sbtype === 'sb16' && Number(g.memsize) === 16 && g.core === 'auto';
function templateOptions(withAuto, year) {
  const era = withAuto && eraFor(year);
  const own = state.settings?.templates || [];
  return `<option value="">— Vorlage wählen —</option>
    ${withAuto ? `<option value="__auto">Automatisch nach Erscheinungsjahr${era ? ` (${esc(era.years)}: ${esc(era.name.split(' · ')[0])})` : ''}</option>` : ''}
    <optgroup label="Epochen">${ERAS.map((e) => `<option value="${e.id}">${esc(e.years)} · ${esc(e.name)}</option>`).join('')}</optgroup>
    ${own.length ? `<optgroup label="Eigene Vorlagen">${own.map((t) => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join('')}</optgroup>` : ''}`;
}

function openEditor(game) {
  const isNew = !game || !game.id;
  const g = { ...DEFAULTS, ...(game || {}) };
  const tabs = editorFields();
  const names = Object.keys(tabs);
  const box = modal(`
    <div class="m-head"><h2>${isNew ? 'Spiel hinzufügen' : 'Bearbeiten – ' + esc(g.name)}</h2><button class="x" data-close>×</button></div>
    <div class="tpl-bar">
      <span class="help">Vorlage</span>
      <select class="select" id="eTpl">${templateOptions(true, g.year)}</select>
      <button class="btn" id="eTplApply">Anwenden</button>
      <span class="spacer"></span>
      <span id="eTplSaveWrap"><button class="btn ghost" id="eTplSave">Als Vorlage speichern …</button></span>
    </div>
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
  $$('[data-combo]', box).forEach((sel) => sel.addEventListener('change', () => {
    const inp = $('#' + sel.id + '_custom', box);
    inp.classList.toggle('hidden', sel.value !== '__custom');
    if (sel.value === '__custom') inp.focus();
  }));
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

  // Laufwerksliste
  const mountsEl = $('#f_mounts', box);
  const wireMount = (row) => {
    $('[data-mdel]', row).onclick = () => row.remove();
    $('[data-mpick]', row).onclick = async () => {
      const kind = $('[data-m=kind]', row).value;
      const input = $('[data-m=path]', row);
      try {
        const { path } = await api('POST', '/pick', { kind: ['iso', 'floppyimg'].includes(kind) ? 'image' : 'folder', start: dirname(input.value) });
        if (path) input.value = path;
      } catch (e) { fail(e); }
    };
  };
  $$('.mount-row', mountsEl).forEach(wireMount);
  $('#mAdd', box).onclick = () => {
    const used = new Set($$('[data-m=drive]', mountsEl).map((s) => s.value));
    const drive = 'DEFGHIJKLMNOPQRSTUVWXYZAB'.split('').find((d) => !used.has(d)) || 'E';
    mountsEl.insertAdjacentHTML('beforeend', mountRow({ drive, kind: 'dir', path: '', label: '' }));
    wireMount(mountsEl.lastElementChild);
  };

  // Feldwert setzen (für Vorlagen) – alle Varianten-Kopien eines Feldes
  const setField = (key, value) => {
    Object.values(tabs).flat().filter((f) => f.key === key).forEach((f) => {
      const el = $('#' + fieldId(f), box);
      if (!el) return;
      if (f.type === 'check') el.checked = !!value;
      else if (f.type === 'combo') {
        const v = String(value ?? '');
        const known = v === '' || f.options.includes(v);
        el.value = known ? v : '__custom';
        const inp = $('#' + fieldId(f) + '_custom', box);
        inp.value = known ? '' : v;
        inp.classList.toggle('hidden', known);
      } else el.value = String(value ?? '');
    });
  };
  const applyTemplate = (t) => {
    Object.entries(t.values).forEach(([k, v]) => {
      if (k === 'opts') Object.entries(v).forEach(([ok, ov]) => setField('opt:' + ok, ov));
      else setField(k, v);
    });
    applyVariant();
  };
  $('#eTplApply', box).onclick = () => {
    const id = $('#eTpl', box).value;
    if (!id) return;
    const t = id === '__auto' ? eraFor($('#f_year', box).value) : templateById(id);
    if (!t) return toast('Für die automatische Wahl bitte unter „Infos“ das Erscheinungsjahr eintragen.', 'error');
    applyTemplate(t);
    toast(`Vorlage „${t.name}“ eingesetzt – mit Speichern übernehmen`, 'ok');
  };
  $('#eTplSave', box).onclick = () => {
    const wrap = $('#eTplSaveWrap', box);
    wrap.innerHTML = `<input class="input" id="eTplName" placeholder="Name der Vorlage" style="width:200px"> <button class="btn primary" id="eTplOk">Speichern</button>`;
    $('#eTplName', box).focus();
    const save = async () => {
      const name = $('#eTplName', box).value.trim();
      if (!name) return;
      const data = collect();
      const values = Object.fromEntries(Object.entries(data).filter(([k]) => TEMPLATE_KEYS.includes(k)));
      values.opts = Object.fromEntries(Object.entries(data.opts).filter(([, v]) => v !== ''));
      try {
        const templates = [...(state.settings.templates || []), { id: '', name, values }];
        state.settings = await api('PUT', '/settings', { templates });
        $('#eTpl', box).innerHTML = templateOptions(true, $('#f_year', box).value);
        wrap.innerHTML = '<span class="help">✓ Vorlage gespeichert</span>';
      } catch (e) { fail(e); }
    };
    $('#eTplOk', box).onclick = save;
    $('#eTplName', box).onkeydown = (e) => { if (e.key === 'Enter') save(); };
  };

  // Eigene Felder
  const customsEl = $('#f_custom', box);
  const wireCustom = (row) => ($('[data-cdel]', row).onclick = () => row.remove());
  $$('.custom-row', customsEl).forEach(wireCustom);
  $('#cAdd', box).onclick = () => { customsEl.insertAdjacentHTML('beforeend', $('#cRowTpl', box).innerHTML); wireCustom(customsEl.lastElementChild); $('[data-ck]', customsEl.lastElementChild).focus(); };

  $('#eCancel', box).onclick = () => (isNew ? closeModal() : openDetail(g.id));
  const collect = () => {
    const data = { opts: {} };
    const variant = currentVariant();
    Object.values(tabs).flat().forEach((f) => {
      if (!f.key || f.type === 'mounts' || f.type === 'custom') return;
      const isOpt = f.key.startsWith('opt:');
      if (f.variants && !f.variants.includes(variant)) {
        // Einstellungen anderer DOSBox-Varianten entfernen, sofern die aktuelle sie nicht auch hat
        if (isOpt && !(f.key.slice(4) in data.opts)) data.opts[f.key.slice(4)] = '';
        return;
      }
      const el = $('#' + fieldId(f), box);
      let val = f.type === 'check' ? el.checked : f.type === 'number' ? Number(el.value) : el.value;
      if (f.type === 'combo' && val === '__custom') val = $('#' + fieldId(f) + '_custom', box).value.trim();
      if (isOpt) data.opts[f.key.slice(4)] = val;
      else data[f.key] = val;
    });
    data.mounts = $$('.mount-row', mountsEl).map((row) => Object.fromEntries($$('[data-m]', row).map((el) => [el.dataset.m, el.value.trim()])));
    // Eigene Felder: entfernte Felder mit leerem Wert schicken (= löschen)
    data.custom = Object.fromEntries(Object.keys(g.custom || {}).map((k) => [k, '']));
    $$('.custom-row', customsEl).forEach((row) => { const k = $('[data-ck]', row).value.trim(); if (k) data.custom[k] = $('[data-cv]', row).value.trim(); });
    return data;
  };
  $('#eSave', box).onclick = async () => {
    const data = collect();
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
        <h3>🕹 Spiel-Overlay</h3>
        <label class="check"><input type="checkbox" id="sOverlayOn" ${s.overlay_off ? '' : 'checked'}> Overlay während des Spielens aktivieren</label>
        <p class="help">Öffnen mit <b>Select + Start</b> (bzw. Xbox-/PS-Taste) am Gamepad oder <b>Strg + Alt + Leertaste</b>. Bildschirmtastatur, Schnelltasten (Esc, F1–F12, J/N …), Handbuch-Seiten und Schnellaktionen – die Tasten werden danach ins Spiel getippt.
        Funktioniert über DOSBox im Fenster oder im Vollbild auf Desktop-Auflösung; im „exklusiven“ Vollbild alter DOSBox-Versionen kann es verdeckt sein.</p>
      </div>
      <div class="box">
        <h3>🎮 Couch-Modus</h3>
        <label class="check"><input type="checkbox" id="sCouchStart" ${restore('couchStart') === '1' ? 'checked' : ''}> Beim Programmstart direkt im Couch-Modus öffnen</label>
        <p class="help">Vollbild-Oberfläche für den Fernseher, bedienbar mit Gamepad (Xbox/PlayStation) oder Tastatur. Öffnen mit 🎮 oder F10, verlassen mit B bzw. Esc.</p>
      </div>
      <div class="box">
        <h3>⏳ Spielstand-Zeitmaschine</h3>
        <label class="check"><input type="checkbox" id="sSavesOn" ${s.saves_off ? '' : 'checked'}> Spielstände nach jedem Spielen automatisch sichern</label>
        <p class="help">Sicherungsordner – z. B. ein Ordner in OneDrive oder Dropbox, dann sind die Spielstände auch auf anderen PCs da. Leer = <code>${esc(s.saves_default || '')}</code></p>
        <div class="path-row"><input class="input" id="sSavesDir" value="${esc(s.saves_dir || '')}" placeholder="Standard-Ordner" spellcheck="false"><button class="btn" id="sSavesPick">…</button></div>
      </div>
      <div class="box">
        <h3>Eigene Vorlagen</h3>
        <p class="help">Eigene Vorlagen legst du im Bearbeiten-Dialog eines Spiels mit „Als Vorlage speichern …“ an.</p>
        <div id="tplList"></div>
      </div>
      <div class="box">
        <h3>📦 Gamepacks</h3>
        <p class="help">Ein Gamepack enthält ein Spiel mit allen Einstellungen und Bildern als ZIP-Datei. Exportieren kannst du es in der Spielansicht.</p>
        <button class="btn" id="sPack">Gamepack importieren …</button>
      </div>
      <div class="box">
        <h3>Import aus DBGL</h3>
        <p class="help">Übernimmt deine Spiele aus dem DOSBox Game Launcher – mit Einstellungen, Infos, Statistik und Covern.</p>
        <button class="btn" id="sDbgl">DBGL-Sammlung importieren …</button>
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
  $('#sDbgl', box).onclick = openDbglImport;
  $('#sPack', box).onclick = openImportPack;
  $('#sSavesPick', box).onclick = async () => {
    try { const { path } = await api('POST', '/pick', { kind: 'folder', start: $('#sSavesDir', box).value }); if (path) $('#sSavesDir', box).value = path; } catch (e) { fail(e); }
  };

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
  const renderTpl = () => {
    const el = $('#tplList', box);
    el.innerHTML = s.templates?.length
      ? s.templates.map((t, i) => `<div class="tpl-row"><span>${esc(t.name)}</span><button class="btn danger" data-tdel="${i}" title="Löschen">✕</button></div>`).join('')
      : '<p class="help">Noch keine eigenen Vorlagen.</p>';
    $$('[data-tdel]', el).forEach((b) => (b.onclick = () => { s.templates.splice(+b.dataset.tdel, 1); renderTpl(); }));
  };
  renderTpl();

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
        installs: s.installs, default_install: s.default_install, templates: s.templates || [],
        saves_off: !$('#sSavesOn', box).checked, saves_dir: $('#sSavesDir', box).value, overlay_off: !$('#sOverlayOn', box).checked,
        moby_api_key: $('#sMoby', box).value, igdb_client_id: $('#sIgdbId', box).value, igdb_client_secret: $('#sIgdbSec', box).value,
      });
      state.status = await api('GET', '/status');
      save('couchStart', $('#sCouchStart', box).checked ? '1' : '0');
      renderBanner();
      toast('Einstellungen gespeichert', 'ok');
      closeModal();
    } catch (e) { fail(e); }
  };
}

/* ---------------------------------------------------------------- Screenshots */
const shotUrl = (id, name) => (IS_WINDOWS ? 'http://shot.localhost/' : 'shot://localhost/') + encodeURIComponent(id) + '/' + encodeURIComponent(name);
async function loadShots(id, el) {
  let shots = [];
  try { shots = await invoke('list_captures', { id }); } catch { /* egal */ }
  el.innerHTML = `<div class="shots-head"><b>Bilder & Screenshots</b> <span class="help">${shots.length ? shots.length + ' · ' : ''}In DOSBox mit Strg+F5 aufnehmen</span>
      <span class="spacer"></span><button class="btn ghost" id="shDir">📁 Ordner</button></div>
    ${shots.length ? `<div class="shot-strip">${shots.map((sh, i) => `<img src="${shotUrl(id, sh.name)}" data-shot="${i}" loading="lazy" title="${esc(sh.name)}">`).join('')}</div>` : ''}`;
  $('#shDir', el).onclick = () => invoke('open_captures_dir', { id }).catch((e) => toast(String(e), 'error'));
  $$('[data-shot]', el).forEach((img) => (img.onclick = () => openLightbox(id, shots, +img.dataset.shot)));
}
function openLightbox(id, shots, i) {
  const lb = document.createElement('div');
  lb.className = 'lightbox';
  const show = () => {
    const sh = shots[i];
    lb.innerHTML = `<img src="${shotUrl(id, sh.name)}">
      <div class="lb-bar"><span>${esc(sh.name)} · ${i + 1}/${shots.length}</span><span class="spacer"></span>
        <button class="btn" data-lb="cover">Als Cover verwenden</button><button class="btn" data-lb="prev">‹</button><button class="btn" data-lb="next">›</button><button class="btn" data-lb="close">✕</button></div>`;
  };
  const close = () => { lb.remove(); document.removeEventListener('keydown', key, true); };
  const key = (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); close(); }
    if (e.key === 'ArrowRight') { i = (i + 1) % shots.length; show(); }
    if (e.key === 'ArrowLeft') { i = (i - 1 + shots.length) % shots.length; show(); }
  };
  lb.onclick = async (e) => {
    const a = e.target.closest('[data-lb]')?.dataset.lb;
    if (!a) { if (e.target === lb) close(); return; }
    if (a === 'close') close();
    if (a === 'next') { i = (i + 1) % shots.length; show(); }
    if (a === 'prev') { i = (i - 1 + shots.length) % shots.length; show(); }
    if (a === 'cover') {
      try { await invoke('cover_from_capture', { id, name: shots[i].name }); toast('Cover übernommen', 'ok'); close(); await reloadGames(); openDetail(id); } catch (err) { toast(String(err), 'error'); }
    }
  };
  document.addEventListener('keydown', key, true);
  show();
  document.body.append(lb);
}

/* ---------------------------------------------------------------- Gamepacks */
function openExportPack(id) {
  const g = gameById(id);
  const box = modal(`
    <div class="m-head"><h2>📦 Gamepack – ${esc(g.name)}</h2><button class="x" data-close>×</button></div>
    <div class="m-body">
      <p class="help">Packt das Spiel mit allen Einstellungen, Laufwerken, CD-Images und dem Cover in eine einzige ZIP-Datei – ideal als Sicherung oder für einen anderen PC.
      Mit „Gamepack importieren“ (⚙ Einstellungen) ist es dort sofort spielbereit.</p>
      <label class="check"><input type="checkbox" id="pkCaps" checked> Screenshots und Scans mitnehmen</label>
      <p class="help">Spielzeit und Statistik werden nicht mitgenommen. Bitte gib Gamepacks nur weiter, wenn du das darfst (z. B. Freeware) – kommerzielle Spiele nur als eigene Sicherung.</p>
      <div id="pkOut"></div>
    </div>
    <div class="m-foot"><button class="btn left" id="pkBack">← Zurück zum Spiel</button><button class="btn primary" id="pkGo">Speichern unter …</button></div>`, 'narrow');
  $('#pkBack', box).onclick = () => openDetail(id);
  $('#pkGo', box).onclick = async () => {
    const btn = $('#pkGo', box);
    try {
      const path = await invoke('pick_save', { name: g.name.replace(/[^\p{L}\p{N} ._()-]/gu, '_') + '.zip' });
      if (!path) return;
      btn.disabled = true; btn.textContent = 'Packe …';
      $('#pkOut', box).innerHTML = '<div class="spinner"></div><p class="help" style="text-align:center">Je nach Größe des Spiels kann das etwas dauern.</p>';
      const n = await invoke('export_pack', { id, path, captures: $('#pkCaps', box).checked });
      $('#pkOut', box).innerHTML = `<div class="box"><h3>✓ Gamepack gespeichert</h3><p class="help">${n} Dateien · ${esc(path)}</p></div>`;
      btn.textContent = 'Fertig';
    } catch (e) { $('#pkOut', box).innerHTML = `<p class="bad">${esc(String(e))}</p>`; btn.disabled = false; btn.textContent = 'Speichern unter …'; }
  };
}

function openImportPack() {
  const box = modal(`
    <div class="m-head"><h2>📦 Gamepack importieren</h2><button class="x" data-close>×</button></div>
    <div class="m-body">
      <div class="field"><label>Gamepack (ZIP-Datei)</label><div class="path-row"><input class="input" id="ipFile" spellcheck="false"><button class="btn" id="ipFilePick">…</button></div></div>
      <div class="field" style="margin-top:12px"><label>Spiele-Ordner, in den entpackt wird</label><div class="path-row"><input class="input" id="ipDir" value="${esc(restore('packDir') || '')}" spellcheck="false"><button class="btn" id="ipDirPick">…</button></div>
        <div class="hint">Das Spiel landet dort in einem eigenen Unterordner. Vorhandenes wird nicht überschrieben.</div></div>
      <div id="ipOut" style="margin-top:12px"></div>
    </div>
    <div class="m-foot"><button class="btn left" data-close>Schließen</button><button class="btn primary" id="ipGo">Importieren</button></div>`, 'narrow');
  $('#ipFilePick', box).onclick = async () => { try { const { path } = await api('POST', '/pick', { kind: 'zip', start: '' }); if (path) $('#ipFile', box).value = path; } catch (e) { fail(e); } };
  $('#ipDirPick', box).onclick = async () => { try { const { path } = await api('POST', '/pick', { kind: 'folder', start: $('#ipDir', box).value }); if (path) $('#ipDir', box).value = path; } catch (e) { fail(e); } };
  $('#ipGo', box).onclick = async () => {
    const btn = $('#ipGo', box);
    btn.disabled = true; btn.textContent = 'Entpacke …';
    $('#ipOut', box).innerHTML = '<div class="spinner"></div>';
    try {
      const g = await invoke('import_pack', { path: $('#ipFile', box).value, target: $('#ipDir', box).value });
      save('packDir', $('#ipDir', box).value);
      await reloadGames();
      toast(`„${g.name}“ importiert`, 'ok');
      openDetail(g.id);
    } catch (e) { $('#ipOut', box).innerHTML = `<p class="bad">${esc(String(e))}</p>`; btn.disabled = false; btn.textContent = 'Importieren'; }
  };
}

/* ---------------------------------------------------------------- Community-Konfigurationen */
const SUMMARY_KEYS = [['machine', 'Grafik'], ['cycles', 'Zyklen'], ['core', 'Kern'], ['memsize', 'RAM'], ['sbtype', 'Sound'], ['gus', 'GUS'], ['output', 'Ausgabe'], ['scaler', 'Scaler'], ['shader', 'Shader']];
const summarize = (v) => SUMMARY_KEYS.filter(([k]) => v[k] !== undefined && v[k] !== '').map(([k, l]) => `${l}: ${v[k]}${k === 'memsize' ? ' MB' : ''}`).concat(v.opts ? Object.entries(v.opts).map(([k, x]) => `${k.split('.')[1]}=${x}`) : []).join(' · ');

async function openCommunity(id) {
  const g = gameById(id);
  const info = await invoke('community_info');
  const inst = (state.settings?.installs || []).find((i) => i.id === g.dosbox) || (state.settings?.installs || []).find((i) => i.id === state.settings.default_install);
  const variant = inst?.variant || 'staging';
  const box = modal(`
    <div class="m-head"><h2>👥 Community – ${esc(g.name)}</h2><button class="x" data-close>×</button></div>
    <div class="tabs"><button class="tab active" data-t="find">Konfigurationen finden</button><button class="tab" data-t="share">Meine teilen</button></div>
    <div class="m-body">
      <div data-p="find">
        <p class="help">Erprobte Einstellungen anderer Spieler. Übernommen werden nur technische Einstellungen (Grafik, CPU, Sound, Eingabe) – keine Pfade und keine Befehle. Deine Ordner und Start-Dateien bleiben unverändert.</p>
        <div class="scrape-bar"><input class="input" id="coQ" value="${esc(g.name)}"><button class="btn primary" id="coGo">Suchen</button></div>
        <div id="coOut"></div>
      </div>
      <div data-p="share" style="display:none">
        <p class="help">Läuft das Spiel bei dir gut? Teile deine Einstellungen. Sie werden auf der GitHub-Seite des Projekts veröffentlicht – dafür brauchst du ein (kostenloses) GitHub-Konto. Geteilt wird nur Technik, keine Pfade.</p>
        <div class="field full"><label>Wie gut läuft es? (optional)</label><textarea class="prose" id="coNote" placeholder="z. B. Läuft perfekt inkl. Musik; im Setup Sound Blaster 16, 220/7/1 wählen."></textarea></div>
        <div class="box" style="margin-top:12px"><h3>Was geteilt wird</h3><div id="coShareSum" class="help">…</div></div>
        <button class="btn primary" id="coShare">Auf GitHub veröffentlichen ↗</button>
        <p class="help" style="margin-top:8px">Es öffnet sich dein Browser mit einem fertig ausgefüllten Beitrag – du musst ihn dort nur noch absenden.</p>
      </div>
    </div>
    <div class="m-foot"><button class="btn left" id="coBack">← Zurück zum Spiel</button><button class="btn" id="coWeb">Alle auf GitHub ansehen ↗</button></div>`, 'wide');
  $$('.tab', box).forEach((t) => (t.onclick = () => {
    $$('.tab', box).forEach((x) => x.classList.toggle('active', x === t));
    $$('[data-p]', box).forEach((p) => (p.style.display = p.dataset.p === t.dataset.t ? '' : 'none'));
  }));
  $('#coBack', box).onclick = () => openDetail(id);
  $('#coWeb', box).onclick = () => openExternal(`https://github.com/${info.repo}/issues?q=${encodeURIComponent(`is:issue "${info.prefix}"`)}`);

  const out = $('#coOut', box);
  const search = async () => {
    out.innerHTML = '<div class="spinner"></div>';
    try {
      const list = await invoke('community_search', { query: $('#coQ', box).value });
      if (!list.length) { out.innerHTML = '<p class="help">Noch keine Konfiguration gefunden. Läuft das Spiel bei dir gut, teile doch deine!</p>'; return; }
      out.innerHTML = list.map((e, i) => `<div class="co-entry">
        <div class="co-main"><b>${esc(e.title)}</b>
          <span class="help">von ${esc(e.author)} · ${esc(e.created)}${e.variant ? ' · ' + esc(e.variant) : ''} · 👍 ${e.likes}</span>
          <div class="co-sum">${esc(summarize(e.values))}</div>
          ${e.notes ? `<div class="co-notes">${esc(e.notes)}</div>` : ''}</div>
        <div class="snap-act"><button class="btn primary" data-co="${i}">Übernehmen</button>${e.url ? `<button class="btn ghost" data-cou="${i}" title="Auf GitHub ansehen / bewerten">↗</button>` : ''}</div></div>`).join('');
      $$('[data-co]', out).forEach((b) => (b.onclick = async () => {
        try { await api('PUT', `/games/${id}`, list[+b.dataset.co].values); await reloadGames(); toast('Konfiguration übernommen – probier es aus!', 'ok'); } catch (e) { fail(e); }
      }));
      $$('[data-cou]', out).forEach((b) => (b.onclick = () => openExternal(list[+b.dataset.cou].url)));
    } catch (e) { out.innerHTML = `<p class="bad">${esc(String(e))}</p>`; }
  };
  $('#coGo', box).onclick = search;
  $('#coQ', box).onkeydown = (e) => { if (e.key === 'Enter') search(); };
  search();

  // Teilen
  const raw = Object.fromEntries(['machine', 'core', 'cycles', 'memsize', 'sbtype', 'gus', 'mpu401', 'fullscreen', 'aspect', 'output', 'frameskip', 'scaler', 'scaler_forced', 'fullresolution', 'windowresolution', 'fulldouble', 'shader', 'integer_scaling', 'loadfix', 'loadfix_kb'].map((k) => [k, g[k]]).filter(([, v]) => v !== '' && v !== undefined && v !== null));
  raw.opts = g.opts || {};
  let values = null;
  try { values = await invoke('community_sanitize', { values: raw }); $('#coShareSum', box).textContent = summarize(values); } catch (e) { $('#coShareSum', box).textContent = String(e); }
  $('#coShare', box).onclick = () => {
    if (!values) return;
    const data = { app: 'dos-launcher', game: { name: g.name, year: g.year || '' }, variant, values };
    const note = $('#coNote', box).value.trim();
    const body = `${note || 'Diese Einstellungen funktionieren bei mir gut.'}\n\n\`\`\`json\n${JSON.stringify(data, null, 1)}\n\`\`\`\n\n_Geteilt mit DOS-Launcher – in der Spielansicht unter „👥 Community“ übernehmen._`;
    const title = `${info.prefix} ${g.name}${g.year ? ' (' + g.year + ')' : ''} – ${installName(g.dosbox).replace(' (Standard)', '')}`;
    openExternal(`https://github.com/${info.repo}/issues/new?title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`);
  };
}

/* ---------------------------------------------------------------- Mehrspieler (IPX) */
function openMultiplayer(id) {
  const g = gameById(id);
  const last = restore('net_' + id) || '';
  const box = modal(`
    <div class="m-head"><h2>🌐 Mehrspieler – ${esc(g.name)}</h2><button class="x" data-close>×</button></div>
    <div class="tabs"><button class="tab active" data-t="host">Spiel hosten</button><button class="tab" data-t="join">Beitreten</button><button class="tab" data-t="help">So funktioniert's</button></div>
    <div class="m-body">
      <div data-p="host">
        <p class="help">Du startest den Mehrspieler-Server. Deine Mitspieler verbinden sich mit deiner Adresse. Danach wählt ihr im Spiel den Netzwerk-Modus <b>IPX</b>.</p>
        <div class="box">
          <h3>Deine Adresse für Mitspieler</h3>
          <div id="mpAddr"><div class="spinner" style="margin:10px auto"></div></div>
        </div>
        <div class="field" style="max-width:200px"><label>Port (UDP)</label><input class="input" id="mpHostPort" type="number" min="1" max="65535" value="213"></div>
        <p class="help">Für das Internet muss in deinem Router der <b>UDP-Port</b> an diesen PC weitergeleitet sein („Portfreigabe“). Im selben Heimnetz geht es ohne.</p>
      </div>
      <div data-p="join" style="display:none">
        <p class="help">Gib die Adresse ein, die dir der Host genannt hat. Danach im Spiel den Netzwerk-Modus <b>IPX</b> wählen.</p>
        <div class="form">
          <div class="field"><label>Adresse des Hosts</label><input class="input" id="mpAddrIn" value="${esc(last.split(':')[0] || '')}" placeholder="z. B. 84.123.45.67 oder 192.168.1.20" spellcheck="false"></div>
          <div class="field"><label>Port (UDP)</label><input class="input" id="mpJoinPort" type="number" min="1" max="65535" value="${esc(last.split(':')[1] || '213')}"></div>
        </div>
      </div>
      <div data-p="help" style="display:none" class="help">
        <p>Viele DOS-Spiele der 90er – z. B. Doom, Duke Nukem 3D, Warcraft II, Command &amp; Conquer, Descent – unterstützen Netzwerkspiele über <b>IPX</b>.
        DOSBox kann dieses alte Netzwerk über das Internet „tunneln“. Der Launcher richtet das automatisch ein.</p>
        <ol>
          <li>Einer klickt <b>„Spiel hosten“</b> und schickt seine Adresse an die anderen.</li>
          <li>Die anderen wählen <b>„Beitreten“</b> und geben die Adresse ein. Alle brauchen dasselbe Spiel in derselben Version.</li>
          <li>Im Spiel den Mehrspieler-Modus mit <b>IPX</b> bzw. „Network“ wählen (bei Doom z. B. über <code>SETUP.EXE</code> → Network game).</li>
        </ol>
        <p>Klappt es übers Internet nicht, liegt es fast immer an der fehlenden Portfreigabe beim Host. Alternativ funktioniert ein virtuelles Netzwerk wie ZeroTier oder Tailscale – dann einfach die dort angezeigte Adresse verwenden.</p>
      </div>
    </div>
    <div class="m-foot"><button class="btn left" id="mpBack">← Zurück zum Spiel</button>
      <label class="check" style="font-size:13px"><input type="checkbox" id="mpSetup" ${g.setup_exe ? '' : 'disabled'}> Setup starten statt Spiel</label>
      <button class="btn primary" id="mpGo">Server starten &amp; spielen</button></div>`, 'wide');
  let tab = 'host';
  $$('.tab', box).forEach((t) => (t.onclick = () => {
    tab = t.dataset.t;
    $$('.tab', box).forEach((x) => x.classList.toggle('active', x === t));
    $$('[data-p]', box).forEach((p) => (p.style.display = p.dataset.p === tab ? '' : 'none'));
    $('#mpGo', box).textContent = tab === 'join' ? 'Verbinden & spielen' : 'Server starten & spielen';
    $('#mpGo', box).style.visibility = tab === 'help' ? 'hidden' : '';
  }));
  $('#mpBack', box).onclick = () => openDetail(id);
  invoke('my_addresses').then((a) => {
    const port = () => $('#mpHostPort', box).value || 213;
    const line = (label, ip, note) => ip ? `<div class="mp-addr"><span class="help">${label}</span><code>${esc(ip)}</code><span class="help">${note}</span><button class="btn ghost" data-copy="${esc(ip)}">Kopieren</button></div>` : '';
    $('#mpAddr', box).innerHTML = (line('Internet', a.public, 'für Freunde außerhalb') + line('Heimnetz', a.local, 'für Mitspieler im selben WLAN/LAN')) || '<p class="bad">Adresse konnte nicht ermittelt werden.</p>';
    $$('[data-copy]', box).forEach((b) => (b.onclick = async () => {
      const text = `${b.dataset.copy} (Port ${port()})`;
      try { await navigator.clipboard.writeText(text); toast('Adresse kopiert: ' + text, 'ok'); } catch { toast(text); }
    }));
  });
  $('#mpGo', box).onclick = () => {
    const setup = $('#mpSetup', box).checked;
    let net;
    if (tab === 'join') {
      const address = $('#mpAddrIn', box).value.trim().replace(/:\d+$/, '');
      const port = Number($('#mpJoinPort', box).value) || 213;
      if (!address) return toast('Bitte die Adresse des Hosts eingeben.', 'error');
      save('net_' + id, `${address}:${port}`);
      net = { role: 'join', address, port };
    } else {
      net = { role: 'host', address: '', port: Number($('#mpHostPort', box).value) || 213 };
    }
    closeModal();
    launch(id, setup ? 'setup' : 'play', net);
  };
}

/* ---------------------------------------------------------------- Spiele-Doktor */
function cyclesNum(g) { const n = parseInt(g.cycles); return Number.isFinite(n) ? n : null; }
function symptoms(g, variant) {
  const n = cyclesNum(g);
  const staging = variant === 'staging';
  return [
    { t: 'Spiel läuft zu schnell', d: 'Typisch für ältere Spiele auf schnellen PCs.', fix: { cycles: n ? String(Math.max(300, Math.round(n * 0.6 / 100) * 100)) : '3000', core: 'normal' }, l: n ? `Zyklen von ${n} auf ${Math.max(300, Math.round(n * 0.6 / 100) * 100)} senken` : 'Feste Geschwindigkeit (3000 Zyklen)' },
    { t: 'Spiel läuft zu langsam / ruckelt', d: 'Mehr Rechenleistung für DOSBox.', fix: { cycles: n && n < 60000 ? String(Math.round(n * 1.6 / 100) * 100) : 'max', core: 'dynamic' }, l: n && n < 60000 ? `Zyklen auf ${Math.round(n * 1.6 / 100) * 100}, schneller CPU-Kern` : 'Maximale Geschwindigkeit, schneller CPU-Kern' },
    { t: 'Kein Ton / keine Soundeffekte', d: 'Die meisten Spiele erwarten eine Sound Blaster auf Adresse 220, IRQ 7, DMA 1. Danach im Setup des Spiels genau diese Werte wählen.', fix: { sbtype: 'sb16', opts: { 'sblaster.sbbase': '220', 'sblaster.irq': '7', 'sblaster.dma': '1', 'sblaster.hdma': '5', 'mixer.nosound': '' } }, l: 'Sound Blaster 16 · 220 · IRQ 7 · DMA 1', setup: !!g.setup_exe },
    { t: 'Keine Musik', d: 'Viele Spiele spielen Musik über MIDI (General MIDI / MPU-401).', fix: { mpu401: 'intelligent', opts: { 'midi.mididevice': staging ? 'port' : 'default' } }, l: 'MIDI einschalten' },
    { t: '„Packed file is corrupt“', d: 'Das Programm braucht etwas freien Speicher unterhalb von 64 KB.', fix: { loadfix: true, loadfix_kb: 64 }, l: 'loadfix einschalten' },
    { t: '„Not enough memory“ / Speicherfehler', d: 'Das Spiel braucht mehr oder anderen Speicher (EMS/XMS).', fix: { memsize: 16, loadfix: true, opts: { 'dos.ems': 'true', 'dos.xms': 'true', 'dos.umb': 'true' } }, l: 'EMS, XMS, UMB und loadfix einschalten' },
    { t: 'Grafikfehler / falsche Farben', d: 'Manche Spiele vertragen die erweiterten SVGA-Funktionen nicht.', fix: { machine: g.machine === 'svga_s3' ? 'vgaonly' : 'svga_s3' }, l: g.machine === 'svga_s3' ? 'Grafikkarte „nur VGA“' : 'Grafikkarte SVGA (S3)' },
    { t: 'Bild zu klein / unscharf', d: 'Vollbild mit Skalierung auf die Bildschirmauflösung.', fix: staging ? { fullscreen: true, shader: 'sharp' } : { fullscreen: true, output: 'openglnb', fullresolution: 'desktop', scaler: 'normal2x' }, l: staging ? 'Vollbild mit scharfen Pixeln' : 'Vollbild, OpenGL, Desktop-Auflösung' },
    { t: 'Maus funktioniert nicht richtig', d: 'Die Maus muss von DOSBox eingefangen werden.', fix: staging ? { opts: { 'mouse.mouse_capture': 'onclick' } } : { opts: { 'sdl.autolock': 'true' } }, l: 'Maus beim Klick einfangen' },
    { t: 'Spiel stürzt ab / hängt sich auf', d: 'Der genaue CPU-Kern ist langsamer, aber verträglicher.', fix: { core: 'normal', cycles: 'auto', exit_after: false }, l: 'Genauer CPU-Kern, DOSBox bleibt offen' },
  ];
}

async function openDoctor(id) {
  const g = gameById(id);
  const inst = (state.settings?.installs || []).find((i) => i.id === g.dosbox) || (state.settings?.installs || []).find((i) => i.id === state.settings.default_install);
  const variant = inst?.variant || 'staging';
  const box = modal(`
    <div class="m-head"><h2>🩺 Spiele-Doktor – ${esc(g.name)}</h2><button class="x" data-close>×</button></div>
    <div class="m-body">
      <h3 class="doc-h">Letzte Sitzung</h3><div id="docAuto"><div class="spinner"></div></div>
      <h3 class="doc-h">Was stimmt nicht?</h3>
      <div class="symptoms">${symptoms(g, variant).map((sy, i) => `
        <div class="symptom"><div><b>${esc(sy.t)}</b><span class="help">${esc(sy.d)}</span></div>
          <div class="sy-act"><button class="btn" data-fix="${i}">${esc(sy.l)}</button><button class="btn primary" data-fixrun="${i}" title="Anwenden und ${sy.setup ? 'Setup' : 'Spiel'} starten">▶</button></div></div>`).join('')}</div>
    </div>
    <div class="m-foot"><button class="btn left" id="docBack">← Zurück zum Spiel</button><button class="btn" id="docConf">Konfiguration ansehen</button><button class="btn primary" data-close>OK</button></div>`, 'wide');
  $('#docBack', box).onclick = () => openDetail(id);
  $('#docConf', box).onclick = () => openConf(id);
  const apply = async (patch, run, setup) => {
    try {
      await api('PUT', `/games/${id}`, patch);
      await reloadGames();
      toast('Änderung übernommen – alte Werte findest du im Bearbeiten-Dialog', 'ok');
      if (run) { closeModal(); launch(id, setup ? 'setup' : 'play'); }
    } catch (e) { fail(e); }
  };
  const syms = symptoms(g, variant);
  $$('[data-fix]', box).forEach((b) => (b.onclick = () => apply(syms[+b.dataset.fix].fix, false)));
  $$('[data-fixrun]', box).forEach((b) => (b.onclick = () => { const sy = syms[+b.dataset.fixrun]; apply(sy.fix, true, sy.setup); }));
  try {
    const r = await invoke('diagnose', { id });
    const el = $('#docAuto', box);
    if (!r.has_run) { el.innerHTML = '<p class="help">Das Spiel wurde seit dieser Version noch nicht gestartet. Starte es einmal – danach kann der Doktor die Sitzung auswerten.</p>'; return; }
    el.innerHTML = r.findings.map((f, i) => `<div class="finding"><div><b>${esc(f.title)}</b><span class="help" style="white-space:pre-wrap">${esc(f.detail)}</span></div>
      ${f.fix ? `<button class="btn" data-afix="${i}">${esc(f.fix_label)}</button>` : ''}</div>`).join('')
      + (r.log.trim() ? `<details><summary class="help">DOSBox-Ausgabe anzeigen</summary><pre class="conf">${esc(r.log)}</pre></details>` : '');
    $$('[data-afix]', el).forEach((b) => (b.onclick = () => apply(r.findings[+b.dataset.afix].fix, false)));
  } catch (e) { $('#docAuto', box).innerHTML = `<p class="bad">${esc(String(e))}</p>`; }
}

/* ---------------------------------------------------------------- Spielstand-Zeitmaschine */
const SAVE_KIND = { session: 'Nach dem Spielen', manual: 'Manuell gesichert', 'before-restore': 'Automatisch vor Wiederherstellung' };
const fmtFull = (ts) => new Date(ts * 1000).toLocaleString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const fmtSize = (b) => (b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(0)} KB` : `${(b / 1048576).toFixed(1)} MB`);

async function openSaves(id) {
  const g = gameById(id);
  const box = modal(`
    <div class="m-head"><h2>⏳ Spielstände – ${esc(g.name)}</h2><button class="x" data-close>×</button></div>
    <div class="m-body">
      ${state.settings?.saves_off ? '<div class="banner" style="margin:0 0 14px">Die automatische Sicherung ist in den Einstellungen ausgeschaltet.</div>' : ''}
      <p class="help">Nach jedem Spielen sichert der Launcher automatisch alle Dateien im Spielordner, die sich geändert haben – also deine Spielstände.
      Mit „Wiederherstellen“ springst du zu einem früheren Stand zurück; der aktuelle Stand wird vorher automatisch gesichert.</p>
      <div class="scrape-bar"><button class="btn primary" id="svNow">Jetzt sichern</button><button class="btn" id="svDir">📁 Sicherungsordner</button></div>
      <div id="svList"><div class="spinner"></div></div>
    </div>
    <div class="m-foot"><button class="btn left" id="svBack">← Zurück zum Spiel</button><button class="btn primary" data-close>OK</button></div>`, 'wide');
  $('#svBack', box).onclick = () => openDetail(id);
  $('#svDir', box).onclick = () => invoke('open_saves_dir', { id }).catch((e) => toast(String(e), 'error'));
  const load = async () => {
    const list = $('#svList', box);
    try {
      const snaps = await invoke('list_saves', { id });
      if (!snaps.length) {
        list.innerHTML = '<p class="help" style="margin-top:14px">Noch keine Sicherungen. Die erste entsteht automatisch, wenn du das Spiel startest und dabei etwas speicherst.</p>';
        return;
      }
      list.innerHTML = `<div class="timeline">${snaps.map((sn) => `
        <div class="snap" data-snap="${sn.id}">
          <div class="snap-dot ${sn.kind}"></div>
          <div class="snap-main">
            <b>${fmtFull(sn.time)}</b>
            <span class="help">${SAVE_KIND[sn.kind] || sn.kind}${sn.seconds ? ` · ${fmtTime(sn.seconds)} gespielt` : ''} · ${sn.files.length} Datei${sn.files.length === 1 ? '' : 'en'}</span>
            <details><summary class="help">Dateien anzeigen</summary><div class="snap-files">${sn.files.map((f) => `${esc(f.path)} <span class="help">${fmtSize(f.size)}</span>`).join('<br>')}
              ${sn.skipped.length ? `<br><span class="bad">Nicht gesichert (zu groß): ${sn.skipped.map(esc).join(', ')}</span>` : ''}</div></details>
          </div>
          <div class="snap-act"><button class="btn" data-restore="${sn.id}">Wiederherstellen</button><button class="btn danger" data-sdel="${sn.id}" title="Sicherung löschen">✕</button></div>
        </div>`).join('')}</div>`;
      $$('[data-restore]', list).forEach((b) => (b.onclick = async () => {
        const sn = snaps.find((x) => x.id === b.dataset.restore);
        if (!confirm(`Spielstand vom ${fmtFull(sn.time)} wiederherstellen?\n\nDer aktuelle Stand wird vorher automatisch gesichert und kann jederzeit zurückgeholt werden.`)) return;
        b.disabled = true;
        try { const n = await invoke('restore_save', { id, snap: sn.id }); toast(`${n} Datei(en) wiederhergestellt`, 'ok'); load(); } catch (e) { toast(String(e), 'error'); b.disabled = false; }
      }));
      $$('[data-sdel]', list).forEach((b) => (b.onclick = async () => {
        if (!confirm('Diese Sicherung endgültig löschen? Das kann nicht rückgängig gemacht werden.')) return;
        try { await invoke('delete_save', { id, snap: b.dataset.sdel }); load(); } catch (e) { toast(String(e), 'error'); }
      }));
    } catch (e) { list.innerHTML = `<p class="bad">${esc(String(e))}</p>`; }
  };
  $('#svNow', box).onclick = async () => {
    try { const sn = await invoke('save_now', { id }); toast(sn ? `${sn.files.length} geänderte Datei(en) gesichert` : 'Seit der letzten Sicherung hat sich nichts geändert', sn ? 'ok' : 'info'); load(); } catch (e) { toast(String(e), 'error'); }
  };
  load();
}

/* ---------------------------------------------------------------- Couch-Modus */
// Vollbild-Oberfläche für Fernseher: Karussell, Reiter, Steuerung mit Gamepad oder Tastatur.
const couch = { on: false, tab: 0, idx: 0, raf: 0, prev: {}, repeatAt: {}, wasFull: false };
function couchTabs() {
  const recent = [...state.games].filter((g) => g.last_played).sort((a, b) => b.last_played - a.last_played);
  const byName = [...state.games].sort((a, b) => a.name.localeCompare(b.name, 'de', { numeric: true }));
  const tabs = [];
  if (recent.length) tabs.push({ name: 'Zuletzt gespielt', games: recent.slice(0, 30) });
  if (state.games.some((g) => g.favorite)) tabs.push({ name: '★ Favoriten', games: byName.filter((g) => g.favorite) });
  tabs.push({ name: 'Alle Spiele', games: byName });
  (state.settings?.filters || []).forEach((f) => {
    const saved = { ...state };
    Object.assign(state, { search: f.search || '', filter: f.filter || 'all', genre: f.genre || '', cfield: f.field || '', cvalue: f.value || '' });
    const games = visibleGames();
    Object.assign(state, { search: saved.search, filter: saved.filter, genre: saved.genre, cfield: saved.cfield, cvalue: saved.cvalue });
    if (games.length) tabs.push({ name: f.name, games });
  });
  return tabs;
}
async function setFullscreen(on) {
  try { await window.__TAURI__.window.getCurrentWindow().setFullscreen(on); } catch { /* egal */ }
}
async function enterCouch() {
  if (couch.on) return;
  if (!state.games.length) return toast('Füge zuerst Spiele hinzu.', 'info');
  couch.on = true; couch.tab = 0; couch.idx = 0;
  try { couch.wasFull = await window.__TAURI__.window.getCurrentWindow().isFullscreen(); } catch { couch.wasFull = false; }
  closeModal();
  $('#couch').classList.remove('hidden');
  document.body.classList.add('in-couch');
  setFullscreen(true);
  renderCouch();
  couchLoop();
}
function exitCouch() {
  couch.on = false;
  cancelAnimationFrame(couch.raf);
  $('#couch').classList.add('hidden');
  document.body.classList.remove('in-couch');
  if (!couch.wasFull) setFullscreen(false);
  render();
}
function renderCouch() {
  const tabs = couchTabs();
  couch.tab = Math.min(couch.tab, tabs.length - 1);
  const list = tabs[couch.tab].games;
  couch.idx = Math.max(0, Math.min(couch.idx, list.length - 1));
  const g = list[couch.idx];
  const run = g && isRunning(g.id);
  const el = $('#couch');
  el.innerHTML = `
    <div class="c-bg"${g && g.cover ? ` style="background-image:url('${coverUrl(g.cover)}')"` : ''}></div>
    <div class="c-top"><div class="brand"><span class="brand-prompt">C:\\&gt;</span>DOS&#8209;LAUNCHER</div>
      <div class="c-tabs">${tabs.map((t, i) => `<span class="c-tab${i === couch.tab ? ' on' : ''}" data-ct="${i}">${esc(t.name)}</span>`).join('')}</div>
      <div class="c-hint">LB/RB · Q/E Reiter</div></div>
    <div class="c-info">${g ? `
      <h1>${esc(g.name)}</h1>
      <div class="c-meta">${esc([g.year, g.genre, g.developer].filter(Boolean).join(' · '))}</div>
      <div class="c-meta">${g.playtime ? '⏱ ' + fmtTime(g.playtime) + ' gespielt' : 'noch nicht gespielt'}${g.last_played ? ' · zuletzt ' + fmtDate(g.last_played) : ''}${run ? ' · <b class="ok">● läuft</b>' : ''}</div>
      ${g.description ? `<p class="c-desc">${esc(g.description.slice(0, 260))}${g.description.length > 260 ? ' …' : ''}</p>` : ''}` : ''}</div>
    <div class="c-row" id="cRow">${list.map((x, i) => `<div class="c-card${i === couch.idx ? ' on' : ''}" data-ci="${i}"><div class="cover">${coverHTML(x, true)}</div>${x.favorite ? '<span class="badge-fav">★</span>' : ''}</div>`).join('')}</div>
    <div class="c-foot"><span><b class="pad a">A</b> Spielen</span><span><b class="pad x">X</b> Favorit</span>${g && g.setup_exe ? '<span><b class="pad y">Y</b> Setup</span>' : ''}<span><b class="pad b">B</b> Verlassen</span>
      <span class="c-keys">Tastatur: ← → · Enter · F · S · Esc</span></div>`;
  const on = $('.c-card.on', el);
  if (on) on.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
  $$('[data-ci]', el).forEach((c) => (c.onclick = () => { if (+c.dataset.ci === couch.idx) couchAction('a'); else { couch.idx = +c.dataset.ci; renderCouch(); } }));
  $$('[data-ct]', el).forEach((t) => (t.onclick = () => { couch.tab = +t.dataset.ct; couch.idx = 0; renderCouch(); }));
}
function couchAction(a) {
  const tabs = couchTabs();
  const list = tabs[couch.tab].games;
  const g = list[couch.idx];
  if (a === 'left') couch.idx = Math.max(0, couch.idx - 1);
  else if (a === 'right') couch.idx = Math.min(list.length - 1, couch.idx + 1);
  else if (a === 'up' || a === 'lb') { couch.tab = (couch.tab - 1 + tabs.length) % tabs.length; couch.idx = 0; }
  else if (a === 'down' || a === 'rb') { couch.tab = (couch.tab + 1) % tabs.length; couch.idx = 0; }
  else if (a === 'b') return exitCouch();
  else if (a === 'a' && g) { if (!isRunning(g.id)) launch(g.id, 'play'); }
  else if (a === 'y' && g?.setup_exe) { if (!isRunning(g.id)) launch(g.id, 'setup'); }
  else if (a === 'x' && g) { api('PUT', `/games/${g.id}`, { favorite: !g.favorite }).then(reloadGames).then(renderCouch).catch(fail); return; }
  renderCouch();
}
// Gamepad abfragen (Standard-Belegung: 0 A, 1 B, 2 X, 3 Y, 4 LB, 5 RB, 12–15 Steuerkreuz)
function couchLoop() {
  if (!couch.on) return;
  const now = performance.now();
  // Nicht reagieren, solange ein Spiel läuft oder das Fenster nicht im Vordergrund ist
  const active = document.hasFocus() && !state.status.running.length;
  for (const pad of navigator.getGamepads ? navigator.getGamepads() : []) {
    if (!pad || !active) continue;
    const ax = pad.axes[0] || 0, ay = pad.axes[1] || 0;
    const pressed = {
      a: pad.buttons[0]?.pressed, b: pad.buttons[1]?.pressed, x: pad.buttons[2]?.pressed, y: pad.buttons[3]?.pressed,
      lb: pad.buttons[4]?.pressed, rb: pad.buttons[5]?.pressed,
      up: pad.buttons[12]?.pressed || ay < -0.6, down: pad.buttons[13]?.pressed || ay > 0.6,
      left: pad.buttons[14]?.pressed || ax < -0.6, right: pad.buttons[15]?.pressed || ax > 0.6,
    };
    for (const [k, v] of Object.entries(pressed)) {
      const id = pad.index + k;
      const was = couch.prev[id];
      if (v && !was) { couchAction(k); couch.repeatAt[id] = now + 420; }
      else if (v && ['left', 'right'].includes(k) && now > (couch.repeatAt[id] || 0)) { couchAction(k); couch.repeatAt[id] = now + 110; }
      couch.prev[id] = v;
    }
  }
  couch.raf = requestAnimationFrame(couchLoop);
}

/* ---------------------------------------------------------------- Auswahl & Mehrfachbearbeitung */
function toggleSelect(id) {
  if (state.selected.has(id)) state.selected.delete(id); else state.selected.add(id);
  render();
}
function setSelecting(on) {
  state.selecting = on;
  if (!on) state.selected.clear();
  $('#btnSelect').classList.toggle('active', on);
  render();
}
function renderSelectionBar() {
  const bar = $('#selBar');
  if (!state.selecting) { bar.classList.add('hidden'); return; }
  const n = state.selected.size;
  bar.innerHTML = `<b>${n} ausgewählt</b>
    <button class="btn ghost" id="selAll">Alle sichtbaren</button>
    <span class="sep"></span>
    <button class="btn primary" id="selEdit"${n ? '' : ' disabled'}>Bearbeiten …</button>
    <button class="btn" id="selFav"${n ? '' : ' disabled'}>★ Favorit</button>
    <button class="btn danger" id="selDel"${n ? '' : ' disabled'}>Entfernen</button>
    <span class="sep"></span>
    <button class="btn ghost" id="selDone">Fertig</button>`;
  bar.classList.remove('hidden');
  $('#selAll').onclick = () => { const vis = visibleGames().map((g) => g.id); const all = vis.every((id) => state.selected.has(id)); vis.forEach((id) => (all ? state.selected.delete(id) : state.selected.add(id))); render(); };
  $('#selDone').onclick = () => setSelecting(false);
  $('#selEdit').onclick = openBulkEditor;
  $('#selFav').onclick = async () => {
    const ids = [...state.selected];
    const allFav = ids.every((id) => gameById(id)?.favorite);
    try { await invoke('update_games', { ids, data: { favorite: !allFav } }); toast(allFav ? 'Favoriten entfernt' : 'Als Favoriten markiert', 'ok'); await reloadGames(); } catch (e) { toast(String(e), 'error'); }
  };
  $('#selDel').onclick = async () => {
    const ids = [...state.selected];
    if (!confirm(`${ids.length} Spiel(e) aus dem Launcher entfernen?\n\nDie Spieldateien selbst werden NICHT gelöscht.`)) return;
    try { await invoke('delete_games', { ids }); state.selected.clear(); toast(`${ids.length} Spiel(e) entfernt`); await reloadGames(); } catch (e) { toast(String(e), 'error'); }
  };
}

// Felder für die Mehrfachbearbeitung: alles Technische + Infos ohne Freitext
function bulkFields() {
  const skip = new Set(['name', 'folder', 'exe', 'exe_params', 'setup_exe', 'cd_image', 'mounts', 'custom', 'description', 'notes', 'autoexec_before', 'autoexec_after', 'extra_conf']);
  const out = {};
  Object.entries(editorFields()).forEach(([tab, fields]) => {
    const seen = new Map();
    const list = [];
    fields.forEach((f) => {
      if (f.section) { list.push({ section: f.section }); return; }
      if (skip.has(f.key)) return;
      if (seen.has(f.key)) {
        // Varianten-Kopien zusammenführen: Optionen vereinen
        const first = seen.get(f.key);
        if (f.options) {
          const norm = (o) => (Array.isArray(o) ? o : [o, o]);
          const have = new Set(first.options.map((o) => norm(o)[0]));
          first.options = [...first.options.map(norm), ...f.options.map(norm).filter(([v]) => !have.has(v))];
          first.type = first.type === 'combo' ? 'select' : first.type;
        }
        return;
      }
      const copy = { ...f, options: f.options ? [...f.options] : undefined, variants: undefined };
      seen.set(f.key, copy);
      list.push(copy);
    });
    // leere Abschnitte entfernen
    const cleaned = list.filter((f, i) => !f.section || (list[i + 1] && !list[i + 1].section));
    if (cleaned.some((f) => !f.section)) out[tab] = cleaned;
  });
  return out;
}

function bulkFieldHTML(f, i) {
  if (f.section) return `<div class="section-title">${esc(f.section)}</div>`;
  const id = 'b_' + i;
  const keep = '<option value="__keep" selected>— unverändert —</option>';
  const cls = 'field' + (f.full ? ' full' : '');
  let control;
  if (f.type === 'check') control = `<select id="${id}">${keep}<option value="true">An</option><option value="false">Aus</option></select>`;
  else if (f.type === 'select' || f.type === 'combo') {
    const opts = f.options.map((o) => (Array.isArray(o) ? o : [o, o]));
    if (f.type === 'combo' && !opts.some(([v]) => v === '')) opts.unshift(['', 'Standard']);
    control = `<select id="${id}">${keep}${opts.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('')}</select>`;
  } else control = `<input class="input" id="${id}" placeholder="— unverändert —"${f.type === 'number' ? ` type="number" min="${f.min}" max="${f.max}"` : ''}>`;
  return `<div class="${cls}"><label for="${id}">${esc(f.label)}</label>${control}</div>`;
}

function openBulkEditor() {
  const ids = [...state.selected];
  const tabs = bulkFields();
  const names = Object.keys(tabs);
  const flat = [];
  const box = modal(`
    <div class="m-head"><h2>${ids.length} Spiele bearbeiten</h2><button class="x" data-close>×</button></div>
    <div class="tpl-bar">
      <span class="help">Vorlage</span>
      <select class="select" id="bTpl">${templateOptions(true, '')}</select>
      <span class="help">Nur geänderte Felder werden übernommen – alles auf „unverändert“ bleibt, wie es ist.</span>
    </div>
    <div class="tabs">${names.map((n, i) => `<button class="tab${i ? '' : ' active'}" data-tab="${i}">${n}</button>`).join('')}</div>
    <div class="m-body">${names.map((n, i) => `<div class="form" data-pane="${i}"${i ? ' style="display:none"' : ''}>${tabs[n].map((f) => { flat.push(f); return bulkFieldHTML(f, flat.length - 1); }).join('')}</div>`).join('')}</div>
    <div class="m-foot"><button class="btn left" data-close>Abbrechen</button><button class="btn primary" id="bSave">Auf ${ids.length} Spiele anwenden</button></div>`);
  $$('.tab', box).forEach((t) => (t.onclick = () => {
    $$('.tab', box).forEach((x) => x.classList.toggle('active', x === t));
    $$('[data-pane]', box).forEach((p) => (p.style.display = p.dataset.pane === t.dataset.tab ? '' : 'none'));
  }));
  $('#bSave', box).onclick = async () => {
    const data = { opts: {} };
    flat.forEach((f, i) => {
      if (f.section) return;
      const el = $('#b_' + i, box);
      let v = el.value;
      if (v === '__keep' || (el.tagName === 'INPUT' && v.trim() === '')) return;
      if (f.type === 'check') v = v === 'true';
      else if (f.type === 'number') v = Number(v);
      if (f.key.startsWith('opt:')) data.opts[f.key.slice(4)] = v; else data[f.key] = v;
    });
    if (!Object.keys(data.opts).length) delete data.opts;
    const tpl = $('#bTpl', box).value;
    const btn = $('#bSave', box);
    btn.disabled = true;
    try {
      // 1. Vorlage (bei „automatisch“ je Spiel nach Jahr), 2. einzeln geänderte Felder
      let noYear = 0;
      if (tpl === '__auto') {
        const groups = new Map();
        ids.forEach((id) => { const e = eraFor(gameById(id)?.year); if (!e) { noYear++; return; } groups.set(e, [...(groups.get(e) || []), id]); });
        for (const [era, gids] of groups) await invoke('update_games', { ids: gids, data: era.values });
      } else if (tpl) {
        await invoke('update_games', { ids, data: templateById(tpl).values });
      }
      if (Object.keys(data).length) await invoke('update_games', { ids, data });
      toast(`${ids.length} Spiele aktualisiert${noYear ? ` – ${noYear} ohne Erscheinungsjahr übersprungen (Vorlage)` : ''}`, 'ok');
      closeModal();
      await reloadGames();
    } catch (e) { toast(String(e), 'error'); btn.disabled = false; }
  };
}

/* ---------------------------------------------------------------- Import aus DBGL */
function openDbglImport() {
  const box = modal(`
    <div class="m-head"><h2>Import aus DBGL</h2><button class="x" data-close>×</button></div>
    <div class="m-body">
      <p class="help">Wähle den <b>DBGL-Hauptordner</b> – den Ordner mit <code>settings.conf</code> und den Unterordnern <code>db</code>, <code>profiles</code> und <code>captures</code>.
      DBGL selbst wird dabei nicht verändert. Bitte DBGL vorher schließen.</p>
      <div class="path-row"><input class="input" id="dbPath" placeholder="z. B. E:\\Games\\DOSBox Game Launcher" spellcheck="false"><button class="btn" id="dbPick">…</button></div>
      <div id="dbOut" style="margin-top:16px"></div>
    </div>
    <div class="m-foot"><button class="btn left" data-close>Schließen</button><button class="btn" id="dbPrev">Prüfen</button><button class="btn primary" id="dbGo" disabled>Importieren</button></div>`, 'narrow');
  const out = $('#dbOut', box), go = $('#dbGo', box), pathEl = $('#dbPath', box);
  const prev = async () => {
    go.disabled = true;
    out.innerHTML = '<div class="spinner"></div>';
    try {
      const p = await invoke('dbgl_preview', { dir: pathEl.value });
      if (!p.games) { out.innerHTML = '<p class="bad">In dieser DBGL-Datenbank sind keine Spiele eingetragen.</p>'; return; }
      out.innerHTML = `<div class="box"><h3>${p.games} Spiele gefunden</h3>
        <p class="help">DOSBox-Versionen: ${esc(p.dosbox.join(', ') || '—')}</p>
        <div class="dbgl-list">${p.titles.map(esc).join('<br>')}</div></div>`;
      go.disabled = false;
    } catch (e) { out.innerHTML = `<p class="bad">${esc(String(e))}</p>`; }
  };
  $('#dbPick', box).onclick = async () => {
    try { const { path } = await api('POST', '/pick', { kind: 'folder', start: pathEl.value }); if (path) { pathEl.value = path; prev(); } } catch (e) { fail(e); }
  };
  $('#dbPrev', box).onclick = prev;
  pathEl.onkeydown = (e) => { if (e.key === 'Enter') prev(); };
  go.onclick = async () => {
    go.disabled = true; go.textContent = 'Importiere …';
    out.innerHTML = '<div class="spinner"></div><p class="help" style="text-align:center">Spiele und Cover werden übernommen …</p>';
    try {
      const r = await invoke('dbgl_import', { dir: pathEl.value });
      out.innerHTML = `<div class="box"><h3>✓ ${r.added} Spiele importiert</h3>
        <p class="help">${r.covers} Cover übernommen${r.skipped ? ` · ${r.skipped} schon vorhanden (übersprungen)` : ''}${r.installs_added ? ` · ${r.installs_added} DOSBox-Version(en) hinzugefügt` : ''}</p>
        ${r.warnings.length ? `<details><summary class="help">${r.warnings.length} Hinweise anzeigen</summary><div class="dbgl-list">${r.warnings.map(esc).join('<br>')}</div></details>` : ''}</div>`;
      go.textContent = 'Fertig';
      state.settings = await api('GET', '/settings');
      state.status = await api('GET', '/status');
      renderBanner();
      await reloadGames();
    } catch (e) { out.innerHTML = `<p class="bad">${esc(String(e))}</p>`; go.disabled = false; go.textContent = 'Importieren'; }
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
  const card0 = e.target.closest('.card');
  if (card0 && (state.selecting || e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    state.selecting = true;
    toggleSelect(card0.dataset.id);
    return;
  }
  const play = e.target.closest('[data-play]');
  if (play) { e.stopPropagation(); return isRunning(play.dataset.play) ? openDetail(play.dataset.play) : launch(play.dataset.play); }
  const card = e.target.closest('.card');
  if (card) openDetail(card.dataset.id);
});
$('#grid').addEventListener('keydown', (e) => {
  const card = e.target.closest('.card');
  if (card && e.key === 'Enter') openDetail(card.dataset.id);
});
$('#search').addEventListener('input', (e) => { state.search = e.target.value; if (state.activeSaved) { state.activeSaved = ''; renderSavedFilters(); } render(); });
$('#genre').addEventListener('change', (e) => { state.genre = e.target.value; state.activeSaved = ''; renderSavedFilters(); render(); });
$('#cfield').addEventListener('change', (e) => { state.cfield = e.target.value; state.cvalue = ''; state.activeSaved = ''; renderCustomFilter(); renderSavedFilters(); render(); });
$('#cvalue').addEventListener('change', (e) => { state.cvalue = e.target.value; state.activeSaved = ''; renderSavedFilters(); render(); });
$('#btnSaveFilter').onclick = () => {
  const bar = $('#btnSaveFilter');
  if (!state.search && state.filter === 'all' && !state.genre && !state.cfield) return toast('Erst einen Filter einstellen (Suche, Genre, Favoriten, eigenes Feld …), dann speichern.', 'info');
  const wrap = document.createElement('span');
  wrap.className = 'save-filter';
  wrap.innerHTML = `<input class="input" placeholder="Name des Reiters" maxlength="30"><button class="btn primary">OK</button>`;
  bar.replaceWith(wrap);
  const inp = $('input', wrap);
  inp.focus();
  const done = async (ok) => {
    const name = inp.value.trim();
    wrap.replaceWith(bar);
    if (!ok || !name) return;
    const f = { id: '', name, search: state.search, filter: state.filter, genre: state.genre, field: state.cfield, value: state.cvalue };
    try { state.settings = await api('PUT', '/settings', { filters: [...(state.settings.filters || []), f] }); state.activeSaved = state.settings.filters.at(-1).id; renderSavedFilters(); toast(`Reiter „${name}“ gespeichert`, 'ok'); } catch (e) { fail(e); }
  };
  $('button', wrap).onclick = () => done(true);
  inp.onkeydown = (e) => { if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false); };
};
$('#sort').addEventListener('change', (e) => { state.sort = e.target.value; state.sortDesc = false; save('sort', state.sort); render(); });
$$('[data-view]').forEach((b) => (b.onclick = () => setView(b.dataset.view)));
$('#btnSelect').onclick = () => setSelecting(!state.selecting);
function setView(v) {
  state.view = v;
  $$('[data-view]').forEach((b) => b.classList.toggle('active', b.dataset.view === v));
  $('.size-wrap').style.visibility = v === 'table' ? 'hidden' : '';
  save('view', v);
  render();
}
$('#chips').addEventListener('click', (e) => {
  const c = e.target.closest('.chip');
  if (!c) return;
  state.filter = c.dataset.filter;
  if (state.filter === 'all') { resetFilters(); return; }
  state.activeSaved = ''; renderSavedFilters();
  $$('.chip[data-filter]').forEach((x) => x.classList.toggle('active', x === c));
  render();
});
$('#size').addEventListener('input', (e) => { document.documentElement.style.setProperty('--card', e.target.value + 'px'); save('size', e.target.value); });
$('#btnAdd').onclick = () => openEditor();
$('#btnScan').onclick = openScan;
$('#btnSettings').onclick = openSettings;
$('#btnCouch').onclick = enterCouch;
$('#modal').addEventListener('mousedown', (e) => { if (e.target.id === 'modal') closeModal(); });
document.addEventListener('keydown', (e) => {
  if (e.key === 'F10') { e.preventDefault(); couch.on ? exitCouch() : enterCouch(); return; }
  if (couch.on) {
    const map = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down', Enter: 'a', ' ': 'a', Escape: 'b', Backspace: 'b', f: 'x', F: 'x', s: 'y', S: 'y', q: 'lb', Q: 'lb', e: 'rb', E: 'rb', PageUp: 'lb', PageDown: 'rb' };
    if (map[e.key] && $('#modal').classList.contains('hidden')) { e.preventDefault(); couchAction(map[e.key]); }
    return;
  }
  if (e.key === 'Escape' && !$('#modal').classList.contains('hidden')) closeModal();
  else if (e.key === 'Escape' && state.selecting) setSelecting(false);
  if (e.key === '/' && document.activeElement.tagName !== 'INPUT' && document.activeElement.tagName !== 'TEXTAREA') { e.preventDefault(); $('#search').focus(); }
});

function save(k, v) { try { localStorage.setItem('dl_' + k, v); } catch { /* egal */ } }
function restore(k) { try { return localStorage.getItem('dl_' + k); } catch { return null; } }
(() => {
  const size = restore('size'), sort = restore('sort'), view = restore('view');
  if (view === 'table') { state.view = 'table'; $$('[data-view]').forEach((b) => b.classList.toggle('active', b.dataset.view === 'table')); $('.size-wrap').style.visibility = 'hidden'; }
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
