const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('migration 009 cria o módulo Simulador FID com as três permissões e perfis dedicados', () => {
  const sql = read('backend/migrations/009_add_planning_granular_permissions.sql');
  assert.match(sql, /'SIMULADOR_FID'/);
  for (const code of ['VISUALIZAR', 'SALVAR_CENARIO', 'GRAVAR_PRODUCAO']) assert.match(sql, new RegExp(`'${code}'`));
  for (const profile of ['SIMULADOR', 'PUBLICADOR_FID']) assert.match(sql, new RegExp(`'${profile}'`));
});

test('migration 021 cria a aplicação Engenharia com os módulos Simulador FID e Lakehouse', () => {
  const sql = read('backend/migrations/021_create_engenharia_application.sql');
  for (const token of [
    "'ENGENHARIA'",
    "'SIMULADOR_FID'",
    "'LAKEHOUSE'",
    "'VISUALIZAR'",
    "'SALVAR_CENARIO'",
    "'GRAVAR_PRODUCAO'",
    "'SAUDE_PI_MDM'",
    "'GERENCIAR_CATALOGO'",
    "'LAKEHOUSE_DADOS'",
    "'ADMINISTRAR_LAKEHOUSE'",
    "'SIMULADOR'",
    "'PUBLICADOR_FID'"
  ]) {
    assert.match(sql, new RegExp(token));
  }
});

test('API e tela do Simulador FID avaliam salvar/efetivar em ENGENHARIA/SIMULADOR_FID', () => {
  const controller = read('backend/controllers/dashboardController.js');
  assert.match(controller, /const FID_APP = 'ENGENHARIA'/);
  assert.match(controller, /const FID_MODULE = 'SIMULADOR_FID'/);
  assert.doesNotMatch(controller, /'(?:SALVAR_CENARIO|GRAVAR_PRODUCAO)'\s*\)/, 'toda checagem deve informar o módulo');
  const page = read('public/js/fid-simulator.js');
  assert.doesNotMatch(page, /canAccess\('PLANEJAMENTO', '(?:SALVAR_CENARIO|GRAVAR_PRODUCAO)'\s*(?:,\s*[\w.]+)?\)/);
});

test('cards de Configurações usam o padding padrão da aplicação', () => {
  assert.match(read('public/css/themes-CTG.css'), /--card-padding:\s*18px/);
  const css = read('public/css/settings.css');
  assert.match(css, /#ons-sync-settings,\s*#mpp-config-settings\s*\{\s*padding:\s*var\(--card-padding\)/);
});
