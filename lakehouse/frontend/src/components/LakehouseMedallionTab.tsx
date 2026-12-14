import { Play } from 'lucide-react';
import type { MedallionLayerStats, MedallionSummary } from '../types/industrial';
import type { useLakehouseActions } from './useLakehouseActions';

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

type Props = ReturnType<typeof useLakehouseActions> & { summary: MedallionSummary | null };

export function LakehouseMedallionTab({ summary, partitionDate, setPartitionDate, materializing, handleMaterialize }: Props) {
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
  );
}
