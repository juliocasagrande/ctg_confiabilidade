// Runs the real modal and editors against local fixtures; no login, API or database.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { spawn } = require('node:child_process');
const chrome = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const root = path.resolve(__dirname, '../public');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'fid-grid-chrome-'));
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let browser, socket, server;
(async () => {
  if (!fs.existsSync(chrome)) throw new Error('Defina CHROME_PATH para executar a verificação no Chrome.');
  server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    let body, type;
    if (url.pathname === '/') {
      body = fs.readFileSync(path.join(root, 'fid-simulator.html'), 'utf8')
        .replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '')
        .replace(/<link[^>]*href="https:[^>]*>/g, '')
        .replace('</body>', '<script type="module" src="/__grid_test.js"></script></body>');
      type = 'text/html';
    } else if (url.pathname === '/__grid_test.js') {
      body = fs.readFileSync(path.join(root, 'js/fid-simulator.js'), 'utf8')
        .replace(/^import \{ (?:getJson|initializeAuthenticatedPage[^}]*|replaceLocalIcons|openMppSchedulerModal) \} from '[^']+';\r?\n/gm, '')
        .replace(/\ninit\(\);\s*$/, '');
      // These hooks exist only in the test server response.
      body += '\nconst canAccess = () => true;\nrecalculateAndRender = () => renderEventsTable({ force: true });\nbindEvents();\nwindow.gridTest = { state, renderEventsTable, loadScenarioIntoState, buildCurrentScenarioPayload, getMemoizedStaticProjections, renderCharts, renderKpis, bulkState, openBulkEventsModal, renderBulkTable, getBulkRows, get grid() { return bulkSpreadsheet; } };';
      body = body.replaceAll("from './", "from '/js/");
      type = 'text/javascript';
    } else {
      const target = path.resolve(root, '.' + decodeURIComponent(url.pathname));
      if (!target.startsWith(root + path.sep) || !fs.existsSync(target) || !fs.statSync(target).isFile()) { res.writeHead(404).end(); return; }
      body = fs.readFileSync(target);
      type = /\.(?:js|mjs)$/.test(target) ? 'text/javascript' : /\.css$/.test(target) ? 'text/css' : 'application/octet-stream';
    }
    res.writeHead(200, { 'Content-Type': type + '; charset=utf-8' }); res.end(body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  browser = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-gpu', 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  const portFile = path.join(profile, 'DevToolsActivePort');
  for (let i = 0; !fs.existsSync(portFile) && i < 100; i += 1) await delay(100);
  const debugPort = fs.readFileSync(portFile, 'utf8').split('\n')[0];
  const page = await (await fetch('http://127.0.0.1:' + debugPort + '/json/new?http://127.0.0.1:' + server.address().port + '/', { method: 'PUT' })).json();
  socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  let id = 0;
  const pending = new Map();
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    const job = pending.get(message.id);
    if (job) { pending.delete(message.id); message.error ? job.reject(message.error) : job.resolve(message.result); }
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const seq = ++id; pending.set(seq, { resolve, reject }); socket.send(JSON.stringify({ id: seq, method, params }));
  });
  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  };
  await send('Emulation.setDeviceMetricsOverride', { width: 1900, height: 1050, deviceScaleFactor: 1, mobile: false });
  let ready = false;
  for (let i = 0; i < 100 && !ready; i += 1) {
    try { ready = await evaluate('Boolean(window.gridTest)'); } catch (error) {
      if (!String(error.message || JSON.stringify(error)).includes('context')) throw error;
    }
    if (!ready) await delay(100);
  }
  assert.ok(ready, 'Modal n?o inicializado');
  const result = await evaluate(`(() => {
    const { state, bulkState, openBulkEventsModal, getBulkRows } = gridTest;
    state.ceg = 'TEST'; state.dados = {
      mes_base: '2026-11',
      usinas: [{ cod_ceg: 'TEST', usina: 'Ilha Solteira', sigla: 'ILS', polo: 'Polo Ilha Solteira', id_referencia: 0.9476 }],
      ugs: [1, 2, 3].map((ug) => ({ cod_ceg: 'TEST', ug, potencia_mw: 170 })),
      tipos_manutencao: [{ code: 'MPP1', name: 'Preventiva' }],
      classificacoes_ons: [{ codigo: 'GUM', nome: 'Responsabilidade', aplica_uhe: true }, { codigo: 'GIM', nome: 'Modernização', aplica_uhe: true }]
    };
    state.eventosSimulados = [1, 2, 3].map((ug) => ({
      _uid: 'event-' + ug, cod_ceg: 'TEST', ug: String(ug), tipo_codigo: 'MPP1', campo_impacto: 'HDP',
      data_inicio: '2026-12-01', data_fim: '2026-12-02', classificacao: 'GUM',
      horas_brutas: 48, expurgo_horas: 0, retorno_diario: ug === 3, descricao: 'Linha ' + ug
    }));
    openBulkEventsModal();
    const grid = gridTest.grid, results = [];
    const check = (name, condition) => { if (!condition) throw new Error(name); results.push(name); };
    const cell = (r, c) => grid.cell({ r, c });
    const mouse = (el, type, extra = {}) => el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, ...extra }));
    const key = (el, key, extra = {}) => el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key, ...extra }));
    const select = (r, c, endR = r, endC = c) => {
      mouse(cell(r, c), 'mousedown'); mouse(document, 'mouseup');
      if (r !== endR || c !== endC) { mouse(cell(endR, endC), 'mousedown', { shiftKey: true }); mouse(document, 'mouseup'); }
    };
    const paste = (text) => {
      const data = new DataTransfer(); data.setData('text/plain', text);
      cell(grid.end.r, grid.end.c).dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }));
    };
    const rows = getBulkRows();
    check('Modal opened with existing calculated rows', document.querySelector('#modal-bulk-events').open && rows.length === 3);
    mouse(cell(0, 7), 'mousedown'); mouse(cell(2, 7), 'mouseover'); mouse(document, 'mouseup');
    check('Drag selects three cells', document.querySelectorAll('td.is-selected').length === 3);
    document.querySelector('#bulk-selection-value').value = '1,12345';
    document.querySelector('#btn-bulk-fill-selection').click();
    check('Toolbar fills selected cells with five decimals', rows.every((r) => r.expurgo_horas === 1.12345));
    check('Impact recalculates', cell(0, 7).parentElement.querySelector('.bulk-impact-cell').textContent.includes('46,87655'));
    check('Scenario is unchanged until Apply', state.eventosSimulados.every((r) => r.expurgo_horas === 0));
    key(cell(2, 7), 'z', { ctrlKey: true });
    check('Ctrl+Z undoes the entire fill', rows.every((r) => r.expurgo_horas === 0));
    key(cell(2, 7), 'y', { ctrlKey: true });
    check('Ctrl+Y redoes the entire fill', rows.every((r) => r.expurgo_horas === 1.12345));
    const editDate = (r, c, value, cancel = false) => {
      select(r, c); key(cell(r, c), 'F2');
      const input = cell(r, c).querySelector('input');
      input.value = value; input.dispatchEvent(new Event('change', { bubbles: true }));
      key(input, cancel ? 'Escape' : 'Enter');
    };
    editDate(0, 4, '2026-12-04');
    check('Changing the final date replaces saved hours and refreshes gross, net and totals',
      rows[0].horas_brutas === 96 && cell(0, 6).textContent === '96'
      && cell(0, 6).parentElement.querySelector('.bulk-impact-cell').textContent.includes('94,87655')
      && document.querySelector('#bulk-summary').textContent.includes('Bruto: 192 h'));
    grid.undo();
    check('Undo restores the final date and original hours together', rows[0].data_fim === '2026-12-02' && rows[0].horas_brutas === '48');
    grid.undo(true);
    check('Redo restores the final date and recalculated hours together', rows[0].data_fim === '2026-12-04' && rows[0].horas_brutas === 96);
    grid.undo();
    editDate(0, 3, '2026-12-02');
    check('Changing the initial date recalculates inclusive single-day hours', rows[0].horas_brutas === 24);
    grid.undo();
    editDate(0, 3, '2026-12-05', true);
    check('Cancel restores dates and saved hours', rows[0].data_inicio === '2026-12-01' && rows[0].data_fim === '2026-12-02' && rows[0].horas_brutas === '48');
    editDate(0, 3, '2026-12-05');
    check('Moving the start past the end adjusts the end and hours together', rows[0].data_fim === '2026-12-05' && rows[0].horas_brutas === 24);
    grid.undo();
    check('Undo restores both dates after automatic end adjustment', rows[0].data_inicio === '2026-12-01' && rows[0].data_fim === '2026-12-02' && rows[0].horas_brutas === '48');
    editDate(2, 4, '2026-12-03');
    check('Date recalculation respects daily 12-hour return', rows[2].horas_brutas === 36);
    grid.undo();
    select(2, 3); paste('28/02/2028\\t01/03/2028');
    check('Inclusive duration includes leap day', rows[2].horas_brutas === 36);
    grid.undo();
    editDate(0, 4, '');
    check('Clearing a date clears stale gross hours and shows validation', rows[0].horas_brutas === '' && cell(0, 4).parentElement.classList.contains('is-invalid'));
    grid.undo();

    select(0, 3);
    paste('03/12/2026\\t06/12/2026\\n05/12/2026\\t07/12/2026'.replaceAll('\\t', '\\t').replaceAll('\\n', '\\n'));
    check('Excel rectangular paste updates dates', rows[0].data_inicio === '2026-12-03' && rows[1].data_fim === '2026-12-07');
    check('Rectangular date paste recalculates each row from its final date range', rows[0].horas_brutas === 96 && rows[1].horas_brutas === 72);
    grid.undo();
    check('Undo date paste restores dates and saved hours for every row', rows.every((r) => r.data_inicio === '2026-12-01' && r.horas_brutas === '48'));
    grid.undo(true);
    select(0, 3, 1, 3); grid.fillDown();
    check('Copying a date down recalculates destination hours', rows[1].data_inicio === '2026-12-03' && rows[1].horas_brutas === 120);
    grid.undo();
    select(0, 4, 1, 4);
    document.querySelector('#bulk-selection-value').value = '08/12/2026';
    document.querySelector('#btn-bulk-fill-selection').click();
    check('Mass date fill recalculates hours for all selected rows', rows[0].horas_brutas === 144 && rows[1].horas_brutas === 96);
    grid.undo();
    select(0, 3); paste('03/12/2026\\t07/12/2026\\tGUM\\t96');
    check('Explicit hours pasted with dates are preserved even when unchanged', rows[0].data_fim === '2026-12-07' && rows[0].horas_brutas === 96);
    grid.undo();
    const dates = JSON.stringify(rows.map((r) => [r.data_inicio, r.data_fim]));
    select(0, 3);
    paste('07/12/2026\\t08/12/2026\\n09/12/2026\\t31/02/2026');
    check('Invalid paste is atomic with visible error', dates === JSON.stringify(rows.map((r) => [r.data_inicio, r.data_fim])) && document.querySelector('#bulk-feedback').textContent.includes('Nenhuma célula'));
    select(0, 9, 2, 9);
    key(cell(2, 9), 'F2');
    const editor = cell(0, 9).querySelector('input');
    editor.value = 'Todas alteradas'; editor.dispatchEvent(new Event('input', { bubbles: true }));
    key(editor, 'Enter', { ctrlKey: true });
    check('Edit plus Ctrl+Enter fills the active value', rows.every((r) => r.descricao === 'Todas alteradas'));
    select(0, 9); mouse(cell(0, 9), 'dblclick');
    const edit = cell(0, 9).querySelector('input'); edit.value = 'Cancelar'; edit.dispatchEvent(new Event('input', { bubbles: true }));
    key(edit, 'Escape');
    check('Escape restores edit and keeps modal open', rows[0].descricao === 'Todas alteradas' && document.querySelector('#modal-bulk-events').open);
    select(0, 8); key(cell(0, 8), ' ');
    check('Checkbox can be toggled from the grid and recalculates gross hours', rows[0].retorno_diario === true && rows[0].horas_brutas === 48 && cell(0, 6).textContent === '48');
    grid.undo();
    check('Undo checkbox toggle restores return flag and previous hours together', rows[0].retorno_diario === false && rows[0].horas_brutas === 96);
    grid.undo(true);
    check('Redo checkbox toggle restores return flag and recalculated hours together', rows[0].retorno_diario === true && rows[0].horas_brutas === 48);
    select(0, 8); paste('Não');
    check('Pasting retorno_diario recalculates gross hours to 24h/day', rows[0].retorno_diario === false && rows[0].horas_brutas === 96);
    select(0, 8); paste('Sim');
    check('Pasting retorno_diario Sim recalculates gross hours to 12h/day', rows[0].retorno_diario === true && rows[0].horas_brutas === 48);
    select(0, 8, 2, 9);
    const copied = new DataTransfer();
    cell(0, 8).dispatchEvent(new ClipboardEvent('copy', { bubbles: true, cancelable: true, clipboardData: copied }));
    check('Copy contains boolean and description columns', copied.getData('text/plain').startsWith('Sim\\tTodas alteradas'));
    mouse(document.querySelector('#bulk-events-table th:nth-child(8)'), 'mousedown'); mouse(document, 'mouseup');
    check('Column header selects all visible rows', document.querySelectorAll('td.is-selected').length === 3 && grid.range().left === 6);
    const filter = document.querySelector('#bulk-ug-filtro'); filter.value = '2'; filter.dispatchEvent(new Event('change', { bubbles: true }));
    check('Filtering shows the matching row', grid.rows.length === 1 && grid.rows[0] === rows[1]);
    select(0, 9); paste('Somente UG2');
    check('Bulk edit leaves hidden rows unchanged', rows[1].descricao === 'Somente UG2' && rows[0].descricao === 'Todas alteradas' && rows[2].descricao === 'Todas alteradas');
    select(0, 4); paste('08/12/2026');
    check('Filtered date editing recalculates only the visible row', rows[1].horas_brutas === 96 && rows[0].horas_brutas === 48 && rows[2].horas_brutas === '48');
    document.querySelector('#btn-bulk-apply').click();
    check('Apply moves all draft rows into scenario', !document.querySelector('#modal-bulk-events').open && state.eventosSimulados.length === 3 && state.eventosSimulados.find((r) => r.ug === '2').descricao === 'Somente UG2');
    check('Apply persists the recalculated dates and hours', state.eventosSimulados.find((r) => r.ug === '2').data_fim === '2026-12-08' && state.eventosSimulados.find((r) => r.ug === '2').horas_brutas === 96);
    return results;
  })()`);
  assert.ok(result.length >= 17);
  for (const name of result) console.log('PASS ' + name);
  await evaluate('gridTest.openBulkEventsModal()');
  const coordinates = await evaluate(`(() => {
    const cell = gridTest.grid.cell({r:0,c:9});
    cell.scrollIntoView({block:'nearest',inline:'nearest'});
    const rect = cell.getBoundingClientRect();
    return {x:rect.x+rect.width/2,y:rect.y+rect.height/2};
  })()`);
  await send('Input.dispatchMouseEvent', {type:'mousePressed',button:'left',clickCount:1,...coordinates});
  await send('Input.dispatchMouseEvent', {type:'mouseReleased',button:'left',clickCount:1,...coordinates});
  await send('Input.dispatchKeyEvent', {type:'keyDown',key:'ArrowDown',code:'ArrowDown',windowsVirtualKeyCode:40,modifiers:8});
  await send('Input.dispatchKeyEvent', {type:'keyUp',key:'ArrowDown',code:'ArrowDown',windowsVirtualKeyCode:40,modifiers:8});
  assert.equal(await evaluate("document.querySelectorAll('td.is-selected').length"), 2);
  await send('Input.dispatchKeyEvent', {type:'keyDown',key:'F2',code:'F2',windowsVirtualKeyCode:113});
  await send('Input.dispatchKeyEvent', {type:'keyUp',key:'F2',code:'F2',windowsVirtualKeyCode:113});
  await send('Input.insertText', {text:'Edicao pelo teclado'});
  await send('Input.dispatchKeyEvent', {type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,modifiers:2});
  await send('Input.dispatchKeyEvent', {type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,modifiers:2});
  assert.deepEqual(await evaluate('gridTest.getBulkRows().slice(0,2).map(row=>row.descricao)'), ['Edicao pelo teclado','Edicao pelo teclado']);
  console.log('PASS Native mouse, Shift+Arrow, F2, typing and Ctrl+Enter');
  const individualChecks = await evaluate(`(() => {
    document.querySelector('#modal-bulk-events').close();
    const { state, renderEventsTable } = gridTest;
    const checks = [];
    const check = (name, condition) => { if (!condition) throw new Error(name); checks.push(name); };
    const dialog = document.querySelector('#modal-sim-event');
    const form = document.querySelector('#form-sim-event');
    const hours = document.querySelector('#ev-horas-brutas');
    const start = document.querySelector('#ev-inicio');
    const end = document.querySelector('#ev-fim');
    const preview = document.querySelector('#ev-preview');
    const edit = (index = 0) => document.querySelectorAll('#sim-events-body [data-event-action="edit"]')[index].click();
    const change = (input, value, type = 'input') => { input.value = value; input.dispatchEvent(new Event(type, { bubbles: true })); };
    document.querySelector('#ev-ug').replaceChildren(new Option('UG01', '1'), new Option('UG02', '2'));
    document.querySelector('#ev-classificacao').replaceChildren(new Option('GUM', 'GUM'));
    const event = {
      _uid: 'individual-1', cod_ceg: 'TEST', ug: '1', campo_impacto: 'HDF', classificacao: 'GUM',
      data_inicio: '2027-07-30', data_fim: '2027-08-28', horas_brutas: 720,
      expurgo_horas: 0, retorno_diario: false, descricao: 'Drainage maintenance'
    };
    state.eventosSimulados = [event, { ...event, _uid: 'individual-2', ug: '2', data_inicio: '2030-11-01', data_fim: '2030-11-30' }];
    renderEventsTable({ force: true });
    edit();
    check('Main table Edit opens the saved event without changing manual hours', dialog.open && hours.value === '720');
    change(end, '2027-11-26');
    check('Individual final date recalculates gross hours and preview immediately', hours.value === '2880' && preview.textContent.includes('2.880 h'));
    check('Individual edit leaves scenario unchanged until submission', state.eventosSimulados[0].horas_brutas === 720);
    form.requestSubmit();
    check('Saving individual dates updates scenario and the main table', !dialog.open && state.eventosSimulados[0].horas_brutas === 2880 && document.querySelector('#sim-events-body tr').cells[6].textContent === '2.880 h');
    edit(); change(start, '2027-11-01', 'change'); form.requestSubmit();
    check('Individual initial date recalculates and saves inclusive hours', state.eventosSimulados[0].horas_brutas === 624);
    edit(); change(start, '2027-11-26');
    check('Individual equal start and end dates count one full day', hours.value === '24');
    dialog.querySelector('.sim-dialog-footer [data-close-dialog]').click();
    check('Cancelling individual date edits preserves scenario hours and dates', !dialog.open && state.eventosSimulados[0].horas_brutas === 624 && state.eventosSimulados[0].data_inicio === '2027-11-01');
    edit();
    change(document.querySelector('#ev-descricao'), 'Updated description');
    check('Editing unrelated metadata preserves existing hours', hours.value === '624');
    change(hours, '12.345678'); change(document.querySelector('#ev-expurgo'), '0.123456');
    form.requestSubmit();
    check('Manual gross hours and exclusions retain decimal precision', state.eventosSimulados[0].horas_brutas === 12.345678 && document.querySelector('#sim-events-body tr').cells[8].textContent === '12,222222 h');
    edit(); change(end, '2027-10-31');
    check('Inverted individual dates clear stale hours', hours.value === '');
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    check('Invalid individual date edits cannot replace the scenario', dialog.open && state.eventosSimulados[0].horas_brutas === 12.345678);
    change(end, '');
    check('Incomplete individual dates clear stale hours', hours.value === '');
    change(start, '2028-02-28'); change(end, '2028-03-01');
    check('Individual date duration includes leap day', hours.value === '72');
    document.querySelector('#ev-retorno').click();
    check('Individual return setting recalculates twelve hours per day', hours.value === '36');
    form.requestSubmit();
    check('Individual recalculated gross and net hours appear in the main table', state.eventosSimulados[0].horas_brutas === 36 && document.querySelector('#sim-events-body tr').cells[6].textContent === '36 h' && document.querySelector('#sim-events-body tr').cells[8].textContent === '35,876544 h');
    check('Individual edits preserve other maintenance events', state.eventosSimulados[1].horas_brutas === 720 && state.eventosSimulados[1].data_fim === '2030-11-30');
    return checks;
  })()`);
  for (const name of individualChecks) console.log('PASS ' + name);
  const referenceChecks = await evaluate(`(() => {
    document.querySelectorAll('dialog[open]').forEach((dialog) => dialog.close());
    const { state, buildCurrentScenarioPayload, loadScenarioIntoState, getMemoizedStaticProjections, renderCharts, renderKpis } = gridTest;
    const checks = [];
    const check = (name, condition) => { if (!condition) throw new Error(name); checks.push(name); };
    state.idRefPct = 94.761; state.periodosReferencia = []; state.eventosSimulados = [];
    const open = () => document.querySelector('#btn-reference-periods').click();
    const add = (inicio, value) => {
      document.querySelector('#btn-add-reference').click();
      const row = document.querySelector('.sim-reference-row:last-child');
      row.querySelector('input[type="month"]').value = inicio;
      row.querySelector('input[type="number"]').value = value;
      row.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const form = document.querySelector('#form-reference-periods');
    const dialog = document.querySelector('#modal-reference-periods');
    open(); add('2031-01', 97.1234); add('2029-01', 96.4321);
    check('Reference preview sorts periods and closes each at the previous month', document.querySelector('#sim-reference-preview').textContent.includes('12/2028') && document.querySelector('#sim-reference-preview').textContent.includes('12/2030'));
    form.requestSubmit();
    check('Applying periods stores sorted values and updates sidebar', !dialog.open && state.periodosReferencia[0].inicio === '2029-01' && state.periodosReferencia[1].idRefPct === 97.1234 && document.querySelector('#sim-reference-summary').textContent.includes('3'));
    open(); add('2029-01', 99); form.requestSubmit();
    check('Duplicate dates are rejected without modifying the scenario', dialog.open && state.periodosReferencia.length === 2 && document.querySelector('#sim-reference-feedback').textContent.length > 0);
    dialog.querySelector('[data-close-dialog]').click();
    open(); document.querySelector('[data-remove-reference]').click();
    dialog.querySelector('[data-close-dialog]').click();
    check('Cancel discards draft period changes', state.periodosReferencia.length === 2);
    const payload = buildCurrentScenarioPayload('Períodos', '');
    loadScenarioIntoState({ ...payload, id: 42, isOwner: true });
    check('Saving and reopening a scenario preserves dates and four decimal places', JSON.stringify(state.periodosReferencia) === JSON.stringify(payload.config.periodosReferencia) && state.idRefPct === 94.761);
    const data = state.dados;
    state.dados = { ...data, horas: [{ cod_ceg: 'TEST', data: '2026-11-01', ug: 1, potencia_ug_mw: 170 }], mensal: [] };
    state.horizonte = 60; state.incluirPlano = true;
    const first = getMemoizedStaticProjections(state.idRefPct / 100, {}, {});
    const january = first.planProj.resultados.find((row) => row.mes === '2029-01');
    check('Baseline and official plan both use monthly references', january.id_referencia === 96.4321 / 100 && first.baselineProj.resultados.find((row) => row.mes === '2029-01').id_referencia === january.id_referencia);
    state.periodosReferencia = [{ inicio: '2029-01', idRefPct: 99 }];
    const changed = getMemoizedStaticProjections(state.idRefPct / 100, {}, {});
    check('Changing only a period invalidates cached projections', changed !== first && changed.planProj.resultados.find((row) => row.mes === '2029-01').id_referencia === 0.99);
    state.lastProjection = { usina: state.dados.usinas[0], ...changed, simProj: changed.planProj, idRef: state.idRefPct / 100, lastRes: changed.planProj.resultados.at(-1), riskMonths: 0 };
    let chart;
    state.chartFid = { setOption(option) { chart = option; }, resize() {} }; state.metricaSim = 'id';
    renderCharts();
    check('Chart renders an unsmoothed step reference across transitions', chart.series.at(-1).step === 'end' && chart.series.at(-1).data.includes(99) && chart.series.at(-1).data.includes(94.761));
    renderKpis();
    check('Final KPI displays the reference effective at the horizon end', document.querySelector('#kpi-id-delta').textContent.includes('99,000%'));
    state.chartFid = null; state.dados = data;
    open(); document.querySelector('#btn-clear-references').click(); form.requestSubmit();
    check('Removing all periods returns to a constant reference', state.periodosReferencia.length === 0 && document.querySelector('#sim-reference-summary').textContent.includes('Um valor'));
    state.periodosReferencia = payload.config.periodosReferencia;
    loadScenarioIntoState({ ...payload, config: { idRefPct: 94.761 }, id: 43 });
    check('Opening a legacy scenario clears previous periods', state.periodosReferencia.length === 0);
    loadScenarioIntoState({ ...payload, id: 42, isOwner: true });
    document.querySelector('#sim-polo').dispatchEvent(new Event('change', { bubbles: true }));
    check('Filtering the same plant preserves the entire reference schedule', state.periodosReferencia.length === 2 && state.idRefPct === 94.761);
    state.dados = { ...data, usinas: [...data.usinas, { ...data.usinas[0], cod_ceg: 'OTHER', id_referencia: 0.91 }] };
    document.querySelector('#sim-usina').append(new Option('Other plant', 'OTHER'));
    document.querySelector('#sim-usina').value = 'OTHER';
    document.querySelector('#sim-usina').dispatchEvent(new Event('change', { bubbles: true }));
    check('Selecting another plant clears the previous reference schedule', state.periodosReferencia.length === 0 && state.idRefPct === 91);
    state.dados = data;
    loadScenarioIntoState({ ...payload, id: 42, isOwner: true });
    state.cenarioAtivo = null;
    open();
    return checks;
  })()`);
  for (const name of referenceChecks) console.log('PASS ' + name);
  for (const width of [1900, 1000, 390]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 720 });
    const overflow = await evaluate(`(() => {
      const dialog = document.querySelector('#modal-reference-periods');
      return { modal: dialog.scrollWidth > dialog.clientWidth + 1, page: document.documentElement.scrollWidth > innerWidth + 1 };
    })()`);
    assert.deepEqual(overflow, { modal: false, page: false }, 'Reference editor fits at width ' + width);
    console.log('PASS Reference editor fits viewport ' + width);
  }
  await send('Emulation.setDeviceMetricsOverride', { width: 1900, height: 1050, deviceScaleFactor: 1, mobile: false });
  if (process.env.GRID_SCREENSHOT) {
    const shot = await send('Page.captureScreenshot', {format:'png'});
    fs.writeFileSync(process.env.GRID_SCREENSHOT, Buffer.from(shot.data,'base64'));
    await evaluate("document.querySelector('#modal-reference-periods').close()");
    const sidebar = await send('Page.captureScreenshot', {format:'png'});
    fs.writeFileSync(process.env.GRID_SCREENSHOT.replace(/\.png$/, '-sidebar.png'), Buffer.from(sidebar.data,'base64'));
    await evaluate("document.documentElement.dataset.theme = 'dark'; document.querySelector('#btn-reference-periods').click()");
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 850, deviceScaleFactor: 1, mobile: true });
    const mobile = await send('Page.captureScreenshot', {format:'png'});
    fs.writeFileSync(process.env.GRID_SCREENSHOT.replace(/\.png$/, '-mobile.png'), Buffer.from(mobile.data,'base64'));
  }
  console.log((result.length + individualChecks.length + referenceChecks.length + 4) + ' browser checks passed');
})().catch((err) => { console.error(err); process.exitCode = 1; }).finally(async () => {
  socket?.close();
  browser?.kill();
  if (server) await new Promise((resolve) => server.close(resolve));
  await delay(500);
  const resolved = path.resolve(profile);
  if (resolved.startsWith(path.resolve(os.tmpdir()) + path.sep) && path.basename(resolved).startsWith('fid-grid-chrome-')) {
    try { fs.rmSync(resolved, { recursive: true, force: true }); } catch {}
  }
});

