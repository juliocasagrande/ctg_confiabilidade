/**
 * Sistema compartilhado de tooltips estilizados para gráficos ECharts.
 * Padroniza cabeçalho, indicadores coloridos, alinhamento tabular, totais e contraste claro/escuro.
 */

const HTML_ESCAPE_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function escapeTooltipHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => HTML_ESCAPE_MAP[ch]);
}

export function isDarkTooltipTheme() {
  if (typeof document === 'undefined') return false;
  return document.documentElement?.getAttribute('data-theme') === 'dark';
}

function getTooltipPalette(isDark = isDarkTooltipTheme()) {
  if (isDark) {
    return {
      bg: '#132231',
      headerBg: 'rgba(62, 180, 228, 0.08)',
      border: '#2d465e',
      divider: 'rgba(148, 173, 198, 0.2)',
      title: '#eaf2fa',
      muted: '#9db4c8',
      value: '#ffffff',
      badgeBg: 'rgba(62, 180, 228, 0.16)',
      badgeText: '#7dd3fc',
      pos: '#2fd180',
      neg: '#f0645a',
      shadow: '0 14px 32px rgba(2, 8, 16, 0.55)'
    };
  }
  return {
    bg: '#ffffff',
    headerBg: '#f4f8fc',
    border: '#d3e1ee',
    divider: '#e5eef6',
    title: '#0f2940',
    muted: '#556e83',
    value: '#0a2238',
    badgeBg: '#e8f2fc',
    badgeText: '#005bac',
    pos: '#0a8748',
    neg: '#c9372c',
    shadow: '0 12px 28px rgba(6, 36, 61, 0.16)'
  };
}

/** Retorna configuração base de `tooltip` no ECharts para acoplar ao `renderTooltipCard`. */
export function tooltipChrome({
  trigger = 'axis',
  axisPointer = null,
  confine = true,
  appendToBody = false,
  maxWidth = 370,
  isDark = isDarkTooltipTheme()
} = {}) {
  const pal = getTooltipPalette(isDark);
  const cfg = {
    trigger,
    renderMode: 'html',
    transitionDuration: 0,
    confine,
    appendToBody,
    padding: 0,
    backgroundColor: pal.bg,
    borderColor: pal.border,
    borderWidth: 1,
    textStyle: {
      color: pal.title,
      fontFamily: 'Inter, "Segoe UI", sans-serif',
      fontSize: 12
    },
    extraCssText: `z-index: 9999; border-radius: 10px; box-shadow: ${pal.shadow}; max-width: ${maxWidth}px; min-width: 205px; white-space: normal; overflow: hidden;`
  };
  if (axisPointer) cfg.axisPointer = axisPointer;
  return cfg;
}

/**
 * Renderiza um cartão HTML estruturado e responsivo para tooltips do ECharts.
 * `rows` aceita objetos `{ label, value, color?, delta?, deltaTone?, muted? }`.
 */
export function renderTooltipCard({
  title = '',
  subtitle = '',
  badge = '',
  accentColor = '',
  rows = [],
  summary = null,
  note = '',
  isDark = isDarkTooltipTheme()
} = {}) {
  const pal = getTooltipPalette(isDark);
  const topBorder = accentColor ? `border-top:3px solid ${escapeTooltipHtml(accentColor)};` : '';
  const badgeHtml = badge
    ? `<span style="flex:none;padding:2px 7px;border-radius:999px;background:${pal.badgeBg};color:${pal.badgeText};font-size:10px;font-weight:700;white-space:nowrap;">${escapeTooltipHtml(badge)}</span>`
    : '';
  const subtitleHtml = subtitle
    ? `<div style="margin-top:2px;font-size:11px;color:${pal.muted};line-height:1.3;">${escapeTooltipHtml(subtitle)}</div>`
    : '';

  const headerHtml = `
    <div style="padding:8px 11px 7px;background:${pal.headerBg};border-bottom:1px solid ${pal.divider};${topBorder}">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
        <strong style="font-size:12px;font-weight:700;color:${pal.title};line-height:1.3;">${escapeTooltipHtml(title)}</strong>
        ${badgeHtml}
      </div>
      ${subtitleHtml}
    </div>
  `;

  const rowsHtml = rows.length
    ? `<div style="padding:7px 11px;display:flex;flex-direction:column;gap:5px;">
        ${rows.map((row) => {
          const dot = row.color
            ? `<span style="width:8px;height:8px;border-radius:50%;flex:none;background:${escapeTooltipHtml(row.color)};display:inline-block;"></span>`
            : '';
          const deltaColor = row.deltaTone === 'pos' ? pal.pos : row.deltaTone === 'neg' ? pal.neg : pal.muted;
          const deltaHtml = row.delta
            ? `<span style="margin-left:5px;font-size:10.5px;font-weight:600;color:${deltaColor};">${escapeTooltipHtml(row.delta)}</span>`
            : '';
          return `<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;font-size:11.5px;line-height:1.35;">
            <span style="display:inline-flex;align-items:center;gap:6px;min-width:0;color:${row.muted ? pal.muted : pal.title};">
              ${dot}
              <span style="overflow:hidden;text-overflow:ellipsis;">${escapeTooltipHtml(row.label)}</span>
            </span>
            <span style="flex:none;font-variant-numeric:tabular-nums;text-align:right;white-space:nowrap;">
              <strong style="font-weight:700;color:${row.muted ? pal.muted : pal.value};">${escapeTooltipHtml(row.value)}</strong>${deltaHtml}
            </span>
          </div>`;
        }).join('')}
      </div>`
    : '';

  const summaryHtml = summary
    ? `<div style="padding:6px 11px;border-top:1px solid ${pal.divider};background:${pal.headerBg};display:flex;align-items:center;justify-content:space-between;gap:10px;font-size:11.5px;">
        <span style="font-weight:600;color:${pal.muted};">${escapeTooltipHtml(summary.label)}</span>
        <strong style="font-weight:700;font-variant-numeric:tabular-nums;color:${pal.title};">${escapeTooltipHtml(summary.value)}</strong>
      </div>`
    : '';

  const noteHtml = note
    ? `<div style="padding:6px 11px 7px;border-top:1px dashed ${pal.divider};font-size:10.5px;line-height:1.35;color:${pal.muted};">${escapeTooltipHtml(note)}</div>`
    : '';

  return `<div style="font-family:Inter,'Segoe UI',sans-serif;">${headerHtml}${rowsHtml}${summaryHtml}${noteHtml}</div>`;
}

/** Cria um formatter padronizado para tooltips `trigger: 'axis'`. */
export function buildAxisTooltipFormatter({
  formatTitle = (axisValue) => String(axisValue ?? ''),
  formatSubtitle = null,
  formatBadge = null,
  formatValue = (v) => (v == null || v === '' ? '—' : String(v)),
  sortDesc = false,
  showTotal = false,
  totalLabel = 'Total',
  formatTotal = null,
  formatNote = null,
  omitNulls = false
} = {}) {
  return (params) => {
    const list = Array.isArray(params) ? params : [params];
    if (!list.length) return '';
    const valid = omitNulls
      ? list.filter((pt) => pt.value !== null && pt.value !== undefined && pt.value !== '')
      : list;
    if (!valid.length) return '';

    const ordered = sortDesc
      ? valid.slice().sort((a, b) => (Number(b.value) || -Infinity) - (Number(a.value) || -Infinity))
      : valid;

    const axisVal = list[0]?.axisValueLabel ?? list[0]?.axisValue ?? list[0]?.name ?? '';
    const rows = ordered.map((pt) => {
      const val = Array.isArray(pt.value) ? pt.value[1] : pt.value;
      const numeric = val !== null && val !== undefined && val !== '' && Number.isFinite(Number(val));
      return {
        label: pt.seriesName || pt.name || 'Série',
        value: numeric ? formatValue(Number(val), pt) : '—',
        color: typeof pt.color === 'string' ? pt.color : (pt.color?.colorStops?.[0]?.color || '')
      };
    });

    let summary = null;
    if (showTotal) {
      const sum = ordered.reduce((acc, pt) => {
        const val = Array.isArray(pt.value) ? pt.value[1] : pt.value;
        return Number.isFinite(Number(val)) ? acc + Number(val) : acc;
      }, 0);
      summary = {
        label: totalLabel,
        value: formatTotal ? formatTotal(sum, ordered) : formatValue(sum, ordered[0])
      };
    }

    return renderTooltipCard({
      title: formatTitle(axisVal, list),
      subtitle: formatSubtitle ? formatSubtitle(axisVal, list) : '',
      badge: formatBadge ? formatBadge(axisVal, list) : '',
      rows,
      summary,
      note: formatNote ? formatNote(axisVal, list) : ''
    });
  };
}

/** Cria um formatter padronizado para tooltips `trigger: 'item'` (pizza/rosca/barra individual). */
export function buildItemTooltipFormatter({
  formatTitle = (pt) => String(pt?.name ?? ''),
  formatSubtitle = null,
  valueLabel = 'Participação',
  formatValue = (pt) => String(pt?.value ?? '—'),
  formatNote = null
} = {}) {
  return (pt) => {
    if (!pt) return '';
    const pct = Number.isFinite(Number(pt.percent))
      ? `${Number(pt.percent).toFixed(1).replace('.', ',')}%`
      : '';
    return renderTooltipCard({
      title: formatTitle(pt),
      subtitle: formatSubtitle ? formatSubtitle(pt) : '',
      badge: pct,
      accentColor: typeof pt.color === 'string' ? pt.color : '',
      rows: [{
        label: valueLabel,
        value: formatValue(pt),
        color: typeof pt.color === 'string' ? pt.color : ''
      }],
      note: formatNote ? formatNote(pt) : ''
    });
  };
}
