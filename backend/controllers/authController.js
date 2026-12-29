const { getAuthConfig } = require('../config/auth');
const { getConfiguredEmployeePhoto } = require('../repositories/employeeSettingsRepository');
const { loadAuthorization, loadSagerAuthorization } = require('../services/authorizationService');
const {
  authenticateAzureUser,
  createSessionToken,
  verifySessionToken,
  revokeSessionToken
} = require('../services/authService');

const MAX_AUTH_BODY_BYTES = 24 * 1024;
const LOOPBACK_ADDRESSES = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/** Lê cookies sem depender de middleware externo. */
function parseCookies(request) {
  return String(request.headers.cookie || '').split(';').reduce((cookies, part) => {
    const separator = part.indexOf('=');
    if (separator < 1) return cookies;
    const name = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    try { cookies[name] = decodeURIComponent(value); } catch { cookies[name] = ''; }
    return cookies;
  }, Object.create(null));
}

/** Serializa o cookie de sessão com flags seguras para navegador. */
function sessionCookie(value, maxAgeSeconds) {
  const config = getAuthConfig();
  const parts = [
    `${config.sessionCookieName}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`
  ];
  if (config.secureCookie) parts.push('Secure');
  return parts.join('; ');
}

/** Lê o pequeno JSON enviado após o redirect Azure. */
async function readAuthBody(request) {
  if (!String(request.headers['content-type'] || '').toLowerCase().startsWith('application/json')) {
    const error = new Error('O login deve ser enviado como JSON.');
    error.statusCode = 415;
    throw error;
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_AUTH_BODY_BYTES) {
      const error = new Error('A autenticação enviada excede o limite permitido.');
      error.statusCode = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Objeto JSON obrigatório.');
    return body;
  }
  catch {
    const error = new Error('JSON de autenticação inválido.');
    error.statusCode = 400;
    throw error;
  }
}

/** Rejeita POSTs originados por outro site ou outra origem same-site antes de processar mutações. */
function assertSameOrigin(request) {
  const fetchSite = String(request.headers['sec-fetch-site'] || '').trim().toLowerCase();
  if (fetchSite && fetchSite !== 'same-origin') {
    const error = new Error('Origem da requisição não autorizada.');
    error.statusCode = 403;
    throw error;
  }
  const origin = request.headers.origin;
  const referer = request.headers.referer;
  if (!origin && !referer) return;
  const config = getAuthConfig();
  const expectedOrigin = config.expectedOrigin || new URL(config.redirectUri).origin;
  if (origin) {
    if (origin !== expectedOrigin) {
      const error = new Error('Origem da requisição não autorizada.');
      error.statusCode = 403;
      throw error;
    }
    return;
  }
  let refererOrigin = '';
  try { refererOrigin = new URL(referer).origin; } catch { refererOrigin = ''; }
  if (refererOrigin !== expectedOrigin) {
    const error = new Error('Origem da requisição não autorizada.');
    error.statusCode = 403;
    throw error;
  }
}

/** Recupera e revalida o usuário associado ao cookie recebido. */
async function authenticateRequest(request, { includeSession = false } = {}) {
  if (
    !includeSession && process.env.NODE_ENV === 'development'
    && process.env.DEV_AUTH_BYPASS === 'true'
  ) {
    const remoteAddress = String(request.socket?.remoteAddress || '127.0.0.1');
    if (LOOPBACK_ADDRESSES.has(remoteAddress)) {
      return {
        id: '1',
        name: 'Desenvolvedor local',
        email: 'dev@localhost',
        admin: true
      };
    }
  }
  const config = getAuthConfig();
  return verifySessionToken(parseCookies(request)[config.sessionCookieName], { includeSession });
}

/** Atende configuração pública, login Azure, consulta de sessão e logout local. */
async function handleAuthRequest(request, response, url, sendJson) {
  if (url.pathname === '/api/auth/photo' && request.method === 'GET') {
    const user = await authenticateRequest(request);
    if (!user) {
      sendJson(response, 401, { error: 'Sessão ausente ou expirada.' });
      return true;
    }
    const photo = await getConfiguredEmployeePhoto(user.id);
    if (typeof response.setHeader === 'function' && typeof response.writeHead === 'function') {
      const tagSource = `${user.id}:${photo?.dataUrl ? photo.dataUrl.length : 0}:${photo?.dataUrl ? photo.dataUrl.slice(-16) : ''}`;
      const etag = `W/"photo-${tagSource}"`;
      response.setHeader('ETag', etag);
      const validators = String(request.headers['if-none-match'] || '').split(',').map(v => v.trim());
      if (validators.includes(etag)) {
        response.writeHead(304, { 'Cache-Control': 'private, max-age=300' });
        response.end();
        return true;
      }
      const payload = JSON.stringify(photo);
      response.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'private, max-age=300'
      });
      response.end(payload);
      return true;
    }
    sendJson(response, 200, photo);
    return true;
  }

  if (url.pathname === '/api/auth/config' && request.method === 'GET') {
    const config = getAuthConfig();
    sendJson(response, 200, {
      clientId: config.clientId,
      tenantId: config.tenantId,
      authority: config.authority,
      redirectUri: config.redirectUri,
      scopes: ['openid', 'profile', 'email']
    });
    return true;
  }

  if (url.pathname === '/api/auth/session' && request.method === 'GET') {
    const user = await authenticateRequest(request);
    if (user) {
      const access = typeof loadSagerAuthorization === 'function'
        ? await loadSagerAuthorization(user)
        : await loadAuthorization(user);
      user.access = {
        admin: access.admin,
        lakehouseOwner: access.lakehouseOwner,
        permissions: access.permissions,
        sagerPlantIds: Array.isArray(access.sagerPlantIds) ? access.sagerPlantIds : []
      };
    }
    sendJson(response, 200, { authenticated: Boolean(user), user });
    return true;
  }

  if (url.pathname === '/api/auth/azure-login' && request.method === 'POST') {
    assertSameOrigin(request);
    const { idToken } = await readAuthBody(request);
    const user = await authenticateAzureUser(idToken);
    const token = await createSessionToken(user);
    const maxAge = getAuthConfig().sessionDurationHours * 60 * 60;
    response.setHeader('Set-Cookie', sessionCookie(token, maxAge));
    sendJson(response, 200, { authenticated: true, user });
    return true;
  }

  if (url.pathname === '/api/auth/logout' && request.method === 'POST') {
    assertSameOrigin(request);
    const contentType = String(request.headers['content-type'] || '').trim();
    if (contentType && !/^application\/json(?:\s*;|$)/i.test(contentType)) {
      sendJson(response, 415, { error: 'Envie o logout como application/json.' });
      return true;
    }
    const config = getAuthConfig();
    const token = parseCookies(request)[config.sessionCookieName];
    if (token && typeof revokeSessionToken === 'function') {
      await revokeSessionToken(token);
    }
    response.setHeader('Set-Cookie', sessionCookie('', 0));
    sendJson(response, 200, { authenticated: false });
    return true;
  }

  return false;
}

module.exports = { handleAuthRequest, authenticateRequest, assertSameOrigin };

