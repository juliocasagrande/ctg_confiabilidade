const path = require('node:path');
require('dotenv').config({ path: path.resolve(__dirname, '..', '..', '.env'), quiet: true });
if (!process.env.SQL_REQUEST_TIMEOUT_MS) process.env.SQL_REQUEST_TIMEOUT_MS = '180000';

const { getPool, closePool } = require('../config/database');
const {
  getDataDir,
  downloadOnsFiles,
  computeOnsDatasetFromParquets
} = require('../services/onsSyncService');
const { syncOnsDataToSqlServer, getSqlOnsSyncSummary } = require('../repositories/onsSyncRepository');

/**
 * Sincroniza os valores oficiais dos Parquets ONS/MME para o SQL Server:
 *  - dbo.PERF_ONS_PARAMETROS (padrão: substitui 2020..atual preservando histórico < 2020)
 *  - dbo.PERF_ONS_TAXAS
 *  - dbo.PERF_PROJECOES_TAXAS (Portaria MME 709/2022)
 *  - dbo.PERF_KPI_PARAMETROS (ONS, SAGER e PROJ alinhados)
 *
 * Flags CLI:
 *  --dry-run        Apenas valida Parquets e exibe diagnóstico sem alterar o banco.
 *  --download       Baixa os Parquets atualizados do S3 público do ONS antes de sincronizar.
 *  --replace-all    Recria integralmente PERF_ONS_PARAMETROS (remove histórico < 2020).
 *  --year-start=N   Ano inicial para download ONS (padrão: ONS_YEAR_START ou 2020).
 */
async function runOnsSqlSync({
  dryRun = false,
  download = false,
  replaceAll = false,
  yearStart = Number(process.env.ONS_YEAR_START) || 2020,
  closeAfter = true
} = {}) {
  const dataDir = getDataDir();
  try {
    if (download) {
      console.log(`Baixando Parquets oficiais ONS (${yearStart}..${new Date().getFullYear()}) em ${dataDir}...`);
      await downloadOnsFiles(dataDir, yearStart, new Date().getFullYear());
    }

    console.log(`Processando e validando Parquets ONS/MME em ${dataDir}...`);
    const dataset = await computeOnsDatasetFromParquets(dataDir);
    const invalidAudit = (dataset.auditoria_fechamento || []).filter((a) => !a.valido);
    if (invalidAudit.length > 0) {
      throw new Error(`Base ONS contém ${invalidAudit.length} registros inválidos na auditoria de fechamento.`);
    }

    const before = await getSqlOnsSyncSummary();
    if (!before.connected) {
      throw new Error(`Falha ao conectar ao SQL Server: ${before.error}`);
    }

    const pool = await getPool();
    const dbMeta = await pool.request().query(`
      SELECT DB_NAME() AS databaseName, @@SERVERNAME AS serverName,
        (SELECT COUNT(*) FROM dbo.PERF_ONS_PARAMETROS WHERE ANO < 2020) AS pre2020Rows,
        (SELECT COUNT(*) FROM dbo.PERF_ONS_PARAMETROS WHERE ANO >= 2020) AS from2020Rows;
    `);
    const meta = dbMeta.recordset[0] || {};

    console.log(
      `Dataset ONS validado: mes_base=${dataset.mes_base}, conciliação=${dataset.conciliacao_resumo.ok}/${dataset.conciliacao_resumo.total} OK, `
      + `usinas=${dataset.usinas.length}, UGs=${dataset.ugs.length}, horasValidas=${dataset.horas.filter((h) => h.valido).length}.`
    );
    console.log(
      `Banco alvo: ${meta.serverName} / ${meta.databaseName} `
      + `(PERF_ONS_PARAMETROS atual: ${meta.pre2020Rows} linhas <2020 + ${meta.from2020Rows} linhas >=2020).`
    );

    if (dryRun) {
      console.log('Modo --dry-run ativo: nenhuma alteração foi gravada no banco de dados.');
      return {
        dryRun: true,
        database: meta.databaseName,
        server: meta.serverName,
        mesBase: dataset.mes_base,
        conciliacao: dataset.conciliacao_resumo,
        replaceParameters: replaceAll,
        before: { ...before, pre2020Rows: meta.pre2020Rows, from2020Rows: meta.from2020Rows }
      };
    }

    const syncResult = await syncOnsDataToSqlServer(dataset, {
      replaceParameters: replaceAll,
      forceWrite: true
    });
    const after = await getSqlOnsSyncSummary();
    const afterCounts = await pool.request().query(`
      SELECT
        (SELECT COUNT(*) FROM dbo.PERF_ONS_PARAMETROS WHERE ANO < 2020) AS pre2020Rows,
        (SELECT COUNT(*) FROM dbo.PERF_ONS_PARAMETROS WHERE ANO >= 2020) AS from2020Rows;
    `);
    const counts = afterCounts.recordset[0] || {};

    console.log(
      `Sincronização ONS concluída (${replaceAll ? 'substituição total' : 'substituição >=2020 preservando <2020'}): `
      + `PERF_ONS_PARAMETROS (+${syncResult.parametros.inserted} / ~${syncResult.parametros.updated} / -${syncResult.parametros.deleted}; `
      + `final: ${counts.pre2020Rows} <2020 + ${counts.from2020Rows} >=2020), `
      + `PERF_ONS_TAXAS (+${syncResult.taxas.inserted} / ~${syncResult.taxas.updated}), `
      + `PERF_PROJECOES_TAXAS (~${syncResult.projecoesTaxasUpdated}), `
      + `PERF_KPI_PARAMETROS (+${syncResult.kpiParametros.inserted} / ~${syncResult.kpiParametros.updated}, YTD ~${syncResult.kpiParametros.ytdFixed}, alinhados ~${syncResult.kpiParametros.alignedOther}).`
    );

    return {
      dryRun: false,
      database: meta.databaseName,
      server: meta.serverName,
      mesBase: dataset.mes_base,
      conciliacao: dataset.conciliacao_resumo,
      replaceParameters: replaceAll,
      syncResult,
      before: { ...before, pre2020Rows: meta.pre2020Rows, from2020Rows: meta.from2020Rows },
      after: { ...after, pre2020Rows: counts.pre2020Rows, from2020Rows: counts.from2020Rows }
    };
  } finally {
    if (closeAfter) await closePool();
  }
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const download = args.includes('--download');
  const replaceAll = args.includes('--replace-all');
  const yearStartArg = args.find((a) => a.startsWith('--year-start='));
  const yearStart = yearStartArg ? Number(yearStartArg.split('=')[1]) : (Number(process.env.ONS_YEAR_START) || 2020);

  runOnsSqlSync({ dryRun, download, replaceAll, yearStart, closeAfter: true }).catch((error) => {
    console.error('Falha na sincronização ONS → SQL Server:', error.message);
    process.exitCode = 1;
  });
}

module.exports = { runOnsSqlSync };
