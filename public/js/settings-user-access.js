import { getJson } from './api.js';

const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const same = (a, b) => String(a) === String(b);
const options = items => '<option value="">Selecione...</option>' + items.map(item => `<option value="${escape(item.id)}">${escape(item.name)}${item.active ? '' : ' (inativo)'}</option>`).join('');
const name = (items, id) => items.find(item => same(item.id, id))?.name || id;
const time = value => value ? new Date(value).toLocaleString('pt-BR') : '—';
function localDate(value) {
  if (!value) return '';
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 19);
}
let currentDialog;

/** Abre os acessos do funcionário da linha, sem reutilizar o contexto de outro usuário. */
export async function openUserAccess(employeeId) {
  if (currentDialog?.isConnected) { currentDialog.focus(); return; }
  const dialog = document.createElement('dialog');
  currentDialog = dialog;
  dialog.className = 'rbac-dialog user-access-dialog';
  dialog.setAttribute('aria-labelledby', 'user-access-title');
  dialog.innerHTML = '<h2 id="user-access-title">Acessos do usuário</h2><p role="status">Carregando...</p><button type="button" class="secondary-button" data-access-close>Fechar</button>';
  document.body.append(dialog);
  dialog.addEventListener('close', () => { dialog.remove(); if (currentDialog === dialog) currentDialog = null; });
  dialog.querySelector('[data-access-close]').onclick = () => dialog.close();
  dialog.showModal();
  let data, selected = null, busy = false;
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  async function load() {
    data = await getJson(`/api/settings/user-access/${encodeURIComponent(employeeId)}`);
    if (dialog.isConnected) render();
  }
  function render() {
    dialog.innerHTML = `<header class="user-access-header"><div><span class="eyebrow">ACESSOS DO USUÁRIO</span><h2 id="user-access-title">${escape(data.user.name)}</h2></div><button type="button" class="secondary-button" data-access-close>Fechar</button></header>
      ${!data.user.hasAccount ? '<p class="user-access-notice" role="alert">Este funcionário não possui conta em ENG_USUARIOS. Cadastre a conta antes de atribuir acessos.</p>' : !data.user.active || data.user.blocked ? '<p class="user-access-notice">O usuário está bloqueado globalmente ou o funcionário está inativo. As concessões não removem esse impedimento.</p>' : ''}
      ${data.user.admin ? '<p class="user-access-notice">Este usuário é administrador global. As concessões abaixo não restringem o acesso administrativo.</p>' : ''}
      <p>Configure os perfis permitidos em cada aplicação e UHE. As datas usam o horário local.</p>
      <div class="user-access-layout"><section class="user-access-list" aria-label="Concessões do usuário"><div class="user-access-list-heading"><h3>Acessos cadastrados</h3><button type="button" class="primary-button" data-access-new ${data.user.hasAccount ? '' : 'disabled'}>Novo acesso</button></div>
      ${data.grants.map(grant => `<button type="button" class="user-access-item ${same(grant.id, selected?.id) ? 'selected' : ''}" data-access-grant="${escape(grant.id)}"><strong>${escape(name(data.applications, grant.applicationId))}</strong><span>${escape(name(data.uhes, grant.uheId))}</span><small>${!grant.active ? 'Inativo' : grant.blocked ? 'Bloqueado' : (grant.validUntil && new Date(grant.validUntil) < new Date()) ? 'Expirado' : (grant.validFrom && new Date(grant.validFrom) > new Date()) ? 'Agendado' : 'Ativo'}</small><small>${data.userRoles.filter(link => same(link.grantId, grant.id)).map(link => escape(name(data.roles, link.roleId))).join(', ') || 'Sem perfis'}</small></button>`).join('') || '<p>Nenhum acesso cadastrado.</p>'}</section>
      <form class="user-access-form"><h3>${selected ? 'Editar acesso' : 'Novo acesso'}</h3><fieldset ${data.user.hasAccount ? '' : 'disabled'}>
      <div class="rbac-fields"><label>Aplicação<select name="applicationId" required ${selected ? 'disabled' : ''}>${options(data.applications)}</select></label><label>UHE<select name="uheId" required ${selected ? 'disabled' : ''}>${options(data.uhes)}</select></label></div>
      <div class="user-access-flags"><label class="rbac-check"><input type="checkbox" name="active" ${selected?.active !== false ? 'checked' : ''}>Acesso ativo</label><label class="rbac-check"><input type="checkbox" name="blocked" ${selected?.blocked ? 'checked' : ''}>Bloqueado</label></div>
      <div class="rbac-fields"><label>Válido de<input type="datetime-local" name="validFrom" step="1" value="${localDate(selected?.validFrom)}"></label><label>Válido até<input type="datetime-local" name="validUntil" step="1" value="${localDate(selected?.validUntil)}"></label></div>
      <section class="user-access-roles"><h3>Perfis da aplicação</h3><p data-access-roles></p></section>
      <p class="rbac-audit">${selected ? `Criado: ${time(selected.createdAt)} · ${escape(selected.createdByName || 'Autoria não registrada')}. Alterado: ${time(selected.updatedAt)} · ${escape(selected.updatedByName || '—')}.` : 'Selecione uma aplicação e uma UHE para conceder acesso.'}</p>
      <p>Para revogar, bloqueie ou inative o acesso. Desmarcar todos os perfis remove as permissões atribuídas por esses perfis.</p>
      <p role="alert" data-access-status></p><footer><button type="submit" class="primary-button">Salvar acesso</button></footer></fieldset></form></div>`;
    const form = dialog.querySelector('form');
    form.elements.applicationId.value = String(selected?.applicationId || '');
    form.elements.uheId.value = String(selected?.uheId || '');
    function renderRoles() {
      const app = form.elements.applicationId.value;
      const roles = data.roles.filter(role => same(role.applicationId, app));
      const chosen = data.userRoles.filter(link => same(link.grantId, selected?.id)).map(link => link.roleId);
      dialog.querySelector('[data-access-roles]').innerHTML = roles.map(role => `<label class="rbac-check"><input type="checkbox" name="roleIds" value="${role.id}" ${chosen.some(id => same(id, role.id)) ? 'checked' : ''}><span>${escape(role.name)}${role.active ? '' : ' (inativo)'}${role.description ? `<small>${escape(role.description)}</small>` : ''}</span></label>`).join('') || (app ? 'Nenhum perfil cadastrado nesta aplicação.' : 'Selecione uma aplicação.');
    }
    renderRoles();
    form.elements.applicationId.onchange = renderRoles;
    dialog.querySelector('[data-access-close]').onclick = () => { if (!busy) dialog.close(); };
    dialog.querySelector('[data-access-new]').onclick = () => { if (!busy) { selected = null; render(); } };
    dialog.querySelectorAll('[data-access-grant]').forEach(button => { button.onclick = () => { if (!busy) { selected = data.grants.find(grant => same(grant.id, button.dataset.accessGrant)); render(); } }; });
    form.onsubmit = async event => {
      event.preventDefault();
      if (busy || !form.reportValidity()) return;
      const status = dialog.querySelector('[data-access-status]');
      const payload = {
        applicationId: form.elements.applicationId.value, uheId: form.elements.uheId.value,
        active: form.elements.active.checked, blocked: form.elements.blocked.checked,
        validFrom: form.elements.validFrom.value ? new Date(form.elements.validFrom.value).toISOString() : null,
        validUntil: form.elements.validUntil.value ? new Date(form.elements.validUntil.value).toISOString() : null,
        roleIds: [...form.querySelectorAll('[name="roleIds"]:checked')].map(input => input.value)
      };
      if (payload.validFrom && payload.validUntil && payload.validUntil < payload.validFrom) { status.textContent = 'O fim da validade deve ser posterior ao início.'; return; }
      busy = true; status.textContent = 'Salvando...';
      const button = form.querySelector('[type="submit"]'); button.disabled = true;
      try {
        const response = await fetch(`/api/settings/user-access/${encodeURIComponent(employeeId)}/grants${selected ? `/${selected.id}` : ''}`, { method: selected ? 'PUT' : 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
        const result = await response.json();
        if (response.status === 401) { window.location.assign('/login.html?returnTo=%2Fsettings.html%3Fview%3Dfuncionarios'); throw new Error('Sessão expirada.'); }
        if (!response.ok) throw new Error(result.error || 'Não foi possível salvar o acesso.');
        data = await getJson(`/api/settings/user-access/${encodeURIComponent(employeeId)}`);
        selected = data.grants.find(grant => same(grant.id, result.item.id)) || null;
        render(); dialog.querySelector('[data-access-status]').textContent = 'Acesso salvo com sucesso.';
      } catch (error) { status.textContent = error.message; }
      finally { busy = false; button.disabled = false; }
    };
  }
  try { await load(); }
  catch (error) { const status = dialog.querySelector('[role="status"]'); if (status) status.textContent = error.message; }
}
