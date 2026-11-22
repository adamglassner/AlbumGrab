// AlbumGrab panel: the main interface. It starts the engine (content.js) in the current tab,
// receives each photo the engine finds, and saves it into the chosen folder.
const $ = (id) => document.getElementById(id);

const DEFAULTS = {
  saveMode: 'folder', folderName: '', perAlbum: true, naming: 'num_id', delay: 700, max: 5000,
  minSize: 120, skipExisting: true, scroll: true, csv: false, overlay: true,
  types: ['jpg', 'png', 'webp', 'gif', 'other'], modes2: {}
};

const MODES = {
  viewer: { ico: '✨', title: 'Open each photo - full size', badge: 'Best', desc: 'Opens every photo in the big viewer and saves that large, full-resolution version.' },
  open:   { ico: '✨', title: 'Open each photo - full size', badge: 'Best', desc: 'Follows every thumbnail to its full-size photo (link, photo page or pop-up viewer) and saves that.' },
  reddit: { ico: '🧡', title: 'Whole subreddit, user or post', badge: 'Best', desc: 'Original full-size files straight from Reddit, galleries included.' },
  page:   { ico: '⚡', title: 'Quick - images as shown on the page', desc: 'Faster, but saves pictures only at the size the page shows them.' }
};
const SITE_MODES = { facebook: ['viewer'], instagram: ['viewer'], reddit: ['reddit', 'open'], generic: ['open', 'page'] };
const SITE_ICON = { facebook: '📘', instagram: '📸', reddit: '👽', generic: '🌐' };
const SITE_NAME = { facebook: 'Facebook', instagram: 'Instagram', reddit: 'Reddit', generic: 'Any site' };

let settings = { ...DEFAULTS };
let rootDir = null;      // FileSystemDirectoryHandle chosen by the user
let tab = null;          // tab we're looking at
let info = null;         // what the engine reports about that tab
let job = null;          // running job
let infoTimer = null;

// ---------------- settings ----------------
async function loadSettings() {
  const s = await chrome.storage.local.get(null);
  settings = { ...DEFAULTS, ...s };
  try { rootDir = await agIdb.get('root'); } catch (e) { rootDir = null; }
}
function save(patch) { Object.assign(settings, patch); chrome.storage.local.set(patch); }

function bindSettingsUI() {
  $('perAlbum').checked = settings.perAlbum;
  $('naming').value = settings.naming;
  $('max').value = settings.max;
  $('minSize').value = settings.minSize;
  $('skipExisting').checked = settings.skipExisting;
  $('scroll').checked = settings.scroll;
  $('csv').checked = settings.csv;
  $('overlay').checked = settings.overlay;
  document.querySelectorAll('#types input').forEach((c) => { c.checked = settings.types.includes(c.value); });
  segSet('saveSeg', settings.saveMode);
  segSet('speedSeg', String(settings.delay));

  $('perAlbum').onchange = () => { save({ perAlbum: $('perAlbum').checked }); refreshSaveUI(); };
  $('naming').onchange = () => save({ naming: $('naming').value });
  $('max').onchange = () => save({ max: Math.max(1, +$('max').value || DEFAULTS.max) });
  $('minSize').onchange = () => save({ minSize: Math.max(0, +$('minSize').value || 0) });
  for (const k of ['skipExisting', 'scroll', 'csv', 'overlay']) $(k).onchange = () => save({ [k]: $(k).checked });
  document.querySelectorAll('#types input').forEach((c) => {
    c.onchange = () => save({ types: [...document.querySelectorAll('#types input:checked')].map((x) => x.value) });
  });
  segBind('saveSeg', (v) => { save({ saveMode: v }); refreshSaveUI(); });
  segBind('speedSeg', (v) => save({ delay: +v }));
}

function segSet(id, v) { document.querySelectorAll(`#${id} button`).forEach((b) => b.classList.toggle('on', b.dataset.v === v)); }
function segBind(id, fn) {
  document.querySelectorAll(`#${id} button`).forEach((b) => b.addEventListener('click', () => { segSet(id, b.dataset.v); fn(b.dataset.v); }));
}

function refreshSaveUI() {
  const folderMode = settings.saveMode === 'folder';
  $('folderBox').classList.toggle('hidden', !folderMode);
  $('downloadsBox').classList.toggle('hidden', folderMode);
  $('folderBox').classList.toggle('set', !!rootDir);
  $('folderName').textContent = rootDir ? rootDir.name : 'No folder chosen yet';
  $('folderSub').textContent = rootDir ? 'Saves straight into this folder - no pop-ups' : 'Pick any folder - e.g. Pictures\\Family';
  $('chooseFolder').textContent = rootDir ? 'Change…' : 'Choose…';
  $('albumRow').classList.toggle('hidden', !settings.perAlbum);
}

async function chooseFolder() {
  try {
    const dir = await window.showDirectoryPicker({ id: 'albumgrab', mode: 'readwrite', startIn: 'pictures' });
    rootDir = dir;
    await agIdb.set('root', dir);
    save({ saveMode: 'folder', folderName: dir.name });
    segSet('saveSeg', 'folder');
    refreshSaveUI();
  } catch (e) {
    if (e.name === 'AbortError') return;
    // Some browsers don't allow the folder dialog inside the side panel - use a tab instead
    chrome.tabs.create({ url: chrome.runtime.getURL('picker.html') });
  }
}

// ---------------- current tab ----------------
async function currentTab() {
  try {
    const win = await chrome.windows.getLastFocused({ windowTypes: ['normal'] });
    const [t] = await chrome.tabs.query({ active: true, windowId: win.id });
    return t;
  } catch (e) {
    const [t] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    return t;
  }
}

async function refreshTab() {
  if (job && job.running) return; // stay on the tab we're downloading from
  tab = await currentTab();
  info = null;
  const bad = !tab || !/^https?:/.test(tab.url || '') || /chromewebstore\.google\.com|microsoftedge\.microsoft\.com\/addons/.test(tab.url || '');
  $('pageCard').classList.toggle('bad', bad);
  if (bad) {
    $('siteChip').textContent = '-';
    $('siteIcon').textContent = '🚫';
    $('pageTitle').textContent = 'Open a website with photos';
    $('pageHint').textContent = "AlbumGrab can't run on browser or store pages.";
    $('startBtn').disabled = true;
    $('modes').innerHTML = '';
    return;
  }
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
    info = await chrome.tabs.sendMessage(tab.id, { type: 'ag-info' });
  } catch (e) {
    $('pageTitle').textContent = tab.title || tab.url;
    $('pageHint').textContent = 'Still loading - one moment…';
    $('startBtn').disabled = true;
    setTimeout(refreshTab, 1200);
    return;
  }
  $('startBtn').disabled = false;
  $('siteChip').textContent = SITE_NAME[info.site];
  $('siteIcon').textContent = SITE_ICON[info.site];
  $('pageTitle').textContent = tab.title || info.title;
  if (!$('album').dataset.touched || $('album').dataset.tab !== String(tab.id) + tab.url) {
    $('album').value = info.title;
    $('album').dataset.tab = String(tab.id) + tab.url;
    $('album').dataset.touched = '';
  }
  buildModes();
  if (info.state && info.state.running) attachToRunning();
}

function buildModes() {
  const list = SITE_MODES[info.site] || ['page'];
  const saved = settings.modes2[info.site];
  const chosen = list.includes(saved) ? saved : list[0];
  $('modes').innerHTML = list.map((m) => {
    const M = MODES[m];
    return `<label class="mode ${m === chosen ? 'on' : ''}"><input type="radio" name="mode" value="${m}" ${m === chosen ? 'checked' : ''}>
      <span class="ico">${M.ico}</span><span><b>${M.title}${M.badge && list.length > 1 ? `<span class="badge">${M.badge}</span>` : ''}</b>
      <small>${M.desc}</small></span></label>`;
  }).join('');
  document.querySelectorAll('input[name=mode]').forEach((r) => r.addEventListener('change', () => {
    document.querySelectorAll('.mode').forEach((l) => l.classList.toggle('on', l.querySelector('input').checked));
    save({ modes2: { ...settings.modes2, [info.site]: r.value } });
    updateHint();
  }));
  updateHint();
}

function currentMode() { const r = document.querySelector('input[name=mode]:checked'); return r ? r.value : 'page'; }

function updateHint() {
  const m = currentMode();
  let h = '';
  if (m === 'viewer' && info.site === 'facebook') h = info.inViewer
    ? 'Starts from the open photo and steps through the rest. For a whole album, close the photo and start from the album page.'
    : 'Ready. It scrolls down to list every photo, opens each one at full size, then double-checks that none were missed.';
  else if (m === 'viewer' && info.site === 'instagram') h = info.inViewer ? 'Ready - starts from the open post.' : 'Open a profile or a post, then press Start. Videos are skipped.';
  else if (m === 'reddit') h = 'Hot / New / Top follows the page you are on.';
  else if (m === 'open') h = 'Opens each photo and saves the full-size version.' + (settings.scroll ? ' Scrolls down first to find them all.' : '');
  else h = settings.scroll ? 'Scrolls down to load everything, then saves.' : 'Saves the images loaded right now.';
  $('pageHint').textContent = h;
}

// ---------------- saving ----------------
const EXT_BY_TYPE = { 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif', 'image/bmp': 'bmp', 'image/heic': 'heic', 'video/mp4': 'mp4' };
function extFromUrl(url) {
  try {
    const u = new URL(url);
    if (/dst-jpg/.test(u.search)) return 'jpg'; // Facebook/Instagram serve JPGs from .png-looking URLs
    const m = u.pathname.match(/\.(jpe?g|png|gif|webp|avif|bmp|heic)$/i);
    if (m) return m[1].toLowerCase().replace('jpeg', 'jpg');
    const f = u.searchParams.get('format');
    if (f && /^(jpe?g|png|webp|gif)$/i.test(f)) return f.toLowerCase().replace('jpeg', 'jpg');
  } catch (e) {}
  return '';
}
function stemFromUrl(url) {
  try { const p = new URL(url).pathname.split('/').pop() || ''; return p.replace(/\.[a-z0-9]+$/i, ''); } catch (e) { return ''; }
}
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i;
function clean(s, fallback = '') {
  let out = String(s || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').trim();
  out = out.replace(/^[.\s]+|[.\s]+$/g, '').slice(0, 80).trim();
  return !out || RESERVED.test(out) ? fallback : out;
}
const typeAllowed = (ext) => settings.types.includes(['jpg', 'png', 'webp', 'gif'].includes(ext) ? ext : 'other');

function buildName(meta, ext) {
  const n = String(job.nextNum).padStart(4, '0');
  const id = clean(meta.id || stemFromUrl(meta.url), 'photo').slice(0, 60);
  const today = new Date().toISOString().slice(0, 10);
  const base = {
    num_id: `${n}_${id}`,
    album_num: `${clean(job.album, 'Album')} ${n}`,
    date_num: `${meta.date || today}_${n}`,
    id: id,
    num: n
  }[settings.naming] || `${n}_${id}`;
  let name = `${base}.${ext}`;
  for (let i = 2; job.existing.has(name.toLowerCase()); i++) name = `${base} (${i}).${ext}`;
  return name;
}

function alreadySaved(meta) {
  if (!settings.skipExisting || !['num_id', 'id'].includes(settings.naming)) return false;
  const id = clean(meta.id || stemFromUrl(meta.url), 'photo').slice(0, 60).toLowerCase();
  return !!id && job.existingIds.has(id);
}

async function prepareTarget() {
  job.existing = new Set();
  job.existingIds = new Set();
  job.nextNum = 1;
  if (settings.saveMode !== 'folder') {
    job.subPath = 'AlbumGrab' + (settings.perAlbum ? '/' + clean(job.album, 'Photos') : '');
    return;
  }
  let dir = rootDir;
  if (settings.perAlbum) dir = await rootDir.getDirectoryHandle(clean(job.album, 'Photos'), { create: true });
  job.dir = dir;
  let maxNum = 0;
  for await (const [name, h] of dir.entries()) {
    if (h.kind !== 'file') continue;
    job.existing.add(name.toLowerCase());
    const m = name.match(/^(\d{3,})[ _.]/) || name.match(/ (\d{3,})\.\w+$/) || name.match(/_(\d{3,})\.\w+$/);
    if (m) maxNum = Math.max(maxNum, +m[1]);
  }
  // photo IDs already in the folder (from "0001_ID.jpg" or "ID.jpg" names)
  job.existingIds = new Set();
  for (const name of job.existing) {
    const stem = name.replace(/\.[a-z0-9]+$/i, '').replace(/ \(\d+\)$/, '');
    job.existingIds.add(stem);
    const m = stem.match(/^\d{3,}_(.+)$/);
    if (m) job.existingIds.add(m[1]);
  }
  job.nextNum = maxNum + 1;
}

async function handleItem(url, meta) {
  meta.url = url;
  const key = (meta.id || stemFromUrl(url) || url).toLowerCase();
  if (job.savedKeys.has(key)) return 'skipped';
  if (alreadySaved(meta)) { job.savedKeys.add(key); return 'skipped'; }
  try {
    if (settings.saveMode === 'folder') {
      const res = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const blob = await res.blob();
      const type = (blob.type || '').split(';')[0];
      if (type && !type.startsWith('image/')) throw new Error('not an image (' + type + ')');
      const ext = EXT_BY_TYPE[type] || extFromUrl(url) || 'jpg';
      if (!typeAllowed(ext)) return 'skipped';
      const name = buildName(meta, ext);
      const fh = await job.dir.getFileHandle(name, { create: true });
      const w = await fh.createWritable();
      await w.write(blob);
      await w.close();
      job.existing.add(name.toLowerCase());
      job.existingIds.add(clean(meta.id || stemFromUrl(url), 'photo').slice(0, 60).toLowerCase());
      job.nextNum++;
      addThumb(URL.createObjectURL(blob), true);
      job.rows.push([name, meta.caption || '', meta.pageUrl || '', url, meta.date || '', meta.author || '']);
    } else {
      const ext = extFromUrl(url) || 'jpg';
      if (!typeAllowed(ext)) return 'skipped';
      const name = buildName(meta, ext);
      const id = await chrome.downloads.download({ url, filename: `${job.subPath}/${name}`, conflictAction: 'uniquify', saveAs: false });
      if (id === undefined) throw new Error('download refused');
      job.existing.add(name.toLowerCase());
      job.existingIds.add(clean(meta.id || stemFromUrl(url), 'photo').slice(0, 60).toLowerCase());
      job.nextNum++;
      addThumb(url, false);
      job.rows.push([name, meta.caption || '', meta.pageUrl || '', url, meta.date || '', meta.author || '']);
    }
    job.savedKeys.add(key);
    return 'saved';
  } catch (e) {
    logError(`${e.message} - ${url.slice(0, 80)}`);
    return 'failed';
  }
}

async function writeCsv() {
  if (!settings.csv || !job.rows.length) return;
  const esc = (v) => `"${String(v).replace(/"/g, '""')}"`;
  const header = 'file,caption,page,image_url,date,author\n';
  const body = job.rows.map((r) => r.map(esc).join(',')).join('\n') + '\n';
  try {
    if (settings.saveMode === 'folder') {
      let prev = '';
      try { prev = await (await (await job.dir.getFileHandle('albumgrab-info.csv')).getFile()).text(); } catch (e) {}
      const fh = await job.dir.getFileHandle('albumgrab-info.csv', { create: true });
      const w = await fh.createWritable();
      await w.write((prev || '﻿' + header) + body);
      await w.close();
    } else {
      const url = 'data:text/csv;charset=utf-8,' + encodeURIComponent('﻿' + header + body);
      await chrome.downloads.download({ url, filename: `${job.subPath}/albumgrab-info.csv`, conflictAction: 'uniquify', saveAs: false });
    }
  } catch (e) { logError('Could not write the info file: ' + e.message); }
}

// ---------------- progress UI ----------------
function addThumb(src, revoke) {
  const box = $('thumbs');
  const img = document.createElement('img');
  img.src = src;
  box.prepend(img);
  while (box.children.length > 12) {
    const old = box.lastElementChild;
    if (old.src.startsWith('blob:')) URL.revokeObjectURL(old.src);
    old.remove();
  }
}
function logError(t) { const l = $('log'); l.classList.remove('hidden'); const d = document.createElement('div'); d.textContent = '⚠ ' + t; l.prepend(d); }

function showRunning(on) {
  $('setup').classList.add('hidden');
  $('progress').classList.remove('hidden');
  $('startBtn').classList.add('hidden');
  $('runBtns').classList.toggle('hidden', !on);
  $('againBtn').classList.toggle('hidden', on);
}

function renderProgress(raw) {
  const b = (job && job.base) || { done: 0, skipped: 0, failed: 0, videos: 0 };
  const st = { ...raw, done: raw.done + b.done, skipped: raw.skipped + b.skipped, failed: raw.failed + b.failed, videos: (raw.videos || 0) + b.videos };
  if (job && raw.running) job.last = raw;
  $('phase').textContent = st.phase;
  $('stSaved').textContent = st.done;
  $('stSkipped').textContent = st.skipped;
  $('stFailed').textContent = st.failed;
  $('stVideos').textContent = st.videos;
  $('ringNum').textContent = st.done;
  const ring = $('ring');
  const total = st.total || st.found || 0;
  const doneish = st.done + st.skipped + st.failed + (st.videos || 0);
  const knownTotal = total > 0 && (!!st.total || (job && ['page', 'reddit', 'open'].includes(job.mode)));
  ring.classList.toggle('spin', st.running && !knownTotal);
  ring.classList.toggle('done', !st.running);
  $('ringFg').style.strokeDashoffset = !st.running ? 0 : knownTotal ? 97.4 * (1 - Math.min(1, doneish / total)) : 70;
  $('pauseBtn').textContent = st.paused ? 'Resume' : 'Pause';
}

// ---------------- run ----------------
async function start() {
  if (!info) return;
  const mode = currentMode();
  if (settings.saveMode === 'folder') {
    if (!rootDir) { await chooseFolder(); if (!rootDir) return; }
    let perm = await rootDir.queryPermission({ mode: 'readwrite' });
    if (perm !== 'granted') perm = await rootDir.requestPermission({ mode: 'readwrite' });
    if (perm !== 'granted') { alert('AlbumGrab needs permission to save into that folder.'); return; }
  }
  job = {
    id: 'job' + Date.now(), tabId: tab.id, mode, running: true, rows: [],
    album: clean($('album').value, '') || info.title,
    startUrl: tab.url, savedKeys: new Set(), resumes: 0,
    base: { done: 0, skipped: 0, failed: 0, videos: 0 }, last: null
  };
  $('thumbs').innerHTML = '';
  $('log').innerHTML = '';
  $('log').classList.add('hidden');
  try { await prepareTarget(); } catch (e) { alert('Could not open the folder: ' + e.message); job = null; return; }
  $('where').textContent = settings.saveMode === 'folder'
    ? `→ ${rootDir.name}${settings.perAlbum ? ' › ' + clean(job.album, 'Photos') : ''}`
    : `→ Downloads › ${job.subPath.replace(/\//g, ' › ')}`;
  showRunning(true);
  renderProgress({ phase: 'Starting…', done: 0, skipped: 0, failed: 0, videos: 0, running: true });
  job.opts = { mode, album: job.album, delay: settings.delay, max: settings.max, minSize: settings.minSize, scroll: settings.scroll, overlay: settings.overlay };
  await chrome.tabs.sendMessage(tab.id, { type: 'ag-start', jobId: job.id, opts: job.opts });
}

// ---------------- recovering when the site reloads the page ----------------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function waitTabComplete(tabId, timeout = 30000) {
  return new Promise((resolve) => {
    const done = () => { chrome.tabs.onUpdated.removeListener(fn); clearTimeout(t); resolve(); };
    const fn = (id, ch) => { if (id === tabId && ch.status === 'complete') done(); };
    const t = setTimeout(done, timeout);
    chrome.tabs.onUpdated.addListener(fn);
  });
}

function finishJob(phase) {
  if (!job) return;
  job.running = false;
  showRunning(false);
  renderProgress({ ...(job.last || { done: 0, skipped: 0, failed: 0, videos: 0 }), done: 0, skipped: 0, failed: 0, videos: 0, running: false, phase });
  writeCsv();
}

async function checkEngineAlive() {
  if (!job || !job.running || job.resuming || job.stopping) return;
  let alive = false;
  try {
    const r = await chrome.tabs.sendMessage(job.tabId, { type: 'ag-info' });
    alive = !!(r && r.jobId === job.id);
  } catch (e) { alive = false; }
  if (!alive) resumeJob();
}

async function resumeJob() {
  if (!job || !job.running || job.stopping) return;
  job.resuming = true;
  job.resumes++;
  // keep the counts from the engine that just stopped
  if (job.last) {
    for (const k of ['done', 'skipped', 'failed', 'videos']) job.base[k] += job.last[k] || 0;
    job.last = null;
  }
  if (job.resumes > 8) { job.resuming = false; finishJob('Stopped - the page kept reloading. Press Start again; saved photos will be skipped.'); return; }
  $('phase').textContent = 'The page reloaded - picking up where it left off…';
  try {
    let t = await chrome.tabs.get(job.tabId);
    if (t.status !== 'complete') { await waitTabComplete(job.tabId, 20000); t = await chrome.tabs.get(job.tabId); }
    if (t.url !== job.startUrl) {
      const done = waitTabComplete(job.tabId, 30000);
      await chrome.tabs.update(job.tabId, { url: job.startUrl });
      await done;
    }
    await sleep(2000); // let the site draw its photos
    await chrome.scripting.executeScript({ target: { tabId: job.tabId }, files: ['content.js'] });
    job.id = 'job' + Date.now();
    job.resuming = false;
    await chrome.tabs.sendMessage(job.tabId, {
      type: 'ag-start', jobId: job.id,
      opts: { ...job.opts, resume: { saved: [...job.savedKeys] } }
    });
  } catch (e) {
    job.resuming = false;
    finishJob('Stopped - could not get back to the page (' + e.message + '). Press Start again; saved photos will be skipped.');
  }
}

function attachToRunning() {
  // panel was reopened while the engine was still working in this tab
  if (job) return;
  job = { id: info.jobId, tabId: tab.id, mode: '', running: true, rows: [], album: info.title, detached: true };
  showRunning(true);
  $('where').textContent = 'Still running from before - reopen not supported for saving. Press Stop.';
  renderProgress(info.state);
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg) return;
  if (msg.type === 'ag-folder-changed') {
    agIdb.get('root').then((d) => { rootDir = d; settings.saveMode = 'folder'; segSet('saveSeg', 'folder'); refreshSaveUI(); });
    return;
  }
  if (!job || !sender.tab || sender.tab.id !== job.tabId || msg.jobId !== job.id) return;
  if (msg.type === 'ag-item') {
    if (job.detached) { sendResponse({ status: 'failed' }); return; }
    handleItem(msg.url, msg.meta || {}).then((status) => sendResponse({ status }));
    return true;
  }
  if (msg.type === 'ag-progress') {
    renderProgress(msg.state);
    if (!msg.state.running && job.running) {
      job.running = false;
      showRunning(false);
      writeCsv();
    }
  }
});

$('startBtn').addEventListener('click', start);
$('chooseFolder').addEventListener('click', chooseFolder);
$('stopBtn').addEventListener('click', () => {
  if (!job) return;
  job.stopping = true;
  if (job.resuming) { finishJob('Stopped'); return; }
  chrome.tabs.sendMessage(job.tabId, { type: 'ag-stop' }).catch(() => finishJob('Stopped'));
});
$('pauseBtn').addEventListener('click', () => {
  if (!job) return;
  const pause = $('pauseBtn').textContent === 'Pause';
  chrome.tabs.sendMessage(job.tabId, { type: 'ag-pause', paused: pause }).catch(() => {});
  $('pauseBtn').textContent = pause ? 'Resume' : 'Pause';
});
$('againBtn').addEventListener('click', () => {
  job = null;
  $('progress').classList.add('hidden');
  $('setup').classList.remove('hidden');
  $('againBtn').classList.add('hidden');
  $('startBtn').classList.remove('hidden');
  refreshTab();
});
$('album').addEventListener('input', () => { $('album').dataset.touched = '1'; });

chrome.tabs.onActivated.addListener(() => refreshTab());
chrome.tabs.onUpdated.addListener((id, ch) => {
  // A real page load wipes the engine. Sites like Facebook also report in-page URL changes as "loading",
  // so ask the engine whether it is still alive before recovering.
  if (job && job.running && !job.resuming && !job.stopping && id === job.tabId && ch.status) {
    clearTimeout(job.aliveTimer);
    job.aliveTimer = setTimeout(checkEngineAlive, 1500);
    return;
  }
  if (tab && id === tab.id && (ch.status === 'complete' || ch.url)) {
    clearTimeout(infoTimer);
    infoTimer = setTimeout(refreshTab, 600);
  }
});
chrome.windows.onFocusChanged.addListener(() => { clearTimeout(infoTimer); infoTimer = setTimeout(refreshTab, 300); });

(async function init() {
  await loadSettings();
  bindSettingsUI();
  refreshSaveUI();
  await refreshTab();
})();
