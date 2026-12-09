import { NextFunction, Request, Response } from 'express';
import {
  AuthUser,
  getAuthConfig,
  UserRole,
  verifyActiveUserSession,
  verifyCtgProxyContext,
  verifyToken,
} from '../services/auth.service';

export interface AuthenticatedRequest extends Request {
  user?: AuthUser;
  authTokenExp?: number;
}

export function parseCookieToken(cookieHeader: string | undefined): string | undefined {
  if (!cookieHeader) return undefined;
  for (const part of cookieHeader.split(';')) {
    const [k, ...rest] = part.trim().split('=');
    if (k === 'lakehouse_token' && rest.length > 0) {
      try {
        return decodeURIComponent(rest.join('='));
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

function isSseStreamRequest(req: Request): boolean {
  const path = req.originalUrl.split('?')[0] || req.path;
  return (
    req.method === 'GET' &&
    (path.endsWith('/telemetry/stream') || path.endsWith('/telemetry/live'))
  );
}

export function extractRawAuthToken(req: Request): string | undefined {
  const authHeader = req.headers.authorization;
  if (authHeader?.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  const cookieToken = parseCookieToken(req.headers.cookie);
  if (cookieToken) return cookieToken;

  // Query string ?token= aceito exclusivamente para EventSource SSE cross-origin (que não envia header Authorization)
  if (isSseStreamRequest(req) && typeof req.query.token === 'string' && req.query.token.trim()) {
    return req.query.token.trim();
  }
  return undefined;
}

export async function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const authConfig = getAuthConfig();

  // 1. Modo embarcado na aplicação ctg_confiabilidade (proxy confiável assinado com HMAC-SHA256)
  const ctgContextHeader = req.headers['x-ctg-auth-context'];
  const ctgSigHeader = req.headers['x-ctg-auth-signature'];
  const encodedContext = Array.isArray(ctgContextHeader) ? ctgContextHeader[0] : ctgContextHeader;
  const signature = Array.isArray(ctgSigHeader) ? ctgSigHeader[0] : ctgSigHeader;

  if (authConfig.ctg_proxy_enabled && (encodedContext || signature)) {
    const ctgUser = verifyCtgProxyContext(encodedContext, signature);
    if (!ctgUser || ctgUser.read_plant_ids !== undefined) {
      return res.status(401).json({ error: 'Contexto de autenticação CTG inválido ou expirado' });
    }
    req.user = ctgUser;
    return next();
  }

  if (authConfig.auth_mode === 'CTG_PROXY') {
    return res
      .status(401)
      .json({ error: 'Autenticação corporativa via CTG Confiabilidade necessária' });
  }

  // 2. Fallback standalone (LOCAL / HYBRID)
  const rawToken = extractRawAuthToken(req);

  if (!rawToken) {
    return res.status(401).json({ error: 'Autenticação necessária' });
  }

  const decoded = verifyToken(rawToken);
  if (!decoded) {
    return res.status(401).json({ error: 'Sessão inválida ou expirada' });
  }

  try {
    const activeUser = await verifyActiveUserSession(decoded);
    if (!activeUser) {
      return res.status(401).json({ error: 'Sessão inválida, revogada ou usuário desativado' });
    }
    req.user = activeUser;
    req.authTokenExp = decoded.exp;
    return next();
  } catch (err) {
    console.error('[auth] Erro ao validar sessão ativa do usuário:', err);
    return res.status(503).json({ error: 'Serviço de autenticação temporariamente indisponível' });
  }
}

export function requireRole(role: UserRole | UserRole[]) {
  const allowed = Array.isArray(role) ? role : [role];
  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Autenticação necessária' });
    }
    if (!allowed.includes(req.user.role)) {
      return res.status(403).json({
        error: 'Permissão negada para o perfil atual.',
      });
    }
    return next();
  };
}

/**
 * Valida permissões granulares oriundas do RBAC de ctg_confiabilidade (ex: GERAL:GERENCIAR_CATALOGO,
 * LAKEHOUSE_DADOS:VISUALIZAR, LAKEHOUSE_DADOS:ADMINISTRAR_LAKEHOUSE) mantendo compatibilidade total
 * com os perfis standalone (VIEWER, ADMIN, SUPERADMIN).
 */
export function requireLakehousePermission(
  requiredPermission: string,
  fallbackRoles: UserRole[]
) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Autenticação necessária' });
    }
    if (req.user.ctg_admin) {
      return next();
    }
    if (req.user.managed_externally && Array.isArray(req.user.permissions)) {
      if (req.user.permissions.includes(requiredPermission)) {
        return next();
      }
      return res.status(403).json({
        error: `Permissão ${requiredPermission} necessária na aplicação LAKEHOUSE (ctg_disponibilidade).`,
      });
    }
    if (fallbackRoles.includes(req.user.role)) {
      return next();
    }
    return res.status(403).json({
      error: 'Permissão negada para o perfil atual.',
    });
  };
}
