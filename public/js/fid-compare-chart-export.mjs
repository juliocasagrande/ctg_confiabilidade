import { fidChartFilename } from './fid-chart-filename.mjs';

const SCALE = 2;
const PADDING = 24;
const TITLE_FONT = '600 18px Inter, sans-serif';
const LEGEND_FONT = '500 13px Inter, sans-serif';

function exportLabels(option, headroom) {
  if (headroom) {
    const scenarioNames = (option.yAxis?.[0]?.data ?? []).slice().reverse();
    const legend = (option.series[0]?.data ?? []).slice().reverse().map(({ value, itemStyle }, index) => ({
      label: `${scenarioNames[index]} · ${value >= 0 ? 'Folga' : 'Déficit'}`,
      color: itemStyle.color
    }));
    return { scenarioNames, legend };
  }

  const selected = option.legend?.[0]?.selected;
  const series = option.series.filter(({ name, data }) => selected?.[name] !== false && data.some(Number.isFinite));
  const scenarioNames = series.filter(({ id }) => id !== 'id-reference').map(({ name }) => name);
  const legend = series.map(({ name, type, lineStyle, itemStyle }) => ({
    label: name,
    color: lineStyle?.color || itemStyle?.color,
    line: type === 'line' ? (lineStyle?.type || 'solid') : null
  }));
  for (const { markLine } of series) {
    if (!markLine?.label?.formatter || !markLine.data?.length) continue;
    legend.push({
      label: markLine.data[0].name || markLine.label.formatter,
      color: markLine.lineStyle.color,
      line: markLine.lineStyle.type
    });
  }
  return { scenarioNames, legend };
}

function drawLegendMark(ctx, entry, palette) {
  const color = entry.color || palette.text;
  if (!entry.line) {
    ctx.fillStyle = color;
    ctx.fillRect(entry.x, entry.y - 5, 18, 10);
    return;
  }
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.setLineDash(entry.line === 'dashed' ? [5, 3] : entry.line === 'dotted' ? [1, 3] : []);
  ctx.beginPath();
  ctx.moveTo(entry.x, entry.y);
  ctx.lineTo(entry.x + 18, entry.y);
  ctx.stroke();
}

export async function downloadComparisonChartPng(chart, { title, palette, headroom }) {
  const { scenarioNames, legend } = exportLabels(chart.getOption(), headroom);
  if (!scenarioNames.length) return false;

  const image = new Image();
  image.src = chart.getDataURL({
    type: 'png', pixelRatio: SCALE, backgroundColor: palette.bg, excludeComponents: ['legend', 'toolbox']
  });
  await image.decode();

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  const plotWidth = image.naturalWidth / SCALE;
  const plotHeight = image.naturalHeight / SCALE;
  ctx.font = TITLE_FONT;
  const titleWidth = ctx.measureText(title).width;
  ctx.font = LEGEND_FONT;
  const entries = legend.map((entry) => ({ ...entry, width: 26 + ctx.measureText(entry.label).width }));
  const width = Math.ceil(Math.max(plotWidth, titleWidth, ...entries.map((entry) => entry.width)) + 2 * PADDING);
  let x = PADDING;
  let y = 62;
  for (const entry of entries) {
    if (x + entry.width > width - PADDING) {
      x = PADDING;
      y += 25;
    }
    Object.assign(entry, { x, y });
    x += entry.width + 22;
  }

  const plotTop = y + 14;
  const height = Math.ceil(plotTop + plotHeight + PADDING);
  canvas.width = width * SCALE;
  canvas.height = height * SCALE;
  ctx.scale(SCALE, SCALE);
  ctx.fillStyle = palette.bg;
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = palette.legendText;
  ctx.textBaseline = 'middle';
  ctx.font = TITLE_FONT;
  ctx.fillText(title, PADDING, 32);
  ctx.font = LEGEND_FONT;
  for (const entry of entries) {
    drawLegendMark(ctx, entry, palette);
    ctx.fillStyle = palette.legendText;
    ctx.fillText(entry.label, entry.x + 26, entry.y);
  }
  ctx.drawImage(image, (width - plotWidth) / 2, plotTop, plotWidth, plotHeight);

  const filename = Array.from(fidChartFilename('Comparador de Cenários', title, scenarioNames.join(' × ')));
  const name = filename.length > 240 ? `${filename.slice(0, 239).join('').trimEnd()}…` : filename.join('');
  const link = document.createElement('a');
  link.download = `${name}.png`;
  link.href = canvas.toDataURL('image/png');
  link.click();
  return true;
}
