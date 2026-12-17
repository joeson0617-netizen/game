const CACHE = 'xtcg-20261217-updates-103';
const SHELL = ['./', './index.html', './manifest.webmanifest', './icon-180.png', './icon-192.png', './icon-512.png', './battle-theme.wav', './home-theme.wav'];
// Revalidate the HTML when upgrading. Do not put a previous build from the
// HTTP cache in the new offline shell or reload a match already in progress.
const isGamePage = url => url.pathname === '/' || url.pathname === '/index.html';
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
 if (url.pathname.includes('/images/')) {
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


