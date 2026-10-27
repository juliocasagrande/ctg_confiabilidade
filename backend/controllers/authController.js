const { getAuthConfig } = require('../config/auth');
const { getConfiguredEmployeePhoto } = require('../repositories/employeeSettingsRepository');
const { loadAuthorization } = require('../services/authorizationService');
const {
  authenticateAzureUser,
  createSessionToken,
  verifySessionToken
} = require('../services/authService');

const MAX_AUTH_BODY_BYTES = 24 * 1024;

/** Lê cookies sem depender de middleware externo. */
function parseCookies(request) {
  return String(request.headers.cookie || '').split(';').reduce((cookies, part) => {
    const separator = part.indexOf('=');
    if (separator < 1) return cookies;
    const name = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    try { cookies[name] = decodeURIComponent(value); } catch { cookies[name] = ''; }
    return cookies;
  }, {});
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
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch {
    const error = new Error('JSON de autenticação inválido.');
    error.statusCode = 400;
    throw error;
  }
}

/** Rejeita POSTs originados por outro site antes de processar credenciais ou logout. */
function assertSameOrigin(request) {
  if (request.headers['sec-fetch-site'] === 'cross-site') {
    const error = new Error('Origem da requisição não autorizada.');
    error.statusCode = 403;
    throw error;
  }
  const origin = request.headers.origin;
  if (!origin) return;
  const expectedOrigin = new URL(getAuthConfig().redirectUri).origin;
  if (origin !== expectedOrigin) {
    const error = new Error('Origem da requisição não autorizada.');
    error.statusCode = 403;
    throw error;
  }
}

/** Recupera e revalida o usuário associado ao cookie recebido. */
async function authenticateRequest(request) {
  if (
    process.env.NODE_ENV === 'development'
    && process.env.DEV_AUTH_BYPASS === 'true'
  ) {
    return {
      id: '1',
      name: 'Desenvolvedor local',
      email: 'dev@localhost',
      admin: true
    };
  }
  const config = getAuthConfig();
  return verifySessionToken(parseCookies(request)[config.sessionCookieName]);
}

/** Atende configuração pública, login Azure, consulta de sessão e logout local. */
async function handleAuthRequest(request, response, url, sendJson) {
  if (url.pathname === '/api/auth/photo' && request.method === 'GET') {
    const user = await authenticateRequest(request);
    if (!user) {
      sendJson(response, 401, { error: 'Sessão ausente ou expirada.' });
      return true;
    }
    sendJson(response, 200, await getConfiguredEmployeePhoto(user.id));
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
    if (user) user.access = await loadAuthorization(user);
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
    response.setHeader('Set-Cookie', sessionCookie('', 0));
    sendJson(response, 200, { authenticated: false });
    return true;
  }

  return false;
}

module.exports = { handleAuthRequest, authenticateRequest };

