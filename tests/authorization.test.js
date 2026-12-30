const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { loadLocalModule } = require('./helpers/load-local-module');
const { createRequire } = require('node:module');
const path = require('node:path');
const { Readable } = require('node:stream');
const { EventEmitter } = require('node:events');
function service(repository = {}) {
  const context = { module:{exports:{}}, require:()=>repository };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../backend/services/authorizationService.js'),'utf8'),context);
  return context.module.exports;
}
const row = (application,plantId,permission,module='GERAL')=>({application,plantId,permission,module});
test('VIEW/EDIT/SALVAR_CENARIO/GRAVAR_PRODUCAO variam por UHE e modulo; acoes operacionais exigem VISUALIZAR',()=>{
  const s=service();
  const access={admin:false,permissions:[
    row('PLANEJAMENTO',1,'VISUALIZAR'),row('PLANEJAMENTO',1,'EDITAR'),
    row('PLANEJAMENTO',2,'VISUALIZAR'),row('PLANEJAMENTO',2,'SALVAR_CENARIO'),
    row('PLANEJAMENTO',3,'GRAVAR_PRODUCAO'),
    row('KPIS',1,'EDITAR'),row('PREDITIVA',1,'VISUALIZAR','VIBRACAO'),row('PREDITIVA',1,'EDITAR','OLEO')
  ]};
  assert.equal(s.can(access,'PLANEJAMENTO','EDITAR',1),true);
  assert.equal(s.can(access,'PLANEJAMENTO','EDITAR',2),false);
  assert.equal(s.can(access,'PLANEJAMENTO','SALVAR_CENARIO',1),false);
  assert.equal(s.can(access,'PLANEJAMENTO','SALVAR_CENARIO',2),true);
  assert.equal(s.can(access,'PLANEJAMENTO','GRAVAR_PRODUCAO',3),false);
  assert.equal(s.can(access,'PLANEJAMENTO','VISUALIZAR',3),false);
  assert.equal(s.can(access,'KPIS'),false);
  assert.equal(s.can(access,'KPIS','EDITAR'),false);
  assert.equal(s.can(access,'PREDITIVA','VISUALIZAR',null,null),true);
  assert.equal(s.can(access,'PREDITIVA','EDITAR',null,null),false);
  assert.equal(JSON.stringify(s.allowedPlants(access,'PLANEJAMENTO','EDITAR')),'[1]');
  assert.equal(JSON.stringify(s.allowedPlants(access,'PLANEJAMENTO','SALVAR_CENARIO')),'[2]');
  assert.equal(JSON.stringify(s.allowedPlants(access,'PLANEJAMENTO','GRAVAR_PRODUCAO')),'[]');
});
test('ADMIN ignora RBAC e usuario sem perfil so pode abrir paginas livres',async()=>{
  let reads=0;
  const s=service({listUserPermissions:async()=>{reads++;return [];}});
  const admin=await s.loadAuthorization({id:'1',admin:true});
  assert.equal(reads,0); assert.equal(s.can(admin,'PREDITIVA','EDITAR',99,'DESCONHECIDO'),true);
  assert.equal(s.allowedPlants(admin,'KPIS'),null);
  await s.authorizePage({id:'2',admin:false},'/index.html');
  assert.equal(reads,0);
  await assert.rejects(s.authorizePage({id:'2',admin:false},'/settings.html'),e=>e.statusCode===403);
  await assert.rejects(s.authorizePage({id:'2',admin:false},'/planning.html'),e=>e.statusCode===403);
  await assert.rejects(s.loadAuthorization(null),e=>e.statusCode===401);
});
test('consulta efetiva respeita validade, todos os estados e bloqueio modular sobre o global',async()=>{
  let query;
  const context={module:{exports:{}},require:()=>({sql:{},getPool:async()=>({request:()=>({input(){return this;},async query(sql){query=sql;return {recordset:[]};}})})})};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../backend/repositories/authorizationRepository.js'),'utf8'),context);
  await context.module.exports.listUserPermissions('2');
  for(const clause of ['g.ATIVO=1 AND g.BLOQUEADO=0','a.ATIVO=1','r.ATIVO=1','p.ATIVO=1','m.ATIVO=1','h.ATIVO=1','u.BLOQUEADO=0','f.ATIVO=1','g.VALIDO_DE<=SYSUTCDATETIME()','g.VALIDO_ATE>=SYSUTCDATETIME()','specific.MODULO_ID=m.MODULO_ID']) assert.ok(query.includes(clause),clause);
  const specific=query.slice(query.indexOf('SELECT 1 FROM dbo.ENG_ACESSO_USUARIO_APLICACAO_UHE specific'));
  assert.ok(!specific.includes('specific.ATIVO=1')); // Mesmo inativo/bloqueado deve suprimir o global.
});
function controller(access) {
  const calls=[];
  const s=service({getRecordPlant:async(kind,id)=>Number(id)===2 ? 2 : 1});
  const repositories={
    listPlannings:async filters=>{calls.push(['list',filters]);return {items:[]};},
    createPlanning:async()=>{calls.push(['create']);return {id:1};},
    updatePlanning:async()=>{calls.push(['update']);return {id:1};},
    changePlanningState:async()=>{calls.push(['state']);return {id:1};},
    saveRisk:async()=>{calls.push(['risk']);return {id:1};},
    getForcedOutageForm:async()=>{calls.push(['form']);return {item:{plantId:1}};}
  };
  const context={module:{exports:{}},Buffer,require:name=>name.includes('authorizationService') ? {...s,loadAuthorization:async user=>{if(!user)throw Object.assign(new Error(),{statusCode:401});return access;}} : repositories};
  loadLocalModule(path.join(__dirname,'../backend/controllers/dashboardController.js'),context);
  async function invoke(method,route,body={}) {
    const request=Readable.from([Buffer.from(JSON.stringify(body))]); request.method=method;request.auth={id:'5',admin:access.admin};
    let result;
    await context.module.exports.handleApiRequest(request,{},new URL(route,'http://localhost'),(_,status,payload)=>{result={status,payload};});
    return result;
  }
  return {invoke,calls};
}
const planning={admin:false,permissions:[row('ENGENHARIA',1,'VISUALIZAR','MANUTENCAO_CRONOGRAMA'),row('ENGENHARIA',1,'EDITAR','MANUTENCAO_CRONOGRAMA'),row('ENGENHARIA',2,'VISUALIZAR','MANUTENCAO_CRONOGRAMA')]};
test('GET planejamento recebe somente as UHEs com visualizacao',async()=>{
  const c=controller(planning);
  assert.equal((await c.invoke('GET','/api/planning?plant=1&plant=3&unit=11&unit=12&type=4&type=6&year=2027&endYear=2028')).status,200);
  const filters = c.calls[0][1];
  assert.equal(JSON.stringify(filters.allowedPlantIds),'[1,2]');
  assert.deepEqual(filters.plantIds, ['1', '3']);
  assert.deepEqual(filters.unitIds, ['11', '12']);
  assert.deepEqual(filters.typeIds, ['4', '6']);
  assert.equal(filters.year, '2027');
  assert.equal(filters.endYear, '2028');
});
test('encerrar a resposta cancela a consulta exclusiva do planejamento', async () => {
  const { withResponseSignal } = require('../backend/controllers/dashboardRequest');
  const { queryRead } = require('../backend/services/sqlReadRequest');
  const response = new EventEmitter();
  let cancelCount = 0;
  let rejectQuery;
  const request = {
    query() { return new Promise((_, reject) => { rejectQuery = reject; }); },
    cancel() { cancelCount++; rejectQuery(new Error('cancelled')); }
  };
  const result = withResponseSignal(response, (signal) => queryRead(request, 'SELECT 1', signal));
  response.emit('close');
  assert.equal(await result, undefined);
  assert.equal(cancelCount, 1);
  assert.equal(response.listenerCount('close'), 0);
});

test('POST/PUT planejamento valida UHE real da UG e origem/destino; mudanca de estado exige edicao',async()=>{
  const c=controller(planning);
  await assert.rejects(c.invoke('POST','/api/planning',{plantId:1,unitId:2}),e=>e.statusCode===403);
  await assert.rejects(c.invoke('PUT','/api/planning/2',{unitId:1}),e=>e.statusCode===403);
  await assert.rejects(c.invoke('PUT','/api/planning/1',{unitId:2}),e=>e.statusCode===403);
  await assert.rejects(c.invoke('POST','/api/planning/2/state'),e=>e.statusCode===403);
  assert.equal(c.calls.length,0);
  assert.equal((await c.invoke('POST','/api/planning',{unitId:1})).status,201);
});
test('risco transferido exige edicao na origem e no destino, independentemente do JSON',async()=>{
  const c=controller({admin:false,permissions:[row('ENGENHARIA',1,'VISUALIZAR','CONTROLE_RISCOS'),row('ENGENHARIA',1,'EDITAR','CONTROLE_RISCOS')]});
  await assert.rejects(c.invoke('PUT','/api/risks/2',{UHE_ID:1}),e=>e.statusCode===403);
  await assert.rejects(c.invoke('PUT','/api/risks/1',{UHE_ID:2}),e=>e.statusCode===403);
  assert.equal(c.calls.length,0);
});
test('sem perfil nao acessa API; consulta direta a UHE nao autorizada e recusada',async()=>{
  await assert.rejects(controller({admin:false,permissions:[]}).invoke('GET','/api/planning'),e=>e.statusCode===403);
  const c=controller(planning);
  await assert.rejects(c.invoke('GET','/api/availability/schedules?plant=3&year=2026'),e=>e.statusCode===403);
  await assert.rejects(c.invoke('GET','/api/forced-outages/1'),e=>e.statusCode===403);
  assert.equal(c.calls.length,0);
});
test('servidor protege paginas/Settings inclusive caminhos codificados, mantendo index livre para logados',async()=>{
  let handler;
  let user={id:'2',admin:false};
  const s=service({listUserPermissions:async()=>[]});
  const root=path.resolve(__dirname,'..');
  const serverPath=path.join(root,'server.js');
  const requireFromServer=createRequire(serverPath);
  const context={__dirname:root,URL,Buffer,process:{env:{},on(){}},console:{log(){},error(){}},require:name=>{
    if(name==='node:http')return {createServer:fn=>{handler=fn;return {listen(){}};}};
    if(name==='node:path')return path;
    if(name==='node:fs')return {stat:(_,callback)=>callback(null,{isFile:()=>true,size:4,mtimeMs:1}),createReadStream:()=>({on(){return this;},pipe:res=>res.end('page')})};
    if(name==='dotenv')return {config(){}};
    if(name.includes('readCache'))return {executiveCache:{clear(){}}};
    if(name.includes('dashboardController'))return {handleApiRequest:async()=>false};
    if(name.includes('authController'))return {authenticateRequest:async()=>user};
    if(name.includes('authorizationService'))return s;
    if(name.includes('config/auth'))return {getAuthConfig(){return {};}};
    return requireFromServer(name);
  }};
  vm.runInNewContext(fs.readFileSync(serverPath,'utf8'),context);
  async function get(url) {
    const response={status:0,headers:{},setHeader(name,value){this.headers[name]=value;},writeHead(status,headers){this.status=status;this.headers=headers;},end(body){this.body=body;}};
    await handler({url,method:'GET',headers:{host:'localhost'}},response);return response;
  }
  assert.equal((await get('/index.html')).status,200);
  const oldOutages = await get('/forced-outages.html');
  assert.equal(oldOutages.status,302);
  assert.equal(oldOutages.headers.Location,'/failure-bank.html?view=current-year#events-title');
  assert.equal((await get(oldOutages.headers.Location)).status,403);
  for(const pathname of ['/settings.html','/%73ettings.html','/%2fsettings.html','/settings.HTML','/planning.html','/risks.html','/api/settings/uhes'])assert.equal((await get(pathname)).status,403,pathname);
  for(const pathname of ['/%5csettings.html','/settings.html.','/settings.html%20','/settings.html::$DATA'])assert.equal((await get(pathname)).status,400,pathname);
  user={id:'1',admin:true};assert.equal((await get('/planning.html')).status,200);
  user=null;assert.equal((await get('/index.html')).status,302);
  assert.equal((await get('/api/planning')).status,401);
});
