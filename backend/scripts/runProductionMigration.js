const fs = require('node:fs/promises');
const path = require('node:path');
require('dotenv').config({ path: path.resolve(__dirname, '..', '..', '.env'), quiet: true });
if (!process.env.SQL_REQUEST_TIMEOUT_MS) process.env.SQL_REQUEST_TIMEOUT_MS = '180000';

const { getPool, closePool } = require('../config/database');
const { EXPECTED_INDEXES, runPerformanceIndexesMigration } = require('./runPerformanceIndexesMigration');
const { runOnsSqlSync } = require('./runOnsSqlSync');

const MIGRATIONS_DIR = path.resolve(__dirname, '..', 'migrations');

const REQUIRED_NEW_TABLES = [
  'PERF_SIMULACAO_CENARIO',
  'PERF_SIMULACAO_CENARIO_EVENTO',
  'PERF_SIMULACAO_CENARIO_COMPARTILHAMENTO',
  'PLAN_MPP_CONFIG_UHE',
  'PLAN_MPP_CONFIG_UG',
  'PLAN_MPP_AUTO_ORIGEM',
  'ENG_SESSOES_REVOGADAS',
  'ENG_ACESSO_GRUPOS',
  'ENG_ACESSO_GRUPO_USUARIOS',
  'ENG_ACESSO_GRUPO_PERFIS'
];

const REQUIRED_VIEWS = [
  'vPERF_ONS_PARAMETROS_TOTAL_MES',
  'vPERF_PARAMETROS_60_MESES',
  'vPERF_KPI_PARAMETROS_ANUAL',
  'vPERF_KPI_PARAMETROS_MENSAL',
  'vPERF_KPI_CONSUMO_HORAS',
  'vPERF_DISPONIBILIDADE_UGS',
  'vPERF_DISPONIBILIDADE_UGS_BASELINE',
  'vPLAN_CONSUMO_HORAS'
];

const REQUIRED_PERMISSIONS = ['VISUALIZAR', 'SALVAR_CENARIO', 'GRAVAR_PRODUCAO']; // módulo PLANEJAMENTO/SIMULADOR_FID
const REQUIRED_PROFILES = ['SIMULADOR', 'PUBLICADOR_FID'];

function splitSqlBatches(script) {
  return String(script)
    .split(/^\s*GO\s*$/gim)
    .map((b) => b.trim())
    .filter(Boolean);
}

async function runSqlFile(pool, filename) {
  const fullPath = path.join(MIGRATIONS_DIR, filename);
  const content = await fs.readFile(fullPath, 'utf8');
  const batches = splitSqlBatches(content);
  for (let i = 0; i < batches.length; i += 1) {
    await pool.request().batch(batches[i]);
  }
  return batches.length;
}

/** Inspeciona pré-requisitos e estado atual do banco sem realizar escritas. */
async function inspectDatabaseState(pool) {
  const indexList = EXPECTED_INDEXES.map((n) => `'${n}'`).join(', ');
  const res = await pool.request().query(`
    SELECT
      DB_NAME() AS databaseName,
      @@SERVERNAME AS serverName,
      CAST(SERVERPROPERTY('Edition') AS nvarchar(128)) AS edition,
      CAST(SERVERPROPERTY('ProductVersion') AS nvarchar(64)) AS productVersion,
      CAST(SERVERPROPERTY('ProductLevel') AS nvarchar(32)) AS productLevel,
      (SELECT compatibility_level FROM sys.databases WHERE name = DB_NAME()) AS compatibilityLevel;

    SELECT
      CASE WHEN OBJECT_ID('dbo.ENG_ACESSO_APLICACOES', 'U') IS NOT NULL THEN 1 ELSE 0 END AS has001Access,
      CASE WHEN OBJECT_ID('dbo.PERF_CONTROLE_RISCO_NUMERACAO', 'U') IS NOT NULL THEN 1 ELSE 0 END AS has002RiskNum,
      CASE WHEN COL_LENGTH('dbo.PERF_CONTROLE_RISCO', 'CRIADO_EM') IS NOT NULL THEN 1 ELSE 0 END AS has003RiskAudit,
      CASE WHEN COL_LENGTH('dbo.ENG_ACESSO_PERFIS', 'CRIADO_EM') IS NOT NULL THEN 1 ELSE 0 END AS has004AccessAudit,
      CASE WHEN COL_LENGTH('dbo.ENG_ACESSO_USUARIO_APLICACAO_UHE', 'MODULO_ID') IS NOT NULL THEN 1 ELSE 0 END AS has005AccessModules,
      CASE WHEN COL_LENGTH('dbo.PERF_SIMULACAO_CENARIO_COMPARTILHAMENTO', 'PERMISSAO') IS NOT NULL THEN 1 ELSE 0 END AS has017SharePermission,
      CASE WHEN OBJECT_ID('dbo.ENG_ACESSO_PERMISSOES_GRUPO', 'V') IS NOT NULL THEN 1 ELSE 0 END AS has018Groups;

    SELECT name
    FROM sys.tables
    WHERE name IN (${REQUIRED_NEW_TABLES.map((t) => `'${t}'`).join(', ')})
    ORDER BY name;

    SELECT o.name,
      CASE WHEN m.definition LIKE '%NUM_TEIFA_POND%' THEN 1 ELSE 0 END AS hasWeightedFormula,
      CASE WHEN m.definition LIKE '%FROM ![Engenharia!]%' ESCAPE '!'
             OR m.definition LIKE '%JOIN ![Engenharia!]%' ESCAPE '!' THEN 1 ELSE 0 END AS hasHardcodedDb
    FROM sys.objects o
    JOIN sys.sql_modules m ON m.object_id = o.object_id
    WHERE o.name IN (${REQUIRED_VIEWS.map((v) => `'${v}'`).join(', ')})
    ORDER BY o.name;

    SELECT p.CODIGO
    FROM dbo.ENG_ACESSO_PERMISSOES p
    JOIN dbo.ENG_ACESSO_APLICACOES a ON a.APLICACAO_ID = p.APLICACAO_ID
    JOIN dbo.ENG_ACESSO_MODULOS mo ON mo.MODULO_ID = p.MODULO_ID AND mo.CODIGO = 'SIMULADOR_FID'
    WHERE a.CODIGO = 'PLANEJAMENTO' AND p.CODIGO IN (${REQUIRED_PERMISSIONS.map((c) => `'${c}'`).join(', ')})
    ORDER BY p.CODIGO;

    SELECT pf.CODIGO
    FROM dbo.ENG_ACESSO_PERFIS pf
    JOIN dbo.ENG_ACESSO_APLICACOES a ON a.APLICACAO_ID = pf.APLICACAO_ID
    WHERE a.CODIGO = 'PLANEJAMENTO' AND pf.CODIGO IN (${REQUIRED_PROFILES.map((c) => `'${c}'`).join(', ')})
    ORDER BY pf.CODIGO;

    SELECT name FROM sys.indexes WHERE name IN (${indexList}) ORDER BY name;

    SELECT
      (SELECT COUNT(*) FROM dbo.PERF_ONS_PARAMETROS WHERE ANO < 2020) AS onsParamPre2020,
      (SELECT COUNT(*) FROM dbo.PERF_ONS_PARAMETROS WHERE ANO >= 2020) AS onsParam2020Plus,
      (SELECT COUNT(*) FROM dbo.PERF_ONS_TAXAS) AS onsTaxas,
      (SELECT COUNT(*) FROM dbo.PERF_KPI_PARAMETROS WHERE ORIGEM = 'ONS') AS kpiOns,
      (SELECT COUNT(*) FROM dbo.PERF_KPI_PARAMETROS) AS kpiTotal;
  `);

  const info = res.recordsets[0][0];
  const baseline = res.recordsets[1][0];
  const existingTables = res.recordsets[2].map((r) => r.name);
  const views = res.recordsets[3];
  const permissions = res.recordsets[4].map((r) => r.CODIGO);
  const profiles = res.recordsets[5].map((r) => r.CODIGO);
  const indexes = res.recordsets[6].map((r) => r.name);
  const counts = res.recordsets[7][0];

  const viewsAligned = REQUIRED_VIEWS.every((vName) => {
    const row = views.find((v) => v.name === vName);
    if (!row || row.hasHardcodedDb) return false;
    if (vName === 'vPERF_ONS_PARAMETROS_TOTAL_MES' || vName === 'vPERF_PARAMETROS_60_MESES') {
      return Boolean(row.hasWeightedFormula);
    }
    return true;
  });

  return {
    info,
    baseline,
    migrations: {
      m006FidScenarios: ['PERF_SIMULACAO_CENARIO', 'PERF_SIMULACAO_CENARIO_EVENTO', 'PERF_SIMULACAO_CENARIO_COMPARTILHAMENTO'].every((t) => existingTables.includes(t)),
      m007OnsViews: viewsAligned,
      m008MppParameters: ['PLAN_MPP_CONFIG_UHE', 'PLAN_MPP_CONFIG_UG', 'PLAN_MPP_AUTO_ORIGEM'].every((t) => existingTables.includes(t)),
      m009PlanningPermissions:
        REQUIRED_PERMISSIONS.every((c) => permissions.includes(c))
        && REQUIRED_PROFILES.every((c) => profiles.includes(c)),
      m010PerformanceIndexes: EXPECTED_INDEXES.every((idx) => indexes.includes(idx)),
      m013SessionRevocations: existingTables.includes('ENG_SESSOES_REVOGADAS'),
      m017SharePermission: Boolean(baseline.has017SharePermission),
      m018Groups: Boolean(baseline.has018Groups) && ['ENG_ACESSO_GRUPOS', 'ENG_ACESSO_GRUPO_USUARIOS', 'ENG_ACESSO_GRUPO_PERFIS'].every((t) => existingTables.includes(t))
    },
    counts: {
      tablesPresent: `${existingTables.length}/${REQUIRED_NEW_TABLES.length}`,
      indexesPresent: `${indexes.length}/${EXPECTED_INDEXES.length}`,
      permissionsPresent: `${permissions.length}/${REQUIRED_PERMISSIONS.length}`,
      profilesPresent: `${profiles.length}/${REQUIRED_PROFILES.length}`,
      ...counts
    },
    views
  };
}

/** Executa smoke test de leitura em todas as views atualizadas pela Migration 007. */
async function smokeTestViews(pool) {
  const results = [];
  for (const viewName of REQUIRED_VIEWS) {
    const start = Date.now();
    const res = await pool.request().query(`SELECT TOP 1 * FROM dbo.[${viewName}];`);
    results.push({ view: viewName, ok: true, sampleRows: res.recordset.length, elapsedMs: Date.now() - start });
  }
  return results;
}

/**
 * Orquestrador completo da migração de banco para produção (idempotente):
 *  1. Valida SQL Server >= compat 130 e baseline (001..005).
 *  2. Aplica Migrations 006 -> 007 -> 008 -> 009 -> 010.
 *  3. Sincroniza Parquets ONS/MME -> SQL Server (substituindo 2020+ e preservando <2020 por padrão).
 *  4. Valida todos os objetos criados e executa smoke test nas 5 views ONS/KPI.
 */
async function runProductionMigration({
  dryRun = false,
  confirmProd = false,
  skipIndexes = false,
  skipOnsSync = false,
  downloadOns = false,
  replaceAllOnsParams = false,
  reportPath = null
} = {}) {
  const startedAt = new Date().toISOString();
  const pool = await getPool();
  try {
    const before = await inspectDatabaseState(pool);
    const dbName = before.info.databaseName;
    const isTestDb = /teste|homolog|dev|stage/i.test(dbName);

    console.log('========================================================================');
    console.log(`MIGRAÇÃO DE BANCO DE DADOS — ${before.info.serverName} / ${dbName}`);
    console.log(`SQL Server: ${before.info.edition} ${before.info.productVersion} (${before.info.productLevel}) | Compat: ${before.info.compatibilityLevel}`);
    console.log(`Modo: ${dryRun ? 'DRY-RUN (somente leitura)' : 'EXECUÇÃO REAL'}`);
    console.log('========================================================================');

    if (before.info.compatibilityLevel < 130) {
      throw new Error(`Nível de compatibilidade ${before.info.compatibilityLevel} insuficiente (requer >= 130 para OPENJSON).`);
    }

    const missingBaseline = Object.entries(before.baseline)
      .filter(([, ok]) => !ok)
      .map(([k]) => k);
    if (missingBaseline.length) {
      throw new Error(`Pré-requisitos 001..005 ausentes no banco ${dbName}: ${missingBaseline.join(', ')}`);
    }

    console.log('\n[Estado pré-migração]');
    console.table([
      { etapa: '006 - Cenários Simulador FID', aplicada: before.migrations.m006FidScenarios ? 'SIM' : 'PENDENTE' },
      { etapa: '007 - Views Regulatórias ONS/KPI', aplicada: before.migrations.m007OnsViews ? 'SIM' : 'PENDENTE' },
      { etapa: '008 - Parâmetros MPP Automático', aplicada: before.migrations.m008MppParameters ? 'SIM' : 'PENDENTE' },
      { etapa: '009 - Módulo RBAC Simulador FID', aplicada: before.migrations.m009PlanningPermissions ? 'SIM' : 'PENDENTE' },
      { etapa: '010 - Índices de Performance (14)', aplicada: before.migrations.m010PerformanceIndexes ? 'SIM' : 'PENDENTE' },
      { etapa: '017 - Permissão de Edição Compartilhada FID', aplicada: before.migrations.m017SharePermission ? 'SIM' : 'PENDENTE' },
      { etapa: '018 - Grupos de usuários', aplicada: before.migrations.m018Groups ? 'SIM' : 'PENDENTE' }
    ]);
    console.log('Contagens atuais:', before.counts);

    if (dryRun) {
      let onsDryRun = null;
      if (!skipOnsSync) {
        onsDryRun = await runOnsSqlSync({
          dryRun: true,
          download: false,
          replaceAll: replaceAllOnsParams,
          closeAfter: false
        });
      }
      const report = { startedAt, finishedAt: new Date().toISOString(), dryRun: true, before, onsDryRun };
      if (reportPath) await fs.writeFile(path.resolve(reportPath), JSON.stringify(report, null, 2), 'utf8');
      console.log('\nDRY-RUN concluído com sucesso. Nenhuma alteração foi feita no banco.');
      return report;
    }

    if (!isTestDb && !confirmProd) {
      throw new Error(
        `Proteção de produção ativa para o banco "${dbName}". `
        + 'Garanta que o BACKUP FULL foi realizado e execute novamente com a flag --confirm-prod.'
      );
    }

    const steps = [];

    console.log('\n[1/6] Aplicando Migration 006 (Cenários Simulador FID)...');
    const b006 = await runSqlFile(pool, '006_create_fid_simulator_scenarios.sql');
    steps.push({ step: '006_create_fid_simulator_scenarios.sql', status: 'ok', batches: b006 });

    console.log('[2/6] Aplicando Migration 007 (Views Regulatórias ONS RO-AO.BR.04 Rev. 47)...');
    const b007 = await runSqlFile(pool, '007_fix_ons_views_and_calculations.sql');
    steps.push({ step: '007_fix_ons_views_and_calculations.sql', status: 'ok', batches: b007 });

    console.log('[3/6] Aplicando Migration 008 (Parâmetros e Rastreio MPP)...');
    const b008 = await runSqlFile(pool, '008_create_mpp_parameters.sql');
    steps.push({ step: '008_create_mpp_parameters.sql', status: 'ok', batches: b008 });

    console.log('[4/6] Aplicando Migration 009 (Permissões Granulares PLANEJAMENTO/GERAL)...');
    const b009 = await runSqlFile(pool, '009_add_planning_granular_permissions.sql');
    steps.push({ step: '009_add_planning_granular_permissions.sql', status: 'ok', batches: b009 });

    if (skipIndexes) {
      console.log('[5/7] Migration 010 (Índices) ignorada via --skip-indexes.');
      steps.push({ step: '010_performance_indexes_and_view_sargability.sql', status: 'skipped' });
    } else {
      console.log('[5/7] Aplicando Migration 010 (14 Índices Não-Redundantes de Performance)...');
      const idxRes = await runPerformanceIndexesMigration({ closeAfter: false });
      steps.push({ step: '010_performance_indexes_and_view_sargability.sql', status: 'ok', indexes: idxRes.total });
    }

    console.log('[6/8] Aplicando Migration 011 (Exclusão de manutenções canceladas nas views)...');
    const b011 = await runSqlFile(pool, '011_exclude_cancelled_maintenances.sql');
    steps.push({ step: '011_exclude_cancelled_maintenances.sql', status: 'ok', batches: b011 });

    console.log('[7/8] Aplicando Migration 012 (Compartilhamento e privacidade de cenários FID)...');
    const b012 = await runSqlFile(pool, '012_create_fid_scenario_sharing.sql');
    steps.push({ step: '012_create_fid_scenario_sharing.sql', status: 'ok', batches: b012 });

    console.log('Aplicando Migration 013 (Revogações persistentes de sessão)...');
    const b013 = await runSqlFile(pool, '013_create_session_revocations.sql');
    steps.push({ step: '013_create_session_revocations.sql', status: 'ok', batches: b013 });

    for (const filename of ['014_prepare_mpp_pi_utilization_factor.sql', '015_ug_realtime_baseline.sql', '017_add_fid_scenario_share_permission.sql', '018_add_access_groups.sql']) {
      const batches = await runSqlFile(pool, filename);
      steps.push({ step: filename, status: 'ok', batches });
    }

    let onsSync = null;
    if (skipOnsSync) {
      console.log('[8/8] Sincronização ONS -> SQL ignorada via --skip-ons-sync.');
      steps.push({ step: 'ons_parquet_sql_sync', status: 'skipped' });
    } else {
      console.log(`[8/8] Sincronizando Parquets ONS/MME -> SQL Server (${replaceAllOnsParams ? 'substituição total' : 'substituindo >=2020 e preservando 2014–2019'})...`);
      onsSync = await runOnsSqlSync({
        dryRun: false,
        download: downloadOns,
        replaceAll: replaceAllOnsParams,
        closeAfter: false
      });
      steps.push({ step: 'ons_parquet_sql_sync', status: 'ok', mesBase: onsSync.mesBase, updated: onsSync.syncResult?.updated || 0 });
    }

    console.log('\n[Validação pós-migração]');
    const after = await inspectDatabaseState(pool);
    const viewSmoke = await smokeTestViews(pool);

    const allApplied = after.migrations.m006FidScenarios
      && after.migrations.m007OnsViews
      && after.migrations.m008MppParameters
      && after.migrations.m009PlanningPermissions
      && (skipIndexes || after.migrations.m010PerformanceIndexes)
      && after.migrations.m013SessionRevocations
      && after.migrations.m017SharePermission
      && after.migrations.m018Groups;

    console.table(viewSmoke);
    console.log('Contagens finais:', after.counts);

    if (!allApplied) {
      throw new Error(`Validação pós-migração detectou pendências: ${JSON.stringify(after.migrations)}`);
    }

    const report = {
      startedAt,
      finishedAt: new Date().toISOString(),
      dryRun: false,
      database: dbName,
      server: before.info.serverName,
      steps,
      before: { migrations: before.migrations, counts: before.counts },
      after: { migrations: after.migrations, counts: after.counts },
      onsSync: onsSync ? { mesBase: onsSync.mesBase, conciliacao: onsSync.conciliacao, syncResult: onsSync.syncResult } : null,
      viewSmoke
    };

    if (reportPath) {
      await fs.writeFile(path.resolve(reportPath), JSON.stringify(report, null, 2), 'utf8');
      console.log(`Relatório JSON salvo em ${path.resolve(reportPath)}`);
    }

    console.log('\nMIGRAÇÃO CONCLUÍDA E VALIDADA COM SUCESSO.');
    return report;
  } finally {
    await closePool();
  }
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const reportArg = args.find((a) => a.startsWith('--report='));
  runProductionMigration({
    dryRun: args.includes('--dry-run'),
    confirmProd: args.includes('--confirm-prod'),
    skipIndexes: args.includes('--skip-indexes'),
    skipOnsSync: args.includes('--skip-ons-sync'),
    downloadOns: args.includes('--download-ons'),
    replaceAllOnsParams: args.includes('--replace-all-ons'),
    reportPath: reportArg ? reportArg.slice('--report='.length) : null
  }).catch((error) => {
    console.error('\nERRO NA MIGRAÇÃO:', error.message);
    process.exitCode = 1;
  });
}

module.exports = { runProductionMigration, inspectDatabaseState };
