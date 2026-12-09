import { fetchWithRetry } from './http.js';
import { bindGlobalModalEnterConfirm } from './ui-feedback.mjs?v=20261207-3';

let currentUser = null;
/** Consulta a fotografia da sessão; o servidor revalida permissões a cada operação. */
export function canAccess(application, permission = 'VISUALIZAR', plantId = null, module = 'GERAL') {
  if (currentUser?.admin) return true;
  const rows = currentUser?.access?.permissions || [];
  if (permission !== 'VISUALIZAR') {
    return rows.some(row => row.application === application && row.permission === permission &&
      (module == null || row.module === module) && (plantId == null || String(row.plantId) === String(plantId)) &&
      canAccess(application, 'VISUALIZAR', row.plantId, row.module));
  }
  return rows.some(row => row.application === application && row.permission === 'VISUALIZAR' &&
    (module == null || row.module === module) && (plantId == null || String(row.plantId) === String(plantId)));
}
const NAV_APPLICATIONS = [
  ['a[href^="/planning.html"],a[href^="/availability.html"]', 'PLANEJAMENTO', null, 'VISUALIZAR'],
  ['a[href^="/fid-simulator.html"],a[href^="/fid-compare.html"],a[href^="/fid-scenario-planning.html"],a[href^="/fid-plan-simulator.html"],.sim-nav-group[data-access-application="ENGENHARIA"][data-access-module="SIMULADOR_FID"]', 'ENGENHARIA', 'SIMULADOR_FID', 'VISUALIZAR'],
  ['a[href^="/ug-status.html"],[data-access-application="ENGENHARIA"][data-access-module="FATOR_UTILIZACAO_UGS"]', 'ENGENHARIA', 'FATOR_UTILIZACAO_UGS', 'VISUALIZAR'],
  ['a[href^="/forced-outages.html"]', 'FORCED_OUTAGES', null, 'VISUALIZAR'],
  ['a[href^="/forecast.html"],a[href^="/id-ref-projection.html"]', 'KPIS', null, 'VISUALIZAR'],
  ['a[href^="/risks.html"]', 'CONTROLE_RISCOS', null, 'VISUALIZAR'],
  ['a[title="Rotas MDM"],a[data-access-application="ROTEWEB"]', 'ROTEWEB', null, 'VISUALIZAR'],
  ['a[title="Atividades da Preditiva"],a[data-access-application="PREDITIVA"]', 'PREDITIVA', null, 'VISUALIZAR'],
  ['a[href^="/lakehouse.html"],a[href^="/lakehouse-analysis.html"],.sim-nav-group[data-access-application="ENGENHARIA"][data-access-module="LAKEHOUSE"]', 'ENGENHARIA', 'LAKEHOUSE', 'VISUALIZAR'],
  ['a[href^="/lakehouse-health.html"],[data-access-application="ENGENHARIA"][data-access-permission="SAUDE_PI_MDM"]', 'ENGENHARIA', 'LAKEHOUSE', 'SAUDE_PI_MDM'],
  ['a[href^="/lakehouse-data.html"],a[href^="/lakehouse-api.html"],[data-access-application="ENGENHARIA"][data-access-permission="LAKEHOUSE_DADOS"]', 'ENGENHARIA', 'LAKEHOUSE', 'LAKEHOUSE_DADOS']
];
function syncNavSectionsVisibility() {
  document.querySelectorAll('.nav-section').forEach((section) => {
    const items = section.querySelectorAll('.nav-item');
    if (items.length) section.hidden = Array.from(items).every((el) => el.hidden);
  });
}

export function applyAccessVisibility() {
  NAV_APPLICATIONS.forEach(([selector, application, moduleCode, permission = 'VISUALIZAR']) => {
    document.querySelectorAll(selector).forEach(element => {
      element.hidden = !canAccess(application, permission, null, moduleCode);
    });
  });
  document.querySelectorAll('#system-settings-button,a[href^="/settings.html"],[data-admin-only]').forEach(element => {
    element.hidden = !currentUser?.admin;
  });
  syncNavSectionsVisibility();
}

/** Redireciona para o login preservando apenas destinos internos do dashboard. */
export function redirectToLogin() {
  const returnTo = `${window.location.pathname}${window.location.search}`;
  window.location.replace(`/login.html?returnTo=${encodeURIComponent(returnTo)}`);
}

const SAFE_IMAGE_DATA_URL = /^data:image\/(?:png|jpeg|jpg|gif|webp);base64,[A-Za-z0-9+/=]+$/i;

/** Remove artefatos residuais do MSAL do sessionStorage após login ou logout. */
function clearMsalSessionStorage() {
  try {
    if (typeof sessionStorage === 'undefined') return;
    for (let i = sessionStorage.length - 1; i >= 0; i -= 1) {
      const key = sessionStorage.key(i);
      if (key && /msal|login\.windows|login\.microsoftonline/i.test(key)) {
        sessionStorage.removeItem(key);
      }
    }
  } catch {
    // Ignora restrições de storage em modos privados.
  }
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
  if (!user.photoUrl || !/^\/api\//.test(String(user.photoUrl))) return;
  try {
    const response = await fetch(user.photoUrl, {
      headers: { Accept: 'application/json' },
      credentials: 'same-origin'
    });
    if (!response.ok) return;
    const photo = await response.json();
    if (typeof photo?.dataUrl === 'string' && SAFE_IMAGE_DATA_URL.test(photo.dataUrl)) {
      image.src = photo.dataUrl;
    }
  } catch {
    // A foto é opcional; preserva o avatar padrão se a consulta falhar.
  }
}

/** Vincula os botões de expansão dos submenus (Simulador FID e Lakehouse) na barra lateral. */
function bindSimNavSubmenus() {
  document.querySelectorAll('[data-sim-submenu-toggle]').forEach((toggle) => {
    if (toggle.dataset.simBound === '1') return;
    toggle.dataset.simBound = '1';
    const targetId = toggle.getAttribute('aria-controls');
    const submenu = targetId ? document.getElementById(targetId) : null;
    if (!submenu) return;
    toggle.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const willOpen = submenu.hidden;
      submenu.hidden = !willOpen;
      toggle.setAttribute('aria-expanded', String(willOpen));
      if (willOpen && window.innerWidth > 720 && window.innerWidth <= 1080) {
        const rect = toggle.getBoundingClientRect();
        submenu.style.setProperty('--sim-submenu-top', `${Math.min(Math.round(rect.top), Math.max(12, window.innerHeight - 140))}px`);
      }
    });
  });
}

/** Consulta a sessão HttpOnly e atualiza os elementos de usuário presentes na tela. */
export async function initializeAuthenticatedPage() {
  NAV_APPLICATIONS.forEach(([selector]) => document.querySelectorAll(selector).forEach(element => { element.hidden = true; }));
  document.querySelectorAll('#system-settings-button,a[href^="/settings.html"],[data-admin-only]').forEach(element => { element.hidden = true; });
  syncNavSectionsVisibility();
  bindSimNavSubmenus();
  bindGlobalModalEnterConfirm();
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

  const displayName = session.user.name || session.user.email || 'Usuário';
  document.querySelectorAll('#username, [data-auth-user-name]').forEach((element) => {
    element.textContent = displayName;
    element.title = displayName;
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
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          credentials: 'same-origin',
          body: '{}'
        });
      } finally {
        clearMsalSessionStorage();
        window.location.replace('/login.html');
      }
    });
  });

  return session.user;
}
