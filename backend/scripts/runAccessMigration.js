const fs = require('node:fs/promises');
const path = require('node:path');
const { getPool, closePool } = require('../config/database');

/**
 * Executa a migração idempotente do controle de acesso em uma única requisição.
 * O próprio SQL usa uma transação com XACT_ABORT para impedir alterações parciais.
 */
async function runAccessMigration() {
  const migrationPath = path.join(__dirname, '..', 'migrations', '001_create_access_control.sql');
  const migrationSql = await fs.readFile(migrationPath, 'utf8');

  try {
    const pool = await getPool();
    await pool.request().batch(migrationSql);

    const validation = await pool.request().query(`
      SELECT
        (SELECT COUNT(*) FROM dbo.ENG_ACESSO_APLICACOES WHERE CODIGO = 'ESCOVAS') AS aplicacoes,
        (SELECT COUNT(*) FROM dbo.ENG_ACESSO_PERFIS p
          INNER JOIN dbo.ENG_ACESSO_APLICACOES a ON a.APLICACAO_ID = p.APLICACAO_ID
          WHERE a.CODIGO = 'ESCOVAS') AS perfis,
        (SELECT COUNT(*) FROM dbo.ENG_ACESSO_PERMISSOES p
          INNER JOIN dbo.ENG_ACESSO_APLICACOES a ON a.APLICACAO_ID = p.APLICACAO_ID
          WHERE a.CODIGO = 'ESCOVAS') AS permissoes,
        (SELECT COUNT(*) FROM dbo.ENG_ACESSO_USUARIO_APLICACAO_UHE c
          INNER JOIN dbo.ENG_ACESSO_APLICACOES a ON a.APLICACAO_ID = c.APLICACAO_ID
          WHERE a.CODIGO = 'ESCOVAS') AS concessoes,
        (SELECT COUNT(*) FROM dbo.ENG_ACESSO_USUARIO_PERFIS up
          INNER JOIN dbo.ENG_ACESSO_APLICACOES a ON a.APLICACAO_ID = up.APLICACAO_ID
          WHERE a.CODIGO = 'ESCOVAS') AS perfisAtribuidos,
        (SELECT COUNT(*)
          FROM dbo.ENG_ESCOVAS_PERFIS origem
          WHERE NOT EXISTS (
            SELECT 1
            FROM dbo.ENG_ACESSO_PERFIS p
            INNER JOIN dbo.ENG_ACESSO_APLICACOES a ON a.APLICACAO_ID = p.APLICACAO_ID
            WHERE a.CODIGO = 'ESCOVAS'
              AND p.CODIGO = UPPER(REPLACE(LTRIM(RTRIM(origem.NOME)), ' ', '_'))
          )) AS perfisAusentes,
        (SELECT COUNT(*)
          FROM dbo.ENG_ACESSO origem
          WHERE origem.ESCOVAS_PERFIL_ID IS NOT NULL
            AND origem.UP_COD IS NOT NULL
            AND NOT EXISTS (
              SELECT 1
              FROM dbo.ENG_ACESSO_USUARIO_APLICACAO_UHE c
              INNER JOIN dbo.ENG_ACESSO_APLICACOES a ON a.APLICACAO_ID = c.APLICACAO_ID
              INNER JOIN dbo.ENG_ACESSO_USUARIO_PERFIS up ON up.USUARIO_APLICACAO_UHE_ID = c.USUARIO_APLICACAO_UHE_ID
              INNER JOIN dbo.ENG_ACESSO_PERFIS p ON p.PERFIL_ID = up.PERFIL_ID
              INNER JOIN dbo.ENG_ESCOVAS_PERFIS po ON po.PERFIL_ID = origem.ESCOVAS_PERFIL_ID
              WHERE a.CODIGO = 'ESCOVAS'
                AND c.FUNCIONARIO_COD = origem.FUNCIONARIO_COD
                AND c.UP_COD = origem.UP_COD
                AND p.CODIGO = UPPER(REPLACE(LTRIM(RTRIM(po.NOME)), ' ', '_'))
            )) AS atribuicoesAusentes;
    `);

    const summary = validation.recordset[0];
    console.table(validation.recordset);

    if (summary.aplicacoes !== 1 || summary.perfisAusentes !== 0 || summary.atribuicoesAusentes !== 0) {
      throw new Error('A validação encontrou inconsistências nos dados migrados.');
    }
  } finally {
    await closePool();
  }
}

runAccessMigration().catch((error) => {
  console.error(`Não foi possível executar a migração de acesso: ${error.message}`);
  process.exitCode = 1;
});
