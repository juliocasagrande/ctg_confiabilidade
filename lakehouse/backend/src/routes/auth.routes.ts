import express, { Router, Request, Response } from 'express';
import { z } from 'zod';
import {
  AuthenticatedRequest,
  extractRawAuthToken,
  requireAuth,
  requireRole,
} from '../middleware/auth.middleware';
import {
  authenticateUser,
  createUser,
  getAuthConfig,
  getUserById,
  listUsers,
  revokeTokenJti,
  updateUserAccess,
  verifyToken,
} from '../services/auth.service';
import { sendInternalError } from '../utils/security';

export const authRouter = Router();

const LoginSchema = z.object({
  username: z.string().min(1).max(80),
  password: z.string().min(1).max(200),
});

const CreateUserSchema = z.object({
  username: z
    .string()
    .min(3)
    .max(50)
    .regex(/^[a-zA-Z0-9._-]+$/, 'Use apenas letras, números, ., _ ou -'),
  full_name: z.string().min(2).max(120),
  role: z.enum(['SUPERADMIN', 'ADMIN', 'VIEWER']),
  password: z.string().min(8, 'A senha deve ter no mínimo 8 caracteres').max(128),
});

const UpdateUserSchema = z
  .object({
    active: z.boolean().optional(),
    role: z.enum(['SUPERADMIN', 'ADMIN', 'VIEWER']).optional(),
  })
  .refine((v) => v.active !== undefined || v.role !== undefined, {
    message: 'Informe active ou role para atualizar.',
  });

// Proteção contra força bruta e password spraying: janela deslizante por IP+usuário e por IP isolado
const LOGIN_WINDOW_MS = 5 * 60 * 1000;
const LOGIN_MAX_FAILURES = Number(process.env.LOGIN_MAX_FAILURES || 10);
const LOGIN_IP_MAX_FAILURES = Number(process.env.LOGIN_IP_MAX_FAILURES || 30);
const loginFailures = new Map<string, { count: number; firstAt: number }>();

function userLoginKey(req: Request, username: string) {
  return `u:${req.ip || 'unknown'}|${username.trim().toLowerCase()}`;
}

function ipLoginKey(req: Request) {
  return `ip:${req.ip || 'unknown'}`;
}

function isKeyBlocked(key: string, maxFailures: number): boolean {
  const entry = loginFailures.get(key);
  if (!entry) return false;
  if (Date.now() - entry.firstAt > LOGIN_WINDOW_MS) {
    loginFailures.delete(key);
    return false;
  }
  return entry.count >= maxFailures;
}

function incrementFailure(key: string) {
  const now = Date.now();
  const entry = loginFailures.get(key);
  if (!entry || now - entry.firstAt > LOGIN_WINDOW_MS) {
    loginFailures.set(key, { count: 1, firstAt: now });
  } else {
    entry.count += 1;
  }
  if (loginFailures.size > 5000) {
    for (const [k, v] of loginFailures) {
      if (now - v.firstAt > LOGIN_WINDOW_MS) loginFailures.delete(k);
    }
  }
}

authRouter.get('/config', (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  return res.json(getAuthConfig());
});

authRouter.post('/login', async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!getAuthConfig().local_enabled) {
    return res.status(403).json({
      error: 'Login local desabilitado. Utilize a autenticação corporativa (SSO).',
    });
  }

  const parsed = LoginSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Usuário e senha são obrigatórios' });
  }

  const uKey = userLoginKey(req, parsed.data.username);
  const ipKey = ipLoginKey(req);
  if (isKeyBlocked(uKey, LOGIN_MAX_FAILURES) || isKeyBlocked(ipKey, LOGIN_IP_MAX_FAILURES)) {
    return res.status(429).json({
      error: 'Muitas tentativas de login. Aguarde alguns minutos e tente novamente.',
    });
  }

  try {
    const authResult = await authenticateUser(parsed.data.username, parsed.data.password);
    if (!authResult) {
      incrementFailure(uKey);
      incrementFailure(ipKey);
      return res.status(401).json({ error: 'Usuário ou senha inválidos' });
    }
    loginFailures.delete(uKey);
    res.cookie('lakehouse_token', authResult.token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: req.secure,
      maxAge: 1000 * 60 * 60 * 12,
      path: '/',
    });
    return res.json(authResult);
  } catch (err: unknown) {
    return sendInternalError(res, 'POST /api/auth/login', err);
  }
});

authRouter.post('/logout', (req: Request, res: Response) => {
  const rawToken = extractRawAuthToken(req);
  if (rawToken) {
    const decoded = verifyToken(rawToken);
    if (decoded?.jti) {
      revokeTokenJti(decoded.jti, decoded.exp);
    }
  }
  res.clearCookie('lakehouse_token', {
    httpOnly: true,
    sameSite: 'lax',
    secure: req.secure,
    path: '/',
  });
  return res.json({ ok: true });
});

authRouter.get('/me', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  return res.json({ user: req.user });
});

function rejectIfExternallyManaged(
  req: AuthenticatedRequest,
  res: Response,
  next: express.NextFunction
) {
  if (req.user?.managed_externally || getAuthConfig().auth_mode === 'CTG_PROXY') {
    return res.status(403).json({
      error:
        'Gestão de usuários e permissões centralizada em ctg_disponibilidade (Configurações > Perfis e Grupos).',
    });
  }
  return next();
}

authRouter.get(
  '/users',
  requireAuth,
  rejectIfExternallyManaged,
  requireRole(['ADMIN', 'SUPERADMIN']),
  async (_req: Request, res: Response) => {
    try {
      const users = await listUsers();
      return res.json(users);
    } catch (err: unknown) {
      return sendInternalError(res, 'GET /api/auth/users', err);
    }
  }
);

authRouter.post(
  '/users',
  requireAuth,
  rejectIfExternallyManaged,
  requireRole(['ADMIN', 'SUPERADMIN']),
  async (req: AuthenticatedRequest, res: Response) => {
    const parsed = CreateUserSchema.safeParse(req.body);
    if (!parsed.success) {
      return res
        .status(400)
        .json({ error: 'Dados inválidos para criação de usuário', details: parsed.error.flatten() });
    }

    if (parsed.data.role === 'SUPERADMIN' && req.user?.role !== 'SUPERADMIN') {
      return res.status(403).json({ error: 'Apenas um Superadmin pode criar outro Superadmin.' });
    }

    try {
      const user = await createUser(parsed.data);
      return res.status(201).json(user);
    } catch (err: unknown) {
      if ((err as { code?: string })?.code === '23505') {
        return res.status(409).json({ error: 'Já existe um usuário cadastrado com este login.' });
      }
      return sendInternalError(res, 'POST /api/auth/users', err);
    }
  }
);

authRouter.patch(
  '/users/:user_id',
  requireAuth,
  rejectIfExternallyManaged,
  requireRole(['ADMIN', 'SUPERADMIN']),
  async (req: AuthenticatedRequest, res: Response) => {
    const targetId = Number(req.params.user_id);
    if (!Number.isInteger(targetId) || targetId <= 0) {
      return res.status(400).json({ error: 'user_id inválido' });
    }

    const parsed = UpdateUserSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Payload inválido', details: parsed.error.flatten() });
    }

    if (parsed.data.active === false && req.user?.user_id === targetId) {
      return res.status(400).json({ error: 'Não é possível desativar a própria conta autenticada.' });
    }

    try {
      const targetUser = await getUserById(targetId);
      if (!targetUser) {
        return res.status(404).json({ error: 'Usuário não encontrado' });
      }

      if (
        req.user?.role !== 'SUPERADMIN' &&
        (targetUser.role === 'SUPERADMIN' || parsed.data.role === 'SUPERADMIN')
      ) {
        return res
          .status(403)
          .json({ error: 'Apenas um Superadmin pode alterar contas ou perfis Superadmin.' });
      }

      const updated = await updateUserAccess(targetId, parsed.data);
      return res.json(updated);
    } catch (err: unknown) {
      return sendInternalError(res, 'PATCH /api/auth/users/:user_id', err);
    }
  }
);
