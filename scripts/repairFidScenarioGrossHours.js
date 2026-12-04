/**
 * Auditable repair for stale HORAS_BRUTAS on multi-day events in active saved FID scenarios.
 * Read-only dry-run by default; pass --apply to commit inside a SERIALIZABLE transaction.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { sql, getPool, closePool } = require('../backend/config/database');

const root = path.resolve(__dirname, '..');
const apply = process.argv.includes('--apply');
const iso = (value) => (value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10));
const canonical = (value) => JSON.parse(JSON.stringify(value));

function isFractionalBaselineHdf(event, startIso, endIso) {
  return (
    startIso < endIso
    && String(event.CAMPO_IMPACTO || '').trim().toUpperCase() === 'HDF'
    && String(event.TIPO_CODIGO || '').trim().toUpperCase() === 'HDF'
    && !String(event.DESCRICAO || '').trim()
    && Number(event.HORAS_BRUTAS) <= 24
  );
}

async function snapshot(connection, lock = false) {
  const hint = lock ? 'WITH (UPDLOCK, HOLDLOCK)' : '';
  const result = await new sql.Request(connection).query(`
    SELECT DB_NAME() AS databaseName, @@SERVERNAME AS serverName;
    SELECT * FROM dbo.PERF_SIMULACAO_CENARIO ${hint}
      WHERE ATIVO = 1
      ORDER BY CENARIO_ID;
    SELECT E.*
      FROM dbo.PERF_SIMULACAO_CENARIO_EVENTO AS E ${hint}
      INNER JOIN dbo.PERF_SIMULACAO_CENARIO AS C ON C.CENARIO_ID = E.CENARIO_ID
      WHERE C.ATIVO = 1
      ORDER BY E.CENARIO_ID, E.EVENTO_ID;
  `);
  assert(result.recordsets[0]?.[0]?.databaseName, 'Database identity missing');
  return canonical({
    database: result.recordsets[0][0],
    headers: result.recordsets[1],
    events: result.recordsets[2]
  });
}

function makePlan(before) {
  const scenarioNames = new Map(before.headers.map((h) => [String(h.CENARIO_ID), h.NOME]));
  const changes = [];
  const preservedBaselineRows = [];
  const summaryByScenario = new Map();

  for (const h of before.headers) {
    summaryByScenario.set(String(h.CENARIO_ID), {
      scenarioId: String(h.CENARIO_ID),
      name: h.NOME,
      totalEvents: 0,
      multiDayEvents: 0,
      plannedUpdates: 0,
      preservedBaselineRows: 0
    });
  }

  for (const event of before.events) {
    const scenarioId = String(event.CENARIO_ID);
    const slot = summaryByScenario.get(scenarioId);
    if (slot) slot.totalEvents += 1;

    const startIso = iso(event.DATA_INICIO);
    const endIso = iso(event.DATA_FIM);
    if (startIso >= endIso) continue;
    if (slot) slot.multiDayEvents += 1;

    const dIni = Date.parse(`${startIso}T00:00:00Z`);
    const dFim = Date.parse(`${endIso}T00:00:00Z`);
    const durationDays = Math.round((dFim - dIni) / 86400000) + 1;
    const rate = event.RETORNO_DIARIO ? 12 : 24;
    const expectedHours = durationDays * rate;
    const currentHours = Number(event.HORAS_BRUTAS);

    if (Math.abs(currentHours - expectedHours) <= 0.0001) continue;

    if (isFractionalBaselineHdf(event, startIso, endIso)) {
      if (slot) slot.preservedBaselineRows += 1;
      preservedBaselineRows.push({
        eventId: String(event.EVENTO_ID),
        scenarioId,
        scenarioName: scenarioNames.get(scenarioId) || '',
        ugsJson: event.UGS_JSON,
        startDate: startIso,
        endDate: endIso,
        durationDays,
        horasBrutas: currentHours
      });
      continue;
    }

    assert.equal(Boolean(event.EFETIVADO), false, `Event ${event.EVENTO_ID} is already efetivado`);
    const currentExpurgo = Math.max(0, Number(event.EXPURGO_HORAS) || 0);
    const nextExpurgo = currentExpurgo > expectedHours ? expectedHours : currentExpurgo;
    if (slot) slot.plannedUpdates += 1;
    changes.push({
      eventId: String(event.EVENTO_ID),
      scenarioId,
      scenarioName: scenarioNames.get(scenarioId) || '',
      ugsJson: event.UGS_JSON,
      tipoCodigo: event.TIPO_CODIGO,
      campoImpacto: event.CAMPO_IMPACTO,
      startDate: startIso,
      endDate: endIso,
      durationDays,
      retornoDiario: Boolean(event.RETORNO_DIARIO),
      oldHorasBrutas: currentHours,
      newHorasBrutas: expectedHours,
      oldExpurgoHoras: currentExpurgo,
      newExpurgoHoras: nextExpurgo,
      descricao: event.DESCRICAO || ''
    });
  }

  assert.equal(new Set(changes.map((c) => c.eventId)).size, changes.length, 'Duplicate eventId in plan');
  return {
    changes,
    preservedBaselineRows,
    summary: [...summaryByScenario.values()]
  };
}

function verify(before, after, changes) {
  assert.deepEqual(after.database, before.database);
  assert.deepEqual(after.headers, before.headers, 'Scenario headers changed');
  const byId = new Map(changes.map((c) => [c.eventId, c]));
  const expected = before.events.map((event) => {
    const change = byId.get(String(event.EVENTO_ID));
    if (!change) return event;
    return {
      ...event,
      HORAS_BRUTAS: change.newHorasBrutas,
      EXPURGO_HORAS: change.newExpurgoHoras
    };
  });
  assert.deepEqual(after.events, expected, 'Unexpected event state after update');
  return {
    verifiedEvents: after.events.length,
    updatedEvents: changes.length,
    scenarioHeadersPreserved: true,
    untouchedEventsPreserved: true
  };
}

async function main() {
  const pool = await getPool();
  let tx = null;
  let committed = false;
  try {
    if (apply) {
      tx = new sql.Transaction(pool);
      await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    }
    const before = await snapshot(tx || pool, apply);
    const plan = makePlan(before);
    console.log(JSON.stringify({
      mode: apply ? 'apply' : 'read-only',
      database: before.database,
      plannedChanges: plan.changes.length,
      preservedBaselineRows: plan.preservedBaselineRows.length,
      changes: plan.changes,
      summary: plan.summary
    }, null, 2));

    if (!apply || plan.changes.length === 0) {
      if (tx) await tx.rollback();
      return;
    }

    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const auditDir = path.join(root, 'exports', `ajuste-horas-brutas-${stamp}`);
    fs.mkdirSync(auditDir, { recursive: false });
    const save = (name, value) => fs.writeFileSync(path.join(auditDir, name), JSON.stringify(value, null, 2), { flag: 'wx' });
    save('before.json', before);
    save('plan.json', plan);

    const result = await new sql.Request(tx)
      .input('changes', sql.NVarChar(sql.MAX), JSON.stringify(plan.changes))
      .input('expected', sql.Int, plan.changes.length)
      .query(`
        SET XACT_ABORT ON;
        UPDATE E
        SET E.HORAS_BRUTAS = J.newHorasBrutas,
            E.EXPURGO_HORAS = J.newExpurgoHoras
        FROM dbo.PERF_SIMULACAO_CENARIO_EVENTO AS E
        INNER JOIN dbo.PERF_SIMULACAO_CENARIO AS C ON C.CENARIO_ID = E.CENARIO_ID
        INNER JOIN OPENJSON(@changes) WITH (
          eventId bigint '$.eventId',
          scenarioId bigint '$.scenarioId',
          startDate date '$.startDate',
          endDate date '$.endDate',
          oldHorasBrutas decimal(14, 6) '$.oldHorasBrutas',
          newHorasBrutas decimal(14, 6) '$.newHorasBrutas',
          newExpurgoHoras decimal(14, 6) '$.newExpurgoHoras'
        ) AS J ON J.eventId = E.EVENTO_ID AND J.scenarioId = E.CENARIO_ID
        WHERE C.ATIVO = 1
          AND E.EFETIVADO = 0
          AND E.DATA_INICIO = J.startDate
          AND E.DATA_FIM = J.endDate
          AND ABS(CAST(E.HORAS_BRUTAS AS float) - CAST(J.oldHorasBrutas AS float)) <= 0.0001;
        DECLARE @actual int = @@ROWCOUNT;
        IF @actual <> @expected THROW 51000, 'Unexpected updated row count', 1;
        SELECT @actual AS updated;
      `);
    assert.equal(result.recordset[0].updated, plan.changes.length);

    const after = await snapshot(tx);
    const validation = verify(before, after, plan.changes);
    save('validated-before-commit.json', validation);
    await tx.commit();
    committed = true;

    const persisted = await snapshot(pool);
    const persistence = verify(before, persisted, plan.changes);
    save('result.json', {
      committedAt: new Date().toISOString(),
      database: before.database,
      plannedChanges: plan.changes.length,
      preservedBaselineRows: plan.preservedBaselineRows.length,
      ...persistence
    });
    console.log(JSON.stringify({
      committed: true,
      auditDir,
      updated: result.recordset[0].updated,
      ...persistence
    }, null, 2));
  } catch (error) {
    if (tx && !committed) await tx.rollback().catch(() => {});
    console.error(committed ? 'ERROR AFTER COMMIT: verify saved backup and current database' : 'No changes committed');
    throw error;
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
}).finally(closePool);
