import { getJson } from "./api.js";
import { replaceLocalIcons } from "./icons.js";

const escape = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        char
      ],
  );
const same = (a, b) => String(a) === String(b);
const options = (items) => items
    .map(
      (item) =>
        `<option value="${escape(item.id)}">${escape(item.name)}${item.active ? "" : " (inativo)"}</option>`,
    )
    .join("");
const name = (items, id) => items.find((item) => same(item.id, id))?.name || id;
const time = (value) => (value ? new Date(value).toLocaleString("pt-BR") : "—");
function localDate(value) {
  if (!value) return "";
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 19);
}
let currentDialog;

/** Abre os acessos do funcionário da linha, sem reutilizar o contexto de outro usuário. */
export async function openUserAccess(employeeId) {
  if (currentDialog?.open) {
    currentDialog.focus();
    return;
  }
  currentDialog?.remove();
  const dialog = document.createElement("dialog");
  currentDialog = dialog;
  dialog.className = "rbac-dialog user-access-dialog";
  dialog.setAttribute("aria-labelledby", "user-access-title");
  dialog.innerHTML =
    '<h2 id="user-access-title">Acessos do usuário</h2><p role="status">Carregando...</p><button type="button" class="secondary-button" data-access-close>Fechar</button>';
  document.body.append(dialog);
  dialog.addEventListener("close", () => {
    dialog.remove();
    if (currentDialog === dialog) currentDialog = null;
  });
  dialog.querySelector("[data-access-close]").onclick = () => dialog.close();
  dialog.showModal();
  let data,
    selected = null,
    busy = false,
    applicationId = "",
    moduleId = "",
    uheScope = "",
    inherited = null,
    accountDraft;
  const expanded = new Set();
  function moduleGrants(appId, modId) {
    const result = new Map();
    data.grants
      .filter(
        (grant) => same(grant.applicationId, appId) && grant.moduleId == null,
      )
      .forEach((grant) => result.set(String(grant.uheId), grant));
    data.grants
      .filter(
        (grant) =>
          same(grant.applicationId, appId) && same(grant.moduleId, modId),
      )
      .forEach((grant) => result.set(String(grant.uheId), grant));
    return [...result.values()].filter((grant) =>
      data.uhes.some((uhe) => uhe.active && same(uhe.id, grant.uheId)),
    );
  }
  function chooseUhe(uheId) {
    uheScope = String(uheId);
    selected =
      data.grants.find(
        (grant) =>
          same(grant.applicationId, applicationId) &&
          same(grant.moduleId, moduleId) &&
          same(grant.uheId, uheId),
      ) || null;
    inherited = selected
      ? null
      : data.grants.find(
          (grant) =>
            same(grant.applicationId, applicationId) &&
            grant.moduleId == null &&
            same(grant.uheId, uheId),
        ) || null;
  }
  function grantPermissions(grant, selectedModule) {
    const roles = data.userRoles.filter((link) => same(link.grantId, grant.id)).map((link) => link.roleId);
    return (data.permissions || []).filter((permission) =>
      same(permission.applicationId, grant.applicationId) && same(permission.moduleId, selectedModule) &&
      (data.rolePermissions || []).some((link) => same(link.permissionId, permission.id) && roles.some((id) => same(id, link.roleId)))
    );
  }
  function stateLabel(grant) {
    return !grant.active
      ? "Inativo"
      : grant.blocked
        ? "Bloqueado"
        : grant.validUntil && new Date(grant.validUntil) < new Date()
          ? "Expirado"
          : grant.validFrom && new Date(grant.validFrom) > new Date()
            ? "Agendado"
            : "Ativo";
  }
  dialog.addEventListener("cancel", (event) => {
    if (busy) event.preventDefault();
  });
  async function load() {
    data = await getJson(
      `/api/settings/user-access/${encodeURIComponent(employeeId)}`,
    );
    accountDraft = {
      admin: Boolean(data.user.admin),
      ssoEnabled: Boolean(data.user.ssoEnabled),
      blocked: Boolean(data.user.blocked),
      login: data.user.login || (data.user.email?.length <= 50 ? data.user.email : '') || '',
    };
    if (dialog.isConnected) render();
  }
  function render() {
    const previousTreeScroll = dialog.querySelector(".user-access-list")?.scrollTop || 0;
    const allUhes = uheScope === "all";
    const grant = selected || inherited;
    const activeUhes = data.uhes.filter((uhe) => uhe.active);
    const currentApp = data.applications.find((app) => same(app.id, applicationId));
    const currentModule = data.modules.find((mod) => same(mod.id, moduleId));
    const defaultModuleNotice =
      currentApp?.code === "ENGENHARIA" && currentModule?.code === "SIMULADOR_FID"
        ? "Padrão ativo para todos os usuários em todas as UHEs: Simulador de Cenários. Demais opções (como Efetivação de Cenários no Planejamento) são delegadas manualmente abaixo."
        : currentApp?.code === "ENGENHARIA" && currentModule?.code === "LAKEHOUSE"
          ? "O Lakehouse é restrito à conta de Júlio Lima Casagrande."
          : currentApp?.code === "ENGENHARIA" && currentModule?.code === "FATOR_UTILIZACAO_UGS"
            ? "Padrão ativo para todos os usuários em todas as UHEs: Supervisão (somente visualização). A opção Configuração (ajuste manual de horas) é delegada manualmente abaixo."
            : currentApp?.code === "ENGENHARIA" && currentModule?.code === "ANALISE_FALHAS"
              ? "Acesso por delegação manual. Atribua Visualização, Editor ou Administrador abaixo."
              : currentApp?.code === "ENGENHARIA" && currentModule?.code === "PREVIA_SAGER"
                ? "Acesso individual e desabilitado por padrão, inclusive para administradores. Habilita o botão SAGER na página Indicadores (Disponibilidade) somente nas UHEs em que o usuário também possua visualização em KPIs."
                : "";
    dialog.innerHTML = `<header class="user-access-header"><div><span class="eyebrow">USUÁRIO E ACESSOS</span><h2 id="user-access-title">${escape(data.user.name)}</h2></div>
      <button type="button" class="secondary-button" data-access-close>Fechar</button></header>
      <form class="user-account-form" aria-label="Conta de usuário">
        <h3>Conta de usuário · ${data.user.hasAccount ? 'Cadastrada' : 'Não habilitada'}</h3>
        <div class="user-access-account">
          <label class="user-account-login">Login<input name="login" maxlength="50" required value="${escape(accountDraft.login)}" ${data.user.hasAccount ? 'readonly' : ''}></label>
          <label class="rbac-check"><input type="checkbox" data-access-admin ${accountDraft.admin ? 'checked' : ''}>Administrador geral</label>
          <label class="rbac-check"><input type="checkbox" data-access-sso ${accountDraft.ssoEnabled ? 'checked' : ''}>SSO habilitado</label>
          <label class="rbac-check"><input type="checkbox" data-access-blocked ${accountDraft.blocked ? 'checked' : ''}>Conta bloqueada</label>
          <button type="submit" class="primary-button">${data.user.hasAccount ? 'Salvar conta' : 'Habilitar como usuário'}</button>
        </div>
        <p class="user-account-help">E-mail do funcionário: ${escape(data.user.email || 'Não informado')}. O SSO usa a conta Microsoft vinculada ou o e-mail do cadastro. Habilitar a conta permite atribuir perfis abaixo.</p>
        <p role="status" data-account-status></p>
      </form>
      <p class="user-access-notice" data-account-notice ${data.user.hasAccount && data.user.active && !data.user.blocked ? 'hidden' : ''}>${!data.user.hasAccount ? 'Habilite a conta de usuário antes de atribuir acessos.' : 'O usuário está bloqueado globalmente ou o funcionário está inativo. As concessões não removem esse impedimento.'}</p>
      <p class="user-access-notice" data-admin-notice ${data.user.admin ? '' : 'hidden'}>Este usuário é administrador global. As concessões abaixo não restringem o acesso administrativo.</p>
      ${data.groups?.length ? `<p class="user-access-guide">Grupos ativos: ${data.groups.map((group) => escape(group.name)).join(", ")}. <a href="/settings.html?view=grupos">Gerenciar grupos</a></p>` : ""}
      <p>Selecione uma página na árvore para adicionar perfis em todas as UHEs. Escolha uma UHE para editar o acesso individual.</p>
      <div class="user-access-layout"><section class="user-access-list" aria-label="Aplicações, módulos e UHEs"><div class="user-access-list-heading"><h3>Aplicações e módulos</h3></div>
      <ul class="user-access-tree" aria-label="Estrutura de acessos">${
        data.applications
          .map(
            (
              app,
            ) => `<li><details data-access-branch="app-${escape(app.id)}" ${expanded.has(`app-${app.id}`) ? "open" : ""}><summary><button type="button" data-access-app="${escape(app.id)}" class="user-access-node ${same(app.id, applicationId) && !moduleId ? "selected" : ""}"><i class="user-access-tree-icon" data-local-icon="app-window"></i><span class="user-access-node-text"><strong>${escape(app.name)}</strong>${app.active ? "" : "<small>Aplicação inativa</small>"}</span></button></summary>
        <ul>${
          data.modules
            .filter((module) => same(module.applicationId, app.id))
            .map(
              (
                module,
              ) => `<li><details data-access-branch="module-${escape(module.id)}" ${expanded.has(`module-${module.id}`) ? "open" : ""}><summary><button type="button" data-access-module="${escape(module.id)}" class="user-access-node ${same(module.id, moduleId) && !selected && !inherited ? "selected" : ""}"><i class="user-access-tree-icon" data-local-icon="combine"></i><span class="user-access-node-text">${escape(module.name)}${module.active ? "" : "<small>Módulo inativo</small>"}</span></button></summary>
          <ul>${
            moduleGrants(app.id, module.id)
              .map(
                (grant) =>
                  `<li><button type="button" class="user-access-node user-access-uhe ${same(module.id, moduleId) && same(grant.id, selected?.id || inherited?.id) ? "selected" : ""}" data-access-grant="${escape(grant.id)}" data-access-module-id="${escape(module.id)}"><i class="user-access-tree-icon" data-local-icon="building-gear"></i><span class="user-access-node-text"><strong>${escape(name(data.uhes, grant.uheId))}</strong><small>Acesso ${stateLabel(grant)}${grant.moduleId == null ? " · Toda a aplicação" : ""}</small></span></button>
                    <ul class="user-access-permissions" aria-label="Permissões vinculadas nesta UHE">${grantPermissions(grant, module.id).map((permission) => `<li class="user-access-permission"><i class="user-access-tree-icon" data-local-icon="user-round-check"></i><span class="user-access-node-text">${escape(permission.name)}${permission.active ? "" : " (inativa)"}</span></li>`).join("") || '<li class="user-access-tree-empty">Sem permissões vinculadas neste módulo.</li>'}</ul></li>`,
              )
              .join("") ||
            '<li class="user-access-tree-empty">Nenhuma UHE configurada.</li>'
          }</ul>
        </details></li>`,
            )
            .join("") ||
          '<li class="user-access-tree-empty">Nenhum módulo cadastrado.</li>'
        }</ul>
      </details></li>`,
          )
          .join("") ||
        '<li class="user-access-tree-empty">Nenhuma aplicação cadastrada.</li>'
      }</ul></section>
      <form class="user-access-form"><div class="user-access-list-heading"><h3>${allUhes ? "Acesso à página em todas as UHEs" : selected ? "Editar acesso" : "Configurar acesso do módulo"}</h3></div>
      ${defaultModuleNotice ? `<p class="user-access-notice">${escape(defaultModuleNotice)}</p>` : ""}
      ${!moduleId ? '<p class="user-access-notice">Selecione um módulo na árvore para configurar o acesso.</p>' : ""}
      ${inherited ? '<p class="user-access-notice">Esta UHE possui acesso para toda a aplicação. Ao salvar, a configuração deste módulo/UHE passa a prevalecer sobre o acesso geral, inclusive bloqueio, atividade e validade. A concessão geral é preservada para os demais módulos.</p>' : ""}
      <fieldset ${data.user.hasAccount && moduleId ? "" : "disabled"}>
      <div class="rbac-fields"><label>Aplicação<select name="applicationId" required disabled>${options(data.applications)}</select></label><label>Módulo<select name="moduleId" required disabled>${options(data.modules.filter((module) => same(module.applicationId, applicationId)))}</select></label></div>
      <label class="user-access-uhe-field">UHE<select name="uheId" required><option value="">Selecione...</option>${activeUhes.length ? '<option value="all">Todas as UHEs ativas</option>' : ""}${options(activeUhes)}</select></label>
      ${allUhes ? `<p class="user-access-notice">Os perfis selecionados serão adicionados a esta página nas ${activeUhes.length} UHEs ativas, inclusive as já configuradas. Os perfis, bloqueios e prazos existentes serão preservados.</p>` : ""}
      <div ${allUhes || !uheScope ? "hidden" : ""}>
        <div class="user-access-flags"><label class="rbac-check"><input type="checkbox" name="active" ${grant?.active !== false ? "checked" : ""}>Acesso ativo</label><label class="rbac-check"><input type="checkbox" name="blocked" ${grant?.blocked ? "checked" : ""}>Bloqueado</label></div>
        <div class="rbac-fields"><label>Válido de<input type="datetime-local" name="validFrom" step="1" value="${escape(localDate(grant?.validFrom))}"></label><label>Válido até<input type="datetime-local" name="validUntil" step="1" value="${escape(localDate(grant?.validUntil))}"></label></div>
        <p class="user-access-guide">As datas usam o horário local. Bloquear ou inativar o acesso também restringe os perfis de grupo nesta UHE.</p>
      </div>
      <section class="user-access-roles" ${uheScope ? "" : "hidden"}><h3>Perfis com permissões neste módulo</h3><div data-access-roles></div></section>
      ${selected ? `<p class="rbac-audit">Criado em ${time(selected.createdAt)} · ${escape(selected.createdByName || "Autoria não registrada")}. Alterado em ${time(selected.updatedAt)} · ${escape(selected.updatedByName || "—")}.</p>` : ""}
      <p role="alert" data-access-status></p><footer><button type="submit" class="primary-button" ${uheScope ? "" : "disabled"}>${allUhes ? "Adicionar perfis em todas as UHEs" : "Salvar acesso"}</button></footer></fieldset></form></div>`;
    const form = dialog.querySelector(".user-access-form");
    const accountForm = dialog.querySelector('.user-account-form');
    accountForm.elements.login.oninput = event => { accountDraft.login = event.target.value; };
    dialog.querySelector('[data-access-blocked]').onchange = event => { accountDraft.blocked = event.target.checked; };
    accountForm.onsubmit = async event => {
      event.preventDefault();
      if (busy || !accountForm.reportValidity()) return;
      busy = true;
      const status = dialog.querySelector('[data-account-status]');
      const creating = !data.user.hasAccount;
      const payload = { ...accountDraft };
      payload.login = payload.login.trim();
      const controls = [...dialog.querySelectorAll('input, select, button, fieldset')];
      const disabled = controls.map(control => control.disabled);
      controls.forEach(control => { control.disabled = true; });
      status.textContent = 'Salvando conta...';
      try {
        const response = await fetch(`/api/settings/user-access/${encodeURIComponent(employeeId)}/account`, {
          method: creating ? 'POST' : 'PUT', credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
        });
        const result = await response.json().catch(() => ({}));
        if (response.status === 401) window.location.assign('/login.html');
        if (!response.ok) throw new Error(result.error || 'Não foi possível salvar a conta.');
        if (result.item.reauthenticate) {
          dialog.close();
          window.location.assign(payload.ssoEnabled && !payload.blocked ? '/settings.html?view=funcionarios' : '/login.html');
          return;
        }
        // Atualiza somente a conta, preservando o formulário de perfis em edição.
        Object.assign(data.user, payload, { hasAccount: true });
        Object.assign(accountDraft, payload);
        accountForm.elements.login.value = payload.login;
        accountForm.elements.login.readOnly = true;
        accountForm.querySelector('h3').textContent = 'Conta de usuário · Cadastrada';
        accountForm.querySelector('[type="submit"]').textContent = 'Salvar conta';
        status.textContent = creating ? 'Conta criada. Configure os perfis e permissões abaixo.' : 'Conta salva com sucesso.';
        // Após criar a conta, redesenha para liberar a configuração de perfis.
        if (creating) {
          render();
          dialog.querySelector('[data-account-status]').textContent = 'Conta criada. Configure os perfis e permissões abaixo.';
        } else {
          dialog.querySelector('[data-account-notice]').hidden = !payload.blocked && data.user.active;
          dialog.querySelector('[data-admin-notice]').hidden = !payload.admin;
        }
      } catch (error) { status.textContent = error.message; }
      finally {
        busy = false;
        controls.forEach((control, index) => { control.disabled = disabled[index]; });
      }
    };
    dialog.querySelector("[data-access-admin]").onchange = (event) => {
      accountDraft.admin = event.target.checked;
    };
    dialog.querySelector("[data-access-sso]").onchange = (event) => {
      accountDraft.ssoEnabled = event.target.checked;
    };
    form.elements.applicationId.value = String(applicationId);
    form.elements.moduleId.value = String(moduleId);
    form.elements.uheId.value = uheScope;
    function renderRoles() {
      const app = form.elements.applicationId.value;
      const assigned = data.userRoles
        .filter((link) => same(link.grantId, selected?.id || inherited?.id))
        .map((link) => link.roleId);
      const roles = data.roles.filter(
        (role) =>
          same(role.applicationId, app) && (!allUhes || role.active) &&
          (data.roleModules.some(
            (link) =>
              same(link.roleId, role.id) && same(link.moduleId, moduleId),
          ) ||
            (selected && assigned.some((id) => same(id, role.id)))),
      );
      const chosen = assigned;
      dialog.querySelector("[data-access-roles]").innerHTML =
        roles
          .map(
            (role) =>
              `<label class="rbac-check"><input type="checkbox" name="roleIds" value="${escape(role.id)}" ${chosen.some((id) => same(id, role.id)) ? "checked" : ""}><span>${escape(role.name)}${role.active ? "" : " (inativo)"}${!data.roleModules.some((link) => same(link.roleId, role.id) && same(link.moduleId, moduleId)) ? "<small>Sem permissões neste módulo. O vínculo existente pode ser mantido para manutenção ou desmarcado para remoção.</small>" : ""}${role.description ? `<small>${escape(role.description)}</small>` : ""}</span></label>`,
          )
          .join("") ||
        (moduleId
          ? "Nenhum perfil possui permissões neste módulo."
          : "Selecione um módulo.");
    }
    renderRoles();
    replaceLocalIcons(dialog);
    dialog.querySelector(".user-access-list").scrollTop = previousTreeScroll;
    form.elements.uheId.onchange = (event) => {
      if (busy) return;
      chooseUhe(event.target.value);
      render();
      dialog.querySelector('[name="uheId"]').focus();
    };
    dialog.querySelector("[data-access-close]").onclick = () => {
      if (!busy) dialog.close();
    };
    dialog.querySelectorAll("[data-access-branch]").forEach((branch) => {
      branch.ontoggle = () => {
        if (branch.open) expanded.add(branch.dataset.accessBranch);
        else expanded.delete(branch.dataset.accessBranch);
      };
    });
    dialog.querySelectorAll("[data-access-app]").forEach((button) => {
      button.onclick = () => {
        if (!busy) {
          applicationId = button.dataset.accessApp;
          const branchKey = `app-${applicationId}`;
          if (expanded.has(branchKey)) expanded.delete(branchKey);
          else expanded.add(branchKey);
          moduleId = "";
          chooseUhe("");
          render();
        }
      };
    });
    dialog.querySelectorAll("[data-access-module]").forEach((button) => {
      button.onclick = () => {
        if (!busy) {
          moduleId = button.dataset.accessModule;
          const branchKey = `module-${moduleId}`;
          if (expanded.has(branchKey)) expanded.delete(branchKey);
          else expanded.add(branchKey);
          applicationId = data.modules.find((module) =>
            same(module.id, moduleId),
          ).applicationId;
          chooseUhe(activeUhes.length ? "all" : "");
          render();
        }
      };
    });
    dialog.querySelectorAll("[data-access-grant]").forEach((button) => {
      button.onclick = () => {
        if (!busy) {
          const grant = data.grants.find((grant) =>
            same(grant.id, button.dataset.accessGrant),
          );
          applicationId = grant.applicationId;
          moduleId = button.dataset.accessModuleId;
          chooseUhe(grant.uheId);
          render();
        }
      };
    });
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (busy || !data.user.hasAccount || !applicationId || !moduleId || !uheScope || !form.reportValidity()) return;
      const status = dialog.querySelector("[data-access-status]");
      const payload = {
        applicationId,
        moduleId,
        allUhes,
        applyToExisting: allUhes,
        uheId: allUhes ? null : uheScope,
        active: form.elements.active.checked,
        blocked: form.elements.blocked.checked,
        validFrom: form.elements.validFrom.value
          ? new Date(form.elements.validFrom.value).toISOString()
          : null,
        validUntil: form.elements.validUntil.value
          ? new Date(form.elements.validUntil.value).toISOString()
          : null,
        roleIds: [...form.querySelectorAll('[name="roleIds"]:checked')].map(
          (input) => input.value,
        ),
      };
      if (allUhes && !payload.roleIds.length) {
        status.textContent = "Selecione pelo menos um perfil para adicionar em todas as UHEs.";
        return;
      }
      if (
        payload.validFrom &&
        payload.validUntil &&
        payload.validUntil < payload.validFrom
      ) {
        status.textContent = "O fim da validade deve ser posterior ao início.";
        return;
      }
      busy = true;
      status.textContent = "Salvando...";
      const controls = [...dialog.querySelectorAll('input:enabled, select:enabled, button:enabled')];
      controls.forEach(control => { control.disabled = true; });
      try {
        const response = await fetch(
          `/api/settings/user-access/${encodeURIComponent(employeeId)}/grants${selected ? `/${encodeURIComponent(selected.id)}` : ""}`,
          {
            method: selected ? "PUT" : "POST",
            credentials: "same-origin",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          },
        );
        const result = await response.json().catch(() => ({}));
        if (response.status === 401) {
          window.location.assign(
            "/login.html?returnTo=%2Fsettings.html%3Fview%3Dfuncionarios",
          );
          throw new Error("Sessão expirada.");
        }
        if (!response.ok)
          throw new Error(result.error || "Não foi possível salvar o acesso.");
        data = await getJson(
          `/api/settings/user-access/${encodeURIComponent(employeeId)}`,
        );
        chooseUhe(uheScope);
        render();
        dialog.querySelector("[data-access-status]").textContent =
          payload.allUhes
            ? `Perfis adicionados à página em todas as UHEs ativas (${result.item.activeCount}).`
            : "Acesso salvo com sucesso.";
      } catch (error) {
        status.textContent = error.message;
      } finally {
        busy = false;
        controls.forEach(control => { control.disabled = false; });
      }
    };
  }
  try {
    await load();
  } catch (error) {
    const status = dialog.querySelector('[role="status"]');
    if (status) status.textContent = error.message;
  }
}
