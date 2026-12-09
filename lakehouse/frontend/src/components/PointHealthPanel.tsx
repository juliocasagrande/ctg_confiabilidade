import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertOctagon,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Cpu,
  Database,
  FileWarning,
  Filter,
  HelpCircle,
  History,
  RefreshCw,
  Search,
  Server,
  ShieldAlert,
  SlidersHorizontal,
  Wrench,
} from 'lucide-react';
import { fetchPointHealthDetail } from '../services/api';
import {
  AggregationMode,
  PointHealthDetail,
  TagCatalogItem,
  TreeNodeSelection,
} from '../types/industrial';
import {
  AGGREGATION_MODE_LABELS,
  getOriginPlatform,
  getTagHealthStatus,
  PointHealthCategory,
} from '../utils/pointHealth';
import { TelemetryChart } from './TelemetryChart';

interface PointHealthPanelProps {
  tags: TagCatalogItem[];
  visibleTags: TagCatalogItem[];
  selection: TreeNodeSelection;
  onSelectTagInTree: (tag: TagCatalogItem) => void;
  onChangeAggregationMode?: (tagId: string, mode: AggregationMode) => void;
}

type PlatformFilter = 'ALL' | 'PI System' | 'MDM';
type HealthFilter = 'ALL' | 'DEFECTIVE' | 'GOOD' | 'BAD' | 'STALE' | 'NOT_GOOD';

function formatDowntime(minutes: number | null): string {
  if (minutes === null || minutes <= 0) return 'Operando sem interrupção';
  if (minutes < 60) return `Há ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const remMin = minutes % 60;
  if (hours < 24) {
    return `Há ${hours}h ${remMin > 0 ? `${remMin}min` : ''}`.trim();
  }
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return `Há ${days}d ${remHours}h`;
}

function formatDateTimePtBr(iso: string | null): string {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return iso;
  }
}

export const PointHealthPanel: React.FC<PointHealthPanelProps> = ({
  tags,
  visibleTags,
  selection,
  onSelectTagInTree,
  onChangeAggregationMode,
}) => {
  const [platformFilter, setPlatformFilter] = useState<PlatformFilter>('ALL');
  const [healthFilter, setHealthFilter] = useState<HealthFilter>('ALL');
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedTagId, setSelectedTagId] = useState<string | null>(null);
  const [detail, setDetail] = useState<PointHealthDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  // Sincroniza quando o usuário clica diretamente sobre um ponto na árvore ISA-95 à esquerda
  useEffect(() => {
    if (selection.kind === 'TAG') {
      setSelectedTagId(selection.id);
    }
  }, [selection]);

  // Lista enriquecida com diagnóstico rápido para a tabela
  const enrichedVisibleTags = useMemo(() => {
    return visibleTags.map((tag) => {
      const health = getTagHealthStatus(tag);
      const platform = getOriginPlatform(tag);
      return {
        tag,
        health,
        platform,
      };
    });
  }, [visibleTags]);

  // Seleciona automaticamente o primeiro ponto defeituoso (ou o primeiro disponível) ao trocar de nó na árvore
  useEffect(() => {
    if (selection.kind === 'TAG') return;
    if (enrichedVisibleTags.length === 0) {
      setSelectedTagId(null);
      return;
    }
    const currentStillVisible = enrichedVisibleTags.some(
      (item) => item.tag.tag_id === selectedTagId
    );
    if (!currentStillVisible) {
      const firstDefective = enrichedVisibleTags.find((item) => item.health.isDefective);
      setSelectedTagId(
        firstDefective ? firstDefective.tag.tag_id : enrichedVisibleTags[0].tag.tag_id
      );
    }
  }, [enrichedVisibleTags, selection.kind, selectedTagId]);

  // Busca histórico detalhado do ponto selecionado
  const loadPointDetail = (tagId: string) => {
    setLoadingDetail(true);
    fetchPointHealthDetail(tagId)
      .then((res) => setDetail(res))
      .catch((err) => console.error('Erro ao carregar saúde do ponto:', err))
      .finally(() => setLoadingDetail(false));
  };

  useEffect(() => {
    if (!selectedTagId) {
      setDetail(null);
      return;
    }
    loadPointDetail(selectedTagId);
  }, [selectedTagId]);

  // KPIs globais e do escopo selecionado
  const kpis = useMemo(() => {
    let total = 0;
    let good = 0;
    let bad = 0;
    let stale = 0;
    let notGood = 0;
    let piTotal = 0;
    let piDefective = 0;
    let mdmTotal = 0;
    let mdmDefective = 0;

    for (const item of enrichedVisibleTags) {
      total++;
      if (item.health.status === 'GOOD') good++;
      else if (item.health.status === 'BAD') bad++;
      else if (item.health.status === 'STALE') stale++;
      else notGood++;

      if (item.platform === 'PI System') {
        piTotal++;
        if (item.health.isDefective) piDefective++;
      } else {
        mdmTotal++;
        if (item.health.isDefective) mdmDefective++;
      }
    }

    const defective = bad + stale + notGood;
    const healthRate = total > 0 ? ((good / total) * 100).toFixed(1) : '100.0';

    return {
      total,
      good,
      defective,
      bad,
      stale,
      notGood,
      healthRate,
      piTotal,
      piDefective,
      mdmTotal,
      mdmDefective,
    };
  }, [enrichedVisibleTags]);

  const filteredRows = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return enrichedVisibleTags.filter(({ tag, health, platform }) => {
      if (platformFilter !== 'ALL' && platform !== platformFilter) return false;
      if (healthFilter === 'DEFECTIVE' && !health.isDefective) return false;
      if (healthFilter === 'GOOD' && health.status !== 'GOOD') return false;
      if (healthFilter === 'BAD' && health.status !== 'BAD') return false;
      if (healthFilter === 'STALE' && health.status !== 'STALE') return false;
      if (healthFilter === 'NOT_GOOD' && health.status !== 'NOT_GOOD') return false;
      if (!q) return true;
      return (
        tag.tag_id.toLowerCase().includes(q) ||
        tag.description.toLowerCase().includes(q) ||
        tag.equipment_id.toLowerCase().includes(q)
      );
    });
  }, [enrichedVisibleTags, platformFilter, healthFilter, searchTerm]);

  const selectedTagObj = useMemo(
    () => tags.find((t) => t.tag_id === selectedTagId) || null,
    [tags, selectedTagId]
  );

  const renderStatusBadge = (status: PointHealthCategory) => {
    switch (status) {
      case 'GOOD':
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
            <span className="w-2 h-2 rounded-full bg-emerald-500" />
            Good (Normal)
          </span>
        );
      case 'BAD':
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-rose-50 text-rose-700 border border-rose-200">
            <span className="w-2 h-2 rounded-full bg-rose-600 animate-pulse" />
            Bad (Falha / Off-Scan)
          </span>
        );
      case 'STALE':
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-800 border border-amber-200">
            <span className="w-2 h-2 rounded-full bg-rose-500" />
            Stale (Congelado)
          </span>
        );
      case 'NOT_GOOD':
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-orange-50 text-orange-800 border border-orange-200">
            <span className="w-2 h-2 rounded-full bg-rose-500" />
            Not Good (Incerto)
          </span>
        );
    }
  };

  return (
    <div className="space-y-6">
      {/* Cabeçalho da Página de Saúde dos Pontos PI e MDM */}
      <div className="bg-white border border-slate-200/90 rounded-2xl p-5 shadow-xs flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <span className="p-2 rounded-xl bg-blue-50 text-blue-600 border border-blue-100">
              <Activity className="w-5 h-5" />
            </span>
            <div>
              <h2 className="text-lg font-bold text-slate-900 tracking-tight">
                Saúde dos Pontos — OSIsoft PI System & MDM Hidrologia
              </h2>
              <p className="text-xs text-slate-500">
                Navegue pela árvore ISA-95 à esquerda ({' '}
                <span className="inline-flex items-center gap-1 font-semibold text-emerald-700">
                  <span className="w-2 h-2 rounded-full bg-emerald-500" /> Bolinha Verde = Sem falhas
                </span>{' '}
                ·{' '}
                <span className="inline-flex items-center gap-1 font-semibold text-rose-700">
                  <span className="w-2 h-2 rounded-full bg-rose-500" /> Bolinha Vermelha = Bad / Stale / Not Good
                </span>{' '}
                ) e clique em qualquer ponto para inspecionar quando parou de funcionar e seu histórico.
              </p>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <span className="px-3 py-1.5 rounded-xl bg-slate-100 text-slate-700 text-xs font-medium">
            Escopo:{' '}
            <strong className="text-slate-900">
              {selection.kind === 'ALL' ? 'Todos os Ativos' : selection.label}
            </strong>
          </span>
          {selectedTagId && (
            <button
              type="button"
              onClick={() => loadPointDetail(selectedTagId)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 transition-colors"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingDetail ? 'animate-spin text-blue-600' : ''}`} />
              Atualizar Diagnóstico
            </button>
          )}
        </div>
      </div>

      {/* Cards de Resumo de Saúde PI & MDM */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs flex items-center justify-between">
          <div>
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Índice de Saúde (Escopo)
            </span>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="text-2xl font-bold text-slate-900 tabular-nums">
                {kpis.healthRate}%
              </span>
              <span className="text-xs text-emerald-600 font-semibold">
                {kpis.good} de {kpis.total} OK
              </span>
            </div>
            <p className="text-[11px] text-slate-500 mt-1">
               Qualidade Good (192) em tempo real
            </p>
          </div>
          <div className="w-10 h-10 rounded-xl bg-emerald-50 border border-emerald-200 flex items-center justify-center text-emerald-600">
            <CheckCircle2 className="w-5 h-5" />
          </div>
        </div>

        <div className="bg-white border border-rose-200/80 rounded-2xl p-4 shadow-xs flex items-center justify-between">
          <div>
            <span className="text-xs font-semibold uppercase tracking-wider text-rose-500">
              Pontos Defeituosos
            </span>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="text-2xl font-bold text-rose-600 tabular-nums">
                {kpis.defective}
              </span>
              <span className="text-xs text-slate-500">
                Bad: {kpis.bad} · Stale: {kpis.stale} · Not Good: {kpis.notGood}
              </span>
            </div>
            <p className="text-[11px] text-rose-600/80 mt-1">
              Sinalizados com bolinha vermelha na árvore
            </p>
          </div>
          <div className="w-10 h-10 rounded-xl bg-rose-50 border border-rose-200 flex items-center justify-center text-rose-600">
            <AlertOctagon className="w-5 h-5" />
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs flex items-center justify-between">
          <div>
            <span className="text-xs font-semibold uppercase tracking-wider text-blue-600">
              Saúde OSIsoft PI System
            </span>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="text-2xl font-bold text-slate-900 tabular-nums">
                {kpis.piTotal - kpis.piDefective}/{kpis.piTotal}
              </span>
              <span
                className={`text-xs font-semibold ${
                  kpis.piDefective > 0 ? 'text-rose-600' : 'text-emerald-600'
                }`}
              >
                {kpis.piDefective > 0 ? `${kpis.piDefective} com falha` : '100% Saudável'}
              </span>
            </div>
            <p className="text-[11px] text-slate-500 mt-1">
              Interfaces PI Web API / OPC DA / Modbus
            </p>
          </div>
          <div className="w-10 h-10 rounded-xl bg-blue-50 border border-blue-200 flex items-center justify-center text-blue-600">
            <Server className="w-5 h-5" />
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs flex items-center justify-between">
          <div>
            <span className="text-xs font-semibold uppercase tracking-wider text-purple-600">
              Saúde MDM & Hidrologia
            </span>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="text-2xl font-bold text-slate-900 tabular-nums">
                {kpis.mdmTotal - kpis.mdmDefective}/{kpis.mdmTotal}
              </span>
              <span
                className={`text-xs font-semibold ${
                  kpis.mdmDefective > 0 ? 'text-rose-600' : 'text-emerald-600'
                }`}
              >
                {kpis.mdmDefective > 0 ? `${kpis.mdmDefective} com falha` : '100% Saudável'}
              </span>
            </div>
            <p className="text-[11px] text-slate-500 mt-1">
              Medição telemétrica, sub-bacias e totalizadores
            </p>
          </div>
          <div className="w-10 h-10 rounded-xl bg-purple-50 border border-purple-200 flex items-center justify-center text-purple-600">
            <Database className="w-5 h-5" />
          </div>
        </div>
      </div>

      {/* Painel Principal Dividido: Lista de Pontos (Esquerda) + Diagnóstico & Histórico Quando Parou de Funcionar (Direita) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Coluna de Pontos do Nó Selecionado */}
        <div className="xl:col-span-5 bg-white border border-slate-200 rounded-2xl shadow-xs overflow-hidden flex flex-col">
          <div className="p-4 border-b border-slate-100 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <Filter className="w-4 h-4 text-blue-600" />
                Pontos Monitorados ({filteredRows.length})
              </h3>
              <div className="flex items-center gap-1">
                {(['ALL', 'PI System', 'MDM'] as PlatformFilter[]).map((plat) => (
                  <button
                    key={plat}
                    type="button"
                    onClick={() => setPlatformFilter(plat)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors ${
                      platformFilter === plat
                        ? 'bg-slate-900 text-white'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                    }`}
                  >
                    {plat === 'ALL' ? 'PI + MDM' : plat}
                  </button>
                ))}
              </div>
            </div>

            {/* Filtro por Status de Saúde */}
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: 'ALL', label: `Todos (${kpis.total})` },
                  { id: 'DEFECTIVE', label: `Defeituosos (${kpis.defective})` },
                  { id: 'BAD', label: `Bad (${kpis.bad})` },
                  { id: 'STALE', label: `Stale (${kpis.stale})` },
                  { id: 'NOT_GOOD', label: `Not Good (${kpis.notGood})` },
                  { id: 'GOOD', label: `Saudáveis (${kpis.good})` },
                ] as { id: HealthFilter; label: string }[]
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setHealthFilter(item.id)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors ${
                    healthFilter === item.id
                      ? item.id === 'DEFECTIVE' || item.id === 'BAD' || item.id === 'STALE' || item.id === 'NOT_GOOD'
                        ? 'bg-rose-600 text-white'
                        : 'bg-blue-600 text-white'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>

            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Filtrar ponto por tag, descrição ou equipamento..."
                className="w-full pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
              />
            </div>
          </div>

          <div className="divide-y divide-slate-100 max-h-[680px] overflow-y-auto">
            {filteredRows.length === 0 ? (
              <div className="p-8 text-center text-slate-400 text-xs">
                Nenhum ponto encontrado com os filtros selecionados.
              </div>
            ) : (
              filteredRows.map(({ tag, health, platform }) => {
                const isSelected = tag.tag_id === selectedTagId;
                return (
                  <button
                    key={tag.tag_id}
                    type="button"
                    onClick={() => {
                      setSelectedTagId(tag.tag_id);
                      onSelectTagInTree(tag);
                    }}
                    className={`w-full text-left px-4 py-3 flex items-start gap-3 transition-colors ${
                      isSelected
                        ? 'bg-blue-50/90 border-l-4 border-l-blue-600'
                        : health.isDefective
                        ? 'bg-rose-50/25 hover:bg-rose-50/60'
                        : 'hover:bg-slate-50'
                    }`}
                  >
                    {/* Bolinha Verde ou Vermelha */}
                    <span
                      className={`mt-1 w-3 h-3 rounded-full shrink-0 ${
                        health.isDefective
                          ? 'bg-rose-500 ring-4 ring-rose-100'
                          : 'bg-emerald-500 ring-4 ring-emerald-50'
                      }`}
                      title={health.statusLabel}
                    />

                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-slate-900 truncate">
                          {tag.description}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-bold shrink-0 ${
                            platform === 'MDM'
                              ? 'bg-purple-100 text-purple-800'
                              : 'bg-blue-100 text-blue-800'
                          }`}
                        >
                          {platform}
                        </span>
                      </div>

                      <div className="text-[11px] font-mono text-slate-500 truncate mt-0.5">
                        {tag.tag_id}
                      </div>

                      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                        <span
                          className={`font-semibold ${
                            health.isDefective ? 'text-rose-600' : 'text-emerald-600'
                          }`}
                        >
                          {health.statusLabel}
                        </span>
                        <span className="text-slate-400 tabular-nums">
                          {health.isDefective
                            ? `Parou há ${health.ageMinutes > 0 ? `${health.ageMinutes} min` : 'instantes'}`
                            : `Última leitura: ${
                                tag.latest_value !== null
                                  ? `${Number(tag.latest_value).toFixed(2)} ${tag.engineering_unit}`
                                  : 'OK'
                              }`}
                        </span>
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Coluna de Detalhes e Histórico do Ponto Selecionado */}
        <div className="xl:col-span-7 space-y-5">
          {!detail ? (
            <div className="bg-white border border-slate-200 rounded-2xl p-12 text-center text-slate-400 text-sm">
              {loadingDetail
                ? 'Carregando histórico e diagnóstico de saúde do ponto...'
                : 'Selecione um ponto na árvore ISA-95 ou na lista ao lado para visualizar o histórico de saúde e quando parou de funcionar.'}
            </div>
          ) : (
            <>
              {/* Card de Cabeçalho e Status do Ponto */}
              <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs space-y-5">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      {renderStatusBadge(detail.health_status)}
                      <span
                        className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold ${
                          getOriginPlatform(detail) === 'MDM'
                            ? 'bg-purple-100 text-purple-800 border border-purple-200'
                            : 'bg-blue-100 text-blue-800 border border-blue-200'
                        }`}
                      >
                        Origem: {getOriginPlatform(detail)} ({detail.source_system})
                      </span>
                      {detail.tag_type === 'ANALOG' && (
                        <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-700 border border-slate-200">
                          Agregação: {AGGREGATION_MODE_LABELS[detail.aggregation_mode || 'AVG']}
                        </span>
                      )}
                    </div>
                    <h3 className="text-xl font-bold text-slate-900 pt-1">
                      {detail.description}
                    </h3>
                    <p className="text-xs font-mono text-slate-500">
                      Tag ID: <strong className="text-slate-700">{detail.tag_id}</strong> · Endereço
                      Fonte: <strong className="text-slate-700">{detail.source_node_id}</strong>
                    </p>
                    <p className="text-xs text-slate-500">
                      Localização ISA-95: <strong>CTG Brasil</strong>{' '}
                      → <strong>{detail.plant_name || 'Usina'}</strong> →{' '}
                      <strong>{detail.unit_name || 'Unidade'}</strong> →{' '}
                      <strong>{detail.equipment_name || detail.equipment_id}</strong>
                    </p>
                  </div>

                  <div className="text-right bg-slate-50 border border-slate-200/80 rounded-xl px-4 py-3">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                      Disponibilidade (24h)
                    </span>
                    <span
                      className={`text-2xl font-bold tabular-nums ${
                        detail.availability_24h_pct >= 99
                          ? 'text-emerald-600'
                          : detail.availability_24h_pct >= 90
                          ? 'text-amber-600'
                          : 'text-rose-600'
                      }`}
                    >
                      {detail.availability_24h_pct.toFixed(1)}%
                    </span>
                    <span className="block text-[11px] text-slate-500">
                      Código OPC/PI: {detail.quality_code} ({detail.quality_label})
                    </span>
                  </div>
                </div>

                {/* Quadro Resumo: Quando Parou de Funcionar, Tempo Inoperante e Último Valor Válido */}
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <div
                    className={`p-3.5 rounded-xl border ${
                      detail.health_status === 'GOOD'
                        ? 'bg-emerald-50/50 border-emerald-200/80'
                        : 'bg-rose-50/70 border-rose-200'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 text-xs font-bold text-slate-700">
                      <Clock
                        className={`w-4 h-4 ${
                          detail.health_status === 'GOOD' ? 'text-emerald-600' : 'text-rose-600'
                        }`}
                      />
                      Quando Parou de Funcionar
                    </div>
                    <div className="mt-1.5 text-sm font-bold text-slate-900">
                      {detail.stopped_working_at
                        ? formatDateTimePtBr(detail.stopped_working_at)
                        : 'Em operação normal'}
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5">
                      {detail.stopped_working_at
                        ? 'Início da perda de qualidade / congelamento'
                        : 'Recebendo pacotes dentro do scan esperado'}
                    </div>
                  </div>

                  <div className="p-3.5 rounded-xl border border-slate-200 bg-slate-50/70">
                    <div className="flex items-center gap-1.5 text-xs font-bold text-slate-700">
                      <AlertTriangle
                        className={`w-4 h-4 ${
                          detail.downtime_minutes ? 'text-amber-600' : 'text-slate-400'
                        }`}
                      />
                      Tempo de Indisponibilidade
                    </div>
                    <div className="mt-1.5 text-sm font-bold text-slate-900">
                      {formatDowntime(detail.downtime_minutes)}
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5">
                      Scan configurado: {(detail.sampling_interval_ms / 1000).toFixed(0)}s · ExcMax:{' '}
                      {detail.pi_excmax_sec}s
                    </div>
                  </div>

                  <div className="p-3.5 rounded-xl border border-slate-200 bg-slate-50/70">
                    <div className="flex items-center gap-1.5 text-xs font-bold text-slate-700">
                      <Cpu className="w-4 h-4 text-blue-600" />
                      Último Valor Bom (Good)
                    </div>
                    <div className="mt-1.5 text-sm font-bold text-slate-900 tabular-nums">
                      {detail.last_good_value !== null
                        ? `${Number(detail.last_good_value).toFixed(2)} ${detail.engineering_unit}`
                        : '—'}
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5">
                      Em: {formatDateTimePtBr(detail.last_good_timestamp)}
                    </div>
                  </div>
                </div>

                {/* Diagnóstico de Causa Raiz e Ação Recomendada */}
                <div
                  className={`p-4 rounded-xl border space-y-2 ${
                    detail.health_status === 'GOOD'
                      ? 'bg-slate-50 border-slate-200'
                      : 'bg-rose-50/40 border-rose-200'
                  }`}
                >
                  <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-700">
                    <ShieldAlert
                      className={`w-4 h-4 ${
                        detail.health_status === 'GOOD' ? 'text-emerald-600' : 'text-rose-600'
                      }`}
                    />
                    Diagnóstico Automático de Saúde ({getOriginPlatform(detail)})
                  </div>
                  <p className="text-xs text-slate-800 font-medium leading-relaxed">
                    {detail.diagnostic_summary}
                  </p>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1 text-xs">
                    <div className="bg-white/90 p-3 rounded-lg border border-slate-200/80">
                      <span className="font-bold text-slate-700 flex items-center gap-1.5 mb-1">
                        <HelpCircle className="w-3.5 h-3.5 text-amber-600" />
                        Causa Raiz Provável:
                      </span>
                      <span className="text-slate-600">{detail.root_cause}</span>
                    </div>
                    <div className="bg-white/90 p-3 rounded-lg border border-slate-200/80">
                      <span className="font-bold text-slate-700 flex items-center gap-1.5 mb-1">
                        <Wrench className="w-3.5 h-3.5 text-blue-600" />
                        Ação Recomendada:
                      </span>
                      <span className="text-slate-600">{detail.recommended_action}</span>
                    </div>
                  </div>
                </div>

                {/* Breve Histórico Cronológico de Eventos do Ponto */}
                <div className="space-y-3">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                    <History className="w-4 h-4 text-blue-600" />
                    Breve Histórico de Eventos do Ponto
                  </h4>
                  <div className="space-y-2.5 border-l-2 border-slate-200 ml-2 pl-4">
                    {detail.incidents.map((inc, idx) => (
                      <div
                        key={idx}
                        className="relative bg-slate-50/80 border border-slate-200/80 rounded-xl p-3 text-xs"
                      >
                        <span
                          className={`absolute -left-[23px] top-3.5 w-3 h-3 rounded-full border-2 border-white ${
                            inc.status === 'GOOD'
                              ? 'bg-emerald-500'
                              : inc.status === 'BAD'
                              ? 'bg-rose-600'
                              : 'bg-amber-500'
                          }`}
                        />
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-bold text-slate-800">{inc.title}</span>
                          <span className="font-mono text-[11px] text-slate-500">
                            {formatDateTimePtBr(inc.timestamp)}
                          </span>
                        </div>
                        <p className="text-slate-600 mt-1">{inc.detail}</p>
                        {inc.duration_label && (
                          <span className="inline-block mt-1.5 px-2 py-0.5 rounded bg-rose-100 text-rose-800 text-[10px] font-semibold">
                            Duração: {inc.duration_label}
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {/* Gráfico do Ponto com Lacuna Hachurada onde parou de funcionar / faltou dado */}
              {selectedTagObj && (
                <TelemetryChart
                  tags={[selectedTagObj]}
                  seriesByTag={{ [selectedTagObj.tag_id]: detail.series }}
                  onChangeAggregationMode={onChangeAggregationMode}
                />
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
