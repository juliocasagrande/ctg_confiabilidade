const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { negotiateEncoding, compressBuffer } = require('./backend/services/httpCompression');
const { createRateLimiter } = require('./backend/services/requestRateLimiter');
require('dotenv').config({ path: path.join(__dirname, '.env'), quiet: true });
const { watchRequest, measureStage, startPerformanceMetrics } = require('./backend/services/performanceMetrics');
const { handleApiRequest } = require('./backend/controllers/dashboardController');
const { handleAuthRequest, authenticateRequest, assertSameOrigin } = require('./backend/controllers/authController');
const { getAuthConfig } = require('./backend/config/auth');
const { authorizePage } = require('./backend/services/authorizationService');
const LAKEHOUSE_PROXY_PREFIX = '/lakehouse-api';

const { executiveCache, catalogCache, clearFidCaches } = require('./backend/services/readCache');
const SERIALIZED_PAYLOAD_CACHE = new WeakMap();
const KPI_MUTATION_ROUTE = /^\/api\/(?:planning|forced-outages|(?:failure-analysis|failure-bank)\/(?:current-year\/)?event|fid-simulator\/commit-planning|mpp-scheduler\/apply-planning|settings\/(?:uhes|ativos|ons-sync))(?:\/|$)/;
const CATALOG_MUTATION_ROUTE = /^\/api\/settings\/(?:uhes|ativos)(?:\/|$)/;
const FID_FINANCIAL_MUTATION_ROUTE = /^\/api\/fid-simulator\/financial(?:\/|$)/;

const PORT = Number(process.env.ENG_PORT || process.env.PORT) || 3000;
const HOST = String(process.env.HOST || '0.0.0.0');
const PUBLIC_DIR = path.join(__dirname, 'public');
const REAL_PUBLIC_DIR = typeof fs.realpathSync === 'function'
  ? (() => { try { return fs.realpathSync(PUBLIC_DIR); } catch { return PUBLIC_DIR; } })()
  : PUBLIC_DIR;
const HIGHS_ASSET_DIR = path.join(__dirname, 'node_modules', 'highs', 'build');
const HIGHS_ASSETS = new Set(['/vendor/highs/highs.mjs', '/vendor/highs/highs.wasm']);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2'
};

const COMPRESSIBLE_EXTENSIONS = new Set(['.html', '.css', '.js', '.mjs', '.json', '.webmanifest', '.svg']);
const PUBLIC_HTML_PAGES = new Set(['/login.html', '/blank.html', '/offline.html']);
const LAKEHOUSE_SPA_PAGES = new Set([
  '/lakehouse.html',
  '/lakehouse-health.html',
  '/lakehouse-analysis.html',
  '/lakehouse-data.html',
  '/lakehouse-api.html'
]);
const LARGE_BODY_ROUTE_PATTERN = /^\/api\/(?:settings\/(?:uhes|funcionarios)(?:\/\d+)?|forecast\/sager\/(?:inspect|preview)|fid-simulator\/(?:import-excel|export-excel|export-projection-excel|export-calendar-excel|commit-planning|scenarios(?:\/\d+(?:\/collab\/patch)?)?))$/;
const READ_ONLY_POST_ROUTES = new Set([
  '/api/mpp-scheduler/preview',
  '/api/forecast/sager/inspect',
  '/api/forecast/sager/preview',
  '/api/fid-simulator/export-excel',
  '/api/fid-simulator/export-projection-excel',
  '/api/fid-simulator/export-calendar-excel',
  '/api/fid-simulator/import-excel'
]);
const CSP_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data: blob:",
  "connect-src 'self' https://login.microsoftonline.com",
  "frame-src 'self' https://login.microsoftonline.com",
  "worker-src 'self'",
  "manifest-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'self'",
  "form-action 'self'"
].join('; ');
const OPTIMIZER_WORKER_CSP = CSP_POLICY.replace("script-src 'self'", "script-src 'self' 'wasm-unsafe-eval'");

const LAKEHOUSE_CSP_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://www.gstatic.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://www.gstatic.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data: blob:",
  "connect-src 'self' https://login.microsoftonline.com https://www.gstatic.com",
  "frame-src 'self' https://login.microsoftonline.com",
  "worker-src 'self'",
  "manifest-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'self'",
  "form-action 'self'"
].join('; ');

const COMPRESSED_STATIC_CACHE = new Map();
const STATIC_COMPRESSIONS = new Map();
const MAX_COMPRESSED_CACHE_ENTRIES = 48;
const MAX_CACHEABLE_STATIC_BYTES = 2 * 1024 * 1024;
const MIN_COMPRESS_BYTES = 1024;
const SHARED_COMPRESSION_WAIT_MS = 250;

const rateLimiter = createRateLimiter();
const RATE_LIMIT_RULES = [
  { pattern: /^\/api\/auth\/azure-login$/, limit: 30, windowMs: 60_000 },
  { pattern: /^\/api\/forecast\/sager\/(?:inspect|preview)$/, limit: 15, windowMs: 60_000 },
  { pattern: /^\/api\/fid-simulator\/(?:import-excel|export-excel|export-projection-excel|export-calendar-excel)$/, limit: 20, windowMs: 60_000 },
  { pattern: /^\/api\/settings\/ons-sync$/, method: 'POST', limit: 10, windowMs: 60_000 },
  { pattern: /^\/api\/mpp-scheduler\/preview$/, limit: 40, windowMs: 60_000 }
];

/** Limita rotas autenticadas por usuário; o login usa o IP de origem confiável. */
function checkRateLimit(request, pathname) {
  const rule = RATE_LIMIT_RULES.find(item => item.pattern.test(pathname) && (!item.method || item.method === request.method));
  return rateLimiter(request, rule);
}

function getSharedCompression(entry, encoding) {
  const encoded = entry.encoded.get(encoding);
  if (encoded) return Promise.resolve(encoded);
  let pending = entry.pending.get(encoding);
  if (!pending) {
    pending = compressBuffer(entry.raw, encoding, false).then((body) => {
      if (body) entry.encoded.set(encoding, body);
      return body;
    }).finally(() => entry.pending.delete(encoding));
    entry.pending.set(encoding, pending);
    return pending;
  }
  let timer;
  const deadline = new Promise((resolve) => {
    timer = setTimeout(resolve, SHARED_COMPRESSION_WAIT_MS, null);
    timer.unref();
  });
  return Promise.race([pending, deadline]).finally(() => clearTimeout(timer));
}

/** Envia uma resposta JSON padronizada, comprimida quando benéfico (com cache/ETag opcional). */
function sendJson(response, statusCode, payload, request = null, options = null) {
  const cacheable = Boolean(options?.cacheable);
  const canReuse = (cacheable || options?.reuseSerialized) && statusCode === 200 && payload && typeof payload === 'object';
  let entry = canReuse ? SERIALIZED_PAYLOAD_CACHE.get(payload) : null;
  if (canReuse && !entry) {
    const json = JSON.stringify(payload);
    const raw = Buffer.from(json, 'utf8');
    entry = { raw, encoded: new Map(), pending: new Map() };
    SERIALIZED_PAYLOAD_CACHE.set(payload, entry);
  }

  if (entry) {
    const headers = {
      'Content-Type': MIME_TYPES['.json'],
      'Cache-Control': cacheable ? 'private, no-cache' : 'no-store',
      Vary: 'Accept-Encoding'
    };
    if (cacheable) {
      entry.etag ??= `W/"${entry.raw.length.toString(16)}-${crypto.createHash('sha1').update(entry.raw).digest('base64url').slice(0, 14)}"`;
      headers.ETag = entry.etag;
    }
    const ifNoneMatch = request?.headers?.['if-none-match'];
    if (cacheable && ifNoneMatch && ifNoneMatch.trim() === entry.etag) {
      response.writeHead(304, headers);
      response.end();
      return;
    }
    const encoding = entry.raw.length >= MIN_COMPRESS_BYTES ? negotiateEncoding(request) : null;
    if (encoding) {
      const preCompressed = entry.encoded.get(encoding);
      if (preCompressed) {
        headers['Content-Encoding'] = encoding;
        headers['Content-Length'] = preCompressed.length;
        response.writeHead(statusCode, headers);
        response.end(preCompressed);
        return;
      }
      return getSharedCompression(entry, encoding).then(compressed => {
        if (response.destroyed || response.writableEnded) return;
        if (compressed) headers['Content-Encoding'] = encoding;
        const body = compressed || entry.raw;
        headers['Content-Length'] = body.length;
        response.writeHead(statusCode, headers);
        response.end(body);
      }).catch(() => { if (typeof response.destroy === 'function') response.destroy(); });
    }
    headers['Content-Length'] = entry.raw.length;
    response.writeHead(statusCode, headers);
    response.end(entry.raw);
    return;
  }

  const json = JSON.stringify(payload);
  const headers = {
    'Content-Type': MIME_TYPES['.json'],
    'Cache-Control': 'no-store'
  };
  if (typeof Buffer !== 'undefined') {
    const raw = Buffer.from(json, 'utf8');
    const encoding = raw.length >= MIN_COMPRESS_BYTES ? negotiateEncoding(request) : null;
    if (encoding) {
      headers['Vary'] = 'Accept-Encoding';
      return compressBuffer(raw, encoding, false).then(compressed => {
        if (response.destroyed || response.writableEnded) return;
        if (compressed) headers['Content-Encoding'] = encoding;
        const body = compressed || raw;
        headers['Content-Length'] = body.length;
        response.writeHead(statusCode, headers);
        response.end(body);
      }).catch(() => { if (typeof response.destroy === 'function') response.destroy(); });
    }
    headers['Content-Length'] = raw.length;
    response.writeHead(statusCode, headers);
    response.end(json);
    return;
  }
  response.writeHead(statusCode, headers);
  response.end(json);
}

/** Redireciona páginas protegidas para o login, preservando o destino interno. */
function redirectToLogin(response, url) {
  const returnTo = `${url.pathname}${url.search}`;
  response.writeHead(302, {
    Location: `/login.html?returnTo=${encodeURIComponent(returnTo)}`,
    'Cache-Control': 'no-store'
  });
  response.end();
}

/** Fail-closed: exige sessão para / e qualquer documento HTML fora da allowlist pública. */
function isProtectedPage(pathname) {
  const normalized = pathname.toLowerCase();
  if (normalized === '/') return true;
  if (normalized === '/lakehouse' || normalized === '/lakehouse/') return true;
  if (normalized.endsWith('.html')) return !PUBLIC_HTML_PAGES.has(normalized);
  return false;
}

/** Define a política de cache HTTP por tipo de recurso estático. */
function staticCacheControl(normalizedPath, extension) {
  if (extension === '.html') return 'no-store';
  const lower = normalizedPath.toLowerCase();
  if (lower === '/sw.js') return 'no-cache, must-revalidate';
  if (lower.startsWith('/lakehouse/assets/')) {
    return 'public, max-age=31536000, immutable';
  }
  if (lower.startsWith('/vendor/') || lower.startsWith('/assets/pwa/')) {
    return 'public, max-age=604800, stale-while-revalidate=86400';
  }
  if (lower.startsWith('/assets/')) {
    return 'public, max-age=86400, stale-while-revalidate=604800';
  }
  return 'public, max-age=300, must-revalidate';
}

/** Resolve e entrega arquivos públicos, impedindo acesso fora de /public (inclusive symlinks). */
function serveStatic(requestPath, response, request) {
  const lowerPath = requestPath.toLowerCase();
  const normalizedPath =
    requestPath === '/'
      ? '/index.html'
      : LAKEHOUSE_SPA_PAGES.has(lowerPath) || lowerPath === '/lakehouse' || lowerPath === '/lakehouse/'
        ? '/lakehouse/index.html'
        : requestPath;
  const isHighsAsset = HIGHS_ASSETS.has(normalizedPath);
  const root = isHighsAsset ? HIGHS_ASSET_DIR : PUBLIC_DIR;
  const realRoot = isHighsAsset ? HIGHS_ASSET_DIR : REAL_PUBLIC_DIR;
  const filePath = isHighsAsset ? path.join(root, path.basename(normalizedPath)) : path.resolve(root, `.${normalizedPath}`);

  if (!filePath.startsWith(root + path.sep)) {
    sendJson(response, 403, { error: 'Acesso negado.' }, request);
    return;
  }

  const deliver = (resolvedPath) => {
    fs.stat(resolvedPath, (statError, stats) => {
      if (response.destroyed || response.writableEnded) return;
      if (statError || !stats.isFile()) {
        sendJson(response, 404, { error: 'Recurso não encontrado.' }, request);
        return;
      }

      const extension = path.extname(resolvedPath).toLowerCase();
      const contentType = MIME_TYPES[extension] || 'application/octet-stream';
      const isServiceWorker = normalizedPath.toLowerCase() === '/sw.js';
      const privateDocument = extension === '.html';
      const cacheControl = staticCacheControl(normalizedPath, extension);
      const etag = `W/"${stats.size.toString(16)}-${Math.trunc(stats.mtimeMs).toString(16)}"`;
      const extraHeaders = isServiceWorker ? { 'Service-Worker-Allowed': '/' } : {};
      if (!privateDocument) {
        response.setHeader('ETag', etag);
        const validators = String(request.headers['if-none-match'] || '').split(',').map(value => value.trim());
        if (validators.includes(etag) || validators.includes('*')) {
          response.writeHead(304, { 'Cache-Control': cacheControl, ...extraHeaders }); response.end(); return;
        }
      }

      const encoding = (
        COMPRESSIBLE_EXTENSIONS.has(extension)
        && stats.size >= MIN_COMPRESS_BYTES
        && typeof Buffer !== 'undefined'
        && typeof fs.readFile === 'function'
      ) ? negotiateEncoding(request) : null;

      if (encoding && stats.size <= MAX_CACHEABLE_STATIC_BYTES
        && (STATIC_COMPRESSIONS.size < MAX_COMPRESSED_CACHE_ENTRIES || STATIC_COMPRESSIONS.has(`${resolvedPath}:${etag}:${encoding}`))) {
        const cacheKey = `${resolvedPath}:${etag}:${encoding}`;
        const cached = COMPRESSED_STATIC_CACHE.get(cacheKey);
        const sendCompressed = (buf) => {
          if (response.destroyed || response.writableEnded) return;
          response.writeHead(200, {
            'Content-Type': contentType,
            'Cache-Control': cacheControl,
            'Content-Encoding': encoding,
            'Vary': 'Accept-Encoding',
            'Content-Length': buf.length,
            ...extraHeaders
          });
          if (request.method === 'HEAD') { response.end(); return; }
          response.end(buf);
        };
        if (cached) {
          COMPRESSED_STATIC_CACHE.delete(cacheKey);
          COMPRESSED_STATIC_CACHE.set(cacheKey, cached);
          sendCompressed(cached);
          return;
        }
        let pending = STATIC_COMPRESSIONS.get(cacheKey);
        if (!pending) {
          pending = new Promise((resolve, reject) => fs.readFile(resolvedPath, (error, raw) => error ? reject(error) : resolve(raw)))
            .then(async raw => ({ raw, compressed: await compressBuffer(raw, encoding, true) }))
            .then(result => {
              if (result.compressed) {
                if (COMPRESSED_STATIC_CACHE.size >= MAX_COMPRESSED_CACHE_ENTRIES) {
                  COMPRESSED_STATIC_CACHE.delete(COMPRESSED_STATIC_CACHE.keys().next().value);
                }
                COMPRESSED_STATIC_CACHE.set(cacheKey, result.compressed);
              }
              return result;
            }).finally(() => STATIC_COMPRESSIONS.delete(cacheKey));
          STATIC_COMPRESSIONS.set(cacheKey, pending);
        }
        pending.then(({ raw, compressed }) => {
          if (response.destroyed || response.writableEnded) return;
          if (compressed) { sendCompressed(compressed); return; }
          response.writeHead(200, {
            'Content-Type': contentType, 'Cache-Control': cacheControl,
            'Vary': 'Accept-Encoding', 'Content-Length': raw.length, ...extraHeaders
          });
          response.end(request.method === 'HEAD' ? undefined : raw);
        }).catch(() => {
          if (!response.destroyed && !response.headersSent) sendJson(response, 500, { error: 'Não foi possível ler o recurso.' }, request);
          else if (typeof response.destroy === 'function') response.destroy();
        });
        return;
      }

      const headers = {
        'Content-Type': contentType,
        'Cache-Control': cacheControl,
        ...extraHeaders
      };
      if (Number.isFinite(stats.size)) headers['Content-Length'] = stats.size;
      if (COMPRESSIBLE_EXTENSIONS.has(extension)) headers['Vary'] = 'Accept-Encoding';
      response.writeHead(200, headers);
      if (request.method === 'HEAD') { response.end(); return; }
      const stream = fs.createReadStream(resolvedPath);
      stream.on('error', () => response.destroy());
      if (typeof response.once === 'function') {
        response.once('close', () => { if (typeof stream.destroy === 'function') stream.destroy(); });
      }
      stream.pipe(response);
    });
  };

  if (typeof fs.realpath === 'function') {
    fs.realpath(filePath, (realError, realPath) => {
      if (realError) {
        sendJson(response, 404, { error: 'Recurso não encontrado.' }, request);
        return;
      }
      if (!realPath.startsWith(realRoot + path.sep)) {
        sendJson(response, 403, { error: 'Acesso negado.' }, request);
        return;
      }
      deliver(realPath);
    });
    return;
  }

  deliver(filePath);
}

/** Servidor HTTP principal: roteia API, proxy Lakehouse e arquivos estáticos. */
async function handleRequest(request, response) {
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('X-Frame-Options', 'SAMEORIGIN');
  response.setHeader('Referrer-Policy', 'same-origin');
  response.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
  response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  response.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  response.setHeader('Content-Security-Policy', CSP_POLICY);
  if (getAuthConfig().secureCookie) {
    response.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }

  const respondJson = (res, statusCode, payload, options) => sendJson(res, statusCode, payload, request, options);

  let url;
  try {
    if (request.url.length > 8192) { respondJson(response, 414, { error: 'URL muito longa.' }); return; }
    const host = new URL(`http://${request.headers.host || 'localhost'}`);
    if (host.pathname !== '/' || host.search || host.hash || host.username || host.password) throw new Error('Host inválido.');
    url = new URL(request.url, 'http://localhost');
    const decoded = decodeURIComponent(url.pathname);
    // Evita dotfiles e aliases de caminhos do Windows que contornariam a proteção por nome do HTML.
    if (/[\\:\0]/.test(decoded) || decoded.split('/').some(part => part.startsWith('.') || /[. ]$/.test(part))) {
      respondJson(response, 400, { error: 'Caminho inválido.' }); return;
    }
    url.pathname = decoded.replace(/\/{2,}/g, '/');
  }
  catch { respondJson(response, 400, { error: 'Caminho inválido.' }); return; }

  // Proxy autenticado e assinado (HMAC) para o backend Lakehouse (suporta JSON, XLSX e SSE)
  if (url.pathname.startsWith(`${LAKEHOUSE_PROXY_PREFIX}/`)) {
    try {
      const { proxyLakehouseRequest } = require('./backend/services/lakehouseProxyService');
      await proxyLakehouseRequest(request, response, url, respondJson);
    } catch (error) {
      console.error(`Falha no proxy Lakehouse ${url.pathname}:`, error.message);
      const statusCode = error.statusCode || 500;
      const message = statusCode < 500 ? error.message : 'Não foi possível consultar o serviço Lakehouse.';
      if (!response.headersSent) respondJson(response, statusCode, { error: message });
    }
    return;
  }

  if (url.pathname === '/api/lakehouse/access-token' || url.pathname === '/api/lakehouse/v1' || url.pathname.startsWith('/api/lakehouse/v1/')) {
    const { handleLakehouseReadApi } = require('./backend/services/lakehouseReadApi');
    await handleLakehouseReadApi(request, response, url, respondJson);
    return;
  }

  if (url.pathname.startsWith('/api/')) {
    try {
      if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
        assertSameOrigin(request);
        if (!url.pathname.startsWith('/api/auth/') && ['POST', 'PUT', 'PATCH'].includes(request.method)
          && !/^application\/json(?:\s*;|$)/i.test(String(request.headers['content-type'] || ''))) {
          respondJson(response, 415, { error: 'Envie o conteúdo como application/json.' }); return;
        }
        const maxContentLength = LARGE_BODY_ROUTE_PATTERN.test(url.pathname) ? 14 * 1024 * 1024 : 512 * 1024;
        if (Number(request.headers['content-length']) > maxContentLength) {
          respondJson(response, 413, { error: 'O conteúdo enviado ultrapassa o limite permitido.' }); return;
        }
        if (url.pathname.startsWith('/api/auth/') && !checkRateLimit(request, url.pathname)) {
          respondJson(response, 429, { error: 'Muitas requisições em sequência. Aguarde um instante.' }); return;
        }
      }
      if (url.pathname.startsWith('/api/auth/')) {
        const handled = await handleAuthRequest(request, response, url, respondJson);
        if (!handled) respondJson(response, 404, { error: 'Endpoint de autenticação não encontrado.' });
        return;
      }

      if (url.pathname !== '/api/health') {
        const user = await measureStage('session', () => authenticateRequest(request));
        if (!user) {
          respondJson(response, 401, { error: 'Sessão ausente ou expirada.' });
          return;
        }
        request.auth = user;

        if (url.pathname.startsWith('/api/settings/') && !user.admin) {
          respondJson(response, 403, { error: 'Somente administradores podem alterar cadastros.' });
          return;
        }
      }

      if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method) && !checkRateLimit(request, url.pathname)) {
        respondJson(response, 429, { error: 'Muitas requisições em sequência. Aguarde um instante.' }); return;
      }

      const canMutate = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)
        && !READ_ONLY_POST_ROUTES.has(url.pathname);
      const affectsKpis = canMutate && KPI_MUTATION_ROUTE.test(url.pathname);
      const affectsCatalogs = canMutate && CATALOG_MUTATION_ROUTE.test(url.pathname);
      const affectsFid = affectsKpis || (canMutate && FID_FINANCIAL_MUTATION_ROUTE.test(url.pathname));
      const invalidate = () => {
        if (affectsKpis) executiveCache.clear();
        if (affectsCatalogs) catalogCache?.clear();
        if (affectsFid) clearFidCaches?.();
      };
      invalidate();
      try {
        const handled = await handleApiRequest(request, response, url, respondJson);
        if (!handled) respondJson(response, 404, { error: 'Endpoint não encontrado.' });
      } finally {
        invalidate();
      }
    } catch (error) {
      console.error(`Falha na API ${url.pathname}:`, error.message);
      const statusCode = error.statusCode || 500;
      const message = statusCode < 500 ? error.message : 'Não foi possível consultar os dados do dashboard.';
      if (!response.headersSent) respondJson(response, statusCode, { error: message });
    }
    return;
  }

  if (!['GET', 'HEAD'].includes(request.method)) {
    respondJson(response, 405, { error: 'Método não permitido.' });
    return;
  }

  const lowerPathname = url.pathname.toLowerCase();
  if (lowerPathname === '/forced-outages.html' ||
      (lowerPathname === '/failure-analysis.html' && url.searchParams.get('view') === 'current-year')) {
    response.writeHead(302, { Location: '/failure-bank.html?view=current-year#events-title', 'Cache-Control': 'no-store' });
    response.end();
    return;
  }
  if (LAKEHOUSE_SPA_PAGES.has(lowerPathname) || lowerPathname.startsWith('/lakehouse/')) {
    response.setHeader('Content-Security-Policy', LAKEHOUSE_CSP_POLICY);
  }
  if (lowerPathname === '/js/fid-calendar-optimizer.worker.mjs') {
    response.setHeader('Content-Security-Policy', OPTIMIZER_WORKER_CSP);
  }

  if (isProtectedPage(url.pathname)) {
    try {
      const user = await measureStage('session', () => authenticateRequest(request));
      if (!user) {
        redirectToLogin(response, url);
        return;
      }
      const authTarget =
        lowerPathname === '/lakehouse' || lowerPathname === '/lakehouse/'
          ? '/lakehouse.html'
          : url.pathname;
      await measureStage('permissions', () => authorizePage(user, authTarget));
    } catch (error) {
      if (error.statusCode === 403) {
        response.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        response.end('<!doctype html><html lang="pt-BR"><meta charset="UTF-8"><title>Acesso negado</title><p>Você não possui permissão para acessar esta tela.</p><a href="/index.html">Voltar ao painel executivo</a></html>');
        return;
      }
      console.error('Falha ao validar a sessão:', error.message);
      redirectToLogin(response, url);
      return;
    }
  }

  serveStatic(url.pathname, response, request);
}

const server = http.createServer((request, response) => watchRequest(request, response, () => handleRequest(request, response)).catch(error => {
  console.error('Falha ao processar requisição:', error.code || error.name);
  if (!response.headersSent) sendJson(response, 500, { error: 'Não foi possível processar a requisição.' }, request);
  else response.destroy();
}));
server.headersTimeout = 15000;
server.requestTimeout = 60000;
server.keepAliveTimeout = 5000;
server.maxHeadersCount = 100;
server.maxRequestsPerSocket = 1000;
server.maxConnections = 500;

getAuthConfig();

server.listen(PORT, HOST, () => {
  console.log(`Dashboard disponível em http://localhost:${PORT}`);
  startPerformanceMetrics();
  const realtime = require('./backend/services/ugRealtimeService');
  realtime.startRealtimeUpdates();
  try {
    const { startAutoUpdate } = require('./backend/services/onsSyncService');
    startAutoUpdate();
  } catch (error) {
    console.error('Aviso ao iniciar agendamento ONS:', error.message);
  }
  try {
    const { startAutoUpdate: startSapAutoUpdate } = require('./backend/services/sapMaintenanceSyncService');
    startSapAutoUpdate();
  } catch (error) {
    console.error('Aviso ao iniciar agendamento SAP:', error.message);
  }
});

let shuttingDown = false;
async function gracefulShutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  try {
    require('./backend/services/fidCollabService').closeAll();
  } catch { /* ignore */ }
  try {
    require('./backend/services/sapMaintenanceSyncService').stopAutoUpdate();
  } catch { /* ignore */ }
  const realtime = require('./backend/services/ugRealtimeService');
  realtime.stopRealtimeUpdates();
  await Promise.race([
    realtime.flushRealtimeReadings().catch(() => {}),
    new Promise((resolve) => setTimeout(resolve, 4000))
  ]);
  server.close(() => {
    process.exit(signal === 'SIGTERM' || signal === 'SIGINT' ? 0 : 1);
  });
  setTimeout(() => process.exit(0), 1500).unref();
}
process.on('SIGINT', () => { void gracefulShutdown('SIGINT'); });
process.on('SIGTERM', () => { void gracefulShutdown('SIGTERM'); });
