import React, { useMemo, useState } from 'react';
import {
  Activity,
  BarChart3,
  ChevronDown,
  Database,
  HeartPulse,
  LogOut,
  Moon,
  Radio,
  Sun,
  Users,
} from 'lucide-react';
import { AuthUser, SupervisoryTab } from '../types/industrial';
import { CtgTheme } from '../hooks/useCtgTheme';
import { getSubpagePath } from '../utils/lakehouseRoutes';

interface CtgSidebarProps {
  user: AuthUser;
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
}

export const CtgSidebar: React.FC<CtgSidebarProps> = ({
  user,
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
}) => {
  const [lakehouseExpanded, setLakehouseExpanded] = useState(true);
  const assetBase = import.meta.env.BASE_URL || '/';
  const logoSrc = assetBase + 'assets/' + (theme === 'light' ? 'ctg-light.png' : 'ctg-dark.png');
  const defaultAvatar = assetBase + 'assets/avatar-default.svg';

  const roleLabel = useMemo(() => {
    if (user.role === 'SUPERADMIN') return 'Arquiteto Lakehouse';
    if (user.role === 'ADMIN') return 'Administrador';
    return 'Visualizador';
  }, [user.role]);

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
          href={getSubpagePath('SUPERVISION', false)}
          onClick={(event) => handleSelectTab(event, 'SUPERVISION')}
          aria-label="CTG Brasil"
        >
          <img className="logo" src={logoSrc} alt="CTG Brasil" />
        </a>

        <nav className="ctg-side-nav" aria-label="Menu do sistema">
          <div className="ctg-nav-section">
            <span className="ctg-nav-section-title">Engenharia</span>
            <div className="ctg-sim-nav-group" data-access-application="ENGENHARIA" data-access-module="LAKEHOUSE">
              <div className="ctg-sim-nav-row">
                <a
                  href={getSubpagePath('SUPERVISION', false)}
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
                          href={getSubpagePath(item.id, false)}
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
              src={defaultAvatar}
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
