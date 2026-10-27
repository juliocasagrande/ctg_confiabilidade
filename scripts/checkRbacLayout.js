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
const accountSaved = [];
Object.assign(userData.user, {login:'teste',email:'teste@example.com'});
userData.user.ssoEnabled = true;
const bulkSaved = [];
let sessionUser = { id:'99',name:'Usuário de teste',admin:false,access:{admin:false,permissions:[]} };
const planningData = { year:2026, plants:[1,2].map(id=>({id,name:`UHE ${id}`,acronym:`U${id}`,units:[{id,name:`UG ${id}`}]})), types:[{id:1,code:'PREV',name:'Preventiva'}], states:[{id:1,name:'Planejado'},{id:2,name:'Executado'},{id:3,name:'Cancelado'},{id:4,name:'Reprogramado'}], items:[1,2].map(id=>({id,plantId:id,plant:`UHE ${id}`,unitId:id,unitName:`UG ${id}`,typeId:1,typeName:'Preventiva',typeCode:'PREV',description:`Planejamento UHE ${id}`,start:'2026-01-01',end:'2026-01-02',durationDays:2,status:'Planejado'})) };
userData.uhes.push({ id: 2, name: 'Segunda usina ativa sem acesso', active: true }, { id: 3, name: 'Usina inativa', active: false });
userData.modules = [...fixtures.modules, { id: 11, applicationId: 1, name: 'Módulo sem acesso configurado', active: true }, { id: 12, applicationId: 2, name: 'Módulo de outra aplicação sem acesso', active: true }];
userData.roleModules = [{ roleId: 30, moduleId: 10 }];
userData.grants[0].moduleId = 10;
userData.permissions = fixtures.permissions;
userData.rolePermissions = fixtures.rolePermissions;
// O mesmo perfil reúne regras de dois módulos; o cadastro individual mantém seu escopo.
fixtures.modules.push({ ...common, id: 13, applicationId: 1, code: 'MEDICOES', name: 'Medições e registros' });
fixtures.permissions.push({ ...common, id: 21, applicationId: 1, moduleId: 13, code: 'REGISTRAR_MEDICOES', name: 'Registrar medições operacionais' });
fixtures.rolePermissions.push({ roleId: 30, permissionId: 21, applicationId: 1 });
fixtures.roleAssignments = [{ roleId: 30, moduleId: 10, grantCount: 2 }, { roleId: 30, moduleId: 13, grantCount: 1 }];
const server = http.createServer(async (req, res) => {
  if (req.url==='/api/auth/session') { res.setHeader('Content-Type','application/json');res.end(JSON.stringify({authenticated:true,user:sessionUser}));return; }
  if (req.url.startsWith('/api/planning')) {
    const plant=new URL(req.url,'http://localhost').searchParams.get('plant');
    res.setHeader('Content-Type','application/json');res.end(JSON.stringify({...planningData,items:planningData.items.filter(item=>!plant || String(item.plantId)===plant)}));return;
  }
  if (req.url==='/navigation-check' || req.url==='/planning.html') {
    const planning=req.url==='/planning.html';
    let html=fs.readFileSync(path.join(base,planning ? 'planning.html' : 'index.html'),'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/g,'').replace(/<link[^>]*https:\/\/[^>]*>/g,'');
    html=html.replace('</body>',planning ? '<script type="module" src="/js/planning.js"></script></body>' : `<script type="module">import {initializeAuthenticatedPage} from '/js/auth-session.js';await initializeAuthenticatedPage();window.navReady=true;</script></body>`);
    res.setHeader('Content-Type','text/html; charset=utf-8');res.end(html);return;
  }
  if (req.url === '/api/settings/user-access/7/grants' && req.method === 'POST') {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks).toString()); bulkSaved.push(payload);
    if (payload.account) Object.assign(userData.user, payload.account);
    res.setHeader('Content-Type', 'application/json'); res.writeHead(201); res.end(JSON.stringify({ item: { id: null, createdCount: 1, skippedCount: 1, activeCount: 2 } })); return;
  }
  if (req.url === '/api/settings/user-access/7/account' && ['POST','PUT'].includes(req.method)) {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks).toString()); accountSaved.push(payload);
    Object.assign(userData.user,payload,{hasAccount:true});
    res.setHeader('Content-Type','application/json');res.end(JSON.stringify({item:{id:'7'}}));return;
  }
  if (req.url === '/api/settings/user-access/7') { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(userData)); return; }
  if (req.url === '/api/settings/user-access/7/grants/5' && req.method === 'PUT') {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks).toString()); userSaved.push(payload);
    if (payload.account) Object.assign(userData.user, payload.account);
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
      assert.equal(await evaluate(`document.querySelector('.rbac-dialog[open] [data-rbac-selection-summary]').textContent.includes('2 módulo(s)')`), true);
      await evaluate(`(()=>{const filter=document.querySelector('.rbac-dialog[open] [data-rbac-module-filter]');filter.value='10';filter.dispatchEvent(new Event('change',{bubbles:true}));document.querySelector('.rbac-dialog[open] [data-rbac-clear="10"]').click()})()`);
      assert.equal(await evaluate(`document.querySelector('.rbac-dialog[open] [data-rbac-module-group="13"]').hidden`), true);
      assert.equal(await evaluate(`document.querySelector('.rbac-dialog[open] [data-module="13"]').checked`), true);
      assert.equal(await evaluate(`document.querySelector('.rbac-dialog[open] [data-rbac-role-impact]').textContent.includes('Sem permissões em Relatórios')`), true);
      await evaluate(`document.querySelector('.rbac-dialog[open] [data-rbac-select="10"]').click()`);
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
    await evaluate(`document.querySelector('.rbac-dialog[open] #rbac-cancel').click();document.querySelector('[data-rbac-tab="roles"]').click();document.querySelector('[data-rbac-link]').click();document.querySelector('.rbac-dialog[open] [data-rbac-module-filter]').value='10';document.querySelector('.rbac-dialog[open] [data-rbac-module-filter]').dispatchEvent(new Event('change'));document.querySelector('.rbac-dialog[open] [data-rbac-clear="10"]').click();document.querySelector('.rbac-dialog[open] form').requestSubmit()`);
    for (let attempt = 0; attempt < 100 && !saved.length; attempt++) await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(saved.length, 1);
    assert.equal(saved[0].code, 'CONSULTA');
    assert.deepEqual(saved[0].permissionIds, ['21']);
    console.log('Edição da aplicação, módulo pré-selecionado e gravação do vínculo: OK');
    await evaluate(`new Promise(resolve=>setTimeout(resolve,100))`);
    for (const width of [1440, 390]) {
      await command('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: false });
      await evaluate(`import('/js/settings-user-access.js').then(module=>module.openUserAccess('7'))`);
      assert.equal(await evaluate(`document.querySelector('[data-access-new]') === null`), true);
      assert.equal(await evaluate(`document.querySelector('[data-access-sso]').checked`), true);
      await evaluate(`(()=>{const adminInput=document.querySelector('[data-access-admin]');adminInput.checked=true;adminInput.dispatchEvent(new Event('change'))})()`);
      assert.equal(await evaluate(`document.querySelectorAll('[data-access-app]').length`), 2);
      assert.equal(await evaluate(`document.querySelectorAll('[data-access-module]').length`), 3);
      assert.equal(await evaluate(`document.querySelectorAll('[data-access-grant]').length`), 1);
      await evaluate(`document.querySelector('[data-access-module="11"]').click()`);
      assert.equal(await evaluate(`document.querySelector('[data-access-admin]').checked`), true);
      assert.equal(await evaluate(`document.querySelector('.user-access-dialog [name="moduleId"]').value`), '11');
      assert.equal(await evaluate(`document.querySelector('.user-access-dialog [name="uheId"]').value`), '');
      assert.equal(await evaluate(`document.querySelector('.user-access-dialog [name="roleIds"]') === null`), true);
      await evaluate(`document.querySelector('[data-access-grant="5"]').click()`);
      for (const icon of ['app-window','combine','building-gear','user-round-check']) {
        assert.equal(await evaluate(`Boolean([...document.querySelectorAll('.user-access-tree .local-icon')].find(icon=>icon.style.getPropertyValue('--icon').includes('/${icon}.svg')))`),true,icon);
      }
      assert.equal(await evaluate(`document.querySelector('[data-access-admin]').checked`), true);
      assert.equal(await evaluate(`document.querySelector('.user-access-dialog [name="applicationId"]').disabled`), true);
      assert.equal(await evaluate(`document.querySelector('.user-access-dialog [name="roleIds"]').checked`), true);
      assert.equal(await evaluate(`Boolean(document.querySelector('.user-access-dialog [name="uheId"] option[value="3"]'))`), false);
      assert.equal(await evaluate(`document.querySelector('.user-access-dialog').scrollWidth > document.querySelector('.user-access-dialog').clientWidth+2`), false);
      for (const height of [1000,600]) {
        await command('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
        await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
        const scrolling = await evaluate(`(()=>{
          const dialog=document.querySelector('.user-access-dialog'),left=dialog.querySelector('.user-access-list'),right=dialog.querySelector('.user-access-form'),header=dialog.querySelector('.user-access-header');
          const fillers=[left,right].map(panel=>{const node=document.createElement('div');node.style.height='1600px';node.setAttribute('aria-hidden','true');panel.append(node);return node;});
          const top=header.getBoundingClientRect().top;
          left.scrollTop=240;right.scrollTop=0;dialog.scrollTop=100;
          const leftMoved=left.scrollTop>0,rightUnchanged=right.scrollTop===0,outerFixed=dialog.scrollTop===0;
          const leftTop=left.scrollTop;right.scrollTop=250;
          const result={leftMoved,rightUnchanged,outerFixed,rightMoved:right.scrollTop>0,leftUnchanged:left.scrollTop===leftTop,headerFixed:Math.abs(top-header.getBoundingClientRect().top)<1,panelsVisible:left.clientHeight>40&&right.clientHeight>40,closeVisible:header.getBoundingClientRect().bottom<=innerHeight};
          fillers.forEach(node=>node.remove());left.scrollTop=0;right.scrollTop=0;return result;
        })()`);
        assert.ok(Object.values(scrolling).every(Boolean),`Rolagens independentes e cabeçalho fixo em ${width}x${height}: ${JSON.stringify(scrolling)}`);
      }
      await command('Emulation.setDeviceMetricsOverride',{width,height:1000,deviceScaleFactor:1,mobile:false});
      await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
      const screenshot = await command('Page.captureScreenshot', { captureBeyondViewport: true });
      fs.writeFileSync(path.join(output, `user-access-${width}.png`), Buffer.from(screenshot.data, 'base64'));
      if (width === 390) {
        await evaluate(`document.querySelector('[data-access-sso]').checked=false;document.querySelector('[data-access-sso]').dispatchEvent(new Event('change'));document.querySelector('[data-access-module="11"]').click();document.querySelector('[data-access-grant="5"]').click();document.querySelector('.user-access-dialog [name="blocked"]').checked=true;document.querySelector('.user-access-form').requestSubmit()`);
        for (let attempt=0;attempt<100 && !userSaved.length;attempt++) await new Promise(resolve=>setTimeout(resolve,50));
        assert.equal(userSaved[0].blocked, true); assert.deepEqual(userSaved[0].roleIds, ['30']); assert.equal(userSaved[0].moduleId, '10');
        assert.equal(userSaved[0].account, undefined);
        await evaluate(`new Promise(resolve=>setTimeout(resolve,100))`);
        await evaluate(`document.querySelector('.user-account-form').requestSubmit()`);
        for (let attempt=0;attempt<100 && !accountSaved.length;attempt++) await new Promise(resolve=>setTimeout(resolve,50));
        assert.equal(accountSaved[0].admin,true);assert.equal(accountSaved[0].ssoEnabled,false);
        await evaluate(`new Promise(resolve=>setTimeout(resolve,100))`);
      }
      await evaluate(`document.querySelector('.user-access-dialog [data-access-close]').click();new Promise(resolve=>setTimeout(resolve,50))`);
      console.log(`Acesso individual: ${width}px OK`);
    }
    await evaluate(`import('/js/settings-user-access.js').then(module=>module.openUserAccess('7'))`);
    await evaluate(`document.querySelector('[data-access-module="10"]').click(); document.querySelector('.user-access-dialog [name="roleIds"]').checked=true;document.querySelector('.user-access-dialog [name="blocked"]').checked=true;const select=document.querySelector('.user-access-dialog [name="uheId"]');select.value='all';select.dispatchEvent(new Event('change'))`);
    assert.equal(await evaluate(`document.querySelector('.user-access-dialog [data-access-all-hint]').hidden`), false);
    assert.equal(await evaluate(`document.querySelector('.user-access-dialog [name="roleIds"]').checked`), true);
    await evaluate(`document.querySelector('.user-access-form').requestSubmit()`);
    for (let attempt=0;attempt<100 && !bulkSaved.length;attempt++) await new Promise(resolve=>setTimeout(resolve,50));
    assert.equal(bulkSaved[0].allUhes, true); assert.equal(bulkSaved[0].uheId, null);
    assert.equal(bulkSaved[0].moduleId, '10'); assert.deepEqual(bulkSaved[0].roleIds, ['30']); assert.equal(bulkSaved[0].blocked, true);
    for (let attempt=0;attempt<100;attempt++) { if (await evaluate(`document.querySelector('[data-access-status]').textContent.includes('1 acesso(s) criado(s)')`)) break; await new Promise(resolve=>setTimeout(resolve,50)); }
    assert.equal(await evaluate(`document.querySelector('[data-access-status]').textContent.includes('preservadas')`), true);
    await evaluate(`document.querySelector('.user-access-dialog [data-access-close]').click();new Promise(resolve=>setTimeout(resolve,50))`);
    console.log('Todas as UHEs: apenas ativas, campos preservados e retorno das quantidades: OK');
    // Concessões antigas continuam visíveis em todos os módulos da aplicação.
    userData.grants[0].moduleId = null;
    await evaluate(`import('/js/settings-user-access.js').then(module=>module.openUserAccess('7'))`);
    assert.equal(await evaluate(`document.querySelectorAll('[data-access-grant="5"]').length`), 2);
    await evaluate(`document.querySelector('[data-access-grant="5"]').click()`);
    assert.equal(await evaluate(`document.querySelector('.user-access-form').textContent.includes('passa a prevalecer sobre o acesso geral')`), true);
    assert.equal(await evaluate(`document.querySelector('.user-access-dialog [name="moduleId"]').value`), '10');
    await evaluate(`document.querySelector('.user-access-dialog [data-access-close]').click();new Promise(resolve=>setTimeout(resolve,50))`);
    userData.grants = [];
    userData.userRoles = [];
    await evaluate(`import('/js/settings-user-access.js').then(module=>module.openUserAccess('7'))`);
    assert.equal(await evaluate(`document.querySelectorAll('[data-access-app]').length`), 2);
    assert.equal(await evaluate(`document.querySelectorAll('[data-access-module]').length`), 3);
    assert.equal(await evaluate(`document.querySelectorAll('[data-access-grant]').length`), 0);
    console.log('Concessões globais preservadas e árvore sem acessos configurados: OK');
    await evaluate(`document.querySelector('[data-access-close]').click();new Promise(resolve=>setTimeout(resolve,50))`);
    Object.assign(userData.user,{hasAccount:false,login:null,admin:false,ssoEnabled:false,blocked:false});
    await evaluate(`import('/js/settings-user-access.js').then(module=>module.openUserAccess('7'))`);
    assert.equal(await evaluate(`document.querySelector('.user-access-form fieldset').disabled`),true);
    assert.equal(await evaluate(`document.querySelector('[data-access-admin]').checked`),false);
    await evaluate(`document.querySelector('.user-account-form').requestSubmit()`);
    for (let attempt=0;attempt<100;attempt++) {
      if (await evaluate(`document.querySelector('[data-account-status]').textContent.includes('Conta criada')`)) break;
      await new Promise(resolve=>setTimeout(resolve,50));
    }
    assert.equal(accountSaved.length,2);
    assert.equal(accountSaved[1].login,'teste@example.com');
    assert.equal(accountSaved[1].admin,false);
    assert.equal(await evaluate(`document.querySelector('.user-access-form fieldset').disabled`),false);
    assert.equal(await evaluate(`document.querySelector('[data-account-status]').textContent.includes('Conta criada')`),true);
    console.log('Criação explícita da conta libera perfis e mantém administrador desmarcado: OK');
    async function navigate(url,ready) {
      await command('Page.navigate',{url:`http://127.0.0.1:${server.address().port}${url}`});
      for(let attempt=0;attempt<100;attempt++) { if(await evaluate(ready)) return; await new Promise(resolve=>setTimeout(resolve,50)); }
      throw new Error('Página de autorização não terminou de carregar: '+url);
    }
    const permission=(application,plantId,action,module='GERAL')=>({application,plantId,permission:action,module});
    const menuState=()=>evaluate(`JSON.stringify({planning:!document.querySelector('#planning-link').hidden,availability:!document.querySelector('a[href="/availability.html"]').hidden,forced:!document.querySelector('a[href="/forced-outages.html"]').hidden,forecast:!document.querySelector('a[href="/forecast.html"]').hidden,risks:!document.querySelector('a[href="/risks.html"]').hidden,roteweb:!document.querySelector('a[title="Rotas MDM"]').hidden,preditiva:!document.querySelector('a[title="Atividades da Preditiva"]').hidden,settings:!document.querySelector('#system-settings-button').hidden})`);
    await navigate('/navigation-check','Boolean(window.navReady)');
    assert.deepEqual(JSON.parse(await menuState()),{planning:false,availability:false,forced:false,forecast:false,risks:false,roteweb:false,preditiva:false,settings:false});
    sessionUser.access.permissions=[permission('PLANEJAMENTO',1,'VISUALIZAR'),permission('FORCED_OUTAGES',2,'VISUALIZAR'),permission('KPIS',1,'EDITAR'),permission('ROTEWEB',1,'VISUALIZAR'),permission('PREDITIVA',2,'VISUALIZAR','VIBRACAO')];
    await navigate('/navigation-check','Boolean(window.navReady)');
    assert.deepEqual(JSON.parse(await menuState()),{planning:true,availability:true,forced:true,forecast:false,risks:false,roteweb:true,preditiva:true,settings:false});
    sessionUser.access.permissions.push(permission('KPIS',1,'VISUALIZAR'),permission('CONTROLE_RISCOS',2,'VISUALIZAR'));
    await navigate('/navigation-check','Boolean(window.navReady)');
    assert.equal(JSON.parse(await menuState()).forecast,true);assert.equal(JSON.parse(await menuState()).risks,true);
    sessionUser.access.permissions=[permission('PLANEJAMENTO',1,'VISUALIZAR'),permission('PLANEJAMENTO',1,'EDITAR'),permission('PLANEJAMENTO',2,'VISUALIZAR')];
    await navigate('/planning.html',`document.querySelectorAll('[data-gantt-item]').length===2`);
    assert.ok(await evaluate(`document.querySelectorAll('[data-edit="1"]').length>0`));
    assert.equal(await evaluate(`document.querySelectorAll('[data-edit="2"]').length`),0);
    assert.equal(await evaluate(`document.querySelectorAll('[data-state][data-id="2"]').length`),0);
    assert.equal(await evaluate(`document.querySelector('#new-planning-button').hidden`),false);
    await evaluate(`document.querySelector('[data-gantt-item="2"]').click()`);
    assert.equal(await evaluate(`document.querySelector('#planning-dialog').open`),false,'Barra de UHE sem EDITAR deve bloquear abertura');
    await evaluate(`document.querySelector('[data-gantt-item="1"]').click()`);
    assert.equal(await evaluate(`document.querySelector('#planning-dialog').open`),true,'Barra de UHE com EDITAR deve abrir edicao');
    assert.equal(await evaluate(`document.querySelector('#planning-form').elements.namedItem('plantId').value`),'1');
    await evaluate(`document.querySelector('#planning-dialog').close();document.querySelector('[data-gantt-item="1"]').dataset.edit='2';document.querySelector('[data-gantt-item="1"]').click()`);
    assert.equal(await evaluate(`document.querySelector('#planning-dialog').open`),false,'Alterar data-edit nao deve contornar a permissao da UHE');
    for (const width of [1440,390]) {
      await command('Emulation.setDeviceMetricsOverride',{width,height:600,deviceScaleFactor:1,mobile:false});
      const sticky = JSON.parse(await evaluate(`(async()=>{
        const main=document.querySelector('.planning-main');
        main.style.minHeight='2000px';
        window.scrollTo({top:500,behavior:'instant'});
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        const header=document.querySelector('.planning-header');
        const result={scrolled:window.scrollY>0,top:header.getBoundingClientRect().top,aboveGantt:Number(getComputedStyle(header).zIndex)>5};
        window.scrollTo({top:0,behavior:'instant'});
        main.style.minHeight='';
        return JSON.stringify(result);
      })()`));
      assert.equal(sticky.scrolled,true);
      assert.equal(sticky.top,0,`Cabecalho fixo em ${width}px`);
      assert.equal(sticky.aboveGantt,true);
    }
    console.log('Cabecalho fixo no desktop e celular; cliques no Gantt respeitam EDITAR por UHE: OK');
    await evaluate(`document.querySelector('#planning-plant-filter').value='2';document.querySelector('#planning-plant-filter').dispatchEvent(new Event('change'))`);
    for(let attempt=0;attempt<100;attempt++) { if(await evaluate(`document.querySelector('#new-planning-button').hidden`))break;await new Promise(resolve=>setTimeout(resolve,50)); }
    assert.equal(await evaluate(`document.querySelector('#new-planning-button').hidden`),true);
    sessionUser.admin=true;sessionUser.access={admin:true,permissions:[]};
    await navigate('/navigation-check','Boolean(window.navReady)');
    assert.ok(Object.values(JSON.parse(await menuState())).every(Boolean));
    await navigate('/planning.html',`document.querySelectorAll('[data-gantt-item]').length===2`);
    assert.ok(await evaluate(`document.querySelectorAll('[data-edit="2"]').length>0`));
    await evaluate(`document.querySelector('[data-gantt-item="2"]').click()`);
    assert.equal(await evaluate(`document.querySelector('#planning-dialog').open`),true,'ADMIN pode editar pela barra do Gantt');
    console.log('Navegação por aplicação, usuário sem perfil, edição por UHE e ADMIN: OK');
    console.log(`Capturas: ${output}`);
  } finally {
    socket?.close(); chrome.kill(); server.close();
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; server.close(); });
