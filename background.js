// KeepHawk background worker.
// - Opens the side panel when the toolbar icon is clicked (or a small window where side panels aren't supported).
// - Quick save: saves the single photo or video picked with the on-page save button.
importScripts('resolvers.js');

const hasSidePanel = !!(chrome.sidePanel && chrome.sidePanel.setPanelBehavior);
if (hasSidePanel) {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
} else {
  chrome.action.onClicked.addListener(() => {
    chrome.windows.create({ url: 'panel.html?window=1', type: 'popup', width: 420, height: 860 });
  });
}

const QUICK_FOLDER = 'Quick saves';
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i;
function clean(s, fallback) {
  let out = String(s || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').trim();
  out = out.replace(/^[.\s]+|[.\s]+$/g, '').slice(0, 80).trim();
  return !out || RESERVED.test(out) ? fallback : out;
}
function extFromUrl(url) {
  try {
    const u = new URL(url);
    if (/dst-jpg/.test(u.search)) return 'jpg';
    const m = u.pathname.match(/\.(jpe?g|png|gif|webp|avif|bmp|heic|mp4|webm|mov|m4v|mkv|ogv|m4a|mp3)$/i);
    if (m) return m[1].toLowerCase().replace('jpeg', 'jpg');
    const f = u.searchParams.get('format');
    if (f && /^(jpe?g|png|webp|gif)$/i.test(f)) return f.toLowerCase().replace('jpeg', 'jpg');
  } catch (e) {}
  return '';
}

let creatingWriter = null;
async function ensureWriter() {
  if (chrome.offscreen.hasDocument && await chrome.offscreen.hasDocument()) return;
  if (!creatingWriter) {
    creatingWriter = chrome.offscreen.createDocument({
      url: 'writer.html', reasons: ['BLOBS'], justification: 'Save photos and videos into the folder the user chose in KeepHawk'
    }).catch((e) => { if (!/single offscreen|already/i.test(e.message)) throw e; }).finally(() => { creatingWriter = null; });
  }
  await creatingWriter;
}

async function saveToDownloads(url, base, kind) {
  const ext = extFromUrl(url) || (kind === 'video' ? 'mp4' : 'jpg');
  const id = await chrome.downloads.download({ url, filename: `KeepHawk/${QUICK_FOLDER}/${base}.${ext}`, conflictAction: 'uniquify', saveAs: false });
  if (id === undefined) throw new Error('the browser refused the download');
  return { ok: true, where: `Downloads › KeepHawk › ${QUICK_FOLDER}` };
}

// msg: { url | urls, kind, resolve, id, audio, name }
async function quickSave(msg) {
  let urls = msg.urls || [msg.url];
  if (msg.resolve === 'xvideo') urls = await resolveXVideos(msg.id);
  else if (msg.resolve === 'fbvideo') { const u = await resolveFacebookVideo(msg.id); urls = u ? [u] : []; }
  else if (msg.resolve === 'pagevideo') { const u = await resolvePageVideo(msg.url); urls = u ? [u] : []; }
  urls = urls.filter(Boolean);
  if (!urls.length) {
    return { ok: false, error: msg.resolve === 'xvideo' ? 'X has no downloadable video for this post (it may be private or deleted)' : 'Couldn’t find the video file' };
  }
  const { saveMode = 'folder' } = await chrome.storage.local.get('saveMode');
  const base0 = clean(msg.name, msg.kind === 'video' ? 'video' : 'photo');
  let where = '', fellBack = false;
  for (let i = 0; i < urls.length; i++) {
    const base = urls.length > 1 ? `${base0}-${i + 1}` : base0;
    let r = null;
    if (saveMode === 'folder') {
      try {
        await ensureWriter();
        r = await chrome.runtime.sendMessage({ target: 'kh-writer', url: urls[i], subfolder: QUICK_FOLDER, base, kind: msg.kind });
      } catch (e) { r = { ok: false, error: e.message }; }
      if (r && !r.ok && (r.noFolder || r.needsPermission)) { fellBack = true; r = null; }
      else if (r && !r.ok) return { ok: false, error: r.error || 'Couldn’t save' };
    }
    if (!r) r = await saveToDownloads(urls[i], base, msg.kind);
    where = r.where;
    // Reddit: the sound is a separate file
    if (msg.kind === 'video' && Array.isArray(msg.audio) && msg.audio.length) {
      for (const a of msg.audio) {
        try {
          const h = await fetch(a, { method: 'HEAD' });
          if (!h.ok) continue;
          if (saveMode === 'folder' && !fellBack) await chrome.runtime.sendMessage({ target: 'kh-writer', url: a, subfolder: QUICK_FOLDER, base: base + ' (sound)', kind: 'video' });
          else await saveToDownloads(a, base + ' (sound)', 'video');
          break;
        } catch (e) { /* try the next */ }
      }
    }
  }
  return { ok: true, where, count: urls.length, fellBack };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === 'kh-quick-save') {
    quickSave(msg).then(sendResponse, (e) => sendResponse({ ok: false, error: e.message }));
    return true;
  }
});
