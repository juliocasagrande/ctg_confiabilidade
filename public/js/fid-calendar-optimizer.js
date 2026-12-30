import { getJson } from './api.js';
import { canAccess, initializeAuthenticatedPage } from './auth-session.js?v=20261230-eng-rbac';
import { initializeCalendarPicker, storeOptimizedCalendar } from './fid-calendar-handoff.mjs?v=20261211-1';
import { buildOptimizedScenarioPayload } from './fid-calendar-scenario.mjs?v=20261211-3';
import { normalizeScenario } from './fid-scenario-model.mjs';
import { canExportFidScenario, storeScenarioExportResult, summarizeMilpExport } from './fid-scenario-export.mjs?v=20261217-aji';
import { scenarioId, scenarioPage, storeScenarioDraft } from './fid-scenario-navigation.mjs';
import { moverMes } from './fid-engine.mjs';
import { renderCalendarCharts } from './fid-calendar-optimizer-charts.mjs?v=20261211-5';
import { PROFILES } from './fid-calendar-optimizer-model.mjs?v=20261217-aji';
import { isAjiEligible } from './fid-financial-engine.mjs';
import { decimal, hoursLabel, money, monthLabel, percent } from './fid-stochastic-charts.mjs?v=20261217-aji';
import { plantAssumptions, scenarioInterventions } from './fid-stochastic-input.mjs?v=20261217-aji';
import { replaceLocalIcons } from './icons.js';

const field = (name) => document.getElementById(`milp-${name}`);
const months = new Intl.DateTimeFormat('pt-BR', { month: 'long', timeZone: 'UTC' });
const dates = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeZone: 'UTC' });
const elapsed = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 });
const exportHeaders = ['UG', 'Tipo', 'Horas (HDP)', 'Mês original', 'Mês otimizado', 'Deslocamento (meses)', 'Motivo principal'];
const state = { data: null, scenario: null, payload: null, worker: null, pending: null, revision: 0, result: null, charts: null };

function error(message = '') {
  field('error').textContent = message;
  field('error').hidden = !message;
}

function status(message) {
  field('status').textContent = message;
}

function setBusy(busy) {
  field('run').disabled = busy || !state.payload;
  field('cancel').hidden = !busy;
}

function requestWorker(message) {
  if (!state.worker) {
    const worker = new Worker(new URL('./fid-calendar-optimizer.worker.mjs?v=20261217-aji', import.meta.url), { type: 'module' });
    state.worker = worker;
    worker.addEventListener('message', ({ data }) => {
      const pending = state.pending;
      state.pending = null;
      if (data.error) pending?.reject(new Error(data.error));
      else pending?.resolve(data.result);
    });
    worker.addEventListener('error', () => {
      state.pending?.reject(new Error('Não foi possível iniciar o motor de otimização.'));
      cancelWorker();
    });
  }
  return new Promise((resolve, reject) => {
    state.pending = { resolve, reject };
    state.worker.postMessage(message);
  });
}

function cancelWorker() {
  state.worker?.terminate();
  state.pending?.resolve(null);
  state.worker = null;
  state.pending = null;
}

function clearResults() {
  state.result = null;
  field('results').hidden = true;
  field('diagnosis').hidden = true;
  field('simulate').hidden = true;
  field('save').hidden = true;
}

function setCeiling(value) {
  const range = field('ceiling-range');
  range.max = Math.max(3000, Number(range.max), value);
  range.value = value;
  field('ceiling').value = value;
}

function applyProfile(profile) {
  for (const [key, value] of Object.entries(PROFILES[profile])) field(`weight-${key}`).value = value;
  updateProfiles();
}

function readWeights() {
  return Object.fromEntries(Object.keys(PROFILES.balanceado).map((key) => [key, field(`weight-${key}`).valueAsNumber]));
}

function updateProfiles() {
  const weights = readWeights();
  for (const button of document.querySelectorAll('[data-profile]')) {
    const active = Object.entries(PROFILES[button.dataset.profile]).every(([key, value]) => weights[key] === value);
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-pressed', String(active));
  }
}

function checkbox(value, caption, checked) {
  const label = document.createElement('label');
  label.className = 'milp-check';
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.value = value;
  input.checked = checked;
  label.append(input, document.createTextNode(caption));
  return label;
}

function selected(name) {
  return Array.from(field(name).querySelectorAll('input:checked'), ({ value }) => value);
}

function readOptions() {
  return {
    ceiling: field('ceiling').valueAsNumber,
    maxUnits: field('units').value ? Number(field('units').value) : null,
    window: field('window').value,
    lockMod: field('lock-mod').checked,
    locks: selected('locks'),
    critical: selected('critical').map(Number),
    blackout: selected('blackout'),
    cutMonth: Number(field('cut').value),
    weights: readWeights()
  };
}

function taskLabel(task) {
  const label = (ug) => `UG-${String(ug).padStart(2, '0')}`;
  const ug = task.ugs ? task.ugs.map(label).join(', ') : task.ug === 'ALL' ? 'Todas as UGs' : label(task.ug);
  return `${ug} · ${task.tipo} · ${monthLabel(task.inicio.slice(0, 7))} · ${hoursLabel(task.hdp)}`;
}

function renderDurationAdjustments(adjustments) {
  const notice = field('duration-notice');
  const projected = adjustments.filter(({ inHorizon }) => inHorizon).length;
  const historical = adjustments.length - projected;
  notice.hidden = !adjustments.length;
  notice.open = projected > 0;
  notice.classList.toggle('is-warning', projected > 0);
  notice.classList.toggle('is-info', projected === 0);
  field('duration-summary').textContent = [
    projected && `${projected} com duração ajustada na projeção`,
    historical && `${historical} fora da projeção`
  ].filter(Boolean).join(' · ');
  field('duration-items').replaceChildren(...adjustments.map((task) => {
    const row = document.createElement('li');
    const info = task.duracaoAjustada;
    const original = dates.format(new Date(info.terminoOriginal));
    const adjusted = dates.format(new Date(task.termino));
    const name = task.descricao ? ` · ${task.descricao}` : '';
    const details = task.inHorizon ? `Término de referência após o ajuste: ${adjusted}.` : 'Fora da projeção, sem impacto no cálculo.';
    row.textContent = `${taskLabel(task)}${name}. ${info.mensagem} Término cadastrado em ${original}. ${details}`;
    return row;
  }));
}

async function selectPlant({ scenario, context }) {
  const id = ++state.revision;
  if (state.pending) cancelWorker();
  clearResults();
  renderDurationAdjustments([]);
  error();
  const plant = state.data.usinas.find(({ cod_ceg }) => cod_ceg === field('plant').value);
  state.scenario = scenario;
  state.context = context;
  const config = plantAssumptions(plant, state.data.configs, state.data.financeiro_ssot);
  if (scenario) Object.assign(config, { idr: scenario.idRefPct / 100, periodosReferencia: scenario.periodosReferencia });
  const belongsToPlant = ({ cod_ceg }) => cod_ceg === plant.cod_ceg;
  const data = { ugs: state.data.ugs.filter(belongsToPlant), horas: state.data.horas.filter(belongsToPlant) };
  state.payload = null;
  setBusy(true);
  status('Preparando calendário…');
  field('catalog').textContent = scenario?.nome || 'Planejamento SGI';
  try {
    const catalog = scenarioInterventions(state.data, plant, scenario);
    const payload = { data, plant, catalog, config, manual: scenario?.edicoesManuais,
      horizonEnd: scenario ? moverMes(state.data.mes_base, scenario.horizonte_meses) : undefined };
    const inspection = await requestWorker({ action: 'inspect', payload });
    if (!inspection || id !== state.revision) return;
    state.payload = payload;
    renderDurationAdjustments(inspection.adjustments);
    field('ons').textContent = monthLabel(inspection.lastReal);
    field('cut').value = config.mes_corte_aji || 12;
    setCeiling(inspection.ceiling);
    field('blackout').replaceChildren(...inspection.months.map((month) => checkbox(month, monthLabel(month), false)));
    const locks = inspection.tasks.map((task) => {
      const option = checkbox(task.id, taskLabel(task), false);
      if (task.descricao) option.title = task.descricao;
      return option;
    });
    field('locks').replaceChildren(...(locks.length ? locks : [document.createTextNode('Nenhuma tarefa elegível.')]));
    status(config.isDefault ? 'Premissas padrão da usina · Pronto para otimizar' : 'Pronto para otimizar');
  } catch (cause) {
    if (id !== state.revision) return;
    error(cause.message);
    status('Calendário indisponível.');
  } finally {
    if (id === state.revision) setBusy(false);
  }
}

function guide(label, adjust) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'sim-btn';
  button.textContent = label;
  button.addEventListener('click', () => {
    adjust();
    void optimize();
  });
  return button;
}

function renderDiagnostics(result) {
  if (result.status === 'optimal') return;
  field('diagnosis').hidden = false;
  const controls = new Map();
  const diagnostics = result.diagnostics ?? [];
  field('diagnosis-title').textContent = result.status === 'relaxed'
    ? `O menor teto viável é ${hoursLabel(result.peakOptimized)}.`
    : result.status === 'timeout' ? 'O solver atingiu o limite de tempo.' : 'As restrições impedem alocar todas as intervenções.';
  const messages = diagnostics.map(({ code, task, other, month, hours, fixedHours, units, reasons }) => {
    if (code === 'capacity') {
      controls.set('ceiling', ['Aplicar teto viável', () => setCeiling(Math.ceil(result.peakOptimized - 1e-7))]);
      return `${monthLabel(month)} · ${hoursLabel(hours)} de HDP, com ${hoursLabel(fixedHours)} de tarefas fixas.`;
    }
    if (code === 'fixed_units' || code === 'unit_limit') {
      controls.set('units', ['Remover o limite de UGs', () => { field('units').value = ''; }]);
      return code === 'fixed_units' ? `${monthLabel(month)} tem ${units} UGs em paradas pesadas fixas.`
        : 'O limite de UGs em parada pesada é incompatível com as demais restrições.';
    }
    if (code === 'fixed_overlap') {
      return `Tarefas fixas sobrepostas em uma mesma UG: ${taskLabel(task)} e ${taskLabel(other)}. Revise as datas no catálogo ou destrave uma tarefa.`;
    }
    if (reasons?.includes('blackout') || selected('blackout').length) {
      controls.set('blackout', ['Limpar meses bloqueados', () => {
        for (const input of field('blackout').querySelectorAll('input')) input.checked = false;
      }]);
    }
    if (field('window').value !== 'free') {
      controls.set('window', ['Ampliar janela ao horizonte', () => { field('window').value = 'free'; }]);
    }
    if (code === 'no_window') {
      const reason = reasons.map((item) => item === 'blackout' ? 'meses bloqueados' : 'ocupação fixa ou edições manuais');
      return `${taskLabel(task)} · sem data disponível${reason.length ? ` na janela por ${reason.join(' e ')}` : ' no horizonte permitido'}.`;
    }
    if (code === 'blackout_limit') return 'Os meses bloqueados impedem encaixar todas as tarefas disponíveis.';
    if (code === 'window_limit') return 'A janela de deslocamento impede encaixar todas as tarefas disponíveis.';
    return 'As janelas e as ocupações por UG deixam intervenções incompatíveis entre si. Amplie a janela ou revise as tarefas fixas.';
  });
  if (result.status === 'timeout') messages.push('Reduza a janela ou trave as tarefas que já têm data definida e execute novamente.');
  field('diagnosis-items').replaceChildren(...messages.map((message) => {
    const row = document.createElement('li');
    row.textContent = message;
    return row;
  }));
  field('guides').replaceChildren(...Array.from(controls.values(), ([label, apply]) => guide(label, apply)));
}

function card(label, value, note) {
  const element = document.createElement('article');
  element.className = 'sim-kpi-card';
  const title = document.createElement('span');
  const main = document.createElement('strong');
  const detail = document.createElement('small');
  title.textContent = label;
  main.textContent = value;
  detail.textContent = note;
  element.append(title, main, detail);
  return element;
}

const pp = (value) => `${value > 0 ? '+' : ''}${decimal(value)} p.p.`;

function renderKpis(result, config) {
  const cuts = result.cuts.slice(0, 2);
  const cards = Array.from({ length: 2 }, (_, index) => {
    const cut = cuts[index];
    if (!cut) return card(`IDv no corte AjI · Ano ${index + 1}`, '—', 'Sem corte no horizonte.');
    const change = (cut.idvOptimized - cut.idvOriginal) * 100;
    return card(`IDv no corte AjI · ${monthLabel(cut.mes)}`,
      `${percent(cut.idvOriginal * 100)} → ${percent(cut.idvOptimized * 100)}`, pp(change));
  });
  const eligibleAji = isAjiEligible(config);
  const finSummary = result.financialSummary;
  if (cuts.length && eligibleAji) {
    const gainMi = finSummary?.totalGainMi;
    const tag = finSummary?.has_ipca_projetado
      ? ' [IPCA HIST.]'
      : (finSummary?.has_projetado ? ' [PROJETADO]' : (finSummary?.has_pendente ? ' [PENDENTE]' : ''));
    const cycleDetails = cuts
      .map((c) => `${c.ciclo_label || c.mes}: ${c.deltaAjiBrl != null ? money(c.deltaAjiBrl / 1e6) : 'PENDENTE'}`)
      .join(' · ');
    cards.push(card(
      `Ganho estimado na RAG (AjI)${tag}`,
      gainMi != null ? money(gainMi) : 'PENDENTE',
      cycleDetails || 'GAG por ciclo lido do SQL Server.'
    ));
  } else {
    const reference = cuts.length ? cuts : result.series.slice(-1);
    const original = Math.min(...reference.map(({ idvOriginal, idr }) => idvOriginal - idr));
    const optimized = Math.min(...reference.map(({ idvOptimized, idr }) => idvOptimized - idr));
    const references = [...new Set(reference.map(({ idr }) => percent(idr * 100)))];
    cards.push(card('Objetivo Técnico · Folga sobre o IDr', `${pp(original * 100)} → ${pp(optimized * 100)}`,
      `Sem AjI contratual · IDr de ${references.join(' / ')} · ${pp((optimized - original) * 100)} de variação`));
  }
  const variation = result.peakOriginal ? (result.peakOptimized / result.peakOriginal - 1) * 100 : 0;
  cards.push(card('Pico mensal de HDP', `${hoursLabel(result.peakOriginal)} → ${hoursLabel(result.peakOptimized)}`,
    `${percent(variation)} de variação · teto de ${hoursLabel(result.ceiling)}`));
  field('kpis').replaceChildren(...cards);
}

function exportRows(result) {
  return result.changes.map(({ ug, tipo, hours, before, after, delta, reason }) => ({
    ug, tipo, hours, originalMonth: before.inicio.slice(0, 7), optimizedMonth: after.inicio.slice(0, 7), delta, reason
  }));
}

function renderResults(result) {
  field('results').hidden = false;
  field('simulate').hidden = false;
  field('save').hidden = !(
    canAccess('ENGENHARIA', 'SALVAR_CENARIO', state.payload.plant.plantId, 'SIMULADOR_OTIMIZADOR')
    || canAccess('ENGENHARIA', 'SALVAR_CENARIO', state.payload.plant.plantId, 'SIMULADOR_FID')
  );
  renderKpis(result, state.payload.config);
  const rows = exportRows(result).map(({ ug, tipo, hours, originalMonth, optimizedMonth, delta, reason }) => {
    const row = document.createElement('tr');
    for (const value of [ug, tipo, hoursLabel(hours), monthLabel(originalMonth), monthLabel(optimizedMonth),
      delta > 0 ? `+${delta}` : delta, reason]) row.insertCell().textContent = value;
    return row;
  });
  if (!rows.length) {
    const row = document.createElement('tr');
    const cell = row.insertCell();
    cell.colSpan = exportHeaders.length;
    cell.textContent = 'Nenhuma realocação no calendário avaliado.';
    rows.push(row);
  }
  field('changes').replaceChildren(...rows);
  field('csv').disabled = field('excel').disabled = !result.changes.length;
  if (!state.charts) {
    state.charts = Object.fromEntries(['load', 'idv', 'gantt'].map((name) => [name, window.echarts.init(field(`chart-${name}`))]));
    const observer = new ResizeObserver((entries) => {
      for (const { target, contentRect } of entries) {
        if (contentRect.width > 0) window.echarts.getInstanceByDom(target)?.resize();
      }
    });
    for (const chart of Object.values(state.charts)) observer.observe(chart.getDom());
  }
  renderCalendarCharts(state.charts, result, field('catalog').textContent);
}

async function optimize() {
  if (!state.payload || state.pending || !field('form').reportValidity()) return;
  const id = ++state.revision;
  clearResults();
  error();
  setBusy(true);
  status('Resolvendo o calendário no HiGHS…');
  try {
    const options = readOptions();
    const result = await requestWorker({ action: 'optimize', payload: state.payload, options });
    if (!result || id !== state.revision) return;
    state.result = result;
    state.resultCutMonth = options.cutMonth;
    if (state.canExport && state.scenario) {
      storeScenarioExportResult(state.data, state.scenario, 'milp', summarizeMilpExport(result, options.cutMonth));
    }
    if (result.catalog) renderResults(result);
    renderDiagnostics(result);
    const labels = { optimal: 'Solução ótima', relaxed: 'Solução com teto relaxado', infeasible: 'Cenário infactível', timeout: 'Tempo limite' };
    status(`${labels[result.status]} · ${elapsed.format(result.elapsedMs / 1000)} s`);
  } catch (cause) {
    if (id !== state.revision) return;
    error(cause.message);
    status('Otimização indisponível.');
  } finally {
    if (id === state.revision) setBusy(false);
  }
}

function download(blob, extension) {
  const href = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = href;
  link.download = `Realocacoes_Manutencoes_FID.${extension}`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}

function downloadCsv() {
  const csvRow = (columns) => columns.map((value) => `"${String(value).replaceAll('"', '""')}"`).join(';');
  const body = exportRows(state.result).map(({ ug, tipo, hours, originalMonth, optimizedMonth, delta, reason }) => (
    csvRow([ug, tipo, String(hours).replace('.', ','), monthLabel(originalMonth), monthLabel(optimizedMonth), delta, reason])
  ));
  download(new Blob(['\uFEFF', [csvRow(exportHeaders), ...body].join('\r\n')], { type: 'text/csv;charset=utf-8' }), 'csv');
}

async function downloadExcel() {
  if (!state.result?.catalog) return;
  try {
    const response = await fetch('/api/fid-simulator/export-calendar-excel', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cod_ceg: state.payload.plant.cod_ceg, rows: exportRows(state.result) })
    });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw new Error(body.error || 'A exportação Excel está indisponível.');
    }
    download(await response.blob(), 'xlsx');
  } catch (cause) {
    error(cause.message);
  }
}

function simulate() {
  if (!state.result?.catalog) return;
  const options = readOptions();
  const { plant } = state.payload;
  const name = field('catalog').textContent;
  let exportDraft;
  if (state.canExport) {
    try {
      const payload = buildOptimizedScenarioPayload(state.data, plant, state.scenario, state.result, `Otimizado · ${name}`);
      exportDraft = storeScenarioDraft(payload);
      storeScenarioExportResult(state.data, normalizeScenario(payload, state.data), 'milp',
        summarizeMilpExport(state.result, state.resultCutMonth, true));
    } catch {
      // A prévia estocástica também funciona com o calendário mantido apenas no otimizador.
    }
  }
  try {
    window.location.assign(storeOptimizedCalendar({
      ceg: plant.cod_ceg, name, exportDraft,
      original: state.payload.catalog, optimized: state.result.catalog, manual: state.payload.manual,
      cutMonth: options.cutMonth, horizonEnd: state.result.series.at(-1).mes, context: state.context
    }));
  } catch {
    error('O navegador não conseguiu armazenar o calendário otimizado nesta aba.');
  }
}

function openSave() {
  if (!state.result?.catalog) return;
  const base = field('catalog').textContent;
  field('save-name').value = `${base.slice(0, 88)} · Otimizado`;
  field('save-feedback').textContent = '';
  field('save-dialog').showModal();
  field('save-name').select();
}

async function saveOptimized(event) {
  event.preventDefault();
  if (state.saving || !state.result?.catalog) return;
  const name = field('save-name').value.trim();
  const feedback = field('save-feedback');
  if (!name) {
    feedback.textContent = 'Informe o nome do novo cenário.';
    return;
  }
  state.saving = true;
  field('save-submit').disabled = field('save-cancel').disabled = field('save-name').disabled = true;
  feedback.textContent = 'Salvando cenário…';
  try {
    const { plant } = state.payload;
    const payload = buildOptimizedScenarioPayload(state.data, plant, state.scenario, state.result, name);
    const response = await fetch('/api/fid-simulator/scenarios', {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(payload)
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error || 'Não foi possível salvar o novo cenário.');
    const id = scenarioId(body.item?.id);
    if (!id || body.item.persisted === false) throw new Error('O servidor não confirmou a gravação do cenário.');
    if (state.canExport) {
      const saved = normalizeScenario({ ...payload, ...body.item }, state.data);
      storeScenarioExportResult(state.data, saved, 'milp', summarizeMilpExport(state.result, state.resultCutMonth, true));
    }
    window.location.assign(scenarioPage('/fid-simulator.html', { ceg: plant.cod_ceg, id }));
  } catch (cause) {
    feedback.textContent = cause.message;
  } finally {
    state.saving = false;
    field('save-submit').disabled = field('save-cancel').disabled = field('save-name').disabled = false;
  }
}

async function init() {
  replaceLocalIcons();
  try {
    state.canExport = canExportFidScenario(await initializeAuthenticatedPage());
    if (!window.echarts) throw new Error('Biblioteca de gráficos indisponível.');
    state.data = await getJson('/api/fid-simulator/stochastic-data', { dedupe: false });
    const plants = state.data.usinas;
    if (!plants.length) throw new Error('Nenhuma usina com acesso ao Simulador ID.');
    const labels = Array.from({ length: 12 }, (_, index) => months.format(Date.UTC(2026, index, 1)));
    field('cut').replaceChildren(...labels.map((label, i) => new Option(label, i + 1)));
    field('critical').replaceChildren(...labels.map((label, i) => checkbox(i + 1, label, i < 5)));
    applyProfile('balanceado');
    field('form').addEventListener('submit', (event) => {
      event.preventDefault();
      void optimize();
    });
    field('form').addEventListener('input', ({ target }) => {
      if (target === field('plant') || target === field('scenario')) return;
      if (!field('cancel').hidden && state.payload) {
        ++state.revision;
        cancelWorker();
        setBusy(false);
      }
      if (target === field('ceiling-range')) field('ceiling').value = target.value;
      if (target === field('ceiling') && Number.isFinite(target.valueAsNumber) && target.valueAsNumber >= 0) {
        const range = field('ceiling-range');
        range.max = Math.max(Number(range.max), target.valueAsNumber);
        range.value = target.valueAsNumber;
      }
      updateProfiles();
      clearResults();
      status('Pronto para otimizar');
    });
    document.querySelectorAll('[data-profile]').forEach((button) => button.addEventListener('click', () => {
      applyProfile(button.dataset.profile);
      field('form').dispatchEvent(new Event('input'));
    }));
    field('cancel').addEventListener('click', () => {
      ++state.revision;
      cancelWorker();
      setBusy(false);
      status('Cálculo cancelado.');
    });
    field('simulate').addEventListener('click', simulate);
    field('save').addEventListener('click', openSave);
    field('save-form').addEventListener('submit', (event) => void saveOptimized(event));
    field('save-cancel').addEventListener('click', () => field('save-dialog').close());
    field('save-dialog').addEventListener('cancel', (event) => {
      if (state.saving) event.preventDefault();
    });
    field('csv').addEventListener('click', downloadCsv);
    field('excel').addEventListener('click', () => void downloadExcel());
    window.addEventListener('themechange', () => {
      if (state.result?.catalog && state.charts) {
        renderCalendarCharts(state.charts, state.result, field('catalog').textContent);
      }
    });
    await initializeCalendarPicker({
      data: state.data, plantSelect: field('plant'), scenarioSelect: field('scenario'), onSelect: selectPlant, onError: error,
      onStart() {
        ++state.revision;
        cancelWorker();
        state.payload = null;
        clearResults();
        setBusy(false);
        status('Carregando cenário…');
      }
    });
    field('controls').disabled = false;
  } catch (cause) {
    error(cause.message);
    status('Otimizador indisponível.');
  }
}

void init();
