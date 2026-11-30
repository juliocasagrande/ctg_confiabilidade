const { getPool, closePool } = require('../config/database');

/** Diagnóstico somente leitura do esquema SQL Server para integração ONS/FID/Manutenções. */
async function inspectOnsIntegrationSchema() {
  try {
    const pool = await getPool();
    const result = await pool.request().query(`
      SELECT s.name AS schema_name, o.type_desc, o.name
      FROM sys.objects o
      JOIN sys.schemas s ON o.schema_id = s.schema_id
      WHERE o.type IN ('U', 'V', 'P', 'FN', 'IF', 'TF')
        AND (o.name LIKE '%PERF%' OR o.name LIKE '%PLAN%' OR o.name LIKE '%ONS%'
             OR o.name LIKE '%KPI%' OR o.name LIKE '%FID%' OR o.name LIKE '%DISP%'
             OR o.name IN ('ENG_UHES','ENG_UGS','ENG_UG_ONS_NAME','ENG_ATIVOS_UHE'))
      ORDER BY o.type_desc, o.name;

      SELECT TABLE_NAME, ORDINAL_POSITION, COLUMN_NAME, DATA_TYPE, CHARACTER_MAXIMUM_LENGTH, IS_NULLABLE
      FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_NAME IN (
        'ENG_UHES', 'ENG_UGS', 'ENG_UG_ONS_NAME', 'ENG_ATIVOS_UHE',
        'PERF_KPI_PARAMETROS', 'PERF_METAS_CTG', 'PERF_ONS_SAGER',
        'PLAN_MANUTENCAO', 'PLAN_MANUTENCAO_PERIODO', 'PLAN_MANUTENCAO_TIPOS', 'PLAN_MANUTENCAO_ESTADOS'
      )
      ORDER BY TABLE_NAME, ORDINAL_POSITION;

      SELECT o.name, o.type_desc, m.definition
      FROM sys.sql_modules m
      JOIN sys.objects o ON o.object_id = m.object_id
      WHERE o.name IN (
        'vPERF_KPI_PARAMETROS_ANUAL',
        'vPERF_KPI_PARAMETROS_MENSAL',
        'vPERF_ONS_SAGER_PARAMETROS',
        'vPERF_DISPONIBILIDADE_UGS',
        'vPLAN_MANUTENCAO_UGS'
      )
      ORDER BY o.name;

      SELECT UP_COD, ORDEM, SIGLA, PREFIXO, NOME_CURTO, ONS_NAME, POTENCIA, POTENCIA_ONS, NR_UGS, NR_UGS_ONS, POLO, POLO_NOME, ATIVO
      FROM dbo.ENG_UHES
      ORDER BY ORDEM, UP_COD;

      SELECT * FROM dbo.PLAN_MANUTENCAO_TIPOS ORDER BY TIPO_ID;
      SELECT * FROM dbo.PLAN_MANUTENCAO_ESTADOS ORDER BY ESTADO_ID;
    `);

    console.log('=== OBJETOS RELACIONADOS ===');
    console.table(result.recordsets[0]);
    console.log('=== COLUNAS ===');
    console.table(result.recordsets[1]);
    console.log('=== DEFINICOES DE VIEWS ===');
    for (const row of result.recordsets[2]) {
      console.log(`\n--- ${row.name} (${row.type_desc}) ---\n${row.definition}`);
    }
    console.log('=== ENG_UHES ===');
    console.table(result.recordsets[3]);
    console.log('=== PLAN_MANUTENCAO_TIPOS ===');
    console.table(result.recordsets[4]);
    console.log('=== PLAN_MANUTENCAO_ESTADOS ===');
    console.table(result.recordsets[5]);
  } finally {
    await closePool();
  }
}

inspectOnsIntegrationSchema().catch((error) => {
  console.error(`Não foi possível consultar o esquema: ${error.message}`);
  process.exitCode = 1;
});
