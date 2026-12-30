import { fetchActiveUhes } from './api.js';
import { replaceLocalIcons } from './icons.js';

const markup = `
<a class="brand" href="/index.html" aria-label="CTG Brasil">
  <img class="logo" src="/assets/ctg-dark.png" alt="CTG Brasil" />
</a>

<nav class="side-nav" aria-label="Navegação principal">
  <div class="nav-section">
    <span class="nav-section-title">Visão Geral</span>
    <a class="nav-item" href="/index.html"
      ><i data-local-icon="panels-top-left"></i
      ><span>Visão CTG</span></a
    >
    <div class="plants-nav-group">
      <button class="nav-item plants-menu-toggle" id="plants-menu-toggle" type="button" aria-expanded="false" aria-controls="plants-submenu">
        <i data-local-icon="power"></i><span>Visão por Usina</span><i class="plants-menu-chevron" data-local-icon="chevron-down"></i>
      </button>
      <div class="plants-submenu" id="plants-submenu" hidden>
        <span class="plants-submenu-status">Carregando usinas...</span>
      </div>
    </div>
  </div>

  <div class="nav-section">
    <span class="nav-section-title">Disponibilidade &amp; FID</span>
    <div hidden class="sim-nav-group" data-nav-group-auto-hide>
      <button class="nav-item nav-group-toggle sim-nav-parent" id="maintenance-menu-toggle" type="button" aria-expanded="false" aria-controls="maintenance-nav-submenu" title="Manutenção">
        <i data-local-icon="wrench"></i><span>Manutenção</span><i class="nav-group-chevron" data-local-icon="chevron-down"></i>
      </button>
      <div class="sim-submenu" id="maintenance-nav-submenu" hidden>
        <a hidden id="planning-link" class="sim-submenu-link" href="/planning.html" data-access-application="ENGENHARIA" data-access-module="MANUTENCAO_CRONOGRAMA" title="Cronograma de Manutenção"
          ><i data-local-icon="calendar-clock"></i><span>Cronograma</span></a
        >
        <a hidden class="sim-submenu-link" href="/maintenance-indicators.html" data-access-application="ENGENHARIA" data-access-module="MANUTENCAO_INDICADORES" title="Indicadores de execução e desempenho de manutenção"
          ><i data-local-icon="chart-no-axes-combined"></i><span>Indicadores</span></a
        >
        <a hidden class="sim-submenu-link" href="/maintenance-backlog.html" data-access-application="ENGENHARIA" data-access-module="MANUTENCAO_BACKLOG" title="Gestão de backlog de manutenção"
          ><i data-local-icon="folder-kanban"></i><span>Backlog</span></a
        >
        <a hidden class="sim-submenu-link" href="/fid-plan-simulator.html" data-access-application="ENGENHARIA" data-access-module="MANUTENCAO_HORIMETRO_UGS"><i data-local-icon="clock-3"></i><span>Horímetro UGs</span></a>
      </div>
    </div>
    <div hidden class="sim-nav-group" data-nav-group-auto-hide>
      <button class="nav-item nav-group-toggle sim-nav-parent" id="events-menu-toggle" type="button" aria-expanded="false" aria-controls="events-nav-submenu" title="Análise de Eventos">
        <i data-local-icon="clock-alert"></i><span>Análise de Eventos</span><i class="nav-group-chevron" data-local-icon="chevron-down"></i>
      </button>
      <div class="sim-submenu" id="events-nav-submenu" hidden>
        <a hidden class="sim-submenu-link" href="/availability.html" data-access-application="ENGENHARIA" data-access-module="ANALISE_PARADAS" title="Análise de paradas"
          ><i data-local-icon="clock-3"></i><span>Análise de Paradas</span></a
        >
        <a hidden class="sim-submenu-link" href="/failure-analysis.html" data-access-application="ENGENHARIA" data-access-module="ANALISE_FALHAS" title="Análise de falhas das unidades geradoras"
          ><i data-local-icon="triangle-alert"></i><span>Análise de Falhas</span></a
        >
        <a hidden class="sim-submenu-link" href="/failure-bank.html" data-access-application="ENGENHARIA" data-access-module="BANCO_FALHAS"
          ><i data-local-icon="folder-kanban"></i><span>Banco de Falhas</span></a
        >
      </div>
    </div>
    <div hidden class="sim-nav-group" data-nav-group-auto-hide>
      <button class="nav-item nav-group-toggle sim-nav-parent" id="performance-menu-toggle" type="button" aria-expanded="false" aria-controls="performance-nav-submenu" title="Desempenho">
        <i data-local-icon="orbit"></i><span>Desempenho</span><i class="nav-group-chevron" data-local-icon="chevron-down"></i>
      </button>
      <div class="sim-submenu" id="performance-nav-submenu" hidden>
        <a hidden class="sim-submenu-link" href="/forecast.html" data-access-application="ENGENHARIA" data-access-module="DESEMPENHO_DISPONIBILIDADE" title="Projeções de disponibilidade e metas"
          ><i data-local-icon="circle-gauge"></i><span>Disponibilidade</span></a
        >
        <a hidden class="sim-submenu-link" href="/aji-projection.html" data-access-application="ENGENHARIA" data-access-module="DESEMPENHO_PROJECAO_AJI" title="Projeção e simulação de AjI para Ilha Solteira e Jupiá"
          ><i data-local-icon="trending-up"></i><span>Projeção de AjI</span></a
        >
      </div>
    </div>
    <div hidden class="sim-nav-group" data-nav-group-auto-hide data-sim-hybrid-group>
      <div class="sim-nav-row" data-sim-parent-row>
        <a hidden class="nav-item sim-nav-parent" href="/fid-simulator.html" data-access-application="ENGENHARIA" data-access-module="SIMULADOR_FID" title="Simulador de ID em 60 meses"
          ><i data-local-icon="trending-up"></i
          ><span>Simulador ID</span></a
        >
        <button class="sim-nav-expander" type="button" data-sim-submenu-toggle aria-expanded="false" aria-controls="sim-nav-submenu" title="Expandir páginas do Simulador ID" aria-label="Expandir páginas do Simulador ID">
          <i class="sim-nav-chevron" data-local-icon="chevron-down"></i>
        </button>
      </div>
      <button hidden class="nav-item nav-group-toggle sim-nav-parent" id="sim-menu-fallback-toggle" data-sim-fallback-toggle type="button" aria-expanded="false" aria-controls="sim-nav-submenu" title="Simulador ID">
        <i data-local-icon="trending-up"></i><span>Simulador ID</span><i class="nav-group-chevron" data-local-icon="chevron-down"></i>
      </button>
      <div class="sim-submenu" id="sim-nav-submenu" hidden>
        <a hidden class="sim-submenu-link" data-sim-scenario-link href="/fid-compare.html" data-access-application="ENGENHARIA" data-access-module="SIMULADOR_COMPARADOR"><i data-local-icon="columns-3"></i><span>Comparador Cenários</span></a>
        <a hidden class="sim-submenu-link" data-sim-scenario-link href="/fid-scenario-planning.html" data-access-application="ENGENHARIA" data-access-module="SIMULADOR_PLANEJAMENTO"><i data-local-icon="chart-gantt"></i><span>Planejamento</span></a>
        <a hidden class="sim-submenu-link" data-fid-stochastic href="/fid-stochastic.html" data-access-application="ENGENHARIA" data-access-module="SIMULADOR_ESTOCASTICA"><i data-local-icon="chart-no-axes-combined"></i><span>Análise Estocástica</span></a>
        <a hidden class="sim-submenu-link" data-fid-optimizer href="/fid-calendar-optimizer.html" data-access-application="ENGENHARIA" data-access-module="SIMULADOR_OTIMIZADOR"><i data-local-icon="chart-gantt"></i><span>Otimizador Manut</span></a>
      </div>
    </div>
  </div>

  <div class="nav-section">
    <span class="nav-section-title">Engenharia</span>
    <a hidden class="nav-item" href="/ug-status.html" data-access-application="ENGENHARIA" data-access-module="FATOR_UTILIZACAO_UGS"><i data-local-icon="circle-gauge"></i><span>Fator Utilização UGs</span></a>
    <a hidden class="nav-item" href="https://engenharia.ctgbr.com.br:9293/" target="_blank" rel="noopener noreferrer" title="Rotas MDM"
      ><i data-local-icon="clock-arrow-up"></i
      ><span>Rotas Off-line</span></a
    >
    <a hidden class="nav-item" href="/risks.html" data-access-application="ENGENHARIA" data-access-module="CONTROLE_RISCOS" title="Controle de Riscos"
      ><i data-local-icon="server-crash"></i
      ><span>Controle de Riscos</span></a
    >
    <!-- Temporariamente oculto: página ainda sem destino implementado
    <a hidden class="nav-item" href="/index.html" data-nav-placeholder title="Atividades da Preditiva"
      ><i data-local-icon="cpu-ai"></i
      ><span>Preditiva</span></a
    >
    -->
    <div hidden class="sim-nav-group" data-access-application="ENGENHARIA" data-access-module="LAKEHOUSE">
      <div class="sim-nav-row">
        <a class="nav-item sim-nav-parent" href="/lakehouse.html" title="Supervisório Industrial Lakehouse (ISA-95)"
          ><i data-local-icon="workflow"></i><span>Lakehouse</span></a
        >
        <button class="sim-nav-expander" type="button" data-sim-submenu-toggle aria-expanded="false" aria-controls="lakehouse-nav-submenu" title="Expandir subpáginas do Lakehouse" aria-label="Expandir subpáginas do Lakehouse">
          <i class="sim-nav-chevron" data-local-icon="chevron-down"></i>
        </button>
      </div>
      <div class="sim-submenu" id="lakehouse-nav-submenu" hidden>
        <a hidden class="sim-submenu-link" href="/lakehouse-health.html" data-access-application="ENGENHARIA" data-access-module="LAKEHOUSE" data-access-permission="SAUDE_PI_MDM"><i data-local-icon="circle-check-big"></i><span>Saúde PI &amp; MDM</span></a>
        <a class="sim-submenu-link" href="/lakehouse-analysis.html"><i data-local-icon="chart-no-axes-combined"></i><span>Análise Estática</span></a>
        <a hidden class="sim-submenu-link" href="/lakehouse-data.html" data-access-application="ENGENHARIA" data-access-module="LAKEHOUSE" data-access-permission="LAKEHOUSE_DADOS"><i data-local-icon="cpu"></i><span>Lakehouse &amp; Dados</span></a>
        <a hidden class="sim-submenu-link" href="/lakehouse-api.html" data-access-application="ENGENHARIA" data-access-module="LAKEHOUSE" data-access-permission="LAKEHOUSE_DADOS"><i data-local-icon="file-text"></i><span>API de leitura</span></a>
      </div>
    </div>
  </div>

  <!-- Temporariamente oculto: páginas ainda sem destino implementado
  <div class="nav-section">
    <span class="nav-section-title">Gestão</span>
    <a class="nav-item" href="#"
      ><i data-local-icon="clipboard-list"></i><span>Relatórios</span></a
    >
    <a class="nav-item" href="#"
      ><i data-local-icon="bell"></i><span>Alertas</span></a
    >
  </div>
  -->
</nav>

<div class="sidebar-theme-footer">
  <div data-sidebar-meta-slot></div>
  <div class="sidebar-user-row">
    <img id="userimg" class="avatar" src="/assets/avatar-default.svg" alt="" />
    <span id="username" class="sidebar-user-name">Usuário</span>
  </div>
  <div class="sidebar-utility-bar">
    <button class="theme-toggle theme-toggle-compact" type="button" aria-label="Ativar tema claro" aria-pressed="false">
      <span class="theme-toggle-icons" aria-hidden="true">
        <i class="theme-icon theme-icon-sun" data-local-icon="sun"></i>
        <i class="theme-icon theme-icon-moon" data-local-icon="moon"></i>
      </span>
      <span class="theme-toggle-track" aria-hidden="true"><i></i></span>
    </button>
    <div class="sidebar-utility-actions">
      <a class="sidebar-icon-btn" id="system-settings-button" href="/settings.html" hidden title="Configurações" aria-label="Configurações"><i data-local-icon="settings"></i></a>
      <a class="sidebar-icon-btn sidebar-logout-btn" id="logout-button" href="#" title="Sair" aria-label="Sair"><i data-local-icon="logout"></i></a>
    </div>
  </div>
</div>
`;

const currentPath = () => {
  const path = window.location.pathname.toLowerCase().replace(/\/+$/, '');
  if (!path) return '/index.html';
  if (path === '/lakehouse' || path === '/lakehouse/index.html') return '/lakehouse.html';
  return path;
};

export function syncSidebarRoute(sidebar) {
  const path = currentPath();
  sidebar.querySelectorAll('nav a, #system-settings-button').forEach((link) => {
    const active = link.origin === window.location.origin &&
      link.getAttribute('href') !== '#' && !link.hash && !link.hasAttribute('data-nav-placeholder') &&
      link.pathname.toLowerCase() === path;
    link.classList.toggle('active', active);
    if (active) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });

  sidebar.querySelector('#plants-menu-toggle').classList.toggle('active', path === '/uhe.html');
  sidebar.querySelectorAll('.sim-nav-group').forEach((group) => {
    const childActive = Boolean(group.querySelector('.sim-submenu-link.active'));
    group.querySelectorAll('.sim-nav-parent').forEach((parent) => {
      parent.classList.toggle('is-branch-active', childActive);
    });
    if (childActive) {
      group.querySelectorAll('[aria-controls]').forEach((btn) => setExpanded(btn, true));
    }
  });
}

function setExpanded(button, expanded) {
  const controlsId = button.getAttribute('aria-controls');
  const submenu = document.getElementById(controlsId);
  submenu.hidden = !expanded;
  document.querySelectorAll(`[aria-controls="${controlsId}"]`).forEach((el) => {
    el.setAttribute('aria-expanded', String(expanded));
  });
}

export function renderSidebarPlants(plants) {
  const submenu = document.getElementById('plants-submenu');
  if (!submenu) return;
  const selected = currentPath() === '/uhe.html' && new URLSearchParams(window.location.search).get('plant');
  submenu.replaceChildren(...plants.map((plant) => {
    const link = document.createElement('a');
    link.className = 'plants-submenu-link';
    link.href = '/uhe.html?plant=' + encodeURIComponent(plant.id);
    link.textContent = plant.shortName || plant.name || plant.acronym;
    if (String(plant.id) === selected) link.setAttribute('aria-current', 'page');
    return link;
  }));
  if (!plants.length) setPlantsStatus(submenu, 'Nenhuma usina ativa.');
  submenu.dataset.loaded = 'true';
}

function setPlantsStatus(submenu, message) {
  const status = document.createElement('span');
  status.className = 'plants-submenu-status';
  status.textContent = message;
  submenu.replaceChildren(status);
}

export function mountSidebar(sidebar, { onToggleTheme, onNavigate } = {}) {
  const meta = sidebar.querySelector('.sidebar-meta-row');
  sidebar.dataset.ctgSidebar = '';
  sidebar.innerHTML = markup;
  const slot = sidebar.querySelector('[data-sidebar-meta-slot]');
  if (meta) slot.replaceWith(meta);
  else slot.remove();
  syncSidebarRoute(sidebar);
  replaceLocalIcons(sidebar);

  const controller = new AbortController();
  const { signal } = controller;
  const menu = document.querySelector('#menu-button');
  menu?.setAttribute('aria-controls', sidebar.id);
  menu?.setAttribute('aria-expanded', 'false');

  function setDrawer(open) {
    sidebar.classList.toggle('open', open);
    menu?.setAttribute('aria-expanded', String(open));
  }

  menu?.addEventListener('click', () => setDrawer(!sidebar.classList.contains('open')), { signal });
  document.addEventListener('click', (event) => {
    if (!sidebar.contains(event.target) && !menu?.contains(event.target)) setDrawer(false);
  }, { signal });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && sidebar.classList.contains('open')) {
      setDrawer(false);
      menu?.focus();
    }
  }, { signal });
  sidebar.addEventListener('click', (event) => {
    const link = event.target.closest('a[href]');
    if (!link || link.id === 'logout-button') return;
    if (link.getAttribute('href') === '#' || link.hasAttribute('data-nav-placeholder')) {
      event.preventDefault();
      return;
    }
    setDrawer(false);
    if (!event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey && onNavigate?.(link.pathname) === true) {
      event.preventDefault();
    }
  }, { signal });

  let plantsRequest;
  sidebar.querySelectorAll('nav button[aria-controls]').forEach((button) => {
    button.addEventListener('click', () => {
      const opening = button.getAttribute('aria-expanded') === 'false';
      setExpanded(button, opening);
      if (!opening || button.id !== 'plants-menu-toggle') return;
      const submenu = sidebar.querySelector('#plants-submenu');
      if (submenu.dataset.loaded || plantsRequest) return;
      setPlantsStatus(submenu, 'Carregando usinas...');
      plantsRequest = fetchActiveUhes()
        .then(({ items }) => { if (!signal.aborted) renderSidebarPlants(items); })
        .catch(() => setPlantsStatus(submenu, 'Não foi possível carregar as usinas.'))
        .finally(() => { plantsRequest = null; });
    }, { signal });
  });

  const themeButton = sidebar.querySelector('.theme-toggle');
  const logo = sidebar.querySelector('.logo');
  function syncTheme() {
    const light = document.documentElement.dataset.theme === 'light';
    logo.src = light ? '/assets/ctg-light.png' : '/assets/ctg-dark.png';
    themeButton.setAttribute('aria-pressed', String(light));
    themeButton.title = light ? 'Ativar tema escuro' : 'Ativar tema claro';
    themeButton.setAttribute('aria-label', themeButton.title);
  }
  if (onToggleTheme) themeButton.addEventListener('click', onToggleTheme, { signal });
  syncTheme();
  window.addEventListener('themechange', syncTheme, { signal });
  return () => controller.abort();
}

const sidebar = document.querySelector('[data-ctg-sidebar]');
if (sidebar) mountSidebar(sidebar);
