const CACHE = 'xtcg-20261218-updates-116';
const SHELL = ['./', './index.html', './manifest.webmanifest', './icon-180.png', './icon-192.png', './icon-512.png', './battle-theme.wav', './home-theme.wav'];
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
self.addEventListener('install', event => {
 const files = SHELL.map(path => {
   const url = new URL(path, self.location.href);
   return isGamePage(url) ? new Request(url, {cache:'no-cache'}) : path;
 });
 event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(files)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => { event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key !== CACHE).map(key => caches.delete(key)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', event => {
 if (event.request.method !== 'GET' || new URL(event.request.url).origin !== self.location.origin) return;
 const url = new URL(event.request.url);
 if(url.pathname.startsWith('/api/')||url.pathname==='/admin'||url.pathname.startsWith('/admin/'))return;
 if (/\/(?:music\/(?:battle|home)-(?:0[1-9]|10)\.mp3|(?:battle|home)-theme\.wav)$/.test(url.pathname)) {
   event.respondWith(serveMusic(event.request));
 } else if (url.pathname.includes('/images/')) {
   event.respondWith(caches.match(event.request).then(cached => cached || fetch(event.request).then(response => {
     if (response.ok) { const copy=response.clone(); event.waitUntil(caches.open(CACHE).then(cache => cache.put(event.request,copy)).catch(()=>{})); }
     return response;
   })));
 } else {
   const request = isGamePage(url) ? new Request(event.request, {cache:'no-cache'}) : event.request;
   event.respondWith(fetch(request).then(response => {
     if (response.ok) { const copy=response.clone(); event.waitUntil(caches.open(CACHE).then(cache=>cache.put(event.request,copy)).catch(()=>{})); }
     return response;
   }).catch(() => caches.match(event.request).then(cached => cached || caches.match('./index.html'))));
 }
});


