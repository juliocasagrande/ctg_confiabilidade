const http = require('node:http');
const https = require('node:https');
const crypto = require('node:crypto');
const { authenticateRequest, assertSameOrigin } = require('../controllers/authController');
const { loadAuthorization, can, allowedPlants } = require('./authorizationService');

const PROXY_PREFIX = '/lakehouse-api';
const CONTEXT_TTL_MS = 120_000;
const MAX_DEFAULT_BODY_BYTES = 1 * 1024 * 1024;
const MAX_IMPORT_BODY_BYTES = 20 * 1024 * 1024;
const LARGE_UPLOAD_PATTERN = /^\/api\/lakehouse\/catalog\/import-xlsx$/i;

function getLakehouseProxyConfig() {
  const apiUrl = String(process.env.LAKEHOUSE_API_URL || 'http://127.0.0.1:4000').trim().replace(/\/+$/, '');
  const proxySecret = String(process.env.LAKEHOUSE_PROXY_SECRET || '').trim();
  return { apiUrl, proxySecret };
}

/**
 * Converte as concessões RBAC de ctg_confiabilidade (aplicação ENGENHARIA, módulo LAKEHOUSE)
 * para o perfil hierárquico e permissões granulares do backend Lakehouse.
 */
function resolveLakehouseAccess(user, access) {
  if (access?.admin || user?.admin) {
    return {
      authorized: true,
      role: 'SUPERADMIN',
      permissions: [
        'GERAL:VISUALIZAR',
        'GERAL:SAUDE_PI_MDM',
        'GERAL:GERENCIAR_CATALOGO',
        'LAKEHOUSE_DADOS:VISUALIZAR',
        'LAKEHOUSE_DADOS:ADMINISTRAR_LAKEHOUSE'
      ],
      allowedPlantIds: null
    };
  }

  const canViewGeneral = can(access, 'ENGENHARIA', 'VISUALIZAR', null, 'LAKEHOUSE');
  const canViewHealth = can(access, 'ENGENHARIA', 'SAUDE_PI_MDM', null, 'LAKEHOUSE');
  const canManageCatalog = can(access, 'ENGENHARIA', 'GERENCIAR_CATALOGO', null, 'LAKEHOUSE');
  const canViewData = can(access, 'ENGENHARIA', 'LAKEHOUSE_DADOS', null, 'LAKEHOUSE');
  const canAdminData = can(access, 'ENGENHARIA', 'ADMINISTRAR_LAKEHOUSE', null, 'LAKEHOUSE');

  if (!canViewGeneral && !canViewData && !canAdminData) {
    return { authorized: false, role: null, permissions: [], allowedPlantIds: [] };
  }

  const permissions = [];
  if (canViewGeneral) permissions.push('GERAL:VISUALIZAR');
  if (canViewHealth) permissions.push('GERAL:SAUDE_PI_MDM');
  if (canManageCatalog) permissions.push('GERAL:GERENCIAR_CATALOGO');
  if (canViewData) permissions.push('LAKEHOUSE_DADOS:VISUALIZAR');
  if (canAdminData) permissions.push('LAKEHOUSE_DADOS:ADMINISTRAR_LAKEHOUSE');

  let role = 'VIEWER';
  if (canAdminData || canViewData) {
    role = 'SUPERADMIN';
  } else if (canManageCatalog) {
    role = 'ADMIN';
  }

  const plants = allowedPlants(access, 'ENGENHARIA', 'VISUALIZAR', 'LAKEHOUSE');
  return {
    authorized: true,
    role,
    permissions,
    allowedPlantIds: plants
  };
}

/** Assina o payload de identidade + permissões com HMAC-SHA256 de vida curta. */
function signLakehouseContext(user, resolved, secret) {
  const now = Date.now();
  const payload = {
    user_id: Number(user.id),
    username: String(user.email || `ctg_${user.id}`),
    full_name: String(user.name || user.email || 'Usuário CTG'),
    email: String(user.email || ''),
    role: resolved.role,
    ctg_admin: Boolean(user.admin),
    permissions: resolved.permissions,
    allowed_plant_ids: resolved.allowedPlantIds,
    read_plant_ids: resolved.readPlantIds,
    iat: now,
    exp: now + CONTEXT_TTL_MS
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = crypto
    .createHmac('sha256', secret)
    .update(encoded)
    .digest('base64url');
  return { encoded, signature };
}

/**
 * Proxy autenticado entre ctg_confiabilidade (/lakehouse-api/*) e Lakehouse Backend (/api/*).
 * Suporta respostas JSON, binárias (.xlsx) e streams SSE sem bufferização (/api/telemetry/stream).
 */
async function proxyLakehouseRequest(request, response, url, sendJson) {
  const { apiUrl, proxySecret } = getLakehouseProxyConfig();
  if (!proxySecret || proxySecret.length < 16) {
    sendJson(response, 503, {
      error: 'Integração Lakehouse não configurada (defina LAKEHOUSE_PROXY_SECRET no .env).'
    });
    return;
  }

  const upstreamPath = url.pathname.slice(PROXY_PREFIX.length) || '/';
  if (!upstreamPath.startsWith('/api/')) {
    sendJson(response, 404, { error: 'Endpoint Lakehouse inválido.' });
    return;
  }

  if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
    assertSameOrigin(request);
    const maxBytes = LARGE_UPLOAD_PATTERN.test(upstreamPath)
      ? MAX_IMPORT_BODY_BYTES
      : MAX_DEFAULT_BODY_BYTES;
    if (Number(request.headers['content-length']) > maxBytes) {
      sendJson(response, 413, { error: 'O conteúdo enviado ultrapassa o limite permitido.' });
      return;
    }
  }

  const user = await authenticateRequest(request);
  if (!user) {
    sendJson(response, 401, { error: 'Sessão ausente ou expirada.' });
    return;
  }

  const access = await loadAuthorization(user);
  const resolved = resolveLakehouseAccess(user, access);
  if (!resolved.authorized) {
    sendJson(response, 403, { error: 'Você não possui permissão para acessar a aplicação Lakehouse.' });
    return;
  }

  const { encoded, signature } = signLakehouseContext(user, resolved, proxySecret);
  const targetUrl = new URL(`${upstreamPath}${url.search}`, `${apiUrl}/`);
  const isSse =
    request.method === 'GET'
    && (upstreamPath.endsWith('/telemetry/stream') || upstreamPath.endsWith('/telemetry/live'));

  const forwardHeaders = {
    'x-ctg-auth-context': encoded,
    'x-ctg-auth-signature': signature,
    'x-forwarded-for': String(request.socket?.remoteAddress || '127.0.0.1'),
    'x-forwarded-host': String(request.headers.host || 'localhost'),
    accept: String(request.headers.accept || (isSse ? 'text/event-stream' : 'application/json'))
  };
  if (request.headers['content-type']) {
    forwardHeaders['content-type'] = request.headers['content-type'];
  }
  if (request.headers['content-length']) {
    forwardHeaders['content-length'] = request.headers['content-length'];
  }
  if (!isSse && request.headers['accept-encoding']) {
    forwardHeaders['accept-encoding'] = request.headers['accept-encoding'];
  }

  const transport = targetUrl.protocol === 'https:' ? https : http;

  await new Promise((resolve) => {
    const upstreamReq = transport.request(
      targetUrl,
      {
        method: request.method,
        headers: forwardHeaders,
        timeout: isSse ? 0 : 60_000
      },
      (upstreamRes) => {
        const resHeaders = { ...upstreamRes.headers };
        delete resHeaders['set-cookie'];
        delete resHeaders['x-powered-by'];

        if (isSse) {
          resHeaders['cache-control'] = 'no-cache, no-transform';
          resHeaders['x-accel-buffering'] = 'no';
          delete resHeaders['content-length'];
        }

        response.writeHead(upstreamRes.statusCode || 502, resHeaders);
        upstreamRes.pipe(response);
        upstreamRes.on('end', resolve);
        upstreamRes.on('error', () => {
          if (!response.destroyed) response.destroy();
          resolve();
        });
      }
    );

    upstreamReq.on('timeout', () => {
      upstreamReq.destroy(new Error('Tempo limite excedido ao consultar o serviço Lakehouse.'));
    });

    upstreamReq.on('error', (error) => {
      console.error(`Falha no proxy Lakehouse (${upstreamPath}):`, error.message);
      if (!response.headersSent) {
        sendJson(response, 502, { error: 'Serviço Lakehouse temporariamente indisponível.' });
      } else if (!response.destroyed) {
        response.destroy();
      }
      resolve();
    });

    response.on('close', () => {
      if (!response.writableEnded && !upstreamReq.destroyed) {
        upstreamReq.destroy();
      }
    });

    if (['GET', 'HEAD'].includes(request.method)) {
      upstreamReq.end();
    } else {
      request.pipe(upstreamReq);
    }
  });
}

module.exports = {
  PROXY_PREFIX,
  resolveLakehouseAccess,
  signLakehouseContext,
  proxyLakehouseRequest
};
