// Garde l'app utilisable hors connexion : réseau d'abord, copie locale en secours.
const CACHE = 'suivi-v3';
const FICHIERS = ['./', 'index.html', 'app.js', 'icones.js', 'style.css', 'police.css', 'plan.json', 'manifest.webmanifest', 'icone-192.png', 'icone-512.png'];
// La police ne change jamais : copie locale d'abord.
const POLICE = 'https://cdn.jsdelivr.net/npm/@fontsource-variable/atkinson-hyperlegible-next@6.0.1/files/atkinson-hyperlegible-next-latin-wght-normal.woff2';
self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FICHIERS).then(() => c.add(POLICE).catch(() => {}))).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  const garder = (r) => { const copie = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copie)); return r; };
  if (e.request.url === POLICE) { e.respondWith(caches.match(POLICE).then((r) => r || fetch(e.request).then(garder))); return; }
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  e.respondWith(fetch(e.request).then(garder).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
