import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Code2,
  Coins,
  Cpu,
  Database,
  Layers,
  Network,
  Pencil,
  Play,
  Plus,
  Power,
  Download,
  RefreshCw,
  Search,
  Server,
  Sliders,
  Trash2,
  Upload,
  Wifi,
} from 'lucide-react';
import { PipelineAnalysisPanel } from './PipelineAnalysisPanel';
import { SqlDbtStudio } from './SqlDbtStudio';
import {
  applyFinOpsTierPolicy,
  CatalogXlsxImportSummary,
  createEndpoint,
  createMedallionRule,
  deleteEndpoint,
  deleteFinOpsTier,
  deleteMedallionRule,
  exportCatalogXlsx,
  fetchAddressCatalog,
  fetchEndpoints,
  fetchFinOpsSummary,
  fetchMedallionRules,
  fetchMedallionSummary,
  fetchMLOpsOverview,
  importCatalogXlsx,
  renameCatalogNode,
  runMLBaselineEvaluation,
  testPiWebApiConnection,
  toggleCatalogScope,
  toggleEndpoint,
  triggerMedallionMaterialization,
  updateCatalogTagInline,
  updateMedallionRule,
  updateMLModelStage,
  upsertFinOpsTier,
} from '../services/api';
import {
  AcquisitionEndpoint,
  AddressCatalogEntry,
  EndpointProtocol,
  FinOpsSummary,
  MedallionLayerStats,
  MedallionRule,
  MedallionSummary,
  MLOpsOverview,
  PiConnectionTestResult,
} from '../types/industrial';

// Ramos retirados da visualização do Catálogo de Endereços.
const HIDDEN_CATALOG_PLANT_IDS = new Set([
  'SDP',
  'EEAA5A37-BCC4-426B-9D8D-DF40BE',
  'FEB5C2DF-3E8D-4E9E-A32B-1B39F8',
]);

type LakehouseSubTab = 'MEDALLION' | 'FINOPS' | 'MLOPS' | 'PIPELINE' | 'STUDIO' | 'RULES' | 'ENDPOINTS' | 'CATALOG';

function formatIsoShort(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function getTodayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

const LAYER_STYLES = {
  bronze: {
    title: 'Camada Bronze (Raw)',
    subtitle: 'Parquet ZSTD particionado pela ingestão',
    badge: 'bg-amber-50 text-amber-700 border-amber-200',
    accent: 'border-t-amber-500',
  },
  silver: {
    title: 'Camada Silver (WAP)',
    subtitle: 'Deduplicada, tipada e auditada',
    badge: 'bg-slate-100 text-slate-700 border-slate-300',
    accent: 'border-t-slate-500',
  },
  gold: {
    title: 'Camada Gold (KPIs)',
    subtitle: 'Agregações horárias prontas para BI',
    badge: 'bg-yellow-50 text-yellow-700 border-yellow-300',
    accent: 'border-t-yellow-500',
  },
} as const;

export const LakehousePanel: React.FC = () => {
  const [subTab, setSubTab] = useState<LakehouseSubTab>('MEDALLION');
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [summary, setSummary] = useState<MedallionSummary | null>(null);
  const [finops, setFinops] = useState<FinOpsSummary | null>(null);
  const [mlops, setMlops] = useState<MLOpsOverview | null>(null);
  const [runningBaseline, setRunningBaseline] = useState(false);
  const [piTestResult, setPiTestResult] = useState<PiConnectionTestResult | null>(null);
  const [testingPi, setTestingPi] = useState(false);
  const [piTestUrl, setPiTestUrl] = useState('');
  const [endpoints, setEndpoints] = useState<AcquisitionEndpoint[]>([]);
  const [catalog, setCatalog] = useState<AddressCatalogEntry[]>([]);
  const [catalogPlantFilter, setCatalogPlantFilter] = useState('');
  const [catalogUnitFilter, setCatalogUnitFilter] = useState('');
  const [catalogEquipFilter, setCatalogEquipFilter] = useState('');
  const [togglingScope, setTogglingScope] = useState(false);
  const [renamingNode, setRenamingNode] = useState<{
    scope: 'PLANT' | 'UNIT' | 'EQUIPMENT';
    id: string;
    name: string;
  } | null>(null);
  const [editingTagRow, setEditingTagRow] = useState<{ tagId: string; description: string } | null>(null);
  const [xlsxBusy, setXlsxBusy] = useState(false);
  const [xlsxSummary, setXlsxSummary] = useState<CatalogXlsxImportSummary | null>(null);
  const [tierFormOpen, setTierFormOpen] = useState(false);
  const [tierCode, setTierCode] = useState('');
  const [tierLabel, setTierLabel] = useState('');
  const [tierPolicy, setTierPolicy] = useState('DEADBAND_HYBRID');
  const [tierSamplingMs, setTierSamplingMs] = useState(5000);
  const [tierEnabled, setTierEnabled] = useState(true);
  const [tierDescription, setTierDescription] = useState('');
  const [tierApplyExisting, setTierApplyExisting] = useState(false);
  const [tierBusy, setTierBusy] = useState(false);
  const [rules, setRules] = useState<MedallionRule[]>([]);

  // Nova regra Silver / Gold
  const [ruleLayer, setRuleLayer] = useState<'SILVER' | 'GOLD'>('SILVER');
  const [ruleName, setRuleName] = useState('');
  const [rulePlantId, setRulePlantId] = useState('ALL');
  const [ruleDeduplicate, setRuleDeduplicate] = useState(true);
  const [ruleOnlyGood, setRuleOnlyGood] = useState(false);
  const [ruleMinQuality, setRuleMinQuality] = useState('80');
  const [ruleBucket, setRuleBucket] = useState<'15m' | 'hour' | 'day'>('hour');
  const [ruleAvg, setRuleAvg] = useState(true);
  const [ruleMinMax, setRuleMinMax] = useState(true);
  const [ruleStddev, setRuleStddev] = useState(true);
  const [savingRule, setSavingRule] = useState(false);

  const [partitionDate, setPartitionDate] = useState(getTodayIsoDate());
  const [materializing, setMaterializing] = useState(false);

  // Novo endpoint
  const [epId, setEpId] = useState('');
  const [epName, setEpName] = useState('');
  const [epProtocol, setEpProtocol] = useState<EndpointProtocol>('MODBUS_TCP');
  const [epHost, setEpHost] = useState('192.168.1.10');
  const [epPort, setEpPort] = useState('502');
  const [epUnitId, setEpUnitId] = useState('1');
  const [epPolling, setEpPolling] = useState('1000');
  const [epNotes, setEpNotes] = useState('');
  const [savingEp, setSavingEp] = useState(false);

  // Filtros do catálogo
  const [addrSearch, setAddrSearch] = useState('');
  const [addrFilter, setAddrFilter] = useState<'ALL' | 'DUPLICATES' | 'INACTIVE'>('ALL');
  const [catalogLimit, setCatalogLimit] = useState(100);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [medRes, epsRes, rlsRes, finRes, mlRes] = await Promise.allSettled([
        fetchMedallionSummary(),
        fetchEndpoints(),
        fetchMedallionRules(),
        fetchFinOpsSummary(),
        fetchMLOpsOverview(),
      ]);
      if (medRes.status === 'fulfilled') setSummary(medRes.value);
      if (epsRes.status === 'fulfilled') setEndpoints(epsRes.value);
      if (rlsRes.status === 'fulfilled') setRules(rlsRes.value);
      if (finRes.status === 'fulfilled') setFinops(finRes.value);
      if (mlRes.status === 'fulfilled') setMlops(mlRes.value);

      const coreFailures = [medRes, epsRes, rlsRes].filter((r) => r.status === 'rejected').length;
      if (coreFailures > 0) {
        setFeedback({
          type: 'err',
          text: 'Alguns indicadores do Lakehouse demoraram para responder; clique em atualizar se necessário.',
        });
      }
    } finally {
      setLoading(false);
    }
  }, []);

  // Carrega o catálogo de endereços (~2.8 MB) sob demanda apenas quando a aba CATALOG é aberta
  useEffect(() => {
    if (subTab !== 'CATALOG' || catalog.length > 0) return;
    fetchAddressCatalog()
      .then((rows) => setCatalog(rows.filter((row) => !HIDDEN_CATALOG_PLANT_IDS.has(row.plant_id))))
      .catch(() => setFeedback({ type: 'err', text: 'Falha ao carregar o catálogo de endereços.' }));
  }, [subTab, catalog.length]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleToggleFinOpsTier = async (tier: string, enable: boolean) => {
    setFeedback(null);
    try {
      const res = await applyFinOpsTierPolicy({ finops_tier: tier, enabled: enable });
      setFeedback({
        type: 'ok',
        text: `Política FinOps aplicada em ${res.finops_tier}: ${res.updated_tags} tags ${res.enabled ? 'ativadas' : 'desativadas'}.`,
      });
      loadAll();
    } catch {
      setFeedback({ type: 'err', text: 'Falha ao atualizar política FinOps.' });
    }
  };

  const handleTestPiConnection = async () => {
    setTestingPi(true);
    setPiTestResult(null);
    try {
      const res = await testPiWebApiConnection(piTestUrl.trim() || undefined);
      setPiTestResult(res);
    } catch {
      setPiTestResult({
        ok: false,
        configured: false,
        message: 'Erro ao consultar endpoint de teste do PI Web API.',
      });
    } finally {
      setTestingPi(false);
    }
  };

  const handlePromoteModel = async (modelId: number, stage: 'STAGING' | 'PRODUCTION' | 'ARCHIVED') => {
    setFeedback(null);
    try {
      await updateMLModelStage(modelId, stage);
      setFeedback({ type: 'ok', text: `Estágio do modelo atualizado para ${stage}.` });
      loadAll();
    } catch {
      setFeedback({ type: 'err', text: 'Falha ao atualizar estágio do modelo.' });
    }
  };

  const handleRunBaseline = async () => {
    setRunningBaseline(true);
    setFeedback(null);
    try {
      const res = await runMLBaselineEvaluation();
      setFeedback({
        type: 'ok',
        text: `Avaliação baseline concluída (${res.rows_evaluated} sinais, ${res.anomalies_detected} anomalias, PSI=${res.data_drift_psi}).`,
      });
      loadAll();
    } catch {
      setFeedback({ type: 'err', text: 'Falha ao executar avaliação baseline MLOps.' });
    } finally {
      setRunningBaseline(false);
    }
  };

  const handleMaterialize = async () => {
    setFeedback(null);
    setMaterializing(true);
    try {
      const res = await triggerMedallionMaterialization(partitionDate);
      setFeedback({
        type: 'ok',
        text: `Execução Dagster iniciada para ${res.partition} (Run ID: ${res.run_id.slice(0, 8)}..., status: ${res.status}).`,
      });
      setTimeout(loadAll, 2500);
    } catch (err: unknown) {
      const msg =
        (err as { response?: { data?: { error?: string } } })?.response?.data?.error ||
        'Falha ao acionar pipeline no Dagster.';
      setFeedback({ type: 'err', text: msg });
    } finally {
      setMaterializing(false);
    }
  };

  const handleCreateEndpoint = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    setSavingEp(true);
    try {
      await createEndpoint({
        endpoint_id: epId,
        name: epName,
        protocol: epProtocol,
        host: epHost,
        port: epPort ? Number(epPort) : null,
        unit_id: epUnitId ? Number(epUnitId) : null,
        polling_default_ms: Number(epPolling) || 1000,
        notes: epNotes || null,
      });
      setEpId('');
      setEpName('');
      setEpNotes('');
      setFeedback({ type: 'ok', text: 'Gateway/Endpoint cadastrado no catálogo!' });
      loadAll();
    } catch {
      setFeedback({ type: 'err', text: 'Erro ao cadastrar endpoint (verifique se o ID já existe).' });
    } finally {
      setSavingEp(false);
    }
  };

  const handleToggleEndpoint = async (ep: AcquisitionEndpoint) => {
    try {
      await toggleEndpoint(ep.endpoint_id, !ep.enabled);
      loadAll();
    } catch {
      setFeedback({ type: 'err', text: 'Erro ao atualizar status do endpoint.' });
    }
  };

  const handleDeleteEndpoint = async (endpointId: string) => {
    try {
      await deleteEndpoint(endpointId);
      loadAll();
    } catch {
      setFeedback({ type: 'err', text: 'Erro ao excluir endpoint.' });
    }
  };

  const handleCreateRule = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    setSavingRule(true);
    try {
      await createMedallionRule({
        layer: ruleLayer,
        name: ruleName,
        plant_id: rulePlantId || 'ALL',
        deduplicate: ruleDeduplicate,
        only_good_quality: ruleOnlyGood,
        min_quality_pct: Number(ruleMinQuality) || 0,
        aggregation_bucket: ruleBucket,
        compute_avg: ruleAvg,
        compute_min_max: ruleMinMax,
        compute_stddev: ruleStddev,
        enabled: true,
      });
      setRuleName('');
      setFeedback({ type: 'ok', text: `Regra ${ruleLayer} salva! Será aplicada na próxima materialização.` });
      loadAll();
    } catch {
      setFeedback({ type: 'err', text: 'Erro ao salvar regra Medallion.' });
    } finally {
      setSavingRule(false);
    }
  };

  const handleToggleRule = async (rule: MedallionRule) => {
    try {
      await updateMedallionRule(rule.rule_id, { enabled: !rule.enabled });
      loadAll();
    } catch {
      setFeedback({ type: 'err', text: 'Erro ao alternar status da regra.' });
    }
  };

  const handleDeleteRule = async (ruleId: number) => {
    try {
      await deleteMedallionRule(ruleId);
      loadAll();
    } catch {
      setFeedback({ type: 'err', text: 'Erro ao excluir regra.' });
    }
  };

  const catalogPlants = useMemo(() => {
    const map = new Map<string, { id: string; name: string; total: number; active: number }>();
    for (const r of catalog) {
      const cur = map.get(r.plant_id) || { id: r.plant_id, name: r.plant_name, total: 0, active: 0 };
      cur.total += 1;
      if (r.enabled) cur.active += 1;
      map.set(r.plant_id, cur);
    }
    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [catalog]);

  const catalogUnits = useMemo(() => {
    const map = new Map<string, { id: string; name: string; plantName: string; total: number; active: number }>();
    for (const r of catalog) {
      if (catalogPlantFilter && r.plant_id !== catalogPlantFilter) continue;
      if (!r.unit_id) continue;
      const cur = map.get(r.unit_id) || {
        id: r.unit_id,
        name: r.unit_name || r.unit_id,
        plantName: r.plant_name,
        total: 0,
        active: 0,
      };
      cur.total += 1;
      if (r.enabled) cur.active += 1;
      map.set(r.unit_id, cur);
    }
    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [catalog, catalogPlantFilter]);

  const catalogEquipments = useMemo(() => {
    const map = new Map<
      string,
      { id: string; name: string; rawName: string; unitName: string; total: number; active: number }
    >();
    for (const r of catalog) {
      if (catalogPlantFilter && r.plant_id !== catalogPlantFilter) continue;
      if (catalogUnitFilter && r.unit_id !== catalogUnitFilter) continue;
      const cur = map.get(r.equipment_id) || {
        id: r.equipment_id,
        name: r.equipment_path || r.equipment_name,
        rawName: r.equipment_name,
        unitName: r.unit_name || '',
        total: 0,
        active: 0,
      };
      cur.total += 1;
      if (r.enabled) cur.active += 1;
      map.set(r.equipment_id, cur);
    }
    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [catalog, catalogPlantFilter, catalogUnitFilter]);

  const handleSaveRenameNode = async () => {
    if (!renamingNode || !renamingNode.name.trim() || togglingScope) return;
    setTogglingScope(true);
    setFeedback(null);
    try {
      const updated = await renameCatalogNode(renamingNode.scope, renamingNode.id, renamingNode.name.trim());
      setCatalog((prev) =>
        prev.map((row) => {
          if (renamingNode.scope === 'PLANT' && row.plant_id === updated.id) {
            return { ...row, plant_name: updated.name };
          }
          if (renamingNode.scope === 'UNIT' && row.unit_id === updated.id) {
            return { ...row, unit_name: updated.name };
          }
          if (renamingNode.scope === 'EQUIPMENT' && row.equipment_id === updated.id) {
            const oldPath = row.equipment_path || row.equipment_name;
            const segs = oldPath.split(' › ');
            segs[segs.length - 1] = updated.name;
            return { ...row, equipment_name: updated.name, equipment_path: segs.join(' › ') };
          }
          return row;
        })
      );
      setRenamingNode(null);
      setFeedback({ type: 'ok', text: `Nó renomeado para "${updated.name}".` });
      window.dispatchEvent(new CustomEvent('lakehouse:catalog-updated'));
    } catch {
      setFeedback({ type: 'err', text: 'Falha ao renomear nó.' });
    } finally {
      setTogglingScope(false);
    }
  };

  const handleUpdateTagInline = async (
    tagId: string,
    payload: { description?: string; tag_type?: 'ANALOG' | 'DIGITAL' }
  ) => {
    if (togglingScope) return;
    setTogglingScope(true);
    setFeedback(null);
    try {
      const updated = await updateCatalogTagInline(tagId, payload);
      setCatalog((prev) =>
        prev.map((row) =>
          row.tag_id === tagId
            ? { ...row, description: updated.description, tag_type: updated.tag_type }
            : row
        )
      );
      if (editingTagRow?.tagId === tagId) setEditingTagRow(null);
      setFeedback({
        type: 'ok',
        text: `Ponto ${tagId} atualizado (${updated.description} · ${updated.tag_type}).`,
      });
      window.dispatchEvent(new CustomEvent('lakehouse:catalog-updated'));
    } catch {
      setFeedback({ type: 'err', text: `Falha ao atualizar ponto ${tagId}.` });
    } finally {
      setTogglingScope(false);
    }
  };

  const handleToggleCatalogScope = async (
    scope: 'TAG' | 'EQUIPMENT' | 'UNIT' | 'PLANT',
    id: string,
    enabled: boolean,
    label: string
  ) => {
    if (!id || togglingScope) return;
    setTogglingScope(true);
    setFeedback(null);
    try {
      const res = await toggleCatalogScope(scope, id, enabled);
      setCatalog((prev) =>
        prev.map((row) => {
          const match =
            (scope === 'TAG' && row.tag_id === id) ||
            (scope === 'EQUIPMENT' && row.equipment_id === id) ||
            (scope === 'UNIT' && row.unit_id === id) ||
            (scope === 'PLANT' && row.plant_id === id);
          return match ? { ...row, enabled } : row;
        })
      );
      setFeedback({
        type: 'ok',
        text: `${label}: ${res.updated_tags} ponto(s) ${enabled ? 'habilitado(s)' : 'desabilitado(s)'}.`,
      });
      window.dispatchEvent(new CustomEvent('lakehouse:catalog-updated'));
      fetchFinOpsSummary().then(setFinops).catch(() => {});
    } catch {
      setFeedback({ type: 'err', text: `Falha ao ${enabled ? 'habilitar' : 'desabilitar'} ${label}.` });
    } finally {
      setTogglingScope(false);
    }
  };

  const filteredCatalog = useMemo(() => {
    const q = addrSearch.trim().toLowerCase();
    return catalog.filter((row) => {
      if (catalogPlantFilter && row.plant_id !== catalogPlantFilter) return false;
      if (catalogUnitFilter && row.unit_id !== catalogUnitFilter) return false;
      if (catalogEquipFilter && row.equipment_id !== catalogEquipFilter) return false;
      if (addrFilter === 'DUPLICATES' && !row.is_duplicate_address) return false;
      if (addrFilter === 'INACTIVE' && row.enabled) return false;
      if (!q) return true;
      return (
        row.tag_id.toLowerCase().includes(q) ||
        row.source_node_id.toLowerCase().includes(q) ||
        row.source_system.toLowerCase().includes(q) ||
        row.description.toLowerCase().includes(q) ||
        row.plant_name.toLowerCase().includes(q) ||
        row.equipment_name.toLowerCase().includes(q)
      );
    });
  }, [catalog, catalogPlantFilter, catalogUnitFilter, catalogEquipFilter, addrSearch, addrFilter]);

  const duplicateCount = useMemo(
    () => catalog.filter((r) => r.is_duplicate_address).length,
    [catalog]
  );

  const renderLayerCard = (key: 'bronze' | 'silver' | 'gold', data?: MedallionLayerStats) => {
    const style = LAYER_STYLES[key];
    return (
      <div
        key={key}
        className={`bg-white border border-slate-200/90 border-t-4 ${style.accent} rounded-2xl p-5 shadow-sm space-y-3`}
      >
        <div className="flex items-start justify-between gap-2">
          <div>
            <h4 className="text-sm font-bold text-slate-800">{style.title}</h4>
            <p className="text-[11px] text-slate-400">{style.subtitle}</p>
          </div>
          <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase border ${style.badge}`}>
            {key}
          </span>
        </div>

        <div className="grid grid-cols-3 gap-2 pt-1">
          <div className="bg-slate-50 rounded-xl p-2.5">
            <div className="text-[10px] uppercase font-semibold text-slate-400">Registros</div>
            <div className="text-base font-bold text-slate-800 font-mono">
              {data ? data.total_rows.toLocaleString('pt-BR') : '0'}
            </div>
          </div>
          <div className="bg-slate-50 rounded-xl p-2.5">
            <div className="text-[10px] uppercase font-semibold text-slate-400">Tags</div>
            <div className="text-base font-bold text-slate-800 font-mono">
              {data?.distinct_tags ?? 0}
            </div>
          </div>
          <div className="bg-slate-50 rounded-xl p-2.5">
            <div className="text-[10px] uppercase font-semibold text-slate-400">Qualidade</div>
            <div className="text-base font-bold text-emerald-600 font-mono">
              {data?.good_quality_pct != null ? `${data.good_quality_pct}%` : '—'}
            </div>
          </div>
        </div>

        <div className="text-[11px] text-slate-500 flex items-center justify-between pt-1 border-t border-slate-100">
          <span>Início: {formatIsoShort(data?.min_time ?? null)}</span>
          <span>Último: {formatIsoShort(data?.max_time ?? null)}</span>
        </div>
      </div>
    );
  };

  return (
    <div className="w-full space-y-6">
      {/* Cabeçalho exclusivo Superadmin */}
      <div className="bg-gradient-to-r from-slate-900 via-slate-800 to-slate-900 rounded-2xl p-5 text-white shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <div className="p-2.5 rounded-xl bg-violet-500/20 border border-violet-400/30 text-violet-300">
            <Database className="w-6 h-6" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-base font-bold tracking-tight">
                Governança Lakehouse & Catálogo de Endereços
              </h2>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-violet-500/20 text-violet-200 border border-violet-400/30">
                Superadmin
              </span>
            </div>
            <p className="text-xs text-slate-300">
              Monitoramento das camadas Bronze/Silver/Gold (WAP), gateways de aquisição e auditoria de endereços
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex bg-slate-950/60 p-1 rounded-xl border border-slate-700/70 text-xs font-semibold">
            {(
              [
                { id: 'MEDALLION', label: 'Camadas Silver / Gold', icon: Layers },
                { id: 'FINOPS', label: 'FinOps & PI System', icon: Coins },
                { id: 'MLOPS', label: 'MLOps & Feature Store', icon: Cpu },
                { id: 'PIPELINE', label: 'Análise do Pipeline', icon: Activity },
                { id: 'STUDIO', label: 'SQL & dbt Studio', icon: Code2 },
                { id: 'RULES', label: 'Regras Silver / Gold', icon: Sliders },
                { id: 'ENDPOINTS', label: 'Gateways & Fontes', icon: Server },
                { id: 'CATALOG', label: 'Catálogo de Endereços', icon: Network },
              ] as const
            ).map((t) => {
              const Icon = t.icon;
              const active = subTab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setSubTab(t.id)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg transition-colors ${
                    active ? 'bg-violet-600 text-white shadow-sm' : 'text-slate-300 hover:text-white'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {t.label}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={loadAll}
            disabled={loading}
            className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200"
            title="Atualizar dados"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {feedback && (
        <div
          className={`flex items-center gap-2 p-3.5 rounded-xl text-xs font-medium border ${
            feedback.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
              : 'bg-red-50 border-red-200 text-red-700'
          }`}
        >
          {feedback.type === 'ok' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          ) : (
            <AlertTriangle className="w-4 h-4 shrink-0" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* SUB-ABA 1: MEDALLION (BRONZE / SILVER / GOLD) */}
      {subTab === 'MEDALLION' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
            {renderLayerCard('bronze', summary?.bronze)}
            {renderLayerCard('silver', summary?.silver)}
            {renderLayerCard('gold', summary?.gold)}
          </div>

          {/* Barra de disparo Dagster WAP */}
          <div className="bg-white border border-slate-200/90 rounded-2xl p-5 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-bold text-slate-800">
                  Orquestração Dagster (Bronze → Silver → Gold)
                </h3>
                <span
                  className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold ${
                    summary?.dagster_online
                      ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                      : 'bg-amber-50 text-amber-700 border border-amber-200'
                  }`}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      summary?.dagster_online ? 'bg-emerald-500' : 'bg-amber-500'
                    }`}
                  />
                  {summary?.dagster_online ? 'Dagster Online' : 'Dagster Indisponível'}
                </span>
              </div>
              <p className="text-xs text-slate-500">
                Dispare manualmente a materialização WAP de uma partição diária para atualizar as camadas Silver e Gold no MinIO.
              </p>
            </div>

            <div className="flex items-center gap-2.5">
              <input
                type="date"
                value={partitionDate}
                onChange={(e) => setPartitionDate(e.target.value)}
                className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono"
              />
              <button
                type="button"
                disabled={materializing}
                onClick={handleMaterialize}
                className="inline-flex items-center gap-2 px-4 py-2 bg-violet-600 hover:bg-violet-700 disabled:opacity-60 text-white rounded-xl text-xs font-semibold shadow-sm"
              >
                <Play className="w-3.5 h-3.5" />
                {materializing ? 'Disparando...' : 'Materializar Partição'}
              </button>
            </div>
          </div>

          {/* Preview da Camada Gold */}
          <div className="bg-white border border-slate-200/90 rounded-2xl shadow-sm overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-800">
                  Prévia da Camada Gold — KPIs Horários (`hourly_kpis.parquet`)
                </h3>
                <p className="text-[11px] text-slate-400">
                  Últimos 15 agregados horários publicados via DuckDB + WAP
                </p>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-500 uppercase tracking-wider border-b border-slate-200">
                  <tr>
                    <th className="px-5 py-3">Tag ID</th>
                    <th className="px-5 py-3">Hora (UTC)</th>
                    <th className="px-5 py-3">Amostras</th>
                    <th className="px-5 py-3">Média</th>
                    <th className="px-5 py-3">Mín / Máx</th>
                    <th className="px-5 py-3">Qualidade (192)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {!summary || summary.gold_preview.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-5 py-8 text-center text-slate-400">
                        Nenhuma partição Gold publicada ainda. Selecione uma data e clique em &ldquo;Materializar Partição&rdquo;.
                      </td>
                    </tr>
                  ) : (
                    summary.gold_preview.map((row, idx) => (
                      <tr key={`${row.tag_id}-${row.bucket_hour_utc}-${idx}`} className="hover:bg-slate-50/70">
                        <td className="px-5 py-3 font-mono font-semibold text-slate-800">
                          {row.tag_id}
                        </td>
                        <td className="px-5 py-3 font-mono text-slate-600">
                          {formatIsoShort(row.bucket_hour_utc)}
                        </td>
                        <td className="px-5 py-3 font-mono text-slate-700">{row.sample_count}</td>
                        <td className="px-5 py-3 font-mono font-semibold text-blue-700">
                          {row.avg_value}
                        </td>
                        <td className="px-5 py-3 font-mono text-slate-500">
                          {row.min_value} / {row.max_value}
                        </td>
                        <td className="px-5 py-3 font-mono text-emerald-700 font-semibold">
                          {row.good_quality_pct}%
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* SUB-ABA: ANÁLISE DO PIPELINE */}
      {subTab === 'PIPELINE' && <PipelineAnalysisPanel />}

      {/* SUB-ABA 2: SQL & DBT STUDIO */}
      {subTab === 'STUDIO' && <SqlDbtStudio onDataChanged={loadAll} />}

      {/* SUB-ABA 3: REGRAS SILVER / GOLD (WAP) */}
      {subTab === 'RULES' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className="lg:col-span-5 bg-white border border-slate-200/90 rounded-2xl shadow-sm p-6">
            <div className="flex items-center gap-2.5 mb-4">
              <div className="p-2 rounded-xl bg-violet-50 text-violet-600">
                <Sliders className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-slate-800">Nova Regra Silver / Gold</h3>
                <p className="text-xs text-slate-400">
                  Aplicada automaticamente pelo Dagster nas execuções WAP
                </p>
              </div>
            </div>

            <form onSubmit={handleCreateRule} className="space-y-3.5">
              <div className="grid grid-cols-2 gap-2">
                {(['SILVER', 'GOLD'] as const).map((lyr) => (
                  <button
                    key={lyr}
                    type="button"
                    onClick={() => setRuleLayer(lyr)}
                    className={`py-2 rounded-xl border text-xs font-bold transition-all ${
                      ruleLayer === lyr
                        ? 'bg-violet-600 text-white border-violet-600 shadow-sm'
                        : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    Camada {lyr}
                  </button>
                ))}
              </div>

              <div>
                <label className="block text-[11px] font-semibold uppercase text-slate-500 mb-1">
                  Nome da Regra
                </label>
                <input
                  type="text"
                  required
                  value={ruleName}
                  onChange={(e) => setRuleName(e.target.value)}
                  placeholder={
                    ruleLayer === 'SILVER'
                      ? 'Ex: Filtro qualidade mínima 95%'
                      : 'Ex: KPIs a cada 15 minutos'
                  }
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs"
                />
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[11px] font-semibold uppercase text-slate-500 mb-1">
                    Escopo (Usina)
                  </label>
                  <input
                    type="text"
                    value={rulePlantId}
                    onChange={(e) => setRulePlantId(e.target.value)}
                    placeholder="ALL ou JUPIA"
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold uppercase text-slate-500 mb-1">
                    Qualidade Mín. WAP (%)
                  </label>
                  <input
                    type="number"
                    min="0"
                    max="100"
                    step="0.5"
                    value={ruleMinQuality}
                    onChange={(e) => setRuleMinQuality(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono"
                  />
                </div>
              </div>

              <div className="space-y-2 bg-slate-50 p-3 rounded-xl border border-slate-200/80 text-xs">
                {ruleLayer === 'SILVER' && (
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={ruleDeduplicate}
                      onChange={(e) => setRuleDeduplicate(e.target.checked)}
                      className="rounded border-slate-300 text-violet-600"
                    />
                    <span className="text-slate-700 font-medium">
                      Deduplicar registros (`SELECT DISTINCT`)
                    </span>
                  </label>
                )}

                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={ruleOnlyGood}
                    onChange={(e) => setRuleOnlyGood(e.target.checked)}
                    className="rounded border-slate-300 text-violet-600"
                  />
                  <span className="text-slate-700 font-medium">
                    Manter apenas qualidade boa (`quality_code = 192`)
                  </span>
                </label>

                {ruleLayer === 'GOLD' && (
                  <>
                    <div className="pt-1">
                      <label className="block text-[11px] font-semibold uppercase text-slate-500 mb-1">
                        Janela de Agregação
                      </label>
                      <select
                        value={ruleBucket}
                        onChange={(e) => setRuleBucket(e.target.value as '15m' | 'hour' | 'day')}
                        className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-xs"
                      >
                        <option value="15m">15 minutos</option>
                        <option value="hour">1 hora (padrão)</option>
                        <option value="day">1 dia</option>
                      </select>
                    </div>
                    <div className="grid grid-cols-3 gap-2 pt-1">
                      <label className="flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={ruleAvg}
                          onChange={(e) => setRuleAvg(e.target.checked)}
                        />
                        <span>Média</span>
                      </label>
                      <label className="flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={ruleMinMax}
                          onChange={(e) => setRuleMinMax(e.target.checked)}
                        />
                        <span>Mín/Máx</span>
                      </label>
                      <label className="flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={ruleStddev}
                          onChange={(e) => setRuleStddev(e.target.checked)}
                        />
                        <span>Desvio</span>
                      </label>
                    </div>
                  </>
                )}
              </div>

              <button
                type="submit"
                disabled={savingRule}
                className="w-full py-2.5 bg-violet-600 hover:bg-violet-700 disabled:opacity-60 text-white rounded-xl text-xs font-semibold shadow-sm"
              >
                {savingRule ? 'Salvando...' : 'Salvar Regra'}
              </button>
            </form>
          </div>

          <div className="lg:col-span-7 bg-white border border-slate-200/90 rounded-2xl shadow-sm overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-800">
                Regras Configuradas (Silver & Gold)
              </h3>
              <span className="text-xs text-slate-400">{rules.length} regras</span>
            </div>

            <div className="divide-y divide-slate-100">
              {rules.map((r) => (
                <div key={r.rule_id} className="p-5 flex items-start justify-between gap-4 hover:bg-slate-50/60">
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-2">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase border ${
                          r.layer === 'SILVER'
                            ? 'bg-slate-100 text-slate-700 border-slate-300'
                            : 'bg-yellow-50 text-yellow-700 border-yellow-300'
                        }`}
                      >
                        {r.layer}
                      </span>
                      <span className="text-xs font-bold text-slate-800">{r.name}</span>
                      <span className="px-2 py-0.5 rounded bg-slate-100 text-[10px] font-mono text-slate-600">
                        Usina: {r.plant_id}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-500 flex flex-wrap gap-x-3 gap-y-1">
                      <span>Qualidade mín. WAP: <strong>{Number(r.min_quality_pct)}%</strong></span>
                      {r.layer === 'SILVER' && (
                        <span>Deduplicação: <strong>{r.deduplicate ? 'Sim' : 'Não'}</strong></span>
                      )}
                      <span>Somente quality=192: <strong>{r.only_good_quality ? 'Sim' : 'Não'}</strong></span>
                      {r.layer === 'GOLD' && (
                        <span>
                          Janela: <strong>{r.aggregation_bucket}</strong> · KPIs:{' '}
                          <strong>
                            {[
                              r.compute_avg && 'AVG',
                              r.compute_min_max && 'MIN/MAX',
                              r.compute_stddev && 'STDDEV',
                            ]
                              .filter(Boolean)
                              .join(', ') || 'Contagem'}
                          </strong>
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                        r.enabled
                          ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                          : 'bg-slate-100 text-slate-500 border border-slate-200'
                      }`}
                    >
                      {r.enabled ? 'Ativa' : 'Inativa'}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleToggleRule(r)}
                      title={r.enabled ? 'Desativar' : 'Ativar'}
                      className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100"
                    >
                      <Power className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteRule(r.rule_id)}
                      title="Excluir regra"
                      className="p-1.5 rounded-lg text-red-500 hover:bg-red-50"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* SUB-ABA 2: GATEWAYS & FONTES DE AQUISIÇÃO */}
      {subTab === 'ENDPOINTS' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className="lg:col-span-4 bg-white border border-slate-200/90 rounded-2xl shadow-sm p-6">
            <div className="flex items-center gap-2.5 mb-4">
              <div className="p-2 rounded-xl bg-violet-50 text-violet-600">
                <Plus className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-slate-800">Novo Gateway / Fonte</h3>
                <p className="text-xs text-slate-400">Servidor OPC ou CLP Modbus</p>
              </div>
            </div>

            <form onSubmit={handleCreateEndpoint} className="space-y-3">
              <div>
                <label className="block text-[11px] font-semibold uppercase text-slate-500 mb-1">
                  Identificador (ID)
                </label>
                <input
                  type="text"
                  required
                  value={epId}
                  onChange={(e) => setEpId(e.target.value)}
                  placeholder="Ex: CLP_UG09_MODBUS"
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold uppercase text-slate-500 mb-1">
                  Nome Descritivo
                </label>
                <input
                  type="text"
                  required
                  value={epName}
                  onChange={(e) => setEpName(e.target.value)}
                  placeholder="Ex: CLP Principal Unidade 09"
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs"
                />
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[11px] font-semibold uppercase text-slate-500 mb-1">
                    Protocolo
                  </label>
                  <select
                    value={epProtocol}
                    onChange={(e) => setEpProtocol(e.target.value as EndpointProtocol)}
                    className="w-full px-2.5 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs"
                  >
                    <option value="PI_WEB_API">PI Web API (StreamSets)</option>
                    <option value="PI_SQL_RDBMS">PI SQL / RDBMS</option>
                    <option value="OPC_CLASSIC">OPC Classic</option>
                    <option value="OPC_UA">OPC UA</option>
                    <option value="MODBUS_TCP">Modbus TCP</option>
                    <option value="MODBUS_RTU">Modbus RTU</option>
                    <option value="PI_AFSDK">PI AF SDK (ILSVPPI01)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-semibold uppercase text-slate-500 mb-1">
                    Polling (ms)
                  </label>
                  <input
                    type="number"
                    value={epPolling}
                    onChange={(e) => setEpPolling(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono"
                  />
                </div>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div className="col-span-2">
                  <label className="block text-[11px] font-semibold uppercase text-slate-500 mb-1">
                    Host / Porta Serial
                  </label>
                  <input
                    type="text"
                    required
                    value={epHost}
                    onChange={(e) => setEpHost(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold uppercase text-slate-500 mb-1">
                    Porta TCP
                  </label>
                  <input
                    type="number"
                    value={epPort}
                    onChange={(e) => setEpPort(e.target.value)}
                    className="w-full px-2.5 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono"
                  />
                </div>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block text-[11px] font-semibold uppercase text-slate-500 mb-1">
                    Unit ID
                  </label>
                  <input
                    type="number"
                    value={epUnitId}
                    onChange={(e) => setEpUnitId(e.target.value)}
                    className="w-full px-2.5 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono"
                  />
                </div>
                <div className="col-span-2">
                  <label className="block text-[11px] font-semibold uppercase text-slate-500 mb-1">
                    Observações
                  </label>
                  <input
                    type="text"
                    value={epNotes}
                    onChange={(e) => setEpNotes(e.target.value)}
                    placeholder="Opcional"
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={savingEp}
                className="w-full py-2.5 bg-violet-600 hover:bg-violet-700 disabled:opacity-60 text-white rounded-xl text-xs font-semibold shadow-sm"
              >
                {savingEp ? 'Salvando...' : 'Cadastrar Endpoint'}
              </button>
            </form>
          </div>

          <div className="lg:col-span-8 bg-white border border-slate-200/90 rounded-2xl shadow-sm overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-800">
                Endpoints de Aquisição Cadastrados
              </h3>
              <span className="text-xs text-slate-400">{endpoints.length} gateways</span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-500 uppercase tracking-wider border-b border-slate-200">
                  <tr>
                    <th className="px-5 py-3">Endpoint</th>
                    <th className="px-5 py-3">Protocolo</th>
                    <th className="px-5 py-3">Host : Porta</th>
                    <th className="px-5 py-3">Status</th>
                    <th className="px-5 py-3 text-right">Ações</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {endpoints.map((ep) => (
                    <tr key={ep.endpoint_id} className="hover:bg-slate-50/70">
                      <td className="px-5 py-3.5">
                        <div className="font-semibold text-slate-800">{ep.name}</div>
                        <div className="text-[11px] font-mono text-slate-400">{ep.endpoint_id}</div>
                      </td>
                      <td className="px-5 py-3.5">
                        <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-700">
                          {ep.protocol}
                        </span>
                      </td>
                      <td className="px-5 py-3.5 font-mono text-slate-600">
                        {ep.host}
                        {ep.port ? `:${ep.port}` : ''}
                      </td>
                      <td className="px-5 py-3.5">
                        <span
                          className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-medium ${
                            ep.enabled
                              ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                              : 'bg-slate-100 text-slate-500 border border-slate-200'
                          }`}
                        >
                          {ep.enabled ? 'Ativo' : 'Desativado'}
                        </span>
                      </td>
                      <td className="px-5 py-3.5 text-right space-x-1">
                        <button
                          type="button"
                          onClick={() => handleToggleEndpoint(ep)}
                          title={ep.enabled ? 'Desativar' : 'Ativar'}
                          className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100"
                        >
                          <Power className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteEndpoint(ep.endpoint_id)}
                          title="Excluir"
                          className="p-1.5 rounded-lg text-red-500 hover:bg-red-50"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* SUB-ABA 3: CATÁLOGO DE ENDEREÇOS */}
      {subTab === 'FINOPS' && finops && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
              <div className="text-xs font-bold uppercase tracking-wider text-slate-400">Pontos PI Totais</div>
              <div className="text-2xl font-bold text-slate-900 mt-1">{finops.total_tags.toLocaleString('pt-BR')}</div>
              <div className="text-xs text-slate-500 mt-1">
                {finops.enabled_tags.toLocaleString('pt-BR')} ativos · {finops.disabled_tags.toLocaleString('pt-BR')} isolados/inativos
              </div>
            </div>
            <div className="bg-white rounded-2xl border border-emerald-200 p-5 shadow-sm">
              <div className="text-xs font-bold uppercase tracking-wider text-emerald-600">Redução FinOps</div>
              <div className="text-2xl font-bold text-emerald-700 mt-1">{finops.finops_event_reduction_pct}%</div>
              <div className="text-xs text-slate-500 mt-1">vs polling contínuo 1 Hz</div>
            </div>
            <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
              <div className="text-xs font-bold uppercase tracking-wider text-slate-400">Eventos / Mês (Estimado)</div>
              <div className="text-2xl font-bold text-slate-900 mt-1">
                {(finops.estimated_monthly_events / 1_000_000).toFixed(1)}M
              </div>
              <div className="text-xs text-slate-500 mt-1">
                Sem FinOps: {(finops.naive_1hz_monthly_events / 1_000_000_000).toFixed(2)}B/mês
              </div>
            </div>
            <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
              <div className="text-xs font-bold uppercase tracking-wider text-slate-400">Bronze Parquet ZSTD / Mês</div>
              <div className="text-2xl font-bold text-slate-900 mt-1">
                {finops.estimated_monthly_bronze_mb.toLocaleString('pt-BR')} MB
              </div>
              <div className="text-xs text-slate-500 mt-1">
                Sem FinOps: {(finops.naive_1hz_monthly_bronze_mb / 1024).toFixed(1)} GB/mês
              </div>
            </div>
          </div>

          {finops.cost_model && (
            <div className="bg-gradient-to-r from-emerald-50 to-teal-50 rounded-2xl border border-emerald-200 p-5 shadow-sm flex flex-wrap items-center justify-between gap-4">
              <div>
                <div className="text-xs font-bold uppercase tracking-wider text-emerald-700">
                  Projeção de Custo Cloud (Ingestão + Armazenamento ZSTD)
                </div>
                <div className="text-sm text-emerald-900 mt-1">
                  Custo estimado otimizado:{' '}
                  <span className="font-mono font-bold">US$ {finops.cost_model.estimated_monthly_usd.toFixed(2)}/mês</span>{' '}
                  vs <span className="line-through font-mono">US$ {finops.cost_model.naive_1hz_monthly_usd.toFixed(2)}/mês</span> sem FinOps.
                </div>
              </div>
              <div className="px-4 py-2 rounded-xl bg-white border border-emerald-200 text-right">
                <div className="text-[11px] font-bold uppercase text-emerald-600">Economia Mensal</div>
                <div className="text-xl font-bold text-emerald-700 font-mono">
                  US$ {finops.cost_model.monthly_savings_usd.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
                </div>
              </div>
            </div>
          )}

          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-slate-800 flex items-center gap-2">
                  <Wifi className="w-4 h-4 text-blue-600" />
                  Prontidão de Conexão Real — AVEVA / OSIsoft PI Web API
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Modo atual: <span className="font-mono font-semibold text-slate-700">{finops.acquisition_mode}</span>
                  {finops.pi_web_api_url ? ` · URL: ${finops.pi_web_api_url}` : ' · Configure PI_WEB_API_URL no .env para coleta real'}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={piTestUrl}
                  onChange={(e) => setPiTestUrl(e.target.value)}
                  placeholder="https://pi-server/piwebapi (opcional)"
                  className="px-3 py-1.5 text-xs border border-slate-200 rounded-lg w-64 font-mono"
                />
                <button
                  type="button"
                  onClick={handleTestPiConnection}
                  disabled={testingPi}
                  className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold disabled:opacity-50"
                >
                  {testingPi ? 'Testando...' : 'Testar PI Web API'}
                </button>
              </div>
            </div>
            {piTestResult && (
              <div
                className={`p-3 rounded-xl border text-xs flex items-center justify-between ${
                  piTestResult.ok
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                    : 'bg-amber-50 border-amber-200 text-amber-800'
                }`}
              >
                <span>{piTestResult.message}</span>
                {piTestResult.latency_ms !== undefined && (
                  <span className="font-mono">{piTestResult.latency_ms} ms</span>
                )}
              </div>
            )}
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-slate-800">Políticas de Ingestão por Tier FinOps</h3>
                <p className="text-[11px] text-slate-400">
                  Crie, edite ou remova Tiers de aquisição; eles ficam disponíveis no modal de tags e na planilha Excel.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setTierCode('');
                  setTierLabel('');
                  setTierPolicy('DEADBAND_HYBRID');
                  setTierSamplingMs(5000);
                  setTierEnabled(true);
                  setTierDescription('');
                  setTierApplyExisting(false);
                  setTierFormOpen((v) => !v);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold shadow-sm"
              >
                <Plus className="w-3.5 h-3.5" />
                {tierFormOpen ? 'Fechar Formulário' : 'Novo Tier'}
              </button>
            </div>

            {tierFormOpen && (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!tierCode.trim() || !tierLabel.trim()) return;
                  setTierBusy(true);
                  setFeedback(null);
                  try {
                    const saved = await upsertFinOpsTier({
                      tier_code: tierCode.trim().toUpperCase(),
                      label: tierLabel.trim(),
                      description: tierDescription.trim() || null,
                      default_ingestion_policy: tierPolicy,
                      default_sampling_ms: tierSamplingMs,
                      default_enabled: tierEnabled,
                      apply_to_existing_tags: tierApplyExisting,
                    });
                    setFeedback({
                      type: 'ok',
                      text: `Tier ${saved.tier_code} salvo com sucesso.`,
                    });
                    setTierFormOpen(false);
                    await loadAll();
                  } catch {
                    setFeedback({ type: 'err', text: 'Falha ao salvar Tier FinOps.' });
                  } finally {
                    setTierBusy(false);
                  }
                }}
                className="px-5 py-4 bg-slate-50/80 border-b border-slate-200 grid grid-cols-1 sm:grid-cols-6 gap-3 text-xs"
              >
                <div className="sm:col-span-2">
                  <label className="block font-semibold text-slate-600 mb-1">Código (TIER_...)</label>
                  <input
                    type="text"
                    required
                    value={tierCode}
                    onChange={(e) => setTierCode(e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, ''))}
                    placeholder="TIER_2_CRITICO"
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white font-mono"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block font-semibold text-slate-600 mb-1">Nome / Rótulo</label>
                  <input
                    type="text"
                    required
                    value={tierLabel}
                    onChange={(e) => setTierLabel(e.target.value)}
                    placeholder="Tier 2 · Crítico Operacional"
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">Política Padrão</label>
                  <select
                    value={tierPolicy}
                    onChange={(e) => setTierPolicy(e.target.value)}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-200 bg-white"
                  >
                    <option value="CHANGE_ON_VALUE">CHANGE_ON_VALUE</option>
                    <option value="DEADBAND_HYBRID">DEADBAND_HYBRID</option>
                    <option value="POLL_OPERATIONAL">POLL_OPERATIONAL</option>
                    <option value="LOW_FREQ_POLL">LOW_FREQ_POLL</option>
                    <option value="DO_NOT_INGEST">DO_NOT_INGEST</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">Cadência (ms)</label>
                  <input
                    type="number"
                    min={100}
                    step={100}
                    value={tierSamplingMs}
                    onChange={(e) => setTierSamplingMs(Number(e.target.value))}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white font-mono"
                  />
                </div>
                <div className="sm:col-span-3">
                  <label className="block font-semibold text-slate-600 mb-1">Descrição</label>
                  <input
                    type="text"
                    value={tierDescription}
                    onChange={(e) => setTierDescription(e.target.value)}
                    placeholder="Uso recomendado deste tier..."
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white"
                  />
                </div>
                <div className="sm:col-span-3 flex flex-wrap items-end justify-between gap-3">
                  <div className="flex items-center gap-4 py-2">
                    <label className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={tierEnabled}
                        onChange={(e) => setTierEnabled(e.target.checked)}
                      />
                      <span>Ativo por padrão</span>
                    </label>
                    <label className="inline-flex items-center gap-1.5 cursor-pointer text-amber-800">
                      <input
                        type="checkbox"
                        checked={tierApplyExisting}
                        onChange={(e) => setTierApplyExisting(e.target.checked)}
                      />
                      <span>Aplicar às tags do tier</span>
                    </label>
                  </div>
                  <button
                    type="submit"
                    disabled={tierBusy}
                    className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold disabled:opacity-50"
                  >
                    {tierBusy ? 'Salvando...' : 'Salvar Tier'}
                  </button>
                </div>
              </form>
            )}

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-500 uppercase tracking-wider">
                  <tr>
                    <th className="px-5 py-3">Tier FinOps</th>
                    <th className="px-5 py-3">Tags Totais</th>
                    <th className="px-5 py-3">Ativas</th>
                    <th className="px-5 py-3">Cadência Média</th>
                    <th className="px-5 py-3">Eventos / Mês</th>
                    <th className="px-5 py-3 text-right">Ações & Controle em Lote</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {finops.tiers.map((tier) => {
                    const allEnabled = tier.enabled_tags > 0;
                    const tExtra = tier as typeof tier & {
                      label?: string;
                      default_ingestion_policy?: string;
                      default_sampling_ms?: number;
                      default_enabled?: boolean;
                      description?: string | null;
                    };
                    return (
                      <tr key={tier.finops_tier} className="hover:bg-slate-50/70">
                        <td className="px-5 py-3">
                          <div className="font-mono font-semibold text-slate-800">{tier.finops_tier}</div>
                          {tExtra.label && tExtra.label !== tier.finops_tier && (
                            <div className="text-[11px] text-slate-500">{tExtra.label}</div>
                          )}
                        </td>
                        <td className="px-5 py-3">{tier.total_tags.toLocaleString('pt-BR')}</td>
                        <td className="px-5 py-3">{tier.enabled_tags.toLocaleString('pt-BR')}</td>
                        <td className="px-5 py-3 font-mono">
                          {tier.avg_sampling_ms >= 60000
                            ? `${Math.round(tier.avg_sampling_ms / 60000)} min`
                            : `${Math.round(tier.avg_sampling_ms / 1000)} s`}
                        </td>
                        <td className="px-5 py-3 font-mono">
                          {(tier.estimated_monthly_events / 1_000_000).toFixed(2)}M
                        </td>
                        <td className="px-5 py-3 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                setTierCode(tier.finops_tier);
                                setTierLabel(tExtra.label || tier.finops_tier);
                                setTierPolicy(tExtra.default_ingestion_policy || 'POLL_OPERATIONAL');
                                setTierSamplingMs(Number(tExtra.default_sampling_ms || tier.avg_sampling_ms || 5000));
                                setTierEnabled(tExtra.default_enabled ?? true);
                                setTierDescription(tExtra.description || '');
                                setTierApplyExisting(false);
                                setTierFormOpen(true);
                              }}
                              className="px-2 py-1 rounded-lg text-xs font-medium bg-slate-100 hover:bg-slate-200 text-slate-700"
                              title="Editar Tier"
                            >
                              Editar
                            </button>
                            <button
                              type="button"
                              onClick={() => handleToggleFinOpsTier(tier.finops_tier, !allEnabled)}
                              className={`px-2.5 py-1 rounded-lg text-xs font-semibold ${
                                allEnabled
                                  ? 'bg-amber-50 text-amber-700 hover:bg-amber-100 border border-amber-200'
                                  : 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100 border border-emerald-200'
                              }`}
                            >
                              {allEnabled ? 'Pausar Tier' : 'Ativar Tier'}
                            </button>
                            {tier.finops_tier !== 'TIER_2_OPERATIONAL' && (
                              <button
                                type="button"
                                onClick={async () => {
                                  const reassign =
                                    tier.total_tags > 0
                                      ? window.prompt(
                                          `Existem ${tier.total_tags} tags em ${tier.finops_tier}. Informe o código do Tier de destino para reatribuí-las:`,
                                          'TIER_2_OPERATIONAL'
                                        )
                                      : undefined;
                                  if (tier.total_tags > 0 && !reassign) return;
                                  try {
                                    await deleteFinOpsTier(tier.finops_tier, reassign || undefined);
                                    setFeedback({
                                      type: 'ok',
                                      text: `Tier ${tier.finops_tier} excluído.`,
                                    });
                                    await loadAll();
                                  } catch {
                                    setFeedback({
                                      type: 'err',
                                      text: `Não foi possível excluir o tier ${tier.finops_tier}.`,
                                    });
                                  }
                                }}
                                className="p-1 rounded-lg text-rose-600 hover:bg-rose-50"
                                title="Excluir Tier"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100">
              <h3 className="text-sm font-bold text-slate-800">Distribuição por Ativo / Usina</h3>
            </div>
            <div className="overflow-x-auto max-h-80">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-500 uppercase tracking-wider sticky top-0">
                  <tr>
                    <th className="px-5 py-3">Ativo</th>
                    <th className="px-5 py-3">Nome</th>
                    <th className="px-5 py-3">Tags</th>
                    <th className="px-5 py-3">Ativas</th>
                    <th className="px-5 py-3">Eventos / Mês</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {finops.by_plant.map((p) => (
                    <tr key={p.plant_id} className="hover:bg-slate-50/70">
                      <td className="px-5 py-2.5 font-mono font-semibold text-slate-800">{p.plant_id}</td>
                      <td className="px-5 py-2.5 text-slate-700">{p.plant_name}</td>
                      <td className="px-5 py-2.5">{p.total_tags.toLocaleString('pt-BR')}</td>
                      <td className="px-5 py-2.5">{p.enabled_tags.toLocaleString('pt-BR')}</td>
                      <td className="px-5 py-2.5 font-mono">
                        {(p.estimated_monthly_events / 1_000_000).toFixed(2)}M
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {subTab === 'MLOPS' && mlops && (
        <div className="space-y-6">
          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm flex flex-wrap items-center justify-between gap-4">
            <div>
              <h3 className="text-sm font-bold text-slate-800 flex items-center gap-2">
                <Cpu className="w-4 h-4 text-violet-600" />
                MLOps, Feature Store &amp; Monitoramento de Drift (Simulação &amp; Produção)
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Features temporais alinhadas em Parquet ZSTD (15m/6h) evitam reprocessamento da camada Bronze em treinos ML.
              </p>
            </div>
            <button
              type="button"
              onClick={handleRunBaseline}
              disabled={runningBaseline}
              className="px-4 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-xs font-semibold disabled:opacity-50"
            >
              {runningBaseline ? 'Avaliando...' : 'Executar Avaliação Baseline'}
            </button>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100">
              <h3 className="text-sm font-bold text-slate-800">Feature Store Registry</h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-500 uppercase tracking-wider">
                  <tr>
                    <th className="px-5 py-3">Feature Group</th>
                    <th className="px-5 py-3">Origem / Janela</th>
                    <th className="px-5 py-3">Escopo</th>
                    <th className="px-5 py-3">Features</th>
                    <th className="px-5 py-3">Último Output</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {mlops.feature_groups.map((fg) => (
                    <tr key={fg.feature_group} className="hover:bg-slate-50/70">
                      <td className="px-5 py-3 font-mono font-semibold text-slate-800">{fg.feature_group}</td>
                      <td className="px-5 py-3 font-mono">
                        {fg.source_layer} · {fg.window_granularity}
                      </td>
                      <td className="px-5 py-3">{fg.target_scope}</td>
                      <td className="px-5 py-3 font-mono text-slate-600">
                        {Array.isArray(fg.features_spec) ? fg.features_spec.join(', ') : '—'}
                      </td>
                      <td className="px-5 py-3 text-slate-500">
                        {fg.last_materialized_at ? formatIsoShort(fg.last_materialized_at) : 'Pronto p/ Dagster'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100">
              <h3 className="text-sm font-bold text-slate-800">Model Registry (Staging &amp; Production)</h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-500 uppercase tracking-wider">
                  <tr>
                    <th className="px-5 py-3">Modelo</th>
                    <th className="px-5 py-3">Caso de Uso</th>
                    <th className="px-5 py-3">Algoritmo</th>
                    <th className="px-5 py-3">Estágio</th>
                    <th className="px-5 py-3">Métricas</th>
                    <th className="px-5 py-3 text-right">Governança</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {mlops.models.map((m) => (
                    <tr key={m.model_id} className="hover:bg-slate-50/70">
                      <td className="px-5 py-3 font-mono font-semibold text-slate-800">
                        {m.model_name} <span className="text-slate-400">{m.model_version}</span>
                      </td>
                      <td className="px-5 py-3">{m.use_case}</td>
                      <td className="px-5 py-3 text-slate-600">{m.algorithm}</td>
                      <td className="px-5 py-3">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                            m.stage === 'PRODUCTION'
                              ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                              : m.stage === 'STAGING'
                              ? 'bg-amber-50 text-amber-700 border border-amber-200'
                              : 'bg-slate-100 text-slate-600'
                          }`}
                        >
                          {m.stage}
                        </span>
                      </td>
                      <td className="px-5 py-3 font-mono text-slate-600">{JSON.stringify(m.metrics)}</td>
                      <td className="px-5 py-3 text-right space-x-1.5">
                        {m.stage !== 'PRODUCTION' && (
                          <button
                            type="button"
                            onClick={() => handlePromoteModel(m.model_id, 'PRODUCTION')}
                            className="px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-700 hover:bg-emerald-100 border border-emerald-200 font-semibold"
                          >
                            Promover
                          </button>
                        )}
                        {m.stage !== 'ARCHIVED' && (
                          <button
                            type="button"
                            onClick={() => handlePromoteModel(m.model_id, 'ARCHIVED')}
                            className="px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 hover:bg-slate-200 font-semibold"
                          >
                            Arquivar
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-100">
                <h3 className="text-sm font-bold text-slate-800">Execuções Recentes &amp; Drift (PSI)</h3>
              </div>
              <div className="overflow-x-auto max-h-64">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-500 uppercase">
                    <tr>
                      <th className="px-4 py-2.5">Run ID</th>
                      <th className="px-4 py-2.5">Linhas</th>
                      <th className="px-4 py-2.5">PSI</th>
                      <th className="px-4 py-2.5">Custo (US$)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {mlops.training_runs.length === 0 && (
                      <tr>
                        <td colSpan={4} className="px-4 py-6 text-center text-slate-400">
                          Nenhuma execução registrada ainda. Clique em &quot;Executar Avaliação Baseline&quot;.
                        </td>
                      </tr>
                    )}
                    {mlops.training_runs.map((r) => (
                      <tr key={r.run_id}>
                        <td className="px-4 py-2.5 font-mono text-slate-700">{r.run_id}</td>
                        <td className="px-4 py-2.5">{r.rows_trained}</td>
                        <td className="px-4 py-2.5 font-mono">{r.data_drift_psi}</td>
                        <td className="px-4 py-2.5 font-mono">${r.estimated_compute_cost_usd}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-100">
                <h3 className="text-sm font-bold text-slate-800">Anomalias Detectadas (Inferência)</h3>
              </div>
              <div className="overflow-x-auto max-h-64">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-500 uppercase">
                    <tr>
                      <th className="px-4 py-2.5">Tag / Ativo</th>
                      <th className="px-4 py-2.5">Valor</th>
                      <th className="px-4 py-2.5">Score Z</th>
                      <th className="px-4 py-2.5">Timestamp</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {mlops.recent_anomalies.length === 0 && (
                      <tr>
                        <td colSpan={4} className="px-4 py-6 text-center text-slate-400">
                          Nenhuma anomalia registrada no momento.
                        </td>
                      </tr>
                    )}
                    {mlops.recent_anomalies.map((a) => (
                      <tr key={a.prediction_id}>
                        <td className="px-4 py-2.5 font-mono text-slate-700">{a.entity_id}</td>
                        <td className="px-4 py-2.5 font-mono">{a.actual_value}</td>
                        <td className="px-4 py-2.5 font-mono text-rose-600 font-semibold">{a.anomaly_score}</td>
                        <td className="px-4 py-2.5 text-slate-500">{formatIsoShort(a.event_time_utc)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      )}

      {subTab === 'CATALOG' && (
        <div className="bg-white border border-slate-200/90 rounded-2xl shadow-sm overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-slate-800">
                Catálogo Unificado de Endereços (`tag_catalog`)
              </h3>
              <p className="text-[11px] text-slate-400">
                {filteredCatalog.length} de {catalog.length} pontos · {duplicateCount} com endereço duplicado
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={addrSearch}
                  onChange={(e) => setAddrSearch(e.target.value)}
                  placeholder="Filtrar tag ou source_node_id..."
                  className="pl-8 pr-3 py-1.5 bg-slate-50 border border-slate-200 rounded-xl text-xs w-56"
                />
              </div>

              <div className="inline-flex rounded-xl bg-slate-100 p-0.5 text-[11px] font-medium">
                {(
                  [
                    { id: 'ALL', label: 'Todos' },
                    { id: 'DUPLICATES', label: `Duplicados (${duplicateCount})` },
                    { id: 'INACTIVE', label: 'Inativos' },
                  ] as const
                ).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setAddrFilter(f.id)}
                    className={`px-2.5 py-1 rounded-lg ${
                      addrFilter === f.id
                        ? 'bg-white text-slate-800 shadow-sm font-semibold'
                        : 'text-slate-500 hover:text-slate-700'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>

              <button
                type="button"
                disabled={xlsxBusy}
                onClick={async () => {
                  setXlsxBusy(true);
                  setFeedback(null);
                  try {
                    const blob = await exportCatalogXlsx();
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = `lakehouse_catalogo_isa95_${new Date().toISOString().slice(0, 10)}.xlsx`;
                    a.click();
                    URL.revokeObjectURL(url);
                  } catch {
                    setFeedback({ type: 'err', text: 'Falha ao exportar base Excel (.xlsx).' });
                  } finally {
                    setXlsxBusy(false);
                  }
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-semibold shadow-sm transition-colors"
                title="Exportar hierarquia ISA-95 e pontos de aquisição em Excel (.xlsx)"
              >
                <Download className="w-3.5 h-3.5" />
                Exportar Excel
              </button>

              <label
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold shadow-sm transition-colors cursor-pointer ${
                  xlsxBusy ? 'opacity-50 pointer-events-none' : ''
                }`}
                title="Importar planilha .xlsx editada (renomear, ajustar/criar níveis e configurar aquisição)"
              >
                <Upload className="w-3.5 h-3.5" />
                Importar Excel
                <input
                  type="file"
                  accept=".xlsx"
                  className="hidden"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (!file) return;
                    setXlsxBusy(true);
                    setFeedback(null);
                    setXlsxSummary(null);
                    try {
                      const b64 = await new Promise<string>((resolve, reject) => {
                        const reader = new FileReader();
                        reader.onload = () => resolve(String(reader.result || ''));
                        reader.onerror = () => reject(new Error('Falha ao ler arquivo'));
                        reader.readAsDataURL(file);
                      });
                      const preview = await importCatalogXlsx(b64, true);
                      if (preview.errors.length > 0) {
                        setXlsxSummary(preview);
                        setFeedback({
                          type: 'err',
                          text: `Validação encontrou ${preview.errors.length} erro(s). Nenhuma alteração foi gravada.`,
                        });
                        return;
                      }
                      const applied = await importCatalogXlsx(b64, false);
                      setXlsxSummary(applied);
                      setFeedback({
                        type: 'ok',
                        text: `Importação aplicada: ${applied.enterprises_upserted} empresas, ${applied.plants_upserted} usinas, ${applied.units_upserted} unidades, ${applied.equipments_upserted} equipamentos e ${applied.tags_upserted} tags.`,
                      });
                      window.dispatchEvent(new CustomEvent('lakehouse:catalog-updated'));
                      await loadAll();
                    } catch {
                      setFeedback({ type: 'err', text: 'Falha ao importar planilha Excel (.xlsx).' });
                    } finally {
                      setXlsxBusy(false);
                    }
                  }}
                />
              </label>
            </div>
          </div>

          {xlsxSummary && (xlsxSummary.errors.length > 0 || xlsxSummary.warnings.length > 0) && (
            <div className="px-6 py-3 bg-amber-50 border-b border-amber-200 text-xs text-amber-900 space-y-1">
              {xlsxSummary.errors.map((err, idx) => (
                <div key={`err-${idx}`} className="text-rose-700 font-medium">• {err}</div>
              ))}
              {xlsxSummary.warnings.map((w, idx) => (
                <div key={`warn-${idx}`}>• {w}</div>
              ))}
            </div>
          )}

          <div className="px-6 py-3 bg-slate-50/80 border-b border-slate-100 flex flex-wrap items-center gap-3 text-xs">
            <div className="flex items-center gap-1.5">
              <span className="font-semibold text-slate-600">Usina:</span>
              <select
                value={catalogPlantFilter}
                onChange={(e) => {
                  setCatalogPlantFilter(e.target.value);
                  setCatalogUnitFilter('');
                  setCatalogEquipFilter('');
                  setCatalogLimit(100);
                }}
                className="px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-xs"
              >
                <option value="">Todas ({catalogPlants.length})</option>
                {catalogPlants.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.active}/{p.total})
                  </option>
                ))}
              </select>
              {catalogPlantFilter && (
                <>
                  <button
                    type="button"
                    disabled={togglingScope}
                    onClick={() =>
                      handleToggleCatalogScope(
                        'PLANT',
                        catalogPlantFilter,
                        true,
                        `Usina ${catalogPlants.find((p) => p.id === catalogPlantFilter)?.name || catalogPlantFilter}`
                      )
                    }
                    className="px-2 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-semibold"
                  >
                    Habilitar Usina
                  </button>
                  <button
                    type="button"
                    disabled={togglingScope}
                    onClick={() =>
                      handleToggleCatalogScope(
                        'PLANT',
                        catalogPlantFilter,
                        false,
                        `Usina ${catalogPlants.find((p) => p.id === catalogPlantFilter)?.name || catalogPlantFilter}`
                      )
                    }
                    className="px-2 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white font-semibold"
                  >
                    Desabilitar Usina
                  </button>
                  <button
                    type="button"
                    disabled={togglingScope}
                    onClick={() =>
                      setRenamingNode({
                        scope: 'PLANT',
                        id: catalogPlantFilter,
                        name: catalogPlants.find((p) => p.id === catalogPlantFilter)?.name || '',
                      })
                    }
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white border border-slate-200 hover:border-blue-400 text-slate-700 font-semibold"
                    title="Renomear usina"
                  >
                    <Pencil className="w-3 h-3" />
                    Renomear
                  </button>
                </>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              <span className="font-semibold text-slate-600">Unidade/Nó:</span>
              <select
                value={catalogUnitFilter}
                onChange={(e) => {
                  setCatalogUnitFilter(e.target.value);
                  setCatalogEquipFilter('');
                  setCatalogLimit(100);
                }}
                className="px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-xs max-w-[220px]"
              >
                <option value="">Todas ({catalogUnits.length})</option>
                {catalogUnits.map((u) => (
                  <option key={u.id} value={u.id}>
                    {catalogPlantFilter ? u.name : `${u.plantName} › ${u.name}`} ({u.active}/{u.total})
                  </option>
                ))}
              </select>
              {catalogUnitFilter && (
                <>
                  <button
                    type="button"
                    disabled={togglingScope}
                    onClick={() =>
                      handleToggleCatalogScope(
                        'UNIT',
                        catalogUnitFilter,
                        true,
                        `Nó ${catalogUnits.find((u) => u.id === catalogUnitFilter)?.name || catalogUnitFilter}`
                      )
                    }
                    className="px-2 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-semibold"
                  >
                    Habilitar Nó
                  </button>
                  <button
                    type="button"
                    disabled={togglingScope}
                    onClick={() =>
                      handleToggleCatalogScope(
                        'UNIT',
                        catalogUnitFilter,
                        false,
                        `Nó ${catalogUnits.find((u) => u.id === catalogUnitFilter)?.name || catalogUnitFilter}`
                      )
                    }
                    className="px-2 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white font-semibold"
                  >
                    Desabilitar Nó
                  </button>
                  <button
                    type="button"
                    disabled={togglingScope}
                    onClick={() =>
                      setRenamingNode({
                        scope: 'UNIT',
                        id: catalogUnitFilter,
                        name: catalogUnits.find((u) => u.id === catalogUnitFilter)?.name || '',
                      })
                    }
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white border border-slate-200 hover:border-blue-400 text-slate-700 font-semibold"
                    title="Renomear unidade/nível"
                  >
                    <Pencil className="w-3 h-3" />
                    Renomear
                  </button>
                </>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              <span className="font-semibold text-slate-600">Equipamento:</span>
              <select
                value={catalogEquipFilter}
                onChange={(e) => {
                  setCatalogEquipFilter(e.target.value);
                  setCatalogLimit(100);
                }}
                className="px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-xs max-w-[220px]"
              >
                <option value="">Todos ({catalogEquipments.length})</option>
                {catalogEquipments.map((eq) => (
                  <option key={eq.id} value={eq.id}>
                    {eq.name} ({eq.active}/{eq.total})
                  </option>
                ))}
              </select>
              {catalogEquipFilter && (
                <>
                  <button
                    type="button"
                    disabled={togglingScope}
                    onClick={() =>
                      handleToggleCatalogScope(
                        'EQUIPMENT',
                        catalogEquipFilter,
                        true,
                        `Equipamento ${catalogEquipments.find((e) => e.id === catalogEquipFilter)?.name || catalogEquipFilter}`
                      )
                    }
                    className="px-2 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-semibold"
                  >
                    Habilitar Equip.
                  </button>
                  <button
                    type="button"
                    disabled={togglingScope}
                    onClick={() =>
                      handleToggleCatalogScope(
                        'EQUIPMENT',
                        catalogEquipFilter,
                        false,
                        `Equipamento ${catalogEquipments.find((e) => e.id === catalogEquipFilter)?.name || catalogEquipFilter}`
                      )
                    }
                    className="px-2 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white font-semibold"
                  >
                    Desabilitar Equip.
                  </button>
                  <button
                    type="button"
                    disabled={togglingScope}
                    onClick={() =>
                      setRenamingNode({
                        scope: 'EQUIPMENT',
                        id: catalogEquipFilter,
                        name: catalogEquipments.find((e) => e.id === catalogEquipFilter)?.rawName || '',
                      })
                    }
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white border border-slate-200 hover:border-blue-400 text-slate-700 font-semibold"
                    title="Renomear equipamento/nó"
                  >
                    <Pencil className="w-3 h-3" />
                    Renomear
                  </button>
                </>
              )}
            </div>
          </div>

          {renamingNode && (
            <div className="px-6 py-2.5 bg-blue-50/90 border-b border-blue-200 flex flex-wrap items-center gap-2 text-xs">
              <span className="font-semibold text-blue-900">
                Renomear {renamingNode.scope === 'PLANT' ? 'Usina' : renamingNode.scope === 'UNIT' ? 'Nível/Unidade' : 'Nó/Equipamento'}:
              </span>
              <input
                type="text"
                value={renamingNode.name}
                onChange={(e) => setRenamingNode({ ...renamingNode, name: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleSaveRenameNode();
                  if (e.key === 'Escape') setRenamingNode(null);
                }}
                className="px-2.5 py-1 bg-white border border-blue-300 rounded-lg text-xs w-64"
                autoFocus
              />
              <button
                type="button"
                disabled={togglingScope || !renamingNode.name.trim()}
                onClick={handleSaveRenameNode}
                className="px-3 py-1 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-semibold"
              >
                Salvar nome
              </button>
              <button
                type="button"
                onClick={() => setRenamingNode(null)}
                className="px-2.5 py-1 rounded-lg bg-white border border-slate-200 text-slate-600 font-semibold"
              >
                Cancelar
              </button>
            </div>
          )}

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-500 uppercase tracking-wider border-b border-slate-200">
                <tr>
                  <th className="px-5 py-3">Ponto / Hierarquia ISA-95</th>
                  <th className="px-5 py-3">Tipo</th>
                  <th className="px-5 py-3">Endereço (`source_node_id`)</th>
                  <th className="px-5 py-3">Polling</th>
                  <th className="px-5 py-3">Última Leitura</th>
                  <th className="px-5 py-3 text-right">Status / Coleta</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredCatalog.slice(0, catalogLimit).map((row) => (
                  <tr key={row.tag_id} className={`hover:bg-slate-50/70 ${row.enabled ? '' : 'opacity-60 bg-slate-50/40'}`}>
                    <td className="px-5 py-3">
                      {editingTagRow?.tagId === row.tag_id ? (
                        <div className="flex items-center gap-1.5">
                          <input
                            type="text"
                            value={editingTagRow.description}
                            onChange={(e) =>
                              setEditingTagRow({ ...editingTagRow, description: e.target.value })
                            }
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && editingTagRow.description.trim()) {
                                handleUpdateTagInline(row.tag_id, {
                                  description: editingTagRow.description.trim(),
                                });
                              }
                              if (e.key === 'Escape') setEditingTagRow(null);
                            }}
                            className="px-2 py-0.5 bg-white border border-blue-300 rounded text-xs w-52"
                            autoFocus
                          />
                          <button
                            type="button"
                            disabled={togglingScope || !editingTagRow.description.trim()}
                            onClick={() =>
                              handleUpdateTagInline(row.tag_id, {
                                description: editingTagRow.description.trim(),
                              })
                            }
                            className="px-2 py-0.5 rounded bg-blue-600 text-white text-[11px] font-semibold"
                          >
                            Salvar
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingTagRow(null)}
                            className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 text-[11px]"
                          >
                            ✕
                          </button>
                        </div>
                      ) : (
                        <div className="flex items-center gap-1.5">
                          <span className="font-semibold text-slate-800">{row.description || row.tag_id}</span>
                          <button
                            type="button"
                            onClick={() =>
                              setEditingTagRow({ tagId: row.tag_id, description: row.description || row.tag_id })
                            }
                            className="p-0.5 rounded text-slate-400 hover:text-blue-600 hover:bg-blue-50"
                            title="Renomear ponto"
                          >
                            <Pencil className="w-3 h-3" />
                          </button>
                        </div>
                      )}
                      <div className="text-[11px] text-slate-400">
                        {row.plant_name}{row.unit_name ? ` › ${row.unit_name}` : ''} › {row.equipment_path || row.equipment_name}
                      </div>
                      <div className="text-[10px] font-mono text-slate-400">{row.tag_id}</div>
                    </td>
                    <td className="px-5 py-3">
                      <select
                        value={row.tag_type}
                        disabled={togglingScope}
                        onChange={(e) =>
                          handleUpdateTagInline(row.tag_id, {
                            tag_type: e.target.value as 'ANALOG' | 'DIGITAL',
                          })
                        }
                        className={`px-2 py-1 rounded-lg text-[11px] font-semibold border cursor-pointer ${
                          row.tag_type === 'DIGITAL'
                            ? 'bg-indigo-50 text-indigo-700 border-indigo-200'
                            : 'bg-sky-50 text-sky-700 border-sky-200'
                        }`}
                      >
                        <option value="ANALOG">ANALOG</option>
                        <option value="DIGITAL">DIGITAL</option>
                      </select>
                    </td>
                    <td className="px-5 py-3 font-mono text-slate-700">
                      <div className="flex items-center gap-1.5">
                        <span>{row.source_node_id}</span>
                        {row.is_duplicate_address && (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200 text-[10px] font-sans font-semibold">
                            <AlertTriangle className="w-3 h-3" />
                            Duplicado
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-5 py-3 font-mono text-slate-600">
                      {row.sampling_interval_ms} ms
                    </td>
                    <td className="px-5 py-3 text-slate-500">
                      {row.latest_timestamp ? formatIsoShort(row.latest_timestamp) : 'Sem leitura'}
                    </td>
                    <td className="px-5 py-3 text-right">
                      <button
                        type="button"
                        disabled={togglingScope}
                        onClick={() =>
                          handleToggleCatalogScope('TAG', row.tag_id, !row.enabled, `Ponto ${row.tag_id}`)
                        }
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors disabled:opacity-50 ${
                          row.enabled
                            ? 'bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-rose-50 hover:text-rose-700 hover:border-rose-200'
                            : 'bg-slate-100 text-slate-600 border border-slate-200 hover:bg-emerald-50 hover:text-emerald-700 hover:border-emerald-200'
                        }`}
                        title={
                          row.enabled
                            ? 'Clique para desabilitar (oculta na aplicação, remove da coleta e das métricas)'
                            : 'Clique para habilitar (exibe na aplicação e inclui na coleta)'
                        }
                      >
                        <Power className="w-3 h-3" />
                        {row.enabled ? 'Habilitado' : 'Desabilitado'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {filteredCatalog.length > catalogLimit && (
            <div className="px-6 py-3 border-t border-slate-100 bg-slate-50/60 flex items-center justify-between text-xs text-slate-500">
              <span>
                Exibindo {catalogLimit} de {filteredCatalog.length} pontos
              </span>
              <button
                type="button"
                onClick={() => setCatalogLimit((n) => n + 100)}
                className="px-3 py-1.5 rounded-lg bg-white border border-slate-200 hover:border-blue-400 font-semibold text-slate-700"
              >
                Carregar mais 100
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
