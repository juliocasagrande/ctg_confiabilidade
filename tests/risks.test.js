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
  return { ...context.module.exports,calls };
}
const payload = () => ({ UHE_ID:2,ANO_ABERTURA:2026,ID_RISCO:'RC-TEST',SOBRESSALENTE:false,CRITICIDADE:true });

test('cadastro vincula texto como parâmetro, valida hierarquia e serializa o novo ID',async()=>{
  const repo = repository({ recordset:[{ id:500 }] });
  const input = { ...payload(),DESVIO:"Texto ' com SQL;", ID:9999, unknown:'ignored' };
  assert.equal((await repo.saveRisk(null,input)).id,500);
  const call = repo.calls[0];
  assert.equal(call.inputs.DESVIO,input.DESVIO);
  assert.equal(call.inputs.id,null);
  assert.equal(call.inputs.unknown,undefined);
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
  for (const change of [{UHE_ID:''},{ANO_ABERTURA:10000},{EQUIPAMENTO:'x'.repeat(201)},{CRITICIDADE:'false'},{RISCO_ID:'1;DROP TABLE'}]) {
    await assert.rejects(repo.saveRisk(293,{...payload(),...change}),error=>error.statusCode===400);
  }
});
test('formulário inexistente retorna 404',async()=>{
  const repo = repository({ recordsets:[[],[],...Array.from({length:10},()=>[])] });
  await assert.rejects(repo.getRiskForm(999999),error=>error.statusCode===404);
});
test('lista respeita ordem, colore risco e não cria links para protocolos inseguros',()=>{
  function node() { return { children:[],style:{},classList:{add(){}},append(...items){this.children.push(...items);},replaceChildren(...items){this.children=items;},setAttribute(){},addEventListener(){} }; }
  const nodes = {};
  const context = { URL, initializeRiskForm:()=>()=>{}, replaceLocalIcons(){}, initializeAuthenticatedPage:()=>new Promise(()=>{}), document:{ querySelector:key=>nodes[key] ||= node(), createElement:node } };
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
  assert.equal(cells[18].children[0].textContent,'Editar');
  assert.equal(context.riskColor(16711680),'#ff0000');
  assert.equal(context.riskColor(null),null);
});
