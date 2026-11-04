const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const classificationContext = {};
vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../public/js/risk-classification.mjs'),'utf8').replace('export function classifyRisk','function classifyRisk'),classificationContext);
const { classifyRisk } = classificationContext;
function riskCatalogs() {
  return {
    UHE_ID:[{ID:2,NOME:'UHE'}], SISTEMA_ID:[{ID:1,NOME:'Sistema'}],
    LOCALIZACAO_ID:[{ID:10,NOME:'Local',UHE_ID:2,SISTEMA_ID:1}],
    SUBSISTEMA_ID:[{ID:1,NOME:'Subsistema A',SISTEMA_ID:1,CRITICIDADE:'A'},{ID:3,NOME:'Subsistema C',SISTEMA_ID:1,CRITICIDADE:'C'}],
    PROBABILIDADE_ID:[{ID:0,NOME:'Não Informada',PONTUACAO:6},...['Muito Provável','Provável','Possível','Improvável','Raro'].map((NOME,i)=>({ID:i+1,NOME,PONTUACAO:5-i}))],
    CONSEQUENCIA_ID:[{ID:0,NOME:'Não Informada',PONTUACAO:10},...['Muito Crítico','Crítico','Importante','Moderado','Aceitável'].map((NOME,i)=>({ID:i+1,NOME,PONTUACAO:9-2*i}))],
    CRITICIDADE_SUBSISTEMA:['A','B','C','D','E'].map((CRITICIDADE,i)=>({CRITICIDADE,PESO:5-i})),
    RISCO_ID:['Muito Baixo','Baixo','Médio','Alto','Muito Alto'].map((NOME,i)=>({ID:i+1,NOME,MIN:i===0?0:i*45+1,MAX:i===4?999:(i+1)*45,COR:[8288,1023701,16776960,'4294950912',16711680][i]}))
  };
}

function repository(result, classificationCatalogs = riskCatalogs()) {
  const calls = [];
  const database = { sql:{ Int:'int',Bit:'bit',MAX:-1,NVarChar:n=>n }, getPool:async()=>({ request() {
    const call = { inputs:{} };
    return { input(key,type,value) { call.inputs[key] = value; return this; }, async query(query) {
      if (query.includes('SELECT ID,CRITICIDADE FROM')) return {recordsets:['SUBSISTEMA_ID','PROBABILIDADE_ID','CONSEQUENCIA_ID','CRITICIDADE_SUBSISTEMA','RISCO_ID'].map(key=>classificationCatalogs[key])};
      call.query = query; calls.push(call); return result;
    } };
  } }) };
  const context = { classifyRisk, module:{ exports:{} }, require:name=>name === '../config/database' ? database : require('../backend/repositories/riskRepository') };
  const source = fs.readFileSync(path.join(__dirname,'../backend/repositories/riskEditRepository.js'),'utf8').replace("await import('../../public/js/risk-classification.mjs')",'({ classifyRisk:globalThis.classifyRisk })');
  vm.runInNewContext(source,context);
  const exported = context.module.exports;
  return { ...exported,saveRisk:(id,payload,user = {id:'7'})=>exported.saveRisk(id,payload,user),calls };
}
const payload = () => ({ UHE_ID:2,ANO_ABERTURA:2026,ID_RISCO:'RC-TEST',ESPECIALIDADE_ID:1,SOBRESSALENTE:false,CRITICIDADE:true });

test('cadastro vincula texto como parâmetro, valida hierarquia e serializa o novo ID',async()=>{
  const repo = repository({ recordset:[{ id:500 }] });
  const input = { ...payload(),DESVIO:"Texto ' com SQL;", ID:9999, unknown:'ignored' };
  assert.equal((await repo.saveRisk(null,input)).id,500);
  const call = repo.calls[0];
  assert.equal(call.inputs.DESVIO,input.DESVIO);
  assert.equal(call.inputs.id,null);
  assert.equal(call.inputs.unknown,undefined);
  assert.equal(call.inputs.ID_RISCO,undefined);
  assert.equal(call.inputs.ANO_ABERTURA,repo.currentRiskYear());
  assert.match(call.query,/UPDLOCK,HOLDLOCK/);
  assert.match(call.query,/PERF_CONTROLE_RISCO_NUMERACAO/);
  assert.match(call.query,/CONCAT\('RC-',@sigla,'-',@ANO_ABERTURA,'-',@abreviacao/);
  assert.match(call.query,/TABLOCKX,HOLDLOCK/);
  assert.match(call.query,/UHE_ID=@UHE_ID/);
  assert.match(call.query,/S.SISTEMA_ID=L.SISTEMA_ID/);
  assert.doesNotMatch(call.query,/Texto ' com SQL/);
});
test('edição usa o ID da rota e rejeita valores inválidos antes da gravação',async()=>{
  const repo = repository({ recordset:[{ id:293 }] });
  await repo.saveRisk('293',payload());
  assert.equal(repo.calls[0].inputs.id,293);
  assert.match(repo.calls[0].query,/WHERE ID=@id/);
  assert.equal(repo.calls[0].inputs.ID_RISCO,undefined);
  assert.equal(repo.calls[0].inputs.ANO_ABERTURA,undefined);
  assert.doesNotMatch(repo.calls[0].query,/SET ID_RISCO=/);
  assert.doesNotMatch(repo.calls[0].query,/ANO_ABERTURA=@ANO_ABERTURA/);
  for (const change of [{UHE_ID:''},{EQUIPAMENTO:'x'.repeat(201)},{CRITICIDADE:'false'},{PROBABILIDADE_ID:'1;DROP TABLE'}]) {
    await assert.rejects(repo.saveRisk(293,{...payload(),...change}),error=>error.statusCode===400);
  }
});

test('cadastro ignora código e ano enviados pelo cliente e exige especialidade',async()=>{
  const repo=repository({recordset:[{id:500,code:'RC-JUP-2026-ELE-119'}]});
  await repo.saveRisk(null,{...payload(),ID_RISCO:'FORJADO',ANO_ABERTURA:1999});
  assert.equal(repo.calls[0].inputs.ID_RISCO,undefined);
  assert.equal(repo.calls[0].inputs.ANO_ABERTURA,repo.currentRiskYear());
  await assert.rejects(repo.saveRisk(null,{...payload(),ESPECIALIDADE_ID:''}),error=>error.statusCode===400);
});
test('formulário inexistente retorna 404',async()=>{
  const repo = repository({ recordsets:[[],[],...Array.from({length:10},()=>[])] });
  await assert.rejects(repo.getRiskForm(999999),error=>error.statusCode===404);
});

test('auditoria usa apenas o usuário autenticado, preserva criação e exige sessão',async()=>{
  const repo=repository({recordset:[{id:500}]});
  const forged={...payload(),CRIADO_POR:999,CRIADO_EM:'1900-01-01',ALTERADO_POR:999,ALTERADO_EM:'1900-01-01',actor:999};
  await repo.saveRisk(null,forged,{id:'42'});
  assert.equal(repo.calls[0].inputs.actor,42);
  assert.equal(repo.calls[0].inputs.CRIADO_POR,undefined);
  assert.equal(repo.calls[0].inputs.CRIADO_EM,undefined);
  assert.match(repo.calls[0].query,/VALUES \(@id,@codigo,@actor,SYSUTCDATETIME\(\)/);
  await repo.saveRisk(500,forged,{id:'43'});
  assert.equal(repo.calls[1].inputs.actor,43);
  assert.match(repo.calls[1].query,/ALTERADO_POR=@actor,ALTERADO_EM=SYSUTCDATETIME\(\)/);
  const update=repo.calls[1].query.split('UPDATE dbo.PERF_CONTROLE_RISCO SET')[1];
  assert.doesNotMatch(update,/CRIADO_POR=|CRIADO_EM=/);
  const count=repo.calls.length;
  for (const user of [null,{}, {id:'invalido'}]) await assert.rejects(repo.saveRisk(null,forged,user),error=>error.statusCode===401);
  assert.equal(repo.calls.length,count);
});
test('lista respeita ordem, colore risco e não cria links para protocolos inseguros',()=>{
  function node() { return { children:[],style:{},classList:{add(){}},append(...items){this.children.push(...items);},replaceChildren(...items){this.children=items;},setAttribute(){},addEventListener(){} }; }
  const nodes = {};
  const context = { canAccess:()=>true, URL, initializeRiskForm:()=>()=>{}, replaceLocalIcons(){}, initializeAuthenticatedPage:()=>new Promise(()=>{}), document:{ querySelector:key=>nodes[key] ||= node(), createElement:node } };
  const source = fs.readFileSync(path.join(__dirname,'../public/js/risks.js'),'utf8').replace(/^import .*;\r?\n/gm,'').replace('export function riskColor','function riskColor');
  vm.runInNewContext(source,context);
  vm.runInNewContext(`data.items=[{code:'RC',year:2026,status:'Aberto',statusNotes:'Nota',risk:'Alto',riskColor:4294950912,evidence:'javascript:alert(1)'}]; renderRows();`,context);
  const cells = nodes['#risk-body'].children[0].children;
  assert.equal(cells.length,19);
  assert.equal(cells[2].textContent,'Aberto');
  assert.equal(cells[3].textContent,'Nota');
  assert.equal(cells[12].textContent,'Alto');
  assert.equal(cells[12].style.backgroundColor,'#ffc000');
  assert.equal(cells[17].children.length,0);
  assert.match(cells[18].children[0].className,/risk-edit-button/);
  assert.equal(cells[18].children[0].children.length,1);
  assert.equal(context.riskColor(16711680),'#ff0000');
  assert.equal(context.riskColor(null),null);
});

test('árvore agrupa três níveis, filtra pela localização e abre inclusão contextual',()=>{
  function node() { return {children:[],events:{},style:{},classList:{add(){}},append(...items){this.children.push(...items);},replaceChildren(...items){this.children=items;},setAttribute(){},addEventListener(name,fn){this.events[name]=fn;} }; }
  const nodes={}; let opened;
  const context={canAccess:()=>true,URL,initializeRiskForm:()=> (...args)=>{opened=args;},replaceLocalIcons(){},initializeAuthenticatedPage:()=>new Promise(()=>{}),document:{querySelector:key=>nodes[key] ||= node(),createElement:node}};
  const source=fs.readFileSync(path.join(__dirname,'../public/js/risks.js'),'utf8').replace(/^import .*;\r?\n/gm,'').replace('export function riskColor','function riskColor');
  vm.runInNewContext(source,context);
  vm.runInNewContext(`data.locations=[
    {plantId:1,systemId:2,systemName:'Sistema',locationId:10,locationName:'Local A',subsystemId:3,subsystemName:'Sub A'},
    {plantId:1,systemId:2,systemName:'Sistema',locationId:10,locationName:'Local A',subsystemId:4,subsystemName:'Sub B'},
    {plantId:1,systemId:2,systemName:'Sistema',locationId:20,locationName:'Local B',subsystemId:3,subsystemName:'Sub A'}
  ]; data.items=[{id:1,locationId:10,subsystemId:3},{id:2,locationId:20,subsystemId:3}]; renderTree();`,context);
  const system=nodes['#risk-tree'].children[1];
  const locations=system.children[1].children;
  assert.equal(locations.length,2);
  const subsystems=locations[0].children[0].children[1].children;
  assert.equal(subsystems.length,2);
  subsystems[0].children[0].events.click();
  assert.equal(nodes['#risk-body'].children.length,1);
  subsystems[0].children[1].events.click();
  assert.equal(opened[0],null);
  assert.equal(opened[1].UHE_ID,1);
  assert.equal(opened[1].SISTEMA_ID,2);
  assert.equal(opened[1].LOCALIZACAO_ID,10);
  assert.equal(opened[1].SUBSISTEMA_ID,3);
});

test('novo risco recebe os quatro campos da árvore e mantém edição preenchida pelo registro',async()=>{
  function node() { return {children:[],value:'',style:{},setAttribute(){},classList:{add(){}},append(...items){this.children.push(...items);},replaceChildren(...items){this.children=items;},addEventListener(){},reset(){},showModal(){this.open=true;}}; }
  const nodes={};
  const catalogs={UHE_ID:[{ID:1,NOME:'UHE'}],SISTEMA_ID:[{ID:2,NOME:''}],LOCALIZACAO_ID:[{ID:10,NOME:'Local',UHE_ID:1,SISTEMA_ID:2}],SUBSISTEMA_ID:[{ID:3,NOME:'',SISTEMA_ID:2}]};
  const context={classifyRisk,canAccess:()=>true,getJson:async()=>({item:null,catalogs,currentYear:2026}),Option:function(text,value){this.text=text;this.value=value;},document:{querySelector:key=>nodes[key] ||= node(),createElement:node}};
  const source=fs.readFileSync(path.join(__dirname,'../public/js/risk-form.js'),'utf8').replace(/^import .*;\r?\n/gm,'').replace('export function initializeRiskForm','function initializeRiskForm');
  vm.runInNewContext(source,context);
  const open=context.initializeRiskForm(()=>{},()=>({plant:'9',year:'2024'}));
  await open(null,{UHE_ID:1,SISTEMA_ID:2,LOCALIZACAO_ID:10,SUBSISTEMA_ID:3,systemName:'Ativo sistema',subsystemName:'Ativo subsistema'});
  const inputs=Object.fromEntries(nodes['#risk-form-fields'].children.map(label=>{const input=label.children[1];return [input.name,input];}));
  assert.equal(inputs.UHE_ID.value,'1');
  assert.equal(inputs.SISTEMA_ID.value,'2');
  assert.equal(inputs.LOCALIZACAO_ID.value,'10');
  assert.equal(inputs.SUBSISTEMA_ID.value,'3');
  assert.equal(inputs.ID_RISCO.readOnly,true);
  assert.equal(inputs.ANO_ABERTURA.readOnly,true);
  assert.equal(inputs.ANO_ABERTURA.value,2026);
  assert.equal(inputs.ESPECIALIDADE_ID.required,true);
  assert.equal(inputs.SISTEMA_ID.children[1].text,'Ativo sistema');
  assert.equal(inputs.SUBSISTEMA_ID.children[1].text,'Ativo subsistema');
  context.getJson=async()=>({item:{UHE_ID:1,LOCALIZACAO_ID:10,SUBSISTEMA_ID:3,
    CRIADO_POR:7,CRIADO_POR_NOME:'Pessoa criadora',CRIADO_EM:'2026-10-23T13:00:00.000Z'},catalogs});
  await open(123);
  assert.equal(inputs.LOCALIZACAO_ID.value,'10');
  assert.equal(nodes['#risk-dialog-title'].textContent,'Editar risco');
  assert.equal(nodes['#risk-audit'].hidden,false);
  assert.match(nodes['#risk-audit'].children[0].textContent,/Pessoa criadora \(7\)/);
  assert.match(nodes['#risk-audit'].children[0].textContent,/10:00:00/);
  assert.match(nodes['#risk-audit'].children[1].textContent,/não registrado/);
});

test('classificação usa PONTUACAO e PESO, inclusive Não Informada, sem confundir IDs com pesos',()=>{
  const catalogs = riskCatalogs();
  const values = {SUBSISTEMA_ID:1,PROBABILIDADE_ID:3,CONSEQUENCIA_ID:1};
  const example = classifyRisk(catalogs,values);
  assert.equal(example.score,135);
  assert.equal(example.riskName,'Médio');
  assert.equal(example.riskId,3);
  for (const row of catalogs.CRITICIDADE_SUBSISTEMA) {
    catalogs.SUBSISTEMA_ID[0].CRITICIDADE = row.CRITICIDADE;
    for (const probability of catalogs.PROBABILIDADE_ID) {
      for (const consequence of catalogs.CONSEQUENCIA_ID) {
        const result = classifyRisk(catalogs,{...values,PROBABILIDADE_ID:probability.ID,CONSEQUENCIA_ID:consequence.ID});
        const score = probability.PONTUACAO * consequence.PONTUACAO * row.PESO;
        assert.equal(result.score,score);
        assert.equal(result.riskId,score<=45?1:score<=90?2:score<=135?3:score<=180?4:5);
        assert.equal(result.error,'');
      }
    }
  }
  catalogs.SUBSISTEMA_ID[0].CRITICIDADE = ' A ';
  const unknown = classifyRisk(catalogs,{...values,PROBABILIDADE_ID:0,CONSEQUENCIA_ID:'0'});
  assert.equal(unknown.score,300);
  assert.equal(unknown.riskName,'Muito Alto');
});

test('classificação respeita limites inclusivos e limpa resultados incompletos ou inválidos',()=>{
  const catalogs = riskCatalogs();
  const values = {SUBSISTEMA_ID:1,PROBABILIDADE_ID:3,CONSEQUENCIA_ID:1};
  catalogs.CRITICIDADE_SUBSISTEMA[0].PESO = 1;
  catalogs.CONSEQUENCIA_ID.find(row=>row.ID===1).PONTUACAO = 1;
  for (const [score,id] of [[1,1],[45,1],[46,2],[90,2],[91,3],[135,3],[136,4],[180,4],[181,5],[225,5],[300,5]]) {
    catalogs.PROBABILIDADE_ID.find(row=>row.ID===3).PONTUACAO = score;
    assert.equal(classifyRisk(catalogs,values).riskId,id);
  }
  const pending = classifyRisk(catalogs,{...values,CONSEQUENCIA_ID:''});
  assert.equal(pending.criticality,'A');
  assert.equal(pending.riskId,null);
  assert.equal(pending.error,'');
  assert.equal(classifyRisk(catalogs,{...values,SUBSISTEMA_ID:''}).criticality,'');
  catalogs.PROBABILIDADE_ID.find(row=>row.ID===3).PONTUACAO = null;
  assert.match(classifyRisk(catalogs,values).error,/pesos/);
  catalogs.PROBABILIDADE_ID.find(row=>row.ID===3).PONTUACAO = 3;
  catalogs.RISCO_ID = [];
  assert.match(classifyRisk(catalogs,values).error,/classificação/);
});

test('gravação recalcula campos derivados e ignora classificações enviadas pelo cliente',async()=>{
  const repo = repository({recordset:[{id:500}]});
  for (const id of [null,500]) {
    await repo.saveRisk(id,{...payload(),SUBSISTEMA_ID:1,PROBABILIDADE_ID:3,CONSEQUENCIA_ID:1,
      RISCO_ID:'forjado',CRITICIDADE_SUBSISTEMA:'E'.repeat(20)});
    const call = repo.calls.at(-1);
    assert.equal(call.inputs.RISCO_ID,3);
    assert.equal(call.inputs.CRITICIDADE_SUBSISTEMA,'A');
  }
  await repo.saveRisk(null,{...payload(),SUBSISTEMA_ID:1,PROBABILIDADE_ID:0,CONSEQUENCIA_ID:0});
  assert.equal(repo.calls.at(-1).inputs.RISCO_ID,5);
  await repo.saveRisk(500,{...payload(),SUBSISTEMA_ID:3,PROBABILIDADE_ID:'',CONSEQUENCIA_ID:1,RISCO_ID:5});
  assert.equal(repo.calls.at(-1).inputs.RISCO_ID,null);
  assert.equal(repo.calls.at(-1).inputs.CRITICIDADE_SUBSISTEMA,'C');
  const catalogs = riskCatalogs();
  catalogs.CRITICIDADE_SUBSISTEMA = [];
  const invalid = repository({},catalogs);
  await assert.rejects(invalid.saveRisk(null,{...payload(),SUBSISTEMA_ID:1,PROBABILIDADE_ID:3,CONSEQUENCIA_ID:1}),error=>error.statusCode===400);
  assert.equal(invalid.calls.length,0);
});

test('formulário recalcula na abertura e nas trocas, mantém campos somente leitura e não envia valores derivados',async()=>{
  function node() { return {children:[],events:{},value:'',style:{},setAttribute(){},classList:{add(){}},append(...items){this.children.push(...items);},replaceChildren(...items){this.children=items;},addEventListener(event,fn){this.events[event]=fn;},reset(){},showModal(){this.open=true;},close(){this.open=false;}}; }
  const nodes = {};
  let submitted;
  const catalogs = riskCatalogs();
  let item = {UHE_ID:2,LOCALIZACAO_ID:10,SUBSISTEMA_ID:1,PROBABILIDADE_ID:3,CONSEQUENCIA_ID:1,
    CRITICIDADE_SUBSISTEMA:'E',RISCO_ID:1};
  const context = {classifyRisk,canAccess:()=>true,getJson:async()=>({item,catalogs,currentYear:2026}),
    fetch:async(url,options)=>{submitted=JSON.parse(options.body);return {ok:true,json:async()=>({})};},
    Option:function(text,value){this.text=text;this.value=value;},
    document:{querySelector:key=>nodes[key] ||= node(),createElement:node}};
  const source = fs.readFileSync(path.join(__dirname,'../public/js/risk-form.js'),'utf8').replace(/^import .*;\r?\n/gm,'').replace('export function initializeRiskForm','function initializeRiskForm');
  vm.runInNewContext(source,context);
  const open = context.initializeRiskForm(()=>{},()=>({plant:'2'}));
  await open(123);
  const order = nodes['#risk-form-fields'].children.map(label=>label.children[1].name);
  const inputs = Object.fromEntries(nodes['#risk-form-fields'].children.map(label=>[label.children[1].name,label.children[1]]));
  const indicator = nodes['#risk-form-fields'].children.find(label=>label.children[1].name==='RISCO_ID').children[2];
  assert.equal(order.indexOf('ESPECIALIDADE_ID'),order.indexOf('EQUIPAMENTO')+1);
  assert.equal(order.indexOf('CRITICIDADE_SUBSISTEMA'),order.indexOf('SUBSISTEMA_ID')+1);
  assert.equal(inputs.CRITICIDADE_SUBSISTEMA.readOnly,true);
  assert.equal(inputs.RISCO_ID.readOnly,true);
  assert.equal(inputs.CRITICIDADE_SUBSISTEMA.value,'A');
  assert.equal(inputs.RISCO_ID.value,'Médio');
  assert.equal(indicator.style.backgroundColor,'#ffff00');
  assert.equal(indicator.hidden,false);
  inputs.SUBSISTEMA_ID.value = '3'; inputs.SUBSISTEMA_ID.events.change();
  assert.equal(inputs.CRITICIDADE_SUBSISTEMA.value,'C');
  assert.equal(inputs.RISCO_ID.value,'Baixo');
  assert.equal(indicator.style.backgroundColor,'#0f9ed5');
  inputs.PROBABILIDADE_ID.value = '5'; inputs.PROBABILIDADE_ID.events.change();
  assert.equal(inputs.RISCO_ID.value,'Muito Baixo');
  inputs.CONSEQUENCIA_ID.value = '0'; inputs.CONSEQUENCIA_ID.events.change();
  inputs.PROBABILIDADE_ID.value = '0'; inputs.PROBABILIDADE_ID.events.change();
  assert.equal(inputs.RISCO_ID.value,'Alto');
  assert.equal(indicator.style.backgroundColor,'#ffc000');
  await nodes['#risk-form'].events.submit({preventDefault(){}});
  assert.equal(Object.hasOwn(submitted,'RISCO_ID'),false);
  assert.equal(Object.hasOwn(submitted,'CRITICIDADE_SUBSISTEMA'),false);
  assert.equal(submitted.PROBABILIDADE_ID,'0');
  item = null;
  await open(null,{UHE_ID:2,SISTEMA_ID:1,LOCALIZACAO_ID:10,SUBSISTEMA_ID:1});
  assert.equal(inputs.CRITICIDADE_SUBSISTEMA.value,'A');
  assert.equal(inputs.RISCO_ID.value,'');
  assert.equal(indicator.hidden,true);
  assert.equal(indicator.style.backgroundColor,'');
  inputs.PROBABILIDADE_ID.value = '3'; inputs.CONSEQUENCIA_ID.value = '1'; inputs.CONSEQUENCIA_ID.events.change();
  assert.equal(inputs.RISCO_ID.value,'Médio');
  inputs.SISTEMA_ID.value = ''; inputs.SISTEMA_ID.events.change();
  assert.equal(inputs.CRITICIDADE_SUBSISTEMA.value,'');
  assert.equal(inputs.RISCO_ID.value,'');
});
