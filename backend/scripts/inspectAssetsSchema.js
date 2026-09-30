const { getPool, closePool } = require('../config/database');

const TABLES = [
  'ENG_ATIVOS',
  'ENG_ATIVOS_UHE',
  'ENG_ATIVOS_UHE_PAIS',
  'ENG_TIPOS_ATIVOS',
  'ENG_ATIVO_TIPOS',
  'ENG_ATIVOS_UHE_Mapping'
];

async function main() {
  const pool = await getPool();
  const tableList = TABLES.map((name) => `'${name.replaceAll("'", "''")}'`).join(', ');
  const result = await pool.request().query(`
    SELECT t.name AS tableName, c.column_id AS columnId, c.name AS columnName,
      ty.name AS dataType, c.max_length AS maxLength, c.precision, c.scale,
      c.is_nullable AS nullable, c.is_identity AS identityColumn
    FROM sys.tables AS t
    INNER JOIN sys.columns AS c ON c.object_id = t.object_id
    INNER JOIN sys.types AS ty ON ty.user_type_id = c.user_type_id
    WHERE t.name IN (${tableList})
    ORDER BY t.name, c.column_id;

    SELECT fk.name AS fkName, OBJECT_NAME(fk.parent_object_id) AS childTable,
      pc.name AS childColumn, OBJECT_NAME(fk.referenced_object_id) AS parentTable,
      rc.name AS parentColumn
    FROM sys.foreign_key_columns AS fkc
    INNER JOIN sys.foreign_keys AS fk ON fk.object_id = fkc.constraint_object_id
    INNER JOIN sys.columns AS pc ON pc.object_id = fkc.parent_object_id
      AND pc.column_id = fkc.parent_column_id
    INNER JOIN sys.columns AS rc ON rc.object_id = fkc.referenced_object_id
      AND rc.column_id = fkc.referenced_column_id
    WHERE OBJECT_NAME(fk.parent_object_id) IN (${tableList})
    ORDER BY childTable, fkName;

    SELECT t.name AS tableName, i.name AS indexName, i.is_primary_key AS primaryKey,
      i.is_unique AS uniqueIndex, c.name AS columnName, ic.key_ordinal AS keyOrdinal
    FROM sys.tables AS t
    INNER JOIN sys.indexes AS i ON i.object_id = t.object_id
    INNER JOIN sys.index_columns AS ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id
    INNER JOIN sys.columns AS c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
    WHERE t.name IN (${tableList}) AND ic.key_ordinal > 0
    ORDER BY t.name, i.index_id, ic.key_ordinal;
  `);
  console.log(JSON.stringify({ columns: result.recordsets[0], foreignKeys: result.recordsets[1], indexes: result.recordsets[2] }, null, 2));
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(closePool);
