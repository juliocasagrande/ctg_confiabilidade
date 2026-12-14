import { buildOfficialBaselineScenario, buildScenarioSavePayload, listScenarioVisibleMaintenances } from './fid-scenario-model.mjs';
import { moverMes } from './fid-engine.mjs';

export function buildOptimizedScenarioPayload(data, plant, source, result, name) {
  const scenario = structuredClone(source ?? buildOfficialBaselineScenario(data, plant.cod_ceg, 24, { idRefPct: result.idr * 100 }));
  const visible = new Map(listScenarioVisibleMaintenances(data, scenario).map((item) => [item.key, item]));
  const official = new Map(data.manutencoes_eventos
    .filter((event) => event.cod_ceg === plant.cod_ceg).map((event) => [Number(event.id_evento), event]));
  const simulated = new Map(scenario.eventos.map((event) => [event._uid, event]));
  const exclusions = new Set(scenario.oficialExclusoes);
  const firstProjectedMonth = moverMes(data.mes_base, 1);
  const updates = new Map();
  for (const event of result.catalog) {
    if (event.duracaoAjustada && (event.id.startsWith('sim:') || event.termino.slice(0, 7) >= firstProjectedMonth)) {
      updates.set(event.id, event);
    }
  }
  for (const { before, after } of result.changes) updates.set(before.id, after);

  for (const [id, after] of updates) {
    const item = visible.get(id);
    if (!item) throw new Error('Uma manutenção ajustada deixou de constar no cenário de origem.');
    const dates = { data_inicio: after.inicio, data_fim: after.termino };
    if (item.origin === 'official') {
      const event = official.get(item.officialId);
      if (!event || !Number.isInteger(item.officialId) || item.officialId <= 0) {
        throw new Error('Não foi possível identificar uma manutenção oficial realocada.');
      }
      exclusions.add(item.officialId);
      scenario.eventos.push({
        ...item,
        ...dates,
        _uid: `milp-official-${item.officialId}`,
        descricao: item.descricao.slice(0, 240),
        expurgada: Number(event.expurgo_horas) > 0,
        expurgo_horas: Number(event.expurgo_horas) || 0,
        estagio: 'Reprogramado'
      });
    } else {
      const event = simulated.get(item.eventUid);
      if (!event) throw new Error('Não foi possível identificar uma manutenção simulada realocada.');
      Object.assign(event, dates);
    }
  }

  scenario.oficialExclusoes = [...exclusions];
  const lastMonth = result.series.at(-1)?.mes;
  if (lastMonth) {
    scenario.mes_base = data.mes_base;
    while (moverMes(data.mes_base, scenario.horizonte_meses) < lastMonth) scenario.horizonte_meses++;
  }
  return buildScenarioSavePayload(scenario, data, {
    nomeOverride: name,
    descricaoOverride: `Calendário otimizado pelo MILP a partir de ${source?.nome || 'Planejamento SGI'}.`
  });
}
