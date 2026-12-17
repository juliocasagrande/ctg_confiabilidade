import { getJson } from './api.js';
import { initializeAuthenticatedPage } from './auth-session.js?v=20261216-fa';
import { replaceLocalIcons } from './icons.js';
import { createMultiSelectFilter, formatYearRange } from './gantt-controls.mjs?v=20261208-5';
import { createStoppageCharts } from './availability-charts.js?v=20261216-ap';

const months = ['JAN', 'FEV', 'MAR', 'ABR', 'MAI', 'JUN', 'JUL', 'AGO', 'SET', 'OUT', 'NOV', 'DEZ'];
const currentYear = new Date().getFullYear();

const startYearSelect = document.querySelector('#ap-start-year');
const endYearSelect = document.querySelector('#ap-end-year');
const searchInput = document.querySelector('#ap-search');
const statusEl = document.querySelector('#availability-status');
const bannerEl = document.querySelector('#ap-banner');
const schedulesPage = document.querySelector('#availability-schedules-page');

let poloFilter;
let plantFilter;
let unitFilter;
let typeFilter;
let charts;
let requestId = 0;
let scheduleRequestId = 0;
let latestData = null;
let typesInitialized = false;
let overviewPosition = { x: 0, y: 0, focus: null };

const uiState = {
  source: 'integrated',
  matrixLayer: 'total',
  catalogTab: 'forced'
};

const scheduleColumns = [
  ['UG', 'UG'], ['CLASSIFICACAO', 'Classificação'],
  ['TIPO', 'Tipo'], ['DESCRICAO_COMPLETA', 'Descrição'], ['STATUS', 'Status'],
  ['OBSERVACAO', 'Observação'], ['INICIO', 'Início'], ['TERMINO', 'Término'],
  ['DURACAO_DIAS', 'Duração (dias)'], ['EXPURGO_HORAS', 'Expurgo (h)'],
  ['INDISP_HORAS', 'Indisp. (h)']
];

function fmtNumber(value, digits = 2, suffix = '') {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';
  return Number(value).toLocaleString('pt-BR', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits
  }) + suffix;
}

function fmtInt(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';
  return Math.round(Number(value)).toLocaleString('pt-BR');
}

function fmtCompactMwh(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  if (n >= 1_000_000) return `${fmtNumber(n / 1_000_000, 2)} GWh`;
  if (n >= 1_000) return `${fmtNumber(n / 1_000, 1)} mil MW·h`;
  return `${fmtNumber(n, 0)} MW·h`;
}

function fmtIsoDay(iso) {
  if (!iso) return '—';
  const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : String(iso);
}

function fmtIsoDateTime(iso) {
  if (!iso) return '—';
  const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}:\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1]} ${m[4]}` : fmtIsoDay(iso);
}

function setText(selector, value) {
  const el = document.querySelector(selector);
  if (el) el.textContent = value;
}

function setBanner(message = '') {
  if (!bannerEl) return;
  bannerEl.textContent = message;
  bannerEl.hidden = !message;
}

/** Restaura a tela principal preservando filtros e gráficos sem refazer consulta. */
function returnToAvailability() {
  ++scheduleRequestId;
  schedulesPage.hidden = true;
  document.querySelector('#availability-header').hidden = false;
  document.querySelector('#availability-overview').hidden = false;
  charts?.resize();
  overviewPosition.focus?.focus({ preventScroll: true });
  window.scrollTo(overviewPosition.x, overviewPosition.y);
}

function formatScheduleValue(key, value) {
  if (value === null || value === undefined) return '—';
  if (['INICIO', 'TERMINO'].includes(key)) return fmtIsoDay(value);
  if (['POTENCIA', 'DURACAO_DIAS', 'EXPURGO_HORAS', 'INDISP_HORAS'].includes(key)) return fmtNumber(value);
  return String(value);
}

/** Abre a tela de programações detalhadas ao clicar em uma linha da matriz anual. */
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
  if (byUnit && item.UG_ID) query.set('unit', item.UG_ID);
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
    dialogStatus.textContent = rows.length
      ? `${rows.length} atividade(s) programada(s)`
      : 'Nenhuma atividade programada encontrada no baseline para esta seleção.';
  } catch (error) {
    if (current === scheduleRequestId && !schedulesPage.hidden) {
      dialogStatus.textContent = error.message || 'Não foi possível carregar as atividades programadas.';
    }
  }
}

/** Atualiza opções em cascata de Polo → UHE → UG, anos e tipos. */
function syncFilterOptions(filters) {
  const years = (filters.availableYears || [currentYear]).map(String);
  for (const [select, selected] of [[startYearSelect, filters.startYear], [endYearSelect, filters.endYear]]) {
    const same = select.options.length === years.length
      && Array.from(select.options).every((o, i) => o.value === years[i]);
    if (!same) {
      select.replaceChildren(...years.map((y) => new Option(y, y)));
    }
    select.value = String(selected);
  }

  poloFilter.render(
    (filters.complexes || []).map((c) => ({ id: c, label: c })),
    filters.selectedComplexes
  );

  const activePolos = new Set(poloFilter.values());
  const visiblePlants = (filters.plants || []).filter(
    (p) => !activePolos.size || activePolos.has(p.complexName)
  );
  plantFilter.render(
    visiblePlants.map((p) => ({ id: String(p.id), label: p.shortName })),
    (filters.selectedPlantIds || []).map(String)
  );

  const activePlantIds = new Set(plantFilter.values());
  const visiblePlantIdSet = new Set(
    activePlantIds.size ? [...activePlantIds] : visiblePlants.map((p) => String(p.id))
  );
  const plantAcronymById = new Map((filters.plants || []).map((p) => [String(p.id), p.acronym]));
  const visibleUnits = (filters.units || []).filter((u) => visiblePlantIdSet.has(String(u.plantId)));
  const showPlantPrefix = visiblePlantIdSet.size !== 1;
  unitFilter.render(
    visibleUnits.map((u) => ({
      id: String(u.id),
      label: showPlantPrefix ? `${plantAcronymById.get(String(u.plantId)) || ''} · ${u.name}` : u.name
    })),
    (filters.selectedUnitIds || []).map(String)
  );

  if (!typesInitialized && (filters.types || []).length) {
    typeFilter.render(
      filters.types.map((t) => ({ id: t.id, label: t.label })),
      filters.selectedTypes
    );
    typesInitialized = true;
  }

  setText('#availability-update', fmtIsoDay(filters.lastSagerDate));
  const rangeLabel = formatYearRange(filters.startYear, filters.endYear);
  const plantLabel = filters.selectedPlantIds?.length
    ? `${filters.selectedPlantIds.length} UHE(s)`
    : `${visiblePlants.length} UHEs`;
  const unitLabel = filters.selectedUnitIds?.length
    ? `${filters.selectedUnitIds.length} UG(s)`
    : `${visibleUnits.length} UGs`;
  setText('#ap-scope-summary', `Período ${rangeLabel} · ${plantLabel} · ${unitLabel}`);
}

/** Renderiza o card destaque de Emergência/Urgência e os 6 KPIs executivos. */
function renderKpis(data) {
  const k = data?.kpis;
  if (!k) return;

  // 1. Card Especial: Desligamentos emergência e urgência / total de desligamentos
  const eu = k.emergencyUrgency || {};
  setText('#kpi-emurg-duration', eu.durationPct != null ? `${fmtNumber(eu.durationPct, 1)}%` : '—');
  setText('#kpi-emurg-count', eu.countPct != null ? `${fmtNumber(eu.countPct, 1)}%` : '—');
  const dem = (eu.breakdown || []).find((b) => b.state === 'DEM');
  const dur = (eu.breakdown || []).find((b) => b.state === 'DUR');
  setText(
    '#kpi-emurg-detail',
    eu.totalShutdownCount > 0
      ? `DEM: ${fmtInt(dem?.count || 0)} (${fmtNumber(dem?.hours || 0, 1)} h) · DUR: ${fmtInt(dur?.count || 0)} (${fmtNumber(dur?.hours || 0, 1)} h) de ${fmtInt(eu.totalShutdownCount)} deslig. (${fmtNumber(eu.totalShutdownHours, 1)} h)`
      : 'Sem desligamentos SAGER registrados no recorte'
  );

  // 2. Indisponibilidade Total
  setText('#kpi-total-unavail', `${fmtNumber(k.totalUnavailableHours)} h`);
  setText(
    '#kpi-total-unavail-sub',
    `Disp.: ${k.availabilityPct != null ? `${fmtNumber(k.availabilityPct, 2)}%` : '—'} · Pond. MW: ${k.weightedUnavailPct != null ? `${fmtNumber(k.weightedUnavailPct, 2)}%` : '—'}`
  );

  // 3. Paradas Programadas
  setText('#kpi-scheduled-hours', `${fmtNumber(k.scheduledHours)} h`);
  setText(
    '#kpi-scheduled-sub',
    `DPR: ${fmtNumber(k.dprHours, 1)} h · DUR (Urg.): ${fmtNumber(k.durHours, 1)} h (${k.durShareOfHdpPct != null ? `${fmtNumber(k.durShareOfHdpPct, 1)}%` : '—'})`
  );

  // 4. Paradas Forçadas
  setText('#kpi-forced-hours', `${fmtNumber(k.forcedHours)} h`);
  setText(
    '#kpi-forced-sub',
    `DAU/DEM: ${fmtNumber(k.hdfHours, 1)} h · HEDF: ${fmtNumber(k.hedfHours, 1)} h (${k.forcedSharePct != null ? `${fmtNumber(k.forcedSharePct, 1)}% do total` : '—'})`
  );

  // 5. Expurgo ONS
  setText('#kpi-ons-expurgo', `${fmtNumber(k.expurgoHours)} h`);
  setText(
    '#kpi-ons-expurgo-pct',
    `${k.taxaExpurgoPct != null ? `${fmtNumber(k.taxaExpurgoPct, 1)}% das brutas` : '—'} · GIM ${fmtInt(k.expurgoGim)}h · GIS ${fmtInt(k.expurgoGis)}h · GMT ${fmtInt(k.expurgoGmt)}h`
  );

  // 6. Aderência ao Planejado
  const adh = k.adherence || {};
  const sign = adh.durationDeviationPct > 0 ? '+' : '';
  setText(
    '#kpi-adherence-dev',
    adh.durationDeviationPct != null ? `${sign}${fmtNumber(adh.durationDeviationPct, 1)}%` : '—'
  );
  setText(
    '#kpi-adherence-sub',
    adh.executedCount > 0
      ? `${fmtNumber(adh.plannedDaysBase, 0)}d → ${fmtNumber(adh.executedDays, 0)}d (${fmtInt(adh.overrunCount)}/${fmtInt(adh.executedCount)} estouros) · Reprog.: ${adh.rescheduledPct != null ? `${fmtNumber(adh.rescheduledPct, 1)}%` : '—'}`
      : `${fmtInt(adh.totalPlans || 0)} no plano · Reprog.: ${adh.rescheduledPct != null ? `${fmtNumber(adh.rescheduledPct, 1)}%` : '—'}`
  );

  // 7. Impacto Ponderado & Simultaneidade
  const wi = k.weightedImpact || {};
  setText('#kpi-weighted-mwh', fmtCompactMwh(wi.totalMwh));
  setText(
    '#kpi-weighted-sub',
    wi.peakSimultaneousUnits > 0
      ? `Pico simultâneo: ${fmtInt(wi.peakSimultaneousUnits)} UGs · ${fmtNumber(wi.peakSimultaneousMw, 1)} MW (${fmtIsoDay(wi.peakTimestamp)})`
      : 'Sem sobreposição de paradas no recorte'
  );
}

/** Renderiza a matriz mensal de disponibilidade (Total / Programadas / Forçadas). */
function renderMatrix() {
  const matrix = latestData?.matrix;
  const headEl = document.querySelector('#availability-head');
  const bodyEl = document.querySelector('#availability-body');
  if (!matrix || !headEl || !bodyEl) return;

  const byUnit = matrix.mode === 'units';
  const rowsData = uiState.matrixLayer === 'scheduled'
    ? matrix.rowsScheduled
    : uiState.matrixLayer === 'forced'
      ? matrix.rowsForced
      : matrix.rowsTotal;

  const columns = [
    byUnit ? ['UG', 'UG'] : ['UHE', 'UHE'],
    ['ANO', 'Ano'],
    ...months.map((m) => [m, m]),
    ['TotalHorasAno', 'Horas do ano'],
    ['INDISPONIBILIDADE', 'Indisp. (h)'],
    ['DISPONIBILIDADE', 'Disp. (%)']
  ];

  const headRow = document.createElement('tr');
  columns.forEach(([, label]) => {
    const th = document.createElement('th');
    th.scope = 'col';
    th.textContent = label;
    headRow.append(th);
  });
  headEl.replaceChildren(headRow);

  const rows = (rowsData || []).map((item) => {
    const tr = document.createElement('tr');
    tr.tabIndex = 0;
    tr.title = 'Abrir atividades programadas desta linha (clique ou Enter)';
    tr.setAttribute('aria-label', `Ver programação de ${item.UHE}${byUnit ? ` / ${item.UG}` : ''}, ${item.ANO}`);
    tr.addEventListener('click', () => void openSchedules(item, byUnit));
    tr.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        void openSchedules(item, byUnit);
      }
    });
    columns.forEach(([key]) => {
      const td = document.createElement('td');
      if (key === 'UHE' || key === 'UG' || key === 'ANO') {
        td.textContent = key === 'UG' && latestData.filters?.selectedPlantIds?.length !== 1
          ? `${item.UHE} · ${item.UG}`
          : String(item[key] ?? '—');
      } else {
        td.textContent = fmtNumber(item[key], 2, key === 'DISPONIBILIDADE' ? '%' : '');
      }
      tr.append(td);
    });
    return tr;
  });

  bodyEl.replaceChildren(...rows);
  const layerLabel = uiState.matrixLayer === 'scheduled'
    ? 'Paradas Programadas'
    : uiState.matrixLayer === 'forced'
      ? 'Paradas Forçadas'
      : 'Total (Programadas + Forçadas)';
  setText('#availability-title', `${byUnit ? 'Consolidado por UG' : 'Consolidado por UHE'} · ${layerLabel}`);
  setText('#availability-count', `${rows.length} registro(s)`);
  statusEl.textContent = rows.length ? '' : 'Nenhum registro encontrado para os filtros selecionados.';
}

/** Popula filtros internos do catálogo conforme a aba ativa. */
function syncCatalogFilters() {
  const subSel = document.querySelector('#catalog-filter-sub');
  const clsSel = document.querySelector('#catalog-filter-cls');
  if (!subSel || !clsSel || !latestData) return;

  const isForced = uiState.catalogTab === 'forced';
  const list = isForced ? (latestData.catalog?.forced || []) : (latestData.catalog?.scheduled || []);

  const prevSub = subSel.value;
  const subs = [...new Set(list.map((e) => (isForced ? e.estado : e.tipo_manut)).filter(Boolean))].sort();
  subSel.replaceChildren(
    new Option(isForced ? 'Todos os estados' : 'Todos os tipos', ''),
    ...subs.map((v) => new Option(v, v))
  );
  subSel.value = subs.includes(prevSub) ? prevSub : '';

  const prevCls = clsSel.value;
  const clss = [...new Set(list.map((e) => (isForced ? e.origem : (e.classificador || 'SEM_CLASS'))).filter(Boolean))].sort();
  clsSel.replaceChildren(
    new Option(isForced ? 'Todas as origens' : 'Todos classificadores', ''),
    ...clss.map((v) => new Option(v === 'SEM_CLASS' ? 'Sem classificador' : v, v))
  );
  clsSel.value = clss.includes(prevCls) ? prevCls : '';
}

function makeBadge(text, className) {
  const span = document.createElement('span');
  span.className = `franchise-badge ${className || ''}`.trim();
  span.textContent = text;
  return span;
}

/** Renderiza o catálogo unificado (aba SAGER/Desligamentos ou aba Cronograma Programado). */
function renderCatalogTable() {
  const headEl = document.querySelector('#availability-catalog-head');
  const bodyEl = document.querySelector('#availability-catalog-body');
  const countEl = document.querySelector('#availability-catalog-count');
  if (!headEl || !bodyEl || !latestData) return;

  const isForced = uiState.catalogTab === 'forced';
  const subVal = document.querySelector('#catalog-filter-sub')?.value || '';
  const clsVal = document.querySelector('#catalog-filter-cls')?.value || '';
  const q = (document.querySelector('#catalog-search')?.value || '').trim().toLowerCase();

  if (isForced) {
    const cols = [
      ['Usina', ''], ['UG', ''], ['Estado', ''], ['Origem', ''], ['Nº ONS', ''],
      ['Início', ''], ['Término', ''], ['Duração (h)', 'num'], ['Líq. (h)', 'num'],
      ['Expurgo (h)', 'num'], ['MW·h', 'num'], ['Sistema / Causa', ''], ['Ocorrência', '']
    ];
    const htr = document.createElement('tr');
    cols.forEach(([label, cls]) => {
      const th = document.createElement('th');
      if (cls) th.className = cls;
      th.textContent = label;
      htr.append(th);
    });
    headEl.replaceChildren(htr);

    const items = (latestData.catalog?.forced || []).filter((e) => {
      if (subVal && e.estado !== subVal) return false;
      if (clsVal && e.origem !== clsVal) return false;
      if (q) {
        const hay = `${e.usina} ${e.sigla} ${e.ug} ${e.estado} ${e.origem} ${e.numeroOns} ${e.sistema} ${e.causaRaiz} ${e.ocorrencia}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const totLiq = items.reduce((s, e) => s + (Number(e.liquidoHoras) || 0), 0);
    const totExp = items.reduce((s, e) => s + (Number(e.expurgoHoras) || 0), 0);
    if (countEl) {
      countEl.textContent = `Exibindo ${Math.min(items.length, 300)} de ${items.length} evento(s) SAGER (total no recorte: ${fmtInt(latestData.catalog?.forcedTotal || items.length)}) · Líquido: ${fmtNumber(totLiq)} h · Expurgo: ${fmtNumber(totExp)} h`;
    }

    if (!items.length) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = cols.length;
      td.textContent = 'Nenhum desligamento SAGER encontrado para os filtros selecionados.';
      tr.append(td);
      bodyEl.replaceChildren(tr);
      return;
    }

    const rows = items.slice(0, 300).map((e) => {
      const tr = document.createElement('tr');
      const stateCls = (e.estado === 'DAU' || e.estado === 'DEM' || e.estado === 'HEDF')
        ? 'state-badge-forced'
        : e.estado === 'DUR'
          ? 'state-badge-dur'
          : 'state-badge-dpr';
      const origCls = ['GIM', 'GIS', 'GMT', 'GRB'].includes(e.origem) ? 'franchise-ok' : 'franchise-no_limite';
      const sysLabel = e.sistema !== '—'
        ? `${e.sistema}${e.causaRaiz !== '—' ? ` · ${e.causaRaiz}` : ''}`
        : (e.causaRaiz !== '—' ? e.causaRaiz : '—');

      const cells = [
        { text: e.usina || e.sigla },
        { text: e.ug },
        { node: makeBadge(e.estado, stateCls) },
        { node: makeBadge(e.origem, origCls) },
        { text: e.numeroOns },
        { text: fmtIsoDateTime(e.inicio) },
        { text: fmtIsoDateTime(e.termino) },
        { text: fmtNumber(e.duracaoHoras), cls: 'num' },
        { text: fmtNumber(e.liquidoHoras), cls: 'num' },
        { text: fmtNumber(e.expurgoHoras), cls: 'num' },
        { text: fmtNumber(e.mwh, 1), cls: 'num' },
        { text: sysLabel, cls: 'desc-cell' },
        { text: e.ocorrencia, cls: 'desc-cell' }
      ];
      cells.forEach((c) => {
        const td = document.createElement('td');
        if (c.cls) td.className = c.cls;
        if (c.node) td.append(c.node);
        else td.textContent = String(c.text ?? '—');
        tr.append(td);
      });
      return tr;
    });
    bodyEl.replaceChildren(...rows);
    return;
  }

  // Aba Cronograma Programado
  const cols = [
    ['Usina', ''], ['UG', ''], ['Tipo', ''], ['Classif.', ''], ['Estágio', ''],
    ['Início', ''], ['Término', ''], ['Dias', 'num'], ['Desvio (d)', 'num'],
    ['Bruto (h)', 'num'], ['Expurgo (h)', 'num'], ['HDP Líq. (h)', 'num'], ['Destino ONS', ''], ['Descrição', '']
  ];
  const htr = document.createElement('tr');
  cols.forEach(([label, cls]) => {
    const th = document.createElement('th');
    if (cls) th.className = cls;
    th.textContent = label;
    htr.append(th);
  });
  headEl.replaceChildren(htr);

  const items = (latestData.catalog?.scheduled || []).filter((m) => {
    if (subVal && m.tipo_manut !== subVal) return false;
    if (clsVal && (m.classificador || 'SEM_CLASS') !== clsVal) return false;
    if (q) {
      const hay = `${m.usina} ${m.sigla_uhe} ${m.ug_str} ${m.tipo_manut} ${m.classificador} ${m.destino_ons} ${m.estagio} ${m.descricao_completa}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const totHdp = items.reduce((s, e) => s + (Number(e.indisponibilidade_horas) || 0), 0);
  const totExp = items.reduce((s, e) => s + (Number(e.expurgo_horas) || 0), 0);
  if (countEl) {
    countEl.textContent = `Exibindo ${Math.min(items.length, 300)} de ${items.length} intervenção(ões) programada(s) · HDP Líq.: ${fmtNumber(totHdp)} h · Expurgo ONS: ${fmtNumber(totExp)} h`;
  }

  if (!items.length) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = cols.length;
    td.textContent = 'Nenhuma intervenção programada encontrada para os filtros selecionados.';
    tr.append(td);
    bodyEl.replaceChildren(tr);
    return;
  }

  const rows = items.slice(0, 300).map((m) => {
    const tr = document.createElement('tr');
    const clsBadge = m.grupo_ons === '7.1.3.2' ? 'franchise-ok' : m.grupo_ons === '7.1.3.1' ? 'franchise-no_limite' : '';
    const dstBadge = (m.destino_ons === 'HRD' || m.destino_ons === 'HDCE') ? 'franchise-ok' : m.destino_ons === 'HDP' ? 'franchise-no_limite' : '';
    const dev = m.deviation_days;
    const devText = dev != null ? `${dev > 0 ? '+' : ''}${fmtNumber(dev, 1)}` : '—';

    const cells = [
      { text: m.usina || m.sigla_uhe || '—' },
      { text: m.ug_str || '—' },
      { text: m.tipo_manut || 'OUTROS' },
      { node: makeBadge(m.classificador || '—', clsBadge) },
      { text: m.estagio || '—' },
      { text: fmtIsoDay(m.data_inicio) },
      { text: fmtIsoDay(m.data_fim) },
      { text: m.duracao_dias != null ? fmtNumber(m.duracao_dias, 1) : '—', cls: 'num' },
      { text: devText, cls: 'num' },
      { text: fmtNumber(m.horas_brutas), cls: 'num' },
      { text: fmtNumber(m.expurgo_horas) + (m.expurgo_origem === 'CLASSIFICADOR_ONS' ? '*' : ''), cls: 'num' },
      { text: fmtNumber(m.indisponibilidade_horas), cls: 'num' },
      { node: makeBadge(m.destino_ons || '—', dstBadge) },
      { text: m.descricao_completa || m.descricao_breve || '—', cls: 'desc-cell' }
    ];
    cells.forEach((c) => {
      const td = document.createElement('td');
      if (c.cls) td.className = c.cls;
      if (c.node) td.append(c.node);
      else td.textContent = String(c.text ?? '—');
      tr.append(td);
    });
    return tr;
  });
  bodyEl.replaceChildren(...rows);
}

/** Renderiza a tabela de auditoria de franquias GIM / GMT / GIS. */
function renderFranchises(list) {
  setText('#availability-franchise-count', `${(list || []).length} registro(s)`);
  const tbody = document.querySelector('#availability-franchise-body');
  if (!tbody) return;
  if (!list || !list.length) {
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
    const statusLabel = item.status === 'NO_LIMITE'
      ? 'No limite'
      : item.status === 'EXCEDIDO'
        ? 'Excedido'
        : item.status === 'SEM_LIMITE'
          ? 'Expurgo 100%'
          : 'OK';
    const cols = [
      item.classificador,
      item.usina,
      item.numero_ug != null ? `UG${String(item.numero_ug).padStart(2, '0')}` : 'Usina',
      item.periodo_anos,
      fmtNumber(item.horas_realizadas_sager ?? 0),
      fmtNumber(item.horas_planejadas ?? 0),
      fmtNumber(item.horas_expurgo_declarado),
      isSemLimite ? 'Sem teto (100%)' : fmtNumber(item.limite_franquia_horas),
      isSemLimite ? '—' : fmtNumber(item.saldo_franquia_horas),
      isSemLimite ? '—' : fmtNumber(item.uso_franquia_pct, 2, '%'),
      item.status
    ];
    cols.forEach((val, idx) => {
      const td = document.createElement('td');
      if (idx === 10) {
        td.append(makeBadge(statusLabel, `franchise-${String(val).toLowerCase()}`));
      } else {
        td.textContent = String(val ?? '—');
      }
      tr.append(td);
    });
    return tr;
  });
  tbody.replaceChildren(...rows);
}

function buildQueryParams() {
  const params = new URLSearchParams();
  if (startYearSelect.value) params.set('startYear', startYearSelect.value);
  if (endYearSelect.value) params.set('endYear', endYearSelect.value);
  params.set('source', uiState.source);
  for (const c of poloFilter.values()) params.append('complex', c);
  for (const p of plantFilter.values()) params.append('plant', p);
  for (const u of unitFilter.values()) params.append('unit', u);
  if (typesInitialized) {
    params.set('typesFiltered', '1');
    for (const t of typeFilter.values()) params.append('type', t);
  }
  const q = searchInput.value.trim();
  if (q) params.set('search', q);
  return params;
}

async function loadAnalysis() {
  if (!schedulesPage.hidden) returnToAvailability();
  ++scheduleRequestId;
  const current = ++requestId;
  setBanner('');
  charts.showLoading();
  statusEl.textContent = 'Carregando análise de paradas...';

  try {
    const query = buildQueryParams();
    const data = await getJson(`/api/availability/analysis?${query}`);
    if (current !== requestId) return;
    latestData = data;
    syncFilterOptions(data.filters);
    renderKpis(data);
    charts.render(data);
    renderMatrix();
    syncCatalogFilters();
    renderCatalogTable();
    renderFranchises(data.auditoriaFranquias);
  } catch (error) {
    if (current === requestId) {
      charts.showError();
      setBanner(error.message || 'Não foi possível carregar a análise de paradas.');
      statusEl.textContent = error.message || 'Erro ao consultar dados.';
    }
  }
}

function bindSegmented(containerSel, attr, onSelect) {
  const container = document.querySelector(containerSel);
  if (!container) return;
  container.addEventListener('click', (event) => {
    const btn = event.target.closest(`button[${attr}]`);
    if (!btn) return;
    const val = btn.getAttribute(attr);
    container.querySelectorAll(`button[${attr}]`).forEach((b) => {
      const active = b === btn;
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-pressed', String(active));
    });
    onSelect(val);
  });
}

async function init() {
  charts = createStoppageCharts();

  // Inicializa filtros idênticos ao Cronograma de Manutenção
  poloFilter = createMultiSelectFilter(document.querySelector('#ap-polo-filter'), 'polo', () => {
    plantFilter.clear();
    unitFilter.clear();
    void loadAnalysis();
  });
  plantFilter = createMultiSelectFilter(document.querySelector('#ap-plant-filter'), 'plant', () => {
    unitFilter.clear();
    void loadAnalysis();
  });
  unitFilter = createMultiSelectFilter(document.querySelector('#ap-unit-filter'), 'unit', () => {
    void loadAnalysis();
  });
  typeFilter = createMultiSelectFilter(document.querySelector('#ap-type-filter'), 'type', () => {
    void loadAnalysis();
  }, { selectAll: true });

  // Ajusta o rótulo do filtro de tipo para refletir Programadas + Forçadas
  const typeLabelEl = document.querySelector('#ap-type-filter .gantt-filter-label');
  if (typeLabelEl) typeLabelEl.textContent = 'Tipo de parada';

  startYearSelect.add(new Option(String(currentYear), String(currentYear)));
  endYearSelect.add(new Option(String(currentYear), String(currentYear)));
  startYearSelect.value = String(currentYear);
  endYearSelect.value = String(currentYear);

  replaceLocalIcons();

  document.querySelector('#availability-schedules-back').addEventListener('click', returnToAvailability);
  document.querySelector('#availability-filters').addEventListener('submit', (e) => e.preventDefault());
  document.querySelector('#availability-refresh').addEventListener('click', () => void loadAnalysis());

  startYearSelect.addEventListener('change', () => {
    if (Number(startYearSelect.value) > Number(endYearSelect.value)) {
      endYearSelect.value = startYearSelect.value;
    }
    void loadAnalysis();
  });
  endYearSelect.addEventListener('change', () => {
    if (Number(endYearSelect.value) < Number(startYearSelect.value)) {
      startYearSelect.value = endYearSelect.value;
    }
    void loadAnalysis();
  });

  let searchTimer = null;
  searchInput.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => void loadAnalysis(), 260);
  });

  document.querySelector('#ap-clear-filters')?.addEventListener('click', () => {
    poloFilter.clear();
    plantFilter.clear();
    unitFilter.clear();
    if (latestData?.filters?.types) {
      typeFilter.render(
        latestData.filters.types.map((t) => ({ id: t.id, label: t.label })),
        latestData.filters.types.map((t) => t.id)
      );
    }
    startYearSelect.value = String(currentYear);
    endYearSelect.value = String(currentYear);
    searchInput.value = '';
    uiState.source = 'integrated';
    document.querySelectorAll('#ap-source-toggle [data-source]').forEach((b) => {
      const active = b.dataset.source === 'integrated';
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-pressed', String(active));
    });
    void loadAnalysis();
  });

  bindSegmented('#ap-source-toggle', 'data-source', (val) => {
    uiState.source = val;
    void loadAnalysis();
  });
  bindSegmented('#ap-monthly-mode', 'data-mode', (val) => charts.setMode('monthly', val));
  bindSegmented('#ap-waterfall-mode', 'data-mode', (val) => charts.setMode('waterfall', val));
  bindSegmented('#ap-plant-mode', 'data-mode', (val) => charts.setMode('plant', val));
  bindSegmented('#ap-emurg-mode', 'data-mode', (val) => charts.setMode('emurg', val));
  bindSegmented('#ap-adherence-mode', 'data-mode', (val) => charts.setMode('adherence', val));
  bindSegmented('#ap-profile-mode', 'data-mode', (val) => charts.setMode('profile', val));
  bindSegmented('#ap-matrix-layer', 'data-layer', (val) => {
    uiState.matrixLayer = val;
    renderMatrix();
  });
  bindSegmented('#ap-catalog-tab', 'data-tab', (val) => {
    uiState.catalogTab = val;
    syncCatalogFilters();
    renderCatalogTable();
  });

  document.querySelector('#catalog-filter-sub')?.addEventListener('change', renderCatalogTable);
  document.querySelector('#catalog-filter-cls')?.addEventListener('change', renderCatalogTable);
  let catTimer = null;
  document.querySelector('#catalog-search')?.addEventListener('input', () => {
    clearTimeout(catTimer);
    catTimer = setTimeout(renderCatalogTable, 150);
  });

  try {
    await Promise.all([initializeAuthenticatedPage(), loadAnalysis()]);
  } catch (error) {
    charts.showError();
    setBanner(error.message || 'Erro ao inicializar a página.');
  }
}

init();
