// forScore: browse the songs in this Mac's forScore library, show their PDFs
// in the middle panel, and attach them to practice-list items and log entries.
// The library itself is only reachable in the desktop app (window.electronAPI,
// see preload.js); on the web only the title/grouping helpers below do anything.
//
// A song is identified everywhere by its PDF's file name. Titles edited here
// are this app's own labels: neither the file nor forScore is changed.
(function () {
  const api = window.electronAPI;
  const available = !!(api && api.listForscore);
  const LIBRARY = 'forscoreLibrary';

  function read(key, fallback) { try { return JSON.parse(localStorage.getItem(key)) || fallback; } catch (e) { return fallback; } }
  function write(key, v) { try { localStorage.setItem(key, JSON.stringify(v)); } catch (e) { console.error('forScore: could not save', key, e); } }
  let titles = {}, hidden = [], files = read(LIBRARY, []);
  const added = new Set(); // songs that have appeared since the library was last read; marked New until the app is next opened

  // Titles and hidden songs live in a file beside the desktop app's other data.
  const labelsReady = available ? api.loadForscoreLabels().then(l => {
    if (!l) return;
    titles = l.titles || {}; hidden = l.hidden || [];
  }).catch(err => console.error('forScore: could not load song titles', err)) : Promise.resolve();
  function saveLabels() {
    api.saveForscoreLabels({ titles, hidden }).catch(err => console.error('forScore: could not save song titles', err));
  }

  const fileTitle = f => f.replace(/\.pdf$/i, '').trim();
  const title = f => titles[f] || fileTitle(f);
  const norm = s => String(s || '').normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();

  async function load() {
    if (!available) return files;
    await labelsReady;
    const res = await api.listForscore();
    if (!res || !res.ok) throw new Error((res && res.error) || 'Could not read the forScore library.');
    if (files.length) res.files.forEach(f => { if (!files.includes(f)) added.add(f); });
    files = res.files;
    write(LIBRARY, files);
    return files;
  }

  // Returns a function giving the { key, name } a logged activity is counted
  // under. An entry logged against a song follows that song through renames;
  // an ordinary item with the same name as a song counts as that song (but a
  // learning function, e.g. Chord Grid, never does).
  function songNamer(entries) {
    const byFile = new Map(), current = new Map(), older = new Map();
    const logged = [];
    entries.forEach(e => (Array.isArray(e.activities) ? e.activities : []).forEach(a => { if (a.song) logged.push(a); }));
    logged.forEach(a => { if (!byFile.has(a.song)) byFile.set(a.song, a.activity); }); // newest entry first
    files.forEach(f => byFile.set(f, title(f)));
    Object.keys(titles).forEach(f => byFile.set(f, titles[f]));
    byFile.forEach(t => current.set(norm(t), t));
    const alias = (name, t) => { if (!older.has(norm(name))) older.set(norm(name), t); };
    byFile.forEach((t, f) => alias(fileTitle(f), t));
    logged.forEach(a => alias(a.activity, byFile.get(a.song)));
    const functions = new Set(Object.values(window.FUNCTION_LABELS || {}).map(norm));
    return a => {
      const n = norm(a.activity);
      if (!a.song && functions.has(n)) return { key: 'function:' + n, name: a.activity };
      const name = (a.song && byFile.get(a.song)) || current.get(n) || older.get(n) || a.activity;
      return { key: norm(name), name };
    };
  }

  // ── Song list (used by the panel, the picker and the free-play window) ──
  function buildList(box, { onPick, editable, first }) {
    box.innerHTML = '';
    const search = document.createElement('input');
    search.type = 'search'; search.className = 'fs-search'; search.placeholder = 'Search songs'; search.setAttribute('aria-label', 'Search songs');
    const list = document.createElement('div'); list.className = 'fs-list';
    const foot = document.createElement('button'); foot.className = 'fs-hidden-toggle';
    box.append(search, list, foot);
    let showHidden = false, message = '', failed = false;

    function row(f) {
      const r = document.createElement('div'); r.className = 'fs-row';
      const isHidden = hidden.includes(f);
      if (isHidden) r.classList.add('fs-is-hidden');
      const b = document.createElement('button'); b.className = 'fs-song'; b.textContent = title(f);
      if (added.has(f)) {
        const tag = document.createElement('span'); tag.className = 'fs-new'; tag.textContent = 'New';
        b.append(' ', tag);
      }
      b.addEventListener('click', () => onPick(f));
      r.appendChild(b);
      if (editable) {
        const ed = document.createElement('button'); ed.className = 'fs-tool'; ed.textContent = '✎';
        ed.setAttribute('aria-label', 'Rename ' + title(f)); ed.dataset.tip = 'Change this song’s title in Practicometer. Clear it to go back to the file name.';
        ed.addEventListener('click', () => startRename(r, b, f));
        const hide = document.createElement('button'); hide.className = 'fs-tool'; hide.textContent = isHidden ? '↩' : '×';
        hide.setAttribute('aria-label', (isHidden ? 'Show ' : 'Hide ') + title(f));
        hide.dataset.tip = isHidden ? 'Put this back in the list.' : 'Hide this from the list. The file isn’t deleted.';
        hide.addEventListener('click', () => {
          hidden = isHidden ? hidden.filter(x => x !== f) : hidden.concat(f);
          saveLabels(); render();
        });
        r.append(ed, hide);
      }
      return r;
    }
    function startRename(r, b, f) {
      const inp = document.createElement('input'); inp.type = 'text'; inp.className = 'fs-rename'; inp.value = title(f);
      inp.setAttribute('aria-label', 'Song title');
      r.replaceChild(inp, b); inp.focus(); inp.select();
      let over = false;
      const finish = commit => {
        if (over) return; over = true;
        if (commit) rename(f, inp.value);
        render();
      };
      inp.addEventListener('blur', () => finish(true));
      inp.addEventListener('keydown', e => { if (e.key === 'Enter') finish(true); else if (e.key === 'Escape') finish(false); });
    }
    function render() {
      const q = norm(search.value);
      const songs = (failed ? [] : files).filter(f => (showHidden || !hidden.includes(f)) && (!q || norm(title(f)).includes(q)))
        .sort((a, b) => (b === first) - (a === first) || added.has(b) - added.has(a) || title(a).localeCompare(title(b), undefined, { sensitivity: 'base', numeric: true }));
      list.innerHTML = '';
      songs.forEach(f => list.appendChild(row(f)));
      if (!songs.length) {
        const p = document.createElement('p'); p.className = 'fs-empty';
        p.textContent = message || (files.length ? 'No songs match.' : 'No songs found.');
        list.appendChild(p);
      }
      const n = files.filter(f => hidden.includes(f)).length;
      foot.style.display = editable && n ? '' : 'none';
      foot.textContent = showHidden ? 'Stop showing hidden songs' : 'Show hidden songs (' + n + ')';
    }
    search.addEventListener('input', render);
    foot.addEventListener('click', () => { showHidden = !showHidden; render(); });
    if (!files.length) message = 'Loading…';
    render();
    load().then(() => { message = ''; }, err => { failed = true; message = err.message; }).then(() => {
      if (!list.querySelector('.fs-rename')) render(); // don't interrupt a rename already under way
    });
    return { search };
  }

  function rename(f, value) {
    const t = value.trim();
    if (t === title(f)) return;
    if (!t || t === fileTitle(f)) delete titles[f]; else titles[f] = t;
    saveLabels();
    if (window.onForscoreTitleChange) window.onForscoreTitleChange();
  }

  // Dialog for choosing the song a practice-list item uses.
  function pick(onPick) {
    const ov = document.createElement('div'); ov.className = 'fs-overlay';
    ov.innerHTML = '<div class="fs-dialog" role="dialog" aria-modal="true" aria-label="Choose a forScore song"><h3>Choose a forScore song</h3><div class="fs-box"></div><div class="fs-dialog-foot"><button class="btn">Choose later</button></div></div>';
    const close = () => { ov.remove(); document.removeEventListener('keydown', onKey); };
    const onKey = e => { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', onKey);
    ov.addEventListener('click', e => { if (e.target === ov) close(); });
    ov.querySelector('.fs-dialog-foot button').addEventListener('click', close);
    document.body.appendChild(ov);
    buildList(ov.querySelector('.fs-box'), { onPick: f => { close(); onPick(f); } }).search.focus();
  }

  // ── Middle panel: the song list, or one song's PDF ──
  const $ = id => document.getElementById(id);
  let shown = null, blobUrl = null, loadId = 0;

  function clearViewer() {
    loadId++;
    window.PdfViewer.clear($('forscoreViewer'));
    if (blobUrl) { URL.revokeObjectURL(blobUrl); blobUrl = null; }
  }
  function openPanel() {
    window.showCentralPanel('forscore');
    window.setActiveTopBarIcon('forscoreBtn');
    const dims = window.APP_DIMENSIONS;
    if (window.api && window.api.resizeWindow) window.api.resizeWindow(dims ? dims.width2 : 1000, dims ? dims.height : 826);
  }
  function view(song) {
    shown = song;
    $('forscoreTitle').textContent = song ? title(song) : 'forScore';
    $('forscoreList').style.display = song ? 'none' : '';
    $('forscoreViewer').style.display = song ? '' : 'none';
    $('forscoreActions').style.display = song ? '' : 'none';
    clearViewer();
  }
  function openList() {
    openPanel(); view(null);
    buildList($('forscoreList'), { editable: true, onPick: f => { if (window.onForscorePicked) window.onForscorePicked(f); openSong(f); } });
  }
  async function openSong(f) {
    openPanel(); view(f);
    const id = loadId, viewer = $('forscoreViewer');
    viewer.innerHTML = '<div class="score-loading">Loading…</div>';
    try {
      const res = await api.readForscore(f);
      if (id !== loadId) return; // another song was opened meanwhile
      if (!res || !res.ok) throw new Error((res && res.error) || 'Could not open this song.');
      blobUrl = URL.createObjectURL(new Blob([res.data], { type: 'application/pdf' }));
      window.PdfViewer.show(viewer, blobUrl);
    } catch (err) {
      if (id !== loadId) return;
      viewer.innerHTML = '<div class="score-loading"></div>';
      viewer.firstChild.textContent = err.message;
    }
  }
  // Opened by a practice item: its song, or the list if it has none yet.
  function openForRow(row) { if (row.song) openSong(row.song); else openList(); }

  // Checks the library when the app opens and says so if songs were added.
  async function checkForNew() {
    try { await load(); } catch (err) { console.error('forScore: start-up check failed', err); return; }
    const names = files.filter(f => added.has(f)).map(title);
    if (!names.length) return;
    const n = document.createElement('div'); n.className = 'fs-notice'; n.setAttribute('role', 'status');
    const text = document.createElement('span');
    text.textContent = (names.length === 1 ? 'New forScore song: ' : names.length + ' new forScore songs: ')
      + names.slice(0, 3).join(', ') + (names.length > 3 ? ' and ' + (names.length - 3) + ' more' : '');
    const close = document.createElement('button'); close.className = 'fs-tool'; close.textContent = '×'; close.setAttribute('aria-label', 'Dismiss');
    close.addEventListener('click', () => n.remove());
    n.append(text, close);
    document.body.appendChild(n);
    setTimeout(() => n.remove(), 12000);
  }

  if (available) {
    checkForNew();
    $('forscoreBtn').style.display = '';
    $('forscoreBtn').addEventListener('click', () => {
      if (window.clearSettingsRowTarget) window.clearSettingsRowTarget();
      if (window.closeFunctionNotes) window.closeFunctionNotes();
      openList();
    });
    $('forscoreBackBtn').addEventListener('click', () => {
      // From a song opened by browsing, go back to the list; otherwise leave.
      if (shown && !window.isPracticeActive()) { openList(); return; }
      view(null);
      window.hideAllCentralPanels();
      window.setActiveTopBarIcon('practiceListBtn');
    });
    $('forscoreChangeBtn').addEventListener('click', openList);
    $('forscoreOpenBtn').addEventListener('click', () => { if (shown) api.openInForscore(shown); });
  }

  window.Forscore = { available, title, songNamer, buildList, pick, openForRow, shownSong: () => shown };
})();
