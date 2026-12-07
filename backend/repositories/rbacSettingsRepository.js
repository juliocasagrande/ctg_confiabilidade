const { sql, getPool } = require('../config/database');

// Identificadores SQL vêm exclusivamente deste catálogo fixo, nunca do payload.
const ENTITIES = Object.freeze({
  applications: { table: 'ENG_ACESSO_APLICACOES', key: 'APLICACAO_ID', codeLength: 50 },
  modules: { table: 'ENG_ACESSO_MODULOS', key: 'MODULO_ID', codeLength: 50, application: true },
  permissions: { table: 'ENG_ACESSO_PERMISSOES', key: 'PERMISSAO_ID', codeLength: 80, application: true, module: true },
  roles: { table: 'ENG_ACESSO_PERFIS', key: 'PERFIL_ID', codeLength: 80, application: true }
});
const error = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });

/** Valida chaves int sem coerção de valores vazios, decimais ou booleanos. */
function integerId(value) {
  if (!/^[1-9]\d*$/.test(String(value)) || Number(value) > 2147483647) throw error('Identificador inválido.');
  return Number(value);
}
function requiredText(value, label, max) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) throw error(`${label} é obrigatório e deve ter até ${max} caracteres.`);
  return value.trim();
}
/** Normaliza os campos comuns e as relações da estrutura RBAC. */
function normalizeRbacEntity(kind, payload) {
  const config = Object.hasOwn(ENTITIES, kind) ? ENTITIES[kind] : null;
  if (!config) throw error('Cadastro RBAC inexistente.', 404);
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw error('Cadastro inválido.');
  const code = requiredText(payload.code, 'Código', config.codeLength).toUpperCase();
  if (!/^[A-Z0-9_.-]+$/.test(code)) throw error('O código deve conter letras, números, ponto, hífen ou sublinhado.');
  if (typeof payload.active !== 'boolean') throw error('Informe o estado ativo do cadastro.');
  const description = payload.description == null || payload.description === '' ? null : requiredText(payload.description, 'Descrição', 500);
  const entity = { code, name: requiredText(payload.name, 'Nome', 120), description, active: payload.active };
  if (config.application) entity.applicationId = integerId(payload.applicationId);
  if (config.module) entity.moduleId = integerId(payload.moduleId);
  if (kind === 'roles') {
    if (!Array.isArray(payload.permissionIds) || payload.permissionIds.length > 1000) throw error('Selecione até 1000 permissões.');
    entity.permissionIds = [...new Set(payload.permissionIds.map(integerId))];
  }
  return entity;
}

/** Retorna aplicações, módulos, regras e perfis com auditoria, sem dados de contas. */
async function listRbacStructure() {
  const pool = await getPool();
  const queries = Object.entries(ENTITIES).map(([, config]) => `
    SELECT e.${config.key} AS id, e.CODIGO AS code, e.NOME AS name, e.DESCRICAO AS description, e.ATIVO AS active,
      ${config.application ? 'e.APLICACAO_ID AS applicationId,' : ''}
      ${config.module ? 'e.MODULO_ID AS moduleId,' : ''}
      e.CRIADO_EM AS createdAt, CONVERT(varchar(20),e.CRIADO_POR) AS createdBy, c.NOME AS createdByName,
      e.ALTERADO_EM AS updatedAt, CONVERT(varchar(20),e.ALTERADO_POR) AS updatedBy, a.NOME AS updatedByName
    FROM dbo.${config.table} e
    LEFT JOIN dbo.ENG_FUNCIONARIOS c ON c.FUNCIONARIO_COD=e.CRIADO_POR
    LEFT JOIN dbo.ENG_FUNCIONARIOS a ON a.FUNCIONARIO_COD=e.ALTERADO_POR
    ORDER BY e.NOME, e.${config.key};`);
  const result = await pool.request().query(queries.join('\n') + `
    SELECT PERFIL_ID AS roleId, PERMISSAO_ID AS permissionId, APLICACAO_ID AS applicationId,
      CRIADO_EM AS createdAt, CONVERT(varchar(20),CRIADO_POR) AS createdBy
    FROM dbo.ENG_ACESSO_PERFIL_PERMISSOES;
    IF COL_LENGTH('dbo.ENG_ACESSO_USUARIO_APLICACAO_UHE','MODULO_ID') IS NOT NULL
      EXEC(N'SELECT p.PERFIL_ID AS roleId,g.MODULO_ID AS moduleId,COUNT(*) AS grantCount
        FROM dbo.ENG_ACESSO_USUARIO_PERFIS p
        JOIN dbo.ENG_ACESSO_USUARIO_APLICACAO_UHE g ON g.USUARIO_APLICACAO_UHE_ID=p.USUARIO_APLICACAO_UHE_ID AND g.APLICACAO_ID=p.APLICACAO_ID
        GROUP BY p.PERFIL_ID,g.MODULO_ID;');
    ELSE
      SELECT PERFIL_ID AS roleId,CAST(NULL AS int) AS moduleId,COUNT(*) AS grantCount
      FROM dbo.ENG_ACESSO_USUARIO_PERFIS GROUP BY PERFIL_ID;
    IF OBJECT_ID(N'dbo.ENG_ACESSO_PERMISSOES_GRUPO', N'V') IS NOT NULL
      EXEC sys.sp_executesql N'SELECT PERFIL_ID AS roleId,MODULO_ID AS moduleId,COUNT(*) AS grantCount
        FROM dbo.ENG_ACESSO_GRUPO_PERFIS GROUP BY PERFIL_ID,MODULO_ID;';`);
  const keys = [...Object.keys(ENTITIES), 'rolePermissions', 'roleAssignments'];
  const data = Object.fromEntries(keys.map((key, index) => [key, result.recordsets[index]]));
  data.roleAssignments = [...(data.roleAssignments || []), ...(result.recordsets[keys.length] || [])];
  return data;
}

/** Insere/edita a estrutura e a matriz perfil-permissão em uma única transação. */
async function saveRbacEntity(kind, key, payload, actorId) {
  const entity = normalizeRbacEntity(kind, payload);
  const config = ENTITIES[kind];
  const parsedKey = key == null ? null : integerId(key);
  const actor = String(actorId ?? '');
  if (!/^[1-9]\d*$/.test(actor) || BigInt(actor) > 9223372036854775807n) throw error('Sessão inválida.', 401);
  const pool = await getPool();
  const transaction = new sql.Transaction(pool);
  await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try {
    const request = new sql.Request(transaction)
      .input('id', sql.Int, parsedKey).input('actor', sql.BigInt, actor)
      .input('code', sql.VarChar(config.codeLength), entity.code)
      .input('name', sql.NVarChar(120), entity.name)
      .input('description', sql.NVarChar(500), entity.description)
      .input('active', sql.Bit, entity.active);
    let validation = '';
    if (config.application) {
      request.input('applicationId', sql.Int, entity.applicationId);
      validation += `IF NOT EXISTS (SELECT 1 FROM dbo.ENG_ACESSO_APLICACOES WHERE APLICACAO_ID=@applicationId) THROW 50001, 'Aplicação inexistente.', 1;
        IF @id IS NOT NULL AND EXISTS (SELECT 1 FROM dbo.${config.table} WHERE ${config.key}=@id AND APLICACAO_ID<>@applicationId) THROW 50001, 'A aplicação de um cadastro existente não pode mudar.', 1;`;
    }
    if (config.module) {
      request.input('moduleId', sql.Int, entity.moduleId);
      validation += `IF NOT EXISTS (SELECT 1 FROM dbo.ENG_ACESSO_MODULOS WHERE MODULO_ID=@moduleId AND APLICACAO_ID=@applicationId) THROW 50001, 'O módulo deve pertencer à aplicação.', 1;`;
    }
    if (kind === 'roles') {
      request.input('permissionIds', sql.NVarChar(sql.MAX), JSON.stringify(entity.permissionIds));
      validation += `IF EXISTS (SELECT 1 FROM OPENJSON(@permissionIds) j LEFT JOIN dbo.ENG_ACESSO_PERMISSOES p ON p.PERMISSAO_ID=CONVERT(int,j.value) AND p.APLICACAO_ID=@applicationId WHERE p.PERMISSAO_ID IS NULL) THROW 50001, 'Todas as permissões devem pertencer à aplicação do perfil.', 1;`;
    }
    const columns = ['CODIGO', 'NOME', 'DESCRICAO', 'ATIVO'];
    const values = ['@code', '@name', '@description', '@active'];
    if (config.application) { columns.push('APLICACAO_ID'); values.push('@applicationId'); }
    if (config.module) { columns.push('MODULO_ID'); values.push('@moduleId'); }
    const associations = kind !== 'roles' ? '' : `
      DELETE dbo.ENG_ACESSO_PERFIL_PERMISSOES WHERE PERFIL_ID=@id AND PERMISSAO_ID NOT IN (SELECT CONVERT(int,value) FROM OPENJSON(@permissionIds));
      INSERT dbo.ENG_ACESSO_PERFIL_PERMISSOES (PERFIL_ID,PERMISSAO_ID,APLICACAO_ID,CRIADO_EM,CRIADO_POR)
      SELECT @id,CONVERT(int,j.value),@applicationId,SYSUTCDATETIME(),@actor FROM OPENJSON(@permissionIds) j
      WHERE NOT EXISTS (SELECT 1 FROM dbo.ENG_ACESSO_PERFIL_PERMISSOES p WHERE p.PERFIL_ID=@id AND p.PERMISSAO_ID=CONVERT(int,j.value));`;
    const result = await request.query(`
      ${validation}
      IF @id IS NULL BEGIN
        INSERT dbo.${config.table} (${columns.join(',')},CRIADO_EM,CRIADO_POR)
        VALUES (${values.join(',')},SYSUTCDATETIME(),@actor);
        SET @id=SCOPE_IDENTITY();
      END ELSE BEGIN
        UPDATE dbo.${config.table} SET ${columns.map((column, i) => `${column}=${values[i]}`).join(',')},ALTERADO_EM=SYSUTCDATETIME(),ALTERADO_POR=@actor WHERE ${config.key}=@id;
        IF @@ROWCOUNT=0 THROW 50002, 'Cadastro não encontrado.', 1;
      END;
      ${associations}
      SELECT @id AS id;`);
    await transaction.commit();
    return result.recordset[0];
  } catch (failure) {
    await transaction.rollback().catch(() => {});
    if (failure.number === 50001) throw error(failure.message);
    if (failure.number === 50002) throw error(failure.message, 404);
    throw failure;
  }
}

module.exports = { listRbacStructure, saveRbacEntity, normalizeRbacEntity };
