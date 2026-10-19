const { getPool, closePool } = require('../config/database');
getPool().then(pool => pool.request().query(`
SELECT t.name AS tbl,c.name AS col,ty.name AS typ
FROM sys.tables t JOIN sys.columns c ON c.object_id=t.object_id
JOIN sys.types ty ON ty.user_type_id=c.user_type_id
WHERE t.name LIKE 'PERF_CONTROLE_RISCO%' OR t.name='ENG_UHES'
ORDER BY t.name,c.column_id;
SELECT OBJECT_NAME(parent_object_id) AS child, COL_NAME(parent_object_id,parent_column_id) AS col,
OBJECT_NAME(referenced_object_id) AS parent,COL_NAME(referenced_object_id,referenced_column_id) AS ref
FROM sys.foreign_key_columns WHERE OBJECT_NAME(parent_object_id) LIKE 'PERF_CONTROLE_RISCO%';
`)).then(result => console.log(JSON.stringify(result.recordsets, null, 2)))
  .catch(error => { console.error(error.message); process.exitCode = 1; }).finally(closePool);
