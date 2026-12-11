/* varco · service worker (PWA)
   Rende il sito installabile e lo fa aprire anche senza rete: la landing su "/", l'app su "/demo".
   Prima sempre la rete, così in sviluppo e dopo ogni deploy si vede l'ultima versione; la copia salvata
   serve solo quando la rete manca: pagine, script e stili di Next, la landing, le icone e i font.
   Restano solo in rete i dati (Supabase), la mappa (OpenFreeMap), la ricerca degli indirizzi e le foto:
   senza connessione l'app si apre e lo dice, ma per calcolare un percorso serve internet.
   Se cambi la logica di questo file aumenta VERSION: all'attivazione le cache vecchie vengono cancellate. */
const VERSION = 2;
const PAGES = `varco-pages-v${VERSION}`;
const ASSETS = `varco-assets-v${VERSION}`;
const FONTS = `varco-fonts-v${VERSION}`;
const OFFLINE = '/offline.html';
const MAX_ASSETS = 200; // le copie più vecchie escono per prime
const MAX_FONTS = 30;

const PRECACHE_PAGES = ['/', '/demo', OFFLINE];
const PRECACHE_ASSETS = [
  '/landing/css/style.css',
  '/landing/js/i18n.js',
  '/landing/js/main.js',
  '/landing/assets/logo.svg',
  '/icon.svg',
  '/favicon.ico',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
];
const ROOT_ASSETS = ['/icon.svg', '/apple-icon.png', '/favicon.ico', '/manifest.webmanifest'];

const isAsset = (url) =>
  url.origin === self.location.origin &&
  (url.pathname.startsWith('/_next/static/') ||
    url.pathname.startsWith('/landing/') ||
    url.pathname.startsWith('/icons/') ||
    ROOT_ASSETS.includes(url.pathname));
const isFont = (url) => url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com';

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      await Promise.all([fill(PAGES, PRECACHE_PAGES), fill(ASSETS, PRECACHE_ASSETS)]);
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keep = [PAGES, ASSETS, FONTS];
      for (const name of await caches.keys()) {
        if (name.startsWith('varco-') && !keep.includes(name)) await caches.delete(name);
      }
      if (self.registration.navigationPreload) await self.registration.navigationPreload.enable();
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (req.mode === 'navigate') {
    if (url.origin === self.location.origin) event.respondWith(page(event, url));
    return;
  }
  if (isAsset(url)) event.respondWith(networkFirst(event, url, ASSETS, MAX_ASSETS));
  else if (isFont(url)) event.respondWith(networkFirst(event, url, FONTS, MAX_FONTS));
  // tutto il resto (Supabase, mappa, indirizzi, foto) va in rete come sempre
});

// La prima visita avviene prima che il service worker controlli la pagina: la pagina gli manda
// l'elenco di quello che ha già caricato (script, stili, font) e lui se ne tiene una copia.
self.addEventListener('message', (event) => {
  const d = event.data;
  if (d && d.type === 'CACHE_URLS' && Array.isArray(d.urls)) event.waitUntil(remember(d.urls));
});

// Pagine: dalla rete; senza rete la copia salvata (una per indirizzo, senza ?citta= e ?lang=,
// che l'app legge nel browser), altrimenti la pagina "sei offline".
async function page(event, url) {
  const cache = await caches.open(PAGES);
  try {
    const res = (await event.preloadResponse) || (await fetch(event.request));
    if (res.ok) event.waitUntil(cache.put(url.pathname, res.clone()));
    return res;
  } catch (err) {
    return (
      (await cache.match(url.pathname, { ignoreVary: true })) ||
      (await cache.match(OFFLINE, { ignoreVary: true })) ||
      Response.error()
    );
  }
}

async function networkFirst(event, url, name, max) {
  const cache = await caches.open(name);
  // i font di Google si scaricano in CORS: una risposta leggibile invece di una opaca
  const req = isFont(url) ? new Request(url.href, { mode: 'cors', credentials: 'omit' }) : event.request;
  try {
    const res = await fetch(req);
    if (res.ok) event.waitUntil(cache.put(url.href, res.clone()).then(() => trim(cache, max)));
    return res;
  } catch (err) {
    const hit = await cache.match(url.href, { ignoreVary: true });
    if (hit) return hit;
    throw err;
  }
}

async function remember(urls) {
  const assets = await caches.open(ASSETS);
  const fonts = await caches.open(FONTS);
  await Promise.all(
    urls.map(async (u) => {
      let url;
      try {
        url = new URL(u, self.location.origin);
      } catch {
        return;
      }
      const cache = isAsset(url) ? assets : isFont(url) ? fonts : null;
      if (!cache || (await cache.match(url.href, { ignoreVary: true }))) return;
      try {
        const res = await fetch(url.href, { credentials: 'omit' });
        if (res.ok) await cache.put(url.href, res);
      } catch {}
    }),
  );
  await trim(assets, MAX_ASSETS);
  await trim(fonts, MAX_FONTS);
}

// una copia di ogni indirizzo; uno che non risponde non blocca l'installazione
async function fill(name, urls) {
  const cache = await caches.open(name);
  await Promise.all(urls.map((u) => cache.add(new Request(u, { cache: 'reload' })).catch(() => {})));
}

async function trim(cache, max) {
  const keys = await cache.keys();
  await Promise.all(keys.slice(0, Math.max(0, keys.length - max)).map((k) => cache.delete(k)));
}
