/**
 * Combina os dados regulatórios do SIN com a mesma base oficial de
 * Planejamento e ONS usada no Simulador FID.
 */
const { getFidSimulatorData } = require('./fidSimulatorRepository');

async function getIdRefProjectionData({ allowedPlantIds = null } = {}) {
  const data = await getFidSimulatorData({ allowedPlantIds, includeSager: false, includeSin: true });
  return {
    mes_base: data.mes_base,
    gerado_utc: data.gerado_utc,
    conciliacao_resumo: data.conciliacao_resumo,
    sql_conectado: data.sql_conectado,
    sql_aviso: data.sql_aviso,
    usinas: data.usinas,
    ugs: data.ugs,
    horas: data.horas,
    mensal: data.mensal,
    acumulado: data.acumulado,
    manutencoes_mensal: data.manutencoes_mensal,
    projecao_faixas: data.projecao_faixas,
    sin_usinas: data.sin_usinas,
    sin_meses: data.sin_meses,
    sin_taxas_hist: data.sin_taxas_hist,
    validacao_2022: data.validacao_2022
  };
}

module.exports = { getIdRefProjectionData };
