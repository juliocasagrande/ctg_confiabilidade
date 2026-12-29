'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { test } = require('node:test');
const { createReadCache } = require('../backend/services/readCache');

function load(relative, overrides) {
  const filename = path.resolve(__dirname, '..', relative);
  const nativeRequire = createRequire(filename);
  const context = { module: { exports: {} }, __dirname: path.dirname(filename), process: { env: {} }, console,
    require(name) { return Object.hasOwn(overrides, name) ? overrides[name] : nativeRequire(name); } };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), context, { filename });
  return context.module.exports;
}
const sql = { NVarChar: value => value, Int: 'int', MAX: 'max' };
const json = value => JSON.parse(JSON.stringify(value));

test('executive reads reuse annual and CTG data across filters and invalidate together', async () => {
  const cache = createReadCache({ ttlMs: 15000 });
  const calls = [];
  let revision = 1;
  const annualRows = () => {
    const make = (id, complexName) => {
      const row = { sortOrder: id, id, name: 'Fixture ' + id, acronym: id === 0 ? 'CTG' : 'P' + id, year: 2026, complexName, weight: 100 };
      for (const month of ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']) {
        row[month + 'Index'] = 0.912345678;
        row[month + 'Fid'] = 1.000001;
      }
      for (const goal of ['goal80', 'goal100', 'goal120']) { row[goal] = 95; row['fid' + goal[0].toUpperCase() + goal.slice(1)] = 1; }
      return row;
    };
    return [make(1, 'A'), make(2, 'B'), make(0, null)];
  };
  const pool = { request() {
    const parameters = {};
    return {
      input(name, _type, value) { parameters[name] = value; return this; },
      async query(text) {
        calls.push({ parameters: { ...parameters }, text });
        return text.includes('AS januaryIndex') ? { recordset: annualRows() }
          : { recordset: [{ label: parameters.complexName || 'CTG', value: String(revision), sparkList: '0.000001,1.5', featured: 1 }] };
      }
    };
  }};
  const repo = load('backend/repositories/performanceRepository.js', {
    '../config/database': { sql, getPool: async () => pool },
    '../services/readCache': { executiveCache: cache },
    '../services/officialKpiService': { getOfficialMonthlyKpis: async () => null }
  });
  const all = await repo.getExecutiveKpiData();
  assert.equal(calls.length, 3);
  const selected = await repo.getExecutiveKpiData('A');
  assert.equal(calls.length, 4);
  assert.deepEqual(json(selected.ctgKpis), json(all.kpis));
  assert.equal(selected.kpis[0].label, 'A');
  assert.equal(selected.annualAvailability.history.label, 'A');
  assert.deepEqual(json(selected.kpis), json(await repo.listExecutiveKpis('A')));
  const count = calls.length;
  await Promise.all([repo.getExecutiveKpiData('B'), repo.getExecutiveKpiData('B')]);
  assert.equal(calls.length, count + 1);
  revision = 2;
  cache.clear();
  assert.equal((await repo.getExecutiveKpiData('A')).kpis[0].value, '2');
});

test('availability catalogs share only equivalent RBAC scopes and bundled unit data stays separate', async () => {
  const calls = [];
  const cache = createReadCache();
  const pool = { request() {
    const parameters = {};
    return {
      input(name, _type, value) { parameters[name] = value; return this; },
      async query(text) {
        calls.push({ parameters: { ...parameters }, text });
        const scope = parameters.allowedPlants === null ? null : JSON.parse(parameters.allowedPlants);
        if (text.includes('SELECT DISTINCT UHE_ID AS id')) return { recordset: scope?.length === 0 ? [] : [
          { id: 1, name: 'Fixture A', ORDEM: 1, ANO: 2026 },
          { id: 1, name: 'Fixture A', ORDEM: 1, ANO: 2025 }
        ] };
        return { recordsets: [[{ ANO: parameters.year, INDISPONIBILIDADE: 0.000001 }], [{ UG_ID: 7, INDISPONIBILIDADE: 0.000001 }]] };
      }
    };
  }};
  const repo = load('backend/repositories/availabilityRepository.js', {
    '../config/database': { sql, getPool: async () => pool }, '../services/readCache': { catalogCache: cache },
    '../repositories/onsSyncRepository': {}, '../services/onsMaintenanceEngine': {}
  });
  const first = await repo.listAvailability({ year: 2026, plant: 1, allowedPlantIds: [2, 1], includeUnits: true });
  assert.equal(first.items[0].INDISPONIBILIDADE, 0.000001);
  assert.equal(first.unitItems[0].UG_ID, 7);
  assert.deepEqual(json(first.years), [2026, 2025]);
  assert.equal(first.plants.length, 1);
  await repo.listAvailability({ year: 2025, plant: 1, byUnit: true, allowedPlantIds: [1, 2] });
  assert.equal(calls.filter(call => call.text.includes('SELECT DISTINCT UHE_ID AS id')).length, 1);
  const empty = await repo.listAvailability({ year: 2026, allowedPlantIds: [] });
  assert.equal(empty.plants.length, 0);
  assert.equal(empty.years.length, 0);
  assert.equal(calls.filter(call => call.text.includes('SELECT DISTINCT UHE_ID AS id')).length, 2);
  cache.clear();
  await repo.listAvailability({ year: 2026, allowedPlantIds: [1, 2] });
  assert.equal(calls.filter(call => call.text.includes('SELECT DISTINCT UHE_ID AS id')).length, 3);
  await assert.rejects(repo.listAvailability({ year: 'invalid' }), { statusCode: 400 });
});

test('TLS enable leaves the environment untouched on certificate or encryption failure', async () => {
  for (const failure of ['certificate', 'encryption', null]) {
    const files = new Map();
    const writes = [];
    const envFile = path.resolve(__dirname, '../.env');
    const original = 'SQL_USER=synthetic\nSQL_ENCRYPT=false\nSQL_TRUST_SERVER_CERTIFICATE=true\n';
    files.set(envFile, original);
    let seenConfig;
    const config = { options: { encrypt: false, trustServerCertificate: true } };
    class Pool {
      constructor(value) { seenConfig = value; }
      async connect() { if (failure === 'certificate') throw Object.assign(new Error('synthetic'), { code: 'SELF_SIGNED' }); }
      request() { return { query: async () => ({ recordset: [{ encrypt_option: failure === 'encryption' ? 'FALSE' : 'TRUE' }] }) }; }
      async close() {}
    }
    const repo = load('backend/scripts/checkSqlTls.js', {
      '../config/database': { sql: { ConnectionPool: Pool }, createDatabaseConfig: () => ({ ...config, options: { ...config.options } }) },
      'node:fs/promises': {
        readFile: async file => files.get(file),
        writeFile: async (file, text) => { writes.push(file); files.set(file, text); },
        rename: async (from, to) => { files.set(to, files.get(from)); files.delete(from); },
        unlink: async file => { files.delete(file); }
      }
    });
    if (failure) {
      await assert.rejects(repo.checkSqlTls({ enable: true }));
      assert.equal(writes.length, 0);
      assert.equal(files.get(envFile), original);
    } else {
      await repo.checkSqlTls({ enable: true });
      const updated = files.get(envFile);
      assert.match(updated, /^SQL_ENCRYPT=true$/m);
      assert.match(updated, /^SQL_TRUST_SERVER_CERTIFICATE=false$/m);
      assert.match(updated, /^SQL_USER=synthetic$/m);
    }
    assert.equal(seenConfig.options.encrypt, true);
    assert.equal(seenConfig.options.trustServerCertificate, false);
  }
});

test('availability uses the integrated response for each view and discards stale requests', async () => {
  const filename = path.resolve(__dirname, '../public/js/availability.js');
  const source = fs.readFileSync(filename, 'utf8');
  const start = source.indexOf('async function loadAnalysis()');
  const end = source.indexOf('function bindSegmented', start);
  assert.ok(start >= 0 && end > start);
  const pending = [];
  const data = { filters: { plants: [] }, auditoriaFranquias: [{ id: 7 }] };
  const rendered = {};
  const context = {
    module: { exports: {} },
    schedulesPage: { hidden: true }, scheduleRequestId: 0, requestId: 0, latestData: null,
    setBanner() {}, statusEl: {}, syncFilterOptions(filters) { rendered.filters = filters; },
    charts: { showLoading() {}, render(value) { rendered.charts = value; }, showError() { throw new Error('Unexpected chart error'); } },
    buildQueryParams: () => 'source=integrated',
    renderKpis(value) { rendered.kpis = value; },
    renderMatrix() { rendered.matrix = context.latestData; },
    syncCatalogFilters() {},
    renderCatalogTable() { rendered.catalog = context.latestData; },
    renderFranchises(value) { rendered.franchises = value; },
    getJson(url) {
      assert.equal(url, '/api/availability/analysis?source=integrated');
      return new Promise((resolve) => pending.push(resolve));
    }
  };
  vm.runInNewContext(source.slice(start, end) + '\nmodule.exports = { loadAnalysis };', context, { filename });
  const first = context.module.exports.loadAnalysis();
  const second = context.module.exports.loadAnalysis();
  pending[1](data);
  await second;
  pending[0]({ filters: {} });
  await first;
  assert.deepEqual(rendered, {
    filters: data.filters, kpis: data, charts: data, matrix: data, catalog: data, franchises: data.auditoriaFranquias
  });
});
