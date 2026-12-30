const { sql, getPool } = require('../config/database');
const { fail, bigintId, intId } = require('./accessValidation');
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
  if (payload.allUhes !== undefined && typeof payload.allUhes !== 'boolean') throw fail('A seleção de todas as UHEs deve ser booleana.');
  if (payload.applyToExisting !== undefined && typeof payload.applyToExisting !== 'boolean') throw fail('A replicação de perfis deve ser booleana.');
  const allUhes = payload.allUhes === true;
  const applyToExisting = payload.applyToExisting === true;
  if (allUhes && payload.uheId != null && payload.uheId !== '') throw fail('Informe uma UHE ou todas as UHEs, não ambas.');
  if (applyToExisting && (!allUhes || !payload.roleIds.length)) throw fail('Selecione perfis para aplicar a todas as UHEs da página.');
  const grant = { applicationId: intId(payload.applicationId, 'aplicação'), allUhes, applyToExisting, uheId: allUhes ? null : intId(payload.uheId, 'UHE'), roleIds: [...new Set(payload.roleIds.map(id => intId(id, 'perfil')))], active: payload.active, blocked: payload.blocked, validFrom: utcDate(payload.validFrom), validUntil: utcDate(payload.validUntil) };
  grant.moduleId = payload.moduleId == null ? null : intId(payload.moduleId, 'página');
  if (payload.account !== undefined) {
    if (!payload.account || typeof payload.account.admin !== 'boolean' || typeof payload.account.ssoEnabled !== 'boolean') throw fail('Administrador geral e SSO habilitado devem ser booleanos.');
    grant.account = { admin: payload.account.admin, ssoEnabled: payload.account.ssoEnabled };
  }
  if (allUhes && grant.moduleId === null) throw fail('Selecione um módulo para configurar todas as UHEs.');
  if (grant.validFrom && grant.validUntil && grant.validUntil < grant.validFrom) throw fail('O fim da validade deve ser posterior ao início.');
  return grant;
}
/** Retorna apenas o usuário selecionado e seus vínculos, sem credenciais. */
async function getUserAccess(employeeId) {
  const pool = await getPool();
  const result = await pool.request().input('user', sql.BigInt, bigintId(employeeId, 'funcionário')).query(`
    SELECT CONVERT(varchar(20),f.FUNCIONARIO_COD) AS id, f.NOME AS name, f.ATIVO AS active,
      CASE WHEN u.FUNCIONARIO_COD IS NULL THEN CAST(0 AS bit) ELSE CAST(1 AS bit) END AS hasAccount,
      f.EMAIL AS email, u.LOGIN AS login,
      u.BLOQUEADO AS blocked, u.ADMIN AS admin, u.SSO_HABILITADO AS ssoEnabled
    FROM dbo.ENG_FUNCIONARIOS f LEFT JOIN dbo.ENG_USUARIOS u ON u.FUNCIONARIO_COD=f.FUNCIONARIO_COD WHERE f.FUNCIONARIO_COD=@user;
    SELECT APLICACAO_ID AS id,CODIGO AS code,NOME AS name,ATIVO AS active FROM dbo.ENG_ACESSO_APLICACOES ORDER BY NOME;
    SELECT UP_COD AS id,NOME AS name,ATIVO AS active FROM dbo.ENG_UHES WHERE ATIVO=1 ORDER BY NOME;
    SELECT PERFIL_ID AS id,APLICACAO_ID AS applicationId,CODIGO AS code,NOME AS name,DESCRICAO AS description,ATIVO AS active FROM dbo.ENG_ACESSO_PERFIS ORDER BY NOME;
    SELECT CONVERT(varchar(20),g.USUARIO_APLICACAO_UHE_ID) AS id,g.APLICACAO_ID AS applicationId,g.MODULO_ID AS moduleId,g.UP_COD AS uheId,
      g.ATIVO AS active,g.BLOQUEADO AS blocked,g.VALIDO_DE AS validFrom,g.VALIDO_ATE AS validUntil,
      g.CRIADO_EM AS createdAt,g.ALTERADO_EM AS updatedAt,c.NOME AS createdByName,a.NOME AS updatedByName
    FROM dbo.ENG_ACESSO_USUARIO_APLICACAO_UHE g
    LEFT JOIN dbo.ENG_FUNCIONARIOS c ON c.FUNCIONARIO_COD=g.CRIADO_POR
    LEFT JOIN dbo.ENG_FUNCIONARIOS a ON a.FUNCIONARIO_COD=g.ALTERADO_POR WHERE g.FUNCIONARIO_COD=@user;
    SELECT CONVERT(varchar(20),p.USUARIO_APLICACAO_UHE_ID) AS grantId,p.PERFIL_ID AS roleId
    FROM dbo.ENG_ACESSO_USUARIO_PERFIS p JOIN dbo.ENG_ACESSO_USUARIO_APLICACAO_UHE g ON g.USUARIO_APLICACAO_UHE_ID=p.USUARIO_APLICACAO_UHE_ID WHERE g.FUNCIONARIO_COD=@user;
    SELECT MODULO_ID AS id,APLICACAO_ID AS applicationId,CODIGO AS code,NOME AS name,ATIVO AS active FROM dbo.ENG_ACESSO_MODULOS ORDER BY NOME;
    SELECT DISTINCT p.PERFIL_ID AS roleId, r.MODULO_ID AS moduleId FROM dbo.ENG_ACESSO_PERFIL_PERMISSOES p JOIN dbo.ENG_ACESSO_PERMISSOES r ON r.PERMISSAO_ID=p.PERMISSAO_ID AND r.APLICACAO_ID=p.APLICACAO_ID;
    SELECT PERMISSAO_ID AS id,APLICACAO_ID AS applicationId,MODULO_ID AS moduleId,CODIGO AS code,NOME AS name,ATIVO AS active FROM dbo.ENG_ACESSO_PERMISSOES ORDER BY NOME;
    SELECT PERFIL_ID AS roleId,PERMISSAO_ID AS permissionId FROM dbo.ENG_ACESSO_PERFIL_PERMISSOES;
    IF OBJECT_ID(N'dbo.ENG_ACESSO_PERMISSOES_GRUPO', N'V') IS NOT NULL
      EXEC sys.sp_executesql N'SELECT g.NOME AS name FROM dbo.ENG_ACESSO_GRUPO_USUARIOS gu
        JOIN dbo.ENG_ACESSO_GRUPOS g ON g.GRUPO_ID=gu.GRUPO_ID
        WHERE gu.FUNCIONARIO_COD=@user AND g.ATIVO=1 ORDER BY g.NOME;', N'@user bigint', @user;
    IF OBJECT_ID(N'dbo.ENG_ACESSO_PERMISSOES_GRUPO', N'V') IS NOT NULL
      EXEC sys.sp_executesql N'SELECT g.NOME AS groupName, gp.APLICACAO_ID AS applicationId, gp.MODULO_ID AS moduleId, gp.UP_COD AS uheId, gp.PERFIL_ID AS roleId
        FROM dbo.ENG_ACESSO_GRUPO_USUARIOS gu
        JOIN dbo.ENG_ACESSO_GRUPOS g ON g.GRUPO_ID=gu.GRUPO_ID AND g.ATIVO=1
        JOIN dbo.ENG_ACESSO_GRUPO_PERFIS gp ON gp.GRUPO_ID=g.GRUPO_ID
        WHERE gu.FUNCIONARIO_COD=@user ORDER BY g.NOME;', N'@user bigint', @user;
  `);
  if (!result.recordsets[0][0]) throw fail('Funcionário não encontrado.', 404);
  return { user: result.recordsets[0][0], applications: result.recordsets[1], uhes: result.recordsets[2], roles: result.recordsets[3], grants: result.recordsets[4], userRoles: result.recordsets[5], modules: result.recordsets[6], roleModules: result.recordsets[7], permissions:result.recordsets[8] || [], rolePermissions:result.recordsets[9] || [], groups: result.recordsets[10] || [], groupGrants: result.recordsets[11] || [] };
}
/** Salva a concessão e o conjunto de perfis atomicamente, sempre no usuário da URL. */
async function saveUserGrant(employeeId, key, payload, actorId) {
  const grant = normalizeGrant(payload), user = bigintId(employeeId, 'funcionário'), actor = bigintId(actorId, 'sessão');
  if (grant.allUhes && key != null) throw fail('Todas as UHEs está disponível somente para novos acessos.');
  const pool = await getPool();
  const transaction = new sql.Transaction(pool);
  await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try {
    const result = await new sql.Request(transaction)
      .input('user', sql.BigInt, user).input('actor', sql.BigInt, actor).input('id', sql.BigInt, key == null ? null : bigintId(key, 'acesso'))
      .input('app', sql.Int, grant.applicationId).input('module', sql.Int, grant.moduleId).input('uhe', sql.Int, grant.uheId)
      .input('active', sql.Bit, grant.active).input('blocked', sql.Bit, grant.blocked)
      .input('allUhes', sql.Bit, grant.allUhes)
      .input('applyToExisting', sql.Bit, grant.applyToExisting)
      .input('accountProvided', sql.Bit, Boolean(grant.account))
      .input('admin', sql.Bit, grant.account?.admin ?? null).input('ssoEnabled', sql.Bit, grant.account?.ssoEnabled ?? null)
      .input('from', sql.DateTime2, grant.validFrom).input('until', sql.DateTime2, grant.validUntil)
      .input('roles', sql.NVarChar(sql.MAX), JSON.stringify(grant.roleIds)).query(`
        IF NOT EXISTS (SELECT 1 FROM dbo.ENG_USUARIOS WHERE FUNCIONARIO_COD=@user) THROW 50001, 'O funcionário não possui uma conta de usuário cadastrada.', 1;
        IF NOT EXISTS (SELECT 1 FROM dbo.ENG_ACESSO_APLICACOES WHERE APLICACAO_ID=@app) OR (@allUhes=0 AND NOT EXISTS (SELECT 1 FROM dbo.ENG_UHES WHERE UP_COD=@uhe)) THROW 50001, 'Aplicação ou UHE inexistente.', 1;
        IF @allUhes=0 AND @id IS NULL AND NOT EXISTS (SELECT 1 FROM dbo.ENG_UHES WHERE UP_COD=@uhe AND ATIVO=1) THROW 50001, 'Selecione uma UHE ativa.', 1;
        IF @module IS NOT NULL AND NOT EXISTS (SELECT 1 FROM dbo.ENG_ACESSO_MODULOS WHERE MODULO_ID=@module AND APLICACAO_ID=@app) THROW 50001, 'O módulo deve pertencer à aplicação selecionada.', 1;
        IF EXISTS (SELECT 1 FROM OPENJSON(@roles) j LEFT JOIN dbo.ENG_ACESSO_PERFIS p ON p.PERFIL_ID=CONVERT(int,j.value) AND p.APLICACAO_ID=@app WHERE p.PERFIL_ID IS NULL) THROW 50001, 'Os perfis devem pertencer à aplicação selecionada.', 1;
        IF @module IS NOT NULL AND EXISTS (SELECT 1 FROM OPENJSON(@roles) j WHERE NOT EXISTS (
          SELECT 1 FROM dbo.ENG_ACESSO_PERFIL_PERMISSOES pp JOIN dbo.ENG_ACESSO_PERMISSOES p ON p.PERMISSAO_ID=pp.PERMISSAO_ID AND p.APLICACAO_ID=pp.APLICACAO_ID
          WHERE pp.PERFIL_ID=CONVERT(int,j.value) AND p.APLICACAO_ID=@app AND p.MODULO_ID=@module
        ) AND NOT EXISTS (
          SELECT 1 FROM dbo.ENG_ACESSO_USUARIO_PERFIS old
          JOIN dbo.ENG_ACESSO_USUARIO_APLICACAO_UHE g ON g.USUARIO_APLICACAO_UHE_ID=old.USUARIO_APLICACAO_UHE_ID AND g.APLICACAO_ID=old.APLICACAO_ID
          WHERE old.USUARIO_APLICACAO_UHE_ID=@id AND old.PERFIL_ID=CONVERT(int,j.value)
            AND g.FUNCIONARIO_COD=@user AND g.APLICACAO_ID=@app AND g.MODULO_ID=@module AND g.UP_COD=@uhe
        )) THROW 50001, 'Novos perfis devem possuir permissões no módulo selecionado.', 1;
        IF @accountProvided=1
          UPDATE dbo.ENG_USUARIOS SET ADMIN=@admin,SSO_HABILITADO=@ssoEnabled,ALTERADO_EM=SYSUTCDATETIME(),ALTERADO_POR=@actor
          WHERE FUNCIONARIO_COD=@user AND (ISNULL(ADMIN,0)<>@admin OR ISNULL(SSO_HABILITADO,0)<>@ssoEnabled);
        IF @applyToExisting=1 BEGIN
          DECLARE @pageCreated TABLE (id bigint NOT NULL PRIMARY KEY, uheId int NOT NULL);
          DECLARE @pageLinked TABLE (id bigint NOT NULL);
          DECLARE @pageActiveCount int=(SELECT COUNT(*) FROM dbo.ENG_UHES WHERE ATIVO=1);
          IF @pageActiveCount=0 THROW 50001, 'Nenhuma UHE ativa para configurar.', 1;

          INSERT dbo.ENG_ACESSO_USUARIO_APLICACAO_UHE (FUNCIONARIO_COD,APLICACAO_ID,MODULO_ID,UP_COD,ATIVO,BLOQUEADO,VALIDO_DE,VALIDO_ATE,CRIADO_EM,CRIADO_POR)
          OUTPUT INSERTED.USUARIO_APLICACAO_UHE_ID,INSERTED.UP_COD INTO @pageCreated(id,uheId)
          SELECT @user,@app,@module,u.UP_COD,COALESCE(inherited.ATIVO,1),COALESCE(inherited.BLOQUEADO,0),
            inherited.VALIDO_DE,inherited.VALIDO_ATE,SYSUTCDATETIME(),@actor
          FROM dbo.ENG_UHES u
          LEFT JOIN dbo.ENG_ACESSO_USUARIO_APLICACAO_UHE inherited ON inherited.FUNCIONARIO_COD=@user
            AND inherited.APLICACAO_ID=@app AND inherited.UP_COD=u.UP_COD AND inherited.MODULO_ID IS NULL
          WHERE u.ATIVO=1 AND NOT EXISTS (
            SELECT 1 FROM dbo.ENG_ACESSO_USUARIO_APLICACAO_UHE g WITH (UPDLOCK,HOLDLOCK)
            WHERE g.FUNCIONARIO_COD=@user AND g.APLICACAO_ID=@app AND g.UP_COD=u.UP_COD AND g.MODULO_ID=@module
          );

          INSERT dbo.ENG_ACESSO_USUARIO_PERFIS (USUARIO_APLICACAO_UHE_ID,PERFIL_ID,APLICACAO_ID,CRIADO_EM,CRIADO_POR)
          SELECT created.id,p.PERFIL_ID,@app,SYSUTCDATETIME(),@actor
          FROM @pageCreated created
          JOIN dbo.ENG_ACESSO_USUARIO_APLICACAO_UHE inherited ON inherited.FUNCIONARIO_COD=@user
            AND inherited.APLICACAO_ID=@app AND inherited.UP_COD=created.uheId AND inherited.MODULO_ID IS NULL
          JOIN dbo.ENG_ACESSO_USUARIO_PERFIS p ON p.USUARIO_APLICACAO_UHE_ID=inherited.USUARIO_APLICACAO_UHE_ID
          WHERE EXISTS (
            SELECT 1 FROM dbo.ENG_ACESSO_PERFIL_PERMISSOES pp JOIN dbo.ENG_ACESSO_PERMISSOES perm
              ON perm.PERMISSAO_ID=pp.PERMISSAO_ID AND perm.APLICACAO_ID=pp.APLICACAO_ID
            WHERE pp.PERFIL_ID=p.PERFIL_ID AND perm.APLICACAO_ID=@app AND perm.MODULO_ID=@module
          );

          INSERT dbo.ENG_ACESSO_USUARIO_PERFIS (USUARIO_APLICACAO_UHE_ID,PERFIL_ID,APLICACAO_ID,CRIADO_EM,CRIADO_POR)
          OUTPUT INSERTED.USUARIO_APLICACAO_UHE_ID INTO @pageLinked(id)
          SELECT g.USUARIO_APLICACAO_UHE_ID,CONVERT(int,j.value),@app,SYSUTCDATETIME(),@actor
          FROM dbo.ENG_ACESSO_USUARIO_APLICACAO_UHE g
          JOIN dbo.ENG_UHES u ON u.UP_COD=g.UP_COD AND u.ATIVO=1
          CROSS JOIN OPENJSON(@roles) j
          WHERE g.FUNCIONARIO_COD=@user AND g.APLICACAO_ID=@app AND g.MODULO_ID=@module AND NOT EXISTS (
            SELECT 1 FROM dbo.ENG_ACESSO_USUARIO_PERFIS p
            WHERE p.USUARIO_APLICACAO_UHE_ID=g.USUARIO_APLICACAO_UHE_ID AND p.PERFIL_ID=CONVERT(int,j.value)
          );

          UPDATE g SET ALTERADO_EM=SYSUTCDATETIME(),ALTERADO_POR=@actor
          FROM dbo.ENG_ACESSO_USUARIO_APLICACAO_UHE g
          WHERE EXISTS (SELECT 1 FROM @pageLinked l WHERE l.id=g.USUARIO_APLICACAO_UHE_ID)
            AND NOT EXISTS (SELECT 1 FROM @pageCreated c WHERE c.id=g.USUARIO_APLICACAO_UHE_ID);
          SELECT CAST(NULL AS varchar(20)) AS id,@pageActiveCount AS activeCount,COUNT(*) AS createdCount FROM @pageCreated;
        END ELSE IF @allUhes=1 BEGIN
          DECLARE @created TABLE (id bigint NOT NULL, uheId int NOT NULL);
          DECLARE @activeCount int=(SELECT COUNT(*) FROM dbo.ENG_UHES WHERE ATIVO=1);
          INSERT dbo.ENG_ACESSO_USUARIO_APLICACAO_UHE (FUNCIONARIO_COD,APLICACAO_ID,MODULO_ID,UP_COD,ATIVO,BLOQUEADO,VALIDO_DE,VALIDO_ATE,CRIADO_EM,CRIADO_POR)
          OUTPUT INSERTED.USUARIO_APLICACAO_UHE_ID,INSERTED.UP_COD INTO @created(id,uheId)
          SELECT @user,@app,@module,u.UP_COD,@active,@blocked,@from,@until,SYSUTCDATETIME(),@actor
          FROM dbo.ENG_UHES u WHERE u.ATIVO=1 AND NOT EXISTS (
            SELECT 1 FROM dbo.ENG_ACESSO_USUARIO_APLICACAO_UHE g WITH (UPDLOCK,HOLDLOCK)
            WHERE g.FUNCIONARIO_COD=@user AND g.APLICACAO_ID=@app AND g.UP_COD=u.UP_COD
              AND (g.MODULO_ID=@module OR g.MODULO_ID IS NULL)
          );
          INSERT dbo.ENG_ACESSO_USUARIO_PERFIS (USUARIO_APLICACAO_UHE_ID,PERFIL_ID,APLICACAO_ID,CRIADO_EM,CRIADO_POR)
          SELECT c.id,CONVERT(int,j.value),@app,SYSUTCDATETIME(),@actor FROM @created c CROSS JOIN OPENJSON(@roles) j;
          SELECT CAST(NULL AS varchar(20)) AS id,COUNT(*) AS createdCount,@activeCount-COUNT(*) AS skippedCount,@activeCount AS activeCount FROM @created;
        END ELSE BEGIN
        IF @id IS NULL BEGIN
          INSERT dbo.ENG_ACESSO_USUARIO_APLICACAO_UHE (FUNCIONARIO_COD,APLICACAO_ID,MODULO_ID,UP_COD,ATIVO,BLOQUEADO,VALIDO_DE,VALIDO_ATE,CRIADO_EM,CRIADO_POR)
          VALUES (@user,@app,@module,@uhe,@active,@blocked,@from,@until,SYSUTCDATETIME(),@actor);
          SET @id=SCOPE_IDENTITY();
        END ELSE BEGIN
          UPDATE dbo.ENG_ACESSO_USUARIO_APLICACAO_UHE SET ATIVO=@active,BLOQUEADO=@blocked,VALIDO_DE=@from,VALIDO_ATE=@until,ALTERADO_EM=SYSUTCDATETIME(),ALTERADO_POR=@actor
          WHERE USUARIO_APLICACAO_UHE_ID=@id AND FUNCIONARIO_COD=@user AND APLICACAO_ID=@app AND UP_COD=@uhe
            AND (MODULO_ID=@module OR (MODULO_ID IS NULL AND @module IS NULL));
          IF @@ROWCOUNT=0 THROW 50002, 'Concessão não encontrada para este usuário e escopo.', 1;
        END;
        DELETE dbo.ENG_ACESSO_USUARIO_PERFIS WHERE USUARIO_APLICACAO_UHE_ID=@id AND PERFIL_ID NOT IN (SELECT CONVERT(int,value) FROM OPENJSON(@roles));
        INSERT dbo.ENG_ACESSO_USUARIO_PERFIS (USUARIO_APLICACAO_UHE_ID,PERFIL_ID,APLICACAO_ID,CRIADO_EM,CRIADO_POR)
        SELECT @id,CONVERT(int,j.value),@app,SYSUTCDATETIME(),@actor FROM OPENJSON(@roles) j
        WHERE NOT EXISTS (SELECT 1 FROM dbo.ENG_ACESSO_USUARIO_PERFIS p WHERE p.USUARIO_APLICACAO_UHE_ID=@id AND p.PERFIL_ID=CONVERT(int,j.value));
        SELECT CONVERT(varchar(20),@id) AS id;
        END;
      `);
    await transaction.commit();
    return { ...result.recordset[0], ...(grant.account ? { account: grant.account, reauthenticate: user === actor && (!grant.account.admin || !grant.account.ssoEnabled) } : {}) };
  } catch (error) {
    await transaction.rollback().catch(() => {});
    if (error.number === 50001) throw fail(error.message);
    if (error.number === 50002) throw fail(error.message, 404);
    throw error;
  }
}
/** Cria/atualiza a conta independentemente de concessões. Nunca altera senha ou identidade Azure. */
async function saveUserAccount(employeeId, payload, actorId, create = false) {
  const user = bigintId(employeeId, 'funcionário'), actor = bigintId(actorId, 'sessão');
  if (!payload || ['admin', 'ssoEnabled', 'blocked'].some(key => typeof payload[key] !== 'boolean')) {
    throw fail('Informe administrador geral, SSO habilitado e bloqueio como booleanos.');
  }
  const login = typeof payload.login === 'string' ? payload.login.trim() : '';
  if (create && (!login || login.length > 50)) throw fail('Informe um login com até 50 caracteres.');
  const pool = await getPool();
  const transaction = new sql.Transaction(pool);
  await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try {
    await new sql.Request(transaction)
      .input('user', sql.BigInt, user).input('actor', sql.BigInt, actor)
      .input('create', sql.Bit, create).input('login', sql.NVarChar(50), login)
      .input('admin', sql.Bit, payload.admin).input('ssoEnabled', sql.Bit, payload.ssoEnabled)
      .input('blocked', sql.Bit, payload.blocked).query(`
        IF NOT EXISTS (SELECT 1 FROM dbo.ENG_FUNCIONARIOS WITH (UPDLOCK,HOLDLOCK) WHERE FUNCIONARIO_COD=@user)
          THROW 50002, 'Funcionário não encontrado.', 1;
        IF @create=1 AND EXISTS (SELECT 1 FROM dbo.ENG_USUARIOS WITH (UPDLOCK,HOLDLOCK) WHERE FUNCIONARIO_COD=@user)
          THROW 50003, 'Este funcionário já possui uma conta de usuário.', 1;
        IF @create=0 AND NOT EXISTS (SELECT 1 FROM dbo.ENG_USUARIOS WITH (UPDLOCK,HOLDLOCK) WHERE FUNCIONARIO_COD=@user)
          THROW 50002, 'Conta de usuário não encontrada.', 1;
        IF @create=1 AND EXISTS (SELECT 1 FROM dbo.ENG_USUARIOS WITH (UPDLOCK,HOLDLOCK) WHERE LOWER(LTRIM(RTRIM(LOGIN)))=LOWER(@login))
          THROW 50003, 'Este login já está em uso.', 1;
        IF @ssoEnabled=1 AND NOT EXISTS (
          SELECT 1 FROM dbo.ENG_FUNCIONARIOS f LEFT JOIN dbo.ENG_USUARIOS u ON u.FUNCIONARIO_COD=f.FUNCIONARIO_COD
          WHERE f.FUNCIONARIO_COD=@user AND (u.AZURE_OID IS NOT NULL AND u.AZURE_TENANT_ID IS NOT NULL
            OR COALESCE(NULLIF(LTRIM(RTRIM(u.AZURE_UPN)),''),NULLIF(LTRIM(RTRIM(f.EMAIL)),'')) LIKE '%_@_%._%'))
          THROW 50001, 'Cadastre um e-mail válido no funcionário antes de habilitar o SSO.', 1;
        IF @create=1
          INSERT dbo.ENG_USUARIOS (FUNCIONARIO_COD,LOGIN,BLOQUEADO,ADMIN,SSO_HABILITADO,DESENVOLVEDOR,CRIADO_EM,CRIADO_POR)
          VALUES (@user,@login,@blocked,@admin,@ssoEnabled,0,SYSUTCDATETIME(),@actor);
        ELSE
          UPDATE dbo.ENG_USUARIOS SET ADMIN=@admin,SSO_HABILITADO=@ssoEnabled,BLOQUEADO=@blocked,
            ALTERADO_EM=SYSUTCDATETIME(),ALTERADO_POR=@actor
          WHERE FUNCIONARIO_COD=@user AND (ISNULL(ADMIN,0)<>@admin OR ISNULL(SSO_HABILITADO,0)<>@ssoEnabled OR ISNULL(BLOQUEADO,0)<>@blocked);
      `);
    await transaction.commit();
    return { id: user, reauthenticate: user === actor && (!payload.admin || !payload.ssoEnabled || payload.blocked) };
  } catch (error) {
    await transaction.rollback().catch(() => {});
    if (error.number === 50001) throw fail(error.message);
    if (error.number === 50002) throw fail(error.message, 404);
    if ([50003, 2601, 2627].includes(error.number)) throw fail(error.number === 50003 ? error.message : 'Já existe uma conta com esse login ou funcionário.', 409);
    throw error;
  }
}
module.exports = { getUserAccess, saveUserGrant, normalizeGrant, saveUserAccount };
