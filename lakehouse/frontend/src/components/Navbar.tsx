import React from 'react';
import {
  Activity,
  BarChart3,
  Database,
  HeartPulse,
  LayoutDashboard,
  LogOut,
  Radio,
  Shield,
  Users,
} from 'lucide-react';
import { AuthUser, SupervisoryTab } from '../types/industrial';

interface NavbarProps {
  user: AuthUser;
  activeTab: SupervisoryTab;
  onChangeTab: (tab: SupervisoryTab) => void;
  onLogout: () => void;
  sseConnected: boolean;
}

export const Navbar: React.FC<NavbarProps> = ({
  user,
  activeTab,
  onChangeTab,
  onLogout,
  sseConnected,
}) => {
  const isAdmin = user.role === 'ADMIN' || user.role === 'SUPERADMIN';
  const isSuperAdmin = user.role === 'SUPERADMIN';

  const navItems: {
    id: SupervisoryTab;
    label: string;
    icon: React.FC<{ className?: string }>;
    adminOnly?: boolean;
    superAdminOnly?: boolean;
  }[] = [
    { id: 'SUPERVISION', label: 'Supervisão', icon: LayoutDashboard },
    { id: 'POINT_HEALTH', label: 'Saúde PI & MDM', icon: HeartPulse },
    { id: 'STATIC_ANALYSIS', label: 'Análise Estática & Relatórios', icon: BarChart3 },
    { id: 'LAKEHOUSE', label: 'Lakehouse & Dados', icon: Database, superAdminOnly: true },
    { id: 'USERS', label: 'Usuários', icon: Users, adminOnly: true },
  ];

  return (
    <header className="bg-slate-950 text-white border-b border-slate-800/80 px-5 py-2.5 flex flex-wrap items-center justify-between gap-4 print:hidden">
      {/* Marca do Supervisório */}
      <div className="flex items-center gap-3">
        <div className="p-2 rounded-xl bg-gradient-to-br from-blue-500/25 to-sky-500/10 border border-blue-400/30">
          <Activity className="w-5 h-5 text-blue-400" />
        </div>
        <div>
          <h1 className="text-sm font-bold tracking-tight text-white">
            CTG Brasil · Supervisório de Usinas
          </h1>
          <p className="text-[11px] text-slate-400">
            Industrial Data Lakehouse (ISA-95)
          </p>
        </div>
      </div>

      {/* Navegação Principal */}
      <nav className="flex items-center gap-1 bg-slate-900/90 p-1 rounded-xl border border-slate-800">
        {navItems
          .filter((item) => (!item.adminOnly || isAdmin) && (!item.superAdminOnly || isSuperAdmin))
          .map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onChangeTab(item.id)}
                className={`inline-flex items-center gap-2 px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                  active
                    ? 'bg-blue-600 text-white shadow-sm shadow-blue-600/30'
                    : 'text-slate-400 hover:text-white hover:bg-slate-800/80'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{item.label}</span>
              </button>
            );
          })}
      </nav>

      {/* Status SSE + Perfil do Usuário + Sair */}
      <div className="flex items-center gap-3 text-xs">
        <div
          className={`hidden sm:flex items-center gap-1.5 px-2.5 py-1 rounded-full border ${
            sseConnected
              ? 'bg-emerald-950/60 border-emerald-700/50 text-emerald-300'
              : 'bg-amber-950/60 border-amber-700/50 text-amber-300'
          }`}
        >
          <Radio
            className={`w-3 h-3 ${
              sseConnected ? 'animate-pulse text-emerald-400' : 'text-amber-400'
            }`}
          />
          <span className="text-[11px] font-medium">
            {sseConnected ? 'Tempo Real' : 'Reconectando...'}
          </span>
        </div>

        <div className="flex items-center gap-2 pl-2 border-l border-slate-800">
          <div className="text-right hidden md:block">
            <div className="text-xs font-semibold text-white leading-tight">{user.full_name}</div>
            <div className="text-[10px] text-slate-400 flex items-center justify-end gap-1">
              <Shield className={`w-2.5 h-2.5 ${isSuperAdmin ? 'text-violet-400' : 'text-blue-400'}`} />
              {isSuperAdmin ? 'Superadmin' : isAdmin ? 'Administrador' : 'Visualizador'}
            </div>
          </div>

          <button
            type="button"
            onClick={onLogout}
            title="Sair do sistema"
            className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </div>
    </header>
  );
};
