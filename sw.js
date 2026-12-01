/* ============================================================
   CompletionSuite · Service Worker v11
   Estrategias:
   - App shell (HTML/CSS/JS): cache-first con fallback a red
   - SDK de Supabase (CDN): cache-first, inmutable
   - API de Supabase: network-first con fallback a cache (GET)
   - Mutaciones (POST/PUT/DELETE): network-only, se manejan en la app
   - Navegación offline: devuelve index.html del cache
   ============================================================ */

const VERSION = 'v11';
const CACHE_SHELL = `csuite-${VERSION}-shell`;
const CACHE_SDK   = `csuite-${VERSION}-sdk`;
const CACHE_API   = `csuite-${VERSION}-api`;

const SHELL_ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest'
];

const SDK_ASSETS = [
  'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2'
];

/* ========== INSTALL ========== */
self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const shellCache = await caches.open(CACHE_SHELL);
    await shellCache.addAll(SHELL_ASSETS).catch(err => console.warn('[SW] shell:', err));

    const sdkCache = await caches.open(CACHE_SDK);
    await Promise.all(SDK_ASSETS.map(async url => {
      try {
        const resp = await fetch(url, { mode: 'cors' });
        if (resp.ok) await sdkCache.put(url, resp);
      } catch (e) { console.warn('[SW] sdk:', e); }
    }));

    self.skipWaiting();
  })());
});

/* ========== ACTIVATE ========== */
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter(k => k.startsWith('csuite-') && !k.endsWith(VERSION + '-shell') && !k.endsWith(VERSION + '-sdk') && !k.endsWith(VERSION + '-api'))
      .map(k => caches.delete(k))
    );
    await self.clients.claim();
  })());
});

/* ========== FETCH ========== */
self.addEventListener('fetch', event => {
  const { request } = event;
  const url = new URL(request.url);

  // POST/PUT/DELETE: no interceptar (la app maneja la cola)
  if (request.method !== 'GET') return;

  // SDK de Supabase (CDN externo)
  if (url.hostname === 'cdn.jsdelivr.net') {
    event.respondWith(cacheFirst(request, CACHE_SDK));
    return;
  }

  // API Supabase (REST, Auth, Storage)
  if (url.hostname.endsWith('.supabase.co')) {
    event.respondWith(networkFirst(request, CACHE_API));
    return;
  }

  // App shell (mismo origen)
  if (url.origin === self.location.origin) {
    event.respondWith(networkFirstShell(request));
    return;
  }

  // Resto: dejar pasar
});

/* ========== ESTRATEGIAS ========== */
async function cacheFirst(request, cacheName) {
  const cached = await caches.match(request);
  if (cached) return cached;
  try {
    const resp = await fetch(request);
    if (resp.ok) {
      const cache = await caches.open(cacheName);
      cache.put(request, resp.clone());
    }
    return resp;
  } catch (e) {
    return new Response('', { status: 503, statusText: 'Offline' });
  }
}

async function networkFirst(request, cacheName) {
  try {
    const resp = await fetch(request);
    if (resp.ok) {
      const cache = await caches.open(cacheName);
      cache.put(request, resp.clone());
    }
    return resp;
  } catch (e) {
    const cached = await caches.match(request);
    if (cached) return cached;
    return new Response(JSON.stringify({ error: 'offline' }), {
      status: 503,
      headers: { 'Content-Type': 'application/json' }
    });
  }
}

async function networkFirstShell(request) {
  try {
    const resp = await fetch(request);
    if (resp.ok) {
      const cache = await caches.open(CACHE_SHELL);
      cache.put(request, resp.clone());
    }
    return resp;
  } catch (e) {
    const cached = await caches.match(request);
    if (cached) return cached;
    // Fallback offline: index.html
    if (request.mode === 'navigate') {
      const shell = await caches.match('./index.html');
      if (shell) return shell;
    }
    return new Response('Offline', { status: 503 });
  }
}

/* ========== BACKGROUND SYNC ========== */
self.addEventListener('sync', event => {
  if (event.tag === 'sync-pending-ops') {
    event.waitUntil(notifyClientsToSync());
  }
});

async function notifyClientsToSync() {
  const clients = await self.clients.matchAll({ type: 'window' });
  clients.forEach(client => client.postMessage({ type: 'SYNC_NOW' }));
}

/* ========== MENSAJES DESDE LA APP ========== */
self.addEventListener('message', event => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
  if (event.data?.type === 'CACHE_DATA') {
    // Guardar datos de app en el cache shell para cold-start offline
    event.waitUntil(cacheDataSnapshot(event.data.payload));
  }
});

async function cacheDataSnapshot(payload) {
  const cache = await caches.open(CACHE_SHELL);
  const resp = new Response(JSON.stringify(payload), {
    headers: { 'Content-Type': 'application/json' }
  });
  await cache.put('./__data-snapshot__', resp);
}