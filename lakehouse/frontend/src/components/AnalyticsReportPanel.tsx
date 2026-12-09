import React, { useMemo } from 'react';
import { Download, FileSpreadsheet, FileText, Printer } from 'lucide-react';
import { TagCatalogItem, TelemetryPoint } from '../types/industrial';
import { TelemetryChart } from './TelemetryChart';

interface AnalyticsReportPanelProps {
  tags: TagCatalogItem[];
  plottedTagIds: string[];
  seriesByTag: Record<string, TelemetryPoint[]>;
  secondaryAxisMap: Record<string, boolean>;
  onToggleSecondaryAxis: (tagId: string) => void;
  onAddPlotTag: (tagId: string) => void;
  onRemovePlotTag: (tagId: string) => void;
  onRequestExport: (format: 'CSV' | 'JSON') => void;
}

export const AnalyticsReportPanel: React.FC<AnalyticsReportPanelProps> = ({
  tags,
  plottedTagIds,
  seriesByTag,
  secondaryAxisMap,
  onToggleSecondaryAxis,
  onAddPlotTag,
  onRemovePlotTag,
  onRequestExport,
}) => {
  const plottedTags = useMemo(
    () => tags.filter((t) => plottedTagIds.includes(t.tag_id)),
    [tags, plottedTagIds]
  );

  const summaryRows = useMemo(() => {
    return plottedTags.map((tag) => {
      const pts = seriesByTag[tag.tag_id] || [];
      if (pts.length === 0) {
        return { tag, count: 0, min: null, avg: null, max: null, latest: null };
      }
      const vals = pts.map((p) => Number(p.value));
      const min = Math.min(...vals);
      const max = Math.max(...vals);
      const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
      const latest = vals[vals.length - 1];
      return { tag, count: pts.length, min, avg, max, latest };
    });
  }, [plottedTags, seriesByTag]);

  return (
    <div className="space-y-6">
      {/* Barra de ações de Exportação (abre popup) e Relatório PDF */}
      <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm flex flex-wrap items-center justify-between gap-4 print:hidden">
        <div>
          <h2 className="text-base font-bold text-slate-900">
            Relatórios & Exportação de Telemetria
          </h2>
          <p className="text-xs text-slate-500">
            Arraste pontos da árvore para o gráfico, configure eixos Y1/Y2 ou exporte dados via popup.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => onRequestExport('CSV')}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 transition-colors"
          >
            <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
            Exportar CSV
          </button>

          <button
            type="button"
            onClick={() => onRequestExport('JSON')}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 transition-colors"
          >
            <Download className="w-4 h-4 text-blue-600" />
            Exportar JSON
          </button>

          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-xs font-semibold text-white shadow-sm transition-colors"
          >
            <Printer className="w-4 h-4" />
            Gerar Relatório (PDF)
          </button>
        </div>
      </div>

      {/* Gráfico Multi-Tag com Drop e Eixo Secundário */}
      <TelemetryChart
        tags={plottedTags}
        seriesByTag={seriesByTag}
        secondaryAxisMap={secondaryAxisMap}
        onToggleSecondaryAxis={onToggleSecondaryAxis}
        onDropTag={onAddPlotTag}
        onRemoveTag={onRemovePlotTag}
        onRequestExport={onRequestExport}
      />

      {/* Resumo Estatístico para Relatório */}
      <div className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <FileText className="w-4 h-4 text-blue-600" />
            <h3 className="text-sm font-bold text-slate-800">
              Relatório Consolidado de Telemetria
            </h3>
          </div>
          <span className="text-xs text-slate-400">
            Gerado em {new Date().toLocaleString('pt-BR')}
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-500 uppercase tracking-wider border-b border-slate-200">
              <tr>
                <th className="px-5 py-3">Tag ID</th>
                <th className="px-5 py-3">Descrição</th>
                <th className="px-5 py-3">Protocolo / Endereço</th>
                <th className="px-5 py-3 text-right">Amostras</th>
                <th className="px-5 py-3 text-right">Mínimo</th>
                <th className="px-5 py-3 text-right">Média</th>
                <th className="px-5 py-3 text-right">Máximo</th>
                <th className="px-5 py-3 text-right">Último Valor</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {summaryRows.map(({ tag, count, min, avg, max, latest }) => (
                <tr key={tag.tag_id} className="hover:bg-slate-50/60">
                  <td className="px-5 py-3 font-mono font-semibold text-slate-800">{tag.tag_id}</td>
                  <td className="px-5 py-3 text-slate-700">{tag.description}</td>
                  <td className="px-5 py-3 text-slate-500 font-mono text-[11px]">
                    {tag.source_system} · {tag.source_node_id}
                  </td>
                  <td className="px-5 py-3 text-right tabular-nums text-slate-600">{count}</td>
                  <td className="px-5 py-3 text-right tabular-nums text-slate-600">
                    {min !== null ? `${min.toFixed(2)} ${tag.engineering_unit}` : '--'}
                  </td>
                  <td className="px-5 py-3 text-right tabular-nums text-slate-600">
                    {avg !== null ? `${avg.toFixed(2)} ${tag.engineering_unit}` : '--'}
                  </td>
                  <td className="px-5 py-3 text-right tabular-nums text-slate-600">
                    {max !== null ? `${max.toFixed(2)} ${tag.engineering_unit}` : '--'}
                  </td>
                  <td className="px-5 py-3 text-right tabular-nums font-bold text-slate-900">
                    {latest !== null ? `${latest.toFixed(2)} ${tag.engineering_unit}` : '--'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
