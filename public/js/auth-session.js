import { fetchWithRetry } from './http.js';

let currentUser = null;
/** Consulta a fotografia da sessão; o servidor revalida permissões a cada operação. */
export function canAccess(application, permission='VISUALIZAR', plantId=null, module='GERAL') {
  if (currentUser?.admin) return true;
  const rows = currentUser?.access?.permissions || [];
  if (permission==='EDITAR') return rows.some(row=>row.application===application && row.permission==='EDITAR' &&
    (module==null || row.module===module) && (plantId==null || String(row.plantId)===String(plantId)) && canAccess(application,'VISUALIZAR',row.plantId,row.module));
  return rows.some(row=>row.application===application && row.permission===permission &&
    (module==null || row.module===module) && (plantId==null || String(row.plantId)===String(plantId)));
}
const NAV_APPLICATIONS = [
  ['a[href^="/planning.html"],a[href^="/availability.html"]','PLANEJAMENTO'],
  ['a[href^="/forced-outages.html"]','FORCED_OUTAGES'],
  ['a[href^="/forecast.html"]','KPIS'],['a[href^="/risks.html"]','CONTROLE_RISCOS'],
  ['a[title="Rotas MDM"],a[data-access-application="ROTEWEB"]','ROTEWEB'],
  ['a[title="Atividades da Preditiva"],a[data-access-application="PREDITIVA"]','PREDITIVA']
];
export function applyAccessVisibility() {
  NAV_APPLICATIONS.forEach(([selector, application])=>document.querySelectorAll(selector).forEach(element=>{element.hidden=!canAccess(application,'VISUALIZAR',null,null);}));
  document.querySelectorAll('#system-settings-button,a[href^="/settings.html"],[data-admin-only]').forEach(element=>{element.hidden=!currentUser?.admin;});
}

/** Redireciona para o login preservando apenas destinos internos do dashboard. */
export function redirectToLogin() {
  const returnTo = `${window.location.pathname}${window.location.search}`;
  window.location.replace(`/login.html?returnTo=${encodeURIComponent(returnTo)}`);
}

/** Carrega a foto cadastrada sem bloquear a inicialização da página. */
async function updateUserPhoto(user) {
  const image = document.querySelector('#userimg');
  if (!image) return;
  const fallback = '/assets/avatar-default.svg';
  image.alt = user.name || 'Usuário';
  image.onerror = () => {
    image.onerror = null;
    image.src = fallback;
  };
  image.src = fallback;
  if (!user.photoUrl) return;
  try {
    const response = await fetch(user.photoUrl, {
      headers: { Accept: 'application/json' },
      credentials: 'same-origin'
    });
    if (!response.ok) return;
    const photo = await response.json();
    if (photo.dataUrl) image.src = photo.dataUrl;
  } catch {
    // A foto é opcional; preserva o avatar padrão se a consulta falhar.
  }
}

/** Consulta a sessão HttpOnly e atualiza os elementos de usuário presentes na tela. */
export async function initializeAuthenticatedPage() {
  NAV_APPLICATIONS.forEach(([selector])=>document.querySelectorAll(selector).forEach(element=>{element.hidden=true;}));
  document.querySelectorAll('#system-settings-button,a[href^="/settings.html"],[data-admin-only]').forEach(element=>{element.hidden=true;});
  const response = await fetchWithRetry('/api/auth/session', {
    headers: { Accept: 'application/json' },
    credentials: 'same-origin'
  });
  const session = await response.json().catch(() => ({ authenticated: false }));
  if (!response.ok || !session.authenticated || !session.user) {
    redirectToLogin();
    throw new Error('Sessão ausente ou expirada.');
  }
  currentUser = session.user;
  void updateUserPhoto(session.user);
  applyAccessVisibility();

  document.querySelectorAll('#username, [data-auth-user-name]').forEach((element) => {
    element.textContent = session.user.name || session.user.email || 'Usuário';
  });
  document.querySelectorAll('[data-auth-user-email]').forEach((element) => {
    element.textContent = session.user.email || '';
  });
  document.documentElement.dataset.userAdmin = String(Boolean(session.user.admin));

  document.querySelectorAll('#logout-button, [data-auth-logout]').forEach((button) => {
    button.addEventListener('click', async (event) => {
      event.preventDefault();
      button.setAttribute('aria-busy', 'true');
      try {
        await fetch('/api/auth/logout', {
          method: 'POST',
          headers: { Accept: 'application/json' },
          credentials: 'same-origin'
        });
      } finally {
        window.location.replace('/login.html');
      }
    });
  });

  return session.user;
}

