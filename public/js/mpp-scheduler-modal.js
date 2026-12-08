import { getJson } from './api.js';
import { confirmAction } from './ui-feedback.mjs?v=20261207-3';
import {
  attachGanttDrag,
  assignGanttLanes,
  diffIsoDays,
  formatDatePtBr
} from './gantt-drag.mjs?v=20261208-1';
import {
  bindGanttScale,
  bindScrollableGanttTooltip,
  ganttCalendar,
  maintenanceBarColor
} from './gantt-controls.mjs?v=20261208-5';

let dialogEl = null;
let modalState = {
  context: 'fid', // 'fid' | 'planning'
  config: null,
  selectedPlantIds: new Set(),
  selectedUnitIds: new Set(),
  preview: null,
  checkedIndexes: new Set(),
  previewView: 'gantt', // 'gantt' | 'table'
  showExistingInGantt: true,
  visibleTypes: new Set(['MPP0', 'MPP1', 'MPP2']),
  filtersCollapsed: false,
  selectedItem: null, // { kind: 'suggested' | 'existing', idx: number }
  undoStack: [],
  options: {}
};

const MAX_UNDO_STEPS = 50;

const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const CONTEXT_CACHE_TTL_MS = 120000;
let contextCache = { data: null, fetchedAt: 0 };
let previewAbortController = null;
let footerControls = null;
let updateGanttScale = null;

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ESC_MAP[c]);
}

function fmtDia(iso) {
  if (!iso) return '—';
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso).trim());
  return match ? `${match[3]}/${match[2]}/${match[1]}` : '—';
}

function isoYear(iso) {
  const y = Number(String(iso || '').slice(0, 4));
  return Number.isInteger(y) && y >= 1900 && y <= 2200 ? y : null;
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

function getExistingAction(ex) {
  if (!ex) return 'keep';
  if (ex.actionOverride === 'cancel') return 'cancel';
  if (ex.manuallyAdjusted) return 'reschedule';
  if (ex.actionOverride === 'keep') return 'keep';
  return getSelectedMode() === 'replace' ? 'cancel' : 'keep';
}

function getExistingPlanSummary() {
  const conflicts = modalState.preview?.existingConflicts || [];
  const updates = [];
  const cancelIds = [];
  const keepIds = [];
  for (const ex of conflicts) {
    const action = getExistingAction(ex);
    if (action === 'cancel') {
      cancelIds.push(ex.id);
    } else if (action === 'reschedule') {
      updates.push({ id: ex.id, start: ex.start, end: ex.end });
      keepIds.push(ex.id);
    } else {
      keepIds.push(ex.id);
    }
  }
  return { updates, cancelIds, keepIds };
}

function countAllManualChanges() {
  const suggestedAdjusted = (modalState.preview?.events || []).filter((ev) => ev.manuallyAdjusted).length;
  const existingChanged = (modalState.preview?.existingConflicts || []).filter(
    (ex) => ex.manuallyAdjusted || ex.actionOverride !== null
  ).length;
  return suggestedAdjusted + existingChanged;
}

function pushUndoSnapshot(label) {
  if (!modalState.preview) return;
  const snapshot = {
    label: label || 'última alteração',
    events: (modalState.preview.events || []).map((ev) => ({
      start: ev.start,
      end: ev.end,
      duracaoDias: ev.duracaoDias,
      horasBrutas: ev.horasBrutas,
      manuallyAdjusted: ev.manuallyAdjusted
    })),
    existing: (modalState.preview.existingConflicts || []).map((ex) => ({
      start: ex.start,
      end: ex.end,
      manuallyAdjusted: ex.manuallyAdjusted,
      actionOverride: ex.actionOverride
    })),
    checkedIndexes: [...modalState.checkedIndexes],
    selectedItem: modalState.selectedItem ? { ...modalState.selectedItem } : null
  };
  modalState.undoStack.push(snapshot);
  if (modalState.undoStack.length > MAX_UNDO_STEPS) {
    modalState.undoStack.shift();
  }
  syncUndoButton();
}

function undoLastAction() {
  if (!modalState.preview || !modalState.undoStack.length) return;
  const snap = modalState.undoStack.pop();
  const events = modalState.preview.events || [];
  const conflicts = modalState.preview.existingConflicts || [];
  snap.events.forEach((saved, i) => {
    if (!events[i]) return;
    events[i].start = saved.start;
    events[i].end = saved.end;
    events[i].duracaoDias = saved.duracaoDias;
    events[i].horasBrutas = saved.horasBrutas;
    events[i].manuallyAdjusted = saved.manuallyAdjusted;
  });
  snap.existing.forEach((saved, i) => {
    if (!conflicts[i]) return;
    conflicts[i].start = saved.start;
    conflicts[i].end = saved.end;
    conflicts[i].manuallyAdjusted = saved.manuallyAdjusted;
    conflicts[i].actionOverride = saved.actionOverride;
  });
  modalState.checkedIndexes = new Set(snap.checkedIndexes);
  modalState.selectedItem = snap.selectedItem ? { ...snap.selectedItem } : null;
  renderPreviewSection();
  setFeedback(`Ação desfeita: ${snap.label}.`, 'is-success');
}

function syncUndoButton() {
  const btn = dialogEl?.querySelector('#mpp-btn-undo');
  if (!btn) return;
  const count = modalState.undoStack.length;
  btn.hidden = !modalState.preview;
  btn.disabled = count === 0;
  const last = count ? modalState.undoStack[count - 1] : null;
  btn.title = last
    ? `Desfazer: ${last.label} (Ctrl+Z)`
    : 'Nenhuma ação para desfazer (Ctrl+Z)';
  btn.textContent = count > 0 ? `Desfazer (${count})` : 'Desfazer';
}

function updateEventDates(idx, newStart, newEnd, { silent = false } = {}) {
  const events = modalState.preview?.events || [];
  const ev = events[idx];
  if (!ev || !newStart || !newEnd || newEnd < newStart) return false;
  pushUndoSnapshot(`ajuste de ${ev.tipo} (${ev.unitName})`);
  const duracaoDias = diffIsoDays(newStart, newEnd);
  ev.start = newStart;
  ev.end = newEnd;
  ev.duracaoDias = duracaoDias;
  ev.horasBrutas = duracaoDias * 24;
  ev.manuallyAdjusted = ev.start !== ev.origStart || ev.end !== ev.origEnd;
  modalState.checkedIndexes.add(idx);

  renderPreviewSection();
  if (!silent) {
    setFeedback(
      `${ev.tipo} sugerida de ${ev.plantName} · ${ev.unitName} ajustada para ${formatDatePtBr(ev.start)} → ${formatDatePtBr(ev.end)} (${duracaoDias} d) e marcada para inclusão.`,
      'is-success'
    );
  }
  return true;
}

function updateExistingDates(exIdx, newStart, newEnd, { silent = false } = {}) {
  const conflicts = modalState.preview?.existingConflicts || [];
  const ex = conflicts[exIdx];
  if (!ex || !newStart || !newEnd || newEnd < newStart) return false;
  pushUndoSnapshot(`reagendamento de ${ex.tipo} (#${ex.id})`);
  const duracaoDias = diffIsoDays(newStart, newEnd);
  ex.start = newStart;
  ex.end = newEnd;
  ex.manuallyAdjusted = ex.start !== ex.origStart || ex.end !== ex.origEnd;
  ex.actionOverride = 'keep';

  renderPreviewSection();
  if (!silent) {
    setFeedback(
      `${ex.tipo} existente (#${ex.id}) de ${ex.plantName} · ${ex.unitName} reagendada para ${formatDatePtBr(ex.start)} → ${formatDatePtBr(ex.end)} (${duracaoDias} d).`,
      'is-success'
    );
  }
  return true;
}

function toggleSuggestedDelete(idx) {
  const ev = modalState.preview?.events?.[idx];
  if (!ev) return;
  const wasChecked = modalState.checkedIndexes.has(idx);
  pushUndoSnapshot(`${wasChecked ? 'desmarcação' : 'inclusão'} de ${ev.tipo} (${ev.unitName})`);
  if (wasChecked) {
    modalState.checkedIndexes.delete(idx);
    setFeedback(`${ev.tipo} sugerida de ${ev.plantName} · ${ev.unitName} removida da programação.`, 'is-success');
  } else {
    modalState.checkedIndexes.add(idx);
    setFeedback(`${ev.tipo} sugerida de ${ev.plantName} · ${ev.unitName} incluída novamente.`, 'is-success');
  }
  renderPreviewSection();
}

function toggleExistingCancel(exIdx) {
  const ex = modalState.preview?.existingConflicts?.[exIdx];
  if (!ex) return;
  const current = getExistingAction(ex);
  pushUndoSnapshot(`${current === 'cancel' ? 'manutenção' : 'cancelamento'} de ${ex.tipo} (#${ex.id})`);
  if (current === 'cancel') {
    ex.actionOverride = 'keep';
    setFeedback(`${ex.tipo} existente (#${ex.id}) marcada para manter no planejamento.`, 'is-success');
  } else {
    ex.actionOverride = 'cancel';
    setFeedback(`${ex.tipo} existente (#${ex.id}) marcada para cancelar ao aplicar.`, 'is-success');
  }
  renderPreviewSection();
}

function resetEventDates(idx) {
  const events = modalState.preview?.events || [];
  const ev = events[idx];
  if (!ev || !ev.manuallyAdjusted) return;
  pushUndoSnapshot(`restauração de ${ev.tipo} (${ev.unitName})`);
  ev.start = ev.origStart;
  ev.end = ev.origEnd;
  ev.duracaoDias = ev.origDuracaoDias;
  ev.horasBrutas = ev.origHorasBrutas;
  ev.manuallyAdjusted = false;
  renderPreviewSection();
  setFeedback(`Datas originais restauradas para ${ev.tipo} de ${ev.plantName} · ${ev.unitName}.`, 'is-success');
}

function resetExistingItem(exIdx) {
  const ex = modalState.preview?.existingConflicts?.[exIdx];
  if (!ex) return;
  pushUndoSnapshot(`restauração de ${ex.tipo} (#${ex.id})`);
  ex.start = ex.origStart;
  ex.end = ex.origEnd;
  ex.manuallyAdjusted = false;
  ex.actionOverride = null;
  renderPreviewSection();
  setFeedback(`Estado e datas originais restaurados para ${ex.tipo} (#${ex.id}).`, 'is-success');
}

function resetAllAdjustedEvents() {
  const events = modalState.preview?.events || [];
  const conflicts = modalState.preview?.existingConflicts || [];
  if (!countAllManualChanges()) return;
  pushUndoSnapshot('restauração de todos os ajustes');
  let count = 0;
  for (const ev of events) {
    if (!ev.manuallyAdjusted) continue;
    ev.start = ev.origStart;
    ev.end = ev.origEnd;
    ev.duracaoDias = ev.origDuracaoDias;
    ev.horasBrutas = ev.origHorasBrutas;
    ev.manuallyAdjusted = false;
    count += 1;
  }
  for (const ex of conflicts) {
    if (!ex.manuallyAdjusted && ex.actionOverride === null) continue;
    ex.start = ex.origStart;
    ex.end = ex.origEnd;
    ex.manuallyAdjusted = false;
    ex.actionOverride = null;
    count += 1;
  }
  if (count > 0) {
    renderPreviewSection();
    setFeedback(`${count} ajuste(s) restaurado(s) para o estado original.`, 'is-success');
  }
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
        <section class="mpp-config-section" id="mpp-config-section">
          <button type="button" class="mpp-config-toggle-bar" id="mpp-config-toggle-bar" aria-expanded="true" aria-controls="mpp-config-content">
            <span class="mpp-config-toggle-left">
              <span class="mpp-config-chevron" aria-hidden="true">▾</span>
              <strong>Configuração da Reprogramação</strong>
              <span class="mpp-config-summary" id="mpp-config-summary"></span>
            </span>
            <span class="mpp-config-toggle-action" id="mpp-config-toggle-label">Recolher</span>
          </button>

          <div class="mpp-config-content" id="mpp-config-content">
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
                <span>Fator temporário (%) <small style="font-weight:400;opacity:.75;">(opcional)</small></span>
                <input type="number" id="mpp-override-factor" min="5" max="100" step="1" placeholder="Padrão da UG" />
              </label>
              <div>
                <button type="button" class="mpp-btn mpp-btn-primary" id="mpp-btn-preview" style="width:100%;">Calcular Prévia</button>
              </div>
            </div>

            <div class="mpp-types-row" role="group" aria-label="Tipos de MPP a recalcular">
              <strong style="opacity:.9;">Tipos:</strong>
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
                <span id="mpp-conflicts-badge" style="opacity:.9;">Clique em "Calcular Prévia" para verificar conflitos.</span>
              </div>
              <div class="mpp-mode-options">
                <label>
                  <input type="radio" name="mpp-apply-mode" value="keep" checked />
                  <span><strong>Manter</strong> MPPs existentes por padrão (cancelar apenas as excluídas manualmente no Gantt)</span>
                </label>
                <label>
                  <input type="radio" name="mpp-apply-mode" value="replace" />
                  <span><strong>Substituir em lote</strong> todas as MPPs existentes do período (demais manutenções como MOD, MPAIE e C. PROG são mantidas)</span>
                </label>
              </div>
            </div>
          </div>
        </section>

        <section class="mpp-preview-section" aria-label="Prévia do recálculo de MPPs">
          <div class="mpp-preview-toolbar">
            <div class="mpp-preview-toolbar-left">
              <div class="mpp-view-tabs" role="tablist" aria-label="Visualização da prévia">
                <button type="button" class="mpp-view-tab active" id="mpp-tab-gantt" role="tab" aria-selected="true" data-mpp-view="gantt">Gantt (Prévia + Existentes)</button>
                <button type="button" class="mpp-view-tab" id="mpp-tab-table" role="tab" aria-selected="false" data-mpp-view="table">Tabela</button>
              </div>
              <label class="mpp-inline-toggle" id="mpp-show-existing-wrap" title="Exibe as MPPs já programadas no período para comparação visual e ajuste no Gantt">
                <input type="checkbox" id="mpp-show-existing" checked />
                <span>Exibir MPPs existentes (<span id="mpp-existing-count">0</span>)</span>
              </label>
              <div class="mpp-preview-type-filters" id="mpp-preview-type-filters" role="group" aria-label="Filtrar visualização por tipo de MPP">
                <span class="mpp-preview-type-label">Tipos:</span>
                <label class="mpp-inline-toggle mpp-type-filter-chip" title="Mostrar/ocultar MPP0 na análise">
                  <input type="checkbox" class="mpp-view-type-chk" value="MPP0" checked />
                  <i class="mpp-dot" style="--dot-color:#FFFF00"></i>
                  <span>MPP0</span>
                </label>
                <label class="mpp-inline-toggle mpp-type-filter-chip" title="Mostrar/ocultar MPP1 na análise">
                  <input type="checkbox" class="mpp-view-type-chk" value="MPP1" checked />
                  <i class="mpp-dot" style="--dot-color:#008000"></i>
                  <span>MPP1</span>
                </label>
                <label class="mpp-inline-toggle mpp-type-filter-chip" title="Mostrar/ocultar MPP2 na análise">
                  <input type="checkbox" class="mpp-view-type-chk" value="MPP2" checked />
                  <i class="mpp-dot" style="--dot-color:#FF0000"></i>
                  <span>MPP2</span>
                </label>
              </div>
            </div>
            <div class="mpp-preview-toolbar-right">
              <button type="button" class="mpp-btn mpp-btn-sm" id="mpp-btn-undo" hidden disabled title="Desfazer última ação (Ctrl+Z)">Desfazer</button>
              <button type="button" class="mpp-btn mpp-btn-sm" id="mpp-gantt-scale-btn" hidden>Mostrar meses</button>
              <button type="button" class="mpp-btn mpp-btn-sm" id="mpp-btn-reset-all" hidden>Restaurar ajustes</button>
              <button type="button" class="mpp-btn mpp-btn-sm" id="mpp-btn-toggle-filters">Recolher filtros</button>
            </div>
          </div>

          <div class="mpp-gantt-legend" id="mpp-gantt-legend" hidden></div>

          <div class="mpp-gantt-editor-bar" id="mpp-gantt-editor-bar" hidden>
            <span class="mpp-gantt-editor-title" id="mpp-editor-title"></span>
            <label class="mpp-gantt-editor-field">
              <span>Início</span>
              <input type="date" id="mpp-editor-start" />
            </label>
            <label class="mpp-gantt-editor-field">
              <span>Término</span>
              <input type="date" id="mpp-editor-end" />
            </label>
            <span id="mpp-editor-duration" style="font-weight:600;opacity:.85;"></span>
            <div class="mpp-gantt-editor-actions">
              <button type="button" class="mpp-btn mpp-btn-sm mpp-btn-danger" id="mpp-editor-delete">Excluir</button>
              <button type="button" class="mpp-btn mpp-btn-sm" id="mpp-editor-reset" hidden>Restaurar original</button>
              <button type="button" class="mpp-btn mpp-btn-sm" id="mpp-editor-close" aria-label="Fechar edição">Fechar</button>
            </div>
          </div>

          <div class="mpp-gantt-pane" id="mpp-gantt-pane">
            <div class="mpp-gantt-scroll" id="mpp-gantt-container" tabindex="0">
              <div class="mpp-gantt-empty">Defina o período, escolha usinas/UGs/MPPs e clique em <strong>Calcular Prévia</strong> para visualizar e ajustar a programação no Gantt.</div>
            </div>
          </div>

          <div class="mpp-preview-wrap" id="mpp-table-pane" hidden>
            <table class="mpp-preview-table">
              <thead>
                <tr>
                  <th><input type="checkbox" id="mpp-check-all-rows" aria-label="Selecionar todas visíveis" /></th>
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
                <tr><td colspan="10" style="text-align:center;opacity:.75;padding:24px;">Defina o período, escolha usinas/UGs/MPPs e clique em <strong>Calcular Prévia</strong>.</td></tr>
              </tbody>
            </table>
          </div>
        </section>

        <p class="mpp-feedback" id="mpp-feedback" role="status" aria-live="polite"></p>
      </div>

      <footer class="mpp-dialog-footer">
        <span id="mpp-footer-summary" style="font-size:13.5px;opacity:.85;"></span>
        <div class="mpp-footer-actions" id="mpp-footer-actions"></div>
      </footer>
    </div>
  `;
  document.body.appendChild(dialogEl);

  updateGanttScale = bindGanttScale(
    dialogEl.querySelector('#mpp-gantt-scale-btn'),
    dialogEl.querySelector('#mpp-gantt-container')
  );

  dialogEl.addEventListener('close', () => {
    if (previewAbortController) {
      previewAbortController.abort();
      previewAbortController = null;
    }
    const tip = dialogEl.querySelector('.gantt-tooltip');
    if (tip) tip.classList.remove('visible');
  });
  dialogEl.querySelector('#mpp-btn-close').addEventListener('click', () => dialogEl.close());
  dialogEl.addEventListener('click', (e) => { if (e.target === dialogEl) dialogEl.close(); });

  dialogEl.addEventListener('keydown', (e) => {
    const tag = String(document.activeElement?.tagName || '').toUpperCase();
    const isEditable = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && String(e.key || '').toLowerCase() === 'z') {
      if (isEditable || !modalState.preview || !modalState.undoStack.length) return;
      e.preventDefault();
      e.stopPropagation();
      undoLastAction();
      return;
    }

    if (e.key !== 'Delete' || !modalState.selectedItem || modalState.previewView !== 'gantt' || isEditable) return;
    e.preventDefault();
    const { kind, idx } = modalState.selectedItem;
    if (kind === 'suggested') toggleSuggestedDelete(idx);
    else if (kind === 'existing') toggleExistingCancel(idx);
  });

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
    syncEndDateFromConcession();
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

  dialogEl.querySelectorAll('input[name="mpp-apply-mode"]').forEach((radio) => {
    radio.addEventListener('change', () => {
      if (modalState.preview) {
        renderPreviewGantt();
        renderGanttEditorBar();
        updateFooter();
      }
    });
  });

  dialogEl.querySelectorAll('[data-mpp-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      setPreviewView(btn.dataset.mppView);
    });
  });

  dialogEl.querySelector('#mpp-show-existing').addEventListener('change', (e) => {
    modalState.showExistingInGantt = e.target.checked;
    if (!modalState.showExistingInGantt && modalState.selectedItem?.kind === 'existing') {
      modalState.selectedItem = null;
    }
    if (modalState.preview) {
      renderPreviewGantt();
      renderGanttEditorBar();
    }
  });

  dialogEl.querySelector('#mpp-preview-type-filters').addEventListener('change', (e) => {
    const chk = e.target.closest('.mpp-view-type-chk');
    if (!chk) return;
    if (chk.checked) modalState.visibleTypes.add(chk.value);
    else modalState.visibleTypes.delete(chk.value);
    if (modalState.selectedItem && modalState.preview) {
      const sel = modalState.selectedItem;
      const item = sel.kind === 'existing'
        ? modalState.preview.existingConflicts?.[sel.idx]
        : modalState.preview.events?.[sel.idx];
      if (item && !modalState.visibleTypes.has(item.tipo)) {
        modalState.selectedItem = null;
      }
    }
    if (modalState.preview) renderPreviewSection();
  });

  dialogEl.querySelector('#mpp-btn-undo').addEventListener('click', () => {
    undoLastAction();
  });

  dialogEl.querySelector('#mpp-btn-reset-all').addEventListener('click', () => {
    resetAllAdjustedEvents();
  });

  const toggleConfigCollapse = () => {
    modalState.filtersCollapsed = !modalState.filtersCollapsed;
    syncFiltersCollapseUi();
  };
  dialogEl.querySelector('#mpp-config-toggle-bar').addEventListener('click', toggleConfigCollapse);
  dialogEl.querySelector('#mpp-btn-toggle-filters').addEventListener('click', toggleConfigCollapse);

  // Inline Gantt bar editor events (works for both suggested and existing MPPs)
  const editorStart = dialogEl.querySelector('#mpp-editor-start');
  const editorEnd = dialogEl.querySelector('#mpp-editor-end');

  const applyEditorDates = () => {
    const sel = modalState.selectedItem;
    if (!sel) return;
    const startVal = editorStart.value;
    const endVal = editorEnd.value;
    if (!startVal || !endVal) return;
    if (endVal < startVal) {
      setFeedback('A data de término não pode ser anterior à data de início.', 'is-error');
      return;
    }
    if (sel.kind === 'suggested') updateEventDates(sel.idx, startVal, endVal);
    else if (sel.kind === 'existing') updateExistingDates(sel.idx, startVal, endVal);
  };

  editorStart.addEventListener('change', applyEditorDates);
  editorEnd.addEventListener('change', applyEditorDates);
  dialogEl.querySelector('#mpp-editor-delete').addEventListener('click', () => {
    const sel = modalState.selectedItem;
    if (!sel) return;
    if (sel.kind === 'suggested') toggleSuggestedDelete(sel.idx);
    else if (sel.kind === 'existing') toggleExistingCancel(sel.idx);
  });
  dialogEl.querySelector('#mpp-editor-reset').addEventListener('click', () => {
    const sel = modalState.selectedItem;
    if (!sel) return;
    if (sel.kind === 'suggested') resetEventDates(sel.idx);
    else if (sel.kind === 'existing') resetExistingItem(sel.idx);
  });
  dialogEl.querySelector('#mpp-editor-close').addEventListener('click', () => {
    modalState.selectedItem = null;
    renderGanttEditorBar();
    dialogEl.querySelectorAll('.gantt-bar.mpp-bar-selected').forEach((b) => b.classList.remove('mpp-bar-selected'));
  });

  // Table interactions (checkbox, inline date edit, reset button)
  const previewBody = dialogEl.querySelector('#mpp-preview-body');
  previewBody.addEventListener('change', (e) => {
    const chk = e.target.closest('.mpp-row-chk');
    if (chk) {
      const idx = Number(chk.dataset.idx);
      const ev = modalState.preview?.events?.[idx];
      pushUndoSnapshot(`${chk.checked ? 'inclusão' : 'desmarcação'} de ${ev?.tipo || 'MPP'} (${ev?.unitName || ''})`);
      if (chk.checked) modalState.checkedIndexes.add(idx);
      else modalState.checkedIndexes.delete(idx);
      syncCheckAllCheckbox();
      renderPreviewGantt();
      renderGanttEditorBar();
      updateFooter();
      return;
    }
    const dateInput = e.target.closest('.mpp-table-date-input');
    if (dateInput) {
      const idx = Number(dateInput.dataset.idx);
      const field = dateInput.dataset.field;
      const ev = modalState.preview?.events?.[idx];
      if (!ev) return;
      const nextStart = field === 'start' ? dateInput.value : ev.start;
      const nextEnd = field === 'end' ? dateInput.value : ev.end;
      if (!nextStart || !nextEnd || nextEnd < nextStart) {
        setFeedback('A data de término deve ser igual ou posterior à data de início.', 'is-error');
        dateInput.value = ev[field];
        return;
      }
      updateEventDates(idx, nextStart, nextEnd);
    }
  });

  previewBody.addEventListener('click', (e) => {
    const resetBtn = e.target.closest('.mpp-row-reset-btn');
    if (!resetBtn) return;
    resetEventDates(Number(resetBtn.dataset.idx));
  });

  dialogEl.querySelector('#mpp-plants-all').addEventListener('click', () => {
    const plants = getVisiblePlants();
    modalState.selectedPlantIds = new Set(plants.map((p) => p.plantId));
    modalState.selectedUnitIds = new Set(plants.flatMap((p) => p.units.map((u) => u.unitId)));
    syncEndDateFromConcession();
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
    pushUndoSnapshot(checked ? 'seleção em lote das MPPs visíveis' : 'desmarcação em lote das MPPs visíveis');
    events.forEach((ev, idx) => {
      if (!modalState.visibleTypes.has(ev.tipo)) return;
      if (checked) modalState.checkedIndexes.add(idx);
      else modalState.checkedIndexes.delete(idx);
    });
    renderPreviewSection();
  });

  dialogEl.querySelector('#mpp-btn-preview').addEventListener('click', () => void runPreview());

  return dialogEl;
}

function updateConfigSummary() {
  const summaryEl = dialogEl.querySelector('#mpp-config-summary');
  if (!summaryEl) return;
  const start = fmtDia(dialogEl.querySelector('#mpp-win-start')?.value);
  const end = fmtDia(dialogEl.querySelector('#mpp-win-end')?.value);
  const tipos = getSelectedTypes().join(', ') || 'Nenhum tipo';
  const plantsCount = modalState.selectedPlantIds.size;
  const unitsCount = modalState.selectedUnitIds.size;
  const modeLabel = getSelectedMode() === 'replace' ? 'Substituir' : 'Manter';
  summaryEl.textContent = `${start} → ${end} · ${plantsCount} usina(s) · ${unitsCount} UG(s) · ${tipos} · ${modeLabel}`;
}

function syncFiltersCollapseUi() {
  const section = dialogEl.querySelector('#mpp-config-section');
  const bar = dialogEl.querySelector('#mpp-config-toggle-bar');
  const barLabel = dialogEl.querySelector('#mpp-config-toggle-label');
  const btn = dialogEl.querySelector('#mpp-btn-toggle-filters');
  const collapsed = Boolean(modalState.filtersCollapsed);
  section.classList.toggle('is-collapsed', collapsed);
  bar.setAttribute('aria-expanded', String(!collapsed));
  barLabel.textContent = collapsed ? 'Expandir' : 'Recolher';
  btn.textContent = collapsed ? 'Expandir configuração' : 'Recolher configuração';
  updateConfigSummary();
}

function setPreviewView(view) {
  modalState.previewView = view === 'table' ? 'table' : 'gantt';
  const isGantt = modalState.previewView === 'gantt';
  dialogEl.querySelectorAll('[data-mpp-view]').forEach((btn) => {
    const active = btn.dataset.mppView === modalState.previewView;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  dialogEl.querySelector('#mpp-gantt-pane').hidden = !isGantt;
  dialogEl.querySelector('#mpp-table-pane').hidden = isGantt;
  dialogEl.querySelector('#mpp-show-existing-wrap').hidden = !isGantt;
  dialogEl.querySelector('#mpp-gantt-legend').hidden = !isGantt || !modalState.preview;
  if (!isGantt) {
    dialogEl.querySelector('#mpp-gantt-editor-bar').hidden = true;
    dialogEl.querySelector('#mpp-gantt-scale-btn').hidden = true;
  } else {
    renderGanttEditorBar();
    if (modalState.preview) renderPreviewGantt();
  }
}

function syncCheckAllCheckbox() {
  const events = modalState.preview?.events || [];
  const checkAll = dialogEl.querySelector('#mpp-check-all-rows');
  if (!checkAll) return;
  const visibleIndexes = events.reduce((acc, ev, idx) => {
    if (modalState.visibleTypes.has(ev.tipo)) acc.push(idx);
    return acc;
  }, []);
  const checkedVisibleCount = visibleIndexes.filter((idx) => modalState.checkedIndexes.has(idx)).length;
  checkAll.checked = visibleIndexes.length > 0 && checkedVisibleCount === visibleIndexes.length;
  checkAll.indeterminate = checkedVisibleCount > 0 && checkedVisibleCount < visibleIndexes.length;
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
      <span>${esc(u.plantAcronym)} ${esc(u.unitName)} <small style="opacity:.7;">(${Math.round(Number(u.fatorEfetivo || 0) * 100)}%)</small></span>
    </label>
  `).join('') : '<span style="font-size:13.5px;opacity:.7;">Selecione ao menos uma usina.</span>';
  dialogEl.querySelector('#mpp-units-count').textContent = String(modalState.selectedUnitIds.size);
  updateConfigSummary();
}

function syncEndDateFromConcession() {
  const endInput = dialogEl?.querySelector('#mpp-win-end');
  if (!endInput) return;
  const selectedPlants = getVisiblePlants().filter((p) => modalState.selectedPlantIds.has(p.plantId));
  const years = selectedPlants
    .map((p) => Number(p.concessionEnd))
    .filter((y) => Number.isInteger(y) && y >= 2000 && y <= 2200);
  if (!years.length) return;
  const maxYear = Math.max(...years);
  endInput.value = `${maxYear}-12-31`;
  updateConfigSummary();
}

function renderPickers() {
  const plants = getVisiblePlants();
  const plantsList = dialogEl.querySelector('#mpp-plants-list');
  plantsList.innerHTML = plants.map((p) => `
    <label class="mpp-check-item" title="${esc(p.plantName)}${p.concessionEnd ? ` · Fim da concessão: ${p.concessionEnd}` : ''}">
      <input type="checkbox" class="mpp-plant-chk" value="${esc(p.plantId)}" ${modalState.selectedPlantIds.has(p.plantId) ? 'checked' : ''} />
      <span>${esc(p.plantAcronym)} — ${esc(p.plantName)}${p.concessionEnd ? ` <small style="opacity:.65;">(${p.concessionEnd})</small>` : ''}</span>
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
  return dialogEl.querySelector('input[name="mpp-apply-mode"]:checked')?.value || 'keep';
}

function getSelectedTypes() {
  return [...dialogEl.querySelectorAll('.mpp-type-chk:checked')].map((el) => el.value);
}

function getSelectedPreviewEvents() {
  const all = modalState.preview?.events || [];
  return all.filter((_, idx) => modalState.checkedIndexes.has(idx));
}

function renderGanttEditorBar() {
  const bar = dialogEl.querySelector('#mpp-gantt-editor-bar');
  const sel = modalState.selectedItem;
  if (!sel || modalState.previewView !== 'gantt' || !modalState.preview) {
    bar.hidden = true;
    return;
  }

  const titleEl = dialogEl.querySelector('#mpp-editor-title');
  const startEl = dialogEl.querySelector('#mpp-editor-start');
  const endEl = dialogEl.querySelector('#mpp-editor-end');
  const durationEl = dialogEl.querySelector('#mpp-editor-duration');
  const deleteBtn = dialogEl.querySelector('#mpp-editor-delete');
  const resetBtn = dialogEl.querySelector('#mpp-editor-reset');

  if (sel.kind === 'suggested') {
    const ev = modalState.preview.events?.[sel.idx];
    if (!ev) {
      bar.hidden = true;
      return;
    }
    const isChecked = modalState.checkedIndexes.has(sel.idx);
    const badges = [];
    if (isChecked) badges.push('<span class="mpp-badge-kept">Selecionada</span>');
    else badges.push('<span class="mpp-existing-tag">Não selecionada</span>');
    if (ev.manuallyAdjusted) badges.push('<span class="mpp-badge-adjusted">Ajustada</span>');
    titleEl.innerHTML = `${esc(ev.plantName)} · ${esc(ev.unitName)} · <strong>${esc(ev.tipo)}</strong> <span class="mpp-auto-tag">Sugerida</span> ${badges.join(' ')}`;
    startEl.value = ev.start || '';
    endEl.value = ev.end || '';
    durationEl.textContent = `${Number(ev.duracaoDias) || diffIsoDays(ev.start, ev.end)} d`;
    deleteBtn.textContent = isChecked ? 'Desmarcar' : 'Incluir no plano';
    deleteBtn.classList.toggle('mpp-btn-danger', isChecked);
    deleteBtn.classList.toggle('mpp-btn-primary', !isChecked);
    resetBtn.hidden = !ev.manuallyAdjusted;
    bar.hidden = false;
    return;
  }

  if (sel.kind === 'existing') {
    const ex = modalState.preview.existingConflicts?.[sel.idx];
    if (!ex) {
      bar.hidden = true;
      return;
    }
    const action = getExistingAction(ex);
    const statusBadge = action === 'cancel'
      ? '<span class="mpp-badge-cancel">Será cancelada</span>'
      : action === 'reschedule'
        ? '<span class="mpp-badge-adjusted">Reagendada</span>'
        : '<span class="mpp-badge-kept">Mantida</span>';
    titleEl.innerHTML = `${esc(ex.plantName)} · ${esc(ex.unitName)} · <strong>${esc(ex.tipo)}</strong> <span class="mpp-existing-tag">Existente #${esc(ex.id)}</span> ${statusBadge}`;
    startEl.value = ex.start || '';
    endEl.value = ex.end || '';
    durationEl.textContent = `${diffIsoDays(ex.start, ex.end)} d`;
    deleteBtn.textContent = action === 'cancel' ? 'Manter no plano' : 'Excluir (Cancelar)';
    deleteBtn.classList.toggle('mpp-btn-danger', action !== 'cancel');
    deleteBtn.classList.toggle('mpp-btn-primary', action === 'cancel');
    resetBtn.hidden = !ex.manuallyAdjusted && ex.actionOverride === null;
    bar.hidden = false;
  }
}

function renderGanttLegend() {
  const legend = dialogEl.querySelector('#mpp-gantt-legend');
  const preview = modalState.preview;
  if (!preview || modalState.previewView !== 'gantt') {
    legend.hidden = true;
    return;
  }
  const typesPresent = [...new Set([
    ...(preview.events || []).filter((e) => modalState.visibleTypes.has(e.tipo)).map((e) => e.tipo),
    ...(modalState.showExistingInGantt ? (preview.existingConflicts || []).filter((c) => modalState.visibleTypes.has(c.tipo)).map((c) => c.tipo) : [])
  ])];
  const typeSwatches = ['MPP0', 'MPP1', 'MPP2']
    .filter((t) => typesPresent.includes(t))
    .map((t) => `<span class="mpp-legend-item"><i class="mpp-legend-swatch is-suggested" style="--swatch-color:${maintenanceBarColor(t)}"></i>${t} sugerida</span>`)
    .join('');

  legend.hidden = false;
  legend.innerHTML = `
    ${typeSwatches}
    <span class="mpp-legend-item"><i class="mpp-legend-swatch is-included"></i>Selecionada p/ gravar</span>
    <span class="mpp-legend-item"><i class="mpp-legend-swatch is-existing"></i>Existente (mantida)</span>
    <span class="mpp-legend-item"><i class="mpp-legend-swatch is-adjusted"></i>Reagendada / Ajustada</span>
    <span class="mpp-legend-item"><i class="mpp-legend-swatch is-canceled"></i>A cancelar</span>
    <span class="mpp-legend-hint">As sugeridas iniciam desmarcadas: arraste ou clique para incluir/reagendar, ou exclua existentes.</span>
  `;
}

function renderPreviewGantt() {
  const container = dialogEl.querySelector('#mpp-gantt-container');
  const preview = modalState.preview;
  renderGanttLegend();

  if (!preview) {
    updateGanttScale(false);
    container.innerHTML = '<div class="mpp-gantt-empty">Defina o período, escolha usinas/UGs/MPPs e clique em <strong>Calcular Prévia</strong> para visualizar e ajustar a programação no Gantt.</div>';
    return;
  }

  const events = preview.events || [];
  const allExisting = preview.existingConflicts || [];
  const visibleSuggestedEntries = events
    .map((ev, idx) => ({ ev, idx }))
    .filter(({ ev }) => modalState.visibleTypes.has(ev.tipo));
  const visibleExistingEntries = modalState.showExistingInGantt
    ? allExisting
      .map((ex, exIdx) => ({ ex, exIdx }))
      .filter(({ ex }) => modalState.visibleTypes.has(ex.tipo))
    : [];

  if (!visibleSuggestedEntries.length && !visibleExistingEntries.length) {
    updateGanttScale(false);
    const emptyMsg = !modalState.visibleTypes.size
      ? 'Marque ao menos um tipo (MPP0, MPP1 ou MPP2) na barra acima para visualizar o Gantt.'
      : 'Nenhuma MPP sugerida ou existente encontrada para os tipos selecionados na janela informada.';
    container.innerHTML = `<div class="mpp-gantt-empty">${emptyMsg}</div>`;
    return;
  }

  const allYears = [
    isoYear(preview.windowStart),
    isoYear(preview.windowEnd),
    ...visibleSuggestedEntries.flatMap(({ ev }) => [isoYear(ev.start), isoYear(ev.end)]),
    ...visibleExistingEntries.flatMap(({ ex }) => [isoYear(ex.start), isoYear(ex.end)])
  ].filter(Boolean);
  const startYear = Math.min(...allYears);
  const endYear = Math.max(...allYears);

  const isGanttVisible = modalState.previewView === 'gantt';
  updateGanttScale(isGanttVisible && startYear < endYear);

  const calendar = ganttCalendar(startYear, endYear);
  const groupsMap = new Map();

  const ensureGroup = (plantId, plantName, unitId, unitName) => {
    const key = `${plantId}:${unitId}`;
    if (!groupsMap.has(key)) {
      groupsMap.set(key, {
        plantId,
        plantName,
        unitId,
        unitName,
        suggestedCount: 0,
        existingCount: 0,
        items: []
      });
    }
    return groupsMap.get(key);
  };

  visibleSuggestedEntries.forEach(({ ev, idx }) => {
    const group = ensureGroup(ev.plantId, ev.plantName, ev.unitId, ev.unitName);
    group.suggestedCount += 1;
    group.items.push({
      kind: 'suggested',
      idx,
      start: ev.start,
      end: ev.end,
      durationDays: Number(ev.duracaoDias) || diffIsoDays(ev.start, ev.end),
      event: ev
    });
  });

  visibleExistingEntries.forEach(({ ex, exIdx }) => {
    const group = ensureGroup(ex.plantId, ex.plantName, ex.unitId, ex.unitName);
    group.existingCount += 1;
    group.items.push({
      kind: 'existing',
      exIdx,
      start: ex.start,
      end: ex.end,
      durationDays: diffIsoDays(ex.start, ex.end),
      conflict: ex
    });
  });

  const groups = [...groupsMap.values()].sort((a, b) => (
    String(a.plantName || '').localeCompare(String(b.plantName || ''), 'pt-BR', { numeric: true })
    || String(a.unitName || '').localeCompare(String(b.unitName || ''), 'pt-BR', { numeric: true })
  ));

  const prevScrollLeft = container.scrollLeft;
  const prevScrollTop = container.scrollTop;

  container.innerHTML = `<div class="gantt" style="${calendar.style}">
    <div class="gantt-head">
      <div class="gantt-label-head">UHE / UG</div>
      <div class="gantt-months">${calendar.monthLabels}</div>
      <div class="gantt-years">${calendar.yearLabels}</div>
    </div>
    ${groups.map((group) => {
      const lanes = assignGanttLanes(group.items, startYear, { endYear, trackHeight: 58 });
      const bars = [...group.items]
        .sort((a, b) => (a.kind === 'existing' ? -1 : 1) || (b.durationDays - a.durationDays))
        .map((item) => {
          const pos = lanes.get(item) || { top: 20, height: 18, leftPct: 0, widthPct: 1 };
          if (item.kind === 'existing') {
            const ex = item.conflict;
            const action = getExistingAction(ex);
            const isSelected = modalState.selectedItem?.kind === 'existing' && modalState.selectedItem.idx === item.exIdx;
            const classes = [
              'gantt-bar',
              'gantt-grouped-bar',
              'mpp-bar-existing',
              action === 'cancel' ? 'is-will-replace' : '',
              action === 'keep' ? 'is-kept' : '',
              action === 'reschedule' ? 'mpp-bar-adjusted' : '',
              isSelected ? 'mpp-bar-selected' : ''
            ].filter(Boolean).join(' ');
            const actionLabel = action === 'cancel' ? 'a cancelar' : action === 'reschedule' ? 'reagendada' : 'mantida';
            const aria = `${ex.tipo} existente (#${ex.id}, ${actionLabel}) — ${fmtDia(ex.start)} a ${fmtDia(ex.end)} (${item.durationDays} d)`;
            return `<button class="${classes}" type="button" data-gantt-draggable="1" data-mpp-kind="existing" data-mpp-existing-idx="${item.exIdx}" style="--start:${pos.leftPct}%;--width:${pos.widthPct}%;--bar-top:${pos.top}px;--bar-height:${pos.height}px;--bar-color:${maintenanceBarColor(ex.tipo)}" aria-label="${esc(aria)}"></button>`;
          }
          const ev = item.event;
          const isChecked = modalState.checkedIndexes.has(item.idx);
          const isSelected = modalState.selectedItem?.kind === 'suggested' && modalState.selectedItem.idx === item.idx;
          const classes = [
            'gantt-bar',
            'gantt-grouped-bar',
            'mpp-bar-suggested',
            isChecked ? 'mpp-bar-included' : 'mpp-bar-pending',
            ev.manuallyAdjusted ? 'mpp-bar-adjusted' : '',
            isSelected ? 'mpp-bar-selected' : ''
          ].filter(Boolean).join(' ');
          const aria = `${ev.tipo} sugerida${ev.manuallyAdjusted ? ' (ajustada)' : ''}${isChecked ? ' (selecionada)' : ' (não selecionada)'} — ${fmtDia(ev.start)} a ${fmtDia(ev.end)} (${item.durationDays} d)`;
          return `<button class="${classes}" type="button" data-gantt-draggable="1" data-mpp-kind="suggested" data-mpp-idx="${item.idx}" style="--start:${pos.leftPct}%;--width:${pos.widthPct}%;--bar-top:${pos.top}px;--bar-height:${pos.height}px;--bar-color:${maintenanceBarColor(ev.tipo)}" aria-label="${esc(aria)}"></button>`;
        }).join('');
      const metaParts = [];
      if (group.suggestedCount) metaParts.push(`${group.suggestedCount} sug.`);
      if (group.existingCount) metaParts.push(`${group.existingCount} exist.`);
      return `<div class="gantt-row gantt-grouped-row" data-plant-id="${group.plantId}" data-unit-id="${group.unitId}">
        <div class="gantt-label"><strong>${esc(group.unitName)}</strong><span>${esc(group.plantName)} · ${metaParts.join(' · ')}</span></div>
        <div class="gantt-track">${calendar.todayLine}${bars}</div>
      </div>`;
    }).join('')}
  </div>`;

  container.scrollLeft = prevScrollLeft;
  container.scrollTop = prevScrollTop;

  // Click on any bar (suggested or existing) opens inline editor bar
  container.querySelectorAll('.gantt-bar[data-mpp-kind]').forEach((bar) => {
    bar.addEventListener('click', () => {
      const kind = bar.dataset.mppKind;
      const idx = kind === 'existing' ? Number(bar.dataset.mppExistingIdx) : Number(bar.dataset.mppIdx);
      const isSame = modalState.selectedItem?.kind === kind && modalState.selectedItem.idx === idx;
      modalState.selectedItem = isSame ? null : { kind, idx };
      container.querySelectorAll('.gantt-bar.mpp-bar-selected').forEach((b) => b.classList.remove('mpp-bar-selected'));
      if (modalState.selectedItem) bar.classList.add('mpp-bar-selected');
      renderGanttEditorBar();
    });
  });

  // Rich tooltip on hover/focus
  bindScrollableGanttTooltip(container, '.gantt-bar', (bar) => {
    const kind = bar.dataset.mppKind;
    if (kind === 'existing') {
      const ex = allExisting[Number(bar.dataset.mppExistingIdx)];
      if (!ex) return null;
      const days = diffIsoDays(ex.start, ex.end);
      const action = getExistingAction(ex);
      const actionBadge = action === 'cancel'
        ? 'Será cancelada'
        : action === 'reschedule'
          ? 'Reagendada'
          : 'Mantida';
      const actionNote = action === 'cancel'
        ? 'Será cancelada ao aplicar. Arraste para reagendar ou clique para manter.'
        : action === 'reschedule'
          ? `Será reprogramada no plano oficial (original: ${fmtDia(ex.origStart)} → ${fmtDia(ex.origEnd)}).`
          : 'Será mantida no plano oficial. Arraste para reagendar ou clique para cancelar.';
      return {
        accent: maintenanceBarColor(ex.tipo),
        content: () => `
          <div class="gantt-tooltip-head">
            <strong>${esc(ex.tipo)} · Existente (#${esc(ex.id)})</strong>
            <span>${esc(actionBadge)}</span>
          </div>
          <div class="gantt-tooltip-meta">${esc(ex.plantName)} · ${esc(ex.unitName)}</div>
          <div class="gantt-tooltip-dates">${esc(fmtDia(ex.start))} → ${esc(fmtDia(ex.end))} (${days} d)</div>
          <div class="gantt-tooltip-meta">Status atual: ${esc(ex.status || 'Planejado')} · Origem: ${ex.isAutoGenerated ? 'Auto' : 'Manual'}</div>
          <div class="gantt-tooltip-obs">${esc(actionNote)}</div>
        `
      };
    }

    const idx = Number(bar.dataset.mppIdx);
    const ev = events[idx];
    if (!ev) return null;
    const days = Number(ev.duracaoDias) || diffIsoDays(ev.start, ev.end);
    const isChecked = modalState.checkedIndexes.has(idx);
    return {
      accent: maintenanceBarColor(ev.tipo),
      content: () => `
        <div class="gantt-tooltip-head">
          <strong>${esc(ev.tipo)} · Sugerida${ev.manuallyAdjusted ? ' (Ajustada)' : ''}</strong>
          <span>${isChecked ? 'Selecionada' : 'Não selecionada'}</span>
        </div>
        <div class="gantt-tooltip-meta">${esc(ev.plantName)} · ${esc(ev.unitName)}</div>
        <div class="gantt-tooltip-dates">${esc(fmtDia(ev.start))} → ${esc(fmtDia(ev.end))} (${days} d)</div>
        ${ev.manuallyAdjusted ? `<div class="gantt-tooltip-meta">Sugestão original: ${esc(fmtDia(ev.origStart))} → ${esc(fmtDia(ev.origEnd))}</div>` : ''}
        <div class="gantt-tooltip-meta">Última manut.: ${esc(fmtDia(ev.ultimaManutencaoBase))} · Fator: ${ev.usaFator ? `${Math.round(Number(ev.fatorUtilizacao || 0) * 100)}%` : 'Fixo'}</div>
        ${ev.atrasada ? `<div class="gantt-tooltip-meta">Vencimento original: ${esc(fmtDia(ev.dataVencimentoOriginal))}</div>` : ''}
        <div class="gantt-tooltip-obs">${isChecked ? 'Selecionada para gravação. Arraste para reagendar ou clique para editar/desmarcar.' : 'Não selecionada. Arraste para ajustar e incluir, ou clique para incluir na programação.'}</div>
      `
    };
  });

  // Drag & resize on BOTH suggested and existing bars
  attachGanttDrag({
    container,
    year: startYear,
    endYear,
    getItem: (bar) => {
      const kind = bar.dataset.mppKind;
      if (kind === 'suggested') {
        const idx = Number(bar.dataset.mppIdx);
        const ev = events[idx];
        return ev ? { kind: 'suggested', idx, start: ev.start, end: ev.end } : null;
      }
      if (kind === 'existing') {
        const idx = Number(bar.dataset.mppExistingIdx);
        const ex = allExisting[idx];
        return ex ? { kind: 'existing', idx, start: ex.start, end: ex.end } : null;
      }
      return null;
    },
    onDrop: ({ item, newStart, newEnd }) => {
      modalState.selectedItem = { kind: item.kind, idx: item.idx };
      if (item.kind === 'suggested') updateEventDates(item.idx, newStart, newEnd);
      else if (item.kind === 'existing') updateExistingDates(item.idx, newStart, newEnd);
    }
  });
}

function renderPreviewTable() {
  const tbody = dialogEl.querySelector('#mpp-preview-body');
  const badge = dialogEl.querySelector('#mpp-conflicts-badge');
  const existingCountEl = dialogEl.querySelector('#mpp-existing-count');
  const preview = modalState.preview;
  if (!preview) {
    tbody.innerHTML = '<tr><td colspan="10" style="text-align:center;opacity:.75;padding:24px;">Defina o período, escolha usinas/UGs/MPPs e clique em <strong>Calcular Prévia</strong>.</td></tr>';
    badge.textContent = 'Clique em "Calcular Prévia" para verificar conflitos.';
    existingCountEl.textContent = '0';
    syncCheckAllCheckbox();
    updateFooter();
    return;
  }

  const cCount = Number(preview.existingConflictsCount) || 0;
  existingCountEl.textContent = String(cCount);
  badge.innerHTML = cCount > 0
    ? `<strong>${cCount}</strong> MPP(s) existente(s) encontrada(s) neste período para as UGs/tipos selecionados.`
    : 'Nenhuma MPP existente encontrada neste período para as UGs/tipos selecionados.';

  const events = preview.events || [];
  const visibleRows = events
    .map((ev, idx) => ({ ev, idx }))
    .filter(({ ev }) => modalState.visibleTypes.has(ev.tipo));
  if (!visibleRows.length) {
    tbody.innerHTML = '<tr><td colspan="10" style="text-align:center;opacity:.75;padding:24px;">Nenhuma MPP prevista para os tipos selecionados na janela informada.</td></tr>';
    syncCheckAllCheckbox();
    updateFooter();
    return;
  }

  tbody.innerHTML = visibleRows.map(({ ev, idx }) => {
    const isChecked = modalState.checkedIndexes.has(idx);
    const rowClasses = [
      ev.manuallyAdjusted ? 'is-adjusted' : '',
      isChecked ? 'is-included' : 'is-pending'
    ].filter(Boolean).join(' ');
    const obsParts = [];
    if (ev.manuallyAdjusted) {
      obsParts.push(`<span class="mpp-badge-adjusted" title="Sugestão original: ${esc(fmtDia(ev.origStart))} → ${esc(fmtDia(ev.origEnd))}">Ajustada</span> <button type="button" class="mpp-link-btn mpp-row-reset-btn" data-idx="${idx}">Restaurar</button>`);
    }
    if (ev.atrasada) {
      obsParts.push(`<span class="mpp-badge-late" title="Vencimento original: ${esc(fmtDia(ev.dataVencimentoOriginal))}">Vencida (${esc(fmtDia(ev.dataVencimentoOriginal))})</span>`);
    }
    if (!obsParts.length) obsParts.push('No prazo');

    return `
      <tr class="${rowClasses}">
        <td><input type="checkbox" class="mpp-row-chk" data-idx="${idx}" ${isChecked ? 'checked' : ''} /></td>
        <td><strong>${esc(ev.plantName)}</strong></td>
        <td>${esc(ev.unitName)}</td>
        <td><strong>${esc(ev.tipo)}</strong> <span class="mpp-auto-tag">Auto</span></td>
        <td>${esc(fmtDia(ev.ultimaManutencaoBase))}</td>
        <td>${ev.usaFator ? `${Math.round(Number(ev.fatorUtilizacao || 0) * 100)}%` : 'Fixo'}</td>
        <td><input type="date" class="mpp-table-date-input" data-idx="${idx}" data-field="start" value="${esc(ev.start)}" aria-label="Início de ${esc(ev.tipo)} ${esc(ev.unitName)}" /></td>
        <td><input type="date" class="mpp-table-date-input" data-idx="${idx}" data-field="end" value="${esc(ev.end)}" aria-label="Término de ${esc(ev.tipo)} ${esc(ev.unitName)}" /></td>
        <td>${Number(ev.duracaoDias) || diffIsoDays(ev.start, ev.end)} d</td>
        <td>${obsParts.join(' ')}</td>
      </tr>
    `;
  }).join('');

  syncCheckAllCheckbox();
  updateFooter();
}

function renderPreviewSection() {
  const resetAllBtn = dialogEl.querySelector('#mpp-btn-reset-all');
  const changedCount = countAllManualChanges();
  resetAllBtn.hidden = changedCount === 0;
  resetAllBtn.textContent = changedCount > 1
    ? `Restaurar ${changedCount} ajustes`
    : 'Restaurar ajuste';

  syncUndoButton();
  renderPreviewTable();
  renderPreviewGantt();
  renderGanttEditorBar();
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
  const adjustedSelected = selected.filter((e) => e.manuallyAdjusted).length;
  const existingSummary = getExistingPlanSummary();

  const summaryParts = [];
  if (selected.length) {
    summaryParts.push(`${selected.length} nova(s) em ${uniquePlants.length} usina(s)${adjustedSelected ? ` (${adjustedSelected} ajustada(s))` : ''}`);
  }
  if (modalState.context === 'planning') {
    if (existingSummary.updates.length) summaryParts.push(`${existingSummary.updates.length} existente(s) reagendada(s)`);
    if (existingSummary.cancelIds.length) summaryParts.push(`${existingSummary.cancelIds.length} existente(s) a cancelar`);
  }
  summaryEl.textContent = summaryParts.length ? summaryParts.join(' · ') : 'Nenhuma alteração selecionada';

  const hasBatch = Boolean(modalState.options.canEdit && typeof modalState.options.onSaveScenariosBatch === 'function');
  if (!footerControls || footerControls.context !== modalState.context || (modalState.context === 'fid' && footerControls.hasBatch !== hasBatch)) {
    buildFooterControls();
  }

  if (modalState.context === 'planning') {
    const hasAnyAction = selected.length > 0 || existingSummary.updates.length > 0 || existingSummary.cancelIds.length > 0;
    footerControls.applyBtn.disabled = !hasAnyAction;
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

    preview.events = (preview.events || []).map((ev) => ({
      ...ev,
      origStart: ev.start,
      origEnd: ev.end,
      origDuracaoDias: ev.duracaoDias,
      origHorasBrutas: ev.horasBrutas,
      manuallyAdjusted: false
    }));

    preview.existingConflicts = (preview.existingConflicts || []).map((ex) => ({
      ...ex,
      origStart: ex.start,
      origEnd: ex.end,
      manuallyAdjusted: false,
      actionOverride: null
    }));

    modalState.preview = preview;
    modalState.selectedItem = null;
    modalState.checkedIndexes = new Set();
    modalState.undoStack = [];
    modalState.visibleTypes = new Set(preview.tipos || ['MPP0', 'MPP1', 'MPP2']);
    dialogEl.querySelectorAll('.mpp-view-type-chk').forEach((chk) => {
      chk.checked = modalState.visibleTypes.has(chk.value);
    });
    updateConfigSummary();
    renderPreviewSection();
    setFeedback(
      `${preview.events.length} MPP(s) calculada(s) para ${preview.selectedUnitsCount} UG(s)${preview.existingConflictsCount ? ` · ${preview.existingConflictsCount} existente(s) no período` : ''} — todas iniciam desmarcadas para análise segura.`,
      'is-success'
    );
  } catch (err) {
    if (err?.name === 'AbortError') return;
    setFeedback(err.message, 'is-error');
  } finally {
    btn.disabled = false;
  }
}

async function applyToPlanning(btn) {
  const selected = getSelectedPreviewEvents();
  const { updates: existingUpdates, cancelIds: existingCancelIds, keepIds: existingKeepIds } = getExistingPlanSummary();
  if (!selected.length && !existingUpdates.length && !existingCancelIds.length) return;

  const mode = getSelectedMode();
  const actionSummary = [];
  if (selected.length) actionSummary.push(`criar ${selected.length} MPP(s)`);
  if (existingUpdates.length) actionSummary.push(`reagendar ${existingUpdates.length} MPP(s) existente(s)`);
  if (existingCancelIds.length) actionSummary.push(`cancelar ${existingCancelIds.length} MPP(s) existente(s)`);
  const confirmMsg = `Esta ação irá ${actionSummary.join(', ')} no planejamento oficial. Deseja confirmar?`;

  const confirmed = await confirmAction({
    title: 'Gravar MPPs no Planejamento Oficial',
    message: confirmMsg,
    confirmLabel: 'Gravar alterações',
    variant: existingCancelIds.length > 0 ? 'danger' : 'primary'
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
      events: selected,
      existingUpdates,
      existingCancelIds,
      existingKeepIds
    });
    const resultParts = [];
    if (res.createdCount) resultParts.push(`${res.createdCount} criada(s)`);
    if (res.updatedCount) resultParts.push(`${res.updatedCount} reagendada(s)`);
    if (res.replacedCount) resultParts.push(`${res.replacedCount} cancelada(s)`);
    setFeedback(
      resultParts.length ? `Planejamento atualizado: ${resultParts.join(', ')}.` : 'Planejamento atualizado.',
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
  modalState.selectedItem = null;
  modalState.undoStack = [];
  modalState.filtersCollapsed = false;
  modalState.showExistingInGantt = true;
  modalState.visibleTypes = new Set(['MPP0', 'MPP1', 'MPP2']);
  footerControls = null;

  dlg.querySelector('#mpp-show-existing').checked = true;
  dlg.querySelectorAll('.mpp-view-type-chk').forEach((chk) => { chk.checked = true; });
  const keepRadio = dlg.querySelector('input[name="mpp-apply-mode"][value="keep"]');
  if (keepRadio) keepRadio.checked = true;
  syncFiltersCollapseUi();
  setPreviewView('gantt');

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

  renderPreviewSection();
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
    syncEndDateFromConcession();
    renderPickers();
    setFeedback('');
  } catch (err) {
    setFeedback(err.message, 'is-error');
  }
}
