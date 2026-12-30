import { getJson } from './api.js';
import { canAccess } from './auth-session.js?v=20261230-eng-rbac';
import { classifyRisk } from './risk-classification.mjs';

const fields = [
  ['ID_RISCO','Código','text',100],['ANO_ABERTURA','Ano','number'],['UHE_ID','UHE','select'],
  ['STATUS_ID','Status','select'],['OBS_STATUS','Observação do status','textarea',300],
  ['SISTEMA_ID','Sistema','select'],['LOCALIZACAO_ID','Localização','select'],['SUBSISTEMA_ID','Subsistema','select'],
  ['CRITICIDADE_SUBSISTEMA','Criticidade do subsistema','text',10],
  ['EQUIPAMENTO','Equipamento','text',200],['ESPECIALIDADE_ID','Especialidade','select'],['DESVIO','Desvio','textarea'],
  ['RECOMENDACAO','Recomendação','textarea'],['PROBABILIDADE_ID','Probabilidade','select'],
  ['CONSEQUENCIA_ID','Consequência','select'],['RISCO_ID','Risco','text'],['ACAO_ID','Ação','select'],
  ['RASTREAMENTO_ACAO','Rastreamento da ação','textarea',300],['RESPONSAVEL_ID','Responsável','select'],
  ['PRAZO_EXECUCAO','Prazo','text',50],['EVIDENCIA_LINK','Evidência','textarea'],
  ['COMENTARIOS','Comentários','textarea'],
  ['EXPECTATIVA','Expectativa','number'],['SOBRESSALENTE','Sobressalente','checkbox'],['CRITICIDADE','Para o Relatório','checkbox']
];

/** Cria o formulário e controla catálogos dependentes, carregamento e gravação. */
export function initializeRiskForm(onSaved, context) {
  const dialog = document.querySelector('#risk-dialog');
  const form = document.querySelector('#risk-form');
  const grid = document.querySelector('#risk-form-fields');
  const feedback = document.querySelector('#risk-form-status');
  const save = document.querySelector('#risk-save');
  const audit = document.querySelector('#risk-audit');
  let catalogs = {};
  let editingId = null;
  let opening = 0;
  let saving = false;
  const controls = {};
  const riskIndicator = document.createElement('span');
  riskIndicator.className = 'risk-form-indicator';
  riskIndicator.setAttribute('aria-hidden', 'true');
  riskIndicator.hidden = true;
  fields.forEach(([key,title,type,max]) => {
    const label = document.createElement('label');
    const caption = document.createElement('span'); caption.textContent = title; label.append(caption);
    const input = document.createElement(type === 'select' ? 'select' : type === 'textarea' ? 'textarea' : 'input');
    input.name = key;
    if (type !== 'select' && type !== 'textarea') input.type = type;
    if (max) input.maxLength = max;
    if (['ID_RISCO','ANO_ABERTURA','CRITICIDADE_SUBSISTEMA','RISCO_ID'].includes(key)) input.readOnly = true;
    if (['CRITICIDADE_SUBSISTEMA','RISCO_ID'].includes(key)) input.placeholder = 'Automático';
    if (key === 'ID_RISCO') input.placeholder = 'Gerado automaticamente ao salvar';
    if (type === 'textarea') { input.rows = 3; label.classList.add('span-2'); }
    if (type === 'number') { input.min = '1'; input.max = key === 'ANO_ABERTURA' ? '9999' : '2147483647'; input.step = '1'; }
    if (['UHE_ID','ANO_ABERTURA'].includes(key)) input.required = true;
    if (type === 'checkbox') label.classList.add('risk-form-check');
    label.append(input);
    if (key === 'RISCO_ID') { label.classList.add('risk-classification-field'); label.append(riskIndicator); }
    grid.append(label); controls[key] = input;
  });
  function options(key, items, value = controls[key].value) {
    controls[key].replaceChildren(new Option('Selecione', ''), ...items.map(item => new Option(item.NOME, item.ID)));
    controls[key].value = value == null ? '' : String(value);
  }
  function refreshClassification() {
    const result = classifyRisk(catalogs, Object.fromEntries(Object.entries(controls).map(([key,input]) => [key,input.value])));
    controls.CRITICIDADE_SUBSISTEMA.value = result.criticality;
    controls.RISCO_ID.value = result.riskName;
    const risk = (catalogs.RISCO_ID || []).find(row => row.ID === result.riskId);
    const color = Number(risk?.COR);
    const hasColor = risk?.COR != null && String(risk.COR).trim() !== '' && Number.isSafeInteger(color);
    riskIndicator.style.backgroundColor = hasColor ? `#${(color >>> 0 & 0xffffff).toString(16).padStart(6, '0')}` : '';
    riskIndicator.hidden = !hasColor;
    feedback.textContent = result.error;
    save.disabled = Boolean(result.error);
    return result;
  }
  function refreshDependents(location = '', subsystem = '') {
    const system = controls.SISTEMA_ID.value;
    options('LOCALIZACAO_ID', catalogs.LOCALIZACAO_ID.filter(item => String(item.UHE_ID) === controls.UHE_ID.value && (!system || String(item.SISTEMA_ID) === system)), location);
    options('SUBSISTEMA_ID', catalogs.SUBSISTEMA_ID.filter(item => !system || String(item.SISTEMA_ID) === system), subsystem);
    refreshClassification();
  }
  ['SUBSISTEMA_ID','PROBABILIDADE_ID','CONSEQUENCIA_ID'].forEach(key => controls[key].addEventListener('change', refreshClassification));
  controls.UHE_ID.addEventListener('change', () => { controls.SISTEMA_ID.value = ''; refreshDependents(); });
  controls.SISTEMA_ID.addEventListener('change', () => refreshDependents());
  controls.LOCALIZACAO_ID.addEventListener('change', () => {
    const location = catalogs.LOCALIZACAO_ID.find(item => String(item.ID) === controls.LOCALIZACAO_ID.value);
    if (location) {
      controls.SISTEMA_ID.value = String(location.SISTEMA_ID);
      refreshDependents(location.ID, controls.SUBSISTEMA_ID.value);
    }
  });
  async function open(id = null, defaults = {}) {
    if (!canAccess('ENGENHARIA','EDITAR',id ? null : defaults.UHE_ID || context().plant || null,'CONTROLE_RISCOS')) return;
    const current = ++opening;
    editingId = id;
    form.reset(); feedback.textContent = 'Carregando formulário...';
    audit.hidden = true; audit.replaceChildren();
    save.disabled = true; grid.hidden = true;
    document.querySelector('#risk-dialog-title').textContent = id ? 'Editar risco' : 'Novo risco';
    dialog.showModal();
    try {
      const result = await getJson(`/api/risks/form${id ? `?id=${id}` : ''}`);
      if (current !== opening || !dialog.open) return;
      catalogs = result.catalogs;
      const item = result.item || { UHE_ID:context().plant, CRITICIDADE:false, SOBRESSALENTE:false, ...defaults,
        ANO_ABERTURA:result.currentYear, ID_RISCO:'' };
      controls.ESPECIALIDADE_ID.required = !result.item;
      if (!result.item) {
        // Usa os mesmos nomes resolvidos pela consulta da árvore, inclusive os fallbacks de ativos.
        for (const [key,label] of [['SISTEMA_ID','systemName'],['SUBSISTEMA_ID','subsystemName']]) {
          if (defaults[label]) catalogs[key] = catalogs[key].map(row => row.ID === defaults[key] ? { ...row, NOME:defaults[label] } : row);
        }
      }
      fields.filter(([, ,type]) => type === 'select').forEach(([key]) => options(key, catalogs[key] || [], item[key] ?? ''));
      fields.forEach(([key,,type]) => {
        if (type === 'checkbox') controls[key].checked = Boolean(item[key]);
        else if (type !== 'select') controls[key].value = item[key] ?? '';
      });
      const location = catalogs.LOCALIZACAO_ID.find(row => row.ID === item.LOCALIZACAO_ID);
      const subsystem = catalogs.SUBSISTEMA_ID.find(row => row.ID === item.SUBSISTEMA_ID);
      controls.SISTEMA_ID.value = String(item.SISTEMA_ID ?? location?.SISTEMA_ID ?? subsystem?.SISTEMA_ID ?? '');
      refreshDependents(item.LOCALIZACAO_ID, item.SUBSISTEMA_ID);
      if (result.item) {
        for (const [prefix,title] of [['CRIADO','Criado'],['ALTERADO','Alterado']]) {
          const line = document.createElement('p');
          const actor = item[`${prefix}_POR`];
          const name = item[`${prefix}_POR_NOME`];
          const date = item[`${prefix}_EM`];
          const when = date ? new Date(date).toLocaleString('pt-BR',{ timeZone:'America/Sao_Paulo' }) : 'não registrado';
          line.textContent = `${title} por: ${name ? `${name} (${actor})` : (actor ?? 'não registrado')} · Em: ${when}`;
          audit.append(line);
        }
        audit.hidden = false;
      }
      grid.hidden = false; refreshClassification();
    } catch (error) { if (current === opening) feedback.textContent = error.message; }
  }
  function close() { if (!saving) { opening++; dialog.close(); } }
  document.querySelector('#risk-cancel').addEventListener('click',close);
  document.querySelector('#risk-close').addEventListener('click',close);
  dialog.addEventListener('cancel',event => { if (saving) event.preventDefault(); else opening++; });
  form.addEventListener('submit',async event => {
    event.preventDefault(); if (saving || save.disabled) return;
    if (refreshClassification().error) return;
    const payload = {};
    fields.forEach(([key,,type]) => { if (!['SISTEMA_ID','ID_RISCO','ANO_ABERTURA','RISCO_ID','CRITICIDADE_SUBSISTEMA'].includes(key)) payload[key] = type === 'checkbox' ? controls[key].checked : controls[key].value; });
    saving = true; save.disabled = true; feedback.textContent = 'Salvando...';
    grid.inert = true;
    try {
      const response = await fetch(editingId ? `/api/risks/${editingId}` : '/api/risks', {
        method:editingId ? 'PUT' : 'POST', credentials:'same-origin',
        headers:{ 'Content-Type':'application/json', Accept:'application/json' }, body:JSON.stringify(payload)
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || 'Não foi possível salvar o risco.');
      dialog.close();
      await onSaved(payload.UHE_ID);
    } catch (error) { feedback.textContent = error.message; }
    finally { saving = false; save.disabled = false; grid.inert = false; }
  });
  return open;
}
