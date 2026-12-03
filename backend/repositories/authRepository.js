const { getPool, sql } = require('../config/database');

const USER_SELECT = `
  SELECT
    u.FUNCIONARIO_COD AS employeeId,
    u.BLOQUEADO AS blocked,
    u.ADMIN AS isAdmin,
    u.AZURE_OID AS azureOid,
    u.AZURE_TENANT_ID AS azureTenantId,
    u.AZURE_UPN AS azureUpn,
    u.SSO_HABILITADO AS ssoEnabled,
    f.NOME AS name,
    f.EMAIL AS email,
    DATALENGTH(f.FOTO) AS photoBytes,
    f.ATIVO AS employeeActive
  FROM dbo.ENG_USUARIOS u
  INNER JOIN dbo.ENG_FUNCIONARIOS f ON f.FUNCIONARIO_COD = u.FUNCIONARIO_COD
`;

/** Procura primeiro a associação imutável entre tenant e object ID do Azure. */
async function findUserByAzureIdentity(tenantId, objectId) {
  const pool = await getPool();
  const result = await pool.request()
    .input('tenantId', sql.UniqueIdentifier, tenantId)
    .input('objectId', sql.UniqueIdentifier, objectId)
    .query(`${USER_SELECT}
      WHERE u.AZURE_TENANT_ID = @tenantId AND u.AZURE_OID = @objectId;
    `);
  return result.recordset[0] || null;
}

/**
 * Localiza uma única conta previamente cadastrada por qualquer identificador validado.
 * Mais de uma correspondência é considerada ambígua e não autentica ninguém.
 */
async function findUniqueUserByIdentifiers(identifiers) {
  const values = [...new Set(identifiers.filter(value => typeof value === 'string')
    .map(value => value.trim().toLowerCase()).filter(Boolean))];
  if (!values.length) return null;
  const pool = await getPool();
  const result = await pool.request()
    .input('identifiers', sql.NVarChar(sql.MAX), JSON.stringify(values))
    .query(`SELECT TOP (2) * FROM (${USER_SELECT}
      WHERE u.AZURE_OID IS NULL
        AND u.AZURE_TENANT_ID IS NULL
        AND (
          EXISTS (
            SELECT 1 FROM OPENJSON(@identifiers) i
            WHERE i.value = LOWER(LTRIM(RTRIM(COALESCE(u.AZURE_UPN, ''))))
              OR i.value = LOWER(LTRIM(RTRIM(COALESCE(u.LOGIN_REDE, ''))))
              OR i.value = LOWER(LTRIM(RTRIM(COALESCE(f.EMAIL, ''))))
          )
        )
    ) matches;`);
  return result.recordset.length === 1 ? result.recordset[0] : null;
}

/** Compatibilidade com consultas que fornecem somente um e-mail. */
async function findUniqueUserByEmail(email) {
  return findUniqueUserByIdentifiers([email]);
}

/** Atualiza o último login e fixa a identidade Azure quando a conta ainda não tinha OID. */
async function recordSuccessfulSsoLogin(employeeId, tenantId, objectId, upn) {
  const pool = await getPool();
  await pool.request()
    .input('employeeId', sql.BigInt, employeeId)
    .input('tenantId', sql.UniqueIdentifier, tenantId)
    .input('objectId', sql.UniqueIdentifier, objectId)
    .input('upn', sql.NVarChar(255), upn)
    .query(`
      UPDATE dbo.ENG_USUARIOS
      SET
        AZURE_TENANT_ID = CASE WHEN AZURE_TENANT_ID IS NULL AND AZURE_OID IS NULL THEN @tenantId ELSE AZURE_TENANT_ID END,
        AZURE_OID = CASE WHEN AZURE_TENANT_ID IS NULL AND AZURE_OID IS NULL THEN @objectId ELSE AZURE_OID END,
        AZURE_UPN = COALESCE(NULLIF(AZURE_UPN, ''), @upn),
        ULTIMO_LOGIN_SSO_EM = SYSUTCDATETIME()
      WHERE FUNCIONARIO_COD = @employeeId;
    `);
}

/** Revalida bloqueio, atividade e papel administrativo durante uma sessão existente. */
async function findCurrentSessionUser(employeeId, sessionId) {
  const pool = await getPool();
  const result = await pool.request()
    .input('employeeId', sql.BigInt, employeeId)
    .input('sessionId', sql.UniqueIdentifier, sessionId)
    .query(`${USER_SELECT}
      WHERE u.FUNCIONARIO_COD = @employeeId
        AND NOT EXISTS (
          SELECT 1 FROM dbo.ENG_SESSOES_REVOGADAS r
          WHERE r.SESSION_ID = @sessionId AND r.EXPIRA_EM > SYSUTCDATETIME()
        );`);
  return result.recordset[0] || null;
}

/** Gravação idempotente; nunca guarda o JWT nem informações pessoais. */
async function revokeStoredSession(sessionId, expiresAt) {
  const pool = await getPool();
  await pool.request()
    .input('sessionId', sql.UniqueIdentifier, sessionId)
    .input('expiresAt', sql.DateTime2, expiresAt)
    .query(`
      DELETE TOP (1000) FROM dbo.ENG_SESSOES_REVOGADAS WHERE EXPIRA_EM <= SYSUTCDATETIME();
      INSERT INTO dbo.ENG_SESSOES_REVOGADAS (SESSION_ID, EXPIRA_EM)
      SELECT @sessionId, @expiresAt
      WHERE NOT EXISTS (
        SELECT 1 FROM dbo.ENG_SESSOES_REVOGADAS WITH (UPDLOCK, HOLDLOCK)
        WHERE SESSION_ID = @sessionId
      );
    `);
}

module.exports = {
  findUserByAzureIdentity,
  findUniqueUserByEmail,
  findUniqueUserByIdentifiers,
  recordSuccessfulSsoLogin,
  findCurrentSessionUser,
  revokeStoredSession
};
