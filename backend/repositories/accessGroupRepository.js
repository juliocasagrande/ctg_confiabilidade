const { getPool, sql } = require('../config/database');
const { fail, bigintId, intId } = require('./accessValidation');

async function requireGroupSchema(pool) {
  const result = await pool.request().query(`
    SELECT OBJECT_ID(N'dbo.ENG_ACESSO_PERMISSOES_GRUPO', N'V') AS groupView;
  `);
  if (!result.recordset[0]?.groupView) throw fail('O banco ainda precisa da migração de grupos de usuários.', 503);
}

async function listAccessGroups() {
  const pool = await getPool();
  await requireGroupSchema(pool);
  const { recordsets } = await pool.request().query(`
    SELECT GRUPO_ID AS id,NOME AS name,ATIVO AS active,CONVERT(varchar(18),CONVERT(binary(8),VERSAO),1) AS version
    FROM dbo.ENG_ACESSO_GRUPOS ORDER BY NOME;
    SELECT GRUPO_ID AS groupId,CONVERT(varchar(20),FUNCIONARIO_COD) AS userId
    FROM dbo.ENG_ACESSO_GRUPO_USUARIOS;
    SELECT GRUPO_ID AS groupId,MODULO_ID AS moduleId,UP_COD AS uheId,PERFIL_ID AS roleId
    FROM dbo.ENG_ACESSO_GRUPO_PERFIS;
    SELECT CONVERT(varchar(20),f.FUNCIONARIO_COD) AS id,f.NOME AS name,u.LOGIN AS login,
      f.ATIVO AS active,u.BLOQUEADO AS blocked
    FROM dbo.ENG_USUARIOS u JOIN dbo.ENG_FUNCIONARIOS f ON f.FUNCIONARIO_COD=u.FUNCIONARIO_COD
    ORDER BY f.NOME,u.LOGIN;
    SELECT UP_COD AS id,NOME AS name,ATIVO AS active FROM dbo.ENG_UHES ORDER BY NOME;
  `);
  const [groups, members, grants, users, uhes] = recordsets;
  return { groups, members, grants, users, uhes };
}

function normalizeAccessGroup(payload, editing) {
  if (typeof payload?.name !== 'string' || !payload.name.trim() || payload.name.trim().length > 120) {
    throw fail('Informe um nome de grupo com até 120 caracteres.');
  }
  if (typeof payload.active !== 'boolean' || !Array.isArray(payload.memberIds) || !Array.isArray(payload.grants)) {
    throw fail('Informe a situação, os usuários e os perfis do grupo.');
  }
  if (editing && (typeof payload.version !== 'string' || !/^0x[0-9a-f]{16}$/i.test(payload.version))) {
    throw fail('Recarregue o grupo para obter a versão atual antes de editar.');
  }
  const memberIds = [...new Set(payload.memberIds.map(id => bigintId(id, 'usuário do grupo')))];
  const grants = new Map();
  for (const item of payload.grants) {
    if (!item || !Object.hasOwn(item, 'uheId')) throw fail('Informe a UHE ou todas as UHEs para cada perfil.');
    const moduleId = intId(item.moduleId, 'página');
    const uheId = item.uheId === null ? null : intId(item.uheId, 'UHE');
    const roleId = intId(item.roleId, 'perfil');
    grants.set(`${moduleId}/${uheId}/${roleId}`, { moduleId, uheId, roleId });
  }
  return { name: payload.name.trim(), active: payload.active, memberIds, grants: [...grants.values()], version: editing ? payload.version : null };
}

/** Salva o grupo, os membros e os perfis na mesma transação. */
async function saveAccessGroup(key, payload, actorId) {
  const id = key == null ? null : intId(key, 'grupo');
  const actor = bigintId(actorId, 'sessão');
  const group = normalizeAccessGroup(payload, id !== null);
  const pool = await getPool();
  await requireGroupSchema(pool);
  const transaction = new sql.Transaction(pool);
  await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try {
    const { recordset } = await new sql.Request(transaction)
      .input('id', sql.Int, id).input('actor', sql.BigInt, actor).input('name', sql.NVarChar(120), group.name)
      .input('active', sql.Bit, group.active).input('version', sql.VarChar(18), group.version)
      .input('members', sql.NVarChar(sql.MAX), JSON.stringify(group.memberIds))
      .input('grants', sql.NVarChar(sql.MAX), JSON.stringify(group.grants)).query(`
        IF @id IS NULL BEGIN
          INSERT dbo.ENG_ACESSO_GRUPOS (NOME,ATIVO,CRIADO_EM,CRIADO_POR) VALUES (@name,@active,SYSUTCDATETIME(),@actor);
          SET @id=SCOPE_IDENTITY();
        END ELSE BEGIN
          UPDATE dbo.ENG_ACESSO_GRUPOS SET NOME=@name,ATIVO=@active,ALTERADO_EM=SYSUTCDATETIME(),ALTERADO_POR=@actor
          WHERE GRUPO_ID=@id AND VERSAO=CONVERT(binary(8),@version,1);
          IF @@ROWCOUNT=0 THROW 50003, 'O grupo mudou desde que foi aberto. Recarregue para editar a versão atual.', 1;
        END;

        DECLARE @requestedMembers TABLE (userId bigint NOT NULL PRIMARY KEY);
        INSERT @requestedMembers SELECT CONVERT(bigint,value) FROM OPENJSON(@members);
        IF EXISTS (SELECT 1 FROM @requestedMembers rm WHERE NOT EXISTS (
          SELECT 1 FROM dbo.ENG_USUARIOS u WHERE u.FUNCIONARIO_COD=rm.userId
        )) THROW 50001, 'Selecione usuários com conta cadastrada.', 1;

        DECLARE @requestedGrants TABLE (moduleId int NOT NULL, uheId int NULL, roleId int NOT NULL);
        INSERT @requestedGrants SELECT moduleId,uheId,roleId
        FROM OPENJSON(@grants) WITH (moduleId int,uheId int,roleId int);

        IF EXISTS (
          SELECT 1 FROM @requestedGrants rg
          WHERE NOT EXISTS (
            SELECT 1 FROM dbo.ENG_ACESSO_MODULOS m
            JOIN dbo.ENG_ACESSO_PERFIS r ON r.PERFIL_ID=rg.roleId AND r.APLICACAO_ID=m.APLICACAO_ID
            JOIN dbo.ENG_ACESSO_PERFIL_PERMISSOES rp ON rp.PERFIL_ID=r.PERFIL_ID AND rp.APLICACAO_ID=r.APLICACAO_ID
            JOIN dbo.ENG_ACESSO_PERMISSOES p ON p.PERMISSAO_ID=rp.PERMISSAO_ID AND p.APLICACAO_ID=rp.APLICACAO_ID
              AND p.MODULO_ID=m.MODULO_ID
            WHERE m.MODULO_ID=rg.moduleId AND (rg.uheId IS NULL OR EXISTS (
              SELECT 1 FROM dbo.ENG_UHES h WHERE h.UP_COD=rg.uheId AND h.ATIVO=1
            ))
          ) AND NOT EXISTS (
            SELECT 1 FROM dbo.ENG_ACESSO_GRUPO_PERFIS old
            WHERE old.GRUPO_ID=@id AND old.MODULO_ID=rg.moduleId AND old.PERFIL_ID=rg.roleId
              AND (old.UP_COD=rg.uheId OR (old.UP_COD IS NULL AND rg.uheId IS NULL))
          )
        ) THROW 50001, 'Selecione perfis da página e uma UHE ativa ou todas as UHEs.', 1;

        DELETE gu FROM dbo.ENG_ACESSO_GRUPO_USUARIOS gu WHERE gu.GRUPO_ID=@id AND NOT EXISTS (
          SELECT 1 FROM @requestedMembers rm WHERE rm.userId=gu.FUNCIONARIO_COD
        );
        INSERT dbo.ENG_ACESSO_GRUPO_USUARIOS (GRUPO_ID,FUNCIONARIO_COD)
        SELECT @id,rm.userId FROM @requestedMembers rm WHERE NOT EXISTS (
          SELECT 1 FROM dbo.ENG_ACESSO_GRUPO_USUARIOS gu WHERE gu.GRUPO_ID=@id AND gu.FUNCIONARIO_COD=rm.userId
        );

        DELETE gp FROM dbo.ENG_ACESSO_GRUPO_PERFIS gp WHERE gp.GRUPO_ID=@id AND NOT EXISTS (
          SELECT 1 FROM @requestedGrants rg WHERE rg.moduleId=gp.MODULO_ID AND rg.roleId=gp.PERFIL_ID
            AND (rg.uheId=gp.UP_COD OR (rg.uheId IS NULL AND gp.UP_COD IS NULL))
        );
        INSERT dbo.ENG_ACESSO_GRUPO_PERFIS (GRUPO_ID,APLICACAO_ID,MODULO_ID,UP_COD,PERFIL_ID)
        SELECT @id,m.APLICACAO_ID,rg.moduleId,rg.uheId,rg.roleId
        FROM @requestedGrants rg JOIN dbo.ENG_ACESSO_MODULOS m ON m.MODULO_ID=rg.moduleId
        WHERE NOT EXISTS (
          SELECT 1 FROM dbo.ENG_ACESSO_GRUPO_PERFIS gp WHERE gp.GRUPO_ID=@id AND gp.MODULO_ID=rg.moduleId AND gp.PERFIL_ID=rg.roleId
            AND (gp.UP_COD=rg.uheId OR (gp.UP_COD IS NULL AND rg.uheId IS NULL))
        );
        SELECT @id AS id;
      `);
    await transaction.commit();
    return recordset[0];
  } catch (error) {
    await transaction.rollback().catch(() => {});
    if (error.number === 50001) throw fail(error.message);
    if (error.number === 50003) throw fail(error.message, 409);
    if ([2601, 2627].includes(error.number)) throw fail('Já existe um grupo com esse nome.', 409);
    throw error;
  }
}

module.exports = { listAccessGroups, saveAccessGroup };
