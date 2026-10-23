const path = require('node:path');
const dotenv = require('dotenv');

dotenv.config({ path: path.join(__dirname, '..', '..', '.env'), quiet: true });

let cachedConfig = null;

/** Retorna uma variável obrigatória sem registrar seu conteúdo sensível. */
function requireSetting(name) {
  const value = String(process.env[name] || '').trim();
  if (!value) throw new Error(`Configuração de autenticação ausente: ${name}`);
  return value;
}

/** Monta e valida a configuração compartilhada pelo SSO Azure e pela sessão local. */
function getAuthConfig() {
  if (cachedConfig) return cachedConfig;

  const tenantId = requireSetting('ENG_AZURE_TENANT_ID');
  const clientId = requireSetting('ENG_AZURE_CLIENT_ID');
  const sessionSecret = requireSetting('ENG_SESSION_SECRET');
  if (sessionSecret.length < 32) {
    throw new Error('ENG_SESSION_SECRET deve possuir pelo menos 32 caracteres aleatórios.');
  }

  const duration = Number(process.env.ENG_SESSION_DURATION_HOURS || 8);
  const sessionDurationHours = Number.isFinite(duration)
    ? Math.min(Math.max(duration, 1), 24)
    : 8;
  const localPort = Number(process.env.ENG_PORT || process.env.PORT) || 3000;
  const redirectUri = String(process.env.AZURE_REDIRECT_URI || `http://localhost:${localPort}/blank.html`).trim();
  const cookieSecureSetting = String(process.env.ENG_SESSION_COOKIE_SECURE || '').toLowerCase();

  cachedConfig = Object.freeze({
    tenantId,
    clientId,
    authority: `https://login.microsoftonline.com/${tenantId}`,
    issuer: `https://login.microsoftonline.com/${tenantId}/v2.0`,
    jwksUri: `https://login.microsoftonline.com/${tenantId}/discovery/v2.0/keys`,
    redirectUri,
    sessionSecret,
    sessionCookieName: String(process.env.ENG_SESSION_COOKIE_NAME || 'dashboard_session').trim(),
    sessionDurationHours,
    secureCookie: cookieSecureSetting
      ? cookieSecureSetting === 'true'
      : redirectUri.toLowerCase().startsWith('https://')
  });
  return cachedConfig;
}

module.exports = { getAuthConfig };
