import React, { useEffect, useState } from 'react';
import { Activity, AlertCircle, ExternalLink, Lock, ShieldCheck, User } from 'lucide-react';
import { AuthConfig, fetchAuthConfig, login } from '../services/api';
import { AuthUser } from '../types/industrial';

interface LoginPageProps {
  onSuccess: (user: AuthUser) => void;
}

const SHOW_DEMO_CREDENTIALS =
  import.meta.env.DEV || import.meta.env.VITE_SHOW_DEMO_CREDENTIALS === 'true';

export const LoginPage: React.FC<LoginPageProps> = ({ onSuccess }) => {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [authConfig, setAuthConfig] = useState<AuthConfig>({
    auth_mode: 'LOCAL',
    local_enabled: true,
    sso_enabled: false,
    sso_login_url: null,
  });

  useEffect(() => {
    fetchAuthConfig()
      .then(setAuthConfig)
      .catch(() => {
        // Fallback para configuração local padrão
      });
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setLoading(true);
    try {
      const { user } = await login(username, password);
      onSuccess(user);
    } catch {
      setErrorMsg('Usuário ou senha inválidos. Verifique suas credenciais.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-white/95 backdrop-blur-xl rounded-2xl shadow-2xl border border-white/20 overflow-hidden">
        <div className="px-8 pt-8 pb-6 bg-gradient-to-r from-slate-900 to-slate-800 text-white">
          <div className="flex items-center gap-3 mb-3">
            <div className="p-2.5 rounded-xl bg-blue-500/20 border border-blue-400/30">
              <Activity className="w-6 h-6 text-blue-400" />
            </div>
            <div>
              <h1 className="text-lg font-bold tracking-tight">CTG Brasil · Supervisório</h1>
              <p className="text-xs text-slate-300">Industrial Data Lakehouse (ISA-95)</p>
            </div>
          </div>
          <p className="text-xs text-slate-400">
            Acesse com sua conta corporativa ou credenciais de Administrador / Operador.
          </p>
        </div>

        <div className="p-8 space-y-4">
          {errorMsg && (
            <div className="flex items-center gap-2 p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-medium">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {authConfig.sso_enabled && authConfig.sso_login_url && (
            <a
              href={authConfig.sso_login_url}
              className="w-full py-2.5 px-4 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-sm font-semibold shadow-sm flex items-center justify-center gap-2 transition-all"
            >
              <ExternalLink className="w-4 h-4" />
              Entrar com SSO Corporativo
            </a>
          )}

          {authConfig.local_enabled && (
            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
                  Usuário
                </label>
                <div className="relative">
                  <User className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    required
                    autoComplete="username"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="seu.usuario"
                    className="w-full pl-10 pr-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
                  Senha
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="password"
                    required
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    className="w-full pl-10 pr-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full py-2.5 bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white rounded-xl text-sm font-semibold shadow-sm shadow-blue-600/20 transition-all"
              >
                {loading ? 'Autenticando...' : 'Entrar no Supervisório'}
              </button>
            </form>
          )}

          {SHOW_DEMO_CREDENTIALS && authConfig.local_enabled && (
            <div className="pt-3 border-t border-slate-100">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-2 flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5 text-slate-400" />
                Perfis de Demonstração (Dev)
              </p>
              <div className="grid grid-cols-2 gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setUsername('admin');
                    setPassword('admin123');
                  }}
                  className="p-2 rounded-xl border border-slate-200 hover:border-blue-300 hover:bg-blue-50/50 text-left transition-colors"
                >
                  <span className="font-semibold text-slate-800 block">Administrador</span>
                  <span className="text-[11px] font-mono text-slate-500">admin / admin123</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setUsername('operador');
                    setPassword('operador123');
                  }}
                  className="p-2 rounded-xl border border-slate-200 hover:border-emerald-300 hover:bg-emerald-50/50 text-left transition-colors"
                >
                  <span className="font-semibold text-slate-800 block">Visualizador</span>
                  <span className="text-[11px] font-mono text-slate-500">operador / operador123</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
