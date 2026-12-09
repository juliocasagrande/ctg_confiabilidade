import React, { useMemo } from 'react';
import {
  Activity,
  AlertTriangle,
  Building2,
  CheckCircle2,
  ChevronRight,
  HeartPulse,
  Layers,
} from 'lucide-react';
import { AssetTreeRow, TagCatalogItem, TreeNodeSelection } from '../types/industrial';
import { isTagDefective } from '../utils/pointHealth';
import { MetricCard } from './MetricCard';

interface SupervisoryOverviewProps {
  assetRows: AssetTreeRow[];
  tags: TagCatalogItem[];
  plottedTagIds: string[];
  isAdmin: boolean;
  onSelectNode: (sel: TreeNodeSelection) => void;
  onPlotTag: (tagId: string) => void;
  onConfigureTag: (tag: TagCatalogItem) => void;
  onOpenPointHealth?: () => void;
}

interface PlantSummary {
  plantId: string;
  plantName: string;
  location: string;
  total: number;
  healthy: number;
  defective: number;
}

export const SupervisoryOverview: React.FC<SupervisoryOverviewProps> = ({
  assetRows,
  tags,
  plottedTagIds,
  isAdmin,
  onSelectNode,
  onPlotTag,
  onConfigureTag,
  onOpenPointHealth,
}) => {
  const { plantSummaries, totalHealthy, totalDefective, highlightTags } = useMemo(() => {
    const eqToPlant = new Map<string, { plantId: string; plantName: string; location: string }>();
    const plantsMap = new Map<string, PlantSummary>();

    for (const r of assetRows) {
      if (r.plant_id && !plantsMap.has(r.plant_id)) {
        plantsMap.set(r.plant_id, {
          plantId: r.plant_id,
          plantName: r.plant_name || r.plant_id,
          location: r.location || '',
          total: 0,
          healthy: 0,
          defective: 0,
        });
      }
      if (r.equipment_id && r.plant_id) {
        eqToPlant.set(r.equipment_id, {
          plantId: r.plant_id,
          plantName: r.plant_name || r.plant_id,
          location: r.location || '',
        });
      }
    }

    let healthy = 0;
    let defective = 0;
    const defectiveList: TagCatalogItem[] = [];
    const fallbackAnalogList: TagCatalogItem[] = [];

    for (const t of tags) {
      const bad = isTagDefective(t);
      if (bad) {
        defective += 1;
        if (defectiveList.length < 6) defectiveList.push(t);
      } else {
        healthy += 1;
        if (fallbackAnalogList.length < 6 && t.tag_type === 'ANALOG') {
          fallbackAnalogList.push(t);
        }
      }

      const pInfo = eqToPlant.get(t.equipment_id);
      if (pInfo) {
        const entry = plantsMap.get(pInfo.plantId);
        if (entry) {
          entry.total += 1;
          if (bad) entry.defective += 1;
          else entry.healthy += 1;
        }
      }
    }

    const summaries = Array.from(plantsMap.values())
      .filter((p) => p.total > 0)
      .sort((a, b) => b.defective - a.defective || b.total - a.total);

    const highlights = defectiveList.length > 0 ? defectiveList : fallbackAnalogList;

    return {
      plantSummaries: summaries,
      totalHealthy: healthy,
      totalDefective: defective,
      highlightTags: highlights,
    };
  }, [assetRows, tags]);

  const totalTags = tags.length;
  const healthPct = totalTags > 0 ? ((totalHealthy / totalTags) * 100).toFixed(1) : '100.0';

  return (
    <div className="space-y-6">
      {/* KPIs Executivos da Frota (Custo O(1) no DOM) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-sm">
          <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wider text-slate-400">
            <span>Pontos Catalogados</span>
            <Layers className="w-4 h-4 text-blue-500" />
          </div>
          <div className="text-2xl font-bold text-slate-900 mt-1.5">
            {totalTags.toLocaleString('pt-BR')}
          </div>
          <div className="text-[11px] text-slate-500 mt-1">
            Distribuídos em {plantSummaries.length} usinas / áreas
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-sm">
          <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wider text-slate-400">
            <span>Saúde Geral da Aplicação</span>
            <CheckCircle2 className="w-4 h-4 text-emerald-500" />
          </div>
          <div className="text-2xl font-bold text-emerald-700 mt-1.5">{healthPct}%</div>
          <div className="w-full h-1.5 bg-slate-100 rounded-full mt-2 overflow-hidden">
            <div
              className="h-full bg-emerald-500 rounded-full transition-all"
              style={{ width: `${healthPct}%` }}
            />
          </div>
        </div>

        <button
          type="button"
          onClick={onOpenPointHealth}
          disabled={!onOpenPointHealth}
          className="text-left bg-white border border-slate-200 hover:border-rose-300 rounded-2xl p-4 shadow-sm transition-colors group"
        >
          <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wider text-slate-400">
            <span>Pontos em Alerta / Falha</span>
            <AlertTriangle className="w-4 h-4 text-rose-500" />
          </div>
          <div className="flex items-baseline justify-between mt-1.5">
            <span className="text-2xl font-bold text-rose-600">
              {totalDefective.toLocaleString('pt-BR')}
            </span>
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-rose-600 group-hover:underline">
              <HeartPulse className="w-3.5 h-3.5" />
              Diagnosticar
            </span>
          </div>
          <div className="text-[11px] text-slate-500 mt-1">
            BAD, STALE ou NOT GOOD no buffer em tempo real
          </div>
        </button>

        <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-sm">
          <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wider text-slate-400">
            <span>Usinas Monitoradas</span>
            <Building2 className="w-4 h-4 text-indigo-500" />
          </div>
          <div className="text-2xl font-bold text-slate-900 mt-1.5">
            {plantSummaries.length}
          </div>
          <div className="text-[11px] text-slate-500 mt-1">
            Selecione uma usina abaixo ou na árvore à esquerda
          </div>
        </div>
      </div>

      {/* Mapa Compacto de Usinas (clicável para abrir o detalhe) */}
      <div>
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
            <Building2 className="w-3.5 h-3.5 text-blue-600" />
            Visão Consolidada por Usina / Área
          </h3>
          <span className="text-[11px] text-slate-400">
            Clique em uma usina para supervisionar seus pontos
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
          {plantSummaries.map((p) => {
            const pct = p.total > 0 ? Math.round((p.healthy / p.total) * 100) : 100;
            return (
              <button
                key={p.plantId}
                type="button"
                onClick={() =>
                  onSelectNode({
                    kind: 'PLANT',
                    id: p.plantId,
                    label: p.plantName,
                  })
                }
                className="text-left bg-white border border-slate-200 hover:border-blue-400 hover:shadow-md rounded-xl p-3.5 transition-all group"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-slate-800 truncate group-hover:text-blue-700">
                      {p.plantName}
                    </div>
                    <div className="text-[11px] text-slate-400 truncate">
                      {p.location || p.plantId}
                    </div>
                  </div>
                  <ChevronRight className="w-4 h-4 text-slate-300 group-hover:text-blue-500 shrink-0 mt-0.5" />
                </div>

                <div className="mt-3 flex items-center justify-between text-[11px]">
                  <span className="font-mono font-semibold text-slate-600">
                    {p.total.toLocaleString('pt-BR')} pts
                  </span>
                  {p.defective > 0 ? (
                    <span className="px-2 py-0.5 rounded-full bg-rose-50 text-rose-700 font-semibold">
                      {p.defective} alerta{p.defective > 1 ? 's' : ''}
                    </span>
                  ) : (
                    <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 font-semibold">
                      100% OK
                    </span>
                  )}
                </div>

                <div className="w-full h-1.5 bg-slate-100 rounded-full mt-2 overflow-hidden">
                  <div
                    className={`h-full rounded-full ${
                      p.defective > 0 ? 'bg-amber-500' : 'bg-emerald-500'
                    }`}
                    style={{ width: `${pct}%` }}
                  />
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Apenas até 6 pontos prioritários (em vez de renderizar 4.420 cartões na tela inicial) */}
      {highlightTags.length > 0 && (
        <div>
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
              <Activity className="w-3.5 h-3.5 text-rose-500" />
              {totalDefective > 0
                ? `Amostra de Pontos em Alerta (${highlightTags.length} de ${totalDefective})`
                : 'Destaques Operacionais'}
            </h3>
            <span className="text-[11px] text-slate-400">
              Navegue pela árvore à esquerda para abrir todos os pontos de um equipamento
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {highlightTags.map((tag) => (
              <MetricCard
                key={tag.tag_id}
                tag={tag}
                selected={plottedTagIds.includes(tag.tag_id)}
                isAdmin={isAdmin}
                onSelect={() => onPlotTag(tag.tag_id)}
                onConfigure={() => onConfigureTag(tag)}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
