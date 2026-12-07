import { getJson } from './api.js';
import { confirmAction } from './ui-feedback.mjs?v=20261207-3';

let dialogEl = null;
let modalState = {
  context: 'fid', // 'fid' | 'planning'
  config: null,
  selectedPlantIds: new Set(),
  selectedUnitIds: new Set(),
  preview: null,
  checkedIndexes: new Set(),
  options: {}
};

const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const CONTEXT_CACHE_TTL_MS = 120000;
let contextCache = { data: null, fetchedAt: 0 };
let previewAbortController = null;
let footerControls = null;

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ESC_MAP[c]);
}

function fmtDia(iso) {
  if (!iso) return '—';
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso).trim());
  return match ? `${match[3]}/${match[2]}/${match[1]}` : '—';
}

async function postJson(url, body, { signal } = {}) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify(body),
    signal
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Falha HTTP ${response.status}`);
  return data;
}

function ensureDialog() {
  if (dialogEl) return dialogEl;
  dialogEl = document.createElement('dialog');
  dialogEl.id = 'mpp-scheduler-dialog';
  dialogEl.className = 'mpp-dialog';
  dialogEl.setAttribute('aria-labelledby', 'mpp-dialog-title');
  dialogEl.innerHTML = `
    <div class="mpp-dialog-shell">
      <header class="mpp-dialog-header">
        <div>
          <span id="mpp-dialog-eyebrow">RECÁLCULO AUTOMÁTICO DE MANUTENÇÕES PREVENTIVAS</span>
          <h2 id="mpp-dialog-title">Recalcular MPP0, MPP1 e MPP2</h2>
        </div>
        <button type="button" class="mpp-dialog-close" id="mpp-btn-close" aria-label="Fechar">×</button>
      </header>

      <div class="mpp-dialog-body">
        <div class="mpp-controls-grid">
          <label class="mpp-field">
            <span>Início da reprogramação *</span>
            <input type="date" id="mpp-win-start" required />
          </label>
          <label class="mpp-field">
            <span>Fim da reprogramação *</span>
            <input type="date" id="mpp-win-end" required />
          </label>
          <label class="mpp-field" title="Deixe vazio para usar o fator configurado por UG em Configurações (padrão 100%)">
            <span>Fator temporário (%) <small style="font-weight:400;opacity:.7;">(opcional)</small></span>
            <input type="number" id="mpp-override-factor" min="5" max="100" step="1" placeholder="Padrão da UG" />
          </label>
          <div>
            <button type="button" class="mpp-btn mpp-btn-primary" id="mpp-btn-preview" style="width:100%;">Calcular Prévia</button>
          </div>
        </div>

        <div class="mpp-types-row" role="group" aria-label="Tipos de MPP a recalcular">
          <strong style="font-size:12px;opacity:.85;">Tipos:</strong>
          <label class="mpp-type-chip"><input type="checkbox" class="mpp-type-chk" value="MPP0" checked /> <strong>MPP0</strong> <small>3d · 2,5 anos (fixo)</small></label>
          <label class="mpp-type-chip"><input type="checkbox" class="mpp-type-chk" value="MPP1" checked /> <strong>MPP1</strong> <small>15d · 45.000 h ÷ fator</small></label>
          <label class="mpp-type-chip"><input type="checkbox" class="mpp-type-chk" value="MPP2" checked /> <strong>MPP2</strong> <small>60d · 90.000 h ÷ fator · zera contadores</small></label>
        </div>

        <div class="mpp-scope-box">
          <div class="mpp-picker-card">
            <div class="mpp-picker-head">
              <strong>Usinas (<span id="mpp-plants-count">0</span>)</strong>
              <span>
                <button type="button" class="mpp-link-btn" id="mpp-plants-all">Todas</button>
                <button type="button" class="mpp-link-btn" id="mpp-plants-none">Limpar</button>
              </span>
            </div>
            <div class="mpp-check-list" id="mpp-plants-list"></div>
          </div>
          <div class="mpp-picker-card">
            <div class="mpp-picker-head">
              <strong>Unidades Geradoras (<span id="mpp-units-count">0</span>)</strong>
              <span>
                <button type="button" class="mpp-link-btn" id="mpp-units-all">Todas</button>
                <button type="button" class="mpp-link-btn" id="mpp-units-none">Limpar</button>
              </span>
            </div>
            <div class="mpp-check-list" id="mpp-units-list"></div>
          </div>
        </div>

        <div class="mpp-mode-card">
          <div class="mpp-mode-card-head">
            <strong>O que fazer com as MPPs já programadas nesse período?</strong>
            <span id="mpp-conflicts-badge" style="font-size:12px;opacity:.85;">Clique em "Calcular Prévia" para verificar conflitos.</span>
          </div>
          <div class="mpp-mode-options">
            <label>
              <input type="radio" name="mpp-apply-mode" value="replace" checked />
              <span><strong>Substituir apenas as MPPs selecionadas</strong> (demais manutenções como MOD, MPAIE e C. PROG são mantidas)</span>
            </label>
            <label>
              <input type="radio" name="mpp-apply-mode" value="keep" />
              <span><strong>Manter</strong> MPPs existentes e adicionar as novas <span class="mpp-auto-tag">Auto</span></span>
            </label>
          </div>
        </div>

        <div class="mpp-preview-wrap">
          <table class="mpp-preview-table">
            <thead>
              <tr>
                <th><input type="checkbox" id="mpp-check-all-rows" checked aria-label="Selecionar todas" /></th>
                <th>Usina</th>
                <th>UG</th>
                <th>Tipo</th>
                <th>Última Manut.</th>
                <th>Fator</th>
                <th>Início</th>
                <th>Término</th>
                <th>Dias</th>
                <th>Observação</th>
              </tr>
            </thead>
            <tbody id="mpp-preview-body">
              <tr><td colspan="10" style="text-align:center;opacity:.7;padding:18px;">Defina o período, escolha usinas/UGs/MPPs e clique em <strong>Calcular Prévia</strong>.</td></tr>
            </tbody>
          </table>
        </div>

        <p class="mpp-feedback" id="mpp-feedback" role="status" aria-live="polite"></p>
      </div>

      <footer class="mpp-dialog-footer">
        <span id="mpp-footer-summary" style="font-size:12px;opacity:.8;"></span>
        <div class="mpp-footer-actions" id="mpp-footer-actions"></div>
      </footer>
    </div>
  `;
  document.body.appendChild(dialogEl);

  dialogEl.addEventListener('close', () => {
    if (previewAbortController) {
      previewAbortController.abort();
      previewAbortController = null;
    }
  });
  dialogEl.querySelector('#mpp-btn-close').addEventListener('click', () => dialogEl.close());
  dialogEl.addEventListener('click', (e) => { if (e.target === dialogEl) dialogEl.close(); });

  dialogEl.querySelector('#mpp-plants-list').addEventListener('change', (e) => {
    const chk = e.target.closest('.mpp-plant-chk');
    if (!chk) return;
    const pid = Number(chk.value);
    const plant = getVisiblePlants().find((p) => p.plantId === pid);
    if (chk.checked) {
      modalState.selectedPlantIds.add(pid);
      plant?.units.forEach((u) => modalState.selectedUnitIds.add(u.unitId));
    } else {
      modalState.selectedPlantIds.delete(pid);
      plant?.units.forEach((u) => modalState.selectedUnitIds.delete(u.unitId));
    }
    dialogEl.querySelector('#mpp-plants-count').textContent = String(modalState.selectedPlantIds.size);
    renderUnitsPicker();
  });

  dialogEl.querySelector('#mpp-units-list').addEventListener('change', (e) => {
    const chk = e.target.closest('.mpp-unit-chk');
    if (!chk) return;
    const uid = Number(chk.value);
    if (chk.checked) modalState.selectedUnitIds.add(uid);
    else modalState.selectedUnitIds.delete(uid);
    dialogEl.querySelector('#mpp-units-count').textContent = String(modalState.selectedUnitIds.size);
  });

  dialogEl.querySelector('#mpp-preview-body').addEventListener('change', (e) => {
    const chk = e.target.closest('.mpp-row-chk');
    if (!chk) return;
    const idx = Number(chk.dataset.idx);
    if (chk.checked) modalState.checkedIndexes.add(idx);
    else modalState.checkedIndexes.delete(idx);
    updateFooter();
  });

  dialogEl.querySelector('#mpp-plants-all').addEventListener('click', () => {
    const plants = getVisiblePlants();
    modalState.selectedPlantIds = new Set(plants.map((p) => p.plantId));
    modalState.selectedUnitIds = new Set(plants.flatMap((p) => p.units.map((u) => u.unitId)));
    renderPickers();
  });
  dialogEl.querySelector('#mpp-plants-none').addEventListener('click', () => {
    modalState.selectedPlantIds.clear();
    modalState.selectedUnitIds.clear();
    renderPickers();
  });
  dialogEl.querySelector('#mpp-units-all').addEventListener('click', () => {
    const units = getUnitsForSelectedPlants();
    modalState.selectedUnitIds = new Set(units.map((u) => u.unitId));
    renderUnitsPicker();
  });
  dialogEl.querySelector('#mpp-units-none').addEventListener('click', () => {
    modalState.selectedUnitIds.clear();
    renderUnitsPicker();
  });

  dialogEl.querySelector('#mpp-check-all-rows').addEventListener('change', (e) => {
    const checked = e.target.checked;
    const events = modalState.preview?.events || [];
    modalState.checkedIndexes = checked ? new Set(events.map((_, i) => i)) : new Set();
    dialogEl.querySelectorAll('.mpp-row-chk').forEach((chk) => { chk.checked = checked; });
    updateFooter();
  });

  dialogEl.querySelector('#mpp-btn-preview').addEventListener('click', () => void runPreview());

  return dialogEl;
}

function getVisiblePlants() {
  const all = modalState.config?.plants || [];
  if (typeof modalState.options.filterPlant === 'function') {
    return all.filter(modalState.options.filterPlant);
  }
  return all;
}

function getUnitsForSelectedPlants() {
  return getVisiblePlants()
    .filter((p) => modalState.selectedPlantIds.has(p.plantId))
    .flatMap((p) => p.units);
}

function renderUnitsPicker() {
  const visibleUnits = getUnitsForSelectedPlants();
  const unitsList = dialogEl.querySelector('#mpp-units-list');
  unitsList.innerHTML = visibleUnits.length ? visibleUnits.map((u) => `
    <label class="mpp-check-item" title="${esc(u.plantName)} · ${esc(u.unitName)} · Última: ${esc(fmtDia(u.ultimaManutencao))} · Fator: ${Math.round(Number(u.fatorEfetivo || 0) * 100)}%">
      <input type="checkbox" class="mpp-unit-chk" value="${esc(u.unitId)}" ${modalState.selectedUnitIds.has(u.unitId) ? 'checked' : ''} />
      <span>${esc(u.plantAcronym)} ${esc(u.unitName)} <small style="opacity:.65;">(${Math.round(Number(u.fatorEfetivo || 0) * 100)}%)</small></span>
    </label>
  `).join('') : '<span style="font-size:12px;opacity:.65;">Selecione ao menos uma usina.</span>';
  dialogEl.querySelector('#mpp-units-count').textContent = String(modalState.selectedUnitIds.size);
}

function renderPickers() {
  const plants = getVisiblePlants();
  const plantsList = dialogEl.querySelector('#mpp-plants-list');
  plantsList.innerHTML = plants.map((p) => `
    <label class="mpp-check-item" title="${esc(p.plantName)}">
      <input type="checkbox" class="mpp-plant-chk" value="${esc(p.plantId)}" ${modalState.selectedPlantIds.has(p.plantId) ? 'checked' : ''} />
      <span>${esc(p.plantAcronym)} — ${esc(p.plantName)}</span>
    </label>
  `).join('');

  dialogEl.querySelector('#mpp-plants-count').textContent = String(modalState.selectedPlantIds.size);
  renderUnitsPicker();
}

function setFeedback(text, kind = '') {
  const el = dialogEl.querySelector('#mpp-feedback');
  el.textContent = text || '';
  el.className = `mpp-feedback ${kind}`.trim();
}

function getSelectedMode() {
  return dialogEl.querySelector('input[name="mpp-apply-mode"]:checked')?.value || 'replace';
}

function getSelectedTypes() {
  return [...dialogEl.querySelectorAll('.mpp-type-chk:checked')].map((el) => el.value);
}

function getSelectedPreviewEvents() {
  const all = modalState.preview?.events || [];
  return all.filter((_, idx) => modalState.checkedIndexes.has(idx));
}

function renderPreviewTable() {
  const tbody = dialogEl.querySelector('#mpp-preview-body');
  const badge = dialogEl.querySelector('#mpp-conflicts-badge');
  const preview = modalState.preview;
  if (!preview) {
    tbody.innerHTML = '<tr><td colspan="10" style="text-align:center;opacity:.7;padding:18px;">Defina o período, escolha usinas/UGs/MPPs e clique em <strong>Calcular Prévia</strong>.</td></tr>';
    badge.textContent = 'Clique em "Calcular Prévia" para verificar conflitos.';
    updateFooter();
    return;
  }

  const cCount = Number(preview.existingConflictsCount) || 0;
  badge.innerHTML = cCount > 0
    ? `<strong>${cCount}</strong> MPP(s) existente(s) encontrada(s) neste período para as UGs/tipos selecionados.`
    : 'Nenhuma MPP existente encontrada neste período para as UGs/tipos selecionados.';

  const events = preview.events || [];
  if (!events.length) {
    tbody.innerHTML = '<tr><td colspan="10" style="text-align:center;opacity:.7;padding:18px;">Nenhuma MPP prevista cai dentro da janela informada.</td></tr>';
    updateFooter();
    return;
  }

  tbody.innerHTML = events.map((ev, idx) => `
    <tr>
      <td><input type="checkbox" class="mpp-row-chk" data-idx="${idx}" ${modalState.checkedIndexes.has(idx) ? 'checked' : ''} /></td>
      <td><strong>${esc(ev.plantName)}</strong></td>
      <td>${esc(ev.unitName)}</td>
      <td><strong>${esc(ev.tipo)}</strong> <span class="mpp-auto-tag">Auto</span></td>
      <td>${esc(fmtDia(ev.ultimaManutencaoBase))}</td>
      <td>${ev.usaFator ? `${Math.round(Number(ev.fatorUtilizacao || 0) * 100)}%` : 'Fixo'}</td>
      <td>${esc(fmtDia(ev.start))}</td>
      <td>${esc(fmtDia(ev.end))}</td>
      <td>${Number(ev.duracaoDias) || 0} d</td>
      <td>${ev.atrasada ? `<span class="mpp-badge-late" title="Vencimento original: ${esc(fmtDia(ev.dataVencimentoOriginal))}">Vencida (${esc(fmtDia(ev.dataVencimentoOriginal))})</span>` : 'No prazo'}</td>
    </tr>
  `).join('');

  updateFooter();
}

function buildFooterControls() {
  const actionsEl = dialogEl.querySelector('#mpp-footer-actions');
  actionsEl.replaceChildren();
  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'mpp-btn';
  cancelBtn.textContent = 'Fechar';
  cancelBtn.addEventListener('click', () => dialogEl.close());
  actionsEl.append(cancelBtn);

  if (modalState.context === 'planning') {
    const applyBtn = document.createElement('button');
    applyBtn.type = 'button';
    applyBtn.className = 'mpp-btn mpp-btn-primary';
    applyBtn.textContent = 'Aplicar no Planejamento';
    applyBtn.addEventListener('click', () => void applyToPlanning(applyBtn));
    actionsEl.append(applyBtn);
    footerControls = { context: 'planning', applyBtn };
    return;
  }

  const applySimBtn = document.createElement('button');
  applySimBtn.type = 'button';
  applySimBtn.className = 'mpp-btn mpp-btn-primary';
  applySimBtn.addEventListener('click', () => {
    const activePlantId = modalState.options.activePlantId;
    const activePlantEvents = getSelectedPreviewEvents().filter((e) => e.plantId === activePlantId);
    if (!activePlantEvents.length) return;
    modalState.options.onApplyToSimulator?.({
      windowStart: modalState.preview.windowStart,
      windowEnd: modalState.preview.windowEnd,
      tipos: modalState.preview.tipos,
      mode: getSelectedMode(),
      unitIds: [...modalState.selectedUnitIds],
      events: activePlantEvents
    });
    dialogEl.close();
  });
  actionsEl.append(applySimBtn);

  const hasBatch = Boolean(modalState.options.canEdit && typeof modalState.options.onSaveScenariosBatch === 'function');
  let nameInput = null;
  let saveBatchBtn = null;
  if (hasBatch) {
    nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.id = 'mpp-batch-scenario-name';
    nameInput.className = 'mpp-scenario-name-input';
    nameInput.maxLength = 70;
    nameInput.placeholder = 'Nome base do(s) cenário(s)...';
    nameInput.dataset.userEdited = '';
    nameInput.addEventListener('input', () => { nameInput.dataset.userEdited = '1'; });

    saveBatchBtn = document.createElement('button');
    saveBatchBtn.type = 'button';
    saveBatchBtn.className = 'mpp-btn mpp-btn-accent';
    saveBatchBtn.addEventListener('click', async () => {
      const selected = getSelectedPreviewEvents();
      const baseName = nameInput.value.trim();
      if (!baseName) {
        setFeedback('Informe um nome base para salvar o(s) cenário(s).', 'is-error');
        nameInput.focus();
        return;
      }
      saveBatchBtn.disabled = true;
      setFeedback('Salvando cenário(s)...');
      try {
        const res = await modalState.options.onSaveScenariosBatch({
          baseName,
          windowStart: modalState.preview.windowStart,
          windowEnd: modalState.preview.windowEnd,
          tipos: modalState.preview.tipos,
          mode: getSelectedMode(),
          events: selected
        });
        setFeedback(`${res.savedCount} cenário(s) salvo(s) com sucesso.`, 'is-success');
      } catch (err) {
        setFeedback(err.message, 'is-error');
      } finally {
        saveBatchBtn.disabled = false;
      }
    });
    actionsEl.append(nameInput, saveBatchBtn);
  }
  footerControls = { context: 'fid', hasBatch, applySimBtn, nameInput, saveBatchBtn };
}

function updateFooter() {
  const summaryEl = dialogEl.querySelector('#mpp-footer-summary');
  const selected = getSelectedPreviewEvents();
  const uniquePlants = [...new Set(selected.map((e) => e.plantId))];

  summaryEl.textContent = selected.length
    ? `${selected.length} MPP(s) selecionada(s) em ${uniquePlants.length} usina(s)`
    : 'Nenhuma MPP selecionada';

  const hasBatch = Boolean(modalState.options.canEdit && typeof modalState.options.onSaveScenariosBatch === 'function');
  if (!footerControls || footerControls.context !== modalState.context || (modalState.context === 'fid' && footerControls.hasBatch !== hasBatch)) {
    buildFooterControls();
  }

  if (modalState.context === 'planning') {
    footerControls.applyBtn.disabled = !selected.length;
    return;
  }

  const activePlantId = modalState.options.activePlantId;
  const activePlantCount = selected.filter((e) => e.plantId === activePlantId).length;
  const { applySimBtn, nameInput, saveBatchBtn } = footerControls;
  applySimBtn.disabled = !activePlantCount;
  applySimBtn.title = activePlantCount
    ? 'Aplica as MPPs calculadas da usina ativa no Simulador FID para avaliar impacto e salvar cenário'
    : 'Selecione a usina atualmente aberta no Simulador FID para aplicar ao cenário ativo';
  applySimBtn.textContent = `Aplicar ao Cenário Ativo (${activePlantCount})`;

  if (nameInput && saveBatchBtn) {
    if (!nameInput.dataset.userEdited) {
      nameInput.value = `Recálculo MPP ${String(modalState.preview?.windowStart || '').slice(0, 4)}-${String(modalState.preview?.windowEnd || '').slice(0, 4)}`;
    }
    const canSaveAll = !modalState.options.canSavePlant || uniquePlants.every((pid) => modalState.options.canSavePlant(pid));
    saveBatchBtn.disabled = !selected.length || !canSaveAll;
    saveBatchBtn.title = selected.length && !canSaveAll
      ? 'Sem permissão para salvar cenários em uma ou mais usinas selecionadas'
      : '';
    saveBatchBtn.textContent = uniquePlants.length > 1
      ? `Salvar ${uniquePlants.length} Cenários`
      : 'Salvar Cenário';
  }
}

async function runPreview() {
  const windowStart = dialogEl.querySelector('#mpp-win-start').value;
  const windowEnd = dialogEl.querySelector('#mpp-win-end').value;
  const tipos = getSelectedTypes();
  const unitIds = [...modalState.selectedUnitIds];
  const overrideRaw = dialogEl.querySelector('#mpp-override-factor').value.trim();

  if (!windowStart || !windowEnd || windowEnd < windowStart) {
    setFeedback('Informe uma data de início e fim válida.', 'is-error');
    return;
  }
  if (!tipos.length) {
    setFeedback('Marque ao menos um tipo (MPP0, MPP1 ou MPP2).', 'is-error');
    return;
  }
  if (!unitIds.length) {
    setFeedback('Selecione ao menos uma unidade geradora.', 'is-error');
    return;
  }

  let overrideFactor = null;
  if (overrideRaw !== '') {
    const pct = Number(overrideRaw);
    if (!Number.isFinite(pct) || pct < 5 || pct > 100) {
      setFeedback('Fator temporário deve estar entre 5% e 100%.', 'is-error');
      return;
    }
    overrideFactor = pct / 100;
  }

  if (previewAbortController) previewAbortController.abort();
  previewAbortController = new AbortController();
  const { signal } = previewAbortController;

  const btn = dialogEl.querySelector('#mpp-btn-preview');
  btn.disabled = true;
  setFeedback('Calculando datas das MPPs...');
  try {
    const preview = await postJson('/api/mpp-scheduler/preview', {
      windowStart,
      windowEnd,
      tipos,
      plantIds: [...modalState.selectedPlantIds],
      unitIds,
      overrideFactor
    }, { signal });
    if (signal.aborted) return;
    modalState.preview = preview;
    modalState.checkedIndexes = new Set((preview.events || []).map((_, i) => i));
    dialogEl.querySelector('#mpp-check-all-rows').checked = true;
    renderPreviewTable();
    setFeedback(`${preview.events.length} MPP(s) calculada(s) para ${preview.selectedUnitsCount} UG(s).`, 'is-success');
  } catch (err) {
    if (err?.name === 'AbortError') return;
    setFeedback(err.message, 'is-error');
  } finally {
    btn.disabled = false;
  }
}

async function applyToPlanning(btn) {
  const selected = getSelectedPreviewEvents();
  if (!selected.length) return;
  const mode = getSelectedMode();
  const conflicts = modalState.preview?.existingConflictsCount || 0;
  const confirmMsg = mode === 'replace' && conflicts > 0
    ? `Esta ação criará ${selected.length} MPP(s) e cancelará ${conflicts} MPP(s) existente(s) no período selecionado. Deseja confirmar?`
    : `Confirmar a criação de ${selected.length} MPP(s) automática(s) no planejamento oficial?`;
  const confirmed = await confirmAction({
    title: 'Gravar MPPs no Planejamento Oficial',
    message: confirmMsg,
    confirmLabel: 'Gravar MPPs',
    variant: mode === 'replace' && conflicts > 0 ? 'danger' : 'primary'
  });
  if (!confirmed) return;

  btn.disabled = true;
  setFeedback('Gravando no planejamento oficial...');
  try {
    const res = await postJson('/api/mpp-scheduler/apply-planning', {
      windowStart: modalState.preview.windowStart,
      windowEnd: modalState.preview.windowEnd,
      tipos: modalState.preview.tipos,
      mode,
      unitIds: [...modalState.selectedUnitIds],
      events: selected
    });
    setFeedback(
      `${res.createdCount} MPP(s) criada(s)${res.replacedCount ? ` e ${res.replacedCount} substituída(s)` : ''}.`,
      'is-success'
    );
    contextCache = { data: null, fetchedAt: 0 };
    await modalState.options.onAppliedToPlanning?.(res);
    setTimeout(() => dialogEl.close(), 700);
  } catch (err) {
    setFeedback(err.message, 'is-error');
    btn.disabled = false;
  }
}

/**
 * Abre o modal de recálculo automático de MPPs.
 * @param {Object} options { context: 'fid' | 'planning', activePlantId, defaultStart, defaultEnd, canEdit, filterPlant, onApplyToSimulator, onSaveScenariosBatch, onAppliedToPlanning }
 */
export async function openMppSchedulerModal(options = {}) {
  const dlg = ensureDialog();
  modalState.context = options.context || 'fid';
  modalState.options = options;
  modalState.preview = null;
  modalState.checkedIndexes = new Set();
  footerControls = null;

  dlg.querySelector('#mpp-dialog-eyebrow').textContent = modalState.context === 'planning'
    ? 'PLANEJAMENTO OFICIAL · RECÁLCULO AUTOMÁTICO'
    : 'SIMULADOR FID · RECÁLCULO AUTOMÁTICO DE MPPS';
  dlg.querySelector('#mpp-override-factor').value = '';
  setFeedback('Carregando usinas, UGs e últimas manutenções...');

  const today = new Date();
  const defaultStart = options.defaultStart || `${today.getFullYear() + 1}-01-01`;
  const defaultEnd = options.defaultEnd || `${today.getFullYear() + 6}-12-31`;
  dlg.querySelector('#mpp-win-start').value = defaultStart;
  dlg.querySelector('#mpp-win-end').value = defaultEnd;

  renderPreviewTable();
  dlg.showModal();

  try {
    const now = Date.now();
    if (contextCache.data && now - contextCache.fetchedAt < CONTEXT_CACHE_TTL_MS) {
      modalState.config = contextCache.data;
    } else {
      modalState.config = await getJson('/api/mpp-scheduler/context');
      contextCache = { data: modalState.config, fetchedAt: Date.now() };
    }
    const plants = getVisiblePlants();
    modalState.selectedPlantIds.clear();
    modalState.selectedUnitIds.clear();

    const targetPlant = options.activePlantId
      ? plants.find((p) => p.plantId === Number(options.activePlantId))
      : null;
    const initialPlants = targetPlant ? [targetPlant] : plants;
    for (const p of initialPlants) {
      modalState.selectedPlantIds.add(p.plantId);
      for (const u of p.units) {
        if (!options.activeUnitId || Number(options.activeUnitId) === u.unitId) {
          modalState.selectedUnitIds.add(u.unitId);
        }
      }
    }
    renderPickers();
    setFeedback('');
  } catch (err) {
    setFeedback(err.message, 'is-error');
  }
}
