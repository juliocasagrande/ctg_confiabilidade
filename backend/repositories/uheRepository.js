const { sql, getPool } = require('../config/database');

/** Converte valores do driver para números finitos ou null. */
function nullableNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/** Converte o nome curto em um identificador estável e legível para URLs. */
function toSlug(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
}

/** Normaliza uma linha de ENG_UHES para o contrato público da API. */
function mapUhe(row) {
  return {
    id: row.id,
    slug: toSlug(row.shortName || row.name) || String(row.id),
    order: row.sortOrder,
    name: row.name,
    acronym: row.acronym,
    prefix: row.prefix,
    shortName: row.shortName,
    alias: row.alias,
    onsName: row.onsName,
    installedPower: nullableNumber(row.installedPower),
    onsPower: nullableNumber(row.onsPower),
    generatingUnits: row.generatingUnits,
    river: row.river,
    latitude: nullableNumber(row.latitude),
    longitude: nullableNumber(row.longitude),
    complexCode: row.complexCode,
    complexName: row.complexName,
    turbineModel: row.turbineModel,
    operationStart: row.operationStart,
    concessionEnd: row.concessionEnd,
    nominalHead: nullableNumber(row.nominalHead),
    averageLongTermFlow: nullableNumber(row.averageLongTermFlow),
    physicalGuarantee: nullableNumber(row.physicalGuarantee),
    address: row.address,
    companyName: row.companyName,
    hasPhoto: Number(row.photoBytes) > 0
  };
}

/** Lista somente as UHEs ativas, ordenadas pela ordem de negócio e pelo nome. */
async function listActiveUhes() {
  const pool = await getPool();
  const result = await pool.request().query(`
    SELECT
      U.UP_COD AS id,
      U.ORDEM AS sortOrder,
      U.NOME AS name,
      U.SIGLA AS acronym,
      U.PREFIXO AS prefix,
      U.NOME_CURTO AS shortName,
      U.ALIAS AS alias,
      U.ONS_NAME AS onsName,
      U.POTENCIA AS installedPower,
      U.POTENCIA_ONS AS onsPower,
      U.NR_UGS AS generatingUnits,
      U.RIO AS river,
      U.LATITUDE AS latitude,
      U.LONGITUDE AS longitude,
      U.POLO AS complexCode,
      U.POLO_NOME AS complexName,
      U.MODELO_TURBINA AS turbineModel,
      U.INICIO_OPERACAO AS operationStart,
      U.FIM_CONCESSAO AS concessionEnd,
      U.QUEDA_NOMINAL AS nominalHead,
      U.VAZAO_MLT AS averageLongTermFlow,
      U.GARANTIA_FISICA AS physicalGuarantee,
      U.ENDERECO AS address,
      E.NOME AS companyName,
      DATALENGTH(U.FOTO) AS photoBytes
    FROM dbo.ENG_UHES AS U
    LEFT JOIN dbo.ENG_EMPRESAS AS E ON E.EMPRESA_COD = U.EMPRESA_ID
    WHERE U.ATIVO = 1
    ORDER BY
      CASE WHEN U.ORDEM IS NULL THEN 1 ELSE 0 END,
      U.ORDEM,
      U.NOME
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

module.exports = { listActiveUhes, listActiveComplexes, listActiveCapacityByPrefix, toSlug };
