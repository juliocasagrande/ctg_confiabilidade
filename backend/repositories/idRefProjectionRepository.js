/**
 * Repositório da Projeção ID Ref (Revisão Quinquenal 2028 — 5 Faixas SIN).
 *
 * Entrega as projeções do universo público SIN (ANEEL/MME/ONS), cruza com as
 * UHEs CTG autorizadas ao usuário via RBAC e carrega as manutenções programadas
 * do SQL Server para a projeção de horizonte +24m com paradas.
 */

const { getPool, sql } = require('../config/database');
const { getOnsDataset } = require('../services/onsSyncService');
const { resolveCtgOnsMeta } = require('../services/onsCatalog');
const { normalizarEventoSql, agregarManutencoesMensal } = require('../services/onsMaintenanceEngine');

async function loadAllowedCegs(allowedPlantIds) {
  if (allowedPlantIds === null) return null;
  if (!allowedPlantIds.length) return new Set();
  const pool = await getPool();
  const result = await pool.request()
    .input('allowedPlants', sql.NVarChar(sql.MAX), JSON.stringify(allowedPlantIds))
    .query(`
      SELECT UP_COD AS plantId,
        LTRIM(RTRIM(COALESCE(SIGLA, ''))) AS acronym,
        LTRIM(RTRIM(COALESCE(NOME_CURTO, NOME))) AS shortName,
        LTRIM(RTRIM(COALESCE(NOME, NOME_CURTO))) AS fullName
      FROM dbo.ENG_UHES
      WHERE ATIVO = 1
        AND UP_COD IN (SELECT CONVERT(int, value) FROM OPENJSON(@allowedPlants));
    `);
  const allowed = new Set();
  for (const row of result.recordset) {
    const meta = resolveCtgOnsMeta({
      acronym: row.acronym,
      shortName: row.shortName,
      name: row.fullName
    });
    if (meta) allowed.add(meta.cod_ceg);
  }
  return allowed;
}

async function loadMaintenanceRows(allowedPlantIds) {
  try {
    const pool = await getPool();
    const result = await pool.request()
      .input('allowedPlants', sql.NVarChar(sql.MAX), allowedPlantIds == null ? null : JSON.stringify(allowedPlantIds))
      .query(`
        SELECT P.PLAN_ID, P.POLO, P.UHE_ID, P.UHE, P.UG_ID, P.UG,
          P.[UG PRINCIPAL] AS ugPrincipal,
          P.POTENCIA, P.CLASSIFICACAO, P.RETORNO_DIARIO, P.TIPO_ID, P.TIPO,
          P.STATUS, P.MES, P.ANO, P.INICIO, P.TERMINO, P.DURACAO_DIAS,
          P.EXPURGO_HORAS, P.INDISP_HORAS, P.PLANO, P.BASELINE
        FROM dbo.vPLAN_MANUTENCAO_UGS AS P
        WHERE P.PLANO = 'Sim'
          AND UPPER(LTRIM(RTRIM(ISNULL(P.STATUS, '')))) NOT LIKE 'CANCELAD%'
          AND (@allowedPlants IS NULL OR P.UHE_ID IN (SELECT CONVERT(int, value) FROM OPENJSON(@allowedPlants)))
        ORDER BY P.INICIO, P.UHE, P.UG, P.PLAN_ID;
      `);
    return result.recordset;
  } catch (error) {
    if (allowedPlantIds !== null) throw error;
    return [];
  }
}

async function getIdRefProjectionData({ allowedPlantIds = null } = {}) {
  const [dataset, allowedCegs, maintenanceRows] = await Promise.all([
    getOnsDataset(),
    loadAllowedCegs(allowedPlantIds),
    loadMaintenanceRows(allowedPlantIds)
  ]);

  const usinas = allowedCegs === null
    ? dataset.usinas
    : dataset.usinas.filter((u) => allowedCegs.has(u.cod_ceg));
  const visibleCegs = new Set(usinas.map((u) => u.cod_ceg));
  const ugs = (dataset.ugs || []).filter((g) => visibleCegs.has(g.cod_ceg));
  const horas = (dataset.horas || []).filter((h) => visibleCegs.has(h.cod_ceg));
  const mensal = (dataset.mensal || []).filter((m) => visibleCegs.has(m.cod_ceg));
  const acumulado = (dataset.acumulado || []).filter((a) => visibleCegs.has(a.cod_ceg));
  const eventos = maintenanceRows
    .map((row) => normalizarEventoSql(row))
    .filter((ev) => ev && ev.no_escopo_ons && visibleCegs.has(ev.cod_ceg));
  const manutencoesMensal = agregarManutencoesMensal(eventos);

  return {
    mes_base: dataset.mes_base,
    gerado_utc: dataset.gerado_utc,
    conciliacao_resumo: dataset.conciliacao_resumo,
    usinas,
    ugs,
    horas,
    mensal,
    acumulado,
    manutencoes_mensal: manutencoesMensal,
    projecao_faixas: dataset.projecao_faixas,
    sin_usinas: dataset.sin_usinas,
    sin_meses: dataset.sin_meses,
    sin_taxas_hist: dataset.sin_taxas_hist,
    validacao_2022: dataset.validacao_2022
  };
}

module.exports = { getIdRefProjectionData };
