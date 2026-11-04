const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');
require('dotenv').config({ path: path.join(__dirname, '.env'), quiet: true });
const { handleApiRequest } = require('./backend/controllers/dashboardController');
const { handleAuthRequest, authenticateRequest } = require('./backend/controllers/authController');
const { getAuthConfig } = require('./backend/config/auth');
const { authorizePage } = require('./backend/services/authorizationService');

const PORT = Number(process.env.ENG_PORT || process.env.PORT) || 3000;
const HOST = String(process.env.HOST || '0.0.0.0');
const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

/** Envia uma resposta JSON padronizada. */
function sendJson(response, statusCode, payload) {
  response.writeHead(statusCode, {
    'Content-Type': MIME_TYPES['.json'],
    'Cache-Control': 'no-store'
  });
  response.end(JSON.stringify(payload));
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

/** Identifica somente os documentos HTML que exigem uma sessão autenticada. */
function isProtectedPage(pathname) {
  pathname = pathname.toLowerCase();
  if (pathname === '/risks.html') return true;
  return ['/', '/index.html', '/uhe.html', '/UG.html', '/ug.html', '/settings.html', '/planning.html', '/availability.html', '/forced-outages.html', '/forecast.html'].includes(pathname);
}

/** Resolve e entrega arquivos públicos, impedindo acesso fora de /public. */
function serveStatic(requestPath, response) {
  const normalizedPath = requestPath === '/' ? '/index.html' : requestPath;
  const filePath = path.resolve(PUBLIC_DIR, `.${normalizedPath}`);

  if (!filePath.startsWith(PUBLIC_DIR + path.sep)) {
    sendJson(response, 403, { error: 'Acesso negado.' });
    return;
  }

  fs.stat(filePath, (statError, stats) => {
    if (statError || !stats.isFile()) {
      sendJson(response, 404, { error: 'Recurso não encontrado.' });
      return;
    }

    const extension = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[extension] || 'application/octet-stream';
    const cacheControl = ['.html', '.css', '.js', '.mjs'].includes(extension)
      ? 'no-cache'
      : 'public, max-age=3600';
    response.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': cacheControl
    });
    fs.createReadStream(filePath).pipe(response);
  });
}

/** Servidor HTTP principal: roteia API e arquivos estáticos. */
const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, `http://${request.headers.host || 'localhost'}`);
  try {
    const decoded = decodeURIComponent(url.pathname);
    // Evita aliases de caminhos do Windows que contornariam a proteção por nome do HTML.
    if (/[\\:\0]/.test(decoded) || decoded.split('/').some(part => /[. ]$/.test(part))) {
      sendJson(response,400,{error:'Caminho inválido.'}); return;
    }
    url.pathname = decoded.replace(/\/{2,}/g,'/');
  }
  catch { sendJson(response,400,{error:'Caminho inválido.'}); return; }

  if (url.pathname.startsWith('/api/')) {
    try {
      if (url.pathname.startsWith('/api/auth/')) {
        const handled = await handleAuthRequest(request, response, url, sendJson);
        if (!handled) sendJson(response, 404, { error: 'Endpoint de autenticação não encontrado.' });
        return;
      }

      if (url.pathname !== '/api/health') {
        const user = await authenticateRequest(request);
        if (!user) {
          sendJson(response, 401, { error: 'Sessão ausente ou expirada.' });
          return;
        }
        request.auth = user;

        if (url.pathname.startsWith('/api/settings/') && !user.admin) {
          sendJson(response, 403, { error: 'Somente administradores podem alterar cadastros.' });
          return;
        }
      }

      const handled = await handleApiRequest(request, response, url, sendJson);
      if (!handled) sendJson(response, 404, { error: 'Endpoint não encontrado.' });
    } catch (error) {
      console.error(`Falha na API ${url.pathname}:`, error.message);
      const statusCode = error.statusCode || 500;
      const message = statusCode < 500 ? error.message : 'Não foi possível consultar os dados do dashboard.';
      if (!response.headersSent) sendJson(response, statusCode, { error: message });
    }
    return;
  }

  if (request.method !== 'GET') {
    sendJson(response, 405, { error: 'Método não permitido.' });
    return;
  }

  if (isProtectedPage(url.pathname)) {
    try {
      const user = await authenticateRequest(request);
      if (!user) {
        redirectToLogin(response, url);
        return;
      }
      await authorizePage(user, url.pathname);
    } catch (error) {
      if (error.statusCode===403) {
        response.writeHead(403,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
        response.end('<!doctype html><html lang="pt-BR"><meta charset="UTF-8"><title>Acesso negado</title><p>Você não possui permissão para acessar esta tela.</p><a href="/index.html">Voltar ao painel executivo</a></html>');
        return;
      }
      console.error('Falha ao validar a sessão:', error.message);
      redirectToLogin(response, url);
      return;
    }
  }

  serveStatic(url.pathname, response);
});

getAuthConfig();

server.listen(PORT, HOST, () => {
  console.log(`Dashboard disponível em http://localhost:${PORT}`);
});
