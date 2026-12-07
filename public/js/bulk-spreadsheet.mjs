// Validate every cell before applying a clipboard block to the draft.
export function normalizeBulkSearchText(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();
}

export function buildBulkRowSearchText(row, meta = {}) {
  if (!row) return '';
  const parts = [];

  if (meta.rowNumber !== undefined && meta.rowNumber !== null && meta.rowNumber !== '') {
    const numStr = String(meta.rowNumber);
    parts.push(numStr, `#${numStr}`);
  }

  const ugVal = String(row.ug ?? 'ALL').trim();
  if (meta.ugLabel) parts.push(meta.ugLabel);
  if (ugVal.toUpperCase() === 'ALL') {
    parts.push('ALL', 'Todas as UGs');
  } else if (ugVal) {
    parts.push(`UG${ugVal.padStart(2, '0')}`, `UG${ugVal}`, ugVal);
  }

  const tipoCode = String(row.tipo_codigo || '').trim().toUpperCase();
  parts.push(tipoCode || '—');
  if (meta.tipoLabel) parts.push(meta.tipoLabel);

  const campo = String(row.campo_impacto || 'HDP');
  parts.push(campo);
  if (meta.campoLabel) parts.push(meta.campoLabel);

  if (meta.dataInicioDisplay) parts.push(meta.dataInicioDisplay);
  if (row.data_inicio) parts.push(String(row.data_inicio));

  if (meta.dataFimDisplay) parts.push(meta.dataFimDisplay);
  if (row.data_fim) parts.push(String(row.data_fim));

  const cls = String(row.classificacao || 'GUM');
  parts.push(cls);
  if (meta.classificacaoLabel) parts.push(meta.classificacaoLabel);

  const hasBrutas = row.horas_brutas !== '' && row.horas_brutas !== null && row.horas_brutas !== undefined;
  if (hasBrutas) {
    if (meta.horasBrutasDisplay) parts.push(meta.horasBrutasDisplay);
    const rawBrutas = String(row.horas_brutas);
    parts.push(rawBrutas, rawBrutas.replace('.', ','));
  } else {
    parts.push('Auto');
    if (meta.horasBrutasDisplay) parts.push(meta.horasBrutasDisplay);
  }

  if (meta.expurgoDisplay) parts.push(meta.expurgoDisplay);
  const rawExpurgo = String(row.expurgo_horas ?? 0);
  parts.push(rawExpurgo, rawExpurgo.replace('.', ','));

  parts.push(row.retorno_diario ? 'Sim' : 'Não');

  if (row.descricao) parts.push(String(row.descricao));

  if (meta.liquidoDisplay) parts.push(meta.liquidoDisplay);
  if (meta.liquidoRaw !== undefined && meta.liquidoRaw !== null && meta.liquidoRaw !== '') {
    const rawLiq = String(meta.liquidoRaw);
    parts.push(rawLiq, rawLiq.replace('.', ','));
  }
  if (meta.liquidoError) parts.push(meta.liquidoError);

  return normalizeBulkSearchText(parts.join(' '));
}

export function prepareBulkSearchTerms(query) {
  const normalizedQuery = normalizeBulkSearchText(query);
  return normalizedQuery ? normalizedQuery.split(/\s+/) : [];
}

export function matchesBulkSearch(haystack, query) {
  const terms = Array.isArray(query) ? query : prepareBulkSearchTerms(query);
  if (!terms.length) return true;
  const hay = String(haystack || '');
  for (let i = 0; i < terms.length; i += 1) {
    if (!hay.includes(terms[i])) return false;
  }
  return true;
}

export function parseClipboard(text) {
  const source = String(text).replace(/\r\n?/g, '\n');
  const rows = [];
  let row = [], value = '', quoted = false;
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '"' && (quoted || value === '')) {
      if (quoted && source[i + 1] === '"') { value += '"'; i += 1; }
      else quoted = !quoted;
    } else if (!quoted && (ch === '\t' || ch === '\n')) {
      row.push(value); value = '';
      if (ch === '\n') { rows.push(row); row = []; }
    } else value += ch;
  }
  if (quoted) throw new Error('O bloco copiado contém aspas não fechadas.');
  if (value !== '' || row.length || !rows.length) { row.push(value); rows.push(row); }
  if (rows.some((r) => r.length !== rows[0].length)) throw new Error('Todas as linhas do bloco devem ter o mesmo número de colunas.');
  return rows;
}

export function serializeClipboard(matrix) {
  return matrix.map((row) => row.map((value) => {
    const text = String(value ?? '');
    return /[\t\n\r"]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
  }).join('\t')).join('\r\n');
}

export function createMaintenanceColumns({ ugs, types, classifications }) {
  const normalized = (value) => String(value).trim().toUpperCase();
  const choice = (options) => {
    const map = new Map();
    for (const [code, label] of options) {
      const nc = normalized(code);
      const nl = normalized(label);
      if (!map.has(nc)) map.set(nc, code);
      if (!map.has(nl)) map.set(nl, code);
    }
    return (raw) => {
      const value = normalized(raw);
      if (!map.has(value)) throw new Error('Valor não encontrado nas opções desta coluna.');
      return map.get(value);
    };
  };
  const ugByNum = new Map(ugs.map((g) => [Number(g.ug), String(g.ug)]));
  const date = (raw) => {
    let value = String(raw).trim();
    if (!value) return '';
    const br = value.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
    if (br) value = br[3] + '-' + br[2].padStart(2, '0') + '-' + br[1].padStart(2, '0');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      throw new Error('Use uma data válida em DD/MM/AAAA ou AAAA-MM-DD.');
    }
    const y = Number(value.slice(0, 4));
    const m = Number(value.slice(5, 7));
    const d = Number(value.slice(8, 10));
    const maxD = m === 2
      ? ((y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0)) ? 29 : 28)
      : ([0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m] || 0);
    if (m < 1 || m > 12 || d < 1 || d > maxD) {
      throw new Error('Use uma data válida em DD/MM/AAAA ou AAAA-MM-DD.');
    }
    return value;
  };
  const hours = (empty) => (raw) => {
    const value = String(raw).trim().replace(/\s/g, '');
    if (!value || (empty === '' && /^auto$/i.test(value))) return empty;
    if (!/^(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d+)?$/.test(value) && !/^\d+(?:\.\d+)?$/.test(value)) {
      throw new Error('Informe horas com um número positivo ou zero.');
    }
    const number = Number(value.includes(',') ? value.replace(/\./g, '').replace(',', '.') : value);
    if (!Number.isFinite(number) || number < 0) throw new Error('Informe horas com um número positivo ou zero.');
    return number;
  };
  return [
    { key: 'ug', label: 'UG', parse: (raw) => {
      const value = normalized(raw);
      if (/^(ALL|TODAS?(?: AS)?(?: UGS?)?)$/.test(value)) return 'ALL';
      const match = value.match(/^(?:UG\s*)?0*(\d+)(?:\s*\(.*\))?$/);
      const ug = match && ugByNum.get(Number(match[1]));
      if (!ug) throw new Error('UG não encontrada nesta usina.');
      return ug;
    } },
    { key: 'tipo_codigo', label: 'Tipo', parse: choice([['', '—'], ...types.map((t) => [t.code, t.label])]) },
    { key: 'campo_impacto', label: 'Parâmetro ONS', parse: choice([['HDP', 'HDP — Prog.'], ['HDF', 'HDF — Forçada'], ['HEDP', 'HEDP — Restr. P'], ['HEDF', 'HEDF — Restr. F']]) },
    { key: 'data_inicio', label: 'Data inicial', parse: date },
    { key: 'data_fim', label: 'Data final', parse: date },
    { key: 'classificacao', label: 'Classificação ONS', parse: choice(classifications.map((c) => [c.codigo, c.codigo + ' — ' + c.nome])) },
    { key: 'horas_brutas', label: 'Horas brutas', parse: hours('') },
    { key: 'expurgo_horas', label: 'Expurgo', parse: hours(0) },
    { key: 'retorno_diario', label: 'Retorno 12h', parse: (raw) => {
      if (/^(sim|s|true|1|12h|x)$/i.test(String(raw).trim())) return true;
      if (/^(não|nao|n|false|0|)$/i.test(String(raw).trim())) return false;
      throw new Error('Use Sim ou Não.');
    }, format: (value) => value ? 'Sim' : 'Não' },
    { key: 'descricao', label: 'Descrição', parse: (raw) => {
      if (String(raw).length > 200) throw new Error('Use no máximo 200 caracteres.');
      return String(raw);
    } }
  ];
}

export function planChanges(rows, columns, range, matrix) {
  const single = matrix.length === 1 && matrix[0].length === 1;
  const height = single ? range.bottom - range.top + 1 : matrix.length;
  const width = single ? range.right - range.left + 1 : matrix[0].length;
  if (range.top + height > rows.length || range.left + width > columns.length) {
    throw new Error('O bloco ultrapassa a tabela. Adicione linhas ou escolha outra célula inicial.');
  }
  if (!single && (range.bottom > range.top || range.right > range.left)
      && (height !== range.bottom - range.top + 1 || width !== range.right - range.left + 1)) {
    throw new Error('Selecione a célula inicial ou um intervalo do mesmo tamanho do bloco copiado.');
  }
  const changes = [];
  for (let r = 0; r < height; r += 1) {
    for (let c = 0; c < width; c += 1) {
      const row = rows[range.top + r], column = columns[range.left + c];
      let value;
      try { value = column.parse(single ? matrix[0][0] : matrix[r][c]); }
      catch (err) { throw new Error('Linha ' + (range.top + r + 1) + ', ' + column.label + ': ' + err.message); }
      if (String(row[column.key] ?? '') !== String(value ?? '')) changes.push({ row, key: column.key, before: row[column.key], after: value });
    }
  }
  const editedKeys = new Set(columns.slice(range.left, range.left + width).map((column) => column.key));
  return { changes, editedKeys, range: { ...range, bottom: range.top + height - 1, right: range.left + width - 1 } };
}

export class BulkSpreadsheet {
  constructor(table, {
    onCommit,
    onError,
    prepareChanges = (changes) => changes,
    renderRow = null,
    createCellEditor = null,
    updateCellDisplay = null,
    scrollContainer = null,
    rowHeight = 42,
    virtualThreshold = 80,
    overscan = 12
  }) {
    Object.assign(this, {
      table,
      onCommit,
      onError,
      prepareChanges,
      renderRow,
      createCellEditor,
      updateCellDisplay,
      scrollContainer: scrollContainer || table.closest('.sim-bulk-table-wrap'),
      rowHeight,
      virtualThreshold,
      overscan,
      rows: [],
      columns: [],
      anchor: null,
      end: null,
      editing: null,
      undoStack: [],
      redoStack: [],
      renderedRows: new Map(),
      paintedCells: new Set(),
      viewStart: 0,
      viewEnd: -1,
      scrollRaf: 0,
      dragRaf: 0,
      pendingDragPos: null,
      uiEls: {
        status: document.querySelector('#bulk-selection-status'),
        fillSelection: document.querySelector('#btn-bulk-fill-selection'),
        fillDown: document.querySelector('#btn-bulk-fill-down'),
        undo: document.querySelector('#btn-bulk-undo'),
        redo: document.querySelector('#btn-bulk-redo')
      }
    });
    table.setAttribute('role', 'grid');
    table.setAttribute('aria-multiselectable', 'true');
    table.setAttribute('aria-describedby', 'bulk-grid-help');
    table.addEventListener('mousedown', (event) => this.pointerDown(event));
    table.addEventListener('mouseover', (event) => {
      if (!this.dragging) return;
      const cell = event.target.closest('[data-grid-row]');
      if (!cell) return;
      const pos = this.position(cell);
      if (this.end && pos.r === this.end.r && pos.c === this.end.c) return;
      this.pendingDragPos = pos;
      if (!this.dragRaf) {
        this.dragRaf = window.requestAnimationFrame(() => {
          this.dragRaf = 0;
          if (!this.pendingDragPos) return;
          const next = this.pendingDragPos;
          this.pendingDragPos = null;
          this.select(next, true);
        });
      }
    });
    document.addEventListener('mouseup', () => { this.dragging = false; });
    window.addEventListener('blur', () => { this.dragging = false; });
    table.addEventListener('dblclick', (event) => {
      const cell = event.target.closest('[data-grid-row]');
      if (cell) this.startEditing(this.position(cell));
    });
    table.addEventListener('keydown', (event) => this.keyDown(event));
    table.addEventListener('copy', (event) => this.copy(event));
    table.addEventListener('paste', (event) => {
      if (!this.anchor) return;
      const text = event.clipboardData.getData('text/plain');
      if (this.editing && !/[\t\n\r]/.test(text)) return;
      event.preventDefault();
      this.finishEditing();
      this.paste(text);
    });
    table.addEventListener('focusout', (event) => {
      if (this.editing && event.target === this.editing.control) this.finishEditing();
    });
    table.tHead.addEventListener('mousedown', (event) => {
      const header = event.target.closest('th');
      if (!header || !this.rows.length || header.cellIndex > this.columns.length) return;
      event.preventDefault(); this.finishEditing();
      const c = header.cellIndex - 1;
      this.anchor = { r: 0, c: Math.max(0, c) };
      this.end = { r: this.rows.length - 1, c: c < 0 ? this.columns.length - 1 : c };
      this.paint();
      (this.cell(this.anchor) || this.cell({ r: this.viewStart, c: Math.max(0, c) }))?.focus({ preventScroll: true });
    });
    if (this.scrollContainer) {
      this.scrollContainer.addEventListener('scroll', () => {
        if (this.rows.length <= this.virtualThreshold) return;
        if (this.scrollRaf) return;
        this.scrollRaf = window.requestAnimationFrame(() => {
          this.scrollRaf = 0;
          this.renderVirtualWindow(false);
        });
      }, { passive: true });
    }
    document.querySelector('#btn-bulk-fill-selection').addEventListener('click', () => this.fillValue());
    document.querySelector('#bulk-selection-value').addEventListener('keydown', (event) => {
      if (event.key === 'Enter') { event.preventDefault(); this.fillValue(); }
    });
    document.querySelector('#btn-bulk-fill-down').addEventListener('click', () => this.fillDown());
    document.querySelector('#btn-bulk-undo').addEventListener('click', () => this.undo());
    document.querySelector('#btn-bulk-redo').addEventListener('click', () => this.undo(true));
  }

  isVirtualized() {
    return Boolean(this.renderRow && this.scrollContainer && this.rows.length > this.virtualThreshold);
  }

  computeWindowRange() {
    const total = this.rows.length;
    if (!total) return { start: 0, end: -1, first: 0, last: -1 };
    if (!this.isVirtualized()) return { start: 0, end: total - 1, first: 0, last: total - 1 };
    const scrollTop = Math.max(0, this.scrollContainer.scrollTop || 0);
    const viewportH = this.scrollContainer.clientHeight || 520;
    const headerH = this.table.tHead?.offsetHeight || 38;
    const visibleTop = Math.max(0, scrollTop - headerH);
    const first = Math.floor(visibleTop / this.rowHeight);
    const visibleCount = Math.max(12, Math.ceil(viewportH / this.rowHeight));
    const last = Math.min(total - 1, first + visibleCount);
    const start = Math.max(0, first - this.overscan);
    const end = Math.min(total - 1, last + this.overscan);
    return { start, end, first, last };
  }

  renderVirtualWindow(force = false) {
    if (!this.renderRow) return;
    const tbody = this.table.tBodies[0];
    if (!tbody) return;
    const total = this.rows.length;
    if (!total) {
      this.renderedRows.clear();
      this.paintedCells.clear();
      this.viewStart = 0;
      this.viewEnd = -1;
      return;
    }
    const { start, end, first, last } = this.computeWindowRange();
    if (!force && this.renderedRows.size) {
      // Histerese de overscan: evita destruir/recriar todo o DOM a cada 1 linha de scroll
      const margin = Math.max(2, Math.floor(this.overscan / 2));
      const topSafe = this.viewStart === 0 || first >= this.viewStart + margin;
      const bottomSafe = this.viewEnd >= total - 1 || last <= this.viewEnd - margin;
      if (topSafe && bottomSafe) return;
    }
    if (this.editing && (this.editing.pos.r < start || this.editing.pos.r > end)) {
      this.finishEditing();
    }
    this.viewStart = start;
    this.viewEnd = end;
    this.renderedRows.clear();
    this.paintedCells.clear();

    const frag = document.createDocumentFragment();
    const colSpan = this.columns.length + 3;
    if (start > 0) {
      const topSpacer = document.createElement('tr');
      topSpacer.className = 'sim-virtual-spacer';
      topSpacer.setAttribute('aria-hidden', 'true');
      const td = document.createElement('td');
      td.colSpan = colSpan;
      td.style.height = `${start * this.rowHeight}px`;
      topSpacer.append(td);
      frag.append(topSpacer);
    }

    for (let r = start; r <= end; r += 1) {
      const tr = this.renderRow(this.rows[r], r, this.columns);
      this.decorateRow(tr, r);
      this.renderedRows.set(r, tr);
      frag.append(tr);
    }

    const trailing = total - 1 - end;
    if (trailing > 0) {
      const bottomSpacer = document.createElement('tr');
      bottomSpacer.className = 'sim-virtual-spacer';
      bottomSpacer.setAttribute('aria-hidden', 'true');
      const td = document.createElement('td');
      td.colSpan = colSpan;
      td.style.height = `${trailing * this.rowHeight}px`;
      bottomSpacer.append(td);
      frag.append(bottomSpacer);
    }

    tbody.replaceChildren(frag);
    this.paint();
  }

  decorateRow(tr, r) {
    const idxCell = tr.cells[0];
    if (idxCell) {
      idxCell.classList.add('bulk-row-selector');
      idxCell.dataset.rowIndex = String(r);
      idxCell.title = 'Selecionar linha';
    }
    for (let c = 0; c < this.columns.length; c += 1) {
      const cell = tr.cells[c + 1];
      if (!cell) continue;
      cell.dataset.gridRow = String(r);
      cell.dataset.gridCol = String(c);
      cell.setAttribute('role', 'gridcell');
      cell.setAttribute('aria-label', this.columns[c].label + ', linha ' + (r + 1));
      cell.tabIndex = -1;
      if (!this.createCellEditor) {
        const ctrl = cell.querySelector('input, select');
        if (ctrl) ctrl.tabIndex = -1;
      }
    }
  }

  ensureRowVisible(r) {
    if (!this.isVirtualized()) return;
    if (r >= this.viewStart && r <= this.viewEnd && this.renderedRows.has(r)) return;
    const container = this.scrollContainer;
    const viewportH = container.clientHeight || 520;
    const targetTop = r * this.rowHeight;
    if (targetTop < container.scrollTop) {
      container.scrollTop = Math.max(0, targetTop - this.rowHeight);
    } else if (targetTop + this.rowHeight > container.scrollTop + viewportH - 44) {
      container.scrollTop = Math.max(0, targetTop - viewportH + this.rowHeight * 3);
    }
    this.renderVirtualWindow(true);
  }

  setRows(rows, columns, { preserveScroll = false } = {}) {
    if (this.editing) this.editing = null;
    this.rows = rows;
    this.columns = columns;
    this.anchor = this.end = null;
    this.undoStack = [];
    this.redoStack = [];
    this.renderedRows.clear();
    this.paintedCells.clear();
    this.viewStart = 0;
    this.viewEnd = -1;

    if (this.renderRow) {
      if (!preserveScroll && this.scrollContainer) this.scrollContainer.scrollTop = 0;
      this.renderVirtualWindow(true);
      if (!rows.length) this.paint();
      return;
    }

    // Legacy fallback when caller pre-populates tbody without renderRow callback
    const bodyRows = this.table.tBodies[0]?.rows || [];
    for (let r = 0; r < bodyRows.length; r += 1) {
      if (!rows[r]) continue;
      const tr = bodyRows[r];
      this.decorateRow(tr, r);
      this.renderedRows.set(r, tr);
    }
    this.viewStart = 0;
    this.viewEnd = rows.length - 1;
    this.paint();
  }

  position(cell) { return { r: Number(cell.dataset.gridRow), c: Number(cell.dataset.gridCol) }; }

  cell(pos) {
    if (!pos) return null;
    const tr = this.renderedRows.get(pos.r);
    if (tr) return tr.cells[pos.c + 1] || null;
    if (!this.renderRow) return this.table.tBodies[0]?.rows[pos.r]?.cells[pos.c + 1] || null;
    return null;
  }

  range() {
    if (!this.anchor) return null;
    return {
      top: Math.min(this.anchor.r, this.end.r),
      bottom: Math.max(this.anchor.r, this.end.r),
      left: Math.min(this.anchor.c, this.end.c),
      right: Math.max(this.anchor.c, this.end.c)
    };
  }

  select(pos, extend = false) {
    if (!extend || !this.anchor) this.anchor = pos;
    this.end = pos;
    this.paint();
  }

  focus() {
    const targetPos = this.end || this.anchor;
    if (!targetPos) return;
    this.ensureRowVisible(targetPos.r);
    this.cell(targetPos)?.focus({ preventScroll: true });
  }

  paint() {
    const nextPainted = new Set();
    const range = this.range();
    let activeCell = null;
    let tabTarget = null;

    if (range && this.renderedRows.size) {
      const rStart = Math.max(range.top, this.viewStart);
      const rEnd = Math.min(range.bottom, this.viewEnd);
      for (let r = rStart; r <= rEnd; r += 1) {
        const tr = this.renderedRows.get(r);
        if (!tr) continue;
        for (let c = range.left; c <= range.right; c += 1) {
          const cell = tr.cells[c + 1];
          if (!cell) continue;
          nextPainted.add(cell);
          if (!this.paintedCells.has(cell)) {
            cell.classList.add('is-selected');
            cell.setAttribute('aria-selected', 'true');
          }
          if (this.anchor && r === this.anchor.r && c === this.anchor.c) {
            activeCell = cell;
          }
          if (this.end && r === this.end.r && c === this.end.c) {
            tabTarget = cell;
          }
        }
      }
      if (!tabTarget && this.anchor) tabTarget = this.cell(this.anchor);
      if (!tabTarget && rStart <= rEnd) tabTarget = this.renderedRows.get(rStart)?.cells[range.left + 1] || null;
      if (tabTarget) nextPainted.add(tabTarget);
    } else if (!this.anchor) {
      const firstTr = this.renderedRows.get(this.viewStart);
      const firstCell = firstTr?.cells[1];
      if (firstCell) {
        tabTarget = firstCell;
        nextPainted.add(firstCell);
      }
    }

    for (const prevCell of this.paintedCells) {
      if (!nextPainted.has(prevCell)) {
        prevCell.classList.remove('is-selected', 'is-active');
        prevCell.setAttribute('aria-selected', 'false');
        prevCell.tabIndex = -1;
      } else {
        if (prevCell !== activeCell && prevCell.classList.contains('is-active')) {
          prevCell.classList.remove('is-active');
        }
        if (prevCell !== tabTarget && prevCell.tabIndex !== -1) {
          prevCell.tabIndex = -1;
        }
      }
    }
    if (activeCell && !activeCell.classList.contains('is-active')) {
      activeCell.classList.add('is-active');
    }
    if (tabTarget && tabTarget.tabIndex !== 0) {
      tabTarget.tabIndex = 0;
    }
    this.paintedCells = nextPainted;

    const count = range ? (range.bottom - range.top + 1) * (range.right - range.left + 1) : 0;
    const statusEl = this.uiEls?.status || document.querySelector('#bulk-selection-status');
    if (statusEl) {
      const nextText = count ? count + ' célula(s) selecionada(s)' : 'Selecione células para editar em massa';
      if (statusEl.textContent !== nextText) statusEl.textContent = nextText;
    }
    const fillBtn = this.uiEls?.fillSelection || document.querySelector('#btn-bulk-fill-selection');
    if (fillBtn) fillBtn.disabled = !count;
    const fillDownBtn = this.uiEls?.fillDown || document.querySelector('#btn-bulk-fill-down');
    if (fillDownBtn) fillDownBtn.disabled = !count;
    const undoBtn = this.uiEls?.undo || document.querySelector('#btn-bulk-undo');
    if (undoBtn) undoBtn.disabled = !this.undoStack.length;
    const redoBtn = this.uiEls?.redo || document.querySelector('#btn-bulk-redo');
    if (redoBtn) redoBtn.disabled = !this.redoStack.length;
  }

  pointerDown(event) {
    if (event.button !== 0 || event.target.closest('button')) return;
    const cell = event.target.closest('[data-grid-row]');
    if (cell) {
      if (this.editing?.cell === cell && !event.shiftKey) return;
      event.preventDefault(); this.finishEditing();
      this.select(this.position(cell), event.shiftKey); this.dragging = true; this.focus();
    } else {
      const indexCell = event.target.closest('.bulk-row-selector');
      if (!indexCell) return;
      event.preventDefault(); this.finishEditing();
      const r = indexCell.dataset.rowIndex !== undefined
        ? Number(indexCell.dataset.rowIndex)
        : indexCell.parentElement.sectionRowIndex;
      this.anchor = { r, c: 0 }; this.end = { r, c: this.columns.length - 1 };
      this.paint(); this.focus();
    }
  }

  startEditing(pos, text) {
    this.finishEditing();
    this.ensureRowVisible(pos.r);
    const cell = this.cell(pos);
    const row = this.rows[pos.r];
    const col = this.columns[pos.c];
    if (!cell || !row || !col) return;

    if (this.createCellEditor) {
      if (col.key === 'retorno_diario') {
        const before = Boolean(row.retorno_diario);
        const after = !before;
        this.commit([{ row, key: col.key, before, after }], new Set([col.key]));
        this.focus();
        return;
      }
      const control = this.createCellEditor(col, row, pos.r);
      this.editing = { cell, control, pos, col, before: { ...row }, dynamic: true };
      cell.replaceChildren(control);
      cell.classList.add('is-editing');
      control.focus();
      if (text !== undefined && control.tagName === 'INPUT' && !['checkbox', 'date'].includes(control.type)) {
        control.value = text;
        control.dispatchEvent(new Event('input', { bubbles: true }));
      } else if (control.type === 'text' || control.type === 'number') {
        control.select();
      }
      return;
    }

    const control = cell.querySelector('input, select');
    if (!control) return;
    this.editing = { cell, control, pos, col, before: { ...row }, dynamic: false };
    cell.classList.add('is-editing');
    control.focus();
    if (control.type === 'checkbox') {
      control.checked = !control.checked;
      this.finishEditing(); this.focus();
      return;
    }
    if (text !== undefined && control.tagName === 'INPUT' && !['checkbox', 'date'].includes(control.type)) {
      control.value = text; control.dispatchEvent(new Event('input', { bubbles: true }));
    } else if (control.type === 'text' || control.type === 'number') control.select();
  }

  finishEditing(cancel = false) {
    if (!this.editing) return;
    const { cell, control, pos, col, before, dynamic } = this.editing;
    this.editing = null;
    const row = this.rows[pos.r];
    let hasChanges = false;
    if (cancel) {
      Object.assign(row, before);
    } else {
      control.dispatchEvent(new Event('change', { bubbles: true }));
      let changes = this.columns.filter((column) => row[column.key] !== before[column.key]).map((column) => ({
        row, key: column.key, before: before[column.key], after: row[column.key], placeholder: before._isDefaultPlaceholder
      }));
      if (this.prepareChanges) changes = this.prepareChanges(changes, new Set([col.key]));
      if (changes.length) {
        changes.forEach((change) => {
          change.placeholder = before._isDefaultPlaceholder;
          change.row[change.key] = change.after;
        });
        row._isDefaultPlaceholder = false;
        this.undoStack.push(changes);
        this.redoStack = [];
        if (this.undoStack.length > 100) this.undoStack.shift();
        hasChanges = true;
      }
    }
    cell.classList.remove('is-editing');
    if (dynamic && this.updateCellDisplay) {
      this.updateCellDisplay(cell, col, row);
    }
    const changedRows = new Set([row]);
    this.sync(changedRows);
    if (hasChanges || cancel) {
      this.onCommit(changedRows);
    }
    this.paint();
  }

  sync(changedRows = null) {
    for (const [r, tr] of this.renderedRows.entries()) {
      const row = this.rows[r];
      if (!row) continue;
      if (changedRows && !changedRows.has(row)) continue;
      for (let c = 0; c < this.columns.length; c += 1) {
        const cell = tr.cells[c + 1];
        if (!cell) continue;
        if (this.editing && this.editing.cell === cell) continue;
        if (this.updateCellDisplay) {
          this.updateCellDisplay(cell, this.columns[c], row);
        } else {
          const control = cell.querySelector('input, select');
          if (!control) continue;
          if (control.type === 'checkbox') control.checked = Boolean(row[this.columns[c].key]);
          else {
            const value = String(row[this.columns[c].key] ?? '');
            if (control.tagName === 'SELECT' && !Array.from(control.options).some((o) => o.value === value)) control.add(new Option(value, value));
            control.value = value;
          }
        }
      }
    }
  }

  commit(changes, editedKeys = new Set(changes.map((change) => change.key))) {
    if (this.prepareChanges) changes = this.prepareChanges(changes, editedKeys);
    if (!changes.length) return;
    const changedRows = new Set();
    changes.forEach((change) => {
      change.placeholder = change.row._isDefaultPlaceholder;
      change.row[change.key] = change.after;
      change.row._isDefaultPlaceholder = false;
      changedRows.add(change.row);
    });
    this.undoStack.push(changes); this.redoStack = [];
    if (this.undoStack.length > 100) this.undoStack.shift();
    this.sync(changedRows); this.onCommit(changedRows); this.paint();
  }

  paste(text) {
    if (!this.anchor) return;
    try {
      const plan = planChanges(this.rows, this.columns, this.range(), parseClipboard(text));
      this.commit(plan.changes, plan.editedKeys);
      this.anchor = { r: plan.range.top, c: plan.range.left };
      this.end = { r: plan.range.bottom, c: plan.range.right };
      this.paint(); this.focus();
    } catch (err) { this.onError(err.message); }
  }

  fillValue() {
    // The toolbar is one literal value, even if it includes a tab or a newline.
    this.paste(serializeClipboard([[document.querySelector('#bulk-selection-value').value]]));
  }

  fillDown() {
    const range = this.range();
    if (!range || range.bottom === range.top) return;
    const changes = [];
    for (let r = range.top + 1; r <= range.bottom; r += 1) {
      for (let c = range.left; c <= range.right; c += 1) {
        const key = this.columns[c].key;
        const after = this.rows[range.top][key];
        if (String(this.rows[r][key] ?? '') !== String(after ?? '')) {
          changes.push({ row: this.rows[r], key, before: this.rows[r][key], after });
        }
      }
    }
    this.commit(changes, new Set(this.columns.slice(range.left, range.right + 1).map((column) => column.key))); this.focus();
  }

  undo(redo = false) {
    this.finishEditing();
    const from = redo ? this.redoStack : this.undoStack, to = redo ? this.undoStack : this.redoStack;
    const changes = from.pop();
    if (!changes) return;
    const changedRows = new Set();
    (redo ? changes : [...changes].reverse()).forEach((change) => {
      change.row[change.key] = redo ? change.after : change.before;
      change.row._isDefaultPlaceholder = redo ? false : change.placeholder;
      changedRows.add(change.row);
    });
    to.push(changes); this.sync(changedRows); this.onCommit(changedRows); this.paint(); this.focus();
  }

  copy(event) {
    if (!this.anchor || this.editing) return;
    const range = this.range(), matrix = [];
    for (let r = range.top; r <= range.bottom; r += 1) {
      matrix.push(this.columns.slice(range.left, range.right + 1).map((col) => col.format ? col.format(this.rows[r][col.key]) : this.rows[r][col.key]));
    }
    event.clipboardData.setData('text/plain', serializeClipboard(matrix)); event.preventDefault();
  }

  keyDown(event) {
    if (event.target.closest('button')) return;
    if (!this.anchor) {
      const cell = event.target.closest('[data-grid-row]');
      if (!cell) return;
      this.select(this.position(cell));
    }
    const mod = event.ctrlKey || event.metaKey;
    if (this.editing) {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); this.finishEditing(true); this.focus(); }
      else if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault(); this.finishEditing();
        if (mod && event.key === 'Enter') this.fillActive();
        else this.move(event.key === 'Tab' ? (event.shiftKey ? -1 : 1) : 0, event.key === 'Enter' ? (event.shiftKey ? -1 : 1) : 0, false, event.key === 'Tab');
      }
      return;
    }
    if (mod && ['c', 'v'].includes(event.key.toLowerCase())) return;
    if (mod && event.key.toLowerCase() === 'a') {
      event.preventDefault(); this.anchor = { r: 0, c: 0 }; this.end = { r: this.rows.length - 1, c: this.columns.length - 1 }; this.paint();
    } else if (mod && ['z', 'y'].includes(event.key.toLowerCase())) {
      event.preventDefault(); this.undo(event.key.toLowerCase() === 'y' || event.shiftKey);
    } else if (mod && event.key.toLowerCase() === 'd') { event.preventDefault(); this.fillDown(); }
    else if (mod && event.key === 'Enter') { event.preventDefault(); this.fillActive(); }
    else if (event.key.startsWith('Arrow')) {
      event.preventDefault();
      this.move(event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0, event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0, event.shiftKey);
    } else if (event.key === 'PageDown' || event.key === 'PageUp') {
      event.preventDefault();
      const pageRows = Math.max(5, Math.floor((this.scrollContainer?.clientHeight || 420) / this.rowHeight) - 1);
      this.move(0, event.key === 'PageDown' ? pageRows : -pageRows, event.shiftKey);
    } else if (event.key === 'Tab') {
      const atStart = this.end.r === 0 && this.end.c === 0;
      const atEnd = this.end.r === this.rows.length - 1 && this.end.c === this.columns.length - 1;
      if ((event.shiftKey && atStart) || (!event.shiftKey && atEnd)) return;
      event.preventDefault(); this.move(event.shiftKey ? -1 : 1, 0, false, true);
    } else if (event.key === 'Enter' || event.key === 'F2') { event.preventDefault(); this.startEditing(this.anchor); }
    else if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); this.paste(''); }
    else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); this.select(this.anchor); }
    else if (!mod && !event.altKey && event.key.length === 1) { event.preventDefault(); this.startEditing(this.anchor, event.key); }
  }

  fillActive() {
    const col = this.columns[this.anchor.c], value = this.rows[this.anchor.r][col.key];
    this.paste(serializeClipboard([[col.format ? col.format(value) : value]]));
  }

  move(dc, dr, extend = false, wrap = false) {
    let r = this.end.r + dr, c = this.end.c + dc;
    if (wrap && c >= this.columns.length) { c = 0; r += 1; }
    if (wrap && c < 0) { c = this.columns.length - 1; r -= 1; }
    r = Math.max(0, Math.min(this.rows.length - 1, r));
    c = Math.max(0, Math.min(this.columns.length - 1, c));
    this.ensureRowVisible(r);
    this.select({ r, c }, extend);
    this.focus();
    this.cell(this.end)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
}
