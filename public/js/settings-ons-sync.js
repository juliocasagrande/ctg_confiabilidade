import { getJson } from './api.js';
import { replaceLocalIcons } from './icons.js';
import { confirmAction } from './ui-feedback.mjs?v=20261204-9';

let pollTimer = null;
let pollingEnabled = false;
document.addEventListener('visibilitychange', () => {
  const el = root();
  if (!document.hidden && pollingEnabled && el && !el.hidden && el.offsetParent !== null) {
    void loadOnsSyncSettings(true);
  }
});

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function fmtDateTime(value) {
  if (!value || !Number.isFinite(Date.parse(value))) return '—';
  return new Intl.DateTimeFormat('pt-BR', {
    dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo'
  }).format(new Date(value));
}

function fmtInt(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n.toLocaleString('pt-BR') : '—';
}

function fmtHours(value) {
  const n = Number(value);
  return Number.isFinite(n) ? `${n.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} h` : '—';
}

function root() {
  return document.querySelector('#ons-sync-settings');
}

function render(payload) {
  const el = root();
  if (!el) return;
  const st = payload.status || {};
  const ds = payload.dataset || {};
  const sql = payload.sqlSummary || {};
  const running = st.status === 'running';
  const conc = ds.conciliacao_resumo
    ? `${ds.conciliacao_resumo.ok}/${ds.conciliacao_resumo.total} OK (${ds.conciliacao_resumo.mes})`
    : '—';
  const sqlBadge = st.writeSqlEnabled
    ? '<span class="status-pill active">Ativa (Parquets ONS → SQL Server)</span>'
    : '<span class="status-pill">Desabilitada (ONS_SYNC_WRITE_SQL=false)</span>';

  const paramInfo = sql.connected && sql.parametros
    ? `${fmtInt(sql.parametros.totalRows)} registros · ${fmtInt(sql.parametros.totalUgs)} UGs (${sql.parametros.minMes || '—'} a ${sql.parametros.maxMes || '—'})`
    : (sql.error || 'Indisponível');
  const taxasInfo = sql.connected && sql.taxas
    ? `${fmtInt(sql.taxas.totalRows)} registros · ${fmtInt(sql.taxas.totalPlants)} UHEs (${sql.taxas.minMes || '—'} a ${sql.taxas.maxMes || '—'})`
    : '—';
  const kpiInfo = sql.connected && sql.kpiOns
    ? `${fmtInt(sql.kpiOns.totalRows)} registros ONS · ${fmtInt(sql.kpiOns.totalPlants)} UHEs (${sql.kpiOns.minMes || '—'} a ${sql.kpiOns.maxMes || '—'})`
    : '—';
  const sagerInfo = sql.connected && sql.sagerFranquias
    ? `Até ${sql.sagerFranquias.maxData || '—'} · GIM: ${fmtHours(sql.sagerFranquias.gimHrd)} · GIS: ${fmtHours(sql.sagerFranquias.gisHrd)} · GMT: ${fmtHours(sql.sagerFranquias.gmtHrd)}`
    : '—';

  el.innerHTML = `
    <div class="configuration-heading"><i data-local-icon="refresh-cw"></i><h2>Sincronização Automática ONS / MME</h2></div>
    <p class="rbac-intro">Baixa os Parquets oficiais do ONS (AWS S3 Open Data), valida fechamento de horas e chaves (UHE/UG), recalcula indicadores de 60 meses + Projeção SIN 2028 e popula automaticamente as tabelas do SQL Server (<code>PERF_ONS_PARAMETROS</code>, <code>PERF_ONS_TAXAS</code>, <code>PERF_PROJECOES_TAXAS</code> e <code>PERF_KPI_PARAMETROS</code>).</p>
    <div class="uhe-toolbar" style="flex-wrap:wrap;gap:10px;margin-bottom:16px;">
      <button type="button" class="primary-button" id="ons-btn-sync" ${running ? 'disabled' : ''}>
        <i data-local-icon="refresh-cw"></i><span>${running ? 'Sincronizando...' : 'Baixar ONS e Sincronizar Banco'}</span>
      </button>
      <button type="button" class="secondary-button" id="ons-btn-recalc" ${running ? 'disabled' : ''}>
        <span>Revalidar Parquets Locais → Banco</span>
      </button>
      <button type="button" class="secondary-button" id="ons-btn-replace" ${running ? 'disabled' : ''} title="Limpa dbo.PERF_ONS_PARAMETROS e repopula integralmente a partir dos Parquets ONS validados">
        <span>Limpar e Recarregar Parâmetros SQL</span>
      </button>
      <button type="button" class="secondary-button" id="ons-btn-refresh">
        <span>Atualizar Status</span>
      </button>
    </div>
    <div class="uhe-table-wrap" style="margin-bottom:16px;">
      <table class="uhe-table">
        <tbody>
          <tr><th>Mês base ONS</th><td>${esc(ds.mes_base || '—')}</td><th>Conciliação ONS</th><td>${esc(conc)}</td></tr>
          <tr><th>Status do Job</th><td><span class="status-pill ${st.status === 'success' ? 'active' : ''}">${esc(st.status || 'idle')}</span></td><th>Agendador automático</th><td>${st.autoUpdateHours > 0 ? `A cada ${esc(st.autoUpdateHours)} h` : 'Desativado'}</td></tr>
          <tr><th>Última consulta ONS</th><td>${esc(fmtDateTime(st.lastCheckedAt))}</td><th>Última consolidação no banco</th><td>${esc(fmtDateTime(st.lastSuccessfulSyncAt))}</td></tr>
          <tr><th>UHEs CTG / SIN</th><td>${esc(ds.usinas ?? '—')} CTG · ${esc(ds.sin_usinas ?? '—')} SIN</td><th>Escrita em SQL Server</th><td>${sqlBadge}</td></tr>
          <tr><th><code>PERF_ONS_PARAMETROS</code></th><td colspan="3">${esc(paramInfo)}</td></tr>
          <tr><th><code>PERF_ONS_TAXAS</code></th><td colspan="3">${esc(taxasInfo)}</td></tr>
          <tr><th><code>PERF_KPI_PARAMETROS</code> (ONS)</th><td colspan="3">${esc(kpiInfo)}</td></tr>
          <tr><th>SAGER Franquias (GIM/GIS/GMT)</th><td colspan="3">${esc(sagerInfo)}</td></tr>
          <tr><th>Diretório Parquets</th><td colspan="3"><code>${esc(st.dataDir || '—')}</code></td></tr>
          ${st.error ? `<tr><th>Último erro</th><td colspan="3" style="color:#eb5757;">${esc(st.error)}</td></tr>` : ''}
        </tbody>
      </table>
    </div>
    <div>
      <h3 style="margin:0 0 8px;font-size:13px;">Logs da última execução</h3>
      <pre style="max-height:280px;overflow:auto;padding:12px;border-radius:8px;background:var(--color-surface-container-lowest);border:1px solid var(--color-outline-variant);font:11px/1.5 monospace;white-space:pre-wrap;">${esc((st.logs || []).join('\n') || 'Nenhuma execução manual registrada nesta sessão.')}</pre>
    </div>
  `;
  replaceLocalIcons(el);

  el.querySelector('#ons-btn-sync')?.addEventListener('click', () => void trigger('atualizar_ons'));
  el.querySelector('#ons-btn-recalc')?.addEventListener('click', () => void trigger('recalcular'));
  el.querySelector('#ons-btn-replace')?.addEventListener('click', async () => {
    const ok = await confirmAction({
      title: 'Recriar parâmetros ONS',
      message: 'Esta ação limpará dbo.PERF_ONS_PARAMETROS e repopulará a tabela integralmente a partir dos Parquets oficiais do ONS, atualizando também taxas e KPIs. Deseja continuar?',
      confirmLabel: 'Recriar parâmetros',
      variant: 'danger'
    });
    if (ok) void trigger('recriar_parametros_sql', { replaceParameters: true });
  });
  el.querySelector('#ons-btn-refresh')?.addEventListener('click', () => void loadOnsSyncSettings(true));

  clearTimeout(pollTimer);
  pollTimer = setTimeout(() => {
    if (document.hidden || el.hidden || el.offsetParent === null) return;
    void loadOnsSyncSettings(true);
  }, running ? 2500 : 60000);
}

export function stopOnsSyncPolling() {
  pollingEnabled = false;
  clearTimeout(pollTimer);
  pollTimer = null;
}

async function trigger(action, extra = {}) {
  const el = root();
  try {
    const response = await fetch('/api/settings/ons-sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ action, ...extra })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `Erro HTTP ${response.status}`);
    await loadOnsSyncSettings(true);
  } catch (error) {
    if (el) el.insertAdjacentHTML('afterbegin', `<p role="alert" style="color:#eb5757;">${esc(error.message)}</p>`);
  }
}

export async function loadOnsSyncSettings(isAdmin) {
  const el = root();
  if (!el) return;
  pollingEnabled = Boolean(isAdmin);
  if (!isAdmin) {
    el.textContent = 'Somente administradores podem gerenciar a sincronização ONS.';
    return;
  }
  try {
    const data = await getJson('/api/settings/ons-sync');
    render(data);
  } catch (error) {
    el.innerHTML = `<p role="alert">${esc(error.message)}</p>`;
  }
}
