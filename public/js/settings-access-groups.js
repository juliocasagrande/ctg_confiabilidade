import { getJson } from './api.js';
import { replaceLocalIcons } from './icons.js';
import { buildEngenhariaTree, isEngenhariaApp } from './engenharia-access-tree.mjs?v=20261230-eng-rbac';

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
  const savedGrants = data.grants.filter(grant => same(grant.groupId, group?.id));
  const grants = [...savedGrants];
  const moduleOf = moduleId => catalog.modules.find(module => same(module.id, moduleId));
  const applicationOf = module => catalog.applications.find(app => same(app.id, module?.applicationId));
  const plantOf = uheId => data.uhes.find(uhe => same(uhe.id, uheId));
  const matchingScope = (grant, moduleId, uheId) => same(grant.moduleId, moduleId) && same(grant.uheId, uheId);
  const scopeValue = uheId => uheId == null ? 'all' : String(uheId);
  const dialog = document.createElement('dialog');
  dialog.className = 'rbac-dialog user-access-dialog access-group-dialog';
  dialog.setAttribute('aria-labelledby', 'access-group-dialog-title');
  dialog.innerHTML = `
    <form>
      <header class="user-access-header">
        <h2 id="access-group-dialog-title">${group ? 'Editar grupo' : 'Novo grupo'}</h2>
        <button type="button" class="secondary-button" data-group-close>Fechar</button>
      </header>
      <div class="access-group-body">
        <div class="rbac-fields access-group-name">
          <label>Nome do grupo<input name="name" maxlength="120" required value="${escape(group?.name)}"></label>
          <label class="rbac-check"><input type="checkbox" name="active" ${group?.active !== false ? 'checked' : ''}>Grupo ativo</label>
        </div>
        <details class="access-group-section">
          <summary data-group-member-count></summary>
          <label>Buscar usuário<input data-group-member-search type="search" placeholder="Nome ou login"></label>
          <div class="access-group-members" data-group-members></div>
        </details>
        <div class="user-access-layout">
          <section class="user-access-list" aria-labelledby="access-group-tree-title">
            <div class="user-access-list-heading"><h3 id="access-group-tree-title">Aplicações e módulos</h3></div>
            <ul class="user-access-tree" aria-label="Estrutura de acessos do grupo" data-group-tree></ul>
          </section>
          <section class="user-access-form" aria-labelledby="access-group-permissions-title">
            <div class="user-access-list-heading"><h3 id="access-group-permissions-title" data-group-panel-title></h3></div>
            <p class="user-access-notice" data-group-guide></p>
            <fieldset data-group-fields>
              <div class="rbac-fields">
                <label>Aplicação<select data-group-app disabled></select></label>
                <label>Módulo<select data-group-module-display disabled></select></label>
              </div>
              <label class="user-access-uhe-field">UHE<select data-group-uhe></select></label>
              <section class="user-access-roles" data-group-profile-section>
                <h3>Perfis com permissões neste módulo</h3>
                <div data-group-roles></div>
              </section>
            </fieldset>
          </section>
        </div>
      </div>
      <footer>
        <p role="status" data-group-status></p>
        <button type="submit" class="primary-button">Salvar grupo</button>
      </footer>
    </form>`;

  const form = dialog.querySelector('form');
  const tree = dialog.querySelector('[data-group-tree]');
  const appSelect = dialog.querySelector('[data-group-app]');
  const moduleSelect = dialog.querySelector('[data-group-module-display]');
  const uheSelect = dialog.querySelector('[data-group-uhe]');
  const memberSearch = dialog.querySelector('[data-group-member-search]');
  const memberList = dialog.querySelector('[data-group-members]');
  const roleList = dialog.querySelector('[data-group-roles]');
  let selectedModule = moduleOf(savedGrants[0]?.moduleId);
  let selectedScope = selectedModule ? scopeValue(savedGrants[0].uheId) : '';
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

  function renderScopeNodes(module, branch) {
    const scopes = new Map();
    for (const grant of grants.filter(grant => same(grant.moduleId, module.id))) {
      if (!scopes.has(grant.uheId)) scopes.set(grant.uheId, new Set());
      scopes.get(grant.uheId).add(String(grant.roleId));
    }
    const entries = [...scopes.entries()].map(([uheId, roleIds]) => ({
      uheId,
      roleIds,
      plant: plantOf(uheId),
      name: uheId == null ? 'Todas as UHEs ativas' : (plantOf(uheId)?.name ?? String(uheId)),
    })).sort((left, right) =>
      Number(right.uheId == null) - Number(left.uheId == null) || left.name.localeCompare(right.name, 'pt-BR'),
    );
    branch.innerHTML = entries.map(({ uheId, roleIds, plant, name }) => {
      const permissionIds = new Set(catalog.rolePermissions.filter(link => roleIds.has(String(link.roleId))).map(link => String(link.permissionId)));
      const permissions = catalog.permissions.filter(permission => same(permission.moduleId, module.id) && permissionIds.has(String(permission.id)));
      return `<li><button type="button" class="user-access-node" data-group-scope="${escape(scopeValue(uheId))}" data-group-module-id="${escape(module.id)}">
        <i class="user-access-tree-icon" data-local-icon="building-gear"></i>
        <span class="user-access-node-text"><strong>${escape(name)}</strong>${plant?.active === false ? '<small>UHE inativa</small>' : ''}</span>
      </button>
      <ul aria-label="Permissões vinculadas neste escopo">${permissions.map(permission => `
        <li class="user-access-permission"><i class="user-access-tree-icon" data-local-icon="user-round-check"></i><span class="user-access-node-text">${escape(permission.name)}${permission.active ? '' : ' (inativa)'}</span></li>`
      ).join('') || '<li class="user-access-tree-empty">Sem permissões vinculadas neste módulo.</li>'}</ul></li>`;
    }).join('') || '<li class="user-access-tree-empty">Nenhuma UHE configurada.</li>';
    replaceLocalIcons(branch);
  }

  function renderModuleNode(module) {
    return `<li><details ${same(module.id, selectedModule?.id) ? 'open' : ''}>
      <summary class="user-access-node" data-group-module="${escape(module.id)}">
        <i class="user-access-tree-icon" data-local-icon="combine"></i>
        <span class="user-access-node-text">${escape(module.name)}${module.active ? '' : '<small>Módulo inativo</small>'}</span>
      </summary>
      <ul data-group-module-scopes="${escape(module.id)}"></ul>
    </details></li>`;
  }

  function renderAppChildren(app) {
    const appModules = catalog.modules.filter(module => same(module.applicationId, app.id));
    if (!appModules.length) return '<li class="user-access-tree-empty">Nenhum módulo cadastrado.</li>';
    if (!isEngenhariaApp(app)) {
      return appModules.map(renderModuleNode).join('');
    }
    return buildEngenhariaTree(appModules).map(section => {
      const sectionOpen = section.modules.some(mod => same(mod.id, selectedModule?.id)) ||
        section.groups.some(grp => grp.modules.some(mod => same(mod.id, selectedModule?.id)));
      return `<li class="user-access-sidebar-section"><details ${sectionOpen ? 'open' : ''}>
        <summary class="user-access-node user-access-folder-node"><i class="user-access-tree-icon" data-local-icon="${escape(section.icon)}"></i>
          <span class="user-access-node-text"><strong>${escape(section.label)}</strong></span>
        </summary>
        <ul>${
          section.groups.map(group => {
            const groupOpen = group.modules.some(mod => same(mod.id, selectedModule?.id));
            return `<li class="user-access-sidebar-group"><details ${groupOpen ? 'open' : ''}>
              <summary class="user-access-node user-access-folder-node"><i class="user-access-tree-icon" data-local-icon="${escape(group.icon)}"></i>
                <span class="user-access-node-text"><strong>${escape(group.label)}</strong></span>
              </summary>
              <ul>${group.modules.map(renderModuleNode).join('')}</ul>
            </details></li>`;
          }).join('')
        }${
          section.modules.map(renderModuleNode).join('')
        }</ul>
      </details></li>`;
    }).join('');
  }

  function renderTree() {
    tree.innerHTML = catalog.applications.map(app => `
      <li><details ${same(app.id, selectedModule?.applicationId) ? 'open' : ''}>
        <summary class="user-access-node"><i class="user-access-tree-icon" data-local-icon="app-window"></i>
          <span class="user-access-node-text"><strong>${escape(app.name)}</strong>${app.active ? '' : '<small>Aplicação inativa</small>'}</span>
        </summary>
        <ul>${renderAppChildren(app)}</ul>
      </details></li>`
    ).join('') || '<li class="user-access-tree-empty">Nenhuma aplicação cadastrada.</li>';
    tree.querySelectorAll('[data-group-module-scopes]').forEach(branch => {
      renderScopeNodes(moduleOf(branch.dataset.groupModuleScopes), branch);
    });
    replaceLocalIcons(tree);
  }

  function markSelection() {
    const uheId = selectedScope === 'all' ? null : Number(selectedScope);
    const hasScopeNode = selectedScope && grants.some(grant => matchingScope(grant, selectedModule?.id, uheId));
    tree.querySelectorAll('[data-group-module], [data-group-scope]').forEach(node => {
      const selected = node.hasAttribute('data-group-scope')
        ? same(node.dataset.groupModuleId, selectedModule?.id) && node.dataset.groupScope === selectedScope
        : same(node.dataset.groupModule, selectedModule?.id) && !hasScopeNode;
      node.classList.toggle('selected', selected);
      if (selected) node.setAttribute('aria-current', 'true');
      else node.removeAttribute('aria-current');
    });
  }

  function renderRoles(uheId) {
    const assignedInScope = grant => matchingScope(grant, selectedModule.id, uheId);
    const selectedIds = new Set(grants.filter(assignedInScope).map(grant => String(grant.roleId)));
    const savedIds = new Set(savedGrants.filter(assignedInScope).map(grant => String(grant.roleId)));
    const permissionIds = new Set(catalog.permissions.filter(permission =>
      permission.active && same(permission.moduleId, selectedModule.id),
    ).map(permission => String(permission.id)));
    const allowedIds = new Set(catalog.rolePermissions.filter(link => permissionIds.has(String(link.permissionId))).map(link => String(link.roleId)));
    const allowNew = uheId == null || plantOf(uheId)?.active;
    const roles = catalog.roles.filter(role => {
      const id = String(role.id);
      return savedIds.has(id) || selectedIds.has(id) || (allowNew && role.active && allowedIds.has(id));
    });
    roleList.innerHTML = roles.map(role => `
      <label class="rbac-check"><input type="checkbox" data-group-role="${escape(role.id)}" ${selectedIds.has(String(role.id)) ? 'checked' : ''}>
        <span>${escape(role.name)}${role.active ? '' : ' (inativo)'}
          ${allowedIds.has(String(role.id)) ? '' : '<small>Sem permissões ativas neste módulo.</small>'}
          ${role.description ? `<small>${escape(role.description)}</small>` : ''}
        </span>
      </label>`).join('') || '<p class="user-access-guide">Nenhum perfil ativo com permissão nesta página.</p>';
  }

  function renderPanel() {
    const app = applicationOf(selectedModule);
    const uheId = selectedScope === 'all' ? null : Number(selectedScope);
    const guide = dialog.querySelector('[data-group-guide]');
    dialog.querySelector('[data-group-panel-title]').textContent =
      selectedScope ? 'Editar perfis do grupo' : 'Configurar acesso do módulo';
    guide.textContent = !selectedModule ? 'Selecione um módulo na árvore para configurar o acesso.'
      : selectedScope === 'all' ? 'Os perfis deste escopo se aplicam a todas as UHEs ativas, inclusive às que forem ativadas no futuro.'
        : selectedScope && plantOf(uheId)?.active === false ? 'UHE inativa. Você pode revisar os perfis já vinculados.'
          : '';
    guide.hidden = !guide.textContent;
    appSelect.innerHTML = app ? option(app) : '<option></option>';
    moduleSelect.innerHTML = selectedModule ? option(selectedModule) : '<option></option>';
    dialog.querySelector('[data-group-fields]').disabled = !selectedModule;
    uheSelect.innerHTML = '<option value="">Selecione...</option>' + (selectedModule
      ? '<option value="all">Todas as UHEs ativas</option>' + data.uhes.filter(uhe =>
        uhe.active || savedGrants.some(grant => matchingScope(grant, selectedModule.id, uhe.id)),
      ).map(option).join('')
      : '');
    uheSelect.value = selectedScope;
    dialog.querySelector('[data-group-profile-section]').hidden = !selectedScope;
    if (selectedScope) renderRoles(uheId);
    markSelection();
  }

  memberSearch.oninput = renderMembers;
  memberList.onchange = event => {
    const { groupMember } = event.target.dataset;
    if (!groupMember) return;
    if (event.target.checked) memberIds.add(groupMember);
    else memberIds.delete(groupMember);
    updateMemberCount();
  };
  tree.onclick = event => {
    if (busy) {
      event.preventDefault();
      return;
    }
    const node = event.target.closest('[data-group-module], [data-group-scope]');
    if (!node) return;
    selectedModule = moduleOf(node.dataset.groupModule ?? node.dataset.groupModuleId);
    selectedScope = node.dataset.groupScope ?? '';
    renderPanel();
  };
  uheSelect.onchange = () => {
    selectedScope = uheSelect.value;
    renderPanel();
  };
  roleList.onchange = event => {
    const roleId = Number(event.target.dataset.groupRole);
    if (busy || !roleId || !selectedScope) return;
    const moduleId = Number(selectedModule.id);
    const uheId = selectedScope === 'all' ? null : Number(selectedScope);
    const index = grants.findIndex(grant => matchingScope(grant, moduleId, uheId) && same(grant.roleId, roleId));
    if (event.target.checked && index < 0) grants.push({ moduleId, uheId, roleId });
    else if (!event.target.checked && index >= 0) grants.splice(index, 1);
    const branch = tree.querySelector(`[data-group-module-scopes="${CSS.escape(String(moduleId))}"]`);
    branch.closest('details').open = true;
    renderScopeNodes(selectedModule, branch);
    markSelection();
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

  renderMembers();
  updateMemberCount();
  renderTree();
  renderPanel();
  document.body.append(dialog);
  dialog.showModal();
}
