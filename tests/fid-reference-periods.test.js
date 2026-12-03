const assert = require('node:assert/strict');
const { test } = require('node:test');
const { parseScenarioPayload } = require('../backend/repositories/fidSimulatorRepository');
const engine = import('../public/js/fid-engine.mjs');

async function fixture() {
  const { moverMes, horasMes } = await engine;
  const base = '2028-11';
  return {
    mes_base: base,
    usinas: [{ cod_ceg: 'TEST', id_referencia: 0.94761 }],
    horas: [{ cod_ceg: 'TEST', data: base + '-01', ug: 1, potencia_ug_mw: 170 }],
    mensal: Array.from({ length: 60 }, (_, i) => {
      const mes = moverMes(base, i - 59);
      return { cod_ceg: 'TEST', mes, mes_valido: true, numerador_teifa: 170 * 2.5,
        denominador_teifa: 170 * (horasMes(mes) - 12), numerador_teip: 170 * 12,
        denominador_teip: 170 * horasMes(mes) };
    })
  };
}
const periods = [{ inicio: '2030-07', idRefPct: 98.1234 }, { inicio: '2029-01', idRefPct: 96.4321 }];

test('each monthly FID and headroom use the effective reference with exact transition boundaries', async () => {
  const { projetar } = await engine;
  const dados = await fixture();
  const edits = { '2029-01|1': { HDP: 240, HDF: 48 }, '2030-07|1': { HDF: 300 } };
  const result = projetar(dados, 'TEST', 24, edits, 0.94761, undefined, periods);
  const constants = new Map([0.94761, (96.4321 / 100), (98.1234 / 100)].map((ref) => [ref, projetar(dados, 'TEST', 24, edits, ref)]));
  result.resultados.forEach((row, i) => {
    const ref = row.mes < '2029-01' ? 0.94761 : row.mes < '2030-07' ? (96.4321 / 100) : (98.1234 / 100);
    assert.deepEqual(row, constants.get(ref).resultados[i], row.mes);
  });
  assert.deepEqual(result.margem_final, constants.get((98.1234 / 100)).margem_final);
  assert.deepEqual(result.plano, constants.get(0.94761).plano);
});

test('empty schedule preserves the existing projection exactly', async () => {
  const { projetar } = await engine;
  const dados = await fixture();
  assert.deepEqual(projetar(dados, 'TEST', 24), projetar(dados, 'TEST', 24, {}, undefined, undefined, []));
});

test('periods before and after horizon, and an alternate base month, use calendar months', async () => {
  const { projetar } = await engine;
  const dados = await fixture();
  const schedule = [{ inicio: '2027-01', idRefPct: 93.5 }, { inicio: '2035-01', idRefPct: 99 }];
  const result = projetar(dados, 'TEST', 3, {}, 0.94761, '2028-12', schedule);
  assert.deepEqual(result.resultados.map((r) => r.id_referencia), [0.935, 0.935, 0.935]);
  assert.equal(result.resultados[0].mes, '2029-01');
});

test('schedule sorts without modifying inputs and rejects invalid or duplicate periods', async () => {
  const { normalizarPeriodosReferencia } = await engine;
  assert.equal(normalizarPeriodosReferencia(periods)[0].inicio, '2029-01');
  assert.equal(periods[0].inicio, '2030-07');
  for (const invalid of [null, {}, [null], [{ inicio: '2029-13', idRefPct: 95 }],
    [{ inicio: '2029-01-01', idRefPct: 95 }], [periods[0], periods[0]],
    ...[0, -1, 101, NaN, Infinity, '', '95', null].map((idRefPct) => [{ inicio: '2029-01', idRefPct }])]) {
    assert.throws(() => normalizarPeriodosReferencia(invalid));
  }
});

const payload = { nome: 'Referências', plantId: 1, mes_base: '2028-11', horizonte_meses: 24, id_referencia: 0.94761 };

test('scenario payload preserves all reference periods in saved JSON and supports legacy scenarios', () => {
  const parsed = parseScenarioPayload({ ...payload, config: { periodosReferencia: periods } });
  assert.deepEqual(JSON.parse(parsed.edicoesJson).periodosReferencia, periods);
  assert.deepEqual(JSON.parse(parseScenarioPayload(payload).edicoesJson), {});
});

test('scenario payload rejects malformed reference schedules before database writes', () => {
  for (const invalid of [null, {}, [null], [periods[0], periods[0]],
    [{ inicio: '2029-00', idRefPct: 95 }], [{ inicio: '2029-01', idRefPct: '95' }],
    [{ inicio: '2029-01', idRefPct: 101 }], [{ inicio: '2029-01', idRefPct: 0 }]]) {
    assert.throws(() => parseScenarioPayload({ ...payload, config: { periodosReferencia: invalid } }), { statusCode: 400 });
  }
});
