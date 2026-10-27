const { randomUUID } = require('node:crypto');
const { getAuthConfig } = require('../config/auth');
const {
  findUserByAzureIdentity,
  findUniqueUserByEmail,
  recordSuccessfulSsoLogin,
  findCurrentSessionUser
} = require('../repositories/authRepository');

let josePromise = null;
let azureJwks = null;

/** Carrega o módulo ESM de criptografia JWT uma única vez no projeto CommonJS. */
function getJose() {
  if (!josePromise) josePromise = import('jose');
  return josePromise;
}

/** Cria um erro HTTP esperado sem revelar detalhes da autenticação ao cliente. */
function httpError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

/** Normaliza a primeira claim de e-mail utilizável emitida pelo Azure. */
function extractAzureEmail(payload) {
  const candidate = payload.preferred_username || payload.email || payload.unique_name || payload.upn;
  return String(candidate || '').trim().toLowerCase();
}

/** Valida assinatura, emissor, audiência, algoritmo, tenant e validade do ID token. */
async function verifyAzureIdToken(idToken) {
  if (!idToken || typeof idToken !== 'string' || idToken.length > 20000) {
    throw httpError(400, 'Token de identidade ausente ou inválido.');
  }

  const config = getAuthConfig();
  const { createRemoteJWKSet, jwtVerify } = await getJose();
  if (!azureJwks) azureJwks = createRemoteJWKSet(new URL(config.jwksUri));

  try {
    const { payload } = await jwtVerify(idToken, azureJwks, {
      algorithms: ['RS256'],
      audience: config.clientId,
      issuer: config.issuer,
      clockTolerance: 30
    });
    if (String(payload.tid || '').toLowerCase() !== config.tenantId.toLowerCase()) {
      throw new Error('Tenant divergente.');
    }
    if (!payload.oid) throw new Error('OID ausente.');
    return payload;
  } catch {
    throw httpError(401, 'A autenticação fornecida pelo Azure não é válida ou expirou.');
  }
}

/** Converte o cadastro interno em um objeto seguro para a sessão e para o frontend. */
function toSessionUser(user) {
  return {
    id: String(user.employeeId),
    name: user.name,
    email: user.azureUpn || user.email || '',
    photoUrl: Number(user.photoBytes) > 0 ? '/api/auth/photo' : null,
    admin: Boolean(user.isAdmin)
  };
}

/** Impede acesso de contas locais inativas, bloqueadas ou não habilitadas para SSO. */
function assertUserCanSignIn(user) {
  if (!user || !user.ssoEnabled || user.blocked || user.employeeActive !== true) {
    throw httpError(403, 'Sua conta não está habilitada para acessar este sistema.');
  }
}

/** Autentica sem criar conta: OID/tenant primeiro, depois UPN ou e-mail já cadastrado. */
async function authenticateAzureUser(idToken) {
  const payload = await verifyAzureIdToken(idToken);
  const tenantId = String(payload.tid);
  const objectId = String(payload.oid);
  const email = extractAzureEmail(payload);

  let user = await findUserByAzureIdentity(tenantId, objectId);
  if (!user && email) user = await findUniqueUserByEmail(email);
  assertUserCanSignIn(user);

  await recordSuccessfulSsoLogin(user.employeeId, tenantId, objectId, email);
  return toSessionUser({ ...user, azureUpn: user.azureUpn || email });
}

/** Emite o JWT curto usado exclusivamente no cookie HttpOnly da aplicação. */
async function createSessionToken(user) {
  const config = getAuthConfig();
  const { SignJWT } = await getJose();
  return new SignJWT({ name: user.name, email: user.email })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(user.id)
    .setIssuer('ctg-dashboard')
    .setAudience('ctg-dashboard-session')
    .setJti(randomUUID())
    .setIssuedAt()
    .setExpirationTime(`${config.sessionDurationHours}h`)
    .sign(new TextEncoder().encode(config.sessionSecret));
}

/** Verifica o JWT local e consulta o banco para aplicar bloqueios e ADMIN imediatamente. */
async function verifySessionToken(token) {
  if (!token) return null;
  const config = getAuthConfig();
  const { jwtVerify } = await getJose();
  try {
    const { payload } = await jwtVerify(token, new TextEncoder().encode(config.sessionSecret), {
      algorithms: ['HS256'],
      issuer: 'ctg-dashboard',
      audience: 'ctg-dashboard-session'
    });
    if (!/^\d+$/.test(String(payload.sub || ''))) return null;
    const user = await findCurrentSessionUser(payload.sub);
    assertUserCanSignIn(user);
    return toSessionUser(user);
  } catch {
    return null;
  }
}

module.exports = {
  authenticateAzureUser,
  createSessionToken,
  verifySessionToken,
  extractAzureEmail
};

