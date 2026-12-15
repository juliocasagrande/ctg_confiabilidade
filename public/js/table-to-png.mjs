/**
 * Exporta tabelas HTML completas para PNG de alta resolução via Canvas 2D,
 * preservando cores computadas (grupos MPP, alertas, totais), colSpan e tema ativo.
 */

const DEFAULT_FONT_FAMILY = 'Inter, "Segoe UI", system-ui, sans-serif';

/**
 * Calcula largura das colunas e altura das linhas a partir da matriz extraída da tabela.
 * @param {Array<Array<object>>} rows
 * @param {(text: string, cell: object) => number} measureText
 * @param {object} [opts]
 */
export function computeTableLayout(rows, measureText, opts = {}) {
  const padX = Number(opts.padX ?? 12);
  const minColWidth = Number(opts.minColWidth ?? 46);
  const firstColMinWidth = Number(opts.firstColMinWidth ?? 88);
  const headerHeight = Number(opts.headerHeight ?? 32);
  const rowHeight = Number(opts.rowHeight ?? 30);

  let numCols = 0;
  for (const row of rows || []) {
    let cols = 0;
    for (const cell of row) cols += Math.max(1, Number(cell.colSpan || 1));
    if (cols > numCols) numCols = cols;
  }
  if (!numCols) {
    return { numCols: 0, colWidths: [], rowHeights: [], tableWidth: 0, tableHeight: 0 };
  }

  const colWidths = Array.from({ length: numCols }, (_, i) => (i === 0 ? firstColMinWidth : minColWidth));

  // Primeiro passo: largura intrínseca de células simples (colSpan === 1)
  for (const row of rows) {
    let colIdx = 0;
    for (const cell of row) {
      const span = Math.max(1, Number(cell.colSpan || 1));
      const text = String(cell.text || '').trim();
      const needed = Math.ceil((measureText ? measureText(text, cell) : text.length * 7.2) + padX * 2);
      if (span === 1 && colIdx < numCols) {
        if (needed > colWidths[colIdx]) colWidths[colIdx] = needed;
      }
      colIdx += span;
    }
  }

  // Segundo passo: garante que cabeçalhos/células com colSpan > 1 caibam no bloco abrangido
  for (const row of rows) {
    let colIdx = 0;
    for (const cell of row) {
      const span = Math.max(1, Number(cell.colSpan || 1));
      if (span > 1 && colIdx < numCols) {
        const end = Math.min(numCols, colIdx + span);
        let spanWidth = 0;
        for (let c = colIdx; c < end; c += 1) spanWidth += colWidths[c];
        const text = String(cell.text || '').trim();
        const needed = Math.ceil((measureText ? measureText(text, cell) : text.length * 7.2) + padX * 2);
        if (needed > spanWidth) {
          const deficit = needed - spanWidth;
          const share = Math.ceil(deficit / Math.max(1, end - colIdx));
          for (let c = colIdx; c < end; c += 1) colWidths[c] += share;
        }
      }
      colIdx += span;
    }
  }

  const rowHeights = rows.map((row) => {
    const isHeader = row.some((c) => c.isHeader);
    return Math.max(isHeader ? headerHeight : rowHeight, ...row.map((cell) => cell.bounds?.height ?? 0));
  });

  const tableWidth = colWidths.reduce((s, w) => s + w, 0);
  const tableHeight = rowHeights.reduce((s, h) => s + h, 0);
  return { numCols, colWidths, rowHeights, tableWidth, tableHeight };
}

function isOpaqueColor(color) {
  if (!color || color === 'transparent') return false;
  const m = /^rgba?\(([^)]+)\)$/i.exec(String(color).trim());
  if (!m) return true;
  const parts = m[1].split(',').map((s) => Number(s.trim()));
  if (parts.length === 4 && parts[3] <= 0.01) return false;
  return true;
}

export function extractCleanCellText(cellEl, omitSelectors = []) {
  const clone = cellEl.cloneNode(true);
  clone.querySelectorAll('.ps-tree-btn').forEach((btn) => btn.remove());
  for (const selector of omitSelectors) {
    if (selector) clone.querySelectorAll(selector).forEach((el) => el.remove());
  }
  return String(clone.textContent || '')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractTableMatrix(tableEl, { omitSelectors, omitCellSelector, preserveCellStyles }) {
  const rows = [];
  const sections = [
    ...Array.from(tableEl.querySelectorAll(':scope > thead > tr')),
    ...Array.from(tableEl.querySelectorAll(':scope > tbody > tr')),
    ...Array.from(tableEl.querySelectorAll(':scope > tfoot > tr'))
  ];

  for (const tr of sections) {
    if (tr.hidden || tr.offsetParent === null) {
      // ignora linhas ocultas
      if (window.getComputedStyle(tr).display === 'none') continue;
    }
    const rowStyle = window.getComputedStyle(tr);
    const cells = [];
    for (const cellEl of tr.querySelectorAll(':scope > th, :scope > td')) {
      if (omitCellSelector && cellEl.matches(omitCellSelector)) continue;
      const st = window.getComputedStyle(cellEl);
      if (st.display === 'none') continue;
      const isHeader = cellEl.tagName === 'TH';
      const cellBg = isOpaqueColor(st.backgroundColor)
        ? st.backgroundColor
        : (isOpaqueColor(rowStyle.backgroundColor) ? rowStyle.backgroundColor : null);
      cells.push({
        element: cellEl,
        bounds: preserveCellStyles && !isHeader ? cellEl.getBoundingClientRect() : null,
        text: extractCleanCellText(cellEl, omitSelectors),
        colSpan: Math.max(1, Number(cellEl.colSpan || 1)),
        isHeader,
        align: st.textAlign === 'center' ? 'center' : (st.textAlign === 'right' || st.textAlign === 'end' ? 'right' : 'left'),
        bg: cellBg,
        color: st.color || '#13283d',
        bold: isHeader || Number(st.fontWeight) >= 600 || st.fontWeight === 'bold',
        fontSize: isHeader ? 11.5 : 12,
        borderLeftWidth: parseFloat(st.borderLeftWidth) || 0,
        borderLeftColor: st.borderLeftColor || null,
        isGrand: tr.classList.contains('ps-row-grand'),
        isPlantRow: tr.classList.contains('ps-row-plant')
      });
    }
    if (cells.length) rows.push(cells);
  }
  return rows;
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawStyledContents(ctx, { element, bounds }, x, y, omitSelector) {
  const originX = x - bounds.left;
  const originY = y - bounds.top;
  ctx.save();
  for (const child of element.querySelectorAll('*')) {
    if (child.closest(omitSelector)) continue;
    const style = window.getComputedStyle(child);
    if (!isOpaqueColor(style.backgroundColor)) continue;
    const rect = child.getBoundingClientRect();
    const radius = Math.min(parseFloat(style.borderTopLeftRadius) || 0, rect.width / 2, rect.height / 2);
    ctx.fillStyle = style.backgroundColor;
    drawRoundedRect(ctx, originX + rect.left, originY + rect.top, rect.width, rect.height, radius);
    ctx.fill();
  }

  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.data.trim();
    if (!text || node.parentElement.closest(omitSelector)) continue;
    const start = node.data.indexOf(text);
    range.setStart(node, start);
    range.setEnd(node, start + text.length);
    const rect = range.getBoundingClientRect();
    if (!rect.width) continue;
    const style = window.getComputedStyle(node.parentElement);
    ctx.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    ctx.letterSpacing = style.letterSpacing === 'normal' ? '0px' : style.letterSpacing;
    ctx.fillStyle = style.color;
    ctx.fillText(text.replace(/[ \t\r\n\f]+/g, ' '), originX + rect.left, originY + rect.top + rect.height / 2);
  }
  ctx.restore();
}

/**
 * Renderiza uma tabela HTML completa em PNG e dispara download no navegador.
 */
export async function exportTableToPng({
  tableEl,
  title = 'Tabela',
  subtitle = '',
  badge = '',
  legendItems = [],
  omitSelectors = [],
  omitCellSelector = '',
  preserveCellStyles = false,
  filename = 'tabela.png'
} = {}) {
  if (!tableEl) throw new Error('Tabela não encontrada para exportação.');
  const rows = extractTableMatrix(tableEl, { omitSelectors, omitCellSelector, preserveCellStyles });
  if (!rows.length) throw new Error('Não há linhas visíveis na tabela.');

  const isDark = document.documentElement.dataset.theme === 'dark';
  const docStyle = window.getComputedStyle(document.documentElement);
  const surfaceBg = docStyle.getPropertyValue('--color-surface-card').trim()
    || (isDark ? '#0e1e2f' : '#ffffff');
  const outerBg = docStyle.getPropertyValue('--color-surface').trim()
    || (isDark ? '#071422' : '#f4f8fc');
  const headerBg = isDark ? '#15293e' : '#edf4fa';
  const textMain = isDark ? '#e8f1fa' : '#0b2239';
  const textMuted = isDark ? '#9ab3ca' : '#4a647d';
  const accent = isDark ? '#58c0ef' : '#005a92';
  const gridLine = isDark ? 'rgba(148, 173, 198, 0.22)' : '#d9e5f0';

  const probeCanvas = document.createElement('canvas');
  const probeCtx = probeCanvas.getContext('2d');
  const padX = 12;
  const measureText = (text, cell) => {
    if (cell.bounds) return cell.bounds.width - padX * 2;
    probeCtx.font = `${cell.bold ? 700 : 500} ${cell.fontSize || 12}px ${DEFAULT_FONT_FAMILY}`;
    return probeCtx.measureText(text).width;
  };

  const layout = computeTableLayout(rows, measureText, {
    padX,
    minColWidth: 50,
    firstColMinWidth: 110,
    headerHeight: 33,
    rowHeight: 30
  });

  const outerPad = 24;
  const headerBlockHeight = title || subtitle ? 56 : 12;
  const legendHeight = legendItems.length ? 28 : 0;
  const footerHeight = 26;
  const contentWidth = Math.max(layout.tableWidth, 620);
  const width = contentWidth + outerPad * 2;
  const height = outerPad * 2 + headerBlockHeight + legendHeight + layout.tableHeight + footerHeight;

  const maxDim = 16000;
  const dpr = Math.min(2, maxDim / Math.max(width, height));

  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);

  // Fundo externo + cartão principal
  ctx.fillStyle = outerBg;
  ctx.fillRect(0, 0, width, height);

  ctx.fillStyle = surfaceBg;
  drawRoundedRect(ctx, 10, 10, width - 20, height - 20, 12);
  ctx.fill();
  ctx.strokeStyle = gridLine;
  ctx.lineWidth = 1;
  ctx.stroke();

  let cursorY = outerPad;

  // Cabeçalho do card
  if (subtitle) {
    ctx.font = `700 10.5px ${DEFAULT_FONT_FAMILY}`;
    ctx.fillStyle = accent;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(String(subtitle).toUpperCase(), outerPad, cursorY);
  }
  if (title) {
    ctx.font = `700 17px ${DEFAULT_FONT_FAMILY}`;
    ctx.fillStyle = textMain;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(String(title), outerPad, cursorY + (subtitle ? 16 : 0));
  }
  if (badge) {
    ctx.font = `600 11px ${DEFAULT_FONT_FAMILY}`;
    const bw = ctx.measureText(badge).width + 20;
    const bx = width - outerPad - bw;
    const by = cursorY + 4;
    ctx.fillStyle = headerBg;
    drawRoundedRect(ctx, bx, by, bw, 24, 12);
    ctx.fill();
    ctx.strokeStyle = gridLine;
    ctx.stroke();
    ctx.fillStyle = textMuted;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(badge, bx + bw / 2, by + 12);
  }

  cursorY += headerBlockHeight;

  // Barra de legenda opcional
  if (legendItems.length) {
    let lx = outerPad;
    ctx.font = `500 11px ${DEFAULT_FONT_FAMILY}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    for (const item of legendItems) {
      ctx.fillStyle = item.color || accent;
      ctx.beginPath();
      ctx.arc(lx + 4, cursorY + 8, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = textMuted;
      ctx.fillText(item.label, lx + 13, cursorY + 8);
      lx += ctx.measureText(item.label).width + 30;
    }
    cursorY += legendHeight;
  }

  // Tabela
  const omitContentSelector = ['.ps-tree-btn', ...omitSelectors.filter(Boolean)].join(',');
  const tableX = outerPad;
  let y = cursorY;
  const colWidths = [...layout.colWidths];
  if (layout.tableWidth < contentWidth && colWidths.length > 0) {
    colWidths[0] += contentWidth - layout.tableWidth;
  }

  for (let rIdx = 0; rIdx < rows.length; rIdx += 1) {
    const row = rows[rIdx];
    const rh = layout.rowHeights[rIdx];
    let x = tableX;
    let colIdx = 0;

    for (const cell of row) {
      const span = Math.max(1, Number(cell.colSpan || 1));
      let cw = 0;
      for (let c = 0; c < span && colIdx + c < colWidths.length; c += 1) {
        cw += colWidths[colIdx + c];
      }

      // Fundo da célula
      ctx.fillStyle = cell.bg || (cell.isHeader ? headerBg : surfaceBg);
      ctx.fillRect(x, y, cw, rh);

      // Borda divisória de grupo à esquerda (ex.: MPP0/1/2 ou Total ano)
      if (cell.borderLeftWidth >= 1.5 && cell.borderLeftColor) {
        ctx.fillStyle = cell.borderLeftColor;
        ctx.fillRect(x, y, Math.min(3, cell.borderLeftWidth), rh);
      }

      // Bordas horizontais / verticais sutis
      ctx.strokeStyle = gridLine;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, y + rh);
      ctx.lineTo(x + cw, y + rh);
      if (cell.isHeader) {
        ctx.moveTo(x + cw, y);
        ctx.lineTo(x + cw, y + rh);
      }
      ctx.stroke();

      if (cell.bounds) {
        drawStyledContents(ctx, cell, x, y + (rh - cell.bounds.height) / 2, omitContentSelector);
      } else {
        ctx.font = `${cell.bold ? 700 : 500} ${cell.fontSize}px ${DEFAULT_FONT_FAMILY}`;
        ctx.fillStyle = cell.color || textMain;
        ctx.textBaseline = 'middle';
        let tx = x + padX;
        if (cell.align === 'center') tx = x + cw / 2;
        if (cell.align === 'right') tx = x + cw - padX;
        ctx.textAlign = cell.align;
        ctx.fillText(cell.text, tx, y + rh / 2, Math.max(10, cw - padX * 2));
      }

      x += cw;
      colIdx += span;
    }
    y += rh;
  }

  // Borda externa da tabela
  ctx.strokeStyle = gridLine;
  ctx.lineWidth = 1;
  ctx.strokeRect(tableX, cursorY, contentWidth, layout.tableHeight);

  // Rodapé discreto
  ctx.font = `500 10px ${DEFAULT_FONT_FAMILY}`;
  ctx.fillStyle = textMuted;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'bottom';
  ctx.fillText(`CTG Brasil · Confiabilidade · ${new Date().toLocaleDateString('pt-BR')}`, width - outerPad, height - 12);

  // Download
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  const url = blob ? URL.createObjectURL(blob) : canvas.toDataURL('image/png');
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  if (blob) {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
