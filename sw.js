const CACHE = 'xtcg-20261226-updates-226';
// Generated from the published card images, independent of the game build.
const ART_CACHE = 'xtcg-art-b469a812837b7faf9c73db61';
const PAGE = new URL('./', self.location.href).href;
const EXTRAS = ['/race-drills.js', '/manifest.webmanifest', '/icon-180.png', '/icon-192.png', '/icon-512.png'];
// Revalidate the HTML when upgrading. Do not put a previous build from the
// HTTP cache in the new offline shell or reload a match already in progress.
const isGamePage = url => url.pathname === '/' || url.pathname === '/index.html';
// Safari may probe two bytes before asking for the rest. Store one complete
// response on demand, never a 206 fragment or the Pages HTML fallback.
const pendingMusic = new Map();
async function loadMusic(url) {
  const cache = await caches.open(CACHE).catch(() => null);
  const saved = await cache?.match(url).catch(() => null);
  const response = saved || await fetch(url);
  if (response.status !== 200 || !response.headers.get('content-type')?.startsWith('audio/')) return null;
  const blob = await response.blob();
  if (!saved && cache && blob.size) await cache.put(url, new Response(blob)).catch(() => {});
  return blob;
}
async function serveMusic(request) {
  const {url} = request;
  if (!pendingMusic.has(url)) {
    pendingMusic.set(url, loadMusic(url).finally(() => pendingMusic.delete(url)));
  }
  const file = await pendingMusic.get(url).catch(() => null);
  if (!file?.size) return new Response(null, {status:503});
  const size = file.size;
  const headers = {'Content-Type':file.type, 'Accept-Ranges':'bytes', 'Content-Length':size};
  const range = /^bytes=(\d*)-(\d*)$/i.exec(request.headers.get('range'));
  if (!range || (!range[1] && !range[2])) return new Response(file, {headers});
  const start = range[1] ? Number(range[1]) : Math.max(0, size-Number(range[2]));
  const end = range[1] && range[2] ? Math.min(size-1, Number(range[2])) : size-1;
  if (start > end) return new Response(null, {status:416, headers:{'Content-Range':'bytes */'+size}});
  headers['Content-Range'] = 'bytes '+start+'-'+end+'/'+size;
  headers['Content-Length'] = end-start+1;
  return new Response(file.slice(start,end+1), {status:206, headers});
}
const isHTML = response => response.status === 200 && response.headers.get('content-type')?.startsWith('text/html');
const isImage = response => response.status === 200 && response.headers.get('content-type')?.startsWith('image/');
const isCardPath = path => /^\/images\/(?:card|official)_\d+\.(?:jpg|webp|png)$/.test(path);
const isExtra = response => isImage(response) || (response.status===200 && response.headers.get('content-type')?.includes('javascript')) || (response.status === 200 && /^(application\/(manifest\+)?json)/.test(response.headers.get('content-type')));
const PREVIEW = '/vfx.html';
const isPreviewPath = path => path === PREVIEW || path === '/vfx';
async function loadPreview(cache, install=false) {
  try {
    const saved = !install && await cache?.match(PREVIEW).catch(() => null);
    // Pages redirects /vfx.html to /vfx. A redirected response cannot answer
    // a navigation with redirect mode "manual", even from Cache Storage.
    const response = saved || await fetch(PREVIEW, {cache:'no-cache',signal:AbortSignal.timeout(4500)});
    if (isHTML(response)) {
      if (saved && !saved.redirected) return saved;
      const url = new URL(response.url);
      if (url.origin === self.location.origin && isPreviewPath(url.pathname)) {
        const html = await response.text();
        if (html.includes('id="vfxPreview"')) {
          const headers = new Headers(response.headers);
          headers.delete('content-encoding');
          headers.delete('content-length');
          const page = new Response(html, {headers});
          if (cache) await cache.put(PREVIEW, page.clone()).catch(() => {});
          return page;
        }
      }
    }
  } catch {} // Optional preview must never prevent installation of the game.
  return new Response('特效預覽暫時無法載入，請確認網路連線後重新整理。', {
    status:503, headers:{'content-type':'text/plain; charset=utf-8'}
  });
}
async function install() {
  // The only indispensable asset is the self-contained game page. A failed
  // upgrade leaves the previous worker and its working game page intact.
  const cache = await caches.open(CACHE);
  const page = await fetch(PAGE, {cache:'no-cache'});
  if (!isHTML(page) || page.redirected) throw Error('Game page unavailable');
  await cache.put(PAGE, page);
  await loadPreview(cache, true);
  await Promise.all(EXTRAS.filter(path=>path!=='/race-drills.js').map(async path => {
    try {
      const response = await fetch(path, {signal:AbortSignal.timeout(4500)});
      if (isExtra(response)) await cache.put(path, response);
    } catch { /* An icon or manifest cannot prevent offline play. */ }
  }));
  await self.skipWaiting();
}
self.addEventListener('install', event => event.waitUntil(install()));
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const old = (await caches.keys()).filter(key => /^xtcg-(?:\d{8}-|art-)/.test(key) && key !== CACHE && key !== ART_CACHE);
    await Promise.all(old.map(key => caches.delete(key).catch(() => false)));
    await self.clients.claim();
  })());
});
// A manual deck download only succeeds after the actual Cache Storage writes.
// Limit concurrent requests even for large extra decks.
async function saveDeck(paths, port) {
  try {
    const cache = await caches.open(ART_CACHE);
    const queue = [...new Set(paths)];
    const total = queue.length;
    let completed = 0, saved = 0;
    async function download() {
      while (queue.length) {
        const path = queue.shift();
        try {
          if (typeof path !== 'string' || !isCardPath(path)) continue;
          const hit = await cache.match(path);
          if (!hit || !isImage(hit)) {
            const response = await fetch(path, {cache:'no-cache', signal:AbortSignal.timeout(15000)});
            if (!isImage(response) || response.redirected) continue;
            await cache.put(path, response);
          }
          saved++;
        } catch { /* Keep working when one file or storage write fails. */ }
        finally { port.postMessage({completed:++completed, total, saved}); }
      }
    }
    await Promise.all(Array.from({length:4}, download));
  } catch {
    port.postMessage({error:true});
  }
}
self.addEventListener('message', event => {
  if (event.data?.type === 'save-deck-art' && Array.isArray(event.data.paths) && event.data.paths.length && event.ports[0]) {
    event.waitUntil(saveDeck(event.data.paths, event.ports[0]));
  }
});
async function serve(event, {name=CACHE, key=event.request, valid=isExtra, page=false}={}) {
  const cache = await caches.open(name).catch(() => null);
  const saved = () => cache?.match(key).catch(() => null);
  if (!page) {
    const cached = await saved();
    if (cached && valid(cached)) return cached;
  }
  let response;
  try {
    response = await fetch(event.request, page ? {cache:'no-cache'} : {});
  } catch {
    return (page && await saved()) || new Response(null, {status:503});
  }
  if (valid(response) && !response.redirected) {
    if (cache) event.waitUntil(cache.put(key, response.clone()).catch(() => {}));
  } else if (page && response.status >= 500) {
    return await saved() || response;
  }
  return response;
}
self.addEventListener('fetch', event => {
 if (event.request.method !== 'GET' || new URL(event.request.url).origin !== self.location.origin) return;
 const url = new URL(event.request.url);
 if (/^\/(?:api|admin)(?:\/|$)/.test(url.pathname)) return;
 if (/^\/(?:music\/(?:battle|home)-(?:0[1-9]|10)\.mp3|(?:battle|home)-theme\.wav)$/.test(url.pathname)) {
   event.respondWith(serveMusic(event.request));
 } else if (isCardPath(url.pathname)) {
   event.respondWith(serve(event, {name:ART_CACHE, valid:isImage}));
 } else if (isPreviewPath(url.pathname)) {
   event.respondWith(caches.open(CACHE).catch(() => null).then(cache => loadPreview(cache)));
 } else if (isGamePage(url)) {
   event.respondWith(serve(event, {page:true, key:PAGE, valid:isHTML}));
 } else if (EXTRAS.includes(url.pathname)) {
   event.respondWith(serve(event));
 }
});


