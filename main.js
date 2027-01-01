const { app, BrowserWindow, Menu, session, ipcMain, systemPreferences, shell, safeStorage } = require('electron');
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');

// Remembers the signed-in email/password across launches so the user isn't
// re-prompted every time. Encrypted at rest with Electron's safeStorage,
// which on macOS is backed by the login Keychain (Keychain Access shows the
// key as "Electron Safe Storage" / the app's own entry).
const CREDENTIALS_PATH = () => path.join(app.getPath('userData'), 'saved-credentials.bin');

function saveCredentials(email, password) {
  if (!safeStorage.isEncryptionAvailable()) return false;
  const payload = JSON.stringify({ email, password });
  fs.writeFileSync(CREDENTIALS_PATH(), safeStorage.encryptString(payload));
  return true;
}

function loadCredentials() {
  try {
    const encrypted = fs.readFileSync(CREDENTIALS_PATH());
    if (!safeStorage.isEncryptionAvailable()) return null;
    return JSON.parse(safeStorage.decryptString(encrypted));
  } catch (err) {
    return null;
  }
}

function clearCredentials() {
  try { fs.unlinkSync(CREDENTIALS_PATH()); } catch (err) { /* nothing to remove */ }
}

// Where the app's UI actually lives — defaults to the deployed site, or
// override with PRACTICOMETER_URL (e.g. a local static server) for dev work.
const APP_URL = process.env.PRACTICOMETER_URL || 'https://dcr-eyethink.github.io/preece-practicometer/';
// What the admin-only "dev" toggle in the top bar (index.html's devSiteBtn)
// switches to and from — a local static server serving an in-progress
// branch, so the live site can be left alone while testing. Override with
// PRACTICOMETER_DEV_URL if that server runs somewhere other than the
// default .claude/launch.json port.
const DEV_URL = process.env.PRACTICOMETER_DEV_URL || 'http://localhost:4173';

// Desktop-only "open other apps" buttons in the top bar. Fixed allowlist,
// launched via execFile (no shell) so the renderer can never inject an
// arbitrary command even though the window loads a remote page.
const LAUNCHABLE_APPS = ['GarageBand', 'iReal Pro', 'forScore'];

// forScore's own library on this Mac: a flat folder of PDFs, only ever read.
const FORSCORE_DIR = () => path.join(app.getPath('home'), 'Library/Containers/com.mgsdevelopment.forscore/Data/Documents');

function forscoreError(err) {
  if (err && err.code === 'ENOENT') return 'No forScore library was found on this Mac.';
  if (err && (err.code === 'EPERM' || err.code === 'EACCES')) return 'macOS is blocking access to forScore\u2019s files. Allow Practicometer in System Settings > Privacy & Security, then try again.';
  return 'The forScore library could not be read.';
}

async function forscoreFiles() {
  return (await fs.promises.readdir(FORSCORE_DIR())).filter(f => /\.pdf$/i.test(f) && !f.startsWith('.'));
}

async function listForscore() {
  try { return { ok: true, files: await forscoreFiles() }; }
  catch (err) { return { ok: false, error: forscoreError(err) }; }
}

// The window loads a remote page, so only names actually in the library are
// accepted: never a path.
async function readForscore(file) {
  try {
    if (!(await forscoreFiles()).includes(file)) return { ok: false, error: 'This song is no longer in your forScore library.' };
    return { ok: true, data: await fs.promises.readFile(path.join(FORSCORE_DIR(), file)) };
  } catch (err) { return { ok: false, error: forscoreError(err) }; }
}

// The user's own song titles and hidden songs ({ titles: { file: title },
// hidden: [file] }), kept with the app's data on this Mac.
const FORSCORE_LABELS = () => path.join(app.getPath('userData'), 'forscore-labels.json');

async function loadForscoreLabels() {
  try { return JSON.parse(await fs.promises.readFile(FORSCORE_LABELS(), 'utf8')); }
  catch (err) { return null; }
}

// Written to a temporary file first so a crash can't leave half a file.
async function saveForscoreLabels(labels) {
  const tmp = FORSCORE_LABELS() + '.tmp';
  await fs.promises.writeFile(tmp, JSON.stringify(labels, null, 2));
  await fs.promises.rename(tmp, FORSCORE_LABELS());
}

function openInForscore(file) {
  if (typeof file !== 'string' || !/\.pdf$/i.test(file)) return;
  return shell.openExternal('forscore://open?path=' + encodeURIComponent(file));
}

// The most recently created window and whether it's currently pointed at
// DEV_URL instead of APP_URL — toggled by the admin-only dev button.
let mainWindow = null;
let onDevSite = false;

function createWindow() {
  const win = new BrowserWindow({
    width: 1360,
    height: 826,
    resizable: true,
    acceptFirstMouse: true,
    title: 'Practicometer',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js')
    }
  });
  // Links like target="_blank" (e.g. the welcome video) should open in the
  // user's real browser, not spawn another in-app window.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) shell.openExternal(url);
    return { action: 'deny' };
  });

  // Electron shows no right-click menu by default, so misspelling
  // suggestions never appear. Build one: suggestions, add-to-dictionary,
  // and the usual edit commands.
  win.webContents.on('context-menu', (_e, p) => {
    const items = [];
    if (p.misspelledWord) {
      for (const sug of p.dictionarySuggestions.slice(0, 6)) items.push({ label: sug, click: () => win.webContents.replaceMisspelling(sug) });
      if (!p.dictionarySuggestions.length) items.push({ label: 'No suggestions', enabled: false });
      items.push({ type: 'separator' });
      items.push({ label: 'Add to Dictionary', click: () => win.webContents.session.addWordToSpellCheckerDictionary(p.misspelledWord) });
      items.push({ type: 'separator' });
    }
    if (p.isEditable) items.push({ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' });
    else if (p.selectionText) items.push({ role: 'copy' });
    if (items.length) Menu.buildFromTemplate(items).popup({ window: win });
  });

  mainWindow = win;
  onDevSite = false;
  win.on('closed', () => { if (mainWindow === win) mainWindow = null; });
  win.loadURL(APP_URL);
}

// Flips the focused window between the live site and DEV_URL. Always
// re-clears the cache first (same reasoning as the startup clearCache
// below) so switching never serves a stale cached copy of either side.
async function toggleDevSite() {
  if (!mainWindow) return onDevSite;
  onDevSite = !onDevSite;
  await session.defaultSession.clearCache();
  mainWindow.loadURL(onDevSite ? DEV_URL : APP_URL);
  return onDevSite;
}

app.whenReady().then(async () => {
  // The app is a thin wrapper that just loads a live web page — always
  // fetch it (and its scripts) fresh rather than risking a stale disk-
  // cached copy from a previous launch, since there's no in-app way to
  // "reload" otherwise and web-content fixes wouldn't require a rebuild.
  await session.defaultSession.clearCache();

  // setPermissionRequestHandler below only gates the in-page prompt — on
  // macOS the mic never actually works (and the app never even shows up in
  // System Settings > Privacy & Security > Microphone) until the OS-level
  // access is requested through this API.
  if (process.platform === 'darwin' && systemPreferences.askForMediaAccess) {
    await systemPreferences.askForMediaAccess('microphone');
  }
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    callback(permission === 'media' || permission === 'midi' || permission === 'midiSysex' || permission === 'fullscreen');
  });
  ipcMain.handle('launch-app', (e, appName) => {
    if (!LAUNCHABLE_APPS.includes(appName)) return;
    execFile('open', ['-a', appName]);
  });
  ipcMain.handle('forscore-list', () => listForscore());
  ipcMain.handle('forscore-read', (e, file) => readForscore(file));
  ipcMain.handle('forscore-labels-load', () => loadForscoreLabels());
  let labelsSaving = Promise.resolve(); // one save at a time, in order
  ipcMain.handle('forscore-labels-save', (e, labels) => (labelsSaving = labelsSaving.catch(() => {}).then(() => saveForscoreLabels(labels))));
  ipcMain.handle('forscore-open', (e, file) => openInForscore(file));
  ipcMain.handle('save-credentials', (e, email, password) => saveCredentials(email, password));
  ipcMain.handle('load-credentials', () => loadCredentials());
  ipcMain.handle('clear-credentials', () => clearCredentials());
  ipcMain.handle('toggle-dev-site', () => toggleDevSite());
  createWindow();
});

app.on('window-all-closed', () => { app.quit(); });

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
