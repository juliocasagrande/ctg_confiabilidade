import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Gauge,
  Save,
  Settings,
  X,
} from 'lucide-react';
import { fetchFinOpsTiers, FinOpsTierConfig, updateTagConfig } from '../services/api';
import { AggregationMode, TagCatalogItem } from '../types/industrial';
import { AGGREGATION_MODE_OPTIONS } from '../utils/pointHealth';

interface TagConfigModalProps {
  tag: TagCatalogItem;
  onClose: () => void;
  onSaved: (updatedTag: TagCatalogItem) => void;
}

export const TagConfigModal: React.FC<TagConfigModalProps> = ({ tag, onClose, onSaved }) => {
  const [formData, setFormData] = useState({
    description: tag.description || '',
    source_system: tag.source_system || 'OPC_CLASSIC',
    source_node_id: tag.source_node_id || '',
    sampling_interval_ms: tag.sampling_interval_ms || 1000,
    deadband_value: Number(tag.deadband_value || 0),
    aggregation_mode: (tag.aggregation_mode || 'AVG') as AggregationMode,
    lower_limit: tag.lower_limit !== null && tag.lower_limit !== undefined ? Number(tag.lower_limit) : '',
    upper_limit: tag.upper_limit !== null && tag.upper_limit !== undefined ? Number(tag.upper_limit) : '',
    alarm_low: tag.alarm_low !== null && tag.alarm_low !== undefined ? Number(tag.alarm_low) : '',
    alarm_high: tag.alarm_high !== null && tag.alarm_high !== undefined ? Number(tag.alarm_high) : '',
    digital_zero_label: tag.digital_zero_label || '',
    digital_one_label: tag.digital_one_label || '',
    enabled: tag.enabled,
    engineering_unit: tag.engineering_unit || '',
    finops_tier: tag.finops_tier || 'TIER_2_OPERATIONAL',
    ingestion_policy: tag.ingestion_policy || 'POLL_OPERATIONAL',
    pi_compressing: tag.pi_compressing ?? true,
    pi_archiving: tag.pi_archiving ?? true,
    pi_scan: tag.pi_scan ?? true,
  });

  const [stateMappingEntries, setStateMappingEntries] = useState<Array<{ key: string; label: string }>>(() => {
    const raw = tag.state_mapping;
    if (!raw || typeof raw !== 'object') return [];
    return Object.entries(raw).map(([key, label]) => ({ key, label: String(label) }));
  });

  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [availableTiers, setAvailableTiers] = useState<FinOpsTierConfig[]>([]);

  useEffect(() => {
    fetchFinOpsTiers()
      .then(setAvailableTiers)
      .catch(() => {
        // fallback silencioso mantém opções padrão
      });
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  // Cálculo da barra visual de faixa operacional e alarmes
  const rangePreview = useMemo(() => {
    if (tag.tag_type !== 'ANALOG') return null;
    const min = Number(formData.lower_limit);
    const max = Number(formData.upper_limit);
    const low = Number(formData.alarm_low);
    const high = Number(formData.alarm_high);

    if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) {
      return { valid: false, lowPct: 0, highPct: 100 };
    }

    const span = max - min;
    const lowPct = Number.isFinite(low) ? Math.max(0, Math.min(100, ((low - min) / span) * 100)) : 0;
    const highPct = Number.isFinite(high) ? Math.max(0, Math.min(100, ((high - min) / span) * 100)) : 100;

    return {
      valid: lowPct <= highPct,
      lowPct,
      highPct,
    };
  }, [formData.lower_limit, formData.upper_limit, formData.alarm_low, formData.alarm_high, tag.tag_type]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSaving(true);
    try {
      const stateMappingObj: Record<string, string> = {};
      for (const entry of stateMappingEntries) {
        const k = entry.key.trim();
        const v = entry.label.trim();
        if (k !== '' && v !== '') {
          stateMappingObj[k] = v;
        }
      }
      const payload = {
        ...formData,
        state_mapping:
          tag.tag_type === 'ANALOG'
            ? Object.keys(stateMappingObj).length > 0
              ? stateMappingObj
              : null
            : undefined,
      };
      const updated = await updateTagConfig(tag.tag_id, payload);
      onSaved(updated);
      onClose();
    } catch {
      setErrorMsg('Não foi possível salvar as alterações. Verifique a conexão com a API.');
    } finally {
      setSaving(false);
    }
  };

  const unit = tag.engineering_unit || '';

  return (
    <div
      className="fixed inset-0 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center z-50 p-4"
      onClick={onClose}
    >
      <div
        className="bg-white rounded-2xl shadow-2xl max-w-2xl w-full overflow-hidden border border-slate-200/80 animate-in fade-in zoom-in-95 duration-150"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-6 py-4 bg-gradient-to-r from-slate-900 via-slate-800 to-slate-900 text-white flex items-start justify-between gap-4">
          <div className="flex items-start gap-3.5 min-w-0">
            <div className="p-2.5 rounded-xl bg-blue-500/20 border border-blue-400/30 text-blue-300 shrink-0 mt-0.5">
              <Settings className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-base font-semibold tracking-tight text-white">
                  Calibração de Tag
                </h3>
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider ${
                    tag.tag_type === 'ANALOG'
                      ? 'bg-blue-500/20 text-blue-200 border border-blue-400/30'
                      : 'bg-emerald-500/20 text-emerald-200 border border-emerald-400/30'
                  }`}
                >
                  {tag.tag_type}
                </span>
                {unit && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-700 text-slate-200">
                    {unit}
                  </span>
                )}
                <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-slate-700/70 text-slate-300">
                  v{tag.config_version}
                </span>
              </div>
              <p className="text-xs font-mono text-slate-300 mt-1 truncate">{tag.tag_id}</p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition-colors"
            title="Fechar (Esc)"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Faixa de Metadados de Origem + Status */}
        <div className="px-6 py-2.5 bg-slate-50 border-b border-slate-200/80 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2 text-slate-500 min-w-0">
            <Cpu className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            <span className="font-semibold text-slate-600">{tag.source_system}</span>
            <span className="text-slate-300">•</span>
            <span className="font-mono text-[11px] text-slate-500 truncate" title={tag.source_node_id}>
              {tag.source_node_id}
            </span>
          </div>

          <label className="inline-flex items-center gap-2 cursor-pointer select-none">
            <span className="text-xs font-medium text-slate-600">
              {formData.enabled ? 'Aquisição Ativa' : 'Aquisição Pausada'}
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={formData.enabled}
              onClick={() => setFormData({ ...formData, enabled: !formData.enabled })}
              className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${
                formData.enabled ? 'bg-emerald-500' : 'bg-slate-300'
              }`}
            >
              <span
                className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                  formData.enabled ? 'translate-x-4' : 'translate-x-1'
                }`}
              />
            </button>
          </label>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-5 max-h-[75vh] overflow-y-auto">
          {errorMsg && (
            <div className="flex items-center gap-2 p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-medium">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Descrição, Endereço OPC/Modbus e Aquisição */}
          <div className="space-y-4">
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
                Descrição do Ponto
              </label>
              <input
                type="text"
                value={formData.description}
                onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                className="w-full px-3.5 py-2.5 bg-slate-50/60 border border-slate-200 rounded-xl text-sm text-slate-800 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500 transition-all"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
                  Protocolo
                </label>
                <select
                  value={formData.source_system}
                  onChange={(e) => setFormData({ ...formData, source_system: e.target.value })}
                  className="w-full px-3 py-2.5 bg-slate-50/60 border border-slate-200 rounded-xl text-sm text-slate-800 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
                >
                  <option value="PI_WEB_API">PI Web API</option>
                  <option value="PI_RDBMS">PI RDBMS</option>
                  <option value="PI_PE_CALC">PI PE / Calc</option>
                  <option value="OPC_UA">OPC UA</option>
                  <option value="OPC_CLASSIC">OPC Classic</option>
                  <option value="MODBUS_TCP">Modbus TCP</option>
                  <option value="MODBUS_RTU">Modbus RTU</option>
                  <option value="MDM">MDM / Medição</option>
                  <option value="PI_AFSDK">PI Server (AF SDK)</option>
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
                  Endereço do Ponto (PI / OPC / Modbus / MDM)
                </label>
                <input
                  type="text"
                  value={formData.source_node_id}
                  onChange={(e) => setFormData({ ...formData, source_node_id: e.target.value })}
                  placeholder="//PISERVER/TAG ou ns=2;s=UG09.Turbine.Speed"
                  className="w-full px-3.5 py-2.5 bg-slate-50/60 border border-slate-200 rounded-xl text-xs font-mono text-slate-800 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500 transition-all"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
                  Tier FinOps
                </label>
                <select
                  value={formData.finops_tier}
                  onChange={(e) => setFormData({ ...formData, finops_tier: e.target.value })}
                  className="w-full px-3 py-2 bg-slate-50/60 border border-slate-200 rounded-xl text-xs text-slate-800 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
                >
                  {availableTiers.length > 0 ? (
                    availableTiers.map((t) => (
                      <option key={t.tier_code} value={t.tier_code}>
                        {t.tier_code} ({t.label})
                      </option>
                    ))
                  ) : (
                    <>
                      <option value="TIER_1_CRITICAL_EVENT">TIER_1_CRITICAL_EVENT</option>
                      <option value="TIER_2_OPERATIONAL">TIER_2_OPERATIONAL</option>
                      <option value="TIER_3_LOW_FREQ">TIER_3_LOW_FREQ</option>
                      <option value="TIER_3_BATCH">TIER_3_BATCH</option>
                      <option value="TIER_4_DIAGNOSTIC">TIER_4_DIAGNOSTIC</option>
                      <option value="TIER_4_EXCLUDED">TIER_4_EXCLUDED</option>
                    </>
                  )}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
                  Política de Aquisição
                </label>
                <select
                  value={formData.ingestion_policy}
                  onChange={(e) => setFormData({ ...formData, ingestion_policy: e.target.value })}
                  className="w-full px-3 py-2 bg-slate-50/60 border border-slate-200 rounded-xl text-xs text-slate-800 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
                >
                  <option value="CHANGE_ON_VALUE">CHANGE_ON_VALUE</option>
                  <option value="DEADBAND_HYBRID">DEADBAND_HYBRID</option>
                  <option value="POLL_OPERATIONAL">POLL_OPERATIONAL</option>
                  <option value="LOW_FREQ_POLL">LOW_FREQ_POLL</option>
                  <option value="DO_NOT_INGEST">DO_NOT_INGEST</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
                  Unidade Engenharia
                </label>
                <input
                  type="text"
                  value={formData.engineering_unit}
                  onChange={(e) => setFormData({ ...formData, engineering_unit: e.target.value })}
                  placeholder="MW, kV, °C, Hz..."
                  className="w-full px-3 py-2 bg-slate-50/60 border border-slate-200 rounded-xl text-xs text-slate-800 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-4 px-3.5 py-2.5 bg-slate-50/70 border border-slate-200/80 rounded-xl text-xs text-slate-700">
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={formData.pi_scan}
                  onChange={(e) => setFormData({ ...formData, pi_scan: e.target.checked })}
                  className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                />
                <span>PI Scan</span>
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={formData.pi_archiving}
                  onChange={(e) => setFormData({ ...formData, pi_archiving: e.target.checked })}
                  className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                />
                <span>PI Archiving</span>
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={formData.pi_compressing}
                  onChange={(e) => setFormData({ ...formData, pi_compressing: e.target.checked })}
                  className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                />
                <span>PI Compressing</span>
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
                  Intervalo de Amostragem
                </label>
                <div className="relative">
                  <input
                    type="number"
                    min={100}
                    step={100}
                    value={formData.sampling_interval_ms}
                    onChange={(e) =>
                      setFormData({ ...formData, sampling_interval_ms: Number(e.target.value) })
                    }
                    className="w-full pl-3.5 pr-12 py-2.5 bg-slate-50/60 border border-slate-200 rounded-xl text-sm font-mono text-slate-800 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500 transition-all"
                  />
                  <span className="absolute right-3.5 top-1/2 -translate-y-1/2 text-xs font-semibold text-slate-400">
                    ms
                  </span>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
                  Deadband Absoluto
                </label>
                <div className="relative">
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    value={formData.deadband_value}
                    onChange={(e) =>
                      setFormData({ ...formData, deadband_value: Number(e.target.value) })
                    }
                    className="w-full pl-3.5 pr-12 py-2.5 bg-slate-50/60 border border-slate-200 rounded-xl text-sm font-mono text-slate-800 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500 transition-all"
                  />
                  {unit && (
                    <span className="absolute right-3.5 top-1/2 -translate-y-1/2 text-xs font-semibold text-slate-400">
                      {unit}
                    </span>
                  )}
                </div>
              </div>
            </div>

            {tag.tag_type === 'ANALOG' && (
              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
                  Modo de Agregação Analógica (Padrão: Média)
                </label>
                <select
                  value={formData.aggregation_mode}
                  onChange={(e) =>
                    setFormData({
                      ...formData,
                      aggregation_mode: e.target.value as AggregationMode,
                    })
                  }
                  className="w-full px-3.5 py-2.5 bg-slate-50/60 border border-slate-200 rounded-xl text-sm font-medium text-slate-800 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
                >
                  {AGGREGATION_MODE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label} — {opt.description}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {tag.tag_type === 'ANALOG' ? (
            <div className="rounded-xl border border-slate-200 bg-slate-50/50 p-4 space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Gauge className="w-4 h-4 text-blue-600" />
                  <span className="text-xs font-bold text-slate-700 uppercase tracking-wider">
                    Limites de Engenharia & Alarmes
                  </span>
                </div>
                {rangePreview && !rangePreview.valid && (
                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-700 bg-amber-50 px-2 py-0.5 rounded-full border border-amber-200">
                    <AlertTriangle className="w-3 h-3" />
                    Faixa inconsistente
                  </span>
                )}
              </div>

              {/* Barra Visual da Faixa Operacional */}
              {rangePreview && rangePreview.valid && (
                <div className="space-y-1.5">
                  <div className="h-3 w-full rounded-full bg-slate-200 overflow-hidden relative flex">
                    <div
                      className="h-full bg-amber-400/80 transition-all duration-200"
                      style={{ width: `${rangePreview.lowPct}%` }}
                      title="Zona abaixo do alarme mínimo"
                    />
                    <div
                      className="h-full bg-emerald-500 transition-all duration-200"
                      style={{ width: `${Math.max(0, rangePreview.highPct - rangePreview.lowPct)}%` }}
                      title="Faixa operacional normal"
                    />
                    <div
                      className="h-full bg-red-500/85 transition-all duration-200"
                      style={{ width: `${Math.max(0, 100 - rangePreview.highPct)}%` }}
                      title="Zona acima do alarme máximo"
                    />
                  </div>
                  <div className="flex justify-between text-[10px] font-mono text-slate-400">
                    <span>Min: {formData.lower_limit || 0} {unit}</span>
                    <span className="text-emerald-600 font-semibold">
                      Normal: {formData.alarm_low || 0} – {formData.alarm_high || 0} {unit}
                    </span>
                    <span>Max: {formData.upper_limit || 0} {unit}</span>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3.5">
                <div className="bg-white p-3 rounded-xl border border-slate-200/80">
                  <label className="block text-[11px] font-medium text-slate-500 mb-1">
                    Limite Inferior (Escala)
                  </label>
                  <div className="relative">
                    <input
                      type="number"
                      step="0.01"
                      value={formData.lower_limit}
                      onChange={(e) =>
                        setFormData({ ...formData, lower_limit: Number(e.target.value) })
                      }
                      className="w-full pr-10 py-1 text-sm font-mono font-semibold text-slate-800 focus:outline-none"
                    />
                    <span className="absolute right-0 top-1/2 -translate-y-1/2 text-[11px] text-slate-400">
                      {unit}
                    </span>
                  </div>
                </div>

                <div className="bg-white p-3 rounded-xl border border-slate-200/80">
                  <label className="block text-[11px] font-medium text-slate-500 mb-1">
                    Limite Superior (Escala)
                  </label>
                  <div className="relative">
                    <input
                      type="number"
                      step="0.01"
                      value={formData.upper_limit}
                      onChange={(e) =>
                        setFormData({ ...formData, upper_limit: Number(e.target.value) })
                      }
                      className="w-full pr-10 py-1 text-sm font-mono font-semibold text-slate-800 focus:outline-none"
                    />
                    <span className="absolute right-0 top-1/2 -translate-y-1/2 text-[11px] text-slate-400">
                      {unit}
                    </span>
                  </div>
                </div>

                <div className="bg-white p-3 rounded-xl border border-amber-200/80">
                  <label className="block text-[11px] font-semibold text-amber-700 mb-1">
                    Alarme Mínimo (Low)
                  </label>
                  <div className="relative">
                    <input
                      type="number"
                      step="0.01"
                      value={formData.alarm_low}
                      onChange={(e) =>
                        setFormData({ ...formData, alarm_low: Number(e.target.value) })
                      }
                      className="w-full pr-10 py-1 text-sm font-mono font-semibold text-slate-800 focus:outline-none"
                    />
                    <span className="absolute right-0 top-1/2 -translate-y-1/2 text-[11px] text-slate-400">
                      {unit}
                    </span>
                  </div>
                </div>

                <div className="bg-white p-3 rounded-xl border border-red-200/80">
                  <label className="block text-[11px] font-semibold text-red-700 mb-1">
                    Alarme Máximo (High)
                  </label>
                  <div className="relative">
                    <input
                      type="number"
                      step="0.01"
                      value={formData.alarm_high}
                      onChange={(e) =>
                        setFormData({ ...formData, alarm_high: Number(e.target.value) })
                      }
                      className="w-full pr-10 py-1 text-sm font-mono font-semibold text-slate-800 focus:outline-none"
                    />
                    <span className="absolute right-0 top-1/2 -translate-y-1/2 text-[11px] text-slate-400">
                      {unit}
                    </span>
                  </div>
                </div>
              </div>

              {/* Mapeamento de Estados para Double Point (0, 1, 2, 3) / Multi-estado */}
              <div className="pt-2 border-t border-slate-200/80 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="text-[11px] font-bold text-slate-700 uppercase tracking-wider">
                      Mapeamento de Estados (Double Point / Multi-estado)
                    </span>
                    <p className="text-[11px] text-slate-500">
                      Opcional: traduz valores numéricos recebidos (ex.: Double Point 0, 1, 2, 3) para texto nos cartões.
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setStateMappingEntries([
                          { key: '0', label: 'INTERMEDIÁRIO' },
                          { key: '1', label: 'ABERTO' },
                          { key: '2', label: 'FECHADO' },
                          { key: '3', label: 'INVÁLIDO' },
                        ])
                      }
                      className="px-2.5 py-1 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 text-[11px] font-semibold border border-blue-200 transition-colors"
                    >
                      Padrão Double Point (0/1/2/3)
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setStateMappingEntries((prev) => [...prev, { key: '', label: '' }])
                      }
                      className="px-2.5 py-1 rounded-lg bg-white hover:bg-slate-100 text-slate-700 text-[11px] font-semibold border border-slate-200 transition-colors"
                    >
                      + Adicionar Estado
                    </button>
                  </div>
                </div>

                {stateMappingEntries.length > 0 && (
                  <div className="space-y-2">
                    {stateMappingEntries.map((entry, idx) => (
                      <div key={idx} className="flex items-center gap-2">
                        <input
                          type="text"
                          value={entry.key}
                          onChange={(e) =>
                            setStateMappingEntries((prev) =>
                              prev.map((item, i) => (i === idx ? { ...item, key: e.target.value } : item))
                            )
                          }
                          placeholder="Valor (ex: 0)"
                          className="w-28 px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-mono text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500/30"
                        />
                        <span className="text-slate-400 text-xs">→</span>
                        <input
                          type="text"
                          value={entry.label}
                          onChange={(e) =>
                            setStateMappingEntries((prev) =>
                              prev.map((item, i) => (i === idx ? { ...item, label: e.target.value } : item))
                            )
                          }
                          placeholder="Texto do estado (ex: ABERTO)"
                          className="flex-1 px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500/30"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            setStateMappingEntries((prev) => prev.filter((_, i) => i !== idx))
                          }
                          className="px-2 py-1.5 rounded-lg text-xs text-rose-600 hover:bg-rose-50 transition-colors"
                          title="Remover estado"
                        >
                          Remover
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="rounded-xl border border-slate-200 bg-slate-50/50 p-4 space-y-3">
              <div className="flex items-center gap-2">
                <Activity className="w-4 h-4 text-emerald-600" />
                <span className="text-xs font-bold text-slate-700 uppercase tracking-wider">
                  Mapeamento de Estados Digitais
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div className="bg-white p-3.5 rounded-xl border border-slate-200">
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="text-[11px] font-semibold text-slate-500 uppercase">
                      Estado Lógico 0
                    </label>
                    <span className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-slate-100 text-slate-600">
                      FALSE
                    </span>
                  </div>
                  <input
                    type="text"
                    value={formData.digital_zero_label}
                    onChange={(e) =>
                      setFormData({ ...formData, digital_zero_label: e.target.value })
                    }
                    className="w-full text-sm font-semibold text-slate-800 focus:outline-none"
                  />
                </div>

                <div className="bg-white p-3.5 rounded-xl border border-emerald-200">
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="text-[11px] font-semibold text-emerald-700 uppercase">
                      Estado Lógico 1
                    </label>
                    <span className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-emerald-50 text-emerald-700">
                      TRUE
                    </span>
                  </div>
                  <input
                    type="text"
                    value={formData.digital_one_label}
                    onChange={(e) =>
                      setFormData({ ...formData, digital_one_label: e.target.value })
                    }
                    className="w-full text-sm font-semibold text-slate-800 focus:outline-none"
                  />
                </div>
              </div>
            </div>
          )}

          {/* Footer */}
          <div className="pt-4 flex items-center justify-between gap-3 border-t border-slate-100">
            <span className="text-[11px] text-slate-400 flex items-center gap-1.5">
              <CheckCircle2 className="w-3.5 h-3.5 text-slate-400" />
              Alterações registradas em <code className="font-mono">tag_config_audit</code>
            </span>

            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 border border-slate-200 rounded-xl text-sm font-medium text-slate-600 hover:bg-slate-50 transition-colors"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white rounded-xl text-sm font-semibold flex items-center gap-2 shadow-sm shadow-blue-600/20 transition-all"
              >
                <Save className="w-4 h-4" />
                {saving ? 'Gravando...' : 'Salvar Alterações'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
