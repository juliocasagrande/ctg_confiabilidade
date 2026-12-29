/**
 * Orquestração de UI, validação, permissões e ciclo de vida do cache local
 * da prévia de fechamento SAGER na página existente /forecast.html.
 */

import {
  canAccessSager,
  getSagerAllowedPlants,
  getCurrentUser,
  refreshSessionAuthorization
} from './auth-session.js?v=20261217-aji-page';
import {
  saveSagerSnapshot,
  loadSagerSnapshot,
  clearSagerSnapshot,
  validateCachedSnapshot,
  subscribeSagerCacheSync
} from './forecast-sager-cache.mjs';

const MONTH_SHORT = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];

const escapeHtml = (v) => String(v ?? '').replace(/[&<>"']/g, (ch) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
));

const fmtNum = (v, d = 2) => (Number.isFinite(Number(v))
  ? Number(v).toLocaleString('pt-BR', { minimumFractionDigits: d, maximumFractionDigits: d })
  : '—');

export function formatCompetenceLabel(ym) {
  const match = String(ym || '').match(/^(\d{4})-(0[1-9]|1[0-2])$/);
  if (!match) return ym || '—';
  return `${MONTH_SHORT[Number(match[2]) - 1]}/${match[1]}`;
}

export function formatCutoffShort(iso) {
  const match = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!match) return iso || '—';
  return `${match[3]}/${match[2]}/${match[1]} ${match[4]}:${match[5]}`;
}

function isoToDatetimeLocal(iso) {
  const match = String(iso || '').match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/);
  return match ? `${match[1]}T${match[2]}` : '';
}

function datetimeLocalToSaoPauloIso(val) {
  const match = String(val || '').trim().match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::(\d{2}))?$/);
  if (!match) return '';
  return `${match[1]}T${match[2]}:${match[3] || '00'}-03:00`;
}

async function computeScopeKeyClient(userId) {
  const raw = new TextEncoder().encode(`sager-scope:${userId}`);
  if (typeof crypto !== 'undefined' && crypto.subtle?.digest) {
    const hash = await crypto.subtle.digest('SHA-256', raw);
    return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('').slice(0, 24);
  }
  return `u-${userId}`;
}

async function computePermissionHashClient(userId, allowedPlantIds) {
  const sorted = [...allowedPlantIds].sort((a, b) => a - b).join(',');
  const raw = new TextEncoder().encode(`${userId}|${sorted}`);
  if (typeof crypto !== 'undefined' && crypto.subtle?.digest) {
    const hash = await crypto.subtle.digest('SHA-256', raw);
    return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('').slice(0, 24);
  }
  return `${userId}:${sorted}`;
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error('Não foi possível ler o arquivo selecionado.'));
    reader.readAsDataURL(file);
  });
}

async function postSagerJson(endpoint, body) {
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify(body)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw Object.assign(
      new Error(data?.error || `Falha na operação SAGER (HTTP ${response.status}).`),
      { statusCode: response.status, payload: data }
    );
  }
  return data;
}

/**
 * Inicializa o controlador SAGER na página /forecast.html.
 */
export function createForecastSagerController({
  getOfficialBaseMonth,
  getSelectedYear,
  onSelectYear,
  onSnapshotChange
}) {
  const headerActions = document.querySelector('#forecast-sager-header-actions');
  const triggerBtn = document.querySelector('#btn-sager-preview');
  const triggerLabel = document.querySelector('#btn-sager-preview-label');
  const activePill = document.querySelector('#sager-active-pill');
  const dialog = document.querySelector('#sager-preview-dialog');
  const closeBtn = document.querySelector('#btn-sager-dialog-close');
  const cancelBtn = document.querySelector('#btn-sager-cancel');
  const applyBtn = document.querySelector('#btn-sager-apply');
  const dropzone = document.querySelector('#sager-dropzone');
  const dropzoneTitle = document.querySelector('#sager-dropzone-title');
  const fileInput = document.querySelector('#sager-file-input');
  const feedbackEl = document.querySelector('#sager-feedback');
  const inspectSection = document.querySelector('#sager-inspect-section');
  const summaryGrid = document.querySelector('#sager-summary-grid');
  const cutoffInput = document.querySelector('#sager-cutoff-input');
  const cutoffHint = document.querySelector('#sager-cutoff-hint');
  const cutoffConfirm = document.querySelector('#sager-cutoff-confirm');
  const plantsReview = document.querySelector('#sager-plants-review');
  const activeBanner = document.querySelector('#sager-active-banner');
  const activeBannerTitle = document.querySelector('#sager-active-banner-title');
  const activeBannerMeta = document.querySelector('#sager-active-banner-meta');
  const toggleDetailsBtn = document.querySelector('#btn-sager-toggle-details');
  const removeBtn = document.querySelector('#btn-sager-remove');
  const detailsPanel = document.querySelector('#sager-details-panel');
  const detailsMeta = document.querySelector('#sager-details-meta');
  const detailsTbody = document.querySelector('#sager-details-tbody');

  let activeSnapshot = null;
  let pendingFile = null;
  let pendingFileBase64 = null;
  let lastInspection = null;
  let busy = false;
  let currentScopeKey = null;
  let currentPermissionHash = null;
  let authorized = false;
  let unsubscribeSync = null;

  function showFeedback(message, tone = 'info') {
    if (!feedbackEl) return;
    if (!message) {
      feedbackEl.hidden = true;
      feedbackEl.textContent = '';
      feedbackEl.className = 'sager-feedback';
      return;
    }
    feedbackEl.hidden = false;
    feedbackEl.textContent = message;
    feedbackEl.className = `sager-feedback${tone === 'error' ? ' is-error' : tone === 'warning' ? ' is-warning' : ''}`;
  }

  function updateHeaderUi() {
    if (!headerActions || !triggerBtn) return;
    headerActions.hidden = !authorized;
    triggerBtn.hidden = !authorized;
    if (!authorized) {
      if (activePill) activePill.hidden = true;
      return;
    }
    triggerBtn.disabled = busy;
    triggerBtn.classList.toggle('is-active', Boolean(activeSnapshot));
    if (triggerLabel) {
      triggerLabel.textContent = busy ? 'SAGER — importando' : 'SAGER';
    }
    if (activePill) {
      if (activeSnapshot) {
        const comp = formatCompetenceLabel(activeSnapshot.month);
        const cutoffStr = formatCutoffShort(activeSnapshot.cutoff);
        const units = activeSnapshot.coverage?.unitCount || 0;
        activePill.textContent = `Prévia SAGER · ${comp} · corte ${cutoffStr} · ${units} UGs`;
        activePill.title = `Simulação local SAGER (${activeSnapshot.modelVersion}) · não altera base oficial`;
        activePill.hidden = false;
      } else {
        activePill.hidden = true;
        activePill.textContent = '';
      }
    }
  }

  function renderActiveDetails() {
    if (!activeBanner || !detailsPanel) return;
    if (!activeSnapshot) {
      activeBanner.hidden = true;
      detailsPanel.hidden = true;
      if (toggleDetailsBtn) toggleDetailsBtn.setAttribute('aria-expanded', 'false');
      return;
    }
    activeBanner.hidden = false;
    activeBannerTitle.textContent = `Prévia SAGER ativa · ${formatCompetenceLabel(activeSnapshot.month)}`;
    activeBannerMeta.textContent = `Corte confirmado: ${formatCutoffShort(activeSnapshot.cutoff)} · ${activeSnapshot.coverage?.plantCount || 0} UHE(s) / ${activeSnapshot.coverage?.unitCount || 0} UG(s) · Modelo ${activeSnapshot.modelVersion}`;

    if (detailsMeta && detailsTbody) {
      detailsMeta.textContent = `Arquivo: ${activeSnapshot.source?.fileName || '—'} · Cobertura: ${activeSnapshot.coverage?.partial ? 'Parcial (demais UHEs na base oficial)' : 'Completa'} · Expiração do cache: ${new Date(activeSnapshot.expiresAt).toLocaleString('pt-BR')}`;
      detailsTbody.innerHTML = (activeSnapshot.unitHours || []).map((u) => `
        <tr>
          <th scope="row">${escapeHtml(`${u.sigla || u.usina || ''} · ${u.unitName}`)}</th>
          <td>${fmtNum(u.potencia_ug_mw, 1)}</td>
          <td>${fmtNum(u.total?.HP, 2)}</td>
          <td>${fmtNum(u.total?.HS, 2)}</td>
          <td>${fmtNum(u.total?.HRD, 2)}</td>
          <td>${fmtNum(u.total?.HDCE, 2)}</td>
          <td>${fmtNum(u.total?.HDP, 2)}</td>
          <td>${fmtNum(u.total?.HDF, 2)}</td>
          <td>${fmtNum(u.total?.HEDP, 2)}</td>
          <td>${fmtNum(u.total?.HEDF, 2)}</td>
          <td>${escapeHtml(u.profileQuality?.confidence || '—')}${u.profileQuality?.fallback ? ' (fallback)' : ''}</td>
        </tr>
      `).join('');
    }
  }

  function updateApplyButtonState() {
    if (!applyBtn) return;
    const hasReadyPlants = Number(lastInspection?.coverage?.plantCount || 0) > 0;
    const hasCutoff = Boolean(cutoffInput?.value);
    const confirmed = Boolean(cutoffConfirm?.checked);
    applyBtn.disabled = busy || !pendingFileBase64 || !lastInspection || !hasReadyPlants || !hasCutoff || !confirmed;
  }

  function renderInspection(info) {
    lastInspection = info;
    if (!inspectSection || !info) {
      if (inspectSection) inspectSection.hidden = true;
      updateApplyButtonState();
      return;
    }

    inspectSection.hidden = false;
    const statusEntries = Object.entries(info.statusDistribution || {})
      .map(([k, v]) => `${k}: ${v}`)
      .join(' · ') || '—';
    const exportHint = info.source?.fileExportTimestampHint
      ? formatCutoffShort(info.source.fileExportTimestampHint)
      : 'Não informada no nome';

    summaryGrid.innerHTML = `
      <div class="sager-stat-card"><span>Competência</span><strong>${escapeHtml(formatCompetenceLabel(info.month))}</strong></div>
      <div class="sager-stat-card"><span>Último evento válido</span><strong>${escapeHtml(formatCutoffShort(info.latestEventIso))}</strong></div>
      <div class="sager-stat-card"><span>Exportação (nome arquivo)</span><strong>${escapeHtml(exportHint)}</strong></div>
      <div class="sager-stat-card"><span>Eventos autorizados</span><strong>${escapeHtml(String(info.validEventCount || 0))}</strong></div>
      <div class="sager-stat-card"><span>UHEs prontas / bloqueadas</span><strong>${escapeHtml(`${info.coverage?.plantCount || 0} / ${info.coverage?.blockedPlantCount || 0}`)}</strong></div>
      <div class="sager-stat-card"><span>Status ONS</span><strong>${escapeHtml(statusEntries)}</strong></div>
    `;

    // Pré-preenche o campo com o último evento encontrado (nunca com a data do nome do arquivo) e exige confirmação explícita
    if (cutoffInput) {
      cutoffInput.value = isoToDatetimeLocal(info.latestEventIso);
    }
    if (cutoffConfirm) {
      cutoffConfirm.checked = false;
    }
    if (cutoffHint) {
      const hintParts = [
        `Último evento registrado no arquivo: ${formatCutoffShort(info.latestEventIso)}.`
      ];
      if (info.source?.fileExportTimestampHint) {
        hintParts.push(`A data no nome do arquivo (${exportHint}) não é aplicada automaticamente como corte.`);
      }
      cutoffHint.textContent = hintParts.join(' ');
    }

    if (plantsReview) {
      const rows = (info.plants || []).filter((p) => p.status !== 'absent');
      if (!rows.length) {
        plantsReview.innerHTML = '<p class="sager-muted">Nenhuma UHE do seu escopo autorizado foi encontrada neste arquivo.</p>';
      } else {
        plantsReview.innerHTML = rows.map((p) => {
          const badgeLabel = p.status === 'ready' ? 'Pronta' : 'Bloqueada';
          const issuesHtml = p.status === 'blocked' && p.blockedReason
            ? `<div class="sager-muted">${escapeHtml(p.blockedReason)}</div>`
            : `<div class="sager-muted">${p.presentUnits}/${p.expectedUnits} UGs completas</div>`;
          return `
            <div class="sager-plant-item is-${escapeHtml(p.status)}">
              <div>
                <strong>${escapeHtml(`${p.usina} (${p.sigla})`)}</strong>
                ${issuesHtml}
              </div>
              <span class="sager-plant-badge is-${escapeHtml(p.status)}">${badgeLabel}</span>
            </div>
          `;
        }).join('');
      }
    }

    if (info.coverage?.plantCount === 0) {
      showFeedback('Nenhuma UHE pôde ser validada para prévia. Verifique as pendências de homologação ou cobertura listadas abaixo.', 'warning');
    } else if (info.coverage?.blockedPlantCount > 0) {
      showFeedback(`${info.coverage.plantCount} UHE(s) pronta(s) para prévia; ${info.coverage.blockedPlantCount} UHE(s) bloqueada(s) permanecerão na base oficial.`, 'warning');
    } else {
      showFeedback('Arquivo validado. Confirme a data/hora de corte para aplicar a prévia local.', 'info');
    }
    updateApplyButtonState();
  }

  async function handleFileSelected(file) {
    if (!authorized || !file) return;
    if (!/\.xlsx$/i.test(file.name || '')) {
      showFeedback('Selecione um arquivo Excel bruto (.xlsx) exportado do SAGER.', 'error');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      showFeedback('O arquivo excede o limite de 5 MiB.', 'error');
      return;
    }

    busy = true;
    updateHeaderUi();
    updateApplyButtonState();
    showFeedback('Validando planilha SAGER em memória...');
    if (dropzoneTitle) dropzoneTitle.textContent = `Arquivo selecionado: ${file.name}`;

    try {
      const base64 = await fileToBase64(file);
      const inspection = await postSagerJson('/api/forecast/sager/inspect', {
        fileName: file.name,
        fileBase64: base64,
        reuseInspection: true
      });
      pendingFile = file;
      pendingFileBase64 = base64;
      renderInspection(inspection);
    } catch (error) {
      pendingFile = null;
      pendingFileBase64 = null;
      lastInspection = null;
      if (inspectSection) inspectSection.hidden = true;
      showFeedback(error.message || 'Falha ao validar o arquivo SAGER.', 'error');
      if (error.statusCode === 403 || error.statusCode === 401) {
        await revalidateAuthorization();
      }
    } finally {
      busy = false;
      updateHeaderUi();
      updateApplyButtonState();
    }
  }

  async function applyPreview() {
    if (!authorized || !pendingFile || !pendingFileBase64 || !cutoffInput?.value || !cutoffConfirm?.checked) return;
    const cutoffIso = datetimeLocalToSaoPauloIso(cutoffInput.value);
    if (!cutoffIso) {
      showFeedback('Informe uma data/hora de corte válida.', 'error');
      return;
    }

    busy = true;
    updateHeaderUi();
    updateApplyButtonState();
    showFeedback('Calculando prévia SAGER (perfil temporal adaptativo)...');

    try {
      const endpoint = '/api/forecast/sager/preview';
      const payload = {
        cutoff: cutoffIso,
        cutoffConfirmed: true,
        modelVersion: 'adaptive-v1',
        allowPartial: true
      };
      const inspectionId = lastInspection?.inspectionId;
      const upload = { ...payload, fileName: pendingFile.name, fileBase64: pendingFileBase64 };
      let snapshot;
      try {
        snapshot = await postSagerJson(endpoint, inspectionId ? { ...payload, inspectionId } : upload);
      } catch (error) {
        if (!inspectionId || error.statusCode !== 410) throw error;
        snapshot = await postSagerJson(endpoint, upload);
      }

      const cacheRes = await saveSagerSnapshot(snapshot);
      activeSnapshot = snapshot;
      pendingFile = null;
      pendingFileBase64 = null;
      lastInspection = null;
      if (inspectSection) inspectSection.hidden = true;
      if (fileInput) fileInput.value = '';
      if (dropzoneTitle) dropzoneTitle.textContent = 'Selecione ou arraste a exportação bruta do SAGER (.xlsx)';

      onSnapshotChange(activeSnapshot);
      renderActiveDetails();
      updateHeaderUi();

      if (cacheRes.memoryOnly) {
        showFeedback('Prévia aplicada apenas em memória da aba (cache IndexedDB indisponível; não sobreviverá ao F5).', 'warning');
      } else {
        showFeedback('');
      }

      // Se a competência for de outro ano, pede confirmação explícita antes de mudar o filtro de ano
      const snapshotYear = Number(String(snapshot.month || '').slice(0, 4));
      const selectedYear = Number(getSelectedYear?.());
      if (Number.isFinite(snapshotYear) && Number.isFinite(selectedYear) && snapshotYear !== selectedYear) {
        const shouldSwitch = typeof window.confirm === 'function'
          ? window.confirm(`A prévia SAGER refere-se a ${formatCompetenceLabel(snapshot.month)}. Deseja mudar o filtro de ano para ${snapshotYear}?`)
          : false;
        if (shouldSwitch && typeof onSelectYear === 'function') {
          onSelectYear(snapshotYear);
        }
      }

      if (!cacheRes.memoryOnly && dialog?.open) {
        dialog.close();
      }
    } catch (error) {
      showFeedback(error.message || 'Não foi possível gerar a prévia SAGER.', 'error');
      if (error.statusCode === 403 || error.statusCode === 401) {
        await revalidateAuthorization();
      }
    } finally {
      busy = false;
      updateHeaderUi();
      updateApplyButtonState();
    }
  }

  async function removePreview(reasonMessage = '') {
    activeSnapshot = null;
    if (currentScopeKey) {
      await clearSagerSnapshot(currentScopeKey);
    } else {
      await clearSagerSnapshot(null);
    }
    onSnapshotChange(null);
    renderActiveDetails();
    updateHeaderUi();
    if (reasonMessage) {
      showFeedback(reasonMessage, 'warning');
    } else {
      showFeedback('');
    }
  }

  async function restoreFromCacheIfAuthorized() {
    if (!authorized || !currentScopeKey) return;
    const cached = await loadSagerSnapshot(currentScopeKey);
    if (!cached) {
      if (activeSnapshot) {
        activeSnapshot = null;
        onSnapshotChange(null);
        renderActiveDetails();
        updateHeaderUi();
      }
      return;
    }
    const validation = validateCachedSnapshot(cached, {
      expectedScopeKey: currentScopeKey,
      expectedPermissionScopeHash: currentPermissionHash,
      expectedOfficialBaseMonth: getOfficialBaseMonth?.() || null,
      allowedPlantIds: getSagerAllowedPlants()
    });
    if (!validation.valid) {
      await clearSagerSnapshot(currentScopeKey);
      const wasActive = Boolean(activeSnapshot);
      activeSnapshot = null;
      if (wasActive) {
        onSnapshotChange(null);
        renderActiveDetails();
        updateHeaderUi();
      }
      if (validation.reason === 'COMPETENCE_HOMOLOGATED') {
        showFeedback('A competência da prévia SAGER foi homologada na base oficial ONS. A simulação local foi removida.', 'warning');
      }
      return;
    }
    activeSnapshot = cached;
    onSnapshotChange(activeSnapshot);
    renderActiveDetails();
    updateHeaderUi();
  }

  async function syncAuthorizationState() {
    const user = getCurrentUser();
    const canSager = Boolean(user && canAccessSager());
    const allowedPlants = canSager ? getSagerAllowedPlants() : [];
    if (!canSager || !allowedPlants.length) {
      const hadAuthOrSnapshot = authorized || Boolean(activeSnapshot);
      authorized = false;
      currentScopeKey = null;
      currentPermissionHash = null;
      activeSnapshot = null;
      pendingFile = null;
      pendingFileBase64 = null;
      lastInspection = null;
      await clearSagerSnapshot(null);
      if (dialog?.open) dialog.close();
      if (hadAuthOrSnapshot) onSnapshotChange(null);
      renderActiveDetails();
      updateHeaderUi();
      return false;
    }
    authorized = true;
    currentScopeKey = await computeScopeKeyClient(user.id);
    currentPermissionHash = await computePermissionHashClient(user.id, allowedPlants);
    updateHeaderUi();
    await restoreFromCacheIfAuthorized();
    return true;
  }

  async function revalidateAuthorization() {
    const refreshed = await refreshSessionAuthorization().catch(() => null);
    if (!refreshed) {
      authorized = false;
      activeSnapshot = null;
      await clearSagerSnapshot(null);
      if (dialog?.open) dialog.close();
      onSnapshotChange(null);
      updateHeaderUi();
      return false;
    }
    return syncAuthorizationState();
  }

  function bindUi() {
    triggerBtn?.addEventListener('click', () => {
      if (!authorized || !dialog) return;
      renderActiveDetails();
      showFeedback('');
      if (!dialog.open) dialog.showModal();
    });
    closeBtn?.addEventListener('click', () => dialog?.close());
    cancelBtn?.addEventListener('click', () => dialog?.close());
    dialog?.addEventListener('cancel', (event) => {
      if (busy) event.preventDefault();
    });

    dropzone?.addEventListener('click', () => {
      if (!busy) fileInput?.click();
    });
    dropzone?.addEventListener('keydown', (event) => {
      if ((event.key === 'Enter' || event.key === ' ') && !busy) {
        event.preventDefault();
        fileInput?.click();
      }
    });
    dropzone?.addEventListener('dragover', (event) => {
      event.preventDefault();
      if (!busy) dropzone.classList.add('is-dragover');
    });
    dropzone?.addEventListener('dragleave', () => dropzone.classList.remove('is-dragover'));
    dropzone?.addEventListener('drop', (event) => {
      event.preventDefault();
      dropzone.classList.remove('is-dragover');
      if (busy) return;
      const file = event.dataTransfer?.files?.[0];
      if (file) void handleFileSelected(file);
    });
    fileInput?.addEventListener('change', () => {
      const file = fileInput.files?.[0];
      if (file) void handleFileSelected(file);
    });

    cutoffInput?.addEventListener('input', updateApplyButtonState);
    cutoffConfirm?.addEventListener('change', updateApplyButtonState);
    applyBtn?.addEventListener('click', () => void applyPreview());
    removeBtn?.addEventListener('click', () => void removePreview());
    toggleDetailsBtn?.addEventListener('click', () => {
      if (!detailsPanel) return;
      const nextHidden = !detailsPanel.hidden;
      detailsPanel.hidden = nextHidden;
      toggleDetailsBtn.setAttribute('aria-expanded', String(!nextHidden));
    });

    // Limpa cache SAGER ao clicar em logout
    document.querySelectorAll('#logout-button, [data-auth-logout]').forEach((btn) => {
      btn.addEventListener('click', () => {
        void clearSagerSnapshot(null);
      }, { capture: true });
    });

    // Revalida permissão ao retornar foco à aba
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        void revalidateAuthorization();
      }
    });

    // Sincronização entre abas (sem trafegar dados operacionais)
    unsubscribeSync = subscribeSagerCacheSync((msg) => {
      if (!authorized) return;
      if (msg.action === 'cleared') {
        activeSnapshot = null;
        onSnapshotChange(null);
        renderActiveDetails();
        updateHeaderUi();
      } else if (msg.action === 'updated' && msg.scopeKey === currentScopeKey) {
        void restoreFromCacheIfAuthorized();
      }
    });
  }

  bindUi();

  return {
    initAfterAuth: syncAuthorizationState,
    revalidateAuthorization,
    recheckOfficialBase: restoreFromCacheIfAuthorized,
    getActiveSnapshot: () => activeSnapshot,
    destroy: () => { if (unsubscribeSync) unsubscribeSync(); }
  };
}
