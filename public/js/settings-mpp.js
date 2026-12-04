import { getJson } from './api.js';
import { replaceLocalIcons } from './icons.js';

let mppData = null;
let selectedPlantForFactors = '';
let selectedPlantForCustom = '';
let toastFn = () => {};

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function fmtDate(iso) {
  if (!iso) return '—';
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso).trim());
  return match ? `${match[3]}/${match[2]}/${match[1]}` : '—';
}

function fmtPct(factor) {
  const n = Number(factor);
  if (!Number.isFinite(n)) return '—';
  return `${(n * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`;
}

async function sendJson(url, method, body) {
  const response = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    credentials: 'same-origin',
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Erro HTTP ${response.status}`);
  return data;
}

function root() {
  return document.querySelector('#mpp-config-settings');
}

function renderCustomPlantSection() {
  const container = document.querySelector('#mpp-uhe-custom-box');
  if (!container || !mppData) return;
  const plants = mppData.plants || [];
  if (!selectedPlantForCustom && plants.length) {
    selectedPlantForCustom = String(plants[0].plantId);
  }
  const plant = plants.find((p) => String(p.plantId) === String(selectedPlantForCustom)) || plants[0];
  if (!plant) return;

  const d = mppData.defaults;
  const c = plant.customConfig || {};
  const customizedList = plants.filter((p) => p.hasCustomConfig);

  container.innerHTML = `
    <div style="display:flex;flex-wrap:wrap;align-items:flex-end;gap:12px;margin-bottom:12px;">
      <label style="display:grid;gap:4px;min-width:220px;">
        <span style="font-size:12px;opacity:.8;">Usina (UHE) para personalização</span>
        <select id="mpp-custom-uhe-select" style="padding-block:7px;padding-inline-start:10px;">
          ${plants.map((p) => `<option value="${esc(p.plantId)}" ${String(p.plantId) === String(plant.plantId) ? 'selected' : ''}>${esc(p.plantAcronym)} — ${esc(p.plantName)}${p.hasCustomConfig ? ' (Personalizada)' : ''}</option>`).join('')}
        </select>
      </label>
      <span class="status-pill ${plant.hasCustomConfig ? 'active' : ''}">${plant.hasCustomConfig ? 'Personalizada' : 'Usando padrão global'}</span>
    </div>
    <div class="uhe-table-wrap" style="margin-bottom:12px;">
      <table class="uhe-table">
        <thead>
          <tr>
            <th>Tipo</th>
            <th>Regra de cálculo</th>
            <th>Padrão Global</th>
            <th>Intervalo personalizado (h)</th>
            <th>Duração personalizada (dias)</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td><strong>MPP0</strong></td>
            <td>Calendário fixo (não usa fator)</td>
            <td>${d.MPP0.intervaloHoras.toLocaleString('pt-BR')} h (2,5 anos) · ${d.MPP0.duracaoDias} dias</td>
            <td><input type="number" step="100" min="1" max="500000" id="mpp-c-m0i" value="${esc(c.mpp0IntervaloH ?? '')}" placeholder="${esc(d.MPP0.intervaloHoras)}" style="width:120px;padding:5px 8px;border-radius:6px;border:1px solid var(--color-outline-variant);background:var(--color-surface-container-lowest);color:inherit;" /></td>
            <td><input type="number" step="1" min="1" max="365" id="mpp-c-m0d" value="${esc(c.mpp0DuracaoDias ?? '')}" placeholder="${esc(d.MPP0.duracaoDias)}" style="width:90px;padding:5px 8px;border-radius:6px;border:1px solid var(--color-outline-variant);background:var(--color-surface-container-lowest);color:inherit;" /></td>
          </tr>
          <tr>
            <td><strong>MPP1</strong></td>
            <td>Horas = Intervalo ÷ Fator utilização</td>
            <td>${Number(d.MPP1.intervaloHoras).toLocaleString('pt-BR')} h · ${Number(d.MPP1.duracaoDias)} dias</td>
            <td><input type="number" step="500" min="1" max="500000" id="mpp-c-m1i" value="${esc(c.mpp1IntervaloH ?? '')}" placeholder="${esc(d.MPP1.intervaloHoras)}" style="width:120px;padding:5px 8px;border-radius:6px;border:1px solid var(--color-outline-variant);background:var(--color-surface-container-lowest);color:inherit;" /></td>
            <td><input type="number" step="1" min="1" max="365" id="mpp-c-m1d" value="${esc(c.mpp1DuracaoDias ?? '')}" placeholder="${esc(d.MPP1.duracaoDias)}" style="width:90px;padding:5px 8px;border-radius:6px;border:1px solid var(--color-outline-variant);background:var(--color-surface-container-lowest);color:inherit;" /></td>
          </tr>
          <tr>
            <td><strong>MPP2</strong></td>
            <td>Horas = Intervalo ÷ Fator · Zera contadores</td>
            <td>${Number(d.MPP2.intervaloHoras).toLocaleString('pt-BR')} h · ${Number(d.MPP2.duracaoDias)} dias</td>
            <td><input type="number" step="500" min="1" max="500000" id="mpp-c-m2i" value="${esc(c.mpp2IntervaloH ?? '')}" placeholder="${esc(d.MPP2.intervaloHoras)}" style="width:120px;padding:5px 8px;border-radius:6px;border:1px solid var(--color-outline-variant);background:var(--color-surface-container-lowest);color:inherit;" /></td>
            <td><input type="number" step="1" min="1" max="365" id="mpp-c-m2d" value="${esc(c.mpp2DuracaoDias ?? '')}" placeholder="${esc(d.MPP2.duracaoDias)}" style="width:90px;padding:5px 8px;border-radius:6px;border:1px solid var(--color-outline-variant);background:var(--color-surface-container-lowest);color:inherit;" /></td>
          </tr>
        </tbody>
      </table>
    </div>
    <div style="display:flex;flex-wrap:wrap;align-items:center;gap:10px;justify-content:space-between;">
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button type="button" class="primary-button" id="mpp-btn-save-uhe"><span>Salvar personalização da UHE</span></button>
        <button type="button" class="secondary-button" id="mpp-btn-reset-uhe" ${plant.hasCustomConfig ? '' : 'disabled'}><span>Restaurar padrão global</span></button>
      </div>
      <small style="opacity:.75;">${customizedList.length ? `Personalizadas: ${customizedList.map((p) => esc(p.plantAcronym)).join(', ')}` : 'Todas as usinas usam o padrão global.'}</small>
    </div>
  `;

  container.querySelector('#mpp-custom-uhe-select')?.addEventListener('change', (e) => {
    selectedPlantForCustom = e.target.value;
    renderCustomPlantSection();
  });

  container.querySelector('#mpp-btn-save-uhe')?.addEventListener('click', async () => {
    const val = (id) => {
      const raw = container.querySelector(id)?.value?.trim();
      return raw === '' ? null : Number(raw);
    };
    try {
      await sendJson(`/api/settings/mpp-config/uhe/${plant.plantId}`, 'PUT', {
        mpp0IntervaloH: val('#mpp-c-m0i'),
        mpp0DuracaoDias: val('#mpp-c-m0d'),
        mpp1IntervaloH: val('#mpp-c-m1i'),
        mpp1DuracaoDias: val('#mpp-c-m1d'),
        mpp2IntervaloH: val('#mpp-c-m2i'),
        mpp2DuracaoDias: val('#mpp-c-m2d')
      });
      toastFn(`Parâmetros MPP de ${plant.plantName} salvos.`, 'success');
      await loadMppSettings(true, toastFn);
    } catch (error) {
      toastFn(error.message, 'error');
    }
  });

  container.querySelector('#mpp-btn-reset-uhe')?.addEventListener('click', async () => {
    try {
      await sendJson(`/api/settings/mpp-config/uhe/${plant.plantId}`, 'DELETE');
      toastFn(`${plant.plantName} restaurada para o padrão global.`, 'success');
      await loadMppSettings(true, toastFn);
    } catch (error) {
      toastFn(error.message, 'error');
    }
  });
}

function renderFactorsTable() {
  const tbody = document.querySelector('#mpp-factors-tbody');
  const countEl = document.querySelector('#mpp-factors-count');
  if (!tbody || !mppData) return;

  const filtered = (mppData.units || []).filter((u) => !selectedPlantForFactors || String(u.plantId) === String(selectedPlantForFactors));
  if (countEl) countEl.textContent = `${filtered.length} unidade(s) geradora(s)`;

  tbody.innerHTML = filtered.map((u) => {
    const pctVal = Number((u.fatorUtilizacao * 100).toFixed(2));
    const piLabel = u.fatorPi != null
      ? `<span title="Sincronizado em ${esc(fmtDate(u.piUpdatedAt))}">${esc(fmtPct(u.fatorPi))}</span>`
      : '<span style="opacity:.65;">Aguardando PI</span>';
    return `
      <tr data-ug-id="${esc(u.unitId)}">
        <td><strong>${esc(u.plantName)}</strong></td>
        <td>${esc(u.unitName)}</td>
        <td>${esc(fmtDate([u.mpp2Termino, u.modTermino].filter(Boolean).sort().at(-1)))}</td>
        <td>${fmtPct(u.fatorHorimetro)}</td>
        <td>${piLabel}</td>
        <td>
          <select class="mpp-ug-mode" style="padding-block:4px;padding-inline-start:8px;">
            <option value="MANUAL" ${u.modoCalculo === 'MANUAL' ? 'selected' : ''}>Manual</option>
            <option value="AUTO" ${u.modoCalculo === 'AUTO' ? 'selected' : ''}>Automático (Horímetro)</option>
            <option value="PI" ${u.modoCalculo === 'PI' ? 'selected' : ''}>Automático (PI System)</option>
          </select>
        </td>
        <td>
          <input class="mpp-ug-factor" type="number" min="5" max="100" step="0.5" value="${pctVal}" style="width:92px;padding:4px 8px;border-radius:6px;border:1px solid var(--color-outline-variant);background:var(--color-surface-container-lowest);color:inherit;" /> %
        </td>
        <td>
          <input class="mpp-ug-pi-tag" type="text" maxlength="200" value="${esc(u.piTag || '')}" placeholder="Tag de estado PI (opcional)" style="min-width:190px;width:100%;padding:4px 8px;border-radius:6px;border:1px solid var(--color-outline-variant);background:var(--color-surface-container-lowest);color:inherit;" />
        </td>
      </tr>`;
  }).join('') || '<tr><td colspan="8" class="table-message">Nenhuma UG encontrada.</td></tr>';
}

function render() {
  const el = root();
  if (!el || !mppData) return;
  const plants = mppData.plants || [];

  el.innerHTML = `
    <div class="configuration-heading"><i data-local-icon="wrench"></i><h2>Parâmetros de Cálculo Automático de MPPs</h2></div>
    <p class="rbac-intro">Configure o fator de utilização das unidades geradoras (padrão <strong>100%</strong>) e, se desejar, personalize intervalos e durações por usina. A <strong>MPP0</strong> usa intervalo fixo de calendário (2,5 anos) e não é afetada pelo fator de utilização; <strong>MPP1</strong> e <strong>MPP2</strong> aplicam <code>Horas = Intervalo ÷ Fator</code>, e a <strong>MPP2</strong> zera todos os contadores. Informe e salve primeiro o <strong>fator manual inicial</strong>. Ao salvar o modo <strong>Automático (PI System)</strong>, o fator passa a ser calculado por <code>horas em operação ÷ horas totais desde a última MPP2/Modernização</code>. O histórico inicial equivale ao fator manual × horas desde essa referência; somente os novos períodos confirmados pelo PI são acrescentados. Lacunas preservam o último fator e pedem revisão da base. Para reiniciar a base, salve em Manual e depois volte para PI. A tag é associada automaticamente por sigla da UHE e número da UG, ou pode ser informada abaixo. <a href="/ug-status.html">Acompanhar Fator Utilização UGs</a>.</p>

    <section style="margin-bottom:24px;padding:var(--card-padding);border-radius:12px;border:1px solid var(--color-outline-variant);background:var(--color-surface-container-low);">
      <h3 style="margin:0 0 10px;font-size:15px;">1. Intervalos e Durações (Padrão Fixo com Personalização por Usina)</h3>
      <div id="mpp-uhe-custom-box"></div>
    </section>

    <section style="padding:var(--card-padding);border-radius:12px;border:1px solid var(--color-outline-variant);background:var(--color-surface-container-low);">
      <h3 style="margin:0 0 10px;font-size:15px;">2. Fator de Utilização por Unidade Geradora (Manual / Horímetro / PI System)</h3>
      <div class="uhe-toolbar" style="flex-wrap:wrap;gap:10px;margin-bottom:12px;">
        <label style="display:grid;gap:4px;">
          <span style="font-size:12px;opacity:.8;">Filtrar por UHE</span>
          <select id="mpp-factor-plant-filter" style="padding-block:7px;padding-inline-start:10px;">
            <option value="">Todas as UHEs (${plants.length})</option>
            ${plants.map((p) => `<option value="${esc(p.plantId)}" ${String(p.plantId) === String(selectedPlantForFactors) ? 'selected' : ''}>${esc(p.plantAcronym)} — ${esc(p.plantName)}</option>`).join('')}
          </select>
        </label>
        <div style="display:flex;align-items:flex-end;gap:8px;flex-wrap:wrap;">
          <label style="display:grid;gap:4px;">
            <span style="font-size:12px;opacity:.8;">Modo em lote</span>
            <select id="mpp-bulk-mode" style="padding-block:7px;padding-inline-start:10px;">
              <option value="">Manter modo</option>
              <option value="MANUAL">Manual</option>
              <option value="AUTO">Automático (Horímetro)</option>
              <option value="PI">Automático (PI System)</option>
            </select>
          </label>
          <label style="display:grid;gap:4px;">
            <span style="font-size:12px;opacity:.8;">Aplicar em lote (%)</span>
            <input id="mpp-bulk-factor" type="number" min="5" max="100" step="0.5" value="100" style="width:92px;padding:7px 10px;border-radius:8px;border:1px solid var(--color-outline-variant);background:var(--color-surface-container-lowest);color:inherit;" />
          </label>
          <button type="button" class="secondary-button" id="mpp-btn-apply-bulk"><span>Aplicar às UGs visíveis</span></button>
          <button type="button" class="primary-button" id="mpp-btn-save-factors"><span>Salvar fatores</span></button>
        </div>
      </div>

      <div class="uhe-table-wrap" style="max-height:420px;overflow:auto;">
        <table class="uhe-table">
          <thead>
            <tr>
              <th>UHE</th>
              <th>UG</th>
              <th>Referência MPP2/Mod.</th>
              <th title="Calculado automaticamente pela view dbo.vPLAN_HORIMETROS">Fator Horímetro (Ref.)</th>
              <th title="Horas em operação divididas pelas horas totais desde MPP2/Modernização">Fator PI</th>
              <th>Modo</th>
              <th>Fator Manual (%)</th>
              <th>Tag PI (integração)</th>
            </tr>
          </thead>
          <tbody id="mpp-factors-tbody"></tbody>
        </table>
      </div>
      <div class="list-footer"><span id="mpp-factors-count"></span></div>
    </section>
  `;

  replaceLocalIcons(el);
  renderCustomPlantSection();
  renderFactorsTable();

  el.querySelector('#mpp-factor-plant-filter')?.addEventListener('change', (e) => {
    selectedPlantForFactors = e.target.value;
    renderFactorsTable();
  });

  el.querySelector('#mpp-btn-apply-bulk')?.addEventListener('click', () => {
    const val = Number(el.querySelector('#mpp-bulk-factor')?.value);
    if (!Number.isFinite(val) || val < 5 || val > 100) {
      toastFn('Informe um percentual entre 5% e 100%.', 'warning');
      return;
    }
    const bulkMode = el.querySelector('#mpp-bulk-mode')?.value || '';
    el.querySelectorAll('#mpp-factors-tbody .mpp-ug-factor').forEach((input) => {
      input.value = String(val);
    });
    if (bulkMode) {
      el.querySelectorAll('#mpp-factors-tbody .mpp-ug-mode').forEach((select) => {
        select.value = bulkMode;
      });
    }
    toastFn(`Fator ${val}%${bulkMode ? ` e modo ${bulkMode}` : ''} aplicados às UGs visíveis. Clique em "Salvar fatores" para gravar.`);
  });

  el.querySelector('#mpp-btn-save-factors')?.addEventListener('click', async () => {
    const rows = [...el.querySelectorAll('#mpp-factors-tbody tr[data-ug-id]')];
    if (!rows.length) return;
    const items = rows.map((tr) => ({
      unitId: Number(tr.dataset.ugId),
      fatorUtilizacao: Number(tr.querySelector('.mpp-ug-factor').value) / 100,
      modoCalculo: tr.querySelector('.mpp-ug-mode').value,
      piTag: tr.querySelector('.mpp-ug-pi-tag')?.value?.trim() || ''
    }));
    const btn = el.querySelector('#mpp-btn-save-factors');
    btn.disabled = true;
    try {
      const res = await sendJson('/api/settings/mpp-config/ugs', 'PUT', { items });
      toastFn(`Fator de utilização salvo para ${res.updated} UG(s).`, 'success');
      await loadMppSettings(true, toastFn);
    } catch (error) {
      toastFn(error.message, 'error');
    } finally {
      btn.disabled = false;
    }
  });
}

export async function loadMppSettings(isAdmin, showToast) {
  if (typeof showToast === 'function') toastFn = showToast;
  const el = root();
  if (!el) return;
  if (!isAdmin) {
    el.textContent = 'Somente administradores podem alterar os parâmetros de MPP.';
    return;
  }
  el.innerHTML = '<p class="table-message">Carregando parâmetros MPP...</p>';
  try {
    mppData = await getJson('/api/settings/mpp-config');
    render();
  } catch (error) {
    el.innerHTML = `<p role="alert">${esc(error.message)}</p>`;
  }
}
