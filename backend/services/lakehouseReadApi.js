'use strict';

const { createHash, randomBytes } = require('node:crypto');
const { authenticateRequest, assertSameOrigin } = require('../controllers/authController');
const { listActiveUhes } = require('../repositories/uheRepository');
const { allowedPlants, assertPermission, loadAuthorization } = require('./authorizationService');
const { revalidateSessionUser } = require('./authService');
const { signLakehouseContext } = require('./lakehouseProxyService');
const { clientAddress } = require('./requestRateLimiter');

const PREFIX = '/api/lakehouse/v1';
const TOKEN_PATH = '/api/lakehouse/access-token';
const WINDOW_MS = 60_000;
const TOKEN_MS = 8 * 60 * 60_000;
const MAX_TOKENS = 2000;
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const LIMITS = Object.freeze({
  per_user_per_minute: 30,
  per_ip_per_minute: 90,
  total_reads_per_minute: 120,
  total_attempts_per_minute: 300,
  concurrent_requests: 2
});

function createLakehouseReadApi({
  authenticate = authenticateRequest, revalidate = revalidateSessionUser,
  authorization = loadAuthorization, listUhes = listActiveUhes, fetchUpstream = globalThis.fetch,
  now = Date.now
} = {}) {
  const tokensByHash = new Map();
  const tokensByUser = new Map();
  const rates = new Map();
  let active = 0;

  function removeToken(token) {
    tokensByHash.delete(token.hash);
    if (tokensByUser.get(token.userId) === token) tokensByUser.delete(token.userId);
  }

  function currentToken(token) {
    if (token && token.expiresAt <= now()) {
      removeToken(token);
      return null;
    }
    return token || null;
  }

  function consume(key, limit) {
    const time = now();
    let window = rates.get(key);
    if (!window || window.until <= time) {
      if (rates.size >= 2000) {
        for (const [name, item] of rates) if (item.until <= time) rates.delete(name);
        if (!rates.has(key) && rates.size >= 2000) return { remaining: 0, retry: 60 };
      }
      window = { until: time + WINDOW_MS, count: 0 };
      rates.set(key, window);
    }
    const retry = Math.max(1, Math.ceil((window.until - time) / 1000));
    if (window.count >= limit) return { remaining: 0, retry };
    window.count += 1;
    return { remaining: limit - window.count, reset: retry };
  }

  async function manageToken(request, response, url, send) {
    if (!['GET', 'POST', 'DELETE'].includes(request.method)) {
      response.setHeader('Allow', 'GET, POST, DELETE');
      return send(405, { error: 'Método não permitido.' });
    }
    if (url.search || request.headers['transfer-encoding'] || Number(request.headers['content-length'] || 0) !== 0) {
      return send(400, { error: 'Não envie parâmetros nem corpo nesta rota.' });
    }
    if (request.method !== 'GET') {
      assertSameOrigin(request);
      if (request.headers['content-type'] !== 'application/json') return send(415, { error: 'Use Content-Type: application/json.' });
    }
    const user = await authenticate(request, { includeSession: true });
    if (!user?.sessionId || !Number.isFinite(user.sessionExpiresAt)) return send(401, { error: 'Entre com sua conta corporativa.' });
    const token = currentToken(tokensByUser.get(user.id));
    if (request.method === 'DELETE') {
      if (token) removeToken(token);
      return send(200, { active: false });
    }
    assertPermission(await authorization(user), 'ENGENHARIA', 'LAKEHOUSE_DADOS', null, 'LAKEHOUSE');
    if (request.method === 'GET') {
      return send(200, { limits: LIMITS, active: Boolean(token), expires_at: token ? new Date(token.expiresAt).toISOString() : null });
    }
    const expiresAt = Math.min(user.sessionExpiresAt, now() + TOKEN_MS);
    if (expiresAt <= now()) return send(401, { error: 'A sessão expirou. Entre novamente.' });
    if (token) removeToken(token);
    if (tokensByHash.size >= MAX_TOKENS) {
      for (const item of tokensByHash.values()) currentToken(item);
      if (tokensByHash.size >= MAX_TOKENS) {
        response.setHeader('Retry-After', '60');
        return send(503, { error: 'Emissão de chaves temporariamente indisponível.' });
      }
    }
    const value = randomBytes(32).toString('base64url');
    const entry = { hash: digest(value), userId: user.id, sessionId: user.sessionId, expiresAt };
    tokensByHash.set(entry.hash, entry);
    tokensByUser.set(entry.userId, entry);
    return send(201, { token: value, token_type: 'Bearer', expires_at: new Date(expiresAt).toISOString() });
  }

  return async (request, response, url, sendJson) => {
    const send = (code, payload) => sendJson(response, code, payload);
    const rejectRate = quota => {
      response.setHeader('Retry-After', String(quota.retry));
      return send(429, { error: 'Limite de requisições atingido. Aguarde antes de repetir.' });
    };
    response.setHeader('Cache-Control', 'no-store');
    if (!request.socket?.encrypted && !LOOPBACK.has(request.socket?.remoteAddress)) {
      return send(403, { error: 'Acesse pelo endereço HTTPS da aplicação.' });
    }
    const total = consume('attempts', LIMITS.total_attempts_per_minute);
    if (total.retry) return rejectRate(total);
    const origin = consume('ip:' + clientAddress(request), LIMITS.per_ip_per_minute);
    if (origin.retry) return rejectRate(origin);

    const management = url.pathname === TOKEN_PATH;
    let token;
    let route;
    if (!management) {
      if (request.method !== 'GET') {
        response.setHeader('Allow', 'GET');
        return send(405, { error: 'A API de dados aceita somente GET.' });
      }
      route = parseReadRequest(url);
      if (!route) return send(400, { error: 'Consulta inválida. Verifique o endpoint e os parâmetros.' });
      if (request.headers['transfer-encoding'] || Number(request.headers['content-length'] || 0) !== 0) {
        return send(400, { error: 'Consultas GET não aceitam corpo.' });
      }
      const bearer = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(String(request.headers.authorization || ''));
      token = bearer && currentToken(tokensByHash.get(digest(bearer[1])));
      if (!token) {
        response.setHeader('WWW-Authenticate', 'Bearer realm="Lakehouse"');
        return send(401, { error: 'Chave Bearer ausente, expirada ou revogada.' });
      }

      const quota = consume('user:' + token.userId, LIMITS.per_user_per_minute);
      response.setHeader('RateLimit-Limit', String(LIMITS.per_user_per_minute));
      response.setHeader('RateLimit-Remaining', String(quota.remaining));
      response.setHeader('RateLimit-Reset', String(quota.reset ?? quota.retry));
      if (quota.retry) return rejectRate(quota);
      const reads = consume('reads', LIMITS.total_reads_per_minute);
      if (reads.retry) return rejectRate(reads);
    }

    if (active >= LIMITS.concurrent_requests) {
      response.setHeader('Retry-After', '2');
      return send(503, { error: 'API ocupada. Tente novamente em alguns segundos.' });
    }
    active += 1;
    try {
      if (management) return await manageToken(request, response, url, send);
      const user = await revalidate(token.userId, token.sessionId);
      if (!user || currentToken(tokensByHash.get(token.hash)) !== token) {
        response.setHeader('WWW-Authenticate', 'Bearer realm="Lakehouse"');
        return send(401, { error: 'Chave ou sessão de origem inválida.' });
      }
      const access = await authorization(user);
      assertPermission(access, 'ENGENHARIA', 'LAKEHOUSE_DADOS', null, 'LAKEHOUSE');
      const scopedIds = allowedPlants(access, 'ENGENHARIA', 'LAKEHOUSE_DADOS', 'LAKEHOUSE');
      const readPlantIds = resolvePlantScope(await listUhes(), scopedIds);
      const secret = String(process.env.LAKEHOUSE_PROXY_SECRET || '').trim();
      if (secret.length < 16) {
        response.setHeader('Retry-After', '2');
        return send(503, { error: 'Integração Lakehouse indisponível.' });
      }
      const base = process.env.LAKEHOUSE_API_URL || 'http://127.0.0.1:4000';
      const target = new URL('/internal/read-v1/' + route, base);
      const signed = signLakehouseContext({ ...user, admin: false }, {
        role: 'VIEWER', permissions: ['API_LEITURA:CONSULTAR'], allowedPlantIds: [], readPlantIds
      }, secret);
      const upstream = await fetchUpstream(target, {
        redirect: 'error', signal: AbortSignal.timeout(5000),
        headers: { 'x-ctg-auth-context': signed.encoded, 'x-ctg-auth-signature': signed.signature }
      });
      if (upstream.status === 503) {
        response.setHeader('Retry-After', '2');
        return send(503, { error: 'Serviço Lakehouse temporariamente indisponível.' });
      }
      if (!upstream.ok) return send(502, { error: 'Não foi possível consultar o Lakehouse.' });
      return send(200, await upstream.json());
    } catch (error) {
      if (error.statusCode === 403) return send(403, { error: 'Permissão Lakehouse & Dados necessária.' });
      if (error.name === 'TimeoutError' || error.name === 'AbortError') {
        response.setHeader('Retry-After', '2');
        return send(503, { error: 'Tempo limite excedido ao consultar o Lakehouse.' });
      }
      console.error('Falha na API de leitura do Lakehouse:', error.code || error.name);
      response.setHeader('Retry-After', '2');
      return send(503, { error: 'API de leitura temporariamente indisponível.' });
    } finally {
      active -= 1;
    }
  };
}

function digest(value) {
  return createHash('sha256').update(value).digest('base64url');
}

function resolvePlantScope(uhes, allowedIds) {
  const scope = allowedIds === null ? null : new Set(allowedIds.map(String));
  const grouped = new Map();
  for (const uhe of uhes) {
    const prefix = String(uhe.prefix || '').trim().toUpperCase();
    if (!/^[A-Z0-9_-]{1,50}$/.test(prefix)) continue;
    const ids = grouped.get(prefix) || new Set();
    ids.add(String(uhe.id));
    grouped.set(prefix, ids);
  }
  return [...grouped].filter(([, ids]) => ids.size === 1 && (!scope || scope.has([...ids][0])))
    .map(([prefix]) => prefix);
}

function parseReadRequest(url) {
  const endpoint = url.pathname.slice(PREFIX.length + 1);
  const params = url.searchParams;
  const accepted = {
    plants: ['limit', 'after'],
    tags: ['limit', 'after', 'plant_id'],
    latest: ['tag_id']
  };
  if (!Object.hasOwn(accepted, endpoint)) return null;
  if ([...params.keys()].some(key => !accepted[endpoint].includes(key) || params.getAll(key).length !== 1)) return null;
  const normalized = new URLSearchParams();
  if (endpoint === 'latest') {
    const tagId = params.get('tag_id');
    if (!isTagId(tagId)) return null;
    normalized.set('tag_id', tagId);
  } else {
    const limit = params.get('limit') ?? '25';
    if (!/^[1-9]\d?$|^100$/.test(limit)) return null;
    normalized.set('limit', limit);
    const after = params.get('after');
    const plant = params.get('plant_id');
    if (after !== null && !(endpoint === 'plants' ? /^[A-Z0-9_-]{1,50}$/.test(after) : isTagId(after))) return null;
    if (plant !== null && !/^[A-Z0-9_-]{1,50}$/.test(plant)) return null;
    if (after !== null) normalized.set('after', after);
    if (plant !== null) normalized.set('plant_id', plant);
  }
  return endpoint + '?' + normalized;
}

function isTagId(value) {
  return typeof value === 'string' && value.length >= 1 && value.length <= 100 && !/[\u0000-\u001f\u007f]/.test(value);
}

module.exports = { createLakehouseReadApi, resolvePlantScope, handleLakehouseReadApi: createLakehouseReadApi() };
