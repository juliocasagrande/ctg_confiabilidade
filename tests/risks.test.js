const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

function repository(result) {
  const calls = [];
  const database = { sql:{ Int:'int',Bit:'bit',MAX:-1,NVarChar:n=>n }, getPool:async()=>({ request() {
    const call = { inputs:{} }; calls.push(call);
    return { input(key,type,value) { call.inputs[key] = value; return this; }, async query(query) { call.query = query; return result; } };
  } }) };
  const context = { module:{ exports:{} }, require:name=>name === '../config/database' ? database : require('../backend/repositories/riskRepository') };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../backend/repositories/riskEditRepository.js'),'utf8'),context);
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
  for (const change of [{UHE_ID:''},{EQUIPAMENTO:'x'.repeat(201)},{CRITICIDADE:'false'},{RISCO_ID:'1;DROP TABLE'}]) {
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
  function node() { return {children:[],value:'',classList:{add(){}},append(...items){this.children.push(...items);},replaceChildren(...items){this.children=items;},addEventListener(){},reset(){},showModal(){this.open=true;}}; }
  const nodes={};
  const catalogs={UHE_ID:[{ID:1,NOME:'UHE'}],SISTEMA_ID:[{ID:2,NOME:''}],LOCALIZACAO_ID:[{ID:10,NOME:'Local',UHE_ID:1,SISTEMA_ID:2}],SUBSISTEMA_ID:[{ID:3,NOME:'',SISTEMA_ID:2}]};
  const context={canAccess:()=>true,getJson:async()=>({item:null,catalogs,currentYear:2026}),Option:function(text,value){this.text=text;this.value=value;},document:{querySelector:key=>nodes[key] ||= node(),createElement:node}};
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
