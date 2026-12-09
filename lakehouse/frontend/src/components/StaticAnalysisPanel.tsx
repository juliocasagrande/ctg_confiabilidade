import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Database,
  Download,
  FileSpreadsheet,
  FileText,
  Palette,
  Printer,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react';
import { fetchTelemetryExport } from '../services/api';
import {
  AggregationMode,
  AssetTreeRow,
  AuthUser,
  TagCatalogItem,
  TelemetryPoint,
  TreeNodeSelection,
} from '../types/industrial';
import { AGGREGATION_MODE_LABELS, computeAggregatedValue } from '../utils/pointHealth';
import {
  CHART_PALETTE,
  ChartStyleConfig,
  ChartVisualType,
  TelemetryChart,
} from './TelemetryChart';

interface StaticAnalysisPanelProps {
  tags: TagCatalogItem[];
  assetRows: AssetTreeRow[];
  selection: TreeNodeSelection;
  user: AuthUser;
  plottedTagIds: string[];
  onAddPlotTag: (tagId: string) => void;
  onRemovePlotTag: (tagId: string) => void;
  secondaryAxisMap: Record<string, boolean>;
  onToggleSecondaryAxis: (tagId: string) => void;
  onRequestExport: (format: 'CSV' | 'JSON') => void;
  onChangeAggregationMode?: (tagId: string, mode: AggregationMode) => void;
}

interface TagStatisticalSummary {
  tag: TagCatalogItem;
  plantName: string;
  unitName: string;
  equipmentName: string;
  count: number;
  goodQualityPct: number;
  min: number | null;
  minTime: string | null;
  max: number | null;
  maxTime: string | null;
  avg: number | null;
  median: number | null;
  p95: number | null;
  stdDev: number | null;
  cvPct: number | null;
  latest: number | null;
  slopePerHour: number | null;
  alarmViolations: number;
  compliancePct: number;
  status: 'CONFORME' | 'ATENÇÃO' | 'VIOLAÇÃO' | 'SEM DADOS';
  diagnosticText: string;
}

interface CriticalEventRow {
  timestamp: string;
  tagId: string;
  description: string;
  unit: string;
  eventType: 'VIOLAÇÃO ALARME ALTO' | 'VIOLAÇÃO ALARME BAIXO' | 'PICO MÁXIMO' | 'VALE MÍNIMO' | 'TRANSIÇÃO DIGITAL';
  value: number;
  referenceLimit: string;
  severity: 'HIGH' | 'MEDIUM' | 'INFO';
}

function toLocalDateTimeInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}`;
}

function downsampleSeries(
  points: TelemetryPoint[],
  maxPoints: number,
  mode: AggregationMode = 'AVG'
): TelemetryPoint[] {
  if (maxPoints <= 0 || points.length <= maxPoints) return points;
  const bucketSize = points.length / maxPoints;
  const result: TelemetryPoint[] = [];

  for (let i = 0; i < maxPoints; i++) {
    const start = Math.floor(i * bucketSize);
    const end = Math.min(points.length, Math.floor((i + 1) * bucketSize));
    const slice = points.slice(start, Math.max(start + 1, end));
    const badSample = slice.find(
      (p) =>
        p.value === null ||
        p.value === undefined ||
        Number.isNaN(Number(p.value)) ||
        (p.quality_code !== undefined && p.quality_code !== 192)
    );
    const midPoint = slice[Math.floor(slice.length / 2)];
    if (badSample) {
      result.push({
        event_time_utc: badSample.event_time_utc,
        value: null,
        quality_code: badSample.quality_code ?? 0,
      });
      continue;
    }
    const validVals = slice.map((p) => Number(p.value));
    const aggVal = computeAggregatedValue(validVals, mode);
    result.push({
      event_time_utc: midPoint.event_time_utc,
      value: aggVal,
      quality_code: 192,
    });
  }
  return result;
}

function computeQuantile(sorted: number[], q: number): number | null {
  if (sorted.length === 0) return null;
  const pos = (sorted.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  if (sorted[base + 1] !== undefined) {
    return sorted[base] + rest * (sorted[base + 1] - sorted[base]);
  }
  return sorted[base];
}

function computePearsonCorrelation(ptsA: TelemetryPoint[], ptsB: TelemetryPoint[]): number | null {
  if (ptsA.length < 3 || ptsB.length < 3) return null;
  const mapB = new Map<number, number>();
  for (const p of ptsB) {
    const sec = Math.floor(new Date(p.event_time_utc).getTime() / 1000);
    mapB.set(sec, Number(p.value));
  }
  const pairs: [number, number][] = [];
  for (const p of ptsA) {
    const sec = Math.floor(new Date(p.event_time_utc).getTime() / 1000);
    const vb = mapB.get(sec) ?? mapB.get(sec - 1) ?? mapB.get(sec + 1);
    if (vb !== undefined) {
      pairs.push([Number(p.value), vb]);
    }
  }
  if (pairs.length < 3) {
    const n = Math.min(ptsA.length, ptsB.length);
    for (let i = 0; i < n; i++) {
      pairs.push([Number(ptsA[i].value), Number(ptsB[i].value)]);
    }
  }
  if (pairs.length < 3) return null;
  const meanX = pairs.reduce((s, x) => s + x[0], 0) / pairs.length;
  const meanY = pairs.reduce((s, x) => s + x[1], 0) / pairs.length;
  let num = 0;
  let denX = 0;
  let denY = 0;
  for (const [x, y] of pairs) {
    const dx = x - meanX;
    const dy = y - meanY;
    num += dx * dy;
    denX += dx * dx;
    denY += dy * dy;
  }
  const den = Math.sqrt(denX * denY);
  if (den < 1e-9) return 0;
  return Math.max(-1, Math.min(1, num / den));
}

export const StaticAnalysisPanel: React.FC<StaticAnalysisPanelProps> = ({
  tags,
  assetRows,
  selection,
  user,
  plottedTagIds,
  onAddPlotTag,
  onRemovePlotTag,
  secondaryAxisMap,
  onToggleSecondaryAxis,
  onRequestExport,
  onChangeAggregationMode,
}) => {
  const [startLocal, setStartLocal] = useState<string>(() =>
    toLocalDateTimeInput(new Date(Date.now() - 15 * 60 * 1000))
  );
  const [endLocal, setEndLocal] = useState<string>(() => toLocalDateTimeInput(new Date()));
  const [activePreset, setActivePreset] = useState<'15m' | '1h' | '24h' | 'custom'>('15m');
  const [rawSeries, setRawSeries] = useState<Record<string, TelemetryPoint[]>>({});
  const [totalFetched, setTotalFetched] = useState<number>(0);
  const [maxPlotPoints, setMaxPlotPoints] = useState<number>(90);
  const [loading, setLoading] = useState(false);
  const [showConfig, setShowConfig] = useState(false);
  const [showReportSettings, setShowReportSettings] = useState(false);

  // Configurações dedicadas de Cabeçalho, Rodapé e Parecer do Relatório A4
  const [reportTitle, setReportTitle] = useState(
    'RELATÓRIO TÉCNICO DE ANÁLISE ESTÁTICA E CONFORMIDADE OPERACIONAL'
  );
  const [reportDocCode, setReportDocCode] = useState(() => {
    const d = new Date();
    const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(
      d.getDate()
    ).padStart(2, '0')}`;
    return `REL-ENG-${ymd}-01`;
  });
  const [reportRevision, setReportRevision] = useState('Rev. 1.0');
  const [reportHeaderOrg, setReportHeaderOrg] = useState(
    'CTG Brasil · Diretoria de Operação & Engenharia de Manutenção (ISA-95)'
  );
  const [reportFooterText, setReportFooterText] = useState(
    'Documento Técnico Gerado pelo Industrial Data Lakehouse (Parquet / DuckDB / ODCS) · Uso Interno Restrito'
  );
  const [engineerNotes, setEngineerNotes] = useState('');

  const [colorMap, setColorMap] = useState<Record<string, string>>({});
  const [styleConfig, setStyleConfig] = useState<ChartStyleConfig>({
    chartType: 'AreaChart',
    smoothCurve: true,
    showPoints: false,
    showGrid: true,
    customTitle: '',
  });

  const plottedTags = useMemo(
    () => tags.filter((t) => plottedTagIds.includes(t.tag_id)),
    [tags, plottedTagIds]
  );

  // Mapa rápido de equipamento -> contexto ISA-95 (Usina, UG/Área, Equipamento)
  const equipmentContextMap = useMemo(() => {
    const map = new Map<
      string,
      { enterpriseName: string; plantId: string; plantName: string; unitName: string; equipmentName: string }
    >();
    for (const r of assetRows) {
      if (r.equipment_id) {
        map.set(r.equipment_id, {
          enterpriseName: r.enterprise_name || 'CTG Brasil',
          plantId: r.plant_id || '-',
          plantName: r.plant_name || 'Usina',
          unitName: r.unit_name || 'Unidade / Área',
          equipmentName: r.equipment_name || r.equipment_id,
        });
      }
    }
    return map;
  }, [assetRows]);

  const displaySeries = useMemo(() => {
    const out: Record<string, TelemetryPoint[]> = {};
    for (const id of plottedTagIds) {
      const tagObj = tags.find((t) => t.tag_id === id);
      const aggMode: AggregationMode =
        tagObj?.tag_type === 'DIGITAL' ? 'RAW' : tagObj?.aggregation_mode || 'AVG';
      out[id] = downsampleSeries(rawSeries[id] || [], maxPlotPoints, aggMode);
    }
    return out;
  }, [rawSeries, plottedTagIds, maxPlotPoints, tags]);

  const runDatabaseQuery = async (customStart?: string, customEnd?: string) => {
    if (plottedTagIds.length === 0) return;
    setLoading(true);
    try {
      const s = customStart ?? startLocal;
      const e = customEnd ?? endLocal;
      const startIso = s ? new Date(s).toISOString() : undefined;
      const endIso = e ? new Date(e).toISOString() : undefined;

      const rows = await fetchTelemetryExport({
        tagIds: plottedTagIds,
        start: startIso,
        end: endIso,
        limit: 15000,
      });

      const grouped: Record<string, TelemetryPoint[]> = {};
      for (const id of plottedTagIds) grouped[id] = [];

      for (const row of rows) {
        if (row.tag_id && grouped[row.tag_id]) {
          grouped[row.tag_id].push({
            event_time_utc: row.event_time_utc,
            value:
              row.value === null || row.value === undefined || Number.isNaN(Number(row.value))
                ? null
                : Number(row.value),
            quality_code: row.quality_code,
          });
        }
      }

      for (const id of Object.keys(grouped)) {
        grouped[id].sort(
          (a, b) => new Date(a.event_time_utc).getTime() - new Date(b.event_time_utc).getTime()
        );
      }

      setRawSeries(grouped);
      setTotalFetched(rows.length);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    runDatabaseQuery();
  }, [plottedTagIds.join(',')]);

  const applyPreset = (label: '15m' | '1h' | '24h', minutes: number) => {
    const now = new Date();
    const s = toLocalDateTimeInput(new Date(now.getTime() - minutes * 60 * 1000));
    const e = toLocalDateTimeInput(now);
    setActivePreset(label);
    setStartLocal(s);
    setEndLocal(e);
    runDatabaseQuery(s, e);
  };

  // --- Motor Inteligente de Estatísticas, Tendência, Conformidade e Eventos ---
  const tagSummaries: TagStatisticalSummary[] = useMemo(() => {
    return plottedTags.map((tag) => {
      const ctx = equipmentContextMap.get(tag.equipment_id);
      const plantName = ctx?.plantName || 'CTG Brasil';
      const unitName = ctx?.unitName || 'Área Operacional';
      const equipmentName = ctx?.equipmentName || tag.equipment_id;

      const pts = rawSeries[tag.tag_id] || [];
      if (pts.length === 0) {
        return {
          tag,
          plantName,
          unitName,
          equipmentName,
          count: 0,
          goodQualityPct: 100,
          min: null,
          minTime: null,
          max: null,
          maxTime: null,
          avg: null,
          median: null,
          p95: null,
          stdDev: null,
          cvPct: null,
          latest: null,
          slopePerHour: null,
          alarmViolations: 0,
          compliancePct: 100,
          status: 'SEM DADOS',
          diagnosticText: 'Sem amostras registradas no intervalo selecionado.',
        };
      }

      let min = Infinity;
      let minTime: string | null = null;
      let max = -Infinity;
      let maxTime: string | null = null;
      let sum = 0;
      let goodCount = 0;
      let alarmViolations = 0;

      const alarmLow = tag.alarm_low !== null && tag.alarm_low !== '' ? Number(tag.alarm_low) : null;
      const alarmHigh = tag.alarm_high !== null && tag.alarm_high !== '' ? Number(tag.alarm_high) : null;

      const values: number[] = [];
      for (const p of pts) {
        const isGood =
          p.value !== null &&
          p.value !== undefined &&
          !Number.isNaN(Number(p.value)) &&
          (p.quality_code === undefined || p.quality_code === 192);
        if (isGood) {
          goodCount++;
          const v = Number(p.value);
          values.push(v);
          sum += v;
          if (v < min) {
            min = v;
            minTime = p.event_time_utc;
          }
          if (v > max) {
            max = v;
            maxTime = p.event_time_utc;
          }
          if (tag.tag_type === 'ANALOG') {
            if ((alarmLow !== null && v < alarmLow) || (alarmHigh !== null && v > alarmHigh)) {
              alarmViolations++;
            }
          }
        }
      }

      const totalCount = pts.length;
      const count = values.length;
      const avg = count > 0 ? sum / count : 0;
      const sorted = [...values].sort((a, b) => a - b);
      const median = computeQuantile(sorted, 0.5);
      const p95 = computeQuantile(sorted, 0.95);
      const variance = values.reduce((acc, v) => acc + (v - avg) ** 2, 0) / Math.max(1, count);
      const stdDev = Math.sqrt(variance);
      const cvPct = Math.abs(avg) > 1e-6 ? (stdDev / Math.abs(avg)) * 100 : 0;
      const latest = count > 0 ? values[values.length - 1] : 0;
      const goodQualityPct = Number(((goodCount / Math.max(1, totalCount)) * 100).toFixed(1));
      const compliancePct = Number((((Math.max(1, count) - alarmViolations) / Math.max(1, count)) * 100).toFixed(1));

      // Regressão linear simples para inclinação por hora (tendência)
      let slopePerHour: number | null = null;
      if (count >= 3) {
        const t0 = new Date(pts[0].event_time_utc).getTime();
        const tLast = new Date(pts[count - 1].event_time_utc).getTime();
        const spanHours = (tLast - t0) / 3600000;
        if (spanHours > 0.001) {
          slopePerHour = (latest - values[0]) / spanHours;
        }
      }

      let status: TagStatisticalSummary['status'] = 'CONFORME';
      if (alarmViolations > 0) {
        status = 'VIOLAÇÃO';
      } else if (
        tag.tag_type === 'ANALOG' &&
        ((alarmHigh !== null && max >= alarmHigh * 0.97) ||
          (alarmLow !== null && min <= alarmLow * 1.03) ||
          cvPct > 25)
      ) {
        status = 'ATENÇÃO';
      }

      let diagnosticText = '';
      if (tag.tag_type === 'DIGITAL') {
        let transitions = 0;
        for (let i = 1; i < values.length; i++) {
          if (values[i] !== values[i - 1]) transitions++;
        }
        const pctActive = ((values.filter((v) => v >= 0.5).length / count) * 100).toFixed(1);
        const curState = latest >= 0.5 ? tag.digital_one_label : tag.digital_zero_label;
        diagnosticText = `Estado atual: ${curState}. Permaneceu ativo (${tag.digital_one_label}) em ${pctActive}% do período com ${transitions} comutação(ões).`;
      } else {
        const stabilityLabel =
          cvPct < 3 ? 'regime altamente estável' : cvPct < 12 ? 'oscilação operacional normal' : 'alta variabilidade dinâmica';
        const trendLabel =
          slopePerHour === null || Math.abs(slopePerHour) < 0.01 * Math.abs(avg || 1)
            ? 'patamar estacionário'
            : slopePerHour > 0
              ? `tendência de elevação (+${slopePerHour.toFixed(2)} ${tag.engineering_unit}/h)`
              : `tendência de redução (${slopePerHour.toFixed(2)} ${tag.engineering_unit}/h)`;

        if (alarmViolations > 0) {
          diagnosticText = `Detectadas ${alarmViolations} excursão(ões) fora dos limites de alarme (${compliancePct}% em conformidade), operando em ${stabilityLabel} e ${trendLabel}.`;
        } else {
          diagnosticText = `Operação 100% dentro dos limites de engenharia em ${stabilityLabel} (CV ${cvPct.toFixed(1)}%), apresentando ${trendLabel}.`;
        }
      }

      return {
        tag,
        plantName,
        unitName,
        equipmentName,
        count,
        goodQualityPct,
        min,
        minTime,
        max,
        maxTime,
        avg,
        median,
        p95,
        stdDev,
        cvPct,
        latest,
        slopePerHour,
        alarmViolations,
        compliancePct,
        status,
        diagnosticText,
      };
    });
  }, [plottedTags, rawSeries, equipmentContextMap]);

  // Matriz de Correlação e Principais Acoplamentos Físicos
  const correlationMatrix = useMemo(() => {
    const analogTags = plottedTags.filter((t) => t.tag_type === 'ANALOG');
    const matrix: { tagA: TagCatalogItem; tagB: TagCatalogItem; r: number | null }[] = [];
    for (let i = 0; i < analogTags.length; i++) {
      for (let j = i + 1; j < analogTags.length; j++) {
        const r = computePearsonCorrelation(
          rawSeries[analogTags[i].tag_id] || [],
          rawSeries[analogTags[j].tag_id] || []
        );
        matrix.push({ tagA: analogTags[i], tagB: analogTags[j], r });
      }
    }
    return matrix;
  }, [plottedTags, rawSeries]);

  // Eventos Críticos, Excursões e Marcos para Auditoria
  const criticalEvents: CriticalEventRow[] = useMemo(() => {
    const events: CriticalEventRow[] = [];

    for (const s of tagSummaries) {
      const { tag } = s;
      const pts = rawSeries[tag.tag_id] || [];
      if (pts.length === 0) continue;

      const alarmLow = tag.alarm_low !== null && tag.alarm_low !== '' ? Number(tag.alarm_low) : null;
      const alarmHigh = tag.alarm_high !== null && tag.alarm_high !== '' ? Number(tag.alarm_high) : null;

      if (tag.tag_type === 'ANALOG') {
        if (s.max !== null && s.maxTime) {
          const isHighViolation = alarmHigh !== null && s.max > alarmHigh;
          events.push({
            timestamp: s.maxTime,
            tagId: tag.tag_id,
            description: tag.description,
            unit: tag.engineering_unit,
            eventType: isHighViolation ? 'VIOLAÇÃO ALARME ALTO' : 'PICO MÁXIMO',
            value: s.max,
            referenceLimit: alarmHigh !== null ? `Alarme Alto: ${alarmHigh} ${tag.engineering_unit}` : 'Máximo da Janela',
            severity: isHighViolation ? 'HIGH' : 'INFO',
          });
        }
        if (s.min !== null && s.minTime) {
          const isLowViolation = alarmLow !== null && s.min < alarmLow;
          events.push({
            timestamp: s.minTime,
            tagId: tag.tag_id,
            description: tag.description,
            unit: tag.engineering_unit,
            eventType: isLowViolation ? 'VIOLAÇÃO ALARME BAIXO' : 'VALE MÍNIMO',
            value: s.min,
            referenceLimit: alarmLow !== null ? `Alarme Baixo: ${alarmLow} ${tag.engineering_unit}` : 'Mínimo da Janela',
            severity: isLowViolation ? 'HIGH' : 'INFO',
          });
        }
      } else {
        for (let i = 1; i < pts.length; i++) {
          if (Number(pts[i].value) !== Number(pts[i - 1].value)) {
            const v = Number(pts[i].value);
            events.push({
              timestamp: pts[i].event_time_utc,
              tagId: tag.tag_id,
              description: tag.description,
              unit: 'BOOL',
              eventType: 'TRANSIÇÃO DIGITAL',
              value: v,
              referenceLimit: v >= 0.5 ? tag.digital_one_label : tag.digital_zero_label,
              severity: 'MEDIUM',
            });
          }
        }
      }
    }

    return events
      .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
      .slice(0, 14);
  }, [tagSummaries, rawSeries]);

  const executiveTotals = useMemo(() => {
    const totalSamples = tagSummaries.reduce((acc, s) => acc + s.count, 0);
    const totalViolations = tagSummaries.reduce((acc, s) => acc + s.alarmViolations, 0);
    const avgQuality =
      tagSummaries.length > 0
        ? tagSummaries.reduce((acc, s) => acc + s.goodQualityPct, 0) / tagSummaries.length
        : 100;
    const avgCompliance =
      tagSummaries.length > 0
        ? tagSummaries.reduce((acc, s) => acc + s.compliancePct, 0) / tagSummaries.length
        : 100;
    const distinctPlants = Array.from(new Set(tagSummaries.map((s) => s.plantName))).join(', ');
    return {
      totalSamples,
      totalViolations,
      avgQuality: Number(avgQuality.toFixed(1)),
      avgCompliance: Number(avgCompliance.toFixed(1)),
      distinctPlants: distinctPlants || 'CTG Brasil',
    };
  }, [tagSummaries]);

  const totalPages = 2;
  const emissionDateStr = useMemo(() => new Date().toLocaleString('pt-BR'), [totalFetched]);
  const windowFormatted = useMemo(() => {
    const s = startLocal ? new Date(startLocal).toLocaleString('pt-BR') : '-';
    const e = endLocal ? new Date(endLocal).toLocaleString('pt-BR') : '-';
    return `${s} até ${e}`;
  }, [startLocal, endLocal]);

  // Renderizador de Cabeçalho Dedicado A4
  const renderA4Header = (pageNumber: number) => (
    <header className="border-b-2 border-slate-900 pb-3 mb-4 shrink-0">
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl bg-slate-900 text-white flex items-center justify-center font-black text-xs tracking-tighter shrink-0">
            CTG
          </div>
          <div>
            <div className="text-[10px] font-bold uppercase tracking-widest text-blue-700">
              {reportHeaderOrg}
            </div>
            <h1 className="text-sm font-black tracking-tight text-slate-900 uppercase leading-snug">
              {reportTitle}
            </h1>
            <div className="text-[10px] text-slate-600 font-medium mt-0.5">
              Escopo ISA-95:{' '}
              <span className="font-semibold text-slate-800">
                {selection.kind !== 'ALL' ? selection.label : executiveTotals.distinctPlants}
              </span>{' '}
              · Janela: <span className="font-mono text-slate-800">{windowFormatted}</span>
            </div>
          </div>
        </div>

        {/* Quadro de Controle Documental */}
        <div className="border border-slate-300 rounded-lg bg-slate-50 px-3 py-1.5 text-[9.5px] leading-tight shrink-0 min-w-[185px]">
          <div className="flex justify-between gap-3 border-b border-slate-200 pb-1 mb-1">
            <span className="text-slate-500 font-semibold">DOC:</span>
            <span className="font-mono font-bold text-slate-900">{reportDocCode}</span>
          </div>
          <div className="flex justify-between gap-3 border-b border-slate-200 pb-1 mb-1">
            <span className="text-slate-500 font-semibold">REVISÃO / PÁG:</span>
            <span className="font-mono font-bold text-slate-900">
              {reportRevision} · Pág. {pageNumber}/{totalPages}
            </span>
          </div>
          <div className="flex justify-between gap-3">
            <span className="text-slate-500 font-semibold">EMISSÃO:</span>
            <span className="font-mono text-slate-700">{emissionDateStr}</span>
          </div>
        </div>
      </div>
    </header>
  );

  // Renderizador de Rodapé Dedicado A4
  const renderA4Footer = (pageNumber: number) => (
    <footer className="border-t-2 border-slate-800 pt-2.5 mt-4 shrink-0 text-[9.5px] text-slate-600">
      <div className="flex items-center justify-between gap-4">
        <div className="max-w-[55%]">
          <div className="font-bold text-slate-800 uppercase tracking-wider">
            {reportFooterText}
          </div>
          <div className="text-[8.5px] text-slate-500 mt-0.5">
            Emitido por: {user.full_name} ({user.role}) · Arquitetura Medallion Lakehouse (MinIO S3 + DuckDB + PostgreSQL)
          </div>
        </div>

        <div className="text-center font-mono text-[8.5px] text-slate-500">
          <div>FORMATO PADRÃO ABNT A4 RETRATO (210 × 297 mm)</div>
          <div>QUALIDADE OPC UA / PI SYSTEM: {executiveTotals.avgQuality}% GOOD (192)</div>
        </div>

        <div className="text-right">
          <div className="inline-block px-2 py-0.5 rounded bg-slate-900 text-white font-mono font-bold text-[9.5px]">
            Página {pageNumber} de {totalPages}
          </div>
        </div>
      </div>
    </footer>
  );

  // Renderizador SVG Vetorial para Impressão A4 Retrato (garante nitidez, lacunas hachuradas e escala perfeita no PDF)
  const renderPrintableSvgChart = () => {
    const width = 700;
    const height = 225;
    const padLeft = 48;
    const padRight = 24;
    const padTop = 18;
    const padBottom = 28;
    const plotW = width - padLeft - padRight;
    const plotH = height - padTop - padBottom;

    const allTimes: number[] = [];
    for (const tag of plottedTags) {
      const pts = displaySeries[tag.tag_id] || [];
      for (const p of pts) {
        allTimes.push(new Date(p.event_time_utc).getTime());
      }
    }

    if (allTimes.length < 2) {
      return (
        <div className="h-44 border border-dashed border-slate-300 rounded-lg flex items-center justify-center text-xs text-slate-400">
          Sem dados suficientes para plotagem vetorial no intervalo selecionado.
        </div>
      );
    }

    const minT = Math.min(...allTimes);
    const maxT = Math.max(...allTimes);
    const spanT = Math.max(1, maxT - minT);

    // Detecta intervalos de lacuna (ausência de dados ou qualidade ruim != 192) para hachurar no SVG
    const svgGapRects: { x: number; w: number }[] = [];
    for (const tag of plottedTags) {
      const pts = displaySeries[tag.tag_id] || [];
      let gapStartIdx: number | null = null;
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        const invalid =
          p.value === null ||
          p.value === undefined ||
          Number.isNaN(Number(p.value)) ||
          (p.quality_code !== undefined && p.quality_code !== 192);
        if (invalid) {
          if (gapStartIdx === null) gapStartIdx = Math.max(0, i - 1);
        } else if (gapStartIdx !== null) {
          const t0 = new Date(pts[gapStartIdx].event_time_utc).getTime();
          const t1 = new Date(p.event_time_utc).getTime();
          const x0 = padLeft + ((t0 - minT) / spanT) * plotW;
          const x1 = padLeft + ((t1 - minT) / spanT) * plotW;
          svgGapRects.push({ x: x0, w: Math.max(8, x1 - x0) });
          gapStartIdx = null;
        }
      }
      if (gapStartIdx !== null && pts.length > 0) {
        const t0 = new Date(pts[gapStartIdx].event_time_utc).getTime();
        const t1 = new Date(pts[pts.length - 1].event_time_utc).getTime();
        const x0 = padLeft + ((t0 - minT) / spanT) * plotW;
        const x1 = padLeft + ((t1 - minT) / spanT) * plotW;
        svgGapRects.push({ x: x0, w: Math.max(8, x1 - x0) });
      }
    }

    return (
      <div className="border border-slate-200 rounded-xl p-3 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
          <span className="text-[10px] font-bold uppercase tracking-wider text-slate-700">
            {styleConfig.customTitle || 'Curva de Tendência Histórica Normalizada & Limites Operacionais'}
          </span>
          <div className="flex flex-wrap items-center gap-3">
            {plottedTags.map((tag, idx) => {
              const color = colorMap[tag.tag_id] || CHART_PALETTE[idx % CHART_PALETTE.length];
              const aggLabel =
                tag.tag_type === 'ANALOG'
                  ? ` · ${AGGREGATION_MODE_LABELS[tag.aggregation_mode || 'AVG']}`
                  : '';
              return (
                <span key={tag.tag_id} className="inline-flex items-center gap-1 text-[9.5px] font-semibold text-slate-700">
                  <span className="w-2.5 h-2.5 rounded-full inline-block" style={{ backgroundColor: color }} />
                  {tag.tag_id} ({tag.engineering_unit || 'un'}{aggLabel})
                </span>
              );
            })}
          </div>
        </div>

        <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-auto overflow-visible">
          <defs>
            <pattern
              id="a4-gap-hatch"
              width="8"
              height="8"
              patternTransform="rotate(45 0 0)"
              patternUnits="userSpaceOnUse"
            >
              <rect width="8" height="8" fill="rgba(254, 226, 226, 0.35)" />
              <line x1="0" y1="0" x2="0" y2="8" stroke="rgba(244, 63, 94, 0.45)" strokeWidth="3" />
            </pattern>
          </defs>

          {/* Grade Horizontal */}
          {[0, 0.25, 0.5, 0.75, 1].map((frac, idx) => {
            const y = padTop + frac * plotH;
            return (
              <g key={idx}>
                <line
                  x1={padLeft}
                  y1={y}
                  x2={width - padRight}
                  y2={y}
                  stroke="#e2e8f0"
                  strokeDasharray={idx === 0 || idx === 4 ? undefined : '3 3'}
                  strokeWidth={1}
                />
                <text x={padLeft - 6} y={y + 3} textAnchor="end" fontSize="8.5" fill="#64748b">
                  {Math.round((1 - frac) * 100)}%
                </text>
              </g>
            );
          })}

          {/* Lacunas Hachuradas onde não há dados ou qualidade é ruim */}
          {svgGapRects.map((g, idx) => (
            <g key={`gap-${idx}`}>
              <rect
                x={g.x}
                y={padTop}
                width={g.w}
                height={plotH}
                fill="url(#a4-gap-hatch)"
                stroke="#fb7185"
                strokeDasharray="3 3"
                strokeWidth="1"
              />
            </g>
          ))}

          {/* Séries normalizadas quebradas em segmentos desconectados nas lacunas */}
          {plottedTags.map((tag, idx) => {
            const pts = displaySeries[tag.tag_id] || [];
            const validVals = pts
              .filter(
                (p) =>
                  p.value !== null &&
                  p.value !== undefined &&
                  !Number.isNaN(Number(p.value)) &&
                  (p.quality_code === undefined || p.quality_code === 192)
              )
              .map((p) => Number(p.value));
            if (validVals.length < 1) return null;
            const lo = Math.min(...validVals);
            const hi = Math.max(...validVals);
            const spanV = Math.max(1e-6, hi - lo);
            const color = colorMap[tag.tag_id] || CHART_PALETTE[idx % CHART_PALETTE.length];

            const segments: string[][] = [];
            let currentSeg: string[] = [];

            for (const p of pts) {
              const invalid =
                p.value === null ||
                p.value !== undefined && Number.isNaN(Number(p.value)) ||
                (p.quality_code !== undefined && p.quality_code !== 192);
              if (invalid || p.value === null || p.value === undefined) {
                if (currentSeg.length > 0) {
                  segments.push(currentSeg);
                  currentSeg = [];
                }
                continue;
              }
              const x = padLeft + ((new Date(p.event_time_utc).getTime() - minT) / spanT) * plotW;
              const norm = hi === lo ? 0.5 : (Number(p.value) - lo) / spanV;
              const y = padTop + (1 - norm) * plotH;
              currentSeg.push(`${x.toFixed(1)},${y.toFixed(1)}`);
            }
            if (currentSeg.length > 0) {
              segments.push(currentSeg);
            }

            return (
              <g key={tag.tag_id}>
                {segments.map((seg, segIdx) => (
                  <polyline
                    key={`${tag.tag_id}-seg-${segIdx}`}
                    fill="none"
                    stroke={color}
                    strokeWidth="2"
                    points={seg.join(' ')}
                  />
                ))}
              </g>
            );
          })}

          {/* Marcações de Tempo no Eixo X */}
          {[0, 0.25, 0.5, 0.75, 1].map((frac, idx) => {
            const x = padLeft + frac * plotW;
            const ts = new Date(minT + frac * spanT);
            const label = ts.toLocaleTimeString('pt-BR', {
              hour: '2-digit',
              minute: '2-digit',
              second: '2-digit',
            });
            return (
              <text
                key={idx}
                x={x}
                y={height - 6}
                textAnchor="middle"
                fontSize="8.5"
                fill="#475569"
              >
                {label}
              </text>
            );
          })}
        </svg>
      </div>
    );
  };

  return (
    <div className="space-y-6">
      {/* Barra Superior de Consulta, Personalização e Emissão de Relatório A4 (Oculta na impressão) */}
      <div className="bg-white border border-slate-200/80 rounded-2xl shadow-sm overflow-hidden no-print print:hidden">
        <div className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-4">
          {/* Esquerda: Título + Contagem */}
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-xl bg-blue-50 text-blue-600 border border-blue-100">
              <Database className="w-4 h-4" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-bold text-slate-900">
                  Análise Estática & Geração de Relatórios A4
                </h2>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-100 text-slate-600 tabular-nums">
                  {totalFetched.toLocaleString('pt-BR')} pts analisados
                </span>
              </div>
              <p className="text-[11px] text-slate-400">
                Selecione pontos na árvore à esquerda · Relatório técnico paginado em A4 Retrato abaixo
              </p>
            </div>
          </div>

          {/* Direita: Presets + Datas + Consultar + Personalizar + Cabeçalho/Rodapé + Imprimir A4 */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center bg-slate-100 p-0.5 rounded-xl border border-slate-200/70">
              {(
                [
                  { label: '15m', min: 15 },
                  { label: '1h', min: 60 },
                  { label: '24h', min: 1440 },
                ] as const
              ).map((p) => (
                <button
                  key={p.label}
                  type="button"
                  onClick={() => applyPreset(p.label, p.min)}
                  className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-all ${
                    activePreset === p.label
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-500 hover:text-slate-800'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1.5 bg-slate-50 border border-slate-200 rounded-xl px-2.5 py-1">
              <Calendar className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              <input
                type="datetime-local"
                value={startLocal}
                onChange={(e) => {
                  setActivePreset('custom');
                  setStartLocal(e.target.value);
                }}
                className="bg-transparent text-xs font-mono text-slate-700 focus:outline-none"
              />
              <span className="text-slate-300 text-xs">→</span>
              <input
                type="datetime-local"
                value={endLocal}
                onChange={(e) => {
                  setActivePreset('custom');
                  setEndLocal(e.target.value);
                }}
                className="bg-transparent text-xs font-mono text-slate-700 focus:outline-none"
              />
            </div>

            <button
              type="button"
              onClick={() => runDatabaseQuery()}
              disabled={loading || plottedTagIds.length === 0}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-xs font-semibold shadow-sm transition-colors"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              {loading ? 'Consultando...' : 'Consultar'}
            </button>

            <button
              type="button"
              onClick={() => setShowConfig((v) => !v)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-semibold transition-colors ${
                showConfig
                  ? 'bg-slate-900 text-white border-slate-900'
                  : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              Gráfico
              {showConfig ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>

            <button
              type="button"
              onClick={() => setShowReportSettings((v) => !v)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-semibold transition-colors ${
                showReportSettings
                  ? 'bg-blue-900 text-white border-blue-900'
                  : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
              }`}
            >
              <FileText className="w-3.5 h-3.5" />
              Cabeçalho & Rodapé A4
            </button>

            <button
              type="button"
              onClick={() => onRequestExport('CSV')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" />
              CSV
            </button>

            <button
              type="button"
              onClick={() => onRequestExport('JSON')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700"
            >
              <Download className="w-3.5 h-3.5 text-blue-600" />
              JSON
            </button>

            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-2 px-4 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-xs font-semibold text-white shadow-sm transition-colors"
            >
              <Printer className="w-3.5 h-3.5" />
              Imprimir Relatório A4 (PDF)
            </button>
          </div>
        </div>

        {/* Painel Expansível: Configuração do Cabeçalho, Rodapé e Parecer do Relatório A4 */}
        {showReportSettings && (
          <div className="px-5 py-4 bg-blue-50/40 border-t border-blue-100 grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="space-y-2">
              <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500">
                Cabeçalho Institucional & Título do Relatório
              </label>
              <input
                type="text"
                value={reportHeaderOrg}
                onChange={(e) => setReportHeaderOrg(e.target.value)}
                placeholder=" Cabeçalho organizacional..."
                className="w-full px-3 py-1.5 bg-white border border-slate-200 rounded-lg text-xs"
              />
              <input
                type="text"
                value={reportTitle}
                onChange={(e) => setReportTitle(e.target.value)}
                placeholder="Título principal do relatório..."
                className="w-full px-3 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-semibold"
              />
            </div>

            <div className="space-y-2">
              <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500">
                Controle Documental & Rodapé Dedicado
              </label>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="text"
                  value={reportDocCode}
                  onChange={(e) => setReportDocCode(e.target.value)}
                  placeholder="Código Doc"
                  className="px-3 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-mono"
                />
                <input
                  type="text"
                  value={reportRevision}
                  onChange={(e) => setReportRevision(e.target.value)}
                  placeholder="Revisão"
                  className="px-3 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-mono"
                />
              </div>
              <input
                type="text"
                value={reportFooterText}
                onChange={(e) => setReportFooterText(e.target.value)}
                placeholder="Texto dedicado do rodapé..."
                className="w-full px-3 py-1.5 bg-white border border-slate-200 rounded-lg text-xs"
              />
            </div>

            <div className="space-y-2">
              <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500">
                Parecer Técnico / Observações de Engenharia (Opcional)
              </label>
              <textarea
                rows={3}
                value={engineerNotes}
                onChange={(e) => setEngineerNotes(e.target.value)}
                placeholder="Insira recomendações de manutenção, análise de causa raiz ou observações operacionais para constar na Página 1..."
                className="w-full px-3 py-1.5 bg-white border border-slate-200 rounded-lg text-xs resize-none"
              />
            </div>
          </div>
        )}

        {/* Painel Expansível de Configuração Visual do Gráfico */}
        {showConfig && (
          <div className="px-5 py-4 bg-slate-50/70 border-t border-slate-200/80 grid grid-cols-1 md:grid-cols-3 gap-5">
            <div className="space-y-3">
              <span className="block text-[11px] font-bold uppercase tracking-wider text-slate-400">
                Tipo de Gráfico & Densidade
              </span>
              <div className="grid grid-cols-2 gap-1.5">
                {(
                  [
                    { id: 'AreaChart', label: 'Área' },
                    { id: 'LineChart', label: 'Linha' },
                    { id: 'ColumnChart', label: 'Colunas' },
                    { id: 'ScatterChart', label: 'Dispersão' },
                  ] as { id: ChartVisualType; label: string }[]
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setStyleConfig({ ...styleConfig, chartType: opt.id })}
                    className={`py-1.5 px-2.5 rounded-lg border text-xs font-semibold transition-all ${
                      styleConfig.chartType === opt.id
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">
                  Resolução visual da curva
                </label>
                <select
                  value={maxPlotPoints}
                  onChange={(e) => setMaxPlotPoints(Number(e.target.value))}
                  className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-xs text-slate-700"
                >
                  <option value={90}>Suave (90 pontos)</option>
                  <option value={250}>Detalhado (250 pontos)</option>
                  <option value={0}>Bruto (Todos os pontos do banco)</option>
                </select>
              </div>
            </div>

            <div className="space-y-3">
              <span className="block text-[11px] font-bold uppercase tracking-wider text-slate-400">
                Aparência & Rótulos
              </span>
              <input
                type="text"
                placeholder="Título personalizado do gráfico..."
                value={styleConfig.customTitle || ''}
                onChange={(e) =>
                  setStyleConfig({ ...styleConfig, customTitle: e.target.value })
                }
                className="w-full px-3 py-1.5 bg-white border border-slate-200 rounded-lg text-xs focus:outline-none focus:ring-2 focus:ring-blue-500/30"
              />
              <div className="flex flex-col gap-2 text-xs text-slate-600 pt-0.5">
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={styleConfig.smoothCurve}
                    onChange={(e) =>
                      setStyleConfig({ ...styleConfig, smoothCurve: e.target.checked })
                    }
                    className="rounded border-slate-300 text-blue-600"
                  />
                  Curva suavizada (spline)
                </label>
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={styleConfig.showPoints}
                    onChange={(e) =>
                      setStyleConfig({ ...styleConfig, showPoints: e.target.checked })
                    }
                    className="rounded border-slate-300 text-blue-600"
                  />
                  Exibir marcadores nos pontos
                </label>
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={styleConfig.showGrid}
                    onChange={(e) =>
                      setStyleConfig({ ...styleConfig, showGrid: e.target.checked })
                    }
                    className="rounded border-slate-300 text-blue-600"
                  />
                  Linhas de grade horizontais
                </label>
              </div>
            </div>

            <div className="space-y-2.5">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                <Palette className="w-3.5 h-3.5" />
                Cor & Eixo por Variável
              </span>
              <div className="space-y-1.5 max-h-32 overflow-y-auto pr-1">
                {plottedTags.map((tag, idx) => {
                  const currentColor =
                    colorMap[tag.tag_id] || CHART_PALETTE[idx % CHART_PALETTE.length];
                  const isSecondary = Boolean(secondaryAxisMap[tag.tag_id]);

                  return (
                    <div
                      key={tag.tag_id}
                      className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 text-xs"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <input
                          type="color"
                          value={currentColor}
                          onChange={(e) =>
                            setColorMap({ ...colorMap, [tag.tag_id]: e.target.value })
                          }
                          className="w-4 h-4 rounded cursor-pointer border-0 bg-transparent p-0 shrink-0"
                        />
                        <span className="truncate font-medium text-slate-700">
                          {tag.description}
                        </span>
                      </div>

                      {plottedTags.length > 1 && (
                        <button
                          type="button"
                          onClick={() => onToggleSecondaryAxis(tag.tag_id)}
                          className={`px-2 py-0.5 rounded text-[10px] font-bold shrink-0 ${
                            isSecondary
                              ? 'bg-blue-600 text-white'
                              : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                          }`}
                        >
                          {isSecondary ? 'Y2' : 'Y1'}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Gráfico Interativo de Tela (Oculto na impressão pois o relatório A4 tem seu próprio gráfico vetorial) */}
      <div className="no-print print:hidden">
        <TelemetryChart
          tags={plottedTags}
          seriesByTag={displaySeries}
          secondaryAxisMap={secondaryAxisMap}
          onToggleSecondaryAxis={onToggleSecondaryAxis}
          colorMap={colorMap}
          styleConfig={styleConfig}
          onDropTag={onAddPlotTag}
          onRemoveTag={onRemovePlotTag}
          onRequestExport={onRequestExport}
          onChangeAggregationMode={onChangeAggregationMode}
        />
      </div>

      {/* ==========================================================================
          RELATÓRIO TÉCNICO PAGINADO EM TAMANHO A4 RETRATO (210mm × 297mm)
          Com Cabeçalho e Rodapé Dedicados, Quebras de Página e Diagnóstico Inteligente
         ========================================================================== */}
      <div className="a4-report-wrapper bg-slate-200/70 rounded-2xl p-6 space-y-8 overflow-x-auto">
        <div className="max-w-[210mm] mx-auto flex items-center justify-between text-xs text-slate-600 no-print print:hidden">
          <div className="flex items-center gap-2 font-semibold">
            <Sparkles className="w-4 h-4 text-blue-600" />
            <span>
              Pré-visualização Fiel de Impressão — Formato A4 Retrato (210 × 297 mm) · {totalPages} Páginas com Quebra Automática
            </span>
          </div>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-slate-900 text-white font-semibold hover:bg-slate-800"
          >
            <Printer className="w-3.5 h-3.5" />
            Imprimir / Salvar PDF A4
          </button>
        </div>

        {/* ==================== PÁGINA 1 DE 2 (A4 RETRATO) ==================== */}
        <section className="a4-page w-[210mm] min-h-[297mm] mx-auto bg-white text-slate-900 shadow-xl border border-slate-300 rounded-sm p-[12mm_14mm] flex flex-col justify-between">
          {renderA4Header(1)}

          <div className="flex-1 space-y-4">
            {/* 1.1 Indicadores Executivos do Período */}
            <div>
              <h2 className="text-[11px] font-black uppercase tracking-wider text-slate-800 mb-2 flex items-center gap-1.5">
                <Activity className="w-3.5 h-3.5 text-blue-600" />
                1. Sumário Executivo & Indicadores de Qualidade Operacional
              </h2>
              <div className="grid grid-cols-4 gap-2.5">
                <div className="border border-slate-200 rounded-lg p-2.5 bg-slate-50/70">
                  <div className="text-[9px] font-bold uppercase text-slate-500">
                    Variáveis / Amostras
                  </div>
                  <div className="text-base font-black text-slate-900 tabular-nums mt-0.5">
                    {plottedTags.length} tags · {executiveTotals.totalSamples.toLocaleString('pt-BR')} pts
                  </div>
                  <div className="text-[9px] text-slate-500">Consulta colunar DuckDB</div>
                </div>

                <div className="border border-slate-200 rounded-lg p-2.5 bg-slate-50/70">
                  <div className="text-[9px] font-bold uppercase text-slate-500">
                    Conformidade Operacional
                  </div>
                  <div
                    className={`text-base font-black tabular-nums mt-0.5 ${
                      executiveTotals.avgCompliance >= 99
                        ? 'text-emerald-700'
                        : executiveTotals.avgCompliance >= 95
                          ? 'text-amber-600'
                          : 'text-rose-600'
                    }`}
                  >
                    {executiveTotals.avgCompliance}%
                  </div>
                  <div className="text-[9px] text-slate-500">Dentro da banda de alarme</div>
                </div>

                <div className="border border-slate-200 rounded-lg p-2.5 bg-slate-50/70">
                  <div className="text-[9px] font-bold uppercase text-slate-500">
                    Qualidade do Sinal (OPC/PI)
                  </div>
                  <div className="text-base font-black text-blue-700 tabular-nums mt-0.5">
                    {executiveTotals.avgQuality}% Good
                  </div>
                  <div className="text-[9px] text-slate-500">Status Code 192 ( íntegro )</div>
                </div>

                <div className="border border-slate-200 rounded-lg p-2.5 bg-slate-50/70">
                  <div className="text-[9px] font-bold uppercase text-slate-500">
                    Excursões Fora de Faixa
                  </div>
                  <div
                    className={`text-base font-black tabular-nums mt-0.5 ${
                      executiveTotals.totalViolations === 0 ? 'text-emerald-700' : 'text-rose-600'
                    }`}
                  >
                    {executiveTotals.totalViolations} ocorrências
                  </div>
                  <div className="text-[9px] text-slate-500">
                    {executiveTotals.totalViolations === 0 ? 'Operação normal' : 'Requer inspeção'}
                  </div>
                </div>
              </div>
            </div>

            {/* 1.2 Curva Vetorial de Comportamento Dinâmico */}
            <div>
              <h2 className="text-[11px] font-black uppercase tracking-wider text-slate-800 mb-2">
                2. Perfil Temporal Comparativo no Período Analisado
              </h2>
              {renderPrintableSvgChart()}
            </div>

            {/* 1.3 Diagnóstico Inteligente Automático por Variável */}
            <div>
              <h2 className="text-[11px] font-black uppercase tracking-wider text-slate-800 mb-2 flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-blue-600" />
                3. Diagnóstico Inteligente de Engenharia & Comportamento Físico
              </h2>
              <div className="space-y-2">
                {tagSummaries.map((s) => (
                  <div
                    key={s.tag.tag_id}
                    className="border border-slate-200 rounded-lg p-2.5 bg-slate-50/40 text-[10px]"
                  >
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <div className="font-bold text-slate-900">
                        <span className="font-mono text-blue-700">{s.tag.tag_id}</span> — {s.tag.description}
                      </div>
                      <span
                        className={`px-2 py-0.5 rounded font-bold text-[9px] uppercase ${
                          s.status === 'CONFORME'
                            ? 'bg-emerald-100 text-emerald-800'
                            : s.status === 'ATENÇÃO'
                              ? 'bg-amber-100 text-amber-800'
                              : s.status === 'VIOLAÇÃO'
                                ? 'bg-rose-100 text-rose-800'
                                : 'bg-slate-200 text-slate-700'
                        }`}
                      >
                        {s.status}
                      </span>
                    </div>
                    <div className="text-[9.5px] text-slate-500 mb-1">
                      Ativo ISA-95: <strong>{s.plantName}</strong> › {s.unitName} › {s.equipmentName}
                    </div>
                    <p className="text-slate-700 leading-relaxed">{s.diagnosticText}</p>
                  </div>
                ))}

                {correlationMatrix.length > 0 && (
                  <div className="border border-blue-200 rounded-lg p-2.5 bg-blue-50/40 text-[10px]">
                    <div className="font-bold text-blue-950 mb-1">
                      Análise de Acoplamento Físico (Correlação Linear de Pearson):
                    </div>
                    <div className="grid grid-cols-1 gap-1 text-slate-700">
                      {correlationMatrix.slice(0, 3).map((c, idx) => {
                        const rVal = c.r ?? 0;
                        const absR = Math.abs(rVal);
                        const strength =
                          absR >= 0.75
                            ? 'Forte acoplamento físico'
                            : absR >= 0.4
                              ? 'Correlação moderada'
                              : 'Variação independente / desacoplada';
                        return (
                          <div key={idx}>
                            • <span className="font-mono font-semibold">{c.tagA.tag_id}</span> ×{' '}
                            <span className="font-mono font-semibold">{c.tagB.tag_id}</span>:{' '}
                            <strong>r = {rVal.toFixed(3)}</strong> ({strength})
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {engineerNotes.trim() && (
                  <div className="border border-slate-300 rounded-lg p-2.5 bg-amber-50/40 text-[10px]">
                    <div className="font-bold text-slate-900 uppercase mb-0.5">
                      Parecer Técnico do Engenheiro Responsável ({user.full_name}):
                    </div>
                    <p className="text-slate-800 whitespace-pre-wrap">{engineerNotes}</p>
                  </div>
                )}
              </div>
            </div>
          </div>

          {renderA4Footer(1)}
        </section>

        {/* ==================== PÁGINA 2 DE 2 (A4 RETRATO — QUEBRA DE PÁGINA) ==================== */}
        <section className="a4-page w-[210mm] min-h-[297mm] mx-auto bg-white text-slate-900 shadow-xl border border-slate-300 rounded-sm p-[12mm_14mm] flex flex-col justify-between">
          {renderA4Header(2)}

          <div className="flex-1 space-y-4">
            {/* 2.1 Tabela Estatística Descritiva Avançada */}
            <div>
              <h2 className="text-[11px] font-black uppercase tracking-wider text-slate-800 mb-2">
                4. Estatística Descritiva Completa, Quantis & Limites Operacionais
              </h2>
              <div className="border border-slate-300 rounded-lg overflow-hidden">
                <table className="w-full text-left text-[9.5px]">
                  <thead className="bg-slate-900 text-white uppercase">
                    <tr>
                      <th className="px-2 py-1.5">Tag ID / Subsistema</th>
                      <th className="px-1.5 py-1.5 text-center">Unid.</th>
                      <th className="px-1.5 py-1.5 text-right">N</th>
                      <th className="px-1.5 py-1.5 text-right">Mín</th>
                      <th className="px-1.5 py-1.5 text-right">Média</th>
                      <th className="px-1.5 py-1.5 text-right">Mediana</th>
                      <th className="px-1.5 py-1.5 text-right">P95</th>
                      <th className="px-1.5 py-1.5 text-right">Máx</th>
                      <th className="px-1.5 py-1.5 text-right">Desv.Pad</th>
                      <th className="px-2 py-1.5 text-center">Alarme (L / H)</th>
                      <th className="px-2 py-1.5 text-center">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {tagSummaries.map((s) => (
                      <tr key={s.tag.tag_id} className="odd:bg-white even:bg-slate-50/70">
                        <td className="px-2 py-1.5">
                          <div className="font-mono font-bold text-slate-900">{s.tag.tag_id}</div>
                          <div className="text-[8.5px] text-slate-500 truncate max-w-[155px]">
                            {s.plantName} · {s.unitName}
                          </div>
                        </td>
                        <td className="px-1.5 py-1.5 text-center font-mono text-slate-700">
                          {s.tag.engineering_unit || '-'}
                        </td>
                        <td className="px-1.5 py-1.5 text-right tabular-nums">{s.count}</td>
                        <td className="px-1.5 py-1.5 text-right tabular-nums">
                          {s.min !== null ? s.min.toFixed(2) : '-'}
                        </td>
                        <td className="px-1.5 py-1.5 text-right tabular-nums font-semibold">
                          {s.avg !== null ? s.avg.toFixed(2) : '-'}
                        </td>
                        <td className="px-1.5 py-1.5 text-right tabular-nums">
                          {s.median !== null ? s.median.toFixed(2) : '-'}
                        </td>
                        <td className="px-1.5 py-1.5 text-right tabular-nums">
                          {s.p95 !== null ? s.p95.toFixed(2) : '-'}
                        </td>
                        <td className="px-1.5 py-1.5 text-right tabular-nums">
                          {s.max !== null ? s.max.toFixed(2) : '-'}
                        </td>
                        <td className="px-1.5 py-1.5 text-right tabular-nums">
                          {s.stdDev !== null ? s.stdDev.toFixed(2) : '-'}
                        </td>
                        <td className="px-2 py-1.5 text-center font-mono text-[8.5px] text-slate-600">
                          {s.tag.tag_type === 'ANALOG'
                            ? `${s.tag.alarm_low ?? '-'} / ${s.tag.alarm_high ?? '-'}`
                            : `${s.tag.digital_zero_label}/${s.tag.digital_one_label}`}
                        </td>
                        <td className="px-2 py-1.5 text-center">
                          <span
                            className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[8.5px] font-bold ${
                              s.status === 'CONFORME'
                                ? 'bg-emerald-100 text-emerald-800'
                                : s.status === 'VIOLAÇÃO'
                                  ? 'bg-rose-100 text-rose-800'
                                  : 'bg-amber-100 text-amber-800'
                            }`}
                          >
                            {s.status === 'CONFORME' ? (
                              <CheckCircle2 className="w-2.5 h-2.5" />
                            ) : (
                              <AlertTriangle className="w-2.5 h-2.5" />
                            )}
                            {s.status}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* 2.2 Registro Cronológico de Eventos Críticos, Extremos e Comutações */}
            <div>
              <h2 className="text-[11px] font-black uppercase tracking-wider text-slate-800 mb-2">
                5. Registro Auditável de Marcos, Picos, Vales & Excursões Operacionais
              </h2>
              <div className="border border-slate-300 rounded-lg overflow-hidden">
                <table className="w-full text-left text-[9.5px]">
                  <thead className="bg-slate-100 text-slate-700 uppercase border-b border-slate-300">
                    <tr>
                      <th className="px-2.5 py-1.5">Data / Hora (Local)</th>
                      <th className="px-2.5 py-1.5">Tag ID</th>
                      <th className="px-2.5 py-1.5">Classificação do Evento</th>
                      <th className="px-2.5 py-1.5 text-right">Valor Registrado</th>
                      <th className="px-2.5 py-1.5">Referência / Limite</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {criticalEvents.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="px-3 py-4 text-center text-slate-400">
                          Nenhum evento registrado na janela selecionada.
                        </td>
                      </tr>
                    ) : (
                      criticalEvents.map((ev, i) => (
                        <tr key={i} className="odd:bg-white even:bg-slate-50/60">
                          <td className="px-2.5 py-1.5 font-mono text-slate-700">
                            {new Date(ev.timestamp).toLocaleString('pt-BR')}
                          </td>
                          <td className="px-2.5 py-1.5 font-mono font-bold text-slate-900">
                            {ev.tagId}
                          </td>
                          <td className="px-2.5 py-1.5">
                            <span
                              className={`px-1.5 py-0.5 rounded font-bold text-[8.5px] ${
                                ev.severity === 'HIGH'
                                  ? 'bg-rose-100 text-rose-800'
                                  : ev.severity === 'MEDIUM'
                                    ? 'bg-amber-100 text-amber-800'
                                    : 'bg-blue-50 text-blue-800'
                              }`}
                            >
                              {ev.eventType}
                            </span>
                          </td>
                          <td className="px-2.5 py-1.5 text-right font-mono font-bold text-slate-900">
                            {ev.value.toFixed(2)} {ev.unit}
                          </td>
                          <td className="px-2.5 py-1.5 text-slate-600">{ev.referenceLimit}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* 2.3 Governança de Dados (Contrato ODCS / Linhagem Medallion) & Quadro de Assinaturas */}
            <div className="pt-2 space-y-4">
              <div className="border border-slate-200 rounded-lg p-2.5 bg-slate-50 text-[9.5px] flex items-center justify-between gap-4">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0" />
                  <div>
                    <div className="font-bold text-slate-800">
                      Certificação de Governança & Rastreabilidade (Open Data Contract Standard — ODCS v3.1)
                    </div>
                    <div className="text-slate-600">
                      Dados extraídos diretamente do repositório imutável Parquet (MinIO S3) via engine analítico DuckDB, preservando carimbo de tempo UTC na origem e qualidade OPC UA / PI System.
                    </div>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-6 pt-6 text-center text-[9.5px]">
                <div className="border-t border-slate-400 pt-1.5">
                  <div className="font-bold text-slate-900">{user.full_name}</div>
                  <div className="text-slate-500">Emitente / Analista Responsável ({user.role})</div>
                </div>
                <div className="border-t border-slate-400 pt-1.5">
                  <div className="font-bold text-slate-900">Engenharia de Manutenção & Automação</div>
                  <div className="text-slate-500">Validação de Limites & Instrumentação</div>
                </div>
                <div className="border-t border-slate-400 pt-1.5">
                  <div className="font-bold text-slate-900">Centro de Operação da Geração (COG)</div>
                  <div className="text-slate-500">CTG Brasil · Supervisão de Usinas</div>
                </div>
              </div>
            </div>
          </div>

          {renderA4Footer(2)}
        </section>
      </div>
    </div>
  );
};
