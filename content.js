// KeepHawk engine - runs on every page (and is injected again by the side panel if needed).
// It FINDS photos and videos and hands each one to the KeepHawk panel, which saves it.
// It also shows the on-page save button on photos and videos (Quick save).
// Modes:
//   viewer : steps through the photo viewer one photo at a time (Facebook, Instagram) - full quality
//   reddit : reads Reddit's own JSON data (subreddit / user / post) - original files, galleries included
//   page   : every large image on the page (any website), optionally auto-scrolling to load more
(() => {
  // Already running here? (After KeepHawk is updated, the old copy is cut off from the extension - then start fresh.)
  if (window.__keephawkAlive && window.__keephawkAlive()) return;
  window.__keephawkAlive = () => { try { return !!chrome.runtime.id; } catch (e) { return false; } };
  window.__albumGrabV2 = true;

  const S = {
    running: false, stop: false, paused: false, finished: false,
    found: 0, done: 0, skipped: 0, failed: 0, videos: 0, phase: 'Ready'
  };
  let job = null; // { id, opts }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const host = location.hostname;
  const SITE = /(^|\.)facebook\.com$/.test(host) ? 'facebook'
    : /(^|\.)instagram\.com$/.test(host) ? 'instagram'
    : /(^|\.)reddit\.com$/.test(host) ? 'reddit'
    : /(^|\.)(x|twitter)\.com$/.test(host) ? 'x'
    : /(^|\.)twitch\.tv$/.test(host) ? 'twitch'
    : 'generic';

  // ---------- helpers ----------
  function cleanTitle() {
    if (SITE === 'reddit') {
      const m = location.pathname.match(/^\/(r|u|user)\/([^/]+)/i);
      if (m) return (m[1].toLowerCase() === 'r' ? 'r-' : 'u-') + m[2];
    }
    let t = document.title.replace(/^\(\d+\+?\)\s*/, '').trim();
    t = t.replace(/\s+[|•–—-]\s+[^|•–—-]{1,45}$/, '').trim();
    if (!t || /^(facebook|instagram|reddit)$/i.test(t)) {
      // Facebook photo viewer pages are just titled "Facebook" - use the profile name in the URL if possible
      const seg = location.pathname.split('/').filter(Boolean)[0];
      if (seg && !/^(photo|photo\.php|p|reel|media|groups)$/.test(seg)) return seg;
      return SITE === 'generic' ? host : SITE + ' photos';
    }
    return t.slice(0, 80);
  }

  function bestFromSrcset(srcset) {
    let best = null, bestW = -1;
    for (const part of srcset.split(/,\s+(?=\S)/)) {
      const [u, d] = part.trim().split(/\s+/);
      if (!u) continue;
      const w = d ? parseFloat(d) * (d.endsWith('x') ? 1000 : 1) : 0;
      if (w > bestW) { bestW = w; best = u; }
    }
    return best;
  }

  function bestSrc(img) {
    const ss = img.getAttribute('srcset');
    if (ss) { const b = bestFromSrcset(ss); if (b) return new URL(b, location.href).href; }
    return img.currentSrc || img.src || '';
  }

  function upgrade(url) {
    try {
      const u = new URL(url, location.href);
      if (u.hostname === 'preview.redd.it') return `https://i.redd.it${u.pathname}`;
      if (u.hostname === 'pbs.twimg.com' && u.pathname.startsWith('/media/')) { u.searchParams.set('name', 'orig'); return u.href; }
      if (u.hostname === 'i.pinimg.com') { u.pathname = u.pathname.replace(/^\/\d+x\d*\//, '/736x/'); return u.href; }
      if (u.hostname === 'i.imgur.com') {
        u.pathname = u.pathname.replace(/^\/([A-Za-z0-9]{7})[smltbh]\.(\w+)$/, '/$1.$2').replace(/\.gifv$/i, '.mp4');
        return u.href;
      }
      return u.href;
    } catch (e) { return url; }
  }

  function visible(el) {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none' && cs.opacity !== '0';
  }

  async function waitFor(fn, timeout = 10000, step = 200) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      if (S.stop) return null;
      const v = fn();
      if (v) return v;
      await sleep(step);
    }
    return null;
  }

  async function gate() {
    while (S.paused && !S.stop) { S.phase = 'Paused'; report(); await sleep(300); }
  }

  function pressRight() {
    const targets = [document.activeElement, document.body, document];
    for (const t of targets) {
      if (!t) continue;
      for (const type of ['keydown', 'keyup']) {
        t.dispatchEvent(new KeyboardEvent(type, { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39, which: 39, bubbles: true, cancelable: true }));
      }
    }
  }

  // ---------- talking to the panel ----------
  let lastReport = 0;
  function report(force) {
    renderOverlay();
    const now = Date.now();
    if (!force && now - lastReport < 250) return;
    lastReport = now;
    chrome.runtime.sendMessage({ type: 'ag-progress', jobId: job && job.id, state: { ...S } }).catch(() => {});
  }

  // Send one photo to the panel and wait until it is saved (or skipped).
  async function emit(url, meta = {}) {
    await gate();
    if (S.stop) return;
    try {
      const res = await chrome.runtime.sendMessage({
        type: 'ag-item', jobId: job.id, url,
        meta: { album: job.album, pageUrl: location.href, site: SITE, ...meta }
      });
      if (!res) throw new Error('no panel');
      if (res.status === 'saved') S.done++;
      else if (res.status === 'skipped') S.skipped++;
      else S.failed++;
    } catch (e) {
      S.stop = true;
      S.phase = 'The KeepHawk panel was closed - stopped.';
    }
    report();
  }

  // Tell the panel about something that wasn't saved, and why (shown in its "Skipped & not saved" list).
  function noteSkip(reason, url, meta = {}) {
    chrome.runtime.sendMessage({ type: 'ag-skip', jobId: job && job.id, reason, url, meta: { album: job && job.album, pageUrl: location.href, site: SITE, ...meta } }).catch(() => {});
  }

  // ---------- on-page overlay ----------
  let overlay = null;
  function renderOverlay() {
    if (!job || !job.opts.overlay) return;
    if (!overlay || !document.documentElement.contains(overlay)) {
      overlay = document.createElement('div');
      overlay.id = 'albumgrab-overlay';
      overlay.setAttribute('style', 'all:initial;position:fixed;right:16px;bottom:16px;z-index:2147483647;display:flex;align-items:center;gap:10px;' +
        'padding:10px 14px;border-radius:999px;background:rgba(24,25,28,.92);color:#fff;box-shadow:0 6px 24px rgba(0,0,0,.3);' +
        'font:600 12px/1.2 -apple-system,"Segoe UI",Roboto,Arial,sans-serif;backdrop-filter:blur(6px)');
      overlay.innerHTML = '<span data-ag="dot" style="width:8px;height:8px;border-radius:50%;background:#4f8cff;display:inline-block"></span>' +
        '<span data-ag="txt"></span>';
      document.documentElement.appendChild(overlay);
    }
    const dot = overlay.querySelector('[data-ag=dot]');
    dot.style.background = S.running ? (S.paused ? '#f5a623' : '#4f8cff') : '#34c759';
    overlay.querySelector('[data-ag=txt]').textContent =
      `KeepHawk · ${S.done} saved` + (S.skipped ? ` · ${S.skipped} skipped` : '') + (S.running ? '' : ' · done');
    if (!S.running) setTimeout(() => overlay && overlay.remove(), 6000);
  }

  // ---------- videos (any site) ----------
  // A video can be saved when the site serves it as one file (MP4, WebM, MOV…). Videos that are streamed in
  // small pieces (blob: players, .m3u8/.mpd playlists - YouTube, X, Twitch…) have no single file, so they're skipped.
  const VIDEO_EXT = /\.(mp4|webm|mov|m4v|mkv|ogv)(\?|#|$)/i;
  const STREAM_EXT = /\.(m3u8|mpd)(\?|#|$)/i;

  function isSavableVideo(u) {
    return !!u && /^https?:/i.test(u) && !STREAM_EXT.test(u);
  }

  // schema.org VideoObject "contentUrl" in the page's structured data (many sites publish it)
  function ldVideos(doc, base) {
    const out = [];
    const walk = (o) => {
      if (!o || typeof o !== 'object') return;
      if (Array.isArray(o)) { o.forEach(walk); return; }
      const t = [].concat(o['@type'] || []);
      if (t.includes('VideoObject') && typeof o.contentUrl === 'string') {
        out.push({ url: new URL(o.contentUrl, base).href, caption: o.name || o.description || '' });
      }
      for (const k of Object.keys(o)) if (o[k] && typeof o[k] === 'object') walk(o[k]);
    };
    doc.querySelectorAll('script[type="application/ld+json"]').forEach((s) => { try { walk(JSON.parse(s.textContent)); } catch (e) {} });
    return out;
  }

  // og:video / twitter:player:stream - only when they point straight at a video file
  function metaVideos(doc, base) {
    const out = [];
    doc.querySelectorAll('meta[property="og:video"], meta[property="og:video:url"], meta[property="og:video:secure_url"], meta[name="twitter:player:stream"]').forEach((m) => {
      const c = m.getAttribute('content');
      if (!c) return;
      const u = new URL(c, base).href;
      const typeMeta = doc.querySelector('meta[property="og:video:type"]');
      if (VIDEO_EXT.test(u) || (typeMeta && /^video\/(mp4|webm|quicktime)/i.test(typeMeta.getAttribute('content') || ''))) out.push({ url: u, caption: '' });
    });
    return out;
  }

  // X / Twitter: players stream in pieces, but each post's MP4 files are looked up by the panel from the post's id.
  function xTweetIdFor(el) {
    const art = el.closest('article');
    if (art) {
      const t = art.querySelector('a[href*="/status/"] time');
      const a = t && t.closest('a');
      const m = a && a.href.match(/\/status\/(\d+)/);
      if (m) return m[1];
    }
    const m = location.pathname.match(/\/status\/(\d+)/);
    return m ? m[1] : null;
  }

  function collectXVideos(map) {
    document.querySelectorAll('[data-testid="videoPlayer"], [data-testid="videoComponent"], article video').forEach((el) => {
      const id = xTweetIdFor(el);
      if (id && !map.has('x:' + id)) map.set('x:' + id, { url: `https://x.com/i/status/${id}`, kind: 'video', resolve: 'xvideo', id, caption: '' });
    });
  }

  // Twitch clips: each clip's page plays a plain MP4, which the panel reads from the clip's player.
  function collectTwitchClips(map) {
    document.querySelectorAll('a[href*="/clip/"], a[href*="clips.twitch.tv/"]').forEach((a) => {
      const m = a.href.match(/\/clip\/([A-Za-z0-9_-]+)/) || a.href.match(/clips\.twitch\.tv\/([A-Za-z0-9_-]+)/);
      if (!m || m[1] === 'create' || map.has('tw:' + m[1])) return;
      if (location.pathname.includes('/clip/' + m[1])) return; // the clip on screen is saved from its own player
      map.set('tw:' + m[1], { url: a.href, kind: 'video', resolve: 'pagevideo', id: m[1], caption: (a.getAttribute('aria-label') || a.textContent || '').trim().slice(0, 200) });
    });
  }

  // Every savable video on this page. Returns how many streamed (unsavable) players were seen, too.
  function collectVideos(map) {
    if (SITE === 'x') { collectXVideos(map); return 0; }
    if (SITE === 'twitch') collectTwitchClips(map);
    let streamed = 0;
    const add = (url, caption) => {
      if (!isSavableVideo(url)) return;
      const full = upgrade(url);
      const key = full.split('#')[0];
      if (!map.has(key)) map.set(key, { url: full, caption: caption || '', kind: 'video' });
    };
    document.querySelectorAll('video').forEach((v) => {
      if (v.closest('#albumgrab-overlay')) return;
      const srcs = [v.currentSrc, v.getAttribute('src') && new URL(v.getAttribute('src'), location.href).href,
        ...[...v.querySelectorAll('source[src]')].map((s) => new URL(s.getAttribute('src'), location.href).href)].filter(Boolean);
      const good = srcs.filter(isSavableVideo);
      if (good.length) add(good[0], v.getAttribute('aria-label') || v.title || '');
      else if (srcs.length || v.readyState > 0) streamed++;
    });
    document.querySelectorAll('a[href]').forEach((a) => { if (VIDEO_EXT.test(a.href)) add(a.href, a.textContent.trim().slice(0, 200)); });
    for (const v of [...ldVideos(document, location.href), ...metaVideos(document, location.href)]) add(v.url, v.caption);
    return streamed;
  }

  // ---------- page mode (any site) ----------
  function collectImages(map, minSize) {
    const add = (url, w, h, caption) => {
      if (!url || url.startsWith('data:') || url.startsWith('blob:')) return;
      // X: a video's preview picture - the video itself is saved instead
      if (SITE === 'x' && job && job.opts.videos && /(amplify_video_thumb|ext_tw_video_thumb|tweet_video_thumb)/.test(url)) return;
      if (/\.svg(\?|$)/i.test(url)) return;
      if ((w || h) && Math.max(w, h) < minSize) return;
      const full = upgrade(url);
      const key = full.split('#')[0];
      if (!map.has(key)) map.set(key, { url: full, caption });
    };
    document.querySelectorAll('img').forEach((img) => {
      if (img.closest('#albumgrab-overlay')) return;
      if (/profile picture|avatar|emoji/i.test(img.alt || '')) return;
      const r = img.getBoundingClientRect();
      add(bestSrc(img), Math.max(img.naturalWidth || 0, r.width), Math.max(img.naturalHeight || 0, r.height), img.alt || '');
    });
    document.querySelectorAll('a[href]').forEach((a) => {
      if (/\.(jpe?g|png|gif|webp|avif)(\?|$)/i.test(a.href)) add(a.href, 0, 0, a.textContent.trim().slice(0, 200));
    });
    document.querySelectorAll('[style*="background-image"]').forEach((el) => {
      const m = el.style.backgroundImage.match(/url\(["']?(.*?)["']?\)/);
      if (!m) return;
      const r = el.getBoundingClientRect();
      add(new URL(m[1], location.href).href, r.width, r.height, '');
    });
  }

  async function runPage(opts) {
    const map = new Map();
    if (opts.scroll) {
      S.phase = 'Scrolling to load everything…';
      let stable = 0, last = -1, lastH = -1;
      while (!S.stop && stable < 4 && map.size < opts.max) {
        await gate();
        collectImages(map, opts.minSize);
        if (opts.videos) collectVideos(map); // timelines (X…) drop posts once they scroll away
        S.found = map.size;
        S.phase = `Scrolling to load everything… ${map.size} found`;
        report();
        const h = document.documentElement.scrollHeight;
        if (map.size === last && h === lastH) stable++; else { stable = 0; last = map.size; lastH = h; }
        window.scrollTo(0, document.documentElement.scrollHeight);
        await sleep(1300);
      }
      window.scrollTo(0, 0);
    }
    collectImages(map, opts.minSize);
    if (opts.videos) {
      const streamed = collectVideos(map);
      if (streamed) { S.videos += streamed; noteSkip('streamed', location.href, { count: streamed }); }
    }
    const list = [...map.values()].slice(0, opts.max);
    S.found = list.length;
    S.phase = `Saving ${list.length} ${opts.videos ? 'photos and videos' : 'images'}…`;
    report(true);
    for (const it of list) {
      if (S.stop) break;
      await emit(it.url, { caption: it.caption, kind: it.kind || 'image', resolve: it.resolve, id: it.id });
      await sleep(opts.delay);
    }
  }

  // ---------- "open each photo" mode (any site) ----------
  // For every thumbnail, find the large version: a direct image link, the photo's own page,
  // or the pop-up viewer (lightbox) the site opens when you click it.
  const IMG_EXT = /\.(jpe?g|png|gif|webp|avif|bmp)(\?|#|$)/i;

  function collectThumbs(list, seen, minSize) {
    document.querySelectorAll('img').forEach((img) => {
      if (img.closest('#albumgrab-overlay') || seen.has(img)) return;
      if (/profile picture|avatar|emoji|logo|icon/i.test((img.alt || '') + ' ' + (img.className || ''))) return;
      const r = img.getBoundingClientRect();
      const size = Math.max(r.width, r.height, img.naturalWidth || 0);
      if (size < Math.min(minSize, 60)) return;
      const src = bestSrc(img);
      if (!src || src.startsWith('data:') || /\.svg(\?|$)/i.test(src)) return;
      seen.add(img);
      list.push({ img, link: img.closest('a[href]'), thumb: src });
    });
  }

  function stem(url) {
    try { return (new URL(url, location.href).pathname.split('/').pop() || '').replace(/\.[a-z0-9]+$/i, '').replace(/[-_](\d{2,4}x\d{2,4}|thumb|small|medium|s\d+)$/i, '').toLowerCase(); } catch (e) { return ''; }
  }

  // Returns { url, kind: 'image' | 'video' } or null.
  async function bigFromPage(href, thumb, wantVideos) {
    const res = await fetch(href, { credentials: 'include' });
    if (!res.ok) return null;
    const type = res.headers.get('content-type') || '';
    if (type.startsWith('image/')) return { url: href, kind: 'image' };
    if (type.startsWith('video/')) return wantVideos ? { url: href, kind: 'video' } : null;
    if (!type.includes('html')) return null;
    const doc = new DOMParser().parseFromString(await res.text(), 'text/html');
    const abs = (u) => { try { return new URL(u, href).href; } catch (e) { return null; } };
    // A video page: the thumbnail is only its poster, so save the video itself
    if (wantVideos) {
      const vids = [...ldVideos(doc, href), ...metaVideos(doc, href)];
      doc.querySelectorAll('video[src], video source[src]').forEach((v) => vids.push({ url: abs(v.getAttribute('src')) }));
      const v = vids.find((x) => isSavableVideo(x.url));
      if (v) return { url: v.url, kind: 'video' };
    }
    const pick = (u) => (u ? { url: u, kind: 'image' } : null);
    const imgs = [...doc.querySelectorAll('img')].map((i) => {
      const ss = i.getAttribute('srcset') || i.getAttribute('data-srcset');
      const u = abs((ss && bestFromSrcset(ss)) || i.getAttribute('data-src') || i.getAttribute('data-full') || i.getAttribute('src') || '');
      const w = +i.getAttribute('width') || 0, h = +i.getAttribute('height') || 0;
      return { u, area: w * h, hasSet: !!ss };
    }).filter((x) => x.u && !x.u.startsWith('data:') && !/\.svg(\?|$)/i.test(x.u));
    // 1) same picture as the thumbnail, in a bigger size
    const ts = stem(thumb);
    const same = ts.length > 3 && imgs.find((x) => stem(x.u) === ts && x.u !== thumb);
    if (same) return pick(same.u);
    // 2) a link on the page straight to an image file ("view full size", "download")
    const full = [...doc.querySelectorAll('a[href]')].map((a) => abs(a.getAttribute('href'))).find((u) => u && IMG_EXT.test(u) && stem(u) === ts);
    if (full) return pick(full);
    // 3) the page's main picture as declared for sharing
    const og = doc.querySelector('meta[property="og:image"], meta[name="og:image"], meta[name="twitter:image"], link[rel="image_src"]');
    const ogu = og && abs(og.getAttribute('content') || og.getAttribute('href'));
    if (ogu) return pick(ogu);
    // 4) the biggest picture on the page
    const big = imgs.sort((a, b) => b.area - a.area || b.hasSet - a.hasSet)[0];
    return big ? pick(big.u) : null;
  }

  async function bigFromLightbox(img, wantVideos) {
    const before = new Set(document.querySelectorAll('img'));
    const beforeVideos = new Set(document.querySelectorAll('video'));
    let video = null;
    const r0 = img.getBoundingClientRect();
    const startUrl = location.href;
    img.scrollIntoView({ block: 'center' });
    await sleep(150);
    img.click();
    const big = await waitFor(() => {
      if (wantVideos) {
        for (const v of document.querySelectorAll('video')) {
          if (beforeVideos.has(v) || !visible(v)) continue;
          const u = [v.currentSrc, ...[...v.querySelectorAll('source[src]')].map((s) => s.src)].find(isSavableVideo);
          if (u) { video = u; return v; }
        }
      }
      for (const i of document.querySelectorAll('img')) {
        if (i === img) continue;
        const r = i.getBoundingClientRect();
        const isNew = !before.has(i) || (i.currentSrc || i.src) !== i.__agSrc;
        if (isNew && visible(i) && r.width * r.height > Math.max(r0.width * r0.height * 2, 200 * 200) && i.complete && i.naturalWidth > 0) return i;
      }
      return null;
    }, 4000);
    const found = video ? { url: video, kind: 'video' } : big ? { url: bestSrc(big), kind: 'image' } : null;
    // close the viewer again
    const close = [...document.querySelectorAll('[aria-label="Close"], [aria-label="close"], [title="Close"], .close, .lightbox-close, button.mfp-close, .fancybox-close, .pswp__button--close')].find(visible);
    if (close) close.click();
    else document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true }));
    await sleep(400);
    if (location.href !== startUrl) { history.back(); await sleep(800); }
    return found;
  }

  async function runOpen(opts) {
    const list = [], seen = new Set();
    S.phase = 'Finding photos…';
    report(true);
    let stable = 0, lastH = -1, last = -1;
    while (!S.stop && stable < (opts.scroll ? 4 : 1) && list.length < opts.max) {
      await gate();
      collectThumbs(list, seen, opts.minSize);
      S.found = list.length;
      S.phase = `Finding photos… ${list.length} found`;
      report();
      if (!opts.scroll) break;
      const h = document.documentElement.scrollHeight;
      if (list.length === last && h === lastH) stable++; else { stable = 0; last = list.length; lastH = h; }
      window.scrollTo(0, h);
      await sleep(1300);
    }
    window.scrollTo(0, 0);
    // remember each thumbnail's current picture so a lightbox swap can be noticed
    document.querySelectorAll('img').forEach((i) => { i.__agSrc = i.currentSrc || i.src; });
    // videos that are on this page itself (players, links to video files, the page's video data)
    const pageVideos = new Map();
    if (opts.videos) {
      const streamed = collectVideos(pageVideos);
      if (streamed) { S.videos += streamed; noteSkip('streamed', location.href, { count: streamed }); }
    }
    const items = list.slice(0, opts.max);
    S.found = items.length + pageVideos.size;
    const done = new Set();
    let n = 0;
    for (const it of items) {
      if (S.stop) break;
      await gate();
      n++;
      S.phase = `Opening photo ${n} of ${items.length}…`;
      report();
      let found = null;
      const href = it.link && it.link.href;
      try {
        if (href && IMG_EXT.test(href)) found = { url: href, kind: 'image' };
        else if (href && VIDEO_EXT.test(href)) found = opts.videos ? { url: href, kind: 'video' } : null;
        else if (href && /^https?:/.test(href) && !href.startsWith(location.href.split('#')[0] + '#')) found = await bigFromPage(href, it.thumb, opts.videos);
      } catch (e) { found = null; }
      if (!found && !href && document.contains(it.img)) {
        try { found = await bigFromLightbox(it.img, opts.videos); } catch (e) { found = null; }
      }
      const url = upgrade((found && found.url) || it.thumb);
      const kind = found ? found.kind : 'image';
      if (done.has(url)) { S.skipped++; noteSkip('dup', url, { caption: it.img.alt || '', kind }); continue; }
      done.add(url);
      await emit(url, { caption: it.img.alt || '', kind });
      await sleep(opts.delay);
    }
    for (const v of pageVideos.values()) {
      if (S.stop) break;
      const url = upgrade(v.url);
      if (done.has(url)) continue;
      done.add(url);
      S.phase = 'Saving the videos on this page…';
      await emit(url, { caption: v.caption, kind: 'video', resolve: v.resolve, id: v.id });
      await sleep(opts.delay);
    }
  }

  // ---------- Reddit mode ----------
  // Reddit videos: Reddit keeps the picture and the sound in separate files (DASH). When the post data offers a
  // ready-made MP4 with sound ("packaged media"), use that; otherwise save the video and, next to it, its sound file.
  function redditVideo(d) {
    const pm = d.packaged_media && d.packaged_media.playback_mp4s && d.packaged_media.playback_mp4s.permutations;
    if (Array.isArray(pm) && pm.length) {
      const best = pm.map((p) => p.source || {}).filter((s) => s.url).sort((a, b) => (b.height || 0) - (a.height || 0))[0];
      if (best) return { url: best.url, kind: 'video' };
    }
    const rv = (d.secure_media && d.secure_media.reddit_video) || (d.media && d.media.reddit_video) ||
      (d.preview && d.preview.reddit_video_preview);
    if (!rv || !rv.fallback_url) return null;
    const url = rv.fallback_url.split('?')[0];
    const base = url.replace(/\/[^/]+$/, '');
    const audio = rv.has_audio === false ? [] :
      ['DASH_AUDIO_128.mp4', 'DASH_AUDIO_64.mp4', 'DASH_audio.mp4', 'audio'].map((f) => `${base}/${f}`);
    return { url, kind: 'video', audio };
  }

  // Everything savable in one post: [{ url, kind, audio? }]
  function redditMedia(d, videos) {
    if (!d) return [];
    if (d.crosspost_parent_list && d.crosspost_parent_list.length) return redditMedia(d.crosspost_parent_list[0], videos);
    if (d.is_video || (d.secure_media && d.secure_media.reddit_video)) {
      const v = videos ? redditVideo(d) : null;
      return v ? [v] : [{ skippedVideo: true }];
    }
    const url = d.url_overridden_by_dest || d.url || '';
    if (/\.gifv(\?|$)/i.test(url) || VIDEO_EXT.test(url)) return videos ? [{ url: upgrade(url), kind: 'video' }] : [{ skippedVideo: true }];
    return redditImages(d).map((u) => ({ url: u, kind: VIDEO_EXT.test(u) ? 'video' : 'image' }));
  }

  function redditImages(d) {
    if (!d) return [];
    if (d.crosspost_parent_list && d.crosspost_parent_list.length) return redditImages(d.crosspost_parent_list[0]);
    const out = [];
    if (d.is_gallery && d.media_metadata) {
      const order = d.gallery_data && d.gallery_data.items ? d.gallery_data.items.map((i) => i.media_id) : Object.keys(d.media_metadata);
      for (const id of order) {
        const m = d.media_metadata[id];
        if (!m || m.status !== 'valid') continue;
        if (m.e === 'AnimatedImage' && m.s && m.s.gif) { out.push(m.s.gif); continue; }
        const ext = (m.m || 'image/jpg').split('/')[1].replace('jpeg', 'jpg');
        out.push(`https://i.redd.it/${id}.${ext}`);
      }
      return out;
    }
    const url = d.url_overridden_by_dest || d.url || '';
    if (/\.(jpe?g|png|gif|webp)(\?|$)/i.test(url)) out.push(upgrade(url));
    else if (d.post_hint === 'image' && d.preview && d.preview.images && d.preview.images[0]) out.push(d.preview.images[0].source.url);
    return out;
  }

  async function runReddit(opts) {
    const path = location.pathname.replace(/\/+$/, '');
    const isPost = /\/comments\//.test(path);
    const posts = [];
    let after = null, pages = 0, count = 0;
    S.phase = 'Reading posts from Reddit…';
    report(true);
    try {
      do {
        await gate();
        const sort = new URLSearchParams(location.search);
        sort.set('raw_json', '1');
        if (!isPost) { sort.set('limit', '100'); if (after) sort.set('after', after); }
        const res = await fetch(`${location.origin}${path}/.json?${sort}`, { credentials: 'include' });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const json = await res.json();
        const listing = Array.isArray(json) ? json[0] : json;
        for (const c of (listing.data && listing.data.children) || []) {
          if (c.kind !== 't3') continue;
          posts.push(c.data);
          count += redditMedia(c.data, opts.videos).filter((m) => !m.skippedVideo).length;
        }
        after = isPost ? null : listing.data.after;
        pages++;
        S.found = count;
        S.phase = `Reading posts… ${posts.length} posts so far`;
        report();
        if (count >= opts.max) break;
        if (after) await sleep(1000);
      } while (after && !S.stop && pages < 100);
    } catch (e) {
      if (!posts.length) {
        S.phase = 'Reddit data unavailable - using page mode instead…';
        report(true);
        await sleep(1000);
        return runPage(opts);
      }
    }
    let total = 0;
    S.phase = 'Saving…';
    for (const p of posts) {
      const all = redditMedia(p, opts.videos);
      if (all.some((m) => m.skippedVideo)) { S.videos++; report(); noteSkip('noRedditFile', 'https://www.reddit.com' + (p.permalink || ''), { caption: p.title, kind: 'video' }); }
      const imgs = all.filter((m) => !m.skippedVideo);
      for (let i = 0; i < imgs.length; i++) {
        if (S.stop || total >= opts.max) return;
        await emit(imgs[i].url, {
          id: p.id + (imgs.length > 1 ? '-' + (i + 1) : ''), kind: imgs[i].kind, audio: imgs[i].audio,
          caption: p.title, subreddit: p.subreddit, author: p.author, date: new Date(p.created_utc * 1000).toISOString().slice(0, 10)
        });
        total++;
        await sleep(opts.delay);
      }
    }
  }

  // ---------- Facebook ----------
  function fbPhotoId(href = location.href) {
    try {
      const u = new URL(href, location.href);
      const fbid = u.searchParams.get('fbid');
      if (fbid) return fbid;
      let m = u.pathname.match(/\/photos\/(?:[^/]+\/)*(\d{6,})\/?$/);
      if (m) return m[1];
      m = u.pathname.match(/\/photo\/(\d{6,})/);
      if (m) return m[1];
    } catch (e) {}
    return null;
  }

  function largestImg(list, re, minW = 150) {
    let best = null, area = 0;
    for (const img of list) {
      const r = img.getBoundingClientRect();
      const src = img.currentSrc || img.src || '';
      if (r.width < minW || !re.test(src)) continue;
      if (r.width * r.height > area) { area = r.width * r.height; best = img; }
    }
    return best;
  }

  function fbViewerImage() {
    const tagged = document.querySelectorAll('img[data-visualcompletion="media-vc-image"]');
    return largestImg(tagged.length ? tagged : document.querySelectorAll('[role="dialog"] img, [role="main"] img'), /fbcdn|scontent/);
  }

  function fbCaption() {
    const d = document.querySelector('[role="dialog"]') || document;
    const el = d.querySelector('[data-ad-preview="message"], [data-ad-comet-preview="message"]');
    if (el) return el.innerText.trim().slice(0, 500);
    const img = fbViewerImage();
    return img && img.alt && !/^(may be an image|no photo description)/i.test(img.alt) ? img.alt.slice(0, 500) : '';
  }

  function fbNextButton() {
    const labels = ['Next photo', 'Next', 'Nächstes Foto', 'Photo suivante', 'Foto siguiente', 'Próxima foto', 'Foto successiva'];
    const cands = [];
    for (const l of labels) document.querySelectorAll(`[aria-label="${l}"]`).forEach((e) => cands.push(e));
    const vis = cands.filter(visible);
    // prefer the one inside the photo viewer dialog, then the one on the right side of the screen
    return vis.find((e) => e.closest('[role="dialog"]')) ||
      vis.sort((a, b) => b.getBoundingClientRect().x - a.getBoundingClientRect().x)[0] || null;
  }

  async function openFirst(selector, idFn) {
    if (idFn()) return true;
    const links = [...document.querySelectorAll(selector)].filter((a) => a.querySelector('img') && visible(a.querySelector('img')));
    if (!links.length) return false;
    S.phase = 'Opening the first photo…';
    report(true);
    links[0].click();
    return !!(await waitFor(idFn, 12000));
  }

  // ----- Facebook: make a complete list first, then save every photo on it -----
  // Facebook video ids: /videos/123, /watch/?v=123, /reel/123
  function fbVideoId(href = location.href) {
    try {
      const u = new URL(href, location.href);
      if (!/facebook\.com$/.test(u.hostname)) return null;
      const v = u.pathname.startsWith('/watch') && u.searchParams.get('v');
      if (v && /^\d{6,}$/.test(v)) return v;
      const m = u.pathname.match(/\/(?:videos|reel)\/(?:[^/]+\/)*?(\d{6,})\/?$/);
      return m ? m[1] : null;
    } catch (e) { return null; }
  }

  function fbGridVideoLinks() {
    const out = [];
    document.querySelectorAll('a[href]').forEach((a) => {
      if (a.closest('[role="dialog"]')) return;
      const id = fbVideoId(a.href);
      if (!id) return;
      const media = a.querySelector('img, video');
      if (!media) return;
      const r = media.getBoundingClientRect();
      if (Math.max(r.width, r.height) < 80) return;
      out.push({ id, a });
    });
    return out;
  }

  // The full-quality MP4 (with sound) of a video, when this page was loaded on it
  function fbVideoFromScripts(id) {
    const text = [...document.querySelectorAll('script')].map((s) => s.textContent).join('\n');
    for (const key of ['browser_native_hd_url', 'browser_native_sd_url', 'playable_url_quality_hd', 'playable_url']) {
      const re = new RegExp(`"${key}":"((?:[^"\\\\]|\\\\.)+)"`, 'g');
      let m;
      while ((m = re.exec(text))) {
        const around = text.slice(Math.max(0, m.index - 5000), m.index + 5000);
        if (!id || around.includes(id)) { try { return JSON.parse(`"${m[1]}"`); } catch (e) {} }
      }
    }
    return null;
  }

  // Save one Facebook video: straight away if this page has its file, otherwise the panel looks it up.
  async function fbEmitVideo(id, caption) {
    const direct = fbVideoFromScripts(id);
    if (direct) await emit(direct, { id, caption: caption || '', kind: 'video' });
    else await emit(`https://www.facebook.com/watch/?v=${id}`, { id, caption: caption || '', kind: 'video', resolve: 'fbvideo' });
  }

  function fbGridLinks() {
    const out = [];
    document.querySelectorAll('a[href]').forEach((a) => {
      if (a.closest('[role="dialog"]')) return;
      const id = fbPhotoId(a.href);
      if (!id) return;
      const img = a.querySelector('img');
      if (!img) return;
      const r = img.getBoundingClientRect();
      if (Math.max(r.width, r.height) < 80) return; // skip avatars / tiny icons
      out.push({ id, a });
    });
    return out;
  }

  async function fbScanAll(opts, videoIds = []) {
    const order = [];
    const ids = new Set();
    const vids = new Set();
    let stable = 0, last = -1, lastH = -1;
    while (!S.stop && stable < 5 && order.length + videoIds.length < opts.max) {
      await gate();
      for (const { id } of fbGridLinks()) if (!ids.has(id)) { ids.add(id); order.push(id); }
      if (opts.videos) for (const { id } of fbGridVideoLinks()) if (!vids.has(id) && !ids.has(id)) { vids.add(id); videoIds.push(id); }
      S.found = S.total = order.length + videoIds.length;
      S.phase = `Finding everything… ${order.length} photos` + (opts.videos ? `, ${videoIds.length} videos` : '');
      report();
      const h = document.documentElement.scrollHeight;
      const seen = order.length + videoIds.length;
      if (seen === last && h === lastH) stable++; else { stable = 0; last = seen; lastH = h; }
      // scroll both the window and the last photo into view - Facebook loads more when the end is visible
      const links = [...fbGridLinks(), ...fbGridVideoLinks()];
      if (links.length) links[links.length - 1].a.scrollIntoView({ block: 'end' });
      window.scrollTo(0, document.documentElement.scrollHeight);
      await sleep(stable ? 2000 : 1300);
    }
    return order.slice(0, opts.max);
  }

  function fbIsOpen() { return !!fbPhotoId(); }

  // Close the photo viewer and get back to the grid without reloading the page.
  async function fbClose() {
    if (!fbIsOpen()) return true;
    // 1) the viewer's own Close button (inside the "Photo Viewer" dialog)
    const img = fbViewerImage();
    const dlg = (img && img.closest('[role="dialog"]')) ||
      [...document.querySelectorAll('[role="dialog"]')].find((d) => d.querySelector('img[data-visualcompletion="media-vc-image"]'));
    const btn = dlg && [...dlg.querySelectorAll('[aria-label="Close"]')].find(visible);
    if (btn) {
      btn.click();
      if (await waitFor(() => !fbIsOpen(), 4000)) return true;
    }
    // 2) step back one photo at a time (every "Next" added a history step) until the grid is back
    for (let i = 0; i < 2000 && fbIsOpen() && !S.stop; i++) {
      const before = location.href;
      history.back();
      await waitFor(() => location.href !== before, 1500, 50);
    }
    return !fbIsOpen();
  }

  // wait for the big viewer picture (Facebook shows a blurry placeholder first)
  async function fbSettledImage(prevSrc) {
    let img = await waitFor(() => {
      const i = fbViewerImage();
      return i && i.complete && i.naturalWidth > 0 && (i.currentSrc || i.src) !== prevSrc ? i : null;
    }, 8000);
    if (!img) return null;
    let lastSrc = img.currentSrc || img.src;
    for (let t = 0; t < 8; t++) {
      await sleep(t === 0 && img.naturalWidth < 600 ? 700 : 350);
      const cur = fbViewerImage();
      if (!cur) break;
      const s = cur.currentSrc || cur.src;
      if (s === lastSrc && cur.complete && (cur.naturalWidth >= 600 || t >= 4)) { img = cur; break; }
      lastSrc = s; img = cur;
    }
    return img;
  }

  async function fbSaveCurrent(saved, prevSrc) {
    const id = fbPhotoId();
    const img = await fbSettledImage(prevSrc);
    const src = img ? img.currentSrc || img.src : null;
    if (src) { await emit(src, { id, caption: fbCaption() }); saved.add(id); }
    else if (job.opts.videos && document.querySelector('[role="dialog"] video, [role="main"] video')) {
      // a video in the photo viewer: save its MP4
      await fbEmitVideo(fbVideoId() || id, fbCaption());
      saved.add(id);
    }
    else { S.videos++; saved.add(id); report(); noteSkip('fbNoMedia', location.href, { id }); }
    return src;
  }

  async function fbNextFrom(id) {
    for (let attempt = 0; attempt < 3 && !S.stop; attempt++) {
      const btn = fbNextButton();
      if (btn && attempt < 2) btn.click(); else pressRight();
      const moved = await waitFor(() => { const n = fbPhotoId(); return n && n !== id ? n : null; }, attempt === 0 ? 6000 : 4000);
      if (moved) return moved;
    }
    return null;
  }

  async function runFacebook(opts) {
    // photo IDs already saved (also those saved before Facebook reloaded the page, when resuming)
    const saved = new Set((opts.resume && opts.resume.saved) || []);
    const resuming = !!opts.resume;
    let list = [];
    const videoIds = [];

    // A single video's own page (/videos/…, /watch/?v=…, /reel/…): save that video
    const pageVideo = !fbIsOpen() && fbVideoId(location.href);
    if (pageVideo && !fbGridLinks().length) {
      if (!opts.videos) { S.phase = 'This is a video - turn on "Include videos" to save it.'; return; }
      S.found = S.total = 1;
      S.phase = 'Saving this video…';
      report(true);
      if (!saved.has(pageVideo)) await fbEmitVideo(pageVideo, document.title);
      S.phase = 'Finished';
      return;
    }

    // 1) Make the full list by scrolling the page (album, Photos tab, Videos tab, profile, group…)
    if (!fbIsOpen()) list = await fbScanAll(opts, videoIds);
    const gridUrl = fbIsOpen() ? null : location.href;

    // 2) Fast pass: open a photo and step through the viewer with "Next"
    //    (skipped when resuming from a grid - then the check-the-list pass below does the rest)
    const doWalk = !(resuming && list.length) && (fbIsOpen() || list.length > 0);
    if (doWalk && !fbIsOpen()) {
      const first = list.length && fbGridLinks().find((l) => l.id === list[0]);
      if (!first) { S.phase = 'No photos found here. Open an album or a Photos tab, then press Start.'; return; }
      S.phase = 'Opening the first photo…'; report(true);
      first.a.scrollIntoView({ block: 'center' });
      await sleep(300);
      first.a.click();
      if (!(await waitFor(fbIsOpen, 12000))) { S.phase = 'Facebook did not open the photo. Try clicking the first photo yourself, then press Start.'; return; }
    }
    const listSet = new Set(list);
    const seenRun = new Set();
    let src = null, offList = 0;
    while (doWalk && !S.stop && saved.size < opts.max) {
      await gate();
      const id = fbPhotoId();
      if (!id || seenRun.has(id)) break; // looped back to the start
      seenRun.add(id);
      // The viewer can wander into the rest of a huge album; once it's clearly off the page's photos, stop stepping
      if (list.length) { offList = listSet.has(id) ? 0 : offList + 1; if (offList > 25) break; }
      if (!saved.has(id)) {
        S.phase = list.length ? `Saving photo ${saved.size + 1} of ${Math.max(list.length, saved.size + 1)}…` : `Saving photo ${saved.size + 1}…`;
        if (!list.length) S.found = saved.size + 1;
        report();
        src = await fbSaveCurrent(saved, src);
      } else {
        S.phase = 'Skipping photos already saved…';
        report();
      }
      // stop stepping once everything on the list is saved
      if (list.length && list.every((x) => saved.has(x))) break;
      const next = await fbNextFrom(id);
      if (!next) break;
      await sleep(opts.delay);
    }

    // 3) Check the list: open each photo that was missed, one by one
    const missing = list.filter((x) => !saved.has(x));
    if (missing.length && !S.stop) {
      await fbClose();
      await sleep(600);
      let i = 0;
      for (const id of missing) {
        if (S.stop || saved.size >= opts.max) break;
        await gate();
        i++;
        S.phase = `Picking up missed photos… ${i} of ${missing.length}`;
        report();
        let ok = false;
        for (let attempt = 0; attempt < 2 && !ok && !S.stop; attempt++) {
          const link = fbGridLinks().find((l) => l.id === id) ||
            [...document.querySelectorAll(`a[href*="${id}"]`)].map((a) => ({ id, a })).find((l) => l.a.querySelector('img'));
          if (!link) break;
          link.a.scrollIntoView({ block: 'center' });
          await sleep(400);
          link.a.click();
          if (await waitFor(() => fbPhotoId() === id, 8000)) {
            await fbSaveCurrent(saved, null);
            ok = true;
          }
          await fbClose();
          await sleep(opts.delay);
        }
        if (!ok) { S.failed++; report(); noteSkip('fbOpenFail', `https://www.facebook.com/photo/?fbid=${id}`, { id }); }
      }
    } else if (fbIsOpen() && gridUrl) {
      await fbClose();
    }
    // 4) Videos found on the page (Videos tab, videos in an album)
    const videosLeft = videoIds.filter((v) => !saved.has(v));
    if (videosLeft.length && !S.stop) {
      if (fbIsOpen() && gridUrl) await fbClose();
      let i = 0;
      for (const vid of videosLeft) {
        if (S.stop || saved.size >= opts.max) break;
        await gate();
        i++;
        S.phase = `Saving videos… ${i} of ${videosLeft.length}`;
        report();
        await fbEmitVideo(vid, '');
        saved.add(vid);
        await sleep(opts.delay);
      }
    }
    if (!list.length && !videoIds.length && !S.stop && !fbIsOpen() && !saved.size) {
      S.phase = 'No photos or videos found here. Open an album, a Photos or Videos tab, then press Start.';
      return;
    }
    const vidsDone = videoIds.filter((v) => saved.has(v)).length;
    const extra = saved.size - list.filter((x) => saved.has(x)).length - vidsDone;
    if (!S.stop) S.phase = list.length || videoIds.length
      ? 'Finished - ' + [list.length ? `${list.filter((x) => saved.has(x)).length} of ${list.length} photos` : '',
          videoIds.length ? `${vidsDone} of ${videoIds.length} videos` : ''].filter(Boolean).join(' and ') + ' on the page saved' +
        (extra > 0 ? ` (+${extra} more from the album)` : '')
      : 'Finished';
    if (saved.size <= 1 && !list.length && !videoIds.length && !S.stop) S.phase = 'Only one photo here - there was no "next photo" to go to.';
  }

  // ---------- Instagram ----------
  function igCode() {
    const m = location.pathname.match(/\/(?:p|reel|tv)\/([^/?#]+)/);
    return m ? m[1] : null;
  }

  function igPostRoot() {
    return document.querySelector('[role="dialog"] article') || document.querySelector('main article') ||
      document.querySelector('[role="dialog"]') || document.querySelector('main');
  }

  function igCollect(root, map) {
    root.querySelectorAll('img').forEach((img) => {
      if (/profile picture/i.test(img.alt || '')) return;
      const r = img.getBoundingClientRect();
      const src = bestSrc(img);
      if (r.width < 200 || !/cdninstagram|fbcdn/.test(src)) return;
      const key = src.split('?')[0];
      if (!map.has(key)) map.set(key, { url: src, alt: img.alt || '' });
    });
  }

  function igCarouselNext(root) {
    const btn = [...root.querySelectorAll('button[aria-label="Next"], button[aria-label="Next slide"]')].find(visible);
    if (btn) { btn.click(); return true; }
    return false;
  }

  function igPostNext(root) {
    const cands = [...document.querySelectorAll('[role="dialog"] [aria-label="Next"], [aria-label="Next post"]')]
      .map((el) => el.closest('button, a, [role="button"]') || el)
      .filter((el) => !root.contains(el) && visible(el));
    if (cands.length) cands.sort((a, b) => b.getBoundingClientRect().x - a.getBoundingClientRect().x)[0].click();
    else pressRight();
  }

  // Instagram's own web-app data for a post: full-size photos and video files, every carousel slide included.
  // Returns [{ url, kind, caption }] or null when it isn't available (then the on-screen method is used).
  const IG_APP_ID = '936619743392459'; // the id instagram.com's own web app sends
  function igMediaId(code) {
    const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    let id = 0n;
    for (const ch of code.slice(0, 11)) {
      const i = abc.indexOf(ch);
      if (i < 0) return null;
      id = id * 64n + BigInt(i);
    }
    return id.toString();
  }

  async function igApiMedia(code) {
    const pk = igMediaId(code);
    if (!pk) return null;
    try {
      const res = await fetch(`/api/v1/media/${pk}/info/`, {
        credentials: 'include',
        headers: { 'X-IG-App-ID': IG_APP_ID, 'X-Requested-With': 'XMLHttpRequest' }
      });
      if (!res.ok) return null;
      const data = await res.json();
      const item = data && data.items && data.items[0];
      if (!item) return null;
      const caption = (item.caption && item.caption.text) || '';
      const best = (m) => {
        if (m.video_versions && m.video_versions.length) {
          const v = [...m.video_versions].sort((a, b) => (b.width || 0) * (b.height || 0) - (a.width || 0) * (a.height || 0))[0];
          return { url: v.url, kind: 'video' };
        }
        const c = m.image_versions2 && m.image_versions2.candidates;
        if (c && c.length) {
          const p = [...c].sort((a, b) => (b.width || 0) * (b.height || 0) - (a.width || 0) * (a.height || 0))[0];
          return { url: p.url, kind: 'image' };
        }
        return null;
      };
      const parts = (item.carousel_media && item.carousel_media.length ? item.carousel_media : [item]).map(best).filter(Boolean);
      return parts.length ? parts.map((p) => ({ ...p, caption })) : null;
    } catch (e) {
      return null;
    }
  }

  async function runInstagram(opts) {
    const ok = await openFirst('a[href*="/p/"], a[href*="/reel/"]', igCode);
    if (!ok) { S.phase = 'No posts found. Open a profile or a post, then press Start.'; return; }
    const seen = new Set();
    let saved = 0;
    while (!S.stop && saved < opts.max) {
      await gate();
      const code = igCode();
      if (!code || seen.has(code)) break;
      seen.add(code);
      S.found = seen.size;
      S.phase = `Post ${seen.size}…`;
      report();
      await sleep(900);
      const root = igPostRoot();
      // 1) Instagram's own data (full size, videos, every slide)
      let media = await igApiMedia(code);
      if (media && !opts.videos) {
        const n = media.length;
        media = media.filter((m) => m.kind !== 'video');
        if (media.length < n) { S.videos += n - media.length; report(); }
      }
      // 2) otherwise read the post on screen, clicking through its slides (photos only)
      if (!media) {
        const imgs = new Map();
        if (root) {
          igCollect(root, imgs);
          for (let i = 0; i < 20 && !S.stop && igCarouselNext(root); i++) { await sleep(700); igCollect(root, imgs); }
        }
        media = [...imgs.values()].map((it) => ({ url: it.url, kind: 'image', caption: it.alt }));
        if (root && root.querySelector('video')) { S.videos++; report(); noteSkip('igNoVideo', location.href, { id: code, kind: 'video' }); }
      }
      let i = 0;
      for (const it of media) {
        i++;
        await emit(it.url, { id: media.length > 1 ? `${code}-${i}` : code, caption: it.caption, kind: it.kind });
        saved++;
      }
      let moved = null;
      for (let attempt = 0; attempt < 2 && !moved && !S.stop; attempt++) {
        if (attempt === 0) igPostNext(root || document.body); else pressRight();
        moved = await waitFor(() => { const c = igCode(); return c && c !== code ? c : null; }, 8000);
      }
      if (!moved) break;
      await sleep(opts.delay);
    }
  }

  // ---------- controller ----------
  async function run(newJob) {
    job = newJob;
    job.opts = { ...job.opts, videos: true };
    job.album = job.opts.album || cleanTitle();
    Object.assign(S, { running: true, stop: false, paused: false, finished: false, found: 0, total: 0, done: 0, skipped: 0, failed: 0, videos: 0, phase: 'Starting…' });
    report(true);
    const o = job.opts;
    try {
      if (o.mode === 'reddit') await runReddit(o);
      else if (o.mode === 'viewer' && SITE === 'facebook') await runFacebook(o);
      else if (o.mode === 'viewer' && SITE === 'instagram') await runInstagram(o);
      else if (o.mode === 'open') await runOpen(o);
      else await runPage(o);
      if (!/^(No |Only one|The KeepHawk panel|Facebook did not|Finished - |This is a video)/.test(S.phase)) S.phase = S.stop ? 'Stopped' : 'Finished';
    } catch (e) {
      S.phase = 'Error: ' + e.message;
    }
    S.running = false;
    S.finished = true;
    report(true);
  }

  // ---------- Quick save: the save button on photos and videos ----------
  const QS = { enabled: false, host: null, btn: null, wrap: null, label: null, target: null, hideTimer: null, raf: 0, busy: false, x: -1, y: -1,
    global: true, sites: {} };
  // This site's name for the per-site setting ("www." doesn't count)
  const QS_SITE = host.replace(/^www\./, '');
  const QS_MIN = 120; // smallest photo/video (px) that gets the button

  function qsBuild() {
    const old = document.getElementById('keephawk-quicksave');
    if (old) old.remove();
    const host = document.createElement('div');
    host.id = 'keephawk-quicksave';
    host.style.cssText = 'all:initial;position:fixed;z-index:2147483647;right:0;top:0;display:none;';
    const root = host.attachShadow({ mode: 'closed' });
    root.innerHTML = `<style>
      .b{display:flex;align-items:center;gap:6px;height:32px;padding:0 9px;border-radius:999px;border:0;cursor:pointer;
         background:rgba(20,22,28,.78);color:#fff;font:600 12px/1 -apple-system,"Segoe UI",Roboto,Arial,sans-serif;
         box-shadow:0 3px 12px rgba(0,0,0,.35);backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);transition:background .15s, transform .15s}
      .b:hover{background:linear-gradient(135deg,#3b6cf6,#6b4cf6);transform:scale(1.04)}
      .b svg{width:16px;height:16px;flex:none}
      .t{max-width:0;overflow:hidden;white-space:nowrap;transition:max-width .2s}
      .b:hover .t,.b.busy .t,.b.ok .t,.b.err .t{max-width:240px}
      .b.ok{background:#1f9d55}.b.err{background:#d9480f}
      .s{width:14px;height:14px;border:2px solid rgba(255,255,255,.35);border-top-color:#fff;border-radius:50%;animation:r .8s linear infinite;display:none}
      .b.busy .s{display:block}.b.busy svg{display:none}
      @keyframes r{to{transform:rotate(360deg)}}
      .w{display:flex;align-items:center;gap:6px}
      .x{width:24px;height:24px;border-radius:50%;border:0;cursor:pointer;padding:0;display:grid;place-items:center;
         background:rgba(20,22,28,.7);color:#fff;font:700 13px/1 -apple-system,"Segoe UI",Roboto,Arial,sans-serif;
         box-shadow:0 2px 8px rgba(0,0,0,.3);opacity:0;transform:scale(.8);transition:opacity .15s, transform .15s;pointer-events:none}
      .w:hover .x{opacity:1;transform:none;pointer-events:auto}
      .x:hover{background:#d9480f}
    </style>
    <div class="w"><button class="x" title="Hide the save button on this site">✕</button><button class="b" title="Save with KeepHawk"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11"/><path d="m7 10 5 5 5-5"/><path d="M5 20h14"/></svg><span class="s"></span><span class="t">Save</span></button></div>`;
    const btn = root.querySelector('.b');
    const wrap = root.querySelector('.w');
    const x = root.querySelector('.x');
    wrap.addEventListener('mouseenter', () => clearTimeout(QS.hideTimer));
    wrap.addEventListener('mouseleave', () => qsScheduleHide());
    btn.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); qsSave(); }, true);
    x.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); qsHideOnSite(); }, true);
    ['mousedown', 'mouseup', 'pointerdown', 'pointerup'].forEach((t) => wrap.addEventListener(t, (e) => e.stopPropagation(), true));
    document.documentElement.appendChild(host);
    QS.host = host; QS.btn = btn; QS.wrap = wrap; QS.label = root.querySelector('.t');
  }

  // "✕" on the button: hide it on this site, with a short notice that can undo it
  async function qsHideOnSite() {
    const { hoverSites = {} } = await chrome.storage.local.get('hoverSites');
    await chrome.storage.local.set({ hoverSites: { ...hoverSites, [QS_SITE]: false } });
    qsToast(`Save button hidden on ${QS_SITE}`, 'Undo', async () => {
      const { hoverSites: now = {} } = await chrome.storage.local.get('hoverSites');
      const next = { ...now };
      if (hoverSites[QS_SITE] === undefined) delete next[QS_SITE]; else next[QS_SITE] = hoverSites[QS_SITE];
      await chrome.storage.local.set({ hoverSites: next });
    });
  }

  function qsToast(text, action, onAction) {
    const old = document.getElementById('keephawk-toast');
    if (old) old.remove();
    const t = document.createElement('div');
    t.id = 'keephawk-toast';
    t.style.cssText = 'all:initial;position:fixed;z-index:2147483647;left:50%;bottom:24px;transform:translateX(-50%);';
    const r = t.attachShadow({ mode: 'closed' });
    r.innerHTML = `<style>
      .n{display:flex;align-items:center;gap:14px;padding:10px 12px 10px 16px;border-radius:12px;background:rgba(20,22,28,.92);color:#fff;
         font:500 13px/1.3 -apple-system,"Segoe UI",Roboto,Arial,sans-serif;box-shadow:0 8px 28px rgba(0,0,0,.35);animation:in .2s}
      .n small{display:block;color:#aab0bd;font-size:11.5px;margin-top:2px}
      button{border:0;border-radius:8px;padding:6px 12px;cursor:pointer;font:600 12.5px inherit;background:#3b6cf6;color:#fff}
      @keyframes in{from{opacity:0;transform:translateY(8px)}}
    </style><div class="n"><div><span class="m"></span><small>Turn it back on in the KeepHawk panel</small></div><button></button></div>`;
    r.querySelector('.m').textContent = text;
    const b = r.querySelector('button');
    b.textContent = action;
    b.onclick = () => { onAction(); t.remove(); };
    document.documentElement.appendChild(t);
    setTimeout(() => t.remove(), 6000);
  }

  function qsSet(state, text) {
    if (!QS.btn) return;
    QS.btn.classList.remove('busy', 'ok', 'err');
    if (state) QS.btn.classList.add(state);
    QS.label.textContent = text || 'Save';
  }

  function qsMediaAt(x, y) {
    for (const el of document.elementsFromPoint(x, y)) {
      if (el === QS.host) return QS.target;
      if (el.tagName !== 'IMG' && el.tagName !== 'VIDEO') continue;
      const r = el.getBoundingClientRect();
      if (r.width < QS_MIN || r.height < QS_MIN * 0.6) continue;
      if (el.tagName === 'IMG' && (!(el.currentSrc || el.src) || /^data:/.test(el.currentSrc || el.src))) continue;
      if (el.tagName === 'IMG' && /profile picture|avatar|emoji/i.test(el.alt || '')) continue;
      return el;
    }
    return null;
  }

  function qsPlace() {
    if (!QS.target || !document.contains(QS.target)) { qsHide(); return; }
    const r = QS.target.getBoundingClientRect();
    const top = Math.max(6, Math.min(r.top + 8, window.innerHeight - 40));
    // anchored by its right edge, so it stays put while its label grows or shrinks
    const right = Math.max(6, document.documentElement.clientWidth - Math.min(r.right, document.documentElement.clientWidth) + 8);
    QS.host.style.display = 'block';
    QS.host.style.top = top + 'px';
    QS.host.style.right = right + 'px';
  }

  function qsHide() {
    if (QS.busy) return;
    QS.target = null;
    if (QS.host) QS.host.style.display = 'none';
  }
  function qsPointerStillThere() {
    if (QS.wrap && QS.wrap.matches(':hover')) return true;
    if (!QS.target) return false;
    const r = QS.target.getBoundingClientRect();
    return QS.x >= r.left && QS.x <= r.right && QS.y >= r.top && QS.y <= r.bottom;
  }
  function qsScheduleHide() {
    clearTimeout(QS.hideTimer);
    QS.hideTimer = setTimeout(() => { if (!qsPointerStillThere()) qsHide(); }, 350);
  }

  function qsOnMove(e) {
    QS.x = e.clientX; QS.y = e.clientY;
    if (!QS.enabled || QS.raf) return;
    const x = e.clientX, y = e.clientY;
    QS.raf = requestAnimationFrame(() => {
      QS.raf = 0;
      if (QS.busy) return;
      const el = qsMediaAt(x, y);
      if (el) {
        clearTimeout(QS.hideTimer);
        if (el !== QS.target) { QS.target = el; qsSet(null); }
        qsPlace();
      } else if (QS.target) qsScheduleHide();
    });
  }

  // On for this site? A site's own setting wins over "all sites".
  function qsApply() {
    const own = QS.sites[QS_SITE];
    qsSetEnabled(typeof own === 'boolean' ? own : QS.global);
  }

  function qsSetEnabled(on) {
    QS.enabled = !!on;
    if (QS.enabled && !QS.host) qsBuild();
    if (!QS.enabled) qsHide();
  }

  // Work out what to save for the photo or video under the button.
  async function qsResolve(el) {
    const isVideo = el.tagName === 'VIDEO';
    const idName = (id) => `${SITE === 'generic' ? host.replace(/^www\./, '') : SITE} ${id}`;
    if (!isVideo) {
      // a picture that links straight to its full-size file: save that file
      const link = el.closest('a[href]');
      const full = link && /^https?:/i.test(link.href) && IMG_EXT.test(link.href) ? link.href : null;
      const url = upgrade(full || bestSrc(el));
      if (!url || !/^https?:/i.test(url)) throw new Error('This picture has no file to save');
      const id = (SITE === 'facebook' && fbPhotoId()) || (url.split('?')[0].split('/').pop() || '').replace(/\.[a-z0-9]+$/i, '');
      return { url, kind: 'image', name: idName(id || 'photo') };
    }
    // videos
    const direct = [el.currentSrc, el.src, ...[...el.querySelectorAll('source')].map((s) => s.src)].find(isSavableVideo);
    if (SITE === 'x') {
      const id = xTweetIdFor(el);
      if (!id) throw new Error('Couldn’t tell which post this video is from');
      return { resolve: 'xvideo', id, kind: 'video', name: idName(id) };
    }
    if (SITE === 'facebook') {
      const box = el.closest('[role="article"], [role="dialog"], [role="main"]') || document;
      const link = [el.closest('a[href]'), ...box.querySelectorAll('a[href]')].find((a) => a && fbVideoId(a.href));
      const id = (link && fbVideoId(link.href)) || fbVideoId(location.href);
      if (!id) throw new Error('Open the video itself, then click Save again');
      const u = fbVideoFromScripts(id);
      return u ? { url: u, kind: 'video', name: idName(id) } : { resolve: 'fbvideo', id, kind: 'video', name: idName(id) };
    }
    if (SITE === 'instagram') {
      const box = el.closest('article, [role="dialog"]') || document;
      const a = box.querySelector('a[href*="/p/"], a[href*="/reel/"]');
      const m = (a && a.href.match(/\/(?:p|reel|tv)\/([^/?#]+)/)) || location.pathname.match(/\/(?:p|reel|tv)\/([^/?#]+)/);
      const code = m && m[1];
      const media = code && await igApiMedia(code);
      const vids = (media || []).filter((x) => x.kind === 'video').map((x) => x.url);
      if (vids.length) return { urls: vids, kind: 'video', name: idName(code) };
      if (direct) return { url: direct, kind: 'video', name: idName(code || 'video') };
      throw new Error('Instagram didn’t share this video’s file');
    }
    if (SITE === 'reddit') {
      const post = el.closest('shreddit-post');
      let permalink = post && (post.getAttribute('permalink') || post.getAttribute('content-href'));
      if (!permalink) { const a = (el.closest('article') || document).querySelector('a[href*="/comments/"]'); permalink = a && new URL(a.href).pathname; }
      if (!permalink && /\/comments\//.test(location.pathname)) permalink = location.pathname;
      if (permalink) {
        try {
          const res = await fetch(new URL(permalink, location.origin).pathname.replace(/\/+$/, '') + '/.json?raw_json=1', { credentials: 'include' });
          const j = await res.json();
          const d = (Array.isArray(j) ? j[0] : j).data.children[0].data;
          const v = redditVideo(d.crosspost_parent_list && d.crosspost_parent_list[0] ? d.crosspost_parent_list[0] : d);
          if (v) return { url: v.url, audio: v.audio, kind: 'video', name: idName(d.id) };
        } catch (e) { /* fall through */ }
      }
    }
    if (direct) {
      const id = (direct.split('?')[0].split('/').pop() || 'video').replace(/\.[a-z0-9]+$/i, '');
      return { url: upgrade(direct), kind: 'video', name: idName(id) };
    }
    throw new Error(SITE === 'twitch' ? 'Live streams and past broadcasts can’t be saved - clips can'
      : 'This video is streamed in pieces, so there’s no single file to save');
  }

  async function qsSave() {
    const el = QS.target;
    if (!el || QS.busy) return;
    QS.busy = true;
    qsSet('busy', el.tagName === 'VIDEO' ? 'Finding the video…' : 'Saving…');
    qsPlace();
    let result;
    try {
      const what = await qsResolve(el);
      if (what.resolve) qsSet('busy', 'Finding the video…');
      result = await chrome.runtime.sendMessage({ type: 'kh-quick-save', ...what });
    } catch (e) {
      result = { ok: false, error: /context invalidated/i.test(e.message) ? 'KeepHawk was updated - reload this page' : e.message };
    }
    QS.busy = false;
    if (result && result.ok) {
      qsSet('ok', `Saved${result.count > 1 ? ` ${result.count}` : ''}`);
      QS.btn.title = result.fellBack ? 'Saved to Downloads - open KeepHawk and press Start once to allow your folder again' : `Saved to ${result.where}`;
    } else {
      const why = (result && result.error) || 'Couldn’t save';
      qsSet('err', why.length > 34 ? 'Can’t save - point here for why' : why);
      QS.btn.title = why;
    }
    qsPlace();
    setTimeout(() => { if (!QS.busy && QS.target === el) { qsSet(null); QS.btn.title = 'Save with KeepHawk'; } }, 4500);
  }

  try {
    chrome.storage.local.get({ hoverButton: true, hoverSites: {} }).then((s) => {
      QS.global = s.hoverButton !== false; QS.sites = s.hoverSites || {}; qsApply();
    }).catch(() => {});
    chrome.storage.onChanged.addListener((ch, area) => {
      if (area !== 'local' || (!ch.hoverButton && !ch.hoverSites)) return;
      if (ch.hoverButton) QS.global = ch.hoverButton.newValue !== false;
      if (ch.hoverSites) QS.sites = ch.hoverSites.newValue || {};
      qsApply();
    });
  } catch (e) { /* extension reloaded */ }
  document.addEventListener('mousemove', qsOnMove, { passive: true, capture: true });
  window.addEventListener('scroll', () => { if (QS.target) qsPlace(); }, { passive: true, capture: true });
  window.addEventListener('resize', () => { if (QS.target) qsPlace(); }, { passive: true });

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg) return;
    if (msg.type === 'ag-info') {
      const inViewer = SITE === 'facebook' ? !!fbPhotoId() : SITE === 'instagram' ? !!igCode() : false;
      sendResponse({ site: SITE, title: cleanTitle(), url: location.href, inViewer, state: { ...S }, jobId: job && job.id });
    } else if (msg.type === 'ag-start') {
      if (!S.running) run({ id: msg.jobId, opts: msg.opts });
      sendResponse({ ok: true });
    } else if (msg.type === 'ag-stop') {
      S.stop = true; S.paused = false; S.phase = 'Stopping…'; report(true);
      sendResponse({ ok: true });
    } else if (msg.type === 'ag-pause') {
      S.paused = !!msg.paused; if (!S.paused) S.phase = 'Resuming…'; report(true);
      sendResponse({ ok: true });
    }
  });
})();
