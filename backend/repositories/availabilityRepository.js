const { getPool, sql } = require('../config/database');
const {
  normalizarEventoSql,
  agregarManutencoesMensal,
  calcularAuditoriaFranquias
} = require('../services/onsMaintenanceEngine');
const { loadSagerFranchiseConsumption } = require('./onsSyncRepository');

/** Converte filtros opcionais em inteiros positivos; valores inválidos geram HTTP 400. */
function parseFilter(value, name, max = 2147483647) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  if (!/^\d+$/.test(String(value)) || !Number.isInteger(number) || number < 1 || number > max) {
    const error = new Error(`Filtro ${name} inválido.`);
    error.statusCode = 400;
    throw error;
  }
  return number;
}



/** Consulta de cálculo original, compartilhada pelos modos por UHE e por UG. */
function availabilitySelect(byUnit) {
  const months = ['JAN', 'FEV', 'MAR', 'ABR', 'MAI', 'JUN', 'JUL', 'AGO', 'SET', 'OUT', 'NOV', 'DEZ'];
  return `
      SELECT D.UHE_ID, D.UHE, D.ANO, ${!byUnit ? '' : 'D.UG_ID, D.UG,'}
        ${months.map((month) => `SUM(D.[${month}]) AS [${month}]`).join(', ')},
        DATEDIFF(HOUR, DATEFROMPARTS(D.ANO, 1, 1), DATEFROMPARTS(D.ANO + 1, 1, 1)) * ${byUnit ? '1' : 'D.NR_UGS'} AS TotalHorasAno,
        SUM(D.INDISP_HORAS) AS INDISPONIBILIDADE,
        (1 - SUM(D.INDISP_HORAS) / NULLIF(1.0 *
          DATEDIFF(HOUR, DATEFROMPARTS(D.ANO, 1, 1), DATEFROMPARTS(D.ANO + 1, 1, 1)) *
          ${!byUnit ? 'D.NR_UGS' : '1'}, 0)) * 100 AS DISPONIBILIDADE
      FROM dbo.vPERF_DISPONIBILIDADE_UGS D
      WHERE (@year IS NULL OR D.ANO = @year)
        AND (@plant IS NULL OR D.UHE_ID = @plant)
        AND (@allowedPlants IS NULL OR D.UHE_ID IN (SELECT CONVERT(int,value) FROM OPENJSON(@allowedPlants)))
      GROUP BY D.UHE_ID, D.UHE, D.NR_UGS, D.ORDEM, D.ANO ${!byUnit ? '' : ', D.UG_ID, D.UG'}
      ORDER BY D.ORDEM, D.UHE, D.ANO DESC ${!byUnit ? '' : ', D.UG, D.UG_ID'};`;
}

/** Catálogos mantêm a ordenação SQL e o escopo RBAC de cada conjunto de usinas. */
async function loadAvailabilityCatalog(pool, allowedPlantIds) {
  const { catalogCache } = require('../services/readCache');
  const scope = allowedPlantIds == null ? null : [...new Set(allowedPlantIds.map(Number))].sort((a, b) => a - b);
  return catalogCache.get('availability-catalog:' + JSON.stringify(scope), async () => {
    const result = await pool.request()
      .input('allowedPlants', sql.NVarChar(sql.MAX), scope == null ? null : JSON.stringify(scope))
      .query(`
        SELECT DISTINCT UHE_ID AS id, UHE AS name, ORDEM, ANO
        FROM dbo.vPERF_DISPONIBILIDADE_UGS
        WHERE (@allowedPlants IS NULL OR UHE_ID IN (SELECT CONVERT(int,value) FROM OPENJSON(@allowedPlants)))
        ORDER BY ORDEM, name;
      `);
    const plants = new Map();
    for (const row of result.recordset) {
      const key = JSON.stringify([row.id, row.name, row.ORDEM]);
      if (!plants.has(key)) plants.set(key, { id: row.id, name: row.name });
    }
    return {
      years: [...new Set(result.recordset.map(row => row.ANO))].sort((a, b) => b - a),
      plants: [...plants.values()]
    };
  });
}

/**
 * Consulta a disponibilidade anual na view vPERF_DISPONIBILIDADE_UGS.
 * @param {Object} filters Filtros opcionais da consulta.
 * @param {string|number|null} [filters.year] Ano entre 1 e 9998; ausente inclui todos.
 * @param {string|number|null} [filters.plant] UHE_ID; ausente inclui todas as UHEs.
 * @param {boolean} [filters.byUnit=false] Detalha por UG somente com UHE selecionada.
 * @returns {Promise<Object>} Registros, catálogos de anos/UHEs e modo plants ou units.
 * TotalHorasAno e o denominador usam NR_UGS no consolidado e uma unidade por UG.
 * Ordena por ORDEM; retorna UHE_ID e UG_ID para a tela de programações, ocultos na tabela.
 * Omite NR_UGS e ORDEM dos registros retornados.
 */
async function listAvailability(filters = {}) {
  const year = parseFilter(filters.year, 'ano', 9998);
  const plant = parseFilter(filters.plant, 'UHE');
  const byUnit = plant !== null && filters.byUnit === true;
  const includeUnits = plant !== null && !byUnit && filters.includeUnits === true;
  const pool = await getPool();
  const [catalogs, result] = await Promise.all([
    loadAvailabilityCatalog(pool, filters.allowedPlantIds),
    pool.request()
      .input('allowedPlants', sql.NVarChar(sql.MAX), filters.allowedPlantIds == null ? null : JSON.stringify(filters.allowedPlantIds))
      .input('year', sql.Int, year)
      .input('plant', sql.Int, plant)      .query(availabilitySelect(byUnit) + (includeUnits ? availabilitySelect(true) : ''))
  ]);
  return {
    items: result.recordsets[0],
    years: catalogs.years,
    plants: catalogs.plants,
    mode: byUnit ? 'units' : 'plants',
    ...(includeUnits ? { unitItems: result.recordsets[1] } : {})
  };
}

/**
 * Lista programações baseline da linha anual selecionada, com parâmetros SQL tipados.
 * UHE e ano são obrigatórios; UG opcional restringe o detalhamento por unidade.
 * Retorna todas as colunas solicitadas da view, sem alterar programações.
 */
async function listAvailabilitySchedules(filters = {}) {
  const year = parseFilter(filters.year, 'ano', 9998);
  const plant = parseFilter(filters.plant, 'UHE');
  const unit = parseFilter(filters.unit, 'UG');
  if (year === null || plant === null) {
    const error = new Error('Ano e UHE são obrigatórios para consultar programações.');
    error.statusCode = 400;
    throw error;
  }
  if (Array.isArray(filters.allowedPlantIds) && !filters.allowedPlantIds.includes(plant)) {
    const error = new Error('Você não possui permissão para consultar esta UHE.');
    error.statusCode = 403;
    throw error;
  }
  const pool = await getPool();
  const result = await pool.request()
    .input('year', sql.Int, year)
    .input('plant', sql.Int, plant)
    .input('unit', sql.Int, unit)
    .query(`
      SELECT PLAN_ID, POLO, UHE_ID, UHE, UG_ID, UG, POTENCIA,
        CLASSIFICACAO, RETORNO_DIARIO, TIPO, DESCRICAO_COMPLETA, STATUS,
        OBSERVACAO, MES, ANO, INICIO, TERMINO, DURACAO_DIAS,
        EXPURGO_HORAS, INDISP_HORAS
      FROM dbo.vPLAN_MANUTENCAO_UGS
      WHERE plano = 'sim' AND baseline = 'sim'
        AND UPPER(LTRIM(RTRIM(ISNULL(STATUS, '')))) NOT LIKE 'CANCELAD%'
        AND ANO = @year AND UHE_ID = @plant
        AND (@unit IS NULL OR UG_ID = @unit)
      ORDER BY INICIO, UG, PLAN_ID;
    `);
  return { items: result.recordset };
}

/**
 * Analítica de paradas programadas com motor de expurgos ONS (RO-AO.BR.04 Rev. 47)
 * e auditoria de franquias GIM (8760h/UG) / GMT (360h × N_UGs).
 * Alimenta os gráficos de Horas por Mês e Tipo, Horas por Usina (HDP vs Expurgo) e KPIs.
 */
async function listAvailabilityAnalytics(filters = {}) {
  const year = parseFilter(filters.year, 'ano', 9998);
  const plant = parseFilter(filters.plant, 'UHE');
  const onlyBaseline = String(filters.scope || 'all').toLowerCase() === 'baseline';
  const pool = await getPool();
  const needsSecondQuery = year !== null || onlyBaseline;
  const secondQuery = needsSecondQuery ? `
      -- Consulta plurianual (sem corte por @year) para auditoria acumulada de franquias GIM/GMT/GIS
      SELECT PLAN_ID, POLO, UHE_ID, UHE, UG_ID, UG, [UG PRINCIPAL] AS ugPrincipal, POTENCIA,
        CLASSIFICACAO, RETORNO_DIARIO, TIPO, STATUS,
        MES, ANO, INICIO, TERMINO, DURACAO_DIAS,
        EXPURGO_HORAS, INDISP_HORAS, PLANO, BASELINE
      FROM dbo.vPLAN_MANUTENCAO_UGS
      WHERE PLANO = 'Sim'
        AND UPPER(LTRIM(RTRIM(ISNULL(STATUS, '')))) NOT LIKE 'CANCELAD%'
        AND UPPER(LTRIM(RTRIM(ISNULL(TIPO, '')))) NOT IN ('HDF', 'HEDF')
        AND UPPER(LTRIM(RTRIM(ISNULL(CLASSIFICACAO, '')))) IN ('GIM', 'GMT', 'GIS', 'GMP')
        AND (@plant IS NULL OR UHE_ID = @plant)
        AND (@allowedPlants IS NULL OR UHE_ID IN (SELECT CONVERT(int, value) FROM OPENJSON(@allowedPlants)))
      ORDER BY INICIO, UHE, UG, PLAN_ID;` : '';

  const [result, sagerFranquias] = await Promise.all([
    pool.request()
      .input('allowedPlants', sql.NVarChar(sql.MAX), filters.allowedPlantIds == null ? null : JSON.stringify(filters.allowedPlantIds))
      .input('year', sql.Int, year)
      .input('plant', sql.Int, plant)
      .input('onlyBaseline', sql.Bit, onlyBaseline ? 1 : 0)
      .query(`
        SELECT PLAN_ID, POLO, UHE_ID, UHE, UG_ID, UG, [UG PRINCIPAL] AS ugPrincipal, POTENCIA,
          CLASSIFICACAO, RETORNO_DIARIO, TIPO, DESCRICAO, STATUS,
          MES, ANO, INICIO, TERMINO, DURACAO_DIAS,
          EXPURGO_HORAS, INDISP_HORAS, PLANO, BASELINE
        FROM dbo.vPLAN_MANUTENCAO_UGS
        WHERE PLANO = 'Sim'
          AND UPPER(LTRIM(RTRIM(ISNULL(STATUS, '')))) NOT LIKE 'CANCELAD%'
          AND UPPER(LTRIM(RTRIM(ISNULL(TIPO, '')))) NOT IN ('HDF', 'HEDF')
          AND (@onlyBaseline = 0 OR BASELINE = 'Sim')
          AND (@year IS NULL OR (INICIO < DATEFROMPARTS(@year + 1, 1, 1) AND TERMINO >= DATEFROMPARTS(@year, 1, 1)))
          AND (@plant IS NULL OR UHE_ID = @plant)
          AND (@allowedPlants IS NULL OR UHE_ID IN (SELECT CONVERT(int, value) FROM OPENJSON(@allowedPlants)))
        ORDER BY INICIO, UHE, UG, PLAN_ID;
        ${secondQuery}
      `),
    loadSagerFranchiseConsumption({
      allowedPlantIds: filters.allowedPlantIds,
      plantId: plant
    }).catch(() => null)
  ]);

  const eventos = result.recordsets[0]
    .map((row) => normalizarEventoSql(row))
    .filter(Boolean);
  const eventosFranquia = needsSecondQuery
    ? result.recordsets[1].map((row) => normalizarEventoSql(row)).filter(Boolean)
    : eventos.filter((ev) => ['GIM', 'GMT', 'GIS', 'GMP'].includes(String(ev.classificacao || '').toUpperCase()));

  const mensalLinhas = agregarManutencoesMensal(eventos);
  const franquias = calcularAuditoriaFranquias(eventosFranquia, sagerFranquias);

  const monthNames = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
  const porMesMap = new Map();
  const porUsinaMap = new Map();

  for (const row of mensalLinhas) {
    const ym = String(row.mes || '').slice(0, 7);
    if (year !== null && !ym.startsWith(`${year}-`)) continue;
    if (!porMesMap.has(ym)) {
      const [yy, mm] = ym.split('-').map(Number);
      porMesMap.set(ym, {
        mes: ym,
        label: `${monthNames[(mm || 1) - 1]}/${String(yy || '').slice(-2)}`,
        mod: 0,
        mpp: 0,
        outras: 0,
        expurgo: 0,
        hdpLiquido: 0,
        totalBruto: 0
      });
    }
    const mAcc = porMesMap.get(ym);
    const hdp = (Number(row.hdp_programado) || 0) + (Number(row.hedp_programado) || 0);
    const exp = Number(row.horas_expurgadas) || 0;
    const bruto = hdp + exp;
    if (row.tem_mod) mAcc.mod += hdp;
    else if (row.tem_mpp) mAcc.mpp += hdp;
    else mAcc.outras += hdp;
    mAcc.expurgo += exp;
    mAcc.hdpLiquido += hdp;
    mAcc.totalBruto += bruto;

    const uKey = row.uhe_id || row.cod_ceg || row.usina;
    if (!porUsinaMap.has(uKey)) {
      porUsinaMap.set(uKey, {
        plantId: row.uhe_id || null,
        cod_ceg: row.cod_ceg || null,
        usina: row.usina || 'Sem UHE',
        hdpLiquido: 0,
        expurgo: 0,
        totalBruto: 0,
        mod: 0,
        mpp: 0,
        outras: 0
      });
    }
    const uAcc = porUsinaMap.get(uKey);
    uAcc.hdpLiquido += hdp;
    uAcc.expurgo += exp;
    uAcc.totalBruto += bruto;
    if (row.tem_mod) uAcc.mod += hdp;
    else if (row.tem_mpp) uAcc.mpp += hdp;
    else uAcc.outras += hdp;
  }

  const porMes = [...porMesMap.values()]
    .sort((a, b) => a.mes.localeCompare(b.mes))
    .map((m) => ({
      ...m,
      mod: Number(m.mod.toFixed(2)),
      mpp: Number(m.mpp.toFixed(2)),
      outras: Number(m.outras.toFixed(2)),
      expurgo: Number(m.expurgo.toFixed(2)),
      hdpLiquido: Number(m.hdpLiquido.toFixed(2)),
      totalBruto: Number(m.totalBruto.toFixed(2))
    }));

  const porUsina = [...porUsinaMap.values()]
    .map((u) => ({
      ...u,
      hdpLiquido: Number(u.hdpLiquido.toFixed(2)),
      expurgo: Number(u.expurgo.toFixed(2)),
      totalBruto: Number(u.totalBruto.toFixed(2)),
      mod: Number(u.mod.toFixed(2)),
      mpp: Number(u.mpp.toFixed(2)),
      outras: Number(u.outras.toFixed(2))
    }))
    .sort((a, b) => b.totalBruto - a.totalBruto);

  const horasBrutas = Number(porMes.reduce((s, m) => s + m.totalBruto, 0).toFixed(2));
  const horasExpurgoOns = Number(porMes.reduce((s, m) => s + m.expurgo, 0).toFixed(2));
  const horasLiquidasHdp = Number(porMes.reduce((s, m) => s + m.hdpLiquido, 0).toFixed(2));
  const taxaExpurgoPct = horasBrutas > 0 ? Number(((horasExpurgoOns / horasBrutas) * 100).toFixed(2)) : 0;
  const ativasPlano = eventos.filter((e) => e.ativa_no_plano);
  const ativasHdp = ativasPlano.filter((e) => e.ativa_para_calculo).length;
  const expurgadas100 = ativasPlano.filter((e) => (e.indisponibilidade_horas || 0) <= 0 && (e.expurgo_horas || 0) > 0).length;
  const qtdMod = ativasPlano.filter((e) => e.tipo_manut === 'MOD').length;
  const qtdMpp = ativasPlano.filter((e) => String(e.tipo_manut || '').startsWith('MPP')).length;
  const tipos = [...new Set(eventos.map((e) => e.tipo_manut).filter(Boolean))].sort();
  const classificadores = [...new Set(eventos.map((e) => e.classificador || 'SEM_CLASS'))].sort((a, b) => {
    if (a === 'SEM_CLASS') return 1;
    if (b === 'SEM_CLASS') return -1;
    return a.localeCompare(b);
  });

  return {
    year,
    plant,
    scope: onlyBaseline ? 'baseline' : 'all',
    kpis: {
      totalEventos: ativasPlano.length,
      ativasHdp,
      expurgadas100,
      qtdMod,
      qtdMpp,
      horasBrutas,
      horasExpurgoOns,
      horasLiquidasHdp,
      taxaExpurgoPct,
      mesesCobertos: porMes.length
    },
    porMes,
    porUsina,
    auditoriaFranquias: franquias,
    eventos,
    tipos,
    classificadores,
    distribuicaoTipo: {
      mod: Number(porMes.reduce((s, m) => s + m.mod, 0).toFixed(2)),
      mpp: Number(porMes.reduce((s, m) => s + m.mpp, 0).toFixed(2)),
      outras: Number(porMes.reduce((s, m) => s + m.outras, 0).toFixed(2)),
      expurgo: horasExpurgoOns
    }
  };
}

module.exports = { listAvailability, listAvailabilitySchedules, listAvailabilityAnalytics };
