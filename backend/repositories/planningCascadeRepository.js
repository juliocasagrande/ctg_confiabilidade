const database = require('../config/database');
const { sql } = database;
const { agregarManutencoesMensal } = require('../services/onsMaintenanceEngine');
const fidSimulatorRepository = require('./fidSimulatorRepository');


function asInteger(value, field) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 2147483647) {
    const error = new Error(`${field} inválido.`);
    error.statusCode = 400;
    throw error;
  }
  return parsed;
}

function toPercentage(value) {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  if (!Number.isFinite(num)) return null;
  return Math.abs(num) <= 1.5 ? num * 100 : num;
}

function round1(value) {
  const num = Number(value) || 0;
  return Math.round((num + Number.EPSILON) * 10) / 10;
}

function round2(value) {
  const num = Number(value) || 0;
  return Math.round((num + Number.EPSILON) * 100) / 100;
}


/**
 * Calcula média ponderada pela potência ONS para um conjunto de usinas.
 * Quando há apenas uma usina ou todas têm peso zero, retorna o valor direto/média simples.
 */
function weightedAverage(rows, valueFn, weightFn) {
  let num = 0;
  let den = 0;
  let fallbackSum = 0;
  let fallbackCount = 0;
  for (const row of rows) {
    const value = valueFn(row);
    if (value === null || value === undefined || !Number.isFinite(Number(value))) continue;
    const v = Number(value);
    const w = Math.max(0, Number(weightFn(row)) || 0);
    if (w > 0) {
      num += v * w;
      den += w;
    }
    fallbackSum += v;
    fallbackCount += 1;
  }
  if (den > 0) return num / den;
  return fallbackCount > 0 ? fallbackSum / fallbackCount : null;
}

/** Distribui o total oficial de cada UG, mês e campo pelos eventos aceitos pelo motor ONS. */
function collectEventHours(events, year, endYear, officialByCeg) {
  const bySlotAndField = new Map();
  agregarManutencoesMensal(events, {
    onHours(event, month, field, hours) {
      const monthYear = Number(month.slice(0, 4));
      if (monthYear < year || monthYear > endYear) return;
      const slotKey = `${month.slice(0, 7)}|${event.numero_ug}`;
      const officialHours = officialByCeg?.get(event.cod_ceg)?.[slotKey]?.[field.toUpperCase()];
      if (officialByCeg && !officialHours) return;

      const key = `${event.cod_ceg}|${event.usina}|${slotKey}|${field}`;
      if (!bySlotAndField.has(key)) {
        const category = field === 'hrd' || field === 'hdce' ? 'expurgo' : field.endsWith('df') ? 'hdf' : 'hdp';
        bySlotAndField.set(key, { category, officialHours, total: 0, byEvent: new Map() });
      }
      const bucket = bySlotAndField.get(key);
      bucket.total += hours;
      bucket.byEvent.set(event, (bucket.byEvent.get(event) || 0) + hours);
    }
  });

  const eventHours = new Map();
  for (const { category, officialHours, total, byEvent } of bySlotAndField.values()) {
    // O slot oficial já foi arredondado pelo motor. Distribui sua precisão entre os eventos.
    const totalMicros = Math.round((officialHours ?? total) * 1e6);
    let accumulated = 0;
    let previousMicros = 0;
    for (const [event, hours] of byEvent) {
      if (!eventHours.has(event)) eventHours.set(event, { hdp: 0, hdf: 0, expurgo: 0 });
      accumulated += hours;
      const micros = Math.round(accumulated / total * totalMicros);
      eventHours.get(event)[category] += (micros - previousMicros) / 1e6;
      previousMicros = micros;
    }
  }
  return eventHours;
}

function aggregateCascadeGroups(events, year, endYear = year, officialByCeg = null) {
  const eventHours = collectEventHours(events, year, endYear, officialByCeg);
  const start = `${year}-01-01`;
  const end = `${endYear + 1}-01-01`;
  const groups = new Map();
  const allUnits = new Set();
  const allPlants = new Set();
  let totalEventCount = 0;
  let totalMaxEventHours = 0;
  let totalExpurgo = 0;

  for (const ev of events) {
    if (!ev.ativa_no_plano) continue;
    const hours = eventHours.get(ev);
    if (!hours && (ev.data_inicio >= end || ev.data_fim < start)) continue;
    const { hdp = 0, hdf = 0, expurgo = 0 } = hours || {};
    const total = hdp + hdf;
    const rawLegend = ev.legenda_grafico;
    const isUnnamed = !rawLegend;
    if (isUnnamed && total <= 1e-6) continue;

    const label = rawLegend || 'Sem legenda';
    const isForcedOnly = ev.campo_impacto === 'HDF' || ev.campo_impacto === 'HEDF' || ev.tipo_manut === 'HDF';
    const plantKey = ev.uhe_id || ev.usina;
    const unitKey = ev.ug_id || `${plantKey}:${ev.numero_ug}`;

    let entry = groups.get(label);
    if (!entry) {
      entry = {
        label,
        hours: 0,
        hdp: 0,
        hdf: 0,
        expurgoHours: 0,
        maxEventHours: 0,
        eventCount: 0,
        units: new Set(),
        plants: new Set(),
        isForced: isForcedOnly,
        isUnnamed
      };
      groups.set(label, entry);
    } else if (!isForcedOnly) {
      entry.isForced = false;
    }

    entry.hours += total;
    entry.hdp += hdp;
    entry.hdf += hdf;
    entry.expurgoHours += expurgo;
    if (total > entry.maxEventHours) entry.maxEventHours = total;
    entry.eventCount += 1;
    if (unitKey) {
      entry.units.add(unitKey);
      allUnits.add(unitKey);
    }
    if (plantKey) {
      entry.plants.add(plantKey);
      allPlants.add(plantKey);
    }
    totalEventCount += 1;
    totalExpurgo += expurgo;
    if (total > totalMaxEventHours) totalMaxEventHours = total;
  }

  // Ordena: legendas nomeadas (não-forçadas) em ordem alfabética/natural,
  // depois 'Sem legenda' (se houver), e por fim paradas forçadas (HDF), como no gráfico de referência.
  const sortedGroups = [...groups.values()].sort((a, b) => {
    const rank = (group) => (group.isForced ? 2 : group.isUnnamed ? 1 : 0);
    return rank(a) - rank(b) || a.label.localeCompare(b.label, 'pt-BR', { numeric: true, sensitivity: 'base' });
  });

  let cumulativeMicros = 0;
  let hdpTenths = 0;
  let hdfTenths = 0;
  // Arredonda o acumulado e separa HDP/HDF com o mesmo arredondamento das barras.
  const addHours = (hours) => {
    const previousTenths = Math.round(cumulativeMicros / 1e5);
    cumulativeMicros += Math.round(hours * 1e6);
    return Math.round(cumulativeMicros / 1e5) - previousTenths;
  };
  const list = sortedGroups.map((group) => {
    const groupHdp = addHours(group.hdp);
    const groupHdf = addHours(group.hdf);
    hdpTenths += groupHdp;
    hdfTenths += groupHdf;
    return {
      label: group.label,
      hours: (groupHdp + groupHdf) / 10,
      hdp: groupHdp / 10,
      hdf: groupHdf / 10,
      expurgoHours: round1(group.expurgoHours),
      avgHours: round1(group.hours / group.eventCount),
      maxHours: round1(group.maxEventHours),
      eventCount: group.eventCount,
      unitCount: group.units.size,
      plantCount: group.plants.size,
      isForced: group.isForced,
      isUnnamed: group.isUnnamed
    };
  });
  const totalHours = (hdpTenths + hdfTenths) / 10;
  const totalHdp = hdpTenths / 10;
  const totalHdf = hdfTenths / 10;
  const totalStats = {
    eventCount: totalEventCount,
    groupCount: list.length,
    unitCount: allUnits.size,
    plantCount: allPlants.size,
    avgHours: totalEventCount > 0 ? round1(totalHours / totalEventCount) : 0,
    maxHours: round1(totalMaxEventHours),
    expurgoHours: round1(totalExpurgo)
  };

  return { groups: list, totalHours, totalHdp, totalHdf, totalStats };
}

/** Carrega as mesmas metas de ID e horas exibidas no Forecast. */
async function computeForecastCascadeGoals({ year, endYear, scopedPlants, allowedPlantIds, twoYearsBackDb }) {
  const dados = await fidSimulatorRepository.getFidSimulatorData({ allowedPlantIds, includeSager: false });
  if (!dados?.sql_conectado || !dados.usinas?.length) return null;

  const scopedIds = new Set(scopedPlants.map((p) => p.id));
  const matchedUsinas = dados.usinas.filter((usina) => scopedIds.has(Number(usina.plantId)));
  if (!matchedUsinas.length) return null;

  const [
    { evaluateAvailabilityTargetsForPlants, consolidateAvailabilityTargets, computeHistoricalWindowMetrics, diffMonths, roundAvailabilityHours },
    { construirEdicoesPlano, mesDe, projetarPlanoOficial }
  ] = await Promise.all([
    import('../../public/js/fid-plan-model.mjs'),
    import('../../public/js/fid-engine.mjs')
  ]);
  const base = mesDe(dados.mes_base);
  const referenceMonth = `${year - 2}-12`;
  const referenceHorizon = diffMonths(base, referenceMonth);
  const twoYearsBackOfficial = new Map();
  for (const { plantId, cod_ceg: codCeg } of matchedUsinas) {
    const id = Number(plantId);
    if (referenceHorizon > 264 || (referenceHorizon <= 0 && twoYearsBackDb.has(id))) continue;
    try {
      const metric = referenceHorizon > 0
        ? projetarPlanoOficial(dados, codCeg, referenceHorizon).resultados.at(-1)
        : computeHistoricalWindowMetrics(dados, codCeg, referenceMonth);
      if (metric?.id_verificado != null) twoYearsBackOfficial.set(id, toPercentage(metric.id_verificado));
    } catch {
      // Preserva o valor do banco para usinas sem projeção disponível.
    }
  }
  const twoYearsBackReference = {
    values: twoYearsBackOfficial,
    projected: referenceHorizon > 0 && twoYearsBackOfficial.size > 0
  };

  const entries = evaluateAvailabilityTargetsForPlants(dados, matchedUsinas, {
    year, chartStartYear: year, chartEndYear: endYear
  });
  if (!entries.length) return { twoYearsBackReference };
  const summary = entries.length > 1 ? consolidateAvailabilityTargets(entries) : entries[0];
  const yearIndex = summary.decembers.indexOf(`${year}-12`);
  const officialByCeg = new Map(entries.map(({ codCeg }) => [
    codCeg,
    construirEdicoesPlano(dados, codCeg, 1, { inicioPlano: `${year}-01`, fimPlano: `${endYear}-12` })
  ]));
  const endDate = `${endYear + 1}-01-01`;
  const events = dados.manutencoes_eventos.filter((event) => (
    officialByCeg.has(event.cod_ceg) && event.data_inicio < endDate
  ));
  const breakdown = aggregateCascadeGroups(events, year, endYear, officialByCeg);
  const goals = summary.targets.map((target) => ({
    key: String(target.level),
    label: `Goal ${target.level}%`,
    idPct: toPercentage(target.annual[yearIndex]),
    hours: roundAvailabilityHours(target.annualHours[yearIndex])
  }));

  const priorEnd = `${year - 1}-12`;
  const horizon = Math.min(264, diffMonths(base, priorEnd));
  const futureLeavingByYear = new Map();
  if (horizon > 0) {
    const firstLeavingYear = Math.max(year - 5, Number(base.slice(0, 4)));
    for (let y = firstLeavingYear; y < year; y += 1) {
      futureLeavingByYear.set(y, { hdp: 0, hdf: 0 });
    }
    for (const entry of entries) {
      for (const [key, slot] of Object.entries(construirEdicoesPlano(dados, entry.codCeg, horizon))) {
        const bucket = futureLeavingByYear.get(Number(key.slice(0, 4)));
        if (!bucket) continue;
        bucket.hdp += (slot.HDP || 0) + (slot.HEDP || 0);
        bucket.hdf += (slot.HDF || 0) + (slot.HEDF || 0);
      }
    }
  }
  return { goals, breakdown, futureLeavingByYear, twoYearsBackReference };
}

/**
 * Carrega os dados do gráfico de cascata do Planejamento para os filtros de ano e usina.
 */
async function getPlanningCascade(filters = {}) {
  const year = Number(filters.year) || new Date().getFullYear();
  const endYear = filters.endYear == null ? year : Number(filters.endYear);
  if (!Number.isInteger(year) || !Number.isInteger(endYear) || year < 2000 || endYear > 2200 || endYear < year) {
    const error = new Error('Intervalo de anos inválido.');
    error.statusCode = 400;
    throw error;
  }

  const plantIds = (filters.plantIds ?? [filters.plantId]).filter(Boolean).map((id) => asInteger(id, 'UHE'));
  const allowedPlantIds = filters.allowedPlantIds ?? null;
  const leavingYear = year - 5;
  const prior4End = year - 1;

  const pool = await database.getPool();
  const request = pool.request()
    .input('allowedPlants', sql.NVarChar(sql.MAX), allowedPlantIds == null ? null : JSON.stringify(allowedPlantIds))
    .input('plantIds', sql.NVarChar(sql.MAX), plantIds.length ? JSON.stringify(plantIds) : null)
    .input('year', sql.Int, year)
    .input('prevYear', sql.Int, year - 1)
    .input('twoYearsBack', sql.Int, year - 2)
    .input('leavingYear', sql.Int, leavingYear)
    .input('prior4End', sql.Int, prior4End);

  const result = await request.query(`
    -- RS0: Usinas no escopo filtrado
    SELECT U.UP_COD AS plantId,
      LTRIM(RTRIM(COALESCE(U.NOME_CURTO, U.NOME))) AS name,
      LTRIM(RTRIM(COALESCE(U.SIGLA, ''))) AS acronym,
      CAST(ISNULL(U.POTENCIA_ONS, 0) AS float) AS powerOns
    FROM dbo.ENG_UHES AS U
    WHERE U.ATIVO = 1
      AND (@plantIds IS NULL OR U.UP_COD IN (SELECT CONVERT(int, value) FROM OPENJSON(@plantIds)))
      AND (@allowedPlants IS NULL OR U.UP_COD IN (SELECT CONVERT(int, value) FROM OPENJSON(@allowedPlants)))
    ORDER BY U.ORDEM, U.NOME_CURTO;


    -- RS1: IDs de referência e de dezembro do ano selecionado e dos dois anteriores
    SELECT K.UHE_ID AS plantId, K.ANO AS ano, K.MES AS mes,
      CAST(K.ID_REF AS float) AS idRef,
      CAST(K.IDv AS float) AS idv,
      LTRIM(RTRIM(COALESCE(K.ORIGEM, ''))) AS origem
    FROM dbo.PERF_KPI_PARAMETROS AS K
    INNER JOIN dbo.ENG_UHES AS U ON U.UP_COD = K.UHE_ID AND U.ATIVO = 1
    WHERE K.MES = 12
      AND K.ANO IN (@twoYearsBack, @prevYear, @year)
      AND (@plantIds IS NULL OR K.UHE_ID IN (SELECT CONVERT(int, value) FROM OPENJSON(@plantIds)))
      AND (@allowedPlants IS NULL OR K.UHE_ID IN (SELECT CONVERT(int, value) FROM OPENJSON(@allowedPlants)));

    -- RS2: Fallback de ID_REF em PERF_PROJECOES_TAXAS (caso PERF_KPI_PARAMETROS não tenha o ano)
    SELECT T.UHE_ID AS plantId,
      AVG(CAST(T.ID_REF AS float)) AS idRef
    FROM dbo.PERF_PROJECOES_TAXAS AS T
    INNER JOIN dbo.ENG_UHES AS U ON U.UP_COD = T.UHE_ID AND U.ATIVO = 1
    WHERE T.ANO = @year AND T.ID_REF IS NOT NULL
      AND (@plantIds IS NULL OR T.UHE_ID IN (SELECT CONVERT(int, value) FROM OPENJSON(@plantIds)))
      AND (@allowedPlants IS NULL OR T.UHE_ID IN (SELECT CONVERT(int, value) FROM OPENJSON(@allowedPlants)))
    GROUP BY T.UHE_ID;

    -- RS3: Histórico ONS para horas saindo da janela de 60 meses
    SELECT A.UHE_ID AS plantId, P.ANO AS ano,
      SUM(CAST(ISNULL(P.HDP, 0) + ISNULL(P.HEDP, 0) AS float)) AS hdp,
      SUM(CAST(ISNULL(P.HDF, 0) + ISNULL(P.HEDF, 0) AS float)) AS hdf
    FROM dbo.PERF_ONS_PARAMETROS AS P
    INNER JOIN dbo.ENG_ATIVOS_UHE AS A ON A.ATIVO_UHE_ID = P.ATIVO_UHE_ID
    INNER JOIN dbo.ENG_UHES AS U ON U.UP_COD = A.UHE_ID AND U.ATIVO = 1
    WHERE P.ANO BETWEEN @leavingYear AND @prior4End
      AND (@plantIds IS NULL OR A.UHE_ID IN (SELECT CONVERT(int, value) FROM OPENJSON(@plantIds)))
      AND (@allowedPlants IS NULL OR A.UHE_ID IN (SELECT CONVERT(int, value) FROM OPENJSON(@allowedPlants)))
    GROUP BY A.UHE_ID, P.ANO;
  `);

  const scopedPlants = result.recordsets[0].map((r) => ({
    id: Number(r.plantId),
    name: String(r.name || '').trim(),
    acronym: String(r.acronym || '').trim(),
    powerOns: Number(r.powerOns) || 0
  }));
  const plantById = new Map(scopedPlants.map((p) => [p.id, p]));


  // Indexa ID_REF, IDv (Dez ano anterior e Dez ano selecionado) vindos diretamente do banco
  const kpiRows = result.recordsets[1] || [];
  const prevDecRows = kpiRows.filter((r) => Number(r.ano) === year - 1);
  const targetDecRows = kpiRows.filter((r) => Number(r.ano) === year);
  const fallbackRefRows = result.recordsets[2] || [];
  const twoYearsBackDb = new Map(kpiRows.filter((row) => Number(row.ano) === year - 2)
    .map((row) => [Number(row.plantId), toPercentage(row.idv)])
    .filter(([, value]) => value != null));

  const weightOf = (row) => plantById.get(Number(row.plantId))?.powerOns || 0;

  const onsRefSource = targetDecRows.some((r) => r.idRef != null)
    ? targetDecRows
    : prevDecRows.some((r) => r.idRef != null)
      ? prevDecRows
      : fallbackRefRows;

  const onsRefPct = weightedAverage(onsRefSource, (r) => toPercentage(r.idRef), weightOf);
  const prevDecIdPct = weightedAverage(prevDecRows, (r) => toPercentage(r.idv), weightOf);
  const targetDecIdPct = weightedAverage(targetDecRows, (r) => toPercentage(r.idv), weightOf);

  // Horas saindo (ano - 5) e próximos 4 anos que sairão da janela (ano - 4 .. ano - 1)
  const onsRows = result.recordsets[3] || [];
  const leavingMap = new Map();
  for (let y = leavingYear; y <= prior4End; y += 1) {
    leavingMap.set(y, { year: y, hdp: 0, hdf: 0, hasData: false });
  }
  for (const row of onsRows) {
    const bucket = leavingMap.get(Number(row.ano));
    if (!bucket) continue;
    bucket.hdp += Number(row.hdp) || 0;
    bucket.hdf += Number(row.hdf) || 0;
    bucket.hasData = true;
  }

  let forecastGoals = null;
  try {
    forecastGoals = await computeForecastCascadeGoals({ year, endYear, scopedPlants, allowedPlantIds, twoYearsBackDb });
    for (const [y, extra] of forecastGoals?.futureLeavingByYear || []) {
      const bucket = leavingMap.get(y);
      if (!bucket) continue;
      bucket.hdp += extra.hdp;
      bucket.hdf += extra.hdf;
      bucket.hasData = true;
    }
  } catch (error) {
    console.error('Falha ao calcular metas do Forecast para o gráfico de cascata:', error?.message || error);
  }

  const twoYearsBackReference = forecastGoals?.twoYearsBackReference;
  const twoYearsBackDecIdPct = weightedAverage(scopedPlants,
    (plant) => twoYearsBackReference?.values.get(plant.id) ?? twoYearsBackDb.get(plant.id),
    (plant) => plant.powerOns);
  const aggregated = forecastGoals?.breakdown ?? aggregateCascadeGroups([], year, endYear);

  const currentLeaving = leavingMap.get(leavingYear);
  const leavingYears = [...leavingMap.values()]
    .filter((entry) => entry.hasData)
    .map((entry) => ({
      year: entry.year,
      exitYear: entry.year + 5,
      isCurrent: entry.year === leavingYear,
      hours: round1(entry.hdp + entry.hdf),
      hdp: round1(entry.hdp),
      hdf: round1(entry.hdf)
    }));

  const scopeLabel = scopedPlants.length === 1
    ? scopedPlants[0].name
    : (plantIds.length === 0 && allowedPlantIds == null)
      ? 'CTG Brasil'
      : scopedPlants.length > 1
        ? `${scopedPlants.length} Usinas Selecionadas`
        : 'Nenhuma usina selecionada';

  return {
    year,
    endYear,
    scopeLabel,
    plantCount: scopedPlants.length,
    plants: scopedPlants.map((p) => ({ id: p.id, name: p.name, acronym: p.acronym })),
    groups: aggregated.groups,
    totalPlannedHours: aggregated.totalHours,
    totalPlannedHdp: aggregated.totalHdp,
    totalPlannedHdf: aggregated.totalHdf,
    totalPlannedStats: aggregated.totalStats,
    references: {
      onsRefPct: onsRefPct != null ? round2(onsRefPct) : null,
      prevDecYear: year - 1,
      prevDecIdPct: prevDecIdPct != null ? round2(prevDecIdPct) : null,
      twoYearsBackDecYear: year - 2,
      twoYearsBackDecIdPct: twoYearsBackDecIdPct != null ? round2(twoYearsBackDecIdPct) : null,
      twoYearsBackDecProjected: twoYearsBackReference?.projected ?? false,
      targetDecIdPct: targetDecIdPct != null ? round2(targetDecIdPct) : null
    },
    goals: forecastGoals?.goals ?? [],
    leaving: {
      year: leavingYear,
      hours: currentLeaving?.hasData ? round1(currentLeaving.hdp + currentLeaving.hdf) : null,
      hdp: currentLeaving?.hasData ? round1(currentLeaving.hdp) : null,
      hdf: currentLeaving?.hasData ? round1(currentLeaving.hdf) : null
    },
    leavingYears
  };
}

module.exports = {
  getPlanningCascade,
  aggregateCascadeGroups
};
