import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  Database,
  ExternalLink,
  Layers,
  Loader2,
  RefreshCw,
  Server,
  XCircle,
} from 'lucide-react';
import { fetchPipelineAnalysis } from '../services/api';
import { DagsterRunInfo, PipelineAnalysis } from '../types/industrial';

function formatIsoDateTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function formatLag(minutes: number | null): string {
  if (minutes == null) return 'Sem dados';
  if (minutes <= 2) return 'Em tempo real (< 2 min)';
  if (minutes < 60) return `Há ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `Há ${hours}h ${minutes % 60}m`;
  const days = Math.floor(hours / 24);
  return `Há ${days}d ${hours % 24}h`;
}

function getRunStatusStyle(status: string): {
  badge: string;
  label: string;
  Icon: React.ComponentType<{ className?: string }>;
} {
  switch (status) {
    case 'SUCCESS':
      return {
        badge: 'bg-emerald-50 text-emerald-700 border-emerald-200',
        label: 'Sucesso',
        Icon: CheckCircle2,
      };
    case 'FAILURE':
      return {
        badge: 'bg-red-50 text-red-700 border-red-200',
        label: 'Falha',
        Icon: XCircle,
      };
    case 'STARTED':
    case 'STARTING':
    case 'QUEUED':
      return {
        badge: 'bg-violet-50 text-violet-700 border-violet-200',
        label: status === 'QUEUED' ? 'Na fila' : 'Executando',
        Icon: Loader2,
      };
    default:
      return {
        badge: 'bg-slate-100 text-slate-700 border-slate-200',
        label: status,
        Icon: Clock,
      };
  }
}

export const PipelineAnalysisPanel: React.FC = () => {
  const [data, setData] = useState<PipelineAnalysis | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expandedRun, setExpandedRun] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchPipelineAnalysis();
      setData(res);
    } catch {
      setError('Falha ao carregar análise de funcionamento do pipeline.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const dagsterUiUrl = 'http://localhost:3000';

  if (loading && !data) {
    return (
      <div className="bg-white border border-slate-200/90 rounded-2xl p-10 text-center text-xs text-slate-500 flex items-center justify-center gap-2">
        <Loader2 className="w-4 h-4 animate-spin text-violet-600" />
        Carregando telemetria e histórico do pipeline...
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="bg-red-50 border border-red-200 rounded-2xl p-5 text-xs text-red-700 flex items-center justify-between">
        <span className="flex items-center gap-2">
          <AlertTriangle className="w-4 h-4" />
          {error}
        </span>
        <button
          type="button"
          onClick={load}
          className="px-3 py-1.5 rounded-lg bg-white border border-red-200 font-semibold hover:bg-red-100"
        >
          Tentar novamente
        </button>
      </div>
    );
  }

  if (!data) return null;

  const { layer_health, run_stats, dagster_runs, rules_summary, active_models, endpoints_health } = data;
  const silverModels = active_models.filter((m) => m.layer === 'SILVER');
  const goldModels = active_models.filter((m) => m.layer === 'GOLD');

  return (
    <div className="space-y-6">
      {/* KPIs de Saúde Operacional */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
        <div className="bg-white border border-slate-200/90 rounded-2xl p-4 shadow-sm">
          <div className="text-[10px] font-bold uppercase text-slate-400">Orquestrador Dagster</div>
          <div className="mt-1.5 flex items-center gap-2">
            <span
              className={`w-2.5 h-2.5 rounded-full ${
                data.dagster_online ? 'bg-emerald-500' : 'bg-amber-500'
              }`}
            />
            <span className="text-sm font-bold text-slate-800">
              {data.dagster_online ? 'Online' : 'Indisponível'}
            </span>
          </div>
          <a
            href={dagsterUiUrl}
            target="_blank"
            rel="noreferrer"
            className="mt-2 inline-flex items-center gap-1 text-[11px] font-semibold text-violet-600 hover:underline"
          >
            Abrir Dagster UI <ExternalLink className="w-3 h-3" />
          </a>
        </div>

        <div className="bg-white border border-slate-200/90 rounded-2xl p-4 shadow-sm">
          <div className="text-[10px] font-bold uppercase text-slate-400">Taxa de Sucesso</div>
          <div className="mt-1 text-xl font-bold font-mono text-slate-800">
            {run_stats.success_rate_pct != null ? `${run_stats.success_rate_pct}%` : '—'}
          </div>
          <div className="mt-1 text-[11px] text-slate-500">
            {run_stats.success_count} OK · {run_stats.failure_count} falhas ({run_stats.total_runs} runs)
          </div>
        </div>

        <div className="bg-white border border-slate-200/90 rounded-2xl p-4 shadow-sm">
          <div className="text-[10px] font-bold uppercase text-slate-400">Duração Média</div>
          <div className="mt-1 text-xl font-bold font-mono text-slate-800">
            {run_stats.avg_duration_sec != null ? `${run_stats.avg_duration_sec}s` : '—'}
          </div>
          <div className="mt-1 text-[11px] text-slate-500">
            {run_stats.running_count > 0
              ? `${run_stats.running_count} em execução agora`
              : 'Nenhuma execução ativa'}
          </div>
        </div>

        <div className="bg-white border border-slate-200/90 rounded-2xl p-4 shadow-sm">
          <div className="text-[10px] font-bold uppercase text-slate-400">Retenção Bronze → Silver</div>
          <div className="mt-1 text-xl font-bold font-mono text-slate-800">
            {layer_health.silver.retention_pct != null ? `${layer_health.silver.retention_pct}%` : '—'}
          </div>
          <div className="mt-1 text-[11px] text-slate-500">
            {layer_health.silver.total_rows.toLocaleString('pt-BR')} de{' '}
            {layer_health.bronze.total_rows.toLocaleString('pt-BR')} registros
          </div>
        </div>

        <div className="bg-white border border-slate-200/90 rounded-2xl p-4 shadow-sm">
          <div className="text-[10px] font-bold uppercase text-slate-400">Gateways de Aquisição</div>
          <div className="mt-1 text-xl font-bold font-mono text-slate-800">
            {endpoints_health.enabled}/{endpoints_health.total}
          </div>
          <div className="mt-1 text-[11px] text-slate-500">
            {endpoints_health.disabled} desabilitado(s)
          </div>
        </div>
      </div>

      {/* Topologia End-to-End do Pipeline */}
      <div className="bg-white border border-slate-200/90 rounded-2xl p-5 shadow-sm space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Activity className="w-4 h-4 text-violet-600" />
            <h3 className="text-sm font-bold text-slate-800">
              Fluxo End-to-End & Latência das Camadas
            </h3>
          </div>
          <button
            type="button"
            onClick={load}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-xs font-semibold text-slate-700"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Atualizar
          </button>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-7 gap-3 items-stretch">
          {/* Etapa 1: Gateways */}
          <div className="lg:col-span-1 bg-slate-50 border border-slate-200 rounded-xl p-3.5 flex flex-col justify-between">
            <div>
              <div className="flex items-center gap-1.5 text-xs font-bold text-slate-700">
                <Server className="w-3.5 h-3.5 text-slate-500" />
                Ingestão
              </div>
              <div className="text-[11px] text-slate-500 mt-1">OPC / Modbus / Sim</div>
            </div>
            <div className="mt-3 pt-2 border-t border-slate-200 text-[11px] font-mono text-slate-700">
              {endpoints_health.enabled} fontes ativas
            </div>
          </div>

          <div className="hidden lg:flex items-center justify-center text-slate-300">
            <ArrowRight className="w-5 h-5" />
          </div>

          {/* Etapa 2: Bronze */}
          <div className="lg:col-span-1 bg-amber-50/60 border border-amber-200 rounded-xl p-3.5 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-amber-900">Bronze (Raw)</span>
                <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-amber-100 text-amber-800">
                  Parquet
                </span>
              </div>
              <div className="mt-2 text-base font-bold font-mono text-slate-800">
                {layer_health.bronze.total_rows.toLocaleString('pt-BR')}
              </div>
              <div className="text-[11px] text-slate-600">
                {layer_health.bronze.distinct_tags} tags ·{' '}
                {layer_health.bronze.good_quality_pct ?? '—'}% qual.
              </div>
            </div>
            <div className="mt-3 pt-2 border-t border-amber-200/70 text-[11px] text-amber-900 font-medium">
              {formatLag(layer_health.bronze.lag_minutes)}
            </div>
          </div>

          <div className="hidden lg:flex items-center justify-center text-slate-300">
            <ArrowRight className="w-5 h-5" />
          </div>

          {/* Etapa 3: Silver */}
          <div className="lg:col-span-1 bg-slate-50 border border-slate-300 rounded-xl p-3.5 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-800">Silver (WAP)</span>
                <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-slate-200 text-slate-700">
                  {rules_summary.SILVER?.active ?? 0} regras · {silverModels.length} dbt
                </span>
              </div>
              <div className="mt-2 text-base font-bold font-mono text-slate-800">
                {layer_health.silver.total_rows.toLocaleString('pt-BR')}
              </div>
              <div className="text-[11px] text-slate-600">
                {layer_health.silver.distinct_tags} tags ·{' '}
                {layer_health.silver.good_quality_pct ?? '—'}% qual.
              </div>
            </div>
            <div className="mt-3 pt-2 border-t border-slate-200 text-[11px] text-slate-600 font-medium">
              {formatLag(layer_health.silver.lag_minutes)}
            </div>
          </div>

          <div className="hidden lg:flex items-center justify-center text-slate-300">
            <ArrowRight className="w-5 h-5" />
          </div>

          {/* Etapa 4: Gold */}
          <div className="lg:col-span-1 bg-yellow-50/70 border border-yellow-300 rounded-xl p-3.5 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-yellow-900">Gold (KPIs)</span>
                <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-yellow-100 text-yellow-800">
                  {rules_summary.GOLD?.active ?? 0} regras · {goldModels.length} dbt
                </span>
              </div>
              <div className="mt-2 text-base font-bold font-mono text-slate-800">
                {layer_health.gold.total_rows.toLocaleString('pt-BR')}
              </div>
              <div className="text-[11px] text-slate-600">
                {layer_health.gold.distinct_tags} tags ·{' '}
                {layer_health.gold.good_quality_pct ?? '—'}% qual.
              </div>
            </div>
            <div className="mt-3 pt-2 border-t border-yellow-200 text-[11px] text-yellow-900 font-medium">
              {formatLag(layer_health.gold.lag_minutes)}
            </div>
          </div>
        </div>
      </div>

      {/* Grid Inferior: Histórico de Execuções Dagster + Modelos SQL/dbt Ativos */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        {/* Histórico de Execuções Dagster */}
        <div className="xl:col-span-2 bg-white border border-slate-200/90 rounded-2xl p-5 shadow-sm space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-sm font-bold text-slate-800 flex items-center gap-2">
                <Layers className="w-4 h-4 text-violet-600" />
                Histórico de Execuções do Dagster (últimas 15)
              </h3>
              <p className="text-xs text-slate-500">
                Clique em uma execução para inspecionar os tempos de cada step WAP ou detalhes de erro.
              </p>
            </div>
          </div>

          {dagster_runs.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-400 border border-dashed border-slate-200 rounded-xl">
              Nenhuma execução registrada no Dagster ainda. Dispare uma materialização na aba &quot;Camadas Silver / Gold&quot;.
            </div>
          ) : (
            <div className="space-y-2.5">
              {dagster_runs.map((run: DagsterRunInfo) => {
                const st = getRunStatusStyle(run.status);
                const Icon = st.Icon;
                const isOpen = expandedRun === run.run_id;
                return (
                  <div
                    key={run.run_id}
                    className="border border-slate-200 rounded-xl overflow-hidden bg-slate-50/40"
                  >
                    <button
                      type="button"
                      onClick={() => setExpandedRun(isOpen ? null : run.run_id)}
                      className="w-full px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-left hover:bg-slate-50 transition-colors"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <span
                          className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${st.badge}`}
                        >
                          <Icon
                            className={`w-3.5 h-3.5 ${
                              run.status === 'STARTED' || run.status === 'STARTING' ? 'animate-spin' : ''
                            }`}
                          />
                          {st.label}
                        </span>
                        <div className="min-w-0">
                          <div className="text-xs font-bold text-slate-800 font-mono truncate">
                            {run.run_id.slice(0, 8)} · {run.pipeline_name}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            Partição:{' '}
                            <span className="font-mono font-semibold text-slate-700">
                              {run.partition_date || '—'}
                            </span>{' '}
                            · Início: {formatIsoDateTime(run.start_time)}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-4 text-xs font-mono text-slate-600">
                        <span>{run.steps.length} step(s)</span>
                        <span className="font-bold text-slate-800">
                          {run.duration_sec != null ? `${run.duration_sec}s` : '—'}
                        </span>
                      </div>
                    </button>

                    {run.error_summary && (
                      <div className="px-4 py-2 bg-red-50 border-t border-red-200 text-[11px] text-red-700 font-mono">
                        Erro: {run.error_summary}
                      </div>
                    )}

                    {isOpen && (
                      <div className="px-4 py-3 bg-white border-t border-slate-200 space-y-2">
                        <div className="text-[10px] font-bold uppercase text-slate-400">
                          Detalhamento dos Steps (Run ID: {run.run_id})
                        </div>
                        {run.steps.length === 0 ? (
                          <div className="text-xs text-slate-400">Sem estatísticas de steps registradas.</div>
                        ) : (
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                            {run.steps.map((s) => {
                              const stepStyle = getRunStatusStyle(s.status);
                              return (
                                <div
                                  key={s.step_key}
                                  className="flex items-center justify-between px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-xs"
                                >
                                  <span className="font-mono font-semibold text-slate-700 truncate">
                                    {s.step_key}
                                  </span>
                                  <div className="flex items-center gap-2 shrink-0">
                                    <span
                                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${stepStyle.badge}`}
                                    >
                                      {stepStyle.label}
                                    </span>
                                    <span className="font-mono text-slate-600">
                                      {s.duration_sec != null ? `${s.duration_sec}s` : '—'}
                                    </span>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Modelos SQL & dbt Ativos no Pipeline */}
        <div className="bg-white border border-slate-200/90 rounded-2xl p-5 shadow-sm space-y-4">
          <div>
            <h3 className="text-sm font-bold text-slate-800 flex items-center gap-2">
              <Database className="w-4 h-4 text-violet-600" />
              Modelos SQL &amp; dbt Ativos ({active_models.length})
            </h3>
            <p className="text-xs text-slate-500">
              Executados automaticamente nas etapas Silver e Gold do Dagster.
            </p>
          </div>

          {active_models.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-400 border border-dashed border-slate-200 rounded-xl">
              Nenhum modelo SQL/dbt ativo no pipeline. Ative um modelo em &quot;SQL &amp; dbt Studio&quot;.
            </div>
          ) : (
            <div className="space-y-2.5">
              {active_models.map((m) => (
                <div
                  key={m.model_id}
                  className="p-3 rounded-xl border border-slate-200 bg-slate-50/70 space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold font-mono text-slate-800 truncate">
                      {m.model_name}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                        m.layer === 'SILVER'
                          ? 'bg-slate-100 text-slate-700 border-slate-300'
                          : 'bg-yellow-50 text-yellow-800 border-yellow-300'
                      }`}
                    >
                      {m.layer}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-600 flex items-center justify-between">
                    <span>
                      Última exec.: {formatIsoDateTime(m.last_run_at)}
                    </span>
                    <span className="font-mono font-semibold text-slate-800">
                      {m.last_run_rows != null ? `${m.last_run_rows.toLocaleString('pt-BR')} linhas` : 'Aguardando'}
                    </span>
                  </div>
                  {m.last_publish_uri && (
                    <div className="text-[10px] font-mono text-slate-400 truncate" title={m.last_publish_uri}>
                      {m.last_publish_uri}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
