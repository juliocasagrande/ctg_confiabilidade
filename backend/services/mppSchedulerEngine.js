/**
 * Motor determinístico de cálculo automático de datas para MPP0, MPP1 e MPP2.
 *
 * Regras de negócio:
 * - MPP0: 5 dias corridos, intervalo padrão de 2,5 anos (21.900 h) FIXO calendário (não usa fator de utilização).
 * - MPP1: 15 dias corridos, intervalo padrão de 45.000 h ajustado pelo fator de utilização (Horas = Intervalo / Fator).
 * - MPP2: 60 dias corridos, intervalo padrão de 90.000 h ajustado pelo fator de utilização (Horas = Intervalo / Fator).
 * - Personalização opcional por usina (intervalos e durações).
 * - Hierarquia de contadores:
 *   - MPP2 (e MOD histórica) zera os contadores de MPP2, MPP1 e MPP0.
 *   - MPP1 zera os contadores de MPP1 e MPP0.
 *   - MPP0 zera o contador de MPP0.
 * - Duração em dias corridos inclusivos (Início + (Duração - 1) dias = Término).
 */

const DEFAULT_MPP_PARAMS = Object.freeze({
  MPP0: Object.freeze({ intervaloHoras: 21900, duracaoDias: 5, usaFator: false }),
  MPP1: Object.freeze({ intervaloHoras: 45000, duracaoDias: 15, usaFator: true }),
  MPP2: Object.freeze({ intervaloHoras: 90000, duracaoDias: 60, usaFator: true })
});

const VALID_MPP_TYPES = Object.freeze(['MPP0', 'MPP1', 'MPP2']);
const TYPE_PRIORITY = Object.freeze({ MPP2: 3, MPP1: 2, MPP0: 1 });
const MS_PER_DAY = 86400000;

/** Converte Date ou string ISO em YYYY-MM-DD (UTC) ou null. */
function toIsoDate(value) {
  if (!value) return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    return value.toISOString().slice(0, 10);
  }
  const text = String(value).trim();
  const match = text.match(/^(\d{4}-\d{2}-\d{2})/);
  if (!match) return null;
  const parsed = new Date(`${match[1]}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== match[1]) return null;
  return match[1];
}

/** Converte YYYY-MM-DD em número de dias inteiros desde 1970-01-01 (UTC). */
function isoToDayNum(iso) {
  const clean = toIsoDate(iso);
  if (!clean) return null;
  const [y, m, d] = clean.split('-').map(Number);
  return Math.floor(Date.UTC(y, m - 1, d) / MS_PER_DAY);
}

/** Converte número de dias UTC em YYYY-MM-DD. */
function dayNumToIso(dayNum) {
  return new Date(dayNum * MS_PER_DAY).toISOString().slice(0, 10);
}

/** Retorna a maior data válida (em dayNum) de uma lista. */
function maxDayNum(...values) {
  let best = null;
  for (const val of values) {
    const n = typeof val === 'number' ? val : isoToDayNum(val);
    if (n !== null && (best === null || n > best)) best = n;
  }
  return best;
}

/** Resolve os parâmetros efetivos (padrão global + sobrescritas opcionais por UHE). */
function resolveEffectiveMppParams(uheOverride = null) {
  const numPos = (v, fallback) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : fallback;
  };
  const intPos = (v, fallback) => {
    const n = Number(v);
    return Number.isInteger(n) && n >= 1 ? n : fallback;
  };
  return {
    MPP0: {
      intervaloHoras: numPos(uheOverride?.mpp0IntervaloH ?? uheOverride?.MPP0_INTERVALO_H, DEFAULT_MPP_PARAMS.MPP0.intervaloHoras),
      duracaoDias: intPos(uheOverride?.mpp0DuracaoDias ?? uheOverride?.MPP0_DURACAO_DIAS, DEFAULT_MPP_PARAMS.MPP0.duracaoDias),
      usaFator: false
    },
    MPP1: {
      intervaloHoras: numPos(uheOverride?.mpp1IntervaloH ?? uheOverride?.MPP1_INTERVALO_H, DEFAULT_MPP_PARAMS.MPP1.intervaloHoras),
      duracaoDias: intPos(uheOverride?.mpp1DuracaoDias ?? uheOverride?.MPP1_DURACAO_DIAS, DEFAULT_MPP_PARAMS.MPP1.duracaoDias),
      usaFator: true
    },
    MPP2: {
      intervaloHoras: numPos(uheOverride?.mpp2IntervaloH ?? uheOverride?.MPP2_INTERVALO_H, DEFAULT_MPP_PARAMS.MPP2.intervaloHoras),
      duracaoDias: intPos(uheOverride?.mpp2DuracaoDias ?? uheOverride?.MPP2_DURACAO_DIAS, DEFAULT_MPP_PARAMS.MPP2.duracaoDias),
      usaFator: true
    }
  };
}

/**
 * Resolve o fator de utilização efetivo e sua origem ('PI', 'HORIMETRO', 'MANUAL', 'OVERRIDE', etc.).
 * Quando o modo é 'PI' mas FATOR_PI ainda não foi sincronizado, faz fallback seguro para MANUAL -> HORIMETRO -> 1.
 */
function resolveEffectiveFactorMeta(unit = {}, overrideFactor = null) {
  const rawMode = String(unit.modoCalculo || unit.MODO_CALCULO || 'MANUAL').toUpperCase();
  const configuredMode = ['MANUAL', 'AUTO', 'PI'].includes(rawMode) ? rawMode : 'MANUAL';
  const piTag = unit.piTag ?? unit.PI_TAG ?? null;
  const piUpdatedAt = unit.piUpdatedAt ?? unit.PI_ATUALIZADO_EM ?? null;
  const rawPi = Number(unit.fatorPi ?? unit.FATOR_PI);
  const fatorPi = Number.isFinite(rawPi) && rawPi > 0 && rawPi <= 1 ? Number(rawPi.toFixed(4)) : null;
  const rawHor = Number(unit.fatorHorimetro ?? unit.FATOR_HORIMETRO);
  const fatorHorimetro = Number.isFinite(rawHor) && rawHor > 0 && rawHor <= 1 ? Number(rawHor.toFixed(4)) : null;
  const rawMan = Number(unit.fatorUtilizacao ?? unit.FATOR_UTILIZACAO);
  const fatorManual = Number.isFinite(rawMan) && rawMan > 0 && rawMan <= 1 ? Number(rawMan.toFixed(4)) : null;

  if (overrideFactor !== null && overrideFactor !== undefined && overrideFactor !== '') {
    const n = Number(overrideFactor);
    if (Number.isFinite(n) && n > 0 && n <= 1) {
      return { factor: Number(n.toFixed(4)), source: 'OVERRIDE', configuredMode, piTag, fatorPi, piUpdatedAt };
    }
  }

  if (configuredMode === 'PI') {
    if (fatorPi !== null) {
      return { factor: fatorPi, source: 'PI', configuredMode, piTag, fatorPi, piUpdatedAt };
    }
    if (fatorManual !== null) {
      return { factor: fatorManual, source: 'MANUAL_FALLBACK_PI', configuredMode, piTag, fatorPi, piUpdatedAt };
    }
    if (fatorHorimetro !== null) {
      return { factor: fatorHorimetro, source: 'HORIMETRO_FALLBACK_PI', configuredMode, piTag, fatorPi, piUpdatedAt };
    }
    return { factor: 1, source: 'PADRAO', configuredMode, piTag, fatorPi, piUpdatedAt };
  }

  if (configuredMode === 'AUTO') {
    if (fatorHorimetro !== null) {
      return { factor: fatorHorimetro, source: 'HORIMETRO', configuredMode, piTag, fatorPi, piUpdatedAt };
    }
    if (fatorManual !== null) {
      return { factor: fatorManual, source: 'MANUAL', configuredMode, piTag, fatorPi, piUpdatedAt };
    }
    return { factor: 1, source: 'PADRAO', configuredMode, piTag, fatorPi, piUpdatedAt };
  }

  if (fatorManual !== null) {
    return { factor: fatorManual, source: 'MANUAL', configuredMode, piTag, fatorPi, piUpdatedAt };
  }
  return { factor: 1, source: 'PADRAO', configuredMode, piTag, fatorPi, piUpdatedAt };
}

/** Resolve o fator de utilização efetivo (0.05..1.00), padrão 1.00 (100%). */
function resolveEffectiveFactor(unit = {}, overrideFactor = null) {
  return resolveEffectiveFactorMeta(unit, overrideFactor).factor;
}

/**
 * Calcula o calendário de horas para um tipo MPP considerando o fator de utilização.
 * MPP0 ignora o fator de utilização (regra fixa de 2,5 anos).
 */
function computeCalendarIntervalDays(tipo, params, fatorUtilizacao) {
  const cfg = params[tipo];
  if (!cfg) throw new Error(`Tipo MPP inválido: ${tipo}`);
  const horasCalendario = cfg.usaFator ? (cfg.intervaloHoras / fatorUtilizacao) : cfg.intervaloHoras;
  return {
    horasCalendario: Number(horasCalendario.toFixed(2)),
    diasCalendario: Math.max(1, Math.round(horasCalendario / 24))
  };
}

/**
 * Calcula todas as MPPs (MPP0, MPP1, MPP2) para uma única UG na janela [windowStart, windowEnd].
 *
 * @param {Object} unit Dados da UG (plantId, plantName, unitId, unitName, numeroUg, codCeg,
 *   ultimaManutencao, mpp0Termino, mpp1Termino, mpp2Termino, modTermino, fatorUtilizacao, modoCalculo, fatorHorimetro)
 * @param {Object} options { windowStart, windowEnd, tipos, uheConfig, overrideFactor, typeIdMap }
 * @returns {Array<Object>} Lista ordenada de eventos MPP calculados
 */
function calculateUnitMppSchedule(unit, options = {}) {
  const winStartNum = isoToDayNum(options.windowStart);
  const winEndNum = isoToDayNum(options.windowEnd);
  if (winStartNum === null || winEndNum === null || winEndNum < winStartNum) {
    throw Object.assign(new Error('Janela de reprogramação inválida (início/término).'), { statusCode: 400 });
  }

  const requestedTypes = new Set(
    (Array.isArray(options.tipos) && options.tipos.length ? options.tipos : VALID_MPP_TYPES)
      .map((t) => String(t || '').trim().toUpperCase())
      .filter((t) => VALID_MPP_TYPES.includes(t))
  );
  if (!requestedTypes.size) {
    throw Object.assign(new Error('Selecione ao menos um tipo de MPP (MPP0, MPP1 ou MPP2).'), { statusCode: 400 });
  }

  const params = resolveEffectiveMppParams(options.uheConfig);
  const fator = resolveEffectiveFactor(unit, options.overrideFactor);

  const int0 = computeCalendarIntervalDays('MPP0', params, fator);
  const int1 = computeCalendarIntervalDays('MPP1', params, fator);
  const int2 = computeCalendarIntervalDays('MPP2', params, fator);

  const ultimaGeralNum = maxDayNum(
    unit.ultimaManutencao,
    unit.mpp0Termino,
    unit.mpp1Termino,
    unit.mpp2Termino,
    unit.modTermino
  );

  // Bases hierárquicas iniciais: MOD e MPP2 resetam MPP1/MPP0; MPP1 reseta MPP0.
  let base2 = maxDayNum(unit.modTermino, unit.mpp2Termino) ?? ultimaGeralNum ?? winStartNum;
  let base1 = maxDayNum(unit.modTermino, unit.mpp2Termino, unit.mpp1Termino) ?? ultimaGeralNum ?? winStartNum;
  let base0 = maxDayNum(unit.modTermino, unit.mpp2Termino, unit.mpp1Termino, unit.mpp0Termino) ?? ultimaGeralNum ?? winStartNum;

  const events = [];
  let cursor = winStartNum;
  const MAX_ITERATIONS = 200;

  for (let iter = 0; iter < MAX_ITERATIONS; iter += 1) {
    const candidates = [
      {
        tipo: 'MPP2',
        baseNum: base2,
        dueNum: base2 + int2.diasCalendario,
        duracaoDias: params.MPP2.duracaoDias,
        horasCalendario: int2.horasCalendario,
        intervaloHoras: params.MPP2.intervaloHoras,
        usaFator: true
      },
      {
        tipo: 'MPP1',
        baseNum: base1,
        dueNum: base1 + int1.diasCalendario,
        duracaoDias: params.MPP1.duracaoDias,
        horasCalendario: int1.horasCalendario,
        intervaloHoras: params.MPP1.intervaloHoras,
        usaFator: true
      },
      {
        tipo: 'MPP0',
        baseNum: base0,
        dueNum: base0 + int0.diasCalendario,
        duracaoDias: params.MPP0.duracaoDias,
        horasCalendario: int0.horasCalendario,
        intervaloHoras: params.MPP0.intervaloHoras,
        usaFator: false
      }
    ].map((c) => {
      const atrasada = c.dueNum < cursor;
      const effectiveStart = atrasada ? cursor : c.dueNum;
      return {
        ...c,
        atrasada,
        effectiveStart,
        effectiveEnd: effectiveStart + c.duracaoDias - 1
      };
    });

    // Ordena por data efetiva de início ascendente; em empate, maior hierarquia (MPP2 > MPP1 > MPP0) vence.
    candidates.sort((a, b) => {
      if (a.effectiveStart !== b.effectiveStart) return a.effectiveStart - b.effectiveStart;
      return TYPE_PRIORITY[b.tipo] - TYPE_PRIORITY[a.tipo];
    });

    let winner = candidates[0];

    // Se uma MPP de maior hierarquia sobrepõe a duração da vencedora, promove para a maior hierarquia.
    for (const higher of candidates) {
      if (TYPE_PRIORITY[higher.tipo] > TYPE_PRIORITY[winner.tipo]) {
        if (higher.effectiveStart <= winner.effectiveEnd) {
          winner = higher;
        }
      }
    }

    if (winner.effectiveStart > winEndNum) break;

    const startIso = dayNumToIso(winner.effectiveStart);
    const endIso = dayNumToIso(winner.effectiveEnd);
    const baseIso = dayNumToIso(winner.baseNum);
    const dueIso = dayNumToIso(winner.dueNum);

    if (requestedTypes.has(winner.tipo)) {
      const typeId = options.typeIdMap?.[winner.tipo] ?? null;
      events.push({
        plantId: Number(unit.plantId),
        plantName: unit.plantName || '',
        plantAcronym: unit.plantAcronym || '',
        codCeg: unit.codCeg || null,
        unitId: Number(unit.unitId),
        unitName: unit.unitName || '',
        numeroUg: unit.numeroUg ?? null,
        tipo: winner.tipo,
        typeId,
        start: startIso,
        end: endIso,
        duracaoDias: winner.duracaoDias,
        horasBrutas: winner.duracaoDias * 24,
        fatorUtilizacao: winner.usaFator ? fator : 1,
        fatorConfigurado: fator,
        usaFator: winner.usaFator,
        intervaloHoras: winner.intervaloHoras,
        horasCalendario: winner.horasCalendario,
        ultimaManutencaoBase: baseIso,
        dataVencimentoOriginal: dueIso,
        atrasada: winner.atrasada,
        classification: 'GUM',
        description: `${winner.tipo} (Auto)`,
        autoGenerated: true
      });
    }

    // Regras de reset hierárquico a partir do término da manutenção executada/programada
    if (winner.tipo === 'MPP2') {
      base2 = winner.effectiveEnd;
      base1 = winner.effectiveEnd;
      base0 = winner.effectiveEnd;
    } else if (winner.tipo === 'MPP1') {
      base1 = winner.effectiveEnd;
      base0 = winner.effectiveEnd;
    } else {
      base0 = winner.effectiveEnd;
    }

    cursor = winner.effectiveEnd + 1;
  }

  return events;
}

/**
 * Calcula o cronograma automático para um conjunto de UGs.
 */
function calculateFleetMppSchedule(units = [], options = {}) {
  const uheConfigsByPlantId = options.uheConfigsByPlantId || new Map();
  const allEvents = [];
  for (const unit of units) {
    const uheConfig = uheConfigsByPlantId instanceof Map
      ? uheConfigsByPlantId.get(Number(unit.plantId))
      : uheConfigsByPlantId[Number(unit.plantId)];
    const unitEvents = calculateUnitMppSchedule(unit, {
      ...options,
      uheConfig
    });
    allEvents.push(...unitEvents);
  }
  allEvents.sort((a, b) => {
    if (a.plantName !== b.plantName) return String(a.plantName).localeCompare(String(b.plantName), 'pt-BR');
    if (a.unitName !== b.unitName) return String(a.unitName).localeCompare(String(b.unitName), 'pt-BR');
    return a.start.localeCompare(b.start);
  });
  return allEvents;
}

module.exports = {
  DEFAULT_MPP_PARAMS,
  VALID_MPP_TYPES,
  toIsoDate,
  resolveEffectiveMppParams,
  resolveEffectiveFactorMeta,
  resolveEffectiveFactor,
  computeCalendarIntervalDays,
  calculateUnitMppSchedule,
  calculateFleetMppSchedule
};
