import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Building2,
  Calendar,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  Cpu,
  Download,
  Factory,
  FileSpreadsheet,
  Gauge,
  LayoutGrid,
  MinusSquare,
  Server,
  Square,
  ToggleLeft,
  X,
  Zap,
} from 'lucide-react';
import { fetchTelemetryExport } from '../services/api';
import { AssetTreeRow, TagCatalogItem, TelemetryPoint } from '../types/industrial';

interface ExportModalProps {
  initialFormat: 'CSV' | 'JSON';
  assetRows: AssetTreeRow[];
  tags: TagCatalogItem[];
  defaultTagIds: string[];
  seriesByTag: Record<string, TelemetryPoint[]>;
  onClose: () => void;
}

function toLocalDateTimeInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}`;
}

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

function getEquipmentIcon(equipmentType: string | null) {
  switch (equipmentType) {
    case 'GENERATOR':
      return Zap;
    case 'PANEL':
      return LayoutGrid;
    case 'TRANSFORMER':
      return Server;
    default:
      return Cpu;
  }
}

export const ExportModal: React.FC<ExportModalProps> = ({
  initialFormat,
  assetRows,
  tags,
  defaultTagIds,
  seriesByTag,
  onClose,
}) => {
  const [format, setFormat] = useState<'CSV' | 'JSON'>(initialFormat);
  const [selectedTagIds, setSelectedTagIds] = useState<string[]>(
    defaultTagIds.length > 0 ? defaultTagIds : tags.slice(0, 1).map((t) => t.tag_id)
  );
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [startLocal, setStartLocal] = useState<string>(() =>
    toLocalDateTimeInput(new Date(Date.now() - 60 * 60 * 1000))
  );
  const [endLocal, setEndLocal] = useState<string>(() => toLocalDateTimeInput(new Date()));
  const [exporting, setExporting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const tagsByEquipment = useMemo(() => {
    const map = new Map<string, TagCatalogItem[]>();
    for (const t of tags) {
      if (!map.has(t.equipment_id)) map.set(t.equipment_id, []);
      map.get(t.equipment_id)!.push(t);
    }
    return map;
  }, [tags]);

  const hierarchy = useMemo(() => {
    const enterprises = new Map<
      string,
      {
        name: string;
        plants: Map<
          string,
          {
            name: string;
            units: Map<
              string,
              {
                name: string;
                equipments: Map<string, AssetTreeRow>;
              }
            >;
          }
        >;
      }
    >();

    for (const row of assetRows) {
      if (!enterprises.has(row.enterprise_id)) {
        enterprises.set(row.enterprise_id, { name: row.enterprise_name, plants: new Map() });
      }
      const ent = enterprises.get(row.enterprise_id)!;
      if (row.plant_id && row.plant_name) {
        if (!ent.plants.has(row.plant_id)) {
          ent.plants.set(row.plant_id, { name: row.plant_name, units: new Map() });
        }
        const plant = ent.plants.get(row.plant_id)!;
        if (row.unit_id && row.unit_name) {
          if (!plant.units.has(row.unit_id)) {
            plant.units.set(row.unit_id, { name: row.unit_name, equipments: new Map() });
          }
          const unit = plant.units.get(row.unit_id)!;
          if (row.equipment_id && row.equipment_name) {
            unit.equipments.set(row.equipment_id, row);
          }
        }
      }
    }
    return enterprises;
  }, [assetRows]);

  const selectedSet = useMemo(() => new Set(selectedTagIds), [selectedTagIds]);

  const getSelectionState = (childTagIds: string[]): 'all' | 'some' | 'none' => {
    if (childTagIds.length === 0) return 'none';
    const count = childTagIds.filter((id) => selectedSet.has(id)).length;
    if (count === 0) return 'none';
    if (count === childTagIds.length) return 'all';
    return 'some';
  };

  const toggleGroup = (childTagIds: string[]) => {
    const state = getSelectionState(childTagIds);
    if (state === 'all') {
      const removeSet = new Set(childTagIds);
      setSelectedTagIds((prev) => prev.filter((id) => !removeSet.has(id)));
    } else {
      setSelectedTagIds((prev) => Array.from(new Set([...prev, ...childTagIds])));
    }
  };

  const toggleTag = (tagId: string) => {
    setSelectedTagIds((prev) =>
      prev.includes(tagId) ? prev.filter((id) => id !== tagId) : [...prev, tagId]
    );
  };

  const toggleCollapse = (key: string) => {
    setCollapsed((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const renderCheckbox = (state: 'all' | 'some' | 'none') => {
    if (state === 'all') return <CheckSquare className="w-4 h-4 text-blue-600 shrink-0" />;
    if (state === 'some') return <MinusSquare className="w-4 h-4 text-blue-500 shrink-0" />;
    return <Square className="w-4 h-4 text-slate-300 shrink-0" />;
  };

  const applyPreset = (minutes: number) => {
    const now = new Date();
    setEndLocal(toLocalDateTimeInput(now));
    setStartLocal(toLocalDateTimeInput(new Date(now.getTime() - minutes * 60 * 1000)));
  };

  const handleDownload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedTagIds.length === 0) {
      setErrorMsg('Selecione ao menos uma variável na árvore para exportar.');
      return;
    }

    setErrorMsg(null);
    setExporting(true);

    try {
      const startIso = startLocal ? new Date(startLocal).toISOString() : undefined;
      const endIso = endLocal ? new Date(endLocal).toISOString() : undefined;

      const remoteRows = await fetchTelemetryExport({
        tagIds: selectedTagIds,
        start: startIso,
        end: endIso,
      });

      const startMs = startIso ? new Date(startIso).getTime() : -Infinity;
      const endMs = endIso ? new Date(endIso).getTime() : Infinity;

      const grouped: Record<string, TelemetryPoint[]> = {};
      for (const id of selectedTagIds) grouped[id] = [];

      for (const row of remoteRows) {
        if (row.tag_id && grouped[row.tag_id]) {
          grouped[row.tag_id].push({
            event_time_utc: row.event_time_utc,
            value: Number(row.value),
            quality_code: row.quality_code,
          });
        }
      }

      for (const id of selectedTagIds) {
        const seen = new Set(grouped[id].map((p) => p.event_time_utc));
        for (const pt of seriesByTag[id] || []) {
          const ts = new Date(pt.event_time_utc).getTime();
          if (ts >= startMs && ts <= endMs && !seen.has(pt.event_time_utc)) {
            grouped[id].push(pt);
          }
        }
        grouped[id].sort(
          (a, b) => new Date(a.event_time_utc).getTime() - new Date(b.event_time_utc).getTime()
        );
      }

      const stamp = new Date().toISOString().slice(0, 19).replace(/:/g, '-');

      if (format === 'CSV') {
        const csvSafe = (raw: string) => {
          const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
          return `"${safe.replace(/"/g, '""')}"`;
        };
        const rows: string[] = ['tag_id,description,engineering_unit,event_time_utc,value'];
        for (const id of selectedTagIds) {
          const meta = tags.find((t) => t.tag_id === id);
          for (const pt of grouped[id]) {
            const val = pt.value !== null && pt.value !== undefined && Number.isFinite(Number(pt.value))
              ? String(pt.value)
              : '';
            rows.push(
              `${csvSafe(id)},${csvSafe(meta?.description || '')},${csvSafe(meta?.engineering_unit || '')},${csvSafe(String(pt.event_time_utc))},${val}`
            );
          }
        }
        triggerDownload(
          new Blob(['\uFEFF' + rows.join('\n')], { type: 'text/csv;charset=utf-8;' }),
          `telemetria_lakehouse_${stamp}.csv`
        );
      } else {
        const payload = {
          period: { start: startIso, end: endIso },
          exported_at_utc: new Date().toISOString(),
          assets: selectedTagIds.map((id) => {
            const meta = tags.find((t) => t.tag_id === id);
            return {
              tag_id: id,
              description: meta?.description,
              engineering_unit: meta?.engineering_unit,
              source_system: meta?.source_system,
              source_node_id: meta?.source_node_id,
              points: grouped[id],
            };
          }),
        };
        triggerDownload(
          new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }),
          `telemetria_lakehouse_${stamp}.json`
        );
      }

      onClose();
    } catch {
      setErrorMsg('Erro ao consultar o histórico DuckDB/Parquet para exportação.');
    } finally {
      setExporting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center z-50 p-4"
      onClick={onClose}
    >
      <div
        className="bg-white rounded-2xl shadow-2xl max-w-2xl w-full overflow-hidden border border-slate-200/80"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-6 py-4 bg-gradient-to-r from-slate-900 via-slate-800 to-slate-900 text-white flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-xl bg-blue-500/20 border border-blue-400/30 text-blue-300">
              <FileSpreadsheet className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-semibold tracking-tight">
                Exportar Dados Históricos
              </h3>
              <p className="text-xs text-slate-300">
                Selecione ativos e pontos na árvore ISA-95 e defina o período
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleDownload} className="p-6 space-y-5 max-h-[88vh] overflow-y-auto">
          {errorMsg && (
            <div className="flex items-center gap-2 p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-medium">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Formato */}
          <div>
            <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-2">
              Formato do Arquivo
            </label>
            <div className="grid grid-cols-2 gap-2.5">
              {(['CSV', 'JSON'] as const).map((fmt) => (
                <button
                  key={fmt}
                  type="button"
                  onClick={() => setFormat(fmt)}
                  className={`py-2 px-3 rounded-xl border text-xs font-semibold transition-all ${
                    format === fmt
                      ? 'bg-slate-900 text-white border-slate-900 shadow-sm'
                      : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  {fmt === 'CSV' ? 'CSV (Excel / Planilhas)' : 'JSON (Estruturado / API)'}
                </button>
              ))}
            </div>
          </div>

          {/* Árvore ISA-95 com Checkboxes */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-xs font-bold uppercase tracking-wider text-slate-500">
                Árvore de Ativos & Pontos ({selectedTagIds.length}/{tags.length} selecionados)
              </label>
              <div className="flex items-center gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => setSelectedTagIds(tags.map((t) => t.tag_id))}
                  className="text-blue-600 hover:underline font-medium"
                >
                  Selecionar todos
                </button>
                <span className="text-slate-300">|</span>
                <button
                  type="button"
                  onClick={() => setSelectedTagIds([])}
                  className="text-slate-500 hover:underline"
                >
                  Limpar
                </button>
              </div>
            </div>

            <div className="max-h-80 overflow-y-auto border border-slate-200 rounded-xl p-2.5 bg-slate-50/40 space-y-1 text-xs select-none">
              {Array.from(hierarchy.entries()).map(([entId, ent]) => {
                const entKey = `exp:ent:${entId}`;
                const entCollapsed = !!collapsed[entKey];

                const entTagIds: string[] = [];
                ent.plants.forEach((pl) =>
                  pl.units.forEach((un) =>
                    un.equipments.forEach((eq) => {
                      (tagsByEquipment.get(eq.equipment_id!) || []).forEach((t) =>
                        entTagIds.push(t.tag_id)
                      );
                    })
                  )
                );

                return (
                  <div key={entId} className="space-y-0.5">
                    <div className="flex items-center gap-1.5 px-1.5 py-1 rounded-lg hover:bg-slate-100">
                      <button
                        type="button"
                        onClick={() => toggleCollapse(entKey)}
                        className="p-0.5 text-slate-400 hover:text-slate-700"
                      >
                        {entCollapsed ? (
                          <ChevronRight className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => toggleGroup(entTagIds)}
                        className="flex items-center gap-1.5 flex-1 text-left font-semibold text-slate-800"
                      >
                        {renderCheckbox(getSelectionState(entTagIds))}
                        <Building2 className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                        <span>{ent.name}</span>
                      </button>
                    </div>

                    {!entCollapsed &&
                      Array.from(ent.plants.entries()).map(([plantId, plant]) => {
                        const plantKey = `exp:plant:${plantId}`;
                        const plantCollapsed = !!collapsed[plantKey];

                        const plantTagIds: string[] = [];
                        plant.units.forEach((un) =>
                          un.equipments.forEach((eq) => {
                            (tagsByEquipment.get(eq.equipment_id!) || []).forEach((t) =>
                              plantTagIds.push(t.tag_id)
                            );
                          })
                        );

                        return (
                          <div key={plantId} className="pl-4 border-l border-slate-200 ml-3 space-y-0.5">
                            <div className="flex items-center gap-1.5 px-1.5 py-1 rounded-lg hover:bg-slate-100">
                              <button
                                type="button"
                                onClick={() => toggleCollapse(plantKey)}
                                className="p-0.5 text-slate-400 hover:text-slate-700"
                              >
                                {plantCollapsed ? (
                                  <ChevronRight className="w-3.5 h-3.5" />
                                ) : (
                                  <ChevronDown className="w-3.5 h-3.5" />
                                )}
                              </button>
                              <button
                                type="button"
                                onClick={() => toggleGroup(plantTagIds)}
                                className="flex items-center gap-1.5 flex-1 text-left font-medium text-slate-700"
                              >
                                {renderCheckbox(getSelectionState(plantTagIds))}
                                <Factory className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                                <span>{plant.name}</span>
                              </button>
                            </div>

                            {!plantCollapsed &&
                              Array.from(plant.units.entries()).map(([unitId, unit]) => {
                                const unitKey = `exp:unit:${unitId}`;
                                const unitCollapsed = !!collapsed[unitKey];

                                const unitTagIds: string[] = [];
                                unit.equipments.forEach((eq) => {
                                  (tagsByEquipment.get(eq.equipment_id!) || []).forEach((t) =>
                                    unitTagIds.push(t.tag_id)
                                  );
                                });

                                return (
                                  <div key={unitId} className="pl-4 border-l border-slate-200 ml-3 space-y-0.5">
                                    <div className="flex items-center gap-1.5 px-1.5 py-1 rounded-lg hover:bg-slate-100">
                                      <button
                                        type="button"
                                        onClick={() => toggleCollapse(unitKey)}
                                        className="p-0.5 text-slate-400 hover:text-slate-700"
                                      >
                                        {unitCollapsed ? (
                                          <ChevronRight className="w-3.5 h-3.5" />
                                        ) : (
                                          <ChevronDown className="w-3.5 h-3.5" />
                                        )}
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => toggleGroup(unitTagIds)}
                                        className="flex items-center gap-1.5 flex-1 text-left font-semibold text-slate-600"
                                      >
                                        {renderCheckbox(getSelectionState(unitTagIds))}
                                        <Zap className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                                        <span>{unit.name}</span>
                                      </button>
                                    </div>

                                    {!unitCollapsed &&
                                      Array.from(unit.equipments.values()).map((eq) => {
                                        const eqId = eq.equipment_id!;
                                        const eqKey = `exp:eq:${eqId}`;
                                        const eqCollapsed = !!collapsed[eqKey];
                                        const eqTags = tagsByEquipment.get(eqId) || [];
                                        const eqTagIds = eqTags.map((t) => t.tag_id);
                                        const EqIcon = getEquipmentIcon(eq.equipment_type);

                                        return (
                                          <div
                                            key={eqId}
                                            className="pl-4 border-l border-slate-200 ml-3 space-y-0.5"
                                          >
                                            <div className="flex items-center gap-1.5 px-1.5 py-1 rounded-lg hover:bg-slate-100">
                                              <button
                                                type="button"
                                                onClick={() => toggleCollapse(eqKey)}
                                                className="p-0.5 text-slate-400 hover:text-slate-700"
                                              >
                                                {eqCollapsed ? (
                                                  <ChevronRight className="w-3 h-3" />
                                                ) : (
                                                  <ChevronDown className="w-3 h-3" />
                                                )}
                                              </button>
                                              <button
                                                type="button"
                                                onClick={() => toggleGroup(eqTagIds)}
                                                className="flex items-center gap-1.5 flex-1 text-left font-medium text-slate-700"
                                              >
                                                {renderCheckbox(getSelectionState(eqTagIds))}
                                                <EqIcon className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                                                <span>{eq.equipment_name}</span>
                                              </button>
                                            </div>

                                            {!eqCollapsed &&
                                              eqTags.map((tag) => {
                                                const checked = selectedSet.has(tag.tag_id);
                                                const TagIcon =
                                                  tag.tag_type === 'DIGITAL' ? ToggleLeft : Gauge;
                                                return (
                                                  <button
                                                    key={tag.tag_id}
                                                    type="button"
                                                    onClick={() => toggleTag(tag.tag_id)}
                                                    className={`w-full pl-8 pr-2 py-1.5 rounded-lg flex items-center text-left transition-colors ${
                                                      checked
                                                        ? 'bg-blue-50/80 text-slate-900 font-medium'
                                                        : 'hover:bg-slate-100 text-slate-600'
                                                    }`}
                                                  >
                                                    <div className="flex items-center gap-1.5 min-w-0">
                                                      {checked ? (
                                                        <CheckSquare className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                                                      ) : (
                                                        <Square className="w-3.5 h-3.5 text-slate-300 shrink-0" />
                                                      )}
                                                      <TagIcon
                                                        className={`w-3 h-3 shrink-0 ${
                                                          tag.tag_type === 'DIGITAL'
                                                            ? 'text-emerald-500'
                                                            : 'text-blue-500'
                                                        }`}
                                                      />
                                                      <span className="truncate">{tag.description}</span>
                                                    </div>
                                                  </button>
                                                );
                                              })}
                                          </div>
                                        );
                                      })}
                                  </div>
                                );
                              })}
                          </div>
                        );
                      })}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Período */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <label className="text-xs font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                <Calendar className="w-3.5 h-3.5 text-blue-600" />
                Período de Exportação
              </label>
              <div className="flex items-center gap-1.5">
                {[
                  { label: '15m', min: 15 },
                  { label: '1h', min: 60 },
                  { label: '24h', min: 1440 },
                ].map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => applyPreset(preset.min)}
                    className="px-2 py-0.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-blue-50 hover:border-blue-200 text-[11px] font-semibold text-slate-600"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <span className="block text-[11px] font-medium text-slate-500 mb-1">
                  Data / Hora Inicial
                </span>
                <input
                  type="datetime-local"
                  value={startLocal}
                  onChange={(e) => setStartLocal(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono text-slate-800 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/30"
                />
              </div>
              <div>
                <span className="block text-[11px] font-medium text-slate-500 mb-1">
                  Data / Hora Final
                </span>
                <input
                  type="datetime-local"
                  value={endLocal}
                  onChange={(e) => setEndLocal(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono text-slate-800 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/30"
                />
              </div>
            </div>
          </div>

          <div className="pt-3 flex items-center justify-end gap-2.5 border-t border-slate-100">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 border border-slate-200 rounded-xl text-sm font-medium text-slate-600 hover:bg-slate-50"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={exporting}
              className="px-4 py-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white rounded-xl text-sm font-semibold flex items-center gap-2 shadow-sm shadow-blue-600/20"
            >
              <Download className="w-4 h-4" />
              {exporting ? 'Exportando...' : `Baixar ${format}`}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
