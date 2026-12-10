import crypto from 'crypto';
import { pgPool } from '../db/postgres';

export type UserRole = 'SUPERADMIN' | 'ADMIN' | 'VIEWER';
export type AuthProvider = 'LOCAL' | 'SSO' | 'CTG_SSO';
export type AuthMode = 'LOCAL' | 'HYBRID' | 'SSO' | 'CTG_PROXY';

export interface AuthUser {
  user_id: number;
  username: string;
  full_name: string;
  role: UserRole;
  email?: string;
  auth_provider?: AuthProvider;
  managed_externally?: boolean;
  ctg_admin?: boolean;
  permissions?: string[];
  allowed_plant_ids?: number[] | null;
  read_plant_ids?: string[];
  token_version?: number;
  jti?: string;
}

const KNOWN_WEAK_SECRETS = new Set([
  'lakehouse-ctg-supervisory-secret-2026',
  'trocar-por-segredo-aleatorio-em-producao',
  'changeme',
  'secret',
]);

const ENV_SECRET = (process.env.AUTH_SECRET || '').trim();
const IS_PROD = process.env.NODE_ENV === 'production';
const IS_WEAK_ENV_SECRET = !ENV_SECRET || KNOWN_WEAK_SECRETS.has(ENV_SECRET) || ENV_SECRET.length < 32;

const TOKEN_SECRET = (() => {
  if (!IS_WEAK_ENV_SECRET) return ENV_SECRET;
  if (IS_PROD) {
    console.error(
      '[auth] ALERTA DE SEGURANÇA: AUTH_SECRET ausente, fraco (<32 chars) ou usando valor padrão de exemplo em produção. Gerando segredo efêmero seguro; configure AUTH_SECRET forte no .env.'
    );
    return crypto.randomBytes(32).toString('hex');
  }
  console.warn(
    '[auth] AUTH_SECRET ausente ou fraco em desenvolvimento: usando segredo efêmero de sessão. Defina AUTH_SECRET (>= 32 chars) no .env.'
  );
  return ENV_SECRET || crypto.randomBytes(32).toString('hex');
})();

export function getAuthConfig() {
  const rawMode = (process.env.AUTH_MODE || 'LOCAL').trim().toUpperCase();
  const authMode: AuthMode =
    rawMode === 'SSO' || rawMode === 'HYBRID' || rawMode === 'CTG_PROXY' ? rawMode : 'LOCAL';
  const ssoLoginUrl = (process.env.SSO_LOGIN_URL || '').trim() || null;
  const proxySecret = (process.env.LAKEHOUSE_PROXY_SECRET || '').trim();
  const ctgProxyEnabled =
    (authMode === 'CTG_PROXY' || authMode === 'HYBRID') && proxySecret.length >= 16;
  return {
    auth_mode: authMode,
    local_enabled: authMode === 'LOCAL' || authMode === 'HYBRID',
    sso_enabled: authMode === 'SSO' || authMode === 'HYBRID' || authMode === 'CTG_PROXY',
    ctg_proxy_enabled: ctgProxyEnabled,
    sso_login_url: ssoLoginUrl,
  };
}

/**
 * Valida o contexto de identidade e permissões RBAC assinado com HMAC-SHA256
 * pelo proxy autenticado da aplicação hospedeira (ctg_confiabilidade / ctg_disponibilidade).
 */
export function verifyCtgProxyContext(
  encodedPayload: string | undefined,
  signature: string | undefined
): AuthUser | null {
  const secret = (process.env.LAKEHOUSE_PROXY_SECRET || '').trim();
  if (!secret || secret.length < 16) return null;
  if (!encodedPayload || !signature) return null;
  if (encodedPayload.length > 32768 || signature.length > 256) return null;

  const expectedSig = crypto
    .createHmac('sha256', secret)
    .update(encodedPayload)
    .digest('base64url');
  const sigBuf = Buffer.from(signature, 'utf8');
  const expBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8')) as {
      user_id?: number | string;
      username?: string;
      full_name?: string;
      email?: string;
      role?: string;
      ctg_admin?: boolean;
      permissions?: unknown;
      allowed_plant_ids?: unknown;
      read_plant_ids?: unknown;
      iat?: number;
      exp?: number;
    };

    const now = Date.now();
    if (typeof parsed.exp !== 'number' || now > parsed.exp) return null;
    if (typeof parsed.iat === 'number' && parsed.iat > now + 30_000) return null;

    const numericId = Number(parsed.user_id);
    if (!Number.isFinite(numericId) || numericId <= 0) return null;
    if (!parsed.username || typeof parsed.username !== 'string') return null;
    if (!parsed.role || !['SUPERADMIN', 'ADMIN', 'VIEWER'].includes(parsed.role)) return null;

    const permissions = Array.isArray(parsed.permissions)
      ? parsed.permissions.filter((p): p is string => typeof p === 'string')
      : [];
    const allowedPlantIds =
      parsed.allowed_plant_ids === null
        ? null
        : Array.isArray(parsed.allowed_plant_ids)
          ? parsed.allowed_plant_ids
              .map((id) => Number(id))
              .filter((id) => Number.isInteger(id) && id > 0)
          : null;

    return {
      user_id: Math.trunc(numericId),
      username: parsed.username.trim().slice(0, 120),
      full_name: String(parsed.full_name || parsed.username).trim().slice(0, 120),
      email: typeof parsed.email === 'string' ? parsed.email.trim().slice(0, 180) : undefined,
      role: parsed.role as UserRole,
      auth_provider: 'CTG_SSO',
      managed_externally: true,
      ctg_admin: Boolean(parsed.ctg_admin),
      permissions,
      allowed_plant_ids: allowedPlantIds,
      read_plant_ids: Array.isArray(parsed.read_plant_ids)
        ? parsed.read_plant_ids.filter((id): id is string => typeof id === 'string' && /^[A-Z0-9_-]{1,50}$/.test(id))
        : undefined,
    };
  } catch {
    return null;
  }
}

const scryptAsync = (password: string, salt: string, keylen: number) =>
  new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(password, salt, keylen, (err, derived) => (err ? reject(err) : resolve(derived)));
  });

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

/** Versão assíncrona: o scrypt roda no threadpool do libuv sem bloquear o event loop (SSE/API). */
export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const [salt, keyHex] = storedHash.split(':');
  if (!salt || !keyHex) return false;
  const derived = await scryptAsync(password, salt, 64);
  const keyBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

// Lista de revogação em memória para logout imediato (limpa automaticamente ao expirar)
const revokedTokenJtis = new Map<string, number>();

export function revokeTokenJti(jti: string | undefined, expMs?: number) {
  if (!jti) return;
  const expiresAt = expMs && expMs > Date.now() ? expMs : Date.now() + 1000 * 60 * 60 * 12;
  revokedTokenJtis.set(jti, expiresAt);
  if (revokedTokenJtis.size > 5000) {
    const now = Date.now();
    for (const [k, exp] of revokedTokenJtis) {
      if (now >= exp) revokedTokenJtis.delete(k);
    }
  }
}

export function isTokenJtiRevoked(jti: string | undefined): boolean {
  if (!jti) return false;
  const exp = revokedTokenJtis.get(jti);
  if (!exp) return false;
  if (Date.now() >= exp) {
    revokedTokenJtis.delete(jti);
    return false;
  }
  return true;
}

// Cache curto (15s) de status ativo / role / token_version para evitar query a cada request sem perder revogação rápida
const USER_STATUS_CACHE_TTL_MS = 15_000;
const userStatusCache = new Map<
  number,
  { at: number; active: boolean; role: UserRole; token_version: number; username: string; full_name: string; auth_provider: AuthProvider }
>();

export function invalidateUserStatusCache(userId?: number) {
  if (typeof userId === 'number') {
    userStatusCache.delete(userId);
  } else {
    userStatusCache.clear();
  }
}

export async function verifyActiveUserSession(user: AuthUser): Promise<AuthUser | null> {
  if (isTokenJtiRevoked(user.jti)) return null;

  const now = Date.now();
  const cached = userStatusCache.get(user.user_id);
  if (cached && now - cached.at < USER_STATUS_CACHE_TTL_MS) {
    if (!cached.active) return null;
    if ((user.token_version ?? 1) !== cached.token_version) return null;
    return {
      user_id: user.user_id,
      username: cached.username,
      full_name: cached.full_name,
      role: cached.role,
      auth_provider: cached.auth_provider,
      token_version: cached.token_version,
      jti: user.jti,
    };
  }

  const res = await pgPool.query(
    `SELECT user_id, username, full_name, role, active,
            COALESCE(auth_provider, 'LOCAL') AS auth_provider,
            COALESCE(token_version, 1) AS token_version
     FROM app_users
     WHERE user_id = $1`,
    [user.user_id]
  );
  if (res.rows.length === 0) return null;

  const row = res.rows[0];
  const record = {
    at: now,
    active: Boolean(row.active),
    role: row.role as UserRole,
    token_version: Number(row.token_version ?? 1),
    username: String(row.username),
    full_name: String(row.full_name),
    auth_provider: (row.auth_provider === 'SSO' ? 'SSO' : 'LOCAL') as AuthProvider,
  };
  userStatusCache.set(user.user_id, record);

  if (!record.active) return null;
  if ((user.token_version ?? 1) !== record.token_version) return null;

  return {
    user_id: user.user_id,
    username: record.username,
    full_name: record.full_name,
    role: record.role,
    auth_provider: record.auth_provider,
    token_version: record.token_version,
    jti: user.jti,
  };
}

export function signToken(user: AuthUser): string {
  const now = Date.now();
  const payload = {
    user_id: user.user_id,
    username: user.username,
    full_name: user.full_name,
    role: user.role,
    auth_provider: user.auth_provider || 'LOCAL',
    token_version: user.token_version ?? 1,
    jti: crypto.randomUUID(),
    iat: now,
    exp: now + 1000 * 60 * 60 * 12, // 12h
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', TOKEN_SECRET).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyToken(token: string): (AuthUser & { exp?: number }) | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', TOKEN_SECRET).update(encoded).digest('base64url');
  if (sig.length !== expectedSig.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expectedSig))) return null;

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (!parsed.exp || typeof parsed.exp !== 'number' || Date.now() > parsed.exp) return null;
    if (typeof parsed.user_id !== 'number' || !parsed.username || !parsed.role) return null;
    if (!['SUPERADMIN', 'ADMIN', 'VIEWER'].includes(parsed.role)) return null;
    if (isTokenJtiRevoked(parsed.jti)) return null;
    return {
      user_id: parsed.user_id,
      username: String(parsed.username),
      full_name: String(parsed.full_name || parsed.username),
      role: parsed.role as UserRole,
      auth_provider: parsed.auth_provider === 'SSO' ? 'SSO' : 'LOCAL',
      token_version: typeof parsed.token_version === 'number' ? parsed.token_version : 1,
      jti: typeof parsed.jti === 'string' ? parsed.jti : undefined,
      exp: parsed.exp,
    };
  } catch {
    return null;
  }
}

export async function ensureAuthSchemaAndSeed(): Promise<void> {
  if (getAuthConfig().auth_mode === 'CTG_PROXY') return;

  await pgPool.query(`
    CREATE TABLE IF NOT EXISTS app_users (
      user_id SERIAL PRIMARY KEY,
      username VARCHAR(50) UNIQUE NOT NULL,
      full_name VARCHAR(120) NOT NULL,
      role VARCHAR(20) NOT NULL CHECK (role IN ('SUPERADMIN', 'ADMIN', 'VIEWER')),
      password_hash TEXT,
      auth_provider VARCHAR(20) NOT NULL DEFAULT 'LOCAL',
      external_subject VARCHAR(255),
      token_version INTEGER NOT NULL DEFAULT 1,
      active BOOLEAN DEFAULT true,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );
  `);

  await pgPool.query(`
    ALTER TABLE app_users DROP CONSTRAINT IF EXISTS app_users_role_check;
    ALTER TABLE app_users ADD CONSTRAINT app_users_role_check CHECK (role IN ('SUPERADMIN', 'ADMIN', 'VIEWER'));
    ALTER TABLE app_users ALTER COLUMN password_hash DROP NOT NULL;
    ALTER TABLE app_users ADD COLUMN IF NOT EXISTS auth_provider VARCHAR(20) NOT NULL DEFAULT 'LOCAL';
    ALTER TABLE app_users ADD COLUMN IF NOT EXISTS external_subject VARCHAR(255);
    ALTER TABLE app_users ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 1;
  `);

  const seedEnabled = (process.env.AUTH_SEED_DEFAULT_USERS || 'true').toLowerCase() !== 'false';
  if (!seedEnabled) return;

  const existing = await pgPool.query('SELECT COUNT(*)::int AS cnt FROM app_users');
  if (existing.rows[0].cnt === 0) {
    const adminPass = (process.env.SEED_ADMIN_PASSWORD || '').trim() || 'admin123';
    const viewerPass = (process.env.SEED_VIEWER_PASSWORD || '').trim() || 'operador123';
    const superPass = (process.env.SEED_SUPERADMIN_PASSWORD || '').trim() || 'superadmin123';

    if (
      IS_PROD &&
      (!process.env.SEED_ADMIN_PASSWORD || !process.env.SEED_VIEWER_PASSWORD || !process.env.SEED_SUPERADMIN_PASSWORD)
    ) {
      console.warn(
        '[auth] ALERTA DE SEGURANÇA: Usuários iniciais criados com senhas padrão de demonstração. Altere as senhas ou habilite SSO antes de expor em produção.'
      );
    }

    await pgPool.query(
      `INSERT INTO app_users (username, full_name, role, password_hash, auth_provider)
       VALUES ($1, $2, $3, $4, 'LOCAL'), ($5, $6, $7, $8, 'LOCAL'), ($9, $10, $11, $12, 'LOCAL')
       ON CONFLICT (username) DO NOTHING`,
      [
        'admin',
        'Engenheiro Administrador',
        'ADMIN',
        hashPassword(adminPass),
        'operador',
        'Operador de Usina',
        'VIEWER',
        hashPassword(viewerPass),
        'superadmin',
        'Arquiteto Lakehouse (Superadmin)',
        'SUPERADMIN',
        hashPassword(superPass),
      ]
    );
    console.log('Usuários iniciais criados (admin, operador, superadmin) — altere as senhas padrão em produção.');
  }
}

export async function authenticateUser(username: string, password: string) {
  const res = await pgPool.query(
    `SELECT user_id, username, full_name, role, password_hash, active,
            COALESCE(auth_provider, 'LOCAL') AS auth_provider,
            COALESCE(token_version, 1) AS token_version
     FROM app_users
     WHERE username = $1`,
    [username.trim().toLowerCase()]
  );
  if (res.rows.length === 0) return null;

  const row = res.rows[0];
  if (!row.active) return null;
  // Contas provisionadas por SSO não aceitam autenticação por senha local
  if (row.auth_provider !== 'LOCAL' || !row.password_hash) return null;
  if (!(await verifyPassword(password, row.password_hash))) return null;

  const user: AuthUser = {
    user_id: row.user_id,
    username: row.username,
    full_name: row.full_name,
    role: row.role,
    auth_provider: 'LOCAL',
    token_version: Number(row.token_version ?? 1),
  };
  return { user, token: signToken(user) };
}

export async function listUsers() {
  const res = await pgPool.query(
    `SELECT user_id, username, full_name, role, active,
            COALESCE(auth_provider, 'LOCAL') AS auth_provider, created_at
     FROM app_users
     ORDER BY user_id`
  );
  return res.rows;
}

export async function createUser(input: {
  username: string;
  full_name: string;
  role: UserRole;
  password: string;
}) {
  const res = await pgPool.query(
    `INSERT INTO app_users (username, full_name, role, password_hash, auth_provider)
     VALUES ($1, $2, $3, $4, 'LOCAL')
     RETURNING user_id, username, full_name, role, active, auth_provider, created_at`,
    [
      input.username.trim().toLowerCase(),
      input.full_name.trim(),
      input.role,
      hashPassword(input.password),
    ]
  );
  return res.rows[0];
}

export async function updateUserAccess(
  targetUserId: number,
  updates: { active?: boolean; role?: UserRole }
) {
  const res = await pgPool.query(
    `UPDATE app_users
     SET active = COALESCE($2, active),
         role = COALESCE($3, role),
         token_version = token_version + 1
     WHERE user_id = $1
     RETURNING user_id, username, full_name, role, active, COALESCE(auth_provider, 'LOCAL') AS auth_provider, created_at`,
    [targetUserId, updates.active ?? null, updates.role ?? null]
  );
  invalidateUserStatusCache(targetUserId);
  return res.rows[0] || null;
}

export async function getUserById(userId: number) {
  const res = await pgPool.query(
    `SELECT user_id, username, full_name, role, active, COALESCE(auth_provider, 'LOCAL') AS auth_provider
     FROM app_users
     WHERE user_id = $1`,
    [userId]
  );
  return res.rows[0] || null;
}
