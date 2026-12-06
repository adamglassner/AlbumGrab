// KeepHawk writer: a hidden (offscreen) page that saves one file into the folder chosen in KeepHawk.
// The background worker can't write to folders itself, so it asks this page.
const EXT_BY_TYPE = {
  'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif',
  'image/bmp': 'bmp', 'image/heic': 'heic', 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov',
  'video/x-m4v': 'm4v', 'video/x-matroska': 'mkv', 'video/ogg': 'ogv', 'audio/mp4': 'm4a', 'audio/mpeg': 'mp3'
};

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

async function exists(dir, name) {
  try { await dir.getFileHandle(name); return true; } catch (e) { return false; }
}

async function writeFile({ url, subfolder, base, kind }) {
  const root = await agIdb.get('root');
  if (!root) return { ok: false, noFolder: true };
  if ((await root.queryPermission({ mode: 'readwrite' })) !== 'granted') return { ok: false, needsPermission: true };
  const dir = subfolder ? await root.getDirectoryHandle(subfolder, { create: true }) : root;
  const res = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer' });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (type && !/^(image|video|audio)\//.test(type) && !/octet-stream/.test(type)) throw new Error(`not a photo or video (${type})`);
  const ext = EXT_BY_TYPE[type] || extFromUrl(url) || (kind === 'video' ? 'mp4' : 'jpg');
  let name = `${base}.${ext}`;
  for (let i = 2; await exists(dir, name); i++) name = `${base} (${i}).${ext}`;
  const fh = await dir.getFileHandle(name, { create: true });
  const w = await fh.createWritable();
  await res.body.pipeTo(w); // streams big videos straight to disk
  return { ok: true, name, where: root.name + (subfolder ? ' › ' + subfolder : '') };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target !== 'kh-writer') return;
  writeFile(msg).then(sendResponse, (e) => sendResponse({ ok: false, error: e.message }));
  return true;
});
