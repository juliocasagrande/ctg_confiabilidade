const { getPool, sql } = require('../config/database');

/** A concessão modular prevalece sobre a global. Grupos acrescentam permissões dentro das restrições individuais. */
async function listUserPermissions(employeeId) {
  const pool = await getPool();
  const result = await pool.request().input('user', sql.BigInt, employeeId).query(`
    SELECT DISTINCT a.CODIGO AS application,m.CODIGO AS module,m.MODULO_ID AS moduleId,
      g.UP_COD AS plantId,p.CODIGO AS permission
    FROM dbo.ENG_ACESSO_USUARIO_APLICACAO_UHE g
    JOIN dbo.ENG_USUARIOS u ON u.FUNCIONARIO_COD=g.FUNCIONARIO_COD AND u.BLOQUEADO=0 AND u.SSO_HABILITADO=1
    JOIN dbo.ENG_FUNCIONARIOS f ON f.FUNCIONARIO_COD=u.FUNCIONARIO_COD AND f.ATIVO=1
    JOIN dbo.ENG_UHES h ON h.UP_COD=g.UP_COD AND h.ATIVO=1
    JOIN dbo.ENG_ACESSO_APLICACOES a ON a.APLICACAO_ID=g.APLICACAO_ID AND a.ATIVO=1
    JOIN dbo.ENG_ACESSO_USUARIO_PERFIS up ON up.USUARIO_APLICACAO_UHE_ID=g.USUARIO_APLICACAO_UHE_ID AND up.APLICACAO_ID=g.APLICACAO_ID
    JOIN dbo.ENG_ACESSO_PERFIS r ON r.PERFIL_ID=up.PERFIL_ID AND r.APLICACAO_ID=g.APLICACAO_ID AND r.ATIVO=1
    JOIN dbo.ENG_ACESSO_PERFIL_PERMISSOES rp ON rp.PERFIL_ID=r.PERFIL_ID AND rp.APLICACAO_ID=g.APLICACAO_ID
    JOIN dbo.ENG_ACESSO_PERMISSOES p ON p.PERMISSAO_ID=rp.PERMISSAO_ID AND p.APLICACAO_ID=g.APLICACAO_ID AND p.ATIVO=1
    JOIN dbo.ENG_ACESSO_MODULOS m ON m.MODULO_ID=p.MODULO_ID AND m.APLICACAO_ID=g.APLICACAO_ID AND m.ATIVO=1
    WHERE g.FUNCIONARIO_COD=@user AND g.ATIVO=1 AND g.BLOQUEADO=0
      AND (g.VALIDO_DE IS NULL OR g.VALIDO_DE<=SYSUTCDATETIME())
      AND (g.VALIDO_ATE IS NULL OR g.VALIDO_ATE>=SYSUTCDATETIME())
      AND (g.MODULO_ID=m.MODULO_ID OR (g.MODULO_ID IS NULL AND NOT EXISTS (
        SELECT 1 FROM dbo.ENG_ACESSO_USUARIO_APLICACAO_UHE specific
        WHERE specific.FUNCIONARIO_COD=g.FUNCIONARIO_COD AND specific.APLICACAO_ID=g.APLICACAO_ID
          AND specific.UP_COD=g.UP_COD AND specific.MODULO_ID=m.MODULO_ID
      )));

    IF OBJECT_ID(N'dbo.ENG_ACESSO_PERMISSOES_GRUPO', N'V') IS NOT NULL
      EXEC sys.sp_executesql N'SELECT application,module,moduleId,plantId,permission
        FROM dbo.ENG_ACESSO_PERMISSOES_GRUPO WHERE employeeId=@user;', N'@user bigint', @user;
    ELSE
      SELECT CAST(NULL AS varchar(50)) AS application, CAST(NULL AS varchar(50)) AS module,
        CAST(NULL AS int) AS moduleId, CAST(NULL AS int) AS plantId, CAST(NULL AS varchar(50)) AS permission
      WHERE 1=0;

    /* Permissões padrão para todo usuário autenticado em todas as UHEs ativas:
       - ENGENHARIA / SIMULADOR_FID: Simulador de Cenários (VISUALIZAR, SALVAR_CENARIO)
       - ENGENHARIA / LAKEHOUSE: Supervisão e Análise Estática (VISUALIZAR)
       - ENGENHARIA / FATOR_UTILIZACAO_UGS: Supervisão (VISUALIZAR)
       Respeita eventual bloqueio/inativação explícita na UHE/módulo. */
    SELECT DISTINCT a.CODIGO AS application, m.CODIGO AS module, m.MODULO_ID AS moduleId,
      h.UP_COD AS plantId, p.CODIGO AS permission
    FROM dbo.ENG_USUARIOS u
    JOIN dbo.ENG_FUNCIONARIOS f ON f.FUNCIONARIO_COD=u.FUNCIONARIO_COD AND f.ATIVO=1
    JOIN dbo.ENG_UHES h ON h.ATIVO=1
    JOIN dbo.ENG_ACESSO_APLICACOES a ON a.CODIGO='ENGENHARIA' AND a.ATIVO=1
    JOIN dbo.ENG_ACESSO_MODULOS m ON m.APLICACAO_ID=a.APLICACAO_ID AND m.ATIVO=1
    JOIN dbo.ENG_ACESSO_PERMISSOES p ON p.APLICACAO_ID=a.APLICACAO_ID AND p.MODULO_ID=m.MODULO_ID AND p.ATIVO=1
    WHERE u.FUNCIONARIO_COD=@user AND u.BLOQUEADO=0 AND u.SSO_HABILITADO=1
      AND (
        (m.CODIGO='SIMULADOR_FID' AND p.CODIGO IN ('VISUALIZAR','SALVAR_CENARIO'))
        OR (m.CODIGO='LAKEHOUSE' AND p.CODIGO='VISUALIZAR')
        OR (m.CODIGO='FATOR_UTILIZACAO_UGS' AND p.CODIGO='VISUALIZAR')
      )
      AND NOT EXISTS (
        SELECT 1 FROM dbo.ENG_ACESSO_USUARIO_APLICACAO_UHE blk
        WHERE blk.FUNCIONARIO_COD=u.FUNCIONARIO_COD AND blk.APLICACAO_ID=a.APLICACAO_ID
          AND blk.UP_COD=h.UP_COD AND (blk.MODULO_ID=m.MODULO_ID OR blk.MODULO_ID IS NULL)
          AND (blk.ATIVO=0 OR blk.BLOQUEADO=1)
      );
  `);
  const allRows = [
    ...(result.recordsets?.[0] || []),
    ...(result.recordsets?.[1] || []),
    ...(result.recordsets?.[2] || [])
  ];
  const permissions = new Map();
  for (const row of allRows) {
    permissions.set(JSON.stringify([row.application, row.moduleId, row.plantId, row.permission]), row);
  }
  return [...permissions.values()];
}

// Toda consulta de propriedade é fixa; IDs de UHE informados pelo cliente não substituem a origem real.
const OWNERS = {
  risk: 'SELECT UHE_ID AS plantId FROM dbo.PERF_CONTROLE_RISCO WHERE ID=@id',
  planning: 'SELECT a.UHE_ID AS plantId FROM dbo.PLAN_MANUTENCAO p JOIN dbo.ENG_ATIVOS_UHE a ON a.ATIVO_UHE_ID=p.ATIVO_UHE_ID WHERE p.PLAN_ID=@id',
  unit: 'SELECT UHE_ID AS plantId FROM dbo.ENG_ATIVOS_UHE WHERE ATIVO_UHE_ID=@id',
  outage: 'SELECT a.UHE_ID AS plantId FROM dbo.PERF_ONS_SAGER s JOIN dbo.ENG_ATIVOS_UHE a ON a.ATIVO_UHE_ID=s.UG_ID WHERE s.ID=@id',
  scenario: 'SELECT UHE_ID AS plantId FROM dbo.PERF_SIMULACAO_CENARIO WHERE CENARIO_ID=@id AND ATIVO=1'
};
async function getRecordPlant(kind, id) {
  if (!Object.hasOwn(OWNERS, kind)) throw new Error('Origem de autorização inválida.');
  if (!/^[1-9]\d*$/.test(String(id)) || Number(id)>2147483647) throw Object.assign(new Error('Identificador inválido.'), { statusCode:400 });
  const pool = await getPool();
  const result = await pool.request().input('id', sql.Int, Number(id)).query(OWNERS[kind]);
  if (!result.recordset[0]) throw Object.assign(new Error('Registro não encontrado.'), { statusCode:404 });
  return result.recordset[0].plantId;
}
module.exports = { listUserPermissions, getRecordPlant };
