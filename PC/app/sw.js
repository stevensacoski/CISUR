// Guarda la app en el teléfono para que abra sin internet.
// Al cambiar cualquier archivo de la app, subir VERSION para que los teléfonos se actualicen.
const VERSION = 'pc-v6';
const ARCHIVOS = [
  './',
  'index.html',
  'manifest.webmanifest',
  'css/app.css',
  'js/main.js',
  'js/db.js',
  'js/modelo.js',
  'js/importar.js',
  'js/mbtiles.js',
  'js/mapa.js',
  'js/edicion.js',
  'js/editor.js',
  'js/geometria.js', 'js/familias.js', 'js/config.js', 'js/sync.js',
  'vendor/polygon-clipping.umd.min.js',
  'js/ui.js',
  'vendor/maplibre-gl.js',
  'vendor/maplibre-gl.css',
  'vendor/sql-wasm.js',
  'vendor/sql-wasm.wasm',
  'vendor/fflate.js',
  'fonts/Open%20Sans%20Semibold/0-255.pbf',
  'icons/logo.svg', 'icons/icon-192.png',
  'icons/icon-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(ARCHIVOS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((ks) => Promise.all(ks.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// Primero lo guardado; si no está, la red.
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(
    caches.match(e.request, { ignoreSearch: true }).then((r) => r || fetch(e.request).catch(() => {
      if (e.request.mode === 'navigate') return caches.match('index.html');
      return Response.error();
    })),
  );
});
