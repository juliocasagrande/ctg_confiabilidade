'use strict';

const STATES = [
  {key: 'operacao', label: 'Em operação', color: '#1db96b'},
  {key: 'parada', label: 'Paradas', singular: 'Parada', color: '#7d8da5'},
  {key: 'indefinido', label: 'Indefinidas', singular: 'Indefinida', color: '#dfa20a'},
  {key: 'invalidos', label: 'Dados inválidos', color: '#ec464c'},
];
const $ = id => document.getElementById(id);
const number = new Intl.NumberFormat('pt-BR', {maximumFractionDigits: 3});
const percent = new Intl.NumberFormat('pt-BR', {minimumFractionDigits: 2, maximumFractionDigits: 2});
const shortPercent = new Intl.NumberFormat('pt-BR', {minimumFractionDigits: 1, maximumFractionDigits: 1});
const dateFormat = new Intl.DateTimeFormat('pt-BR', {timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'medium'});
const clockFormat = new Intl.DateTimeFormat('pt-BR', {timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit', second: '2-digit'});
let data = null;
let visibleUnits = [];
let loading = false;
let fetchError = false;
let receivedAt = 0;
let selectedTag = null;
let pollTimer = null;

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[char]));
}

function setText(id, value) {
  if ($(id).textContent !== value) $(id).textContent = value;
}

function duration(seconds) {
  const whole = Math.max(0, Math.floor(seconds || 0));
  return [Math.floor(whole / 3600), Math.floor(whole / 60) % 60, whole % 60]
    .map(value => String(value).padStart(2, '0')).join(':');
}

function dateTime(timestamp) {
  return timestamp == null ? 'Aguardando dados' : dateFormat.format(new Date(timestamp * 1000));
}

function monitoredSeconds(unit) {
  return STATES.reduce((total, state) => total + unit.seconds[state.key], 0);
}

function operationPercent(unit) {
  const total = monitoredSeconds(unit);
  return total ? 100 * unit.seconds.operacao / total : 0;
}

function stateLabel(unit) {
  if (!unit.state) return 'Aguardando dados';
  const state = STATES.find(state => state.key === unit.status);
  return state.singular || state.label;
}

function chip(unit) {
  return `<span class="status-chip ${escapeHtml(unit.status)}"><span class="dot"></span>${escapeHtml(stateLabel(unit))}</span>`;
}

function donut(values, center, caption) {
  const total = values.reduce((sum, value) => sum + value, 0);
  let offset = 0;
  const circles = STATES.map((state, index) => {
    const portion = total ? values[index] / total * 100 : 0;
    if (portion <= 0) return '';
    const segment = `<circle cx="50" cy="50" r="42" pathLength="100" fill="none" stroke="${state.color}" stroke-width="10" stroke-dasharray="${portion} ${100 - portion}" stroke-dashoffset="${-offset}"/>`;
    offset += portion;
    return segment;
  }).join('');
  return `<svg class="donut-svg" viewBox="0 0 100 100" aria-hidden="true"><circle cx="50" cy="50" r="42" fill="none" stroke="#343c47" stroke-width="10"/>${circles}</svg><div class="donut-center"><strong>${escapeHtml(center)}</strong><span>${escapeHtml(caption)}</span></div>`;
}

function renderOverview(units) {
  const counts = STATES.map(state => units.filter(unit => unit.state && unit.status === state.key).length);
  const hasData = units.some(unit => unit.state);
  const percentage = hasData && units.length ? 100 * counts[0] / units.length : 0;
  $('fleet-donut').innerHTML = donut(counts, hasData ? `${percent.format(percentage)}%` : '—', 'Em operação');
  $('fleet-donut').setAttribute('aria-label', hasData ? `${percent.format(percentage)}% das unidades exibidas em operação` : 'Aguardando dados da coleta');
  $('fleet-legend').innerHTML = STATES.map((state, index) => `<div class="legend-row"><span class="dot" style="color:${state.color}"></span><span>${state.label}</span><strong>${hasData ? counts[index] : '—'}</strong></div>`).join('');
  setText('overview-count', `${units.length} UGs`);
  STATES.forEach(state => {
    const seconds = units.reduce((sum, unit) => sum + unit.seconds[state.key], 0);
    setText(`hours-${state.key}`, duration(seconds));
    setText(`decimal-${state.key}`, `${number.format(seconds / 3600)} h · soma das UGs exibidas`);
  });
}

function unitCard(unit) {
  const percentValue = operationPercent(unit);
  return `<article class="surface unit-card" aria-label="${escapeHtml(unit.site)} ${escapeHtml(unit.name)}: ${escapeHtml(stateLabel(unit))}">
    <div class="card-top"><div class="unit-id"><span class="site-code">${escapeHtml(unit.site)}</span><h3>${escapeHtml(unit.name)}</h3></div>${chip(unit)}</div>
    <div class="card-main"><div><span class="counter-label">HORAS EM OPERAÇÃO</span><strong class="operation-counter">${duration(unit.seconds.operacao)}</strong><span class="decimal-counter">${number.format(unit.seconds.operacao / 3600)} h acumuladas</span></div><div class="mini-donut" role="img" aria-label="Em operação em ${shortPercent.format(percentValue)}% do tempo monitorado">${donut(STATES.map(state => unit.seconds[state.key]), `${shortPercent.format(percentValue)}%`, 'em operação')}</div></div>
    <div class="card-state"><span>Estado PI</span><strong title="${escapeHtml(unit.raw || unit.state || 'Aguardando dados')}">${escapeHtml(unit.raw || unit.state || 'Aguardando dados')}</strong></div>
    <div class="card-bottom"><span>Parada <b>${duration(unit.seconds.parada)}</b></span><button class="detail-button" data-unit="${escapeHtml(unit.tag)}" type="button" aria-label="Ver detalhes de ${escapeHtml(unit.site)} ${escapeHtml(unit.name)}">Ver detalhes</button></div>
  </article>`;
}

function render() {
  if (!data) return;
  const search = $('search').value.trim().toLocaleUpperCase('pt-BR');
  const site = $('site').value;
  const status = $('status').value;
  visibleUnits = data.units.filter(unit => (!site || unit.site === site) && (!status || unit.status === status) &&
    (!search || `${unit.tag} ${unit.name} ${unit.raw} ${stateLabel(unit)}`.toLocaleUpperCase('pt-BR').includes(search)));
  $('clear').hidden = !search && !site && !status;
  setText('units-count', String(data.units.length));
  setText('fleet-caption', `${data.units.length} unidades geradoras · ${new Set(data.units.map(unit => unit.site)).size} usinas · Dados do PI`);
  setText('period', data.started == null ? 'Aguardando início do monitoramento' : `Acumulado desde ${dateTime(data.started)}`);
  setText('results-caption', `Exibindo ${visibleUnits.length} de ${data.units.length} unidades`);
  renderOverview(visibleUnits);
  const focusedTag = document.activeElement?.dataset?.unit;
  $('units-grid').innerHTML = visibleUnits.length ? visibleUnits.map(unitCard).join('') : '<div class="empty-state"><h3>Nenhuma unidade encontrada</h3><p>Ajuste a busca ou os filtros para visualizar outras UGs.</p></div>';
  $('units-grid').setAttribute('aria-busy', 'false');
  if (focusedTag) {
    [...$('units-grid').querySelectorAll('[data-unit]')].find(button => button.dataset.unit === focusedTag)?.focus({preventScroll: true});
  }
  $('export').disabled = !visibleUnits.length;
  if ($('detail-dialog').open) renderDetail();
  updateConnection();
}

function updateConnection() {
  let connection = fetchError ? 'error' : (data?.connection || 'waiting');
  let age = 0;
  if (data?.covered_until != null) {
    age = Math.max(0, data.generated_at + (performance.now() - receivedAt) / 1000 - data.covered_until);
    if (!fetchError) connection = age <= data.stale_after ? 'live' : 'stale';
    setText('last-read', `Última coleta ${clockFormat.format(new Date(data.covered_until * 1000))}`);
  }
  const labels = {live: 'Coleta ativa', stale: 'Coleta desatualizada', waiting: 'Aguardando coleta', error: 'Painel sem conexão'};
  $('connection').className = `connection ${connection}`;
  setText('connection-label', labels[connection]);
  $('notice').className = connection === 'error' ? 'notice error' : 'notice';
  $('notice').hidden = connection === 'live' || (!data && !fetchError);
  if (connection === 'stale') {
    setText('notice', `A última coleta foi em ${dateTime(data.covered_until)}. Os valores exibem a última leitura confirmada e os contadores estão pausados. Mantenha o monitor.py em execução para atualizar os dados.`);
  } else if (connection === 'waiting') {
    setText('notice', 'Aguardando a primeira leitura. Inicie a coleta com python monitor.py. As unidades do inventário já estão listadas abaixo.');
  } else if (connection === 'error') {
    setText('notice', 'Não foi possível atualizar o painel. Confira se o servidor do painel continua em execução. Uma nova tentativa será feita automaticamente; os valores anteriores foram mantidos.');
  }
}

async function refresh() {
  if (loading) return;
  loading = true;
  $('refresh').disabled = true;
  clearTimeout(pollTimer);
  try {
    const response = await fetch('/api/status', {cache: 'no-store', signal: AbortSignal.timeout(8000)});
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const next = await response.json();
    const sites = [...new Set(next.units.map(unit => unit.site))].sort();
    const oldSites = [...$('site').options].slice(1).map(option => option.value);
    if (JSON.stringify(sites) !== JSON.stringify(oldSites)) {
      const selected = $('site').value;
      $('site').innerHTML = '<option value="">Todas as usinas</option>' + sites.map(site => `<option value="${escapeHtml(site)}">${escapeHtml(site)}</option>`).join('');
      if (sites.includes(selected)) $('site').value = selected;
    }
    data = next;
    receivedAt = performance.now();
    fetchError = false;
    render();
  } catch (error) {
    fetchError = true;
    updateConnection();
    if (!data) {
      $('units-grid').innerHTML = '<div class="empty-state"><h3>Dados indisponíveis no momento</h3><p>O painel tentará reconectar automaticamente. Confira se o monitor está em execução.</p></div>';
      $('units-grid').setAttribute('aria-busy', 'false');
    }
  } finally {
    loading = false;
    $('refresh').disabled = false;
    pollTimer = setTimeout(refresh, (data?.refresh_seconds || 2) * 1000);
  }
}

function renderDetail() {
  const unit = data?.units.find(unit => unit.tag === selectedTag);
  if (!unit) return;
  const breakdown = [...STATES.map(state => ({...state, seconds: unit.seconds[state.key]})), {key: 'unmonitored', label: 'Sem monitoramento', color: '#657080', seconds: unit.seconds.sem_monitoramento}];
  $('detail-content').innerHTML = `<div class="dialog-heading"><h2 id="detail-title">${escapeHtml(unit.site)} · ${escapeHtml(unit.name)}</h2>${chip(unit)}</div>
    <p class="detail-tag">${escapeHtml(unit.tag)}</p>
    <div class="detail-current"><div><small>Estado PI</small><strong>${escapeHtml(unit.raw || unit.state || 'Aguardando dados')}</strong></div><div class="detail-state-time"><small>Estado observado desde</small>${escapeHtml(dateTime(unit.state_since))}</div></div>
    <dl class="hours-breakdown">${breakdown.map(state => `<div class="breakdown-row ${state.key}"><dt><span class="dot" style="color:${state.color}"></span>${state.label}</dt><dd>${duration(state.seconds)}<small>${number.format(state.seconds / 3600)} h</small></dd></div>`).join('')}</dl>
    <p class="detail-note">Tempo em operação: <strong>${percent.format(operationPercent(unit))}%</strong> do período monitorado. Intervalos sem monitoramento ficam fora desse percentual.<br>Contagem confirmada até ${escapeHtml(dateTime(data.covered_until))}. O acumulado começa no monitoramento local.</p>`;
}

function exportCsv() {
  const rows = [['usina', 'ug', 'tag', 'situacao', 'estado_pi', 'horas_operacao', 'horas_parada', 'horas_indefinidas', 'horas_dados_invalidos', 'horas_sem_monitoramento', 'cobertura_ate_utc'],
    ...visibleUnits.map(unit => [unit.site, unit.name, unit.tag, stateLabel(unit), unit.raw || unit.state,
      ...['operacao', 'parada', 'indefinido', 'invalidos', 'sem_monitoramento'].map(key => (unit.seconds[key] / 3600).toFixed(6).replace('.', ',')),
      data.covered_until == null ? '' : new Date(data.covered_until * 1000).toISOString()])];
  const csv = '\ufeff' + rows.map(row => row.map(value => {
    let text = String(value ?? '');
    if (/^[=+@\-\t\r]/.test(text)) text = "'" + text;
    return `"${text.replace(/"/g, '""')}"`;
  }).join(';')).join('\r\n');
  const url = URL.createObjectURL(new Blob([csv], {type: 'text/csv;charset=utf-8'}));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'monitor_ugs.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

$('search').addEventListener('input', render);
$('site').addEventListener('change', render);
$('status').addEventListener('change', render);
$('clear').addEventListener('click', () => {
  $('search').value = '';
  $('site').value = '';
  $('status').value = '';
  render();
});
$('refresh').addEventListener('click', refresh);
$('export').addEventListener('click', exportCsv);
$('units-grid').addEventListener('click', event => {
  const button = event.target.closest('[data-unit]');
  if (!button) return;
  selectedTag = button.dataset.unit;
  renderDetail();
  $('detail-dialog').showModal();
});
$('close-dialog').addEventListener('click', () => $('detail-dialog').close());
$('detail-dialog').addEventListener('click', event => {
  if (event.target !== $('detail-dialog')) return;
  const rect = $('detail-dialog').getBoundingClientRect();
  if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) $('detail-dialog').close();
});
setInterval(updateConnection, 1000);
refresh();
