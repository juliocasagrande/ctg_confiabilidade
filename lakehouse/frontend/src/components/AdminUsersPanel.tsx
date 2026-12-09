import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AtSign,
  Calendar,
  CheckCircle2,
  Eye,
  EyeOff,
  Lock,
  Search,
  Shield,
  ShieldCheck,
  User,
  UserCheck,
  UserPlus,
  Users,
} from 'lucide-react';
import { createUser, fetchUsers, updateUserAccess } from '../services/api';
import { AppUserRow, UserRole } from '../types/industrial';

function getInitials(fullName: string, username: string): string {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
  }
  return (parts[0]?.slice(0, 2) || username.slice(0, 2)).toUpperCase();
}

function formatDatePtBr(iso: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', year: 'numeric' });
}

export const AdminUsersPanel: React.FC<{ currentUserRole?: UserRole }> = ({
  currentUserRole = 'ADMIN',
}) => {
  const [users, setUsers] = useState<AppUserRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [username, setUsername] = useState('');
  const [fullName, setFullName] = useState('');
  const [role, setRole] = useState<UserRole>('VIEWER');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<'ALL' | UserRole>('ALL');

  const loadUsers = () => {
    setLoading(true);
    fetchUsers()
      .then(setUsers)
      .catch(() => setFeedback({ type: 'err', text: 'Erro ao carregar lista de usuários.' }))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadUsers();
  }, []);

  const stats = useMemo(() => {
    const total = users.length;
    const superadmins = users.filter((u) => u.role === 'SUPERADMIN').length;
    const admins = users.filter((u) => u.role === 'ADMIN').length;
    const viewers = users.filter((u) => u.role === 'VIEWER').length;
    const active = users.filter((u) => u.active).length;
    return { total, superadmins, admins, viewers, active };
  }, [users]);

  const filteredUsers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return users.filter((u) => {
      if (roleFilter !== 'ALL' && u.role !== roleFilter) return false;
      if (!q) return true;
      return (
        u.username.toLowerCase().includes(q) ||
        u.full_name.toLowerCase().includes(q)
      );
    });
  }, [users, search, roleFilter]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    setSaving(true);
    try {
      await createUser({ username, full_name: fullName, role, password });
      setUsername('');
      setFullName('');
      setPassword('');
      setRole('VIEWER');
      setShowPassword(false);
      setFeedback({ type: 'ok', text: 'Usuário cadastrado com sucesso!' });
      loadUsers();
    } catch {
      setFeedback({
        type: 'err',
        text: 'Não foi possível criar o usuário (verifique se o login já existe).',
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="max-w-7xl mx-auto space-y-6">
      {/* Cabeçalho e KPIs de Controle de Acesso */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200/90 rounded-2xl p-4 shadow-sm flex items-center gap-3.5">
          <div className="p-2.5 rounded-xl bg-slate-100 text-slate-700">
            <Users className="w-5 h-5" />
          </div>
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Total de Contas
            </div>
            <div className="text-xl font-bold text-slate-800">{stats.total}</div>
          </div>
        </div>

        <div className="bg-white border border-slate-200/90 rounded-2xl p-4 shadow-sm flex items-center gap-3.5">
          <div className="p-2.5 rounded-xl bg-blue-50 text-blue-600">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Administradores
            </div>
            <div className="text-xl font-bold text-slate-800">{stats.admins}</div>
          </div>
        </div>

        <div className="bg-white border border-slate-200/90 rounded-2xl p-4 shadow-sm flex items-center gap-3.5">
          <div className="p-2.5 rounded-xl bg-emerald-50 text-emerald-600">
            <Eye className="w-5 h-5" />
          </div>
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Visualizadores
            </div>
            <div className="text-xl font-bold text-slate-800">{stats.viewers}</div>
          </div>
        </div>

        <div className="bg-white border border-slate-200/90 rounded-2xl p-4 shadow-sm flex items-center gap-3.5">
          <div className="p-2.5 rounded-xl bg-indigo-50 text-indigo-600">
            <UserCheck className="w-5 h-5" />
          </div>
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Contas Ativas
            </div>
            <div className="text-xl font-bold text-slate-800">{stats.active}</div>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Formulário de Cadastro */}
        <div className="lg:col-span-5 bg-white border border-slate-200/90 rounded-2xl shadow-sm overflow-hidden">
          <div className="px-6 py-4 bg-gradient-to-r from-slate-900 via-slate-800 to-slate-900 text-white flex items-center gap-3">
            <div className="p-2 rounded-xl bg-blue-500/20 border border-blue-400/30 text-blue-300">
              <UserPlus className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm font-semibold tracking-tight">Cadastrar Novo Usuário</h3>
              <p className="text-xs text-slate-300">
                Controle de acesso ao supervisório por perfil e senha
              </p>
            </div>
          </div>

          <div className="p-6">
            {feedback && (
              <div
                className={`mb-4 flex items-center gap-2 p-3 rounded-xl text-xs font-medium border ${
                  feedback.type === 'ok'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                    : 'bg-red-50 border-red-200 text-red-700'
                }`}
              >
                {feedback.type === 'ok' ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                ) : (
                  <AlertCircle className="w-4 h-4 shrink-0" />
                )}
                <span>{feedback.text}</span>
              </div>
            )}

            <form onSubmit={handleCreate} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
                  Nome Completo
                </label>
                <div className="relative">
                  <User className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Ex: Maria Silva"
                    className="w-full pl-10 pr-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/30 transition-colors"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
                  Login (Usuário)
                </label>
                <div className="relative">
                  <AtSign className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    required
                    minLength={3}
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="Ex: maria.silva"
                    className="w-full pl-10 pr-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm font-mono focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/30 transition-colors"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
                  Perfil de Acesso
                </label>
                <div className={`grid gap-2.5 ${currentUserRole === 'SUPERADMIN' ? 'grid-cols-3' : 'grid-cols-2'}`}>
                  <button
                    type="button"
                    onClick={() => setRole('VIEWER')}
                    className={`p-3 rounded-xl border text-left transition-all ${
                      role === 'VIEWER'
                        ? 'border-emerald-500 bg-emerald-50/70 ring-2 ring-emerald-500/20'
                        : 'border-slate-200 hover:border-slate-300 bg-white'
                    }`}
                  >
                    <Eye
                      className={`w-4 h-4 mb-1.5 ${
                        role === 'VIEWER' ? 'text-emerald-600' : 'text-slate-400'
                      }`}
                    />
                    <div className="text-xs font-semibold text-slate-800">Visualizador</div>
                    <div className="text-[10px] text-slate-500 leading-tight mt-0.5">
                      Supervisão e exportação
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setRole('ADMIN')}
                    className={`p-3 rounded-xl border text-left transition-all ${
                      role === 'ADMIN'
                        ? 'border-blue-500 bg-blue-50/70 ring-2 ring-blue-500/20'
                        : 'border-slate-200 hover:border-slate-300 bg-white'
                    }`}
                  >
                    <ShieldCheck
                      className={`w-4 h-4 mb-1.5 ${
                        role === 'ADMIN' ? 'text-blue-600' : 'text-slate-400'
                      }`}
                    />
                    <div className="text-xs font-semibold text-slate-800">Administrador</div>
                    <div className="text-[10px] text-slate-500 leading-tight mt-0.5">
                      Engenharia e gestão
                    </div>
                  </button>

                  {currentUserRole === 'SUPERADMIN' && (
                    <button
                      type="button"
                      onClick={() => setRole('SUPERADMIN')}
                      className={`p-3 rounded-xl border text-left transition-all ${
                        role === 'SUPERADMIN'
                          ? 'border-violet-500 bg-violet-50/70 ring-2 ring-violet-500/20'
                          : 'border-slate-200 hover:border-slate-300 bg-white'
                      }`}
                    >
                      <Shield
                        className={`w-4 h-4 mb-1.5 ${
                          role === 'SUPERADMIN' ? 'text-violet-600' : 'text-slate-400'
                        }`}
                      />
                      <div className="text-xs font-semibold text-slate-800">Superadmin</div>
                      <div className="text-[10px] text-slate-500 leading-tight mt-0.5">
                        Lakehouse e endereços
                      </div>
                    </button>
                  )}
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
                  Senha Inicial
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={8}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Mínimo 8 caracteres"
                    className="w-full pl-10 pr-10 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/30 transition-colors"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 p-0.5"
                    title={showPassword ? 'Ocultar senha' : 'Mostrar senha'}
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={saving}
                className="w-full py-2.5 bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white rounded-xl text-sm font-semibold shadow-sm shadow-blue-600/20 flex items-center justify-center gap-2 transition-colors"
              >
                <UserPlus className="w-4 h-4" />
                {saving ? 'Cadastrando...' : 'Criar Usuário'}
              </button>
            </form>
          </div>
        </div>

        {/* Lista de Usuários */}
        <div className="lg:col-span-7 bg-white border border-slate-200/90 rounded-2xl shadow-sm overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="p-2 rounded-xl bg-blue-50 text-blue-600">
                <Users className="w-4 h-4" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-slate-800">Usuários Cadastrados</h3>
                <p className="text-[11px] text-slate-400">
                  {filteredUsers.length} de {users.length} contas exibidas
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Buscar usuário..."
                  className="pl-8 pr-3 py-1.5 bg-slate-50 border border-slate-200 rounded-xl text-xs w-44 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/30"
                />
              </div>

              <div className="inline-flex rounded-xl bg-slate-100 p-0.5 text-[11px] font-medium">
                {(
                  [
                    { id: 'ALL', label: 'Todos' },
                    { id: 'SUPERADMIN', label: 'Superadmin' },
                    { id: 'ADMIN', label: 'Admin' },
                    { id: 'VIEWER', label: 'Visualizador' },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setRoleFilter(tab.id)}
                    className={`px-2.5 py-1 rounded-lg transition-colors ${
                      roleFilter === tab.id
                        ? 'bg-white text-slate-800 shadow-sm font-semibold'
                        : 'text-slate-500 hover:text-slate-700'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50/80 text-slate-500 uppercase tracking-wider border-b border-slate-200/80">
                <tr>
                  <th className="px-5 py-3 font-semibold">Usuário</th>
                  <th className="px-5 py-3 font-semibold">Perfil</th>
                  <th className="px-5 py-3 font-semibold">Status</th>
                  <th className="px-5 py-3 font-semibold">Criado em</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading ? (
                  <tr>
                    <td colSpan={4} className="px-5 py-10 text-center text-slate-400">
                      Carregando usuários...
                    </td>
                  </tr>
                ) : filteredUsers.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-5 py-10 text-center text-slate-400">
                      Nenhum usuário encontrado para os filtros aplicados.
                    </td>
                  </tr>
                ) : (
                  filteredUsers.map((u) => {
                    const isSuper = u.role === 'SUPERADMIN';
                    const isAdmin = u.role === 'ADMIN';
                    return (
                      <tr key={u.user_id} className="hover:bg-slate-50/80 transition-colors">
                        <td className="px-5 py-3.5">
                          <div className="flex items-center gap-3">
                            <div
                              className={`w-9 h-9 rounded-xl flex items-center justify-center text-xs font-bold shrink-0 ${
                                isSuper
                                  ? 'bg-violet-100 text-violet-700 border border-violet-200/80'
                                  : isAdmin
                                  ? 'bg-blue-100 text-blue-700 border border-blue-200/80'
                                  : 'bg-emerald-100 text-emerald-700 border border-emerald-200/80'
                              }`}
                            >
                              {getInitials(u.full_name, u.username)}
                            </div>
                            <div className="min-w-0">
                              <div className="font-semibold text-slate-800 truncate">
                                {u.full_name}
                              </div>
                              <div className="text-[11px] font-mono text-slate-400 truncate">
                                @{u.username}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="px-5 py-3.5">
                          <span
                            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold ${
                              isSuper
                                ? 'bg-violet-50 text-violet-700 border border-violet-200'
                                : isAdmin
                                ? 'bg-blue-50 text-blue-700 border border-blue-200'
                                : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                            }`}
                          >
                            <Shield className="w-3 h-3" />
                            {isSuper ? 'Superadmin' : isAdmin ? 'Administrador' : 'Visualizador'}
                          </span>
                        </td>
                        <td className="px-5 py-3.5">
                          <div className="flex items-center gap-2">
                            <span
                              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium ${
                                u.active
                                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-200/80'
                                  : 'bg-slate-100 text-slate-500 border border-slate-200'
                              }`}
                            >
                              <span
                                className={`w-1.5 h-1.5 rounded-full ${
                                  u.active ? 'bg-emerald-500' : 'bg-slate-400'
                                }`}
                              />
                              {u.active ? 'Ativo' : 'Inativo'}
                            </span>
                            {(currentUserRole === 'SUPERADMIN' || u.role !== 'SUPERADMIN') && (
                              <button
                                type="button"
                                onClick={async () => {
                                  setFeedback(null);
                                  try {
                                    await updateUserAccess(u.user_id, { active: !u.active });
                                    loadUsers();
                                  } catch {
                                    setFeedback({
                                      type: 'err',
                                      text: 'Não foi possível alterar o status da conta.',
                                    });
                                  }
                                }}
                                className="text-[11px] font-medium text-slate-500 hover:text-blue-600 underline"
                              >
                                {u.active ? 'Desativar' : 'Reativar'}
                              </button>
                            )}
                          </div>
                        </td>
                        <td className="px-5 py-3.5 text-slate-500 whitespace-nowrap">
                          <span className="inline-flex items-center gap-1.5">
                            <Calendar className="w-3.5 h-3.5 text-slate-400" />
                            {formatDatePtBr(u.created_at)}
                          </span>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
};
