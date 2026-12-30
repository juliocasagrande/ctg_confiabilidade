'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

function loadModule(relPath, mockRequire) {
  const fullPath = path.resolve(__dirname, '..', relPath);
  const localRequire = createRequire(fullPath);
  const context = {
    module: { exports: {} },
    exports: {},
    require: (name) => (mockRequire && mockRequire(name)) || localRequire(name),
    __dirname: path.dirname(fullPath),
    __filename: fullPath,
    console,
    process,
    URL,
    Buffer,
    setTimeout,
    clearTimeout
  };
  context.exports = context.module.exports;
  vm.runInNewContext(fs.readFileSync(fullPath, 'utf8'), context);
  return context.module.exports;
}

test('buildEngenhariaTree espelha exatamente as seções e submenus da sidebar', async () => {
  const { buildEngenhariaTree, getEngenhariaModuleNotice } = await import('../public/js/engenharia-access-tree.mjs');
  const modules = [
    { id: 1, code: 'MANUTENCAO_CRONOGRAMA', name: 'Cronograma', active: true },
    { id: 2, code: 'MANUTENCAO_INDICADORES', name: 'Indicadores', active: true },
    { id: 3, code: 'MANUTENCAO_BACKLOG', name: 'Backlog', active: true },
    { id: 4, code: 'MANUTENCAO_HORIMETRO_UGS', name: 'Horímetro UGs', active: true },
    { id: 5, code: 'ANALISE_PARADAS', name: 'Análise de Paradas', active: true },
    { id: 6, code: 'ANALISE_FALHAS', name: 'Análise de Falhas', active: true },
    { id: 7, code: 'BANCO_FALHAS', name: 'Banco de Falhas', active: true },
    { id: 8, code: 'DESEMPENHO_DISPONIBILIDADE', name: 'Disponibilidade', active: true },
    { id: 9, code: 'PREVIA_SAGER', name: 'Prévia SAGER', active: true },
    { id: 10, code: 'DESEMPENHO_PROJECAO_AJI', name: 'Projeção de AjI', active: true },
    { id: 11, code: 'SIMULADOR_FID', name: 'Simulador ID', active: true },
    { id: 12, code: 'SIMULADOR_COMPARADOR', name: 'Comparador Cenários', active: true },
    { id: 13, code: 'SIMULADOR_PLANEJAMENTO', name: 'Planejamento', active: true },
    { id: 14, code: 'SIMULADOR_ESTOCASTICA', name: 'Análise Estocástica', active: true },
    { id: 15, code: 'SIMULADOR_OTIMIZADOR', name: 'Otimizador Manut', active: true },
    { id: 16, code: 'FATOR_UTILIZACAO_UGS', name: 'Fator Utilização UGs', active: true },
    { id: 17, code: 'CONTROLE_RISCOS', name: 'Controle de Riscos', active: true },
    { id: 18, code: 'LAKEHOUSE', name: 'Lakehouse', active: true },
    { id: 19, code: 'CUSTOM_EXTRA', name: 'Módulo Futuro', active: true }
  ];

  const tree = buildEngenhariaTree(modules);
  assert.deepEqual(tree.map((s) => s.label), ['Disponibilidade & FID', 'Engenharia', 'Outros módulos']);
  assert.deepEqual(tree[0].groups.map((g) => g.label), ['Manutenção', 'Análise de Eventos', 'Desempenho', 'Simulador ID']);
  assert.deepEqual(tree[0].groups[0].modules.map((m) => m.code), [
    'MANUTENCAO_CRONOGRAMA',
    'MANUTENCAO_INDICADORES',
    'MANUTENCAO_BACKLOG',
    'MANUTENCAO_HORIMETRO_UGS'
  ]);
  assert.deepEqual(tree[0].groups[1].modules.map((m) => m.code), [
    'ANALISE_PARADAS',
    'ANALISE_FALHAS',
    'BANCO_FALHAS'
  ]);
  assert.deepEqual(tree[0].groups[2].modules.map((m) => m.code), [
    'DESEMPENHO_DISPONIBILIDADE',
    'PREVIA_SAGER',
    'DESEMPENHO_PROJECAO_AJI'
  ]);
  assert.deepEqual(tree[0].groups[3].modules.map((m) => m.code), [
    'SIMULADOR_FID',
    'SIMULADOR_COMPARADOR',
    'SIMULADOR_PLANEJAMENTO',
    'SIMULADOR_ESTOCASTICA',
    'SIMULADOR_OTIMIZADOR'
  ]);
  assert.deepEqual(tree[1].modules.map((m) => m.code), [
    'FATOR_UTILIZACAO_UGS',
    'CONTROLE_RISCOS',
    'LAKEHOUSE'
  ]);
  assert.deepEqual(tree[2].modules.map((m) => m.code), ['CUSTOM_EXTRA']);

  assert.match(getEngenhariaModuleNotice('LAKEHOUSE'), /Júlio Lima Casagrande/);
  assert.match(getEngenhariaModuleNotice('SIMULADOR_FID'), /delegação manual/i);
  assert.match(getEngenhariaModuleNotice('FATOR_UTILIZACAO_UGS'), /não aparece na sidebar/i);
});

test('cada página do portal é liberada individualmente sob ENGENHARIA e bloqueada sem concessão', async () => {
  let permissions = [];
  const authService = loadModule('backend/services/authorizationService.js', (name) => {
    if (name.includes('authorizationRepository')) {
      return { listUserPermissions: async () => permissions };
    }
    return null;
  });

  const user = { id: '3001', admin: false };
  const pages = [
    ['/planning.html', 'MANUTENCAO_CRONOGRAMA'],
    ['/maintenance-indicators.html', 'MANUTENCAO_INDICADORES'],
    ['/maintenance-backlog.html', 'MANUTENCAO_BACKLOG'],
    ['/fid-plan-simulator.html', 'MANUTENCAO_HORIMETRO_UGS'],
    ['/availability.html', 'ANALISE_PARADAS'],
    ['/failure-analysis.html', 'ANALISE_FALHAS'],
    ['/failure-bank.html', 'BANCO_FALHAS'],
    ['/forecast.html', 'DESEMPENHO_DISPONIBILIDADE'],
    ['/aji-projection.html', 'DESEMPENHO_PROJECAO_AJI'],
    ['/fid-simulator.html', 'SIMULADOR_FID'],
    ['/fid-compare.html', 'SIMULADOR_COMPARADOR'],
    ['/fid-scenario-planning.html', 'SIMULADOR_PLANEJAMENTO'],
    ['/fid-stochastic.html', 'SIMULADOR_ESTOCASTICA'],
    ['/fid-calendar-optimizer.html', 'SIMULADOR_OTIMIZADOR'],
    ['/ug-status.html', 'FATOR_UTILIZACAO_UGS'],
    ['/risks.html', 'CONTROLE_RISCOS']
  ];

  // Sem nenhuma concessão, todas as páginas retornam 403
  for (const [page] of pages) {
    await assert.rejects(() => authService.authorizePage(user, page), { statusCode: 403 }, page);
  }

  // Conceder apenas Análise Estocástica libera somente /fid-stochastic.html
  permissions = [{ application: 'ENGENHARIA', module: 'SIMULADOR_ESTOCASTICA', plantId: 1, permission: 'VISUALIZAR' }];
  await authService.authorizePage(user, '/fid-stochastic.html');
  await assert.rejects(() => authService.authorizePage(user, '/fid-simulator.html'), { statusCode: 403 });
  await assert.rejects(() => authService.authorizePage(user, '/fid-compare.html'), { statusCode: 403 });

  // Lakehouse continua restrito apenas ao proprietário (1806), mesmo para outro ADMIN
  const otherAdmin = { id: '9999', admin: true };
  const owner = { id: '1806', admin: true };
  await assert.rejects(() => authService.authorizePage(otherAdmin, '/lakehouse.html'), { statusCode: 403 });
  await authService.authorizePage(owner, '/lakehouse.html');
});

test('authorizationRepository não concede permissões padrão automáticas para Simulador ID ou Fator Utilização UGs', () => {
  const repoSource = fs.readFileSync(path.resolve(__dirname, '..', 'backend', 'repositories', 'authorizationRepository.js'), 'utf8');
  assert.doesNotMatch(repoSource, /FATOR_UTILIZACAO_UGS/);
  assert.doesNotMatch(repoSource, /SIMULADOR_FID/);
});
