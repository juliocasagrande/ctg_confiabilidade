const { sql, getPool } = require('../config/database');
const fail = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });
function bigintId(value) {
  const key = String(value ?? '');
  if (!/^[1-9]\d*$/.test(key) || BigInt(key) > 9223372036854775807n) throw fail('Identificador inválido.');
  return key;
}
function intId(value) { const key = bigintId(value); if (BigInt(key) > 2147483647n) throw fail('Identificador inválido.'); return Number(key); }
function utcDate(value) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) throw fail('Data UTC inválida.');
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== value) throw fail('Data UTC inválida.');
  return date;
}
/** Valida os campos da concessão; autoria e usuário são definidos pelo servidor. */
function normalizeGrant(payload) {
  if (!payload || !Array.isArray(payload.roleIds) || payload.roleIds.length > 1000) throw fail('Selecione até 1000 perfis.');
  if (typeof payload.active !== 'boolean' || typeof payload.blocked !== 'boolean') throw fail('Informe os estados de atividade e bloqueio.');
  const grant = { applicationId: intId(payload.applicationId), uheId: intId(payload.uheId), roleIds: [...new Set(payload.roleIds.map(intId))], active: payload.active, blocked: payload.blocked, validFrom: utcDate(payload.validFrom), validUntil: utcDate(payload.validUntil) };
  if (grant.validFrom && grant.validUntil && grant.validUntil < grant.validFrom) throw fail('O fim da validade deve ser posterior ao início.');
  return grant;
}
/** Retorna apenas o usuário selecionado e seus vínculos, sem credenciais. */
async function getUserAccess(employeeId) {
  const pool = await getPool();
  const result = await pool.request().input('user', sql.BigInt, bigintId(employeeId)).query(`
    SELECT CONVERT(varchar(20),f.FUNCIONARIO_COD) AS id, f.NOME AS name, f.ATIVO AS active,
      CASE WHEN u.FUNCIONARIO_COD IS NULL THEN CAST(0 AS bit) ELSE CAST(1 AS bit) END AS hasAccount,
      u.BLOQUEADO AS blocked, u.ADMIN AS admin
    FROM dbo.ENG_FUNCIONARIOS f LEFT JOIN dbo.ENG_USUARIOS u ON u.FUNCIONARIO_COD=f.FUNCIONARIO_COD WHERE f.FUNCIONARIO_COD=@user;
    SELECT APLICACAO_ID AS id,NOME AS name,ATIVO AS active FROM dbo.ENG_ACESSO_APLICACOES ORDER BY NOME;
    SELECT UP_COD AS id,NOME AS name,ATIVO AS active FROM dbo.ENG_UHES ORDER BY NOME;
    SELECT PERFIL_ID AS id,APLICACAO_ID AS applicationId,NOME AS name,DESCRICAO AS description,ATIVO AS active FROM dbo.ENG_ACESSO_PERFIS ORDER BY NOME;
    SELECT CONVERT(varchar(20),g.USUARIO_APLICACAO_UHE_ID) AS id,g.APLICACAO_ID AS applicationId,g.UP_COD AS uheId,
      g.ATIVO AS active,g.BLOQUEADO AS blocked,g.VALIDO_DE AS validFrom,g.VALIDO_ATE AS validUntil,
      g.CRIADO_EM AS createdAt,g.ALTERADO_EM AS updatedAt,c.NOME AS createdByName,a.NOME AS updatedByName
    FROM dbo.ENG_ACESSO_USUARIO_APLICACAO_UHE g
    LEFT JOIN dbo.ENG_FUNCIONARIOS c ON c.FUNCIONARIO_COD=g.CRIADO_POR
    LEFT JOIN dbo.ENG_FUNCIONARIOS a ON a.FUNCIONARIO_COD=g.ALTERADO_POR WHERE g.FUNCIONARIO_COD=@user;
    SELECT CONVERT(varchar(20),p.USUARIO_APLICACAO_UHE_ID) AS grantId,p.PERFIL_ID AS roleId
    FROM dbo.ENG_ACESSO_USUARIO_PERFIS p JOIN dbo.ENG_ACESSO_USUARIO_APLICACAO_UHE g ON g.USUARIO_APLICACAO_UHE_ID=p.USUARIO_APLICACAO_UHE_ID WHERE g.FUNCIONARIO_COD=@user;
  `);
  if (!result.recordsets[0][0]) throw fail('Funcionário não encontrado.', 404);
  return { user: result.recordsets[0][0], applications: result.recordsets[1], uhes: result.recordsets[2], roles: result.recordsets[3], grants: result.recordsets[4], userRoles: result.recordsets[5] };
}
/** Salva a concessão e o conjunto de perfis atomicamente, sempre no usuário da URL. */
async function saveUserGrant(employeeId, key, payload, actorId) {
  const grant = normalizeGrant(payload), user = bigintId(employeeId), actor = bigintId(actorId);
  const pool = await getPool();
  const transaction = new sql.Transaction(pool);
  await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try {
    const result = await new sql.Request(transaction)
      .input('user', sql.BigInt, user).input('actor', sql.BigInt, actor).input('id', sql.BigInt, key == null ? null : bigintId(key))
      .input('app', sql.Int, grant.applicationId).input('uhe', sql.Int, grant.uheId)
      .input('active', sql.Bit, grant.active).input('blocked', sql.Bit, grant.blocked)
      .input('from', sql.DateTime2, grant.validFrom).input('until', sql.DateTime2, grant.validUntil)
      .input('roles', sql.NVarChar(sql.MAX), JSON.stringify(grant.roleIds)).query(`
        IF NOT EXISTS (SELECT 1 FROM dbo.ENG_USUARIOS WHERE FUNCIONARIO_COD=@user) THROW 50001, 'O funcionário não possui uma conta de usuário cadastrada.', 1;
        IF NOT EXISTS (SELECT 1 FROM dbo.ENG_ACESSO_APLICACOES WHERE APLICACAO_ID=@app) OR NOT EXISTS (SELECT 1 FROM dbo.ENG_UHES WHERE UP_COD=@uhe) THROW 50001, 'Aplicação ou UHE inexistente.', 1;
        IF EXISTS (SELECT 1 FROM OPENJSON(@roles) j LEFT JOIN dbo.ENG_ACESSO_PERFIS p ON p.PERFIL_ID=CONVERT(int,j.value) AND p.APLICACAO_ID=@app WHERE p.PERFIL_ID IS NULL) THROW 50001, 'Os perfis devem pertencer à aplicação selecionada.', 1;
        IF @id IS NULL BEGIN
          INSERT dbo.ENG_ACESSO_USUARIO_APLICACAO_UHE (FUNCIONARIO_COD,APLICACAO_ID,UP_COD,ATIVO,BLOQUEADO,VALIDO_DE,VALIDO_ATE,CRIADO_EM,CRIADO_POR)
          VALUES (@user,@app,@uhe,@active,@blocked,@from,@until,SYSUTCDATETIME(),@actor);
          SET @id=SCOPE_IDENTITY();
        END ELSE BEGIN
          UPDATE dbo.ENG_ACESSO_USUARIO_APLICACAO_UHE SET ATIVO=@active,BLOQUEADO=@blocked,VALIDO_DE=@from,VALIDO_ATE=@until,ALTERADO_EM=SYSUTCDATETIME(),ALTERADO_POR=@actor
          WHERE USUARIO_APLICACAO_UHE_ID=@id AND FUNCIONARIO_COD=@user AND APLICACAO_ID=@app AND UP_COD=@uhe;
          IF @@ROWCOUNT=0 THROW 50002, 'Concessão não encontrada para este usuário e escopo.', 1;
        END;
        DELETE dbo.ENG_ACESSO_USUARIO_PERFIS WHERE USUARIO_APLICACAO_UHE_ID=@id AND PERFIL_ID NOT IN (SELECT CONVERT(int,value) FROM OPENJSON(@roles));
        INSERT dbo.ENG_ACESSO_USUARIO_PERFIS (USUARIO_APLICACAO_UHE_ID,PERFIL_ID,APLICACAO_ID,CRIADO_EM,CRIADO_POR)
        SELECT @id,CONVERT(int,j.value),@app,SYSUTCDATETIME(),@actor FROM OPENJSON(@roles) j
        WHERE NOT EXISTS (SELECT 1 FROM dbo.ENG_ACESSO_USUARIO_PERFIS p WHERE p.USUARIO_APLICACAO_UHE_ID=@id AND p.PERFIL_ID=CONVERT(int,j.value));
        SELECT CONVERT(varchar(20),@id) AS id;
      `);
    await transaction.commit(); return result.recordset[0];
  } catch (error) {
    await transaction.rollback().catch(() => {});
    if (error.number === 50001) throw fail(error.message);
    if (error.number === 50002) throw fail(error.message, 404);
    throw error;
  }
}
module.exports = { getUserAccess, saveUserGrant, normalizeGrant };
