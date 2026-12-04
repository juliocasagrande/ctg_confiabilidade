export const STATUS = {
  operacao: 'Em operação',
  parada: 'Parada',
  indefinido: 'Indefinida',
  invalidos: 'Dados inválidos',
  sem_dados: 'Sem dados'
};

export const ISSUES = {
  missing_reference: 'Cadastre a data da última MPP2 ou Modernização.',
  missing_manual_factor: 'Salve o fator manual inicial nas configurações.',
  waiting_pi: 'Aguardando leitura PI válida e atualizada.',
  reference_changed: 'Referência MPP2/Modernização alterada. Revise a base manual e reative PI.',
  counter_reset: 'Contadores PI reiniciados. Revise a base manual e reative PI.',
  incomplete_coverage: 'Há lacunas na coleta. Último fator preservado; revise a base manual e reative PI.',
  invalid_factor: 'Cálculo inconsistente. Último fator preservado; revise a base manual.'
};

export function filteredUnits(units, filters) {
  const query = String(filters.search || '').toLocaleLowerCase('pt-BR');
  return units.filter(unit => (!filters.complex || unit.complexName === filters.complex)
    && (!filters.plant || String(unit.plantId) === String(filters.plant))
    && (!filters.status || unit.status === filters.status)
    && (!query || [unit.unitName, unit.plantName, unit.plantAcronym, unit.tag]
      .some(value => String(value || '').toLocaleLowerCase('pt-BR').includes(query))));
}

export function metrics(units) {
  const measured = units.filter(unit => unit.seconds);
  const factorUnits = units.filter(unit => Number.isFinite(unit.factor));
  const hours = units.reduce((sum, unit) => sum + (unit.seconds?.operacao || 0) / 3600, 0);
  // Ponderação por horas de calendário; não usa potência nominal como geração medida.
  const weighted = factorUnits.filter(unit => Number.isFinite(unit.totalHours) && unit.totalHours > 0);
  const totalHours = weighted.reduce((sum, unit) => sum + unit.totalHours, 0);
  const horimeters = units.map(u => Number(u.horimeter)).filter(Number.isFinite);
  const avgHorimeter = horimeters.length
    ? horimeters.reduce((sum, v) => sum + v, 0) / horimeters.length
    : null;
  const piActiveCount = units.filter(u => u.mode === 'PI' && !u.factorIssue).length;
  const autoCount = units.filter(u => u.mode === 'AUTO').length;

  return {
    total: units.length,
    operating: units.filter(unit => unit.status === 'operacao').length,
    stopped: units.filter(unit => unit.status === 'parada').length,
    indefinido: units.filter(unit => unit.status === 'indefinido').length,
    invalidos: units.filter(unit => unit.status === 'invalidos').length,
    sem_dados: units.filter(unit => unit.status === 'sem_dados' || !unit.status).length,
    unknown: units.filter(unit => !['operacao', 'parada'].includes(unit.status)).length,
    measured: measured.length,
    hours,
    factor: totalHours > 0 ? weighted.reduce((sum, unit) => sum + unit.factor * unit.totalHours, 0) / totalHours : null,
    factorCount: weighted.length,
    pending: units.filter(unit => unit.factorIssue).length,
    avgHorimeter,
    piActiveCount,
    autoCount
  };
}

export function plantsFrom(units) {
  const plants = new Map();
  for (const unit of units) {
    if (!plants.has(unit.plantId)) {
      plants.set(unit.plantId, {
        id: unit.plantId,
        name: unit.plantName,
        acronym: unit.plantAcronym,
        complex: unit.complexName,
        units: []
      });
    }
    plants.get(unit.plantId).units.push(unit);
  }
  return [...plants.values()];
}

export function plantSummary(plant) {
  const kpi = metrics(plant.units || []);
  const modes = [...new Set((plant.units || []).map(u => u.factorSource || u.mode || 'Manual'))];
  const primarySource = modes.length === 1 ? modes[0]
    : modes.includes('PI') ? 'PI + Auto' : 'Misto';
  return {
    ...kpi,
    id: plant.id,
    name: plant.name,
    acronym: plant.acronym,
    complex: plant.complex,
    primarySource
  };
}

/**
 * Calcula arcos de distribuição para mostradores SVG em anel (circunferência unitária normalizada em 100).
 * @param {Array<{ key: string, label: string, count: number, color: string }>} items
 */
export function buildDonutSegments(items) {
  const normalized = (items || []).map(item => ({
    ...item,
    count: Math.max(0, Number(item.count) || 0)
  }));
  const total = normalized.reduce((sum, item) => sum + item.count, 0);
  if (total <= 0) return [];
  let offset = 0;
  return normalized
    .filter(item => item.count > 0)
    .map(item => {
      const pct = (item.count / total) * 100;
      const seg = {
        ...item,
        pct,
        dasharray: `${pct.toFixed(3)} ${(100 - pct).toFixed(3)}`,
        dashoffset: (-offset).toFixed(3)
      };
      offset += pct;
      return seg;
    });
}
