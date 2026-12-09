import React, { useMemo, useState } from 'react';
import { Chart } from 'react-google-charts';
import { useCtgTheme } from '../hooks/useCtgTheme';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Download,
  Minus,
  PlusCircle,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { AggregationMode, TagCatalogItem, TelemetryPoint } from '../types/industrial';
import {
  AGGREGATION_MODE_LABELS,
  AGGREGATION_MODE_OPTIONS,
  aggregateSeries,
  computeAggregatedValue,
} from '../utils/pointHealth';

export type ChartVisualType = 'AreaChart' | 'LineChart' | 'ColumnChart' | 'ScatterChart';

export interface ChartStyleConfig {
  chartType: ChartVisualType;
  smoothCurve: boolean;
  showPoints: boolean;
  showGrid: boolean;
  customTitle?: string;
}

interface TelemetryChartProps {
  tags: TagCatalogItem[];
  seriesByTag: Record<string, TelemetryPoint[]>;
  secondaryAxisMap?: Record<string, boolean>;
  onToggleSecondaryAxis?: (tagId: string) => void;
  colorMap?: Record<string, string>;
  styleConfig?: ChartStyleConfig;
  onDropTag?: (tagId: string) => void;
  onRemoveTag?: (tagId: string) => void;
  onRequestExport?: (format: 'CSV' | 'JSON') => void;
  onChangeAggregationMode?: (tagId: string, mode: AggregationMode) => void;
}

export interface ChartGapInterval {
  startMs: number;
  endMs: number;
  startRatio: number;
  endRatio: number;
  reason: 'BAD_QUALITY' | 'MISSING_DATA';
  qualityCode?: number;
  label: string;
}

// Paleta oficial CTG Brasil (themes-CTG.css): azul primário, ciano, verde, laranja, vermelho, azul médio
export const CHART_PALETTE = ['#005bac', '#3eb4e4', '#6ebe44', '#f59721', '#ec4023', '#1e74bb'];

function isSampleInvalid(pt: TelemetryPoint): boolean {
  if (pt.value === null || pt.value === undefined || Number.isNaN(Number(pt.value))) {
    return true;
  }
  if (pt.quality_code !== undefined && pt.quality_code !== 192) {
    return true;
  }
  return false;
}

export const TelemetryChart: React.FC<TelemetryChartProps> = ({
  tags,
  seriesByTag,
  secondaryAxisMap = {},
  onToggleSecondaryAxis,
  colorMap = {},
  styleConfig = {
    chartType: 'AreaChart',
    smoothCurve: true,
    showPoints: false,
    showGrid: true,
  },
  onDropTag,
  onRemoveTag,
  onRequestExport,
  onChangeAggregationMode,
}) => {
  const [isDragOver, setIsDragOver] = useState(false);
  const [localAggByTag, setLocalAggByTag] = useState<Record<string, AggregationMode>>({});
  const { isDark } = useCtgTheme();

  const getTagAggregationMode = (tag: TagCatalogItem): AggregationMode => {
    if (tag.tag_type === 'DIGITAL') return 'RAW';
    return localAggByTag[tag.tag_id] || tag.aggregation_mode || 'AVG';
  };

  const handleSelectAggregation = (tagId: string, mode: AggregationMode) => {
    setLocalAggByTag((prev) => ({ ...prev, [tagId]: mode }));
    if (onChangeAggregationMode) {
      onChangeAggregationMode(tagId, mode);
    }
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    if (!isDragOver) setIsDragOver(true);
  };

  const handleDragLeave = () => {
    setIsDragOver(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(false);
    const tagId =
      e.dataTransfer.getData('application/x-lakehouse-tag') ||
      e.dataTransfer.getData('text/plain');
    if (tagId && onDropTag) {
      onDropTag(tagId);
    }
  };

  const primaryTag = tags[0];
  const isSingle = tags.length === 1;
  const primaryAggMode: AggregationMode = primaryTag ? getTagAggregationMode(primaryTag) : 'AVG';

  // Séries processadas com o modo de agregação de cada ponto analógico (mantendo Média 'AVG' como padrão)
  const processedSeriesByTag = useMemo(() => {
    const result: Record<string, TelemetryPoint[]> = {};
    for (const tag of tags) {
      const raw = seriesByTag[tag.tag_id] || [];
      const mode = getTagAggregationMode(tag);
      // Para RAW ou poucas amostras mantém pontos individuais; para modos agregados agrupa em janelas curtas
      const bucketSize = mode === 'RAW' ? 1 : raw.length >= 36 ? 3 : raw.length >= 18 ? 2 : 1;
      const aggregated = aggregateSeries(raw, mode, bucketSize);

      // Detecta saltos temporais grandes (> 2.4x passo mediano) e insere ponto nulo para quebrar a linha
      if (aggregated.length >= 3) {
        const diffs: number[] = [];
        for (let i = 1; i < aggregated.length; i++) {
          const dt =
            new Date(aggregated[i].event_time_utc).getTime() -
            new Date(aggregated[i - 1].event_time_utc).getTime();
          if (dt > 0) diffs.push(dt);
        }
        diffs.sort((a, b) => a - b);
        const medianStep = diffs[Math.floor(diffs.length / 2)] || 60000;
        const withTimeBreaks: TelemetryPoint[] = [];

        for (let i = 0; i < aggregated.length; i++) {
          if (i > 0) {
            const prevMs = new Date(aggregated[i - 1].event_time_utc).getTime();
            const currMs = new Date(aggregated[i].event_time_utc).getTime();
            if (currMs - prevMs > medianStep * 2.4) {
              const midMs = Math.round((prevMs + currMs) / 2);
              withTimeBreaks.push({
                event_time_utc: new Date(midMs).toISOString(),
                value: null,
                quality_code: 0,
              });
            }
          }
          withTimeBreaks.push(aggregated[i]);
        }
        result[tag.tag_id] = withTimeBreaks;
      } else {
        result[tag.tag_id] = aggregated;
      }
    }
    return result;
  }, [tags, seriesByTag, localAggByTag]);

  const singleStats = useMemo(() => {
    if (!isSingle || !primaryTag) return null;
    const pts = processedSeriesByTag[primaryTag.tag_id] || [];
    const validValues = pts
      .filter((d) => !isSampleInvalid(d))
      .map((d) => Number(d.value));
    if (validValues.length === 0) return null;

    const latest = validValues[validValues.length - 1];
    const previous = validValues.length > 1 ? validValues[validValues.length - 2] : latest;
    const delta = latest - previous;
    const min = Math.min(...validValues);
    const max = Math.max(...validValues);
    const avg = validValues.reduce((acc, v) => acc + v, 0) / validValues.length;
    const aggregatedMetric = computeAggregatedValue(validValues, primaryAggMode) ?? avg;

    return { latest, delta, min, max, avg, aggregatedMetric };
  }, [isSingle, primaryTag, processedSeriesByTag, primaryAggMode]);

  const { chartData, hasData, gapIntervals } = useMemo(() => {
    if (tags.length === 0) {
      return { chartData: [], hasData: false, gapIntervals: [] as ChartGapInterval[] };
    }

    if (isSingle && primaryTag) {
      const pts = processedSeriesByTag[primaryTag.tag_id] || [];
      if (pts.length === 0) {
        return { chartData: [], hasData: false, gapIntervals: [] as ChartGapInterval[] };
      }

      const showAlarms =
        styleConfig.chartType === 'AreaChart' || styleConfig.chartType === 'LineChart';

      const alarmLow =
        primaryTag.alarm_low !== null ? Number(primaryTag.alarm_low) : null;
      const alarmHigh =
        primaryTag.alarm_high !== null ? Number(primaryTag.alarm_high) : null;

      const header: unknown[] = [
        { type: 'datetime', label: 'Horário' },
        {
          type: 'number',
          label: `${primaryTag.description} (${primaryTag.engineering_unit}) [${AGGREGATION_MODE_LABELS[primaryAggMode]}]`,
        },
      ];
      if (showAlarms) {
        header.push({ type: 'number', label: 'Alarme Mínimo' });
        header.push({ type: 'number', label: 'Alarme Máximo' });
      }

      const rows: unknown[][] = [header];
      const timesMs = pts.map((p) => new Date(p.event_time_utc).getTime());
      const minTimeMs = Math.min(...timesMs);
      const maxTimeMs = Math.max(...timesMs);
      const totalSpanMs = Math.max(1, maxTimeMs - minTimeMs);

      const gaps: ChartGapInterval[] = [];
      let currentGapStartIdx: number | null = null;
      let currentGapReason: string = 'MISSING_DATA';
      let currentGapQuality: number | undefined = undefined;

      pts.forEach((pt, idx) => {
        const invalid = isSampleInvalid(pt);
        const numericValue = invalid ? null : Number(pt.value);
        const row: unknown[] = [new Date(pt.event_time_utc), numericValue];
        if (showAlarms) {
          row.push(alarmLow, alarmHigh);
        }
        rows.push(row);

        if (invalid) {
          if (currentGapStartIdx === null) {
            currentGapStartIdx = idx;
            currentGapReason =
              pt.quality_code !== undefined && pt.quality_code !== 192
                ? 'BAD_QUALITY'
                : 'MISSING_DATA';
            currentGapQuality = pt.quality_code;
          }
        } else if (currentGapStartIdx !== null) {
          const startIdx = Math.max(0, currentGapStartIdx - 1);
          const endIdx = idx;
          const startMs = timesMs[startIdx];
          const endMs = timesMs[endIdx];
          const reasonTyped: 'BAD_QUALITY' | 'MISSING_DATA' =
            currentGapReason === 'BAD_QUALITY' ? 'BAD_QUALITY' : 'MISSING_DATA';
          gaps.push({
            startMs,
            endMs,
            startRatio: Math.max(0, Math.min(1, (startMs - minTimeMs) / totalSpanMs)),
            endRatio: Math.max(0, Math.min(1, (endMs - minTimeMs) / totalSpanMs)),
            reason: reasonTyped,
            qualityCode: currentGapQuality,
            label:
              reasonTyped === 'BAD_QUALITY'
                ? `Qualidade Ruim (Código ${currentGapQuality ?? 0})`
                : 'Dado Ausente / Sem Leitura',
          });
          currentGapStartIdx = null;
        }
      });

      if (currentGapStartIdx !== null) {
        const startIdx = Math.max(0, currentGapStartIdx - 1);
        const endIdx = pts.length - 1;
        const startMs = timesMs[startIdx];
        const endMs = timesMs[endIdx];
        const reasonTyped: 'BAD_QUALITY' | 'MISSING_DATA' =
          currentGapReason === 'BAD_QUALITY' ? 'BAD_QUALITY' : 'MISSING_DATA';
        gaps.push({
          startMs,
          endMs,
          startRatio: Math.max(0, Math.min(1, (startMs - minTimeMs) / totalSpanMs)),
          endRatio: Math.max(0, Math.min(1, (endMs - minTimeMs) / totalSpanMs)),
          reason: reasonTyped,
          qualityCode: currentGapQuality,
          label:
            reasonTyped === 'BAD_QUALITY'
              ? `Qualidade Ruim (Código ${currentGapQuality ?? 0})`
              : 'Dado Ausente / Sem Leitura',
        });
      }

      return { chartData: rows, hasData: true, gapIntervals: gaps };
    }

    // Modo Multi-Tag: alinha timestamps por segundo SEM ligar pontos ausentes (sem forward-fill)
    const timeBuckets = new Map<number, Record<string, { value: number | null; quality?: number }>>();
    for (const tag of tags) {
      const pts = processedSeriesByTag[tag.tag_id] || [];
      for (const pt of pts) {
        const secMs = Math.floor(new Date(pt.event_time_utc).getTime() / 1000) * 1000;
        if (!timeBuckets.has(secMs)) {
          timeBuckets.set(secMs, {});
        }
        const invalid = isSampleInvalid(pt);
        timeBuckets.get(secMs)![tag.tag_id] = {
          value: invalid ? null : Number(pt.value),
          quality: pt.quality_code,
        };
      }
    }

    const sortedTimes = Array.from(timeBuckets.keys()).sort((a, b) => a - b);
    if (sortedTimes.length === 0) {
      return { chartData: [], hasData: false, gapIntervals: [] as ChartGapInterval[] };
    }

    const header: unknown[] = [{ type: 'datetime', label: 'Horário' }];
    for (const tag of tags) {
      const mode = getTagAggregationMode(tag);
      header.push({
        type: 'number',
        label: `${tag.description} (${tag.engineering_unit}) [${AGGREGATION_MODE_LABELS[mode]}]`,
      });
    }

    const minTimeMs = sortedTimes[0];
    const maxTimeMs = sortedTimes[sortedTimes.length - 1];
    const totalSpanMs = Math.max(1, maxTimeMs - minTimeMs);
    const gaps: ChartGapInterval[] = [];
    let gapStartMs: number | null = null;
    let gapReason: 'BAD_QUALITY' | 'MISSING_DATA' = 'MISSING_DATA';

    const rows: unknown[][] = [header];
    for (let i = 0; i < sortedTimes.length; i++) {
      const ts = sortedTimes[i];
      const bucket = timeBuckets.get(ts)!;
      const row: unknown[] = [new Date(ts)];
      let anyMissingOrBad = false;
      let anyBadQuality = false;

      for (const tag of tags) {
        const entry = bucket[tag.tag_id];
        if (!entry || entry.value === null) {
          row.push(null);
          anyMissingOrBad = true;
          if (entry && entry.quality !== undefined && entry.quality !== 192) {
            anyBadQuality = true;
          }
        } else {
          row.push(entry.value);
        }
      }
      rows.push(row);

      if (anyMissingOrBad) {
        if (gapStartMs === null) {
          gapStartMs = i > 0 ? sortedTimes[i - 1] : ts;
          gapReason = anyBadQuality ? 'BAD_QUALITY' : 'MISSING_DATA';
        }
      } else if (gapStartMs !== null) {
        gaps.push({
          startMs: gapStartMs,
          endMs: ts,
          startRatio: Math.max(0, Math.min(1, (gapStartMs - minTimeMs) / totalSpanMs)),
          endRatio: Math.max(0, Math.min(1, (ts - minTimeMs) / totalSpanMs)),
          reason: gapReason,
          label:
            gapReason === 'BAD_QUALITY'
              ? 'Qualidade Ruim (Bad/Stale)'
              : 'Dado Ausente em Série',
        });
        gapStartMs = null;
      }
    }

    if (gapStartMs !== null) {
      const endMs = sortedTimes[sortedTimes.length - 1];
      gaps.push({
        startMs: gapStartMs,
        endMs,
        startRatio: Math.max(0, Math.min(1, (gapStartMs - minTimeMs) / totalSpanMs)),
        endRatio: Math.max(0, Math.min(1, (endMs - minTimeMs) / totalSpanMs)),
        reason: gapReason,
        label:
          gapReason === 'BAD_QUALITY'
            ? 'Qualidade Ruim (Bad/Stale)'
            : 'Dado Ausente em Série',
      });
    }

    return { chartData: rows, hasData: true, gapIntervals: gaps };
  }, [tags, isSingle, primaryTag, processedSeriesByTag, styleConfig.chartType, primaryAggMode]);

  const alarmLow =
    isSingle && primaryTag?.alarm_low !== null ? Number(primaryTag?.alarm_low) : undefined;
  const alarmHigh =
    isSingle && primaryTag?.alarm_high !== null ? Number(primaryTag?.alarm_high) : undefined;
  const lowerLimit =
    isSingle && primaryTag?.lower_limit !== null ? Number(primaryTag?.lower_limit) : undefined;
  const upperLimit =
    isSingle && primaryTag?.upper_limit !== null ? Number(primaryTag?.upper_limit) : undefined;

  const isAlarming =
    isSingle &&
    singleStats &&
    ((alarmLow !== undefined && singleStats.latest < alarmLow) ||
      (alarmHigh !== undefined && singleStats.latest > alarmHigh));

  const primaryColor =
    (primaryTag && colorMap[primaryTag.tag_id]) ||
    (isAlarming ? '#ec4023' : isDark ? '#3eb4e4' : CHART_PALETTE[0]);

  const hasSecondaryAxis =
    !isSingle && tags.some((t) => Boolean(secondaryAxisMap[t.tag_id]));

  const primaryAxisUnits = Array.from(
    new Set(tags.filter((t) => !secondaryAxisMap[t.tag_id]).map((t) => t.engineering_unit))
  )
    .filter(Boolean)
    .join(' / ');

  const secondaryAxisUnits = Array.from(
    new Set(tags.filter((t) => secondaryAxisMap[t.tag_id]).map((t) => t.engineering_unit))
  )
    .filter(Boolean)
    .join(' / ');

  const seriesColors = isSingle
    ? styleConfig.chartType === 'AreaChart' || styleConfig.chartType === 'LineChart'
      ? [primaryColor, '#f59721', '#ec4023']
      : [primaryColor]
    : tags.map((t, idx) => colorMap[t.tag_id] || CHART_PALETTE[idx % CHART_PALETTE.length]);

  const areaOpacity = styleConfig.chartType === 'AreaChart' ? (isDark ? 0.2 : 0.14) : 0;
  const axisTextColor = isDark ? '#c2c7cf' : '#626366';
  const gridlineColor = styleConfig.showGrid
    ? isDark
      ? '#272b2f'
      : '#e6e8eb'
    : 'transparent';
  const secondaryAxisColor = isDark ? '#3eb4e4' : '#005bac';

  const options: Record<string, unknown> = {
    backgroundColor: 'transparent',
    // Nunca ligar os pontos onde não houver dados ou qualidade for ruim
    interpolateNulls: false,
    curveType: styleConfig.smoothCurve ? 'function' : 'none',
    pointSize: styleConfig.chartType === 'ScatterChart' ? 5 : styleConfig.showPoints ? 4 : 0,
    legend: { position: 'none' },
    focusTarget: styleConfig.chartType === 'ScatterChart' ? 'datum' : 'category',
    crosshair: {
      trigger: 'both',
      orientation: 'vertical',
      color: isDark ? '#8c9199' : '#626366',
      opacity: 0.45,
    },
    colors: seriesColors,
    series: isSingle
      ? {
          0: { lineWidth: 2.5, areaOpacity },
          1: { lineWidth: 1.25, areaOpacity: 0, lineDashStyle: [5, 5] },
          2: { lineWidth: 1.25, areaOpacity: 0, lineDashStyle: [5, 5] },
        }
      : Object.fromEntries(
          tags.map((t, idx) => [
            idx,
            {
              lineWidth: 2.25,
              areaOpacity: styleConfig.chartType === 'AreaChart' ? 0.08 : 0,
              targetAxisIndex: secondaryAxisMap[t.tag_id] ? 1 : 0,
            },
          ])
        ),
    hAxis: {
      format: 'HH:mm:ss',
      baselineColor: 'transparent',
      gridlines: { color: 'transparent', count: 6 },
      minorGridlines: { color: 'transparent' },
      textStyle: { color: axisTextColor, fontSize: 11 },
    },
    vAxes: hasSecondaryAxis
      ? {
          0: {
            title: primaryAxisUnits || undefined,
            titleTextStyle: { color: axisTextColor, fontSize: 11, italic: false },
            baselineColor: 'transparent',
            gridlines: { color: gridlineColor, count: 5 },
            minorGridlines: { color: 'transparent' },
            textStyle: { color: axisTextColor, fontSize: 11 },
          },
          1: {
            title: secondaryAxisUnits || 'Eixo 2',
            titleTextStyle: { color: secondaryAxisColor, fontSize: 11, italic: false },
            baselineColor: 'transparent',
            gridlines: { color: 'transparent' },
            minorGridlines: { color: 'transparent' },
            textStyle: { color: secondaryAxisColor, fontSize: 11 },
          },
        }
      : {
          0: {
            title: primaryAxisUnits || undefined,
            titleTextStyle: { color: axisTextColor, fontSize: 11, italic: false },
            baselineColor: 'transparent',
            viewWindow: isSingle
              ? {
                  min: lowerLimit !== undefined ? lowerLimit * 0.95 : undefined,
                  max: upperLimit !== undefined ? upperLimit * 1.05 : undefined,
                }
              : undefined,
            gridlines: { color: gridlineColor, count: 5 },
            minorGridlines: { color: 'transparent' },
            textStyle: { color: axisTextColor, fontSize: 11 },
          },
        },
    tooltip: {
      textStyle: { color: '#191c1e', fontSize: 12 },
      showColorCode: true,
    },
    chartArea: {
      left: 52,
      right: hasSecondaryAxis ? 56 : 16,
      top: 14,
      bottom: 32,
      width: '100%',
      height: '82%',
    },
    animation: { duration: 250, easing: 'out' },
  };

  const deltaPositive = singleStats && singleStats.delta > 0.0001;
  const deltaNegative = singleStats && singleStats.delta < -0.0001;
  const hasAnalogTags = tags.some((t) => t.tag_type === 'ANALOG');

  return (
    <div
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className={`relative bg-white/95 backdrop-blur-md p-6 border rounded-2xl shadow-[0_4px_24px_-6px_rgba(15,23,42,0.08)] space-y-4 transition-all ${
        isDragOver
          ? 'border-blue-500 ring-4 ring-blue-500/20 bg-blue-50/30'
          : 'border-slate-200/80'
      }`}
    >
      {isDragOver && (
        <div className="absolute inset-0 z-10 rounded-2xl bg-blue-600/10 backdrop-blur-[1px] border-2 border-dashed border-blue-500 flex items-center justify-center pointer-events-none">
          <div className="bg-white px-5 py-3 rounded-2xl shadow-lg border border-blue-200 flex items-center gap-2.5 text-sm font-semibold text-blue-700">
            <PlusCircle className="w-5 h-5 text-blue-600" />
            Solte o ponto aqui para adicionar ao gráfico
          </div>
        </div>
      )}

      {/* Cabeçalho estilo Apple + Chips Multi-Tag com Eixo Secundário e Agregação */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-2">
          {styleConfig.customTitle ? (
            <h3 className="text-base font-semibold tracking-tight text-slate-900">
              {styleConfig.customTitle}
            </h3>
          ) : isSingle && primaryTag ? (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-base font-semibold tracking-tight text-slate-900">
                  {primaryTag.description}
                </h3>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-medium bg-slate-100 text-slate-500">
                  {primaryTag.tag_id}
                </span>
                {primaryTag.tag_type === 'ANALOG' && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-blue-50 text-blue-700 border border-blue-200/70">
                    Agregação: {AGGREGATION_MODE_LABELS[primaryAggMode]}
                  </span>
                )}
              </div>

              {singleStats && (
                <div className="flex items-baseline gap-2.5">
                  <span className="text-3xl font-bold tracking-tight tabular-nums text-slate-900">
                    {singleStats.latest.toFixed(2)}
                  </span>
                  <span className="text-sm font-medium text-slate-400">
                    {primaryTag.engineering_unit}
                  </span>
                  <span
                    className={`inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full text-xs font-semibold tabular-nums ${
                      deltaPositive
                        ? 'bg-emerald-50 text-emerald-600'
                        : deltaNegative
                        ? 'bg-rose-50 text-rose-600'
                        : 'bg-slate-100 text-slate-500'
                    }`}
                  >
                    {deltaPositive ? (
                      <ArrowUpRight className="w-3.5 h-3.5" />
                    ) : deltaNegative ? (
                      <ArrowDownRight className="w-3.5 h-3.5" />
                    ) : (
                      <Minus className="w-3.5 h-3.5" />
                    )}
                    {singleStats.delta >= 0
                      ? `+${singleStats.delta.toFixed(2)}`
                      : singleStats.delta.toFixed(2)}
                  </span>
                </div>
              )}
            </>
          ) : (
            <div>
              <h3 className="text-base font-semibold tracking-tight text-slate-900">
                Análise Multi-Variável ({tags.length} séries)
              </h3>
              <p className="text-xs text-slate-400">
                Clique em <strong>Y1 / Y2</strong> nos chips abaixo para alternar entre eixo primário e secundário
              </p>
            </div>
          )}

          {/* Chips dos pontos plotados + Seletor de Modo de Agregação para pontos analógicos */}
          <div className="flex flex-wrap items-center gap-1.5 pt-1">
            {tags.map((tag, idx) => {
              const chipColor =
                colorMap[tag.tag_id] ||
                (isSingle ? primaryColor : CHART_PALETTE[idx % CHART_PALETTE.length]);
              const isSecondary = Boolean(secondaryAxisMap[tag.tag_id]);
              const tagAgg = getTagAggregationMode(tag);

              return (
                <span
                  key={tag.tag_id}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium bg-slate-100 text-slate-700 border border-slate-200/70"
                >
                  <span
                    className="w-2.5 h-2.5 rounded-full shrink-0"
                    style={{ backgroundColor: chipColor }}
                  />
                  <span>{tag.description}</span>

                  {tag.tag_type === 'ANALOG' && !isSingle && (
                    <select
                      value={tagAgg}
                      onChange={(e) =>
                        handleSelectAggregation(tag.tag_id, e.target.value as AggregationMode)
                      }
                      title="Modo de agregação do ponto analógico (Padrão: Média)"
                      className="ml-0.5 px-1.5 py-0.2 rounded bg-white border border-slate-200 text-[10px] font-semibold text-blue-700 focus:outline-none"
                    >
                      {AGGREGATION_MODE_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.shortLabel}
                        </option>
                      ))}
                    </select>
                  )}

                  {!isSingle && onToggleSecondaryAxis && (
                    <button
                      type="button"
                      onClick={() => onToggleSecondaryAxis(tag.tag_id)}
                      className={`px-1.5 py-0.2 rounded text-[10px] font-bold transition-colors ${
                        isSecondary
                          ? 'bg-blue-600 text-white'
                          : 'bg-white text-slate-500 border border-slate-200 hover:bg-slate-200'
                      }`}
                      title="Alternar entre Eixo Primário (Y1) e Eixo Secundário (Y2)"
                    >
                      {isSecondary ? 'Y2' : 'Y1'}
                    </button>
                  )}

                  {tags.length > 1 && onRemoveTag && (
                    <button
                      type="button"
                      onClick={() => onRemoveTag(tag.tag_id)}
                      className="text-slate-400 hover:text-slate-700 ml-0.5"
                      title="Remover do gráfico"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </span>
              );
            })}

            {/* Seletor de Modo de Agregação no modo Single para Ponto Analógico (Padrão: Média) */}
            {isSingle && primaryTag && primaryTag.tag_type === 'ANALOG' && (
              <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-slate-50 border border-slate-200 text-[11px] text-slate-600 print:hidden">
                <SlidersHorizontal className="w-3 h-3 text-blue-600" />
                <span className="font-medium">Agregação:</span>
                <select
                  value={primaryAggMode}
                  onChange={(e) =>
                    handleSelectAggregation(
                      primaryTag.tag_id,
                      e.target.value as AggregationMode
                    )
                  }
                  className="bg-white border border-slate-200 rounded-md px-2 py-0.5 text-[11px] font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
                  title="Configurar modo de agregação do ponto analógico (Padrão: Média)"
                >
                  {AGGREGATION_MODE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* Indicador de Lacuna Hachurada quando houver dados ausentes ou qualidade ruim */}
            {gapIntervals.length > 0 && (
              <span
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-rose-50 text-rose-700 border border-rose-200"
                title="Onde não há dados ou a qualidade é ruim (Bad/Stale), os pontos não são ligados e a região é exibida com lacuna hachurada"
              >
                <span
                  className="w-3.5 h-3 rounded-xs border border-rose-400 shrink-0"
                  style={{
                    backgroundImage:
                      'repeating-linear-gradient(-45deg, rgba(244,63,94,0.35), rgba(244,63,94,0.35) 3px, rgba(254,226,226,0.7) 3px, rgba(254,226,226,0.7) 6px)',
                  }}
                />
                <AlertTriangle className="w-3 h-3 text-rose-600 shrink-0" />
                <span>
                  Lacuna Hachurada ({gapIntervals.length}): Ponto Ausente / Qualidade Ruim
                </span>
              </span>
            )}
          </div>
        </div>

        {/* Estatísticas + Exportar CSV/JSON */}
        <div className="flex flex-col items-end gap-2.5">
          <div className="flex items-center gap-2">
            {isSingle && singleStats && (
              <div className="inline-flex items-center bg-slate-100/80 p-1 rounded-xl border border-slate-200/60 text-xs tabular-nums">
                <div className="px-3 py-1 text-center">
                  <span className="block text-[10px] uppercase tracking-wider text-slate-400">
                    Mín
                  </span>
                  <span className="font-semibold text-slate-700">{singleStats.min.toFixed(1)}</span>
                </div>
                <div className="w-px h-6 bg-slate-200" />
                <div className="px-3 py-1 text-center">
                  <span className="block text-[10px] uppercase tracking-wider text-slate-400">
                    Média
                  </span>
                  <span className="font-semibold text-slate-700">{singleStats.avg.toFixed(1)}</span>
                </div>
                <div className="w-px h-6 bg-slate-200" />
                <div className="px-3 py-1 text-center">
                  <span className="block text-[10px] uppercase tracking-wider text-slate-400">
                    Máx
                  </span>
                  <span className="font-semibold text-slate-700">{singleStats.max.toFixed(1)}</span>
                </div>
                {primaryAggMode !== 'AVG' && primaryAggMode !== 'RAW' && (
                  <>
                    <div className="w-px h-6 bg-slate-200" />
                    <div className="px-3 py-1 text-center bg-blue-50/80 rounded-lg">
                      <span className="block text-[10px] uppercase tracking-wider text-blue-600 font-semibold">
                        {AGGREGATION_MODE_LABELS[primaryAggMode]}
                      </span>
                      <span className="font-bold text-blue-700">
                        {singleStats.aggregatedMetric.toFixed(2)}
                      </span>
                    </div>
                  </>
                )}
              </div>
            )}

            {onRequestExport && (
              <div className="flex items-center gap-1.5 print:hidden">
                <button
                  type="button"
                  onClick={() => onRequestExport('CSV')}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 transition-colors"
                  title="Exportar CSV"
                >
                  <Download className="w-3.5 h-3.5 text-emerald-600" />
                  CSV
                </button>
                <button
                  type="button"
                  onClick={() => onRequestExport('JSON')}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 transition-colors"
                  title="Exportar JSON"
                >
                  <Download className="w-3.5 h-3.5 text-blue-600" />
                  JSON
                </button>
              </div>
            )}
          </div>

          <span className="text-[11px] text-slate-400 print:hidden">
            {hasAnalogTags
              ? 'Agregação padrão: Média · Lacunas hachuradas indicam falha/ausência de dados'
              : 'Arraste pontos da árvore para sobrepor no gráfico'}
          </span>
        </div>
      </div>

      {/* Área do Gráfico com Sobreposição de Lacunas Hachuradas */}
      {!hasData ? (
        <div className="flex flex-col items-center justify-center h-64 bg-slate-50/70 border border-dashed border-slate-200 rounded-xl text-slate-400 text-sm gap-2">
          <div className="w-2.5 h-2.5 rounded-full bg-blue-500 animate-ping" />
          <span>Aguardando telemetria ou arraste um ponto da árvore...</span>
        </div>
      ) : (
        <div className="pt-1 relative">
          <Chart
            chartType={styleConfig.chartType}
            width="100%"
            height="340px"
            data={chartData}
            options={options}
            loader={<div className="p-6 text-slate-400 text-sm">Carregando gráfico...</div>}
          />

          {/* Overlay de Lacunas Hachuradas (onde não há dados ou qualidade é ruim) */}
          {gapIntervals.length > 0 && (
            <div
              className="absolute pointer-events-none overflow-hidden"
              style={{
                left: 52,
                right: hasSecondaryAxis ? 56 : 16,
                top: 18,
                bottom: 44,
              }}
            >
              {gapIntervals.map((gap, index) => {
                const leftPct = Math.max(0, Math.min(98, gap.startRatio * 100));
                const rawWidthPct = (gap.endRatio - gap.startRatio) * 100;
                const widthPct = Math.max(2.2, Math.min(100 - leftPct, rawWidthPct));

                return (
                  <div
                    key={`${gap.startMs}-${index}`}
                    style={{
                      left: `${leftPct}%`,
                      width: `${widthPct}%`,
                      backgroundImage:
                        'repeating-linear-gradient(-45deg, rgba(244, 63, 94, 0.16), rgba(244, 63, 94, 0.16) 6px, rgba(254, 226, 226, 0.34) 6px, rgba(254, 226, 226, 0.34) 12px)',
                    }}
                    className="absolute top-0 bottom-0 border-x-2 border-dashed border-rose-400/80 flex items-start justify-center pt-2"
                  >
                    <span className="px-1.5 py-0.5 rounded bg-rose-600/90 text-white text-[9px] font-bold tracking-wide uppercase shadow-xs whitespace-nowrap">
                      {widthPct > 12 ? gap.label : 'Sem Dados / Bad'}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
