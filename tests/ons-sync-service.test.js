const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { computeOnsDatasetFromParquets, getDataDir, getOnsDataset } = require('../backend/services/onsSyncService');
const { syncKpisToSqlServer } = require('../backend/repositories/onsSyncRepository');

test('computeOnsDatasetFromParquets reproduz conciliacao ONS, ressalva Ilha Solteira e 5 faixas SIN', async () => {
  const dataDir = getDataDir();
  assert.ok(fs.existsSync(path.join(dataDir, 'mme', 'REFERENCIAS_FID.parquet')), 'Seed MME ausente');

  const d = await computeOnsDatasetFromParquets(dataDir);
  assert.equal(d.usinas.length, 12);
  assert.equal(d.ugs.length, 68);
  assert.ok(Array.isArray(d.taxas_ons_ctg) && d.taxas_ons_ctg.length > 0, 'taxas_ons_ctg deve ser populado');
  assert.equal(d.conciliacao_resumo.total, 24);
  assert.ok(d.conciliacao_resumo.ok >= 22, `Esperado >= 22/24 OK, obtido ${d.conciliacao_resumo.ok}/24`);

  // Ressalva auditada Ilha Solteira maio/2021 (13 UGs) e 0 linhas inválidas
  const ressalvas = d.auditoria_fechamento.filter((a) => a.ressalva_fechamento);
  const invalidas = d.auditoria_fechamento.filter((a) => !a.valido);
  assert.equal(ressalvas.length, 13);
  assert.equal(invalidas.length, 0);

  // Projeção SIN 2028 por 5 faixas — confere exatamente as contagens oficiais do universo SIN
  const faixas = d.projecao_faixas.map((f) => [f.faixa, f.ugs_sin, f.usinas_sin]);
  assert.deepEqual(faixas, [
    [1, 68, 24],
    [2, 117, 38],
    [3, 349, 60],
    [4, 101, 19],
    [5, 44, 3]
  ]);

  // Universo SIN traz nome e potencia unitaria (MW) para a tabela de configuracao SIN
  const pimental = d.sin_usinas.find((u) => u.id_sin === 'TAX165');
  assert.ok(pimental, 'Pimental (TAX165) deve estar no universo SIN');
  assert.equal(pimental.faixa, 2);
  assert.ok(pimental.usina_cadastro && pimental.usina);
  assert.ok(pimental.pot_unit_mw > 29 && pimental.pot_unit_mw <= 59);
});

test('leitura fria do snapshot no worker retorna a mesma base para pedidos simultâneos', async (t) => {
  const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'eng-ons-test-'));
  t.after(() => fs.promises.rm(directory, { recursive: true, force: true }));
  const snapshot = { mes_base: '2026-11', horas: [{ HP: 720 }] };
  await fs.promises.writeFile(path.join(directory, 'ons_snapshot.json'), JSON.stringify(snapshot));
  const [first, second] = await Promise.all([getOnsDataset(directory), getOnsDataset(directory)]);
  assert.deepEqual(first, snapshot);
  assert.strictEqual(first, second);
});

test('syncKpisToSqlServer nao grava no banco por padrao (ONS_SYNC_WRITE_SQL=false)', async () => {
  const previous = process.env.ONS_SYNC_WRITE_SQL;
  delete process.env.ONS_SYNC_WRITE_SQL;
  try {
    const result = await syncKpisToSqlServer({ acumulado: [], usinas: [] });
    assert.equal(result.skipped, true);
    assert.equal(result.updated, 0);
  } finally {
    if (previous !== undefined) process.env.ONS_SYNC_WRITE_SQL = previous;
  }
});

test('onsSyncRepository mantem DROP TABLE #Unificado apos o fim do UPDATE SagerCalc', () => {
  const source = fs.readFileSync(
    path.join(__dirname, '..', 'backend', 'repositories', 'onsSyncRepository.js'),
    'utf8'
  );
  assert.doesNotMatch(source, /DROP TABLE #Unificado;\s*AND\s*\(/i, 'DROP TABLE #Unificado não pode interromper a cláusula WHERE');
  assert.match(source, /ABS\(ISNULL\(T\.TEIP,\s*-1\)\s*-\s*SC\.TEIP_60M\)\s*>\s*1e-9\)\);\s*DROP TABLE #Unificado;/i);
});

test('startAutoUpdate inicia e encerra agendamento sem erro de referencia em fs', () => {
  const { startAutoUpdate, stopAutoUpdate } = require('../backend/services/onsSyncService');
  const timer = startAutoUpdate(24);
  try {
    assert.ok(timer, 'Agendador ONS deve retornar um timer ativo');
  } finally {
    stopAutoUpdate();
  }
});
