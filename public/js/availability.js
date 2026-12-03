import { getJson } from './api.js';
import { initializeAuthenticatedPage } from './auth-session.js';
import { replaceLocalIcons } from './icons.js';
import { buildAvailabilityChartData, createAvailabilityCharts, createAvailabilityAnalyticsCharts } from './availability-charts.js';

const months = ['JAN', 'FEV', 'MAR', 'ABR', 'MAI', 'JUN', 'JUL', 'AGO', 'SET', 'OUT', 'NOV', 'DEZ'];
const yearSelect = document.querySelector('#availability-year');
const currentYear = new Date().getFullYear();
const plantSelect = document.querySelector('#availability-plant');
const byUnitCheckbox = document.querySelector('#availability-by-unit');
const status = document.querySelector('#availability-status');
let requestId = 0;
let scheduleRequestId = 0;
let charts;
let analyticsCharts;
let latestAnalytics = null;
const schedulesPage = document.querySelector('#availability-schedules-page');
let overviewPosition = { x: 0, y: 0, focus: null };
const scheduleColumns = [
  ['UG', 'UG'], ['CLASSIFICACAO', 'Classificação'],
  ['TIPO', 'Tipo'], ['DESCRICAO_COMPLETA', 'Descrição'], ['STATUS', 'Status'],
  ['OBSERVACAO', 'Observação'], ['INICIO', 'Início'], ['TERMINO', 'Término'], 
  ['DURACAO_DIAS', 'Duração (dias)'], ['EXPURGO_HORAS', 'Expurgo (h)'], 
  ['INDISP_HORAS', 'Indisp. (h)']
];

/** Restaura a tela anterior sem consultar novamente nem reconstruir filtros e tabela. */
function returnToAvailability() {
  ++scheduleRequestId;
  schedulesPage.hidden = true;
  document.querySelector('#availability-header').hidden = false;
  document.querySelector('#availability-overview').hidden = false;
  charts?.resize();
  analyticsCharts?.resize();
  overviewPosition.focus?.focus({ preventScroll: true });
  window.scrollTo(overviewPosition.x, overviewPosition.y);
}

/** Formata datas SQL sem deslocar o dia por conversões de fuso horário. */
function formatScheduleValue(key, value) {
  if (value === null || value === undefined) return '—';
  if (['INICIO', 'TERMINO'].includes(key)) {
    const match = String(value).match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (match) return `${match[3]}/${match[2]}/${match[1]}`;
  }
  if (['POTENCIA', 'DURACAO_DIAS', 'EXPURGO_HORAS', 'INDISP_HORAS'].includes(key)) return formatNumber(value);
  return String(value);
}

/** Abre tela de programações por UHE/UG e ano, preservando a tela anterior no DOM. */
async function openSchedules(item, byUnit) {
  const current = ++scheduleRequestId;
  const dialogStatus = document.querySelector('#availability-schedules-status');
  document.querySelector('#availability-schedules-title').textContent = `Programação · ${item.UHE}${byUnit ? ` / ${item.UG}` : ''} · ${item.ANO}`;
  document.querySelector('#availability-schedules-body').replaceChildren();
  const head = document.createElement('tr');
  scheduleColumns.forEach(([, label]) => {
    const cell = document.createElement('th');
    cell.scope = 'col';
    cell.textContent = label;
    head.append(cell);
  });
  document.querySelector('#availability-schedules-head').replaceChildren(head);
  dialogStatus.textContent = 'Carregando Atividades Programadas...';
  overviewPosition = { x: window.scrollX, y: window.scrollY, focus: document.activeElement };
  document.querySelector('#availability-header').hidden = true;
  document.querySelector('#availability-overview').hidden = true;
  schedulesPage.hidden = false;
  document.querySelector('#availability-schedules-title').focus();
  window.scrollTo(0, 0);
  const query = new URLSearchParams({ year: item.ANO, plant: item.UHE_ID });
  if (byUnit) query.set('unit', item.UG_ID);
  try {
    const data = await getJson(`/api/availability/schedules?${query}`);
    if (current !== scheduleRequestId || schedulesPage.hidden) return;
    const rows = data.items.map((schedule) => {
      const row = document.createElement('tr');
      scheduleColumns.forEach(([key]) => {
        const cell = document.createElement('td');
        cell.textContent = formatScheduleValue(key, schedule[key]);
        row.append(cell);
      });
      return row;
    });
    document.querySelector('#availability-schedules-body').replaceChildren(...rows);
    dialogStatus.textContent = rows.length ? `${rows.length} atividade(s) programada(s)` : 'Nenhuma atividade programada encontrada para esta seleção.';
  } catch (error) {
    if (current === scheduleRequestId && !schedulesPage.hidden) dialogStatus.textContent = error.message || 'Não foi possível carregar as atividades programadas.';
  }
}

/** Exibe e habilita Listar por UG com UHE selecionada; em Todas, oculta e desmarca. */
function updateUnitToggle() {
  const hasPlant = Boolean(plantSelect.value);
  document.querySelector('#availability-unit-toggle').hidden = !hasPlant;
  byUnitCheckbox.disabled = !hasPlant;
  if (!hasPlant) byUnitCheckbox.checked = false;
}

/** Reconstrói um catálogo de opções com rótulos seguros e preserva a seleção atual. */
function setOptions(select, items, allLabel) {
  const selected = select.value;
  select.replaceChildren(new Option(allLabel, ''), ...items.map((item) => new Option(item.name, item.id)));
  select.value = selected;
}

/** Formata números em pt-BR com duas casas, sufixo percentual opcional e — para nulos. */
function formatNumber(value, percent = false) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';
  return Number(value).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + (percent ? '%' : '');
}

/** Exibe UHE no consolidado ou UG em seu lugar no detalhe; abre programações por clique/teclado. */
function render(data) {
  const byUnit = data.mode === 'units';
  const columns = [
    byUnit ? ['UG', 'UG'] : ['UHE', 'UHE'], ['ANO', 'Ano'],
    ...months.map((month) => [month, month]),
    ['TotalHorasAno', 'Horas do ano'], ['INDISPONIBILIDADE', 'Indisponibilidade (h)'], ['DISPONIBILIDADE', 'Disponibilidade (%)']
  ];
  const headRow = document.createElement('tr');
  columns.forEach(([, label]) => {
    const th = document.createElement('th');
    th.scope = 'col';
    th.textContent = label;
    headRow.append(th);
  });
  document.querySelector('#availability-head').replaceChildren(headRow);
  const rows = data.items.map((item) => {
    const row = document.createElement('tr');
    row.tabIndex = 0;
    row.title = 'Abrir Atividades programadas desta linha (clique ou Enter)';
    row.setAttribute('aria-label', `Ver programação de ${item.UHE}${byUnit ? ` / ${item.UG}` : ''}, ${item.ANO}`);
    row.addEventListener('click', () => void openSchedules(item, byUnit));
    row.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        void openSchedules(item, byUnit);
      }
    });
    columns.forEach(([key]) => {
      const cell = document.createElement('td');
      cell.textContent = ['UHE', 'UG', 'ANO'].includes(key) ? (item[key] ?? '—') : formatNumber(item[key], key === 'DISPONIBILIDADE');
      row.append(cell);
    });
    return row;
  });
  document.querySelector('#availability-body').replaceChildren(...rows);
  document.querySelector('#availability-title').textContent = byUnit ? `Paradas Programadas por UG · ${plantSelect.selectedOptions[0].textContent}` : 'Consolidado por UHE';
  document.querySelector('#availability-count').textContent = `${rows.length} registro(s)`;
  status.textContent = rows.length ? '' : 'Nenhum registro encontrado para os filtros selecionados.';
  document.querySelector('#availability-update').textContent = new Date().toLocaleString('pt-BR');
}

function fmtIsoDay(iso) {
  if (!iso) return '—';
  const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : String(iso);
}

function renderCatalogTable() {
  const tbody = document.querySelector('#availability-catalog-body');
  const countEl = document.querySelector('#availability-catalog-count');
  if (!tbody) return;
  const eventos = latestAnalytics?.eventos || [];
  const typeVal = document.querySelector('#catalog-filter-type')?.value || '';
  const clsVal = document.querySelector('#catalog-filter-cls')?.value || '';
  const statusVal = document.querySelector('#catalog-filter-status')?.value || 'plano';
  const searchVal = (document.querySelector('#catalog-search')?.value || '').trim().toLowerCase();

  const filtered = eventos.filter((m) => {
    if (typeVal && m.tipo_manut !== typeVal) return false;
    if (clsVal && (m.classificador || 'SEM_CLASS') !== clsVal) return false;
    if (statusVal === 'plano' && !m.ativa_no_plano) return false;
    if (statusVal === 'ativas' && !m.ativa_para_calculo) return false;
    if (statusVal === 'expurgadas' && !(m.ativa_no_plano && (m.expurgo_horas || 0) > 0)) return false;
    if (searchVal) {
      const hay = `${m.usina} ${m.sigla_uhe} ${m.ug_str} ${m.tipo_manut} ${m.classificador} ${m.destino_ons} ${m.estagio} ${m.descricao_completa}`.toLowerCase();
      if (!hay.includes(searchVal)) return false;
    }
    return true;
  });

  if (countEl) {
    const totHdp = filtered.filter((e) => e.ativa_no_plano).reduce((s, e) => s + (Number(e.indisponibilidade_horas) || 0), 0);
    const totExp = filtered.filter((e) => e.ativa_no_plano).reduce((s, e) => s + (Number(e.expurgo_horas) || 0), 0);
    countEl.textContent = `Exibindo ${Math.min(filtered.length, 300)} de ${filtered.length} registro(s) · HDP Líq.: ${formatNumber(totHdp)} h · Expurgo ONS: ${formatNumber(totExp)} h`;
  }

  if (!filtered.length) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 14;
    td.textContent = 'Nenhuma intervenção encontrada para os filtros selecionados.';
    tr.append(td);
    tbody.replaceChildren(tr);
    return;
  }

  const rows = filtered.slice(0, 300).map((m) => {
    const tr = document.createElement('tr');
    const cols = [
      m.usina || m.sigla_uhe || '—',
      m.ug_str || '—',
      m.tipo_manut || 'OUTROS',
      m.classificador || '—',
      m.estagio || '—',
      fmtIsoDay(m.data_inicio),
      fmtIsoDay(m.data_fim),
      m.duracao_dias != null ? String(m.duracao_dias) : '—',
      m.retorno_diario ? 'Sim (12h)' : 'Não (24h)',
      formatNumber(m.horas_brutas),
      formatNumber(m.expurgo_horas) + (m.expurgo_origem === 'CLASSIFICADOR_ONS' ? '*' : ''),
      formatNumber(m.indisponibilidade_horas),
      m.destino_ons || '—',
      m.descricao_completa || m.descricao_breve || '—'
    ];
    cols.forEach((val, idx) => {
      const td = document.createElement('td');
      if (idx === 3 || idx === 12) {
        const badge = document.createElement('span');
        const cls = idx === 3
          ? (m.grupo_ons === '7.1.3.2' ? 'franchise-ok' : m.grupo_ons === '7.1.3.1' ? 'franchise-no_limite' : '')
          : (m.destino_ons === 'HRD' || m.destino_ons === 'HDCE' ? 'franchise-ok' : m.destino_ons === 'HDP' ? 'franchise-no_limite' : '');
        badge.className = `franchise-badge ${cls}`.trim();
        badge.textContent = String(val);
        td.append(badge);
      } else {
        td.textContent = String(val);
      }
      tr.append(td);
    });
    return tr;
  });
  tbody.replaceChildren(...rows);
}

/** Renderiza KPIs regulatórios ONS, catálogo de intervenções e auditoria de franquias GIM/GMT. */
function renderAnalytics(analytics) {
  latestAnalytics = analytics || null;
  const k = analytics?.kpis;
  const setText = (sel, val) => { const el = document.querySelector(sel); if (el) el.textContent = val; };
  if (!k) {
    setText('#kpi-ons-eventos', '—');
    setText('#kpi-ons-brutas', '—');
    setText('#kpi-ons-expurgo', '—');
    setText('#kpi-ons-expurgo-pct', 'Desconsiderado nas taxas TEIFa/TEIP');
    setText('#kpi-ons-hdp', '—');
    renderCatalogTable();
    return;
  }
  setText('#kpi-ons-eventos', Number(k.totalEventos || 0).toLocaleString('pt-BR'));
  setText('#kpi-ons-brutas', `${formatNumber(k.horasBrutas)} h`);
  setText('#kpi-ons-expurgo', `${formatNumber(k.horasExpurgoOns)} h`);
  setText('#kpi-ons-expurgo-pct', `${formatNumber(k.taxaExpurgoPct, true)} das brutas · ${k.qtdMpp || 0} MPP / ${k.qtdMod || 0} MOD`);
  setText('#kpi-ons-hdp', `${formatNumber(k.horasLiquidasHdp)} h`);

  const typeSel = document.querySelector('#catalog-filter-type');
  if (typeSel) {
    const prev = typeSel.value;
    const types = analytics.tipos || [];
    typeSel.replaceChildren(new Option('Todos os tipos', ''), ...types.map((t) => new Option(t, t)));
    typeSel.value = types.includes(prev) ? prev : '';
  }
  const clsSel = document.querySelector('#catalog-filter-cls');
  if (clsSel) {
    const prev = clsSel.value;
    const clss = analytics.classificadores || [];
    clsSel.replaceChildren(
      new Option('Todos classificadores', ''),
      ...clss.map((c) => new Option(c === 'SEM_CLASS' ? 'Sem classificador' : c, c))
    );
    clsSel.value = clss.includes(prev) ? prev : '';
  }
  renderCatalogTable();

  const list = analytics.auditoriaFranquias || [];
  setText('#availability-franchise-count', `${list.length} registro(s)`);
  const tbody = document.querySelector('#availability-franchise-body');
  if (!tbody) return;
  if (!list.length) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 11;
    td.textContent = 'Nenhum evento com franquia GIM, GMT ou GIS encontrado para os filtros selecionados.';
    tr.append(td);
    tbody.replaceChildren(tr);
    return;
  }
  const rows = list.map((item) => {
    const tr = document.createElement('tr');
    const isSemLimite = item.status === 'SEM_LIMITE' || item.limite_franquia_horas === null;
    const cols = [
      item.classificador,
      item.usina,
      item.numero_ug != null ? `UG${String(item.numero_ug).padStart(2, '0')}` : 'Usina',
      item.periodo_anos,
      formatNumber(item.horas_realizadas_sager ?? 0),
      formatNumber(item.horas_planejadas ?? 0),
      formatNumber(item.horas_expurgo_declarado),
      isSemLimite ? 'Sem teto (100%)' : formatNumber(item.limite_franquia_horas),
      isSemLimite ? '—' : formatNumber(item.saldo_franquia_horas),
      isSemLimite ? '—' : formatNumber(item.uso_franquia_pct, true),
      item.status
    ];
    cols.forEach((val, idx) => {
      const td = document.createElement('td');
      if (idx === 10) {
        const badge = document.createElement('span');
        badge.className = `franchise-badge franchise-${String(val).toLowerCase()}`;
        badge.textContent = val === 'NO_LIMITE'
          ? 'No limite'
          : val === 'EXCEDIDO'
            ? 'Excedido'
            : val === 'SEM_LIMITE'
              ? 'Expurgo 100%'
              : 'OK';
        td.append(badge);
      } else {
        td.textContent = String(val ?? '—');
      }
      tr.append(td);
    });
    return tr;
  });
  tbody.replaceChildren(...rows);
}

/** Consulta filtros e preserva o ano atual no catálogo; ignora cargas antigas. */
async function loadAvailability() {
  if (!schedulesPage.hidden) returnToAvailability();
  ++scheduleRequestId;
  const current = ++requestId;
  charts.showLoading();
  analyticsCharts.showLoading();
  status.textContent = 'Carregando dados...';
  document.querySelector('#availability-body').replaceChildren();
  document.querySelector('#availability-count').textContent = '';
  const query = new URLSearchParams();
  if (yearSelect.value) query.set('year', yearSelect.value);
  if (plantSelect.value) query.set('plant', plantSelect.value);
  if (plantSelect.value && byUnitCheckbox.checked) query.set('byUnit', 'true');
  const selection = {
    year: yearSelect.value, plant: plantSelect.value,
    plantName: plantSelect.selectedOptions[0].textContent
  };
  const needsUnitChart = Boolean(selection.year && selection.plant && !byUnitCheckbox.checked);
  if (needsUnitChart) query.set('includeUnits', 'true');
  const analyticsQuery = new URLSearchParams();
  if (yearSelect.value) analyticsQuery.set('year', yearSelect.value);
  if (plantSelect.value) analyticsQuery.set('plant', plantSelect.value);
  try {
    const tableRequest = getJson(`/api/availability?${query}`);
    // Os gráficos por UG independem do modo de exibição escolhido para a tabela.
    const chartRequest = needsUnitChart
      ? tableRequest.then(data => {
        if (Array.isArray(data.unitItems)) return { ...data, items: data.unitItems };
        // Compatibilidade enquanto instâncias antigas ainda atendem requisições.
        const unitQuery = new URLSearchParams(query);
        unitQuery.delete('includeUnits');
        unitQuery.set('byUnit', 'true');
        return getJson(`/api/availability?${unitQuery}`);
      }) : tableRequest;
    const analyticsRequest = getJson(`/api/availability/analytics?${analyticsQuery}`);
    const [tableResult, chartResult, analyticsResult] = await Promise.allSettled([tableRequest, chartRequest, analyticsRequest]);
    if (current !== requestId) return;
    if (tableResult.status === 'rejected') throw tableResult.reason;
    const data = tableResult.value;
    const years = [...new Set([currentYear, ...data.years.map(Number)])].sort((a, b) => b - a);
    setOptions(yearSelect, years.map((year) => ({ id: year, name: year })), 'Todos');
    setOptions(plantSelect, data.plants, 'Todas');
    updateUnitToggle();
    render(data);
    if (chartResult.status === 'fulfilled') charts.render(buildAvailabilityChartData(chartResult.value.items, selection));
    else charts.showError();
    if (analyticsResult.status === 'fulfilled') {
      renderAnalytics(analyticsResult.value);
      analyticsCharts.render(analyticsResult.value);
    } else {
      renderAnalytics(null);
      analyticsCharts.showError();
    }
  } catch (error) {
    if (current === requestId) {
      charts.showError();
      analyticsCharts.showError();
      status.textContent = error.message || 'Não foi possível carregar as paradas programadas.';
    }
  }
}

/** Seleciona o ano atual, associa filtros e navegação e valida a sessão antes da carga. */
async function init() {
  charts = createAvailabilityCharts();
  analyticsCharts = createAvailabilityAnalyticsCharts();
  yearSelect.add(new Option(currentYear, currentYear));
  yearSelect.value = String(currentYear);
  replaceLocalIcons();
  document.querySelector('#availability-schedules-back').addEventListener('click', returnToAvailability);
  document.querySelector('#menu-button').addEventListener('click', () => document.querySelector('#sidebar').classList.toggle('open'));
  document.querySelector('#availability-filters').addEventListener('submit', (event) => event.preventDefault());
  yearSelect.addEventListener('change', loadAvailability);
  plantSelect.addEventListener('change', () => {
    updateUnitToggle();
    void loadAvailability();
  });
  byUnitCheckbox.addEventListener('change', loadAvailability);
  document.querySelector('#availability-refresh').addEventListener('click', loadAvailability);
  document.querySelector('#catalog-filter-type')?.addEventListener('change', renderCatalogTable);
  document.querySelector('#catalog-filter-cls')?.addEventListener('change', renderCatalogTable);
  document.querySelector('#catalog-filter-status')?.addEventListener('change', renderCatalogTable);
  let catalogSearchTimer = null;
  document.querySelector('#catalog-search')?.addEventListener('input', () => {
    clearTimeout(catalogSearchTimer);
    catalogSearchTimer = setTimeout(renderCatalogTable, 150);
  });
  try {
    await Promise.all([initializeAuthenticatedPage(), loadAvailability()]);
  } catch (error) {
    charts.showError();
    status.textContent = error.message;
  }
}

init();
