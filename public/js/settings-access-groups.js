import { getJson } from './api.js';
import { replaceLocalIcons } from './icons.js';

const endpoint = '/api/settings/access-groups';
const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const same = (left, right) => String(left) === String(right);
const option = item => `<option value="${escape(item.id)}">${escape(item.name)}${item.active ? '' : ' (inativo)'}</option>`;
const normalizeSearch = text => text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase('pt-BR').trim();
let loadSequence = 0;

export async function loadAccessGroups(isAdmin, message = '') {
  const root = document.querySelector('#access-group-settings');
  const sequence = ++loadSequence;
  root.innerHTML = `
    <div class="configuration-heading"><i data-local-icon="people"></i><h2>Grupos de usuários</h2></div>
    <p role="status">${isAdmin ? 'Carregando grupos…' : 'Somente administradores podem configurar grupos.'}</p>`;
  replaceLocalIcons(root);
  if (!isAdmin) return;

  try {
    const [data, catalog] = await Promise.all([getJson(endpoint), getJson('/api/settings/rbac')]);
    if (sequence !== loadSequence) return;
    root.querySelector('[role="status"]').textContent = message;
    root.insertAdjacentHTML('beforeend', `
      <div class="rbac-toolbar access-group-toolbar">
        <p>Os perfis de cada grupo são aplicados aos seus membros.</p>
        <button type="button" class="primary-button" data-group-new>Novo grupo</button>
      </div>
      <ul class="rbac-tree access-group-list">${data.groups.map(group => {
        const members = data.members.filter(member => same(member.groupId, group.id)).length;
        const modules = new Set(data.grants.filter(grant => same(grant.groupId, group.id)).map(grant => grant.moduleId)).size;
        return `<li class="rbac-tree-node"><div class="rbac-node-row">
          <div class="rbac-node-copy">
            <strong>${escape(group.name)}</strong>
            <small>${group.active ? 'Ativo' : 'Inativo'} · Usuários (${members}) · Páginas (${modules})</small>
          </div>
          <button type="button" class="secondary-button" data-group-edit="${escape(group.id)}" aria-label="Editar ${escape(group.name)}">Editar</button>
        </div></li>`;
      }).join('') || '<li class="rbac-empty">Nenhum grupo cadastrado.</li>'}</ul>`);
    root.querySelector('[data-group-new]').onclick = () => openAccessGroup(null, data, catalog);
    root.querySelectorAll('[data-group-edit]').forEach(button => {
      button.onclick = () => openAccessGroup(data.groups.find(group => same(group.id, button.dataset.groupEdit)), data, catalog);
    });
  } catch (error) {
    if (sequence !== loadSequence) return;
    root.querySelector('[role="status"]').textContent = [message, error.message].filter(Boolean).join(' ');
    root.insertAdjacentHTML('beforeend', '<button type="button" class="secondary-button" data-group-retry>Tentar novamente</button>');
    root.querySelector('[data-group-retry]').onclick = () => void loadAccessGroups(isAdmin, message);
  }
}

function openAccessGroup(group, data, catalog) {
  const memberIds = new Set(data.members.filter(member => same(member.groupId, group?.id)).map(member => String(member.userId)));
  const grants = data.grants.filter(grant => same(grant.groupId, group?.id));
  const moduleOf = moduleId => catalog.modules.find(module => same(module.id, moduleId));
  const applicationOf = module => catalog.applications.find(app => same(app.id, module?.applicationId));
  const plantOf = uheId => uheId == null ? 'Todas as UHEs ativas' : data.uhes.find(uhe => same(uhe.id, uheId))?.name;
  const roleOf = roleId => catalog.roles.find(role => same(role.id, roleId));
  const matchingScope = (grant, moduleId, uheId) => same(grant.moduleId, moduleId) && same(grant.uheId, uheId);
  const dialog = document.createElement('dialog');
  dialog.className = 'rbac-dialog access-group-dialog';
  dialog.setAttribute('aria-labelledby', 'access-group-dialog-title');
  dialog.innerHTML = `
    <form>
      <header class="user-access-header">
        <h2 id="access-group-dialog-title">${group ? 'Editar grupo' : 'Novo grupo'}</h2>
        <button type="button" class="secondary-button" data-group-close>Fechar</button>
      </header>
      <div class="rbac-fields access-group-name">
        <label>Nome do grupo<input name="name" maxlength="120" required value="${escape(group?.name)}"></label>
        <label class="rbac-check"><input type="checkbox" name="active" ${group?.active !== false ? 'checked' : ''}>Grupo ativo</label>
      </div>
      <details class="access-group-section">
        <summary data-group-member-count></summary>
        <label>Buscar usuário<input data-group-member-search type="search" placeholder="Nome ou login"></label>
        <div class="access-group-members" data-group-members></div>
      </details>
      <section class="access-group-section" aria-labelledby="access-group-permissions-title">
        <h3 id="access-group-permissions-title">Perfis por página e UHE</h3>
        <div class="access-group-scope">
          <label>Aplicação<select data-group-app><option value="">Selecione...</option>${catalog.applications.map(option).join('')}</select></label>
          <label>Página / módulo<select data-group-module></select></label>
          <label>UHE<select data-group-uhe></select></label>
        </div>
        <div data-group-roles></div>
        <div data-group-summary></div>
      </section>
      <footer>
        <p role="status" data-group-status></p>
        <button type="submit" class="primary-button">Salvar grupo</button>
      </footer>
    </form>`;

  const form = dialog.querySelector('form');
  const appSelect = dialog.querySelector('[data-group-app]');
  const moduleSelect = dialog.querySelector('[data-group-module]');
  const uheSelect = dialog.querySelector('[data-group-uhe]');
  const memberSearch = dialog.querySelector('[data-group-member-search]');
  const memberList = dialog.querySelector('[data-group-members]');
  const roleList = dialog.querySelector('[data-group-roles]');
  const summary = dialog.querySelector('[data-group-summary]');
  let busy = false;

  function renderMembers() {
    const search = normalizeSearch(memberSearch.value);
    const users = data.users.filter(user => search
      ? normalizeSearch(`${user.name} ${user.login || ''}`).includes(search)
      : memberIds.has(String(user.id)));
    memberList.innerHTML = users.map(user => `
      <label class="rbac-check"><input type="checkbox" data-group-member="${escape(user.id)}" ${memberIds.has(String(user.id)) ? 'checked' : ''}>
        <span>${escape(user.name)} <small>${escape(user.login)}${user.active ? '' : ' · Inativo'}${user.blocked ? ' · Bloqueado' : ''}</small></span>
      </label>`).join('') || `<p class="user-access-guide">${search ? 'Nenhum usuário encontrado.' : 'Busque um usuário pelo nome ou login para incluí-lo.'}</p>`;
  }

  function updateMemberCount() {
    dialog.querySelector('[data-group-member-count]').textContent = `Usuários do grupo (${memberIds.size})`;
  }

  function populateModules(moduleId = '') {
    const modules = catalog.modules.filter(module => same(module.applicationId, appSelect.value));
    moduleSelect.innerHTML = '<option value="">Selecione...</option>' + modules.map(option).join('');
    moduleSelect.disabled = !modules.length;
    moduleSelect.value = String(moduleId || (modules.length === 1 ? modules[0].id : ''));
  }

  function populateUhes(uheId = null) {
    uheSelect.innerHTML = '<option value="all">Todas as UHEs ativas</option>' + data.uhes.filter(uhe =>
      uhe.active || grants.some(grant => same(grant.moduleId, moduleSelect.value) && same(grant.uheId, uhe.id)),
    ).map(option).join('');
    uheSelect.disabled = !moduleSelect.value;
    uheSelect.value = uheId == null ? 'all' : String(uheId);
  }

  function currentUhe() {
    return uheSelect.value === 'all' ? null : Number(uheSelect.value);
  }

  function renderRoles() {
    const module = moduleOf(moduleSelect.value);
    if (!module) {
      roleList.innerHTML = '<p class="user-access-guide">Selecione uma página para escolher seus perfis.</p>';
      return;
    }
    const selectedIds = new Set(grants.filter(grant => matchingScope(grant, module.id, currentUhe())).map(grant => String(grant.roleId)));
    const permissionIds = new Set(catalog.permissions.filter(permission =>
      permission.active && same(permission.moduleId, module.id),
    ).map(permission => String(permission.id)));
    const allowedIds = new Set(catalog.rolePermissions.filter(link => permissionIds.has(String(link.permissionId))).map(link => String(link.roleId)));
    const allowNew = currentUhe() == null || data.uhes.some(uhe => uhe.active && same(uhe.id, currentUhe()));
    const roles = catalog.roles.filter(role => selectedIds.has(String(role.id)) || (allowNew && role.active && allowedIds.has(String(role.id))));
    roleList.innerHTML = roles.map(role => `
      <label class="rbac-check"><input type="checkbox" data-group-role="${escape(role.id)}" ${selectedIds.has(String(role.id)) ? 'checked' : ''}>
        <span>${escape(role.name)}${role.active ? '' : ' (inativo)'}
          ${role.description ? `<small>${escape(role.description)}</small>` : ''}
        </span>
      </label>`).join('') || '<p class="user-access-guide">Nenhum perfil ativo com permissão nesta página.</p>';
  }

  function renderSummary() {
    const scopes = new Map();
    for (const grant of grants) {
      const key = `${grant.moduleId}/${grant.uheId}`;
      if (!scopes.has(key)) scopes.set(key, { moduleId: grant.moduleId, uheId: grant.uheId, roles: [] });
      scopes.get(key).roles.push(roleOf(grant.roleId)?.name);
    }
    const entries = [...scopes.values()].sort((left, right) =>
      (moduleOf(left.moduleId)?.name || '').localeCompare(moduleOf(right.moduleId)?.name || '', 'pt-BR'));
    summary.innerHTML = entries.length ? `<h4>Perfis atribuídos ao grupo</h4><ul class="access-group-summary">${entries.map((entry, index) => {
      const module = moduleOf(entry.moduleId);
      const app = applicationOf(module);
      return `<li><button type="button" class="user-access-item" data-group-scope="${index}">
        <strong>${escape(app?.name)} · ${escape(module?.name)}</strong>
        <small>${escape(plantOf(entry.uheId))} · ${entry.roles.map(escape).join(', ')}</small>
      </button></li>`;
    }).join('')}</ul>` : '';
    summary.querySelectorAll('[data-group-scope]').forEach(button => {
      button.onclick = () => {
        const entry = entries[Number(button.dataset.groupScope)];
        const module = moduleOf(entry.moduleId);
        appSelect.value = String(module.applicationId);
        populateModules(module.id);
        populateUhes(entry.uheId);
        renderRoles();
        roleList.querySelector('input')?.focus();
      };
    });
  }

  memberSearch.oninput = renderMembers;
  memberList.onchange = event => {
    const { groupMember } = event.target.dataset;
    if (!groupMember) return;
    if (event.target.checked) memberIds.add(groupMember);
    else memberIds.delete(groupMember);
    updateMemberCount();
  };
  appSelect.onchange = () => { populateModules(); populateUhes(); renderRoles(); };
  moduleSelect.onchange = () => { populateUhes(); renderRoles(); };
  uheSelect.onchange = renderRoles;
  roleList.onchange = event => {
    const roleId = Number(event.target.dataset.groupRole);
    if (!roleId) return;
    const moduleId = Number(moduleSelect.value);
    const uheId = currentUhe();
    if (event.target.checked) grants.push({ moduleId, uheId, roleId });
    else {
      const index = grants.findIndex(grant => matchingScope(grant, moduleId, uheId) && same(grant.roleId, roleId));
      if (index >= 0) grants.splice(index, 1);
    }
    renderSummary();
  };

  dialog.querySelector('[data-group-close]').onclick = () => dialog.close();
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  form.onsubmit = async event => {
    event.preventDefault();
    if (busy || !form.reportValidity()) return;
    const payload = {
      name: form.elements.name.value.trim(),
      active: form.elements.active.checked,
      version: group?.version,
      memberIds: [...memberIds],
      grants: grants.map(({ moduleId, uheId, roleId }) => ({ moduleId, uheId, roleId })),
    };
    const status = form.querySelector('[data-group-status]');
    if (!payload.name) {
      status.textContent = 'Informe o nome do grupo.';
      form.elements.name.focus();
      return;
    }
    busy = true;
    const controls = [...form.querySelectorAll('input:enabled, select:enabled, button:enabled')];
    controls.forEach(control => { control.disabled = true; });
    status.textContent = 'Salvando grupo…';
    try {
      const response = await fetch(group ? `${endpoint}/${encodeURIComponent(group.id)}` : endpoint, {
        method: group ? 'PUT' : 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const result = await response.json().catch(() => ({}));
      if (response.status === 401) window.location.assign('/login.html?returnTo=%2Fsettings.html%3Fview%3Dgrupos');
      if (!response.ok) throw new Error(result.error || 'Não foi possível salvar o grupo.');
      dialog.close();
      await loadAccessGroups(true, group ? 'Grupo atualizado.' : 'Grupo criado.');
    } catch (error) {
      status.textContent = error.message;
    } finally {
      busy = false;
      controls.forEach(control => { control.disabled = false; });
    }
  };

  const initialGrant = grants[0];
  appSelect.value = String(applicationOf(moduleOf(initialGrant?.moduleId))?.id ?? catalog.applications[0]?.id ?? '');
  populateModules(initialGrant?.moduleId);
  populateUhes(initialGrant?.uheId);
  renderMembers();
  updateMemberCount();
  renderRoles();
  renderSummary();
  document.body.append(dialog);
  dialog.showModal();
}
