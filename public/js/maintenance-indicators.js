import { initializeAuthenticatedPage } from './auth-session.js?v=20261230-eng-rbac';
import { fetchMaintenanceIndicators } from './api.js?v=20261216-mi-3';
import { createMultiSelectFilter } from './gantt-controls.mjs?v=20261208-5';
import { replaceLocalIcons } from './icons.js';
import { createToast } from './ui-feedback.mjs?v=20261210-1';

const showToast = createToast('#toast', 3400);

const state = {
  data: null,
  view: 'indicators',
  hoursMode: 'equipment',
  backlogStageFilter: 'pronto',
  backlogSearch: '',
  mppDialogType: ''
};

let requestSeq = 0;
let poloFilter;
let plantFilter;
const charts = new Map();

const ORDER_TYPE_COLORS = {
  corretiva_programada: '#f59721',
  preventiva: '#005bac',
  melhoria: '#3eb4e4',
  preditiva: '#6ebe44',
  corretiva_imediata: '#ec4023',
  administrativo: '#94a3b8'
};

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

function fmtInt(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n).toLocaleString('pt-BR') : '—';
}

function fmtDec(value, digits = 1) {
  const n = Number(value);
  return Number.isFinite(n)
    ? n.toLocaleString('pt-BR', { minimumFractionDigits: digits, maximumFractionDigits: digits })
    : '—';
}

function fmtPct(value, digits = 1) {
  const n = Number(value);
  return Number.isFinite(n)
    ? `${n.toLocaleString('pt-BR', { minimumFractionDigits: digits, maximumFractionDigits: digits })}%`
    : '—';
}

function fmtDatePtBr(iso) {
  if (!iso) return '—';
  const parts = String(iso).slice(0, 10).split('-');
  if (parts.length !== 3) return iso;
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

function getThemePalette() {
  const dark = document.documentElement.dataset.theme !== 'light';
  const style = getComputedStyle(document.documentElement);
  const v = (name, fallback) => style.getPropertyValue(name).trim() || fallback;
  return {
    dark,
    text: v('--color-on-surface', dark ? '#e6eef7' : '#0f2940'),
    muted: v('--color-on-surface-variant', dark ? '#9bb0c6' : '#52657a'),
    border: v('--color-outline-variant', dark ? '#20384e' : '#d5dfe8'),
    surface: v('--color-surface-container-low', dark ? '#0d1f30' : '#ffffff'),
    tooltipBg: dark ? '#0b1b2b' : '#ffffff',
    proactive: dark ? '#6ebe44' : '#5cb85c',
    corrective: '#f59721',
    progress: dark ? '#a78bfa' : '#8b5cf6',
    primary: v('--color-primary', '#3eb4e4'),
    deepBlue: '#005bac',
    danger: '#ec4023'
  };
}

async function waitForEcharts() {
  const deadline = Date.now() + 8000;
  while (!window.echarts && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 50));
  }
  if (!window.echarts) throw new Error('Biblioteca ECharts não carregada.');
}

function getChart(id) {
  const el = document.getElementById(id);
  if (!el || !window.echarts) return null;
  let instance = charts.get(id);
  if (!instance || instance.isDisposed()) {
    instance = window.echarts.init(el);
    charts.set(id, instance);
  }
  return instance;
}

function disposeCharts() {
  charts.forEach((chart) => {
    if (!chart.isDisposed()) chart.dispose();
  });
  charts.clear();
}

function setBanner(message = '') {
  const banner = document.getElementById('mi-banner');
  if (!banner) return;
  banner.textContent = message;
  banner.hidden = !message;
}

function setText(id, value) {
  const el = document.getElementById(id);
  if (el) el.textContent = value;
}

function setTone(id, tone) {
  const el = document.getElementById(id);
  if (!el) return;
  el.classList.remove('is-good', 'is-warn', 'is-bad');
  if (tone) el.classList.add(tone);
}

/** Renderiza um medidor semi-circular compacto em ECharts. */
function renderSemiGauge(domId, pctValue, color, palette) {
  const chart = getChart(domId);
  if (!chart) return;
  const val = Number.isFinite(Number(pctValue)) ? Number(pctValue) : 0;
  const clamped = Math.max(0, Math.min(100, val));
  const labelText = Number.isFinite(Number(pctValue)) ? fmtPct(val, 1) : '—';

  chart.setOption({
    animationDuration: 500,
    series: [{
      type: 'gauge',
      startAngle: 195,
      endAngle: -15,
      min: 0,
      max: 100,
      radius: '96%',
      center: ['50%', '66%'],
      progress: {
        show: true,
        width: 11,
        roundCap: true,
        itemStyle: { color }
      },
      axisLine: {
        roundCap: true,
        lineStyle: {
          width: 11,
          color: [[1, palette.dark ? 'rgba(255,255,255,0.1)' : 'rgba(15,41,64,0.1)']]
        }
      },
      pointer: { show: false },
      axisTick: { show: false },
      splitLine: { show: false },
      axisLabel: { show: false },
      detail: {
        valueAnimation: true,
        offsetCenter: [0, '-4%'],
        fontSize: 22,
        fontWeight: 700,
        fontFamily: '"Barlow Condensed", Inter, sans-serif',
        color: palette.text,
        formatter: () => labelText
      },
      data: [{ value: clamped }]
    }]
  }, true);
}

function renderPlantOptions(plants, selected) {
  const polos = poloFilter.values();
  const options = plants
    .filter((plant) => !polos.length || polos.includes(plant.complexName))
    .map((plant) => ({ id: plant.id, label: plant.shortName }));
  plantFilter.render(options, selected);
}

function renderFilters(filters) {
  const startYear = document.getElementById('mi-start-year');
  const endYear = document.getElementById('mi-end-year');
  const team = document.getElementById('mi-team');

  for (const [select, selected] of [[startYear, filters.startYear], [endYear, filters.endYear]]) {
    const years = filters.availableYears.map(String);
    if (select.options.length !== years.length || Array.from(select.options).some((option, idx) => option.value !== years[idx])) {
      select.replaceChildren(...years.map((year) => new Option(year, year)));
    }
    select.value = String(selected);
  }

  poloFilter.render(filters.complexes.map((name) => ({ id: name, label: name })), filters.selectedComplexes);
  renderPlantOptions(filters.plants, filters.plantIds);

  if (team.options.length === 1) {
    team.append(...filters.teams.map((name) => new Option(name, name)));
  }
  team.value = filters.team;

  setText('mi-last-update', fmtDatePtBr(filters.lastUpdate));
  setText('mi-mpp-period-chip', filters.startYear === filters.endYear
    ? `Ano ${filters.startYear}`
    : `${filters.startYear} a ${filters.endYear}`);
}

/** BLOCO 1: Hero de MPPs (MPP0 / MPP1 / MPP2). */
function renderMpps(mpps, palette) {
  const s = mpps?.summary || {};
  setText('mpp-total-programmed', fmtInt(s.programmed));
  setText('mpp-total-executed', fmtInt(s.executed));
  setText('mpp-total-progress', fmtInt(s.inProgress));
  setText('mpp-total-days', `${fmtDec(s.totalDays, 0)} dias`);
  setText('mpp-executed-days', `${fmtDec(s.executedDays, 0)} dias`);
  setText('mpp-pending-meta', `A executar: ${fmtInt(s.pending)}`);

  const dot = document.getElementById('mpp-progress-dot');
  if (dot) dot.classList.toggle('is-live', (s.inProgress || 0) > 0);

  renderSemiGauge('mi-mpp-gauge', s.executionRatePct, palette.proactive, palette);

  const barEl = document.getElementById('mpp-summary-bar');
  if (barEl) {
    const total = s.programmed || 0;
    const pExec = total ? (s.executed / total) * 100 : 0;
    const pProg = total ? (s.inProgress / total) * 100 : 0;
    const pPend = Math.max(0, 100 - pExec - pProg);
    barEl.innerHTML = `
      <span class="mi-bar-exec" style="width:${pExec.toFixed(1)}%" title="Executadas: ${fmtInt(s.executed)}"></span>
      <span class="mi-bar-prog" style="width:${pProg.toFixed(1)}%" title="Em andamento: ${fmtInt(s.inProgress)}"></span>
      <span class="mi-bar-pend" style="width:${pPend.toFixed(1)}%" title="A executar: ${fmtInt(s.pending)}"></span>
    `;
  }

  const footParts = [];
  if (s.usesBaseline) footParts.push('Referência: Baseline anual');
  if (s.rescheduled) footParts.push(`${fmtInt(s.rescheduled)} reprogramada(s)`);
  if (s.canceled) footParts.push(`${fmtInt(s.canceled)} cancelada(s) fora do total ativo`);
  if (!footParts.length) footParts.push('Todas as MPPs ativas do plano oficial de UGs contabilizadas.');
  setText('mpp-summary-foot', footParts.join(' · '));

  const grid = document.getElementById('mi-mpp-types-grid');
  if (grid) {
    grid.innerHTML = (mpps?.byType || []).map((t) => {
      const total = t.programmed || 0;
      const pExec = total ? (t.executed / total) * 100 : 0;
      const pProg = total ? (t.inProgress / total) * 100 : 0;
      const pPend = total ? Math.max(0, 100 - pExec - pProg) : 0;
      return `
        <button type="button" class="mi-mpp-type-card" data-open-mpp-type="${escapeHtml(t.type)}" title="Clique para ver a lista de ${escapeHtml(t.type)}">
          <div>
            <div class="mi-mpp-type-head">
              <span class="mi-mpp-type-badge">${escapeHtml(t.type)}</span>
              <span class="mi-mpp-type-pct">${fmtPct(t.executionRatePct, 1)}</span>
            </div>
            <div class="mi-mpp-type-sub">${escapeHtml(t.label)}</div>
          </div>
          <div class="mi-mpp-type-nums">
            <div class="mi-mpp-mini">
              <span>Prog.</span>
              <strong>${fmtInt(t.programmed)}</strong>
            </div>
            <div class="mi-mpp-mini is-executed">
              <span>Exec.</span>
              <strong>${fmtInt(t.executed)}</strong>
            </div>
            <div class="mi-mpp-mini is-progress">
              <span>Andam.</span>
              <strong>${fmtInt(t.inProgress)}</strong>
            </div>
          </div>
          <div class="mi-mpp-type-bar">
            <span class="mi-bar-exec" style="width:${pExec.toFixed(1)}%"></span>
            <span class="mi-bar-prog" style="width:${pProg.toFixed(1)}%"></span>
            <span class="mi-bar-pend" style="width:${pPend.toFixed(1)}%"></span>
          </div>
          <div class="mi-mpp-type-foot">
            <span>A executar: ${fmtInt(t.pending)}</span>
            <span>${fmtDec(t.totalDays, 0)} dias</span>
          </div>
        </button>
      `;
    }).join('');
  }
}

/** BLOCO 2: Índice de Manutenção (Proativas vs Corretivas). */
function renderMaintenanceIndex(idx) {
  if (!idx) return;
  setText('mi-index-hours-total', `${fmtDec(idx.totalMaintenanceHours, 1)} h em manutenção`);
  setText('mi-proactive-pct', fmtPct(idx.proactivePct, 1));
  setText('mi-corrective-pct', fmtPct(idx.correctivePct, 1));

  const proW = Number.isFinite(idx.proactivePct) ? Math.max(0, Math.min(100, idx.proactivePct)) : 0;
  const corW = Number.isFinite(idx.correctivePct) ? Math.max(0, Math.min(100, idx.correctivePct)) : 0;
  const proBar = document.getElementById('mi-bar-proactive');
  const corBar = document.getElementById('mi-bar-corrective');
  if (proBar) proBar.style.width = `${proW}%`;
  if (corBar) corBar.style.width = `${corW}%`;

  const grid = document.getElementById('mi-breakdown-grid');
  if (grid) {
    grid.innerHTML = (idx.breakdown || []).map((item) => `
      <div class="mi-breakdown-item ${item.group === 'proactive' ? 'is-proactive' : 'is-corrective'}">
        <span>${escapeHtml(item.label)}</span>
        <strong>${fmtPct(item.pct, 1)}</strong>
        <small>${fmtDec(item.hours, 1)} h</small>
      </div>
    `).join('');
  }
}

/** BLOCO 3: Auxiliares, Gatekeeper/PPMC, Encerramento, Ordens por Tipo e Horas. */
function renderExecutionAndWorkflow(wf, palette) {
  if (!wf) return;

  // Auxiliares
  const aux = wf.auxiliariesPlan || {};
  setText('mi-aux-orders', `${fmtInt(aux.orderCount)} ordens HPPA`);
  setText('mi-aux-planned', `${fmtDec(aux.plannedHours, 1)} h`);
  setText('mi-aux-executed', `${fmtDec(aux.executedHours, 1)} h`);
  renderSemiGauge('mi-aux-gauge', aux.executionRatePct, palette.proactive, palette);
  const maxAux = Math.max(aux.plannedHours || 0, aux.executedHours || 0, 1);
  const auxPlanBar = document.getElementById('mi-aux-bar-planned');
  const auxExecBar = document.getElementById('mi-aux-bar-executed');
  if (auxPlanBar) auxPlanBar.style.width = `${Math.min(100, ((aux.plannedHours || 0) / maxAux) * 100)}%`;
  if (auxExecBar) auxExecBar.style.width = `${Math.min(100, ((aux.executedHours || 0) / maxAux) * 100)}%`;

  // Gatekeeper & PPMC
  const gk = wf.gatekeeper || {};
  setText('mi-gk-pct', fmtPct(gk.ratePct, 1));
  setText('mi-gk-detail', `${fmtInt(gk.treatedNotes)} tratadas de ${fmtInt(gk.totalNotes)} emitidas`);
  const gkBar = document.getElementById('mi-gk-bar');
  if (gkBar) gkBar.style.width = `${Math.min(100, gk.ratePct || 0)}%`;
  const gkPend = document.getElementById('mi-gk-pending');
  if (gkPend) {
    gkPend.hidden = !(gk.pendingNotes > 0);
    gkPend.textContent = `${fmtInt(gk.pendingNotes)} pendentes (MSPN)`;
  }

  const ppmc = wf.ppmc || {};
  setText('mi-ppmc-pct', fmtPct(ppmc.ratePct, 1));
  setText('mi-ppmc-detail', `${fmtInt(ppmc.notesWithOrder)} com ordem de ${fmtInt(ppmc.eligibleNotes)} elegíveis`);
  const ppmcBar = document.getElementById('mi-ppmc-bar');
  if (ppmcBar) ppmcBar.style.width = `${Math.min(100, ppmc.ratePct || 0)}%`;

  // Encerramento & Horas
  const cls = wf.orderClosure || {};
  setText('mi-closure-pct', fmtPct(cls.ratePct, 1));
  setText('mi-closure-detail', `${fmtInt(cls.closedCount)} encerradas / ${fmtInt(cls.issuedCount)} emitidas (${fmtInt(cls.openCount)} abertas)`);
  const clsBar = document.getElementById('mi-closure-bar');
  if (clsBar) clsBar.style.width = `${Math.min(100, cls.ratePct || 0)}%`;

  const th = wf.totalHours || {};
  setText('mi-total-hours', `${fmtDec(th.total, 1)} h`);
  setText('mi-hours-maint-pct', fmtPct(th.maintenancePct, 1));
  setText('mi-hours-admin-pct', fmtPct(th.adminPct, 1));

  // Donut: Ordens por Tipo
  setText('mi-orders-type-total', `${fmtInt(cls.issuedCount)} ordens`);
  const typeChart = getChart('mi-orders-type-chart');
  if (typeChart) {
    const items = (wf.ordersByType || []).map((item) => ({
      name: item.label,
      value: item.count,
      itemStyle: { color: ORDER_TYPE_COLORS[item.key] || palette.primary }
    }));
    typeChart.setOption({
      tooltip: {
        trigger: 'item',
        backgroundColor: palette.tooltipBg,
        borderColor: palette.border,
        textStyle: { color: palette.text, fontSize: 12 },
        formatter: (p) => `<b>${escapeHtml(p.name)}</b><br/>${fmtInt(p.value)} ordens (${fmtDec(p.percent, 1)}%)`
      },
      legend: {
        orient: 'vertical',
        left: 6,
        top: 'middle',
        itemWidth: 10,
        itemHeight: 10,
        textStyle: { color: palette.muted, fontSize: 11.5 }
      },
      series: [{
        name: 'Ordens por Tipo',
        type: 'pie',
        radius: ['48%', '76%'],
        center: ['66%', '50%'],
        avoidLabelOverlap: true,
        itemStyle: { borderRadius: 5, borderColor: palette.surface, borderWidth: 2 },
        label: {
          show: true,
          color: palette.text,
          fontSize: 11,
          formatter: (p) => (p.percent >= 5 ? `${fmtInt(p.value)} (${fmtDec(p.percent, 1)}%)` : '')
        },
        data: items
      }]
    }, true);
  }

  renderHoursChart(wf, palette);
}

/** Gráfico alternável: Horas por Equipamento vs Evolução Mensal. */
function renderHoursChart(wf, palette) {
  const chart = getChart('mi-hours-chart');
  if (!chart) return;
  const titleEl = document.getElementById('mi-hours-panel-title');

  if (state.hoursMode === 'monthly') {
    if (titleEl) titleEl.textContent = 'Evolução Mensal de Horas Apontadas (h)';
    const months = wf.monthlyHours || [];
    chart.setOption({
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        backgroundColor: palette.tooltipBg,
        borderColor: palette.border,
        textStyle: { color: palette.text, fontSize: 12 }
      },
      legend: {
        top: 0,
        right: 4,
        itemWidth: 10,
        itemHeight: 10,
        textStyle: { color: palette.muted, fontSize: 11 }
      },
      grid: { left: 48, right: 14, top: 30, bottom: 26 },
      xAxis: {
        type: 'category',
        data: months.map((m) => m.label),
        axisLabel: { color: palette.muted, fontSize: 11 },
        axisLine: { lineStyle: { color: palette.border } }
      },
      yAxis: {
        type: 'value',
        axisLabel: { color: palette.muted, fontSize: 11, formatter: (v) => (v >= 1000 ? `${(v / 1000).toFixed(0)}k` : v) },
        splitLine: { lineStyle: { color: palette.border, type: 'dashed', opacity: 0.5 } }
      },
      series: [
        { name: 'Proativas', type: 'bar', stack: 'h', itemStyle: { color: palette.proactive }, data: months.map((m) => m.proactiveHours) },
        { name: 'Corretivas', type: 'bar', stack: 'h', itemStyle: { color: palette.corrective }, data: months.map((m) => m.correctiveHours) },
        { name: 'Administrativo', type: 'bar', stack: 'h', itemStyle: { color: '#94a3b8', borderRadius: [4, 4, 0, 0] }, data: months.map((m) => m.adminHours) }
      ]
    }, true);
    return;
  }

  if (titleEl) titleEl.textContent = 'Horas Apontadas por Equipamento';
  const rows = [...(wf.hoursByEquipment || [])].reverse();
  const barColors = ['#f5c78e', '#e59a47', '#b86818', '#783f04'];
  chart.setOption({
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      backgroundColor: palette.tooltipBg,
      borderColor: palette.border,
      textStyle: { color: palette.text, fontSize: 12 },
      formatter: (params) => {
        const p = params[0];
        const row = rows[p.dataIndex];
        return `<b>${escapeHtml(row.label)}</b><br/>${fmtDec(row.hours, 1)} h (${fmtPct(row.pct, 1)})`;
      }
    },
    grid: { left: 105, right: 64, top: 10, bottom: 20 },
    xAxis: {
      type: 'value',
      axisLabel: { color: palette.muted, fontSize: 11, formatter: (v) => (v >= 1000 ? `${(v / 1000).toFixed(0)}k` : v) },
      splitLine: { lineStyle: { color: palette.border, type: 'dashed', opacity: 0.5 } }
    },
    yAxis: {
      type: 'category',
      data: rows.map((r) => r.label),
      axisLabel: { color: palette.text, fontSize: 11.5 },
      axisLine: { lineStyle: { color: palette.border } }
    },
    series: [{
      type: 'bar',
      barMaxWidth: 28,
      data: rows.map((r, i) => ({
        value: r.hours,
        itemStyle: { color: barColors[i % barColors.length], borderRadius: [0, 6, 6, 0] }
      })),
      label: {
        show: true,
        position: 'right',
        color: palette.text,
        fontSize: 11,
        fontWeight: 600,
        formatter: (p) => (p.value >= 1000 ? `${fmtDec(p.value / 1000, 1)}k h` : `${fmtDec(p.value, 0)} h`)
      }
    }]
  }, true);
}

/** BLOCO 4: Gestão de Backlog (KPIs, 3 gráficos e tabela). */
function renderBacklog(bl, palette) {
  if (!bl) return;
  const s = bl.summary || {};

  setText('kpi-bl-weeks', s.readyWeeks != null ? `${fmtDec(s.readyWeeks, 1)} sem.` : '—');
  if (s.readyWeeks != null) {
    const tone = s.readyWeeks >= s.benchmarkMinWeeks && s.readyWeeks <= s.benchmarkMaxWeeks
      ? 'is-good'
      : (s.readyWeeks > s.benchmarkMaxWeeks ? 'is-bad' : 'is-warn');
    setTone('kpi-bl-weeks', tone);
  } else {
    setTone('kpi-bl-weeks', '');
  }
  setText('kpi-bl-weeks-sub', `Carteira total: ${s.totalWeeks != null ? `${fmtDec(s.totalWeeks, 1)} sem.` : '—'}`);

  setText('kpi-bl-ready-hours', `${fmtDec(s.readyHours, 1)} h`);
  setText('kpi-bl-total-hours', `Total aberto: ${fmtDec(s.totalPlannedHours, 1)} h (${fmtInt(s.totalOrders)} ordens)`);

  setText('kpi-bl-capacity', `${fmtDec(s.weeklyCapacityHours, 1)} h/sem`);
  setText('kpi-bl-headcount', `Ritmo equiv. a ~${fmtInt(s.estimatedHeadcount)} profissionais (30 h/sem)`);

  setText('kpi-bl-over120', fmtPct(s.over120DaysPct, 1));
  setTone('kpi-bl-over120', s.over120DaysPct == null ? '' : (s.over120DaysPct <= 25 ? 'is-good' : (s.over120DaysPct <= 50 ? 'is-warn' : 'is-bad')));
  setText('kpi-bl-avg-age', `${fmtInt(s.over120DaysCount)} ordens > 120d · média ${fmtInt(s.avgAgeDays)} dias`);

  // Gráfico 4.1: Quantidade por Estágio
  const stageChart = getChart('mi-bl-stage-chart');
  if (stageChart) {
    const stages = bl.byStage || [];
    const stageColors = ['#7dd3fc', '#0284c7', '#0f3d6e'];
    stageChart.setOption({
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        backgroundColor: palette.tooltipBg,
        borderColor: palette.border,
        textStyle: { color: palette.text, fontSize: 12 },
        formatter: (params) => {
          const p = params[0];
          const st = stages[p.dataIndex];
          return `<b>${escapeHtml(st.label)}</b><br/>Ordens: <b>${fmtInt(st.orders)}</b><br/>H/H Planejado: <b>${fmtDec(st.hours, 1)} h</b>`;
        }
      },
      grid: { left: 12, right: 12, top: 26, bottom: 38 },
      xAxis: {
        type: 'category',
        data: stages.map((st) => st.label.replace('Backlog ', '')),
        axisLabel: { color: palette.text, fontSize: 11, interval: 0 },
        axisLine: { lineStyle: { color: palette.border } }
      },
      yAxis: {
        type: 'value',
        show: false,
        splitLine: { show: false }
      },
      series: [{
        type: 'bar',
        barMaxWidth: 52,
        data: stages.map((st, i) => ({
          value: st.orders,
          itemStyle: { color: stageColors[i % stageColors.length], borderRadius: [6, 6, 0, 0] }
        })),
        label: {
          show: true,
          position: 'top',
          color: palette.text,
          fontSize: 12,
          fontWeight: 700,
          formatter: (p) => fmtInt(p.value)
        }
      }]
    }, true);
  }

  // Gráfico 4.2: Backlog Mensal Acumulado em Semanas
  const monthlyChart = getChart('mi-bl-monthly-chart');
  if (monthlyChart) {
    const trend = bl.monthlyTrend || [];
    const segmentLabel = {
      show: true,
      position: 'inside',
      color: '#0f2940',
      fontSize: 11,
      fontWeight: 700,
      formatter: ({ value }) => (value > 0 ? fmtDec(value) : '')
    };
    monthlyChart.setOption({
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        backgroundColor: palette.tooltipBg,
        borderColor: palette.border,
        textStyle: { color: palette.text, fontSize: 12 }
      },
      legend: {
        top: 0,
        right: 6,
        itemWidth: 10,
        itemHeight: 10,
        textStyle: { color: palette.muted, fontSize: 11 }
      },
      grid: { left: 42, right: 16, top: 30, bottom: 26 },
      xAxis: {
        type: 'category',
        data: trend.map((m) => m.label),
        axisLabel: { color: palette.muted, fontSize: 11 },
        axisLine: { lineStyle: { color: palette.border } }
      },
      yAxis: {
        type: 'value',
        name: 'Semanas',
        nameTextStyle: { color: palette.muted, fontSize: 10.5 },
        axisLabel: { color: palette.muted, fontSize: 11 },
        splitLine: { show: false }
      },
      series: [
        {
          name: 'Corretiva',
          type: 'bar',
          stack: 'weeks',
          label: segmentLabel,
          itemStyle: { color: palette.corrective },
          data: trend.map((m) => m.correctiveWeeks),
          markArea: {
            silent: true,
            itemStyle: { color: palette.dark ? 'rgba(110,190,68,0.12)' : 'rgba(92,184,92,0.14)' },
            data: [[{ yAxis: 6 }, { yAxis: 8 }]]
          }
        },
        {
          name: 'Proativa',
          type: 'bar',
          stack: 'weeks',
          label: segmentLabel,
          itemStyle: { color: palette.proactive, borderRadius: [4, 4, 0, 0] },
          data: trend.map((m) => m.proactiveWeeks)
        }
      ]
    }, true);
  }

  // Gráfico 4.3: Aging
  const agingChart = getChart('mi-bl-aging-chart');
  if (agingChart) {
    const buckets = [...(bl.byAging || [])].reverse();
    const agingPalette = ['#783f04', '#b45309', '#d97706', '#f59e0b', '#fbbf24', '#fde68a'];
    agingChart.setOption({
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        backgroundColor: palette.tooltipBg,
        borderColor: palette.border,
        textStyle: { color: palette.text, fontSize: 12 },
        formatter: (params) => {
          const p = params[0];
          const b = buckets[p.dataIndex];
          return `<b>${escapeHtml(b.label)}</b><br/>Ordens: <b>${fmtInt(b.orders)}</b><br/>H/H Planejado: <b>${fmtDec(b.hours, 1)} h</b>`;
        }
      },
      grid: { left: 112, right: 48, top: 10, bottom: 20 },
      xAxis: {
        type: 'value',
        axisLabel: { color: palette.muted, fontSize: 11 },
        splitLine: { show: false }
      },
      yAxis: {
        type: 'category',
        data: buckets.map((b) => b.label),
        axisLabel: { color: palette.text, fontSize: 11 },
        axisLine: { lineStyle: { color: palette.border } }
      },
      series: [{
        type: 'bar',
        barMaxWidth: 24,
        data: buckets.map((b, i) => ({
          value: b.orders,
          itemStyle: { color: agingPalette[i % agingPalette.length], borderRadius: [0, 5, 5, 0] }
        })),
        label: {
          show: true,
          position: 'right',
          color: palette.text,
          fontSize: 11,
          fontWeight: 600,
          formatter: (p) => fmtInt(p.value)
        }
      }]
    }, true);
  }

  renderBacklogTable();
}

function getFilteredBacklogOrders() {
  const all = state.data?.backlog?.ordersTable || [];
  const q = state.backlogSearch.trim().toLowerCase();
  return all.filter((row) => {
    if (state.backlogStageFilter && row.stage !== state.backlogStageFilter) return false;
    if (q) {
      const hay = `${row.ordem} ${row.descricao} ${row.plantName} ${row.categoria} ${row.equipe}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function renderBacklogTable() {
  const tbody = document.getElementById('mi-bl-tbody');
  if (!tbody) return;
  const rows = getFilteredBacklogOrders();
  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="6" class="mi-empty-cell">Nenhuma ordem encontrada para este recorte.</td></tr>';
    return;
  }
  tbody.innerHTML = rows.slice(0, 60).map((r) => `
    <tr>
      <td><strong>${escapeHtml(r.ordem)}</strong></td>
      <td>${escapeHtml(r.plantAcronym || r.plantName)}</td>
      <td class="mi-desc-cell" title="${escapeHtml(r.descricao)}">${escapeHtml(r.descricao)}</td>
      <td><span class="mi-badge ${r.grupo === 'Corretiva' ? 'is-corrective' : 'is-proactive'}">${escapeHtml(r.grupo)}</span></td>
      <td class="num">${fmtDec(r.horasPlanejadas, 1)} h</td>
      <td class="num">${fmtInt(r.ageDays)} d</td>
    </tr>
  `).join('');
}

/** BLOCO 5: Comparativo Multi-UHE. */
function renderFleetComparison(plants) {
  const section = document.getElementById('mi-fleet-section');
  const tbody = document.getElementById('mi-fleet-tbody');
  if (!section || !tbody) return;
  const rows = plants || [];
  section.hidden = rows.length <= 1;
  if (rows.length <= 1) return;

  setText('mi-fleet-count', `${rows.length} usinas`);
  tbody.innerHTML = rows.map((p) => `
    <tr data-select-plant="${p.plantId}" title="Clique para filtrar por ${escapeHtml(p.shortName)}">
      <td><strong>${escapeHtml(p.shortName)}</strong></td>
      <td>${escapeHtml(p.complexName || '—')}</td>
      <td class="num">${fmtInt(p.mppExecuted)} / ${fmtInt(p.mppProgrammed)} ${p.mppPct != null ? `<small>(${fmtPct(p.mppPct, 0)})</small>` : ''}</td>
      <td class="num">${p.mppInProgress > 0 ? `<span class="mi-badge is-progress">${fmtInt(p.mppInProgress)}</span>` : '0'}</td>
      <td class="num">${fmtPct(p.proactivePct, 1)}</td>
      <td class="num">${fmtPct(p.closurePct, 1)}</td>
      <td class="num">${fmtPct(p.gatekeeperPct, 1)}</td>
      <td class="num">${fmtDec(p.totalHours, 1)} h</td>
      <td class="num">${fmtInt(p.backlogOrders)} <small>(${fmtDec(p.backlogHours, 0)} h)</small></td>
    </tr>
  `).join('');
}

/** Renderiza tabela do modal de MPPs. */
function renderMppDialogTable() {
  const tbody = document.getElementById('mi-mpp-dialog-tbody');
  if (!tbody) return;
  const items = (state.data?.mpps?.items || [])
    .filter((i) => !state.mppDialogType || i.type === state.mppDialogType);

  if (!items.length) {
    tbody.innerHTML = '<tr><td colspan="8" class="mi-empty-cell">Nenhuma MPP encontrada para o filtro selecionado.</td></tr>';
    return;
  }

  const badgeClass = (status) => {
    const s = String(status || '').toLowerCase();
    if (s === 'executado') return 'is-executed';
    if (s.includes('andamento')) return 'is-progress';
    if (s.includes('reprog')) return 'is-corrective';
    return 'is-planned';
  };

  tbody.innerHTML = items.map((i) => {
    const baseTip = i.baselineStart && (i.baselineStart !== i.start || i.baselineEnd !== i.end)
      ? ` title="Baseline: ${fmtDatePtBr(i.baselineStart)} – ${fmtDatePtBr(i.baselineEnd)}"`
      : '';
    return `
    <tr>
      <td><strong>${escapeHtml(i.plantName)}</strong></td>
      <td>${escapeHtml(i.unitName)}</td>
      <td><span class="mi-mpp-type-badge">${escapeHtml(i.type)}</span></td>
      <td>${escapeHtml(i.description)}</td>
      <td${baseTip}>${fmtDatePtBr(i.start)}</td>
      <td${baseTip}>${fmtDatePtBr(i.end)}</td>
      <td class="num">${fmtDec(i.durationDays, 1)}</td>
      <td><span class="mi-badge ${badgeClass(i.status)}">${escapeHtml(i.status)}</span></td>
    </tr>
  `;
  }).join('');
}

function openMppDialog(mppType = '') {
  state.mppDialogType = mppType;
  const dialog = document.getElementById('mi-mpp-dialog');
  if (!dialog) return;
  document.querySelectorAll('#mi-mpp-dialog-filter [data-mpp-type]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.mppType === mppType);
  });
  renderMppDialogTable();
  dialog.showModal();
}

function openBacklogDialog() {
  const dialog = document.getElementById('mi-bl-dialog');
  const tbody = document.getElementById('mi-bl-dialog-tbody');
  if (!dialog || !tbody) return;
  const rows = getFilteredBacklogOrders();
  const stageLabel = { pronto: 'Pronta (EXEC)', planejado: 'Planejada (PROG/RPRG)', planejavel: 'Planejável (PLAN)' };
  tbody.innerHTML = rows.length
    ? rows.map((r) => `
      <tr>
        <td><strong>${escapeHtml(r.ordem)}</strong></td>
        <td>${escapeHtml(r.plantName)}</td>
        <td>${escapeHtml(r.descricao)}</td>
        <td>${escapeHtml(r.tipo)}</td>
        <td>${escapeHtml(r.categoria)}</td>
        <td>${escapeHtml(r.equipe)}</td>
        <td>${escapeHtml(stageLabel[r.stage] || r.statusUsuario)}</td>
        <td class="num">${fmtDec(r.horasPlanejadas, 1)} h</td>
        <td>${fmtDatePtBr(r.dataCriacao)}</td>
        <td class="num">${fmtInt(r.ageDays)}</td>
      </tr>
    `).join('')
    : '<tr><td colspan="10" class="mi-empty-cell">Nenhuma ordem encontrada.</td></tr>';
  dialog.showModal();
}

function renderActivePanel() {
  const { data } = state;
  if (!data) return;
  const palette = getThemePalette();

  if (state.view === 'backlog') {
    renderBacklog(data.backlog, palette);
  } else {
    renderMpps(data.mpps, palette);
    renderMaintenanceIndex(data.maintenanceIndex);
    renderExecutionAndWorkflow(data.executionAndWorkflow, palette);
    renderFleetComparison(data.plantComparison);
  }
  requestAnimationFrame(resizeVisibleCharts);
}

function resizeVisibleCharts() {
  charts.forEach((chart) => {
    if (!chart.isDisposed() && chart.getDom().clientWidth) chart.resize();
  });
}

async function loadIndicators({ notify = false } = {}) {
  const seq = ++requestSeq;
  const refreshBtn = document.getElementById('mi-refresh');
  if (refreshBtn) refreshBtn.style.animation = 'spin .7s linear infinite';
  setBanner('');

  try {
    const data = await fetchMaintenanceIndicators({
      startYear: document.getElementById('mi-start-year').value,
      endYear: document.getElementById('mi-end-year').value,
      complex: poloFilter.values(),
      plant: plantFilter.values(),
      team: document.getElementById('mi-team').value
    });
    if (seq !== requestSeq) return;
    state.data = data;
    renderFilters(data.filters);
    renderActivePanel();
    if (notify) {
      showToast(
        state.view === 'backlog' ? 'Backlog de manutenção atualizado.' : 'Indicadores de manutenção atualizados.',
        'success'
      );
    }
  } catch (error) {
    if (seq !== requestSeq) return;
    const fallbackError = state.view === 'backlog'
      ? 'Não foi possível carregar o backlog de manutenção.'
      : 'Não foi possível carregar os indicadores de manutenção.';
    setBanner(error.message || fallbackError);
    showToast(error.message || 'Erro ao carregar dados.', 'error');
  } finally {
    if (seq === requestSeq && refreshBtn) refreshBtn.style.animation = '';
  }
}

function bindEvents() {
  const startYear = document.getElementById('mi-start-year');
  const endYear = document.getElementById('mi-end-year');
  const team = document.getElementById('mi-team');

  startYear.addEventListener('change', () => {
    if (Number(startYear.value) > Number(endYear.value)) endYear.value = startYear.value;
    void loadIndicators();
  });

  endYear.addEventListener('change', () => {
    if (Number(endYear.value) < Number(startYear.value)) startYear.value = endYear.value;
    void loadIndicators();
  });

  poloFilter = createMultiSelectFilter(document.getElementById('mi-complex'), 'polo', () => {
    renderPlantOptions(state.data.filters.plants);
    void loadIndicators();
  });
  plantFilter = createMultiSelectFilter(document.getElementById('mi-plant'), 'plant', () => {
    void loadIndicators();
  });

  team.addEventListener('change', () => { void loadIndicators(); });

  document.getElementById('mi-clear')?.addEventListener('click', () => {
    poloFilter.clear();
    plantFilter.clear();
    if (state.data) {
      const { currentYear, plants } = state.data.filters;
      startYear.value = endYear.value = String(currentYear);
      renderPlantOptions(plants);
    }
    team.value = '';
    void loadIndicators();
  });

  document.getElementById('mi-refresh')?.addEventListener('click', () => {
    void loadIndicators({ notify: true });
  });

  document.getElementById('mi-open-mpp-modal')?.addEventListener('click', () => openMppDialog(''));

  document.getElementById('mi-mpp-types-grid')?.addEventListener('click', (e) => {
    const card = e.target.closest('[data-open-mpp-type]');
    if (card) openMppDialog(card.dataset.openMppType || '');
  });

  document.getElementById('mi-mpp-dialog-filter')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-mpp-type]');
    if (!btn) return;
    state.mppDialogType = btn.dataset.mppType || '';
    document.querySelectorAll('#mi-mpp-dialog-filter [data-mpp-type]').forEach((b) => {
      b.classList.toggle('is-active', b === btn);
    });
    renderMppDialogTable();
  });

  document.getElementById('mi-hours-mode-toggle')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-hours-mode]');
    if (!btn) return;
    const mode = btn.dataset.hoursMode;
    if (mode === state.hoursMode) return;
    state.hoursMode = mode;
    document.querySelectorAll('#mi-hours-mode-toggle [data-hours-mode]').forEach((b) => {
      const active = b === btn;
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-pressed', String(active));
    });
    if (state.data) renderHoursChart(state.data.executionAndWorkflow, getThemePalette());
  });

  document.getElementById('mi-bl-stage-filter')?.addEventListener('change', (e) => {
    state.backlogStageFilter = e.target.value;
    renderBacklogTable();
  });

  document.getElementById('mi-bl-search')?.addEventListener('input', (e) => {
    state.backlogSearch = e.target.value;
    renderBacklogTable();
  });

  document.getElementById('mi-bl-expand')?.addEventListener('click', openBacklogDialog);

  document.getElementById('mi-fleet-tbody')?.addEventListener('click', (e) => {
    const row = e.target.closest('[data-select-plant]');
    if (!row) return;
    renderPlantOptions(state.data.filters.plants, [row.dataset.selectPlant]);
    void loadIndicators();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });

  document.querySelectorAll('dialog.mi-dialog').forEach((dlg) => {
    dlg.querySelector('[data-close-dialog]')?.addEventListener('click', () => dlg.close());
    dlg.addEventListener('click', (e) => {
      if (e.target === dlg) dlg.close();
    });
  });

  window.addEventListener('themechange', () => {
    disposeCharts();
    renderActivePanel();
  });

  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(resizeVisibleCharts, 100);
  });
}

async function init() {
  try {
    state.view = document.getElementById('mi-page')?.dataset.miView
      || (document.getElementById('mi-backlog-panel') ? 'backlog' : 'indicators');
    await initializeAuthenticatedPage();
    replaceLocalIcons(document);
    await waitForEcharts();
    bindEvents();
    await loadIndicators();
  } catch (error) {
    if (!String(error?.message || '').includes('Sessão')) {
      setBanner(error.message || 'Erro ao inicializar a página.');
    }
  }
}

void init();
