import { getJson } from './api.js';
import { initializeAuthenticatedPage, canAccess } from './auth-session.js?v=20261230-eng-rbac';
import { replaceLocalIcons } from './icons.js';
import { initializeRiskForm } from './risk-form.js';

const plant = document.querySelector('#risk-plant');
const year = document.querySelector('#risk-year');
const report = document.querySelector('#risk-report');
const statusFilter = document.querySelector('#risk-status-filter');
const specialtyFilter = document.querySelector('#risk-specialty-filter');
const status = document.querySelector('#risk-status');
const body = document.querySelector('#risk-body');
const tree = document.querySelector('#risk-tree');
let data = { items: [], locations: [] };
let selected = null;
let requestId = 0;
const columns = [['code','Código'],['year','Ano'],['status','Status'],['statusNotes','Observação do status'],['location','Localização'],['subsystem','Subsistema'],['equipment','Equipamento'],['deviation','Desvio'],['specialty','Especialidade'],['recommendation','Recomendação'],['probability','Probabilidade'],['consequence','Consequência'],['risk','Risco'],['action','Ação'],['tracking','Rastreamento da ação'],['responsible','Responsável'],['deadline','Prazo'],['evidence','Evidência'],['edit','Editar']];
const longColumns = new Set(['statusNotes','deviation','recommendation','tracking','evidence']);
const openRisk = initializeRiskForm(async plantId => { plant.value = plantId; await load(); }, () => ({ plant:plant.value, year:year.value }));

/** Converte a cor ARGB/RGB numérica cadastrada para RGB CSS. */
export function riskColor(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  if (!Number.isSafeInteger(number)) return null;
  return `#${(number >>> 0 & 0xffffff).toString(16).padStart(6,'0')}`;
}

/** Cria elementos com texto seguro, inclusive para conteúdo vindo do banco. */
function element(tag, text) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}
/** Aplica o nível selecionado da árvore aos riscos do recorte atual. */
function renderRows() {
  const rows = data.items.filter(item => !selected || (
    item[selected.field] === selected.id &&
    (selected.locationId === undefined || item.locationId === selected.locationId)
  ));
  body.replaceChildren(...rows.map(item => {
    const row = element('tr');
    columns.forEach(([key]) => {
      const cell = element('td');
      if (longColumns.has(key)) cell.classList.add('risk-long');
      if (key === 'edit') {
        cell.classList.add('risk-edit');
        if (!canAccess('ENGENHARIA','EDITAR',data.selectedPlant,'CONTROLE_RISCOS')) { row.append(cell); return; }
        const edit = element('button'); edit.type = 'button'; edit.className = 'secondary-action risk-edit-button';
        // edit.title = 'Editar';
        const icon = element('i'); icon.setAttribute('data-local-icon','pencil'); edit.append(icon);
        edit.setAttribute('aria-label',`Editar risco ${item.code || item.id}`);
        edit.addEventListener('click',() => openRisk(item.id)); cell.append(edit);
      } else if (key === 'code') {
        const code = element('button'); code.type = 'button'; code.className = 'risk-code-button';
        code.title = canAccess('ENGENHARIA','EDITAR',data.selectedPlant,'CONTROLE_RISCOS') ? 'Editar' : 'Risco';
        code.setAttribute('aria-label', `Editar risco ${item.code || item.id}`);
        const dot = element('span'); dot.className = 'risk-code-dot';
        dot.setAttribute('aria-hidden', 'true');
        const color = riskColor(item.riskColor);
        if (color) dot.style.backgroundColor = color;
        code.append(dot, element('span', item.code || String(item.id)));
        if (canAccess('ENGENHARIA','EDITAR',data.selectedPlant,'CONTROLE_RISCOS')) code.addEventListener('click', () => openRisk(item.id));
        else code.disabled = true;
        cell.append(code);
      } else if (key === 'evidence' && item.evidence) {
        let url;
        try { url = new URL(item.evidence); } catch { /* Evidência textual é exibida sem link. */ }
        if (url && ['https:','http:'].includes(url.protocol)) {
          const link = element('a',item.evidence); link.href = url.href; link.target = '_blank'; link.rel = 'noopener noreferrer'; cell.append(link);
        } else cell.textContent = item.evidence;
      } else cell.textContent = item[key] ?? '—';
      if (key === 'risk') {
        const color = riskColor(item.riskColor);
        if (color) {
          cell.style.backgroundColor = color;
          const rgb = [1,3,5].map(index => parseInt(color.slice(index,index+2),16));
          cell.style.color = (rgb[0]*299+rgb[1]*587+rgb[2]*114)/1000 > 145 ? '#111111' : '#ffffff';
        }
      }
      row.append(cell);
    });
    return row;
  }));
  replaceLocalIcons(body);
  if (!rows.length) { const cell = element('td', 'Nenhum risco encontrado para os filtros selecionados.'); cell.colSpan = columns.length; const row = element('tr'); row.append(cell); body.append(row); }
  document.querySelector('#risk-count').textContent = `${rows.length} risco(s)`;
  const plantName = data.plants?.find(item => String(item.id) === plant.value)?.name;
  const title = selected?.name || 'Riscos da UHE';
  document.querySelector('#risk-scope').textContent = plantName ? `${title} — ${plantName}` : title;
}
/** Monta sistemas, localizações e subsistemas, com inclusão contextual no terceiro nível. */
function renderTree() {
  tree.replaceChildren();
  const buttons = [];
  function button(label, selection) {
    const node = element('button', label); node.type = 'button';
    node.setAttribute('aria-pressed', String(selection === null)); buttons.push(node);
    node.addEventListener('click', () => {
      selected = selection; buttons.forEach(item => item.setAttribute('aria-pressed', String(item === node))); renderRows();
    });
    return node;
  }
  const treeTarget = typeof document.createDocumentFragment === 'function' ? document.createDocumentFragment() : tree;
  treeTarget.append(button('Todos os riscos da UHE', null));
  const systems = new Map();
  data.locations.forEach(location => {
    if (!systems.has(location.systemId)) systems.set(location.systemId, []);
    systems.get(location.systemId).push(location);
  });
  systems.forEach((locations, id) => {
    const details = element('details'); details.open = true;
    const summary = element('summary');
    summary.append(button(locations[0].systemName, { field:'systemId', id, name:locations[0].systemName }));
    details.append(summary);
    const list = element('ul');
    const groupedLocations = new Map();
    locations.forEach(location => {
      if (!groupedLocations.has(location.locationId)) groupedLocations.set(location.locationId, []);
      groupedLocations.get(location.locationId).push(location);
    });
    groupedLocations.forEach(subsystems => {
      const location = subsystems[0];
      const item = element('li');
      const locationDetails = element('details'); locationDetails.open = true;
      const locationSummary = element('summary');
      locationSummary.append(button(location.locationName, { field:'locationId', id:location.locationId, name:location.locationName }));
      locationDetails.append(locationSummary);
      const children = element('ul');
      const seen = new Set();
      subsystems.forEach(subsystem => {
        if (seen.has(subsystem.subsystemId)) return;
        seen.add(subsystem.subsystemId);
        const child = element('li'); child.className = 'risk-subsystem-row';
        child.append(button(subsystem.subsystemName, { field:'subsystemId', id:subsystem.subsystemId, locationId:location.locationId, name:`${location.locationName} / ${subsystem.subsystemName}` }));
        const add = element('button'); add.type = 'button'; add.className = 'risk-add-button';
        add.hidden = !canAccess('ENGENHARIA','EDITAR',data.selectedPlant,'CONTROLE_RISCOS');
        const addIcon = element('i'); addIcon.setAttribute('data-local-icon','plus'); add.append(addIcon);
        add.title = 'Novo risco';
        add.setAttribute('aria-label',`Novo risco em ${location.locationName} / ${subsystem.subsystemName}`);
        add.addEventListener('click', () => openRisk(null, {
          UHE_ID:subsystem.plantId, SISTEMA_ID:subsystem.systemId,
          LOCALIZACAO_ID:subsystem.locationId, SUBSISTEMA_ID:subsystem.subsystemId,
          systemName:subsystem.systemName, subsystemName:subsystem.subsystemName
        }));
        child.append(add); children.append(child);
      });
      locationDetails.append(children); item.append(locationDetails); list.append(item);
    });
    details.append(list); treeTarget.append(details);
  });
  if (treeTarget !== tree) tree.append(treeTarget);
  replaceLocalIcons(tree);
}
/** Atualiza filtros e dados; descarta respostas antigas em trocas rápidas de seleção. */
async function load() {
  const id = ++requestId;
  status.textContent = 'Carregando riscos...'; body.replaceChildren(); tree.replaceChildren();
  document.querySelector('#risk-count').textContent = '';
  document.querySelector('#risk-results').setAttribute('aria-busy', 'true');
  const query = new URLSearchParams({ plant:plant.value, year:year.value, report:String(report.checked), status:statusFilter.value, specialty:specialtyFilter.value });
  try {
    const result = await getJson(`/api/risks?${query}`);
    if (id !== requestId) return;
    data = result; selected = null;
    const previousYear = year.value;
    const previousStatus = statusFilter.value;
    const previousSpecialty = specialtyFilter.value;
    statusFilter.replaceChildren(new Option('Todos', ''), ...data.statuses.map(item => new Option(item.name, item.id)));
    statusFilter.value = previousStatus;
    specialtyFilter.replaceChildren(new Option('Todas', ''), ...data.specialties.map(item => new Option(item.name, item.id)));
    specialtyFilter.value = previousSpecialty;
    plant.replaceChildren(...data.plants.map(item => new Option(item.name, item.id)));
    plant.value = String(data.selectedPlant ?? '');
    year.replaceChildren(new Option('Todos', ''), ...data.years.map(value => new Option(value, value)));
    year.value = previousYear;
    renderTree(); renderRows();
    status.textContent = data.plants.length ? '' : 'Nenhuma UHE ativa cadastrada.';
  } catch (error) {
    if (id !== requestId) return;
    data = { items:[], locations:[] }; selected = null;
    status.textContent = `${error.message} Use Atualizar para tentar novamente.`;
  } finally {
    if (id === requestId) document.querySelector('#risk-results').setAttribute('aria-busy', 'false');
  }
}

const header = element('tr'); columns.forEach(([key, label]) => { const cell = element('th', label); cell.scope = 'col'; if (longColumns.has(key)) cell.classList.add('risk-long'); if (key === 'edit') cell.classList.add('risk-edit'); header.append(cell); });
document.querySelector('#risk-head').append(header);
[plant,year,report,statusFilter,specialtyFilter].forEach(input => input.addEventListener('change', load));
document.querySelector('#risk-refresh').addEventListener('click', load);
replaceLocalIcons();
initializeAuthenticatedPage().then(load).catch(error => { status.textContent = error.message; });
