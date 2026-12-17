import { getJson } from './api.js';
import { initializeAuthenticatedPage } from './auth-session.js?v=20261216-fa';
import { initializeCalendarPicker } from './fid-calendar-handoff.mjs?v=20261211-2';
import { normalizeScenario } from './fid-scenario-model.mjs';
import { readScenarioDraft, scenarioPage } from './fid-scenario-navigation.mjs';
import { moverMes } from './fid-engine.mjs';
import { replaceLocalIcons } from './icons.js';
import { decimal, hoursLabel, money, monthLabel, percent, renderStochasticCharts } from './fid-stochastic-charts.mjs?v=20261211-5';
import { canExportFidScenario, storeScenarioExportResult, summarizeStochasticExport } from './fid-scenario-export.mjs';
import {
  PRESETS, plantAssumptions, prepareStochasticInput, scenarioInterventions
} from './fid-stochastic-input.mjs?v=20261211-3';

const field = (name) => document.getElementById(`stoc-${name}`);
const state = { data: null, scenario: null, calendar: null, worker: null, suite: null, config: null, metric: 'idv' };
const localOverrides = new Map();
const sagerLoads = new Map();
let charts = null;
let timer;
let revision = 0;

function banner(message) {
  field('error').textContent = message;
  field('error').hidden = !message;
}

function setStrategy(strategy) {
  field('hedf').value = String(strategy.hedfReduction * 100);
  field('hdp').value = String(strategy.hdpSlip * 100);
  field('severe').value = String(strategy.severeReduction * 100);
  readStrategy();
}

function readStrategy() {
  const strategy = {
    hedfReduction: field('hedf').valueAsNumber / 100,
    hdpSlip: field('hdp').valueAsNumber / 100,
    severeReduction: field('severe').valueAsNumber / 100
  };
  for (const name of ['hedf', 'hdp', 'severe']) field(`${name}-value`).value = `${field(name).value}%`;
  document.querySelectorAll('[data-stoc-preset]').forEach((button) => {
    const preset = PRESETS[Number(button.dataset.stocPreset)];
    const selected = preset.hedfReduction === strategy.hedfReduction && preset.hdpSlip === strategy.hdpSlip
      && preset.severeReduction === strategy.severeReduction;
    button.setAttribute('aria-pressed', String(selected));
    button.classList.toggle('is-active', selected);
  });
  return strategy;
}

function setAssumptions(config) {
  field('teif-ref').value = config.teif_ref * 100;
  field('ip-ref').value = config.ip_ref * 100;
  field('modern').value = config.mod_ugs.join(', ');
  field('gsu').value = config.gsu_mode;
  field('groups').value = config.gsu_grupos.map((group) => group.join(', ')).join('; ');
  field('groups-label').hidden = config.gsu_mode !== 'compartilhado';
  field('reserve').checked = config.gsu_reserva;
  field('gf').value = config.gf_mwmed;
  field('quota').value = config.pct_cotas * 100;
  field('gag').value = config.gag_om_mi;
  field('cut').value = config.mes_corte_aji;
  field('pld').value = config.pld_median;
  field('gsf').value = config.gsf_mean * 100;
  field('hydro').value = config.hydro;
  field('defaults').hidden = !config.isDefault;
  field('modern').setCustomValidity('');
  field('groups').setCustomValidity('');
}

function unitList(value) {
  return value.trim() ? value.trim().split(/[\s,]+/).filter(Boolean).map(Number) : [];
}

function readAssumptions(plant) {
  const defaults = plantAssumptions(plant, state.data.configs);
  const modern = unitList(field('modern').value);
  const groups = field('groups').value.split(';').map(unitList).filter((group) => group.length);
  const shared = field('gsu').value === 'compartilhado';
  const validUnits = new Set(state.data.ugs.filter(({ cod_ceg }) => cod_ceg === plant.cod_ceg).map(({ ug }) => Number(ug)));
  field('modern').setCustomValidity(modern.every((ug) => validUnits.has(ug)) ? '' : 'Informe apenas números de UGs da usina.');
  const grouped = groups.flat();
  const validGroups = !shared || (groups.some((group) => group.length > 1) && grouped.every((ug) => validUnits.has(ug))
    && new Set(grouped).size === grouped.length);
  field('groups').setCustomValidity(validGroups ? '' : 'Informe ao menos um grupo com duas UGs válidas e sem repetição.');
  field('groups-label').hidden = !shared;
  if (!field('controls').checkValidity()) {
    const message = field('controls').querySelector(':invalid:not(fieldset)')?.validationMessage;
    throw new Error(message || 'Revise as premissas da simulação.');
  }
  return {
    ...defaults,
    teif_ref: field('teif-ref').valueAsNumber / 100,
    ip_ref: field('ip-ref').valueAsNumber / 100,
    mod_ugs: [...new Set(modern)],
    gsu_mode: field('gsu').value,
    gsu_grupos: groups,
    gsu_reserva: field('reserve').checked,
    gf_mwmed: field('gf').valueAsNumber,
    pct_cotas: field('quota').valueAsNumber / 100,
    gag_om_mi: field('gag').valueAsNumber,
    mes_corte_aji: Number(field('cut').value),
    gsf_mean: field('gsf').valueAsNumber / 100,
    pld_median: field('pld').valueAsNumber,
    hydro: field('hydro').value
  };
}

function activePlant() {
  return state.data.usinas.find(({ cod_ceg }) => cod_ceg === field('plant').value);
}

function plantScenario(plant) {
  return state.scenario?.cod_ceg === plant.cod_ceg ? state.scenario : null;
}

function optimizedCalendar(plant) {
  return state.calendar?.ceg === plant.cod_ceg ? state.calendar : null;
}

function loadSager(plant) {
  if (!plant.plantId) return Promise.resolve([]);
  if (!sagerLoads.has(plant.plantId)) {
    const load = getJson(`/api/fid-simulator/sager-events?plant=${encodeURIComponent(plant.plantId)}`, { dedupe: false })
      .then(({ items }) => items || [])
      .catch(() => {
        sagerLoads.delete(plant.plantId);
        return [];
      });
    sagerLoads.set(plant.plantId, load);
  }
  return sagerLoads.get(plant.plantId);
}

function runWorker(input, config, strategy, id, originalInput) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./fid-stochastic.worker.mjs?v=20261214-1', import.meta.url), { type: 'module' });
    state.worker = {
      cancel() {
        worker.terminate();
        resolve(null);
      }
    };
    const finish = (error, result) => {
      worker.terminate();
      if (id === revision) state.worker = null;
      if (error) reject(new Error(error));
      else resolve(result);
    };
    worker.addEventListener('message', ({ data }) => finish(data.error, data.result), { once: true });
    worker.addEventListener('error', (event) => finish(event.message || 'Falha ao carregar o motor de simulação.'), { once: true });
    worker.postMessage({ input, config, strategy, id, originalInput });
  });
}

function scheduleSimulation() {
  clearTimeout(timer);
  state.worker?.cancel();
  state.worker = null;
  const id = ++revision;
  const strategy = readStrategy();
  const plant = activePlant();
  if (!plant) return;
  let config;
  try {
    config = readAssumptions(plant);
  } catch (error) {
    banner(error.message);
    field('status').textContent = 'Revise os controles para atualizar a simulação.';
    return;
  }
  localOverrides.set(plant.cod_ceg, { config, strategy });
  banner('');
  field('status').textContent = 'Calculando 10.000 trajetórias por estratégia…';
  timer = setTimeout(async () => {
    try {
      const scenario = plantScenario(plant);
      if (scenario) Object.assign(config, { idr: scenario.idRefPct / 100, periodosReferencia: scenario.periodosReferencia });
      const sager = await loadSager(plant);
      if (id !== revision) return;
      const calendar = optimizedCalendar(plant);
      const params = { data: state.data, plant, sager, manual: calendar?.manual ?? scenario?.edicoesManuais,
        horizonEnd: calendar?.horizonEnd ?? (scenario ? moverMes(state.data.mes_base, scenario.horizonte_meses) : undefined),
        useHistoricalHdp: !calendar && !scenario };
      const catalog = calendar?.optimized ?? scenarioInterventions(state.data, plant, scenario);
      const input = prepareStochasticInput({ ...params, catalog });
      const originalInput = calendar ? prepareStochasticInput({ ...params, catalog: calendar.original }) : null;
      field('history-fallback').hidden = !input.usesHistoricalHdp;
      const result = await runWorker(input, config, strategy, id, originalInput);
      if (!result || id !== revision) return;
      state.suite = result;
      state.config = config;
      render();
      const exportScenario = calendar ? state.exportScenario : scenario;
      if (state.canExport && exportScenario) {
        storeScenarioExportResult(state.data, exportScenario, 'estocastico', summarizeStochasticExport(result, config, strategy));
      }
    } catch (error) {
      if (id !== revision) return;
      banner(error.message);
      field('status').textContent = 'Análise indisponível.';
    }
  }, 160);
}

function selectPlant({ scenario, calendar }) {
  const plant = activePlant();
  if (!plant) return;
  state.scenario = scenario;
  state.calendar = calendar;
  state.exportScenario = null;
  if (state.canExport && calendar?.exportDraft) {
    const context = { ceg: plant.cod_ceg, draft: calendar.exportDraft };
    const draft = readScenarioDraft(context, state.data);
    if (draft) {
      state.exportScenario = normalizeScenario(draft, state.data);
      const simulatorLink = document.querySelector('header a[data-fid-page][href^="/fid-simulator.html"]');
      if (simulatorLink) simulatorLink.href = scenarioPage('/fid-simulator.html', context);
    }
  }
  field('fields').disabled = false;
  const saved = localOverrides.get(plant.cod_ceg);
  state.suite = null;
  field('results').hidden = true;
  field('history-fallback').hidden = true;
  field('catalog').textContent = calendar ? `Otimizado · ${calendar.name}` : scenario?.nome || 'Planejamento Oficial';
  const defaults = plantAssumptions(plant, state.data.configs);
  setAssumptions(saved?.config ?? { ...defaults, mes_corte_aji: calendar?.cutMonth ?? defaults.mes_corte_aji });
  setStrategy(saved?.strategy ?? PRESETS[0]);
  scheduleSimulation();
}

function setKpi(name, value, description, tone = '') {
  field(`kpi-${name}`).textContent = value;
  field(`kpi-${name}-note`).textContent = description;
  const card = field(`kpi-card-${name}`);
  if (card) {
    card.classList.remove('sim-kpi-ok', 'sim-kpi-warn', 'sim-kpi-alert');
    if (tone) card.classList.add(`sim-kpi-${tone}`);
  }
}

function renderTable(name, rows) {
  field(name).querySelector('tbody').replaceChildren(...rows.map((columns) => {
    const row = document.createElement('tr');
    for (const text of columns) row.insertCell().textContent = text;
    return row;
  }));
}

function signed(value, unit) {
  return `${value > 0 ? '+' : ''}${decimal(value)}${unit}`;
}

function renderInsights(suite, config, current, baseline, aji, baseAji, mra, baseMra) {
  const items = [];
  const lastYear = suite.historico_mensal.slice(-12);
  const hdf = lastYear.reduce((sum, month) => sum + month.hdf, 0);
  const hedf = lastYear.reduce((sum, month) => sum + month.hedf, 0);
  const share = hdf + hedf ? hedf / (hdf + hedf) : 0;
  if (share > 0.5) {
    items.push(`As restrições parciais (HEDF) responderam por ${percent(share * 100)} das horas forçadas nos últimos 12 meses, superando o HDF.`);
  }
  const risk = percent(current.prob_violacao * 100);
  const exposure = [];
  if (config.pct_cotas > 0) exposure.push(`AjI em ${percent(config.pct_cotas * 100)} de cotas (${aji ? money(aji.receita_media_mi) + ' em média' : 'sem corte projetado'})`);
  if (config.pct_cotas < 1) exposure.push(`MRA na parcela livre de ${percent((1 - config.pct_cotas) * 100)} (${config.gf_mwmed > 0 ? money(mra?.perda_media_mi) + ' de perda média' : 'garantia física ainda não informada'})`);
  items.push(`O risco de IDv abaixo do IDr é de ${risk} em ${monthLabel(current.mes)}, com ${exposure.join(' e ')}.`);
  if (suite.activeIndex) {
    const change = signed((current.p50 - baseline.p50) * 100, ' p.p.');
    const riskChange = signed((current.prob_violacao - baseline.prob_violacao) * 100, ' p.p.');
    const financial = [];
    if (aji && baseAji) financial.push(`AjI médio varia ${signed(aji.receita_media_mi - baseAji.receita_media_mi, ' R$ mi')}`);
    if (mra?.perda_media_mi != null && baseMra?.perda_media_mi != null) {
      financial.push(`perda média MRA varia ${signed(mra.perda_media_mi - baseMra.perda_media_mi, ' R$ mi')}`);
    }
    items.push(`No contrafactual ativo, o IDv P50 varia ${change} e o risco varia ${riskChange} frente ao Caso-Base${financial.length ? `. ${financial.join(' e ')}` : ''}.`);
  }

  const historical = suite.janela_historica.filter(({ hp }) => hp > 0);
  const years = new Map();
  for (const row of historical) {
    const year = row.mes.slice(0, 4);
    if (!years.has(year)) years.set(year, []);
    years.get(year).push(row);
  }
  const losses = [...years].map(([year, months]) => ({
    year, months, loss: months.reduce((sum, row) => sum + row.planned + row.forced, 0)
  })).sort((a, b) => b.loss - a.loss);
  const critical = losses[0];
  if (critical?.loss > 0) {
    const hp = historical.reduce((sum, row) => sum + row.hp, 0);
    const remain = critical.months.filter(({ mes }) => mes >= moverMes(current.mes, -59)).length;
    const exit = moverMes(critical.months.at(-1).mes, 60);
    items.push(`O maior impacto histórico na janela veio de ${critical.year}, com ${decimal(critical.loss / hp * 100)} p.p. de perda no IDv real. ${remain
      ? `${remain} de ${critical.months.length} meses desse ano permanecem em ${monthLabel(current.mes)}`
      : `O último mês desse ano sai da janela em ${monthLabel(exit)}`}.`);
  }
  field('insights').replaceChildren(...items.map((text) => {
    const element = document.createElement('li');
    element.textContent = text;
    return element;
  }));
}

function render() {
  const { suite, config } = state;
  const base = suite.analyses[0];
  const active = suite.analyses[suite.activeIndex];
  const current = active.projecao.at(-1);
  const baseline = base.projecao.at(-1);
  const cycle = Object.keys(active.financeiro.aji).sort().at(-1);
  const year = Object.keys(active.financeiro.mra).sort().at(-1);
  const aji = active.financeiro.aji[cycle];
  const mra = active.financeiro.mra[year];
  const quota = config.pct_cotas > 0;
  field('ons-base').textContent = monthLabel(suite.ultimo_mes_real);
  field('results').hidden = false;
  field('status').textContent = `${active.nome} · ${suite.trajetorias.toLocaleString('pt-BR')} trajetórias por estratégia · ${monthLabel(active.projecao[0].mes)} a ${monthLabel(current.mes)}`;

  const idvTone = current.p50 >= current.idr ? 'ok' : 'alert';
  const riskTone = current.prob_violacao < 0.05 ? 'ok' : (current.prob_violacao < 0.2 ? 'warn' : 'alert');
  const ajiTone = aji ? (aji.fator_medio_pct >= 0 ? 'ok' : 'alert') : '';
  const hasMra = config.gf_mwmed > 0 && config.pct_cotas < 1 && Boolean(mra?.count);
  const mraTone = hasMra ? (mra.perda_media_mi <= 0.05 ? 'ok' : (mra.perda_media_mi < 1 ? 'warn' : 'alert')) : '';

  setKpi('idv', percent(current.p50 * 100), `${monthLabel(current.mes)} · IDr ${percent(current.idr * 100)} · Determinístico ${percent(current.det * 100)}`, idvTone);
  setKpi('risk', percent(current.prob_violacao * 100), `IDv < IDr · CVaR 95% do IDv ${percent(current.cvar95 * 100)}`, riskTone);
  setKpi('aji', aji ? `${signed(aji.fator_medio_pct, '%')} · ${money(aji.receita_media_mi)}` : '—',
    aji ? `Ciclo ${cycle} · CVaR 5% ${signed(aji.fator_cvar5_pct, '%')} · ${money(aji.receita_cvar5_mi)}` : 'Sem AjI para a parcela em cotas.', ajiTone);
  setKpi('mra', config.gf_mwmed > 0 && config.pct_cotas < 1 ? money(mra?.perda_media_mi) : '—',
    config.gf_mwmed <= 0 ? 'Informe a garantia física nas premissas.' : config.pct_cotas === 1 ? 'Sem parcela livre.' : (
      mra?.count ? `${year} · Corte ${percent(mra.prob_corte_pct)} · VaR 95% ${money(mra.var95_mi)} · CVaR 95% ${money(mra.cvar95_mi)} · CVaR 99% ${money(mra.cvar99_mi)}`
        : 'Sem trajetórias no regime selecionado.'
    ), mraTone);
  const original = suite.calendarOriginal;
  field('calendar-comparison').hidden = !original;
  if (original) {
    const originalMonths = new Map(original.projecao.map((row) => [row.mes, row]));
    const selected = new Set([current.mes, ...active.projecao.filter(({ mes }) => Number(mes.slice(5)) === config.mes_corte_aji).map(({ mes }) => mes)]);
    renderTable('calendar-comparison', active.projecao.filter(({ mes }) => selected.has(mes)).map((row) => {
      const reference = originalMonths.get(row.mes);
      return [monthLabel(row.mes), percent(reference.p50 * 100), percent(row.p50 * 100),
        signed((row.p50 - reference.p50) * 100, ' p.p.'), percent(reference.prob_violacao * 100),
        percent(row.prob_violacao * 100)];
    }));
  }
  field('distribution-title').textContent = quota ? 'Distribuição do bônus / ônus AjI na RAG' : 'Distribuição de perdas no MRA';
  field('comparison-title').textContent = quota ? 'Contrafactuais de engenharia na RAG' : 'Contrafactuais de engenharia no MRA';

  const regimes = mra?.regimes ?? [];
  field('mra-caption').textContent = year ? `MRA por regime hidrológico · ${year}` : 'MRA por regime hidrológico';
  field('mra-wrap').hidden = !regimes.length;
  renderTable('mra-regimes', regimes.map((entry) => [
    entry.label, percent(entry.prob_corte_pct), money(entry.perda_media_mi), money(entry.cvar99_mi)
  ]));
  const lastReal = suite.historico_mensal.at(-1);
  const milestones = [[suite.ultimo_mes_real, 'Último mês real ONS', `IDv ${percent(lastReal.idv * 100)} · TEIP ${percent(lastReal.teip * 100)} · TEIFa ${percent(lastReal.teifa * 100)}`]];
  for (const event of suite.conciliacoes) {
    milestones.push([event.termino.slice(0, 7), `Conclusão MOD da UG-${String(event.ug).padStart(2, '0')}`,
      `${hoursLabel(event.allocatedHdp)} HDP · ${hoursLabel(event.allocatedHrd)} HRD futuros${event.unallocated > 0.01 ? ` · ${hoursLabel(event.unallocated)} fora da janela da intervenção` : ''}`]);
  }
  for (const [label, entry] of Object.entries(active.financeiro.aji)) {
    milestones.push([entry.mes, `Corte AjI ${label}`, `Média ${percent(entry.fator_medio_pct)} · ${money(entry.receita_media_mi)}`]);
  }
  milestones.push([current.mes, 'Fim da projeção', `P50 ${percent(current.p50 * 100)} · risco ${percent(current.prob_violacao * 100)}`]);
  renderTable('milestones', milestones.sort((a, b) => a[0].localeCompare(b[0])).map(([mes, ...columns]) => [monthLabel(mes), ...columns]));
  renderTable('posteriors', suite.posteriores_bayes.map((row) => [
    row.familia, row.evidencia.replace(/(\d)\.(\d)/g, '$1,$2'),
    `${decimal(row.media)} ${row.unidade}`, `${decimal(row.ic90[0])} a ${decimal(row.ic90[1])}`
  ]));
  renderInsights(suite, config, current, baseline, aji, base.financeiro.aji[cycle], mra, base.financeiro.mra[year]);
  if (!charts) {
    charts = Object.fromEntries(['fan', 'history', 'drivers', 'distribution', 'comparison'].map((name) => {
      const container = field(`chart-${name}`);
      return [name, window.echarts.init(container)];
    }));
    const observer = new ResizeObserver((entries) => {
      for (const { target, contentRect } of entries) {
        if (contentRect.width > 0) window.echarts.getInstanceByDom(target)?.resize();
      }
    });
    for (const chart of Object.values(charts)) observer.observe(chart.getDom());
  }
  renderCharts();
}

function renderCharts(onlyFan = false) {
  if (!charts || !state.suite) return;
  renderStochasticCharts(charts, state.suite, state.metric, state.config.pct_cotas > 0, field('catalog').textContent, onlyFan);
}

async function init() {
  replaceLocalIcons();
  try {
    state.canExport = canExportFidScenario(await initializeAuthenticatedPage());
    if (!window.echarts) throw new Error('Biblioteca de gráficos indisponível.');
    state.data = await getJson('/api/fid-simulator/stochastic-data', { dedupe: false });
    if (!state.data.usinas.length) throw new Error('Nenhuma usina com acesso ao Simulador ID.');
    const months = new Intl.DateTimeFormat('pt-BR', { month: 'long', timeZone: 'UTC' });
    field('cut').replaceChildren(...Array.from({ length: 12 }, (_, i) => new Option(months.format(Date.UTC(2026, i, 1)), i + 1)));
    field('controls').addEventListener('submit', (event) => event.preventDefault());
    field('controls').addEventListener('input', (event) => {
      if (event.target !== field('plant') && event.target !== field('scenario')) scheduleSimulation();
    });
    document.querySelectorAll('[data-stoc-preset]').forEach((button) => button.addEventListener('click', () => {
      setStrategy(PRESETS[Number(button.dataset.stocPreset)]);
      scheduleSimulation();
    }));
    document.querySelectorAll('[data-stoc-metric]').forEach((button) => button.addEventListener('click', () => {
      const next = button.dataset.stocMetric;
      if (!next || next === state.metric) return;
      state.metric = next;
      document.querySelectorAll('[data-stoc-metric]').forEach((btn) => {
        const active = btn.dataset.stocMetric === next;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', String(active));
      });
      renderCharts(true);
    }));
    window.addEventListener('themechange', () => renderCharts());
    await initializeCalendarPicker({
      data: state.data, plantSelect: field('plant'), scenarioSelect: field('scenario'), onSelect: selectPlant, onError: banner,
      allowPreview: true,
      defaultScenarioLabel: 'Planejamento Oficial',
      onStart() {
        ++revision;
        clearTimeout(timer);
        state.worker?.cancel();
        state.worker = null;
        state.suite = null;
        field('fields').disabled = true;
        field('results').hidden = true;
        field('status').textContent = 'Carregando cenário…';
      }
    });
  } catch (error) {
    banner(error.message);
    field('status').textContent = 'Análise indisponível.';
  }
}

void init();
