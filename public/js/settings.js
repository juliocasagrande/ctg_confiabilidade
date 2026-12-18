import { getJson } from './api.js';
import { openUserAccess } from './settings-user-access.js?v=20261217-access';
import { loadAccessGroups } from './settings-access-groups.js?v=20261217-group-editor';
import { loadRbacSettings } from './settings-rbac.js';
import { loadOnsSyncSettings, stopOnsSyncPolling } from './settings-ons-sync.js?v=20261204-9';
import { loadMppSettings } from './settings-mpp.js?v=20261204-9';
import { replaceLocalIcons } from './icons.js';
import { initializeAuthenticatedPage } from './auth-session.js?v=20261217-failure-bank';
import { createToast } from './ui-feedback.mjs?v=20261207-3';

const validViews = ['uhes', 'funcionarios', 'areas', 'empresas', 'ativos', 'perfis', 'grupos', 'ons-sync', 'mpp-config'];

const state = {
  uhes: [],
  companies: [],
  employees: [],
  employeeUhes: [],
  employeeCompanies: [],
  employeeAreas: [],
  employeeCities: [],
  employeeStates: [],
  areas: [],
  areaUhes: [],
  areasLoaded: false,
  areaEditingCode: null,
  configuredCompanies: [],
  configuredCompaniesLoaded: false,
  companyEditingCode: null,
  assetCatalogsLoaded: false,
  assetUhes: [],
  standardAssets: [],
  assetTypes: [],
  assetSystems: [],
  selectedAsset: null,
  assetEditingId: null,
  assetParents: [],
  assetParentSearchTimer: null,
  assetParentRequestId: 0,
  assetTreeRequestId: 0,
  nextEmployeeCode: '1',
  employeesLoaded: false,
  editingCode: null,
  originalPhotoDataUrl: null,
  selectedPhotoDataUrl: null,
  photoRequestId: 0,
  employeeEditingCode: null,
  employeeOriginalPhotoDataUrl: null,
  employeeSelectedPhotoDataUrl: null,
  employeePhotoRequestId: 0,
  isAdmin: false
};

const form = document.querySelector('#uhe-form');
const dialog = document.querySelector('#uhe-dialog');
const employeeForm = document.querySelector('#employee-form');
const employeeDialog = document.querySelector('#employee-dialog');
const areaForm = document.querySelector('#area-form');
const areaDialog = document.querySelector('#area-dialog');
const companyForm = document.querySelector('#company-form');
const companyDialog = document.querySelector('#company-dialog');
const assetForm = document.querySelector('#asset-form');
const assetDialog = document.querySelector('#asset-dialog');
const showToast = createToast('#settings-toast', 2800);

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

function normalizeSearch(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function formatNumber(value, maximumFractionDigits = 3) {
  const number = Number(value);
  return Number.isFinite(number)
    ? number.toLocaleString('pt-BR', { maximumFractionDigits })
    : '—';
}

/** Retorna somente as UHEs que correspondem ao texto livre da barra de busca. */
function getFilteredUhes() {
  const term = normalizeSearch(document.querySelector('#uhe-search').value.trim());
  if (!term) return state.uhes;
  return state.uhes.filter((uhe) => normalizeSearch([
    uhe.code,
    uhe.name,
    uhe.shortName,
    uhe.acronym,
    uhe.prefix,
    uhe.complexCode,
    uhe.complexName,
    uhe.river
  ].join(' ')).includes(term));
}

/** Atualiza a tabela administrativa e registra seus botões de edição. */
function renderUheTable() {
  const items = getFilteredUhes();
  const body = document.querySelector('#uhe-table-body');
  body.innerHTML = items.length
    ? items.map((uhe) => `
      <tr>
        <td>${escapeHtml(uhe.sortOrder)}</td>
        <td><span class="uhe-name-cell"><strong>${escapeHtml(uhe.shortName)}</strong><small>${escapeHtml(uhe.name)}</small></span></td>
        <td>${escapeHtml(uhe.acronym)}</td>
        <td>${escapeHtml(uhe.prefix || '—')}</td>
        <td>${escapeHtml(uhe.complexName || '—')}</td>
        <td>${formatNumber(uhe.installedPower)}</td>
        <td>${formatNumber(uhe.generatingUnits, 0)}</td>
        <td><span class="status-pill ${uhe.active ? 'active' : ''}">${uhe.active ? 'Ativa' : 'Inativa'}</span></td>
        <td class="actions-column">${state.isAdmin ? `
          <button class="edit-uhe-button" type="button" data-edit-uhe="${escapeHtml(uhe.code)}">
            <i data-local-icon="pencil-square"></i><span>Editar</span>
          </button>` : '<span aria-label="Somente leitura">—</span>'}
        </td>
      </tr>`).join('')
    : '<tr><td colspan="9" class="table-message">Nenhuma UHE encontrada para o filtro informado.</td></tr>';

  const totalLabel = items.length === 1 ? '1 UHE' : `${items.length} UHEs`;
  document.querySelector('#uhe-list-count').textContent = state.uhes.length === items.length
    ? totalLabel
    : `${totalLabel} de ${state.uhes.length}`;
  replaceLocalIcons(body);
  body.querySelectorAll('[data-edit-uhe]').forEach((button) => {
    button.addEventListener('click', () => openEditDialog(Number(button.dataset.editUhe)));
  });
}

function renderFormOptions() {
  const companySelect = document.querySelector('#company-select');
  companySelect.innerHTML = `<option value="">Sem empresa</option>${state.companies.map((company) =>
    `<option value="${escapeHtml(company.id)}">${escapeHtml(company.acronym || company.name)} — ${escapeHtml(company.name)}${company.active ? '' : ' (inativa)'}</option>`
  ).join('')}`;

  const complexNames = [...new Set(state.uhes.map((uhe) => uhe.complexName).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, 'pt-BR'));
  document.querySelector('#complex-name-options').innerHTML = complexNames
    .map((name) => `<option value="${escapeHtml(name)}"></option>`)
    .join('');
}

/** Recarrega a fonte administrativa sem limitar a listagem às UHEs ativas. */
async function loadUhes() {
  const body = document.querySelector('#uhe-table-body');
  body.innerHTML = '<tr><td colspan="9" class="table-message">Carregando UHEs...</td></tr>';
  const data = await getJson('/api/settings/uhes');
  state.uhes = Array.isArray(data.items) ? data.items : [];
  state.companies = Array.isArray(data.companies) ? data.companies : [];
  renderFormOptions();
  renderUheTable();
}

function setFormValue(name, value) {
  const field = form.elements.namedItem(name);
  if (!field) return;
  if (field.type === 'checkbox') field.checked = Boolean(value);
  else field.value = value ?? '';
}

function resetDialogStatus() {
  document.querySelector('#uhe-form-status').textContent = '';
  document.querySelector('#save-uhe-button').disabled = false;
}

function setPhotoPreview(dataUrl) {
  const preview = document.querySelector('#uhe-photo-preview');
  const placeholder = document.querySelector('#uhe-photo-placeholder');
  preview.hidden = !dataUrl;
  placeholder.hidden = Boolean(dataUrl);
  if (dataUrl) preview.src = dataUrl;
  else preview.removeAttribute('src');
}

function resetPhotoEditor(hasExistingPhoto = false) {
  state.originalPhotoDataUrl = null;
  state.selectedPhotoDataUrl = null;
  state.photoRequestId += 1;
  setPhotoPreview(null);
  const removePhoto = form.elements.namedItem('removePhoto');
  removePhoto.checked = false;
  removePhoto.disabled = !hasExistingPhoto;
  document.querySelector('#photo-hint').textContent = hasExistingPhoto
    ? 'Carregando foto cadastrada...'
    : 'PNG, JPG, GIF ou WebP — máximo 5 MB';
}

async function loadExistingPhoto(uhe) {
  if (!uhe.hasPhoto) return;
  const requestId = state.photoRequestId;
  try {
    const photo = await getJson(`/api/settings/uhes/${encodeURIComponent(uhe.code)}/photo`);
    if (requestId !== state.photoRequestId || state.editingCode !== Number(uhe.code)) return;
    state.originalPhotoDataUrl = photo.dataUrl;
    if (!state.selectedPhotoDataUrl && !form.elements.namedItem('removePhoto').checked) {
      setPhotoPreview(photo.dataUrl);
      document.querySelector('#photo-hint').textContent = 'Foto atualmente cadastrada.';
    }
  } catch (error) {
    if (requestId !== state.photoRequestId) return;
    document.querySelector('#photo-hint').textContent = error.message;
  }
}

/** Abre o popup com valores iniciais adequados para uma chave não identity. */
function openNewDialog() {
  state.editingCode = null;
  form.reset();
  setFormValue('code', Math.max(0, ...state.uhes.map((uhe) => Number(uhe.code) || 0)) + 1);
  setFormValue('order', Math.max(0, ...state.uhes.map((uhe) => Number(uhe.sortOrder) || 0)) + 1);
  setFormValue('prefix', 'UHE');
  setFormValue('onsPower', 0);
  setFormValue('generatingUnits', 0);
  setFormValue('onsGeneratingUnits', 0);
  setFormValue('trashRackCleaners', 0);
  setFormValue('active', true);
  form.elements.namedItem('code').disabled = false;
  document.querySelector('#uhe-dialog-mode').textContent = 'NOVA CONFIGURAÇÃO';
  document.querySelector('#uhe-dialog-title').textContent = 'Nova UHE';
  resetPhotoEditor(false);
  resetDialogStatus();
  dialog.showModal();
}

/** Preenche o popup com todos os campos persistidos da UHE selecionada. */
function openEditDialog(code) {
  const uhe = state.uhes.find((item) => Number(item.code) === Number(code));
  if (!uhe) return;
  state.editingCode = Number(code);
  form.reset();
  const fields = {
    code: uhe.code,
    order: uhe.sortOrder,
    name: uhe.name,
    acronym: uhe.acronym,
    prefix: uhe.prefix,
    shortName: uhe.shortName,
    alias: uhe.alias,
    onsName: uhe.onsName,
    installedPower: uhe.installedPower,
    onsPower: uhe.onsPower,
    generatingUnits: uhe.generatingUnits,
    onsGeneratingUnits: uhe.onsGeneratingUnits,
    trashRackCleaners: uhe.trashRackCleaners,
    active: uhe.active,
    river: uhe.river,
    latitude: uhe.latitude,
    longitude: uhe.longitude,
    postalCode: uhe.postalCode,
    address: uhe.address,
    companyId: uhe.companyId,
    eamonId: uhe.eamonId,
    complexCode: uhe.complexCode,
    complexName: uhe.complexName,
    turbineModel: uhe.turbineModel,
    operationStart: uhe.operationStart,
    nominalHead: uhe.nominalHead,
    averageLongTermFlow: uhe.averageLongTermFlow,
    physicalGuarantee: uhe.physicalGuarantee
  };
  Object.entries(fields).forEach(([name, value]) => setFormValue(name, value));
  form.elements.namedItem('code').disabled = true;
  document.querySelector('#uhe-dialog-mode').textContent = 'EDIÇÃO DE CONFIGURAÇÃO';
  document.querySelector('#uhe-dialog-title').textContent = `Editar ${uhe.shortName || uhe.acronym}`;
  resetPhotoEditor(uhe.hasPhoto);
  resetDialogStatus();
  dialog.showModal();
  void loadExistingPhoto(uhe);
}

function closeDialog() {
  if (dialog.open) dialog.close();
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('load', () => resolve(reader.result), { once: true });
    reader.addEventListener('error', () => reject(new Error('Não foi possível ler a foto selecionada.')), { once: true });
    reader.readAsDataURL(file);
  });
}

async function previewSelectedPhoto() {
  const photoInput = form.elements.namedItem('photo');
  const file = photoInput.files[0];
  if (!file) {
    state.selectedPhotoDataUrl = null;
    setPhotoPreview(state.originalPhotoDataUrl);
    const removePhoto = form.elements.namedItem('removePhoto');
    removePhoto.checked = false;
    removePhoto.disabled = !state.originalPhotoDataUrl;
    return;
  }
  if (file.size > 5 * 1024 * 1024) {
    photoInput.value = '';
    state.selectedPhotoDataUrl = null;
    setPhotoPreview(state.originalPhotoDataUrl);
    document.querySelector('#photo-hint').textContent = 'A foto deve ter no máximo 5 MB.';
    return;
  }
  try {
    state.selectedPhotoDataUrl = await readFileAsDataUrl(file);
    setPhotoPreview(state.selectedPhotoDataUrl);
    const removePhoto = form.elements.namedItem('removePhoto');
    removePhoto.disabled = false;
    removePhoto.checked = false;
    document.querySelector('#photo-hint').textContent = file.name;
  } catch (error) {
    document.querySelector('#photo-hint').textContent = error.message;
  }
}

function togglePhotoRemoval() {
  const removePhoto = form.elements.namedItem('removePhoto');
  if (removePhoto.checked) {
    setPhotoPreview(null);
    document.querySelector('#photo-hint').textContent = 'A foto será removida ao salvar.';
    return;
  }
  setPhotoPreview(state.selectedPhotoDataUrl || state.originalPhotoDataUrl);
  document.querySelector('#photo-hint').textContent = state.selectedPhotoDataUrl
    ? form.elements.namedItem('photo').files[0]?.name || 'Nova foto selecionada.'
    : state.originalPhotoDataUrl
      ? 'Foto atualmente cadastrada.'
      : 'PNG, JPG, GIF ou WebP — máximo 5 MB';
}

async function requestJson(endpoint, options) {
  const response = await fetch(endpoint, {
    credentials: 'same-origin',
    ...options,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...options.headers }
  });
  if (response.status === 401) {
    window.location.assign('/login.html?returnTo=%2Fsettings.html');
    throw new Error('Sessão expirada.');
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Falha HTTP ${response.status}.`);
  return data;
}

/** Converte o formulário completo para o contrato validado pelo back-end. */
async function buildPayload() {
  const value = (name) => form.elements.namedItem(name).value.trim();
  const payload = {
    code: value('code'),
    order: value('order'),
    name: value('name'),
    acronym: value('acronym'),
    prefix: value('prefix'),
    shortName: value('shortName'),
    alias: value('alias'),
    onsName: value('onsName'),
    installedPower: value('installedPower'),
    onsPower: value('onsPower'),
    generatingUnits: value('generatingUnits'),
    onsGeneratingUnits: value('onsGeneratingUnits'),
    trashRackCleaners: value('trashRackCleaners'),
    active: form.elements.namedItem('active').checked,
    river: value('river'),
    latitude: value('latitude'),
    longitude: value('longitude'),
    postalCode: value('postalCode'),
    address: value('address'),
    companyId: value('companyId'),
    eamonId: value('eamonId'),
    complexCode: value('complexCode'),
    complexName: value('complexName'),
    turbineModel: value('turbineModel'),
    operationStart: value('operationStart'),
    nominalHead: value('nominalHead'),
    averageLongTermFlow: value('averageLongTermFlow'),
    physicalGuarantee: value('physicalGuarantee')
  };

  const photo = form.elements.namedItem('photo').files[0];
  if (form.elements.namedItem('removePhoto').checked) {
    payload.photoBase64 = null;
  } else if (photo) {
    if (photo.size > 5 * 1024 * 1024) throw new Error('A foto deve ter no máximo 5 MB.');
    payload.photoBase64 = await readFileAsDataUrl(photo);
  } else if (!state.editingCode) {
    payload.photoBase64 = null;
  }
  return payload;
}

async function saveUhe(event) {
  event.preventDefault();
  if (!form.reportValidity()) return;
  const saveButton = document.querySelector('#save-uhe-button');
  const status = document.querySelector('#uhe-form-status');
  saveButton.disabled = true;
  status.textContent = 'Salvando...';
  try {
    const payload = await buildPayload();
    const isEditing = state.editingCode !== null;
    await requestJson(
      isEditing ? `/api/settings/uhes/${encodeURIComponent(state.editingCode)}` : '/api/settings/uhes',
      { method: isEditing ? 'PUT' : 'POST', body: JSON.stringify(payload) }
    );
    closeDialog();
    await loadUhes();
    showToast(isEditing ? 'UHE atualizada com sucesso.' : 'UHE cadastrada com sucesso.', 'success');
  } catch (error) {
    status.textContent = error.message;
  } finally {
    saveButton.disabled = false;
  }
}

function getFilteredEmployees() {
  const term = normalizeSearch(document.querySelector('#employee-search').value.trim());
  if (!term) return state.employees;
  return state.employees.filter((employee) => normalizeSearch([
    employee.name,
    employee.uheShortName,
    employee.companyAcronym,
    employee.areaAcronym
  ].join(' ')).includes(term));
}

function renderEmployeeTable() {
  const items = getFilteredEmployees();
  const body = document.querySelector('#employee-table-body');
  body.innerHTML = items.length
    ? items.map((employee) => `
      <tr class="${employee.active ? '' : 'employee-row-inactive'}"${employee.active ? '' : ' title="Funcionário inativo"'}>
        <td><span class="uhe-name-cell employee-name-cell"><strong>${escapeHtml(employee.name)}</strong></span></td>
        <td>${escapeHtml(employee.uheShortName || '—')}</td>
        <td>${escapeHtml(employee.companyAcronym || '—')}</td>
        <td>${escapeHtml(employee.areaAcronym || '—')}</td>
        <td class="actions-column">${state.isAdmin ? `
          <button class="edit-uhe-button" type="button" data-edit-employee="${escapeHtml(employee.code)}">
            <i data-local-icon="pencil-square"></i><span>Editar</span>
          </button>` : '<span aria-label="Somente leitura">—</span>'}
        </td>
        <td class="actions-column">${state.isAdmin ? `
          <button class="edit-uhe-button" type="button" data-edit-permissions="${escapeHtml(employee.code)}">
            <i data-local-icon="person-lock"></i><span>Usuário e acessos</span>
          </button>` : '<span aria-label="Somente leitura">—</span>'}
        </td>
      </tr>`).join('')
    : '<tr><td colspan="6" class="table-message">Nenhum funcionário encontrado para o filtro informado.</td></tr>';

  const totalLabel = items.length === 1 ? '1 funcionário' : `${items.length} funcionários`;
  document.querySelector('#employee-list-count').textContent = state.employees.length === items.length
    ? totalLabel
    : `${totalLabel} de ${state.employees.length}`;
  replaceLocalIcons(body);
  body.querySelectorAll('[data-edit-employee]').forEach((button) => {
    button.addEventListener('click', () => openEmployeeEditDialog(button.dataset.editEmployee));
  });
  body.querySelectorAll('[data-edit-permissions]').forEach((button) => {
    button.addEventListener('click', () => void openUserAccess(button.dataset.editPermissions));
  });
}

function renderEmployeeAreas(selectedValue = '') {
  const uheId = employeeForm.elements.namedItem('uheId').value;
  const select = employeeForm.elements.namedItem('areaId');
  const areas = state.employeeAreas.filter((area) => String(area.uheId) === String(uheId));
  select.innerHTML = uheId
    ? `<option value="">Selecione</option>${areas.map((area) =>
      `<option value="${escapeHtml(area.id)}">${escapeHtml(area.acronym)} — ${escapeHtml(area.name)}</option>`
    ).join('')}`
    : '<option value="">Selecione uma UHE</option>';
  select.disabled = !uheId;
  if (selectedValue && areas.some((area) => String(area.id) === String(selectedValue))) {
    select.value = String(selectedValue);
  }
}

function renderEmployeeCities(selectedValue = '') {
  const stateId = employeeForm.elements.namedItem('stateId').value;
  const select = employeeForm.elements.namedItem('cityId');
  const cities = state.employeeCities.filter((city) => String(city.stateId) === String(stateId));
  select.innerHTML = stateId
    ? `<option value="">Sem cidade</option>${cities.map((city) =>
      `<option value="${escapeHtml(city.id)}">${escapeHtml(city.name)}</option>`
    ).join('')}`
    : '<option value="">Selecione um estado</option>';
  select.disabled = !stateId;
  if (selectedValue && cities.some((city) => String(city.id) === String(selectedValue))) {
    select.value = String(selectedValue);
  }
}

function renderEmployeeCatalogs() {
  employeeForm.elements.namedItem('uheId').innerHTML = `<option value="">Selecione</option>${state.employeeUhes.map((uhe) =>
    `<option value="${escapeHtml(uhe.id)}">${escapeHtml(uhe.shortName)}${uhe.acronym ? ` — ${escapeHtml(uhe.acronym)}` : ''}</option>`
  ).join('')}`;
  employeeForm.elements.namedItem('companyId').innerHTML = `<option value="">Selecione</option>${state.employeeCompanies.map((company) =>
    `<option value="${escapeHtml(company.id)}">${escapeHtml(company.acronym)} — ${escapeHtml(company.name)}</option>`
  ).join('')}`;
  employeeForm.elements.namedItem('stateId').innerHTML = `<option value="">Sem estado</option>${state.employeeStates.map((item) =>
    `<option value="${escapeHtml(item.id)}">${escapeHtml(item.acronym)} — ${escapeHtml(item.name)}</option>`
  ).join('')}`;
  renderEmployeeAreas();
  renderEmployeeCities();
}

async function loadEmployees() {
  const body = document.querySelector('#employee-table-body');
  const newButton = document.querySelector('#new-employee-button');
  newButton.disabled = true;
  body.innerHTML = '<tr><td colspan="5" class="table-message">Carregando funcionários...</td></tr>';
  const includeInactive = document.querySelector('#include-inactive-employees').checked;
  const data = await getJson(`/api/settings/funcionarios?includeInactive=${includeInactive ? 'true' : 'false'}`)
    .catch((error) => {
      newButton.disabled = !state.employeesLoaded;
      throw error;
    });
  state.employees = Array.isArray(data.items) ? data.items : [];
  state.employeeUhes = Array.isArray(data.uhes) ? data.uhes : [];
  state.employeeCompanies = Array.isArray(data.companies) ? data.companies : [];
  state.employeeAreas = Array.isArray(data.areas) ? data.areas : [];
  state.employeeCities = Array.isArray(data.cities) ? data.cities : [];
  state.employeeStates = Array.isArray(data.states) ? data.states : [];
  state.nextEmployeeCode = String(data.nextCode || '1');
  state.employeesLoaded = true;
  renderEmployeeCatalogs();
  renderEmployeeTable();
  newButton.disabled = false;
}

function setEmployeeFormValue(name, value) {
  const field = employeeForm.elements.namedItem(name);
  if (!field) return;
  if (field.type === 'checkbox') field.checked = Boolean(value);
  else field.value = value ?? '';
}

function resetEmployeeDialogStatus() {
  document.querySelector('#employee-form-status').textContent = '';
  document.querySelector('#save-employee-button').disabled = false;
}

function setEmployeePhotoPreview(dataUrl) {
  const preview = document.querySelector('#employee-photo-preview');
  const placeholder = document.querySelector('#employee-photo-placeholder');
  preview.hidden = !dataUrl;
  placeholder.hidden = Boolean(dataUrl);
  if (dataUrl) preview.src = dataUrl;
  else preview.removeAttribute('src');
}

function resetEmployeePhotoEditor(hasExistingPhoto = false) {
  state.employeeOriginalPhotoDataUrl = null;
  state.employeeSelectedPhotoDataUrl = null;
  state.employeePhotoRequestId += 1;
  setEmployeePhotoPreview(null);
  const removePhoto = employeeForm.elements.namedItem('removePhoto');
  removePhoto.checked = false;
  removePhoto.disabled = !hasExistingPhoto;
  document.querySelector('#employee-photo-hint').textContent = hasExistingPhoto
    ? 'Carregando foto cadastrada...'
    : 'PNG, JPG, GIF ou WebP — máximo 5 MB';
}

async function loadExistingEmployeePhoto(employee) {
  if (!employee.hasPhoto) return;
  const requestId = state.employeePhotoRequestId;
  try {
    const photo = await getJson(`/api/settings/funcionarios/${encodeURIComponent(employee.code)}/photo`);
    if (requestId !== state.employeePhotoRequestId || state.employeeEditingCode !== String(employee.code)) return;
    state.employeeOriginalPhotoDataUrl = photo.dataUrl;
    if (!state.employeeSelectedPhotoDataUrl && !employeeForm.elements.namedItem('removePhoto').checked) {
      setEmployeePhotoPreview(photo.dataUrl);
      document.querySelector('#employee-photo-hint').textContent = 'Foto atualmente cadastrada.';
    }
  } catch (error) {
    if (requestId !== state.employeePhotoRequestId) return;
    document.querySelector('#employee-photo-hint').textContent = error.message;
  }
}

function openNewEmployeeDialog() {
  state.employeeEditingCode = null;
  employeeForm.reset();
  setEmployeeFormValue('code', state.nextEmployeeCode);
  setEmployeeFormValue('gender', '1');
  setEmployeeFormValue('active', true);
  employeeForm.elements.namedItem('code').disabled = false;
  renderEmployeeAreas();
  renderEmployeeCities();
  document.querySelector('#employee-dialog-mode').textContent = 'NOVA CONFIGURAÇÃO';
  document.querySelector('#employee-dialog-title').textContent = 'Novo funcionário';
  resetEmployeePhotoEditor(false);
  resetEmployeeDialogStatus();
  employeeDialog.showModal();
}

function openEmployeeEditDialog(code) {
  const employee = state.employees.find((item) => String(item.code) === String(code));
  if (!employee) return;
  state.employeeEditingCode = String(code);
  employeeForm.reset();
  const fields = {
    code: employee.code,
    registration: employee.registration,
    gender: employee.gender ? '1' : '0',
    name: employee.name,
    nickname: employee.nickname,
    active: employee.active,
    uheId: employee.uheId,
    companyId: employee.companyId,
    jobTitle: employee.jobTitle,
    email: employee.email,
    phone: employee.phone,
    extension: employee.extension,
    stateId: employee.stateId,
    postalCode: employee.postalCode,
    district: employee.district,
    address: employee.address,
    birthDate: employee.birthDate,
    cpf: employee.cpf,
    rg: employee.rg
  };
  Object.entries(fields).forEach(([name, value]) => setEmployeeFormValue(name, value));
  renderEmployeeAreas(employee.areaId);
  renderEmployeeCities(employee.cityId);
  employeeForm.elements.namedItem('code').disabled = true;
  document.querySelector('#employee-dialog-mode').textContent = 'EDIÇÃO DE CONFIGURAÇÃO';
  document.querySelector('#employee-dialog-title').textContent = `Editar ${employee.name}`;
  resetEmployeePhotoEditor(employee.hasPhoto);
  resetEmployeeDialogStatus();
  employeeDialog.showModal();
  void loadExistingEmployeePhoto(employee);
}

function closeEmployeeDialog() {
  if (employeeDialog.open) employeeDialog.close();
}

async function previewSelectedEmployeePhoto() {
  const photoInput = employeeForm.elements.namedItem('photo');
  const file = photoInput.files[0];
  if (!file) {
    state.employeeSelectedPhotoDataUrl = null;
    setEmployeePhotoPreview(state.employeeOriginalPhotoDataUrl);
    const removePhoto = employeeForm.elements.namedItem('removePhoto');
    removePhoto.checked = false;
    removePhoto.disabled = !state.employeeOriginalPhotoDataUrl;
    return;
  }
  if (file.size > 5 * 1024 * 1024) {
    photoInput.value = '';
    state.employeeSelectedPhotoDataUrl = null;
    setEmployeePhotoPreview(state.employeeOriginalPhotoDataUrl);
    document.querySelector('#employee-photo-hint').textContent = 'A foto deve ter no máximo 5 MB.';
    return;
  }
  try {
    state.employeeSelectedPhotoDataUrl = await readFileAsDataUrl(file);
    setEmployeePhotoPreview(state.employeeSelectedPhotoDataUrl);
    const removePhoto = employeeForm.elements.namedItem('removePhoto');
    removePhoto.disabled = false;
    removePhoto.checked = false;
    document.querySelector('#employee-photo-hint').textContent = file.name;
  } catch (error) {
    document.querySelector('#employee-photo-hint').textContent = error.message;
  }
}

function toggleEmployeePhotoRemoval() {
  const removePhoto = employeeForm.elements.namedItem('removePhoto');
  if (removePhoto.checked) {
    setEmployeePhotoPreview(null);
    document.querySelector('#employee-photo-hint').textContent = 'A foto será removida ao salvar.';
    return;
  }
  setEmployeePhotoPreview(state.employeeSelectedPhotoDataUrl || state.employeeOriginalPhotoDataUrl);
  document.querySelector('#employee-photo-hint').textContent = state.employeeSelectedPhotoDataUrl
    ? employeeForm.elements.namedItem('photo').files[0]?.name || 'Nova foto selecionada.'
    : state.employeeOriginalPhotoDataUrl
      ? 'Foto atualmente cadastrada.'
      : 'PNG, JPG, GIF ou WebP — máximo 5 MB';
}

async function buildEmployeePayload() {
  const value = (name) => employeeForm.elements.namedItem(name).value.trim();
  const payload = {
    code: value('code'),
    registration: value('registration'),
    gender: value('gender'),
    name: value('name'),
    nickname: value('nickname'),
    active: employeeForm.elements.namedItem('active').checked,
    uheId: value('uheId'),
    companyId: value('companyId'),
    areaId: value('areaId'),
    jobTitle: value('jobTitle'),
    email: value('email'),
    phone: value('phone'),
    extension: value('extension'),
    cityId: value('cityId'),
    postalCode: value('postalCode'),
    district: value('district'),
    address: value('address'),
    birthDate: value('birthDate'),
    cpf: value('cpf'),
    rg: value('rg')
  };
  const photo = employeeForm.elements.namedItem('photo').files[0];
  if (employeeForm.elements.namedItem('removePhoto').checked) {
    payload.photoBase64 = null;
  } else if (photo) {
    if (photo.size > 5 * 1024 * 1024) throw new Error('A foto deve ter no máximo 5 MB.');
    payload.photoBase64 = await readFileAsDataUrl(photo);
  } else if (!state.employeeEditingCode) {
    payload.photoBase64 = null;
  }
  return payload;
}

async function saveEmployee(event) {
  event.preventDefault();
  if (!employeeForm.reportValidity()) return;
  const saveButton = document.querySelector('#save-employee-button');
  const status = document.querySelector('#employee-form-status');
  saveButton.disabled = true;
  status.textContent = 'Salvando...';
  try {
    const payload = await buildEmployeePayload();
    const isEditing = state.employeeEditingCode !== null;
    await requestJson(
      isEditing
        ? `/api/settings/funcionarios/${encodeURIComponent(state.employeeEditingCode)}`
        : '/api/settings/funcionarios',
      { method: isEditing ? 'PUT' : 'POST', body: JSON.stringify(payload) }
    );
    closeEmployeeDialog();
    await loadEmployees();
    showToast(isEditing ? 'Funcionário atualizado com sucesso.' : 'Funcionário cadastrado com sucesso.', 'success');
  } catch (error) {
    status.textContent = error.message;
  } finally {
    saveButton.disabled = false;
  }
}

function setCatalogFormValue(catalogForm, name, value) {
  const field = catalogForm.elements.namedItem(name);
  if (field.type === 'checkbox') field.checked = Boolean(value);
  else field.value = value ?? '';
}

/** Filtra áreas por código, nome ou sigla e associa os botões de edição ao cadastro. */
function renderAreaTable() {
  const term = normalizeSearch(document.querySelector('#area-search').value.trim());
  const items = term
    ? state.areas.filter((area) => normalizeSearch([area.code, area.name, area.acronym].join(' ')).includes(term))
    : state.areas;
  const body = document.querySelector('#area-table-body');
  body.innerHTML = items.length ? items.map((area) => `
    <tr class="${area.active ? '' : 'employee-row-inactive'}">
      <td><span class="uhe-name-cell"><strong>${escapeHtml(area.name)}</strong></span></td>
      <td>${escapeHtml(area.acronym)}</td>
      <td><span class="status-pill ${area.active ? 'active' : ''}">${area.active ? 'Ativa' : 'Inativa'}</span></td>
      <td class="actions-column">${state.isAdmin ? `
        <button class="edit-uhe-button" type="button" data-edit-area="${escapeHtml(area.code)}">
          <i data-local-icon="pencil-square"></i><span>Editar</span>
        </button>` : '<span aria-label="Somente leitura">—</span>'}</td>
    </tr>`).join('') : '<tr><td colspan="4" class="table-message">Nenhuma área encontrada para o filtro informado.</td></tr>';
  const label = items.length === 1 ? '1 área' : `${items.length} áreas`;
  document.querySelector('#area-list-count').textContent = items.length === state.areas.length ? label : `${label} de ${state.areas.length}`;
  replaceLocalIcons(body);
  body.querySelectorAll('[data-edit-area]').forEach((button) => {
    button.addEventListener('click', () => openAreaDialog(button.dataset.editArea));
  });
}

/** Carrega áreas com seus vínculos e o catálogo de UHEs; habilita Nova área após renderizar a lista. */
async function loadAreas() {
  const button = document.querySelector('#new-area-button');
  button.disabled = true;
  document.querySelector('#area-table-body').innerHTML = '<tr><td colspan="4" class="table-message">Carregando áreas...</td></tr>';
  const data = await getJson('/api/settings/areas');
  state.areas = Array.isArray(data.items) ? data.items : [];
  state.areaUhes = Array.isArray(data.uhes) ? data.uhes : [];
  state.areasLoaded = true;
  renderAreaTable();
  button.disabled = false;
}

/**
 * Abre Nova área sem vínculos ou a edição com os uheIds existentes marcados.
 * Inclui UHEs inativas identificadas no rótulo e bloqueia a alteração do código na edição.
 * @param {number|string|null} code Código da área; null inicia um novo cadastro.
 */
function openAreaDialog(code = null) {
  const area = code === null ? null : state.areas.find((item) => String(item.code) === String(code));
  if (code !== null && !area) return;
  state.areaEditingCode = area ? String(area.code) : null;
  areaForm.reset();
  setCatalogFormValue(areaForm, 'code', area?.code ?? Math.max(0, ...state.areas.map((item) => Number(item.code) || 0)) + 1);
  setCatalogFormValue(areaForm, 'acronym', area?.acronym);
  setCatalogFormValue(areaForm, 'name', area?.name);
  setCatalogFormValue(areaForm, 'active', area?.active ?? true);
  const selectedUhes = new Set((area?.uheIds || []).map(String));
  document.querySelector('#area-uhe-options').innerHTML = state.areaUhes.length
    ? state.areaUhes.map((uhe) => `
      <label class="area-uhe-option">
        <input name="uheIds" type="checkbox" value="${escapeHtml(uhe.id)}"${selectedUhes.has(String(uhe.id)) ? ' checked' : ''} />
        <span>${escapeHtml(uhe.acronym ? `${uhe.acronym} — ${uhe.name}` : uhe.name)}${uhe.active ? '' : ' (inativa)'}</span>
      </label>`).join('')
    : '<p>Nenhuma UHE cadastrada.</p>';
  areaForm.elements.namedItem('code').disabled = Boolean(area);
  document.querySelector('#area-dialog-mode').textContent = area ? 'EDIÇÃO DE CONFIGURAÇÃO' : 'NOVA CONFIGURAÇÃO';
  document.querySelector('#area-dialog-title').textContent = area ? `Editar ${area.name}` : 'Nova área';
  document.querySelector('#area-form-status').textContent = '';
  document.querySelector('#save-area-button').disabled = false;
  areaDialog.showModal();
}

/**
 * Envia POST/PUT com os dados da área e todos os uheIds marcados, inclusive [].
 * Após salvar, atualiza a lista e invalida os catálogos de funcionários para recarga.
 * @param {SubmitEvent} event Envio do formulário de área.
 */
async function saveArea(event) {
  event.preventDefault();
  if (!areaForm.reportValidity()) return;
  const button = document.querySelector('#save-area-button');
  const status = document.querySelector('#area-form-status');
  button.disabled = true;
  status.textContent = 'Salvando...';
  try {
    const value = (name) => areaForm.elements.namedItem(name).value.trim();
    const payload = {
      code: value('code'), acronym: value('acronym'), name: value('name'),
      active: areaForm.elements.namedItem('active').checked,
      uheIds: Array.from(areaForm.querySelectorAll('input[name="uheIds"]:checked'), (input) => Number(input.value))
    };
    const editing = state.areaEditingCode !== null;
    await requestJson(editing ? `/api/settings/areas/${encodeURIComponent(state.areaEditingCode)}` : '/api/settings/areas', {
      method: editing ? 'PUT' : 'POST', body: JSON.stringify(payload)
    });
    areaDialog.close();
    await loadAreas();
    state.employeesLoaded = false;
    showToast(editing ? 'Área atualizada com sucesso.' : 'Área cadastrada com sucesso.', 'success');
  } catch (error) {
    status.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

function renderCompanyTable() {
  const term = normalizeSearch(document.querySelector('#company-search').value.trim());
  const items = term ? state.configuredCompanies.filter((company) => normalizeSearch([
    company.code, company.name, company.acronym, company.email, company.phone, company.type
  ].join(' ')).includes(term)) : state.configuredCompanies;
  const body = document.querySelector('#company-table-body');
  body.innerHTML = items.length ? items.map((company) => `
    <tr class="${company.active ? '' : 'employee-row-inactive'}">
      <td><span class="uhe-name-cell"><strong>${escapeHtml(company.name)}</strong><small>${escapeHtml(company.address || '')}</small></span></td>
      <td>${escapeHtml(company.acronym)}</td>
      <td>${escapeHtml(company.type)}</td>
      <td><span class="uhe-name-cell"><strong>${escapeHtml(company.email || '—')}</strong><small>${escapeHtml(company.phone || '')}</small></span></td>
      <td><span class="status-pill ${company.active ? 'active' : ''}">${company.active ? 'Ativa' : 'Inativa'}</span></td>
      <td class="actions-column">${state.isAdmin ? `
        <button class="edit-uhe-button" type="button" data-edit-company="${escapeHtml(company.code)}">
          <i data-local-icon="pencil-square"></i><span>Editar</span>
        </button>` : '<span aria-label="Somente leitura">—</span>'}</td>
    </tr>`).join('') : '<tr><td colspan="6" class="table-message">Nenhuma empresa encontrada para o filtro informado.</td></tr>';
  const label = items.length === 1 ? '1 empresa' : `${items.length} empresas`;
  document.querySelector('#company-list-count').textContent = items.length === state.configuredCompanies.length ? label : `${label} de ${state.configuredCompanies.length}`;
  replaceLocalIcons(body);
  body.querySelectorAll('[data-edit-company]').forEach((button) => {
    button.addEventListener('click', () => openCompanyDialog(button.dataset.editCompany));
  });
}

async function loadCompanies() {
  const button = document.querySelector('#new-company-button');
  button.disabled = true;
  document.querySelector('#company-table-body').innerHTML = '<tr><td colspan="6" class="table-message">Carregando empresas...</td></tr>';
  const data = await getJson('/api/settings/empresas');
  state.configuredCompanies = Array.isArray(data.items) ? data.items : [];
  state.configuredCompaniesLoaded = true;
  renderCompanyTable();
  button.disabled = false;
}

function openCompanyDialog(code = null) {
  const company = code === null ? null : state.configuredCompanies.find((item) => String(item.code) === String(code));
  if (code !== null && !company) return;
  state.companyEditingCode = company ? String(company.code) : null;
  companyForm.reset();
  const fields = company || {
    code: Math.max(0, ...state.configuredCompanies.map((item) => Number(item.code) || 0)) + 1,
    type: 0,
    active: true
  };
  ['code', 'name', 'acronym', 'type', 'active', 'address', 'phone', 'email']
    .forEach((name) => setCatalogFormValue(companyForm, name, fields[name]));
  companyForm.elements.namedItem('code').disabled = Boolean(company);
  document.querySelector('#company-dialog-mode').textContent = company ? 'EDIÇÃO DE CONFIGURAÇÃO' : 'NOVA CONFIGURAÇÃO';
  document.querySelector('#company-dialog-title').textContent = company ? `Editar ${company.name}` : 'Nova empresa';
  document.querySelector('#company-form-status').textContent = '';
  document.querySelector('#save-company-button').disabled = false;
  companyDialog.showModal();
}

async function saveCompany(event) {
  event.preventDefault();
  if (!companyForm.reportValidity()) return;
  const button = document.querySelector('#save-company-button');
  const status = document.querySelector('#company-form-status');
  button.disabled = true;
  status.textContent = 'Salvando...';
  try {
    const value = (name) => companyForm.elements.namedItem(name).value.trim();
    const payload = {
      code: value('code'), name: value('name'), acronym: value('acronym'), type: value('type'),
      active: companyForm.elements.namedItem('active').checked, address: value('address'),
      phone: value('phone'), email: value('email')
    };
    const editing = state.companyEditingCode !== null;
    await requestJson(editing ? `/api/settings/empresas/${encodeURIComponent(state.companyEditingCode)}` : '/api/settings/empresas', {
      method: editing ? 'PUT' : 'POST', body: JSON.stringify(payload)
    });
    companyDialog.close();
    await loadCompanies();
    state.employeesLoaded = false;
    try {
      await loadUhes();
    } catch {
      // A empresa já foi salva; os catálogos dependentes serão atualizados no próximo acesso.
    }
    showToast(editing ? 'Empresa atualizada com sucesso.' : 'Empresa cadastrada com sucesso.', 'success');
  } catch (error) {
    status.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

function assetTreeEndpoint(uheId, parentId = null) {
  const query = new URLSearchParams({ uheId: String(uheId) });
  if (parentId !== null) query.set('parentId', String(parentId));
  return `/api/settings/ativos/arvore?${query}`;
}

function renderAssetTreeItems(container, items) {
  if (!items.length) {
    container.innerHTML = '<li class="asset-empty">Nenhum ativo encontrado neste nível.</li>';
    return;
  }
  container.innerHTML = items.map((asset) => `
    <li class="asset-tree-node" role="treeitem" data-asset-node="${escapeHtml(asset.id)}" aria-expanded="false">
      <div class="asset-tree-row${state.selectedAsset?.id === asset.id ? ' selected' : ''}">
        <button class="asset-tree-toggle" type="button" data-expand-asset="${escapeHtml(asset.id)}"
          aria-label="Expandir ${escapeHtml(asset.name)}" ${asset.hasChildren ? '' : 'disabled'}>
          <i data-local-icon="chevron-right"></i>
        </button>
        <button class="asset-tree-select" type="button" data-select-asset="${escapeHtml(asset.id)}">
          <i data-local-icon="${asset.hasChildren ? 'folder-kanban' : 'cog'}"></i>
          <span>${escapeHtml(asset.name)}</span>
          <small>${escapeHtml(asset.typeName || 'Sem tipo')}</small>
        </button>
      </div>
    </li>`).join('');
  replaceLocalIcons(container);
  container.querySelectorAll('[data-select-asset]').forEach((button) => {
    button.addEventListener('click', () => {
      const asset = items.find((item) => String(item.id) === button.dataset.selectAsset);
      if (asset) void selectAsset(asset);
    });
  });
  container.querySelectorAll('[data-expand-asset]').forEach((button) => {
    if (!button.disabled) button.addEventListener('click', () => void toggleAssetNode(button, items));
  });
}

async function toggleAssetNode(button, items) {
  const node = button.closest('.asset-tree-node');
  const expanded = node.classList.contains('expanded');
  if (expanded) {
    node.classList.remove('expanded');
    node.setAttribute('aria-expanded', 'false');
    const children = node.querySelector(':scope > ul');
    if (children) children.hidden = true;
    return;
  }
  node.classList.add('expanded');
  node.setAttribute('aria-expanded', 'true');
  const existing = node.querySelector(':scope > ul');
  if (existing) {
    existing.hidden = false;
    return;
  }
  const children = document.createElement('ul');
  children.setAttribute('role', 'group');
  children.innerHTML = '<li class="asset-tree-loading">Carregando...</li>';
  node.append(children);
  const asset = items.find((item) => String(item.id) === button.dataset.expandAsset);
  try {
    const data = await getJson(assetTreeEndpoint(asset.uheId, asset.id));
    renderAssetTreeItems(children, Array.isArray(data.items) ? data.items : []);
  } catch (error) {
    children.innerHTML = `<li class="asset-empty">${escapeHtml(error.message)}</li>`;
  }
}

function resetAssetSelection() {
  state.selectedAsset = null;
  document.querySelector('#selected-asset-name').textContent = 'Nenhum ativo selecionado';
  document.querySelector('#selected-asset-meta').textContent = 'Selecione um item na árvore para listar seus filhos.';
  document.querySelector('#asset-selection-actions').hidden = true;
  document.querySelector('#asset-children-body').innerHTML =
    '<tr><td colspan="4" class="table-message">Selecione um ativo para listar seus filhos.</td></tr>';
  document.querySelector('#asset-children-count').textContent = '0 filhos';
}

async function loadAssetRoots() {
  const uheId = document.querySelector('#asset-uhe-select').value;
  const tree = document.querySelector('#asset-tree');
  const requestId = ++state.assetTreeRequestId;
  resetAssetSelection();
  if (!uheId) {
    tree.innerHTML = '<li class="asset-empty">Selecione uma UHE para carregar os ativos.</li>';
    return;
  }
  tree.innerHTML = '<li class="asset-tree-loading">Carregando primeiro nível...</li>';
  try {
    const data = await getJson(assetTreeEndpoint(uheId));
    if (requestId !== state.assetTreeRequestId) return;
    renderAssetTreeItems(tree, Array.isArray(data.items) ? data.items : []);
  } catch (error) {
    if (requestId === state.assetTreeRequestId) tree.innerHTML = `<li class="asset-empty">${escapeHtml(error.message)}</li>`;
    throw error;
  }
}

function renderAssetChildren(items) {
  const body = document.querySelector('#asset-children-body');
  body.innerHTML = items.length ? items.map((asset) => `
    <tr>
      <td><span class="uhe-name-cell"><strong>${escapeHtml(asset.name)}</strong><small>Código ${escapeHtml(asset.id)}</small></span></td>
      <td>${escapeHtml(asset.typeName || '—')}</td>
      <td>${escapeHtml(asset.hierarchyLevel ?? '—')}</td>
      <td class="actions-column">
        <button class="edit-uhe-button" type="button" data-open-child="${escapeHtml(asset.id)}">
          <i data-local-icon="chevron-right"></i><span>Abrir</span>
        </button>
      </td>
    </tr>`).join('') : '<tr><td colspan="4" class="table-message">Este ativo não possui filhos.</td></tr>';
  document.querySelector('#asset-children-count').textContent = items.length === 1 ? '1 filho' : `${items.length} filhos`;
  replaceLocalIcons(body);
  body.querySelectorAll('[data-open-child]').forEach((button) => {
    button.addEventListener('click', () => {
      const asset = items.find((item) => String(item.id) === button.dataset.openChild);
      if (asset) void selectAsset(asset);
    });
  });
}

async function selectAsset(asset) {
  state.selectedAsset = asset;
  document.querySelectorAll('.asset-tree-row').forEach((row) => {
    row.classList.toggle('selected', row.closest('[data-asset-node]')?.dataset.assetNode === String(asset.id));
  });
  document.querySelector('#selected-asset-name').textContent = asset.name;
  document.querySelector('#selected-asset-meta').textContent =
    `${asset.typeName || 'Sem tipo'}${asset.hierarchyLevel === null || asset.hierarchyLevel === undefined ? '' : ` • nível ${asset.hierarchyLevel}`} • código ${asset.id}`;
  document.querySelector('#asset-selection-actions').hidden = !state.isAdmin;
  const body = document.querySelector('#asset-children-body');
  body.innerHTML = '<tr><td colspan="4" class="table-message">Carregando filhos...</td></tr>';
  try {
    const data = await getJson(assetTreeEndpoint(asset.uheId, asset.id));
    if (state.selectedAsset?.id !== asset.id) return;
    renderAssetChildren(Array.isArray(data.items) ? data.items : []);
  } catch (error) {
    body.innerHTML = `<tr><td colspan="4" class="table-message">${escapeHtml(error.message)}</td></tr>`;
    showToast(error.message, 'error');
  }
}

function renderAssetCatalogOptions() {
  const uheOptions = state.assetUhes.map((uhe) =>
    `<option value="${escapeHtml(uhe.id)}">${escapeHtml(uhe.acronym || uhe.name)} — ${escapeHtml(uhe.name)}${uhe.active ? '' : ' (inativa)'}</option>`
  ).join('');
  document.querySelector('#asset-uhe-select').innerHTML = uheOptions;
  assetForm.elements.namedItem('uheId').innerHTML = uheOptions;
  assetForm.elements.namedItem('standardAssetId').innerHTML = '<option value="">Selecione...</option>' +
    state.standardAssets.map((asset) => `<option value="${escapeHtml(asset.id)}">${escapeHtml(asset.name)}${asset.description ? ` — ${escapeHtml(asset.description)}` : ''}</option>`).join('');
}

async function loadAssetCatalogs() {
  const data = await getJson('/api/settings/ativos/catalogos');
  state.assetUhes = Array.isArray(data.uhes) ? data.uhes : [];
  state.standardAssets = Array.isArray(data.standardAssets) ? data.standardAssets : [];
  state.assetTypes = Array.isArray(data.types) ? data.types : [];
  state.assetSystems = Array.isArray(data.systems) ? data.systems : [];
  state.assetCatalogsLoaded = true;
  renderAssetCatalogOptions();
  document.querySelector('#new-asset-button').disabled = !state.isAdmin || !state.assetUhes.length;
  await loadAssetRoots();
}

function renderAssetTypeOptions(selectedValue = '') {
  const standardAssetId = Number(assetForm.elements.namedItem('standardAssetId').value);
  const standard = state.standardAssets.find((asset) => asset.id === standardAssetId);
  const allowed = new Set(standard?.typeIds || []);
  const types = state.assetTypes.filter((type) => allowed.has(type.id));
  const select = assetForm.elements.namedItem('typeId');
  select.innerHTML = '<option value="">Selecione...</option>' + types.map((type) =>
    `<option value="${escapeHtml(type.id)}">Nível ${escapeHtml(type.hierarchyLevel)} — ${escapeHtml(type.name)}</option>`
  ).join('');
  select.value = String(selectedValue || '');
  select.disabled = !types.length;
}

function renderAssetParents() {
  const container = document.querySelector('#asset-parent-chips');
  container.innerHTML = state.assetParents.length ? state.assetParents.map((parent) => `
    <span class="asset-parent-chip">${escapeHtml(parent.name)}
      <button type="button" data-remove-parent="${escapeHtml(parent.id)}" aria-label="Remover ${escapeHtml(parent.name)}">×</button>
    </span>`).join('') : '<span class="asset-form-hint">Nenhum pai selecionado (ativo raiz).</span>';
  container.querySelectorAll('[data-remove-parent]').forEach((button) => {
    button.addEventListener('click', () => {
      state.assetParents = state.assetParents.filter((parent) => String(parent.id) !== button.dataset.removeParent);
      renderAssetParents();
    });
  });
}

async function searchAssetParents() {
  const uheId = assetForm.elements.namedItem('uheId').value;
  const results = document.querySelector('#asset-parent-results');
  if (!uheId) return;
  const requestId = ++state.assetParentRequestId;
  const query = new URLSearchParams({ uheId, search: document.querySelector('#asset-parent-search').value.trim() });
  if (state.assetEditingId !== null) query.set('excludeId', String(state.assetEditingId));
  results.innerHTML = '<span class="asset-tree-loading">Buscando...</span>';
  try {
    const data = await getJson(`/api/settings/ativos/opcoes-pais?${query}`);
    if (requestId !== state.assetParentRequestId) return;
    const selected = new Set(state.assetParents.map((parent) => String(parent.id)));
    const items = (Array.isArray(data.items) ? data.items : []).filter((item) => !selected.has(String(item.id)));
    results.innerHTML = items.length ? items.map((item) => `
      <button class="asset-parent-option" type="button" data-add-parent="${escapeHtml(item.id)}">
        <span>${escapeHtml(item.name)}</span><small>${escapeHtml(item.typeName || 'Sem tipo')}</small>
      </button>`).join('') : '<span class="asset-tree-loading">Nenhum pai encontrado.</span>';
    results.querySelectorAll('[data-add-parent]').forEach((button) => {
      button.addEventListener('click', () => {
        const item = items.find((candidate) => String(candidate.id) === button.dataset.addParent);
        if (!item) return;
        state.assetParents.push({ id: item.id, name: item.name });
        renderAssetParents();
        results.innerHTML = '';
        document.querySelector('#asset-parent-search').value = '';
      });
    });
  } catch (error) {
    if (requestId === state.assetParentRequestId) results.innerHTML = `<span class="asset-tree-loading">${escapeHtml(error.message)}</span>`;
  }
}

function addAssetMappingRow(mapping = {}) {
  const list = document.querySelector('#asset-mapping-list');
  const row = document.createElement('div');
  row.className = 'asset-mapping-row';
  row.innerHTML = `
    <select data-mapping-system aria-label="Sistema" required>
      <option value="">Sistema...</option>
      ${state.assetSystems.map((system) => `<option value="${escapeHtml(system.id)}">${escapeHtml(system.name)}</option>`).join('')}
    </select>
    <input data-mapping-external maxlength="50" placeholder="Identificador externo" aria-label="Identificador externo" required />
    <button type="button" aria-label="Remover mapeamento">×</button>`;
  row.querySelector('[data-mapping-system]').value = String(mapping.systemId || '');
  row.querySelector('[data-mapping-external]').value = mapping.externalId || '';
  row.querySelector('button').addEventListener('click', () => row.remove());
  list.append(row);
}

async function openAssetDialog(id = null, defaultParent = null) {
  state.assetEditingId = id === null ? null : Number(id);
  assetForm.reset();
  document.querySelector('#asset-form-status').textContent = '';
  document.querySelector('#asset-parent-results').innerHTML = '';
  document.querySelector('#asset-parent-search').value = '';
  document.querySelector('#asset-mapping-list').innerHTML = '';
  document.querySelector('#save-asset-button').disabled = false;
  let item = null;
  if (state.assetEditingId !== null) {
    try {
      const data = await getJson(`/api/settings/ativos/${encodeURIComponent(state.assetEditingId)}`);
      item = data.item;
    } catch (error) {
      showToast(error.message, 'error');
      return;
    }
  }
  const selectedUheId = item?.uheId || Number(document.querySelector('#asset-uhe-select').value);
  assetForm.elements.namedItem('uheId').value = String(selectedUheId || '');
  assetForm.elements.namedItem('uheId').disabled = Boolean(item);
  assetForm.elements.namedItem('name').value = item?.name || '';
  assetForm.elements.namedItem('standardAssetId').value = String(item?.standardAssetId || '');
  renderAssetTypeOptions(item?.typeId);
  state.assetParents = item?.parents ? [...item.parents] : (defaultParent ? [{ id: defaultParent.id, name: defaultParent.name }] : []);
  renderAssetParents();
  (item?.mappings || []).forEach(addAssetMappingRow);
  document.querySelector('#asset-dialog-mode').textContent = item ? 'EDIÇÃO DE CONFIGURAÇÃO' : 'NOVA CONFIGURAÇÃO';
  document.querySelector('#asset-dialog-title').textContent = item ? `Editar ${item.name}` : (defaultParent ? `Novo filho de ${defaultParent.name}` : 'Novo ativo');
  assetDialog.showModal();
}

async function saveAsset(event) {
  event.preventDefault();
  if (!assetForm.reportValidity()) return;
  const button = document.querySelector('#save-asset-button');
  const status = document.querySelector('#asset-form-status');
  button.disabled = true;
  status.textContent = 'Salvando...';
  try {
    const mappings = [...document.querySelectorAll('.asset-mapping-row')].map((row) => ({
      systemId: row.querySelector('[data-mapping-system]').value,
      externalId: row.querySelector('[data-mapping-external]').value.trim()
    }));
    const payload = {
      uheId: assetForm.elements.namedItem('uheId').value,
      name: assetForm.elements.namedItem('name').value.trim(),
      standardAssetId: assetForm.elements.namedItem('standardAssetId').value,
      typeId: assetForm.elements.namedItem('typeId').value,
      parentIds: state.assetParents.map((parent) => parent.id),
      mappings
    };
    const editing = state.assetEditingId !== null;
    const data = await requestJson(editing ? `/api/settings/ativos/${encodeURIComponent(state.assetEditingId)}` : '/api/settings/ativos', {
      method: editing ? 'PUT' : 'POST', body: JSON.stringify(payload)
    });
    assetDialog.close();
    await loadAssetRoots();
    await selectAsset({
      id: data.item.id,
      uheId: data.item.uheId,
      name: data.item.name,
      typeName: data.item.typeName,
      hierarchyLevel: data.item.hierarchyLevel,
      hasChildren: false
    });
    showToast(editing ? 'Ativo atualizado com sucesso.' : 'Ativo cadastrado com sucesso.', 'success');
  } catch (error) {
    status.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

async function selectConfiguration(configuration) {
  if (!validViews.includes(configuration)) {
    showToast('Este cadastro ainda não está disponível.', 'warning');
    return;
  }
  document.querySelectorAll('[data-configuration]').forEach((button) => {
    const selected = button.dataset.configuration === configuration;
    button.classList.toggle('active', selected);
    if (selected) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });
  document.querySelectorAll('[data-settings-view]').forEach((view) => {
    view.hidden = view.dataset.settingsView !== configuration;
  });
  const currentUrl = new URL(window.location.href);
  if (configuration === 'uhes') currentUrl.searchParams.delete('view');
  else currentUrl.searchParams.set('view', configuration);
  window.history.replaceState(null, '', `${currentUrl.pathname}${currentUrl.search}`);
  if (configuration !== 'ons-sync') stopOnsSyncPolling();
  if (configuration === 'uhes' && !state.uhesLoaded) {
    try {
      await loadUhes();
      state.uhesLoaded = true;
    } catch (error) {
      document.querySelector('#uhe-table-body').innerHTML =
        `<tr><td colspan="9" class="table-message">${escapeHtml(error.message)}</td></tr>`;
      showToast(error.message, 'error');
    }
  }
  if (configuration === 'perfis') await loadRbacSettings(state.isAdmin);
  if (configuration === 'grupos') await loadAccessGroups(state.isAdmin);
  if (configuration === 'ons-sync') await loadOnsSyncSettings(state.isAdmin);
  if (configuration === 'mpp-config') await loadMppSettings(state.isAdmin, showToast);
  if (configuration === 'funcionarios' && !state.employeesLoaded) {
    try {
      await loadEmployees();
    } catch (error) {
      document.querySelector('#employee-table-body').innerHTML =
        `<tr><td colspan="5" class="table-message">${escapeHtml(error.message)}</td></tr>`;
      showToast(error.message, 'error');
    }
  }
  if (configuration === 'areas' && !state.areasLoaded) {
    try {
      await loadAreas();
    } catch (error) {
      document.querySelector('#area-table-body').innerHTML = `<tr><td colspan="4" class="table-message">${escapeHtml(error.message)}</td></tr>`;
      showToast(error.message, 'error');
    }
  }
  if (configuration === 'empresas' && !state.configuredCompaniesLoaded) {
    try {
      await loadCompanies();
    } catch (error) {
      document.querySelector('#company-table-body').innerHTML = `<tr><td colspan="6" class="table-message">${escapeHtml(error.message)}</td></tr>`;
      showToast(error.message, 'error');
    }
  }
  if (configuration === 'ativos' && !state.assetCatalogsLoaded) {
    try {
      await loadAssetCatalogs();
    } catch (error) {
      document.querySelector('#asset-tree').innerHTML = `<li class="asset-empty">${escapeHtml(error.message)}</li>`;
      showToast(error.message, 'error');
    }
  }
}

function bindInteractions() {
  document.querySelectorAll('[data-configuration]').forEach((button) => {
    button.addEventListener('click', () => void selectConfiguration(button.dataset.configuration));
  });
  const debounce = (fn, delay = 150) => {
    let timer = null;
    return (...args) => {
      clearTimeout(timer);
      timer = setTimeout(() => fn(...args), delay);
    };
  };
  document.querySelector('#new-uhe-button').addEventListener('click', openNewDialog);
  document.querySelector('#uhe-search').addEventListener('input', debounce(renderUheTable));
  document.querySelector('#dialog-close-button').addEventListener('click', closeDialog);
  document.querySelector('#dialog-cancel-button').addEventListener('click', closeDialog);
  form.elements.namedItem('photo').addEventListener('change', () => void previewSelectedPhoto());
  form.elements.namedItem('removePhoto').addEventListener('change', togglePhotoRemoval);
  form.addEventListener('submit', saveUhe);
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) closeDialog();
  });

  document.querySelector('#new-employee-button').addEventListener('click', openNewEmployeeDialog);
  document.querySelector('#employee-search').addEventListener('input', debounce(renderEmployeeTable));
  document.querySelector('#include-inactive-employees').addEventListener('change', async () => {
    try {
      await loadEmployees();
    } catch (error) {
      document.querySelector('#employee-table-body').innerHTML =
        `<tr><td colspan="5" class="table-message">${escapeHtml(error.message)}</td></tr>`;
      showToast(error.message, 'error');
    }
  });
  document.querySelector('#employee-dialog-close-button').addEventListener('click', closeEmployeeDialog);
  document.querySelector('#employee-dialog-cancel-button').addEventListener('click', closeEmployeeDialog);
  employeeForm.elements.namedItem('uheId').addEventListener('change', () => renderEmployeeAreas());
  employeeForm.elements.namedItem('stateId').addEventListener('change', () => renderEmployeeCities());
  employeeForm.elements.namedItem('photo').addEventListener('change', () => void previewSelectedEmployeePhoto());
  employeeForm.elements.namedItem('removePhoto').addEventListener('change', toggleEmployeePhotoRemoval);
  employeeForm.addEventListener('submit', saveEmployee);
  employeeDialog.addEventListener('click', (event) => {
    if (event.target === employeeDialog) closeEmployeeDialog();
  });

  document.querySelector('#new-area-button').addEventListener('click', () => openAreaDialog());
  document.querySelector('#area-search').addEventListener('input', debounce(renderAreaTable));
  document.querySelector('#area-dialog-close-button').addEventListener('click', () => areaDialog.close());
  document.querySelector('#area-dialog-cancel-button').addEventListener('click', () => areaDialog.close());
  areaForm.addEventListener('submit', saveArea);
  areaDialog.addEventListener('click', (event) => { if (event.target === areaDialog) areaDialog.close(); });

  document.querySelector('#new-company-button').addEventListener('click', () => openCompanyDialog());
  document.querySelector('#company-search').addEventListener('input', debounce(renderCompanyTable));
  document.querySelector('#company-dialog-close-button').addEventListener('click', () => companyDialog.close());
  document.querySelector('#company-dialog-cancel-button').addEventListener('click', () => companyDialog.close());
  companyForm.addEventListener('submit', saveCompany);
  companyDialog.addEventListener('click', (event) => { if (event.target === companyDialog) companyDialog.close(); });

  document.querySelector('#asset-uhe-select').addEventListener('change', () => void loadAssetRoots().catch((error) => showToast(error.message, 'error')));
  document.querySelector('#refresh-assets-button').addEventListener('click', () => void loadAssetRoots().catch((error) => showToast(error.message, 'error')));
  document.querySelector('#new-asset-button').addEventListener('click', () => void openAssetDialog());
  document.querySelector('#new-child-asset-button').addEventListener('click', () => {
    if (state.selectedAsset) void openAssetDialog(null, state.selectedAsset);
  });
  document.querySelector('#edit-asset-button').addEventListener('click', () => {
    if (state.selectedAsset) void openAssetDialog(state.selectedAsset.id);
  });
  document.querySelector('#asset-dialog-close-button').addEventListener('click', () => assetDialog.close());
  document.querySelector('#asset-dialog-cancel-button').addEventListener('click', () => assetDialog.close());
  assetForm.elements.namedItem('standardAssetId').addEventListener('change', () => renderAssetTypeOptions());
  assetForm.elements.namedItem('uheId').addEventListener('change', () => {
    state.assetParents = [];
    renderAssetParents();
    document.querySelector('#asset-parent-results').innerHTML = '';
  });
  document.querySelector('#asset-parent-search').addEventListener('input', () => {
    clearTimeout(state.assetParentSearchTimer);
    state.assetParentSearchTimer = setTimeout(() => void searchAssetParents(), 260);
  });
  document.querySelector('#asset-parent-search').addEventListener('focus', () => {
    if (!document.querySelector('#asset-parent-results').children.length) void searchAssetParents();
  });
  document.querySelector('#add-asset-mapping-button').addEventListener('click', () => addAssetMappingRow());
  assetForm.addEventListener('submit', saveAsset);
  assetDialog.addEventListener('click', (event) => { if (event.target === assetDialog) assetDialog.close(); });
}

async function init() {
  const user = await initializeAuthenticatedPage();
  state.isAdmin = Boolean(user.admin);
  document.querySelector('#new-uhe-button').hidden = !state.isAdmin;
  document.querySelector('#new-employee-button').hidden = !state.isAdmin;
  document.querySelector('#new-area-button').hidden = !state.isAdmin;
  document.querySelector('#new-company-button').hidden = !state.isAdmin;
  document.querySelector('#new-asset-button').hidden = !state.isAdmin;
  if (!state.isAdmin) {
    const subtitle = document.querySelector('.settings-header p');
    if (subtitle) subtitle.textContent = 'Consulta dos cadastros do painel executivo — acesso somente leitura.';
  }
  replaceLocalIcons();
  bindInteractions();
  const requestedView = new URLSearchParams(window.location.search).get('view') || 'uhes';
  await selectConfiguration(validViews.includes(requestedView) ? requestedView : 'uhes');
}

init();
