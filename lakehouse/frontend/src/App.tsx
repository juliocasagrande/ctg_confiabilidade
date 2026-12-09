import React, { Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react';
import {
  BarChart3,
  Database,
  Download,
  FileBarChart2,
  FileSpreadsheet,
  HeartPulse,
  LayoutDashboard,
  Loader2,
  Menu,
  Pencil,
  Plus,
  Radio,
  SlidersHorizontal,
  Trash2,
  TrendingUp,
} from 'lucide-react';
import { AssetTree } from './components/AssetTree';
import { CtgSidebar } from './components/CtgSidebar';
import type { EditableMacroNode } from './components/EditNodeModal';
import { LoginPage } from './components/LoginPage';
import { MetricCard } from './components/MetricCard';
import { RadialMenu, RadialMenuItem, RadialMenuState } from './components/RadialMenu';
import { SplashScreen } from './components/SplashScreen';
import { SupervisoryOverview } from './components/SupervisoryOverview';
import { TelemetryChart } from './components/TelemetryChart';
import { useCtgTheme } from './hooks/useCtgTheme';
import {
  getSubpagePath,
  LAKEHOUSE_SUBPAGES,
  resolveInitialTab,
  resolveTabFromPathname,
} from './utils/lakehouseRoutes';

// Code-splitting (FinOps/Performance): painéis pesados e modais carregados sob demanda
const AdminUsersPanel = lazy(() =>
  import('./components/AdminUsersPanel').then((m) => ({ default: m.AdminUsersPanel }))
);
const CreateNodeModal = lazy(() =>
  import('./components/CreateNodeModal').then((m) => ({ default: m.CreateNodeModal }))
);
const EditNodeModal = lazy(() =>
  import('./components/EditNodeModal').then((m) => ({ default: m.EditNodeModal }))
);
const ExportModal = lazy(() =>
  import('./components/ExportModal').then((m) => ({ default: m.ExportModal }))
);
const LakehouseReadApiPanel = lazy(() =>
  import('./components/LakehouseReadApiPanel').then((module) => ({ default: module.LakehouseReadApiPanel }))
);
const LakehousePanel = lazy(() =>
  import('./components/LakehousePanel').then((m) => ({ default: m.LakehousePanel }))
);
const PointHealthPanel = lazy(() =>
  import('./components/PointHealthPanel').then((m) => ({ default: m.PointHealthPanel }))
);
const StaticAnalysisPanel = lazy(() =>
  import('./components/StaticAnalysisPanel').then((m) => ({ default: m.StaticAnalysisPanel }))
);
const TagConfigModal = lazy(() =>
  import('./components/TagConfigModal').then((m) => ({ default: m.TagConfigModal }))
);
import {
  createTelemetryStream,
  deleteMacroNode,
  deleteTagById,
  fetchAssetTree,
  fetchCtgHostSession,
  fetchCtgUserPhoto,
  fetchMe,
  fetchTags,
  fetchTelemetryHistory,
  IS_CTG_HOSTED_BUILD,
  logout,
  logoutCtgHostSession,
  MacroNodeLevel,
  moveMacroNode,
  moveTagToNode,
  setStoredToken,
  updateTagConfig,
} from './services/api';
import {
  AggregationMode,
  AssetTreeRow,
  AuthUser,
  CtgHostSession,
  LiveTelemetryEvent,
  SupervisoryTab,
  TagCatalogItem,
  TelemetryPoint,
  TreeNodeSelection,
} from './types/industrial';
import { getDescendantEnterpriseIds } from './utils/assetHierarchy';

export function App() {
  const { theme, toggleTheme } = useCtgTheme();
  const [splashDone, setSplashDone] = useState(() => IS_CTG_HOSTED_BUILD);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [hostSession, setHostSession] = useState<CtgHostSession | null>(null);
  const [userPhotoUrl, setUserPhotoUrl] = useState<string | null>(null);
  const [authChecking, setAuthChecking] = useState(true);
  const [activeTab, setActiveTab] = useState<SupervisoryTab>(() =>
    resolveInitialTab(IS_CTG_HOSTED_BUILD)
  );
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);

  const [assetRows, setAssetRows] = useState<AssetTreeRow[]>([]);
  const [selection, setSelection] = useState<TreeNodeSelection>({ kind: 'ALL' });
  const [tags, setTags] = useState<TagCatalogItem[]>([]);
  const [plottedTagIds, setPlottedTagIds] = useState<string[]>([]);
  const [secondaryAxisMap, setSecondaryAxisMap] = useState<Record<string, boolean>>({});
  const [editingTag, setEditingTag] = useState<TagCatalogItem | null>(null);
  const [editingMacroNode, setEditingMacroNode] = useState<EditableMacroNode | null>(null);
  const [radialMenu, setRadialMenu] = useState<RadialMenuState | null>(null);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [exportModalFormat, setExportModalFormat] = useState<'CSV' | 'JSON' | null>(null);
  const [seriesByTag, setSeriesByTag] = useState<Record<string, TelemetryPoint[]>>({});
  const [sseConnected, setSseConnected] = useState(false);
  const [visibleLimit, setVisibleLimit] = useState(6);

  // Verifica sessão ativa (CTG SSO hospedado ou Bearer/Cookie local) ao iniciar
  useEffect(() => {
    let active = true;
    Promise.allSettled([fetchMe(), fetchCtgHostSession()])
      .then(async ([meResult, hostResult]) => {
        if (!active) return;
        const ctgHost = hostResult.status === 'fulfilled' ? hostResult.value : null;
        if (ctgHost) {
          setHostSession(ctgHost);
          setSplashDone(true);
          if (ctgHost.photoUrl) {
            fetchCtgUserPhoto(ctgHost.photoUrl).then((url) => {
              if (active && url) setUserPhotoUrl(url);
            });
          }
        }
        if (meResult.status === 'fulfilled') {
          setUser(meResult.value);
        } else {
          setStoredToken(null);
          setUser(null);
          if (IS_CTG_HOSTED_BUILD) {
            const returnTo = `${window.location.pathname}${window.location.search}`;
            window.location.replace(`/login.html?returnTo=${encodeURIComponent(returnTo)}`);
          }
        }
      })
      .finally(() => {
        if (active) setAuthChecking(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const isHostedInCtg = IS_CTG_HOSTED_BUILD || Boolean(hostSession);

  // Sincroniza título do documento e histórico de URL ao alternar subpáginas
  const navigateToTab = useCallback(
    (nextTab: SupervisoryTab) => {
      setActiveTab(nextTab);
      const nextUrl = getSubpagePath(nextTab, isHostedInCtg);
      if (isHostedInCtg) {
        if (window.location.pathname !== nextUrl) {
          window.history.pushState({ tab: nextTab }, '', nextUrl);
        }
      } else if (window.location.hash !== nextUrl) {
        window.history.replaceState({ tab: nextTab }, '', nextUrl);
      }
    },
    [isHostedInCtg]
  );

  useEffect(() => {
    const meta = LAKEHOUSE_SUBPAGES[activeTab];
    document.title = `${meta.title} — CTG Brasil`;
  }, [activeTab]);

  useEffect(() => {
    const onPopState = () => {
      setActiveTab(resolveTabFromPathname(window.location.pathname));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const clearSessionState = useCallback(() => {
    setStoredToken(null);
    setUser(null);
    setActiveTab('SUPERVISION');
    if (IS_CTG_HOSTED_BUILD) {
      const returnTo = `${window.location.pathname}${window.location.search}`;
      window.location.replace(`/login.html?returnTo=${encodeURIComponent(returnTo)}`);
    }
  }, []);

  const handleLogout = useCallback(() => {
    if (isHostedInCtg) {
      void logoutCtgHostSession();
      return;
    }
    void logout().finally(() => {
      clearSessionState();
    });
  }, [clearSessionState, isHostedInCtg]);

  useEffect(() => {
    const onUnauthorized = () => clearSessionState();
    window.addEventListener('lakehouse:unauthorized', onUnauthorized);
    return () => window.removeEventListener('lakehouse:unauthorized', onUnauthorized);
  }, [clearSessionState]);

  const loadCatalog = useCallback(() => {
    if (!user) return;
    fetchAssetTree()
      .then(setAssetRows)
      .catch((err) => console.error('Erro ao carregar árvore ISA-95:', err));

    fetchTags()
      .then((loaded) => {
        setTags(loaded);
        if (loaded.length > 0) {
          setPlottedTagIds((prev) => (prev.length > 0 ? prev : [loaded[0].tag_id]));
        }
      })
      .catch((err) => console.error('Erro ao carregar tags:', err));
  }, [user]);

  useEffect(() => {
    if (user) {
      loadCatalog();
    }
  }, [user, loadCatalog]);

  useEffect(() => {
    const onCatalogUpdated = () => loadCatalog();
    window.addEventListener('lakehouse:catalog-updated', onCatalogUpdated);
    return () => window.removeEventListener('lakehouse:catalog-updated', onCatalogUpdated);
  }, [loadCatalog]);

  // Filtra tags visíveis conforme o nó selecionado na árvore ISA-95
  const visibleTags = useMemo(() => {
    if (selection.kind === 'ALL') return tags;
    if (selection.kind === 'TAG') {
      return tags.filter((t) => t.tag_id === selection.id);
    }
    if (selection.kind === 'EQUIPMENT') {
      return tags.filter((t) => t.equipment_id === selection.id);
    }

    const enterpriseIds =
      selection.kind === 'ENTERPRISE'
        ? getDescendantEnterpriseIds(assetRows, selection.id)
        : null;

    const matchingEquipmentIds = new Set(
      assetRows
        .filter((r) => {
          if (selection.kind === 'ENTERPRISE') return enterpriseIds!.has(r.enterprise_id);
          if (selection.kind === 'PLANT') return r.plant_id === selection.id;
          if (selection.kind === 'UNIT') return r.unit_id === selection.id;
          return false;
        })
        .map((r) => r.equipment_id)
        .filter((id): id is string => Boolean(id))
    );

    return tags.filter((t) => matchingEquipmentIds.has(t.equipment_id));
  }, [tags, assetRows, selection]);

  const handleTreeSelect = (next: TreeNodeSelection) => {
    setSelection(next);
    setVisibleLimit(6);
    if (next.kind === 'TAG') {
      setPlottedTagIds([next.id]);
    }
  };

  const handleAddPlotTag = (tagId: string) => {
    setPlottedTagIds((prev) => {
      if (prev.includes(tagId)) return prev;
      return [...prev.slice(-4), tagId];
    });
  };

  const handleRemovePlotTag = (tagId: string) => {
    setPlottedTagIds((prev) => prev.filter((id) => id !== tagId));
  };

  const handleToggleSecondaryAxis = (tagId: string) => {
    setSecondaryAxisMap((prev) => ({
      ...prev,
      [tagId]: !prev[tagId],
    }));
  };

  // Carrega histórico Parquet via DuckDB para todas as tags plotadas (preservando lacunas e qualidade)
  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    for (const tagId of plottedTagIds) {
      if (seriesByTag[tagId] && seriesByTag[tagId].length > 5) continue;
      fetchTelemetryHistory(tagId, 60)
        .then((history) => {
          if (cancelled) return;
          setSeriesByTag((prev) => ({
            ...prev,
            [tagId]: history.map((pt) => ({
              event_time_utc: pt.event_time_utc,
              value:
                pt.value === null || pt.value === undefined || Number.isNaN(Number(pt.value))
                  ? null
                  : Number(pt.value),
              quality_code: pt.quality_code,
            })),
          }));
        })
        .catch((err) => console.error('Erro ao carregar histórico DuckDB:', err));
    }
    return () => {
      cancelled = true;
    };
  }, [user, plottedTagIds]);

  // Assina fluxo em tempo real SSE após login
  useEffect(() => {
    if (!user) return;
    const source = createTelemetryStream((rows) => {
      setSseConnected(true);
      const events = rows as LiveTelemetryEvent[];
      if (events.length === 0) return;
      const eventMap = new Map<string, LiveTelemetryEvent>();
      for (const ev of events) {
        eventMap.set(ev.tag_id, ev);
      }

      setTags((prevTags) => {
        let changed = false;
        const nextTags = prevTags.map((tag) => {
          const match = eventMap.get(tag.tag_id);
          if (!match) return tag;
          const existingQuality =
            tag.quality_code !== null && tag.quality_code !== undefined
              ? Number(tag.quality_code)
              : 192;
          // Preserva timestamp congelado de pontos Bad (0) ou Stale (68)
          if (existingQuality === 0 || existingQuality === 68) {
            return tag;
          }
          if (
            tag.latest_value === match.value &&
            tag.latest_timestamp === match.event_time_utc &&
            tag.quality_code === match.quality_code
          ) {
            return tag;
          }
          changed = true;
          return {
            ...tag,
            latest_value: match.value,
            latest_timestamp: match.event_time_utc,
            quality_code: match.quality_code,
          };
        });
        return changed ? nextTags : prevTags;
      });

      setSeriesByTag((prevSeries) => {
        let changed = false;
        const next = { ...prevSeries };
        for (const ev of events) {
          const existing = next[ev.tag_id] || [];
          const last = existing[existing.length - 1];
          if (last && last.event_time_utc === ev.event_time_utc) continue;
          changed = true;
          const isBadQuality = ev.quality_code !== undefined && ev.quality_code !== 192;
          next[ev.tag_id] = [
            ...existing.slice(-59),
            {
              event_time_utc: ev.event_time_utc,
              value: isBadQuality ? null : Number(ev.value),
              quality_code: ev.quality_code,
            },
          ];
        }
        return changed ? next : prevSeries;
      });
    });

    source.onerror = () => setSseConnected(false);

    return () => {
      source.close();
    };
  }, [user]);

  const plottedTags = useMemo(() => {
    const plottedSet = new Set(plottedTagIds);
    return tags.filter((t) => plottedSet.has(t.tag_id));
  }, [tags, plottedTagIds]);

  const handleTagSaved = (updated: TagCatalogItem) => {
    setTags((prev) => prev.map((t) => (t.tag_id === updated.tag_id ? { ...t, ...updated } : t)));
  };

  const handleChangeAggregationMode = (tagId: string, mode: AggregationMode) => {
    setTags((prev) =>
      prev.map((t) => (t.tag_id === tagId ? { ...t, aggregation_mode: mode } : t))
    );
    if (user && (user.role === 'ADMIN' || user.role === 'SUPERADMIN')) {
      updateTagConfig(tagId, { aggregation_mode: mode }).catch(() => {
        // Atualização local mantida mesmo se a persistência falhar
      });
    }
  };

  const canAccessPointHealth = Boolean(
    user &&
      (user.ctg_admin ||
        !user.managed_externally ||
        user.permissions?.includes('GERAL:SAUDE_PI_MDM') ||
        user.permissions?.includes('GERAL:GERENCIAR_CATALOGO') ||
        user.permissions?.includes('LAKEHOUSE_DADOS:ADMINISTRAR_LAKEHOUSE'))
  );
  const canManageCatalog = Boolean(
    user &&
      (user.role === 'ADMIN' ||
        user.role === 'SUPERADMIN' ||
        user.permissions?.includes('GERAL:GERENCIAR_CATALOGO'))
  );
  const canAccessDataPlatform = Boolean(
    user &&
      (user.role === 'SUPERADMIN' ||
        user.permissions?.includes('LAKEHOUSE_DADOS:VISUALIZAR') ||
        user.permissions?.includes('LAKEHOUSE_DADOS:ADMINISTRAR_LAKEHOUSE'))
  );
  const canAccessReadApi = isHostedInCtg && canAccessDataPlatform;
  const canManageLocalUsers = Boolean(
    user && !user.managed_externally && !isHostedInCtg && canManageCatalog
  );

  // Redireciona automaticamente caso o usuário acesse subpágina sem permissão
  useEffect(() => {
    if (!user) return;
    if (activeTab === 'POINT_HEALTH' && !canAccessPointHealth) {
      navigateToTab('SUPERVISION');
    } else if (activeTab === 'LAKEHOUSE' && !canAccessDataPlatform) {
      navigateToTab('SUPERVISION');
    } else if (activeTab === 'API_READ' && !canAccessReadApi) {
      navigateToTab('SUPERVISION');
    } else if (activeTab === 'USERS' && !canManageLocalUsers) {
      navigateToTab('SUPERVISION');
    }
  }, [user, activeTab, canAccessPointHealth, canAccessDataPlatform, canAccessReadApi, canManageLocalUsers, navigateToTab]);

  if (!splashDone) {
    return <SplashScreen onReady={() => setSplashDone(true)} />;
  }

  if (authChecking) {
    return (
      <div
        className="min-h-screen flex items-center justify-center text-sm"
        style={{
          background: 'var(--color-background)',
          color: 'var(--color-on-surface-variant)',
        }}
      >
        Validando sessão do supervisório...
      </div>
    );
  }

  if (!user) {
    if (IS_CTG_HOSTED_BUILD) {
      return (
        <div
          className="min-h-screen flex items-center justify-center text-sm"
          style={{
            background: 'var(--color-background)',
            color: 'var(--color-on-surface-variant)',
          }}
        >
          Redirecionando para autenticação CTG...
        </div>
      );
    }
    return <LoginPage onSuccess={setUser} />;
  }

  const isAdmin = canManageCatalog;
  const isSuperAdmin = canAccessDataPlatform;
  const showTree = activeTab !== 'USERS' && activeTab !== 'LAKEHOUSE' && activeTab !== 'API_READ';
  const currentSubpage = LAKEHOUSE_SUBPAGES[activeTab];

  const handleMoveTag = async (tagId: string, targetLevel: MacroNodeLevel, targetId: string) => {
    try {
      await moveTagToNode(tagId, targetLevel, targetId);
      await loadCatalog();
    } catch {
      // ignore invalid move
    }
  };

  const handleMoveMacroNode = async (
    sourceLevel: 'PLANT' | 'UNIT' | 'EQUIPMENT',
    sourceId: string,
    targetLevel: MacroNodeLevel,
    targetId: string
  ) => {
    try {
      await moveMacroNode({
        source_level: sourceLevel,
        source_id: sourceId,
        target_level: targetLevel,
        target_id: targetId,
      });
      await loadCatalog();
    } catch {
      // ignore invalid move
    }
  };

  const handleWorkspaceMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 2) return;
    e.preventDefault();

    const targetEl = e.target as HTMLElement | null;
    const radialEl = targetEl?.closest('[data-radial-type]') as HTMLElement | null;
    const radialType = radialEl?.dataset.radialType;

    if (radialType === 'TAG' && radialEl?.dataset.radialId) {
      const tagId = radialEl.dataset.radialId;
      const tagObj = tags.find((t) => t.tag_id === tagId);
      const label = radialEl.dataset.radialLabel || tagObj?.description || tagId;

      const items: RadialMenuItem[] = [
        {
          id: 'plot',
          label: 'Adicionar ao Gráfico',
          shortLabel: 'Plotar',
          icon: TrendingUp,
          tone: 'primary',
          onSelect: () => handleAddPlotTag(tagId),
        },
        {
          id: 'supervision',
          label: 'Ir para Supervisão',
          shortLabel: 'Supervisão',
          icon: LayoutDashboard,
          onSelect: () => {
            navigateToTab('SUPERVISION');
            setPlottedTagIds([tagId]);
          },
        },
        ...(canAccessPointHealth
          ? [
              {
                id: 'health',
                label: 'Saúde do Ponto (PI/MDM)',
                shortLabel: 'Saúde',
                icon: HeartPulse,
                onSelect: () => {
                  if (tagObj) {
                    setSelection({
                      kind: 'TAG',
                      id: tagObj.tag_id,
                      equipmentId: tagObj.equipment_id,
                      label: tagObj.description,
                    });
                  }
                  navigateToTab('POINT_HEALTH');
                },
              },
            ]
          : []),
        {
          id: 'static',
          label: 'Análise Estática',
          shortLabel: 'Estática',
          icon: BarChart3,
          onSelect: () => {
            handleAddPlotTag(tagId);
            navigateToTab('STATIC_ANALYSIS');
          },
        },
        {
          id: 'csv',
          label: 'Exportar CSV',
          shortLabel: 'CSV',
          icon: FileSpreadsheet,
          tone: 'success',
          onSelect: () => {
            setPlottedTagIds((prev) => (prev.includes(tagId) ? prev : [...prev, tagId]));
            setExportModalFormat('CSV');
          },
        },
        {
          id: 'json',
          label: 'Exportar JSON',
          shortLabel: 'JSON',
          icon: Download,
          onSelect: () => {
            setPlottedTagIds((prev) => (prev.includes(tagId) ? prev : [...prev, tagId]));
            setExportModalFormat('JSON');
          },
        },
      ];

      if (isAdmin && tagObj) {
        items.push(
          {
            id: 'calibrate',
            label: 'Calibrar / Endereço',
            shortLabel: 'Calibrar',
            icon: SlidersHorizontal,
            onSelect: () => setEditingTag(tagObj),
          },
          {
            id: 'delete-tag',
            label: 'Excluir Ponto',
            shortLabel: 'Excluir',
            icon: Trash2,
            tone: 'danger',
            onSelect: async () => {
              if (window.confirm(`Excluir o ponto "${label}"?`)) {
                await deleteTagById(tagId);
                await loadCatalog();
              }
            },
          }
        );
      }

      setRadialMenu({
        x: e.clientX,
        y: e.clientY,
        contextTitle: label,
        contextSubtitle: tagId,
        items,
      });
      return;
    }

    if (radialType === 'NODE' && radialEl?.dataset.radialId && radialEl?.dataset.radialLevel) {
      const level = radialEl.dataset.radialLevel as MacroNodeLevel;
      const nodeId = radialEl.dataset.radialId;
      const label = radialEl.dataset.radialLabel || nodeId;

      const items: RadialMenuItem[] = [
        {
          id: 'select-node',
          label: 'Filtrar Ativo',
          shortLabel: 'Filtrar',
          icon: TrendingUp,
          tone: 'primary',
          onSelect: () =>
            handleTreeSelect({ kind: level, id: nodeId, label } as TreeNodeSelection),
        },
        {
          id: 'csv',
          label: 'Exportar CSV',
          shortLabel: 'CSV',
          icon: FileSpreadsheet,
          tone: 'success',
          onSelect: () => setExportModalFormat('CSV'),
        },
        {
          id: 'json',
          label: 'Exportar JSON',
          shortLabel: 'JSON',
          icon: Download,
          onSelect: () => setExportModalFormat('JSON'),
        },
        {
          id: 'static',
          label: 'Análise Estática',
          shortLabel: 'Estática',
          icon: BarChart3,
          onSelect: () => navigateToTab('STATIC_ANALYSIS'),
        },
      ];

      if (isAdmin) {
        items.push(
          {
            id: 'new-node',
            label: 'Novo Ponto / Ativo',
            shortLabel: 'Novo',
            icon: Plus,
            onSelect: () => setShowCreateModal(true),
          },
          {
            id: 'edit-node',
            label: 'Editar Nó',
            shortLabel: 'Editar',
            icon: Pencil,
            onSelect: () => setEditingMacroNode({ level, id: nodeId, name: label }),
          },
          {
            id: 'delete-node',
            label: 'Excluir Nó',
            shortLabel: 'Excluir',
            icon: Trash2,
            tone: 'danger',
            onSelect: async () => {
              if (window.confirm(`Excluir "${label}" e todos os itens vinculados?`)) {
                await deleteMacroNode(level, nodeId);
                await loadCatalog();
              }
            },
          }
        );
      }

      setRadialMenu({
        x: e.clientX,
        y: e.clientY,
        contextTitle: label,
        contextSubtitle: level,
        items,
      });
      return;
    }

    const generalItems: RadialMenuItem[] = [
      {
        id: 'supervision',
        label: 'Supervisão',
        shortLabel: 'Supervisão',
        icon: LayoutDashboard,
        tone: 'primary',
        onSelect: () => navigateToTab('SUPERVISION'),
      },
      {
        id: 'static',
        label: 'Análise Estática & Relatórios',
        shortLabel: 'Estática/PDF',
        icon: FileBarChart2,
        onSelect: () => navigateToTab('STATIC_ANALYSIS'),
      },
      {
        id: 'csv',
        label: 'Exportar CSV',
        shortLabel: 'CSV',
        icon: FileSpreadsheet,
        tone: 'success',
        onSelect: () => setExportModalFormat('CSV'),
      },
      {
        id: 'json',
        label: 'Exportar JSON',
        shortLabel: 'JSON',
        icon: Download,
        onSelect: () => setExportModalFormat('JSON'),
      },
    ];

    if (isAdmin) {
      generalItems.push({
        id: 'new',
        label: 'Novo Ponto / Ativo',
        shortLabel: 'Novo',
        icon: Plus,
        onSelect: () => setShowCreateModal(true),
      });
    }

    setRadialMenu({
      x: e.clientX,
      y: e.clientY,
      contextTitle: 'Menu Rápido',
      contextSubtitle: 'CTG Brasil',
      items: generalItems,
    });
  };

  return (
    <div
      onMouseDown={handleWorkspaceMouseDown}
      onContextMenu={(e) => e.preventDefault()}
      className="ctg-app-shell ctg-lakehouse-workspace"
    >
      <CtgSidebar
        user={user}
        hostSession={hostSession}
        activeTab={activeTab}
        onChangeTab={navigateToTab}
        onLogout={handleLogout}
        sseConnected={sseConnected}
        theme={theme}
        onToggleTheme={toggleTheme}
        mobileOpen={mobileSidebarOpen}
        onCloseMobile={() => setMobileSidebarOpen(false)}
        canAccessPointHealth={canAccessPointHealth}
        canAccessDataPlatform={canAccessDataPlatform}
        canManageLocalUsers={canManageLocalUsers}
        userPhotoUrl={userPhotoUrl}
      />

      <div className="ctg-main-shell">
        <header className="ctg-page-header print:hidden">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              className="ctg-mobile-menu-btn"
              onClick={() => setMobileSidebarOpen((open) => !open)}
              aria-label="Abrir menu"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div className="ctg-page-heading">
              <span className="ctg-page-eyebrow">{currentSubpage.eyebrow}</span>
              <div className="ctg-page-title-row">
                <h1>{currentSubpage.title}</h1>
                {selection.kind !== 'ALL' && showTree && (
                  <span className="ctg-header-pill">{selection.label}</span>
                )}
              </div>
            </div>
          </div>

          <div className="ctg-page-header-actions">
            <nav className="hidden xl:flex items-center gap-1.5" aria-label="Subpáginas do Lakehouse">
              <a
                href={getSubpagePath('SUPERVISION', isHostedInCtg)}
                onClick={(e) => {
                  e.preventDefault();
                  navigateToTab('SUPERVISION');
                }}
                className={`ctg-header-btn ${activeTab === 'SUPERVISION' ? 'is-active' : ''}`}
              >
                <LayoutDashboard className="w-3.5 h-3.5" />
                <span>Supervisão</span>
              </a>
              {canAccessPointHealth && (
                <a
                  href={getSubpagePath('POINT_HEALTH', isHostedInCtg)}
                  onClick={(e) => {
                    e.preventDefault();
                    navigateToTab('POINT_HEALTH');
                  }}
                  className={`ctg-header-btn ${activeTab === 'POINT_HEALTH' ? 'is-active' : ''}`}
                >
                  <HeartPulse className="w-3.5 h-3.5" />
                  <span>Saúde PI</span>
                </a>
              )}
              <a
                href={getSubpagePath('STATIC_ANALYSIS', isHostedInCtg)}
                onClick={(e) => {
                  e.preventDefault();
                  navigateToTab('STATIC_ANALYSIS');
                }}
                className={`ctg-header-btn ${activeTab === 'STATIC_ANALYSIS' ? 'is-active' : ''}`}
              >
                <BarChart3 className="w-3.5 h-3.5" />
                <span>Análise Estática</span>
              </a>
              {canAccessDataPlatform && (
                <a
                  href={getSubpagePath('LAKEHOUSE', isHostedInCtg)}
                  onClick={(e) => {
                    e.preventDefault();
                    navigateToTab('LAKEHOUSE');
                  }}
                  className={`ctg-header-btn ${activeTab === 'LAKEHOUSE' ? 'is-active' : ''}`}
                >
                  <Database className="w-3.5 h-3.5" />
                  <span>Dados &amp; MLOps</span>
                </a>
              )}
              {canAccessReadApi && (
                <a
                  href={getSubpagePath('API_READ', isHostedInCtg)}
                  onClick={(event) => {
                    event.preventDefault();
                    navigateToTab('API_READ');
                  }}
                  aria-current={activeTab === 'API_READ' ? 'page' : undefined}
                  className={`ctg-header-btn ${activeTab === 'API_READ' ? 'is-active' : ''}`}
                >
                  <Database className="w-3.5 h-3.5" />
                  <span>API de leitura</span>
                </a>
              )}
            </nav>

            <span
              className={`ctg-header-pill ${sseConnected ? 'is-live' : 'is-warn'}`}
              title="Conexão de telemetria em tempo real (SSE)"
            >
              <Radio className={`w-3 h-3 ${sseConnected ? 'animate-pulse' : ''}`} />
              <span>{sseConnected ? 'Tempo Real' : 'Reconectando...'}</span>
            </span>
          </div>
        </header>

        <div className="flex flex-1 min-h-0 overflow-hidden">
          {showTree && (
            <div className="ctg-asset-tree-wrap print:hidden flex">
              <AssetTree
                rows={assetRows}
                tags={tags}
                selection={selection}
                isAdmin={isAdmin}
                highlightHealth={activeTab === 'POINT_HEALTH'}
                onSelect={handleTreeSelect}
                onOpenCreateModal={() => setShowCreateModal(true)}
                onEditMacroNode={setEditingMacroNode}
                onMoveTag={handleMoveTag}
                onMoveMacroNode={handleMoveMacroNode}
              />
            </div>
          )}

          <main className="flex-1 overflow-y-auto p-6 space-y-6 print:p-0 print:overflow-visible">
          {activeTab === 'SUPERVISION' && (
            <>
              <section>
                <div className="flex items-center justify-between mb-3">
                  <h2 className="text-sm font-bold uppercase tracking-wider text-slate-600">
                    Supervisão em Tempo Real
                    {selection.kind !== 'ALL' && (
                      <span className="ml-2 text-xs font-medium normal-case text-blue-600">
                        · {selection.label}
                      </span>
                    )}
                  </h2>
                  <span className="text-xs text-slate-400">
                    Clique em um cartão ou arraste pontos da árvore para o gráfico
                  </span>
                </div>

                {selection.kind === 'ALL' ? (
                  <SupervisoryOverview
                    assetRows={assetRows}
                    tags={tags}
                    plottedTagIds={plottedTagIds}
                    isAdmin={isAdmin}
                    onSelectNode={handleTreeSelect}
                    onPlotTag={(tagId) => setPlottedTagIds([tagId])}
                    onConfigureTag={setEditingTag}
                    onOpenPointHealth={canAccessPointHealth ? () => navigateToTab('POINT_HEALTH') : undefined}
                  />
                ) : visibleTags.length === 0 ? (
                  <div className="bg-white border border-dashed border-slate-300 rounded-2xl p-8 text-center text-sm text-slate-500">
                    Nenhum ponto cadastrado neste nó ainda.
                  </div>
                ) : (
                  <div className="space-y-4">
                    <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                      {visibleTags.slice(0, visibleLimit).map((tag) => (
                        <MetricCard
                          key={tag.tag_id}
                          tag={tag}
                          selected={plottedTagIds.includes(tag.tag_id)}
                          isAdmin={isAdmin}
                          onSelect={() => setPlottedTagIds([tag.tag_id])}
                          onConfigure={() => setEditingTag(tag)}
                        />
                      ))}
                    </div>
                    {(visibleTags.length > visibleLimit || (visibleLimit > 6 && visibleTags.length > 6)) && (
                      <div className="flex items-center justify-center gap-3 pt-1">
                        {visibleTags.length > visibleLimit && (
                          <>
                            <button
                              type="button"
                              onClick={() => setVisibleLimit((n) => n + 24)}
                              className="px-4 py-2 rounded-xl bg-white border border-slate-200 hover:border-blue-400 text-xs font-semibold text-slate-700 shadow-sm"
                            >
                              Carregar mais 24 ({visibleLimit} de {visibleTags.length})
                            </button>
                            <button
                              type="button"
                              onClick={() => setVisibleLimit(visibleTags.length)}
                              className="px-3 py-2 rounded-xl text-xs font-medium text-blue-600 hover:bg-blue-50"
                            >
                              Mostrar todos ({visibleTags.length})
                            </button>
                          </>
                        )}
                        {visibleLimit > 6 && visibleTags.length > 6 && (
                          <button
                            type="button"
                            onClick={() => setVisibleLimit(6)}
                            className="px-3 py-2 rounded-xl text-xs font-medium text-slate-500 hover:bg-slate-100"
                          >
                            Recolher para 6
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </section>

              <section>
                <TelemetryChart
                  tags={plottedTags}
                  seriesByTag={seriesByTag}
                  secondaryAxisMap={secondaryAxisMap}
                  onToggleSecondaryAxis={handleToggleSecondaryAxis}
                  onDropTag={handleAddPlotTag}
                  onRemoveTag={handleRemovePlotTag}
                  onRequestExport={(fmt) => setExportModalFormat(fmt)}
                  onChangeAggregationMode={handleChangeAggregationMode}
                />
              </section>
            </>
          )}

          {activeTab === 'POINT_HEALTH' && (
            <Suspense fallback={<div className="p-6 text-sm text-slate-500">Carregando diagnóstico de pontos...</div>}>
              <PointHealthPanel
                tags={tags}
                visibleTags={visibleTags}
                selection={selection}
                onSelectTagInTree={(tag) =>
                  handleTreeSelect({
                    kind: 'TAG',
                    id: tag.tag_id,
                    equipmentId: tag.equipment_id,
                    label: tag.description,
                  })
                }
                onChangeAggregationMode={handleChangeAggregationMode}
              />
            </Suspense>
          )}

          {activeTab === 'STATIC_ANALYSIS' && (
            <Suspense fallback={<div className="p-6 text-sm text-slate-500">Carregando análise estática...</div>}>
              <StaticAnalysisPanel
                tags={tags}
                assetRows={assetRows}
                selection={selection}
                user={user}
                plottedTagIds={plottedTagIds}
                onAddPlotTag={handleAddPlotTag}
                onRemovePlotTag={handleRemovePlotTag}
                secondaryAxisMap={secondaryAxisMap}
                onToggleSecondaryAxis={handleToggleSecondaryAxis}
                onRequestExport={(fmt) => setExportModalFormat(fmt)}
                onChangeAggregationMode={handleChangeAggregationMode}
              />
            </Suspense>
          )}

          {activeTab === 'LAKEHOUSE' && isSuperAdmin && (
            <Suspense fallback={<div className="p-6 text-sm text-slate-500">Carregando painel Lakehouse & MLOps...</div>}>
              <LakehousePanel />
            </Suspense>
          )}

          {activeTab === 'API_READ' && canAccessReadApi && (
            <Suspense fallback={<div className="p-6 text-sm text-slate-500">Carregando API de leitura...</div>}>
              <LakehouseReadApiPanel />
            </Suspense>
          )}

          {activeTab === 'USERS' && canManageLocalUsers && (
            <Suspense fallback={<div className="p-6 text-sm text-slate-500">Carregando gerenciamento de usuários...</div>}>
              <AdminUsersPanel currentUserRole={user.role} />
            </Suspense>
          )}
        </main>
        </div>
      </div>

      <Suspense fallback={null}>
        {editingTag && isAdmin && (
          <TagConfigModal
            tag={editingTag}
            onClose={() => setEditingTag(null)}
            onSaved={handleTagSaved}
          />
        )}

        {showCreateModal && isAdmin && (
          <CreateNodeModal
            assetRows={assetRows}
            initialSelection={selection}
            onClose={() => setShowCreateModal(false)}
            onCreated={loadCatalog}
          />
        )}

        {editingMacroNode && isAdmin && (
          <EditNodeModal
            node={editingMacroNode}
            onClose={() => setEditingMacroNode(null)}
            onSaved={loadCatalog}
          />
        )}

        {exportModalFormat && (
          <ExportModal
            initialFormat={exportModalFormat}
            assetRows={assetRows}
            tags={tags}
            defaultTagIds={plottedTagIds}
            seriesByTag={seriesByTag}
            onClose={() => setExportModalFormat(null)}
          />
        )}
      </Suspense>

      <RadialMenu menu={radialMenu} onClose={() => setRadialMenu(null)} />
    </div>
  );
}

export default App;
