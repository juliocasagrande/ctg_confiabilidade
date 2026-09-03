const { sql, getPool } = require('../config/database');

/** Converte valores do driver para números finitos ou null. */
function nullableNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/** Normaliza uma linha de ENG_UHES para o contrato público da API. */
function mapUhe(row) {
  return {
    id: row.id,
    order: row.sortOrder,
    name: row.name,
    acronym: row.acronym,
    prefix: row.prefix,
    shortName: row.shortName,
    alias: row.alias,
    installedPower: nullableNumber(row.installedPower),
    generatingUnits: row.generatingUnits,
    river: row.river,
    latitude: nullableNumber(row.latitude),
    longitude: nullableNumber(row.longitude),
    complexCode: row.complexCode,
    complexName: row.complexName
  };
}

/** Lista somente as UHEs ativas, ordenadas pela ordem de negócio e pelo nome. */
async function listActiveUhes() {
  const pool = await getPool();
  const result = await pool.request().query(`
    SELECT
      UP_COD AS id,
      ORDEM AS sortOrder,
      NOME AS name,
      SIGLA AS acronym,
      PREFIXO AS prefix,
      NOME_CURTO AS shortName,
      ALIAS AS alias,
      POTENCIA AS installedPower,
      NR_UGS AS generatingUnits,
      RIO AS river,
      LATITUDE AS latitude,
      LONGITUDE AS longitude,
      POLO AS complexCode,
      POLO_NOME AS complexName
    FROM dbo.ENG_UHES
    WHERE ATIVO = 1
    ORDER BY
      CASE WHEN ORDEM IS NULL THEN 1 ELSE 0 END,
      ORDEM,
      NOME
  `);

  return result.recordset.map(mapUhe);
}

/** Obtém os nomes distintos de complexos presentes entre as UHEs ativas. */
async function listActiveComplexes() {
  const pool = await getPool();
  const result = await pool.request().query(`
    SELECT DISTINCT LTRIM(RTRIM(POLO_NOME)) AS name
    FROM dbo.ENG_UHES
    WHERE ATIVO = 1
      AND POLO_NOME IS NOT NULL
      AND LTRIM(RTRIM(POLO_NOME)) <> ''
    ORDER BY name
  `);
  return result.recordset.map((row) => row.name);
}

/** Soma a potência instalada e conta as usinas ativas de cada PREFIXO. */
async function listActiveCapacityByPrefix(complexName = null) {
  const pool = await getPool();
  const result = await pool.request()
    .input('complexName', sql.NVarChar(255), complexName || null)
    .query(`
    SELECT
      COALESCE(NULLIF(UPPER(LTRIM(RTRIM(PREFIXO))), ''), 'SEM PREFIXO') AS prefix,
      SUM(COALESCE(POTENCIA, 0)) AS installedPower,
      COUNT(*) AS quantity
    FROM dbo.ENG_UHES
    WHERE ATIVO = 1
      AND (@complexName IS NULL OR LTRIM(RTRIM(POLO_NOME)) = @complexName)
    GROUP BY COALESCE(NULLIF(UPPER(LTRIM(RTRIM(PREFIXO))), ''), 'SEM PREFIXO')
    ORDER BY installedPower DESC, prefix
  `);

  return result.recordset.map((row) => ({
    name: row.prefix,
    value: nullableNumber(row.installedPower) ?? 0,
    quantity: Number(row.quantity) || 0
  }));
}

module.exports = { listActiveUhes, listActiveComplexes, listActiveCapacityByPrefix };
