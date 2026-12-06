// KeepHawk video lookups, shared by the panel (panel.html) and the background worker (importScripts).
// They find the real video file behind a post or page.
const khSleep = (ms) => new Promise((r) => setTimeout(r, ms));

// X: a post's video files, from the public service behind X's embedded posts (best quality of each video)
async function resolveXVideos(id) {
  const token = ((Number(id) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, '');
  const res = await fetch(`https://cdn.syndication.twimg.com/tweet-result?id=${id}&token=${token}&lang=en`, { credentials: 'omit' });
  if (!res.ok) return [];
  const j = await res.json().catch(() => null);
  if (!j) return [];
  const isVid = (m) => m && (m.type === 'video' || m.type === 'animated_gif');
  let media = (j.mediaDetails || []).filter(isVid);
  if (!media.length && j.quoted_tweet) media = (j.quoted_tweet.mediaDetails || []).filter(isVid);
  return media.map((m) => {
    const mp4 = ((m.video_info && m.video_info.variants) || []).filter((v) => v.content_type === 'video/mp4');
    mp4.sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
    return mp4[0] && mp4[0].url;
  }).filter(Boolean);
}

// Sites like Twitch only set a clip's video file once its page is open: open it in a background tab,
// read the MP4 its player uses, and close the tab again.
async function resolvePageVideo(pageUrl, keepGoing = () => true) {
  let tabId = null;
  try {
    const t = await chrome.tabs.create({ url: pageUrl, active: false });
    tabId = t.id;
    for (let i = 0; i < 25 && keepGoing(); i++) {
      await khSleep(1000);
      try {
        const [r] = await chrome.scripting.executeScript({ target: { tabId }, func: findPlayerVideoUrl });
        if (r && r.result) return r.result;
      } catch (e) { /* page still loading */ }
    }
    return null;
  } finally {
    if (tabId !== null) chrome.tabs.remove(tabId).catch(() => {});
  }
}

// Runs inside that page (must not use anything outside itself).
function findPlayerVideoUrl() {
  for (const v of document.querySelectorAll('video')) {
    for (const u of [v.currentSrc, v.src, ...[...v.querySelectorAll('source')].map((s) => s.src)]) {
      if (u && /^https?:/i.test(u) && !/\.(m3u8|mpd)(\?|$)/i.test(u)) return u;
    }
  }
  return null;
}

// Facebook only puts a video's MP4 address in the page when that video's own page is opened,
// so open it in a background tab, read the address and close the tab again.
async function resolveFacebookVideo(id, keepGoing = () => true) {
  let tabId = null;
  try {
    const t = await chrome.tabs.create({ url: `https://www.facebook.com/watch/?v=${id}`, active: false });
    tabId = t.id;
    for (let i = 0; i < 25 && keepGoing(); i++) {
      await khSleep(1000);
      try {
        const [r] = await chrome.scripting.executeScript({ target: { tabId }, func: findFacebookVideoUrl, args: [id] });
        if (r && r.result) return r.result;
      } catch (e) { /* page still loading */ }
    }
    return null;
  } finally {
    if (tabId !== null) chrome.tabs.remove(tabId).catch(() => {});
  }
}

// Runs inside the video's page (must not use anything outside itself).
function findFacebookVideoUrl(id) {
  const text = [...document.querySelectorAll('script')].map((s) => s.textContent).join('\n');
  for (const key of ['browser_native_hd_url', 'browser_native_sd_url', 'playable_url_quality_hd', 'playable_url']) {
    const re = new RegExp('"' + key + '":"((?:[^"\\\\]|\\\\.)+)"', 'g');
    let m;
    while ((m = re.exec(text))) {
      const around = text.slice(Math.max(0, m.index - 5000), m.index + 5000);
      if (around.includes(id)) { try { return JSON.parse('"' + m[1] + '"'); } catch (e) {} }
    }
  }
  return null;
}
