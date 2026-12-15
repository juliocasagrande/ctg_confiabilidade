const assert = require('node:assert/strict');
const { mkdtempSync, readFileSync, statSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, extname } = require('node:path');
const { createServer } = require('node:http');
const { spawn } = require('node:child_process');

const ceg = 'UHE.TEST';
const common = { cod_ceg: ceg };
const usinas = [{ ...common, plantId: 1, usina: 'Usina de teste', sigla: 'TEST', id_referencia: 0.95 }];
const ugs = [1, 2, 3].map((ug) => ({ ...common, ug, potencia_mw: 50 }));
const horas = Array.from({ length: 60 }, (_, i) =>
  ugs.map((unit) => ({ ...unit, data: new Date(Date.UTC(2022, i, 1)).toISOString().slice(0, 10), HP: 720, HDF: 2, HEDF: 1 }))
).flat();
const manutencoes_eventos = [1, 2].map((id) => ({ ...common, id_evento: id, numero_ug: id, tipo_manut: 'MPP1',
  data_inicio: '2027-01-01', data_fim: '2027-01-10', horas_brutas: 240 }));
const data = { mes_base: '2026-12', usinas, ugs, horas, manutencoes_eventos, manutencoes_mensal: [], mensal: [], configs: {} };
const scenarios = [{ ...common, id: 11, nome: 'Cenário de teste', plantId: 1, config: { idRefPct: 96 },
  eventos: [{ ug: 3, tipo_codigo: 'MPP1', inicio: '2027-01-01', termino: '2027-01-10', horas_brutas: 240 }] }];
const posted = [];
const types = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript', '.mjs': 'application/javascript',
  '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml' };
const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://127.0.0.1').pathname;
  const json = (value, status = 200) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
  if (path === '/api/auth/session') return json({ authenticated: true, user: { id: 1, admin: true, name: 'Teste' } });
  if (path === '/api/fid-simulator/stochastic-data' || path === '/api/fid-simulator/data') return json(data);
  if (path === '/api/fid-simulator/scenarios' && req.method === 'POST') {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const item = { ...JSON.parse(Buffer.concat(chunks).toString()), id: 12, persisted: true };
    posted.push(item);
    scenarios.push(item);
    return json({ item }, 201);
  }
  if (path === '/api/fid-simulator/scenarios') return json({ items: scenarios });
  if (/^\/api\/fid-simulator\/scenarios\/\d+$/.test(path)) return json({ item: scenarios.find(({ id }) => id === Number(path.split('/').at(-1))) });
  if (path.startsWith('/api/')) return json({ items: [] });
  try {
    const file = path.startsWith('/vendor/highs/') ? join('node_modules', 'highs', 'build', path.split('/').at(-1)) : join('public', path);
    if (!statSync(file).isFile()) throw Error();
    res.writeHead(200, { 'Content-Type': types[extname(path)] || 'application/octet-stream' }).end(readFileSync(file));
  } catch {
    res.writeHead(404).end();
  }
});

async function main() {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const profile = mkdtempSync(join(tmpdir(), 'fid-browser-check-'));
  const browser = spawn('C:/Program Files/Google/Chrome/Application/chrome.exe',
    ['--headless', '--disable-gpu', '--no-first-run', '--disable-background-networking', '--remote-debugging-port=0',
      '--user-data-dir=' + profile, '--window-size=1588,900', 'about:blank'], { windowsHide: true });
  try {
    const port = await new Promise((resolve, reject) => {
      browser.on('error', reject);
      browser.stderr.on('data', (buffer) => {
        const match = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/.exec(String(buffer));
        if (match) resolve(match[1]);
      });
      setTimeout(() => reject(new Error('Chrome não iniciou.')), 10000).unref();
    });
    const [target] = await fetch('http://127.0.0.1:' + port + '/json/list').then((r) => r.json());
    const socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      socket.onopen = resolve;
      socket.onerror = reject;
    });
    let id = 0;
    const cmds = new Map();
    socket.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      if (cmds.has(message.id)) {
        cmds.get(message.id)(message);
        cmds.delete(message.id);
      }
      if (message.method === 'Runtime.exceptionThrown') console.error(message.params.exceptionDetails.text);
    };
    const call = (method, params) => new Promise((resolve) => {
      cmds.set(++id, resolve);
      socket.send(JSON.stringify({ id, method, params }));
    });
    const evaluate = async (expression) => {
      const response = await call('Runtime.evaluate', { expression, returnByValue: true });
      if (response.result?.exceptionDetails) throw new Error(JSON.stringify(response.result.exceptionDetails));
      return response.result?.result.value;
    };
    async function until(expression) {
      for (let i = 0; i < 160; i++) {
        if (await evaluate(expression)) return;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      throw new Error(expression + ': ' + await evaluate('document.body.innerText.slice(0, 2200)'));
    }
    await call('Runtime.enable');
    await call('Page.navigate', { url: origin + '/fid-calendar-optimizer.html' });
    await until("document.querySelector('#milp-scenario option[value=\"11\"]')");
    await evaluate("const picker = document.querySelector('#milp-scenario'); picker.value = '11'; picker.dispatchEvent(new Event('change', { bubbles: true }));");
    await until("location.search.includes('scenario=11') && !document.querySelector('#milp-run').disabled");
    assert.equal(await evaluate("document.querySelector('header a[href^=\"/fid-stochastic.html\"]').search.includes('scenario=11')"), true);
    await evaluate("const ceiling = document.querySelector('#milp-ceiling'); ceiling.value = 250; ceiling.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('#milp-run').click()");
    await until("!document.querySelector('#milp-save').hidden");
    await evaluate("document.querySelector('#milp-simulate').click()");
    await until("location.pathname === '/fid-stochastic.html' && document.querySelector('#stoc-results')?.hidden === false");
    assert.equal(await evaluate("document.querySelector('#stoc-scenario').value"), 'optimized');
    assert.equal(await evaluate("document.querySelector('header a[href^=\"/fid-calendar-optimizer.html\"]').search.includes('scenario=11')"), true);
    await evaluate("document.querySelector('header a[href^=\"/fid-calendar-optimizer.html\"]').click()");
    await until("location.pathname === '/fid-calendar-optimizer.html' && document.querySelector('#milp-run')?.disabled === false");
    await evaluate("document.querySelector('#milp-run').click()");
    await until("!document.querySelector('#milp-save').hidden");
    await evaluate("document.querySelector('#milp-save').click(); document.querySelector('#milp-save-submit').click()");
    await until("location.pathname === '/fid-simulator.html' && location.search.includes('scenario=12')");
    assert.equal(posted.length, 1);
    assert.equal(posted[0].config.idRefPct, 96);
    await call('Page.navigate', { url: origin + '/fid-scenario-planning.html?scenario=12' });
    await until("document.querySelector('#sp-scenario-select')?.value === '12' && document.querySelector('#sp-workspace')?.hidden === false");
    assert.equal(await evaluate("document.querySelector('header a[href^=\"/fid-stochastic.html\"]').search.includes('scenario=12')"), true);
    console.log('Seletor, execução do MILP, prévia Monte Carlo, retorno ao cenário e POST de cópia verificados no Chrome.');
    socket.close();
  } finally {
    browser.kill();
    server.close();
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
