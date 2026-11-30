import { getJson } from './api.js';
import { replaceLocalIcons } from './icons.js';

const labels = {
  applications: { title: 'Aplicações', singular: 'aplicação', create: 'Nova aplicação', max: 50 },
  modules: { title: 'Módulos', singular: 'módulo', create: 'Novo módulo', max: 50 },
  permissions: { title: 'Permissões e regras', singular: 'permissão', create: 'Nova permissão', max: 80 },
  roles: { title: 'Perfis', singular: 'perfil', create: 'Novo perfil', max: 80 }
};
const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const same = (a, b) => String(a) === String(b);
const root = () => document.querySelector('#rbac-settings');
const localTime = value => value ? new Date(value).toLocaleString('pt-BR') : '—';
const codeHtml = value => escape(value).replace(/([_.-])/g, '$1<wbr>');
let data, applicationId = '', kind = 'modules', search = '';
const collapsed = new Set();

/** Carrega exclusivamente os cadastros que definem a estrutura RBAC. */
export async function loadRbacSettings(isAdmin) {
  if (!isAdmin) { root().textContent = 'Somente administradores podem configurar a estrutura de acesso.'; return; }
  root().textContent = 'Carregando estrutura de acesso...';
  try {
    data = await getJson('/api/settings/rbac');
    if (!data.applications.some(item => same(item.id, applicationId))) applicationId = data.applications[0]?.id ?? '';
    render();
  } catch (error) {
    root().innerHTML = `<p role="alert">${escape(error.message)}</p><button type="button" class="secondary-button" id="rbac-retry">Tentar novamente</button>`;
    root().querySelector('#rbac-retry').onclick = () => void loadRbacSettings(isAdmin);
  }
}

function options(items) {
  return items.map(item => `<option value="${escape(item.id)}">${escape(item.name)}${item.active ? '' : ' (inativo)'}</option>`).join('');
}

function render() {
  const selected = data.applications.find(item => same(item.id, applicationId));
  root().innerHTML = `
    <div class="configuration-heading"><i data-local-icon="person-lock"></i><h2>Estrutura de controle de acesso</h2></div>
    <p class="rbac-intro">Cadastre aplicações, organize seus módulos e regras e componha os conjuntos de permissões dos perfis.</p>
    <div class="rbac-workspace">
    <section class="rbac-app-panel" aria-labelledby="rbac-app-title">
      <header class="rbac-panel-heading"><h3 id="rbac-app-title">Aplicações</h3><button type="button" class="primary-button" id="rbac-new-application">Nova aplicação</button></header>
      <ul class="rbac-app-list">${data.applications.map(app => `<li class="rbac-app-row ${same(app.id, applicationId) ? 'selected' : ''}">
        <button type="button" class="rbac-app-select" data-rbac-app="${escape(app.id)}" aria-pressed="${same(app.id, applicationId)}"><strong>${escape(app.name)}</strong><small>${escape(app.code)}${app.active ? '' : ' · Inativa'}</small></button>
        <button type="button" class="secondary-button rbac-edit-application" data-rbac-app-edit="${escape(app.id)}" aria-label="Editar aplicação ${escape(app.name)}">Editar</button>
      </li>`).join('') || '<li class="rbac-empty">Cadastre uma aplicação para começar.</li>'}</ul>
    </section>
    <section class="rbac-structure-panel" aria-labelledby="rbac-structure-title">
    <header class="rbac-panel-heading"><div class="rbac-panel-title"><h3 id="rbac-structure-title">${escape(selected?.name || 'Estrutura de acesso')}</h3><small>${selected ? escape(selected.code) : 'Selecione ou cadastre uma aplicação'}</small></div>
    <nav class="rbac-tabs" aria-label="Estrutura da aplicação">${['modules', 'roles'].map(key => `<button type="button" class="secondary-button ${kind === key ? 'active' : ''}" data-rbac-tab="${key}" aria-pressed="${kind === key}">${labels[key].title}</button>`).join('')}</nav></header>
    <div class="rbac-toolbar">
      <label>Buscar<input type="search" id="rbac-search" placeholder="Código, nome ou descrição" value="${escape(search)}"></label>
      <button type="button" class="primary-button" id="rbac-create" ${!applicationId ? 'disabled' : ''}>${labels[kind].create}</button></div>
    <p id="rbac-status" role="status"></p>
    <ul class="rbac-tree" id="rbac-rows" aria-label="${kind === 'modules' ? 'Módulos e permissões' : 'Perfis e permissões vinculadas'}"></ul>
    </section></div>`;
  replaceLocalIcons(root());
  root().querySelector('#rbac-new-application').onclick = () => openEditor(null, 'applications');
  root().querySelectorAll('[data-rbac-app]').forEach(button => {
    button.onclick = () => { applicationId = button.dataset.rbacApp; search = ''; render(); };
  });
  root().querySelectorAll('[data-rbac-app-edit]').forEach(button => {
    button.onclick = () => openEditor(data.applications.find(app => same(app.id, button.dataset.rbacAppEdit)), 'applications');
  });
  root().querySelectorAll('[data-rbac-tab]').forEach(button => {
    button.onclick = () => { kind = button.dataset.rbacTab; search = ''; render(); };
  });
  let searchTimer = null;
  root().querySelector('#rbac-search').oninput = event => {
    search = event.target.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(renderRows, 150);
  };
  root().querySelector('#rbac-create').onclick = () => openEditor();
  renderRows();
}

function renderRows() {
  const matches = item => `${item.code} ${item.name} ${item.description || ''}`.toLocaleLowerCase('pt-BR').includes(search.toLocaleLowerCase('pt-BR'));
  const children = item => data.permissions.filter(permission => same(permission.applicationId, applicationId) && (kind === 'modules' ? same(permission.moduleId, item.id) : data.rolePermissions.some(link => same(link.roleId, item.id) && same(link.permissionId, permission.id))));
  const items = data[kind].filter(item => same(item.applicationId, applicationId) && (matches(item) || children(item).some(matches)));
  const copy = (item, extra = '') => `<div class="rbac-node-copy"><strong>${escape(item.name)}</strong><small>${codeHtml(item.code)}${item.active ? '' : ' · Inativo'}</small>${item.description ? `<p>${escape(item.description)}</p>` : ''}${extra}</div>`;
  root().querySelector('#rbac-rows').innerHTML = items.map(item => {
    const permissions = children(item).filter(permission => matches(item) || matches(permission));
    const nodeKey = `${kind}-${item.id}`;
    const expanded = search || !collapsed.has(nodeKey);
    const roleModules = kind === 'roles' ? data.modules.filter(module => children(item).some(permission => same(permission.moduleId, module.id))) : [];
    return `<li class="rbac-tree-node"><div class="rbac-node-row">
      <button type="button" class="rbac-expand" data-rbac-toggle="${escape(nodeKey)}" aria-expanded="${Boolean(expanded)}" aria-controls="rbac-children-${escape(nodeKey)}" aria-label="Mostrar ou ocultar permissões de ${escape(item.name)}">${expanded ? '▾' : '▸'}</button>
      ${copy(item, kind === 'roles' ? `<small class="rbac-role-scope">${roleModules.length ? 'Módulos: ' + roleModules.map(module => escape(module.name)).join(', ') : 'Sem permissões vinculadas'}</small>` : '')}<div class="rbac-node-actions"><button type="button" class="secondary-button" data-rbac-edit="${escape(item.id)}">Editar</button>
      ${kind === 'modules' ? `<button type="button" class="secondary-button" data-rbac-new-permission="${escape(item.id)}">Nova permissão</button>` : `<button type="button" class="secondary-button" data-rbac-link="${escape(item.id)}">Vincular permissão</button>`}</div></div>
      <ul class="rbac-tree-children" id="rbac-children-${escape(nodeKey)}" ${expanded ? '' : 'hidden'}>${permissions.map(permission => `<li class="rbac-permission-row"><span class="rbac-leaf" aria-hidden="true">↳</span>${copy(permission, kind === 'roles' ? `<small>Módulo: ${escape(data.modules.find(module => same(module.id, permission.moduleId))?.name || permission.moduleId)}</small>` : '')}${kind === 'modules' ? `<button type="button" class="secondary-button" data-rbac-permission-edit="${escape(permission.id)}">Editar</button>` : ''}</li>`).join('') || '<li class="rbac-empty">Nenhuma permissão ' + (kind === 'modules' ? 'cadastrada.' : 'vinculada.') + '</li>'}</ul></li>`;
  }).join('') || `<li class="rbac-empty">${applicationId ? 'Nenhum cadastro encontrado.' : 'Selecione uma aplicação para configurar a estrutura.'}</li>`;
  root().querySelectorAll('[data-rbac-edit]').forEach(button => { button.onclick = () => openEditor(data[kind].find(item => same(item.id, button.dataset.rbacEdit))); });
  root().querySelectorAll('[data-rbac-permission-edit]').forEach(button => { button.onclick = () => openEditor(data.permissions.find(item => same(item.id, button.dataset.rbacPermissionEdit)), 'permissions'); });
  root().querySelectorAll('[data-rbac-new-permission]').forEach(button => { button.onclick = () => openEditor(null, 'permissions', { moduleId: button.dataset.rbacNewPermission }); });
  root().querySelectorAll('[data-rbac-link]').forEach(button => { button.onclick = () => openEditor(data.roles.find(item => same(item.id, button.dataset.rbacLink)), 'roles', { linkOnly: true }); });
  root().querySelectorAll('[data-rbac-toggle]').forEach(button => {
    button.onclick = () => { const key = button.dataset.rbacToggle; if (collapsed.has(key)) collapsed.delete(key); else collapsed.add(key); renderRows(); };
  });
}

/** Modal de cadastro com matriz de permissões por módulo para os perfis. */
function openEditor(item = null, editingKind = kind, defaults = {}) {
  const scopedApp = item?.applicationId ?? applicationId;
  const modules = data.modules.filter(module => same(module.applicationId, scopedApp));
  const chosen = data.rolePermissions.filter(link => same(link.roleId, item?.id)).map(link => link.permissionId);
  const dialog = document.createElement('dialog');
  dialog.className = 'rbac-dialog';
  dialog.setAttribute('aria-labelledby', 'rbac-editor-title');
  dialog.innerHTML = `<form>
    <header><span class="eyebrow">CONTROLE DE ACESSO</span><h2 id="rbac-editor-title">${defaults.linkOnly ? 'Vincular permissões · ' + escape(item.name) : item ? 'Editar ' + labels[editingKind].singular : labels[editingKind].create}</h2></header>
    ${editingKind !== 'applications' ? `<p>Aplicação: <strong>${escape(data.applications.find(app => same(app.id, scopedApp))?.name)}</strong></p>` : ''}
    <div class="rbac-fields"><label>Código<input name="code" required maxlength="${labels[editingKind].max}" pattern="[A-Za-z0-9_.\\-]+" title="Letras, números, ponto, hífen ou sublinhado" value="${escape(item?.code)}"></label>
    <label>Nome<input name="name" required maxlength="120" value="${escape(item?.name)}"></label></div>
    <label>Descrição<textarea name="description" maxlength="500" rows="3">${escape(item?.description)}</textarea></label>
    ${editingKind === 'permissions' ? `<label>Módulo<select name="moduleId" required><option value="">Selecione um módulo</option>${options(modules)}</select></label>${modules.length ? '' : '<p>Cadastre primeiro um módulo nesta aplicação.</p>'}` : ''}
    <label class="rbac-check"><input type="checkbox" name="active" ${item?.active !== false ? 'checked' : ''}>Cadastro ativo</label>
    ${editingKind === 'roles' ? `<section class="rbac-matrix"><h3>Permissões do perfil</h3><p>O perfil pertence à aplicação e pode reunir permissões de vários módulos. Ao atribuí-lo a um usuário, o acesso é configurado por módulo e UHE; o bloqueio é definido nesse acesso.</p>
    <label class="rbac-module-filter">Exibir módulo<select data-rbac-module-filter><option value="">Todos os módulos</option>${options(modules)}</select></label>
    <p class="rbac-selection-summary" data-rbac-selection-summary role="status"></p>
    <p class="rbac-role-impact" data-rbac-role-impact role="status"></p>
    ${modules.map(module => {
      const permissions = data.permissions.filter(permission => same(permission.moduleId, module.id));
      return `<fieldset data-rbac-module-group="${escape(module.id)}"><legend>${escape(module.name)}${module.active ? '' : ' (inativo)'} <span data-rbac-module-count="${escape(module.id)}"></span></legend>${permissions.length ? `<div class="rbac-module-actions"><button type="button" class="secondary-button" data-rbac-select="${escape(module.id)}">Selecionar todas</button><button type="button" class="secondary-button" data-rbac-clear="${escape(module.id)}">Limpar</button></div>` : '<p>Nenhuma permissão cadastrada.</p>'}${permissions.map(permission => `<label class="rbac-check"><input type="checkbox" name="permissionIds" data-module="${escape(module.id)}" value="${escape(permission.id)}" ${chosen.some(id => same(id, permission.id)) ? 'checked' : ''}><span>${escape(permission.name)} <small>${codeHtml(permission.code)}${permission.active ? '' : ' · inativa'}</small>${permission.description ? `<small>${escape(permission.description)}</small>` : ''}</span></label>`).join('')}</fieldset>`;
    }).join('') || '<p>Cadastre módulos e permissões para compor este perfil.</p>'}</section>` : ''}
    <p id="rbac-error" role="alert"></p><footer><button type="button" class="secondary-button" id="rbac-cancel">Cancelar</button><button type="submit" class="primary-button">Salvar</button></footer></form>`;
  document.body.append(dialog);
  const form = dialog.querySelector('form');
  if (editingKind === 'permissions') form.elements.moduleId.value = String(item?.moduleId || defaults.moduleId || '');
  if (defaults.linkOnly) {
    form.querySelector('.rbac-fields').hidden = true;
    form.elements.description.closest('label').hidden = true;
    form.elements.active.closest('label').hidden = true;
  }
  if (item && !defaults.linkOnly) {
    const audit = document.createElement('p');
    audit.className = 'rbac-audit';
    audit.textContent = `Criado: ${localTime(item.createdAt)} · ${item.createdByName || item.createdBy || 'Autoria não registrada'}. Alterado: ${localTime(item.updatedAt)} · ${item.updatedByName || item.updatedBy || '—'}.`;
    form.querySelector('footer').before(audit);
  }
  dialog.querySelector('#rbac-cancel').onclick = () => dialog.close();
  dialog.addEventListener('close', () => dialog.remove());
  if (editingKind === 'roles') {
    const assignments = (data.roleAssignments || []).filter(assignment => same(assignment.roleId, item?.id));
    const initialModules = modules.filter(module => data.permissions.some(permission => same(permission.moduleId, module.id) && chosen.some(id => same(id, permission.id))));
    function updateSelection() {
      const checked = [...form.querySelectorAll('[name="permissionIds"]:checked')];
      const selectedModules = modules.filter(module => checked.some(input => same(input.dataset.module, module.id)));
      const removed = initialModules.filter(module => !selectedModules.some(selected => same(selected.id, module.id)));
      modules.forEach(module => {
        const escapedId = CSS.escape(String(module.id));
        const total = form.querySelectorAll(`[data-module="${escapedId}"]`).length;
        const count = checked.filter(input => same(input.dataset.module, module.id)).length;
        form.querySelector(`[data-rbac-module-count="${escapedId}"]`).textContent = `(${count}/${total})`;
      });
      form.querySelector('[data-rbac-selection-summary]').textContent = checked.length ? `${checked.length} permissão(ões) selecionada(s) em ${selectedModules.length} módulo(s). O filtro de exibição preserva as seleções dos demais módulos.` : 'Nenhuma permissão selecionada. Este perfil não estará disponível para novas atribuições em módulos até receber permissões.';
      const totalAssignments = assignments.reduce((sum, assignment) => sum + Number(assignment.grantCount), 0);
      const notices = [];
      if (totalAssignments) notices.push(`Perfil atribuído a ${totalAssignments} concessão(ões), incluindo acessos inativos ou bloqueados. Alterações nas permissões afetam essas atribuições.`);
      removed.forEach(module => {
        const affected = assignments.filter(assignment => assignment.moduleId == null || same(assignment.moduleId, module.id)).reduce((sum, assignment) => sum + Number(assignment.grantCount), 0);
        notices.push(`Sem permissões em ${module.name}: o perfil deixa de estar disponível para novas atribuições nesse módulo.${affected ? ` ${affected} concessão(ões) existente(s) utilizam esse perfil nesse escopo; seus vínculos serão preservados.` : ''}`);
      });
      if (!form.elements.active.checked) notices.push('Perfil inativo: suas permissões não devem autorizar acesso nas aplicações que o utilizam.');
      const impact = form.querySelector('[data-rbac-role-impact]');
      impact.textContent = notices.join(' '); impact.hidden = !notices.length;
    }
    form.addEventListener('change', updateSelection);
    form.querySelector('[data-rbac-module-filter]').onchange = event => {
      form.querySelectorAll('[data-rbac-module-group]').forEach(group => { group.hidden = Boolean(event.target.value) && !same(group.dataset.rbacModuleGroup, event.target.value); });
    };
    updateSelection();
  }
  dialog.querySelectorAll('[data-rbac-select], [data-rbac-clear]').forEach(button => {
    button.onclick = () => {
      const moduleId = button.dataset.rbacSelect || button.dataset.rbacClear;
      dialog.querySelectorAll(`[data-module="${CSS.escape(String(moduleId))}"]`).forEach(input => { input.checked = Boolean(button.dataset.rbacSelect); });
      form.dispatchEvent(new Event('change'));
    };
  });
  form.onsubmit = async event => {
    event.preventDefault();
    if (!form.reportValidity()) return;
    const save = form.querySelector('[type="submit"]'); save.disabled = true;
    dialog.querySelector('#rbac-error').textContent = 'Salvando...';
    try {
      const payload = { code: form.elements.code.value, name: form.elements.name.value, description: form.elements.description.value, active: form.elements.active.checked };
      if (editingKind !== 'applications') payload.applicationId = scopedApp;
      if (editingKind === 'permissions') payload.moduleId = form.elements.moduleId.value;
      if (editingKind === 'roles') payload.permissionIds = [...form.querySelectorAll('[name="permissionIds"]:checked')].map(input => input.value);
      const response = await fetch(`/api/settings/rbac/${editingKind}${item ? `/${item.id}` : ''}`, { method: item ? 'PUT' : 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(payload) });
      const result = await response.json().catch(() => ({}));
      if (response.status === 401) { window.location.assign('/login.html?returnTo=%2Fsettings.html%3Fview%3Dperfis'); throw new Error('Sessão expirada.'); }
      if (!response.ok) throw new Error(result.error || 'Não foi possível salvar o cadastro.');
      if (editingKind === 'applications') applicationId = result.item.id;
      dialog.close();
      await loadRbacSettings(true);
      const status = root().querySelector('#rbac-status');
      if (status) status.textContent = 'Cadastro salvo com sucesso.';
    } catch (error) { dialog.querySelector('#rbac-error').textContent = error.message; }
    finally { save.disabled = false; }
  };
  dialog.showModal();
}
