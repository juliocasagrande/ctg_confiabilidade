// Verificação visual local com dados fictícios; não acessa o banco.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const base = path.resolve(__dirname, '../public');
const output = fs.mkdtempSync(path.join(os.tmpdir(), 'rbac-layout-'));
const common = { active: true, description: 'Configuração das permissões e regras da aplicação.' };
const fixtures = {
  applications: [{ ...common, id: 1, code: 'PERFORMANCE', name: 'Gestão de Performance Operacional' }, { ...common, id: 2, code: 'ESCOVAS', name: 'Controle de Escovas' }],
  modules: [{ ...common, id: 10, applicationId: 1, code: 'RELATORIOS', name: 'Relatórios e indicadores operacionais' }],
  permissions: [{ ...common, id: 20, applicationId: 1, moduleId: 10, code: 'VISUALIZAR_RELATORIOS_OPERACIONAIS', name: 'Visualizar relatórios e indicadores operacionais' }],
  roles: [{ ...common, id: 30, applicationId: 1, code: 'CONSULTA', name: 'Consulta de relatórios operacionais' }],
  rolePermissions: [{ roleId: 30, permissionId: 20, applicationId: 1 }]
};
const saved = [];
const userData = { user: { id: '7', name: 'Usuário de teste com nome completo', active: true, hasAccount: true, blocked: false, admin: false }, applications: fixtures.applications, uhes: [{ id: 1, name: 'Usina de teste', active: true }], roles: fixtures.roles, grants: [{ id: '5', applicationId: 1, uheId: 1, active: true, blocked: false, validFrom: null, validUntil: null }], userRoles: [{ grantId: '5', roleId: 30 }] };
const userSaved = [];
const server = http.createServer(async (req, res) => {
  if (req.url === '/api/settings/user-access/7') { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(userData)); return; }
  if (req.url === '/api/settings/user-access/7/grants/5' && req.method === 'PUT') {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    userSaved.push(JSON.parse(Buffer.concat(chunks).toString()));
    res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ item: { id: '5' } })); return;
  }
  if (req.url === '/api/settings/rbac/roles/30' && req.method === 'PUT') {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    saved.push(JSON.parse(Buffer.concat(chunks).toString()));
    res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ item: { id: 30 } })); return;
  }
  if (req.url === '/api/settings/rbac') { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(fixtures)); return; }
  if (req.url === '/') {
    let html = fs.readFileSync(path.join(base, 'settings.html'), 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '').replace(/<link[^>]*https:\/\/[^>]*>/g, '');
    html = html.replace('</body>', `<script type="module">import {loadRbacSettings} from '/js/settings-rbac.js';document.querySelectorAll('[data-settings-view]').forEach(v=>v.hidden=v.dataset.settingsView!=='perfis');await loadRbacSettings(true);window.rbacReady=true;</script></body>`);
    res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(html); return;
  }
  const file = path.resolve(base, '.' + req.url.split('?')[0]);
  if (!file.startsWith(base + path.sep) || !fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
  res.setHeader('Content-Type', ({ '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png' })[path.extname(file)] || 'application/octet-stream');
  res.end(fs.readFileSync(file));
});

async function run() {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const chrome = spawn('C:/Program Files/Google/Chrome/Application/chrome.exe', ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0', `--user-data-dir=${path.join(output, 'chrome')}`, 'about:blank'], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
  let socket;
  try {
    const endpoint = await new Promise((resolve, reject) => {
      let stderr = '';
      const timer = setTimeout(() => reject(new Error('Chrome timeout')), 15000);
      chrome.on('error', reject);
      chrome.stderr.on('data', chunk => { stderr += chunk; const match = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/); if (match) { clearTimeout(timer); resolve(match[1]); } });
    });
    socket = new WebSocket(endpoint);
    await new Promise(resolve => socket.addEventListener('open', resolve, { once: true }));
    let seq = 0;
    const pending = new Map();
    socket.addEventListener('message', event => { const message = JSON.parse(event.data); const promise = pending.get(message.id); if (promise) { pending.delete(message.id); message.error ? promise.reject(new Error(JSON.stringify(message.error))) : promise.resolve(message.result); } });
    const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => { const id = ++seq; pending.set(id, { resolve, reject }); socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })); });
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    const command = (method, params) => send(method, params, sessionId);
    const evaluate = async expression => {
      const result = await command('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
      return result.result.value;
    };
    await command('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/` });
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await evaluate('Boolean(window.rbacReady)')) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(await evaluate('Boolean(window.rbacReady)'), true);
    for (const width of [1440, 1024, 768, 390]) {
      await command('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: false });
      await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
      const metrics = await evaluate(`(() => {
        const selectors=['.rbac-app-panel','.rbac-structure-panel','.rbac-node-row','.rbac-permission-row','.rbac-app-row'];
        const overflowing=selectors.flatMap(selector=>[...document.querySelectorAll(selector)].filter(el=>el.scrollWidth>el.clientWidth+2).map(()=>selector));
        return {page:document.documentElement.scrollWidth>innerWidth, overflowing, outside:[...document.querySelectorAll('body *')].filter(el=>{const r=el.getBoundingClientRect();return r.width && r.right>innerWidth+2}).map(el=>({tag:el.tagName,class:el.className,width:el.getBoundingClientRect().width,right:el.getBoundingClientRect().right})).slice(0,20)};
      })()`);
      if (metrics.page) console.log(JSON.stringify(metrics));
      assert.equal(metrics.page, false, `Horizontal page overflow at ${width}`);
      assert.deepEqual(metrics.overflowing, [], `Component overflow at ${width}`);
      const screenshot = await command('Page.captureScreenshot', { captureBeyondViewport: true });
      fs.writeFileSync(path.join(output, `modules-${width}.png`), Buffer.from(screenshot.data, 'base64'));
      await evaluate(`document.querySelector('[data-rbac-tab="roles"]').click()`);
      assert.equal(await evaluate(`document.querySelectorAll('[data-rbac-link]').length`), 1);
      await evaluate(`document.querySelector('[data-rbac-link]').click()`);
      assert.equal(await evaluate(`Boolean(document.querySelector('.rbac-dialog[open]'))`), true);
      assert.equal(await evaluate(`document.querySelector('.rbac-dialog[open] .rbac-fields').getBoundingClientRect().height`), 0);
      assert.equal(await evaluate(`document.querySelector('.rbac-dialog[open]').scrollWidth > document.querySelector('.rbac-dialog[open]').clientWidth+2`), false);
      assert.equal(await evaluate(`document.querySelector('.rbac-dialog[open] .rbac-check span').getBoundingClientRect().width > 100`), true, 'Checkbox must leave enough width for permission text');
      const modalScreenshot = await command('Page.captureScreenshot', { captureBeyondViewport: true });
      fs.writeFileSync(path.join(output, `link-permission-${width}.png`), Buffer.from(modalScreenshot.data, 'base64'));
      await evaluate(`document.querySelector('.rbac-dialog[open] #rbac-cancel').click();document.querySelector('[data-rbac-tab="modules"]').click()`);
      console.log(`Layout e vínculo de permissão: ${width}px OK`);
    }
    await evaluate(`document.querySelector('[data-rbac-new-permission]').click()`);
    assert.equal(await evaluate(`document.querySelector('.rbac-dialog[open] [name="moduleId"]').value`), '10');
    await evaluate(`document.querySelector('.rbac-dialog[open] #rbac-cancel').click();document.querySelector('[data-rbac-app-edit]').click()`);
    assert.equal(await evaluate(`document.querySelector('.rbac-dialog[open] [name="code"]').value`), 'PERFORMANCE');
    await evaluate(`document.querySelector('.rbac-dialog[open] #rbac-cancel').click();document.querySelector('[data-rbac-tab="roles"]').click();document.querySelector('[data-rbac-link]').click();document.querySelector('.rbac-dialog[open] [name="permissionIds"]').checked=false;document.querySelector('.rbac-dialog[open] form').requestSubmit()`);
    for (let attempt = 0; attempt < 100 && !saved.length; attempt++) await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(saved.length, 1);
    assert.equal(saved[0].code, 'CONSULTA');
    assert.deepEqual(saved[0].permissionIds, []);
    console.log('Edição da aplicação, módulo pré-selecionado e gravação do vínculo: OK');
    await evaluate(`new Promise(resolve=>setTimeout(resolve,100))`);
    for (const width of [1440, 390]) {
      await command('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: false });
      await evaluate(`import('/js/settings-user-access.js').then(module=>module.openUserAccess('7'))`);
      await evaluate(`document.querySelector('[data-access-grant="5"]').click()`);
      assert.equal(await evaluate(`document.querySelector('.user-access-dialog [name="applicationId"]').disabled`), true);
      assert.equal(await evaluate(`document.querySelector('.user-access-dialog [name="roleIds"]').checked`), true);
      assert.equal(await evaluate(`document.querySelector('.user-access-dialog').scrollWidth > document.querySelector('.user-access-dialog').clientWidth+2`), false);
      const screenshot = await command('Page.captureScreenshot', { captureBeyondViewport: true });
      fs.writeFileSync(path.join(output, `user-access-${width}.png`), Buffer.from(screenshot.data, 'base64'));
      if (width === 390) {
        await evaluate(`document.querySelector('.user-access-dialog [name="blocked"]').checked=true;document.querySelector('.user-access-dialog form').requestSubmit()`);
        for (let attempt=0;attempt<100 && !userSaved.length;attempt++) await new Promise(resolve=>setTimeout(resolve,50));
        assert.equal(userSaved[0].blocked, true); assert.deepEqual(userSaved[0].roleIds, ['30']);
        await evaluate(`new Promise(resolve=>setTimeout(resolve,100))`);
      }
      await evaluate(`document.querySelector('.user-access-dialog [data-access-close]').click();new Promise(resolve=>setTimeout(resolve,50))`);
      console.log(`Acesso individual: ${width}px OK`);
    }
    console.log(`Capturas: ${output}`);
  } finally {
    socket?.close(); chrome.kill(); server.close();
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; server.close(); });
