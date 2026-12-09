import React, { useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  CalendarClock,
  ChevronDown,
  Clock,
  Columns3,
  Cpu,
  Database,
  Gauge,
  HeartPulse,
  LayoutGrid,
  LogOut,
  Moon,
  Orbit,
  Power,
  Radio,
  ServerCrash,
  Settings,
  Sun,
  TrendingUp,
  Users,
} from 'lucide-react';
import { AuthUser, CtgHostSession, SupervisoryTab } from '../types/industrial';
import { CtgTheme } from '../hooks/useCtgTheme';
import { getSubpagePath } from '../utils/lakehouseRoutes';

interface CtgSidebarProps {
  user: AuthUser;
  hostSession: CtgHostSession | null;
  activeTab: SupervisoryTab;
  onChangeTab: (tab: SupervisoryTab) => void;
  onLogout: () => void;
  sseConnected: boolean;
  theme: CtgTheme;
  onToggleTheme: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  canAccessPointHealth: boolean;
  canAccessDataPlatform: boolean;
  canManageLocalUsers: boolean;
  userPhotoUrl: string | null;
}

function canAccessCtgApp(
  hostSession: CtgHostSession | null,
  application: string,
  module: string | null = null
): boolean {
  if (!hostSession) return false;
  if (hostSession.admin || hostSession.access?.admin) return true;
  const rows = hostSession.access?.permissions || [];
  return rows.some(
    (row) =>
      row.application === application &&
      row.permission === 'VISUALIZAR' &&
      (module === null || row.module === module)
  );
}

export const CtgSidebar: React.FC<CtgSidebarProps> = ({
  user,
  hostSession,
  activeTab,
  onChangeTab,
  onLogout,
  sseConnected,
  theme,
  onToggleTheme,
  mobileOpen,
  onCloseMobile,
  canAccessPointHealth,
  canAccessDataPlatform,
  canManageLocalUsers,
  userPhotoUrl,
}) => {
  const isHostedInCtg = Boolean(hostSession);
  const [lakehouseExpanded, setLakehouseExpanded] = useState(true);
  const [fidExpanded, setFidExpanded] = useState(false);

  const assetBase = import.meta.env.BASE_URL || '/';
  const logoSrc = isHostedInCtg
    ? theme === 'light'
      ? '/assets/ctg-light.png'
      : '/assets/ctg-dark.png'
    : `${assetBase}assets/${theme === 'light' ? 'ctg-light.png' : 'ctg-dark.png'}`;

  const defaultAvatar = isHostedInCtg
    ? '/assets/avatar-default.svg'
    : `${assetBase}assets/avatar-default.svg`;

  const roleLabel = useMemo(() => {
    if (user.role === 'SUPERADMIN') return 'Arquiteto Lakehouse';
    if (user.role === 'ADMIN') return 'Administrador';
    return 'Visualizador';
  }, [user.role]);

  const showPlanning = canAccessCtgApp(hostSession, 'PLANEJAMENTO');
  const showSimuladorFid = canAccessCtgApp(hostSession, 'ENGENHARIA', 'SIMULADOR_FID');
  const showForcedOutages = canAccessCtgApp(hostSession, 'FORCED_OUTAGES');
  const showKpis = canAccessCtgApp(hostSession, 'KPIS');
  const showRisks = canAccessCtgApp(hostSession, 'CONTROLE_RISCOS');
  const showRoteweb = canAccessCtgApp(hostSession, 'ROTEWEB');
  const showPreditiva = canAccessCtgApp(hostSession, 'PREDITIVA');
  const isCtgAdmin = Boolean(hostSession?.admin);

  const handleSelectTab = (event: React.MouseEvent, tab: SupervisoryTab) => {
    event.preventDefault();
    onChangeTab(tab);
    onCloseMobile();
  };

  const lakehouseSubItems: {
    id: SupervisoryTab;
    label: string;
    icon: React.FC<{ className?: string }>;
    visible: boolean;
  }[] = [
    {
      id: 'POINT_HEALTH',
      label: 'Saúde PI & MDM',
      icon: HeartPulse,
      visible: canAccessPointHealth,
    },
    {
      id: 'STATIC_ANALYSIS',
      label: 'Análise Estática',
      icon: BarChart3,
      visible: true,
    },
    {
      id: 'LAKEHOUSE',
      label: 'Lakehouse & Dados',
      icon: Database,
      visible: canAccessDataPlatform,
    },
    {
      id: 'API_READ',
      label: 'API de leitura',
      icon: Database,
      visible: isHostedInCtg && canAccessDataPlatform,
    },
    {
      id: 'USERS',
      label: 'Usuários',
      icon: Users,
      visible: canManageLocalUsers,
    },
  ];

  const isSubpageActive = activeTab !== 'SUPERVISION';

  return (
    <>
      <div
        className={`ctg-sidebar-backdrop print:hidden ${mobileOpen ? 'is-open' : ''}`}
        onClick={onCloseMobile}
        aria-hidden="true"
      />
      <aside
        className={`ctg-sidebar print:hidden ${mobileOpen ? 'is-open' : ''}`}
        id="sidebar"
        aria-label="Navegação principal"
      >
        <a
          className="ctg-brand"
          href={isHostedInCtg ? '/index.html' : '#supervision'}
          onClick={
            isHostedInCtg
              ? undefined
              : (e) => {
                  e.preventDefault();
                  onChangeTab('SUPERVISION');
                }
          }
          aria-label="CTG Brasil"
        >
          <img className="logo" src={logoSrc} alt="CTG Brasil" />
        </a>

        <nav className="ctg-side-nav" aria-label="Menu do sistema">
          {isHostedInCtg && (
            <div className="ctg-nav-section">
              <span className="ctg-nav-section-title">Visão Geral</span>
              <a className="ctg-nav-item" href="/index.html">
                <LayoutGrid />
                <span>Visão CTG</span>
              </a>
              <a className="ctg-nav-item" href="/UG.html">
                <Power />
                <span>Unidades Geradoras</span>
              </a>
            </div>
          )}

          {isHostedInCtg && (showPlanning || showSimuladorFid || showForcedOutages || showKpis) && (
            <div className="ctg-nav-section">
              <span className="ctg-nav-section-title">Disponibilidade &amp; FID</span>
              {showPlanning && (
                <a className="ctg-nav-item" href="/planning.html">
                  <CalendarClock />
                  <span>Planejamento</span>
                </a>
              )}
              {showPlanning && (
                <a className="ctg-nav-item" href="/availability.html">
                  <Clock />
                  <span>Paradas Programadas</span>
                </a>
              )}
              {showForcedOutages && (
                <a className="ctg-nav-item" href="/forced-outages.html">
                  <AlertTriangle />
                  <span>Paradas Forçadas</span>
                </a>
              )}
              {showKpis && (
                <a className="ctg-nav-item" href="/forecast.html">
                  <Orbit />
                  <span>Desempenho - Forecast</span>
                </a>
              )}
              {showSimuladorFid && (
                <div className="ctg-sim-nav-group" data-access-application="ENGENHARIA" data-access-module="SIMULADOR_FID">
                  <div className="ctg-sim-nav-row">
                    <a className="ctg-nav-item ctg-sim-nav-parent" href="/fid-simulator.html">
                      <TrendingUp />
                      <span>Simulador FID</span>
                    </a>
                    <button
                      type="button"
                      className="ctg-sim-nav-expander"
                      aria-expanded={fidExpanded}
                      aria-controls="fid-nav-submenu"
                      title="Expandir páginas do Simulador FID"
                      aria-label="Expandir páginas do Simulador FID"
                      onClick={() => setFidExpanded((prev) => !prev)}
                    >
                      <ChevronDown className="ctg-sim-nav-chevron" />
                    </button>
                  </div>
                  {fidExpanded && (
                    <div className="ctg-sim-submenu" id="fid-nav-submenu">
                      <a className="ctg-sim-submenu-link" href="/fid-compare.html">
                        <Columns3 />
                        <span>Comparador de Cenários</span>
                      </a>
                      <a className="ctg-sim-submenu-link" href="/fid-scenario-planning.html">
                        <BarChart3 />
                        <span>Planejamento do Cenário</span>
                      </a>
                      <a className="ctg-sim-submenu-link" href="/fid-plan-simulator.html">
                        <CalendarClock />
                        <span>Simulador Plano</span>
                      </a>
                    </div>
                  )}
                </div>
              )}
              {showKpis && (
                <a className="ctg-nav-item" href="/id-ref-projection.html">
                  <TrendingUp />
                  <span>Projeção ID Ref</span>
                </a>
              )}
            </div>
          )}

          <div className="ctg-nav-section">
            <span className="ctg-nav-section-title">Engenharia</span>
            {isHostedInCtg && showPlanning && (
              <a className="ctg-nav-item" href="/ug-status.html">
                <Gauge />
                <span>Fator Utilização UGs</span>
              </a>
            )}
            {isHostedInCtg && showRoteweb && (
              <a
                className="ctg-nav-item"
                href="https://engenharia.ctgbr.com.br:9293/"
                target="_blank"
                rel="noopener noreferrer"
              >
                <Clock />
                <span>Rotas Off-line</span>
              </a>
            )}
            {isHostedInCtg && showRisks && (
              <a className="ctg-nav-item" href="/risks.html">
                <ServerCrash />
                <span>Controle de Riscos</span>
              </a>
            )}
            {isHostedInCtg && showPreditiva && (
              <a className="ctg-nav-item" href="/index.html">
                <Cpu />
                <span>Preditiva</span>
              </a>
            )}

            {/* Grupo expansível do Lakehouse — padrão idêntico ao Simulador FID */}
            <div className="ctg-sim-nav-group" data-access-application="ENGENHARIA" data-access-module="LAKEHOUSE">
              <div className="ctg-sim-nav-row">
                <a
                  href={getSubpagePath('SUPERVISION', isHostedInCtg)}
                  onClick={(e) => handleSelectTab(e, 'SUPERVISION')}
                  aria-current={activeTab === 'SUPERVISION' ? 'page' : undefined}
                  className={`ctg-nav-item ctg-sim-nav-parent ${
                    activeTab === 'SUPERVISION'
                      ? 'active'
                      : isSubpageActive
                      ? 'is-branch-active'
                      : ''
                  }`}
                  title="Supervisório Industrial Lakehouse (ISA-95)"
                >
                  <Activity />
                  <span>Lakehouse</span>
                </a>
                <button
                  type="button"
                  className="ctg-sim-nav-expander"
                  aria-expanded={lakehouseExpanded}
                  aria-controls="lakehouse-nav-submenu"
                  title="Recolher ou expandir subpáginas do Lakehouse"
                  aria-label="Recolher ou expandir subpáginas do Lakehouse"
                  onClick={() => setLakehouseExpanded((prev) => !prev)}
                >
                  <ChevronDown className="ctg-sim-nav-chevron" />
                </button>
              </div>

              {lakehouseExpanded && (
                <div className="ctg-sim-submenu" id="lakehouse-nav-submenu">
                  {lakehouseSubItems
                    .filter((item) => item.visible)
                    .map((item) => {
                      const Icon = item.icon;
                      const active = activeTab === item.id;
                      return (
                        <a
                          key={item.id}
                          href={getSubpagePath(item.id, isHostedInCtg)}
                          onClick={(e) => handleSelectTab(e, item.id)}
                          aria-current={active ? 'page' : undefined}
                          className={`ctg-sim-submenu-link ${active ? 'active' : ''}`}
                        >
                          <Icon />
                          <span>{item.label}</span>
                        </a>
                      );
                    })}
                </div>
              )}
            </div>
          </div>
        </nav>

        <div className="ctg-sidebar-footer">
          <div className="ctg-sidebar-meta-row" title="Status do fluxo SSE em tempo real">
            <span className="ctg-sidebar-meta-copy">
              <Radio
                className={`w-3 h-3 shrink-0 ${
                  sseConnected ? 'text-[var(--color-success)] animate-pulse' : 'text-[var(--color-attention)]'
                }`}
              />
              <span>{sseConnected ? 'Tempo Real' : 'Reconectando'}</span>
            </span>
            <span className="text-[10px] font-semibold uppercase tracking-wide opacity-80">
              {user.role === 'SUPERADMIN' ? 'SA' : user.role === 'ADMIN' ? 'ADM' : 'VIS'}
            </span>
          </div>

          <div className="ctg-sidebar-user-row" title={`${user.full_name} · ${roleLabel}`}>
            <img
              className="ctg-sidebar-avatar"
              src={userPhotoUrl || defaultAvatar}
              onError={(e) => {
                (e.currentTarget as HTMLImageElement).src = defaultAvatar;
              }}
              alt={user.full_name}
            />
            <span className="ctg-sidebar-user-name">{user.full_name}</span>
          </div>

          <div className="ctg-sidebar-utility-bar">
            <button
              type="button"
              className="ctg-theme-toggle-compact"
              onClick={onToggleTheme}
              aria-pressed={theme === 'light'}
              aria-label={theme === 'light' ? 'Ativar tema escuro' : 'Ativar tema claro'}
              title={theme === 'light' ? 'Ativar tema escuro' : 'Ativar tema claro'}
            >
              <span className="ctg-theme-toggle-icons" aria-hidden="true">
                <Sun className="ctg-theme-icon-sun" />
                <Moon className="ctg-theme-icon-moon" />
              </span>
              <span className="ctg-theme-track" aria-hidden="true">
                <i />
              </span>
            </button>

            <div className="ctg-sidebar-utility-actions">
              {isCtgAdmin && (
                <a
                  className="ctg-sidebar-icon-btn"
                  href="/settings.html"
                  title="Configurações e Permissões (CTG)"
                  aria-label="Configurações"
                >
                  <Settings className="w-[15px] h-[15px]" />
                </a>
              )}
              <button
                type="button"
                className="ctg-sidebar-icon-btn is-logout"
                onClick={onLogout}
                title="Sair"
                aria-label="Sair"
              >
                <LogOut className="w-[15px] h-[15px]" />
              </button>
            </div>
          </div>
        </div>
      </aside>
    </>
  );
};
