const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { test } = require('node:test');

function harness({ saved = null, sqlError = null, skipped = false } = {}) {
  const filename = path.resolve(__dirname, '../backend/services/onsSyncService.js');
  const realRequire = createRequire(filename);
  const files = new Map();
  const events = [];
  const timers = new Map();
  const statePath = path.join(path.resolve('/test-ons'), 'ons_sync_state.json');
  if (saved) files.set(statePath, JSON.stringify(saved));
  const context = vm.createContext({
    require(name) {
      if (name === 'node:fs') return {
        readFileSync(file) {
          if (!files.has(file)) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
          return files.get(file);
        }
      };
      if (name === 'node:fs/promises') return {
        async mkdir() {},
        async stat() { return { mtimeMs: Date.now() }; },
        async unlink(file) { files.delete(file); },
        async writeFile(file, value) { files.set(file, value); },
        async rename(from, to) {
          files.set(to, files.get(from));
          files.delete(from);
          events.push(to.endsWith('ons_snapshot.json') ? 'snapshot' : 'state');
        }
      };
      if (name === './readCache') return { clearAllCaches() {} };
      if (name === '../repositories/onsSyncRepository') return {
        async syncOnsDataToSqlServer() {
          events.push('sql');
          if (sqlError) throw new Error(sqlError);
          if (skipped) return { skipped: true, reason: 'SQL disabled' };
          return { skipped: false, parametros: {}, taxas: {}, kpiParametros: {} };
        }
      };
      return realRequire(name);
    },
    module: { exports: {} }, __dirname: path.dirname(filename),
    process: { pid: 1, env: { ONS_DATA_DIR: '/test-ons', ENG_ONS_WORKER: 'false' } }, console,
    setTimeout(fn, ms) { const timer = { fn, ms, unref() {} }; timers.set(timer, 'timeout'); return timer; },
    setInterval(fn, ms) { const timer = { fn, ms, unref() {} }; timers.set(timer, 'interval'); return timer; },
    clearTimeout(timer) { timers.delete(timer); }, clearInterval(timer) { timers.delete(timer); },
    events
  });
  vm.runInContext(fs.readFileSync(filename, 'utf8'), context, { filename });
  vm.runInContext(
    'downloadOnsFiles = async () => { events.push("download"); };' +
    'computeOnsDatasetFromParquets = async () => { events.push("compute"); return { mes_base: "2026-11", conciliacao_resumo: { ok: 24, total: 24 }, sin_usinas: [] }; };', context);
  return {
    api: context.module.exports, timers, events, files, statePath,
    async finish() {
      for (let i = 0; i < 10; i++) await new Promise(setImmediate);
      return JSON.parse(files.get(statePath));
    }
  };
}

test('sem consolidação confirmada, consulta ONS em 30 segundos após iniciar', () => {
  const h = harness();
  h.api.startAutoUpdate(24);
  assert.equal([...h.timers.keys()][0].ms, 30000);
});

test('retoma o prazo diário pela última consolidação persistida', () => {
  const h = harness({ saved: { status: 'success', lastSuccessfulSyncAt: new Date(Date.now() - 23 * 3600000).toISOString() } });
  h.api.startAutoUpdate(24);
  const delay = [...h.timers.keys()][0].ms;
  assert.ok(delay > 3590000 && delay <= 3600000);
});

test('reiniciar agendador não duplica timers e desativar remove o timer', () => {
  const h = harness();
  h.api.startAutoUpdate(24);
  h.api.startAutoUpdate(24);
  assert.equal(h.timers.size, 1);
  h.api.startAutoUpdate(0);
  assert.equal(h.timers.size, 0);
});

test('execução interrompida no reinício é recuperada e agendada novamente', () => {
  const h = harness({ saved: { status: 'running', logs: [] } });
  h.api.startAutoUpdate(24);
  assert.equal(h.api.getSyncStatus().status, 'error');
  assert.equal([...h.timers.keys()][0].ms, 30000);
});

test('sucesso grava SQL antes de publicar snapshot e confirma a consolidação', async () => {
  const h = harness();
  h.api.triggerSync({ action: 'atualizar_ons' });
  assert.throws(() => h.api.triggerSync(), { statusCode: 409 });
  const state = await h.finish();
  assert.equal(state.status, 'success');
  assert.ok(state.lastCheckedAt);
  assert.ok(state.lastSuccessfulSyncAt);
  assert.deepEqual(h.events, ['download', 'compute', 'sql', 'snapshot', 'state']);
});

test('SQL desabilitado produz aviso e não confirma consolidação', async () => {
  const h = harness({ skipped: true });
  h.api.triggerSync({ action: 'atualizar_ons' });
  const state = await h.finish();
  assert.equal(state.status, 'warning');
  assert.ok(state.lastCheckedAt);
  assert.equal(state.lastSuccessfulSyncAt, null);
});

test('falha SQL preserva snapshot anterior e não avança a consolidação', async () => {
  const h = harness({ sqlError: 'SQL indisponível' });
  h.api.triggerSync({ action: 'atualizar_ons' });
  const state = await h.finish();
  assert.equal(state.status, 'error');
  assert.equal(state.error, 'SQL indisponível');
  assert.equal(state.lastSuccessfulSyncAt, null);
  assert.ok(!h.events.includes('snapshot'));
});

test('recalcular localmente não adia a consulta diária ao ONS', async () => {
  const h = harness();
  h.api.triggerSync({ action: 'recalcular' });
  const state = await h.finish();
  assert.equal(state.status, 'success');
  assert.equal(state.lastCheckedAt, null);
  assert.equal(state.lastSuccessfulSyncAt, null);
});

test('somente download não confirma consolidação SQL', async () => {
  const h = harness();
  h.api.triggerSync({ action: 'somente_baixar' });
  const state = await h.finish();
  assert.equal(state.lastSuccessfulSyncAt, null);
  assert.ok(state.lastCheckedAt);
  assert.deepEqual(h.events, ['download', 'state']);
});

for (const repo of ['performanceRepository.js', 'plantDashboardRepository.js']) {
  test(repo + ': horário SQL sem fuso é preservado sem voltar para o dia anterior', () => {
    const filename = path.resolve(__dirname, '../backend/repositories', repo);
    const context = vm.createContext({ require: createRequire(filename), module: { exports: {} } });
    vm.runInContext(fs.readFileSync(filename, 'utf8'), context, { filename });
    const value = vm.runInContext('formatDateTime(new Date("2026-12-01T00:00:00.000Z"))', context);
    assert.match(value, /01\/12\/2026/);
    assert.match(value, /00:00/);
  });
}
