const database = require('../config/database');
const { queryRead } = require('../services/sqlReadRequest');
const { sql } = database;
const { normalizarEventoSql, agregarManutencoesMensal } = require('../services/onsMaintenanceEngine');
const fidSimulatorRepository = require('./fidSimulatorRepository');

const HARDCODED_GOALS_MAX_YEAR = 2026;
const partialColumnCache = new WeakMap();

async function hasPartialScheduleColumn(pool) {
  if (!pool || typeof pool.request !== 'function') return false;
  if (partialColumnCache.has(pool)) return partialColumnCache.get(pool);
  try {
    const res = await pool.request().query(`
      SELECT CASE WHEN COL_LENGTH(N'dbo.PLAN_MANUTENCAO', N'JORNADA_PARCIAL_JSON') IS NOT NULL THEN 1 ELSE 0 END AS hasCol;
    `);
    const hasCol = Boolean(res.recordset?.[0]?.hasCol);
    partialColumnCache.set(pool, hasCol);
    return hasCol;
  } catch {
    return false;
  }
}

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

function daysInYear(year) {
  return ((year % 4 === 0 && year % 100 !== 0) || year % 400 === 0) ? 366 : 365;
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

/**
 * Agrupa eventos do planejamento por `Legenda Gantt` (LEGENDA_GRAFICO),
 * somando exclusivamente as horas aceitas pelo motor ONS (HDP, HDF, HEDP e HEDF sem expurgo,
 * com resolução de sobreposições por UG/dia e teto 24h/dia) dentro de [year, endYear].
 */
function aggregateCascadeGroups(rowsOrEvents, year, endYear = year, officialByCeg = null) {
  const events = (rowsOrEvents || []).map((item) => (
    item && Object.prototype.hasOwnProperty.call(item, 'ativa_no_plano')
      ? item
      : normalizarEventoSql(item)
  ));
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
    if (ev.data_inicio && ev.data_fim && (ev.data_inicio >= end || ev.data_fim < start)) continue;

    const { hdp = 0, hdf = 0, expurgo = 0 } = eventHours.get(ev) || {};
    const total = hdp + hdf;
    const rawLegend = String(ev.legenda_grafico ?? '').trim();
    const isUnnamed = !rawLegend;
    if (isUnnamed && total <= 1e-6) continue;

    const label = rawLegend || 'Sem legenda';
    const isForcedOnly = ev.campo_impacto === 'HDF' || ev.campo_impacto === 'HEDF' || ev.tipo_manut === 'HDF';
    const plantKey = ev.uhe_id != null ? String(ev.uhe_id) : String(ev.usina ?? '');
    const unitKey = ev.ug_id != null ? String(ev.ug_id) : `${plantKey}:${ev.numero_ug ?? ''}`;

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
    const rank = (x) => (x.isForced ? 2 : x.isUnnamed ? 1 : 0);
    return rank(a) - rank(b) || a.label.localeCompare(b.label, 'pt-BR', { numeric: true, sensitivity: 'base' });
  });

  let cumulativeMicros = 0;
  let hdpTenths = 0;
  let hdfTenths = 0;
  // Arredonda o acumulado e separa HDP/HDF com o mesmo arredondamento das barras.
  const addHours = (hours) => {
    const previousTenths = Math.round(cumulativeMicros / 1e5);
    cumulativeMicros += Math.round((Number(hours) || 0) * 1e6);
    return Math.round(cumulativeMicros / 1e5) - previousTenths;
  };
  const list = sortedGroups.map((g) => {
    const groupHdp = addHours(g.hdp);
    const groupHdf = addHours(g.hdf);
    hdpTenths += groupHdp;
    hdfTenths += groupHdf;
    return {
      label: g.label,
      hours: (groupHdp + groupHdf) / 10,
      hdp: groupHdp / 10,
      hdf: groupHdf / 10,
      expurgoHours: round1(g.expurgoHours),
      avgHours: g.eventCount > 0 ? round1(g.hours / g.eventCount) : 0,
      maxHours: round1(g.maxEventHours),
      eventCount: g.eventCount,
      unitCount: g.units.size,
      plantCount: g.plants.size,
      isForced: g.isForced,
      isUnnamed: g.isUnnamed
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

/**
 * Converte metas percentuais de ID (120%, 100%, 80%) do banco em orçamento equivalente
 * de horas de indisponibilidade no ano de referência usando a janela móvel de 60 meses.
 */
function computeGoalBudgets({ goalsPct, prior4Indisp, prior4Hp, targetYearHp }) {
  const hp5 = (Number(prior4Hp) || 0) + (Number(targetYearHp) || 0);
  if (!(hp5 > 0) || !goalsPct) return [];

  const defs = [
    { key: '120', label: 'Goal 120%', pct: goalsPct.goal120 },
    { key: '100', label: 'Goal 100%', pct: goalsPct.goal100 },
    { key: '80', label: 'Goal 80%', pct: goalsPct.goal80 }
  ];

  const out = [];
  for (const def of defs) {
    if (def.pct === null || def.pct === undefined || !Number.isFinite(Number(def.pct)) || Number(def.pct) <= 0) {
      continue;
    }
    const pct = round2(Number(def.pct));
    const allowed5Years = (1 - pct / 100) * hp5;
    const budgetHours = Math.max(0, allowed5Years - (Number(prior4Indisp) || 0));
    out.push({
      key: def.key,
      label: def.label,
      idPct: pct,
      hours: round1(budgetHours)
    });
  }
  return out;
}

/**
 * Calcula as metas percentuais de ID (120%, 100%, 80%) e a janela de 4 anos anteriores
 * usando exatamente o mesmo modelo da página 'Desempenho - Forecast'
 * (`evaluateAvailabilityTargets` / `consolidateAvailabilityTargets`).
 */
async function computeForecastCascadeGoals({ year, endYear = year, scopedPlants, allowedPlantIds }) {
  const dados = await fidSimulatorRepository.getFidSimulatorData({
    allowedPlantIds,
    includeSager: false
  });
  if (!dados || !dados.sql_conectado || !Array.isArray(dados.usinas) || !dados.usinas.length) {
    return null;
  }

  const scopedIds = new Set((scopedPlants || []).map((p) => Number(p.id)));
  const scopedAcronyms = new Set(
    (scopedPlants || []).map((p) => String(p.acronym || '').trim().toUpperCase()).filter(Boolean)
  );
  const matchedUsinas = dados.usinas.filter((u) => (
    (u.plantId != null && scopedIds.has(Number(u.plantId)))
    || (u.sigla && scopedAcronyms.has(String(u.sigla).trim().toUpperCase()))
  ));
  if (!matchedUsinas.length) return null;

  const [
    { evaluateAvailabilityTargets, consolidateAvailabilityTargets, diffMonths, roundAvailabilityHours },
    { mesDe, horasMes, moverMes, construirEdicoesPlano },
    { getUgsForCeg }
  ] = await Promise.all([
    import('../../public/js/fid-plan-model.mjs'),
    import('../../public/js/fid-engine.mjs'),
    import('../../public/js/fid-scenario-model.mjs')
  ]);

  const targetEntries = [];
  const evaluatedUsinas = [];
  for (const usina of matchedUsinas) {
    try {
      const entry = evaluateAvailabilityTargets(dados, {
        codCeg: usina.cod_ceg,
        year,
        chartStartYear: year,
        chartEndYear: year,
        hdfMode: 'scenario_only',
        aplicarExpurgosOfficial: true
      });
      if (entry?.targets?.length) {
        targetEntries.push(entry);
        evaluatedUsinas.push(usina);
      }
    } catch {
      // ignora usina sem série histórica suficiente
    }
  }
  if (!targetEntries.length) return null;

  const summary = targetEntries.length > 1
    ? consolidateAvailabilityTargets(targetEntries)
    : targetEntries[0];

  const yearIndex = summary.decembers.indexOf(`${year}-12`);
  const decValueFor = (level) => {
    const found = (summary.targets || []).find((t) => t.level === level);
    return toPercentage(found?.annual?.[yearIndex] ?? found?.monthly?.[11] ?? null);
  };

  const goalsPct = {
    goal120: decValueFor(120),
    goal100: decValueFor(100),
    goal80: decValueFor(80)
  };
  if (goalsPct.goal120 == null && goalsPct.goal100 == null && goalsPct.goal80 == null) {
    return null;
  }

  const goals = (summary.targets || [])
    .map((target) => {
      const pct = toPercentage(target.annual?.[yearIndex] ?? target.monthly?.[11] ?? null);
      const hours = target.annualHours?.[yearIndex];
      if (pct == null || !Number.isFinite(hours)) return null;
      return {
        key: String(target.level),
        label: `Goal ${target.level}%`,
        idPct: round2(pct),
        hours: roundAvailabilityHours(hours)
      };
    })
    .filter(Boolean);

  const base = mesDe(dados.mes_base);
  const prior4StartYm = `${year - 4}-01`;
  const prior4EndYm = `${year - 1}-12`;
  const leavingYear = year - 5;
  const leavingStartYm = `${leavingYear}-01`;
  const leavingEndYm = `${leavingYear}-12`;

  const evaluatedCegs = new Set(evaluatedUsinas.map((u) => u.cod_ceg));
  let prior4Indisp = 0;
  let prior4Hp = 0;
  let targetYearHp = 0;
  const futureLeavingByYear = new Map();

  for (const h of (dados.horas || [])) {
    if (!h || !evaluatedCegs.has(h.cod_ceg)) continue;
    const ym = mesDe(h.data);
    if (!ym || ym > base) continue;
    if (ym >= prior4StartYm && ym <= prior4EndYm) {
      const hdp = (Number(h.HDP) || 0) + (Number(h.HEDP) || 0);
      const hdf = (Number(h.HDF) || 0) + (Number(h.HEDF) || 0);
      const hp = Number(h.HP) > 0 ? Number(h.HP) : horasMes(ym);
      prior4Indisp += hdp + hdf;
      prior4Hp += hp;
    }
  }

  const neededPriorMonths = diffMonths(base, prior4EndYm);
  for (const usina of evaluatedUsinas) {
    const ugs = getUgsForCeg(dados, usina.cod_ceg);
    const scopedMatch = (scopedPlants || []).find((p) => p.id === Number(usina.plantId));
    const numUgs = ugs.length || (scopedMatch?.nrUgsOns || 0);
    targetYearHp += numUgs * daysInYear(year) * 24;

    if (neededPriorMonths > 0 && numUgs > 0) {
      const horizonte = Math.min(264, neededPriorMonths);
      const officialEditions = construirEdicoesPlano(dados, usina.cod_ceg, horizonte, {
        aplicarExpurgos: true
      });

      for (let i = 1; i <= horizonte; i += 1) {
        const ym = moverMes(base, i);
        const ymYear = Number(ym.slice(0, 4));
        if (ym >= prior4StartYm && ym <= prior4EndYm) {
          prior4Hp += horasMes(ym) * numUgs;
        }
        if (ymYear >= leavingYear && ymYear <= year - 1) {
          if (!futureLeavingByYear.has(ymYear)) {
            futureLeavingByYear.set(ymYear, { hdp: 0, hdf: 0 });
          }
        }
      }

      for (const [key, slot] of Object.entries(officialEditions)) {
        if (!slot) continue;
        const ym = key.slice(0, 7);
        const ymYear = Number(ym.slice(0, 4));
        const hdp = (Number(slot.HDP) || 0) + (Number(slot.HEDP) || 0);
        const hdf = (Number(slot.HDF) || 0) + (Number(slot.HEDF) || 0);
        if (ym >= prior4StartYm && ym <= prior4EndYm) {
          prior4Indisp += hdp + hdf;
        }
        if (ymYear >= leavingYear && ymYear <= year - 1) {
          const entry = futureLeavingByYear.get(ymYear) || { hdp: 0, hdf: 0 };
          entry.hdp += hdp;
          entry.hdf += hdf;
          futureLeavingByYear.set(ymYear, entry);
        }
      }
    }
  }

  let breakdown = null;
  if (Array.isArray(dados.manutencoes_eventos) && dados.manutencoes_eventos.length) {
    const officialByCeg = new Map(targetEntries.map(({ codCeg }) => [
      codCeg,
      construirEdicoesPlano(dados, codCeg, 1, { inicioPlano: `${year}-01`, fimPlano: `${endYear}-12` })
    ]));
    const endDate = `${endYear + 1}-01-01`;
    const events = dados.manutencoes_eventos.filter((event) => (
      officialByCeg.has(event.cod_ceg) && event.data_inicio < endDate
    ));
    breakdown = aggregateCascadeGroups(events, year, endYear, officialByCeg);
  }

  return {
    goals,
    breakdown,
    goalsPct,
    prior4Indisp,
    prior4Hp,
    targetYearHp,
    futureLeavingByYear
  };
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
  const prior4Start = year - 4;
  const prior4End = year - 1;

  const pool = await database.getPool();
  const supportsPartial = await hasPartialScheduleColumn(pool);
  const request = pool.request()
    .input('allowedPlants', sql.NVarChar(sql.MAX), allowedPlantIds == null ? null : JSON.stringify(allowedPlantIds))
    .input('plantIds', sql.NVarChar(sql.MAX), plantIds.length ? JSON.stringify(plantIds) : null)
    .input('year', sql.Int, year)
    .input('prevYear', sql.Int, year - 1)
    .input('twoYearsBack', sql.Int, year - 2)
    .input('leavingYear', sql.Int, leavingYear)
    .input('prior4Start', sql.Int, prior4Start)
    .input('prior4End', sql.Int, prior4End)
    .input('yearStart', sql.DateTime, new Date(`${year}-01-01T00:00:00.000Z`))
    .input('yearEnd', sql.DateTime, new Date(`${endYear + 1}-01-01T00:00:00.000Z`));

  const result = await queryRead(request, `
    -- RS0: Usinas no escopo filtrado
    SELECT U.UP_COD AS plantId,
      LTRIM(RTRIM(COALESCE(U.NOME_CURTO, U.NOME))) AS name,
      LTRIM(RTRIM(COALESCE(U.SIGLA, ''))) AS acronym,
      ISNULL(U.NR_UGS_ONS, 0) AS nrUgsOns,
      CAST(ISNULL(U.POTENCIA_ONS, 0) AS float) AS powerOns
    FROM dbo.ENG_UHES AS U
    WHERE U.ATIVO = 1
      AND (@plantIds IS NULL OR U.UP_COD IN (SELECT CONVERT(int, value) FROM OPENJSON(@plantIds)))
      AND (@allowedPlants IS NULL OR U.UP_COD IN (SELECT CONVERT(int, value) FROM OPENJSON(@allowedPlants)))
    ORDER BY U.ORDEM, U.NOME_CURTO;

    -- RS1: Manutenções ativas no plano (inclui HDP e HDF, exclui Cancelado)
    SELECT P.PLAN_ID, P.POLO, P.UHE_ID, P.UHE, P.UG_ID, P.UG,
      P.[UG PRINCIPAL] AS ugPrincipal,
      P.POTENCIA, P.CLASSIFICACAO, P.RETORNO_DIARIO, P.TIPO_ID, P.TIPO,
      P.DESCRICAO, P.DESCRICAO_COMPLETA, P.STATUS, P.OBSERVACAO,
      LTRIM(RTRIM(COALESCE(P.LEGENDA_GRAFICO, ''))) AS LEGENDA_GRAFICO,
      P.INICIO, P.TERMINO, P.DURACAO_DIAS,
      P.EXPURGO_HORAS, P.INDISP_HORAS, P.PLANO, P.BASELINE,
      ${supportsPartial ? 'PM.JORNADA_PARCIAL_JSON' : 'CAST(NULL AS nvarchar(500))'} AS JORNADA_PARCIAL_JSON
    FROM dbo.vPLAN_MANUTENCAO_UGS AS P
    ${supportsPartial ? 'LEFT JOIN dbo.PLAN_MANUTENCAO AS PM ON PM.PLAN_ID = P.PLAN_ID' : ''}
    WHERE P.PLANO = 'Sim'
      AND UPPER(LTRIM(RTRIM(ISNULL(P.STATUS, '')))) NOT LIKE 'CANCELAD%'
      AND P.INICIO < @yearEnd AND P.TERMINO >= @yearStart
      AND (@plantIds IS NULL OR P.UHE_ID IN (SELECT CONVERT(int, value) FROM OPENJSON(@plantIds)))
      AND (@allowedPlants IS NULL OR P.UHE_ID IN (SELECT CONVERT(int, value) FROM OPENJSON(@allowedPlants)))
    ORDER BY P.INICIO, P.UHE, P.UG, P.PLAN_ID;

    -- RS2: IDs de referência e realizados do banco (PERF_KPI_PARAMETROS para Dez/(ano-2), Dez/(ano-1) e Dez/ano)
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

    -- RS3: Fallback de ID_REF em PERF_PROJECOES_TAXAS (caso PERF_KPI_PARAMETROS não tenha o ano)
    SELECT T.UHE_ID AS plantId,
      AVG(CAST(T.ID_REF AS float)) AS idRef
    FROM dbo.PERF_PROJECOES_TAXAS AS T
    INNER JOIN dbo.ENG_UHES AS U ON U.UP_COD = T.UHE_ID AND U.ATIVO = 1
    WHERE T.ANO = @year AND T.ID_REF IS NOT NULL
      AND (@plantIds IS NULL OR T.UHE_ID IN (SELECT CONVERT(int, value) FROM OPENJSON(@plantIds)))
      AND (@allowedPlants IS NULL OR T.UHE_ID IN (SELECT CONVERT(int, value) FROM OPENJSON(@allowedPlants)))
    GROUP BY T.UHE_ID;

    -- RS4: Metas de ID do banco (PERF_METAS_CTG)
    SELECT M.UHE_ID AS plantId,
      CAST(M.[ID GOAL 120%] AS float) AS goal120,
      CAST(M.[ID GOAL 100%] AS float) AS goal100,
      CAST(M.[ID GOAL 80%] AS float) AS goal80
    FROM dbo.PERF_METAS_CTG AS M
    INNER JOIN dbo.ENG_UHES AS U ON U.UP_COD = M.UHE_ID AND U.ATIVO = 1
    WHERE M.ANO = @year
      AND (@plantIds IS NULL OR M.UHE_ID IN (SELECT CONVERT(int, value) FROM OPENJSON(@plantIds)))
      AND (@allowedPlants IS NULL OR M.UHE_ID IN (SELECT CONVERT(int, value) FROM OPENJSON(@allowedPlants)));

    -- RS5: Histórico ONS para horas saindo (ano - 5) e 4 anos anteriores (ano - 4 .. ano - 1)
    SELECT A.UHE_ID AS plantId, P.ANO AS ano,
      SUM(CAST(ISNULL(P.HDP, 0) + ISNULL(P.HEDP, 0) AS float)) AS hdp,
      SUM(CAST(ISNULL(P.HDF, 0) + ISNULL(P.HEDF, 0) AS float)) AS hdf,
      SUM(CAST(ISNULL(P.HP, 0) AS float)) AS hp
    FROM dbo.PERF_ONS_PARAMETROS AS P
    INNER JOIN dbo.ENG_ATIVOS_UHE AS A ON A.ATIVO_UHE_ID = P.ATIVO_UHE_ID
    INNER JOIN dbo.ENG_UHES AS U ON U.UP_COD = A.UHE_ID AND U.ATIVO = 1
    WHERE P.ANO BETWEEN @leavingYear AND @prior4End
      AND (@plantIds IS NULL OR A.UHE_ID IN (SELECT CONVERT(int, value) FROM OPENJSON(@plantIds)))
      AND (@allowedPlants IS NULL OR A.UHE_ID IN (SELECT CONVERT(int, value) FROM OPENJSON(@allowedPlants)))
    GROUP BY A.UHE_ID, P.ANO;
  `, filters.signal);
  filters.signal?.throwIfAborted();

  const scopedPlants = result.recordsets[0].map((r) => ({
    id: Number(r.plantId),
    name: String(r.name || '').trim(),
    acronym: String(r.acronym || '').trim(),
    nrUgsOns: Number(r.nrUgsOns) || 0,
    powerOns: Number(r.powerOns) || 0
  }));
  const plantById = new Map(scopedPlants.map((p) => [p.id, p]));

  let aggregated = aggregateCascadeGroups(result.recordsets[1], year, endYear);

  // Indexa ID_REF, IDv (Dez ano-2, Dez ano anterior e Dez ano selecionado) vindos diretamente do banco
  const kpiRows = result.recordsets[2] || [];
  const twoYearsBackDecRows = kpiRows.filter((r) => Number(r.ano) === year - 2);
  const prevDecRows = kpiRows.filter((r) => Number(r.ano) === year - 1);
  const targetDecRows = kpiRows.filter((r) => Number(r.ano) === year);
  const fallbackRefRows = result.recordsets[3] || [];

  const weightOf = (row) => plantById.get(Number(row.plantId))?.powerOns || 0;

  const onsRefSource = targetDecRows.some((r) => r.idRef != null)
    ? targetDecRows
    : prevDecRows.some((r) => r.idRef != null)
      ? prevDecRows
      : fallbackRefRows;

  const onsRefPct = weightedAverage(onsRefSource, (r) => toPercentage(r.idRef), weightOf);
  const prevDecIdPct = weightedAverage(prevDecRows, (r) => toPercentage(r.idv), weightOf);
  const twoYearsBackDecIdPct = weightedAverage(twoYearsBackDecRows, (r) => toPercentage(r.idv), weightOf);
  const targetDecIdPct = weightedAverage(targetDecRows, (r) => toPercentage(r.idv), weightOf);

  // Horas saindo (ano - 5) e próximos 4 anos que sairão da janela (ano - 4 .. ano - 1)
  const onsRows = result.recordsets[5] || [];
  const leavingMap = new Map();
  for (let y = leavingYear; y <= prior4End; y += 1) {
    leavingMap.set(y, { year: y, hdp: 0, hdf: 0, hasData: false });
  }
  let prior4Indisp = 0;
  let prior4Hp = 0;

  for (const row of onsRows) {
    const ano = Number(row.ano);
    const hdp = Number(row.hdp) || 0;
    const hdf = Number(row.hdf) || 0;
    const hp = Number(row.hp) || 0;
    const bucket = leavingMap.get(ano);
    if (bucket) {
      bucket.hdp += hdp;
      bucket.hdf += hdf;
      bucket.hasData = true;
    }
    if (ano >= prior4Start && ano <= prior4End) {
      prior4Indisp += hdp + hdf;
      prior4Hp += hp;
    }
  }

  // Metas de ID: para <= 2026 usa valores hardcoded do banco (PERF_METAS_CTG);
  // para os próximos anos (> 2026) calcula as metas com o mesmo modelo da página 'Desempenho - Forecast'.
  const metaRows = result.recordsets[4] || [];
  let goalsPct = null;
  let goalsSource = null;
  let targetYearHp = 0;
  let forecastDirectGoals = null;

  if (year <= HARDCODED_GOALS_MAX_YEAR) {
    if (metaRows.length) {
      goalsPct = {
        goal120: weightedAverage(metaRows, (r) => toPercentage(r.goal120), weightOf),
        goal100: weightedAverage(metaRows, (r) => toPercentage(r.goal100), weightOf),
        goal80: weightedAverage(metaRows, (r) => toPercentage(r.goal80), weightOf)
      };
      goalsSource = 'database';
    }
    const metaPlantIds = new Set(metaRows.map((r) => Number(r.plantId)));
    const targetYearHours = daysInYear(year) * 24;
    targetYearHp = scopedPlants
      .filter((p) => p.nrUgsOns > 0 && (!metaPlantIds.size || metaPlantIds.has(p.id)))
      .reduce((sum, p) => sum + p.nrUgsOns * targetYearHours, 0);
  } else {
    try {
      filters.signal?.throwIfAborted();
      const forecastGoals = await computeForecastCascadeGoals({
        year,
        endYear,
        scopedPlants,
        allowedPlantIds
      });
      if (forecastGoals) {
        forecastDirectGoals = forecastGoals.goals?.length ? forecastGoals.goals : null;
        if (forecastGoals.breakdown) aggregated = forecastGoals.breakdown;
        goalsPct = forecastGoals.goalsPct;
        goalsSource = 'forecast';
        prior4Indisp = forecastGoals.prior4Indisp;
        prior4Hp = forecastGoals.prior4Hp;
        targetYearHp = forecastGoals.targetYearHp;
        for (const [y, extra] of (forecastGoals.futureLeavingByYear || new Map()).entries()) {
          const bucket = leavingMap.get(y);
          if (bucket) {
            bucket.hdp += extra.hdp;
            bucket.hdf += extra.hdf;
            bucket.hasData = true;
          }
        }
      }
    } catch (error) {
      console.error('Falha ao calcular metas do Forecast para o gráfico de cascata:', error?.message || error);
    }
  }

  const goals = forecastDirectGoals || computeGoalBudgets({ goalsPct, prior4Indisp, prior4Hp, targetYearHp });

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
      twoYearsBackDecProjected: false,
      targetDecIdPct: targetDecIdPct != null ? round2(targetDecIdPct) : null
    },
    goals,
    goalsSource,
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
  HARDCODED_GOALS_MAX_YEAR,
  getPlanningCascade,
  aggregateCascadeGroups,
  computeGoalBudgets,
  computeForecastCascadeGoals
};
