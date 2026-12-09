import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Code2,
  Database,
  FileCode2,
  Layers,
  Play,
  Rocket,
  Save,
  Table2,
  Trash2,
} from 'lucide-react';
import {
  deleteMedallionModel,
  fetchMedallionModels,
  materializeMedallionModel,
  previewDuckSql,
  saveMedallionModel,
  toggleMedallionModelPipeline,
} from '../services/api';
import { MedallionModel, SqlPreviewResult } from '../types/industrial';

const SQL_TEMPLATES: { label: string; layer: 'SILVER' | 'GOLD'; sql: string }[] = [
  {
    label: 'Bronze (Últimos 20)',
    layer: 'SILVER',
    sql: `SELECT tag_id, event_time_utc, value, quality_code, engineering_unit\nFROM bronze_raw\nORDER BY event_time_utc DESC\nLIMIT 20`,
  },
  {
    label: 'Silver (Deduplicada)',
    layer: 'SILVER',
    sql: `SELECT tag_id, event_time_utc, value, quality_code, source_system\nFROM silver_telemetry\nORDER BY event_time_utc DESC\nLIMIT 20`,
  },
  {
    label: 'Gold (KPIs Horários)',
    layer: 'GOLD',
    sql: `SELECT tag_id, bucket_hour_utc, sample_count, ROUND(avg_value, 3) AS media, ROUND(min_value, 3) AS minimo, ROUND(max_value, 3) AS maximo, ROUND(good_quality_pct, 2) AS qualidade_pct\nFROM gold_hourly_kpis\nORDER BY bucket_hour_utc DESC\nLIMIT 25`,
  },
  {
    label: 'Modelo Gold: Resumo por Tag',
    layer: 'GOLD',
    sql: `SELECT\n  tag_id,\n  COUNT(*) AS total_amostras,\n  ROUND(AVG(CAST(value AS DOUBLE)), 3) AS media_geral,\n  ROUND(MIN(CAST(value AS DOUBLE)), 3) AS min_geral,\n  ROUND(MAX(CAST(value AS DOUBLE)), 3) AS max_geral,\n  ROUND(100.0 * SUM(CASE WHEN quality_code = 192 THEN 1 ELSE 0 END) / COUNT(*), 2) AS qualidade_pct\nFROM bronze_raw\nGROUP BY tag_id\nORDER BY total_amostras DESC`,
  },
];

export const SqlDbtStudio: React.FC<{ onDataChanged?: () => void }> = ({ onDataChanged }) => {
  const [sql, setSql] = useState(SQL_TEMPLATES[3].sql);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<SqlPreviewResult | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [models, setModels] = useState<MedallionModel[]>([]);
  const [modelName, setModelName] = useState('gold_resumo_tags');
  const [modelLayer, setModelLayer] = useState<'SILVER' | 'GOLD'>('GOLD');
  const [materialization, setMaterialization] = useState<'VIEW' | 'TABLE'>('TABLE');
  const [modelDesc, setModelDesc] = useState('');
  const [savingModel, setSavingModel] = useState(false);
  const [materializingId, setMaterializingId] = useState<number | null>(null);

  const loadModels = useCallback(() => {
    fetchMedallionModels()
      .then(setModels)
      .catch(() => setFeedback({ type: 'err', text: 'Erro ao carregar modelos dbt.' }));
  }, []);

  useEffect(() => {
    loadModels();
  }, [loadModels]);

  const handleRunSql = async () => {
    setFeedback(null);
    setRunning(true);
    try {
      const res = await previewDuckSql(sql);
      setResult(res);
    } catch (err: unknown) {
      const msg =
        (err as { response?: { data?: { error?: string } } })?.response?.data?.error ||
        'Erro ao executar SQL no DuckDB.';
      setFeedback({ type: 'err', text: msg });
    } finally {
      setRunning(false);
    }
  };

  const handleSaveModel = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    setSavingModel(true);
    try {
      await saveMedallionModel({
        model_name: modelName.trim().toLowerCase(),
        layer: modelLayer,
        materialization,
        description: modelDesc.trim() || null,
        sql_query: sql,
      });
      setFeedback({
        type: 'ok',
        text: `Modelo "${modelName.trim().toLowerCase()}" (${materialization}) salvo! Já pode ser consultado via SELECT * FROM ${modelName.trim().toLowerCase()}.`,
      });
      loadModels();
    } catch (err: unknown) {
      const msg =
        (err as { response?: { data?: { error?: string } } })?.response?.data?.error ||
        'Erro ao salvar modelo.';
      setFeedback({ type: 'err', text: msg });
    } finally {
      setSavingModel(false);
    }
  };

  const handleMaterializeModel = async (m: MedallionModel) => {
    setFeedback(null);
    setMaterializingId(m.model_id);
    try {
      const updated = await materializeMedallionModel(m.model_id);
      setFeedback({
        type: 'ok',
        text: `Modelo "${updated.model_name}" materializado em ${updated.last_publish_uri} (${updated.last_run_rows ?? 0} registros).`,
      });
      loadModels();
      onDataChanged?.();
    } catch (err: unknown) {
      const msg =
        (err as { response?: { data?: { error?: string } } })?.response?.data?.error ||
        'Erro ao materializar modelo no MinIO.';
      setFeedback({ type: 'err', text: msg });
    } finally {
      setMaterializingId(null);
    }
  };

  const handleDeleteModel = async (id: number) => {
    try {
      await deleteMedallionModel(id);
      loadModels();
    } catch {
      setFeedback({ type: 'err', text: 'Erro ao excluir modelo.' });
    }
  };

  const handleTogglePipeline = async (m: MedallionModel) => {
    setFeedback(null);
    try {
      const updated = await toggleMedallionModelPipeline(m.model_id, !m.is_pipeline_active);
      setFeedback({
        type: 'ok',
        text: updated.is_pipeline_active
          ? `Modelo "${updated.model_name}" ativado no pipeline real ${updated.layer} do Dagster!`
          : `Modelo "${updated.model_name}" removido da execução automática do pipeline.`,
      });
      loadModels();
    } catch {
      setFeedback({ type: 'err', text: 'Erro ao atualizar vínculo do modelo com o pipeline.' });
    }
  };

  return (
    <div className="space-y-6">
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

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Editor SQL DuckDB + Salvar como Modelo dbt */}
        <div className="lg:col-span-8 bg-white border border-slate-200/90 rounded-2xl shadow-sm overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Code2 className="w-4 h-4 text-violet-600" />
              <h3 className="text-sm font-bold text-slate-800">
                DuckDB SQL Studio (Experimentação & dbt)
              </h3>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {SQL_TEMPLATES.map((tpl) => (
                <button
                  key={tpl.label}
                  type="button"
                  onClick={() => {
                    setSql(tpl.sql);
                    setModelLayer(tpl.layer);
                  }}
                  className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-[11px] font-medium text-slate-700 transition-colors"
                >
                  {tpl.label}
                </button>
              ))}
            </div>
          </div>

          <div className="p-4 space-y-3">
            <div className="text-[11px] text-slate-500 flex flex-wrap items-center gap-2">
              <span>Views disponíveis:</span>
              <code className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 font-mono">bronze_raw</code>
              <code className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 font-mono">silver_telemetry</code>
              <code className="px-1.5 py-0.5 rounded bg-yellow-50 text-yellow-800 font-mono">gold_hourly_kpis</code>
              {models.map((m) => (
                <code key={m.model_id} className="px-1.5 py-0.5 rounded bg-violet-50 text-violet-700 font-mono">
                  {m.model_name}
                </code>
              ))}
            </div>

            <textarea
              value={sql}
              onChange={(e) => setSql(e.target.value)}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                  e.preventDefault();
                  handleRunSql();
                }
              }}
              rows={8}
              spellCheck={false}
              className="w-full p-4 rounded-xl bg-slate-950 text-emerald-300 font-mono text-xs leading-relaxed border border-slate-800 focus:outline-none focus:ring-2 focus:ring-violet-500/40"
              placeholder="SELECT * FROM bronze_raw LIMIT 20"
            />

            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="text-[11px] text-slate-400">
                Dica: pressione <kbd className="px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 font-mono">Ctrl+Enter</kbd> para executar (máx. 200 linhas na prévia)
              </span>
              <button
                type="button"
                disabled={running}
                onClick={handleRunSql}
                className="inline-flex items-center gap-2 px-4 py-2 bg-violet-600 hover:bg-violet-700 disabled:opacity-60 text-white rounded-xl text-xs font-semibold shadow-sm"
              >
                <Play className="w-3.5 h-3.5" />
                {running ? 'Executando...' : 'Executar Query (DuckDB)'}
              </button>
            </div>

            {/* Salvar como modelo dbt (View / Tabela) */}
            <form
              onSubmit={handleSaveModel}
              className="mt-2 pt-3 border-t border-slate-100 grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end"
            >
              <div className="sm:col-span-4">
                <label className="block text-[10px] font-semibold uppercase text-slate-500 mb-1">
                  Nome do Modelo (View / Tabela)
                </label>
                <input
                  type="text"
                  required
                  value={modelName}
                  onChange={(e) => setModelName(e.target.value)}
                  placeholder="ex: gold_eficiencia"
                  className="w-full px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs font-mono"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-[10px] font-semibold uppercase text-slate-500 mb-1">
                  Camada
                </label>
                <select
                  value={modelLayer}
                  onChange={(e) => setModelLayer(e.target.value as 'SILVER' | 'GOLD')}
                  className="w-full px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs"
                >
                  <option value="SILVER">SILVER</option>
                  <option value="GOLD">GOLD</option>
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="block text-[10px] font-semibold uppercase text-slate-500 mb-1">
                  Materialização
                </label>
                <select
                  value={materialization}
                  onChange={(e) => setMaterialization(e.target.value as 'VIEW' | 'TABLE')}
                  className="w-full px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs"
                >
                  <option value="VIEW">VIEW</option>
                  <option value="TABLE">TABLE (Parquet)</option>
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="block text-[10px] font-semibold uppercase text-slate-500 mb-1">
                  Descrição
                </label>
                <input
                  type="text"
                  value={modelDesc}
                  onChange={(e) => setModelDesc(e.target.value)}
                  placeholder="Opcional"
                  className="w-full px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs"
                />
              </div>
              <div className="sm:col-span-2">
                <button
                  type="submit"
                  disabled={savingModel}
                  className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white rounded-lg text-xs font-semibold"
                >
                  <Save className="w-3.5 h-3.5" />
                  {savingModel ? 'Salvando...' : 'Salvar dbt'}
                </button>
              </div>
            </form>
          </div>
        </div>

        {/* Lista de Modelos dbt Salvos */}
        <div className="lg:col-span-4 bg-white border border-slate-200/90 rounded-2xl shadow-sm overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Layers className="w-4 h-4 text-violet-600" />
              <h3 className="text-sm font-bold text-slate-800">Modelos dbt Salvos</h3>
            </div>
            <span className="text-xs text-slate-400">{models.length}</span>
          </div>

          <div className="divide-y divide-slate-100 max-h-[420px] overflow-y-auto">
            {models.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-400">
                Nenhum modelo criado ainda. Teste uma query ao lado e clique em &ldquo;Salvar dbt&rdquo;.
              </div>
            ) : (
              models.map((m) => (
                <div key={m.model_id} className="p-4 space-y-2 hover:bg-slate-50/70">
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setSql(m.sql_query);
                        setModelName(m.model_name);
                        setModelLayer(m.layer);
                        setMaterialization(m.materialization);
                        setModelDesc(m.description || '');
                      }}
                      className="text-left font-mono text-xs font-bold text-violet-700 hover:underline flex items-center gap-1.5 truncate"
                      title="Carregar SQL no editor"
                    >
                      <FileCode2 className="w-3.5 h-3.5 shrink-0" />
                      {m.model_name}
                    </button>
                    <div className="flex items-center gap-1 shrink-0">
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                          m.layer === 'SILVER'
                            ? 'bg-slate-100 text-slate-700'
                            : 'bg-yellow-50 text-yellow-700 border border-yellow-200'
                        }`}
                      >
                        {m.layer}
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-violet-50 text-violet-700 text-[10px] font-semibold">
                        {m.materialization}
                      </span>
                    </div>
                  </div>

                  {m.last_publish_uri && (
                    <div className="text-[10px] font-mono text-emerald-700 truncate">
                      ✓ {m.last_publish_uri} ({m.last_run_rows ?? 0} linhas)
                    </div>
                  )}

                  <div className="flex items-center justify-between gap-1.5 pt-1">
                    <button
                      type="button"
                      onClick={() => handleTogglePipeline(m)}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors ${
                        m.is_pipeline_active
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100'
                          : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                      }`}
                      title="Incluir ou remover este modelo SQL do pipeline real do Dagster"
                    >
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${
                          m.is_pipeline_active ? 'bg-emerald-500' : 'bg-slate-400'
                        }`}
                      />
                      {m.is_pipeline_active ? 'Ativo no Pipeline' : 'Usar no Pipeline'}
                    </button>

                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={materializingId === m.model_id}
                        onClick={() => handleMaterializeModel(m)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-violet-50 hover:bg-violet-100 text-violet-700 text-[11px] font-semibold"
                      >
                        <Rocket className="w-3 h-3" />
                        {materializingId === m.model_id ? 'Publicando...' : 'Materializar'}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteModel(m.model_id)}
                        className="p-1 rounded-lg text-red-500 hover:bg-red-50"
                        title="Excluir modelo"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Pré-visualização dos Resultados DuckDB */}
      <div className="bg-white border border-slate-200/90 rounded-2xl shadow-sm overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Table2 className="w-4 h-4 text-blue-600" />
            <h3 className="text-sm font-bold text-slate-800">Pré-visualização dos Dados (DuckDB)</h3>
          </div>
          {result && (
            <div className="text-xs text-slate-500 font-mono flex items-center gap-3">
              <span>{result.row_count} linhas</span>
              <span className="text-emerald-600 font-semibold">{result.duration_ms} ms</span>
            </div>
          )}
        </div>

        <div className="overflow-x-auto max-h-96">
          {!result ? (
            <div className="p-10 text-center text-xs text-slate-400 flex flex-col items-center gap-2">
              <Database className="w-6 h-6 text-slate-300" />
              <span>Execute uma query SQL acima para pré-visualizar os dados do Lakehouse.</span>
            </div>
          ) : result.rows.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-400">
              Query executada em {result.duration_ms} ms, mas retornou 0 linhas.
            </div>
          ) : (
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-500 uppercase tracking-wider border-b border-slate-200 sticky top-0">
                <tr>
                  {result.columns.map((col) => (
                    <th key={col} className="px-4 py-2.5 font-mono text-[11px] whitespace-nowrap">
                      {col}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {result.rows.map((row, i) => (
                  <tr key={i} className="hover:bg-slate-50/70">
                    {result.columns.map((col) => (
                      <td key={col} className="px-4 py-2 font-mono text-slate-700 whitespace-nowrap">
                        {row[col] === null || row[col] === undefined ? (
                          <span className="text-slate-300">NULL</span>
                        ) : (
                          String(row[col])
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
};
