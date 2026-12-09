import React from 'react';
import { AlertTriangle, Settings, TrendingUp } from 'lucide-react';
import { TagCatalogItem } from '../types/industrial';
import { AGGREGATION_MODE_LABELS, getTagHealthStatus } from '../utils/pointHealth';

interface MetricCardProps {
  tag: TagCatalogItem;
  selected: boolean;
  isAdmin: boolean;
  onSelect: () => void;
  onConfigure: () => void;
}

export const MetricCard: React.FC<MetricCardProps> = React.memo(
  ({ tag, selected, isAdmin, onSelect, onConfigure }) => {
  const health = getTagHealthStatus(tag);
  const numValue =
    tag.latest_value !== null && tag.latest_value !== undefined
      ? Number(tag.latest_value)
      : null;

  const alarmLow = tag.alarm_low !== null ? Number(tag.alarm_low) : null;
  const alarmHigh = tag.alarm_high !== null ? Number(tag.alarm_high) : null;

  const isInAlarm =
    tag.tag_type === 'ANALOG' &&
    numValue !== null &&
    ((alarmLow !== null && numValue < alarmLow) || (alarmHigh !== null && numValue > alarmHigh));

  const cardTitle = tag.description.replace(/\s*\([^)]*\)?\s*$/, '').trim() || tag.description;

  const mappedAnalogState =
    tag.tag_type === 'ANALOG' &&
    numValue !== null &&
    tag.state_mapping &&
    Object.keys(tag.state_mapping).length > 0
      ? tag.state_mapping[String(numValue)] ??
        tag.state_mapping[String(Math.round(numValue))] ??
        null
      : null;

  const displayValue = () => {
    if (health.status === 'BAD' || numValue === null) return 'BAD / --';
    if (tag.tag_type === 'DIGITAL') {
      return numValue >= 0.5 ? tag.digital_one_label : tag.digital_zero_label;
    }
    if (mappedAnalogState) {
      return mappedAnalogState;
    }
    return numValue.toFixed(2);
  };

  return (
    <div
      onClick={onSelect}
      className={`cursor-pointer rounded-2xl border p-4 transition-all bg-white ${
        selected
          ? 'border-blue-500 ring-2 ring-blue-500/20 shadow-sm'
          : health.isDefective
          ? 'border-rose-200 hover:border-rose-300 bg-rose-50/15'
          : 'border-slate-200 hover:border-slate-300'
      }`}
    >
      <div className="flex items-start justify-between gap-2 mb-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${
                health.isDefective ? 'bg-rose-500' : 'bg-emerald-500'
              }`}
              title={`Saúde do Ponto: ${health.statusLabel}`}
            />
            <span className="text-[11px] font-mono text-slate-400 block truncate">
              {tag.tag_id}
            </span>
          </div>
          <h3 className="text-sm font-semibold text-slate-800 truncate mt-0.5" title={cardTitle}>
            {cardTitle}
          </h3>
        </div>
        {isAdmin && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onConfigure();
            }}
            title="Calibrar Tag"
            className="p-1.5 rounded-lg text-slate-400 hover:text-blue-600 hover:bg-blue-50 transition-colors"
          >
            <Settings className="w-4 h-4" />
          </button>
        )}
      </div>

      <div className="flex items-baseline justify-between mt-3">
        <div className="flex items-baseline gap-1.5">
          <span
            className={`text-2xl font-bold tracking-tight tabular-nums ${
              health.isDefective
                ? 'text-rose-600'
                : isInAlarm
                ? 'text-red-600'
                : tag.tag_type === 'DIGITAL'
                ? numValue !== null && numValue >= 0.5
                  ? 'text-emerald-600'
                  : 'text-slate-600'
                : 'text-slate-900'
            }`}
          >
            {displayValue()}
          </span>
          {tag.tag_type === 'ANALOG' && (
            <span className="text-xs font-medium text-slate-500">
              {mappedAnalogState ? `(${numValue})` : tag.engineering_unit}
            </span>
          )}
        </div>

        {health.isDefective ? (
          <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-rose-50 text-rose-700 border border-rose-200">
            <AlertTriangle className="w-3 h-3" />
            {health.status}
          </span>
        ) : isInAlarm ? (
          <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-red-50 text-red-700 border border-red-200">
            <AlertTriangle className="w-3 h-3" />
            Alarme
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full bg-slate-100 text-slate-600">
            <TrendingUp className="w-3 h-3 text-blue-500" />
            {tag.source_system}
          </span>
        )}
      </div>

      <div className="mt-3 pt-2.5 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-400">
        <span>
          {tag.tag_type === 'ANALOG'
            ? `Agregação: ${AGGREGATION_MODE_LABELS[tag.aggregation_mode || 'AVG']}`
            : `Deadband: ${tag.deadband_value}`}
        </span>
        <span>{tag.sampling_interval_ms} ms</span>
      </div>
    </div>
  );
  },
  (prev, next) =>
    prev.tag === next.tag && prev.selected === next.selected && prev.isAdmin === next.isAdmin
);
