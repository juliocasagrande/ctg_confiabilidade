/* Service Worker do Dashboard de Confiabilidade — CTG Brasil.
 * Política de segurança:
 * - Nunca intercepta ou armazena rotas /api/*, /lakehouse-api/*, /blank.html ou requisições de outros domínios.
 * - Nunca armazena documentos HTML autenticados em cache (sempre rede, com fallback /offline.html).
 * - Armazena apenas assets estáticos públicos (CSS, JS, ícones, vendor e página offline).
 */

const CACHE_VERSION = 'v2';
const STATIC_CACHE = `ctg-pwa-static-${CACHE_VERSION}`;
const RUNTIME_CACHE = `ctg-pwa-runtime-${CACHE_VERSION}`;
const ACTIVE_CACHES = new Set([STATIC_CACHE, RUNTIME_CACHE]);

const OFFLINE_URL = '/offline.html';

const PRECACHE_URLS = [
  OFFLINE_URL,
  '/manifest.webmanifest',
  '/css/themes-CTG.css',
  '/css/pwa.css',
  '/js/theme.js',
  '/js/pwa.js',
  '/js/offline.js',
  '/assets/Confiabilidade.png',
  '/assets/ctg-dark.png',
  '/assets/ctg-light.png',
  '/assets/avatar-default.svg',
  '/assets/pwa/icon-192.png',
  '/assets/pwa/icon-512.png',
  '/assets/pwa/apple-touch-icon.png'
];

const IMMUTABLE_PREFIXES = ['/vendor/', '/assets/icons/', '/assets/pwa/', '/lakehouse/assets/'];
const STATIC_ASSET_PREFIXES = ['/css/', '/js/', '/assets/'];

/** Identifica respostas estáticas válidas para armazenamento em cache. */
function isCacheableStaticResponse(response) {
  return Boolean(response && response.ok && response.status === 200 && response.type === 'basic');
}

/** Verifica se o caminho pertence a um asset estático público permitido em cache. */
function isImmutableAsset(pathname) {
  return IMMUTABLE_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

function isStaticAsset(pathname) {
  return pathname === '/manifest.webmanifest' || STATIC_ASSET_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

/** Verifica se a requisição corresponde a uma navegação ou documento HTML. */
function isHtmlNavigation(request, pathname) {
  if (request.mode === 'navigate') return true;
  if (pathname === '/' || pathname.toLowerCase().endsWith('.html')) return true;
  const accept = request.headers.get('accept') || '';
  return accept.includes('text/html');
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(STATIC_CACHE).then((cache) => cache.addAll(PRECACHE_URLS))
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((key) => key.startsWith('ctg-pwa-') && !ACTIVE_CACHES.has(key))
          .map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

/** Estratégia Cache-First para bibliotecas locais (vendor) e ícones. */
async function cacheFirst(request) {
  const cached = await caches.match(request);
  if (cached) return cached;

  const response = await fetch(request);
  if (isCacheableStaticResponse(response)) {
    const cache = await caches.open(RUNTIME_CACHE);
    cache.put(request, response.clone()).catch(() => {});
  }
  return response;
}

/** Estratégia Stale-While-Revalidate para CSS, JS e imagens estáticas. */
async function staleWhileRevalidate(request, event) {
  const cache = await caches.open(RUNTIME_CACHE);
  const cached = await cache.match(request) || await caches.match(request);

  const networkPromise = fetch(request)
    .then((response) => {
      if (isCacheableStaticResponse(response)) {
        cache.put(request, response.clone()).catch(() => {});
      }
      return response;
    })
    .catch(() => null);

  if (cached) {
    event.waitUntil(networkPromise);
    return cached;
  }

  const networkResponse = await networkPromise;
  if (networkResponse) return networkResponse;
  return new Response('', { status: 503, statusText: 'Offline' });
}

/** Rede obrigatória para páginas HTML protegidas, exibindo /offline.html apenas sem rede. */
async function networkOnlyWithOfflineFallback(request) {
  try {
    return await fetch(request);
  } catch {
    const cachedOffline = await caches.match(OFFLINE_URL);
    if (cachedOffline) return cachedOffline;
    return new Response('Sem conexão com a internet.', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' }
    });
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  if (url.origin !== self.location.origin) return;

  const pathname = url.pathname;
  const lowerPath = pathname.toLowerCase();

  // Nunca intercepta APIs, proxy Lakehouse (JSON/SSE), o próprio Service Worker ou o bridge de redirecionamento MSAL.
  if (lowerPath.startsWith('/api/') || lowerPath.startsWith('/lakehouse-api/') || lowerPath === '/sw.js' || lowerPath === '/blank.html') {
    return;
  }

  if (lowerPath === OFFLINE_URL) {
    event.respondWith(
      caches.match(OFFLINE_URL).then((cached) => cached || fetch(request))
    );
    return;
  }

  if (isHtmlNavigation(request, pathname)) {
    event.respondWith(networkOnlyWithOfflineFallback(request));
    return;
  }

  if (isImmutableAsset(pathname)) {
    event.respondWith(cacheFirst(request));
    return;
  }

  if (isStaticAsset(pathname)) {
    event.respondWith(staleWhileRevalidate(request, event));
  }
});
