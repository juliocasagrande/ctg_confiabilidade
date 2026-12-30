import { fetchWithRetry } from './http.js';
import { bindGlobalModalEnterConfirm } from './ui-feedback.mjs?v=20261210-1';

let currentUser = null;
/** Retorna a fotografia do usuário autenticado na sessão atual. */
export function getCurrentUser() {
  return currentUser;
}
/** Retorna as UHEs explicitamente autorizadas para SAGER_IMPORTAR (sem bypass de ADMIN). */
export function getSagerAllowedPlants() {
  const list = currentUser?.access?.sagerPlantIds;
  return Array.isArray(list) ? list.map(Number).filter(Number.isFinite) : [];
}
/** Verifica concessão explícita SAGER_IMPORTAR (sem bypass de ADMIN) + KPIS/VISUALIZAR. */
export function canAccessSager(plantId = null) {
  const allowed = getSagerAllowedPlants();
  if (!allowed.length) return false;
  if (plantId == null) return true;
  return allowed.some((id) => String(id) === String(plantId));
}
/** Revalida a sessão e permissões diretamente no servidor sem recarregar a página. */
export async function refreshSessionAuthorization() {
  const response = await fetchWithRetry('/api/auth/session', {
    headers: { Accept: 'application/json' },
    credentials: 'same-origin'
  });
  const session = await response.json().catch(() => ({ authenticated: false }));
  if (!response.ok || !session.authenticated || !session.user) {
    currentUser = null;
    return null;
  }
  currentUser = session.user;
  applyAccessVisibility();
  return currentUser;
}
/** Consulta a fotografia da sessão; o servidor revalida permissões a cada operação. */
export function canAccess(application, permission = 'VISUALIZAR', plantId = null, module = 'GERAL') {
  if (application === 'ENGENHARIA' && module === 'LAKEHOUSE' && !currentUser?.access?.lakehouseOwner) return false;
  if (currentUser?.admin) return true;
  const rows = currentUser?.access?.permissions || [];
  if (permission !== 'VISUALIZAR') {
    return rows.some(row => row.application === application && row.permission === permission &&
      (module == null || row.module === module) && (plantId == null || String(row.plantId) === String(plantId)) &&
      canAccess(application, 'VISUALIZAR', row.plantId, row.module));
  }
  return rows.some(row => row.application === application && row.permission === 'VISUALIZAR' &&
    (module == null || row.module === module) && (plantId == null || String(row.plantId) === String(plantId)) &&
    (row.application !== 'ENGENHARIA' || row.module !== 'LAKEHOUSE' || currentUser.access.lakehouseOwner));
}
const NAV_APPLICATIONS = [
  ['a[href^="/planning.html"],[data-access-application="ENGENHARIA"][data-access-module="MANUTENCAO_CRONOGRAMA"]', 'ENGENHARIA', 'MANUTENCAO_CRONOGRAMA', 'VISUALIZAR'],
  ['a[href^="/maintenance-indicators.html"],[data-access-application="ENGENHARIA"][data-access-module="MANUTENCAO_INDICADORES"]', 'ENGENHARIA', 'MANUTENCAO_INDICADORES', 'VISUALIZAR'],
  ['a[href^="/maintenance-backlog.html"],[data-access-application="ENGENHARIA"][data-access-module="MANUTENCAO_BACKLOG"]', 'ENGENHARIA', 'MANUTENCAO_BACKLOG', 'VISUALIZAR'],
  ['a[href^="/fid-plan-simulator.html"],[data-access-application="ENGENHARIA"][data-access-module="MANUTENCAO_HORIMETRO_UGS"]', 'ENGENHARIA', 'MANUTENCAO_HORIMETRO_UGS', 'VISUALIZAR'],
  ['a[href^="/availability.html"],[data-access-application="ENGENHARIA"][data-access-module="ANALISE_PARADAS"]', 'ENGENHARIA', 'ANALISE_PARADAS', 'VISUALIZAR'],
  ['a[href^="/failure-analysis.html"],[data-access-application="ENGENHARIA"][data-access-module="ANALISE_FALHAS"]', 'ENGENHARIA', 'ANALISE_FALHAS', 'VISUALIZAR'],
  ['a[href^="/failure-bank.html"],[data-access-application="ENGENHARIA"][data-access-module="BANCO_FALHAS"]', 'ENGENHARIA', 'BANCO_FALHAS', 'VISUALIZAR'],
  ['a[href^="/forecast.html"],a[href^="/id-ref-projection.html"],[data-access-application="ENGENHARIA"][data-access-module="DESEMPENHO_DISPONIBILIDADE"]', 'ENGENHARIA', 'DESEMPENHO_DISPONIBILIDADE', 'VISUALIZAR'],
  ['a[href^="/aji-projection.html"],[data-access-application="ENGENHARIA"][data-access-module="DESEMPENHO_PROJECAO_AJI"]', 'ENGENHARIA', 'DESEMPENHO_PROJECAO_AJI', 'VISUALIZAR'],
  ['a[href^="/fid-simulator.html"],[data-access-application="ENGENHARIA"][data-access-module="SIMULADOR_FID"]', 'ENGENHARIA', 'SIMULADOR_FID', 'VISUALIZAR'],
  ['a[href^="/fid-compare.html"],[data-access-application="ENGENHARIA"][data-access-module="SIMULADOR_COMPARADOR"]', 'ENGENHARIA', 'SIMULADOR_COMPARADOR', 'VISUALIZAR'],
  ['a[href^="/fid-scenario-planning.html"],[data-access-application="ENGENHARIA"][data-access-module="SIMULADOR_PLANEJAMENTO"]', 'ENGENHARIA', 'SIMULADOR_PLANEJAMENTO', 'VISUALIZAR'],
  ['a[href^="/fid-stochastic.html"],[data-access-application="ENGENHARIA"][data-access-module="SIMULADOR_ESTOCASTICA"]', 'ENGENHARIA', 'SIMULADOR_ESTOCASTICA', 'VISUALIZAR'],
  ['a[href^="/fid-calendar-optimizer.html"],[data-access-application="ENGENHARIA"][data-access-module="SIMULADOR_OTIMIZADOR"]', 'ENGENHARIA', 'SIMULADOR_OTIMIZADOR', 'VISUALIZAR'],
  ['a[href^="/ug-status.html"],[data-access-application="ENGENHARIA"][data-access-module="FATOR_UTILIZACAO_UGS"]', 'ENGENHARIA', 'FATOR_UTILIZACAO_UGS', 'VISUALIZAR'],
  ['a[href^="/risks.html"],[data-access-application="ENGENHARIA"][data-access-module="CONTROLE_RISCOS"]', 'ENGENHARIA', 'CONTROLE_RISCOS', 'VISUALIZAR'],
  ['a[title="Rotas MDM"],a[data-access-application="ROTEWEB"]', 'ROTEWEB', null, 'VISUALIZAR'],
  ['a[title="Atividades da Preditiva"],a[data-access-application="PREDITIVA"]', 'PREDITIVA', null, 'VISUALIZAR'],
  ['a[href^="/lakehouse.html"],a[href^="/lakehouse-analysis.html"],.sim-nav-group[data-access-application="ENGENHARIA"][data-access-module="LAKEHOUSE"]', 'ENGENHARIA', 'LAKEHOUSE', 'VISUALIZAR'],
  ['a[href^="/lakehouse-health.html"],[data-access-application="ENGENHARIA"][data-access-permission="SAUDE_PI_MDM"]', 'ENGENHARIA', 'LAKEHOUSE', 'SAUDE_PI_MDM'],
  ['a[href^="/lakehouse-data.html"],a[href^="/lakehouse-api.html"],[data-access-application="ENGENHARIA"][data-access-permission="LAKEHOUSE_DADOS"]', 'ENGENHARIA', 'LAKEHOUSE', 'LAKEHOUSE_DADOS']
];
function syncNavSectionsVisibility() {
  document.querySelectorAll('.sim-nav-group[data-nav-group-auto-hide]').forEach((group) => {
    const links = [...group.querySelectorAll('.sim-submenu-link')];
    const anyChildVisible = links.some((link) => !link.hidden);
    if (group.hasAttribute('data-sim-hybrid-group')) {
      const parentRow = group.querySelector('[data-sim-parent-row]');
      const parentLink = parentRow?.querySelector('a.sim-nav-parent');
      const expander = parentRow?.querySelector('[data-sim-submenu-toggle]');
      const fallbackToggle = group.querySelector('[data-sim-fallback-toggle]');
      const parentVisible = Boolean(parentLink && !parentLink.hidden);
      if (parentRow) parentRow.hidden = !parentVisible;
      if (expander) expander.hidden = !anyChildVisible;
      if (fallbackToggle) fallbackToggle.hidden = parentVisible || !anyChildVisible;
      group.hidden = !parentVisible && !anyChildVisible;
    } else {
      group.hidden = !anyChildVisible;
    }
  });
  document.querySelectorAll('.nav-section').forEach((section) => {
    const items = section.querySelectorAll('.nav-item');
    section.hidden = [...items].every((item) => item.hidden || item.closest('.sim-nav-group[hidden]'));
  });
}

export function applyAccessVisibility() {
  NAV_APPLICATIONS.forEach(([selector, application, moduleCode, permission = 'VISUALIZAR', fallbackApplication, fallbackModule = 'GERAL']) => {
    const visible = canAccess(application, permission, null, moduleCode) ||
      (fallbackApplication && canAccess(fallbackApplication, permission, null, fallbackModule));
    document.querySelectorAll(selector).forEach(element => {
      element.hidden = !visible;
    });
  });
  document.querySelectorAll('#system-settings-button,a[href^="/settings.html"],[data-admin-only]').forEach(element => {
    element.hidden = !currentUser?.admin;
  });
  document.querySelectorAll('[data-owner-only]').forEach(element => {
    element.hidden = !Boolean(currentUser?.access?.lakehouseOwner);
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

/** Consulta a sessão HttpOnly e atualiza os elementos de usuário presentes na tela. */
export async function initializeAuthenticatedPage(user = null) {
  NAV_APPLICATIONS.forEach(([selector]) => document.querySelectorAll(selector).forEach(element => { element.hidden = true; }));
  document.querySelectorAll('#system-settings-button,a[href^="/settings.html"],[data-admin-only],[data-owner-only]').forEach(element => { element.hidden = true; });
  syncNavSectionsVisibility();
  bindGlobalModalEnterConfirm();
  if (!user) {
    const response = await fetchWithRetry('/api/auth/session', {
      headers: { Accept: 'application/json' },
      credentials: 'same-origin'
    });
    const session = await response.json().catch(() => ({ authenticated: false }));
    if (!response.ok || !session.authenticated || !session.user) {
      redirectToLogin();
      throw new Error('Sessão ausente ou expirada.');
    }
    user = session.user;
  }
  currentUser = user;
  void updateUserPhoto(user);
  applyAccessVisibility();

  const displayName = user.name || user.email || 'Usuário';
  document.querySelectorAll('#username, [data-auth-user-name]').forEach((element) => {
    element.textContent = displayName;
    element.title = displayName;
  });
  document.querySelectorAll('[data-auth-user-email]').forEach((element) => {
    element.textContent = user.email || '';
  });
  document.documentElement.dataset.userAdmin = String(Boolean(user.admin));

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

  return user;
}
