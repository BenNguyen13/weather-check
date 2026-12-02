// My Weather service worker: opens offline and keeps the last forecast.
const SHELL = 'shell-v1', DATA = 'data-v1', TILES = 'tiles-v1';
const SHELL_URLS = ['./', 'index.html', 'manifest.webmanifest', 'icon-180.png', 'icon-192.png', 'icon-512.png',
  'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.js', 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.css'];
// Forecast data worth keeping for offline use (radar images are not: they are only valid for minutes).
const DATA_HOSTS = ['api.open-meteo.com', 'air-quality-api.open-meteo.com', 'gpsgadget.buienradar.nl', 'routing.openstreetmap.de'];
const KEEP_DATA = 40, KEEP_TILES = 400;

self.addEventListener('install', e => {
  e.waitUntil(caches.open(SHELL).then(c => Promise.all(SHELL_URLS.map(u => c.add(u).catch(() => null)))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => ![SHELL, DATA, TILES].includes(k)).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

const timeout = (ms) => new Promise((_, no) => setTimeout(() => no(new Error('timeout')), ms));
async function trim(name, max){
  const c = await caches.open(name); const keys = await c.keys();
  for (let i = 0; i < keys.length - max; i++) await c.delete(keys[i]);
}
// Save a copy stamped with when it was fetched, so the app can say how old offline data is.
async function saveData(req, res){
  const body = await res.clone().arrayBuffer();
  const h = new Headers(res.headers); h.set('x-saved-at', String(Date.now()));
  const c = await caches.open(DATA); await c.delete(req.url); await c.put(req.url, new Response(body, {status: res.status, headers: h}));
  trim(DATA, KEEP_DATA);
}
async function dataFirstNetwork(e){
  const req = e.request;
  const net = fetch(req).then(res => { if (res.ok) { const done = saveData(req, res); e.waitUntil(done); } return res; });
  try {
    const res = await Promise.race([net, timeout(9000)]);
    if (res.ok) return res;
    throw new Error('status ' + res.status);
  } catch (err) {
    const hit = await caches.match(req.url, {cacheName: DATA});
    if (hit) return hit;
    return net.catch(() => new Response('offline', {status: 503}));
  }
}
async function shellNetworkFirst(req){
  try {
    const res = await Promise.race([fetch(req), timeout(5000)]);
    if (res.ok) { const c = await caches.open(SHELL); c.put(req, res.clone()); }
    return res;
  } catch (err) {
    return (await caches.match(req, {ignoreSearch: true})) || (await caches.match('index.html')) || new Response('offline', {status: 503});
  }
}
async function cacheFirst(req, name, max){
  const hit = await caches.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok || res.type === 'opaque') { const c = await caches.open(name); c.put(req, res.clone()); if (max) trim(name, max); }
  return res;
}

self.addEventListener('fetch', e => {
  const req = e.request; if (req.method !== 'GET') return;
  const u = new URL(req.url);
  if (u.origin === location.origin) return e.respondWith(shellNetworkFirst(req));
  if (DATA_HOSTS.includes(u.hostname)) return e.respondWith(dataFirstNetwork(e));
  if (u.hostname === 'tile.openstreetmap.org') return e.respondWith(cacheFirst(req, TILES, KEEP_TILES).catch(() => new Response('', {status: 503})));
  if (u.hostname === 'cdnjs.cloudflare.com' || u.hostname.endsWith('fonts.googleapis.com') || u.hostname.endsWith('fonts.gstatic.com'))
    return e.respondWith(cacheFirst(req, SHELL).catch(() => new Response('', {status: 503})));
  if (u.hostname === 'geoservices.knmi.nl' && u.search.includes('GetCapabilities')) return e.respondWith(fetch(req).catch(() => new Response('', {status: 503})));
});

// Android Chrome, installed app: refresh the saved forecasts now and then without opening the app.
async function refreshAll(){
  const c = await caches.open(DATA);
  for (const req of await c.keys()) {
    if (!/api\.open-meteo\.com|air-quality-api/.test(req.url)) continue;
    try { const res = await fetch(req.url); if (res.ok) await saveData(new Request(req.url), res); } catch (e) {}
  }
}
self.addEventListener('periodicsync', e => { if (e.tag === 'refresh-forecast') e.waitUntil(refreshAll()); });
