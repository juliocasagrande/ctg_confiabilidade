const fs = require('node:fs');
const path = require('node:path');
const { sql, getPool, closePool } = require('../backend/config/database');
const directory = path.resolve(__dirname, '../exports/2026-12-01-preditiva-gis-para-gum');
const description = 'Ensaios de preditiva';
function save(name, content) {
  const file = fs.openSync(path.join(directory, name), 'wx');
  try { fs.writeFileSync(file, content, 'utf8'); fs.fsyncSync(file); }
  finally { fs.closeSync(file); }
}
async function main() {
  if (!['--apply', '--verify'].includes(process.argv[2])) throw new Error('Use --apply or --verify.');
  const pool = await getPool();
  const target = (await pool.request().query(`SELECT DB_NAME() AS database_name,
    CONVERT(nvarchar(128), SERVERPROPERTY('ServerName')) AS server_name;`)).recordset[0];
  if (target.database_name !== 'Engenharia' || target.server_name !== 'JUPFPMDMHM') throw new Error('Unexpected database/server.');
  if (process.argv[2] === '--apply') {
    fs.mkdirSync(directory); // Refuse overwriting an existing recovery package.
    const tx = new sql.Transaction(pool);
    let active = false;
    let committed = false;
    tx.on('rollback', () => { active = false; });
    try {
      await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
      active = true;
      const before = (await new sql.Request(tx).input('description', sql.NVarChar(150), description).query(`
        SET XACT_ABORT ON; SET LOCK_TIMEOUT 15000;
        SELECT * FROM dbo.PLAN_MANUTENCAO WITH (UPDLOCK, HOLDLOCK)
        WHERE DESCRICAO=@description ORDER BY PLAN_ID;`)).recordset;
      const changed = before.filter(row => row.CLASSIFICACAO === 'GIS');
      if (changed.length !== 66 || before.length !== 209 || before.some(row => !['GIS','GUM'].includes(row.CLASSIFICACAO))) {
        throw new Error('Data changed since inspection; correction refused.');
      }
      const ids = changed.map(row => row.PLAN_ID);
      const values = changed.map(row => `(${row.PLAN_ID}, ${row.ATIVO_UHE_ID})`).join(',\n  ');
      const rollbackBody = `
DECLARE @Expected TABLE (PLAN_ID int PRIMARY KEY, ATIVO_UHE_ID int NOT NULL);
INSERT INTO @Expected VALUES
  ${values};
IF (SELECT COUNT(*) FROM dbo.PLAN_MANUTENCAO p WITH (UPDLOCK, HOLDLOCK)
    JOIN @Expected e ON e.PLAN_ID=p.PLAN_ID AND e.ATIVO_UHE_ID=p.ATIVO_UHE_ID
    WHERE p.DESCRICAO=N'Ensaios de preditiva' AND p.CLASSIFICACAO=N'GUM') <> 66
  THROW 51001, 'Reversao cancelada: registros excluidos ou modificados. Nenhum dado foi revertido.', 1;
UPDATE p SET CLASSIFICACAO=N'GIS'
FROM dbo.PLAN_MANUTENCAO p JOIN @Expected e ON e.PLAN_ID=p.PLAN_ID;
IF @@ROWCOUNT <> 66 THROW 51002, 'Quantidade inesperada na reversao.', 1;
`;
      const rollbackSql = `-- Reverte somente os 66 PLAN_ID desta correcao. Executar apenas para desfazer.
USE [Engenharia];
SET NOCOUNT ON;
SET XACT_ABORT ON;
SET LOCK_TIMEOUT 15000;
IF CONVERT(nvarchar(128), SERVERPROPERTY('ServerName')) <> N'JUPFPMDMHM'
  THROW 51000, 'Servidor inesperado.', 1;
BEGIN TRY
  BEGIN TRANSACTION;
${rollbackBody}
  COMMIT TRANSACTION;
  SELECT 66 AS registros_revertidos;
END TRY
BEGIN CATCH
  IF XACT_STATE() <> 0 ROLLBACK TRANSACTION;
  THROW;
END CATCH;
`;
      // Persist and flush recovery information before any database mutation.
      save('antes.json', JSON.stringify({ target, createdAt: new Date().toISOString(), description,
        changedIds: ids, rows: before }, null, 2));
      save('reverter.sql', rollbackSql);
      save('conferir.sql', `SELECT PLAN_ID, ATIVO_UHE_ID, DESCRICAO, CLASSIFICACAO
FROM Engenharia.dbo.PLAN_MANUTENCAO
WHERE DESCRICAO=N'Ensaios de preditiva'
ORDER BY PLAN_ID;\n`);
      const updated = (await new sql.Request(tx)
        .input('ids', sql.NVarChar(sql.MAX), JSON.stringify(ids))
        .input('description', sql.NVarChar(150), description).query(`
          UPDATE p SET CLASSIFICACAO=N'GUM'
          OUTPUT deleted.PLAN_ID, deleted.CLASSIFICACAO AS antes, inserted.CLASSIFICACAO AS depois
          FROM dbo.PLAN_MANUTENCAO p
          WHERE PLAN_ID IN (SELECT CONVERT(int,value) FROM OPENJSON(@ids))
            AND DESCRICAO=@description AND CLASSIFICACAO=N'GIS';`)).recordset;
      if (updated.length !== 66) throw new Error('Unexpected updated count.');
      // Validate the real reversal under a savepoint; undo the validation before committing GUM.
      await new sql.Request(tx).query('SAVE TRANSACTION validate_recovery;');
      await new sql.Request(tx).query(rollbackBody);
      const restored = (await new sql.Request(tx).query(`SELECT PLAN_ID FROM dbo.PLAN_MANUTENCAO
        WHERE PLAN_ID IN (${ids.join(',')}) AND CLASSIFICACAO=N'GIS';`)).recordset;
      if (restored.length !== 66) throw new Error('Recovery validation failed.');
      await new sql.Request(tx).query('ROLLBACK TRANSACTION validate_recovery;');
      const after = (await new sql.Request(tx).input('description', sql.NVarChar(150), description)
        .query('SELECT * FROM dbo.PLAN_MANUTENCAO WHERE DESCRICAO=@description ORDER BY PLAN_ID;')).recordset;
      const expected = before.map(row => ids.includes(row.PLAN_ID) ? {...row, CLASSIFICACAO:'GUM'} : row);
      if (JSON.stringify(after) !== JSON.stringify(expected)) throw new Error('Unexpected changes to rows or columns.');
      save('depois-previsto.json', JSON.stringify(after, null, 2));
      await tx.commit();
      active = false;
      committed = true;
      console.log('COMMITTED: 66 classifications changed GIS -> GUM; reversal validated.');
      save('resultado.json', JSON.stringify({ target, committedAt:new Date().toISOString(),
        updated, recoveryValidated:true, status:'committed' }, null, 2));
    } catch (error) {
      if (active) await tx.rollback();
      console.error(committed ? 'Commit completed; reporting failed. Verify database before any retry.' :
        'No successful commit reported. Verify database if commit outcome is uncertain.');
      throw error;
    }
  }
  const classifications = (await pool.request().input('description', sql.NVarChar(150), description)
    .query('SELECT CLASSIFICACAO, COUNT(*) AS quantidade FROM dbo.PLAN_MANUTENCAO WHERE DESCRICAO=@description GROUP BY CLASSIFICACAO;')).recordset;
  console.log(JSON.stringify({target, classifications, backupDirectory:directory}, null, 2));
}
main().catch(error => {console.error(error.message); process.exitCode=1;}).finally(closePool);
