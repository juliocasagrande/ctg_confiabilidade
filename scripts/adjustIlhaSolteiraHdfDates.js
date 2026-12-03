/** One-off spreadsheet-scoped date repair. Read-only unless --apply is specified. */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const ExcelJS = require('exceljs');
const { sql, getPool, closePool } = require('../backend/config/database');
const root = path.resolve(__dirname, '..');
const workbookPath = path.join(root, 'Catalogo_Manutencoes_Ilha_Solteira (1).xlsx');
const scenarios = new Map([['15', 'ILS HDF'], ['16', 'ILS HDF + NOV'], ['17', 'Ilha Solteira - Cenário 01']]);
const apply = process.argv.includes('--apply');
const iso = value => value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
const key = (ug, start, type, classification) => [ug, start, type, classification].join('|');
const canonical = value => JSON.parse(JSON.stringify(value));

async function readMarkedRows() {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(workbookPath);
  const sheet = workbook.getWorksheet('Ilha Solteira');
  assert(sheet, 'Expected Ilha Solteira worksheet');
  const value = (row, col) => {
    const cell = row.getCell(col);
    return cell.type === ExcelJS.ValueType.Formula ? cell.result : cell.value;
  };
  assert.equal(value(sheet.getRow(8), 1), 'AJUSTAR');
  assert.equal(value(sheet.getRow(8), 6), 'Início');
  assert.equal(value(sheet.getRow(8), 7), 'Término');
  const rows = [];
  const keys = new Set();
  sheet.eachRow((row, rowNumber) => {
    if (String(value(row, 1)).trim().toUpperCase() !== 'X') return;
    const entry = {
      rowNumber, plant: value(row, 2), ug: Number(String(value(row, 3)).replace(/^UG-/, '')),
      type: value(row, 4), classification: value(row, 5),
      start: iso(value(row, 6)), end: iso(value(row, 7)), hours: value(row, 11)
    };
    assert.equal(entry.plant, 'Ilha Solteira');
    assert.equal(entry.type, 'HDF');
    assert.equal(entry.classification, 'GUM');
    assert(entry.ug >= 1 && entry.ug <= 20 && Number.isInteger(entry.ug));
    assert(/^\d{4}-\d{2}-01$/.test(entry.start));
    assert.equal(entry.end, entry.start, `Row ${rowNumber}: end must equal start`);
    assert(typeof entry.hours === 'number' && entry.hours >= 0 && entry.hours <= 24);
    entry.key = key(entry.ug, entry.start, entry.type, entry.classification);
    assert(!keys.has(entry.key), `Duplicate spreadsheet key ${entry.key}`);
    keys.add(entry.key);
    rows.push(entry);
  });
  assert.equal(rows.length, 4838, 'Unexpected marked-row count');
  return rows;
}

async function snapshot(connection, lock = false) {
  const hint = lock ? 'WITH (UPDLOCK, HOLDLOCK)' : '';
  const result = await new sql.Request(connection).query(`
    SELECT DB_NAME() AS databaseName, @@SERVERNAME AS serverName;
    SELECT * FROM dbo.PERF_SIMULACAO_CENARIO ${hint}
      WHERE CENARIO_ID IN (15,16,17) ORDER BY CENARIO_ID;
    SELECT * FROM dbo.PERF_SIMULACAO_CENARIO_EVENTO ${hint}
      WHERE CENARIO_ID IN (15,16,17) ORDER BY CENARIO_ID, EVENTO_ID;
  `);
  assert.equal(result.recordsets[0][0].databaseName, 'Engenharia');
  assert.equal(result.recordsets[1].length, 3);
  for (const header of result.recordsets[1]) {
    assert.equal(header.NOME, scenarios.get(String(header.CENARIO_ID)));
    assert.equal(header.UHE_ID, 2);
    assert.equal(header.ATIVO, true);
    assert.equal(String(header.CRIADO_POR), '1806');
  }
  return canonical({ database: result.recordsets[0][0], headers: result.recordsets[1], events: result.recordsets[2] });
}

function makePlan(rows, before) {
  const changes = [];
  const summary = [];
  for (const [id, name] of scenarios) {
    const events = before.events.filter(event => String(event.CENARIO_ID) === id);
    const index = new Map();
    for (const event of events) {
      if (event.CAMPO_IMPACTO !== 'HDF' || event.HORAS_BRUTAS > 24) continue;
      const ugs = JSON.parse(event.UGS_JSON);
      if (ugs.length !== 1) continue;
      const eventKey = key(Number(ugs[0]), iso(event.DATA_INICIO), event.TIPO_CODIGO, event.CLASSIFICADOR_ONS);
      if (!index.has(eventKey)) index.set(eventKey, []);
      index.get(eventKey).push(event);
    }
    let changed = 0;
    let alreadyCorrect = 0;
    const hourDifferences = [];
    for (const row of rows) {
      const found = index.get(row.key) || [];
      assert.equal(found.length, 1, `Scenario ${id}, spreadsheet row ${row.rowNumber}: expected one match`);
      const event = found[0];
      assert.equal(event.EFETIVADO, false, `Event ${event.EVENTO_ID} already promoted`);
      assert.equal(event.RETORNO_DIARIO, false);
      assert.equal(event.EXPURGO_HORAS, 0);
      const previousEnd = iso(event.DATA_FIM);
      const startDate = new Date(event.DATA_INICIO);
      const monthEnd = iso(new Date(Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth() + 1, 0)));
      assert(previousEnd === row.end || previousEnd === monthEnd, `Unexpected old end for ${event.EVENTO_ID}`);
      if (Math.abs(row.hours - event.HORAS_BRUTAS) > 0.000001) {
        hourDifferences.push({ rowNumber: row.rowNumber, eventId: event.EVENTO_ID, spreadsheet: row.hours, database: event.HORAS_BRUTAS });
      }
      if (previousEnd === row.end) { alreadyCorrect++; continue; }
      changes.push({ eventId: String(event.EVENTO_ID), scenarioId: id, rowNumber: row.rowNumber,
        oldEnd: previousEnd, newEnd: row.end, startDate: iso(event.DATA_INICIO), ug: row.ug });
      changed++;
    }
    summary.push({ id, name, totalEvents: events.length, matched: rows.length, changed, alreadyCorrect,
      preservedEvents: events.length - rows.length, hourDifferences });
  }
  assert.equal(new Set(changes.map(change => change.eventId)).size, changes.length);
  return { changes, summary };
}

function verify(before, after, changes) {
  assert.deepEqual(after.database, before.database);
  assert.deepEqual(after.headers, before.headers, 'Scenario parameters changed');
  const byId = new Map(changes.map(change => [change.eventId, change]));
  const expected = before.events.map(event => {
    const change = byId.get(String(event.EVENTO_ID));
    return change ? { ...event, DATA_FIM: `${change.newEnd}T00:00:00.000Z` } : event;
  });
  assert.deepEqual(after.events, expected, 'Unexpected event change');
  return { verifiedEvents: after.events.length, adjustedDates: changes.length,
    hoursPreserved: true, otherFieldsPreserved: true, scenarioParametersPreserved: true };
}

async function main() {
  const rows = await readMarkedRows();
  const pool = await getPool();
  let tx = null;
  let committed = false;
  try {
    if (apply) {
      tx = new sql.Transaction(pool);
      await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    }
    const before = await snapshot(tx || pool, apply);
    const plan = makePlan(rows, before);
    console.log(JSON.stringify({ mode: apply ? 'apply' : 'read-only', database: before.database, summary: plan.summary }));
    if (!apply || plan.changes.length === 0) {
      if (tx) await tx.rollback();
      return;
    }
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const auditDir = path.join(root, 'exports', `ajuste-hdf-${stamp}`);
    fs.mkdirSync(auditDir, { recursive: false });
    const save = (name, value) => fs.writeFileSync(path.join(auditDir, name), JSON.stringify(value, null, 2), { flag: 'wx' });
    save('before.json', before);
    save('plan.json', { source: path.basename(workbookPath), sha256: crypto.createHash('sha256').update(fs.readFileSync(workbookPath)).digest('hex'), ...plan });
    console.log(JSON.stringify({ backup: auditDir, plannedChanges: plan.changes.length }));
    const result = await new sql.Request(tx)
      .input('changes', sql.NVarChar(sql.MAX), JSON.stringify(plan.changes))
      .input('expected', sql.Int, plan.changes.length)
      .query(`
        SET XACT_ABORT ON;
        UPDATE E SET DATA_FIM = J.newEnd
        FROM dbo.PERF_SIMULACAO_CENARIO_EVENTO AS E
        INNER JOIN OPENJSON(@changes) WITH (
          eventId bigint, scenarioId bigint, oldEnd date, newEnd date, startDate date
        ) AS J ON J.eventId = E.EVENTO_ID AND J.scenarioId = E.CENARIO_ID
        WHERE E.CENARIO_ID IN (15,16,17) AND E.CAMPO_IMPACTO = 'HDF'
          AND E.DATA_FIM = J.oldEnd AND E.DATA_INICIO = J.startDate
          AND J.newEnd = E.DATA_INICIO AND E.HORAS_BRUTAS <= 24
          AND E.EFETIVADO = 0;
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
    save('result.json', { committedAt: new Date().toISOString(), database: before.database,
      summary: plan.summary, ...persistence });
    console.log(JSON.stringify({ committed: true, auditDir, summary: plan.summary, ...persistence }));
  } catch (error) {
    if (tx && !committed) await tx.rollback().catch(() => {});
    console.error(committed ? 'ERROR AFTER COMMIT: verify saved backup and current database' : 'No changes committed');
    throw error;
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; }).finally(closePool);
