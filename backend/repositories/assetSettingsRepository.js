const { sql, getPool } = require('../config/database');

function validationError(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function integerValue(value, label, options = {}) {
  if ((value === null || value === undefined || value === '') && options.nullable) return null;
  const number = Number(value);
  if (!Number.isInteger(number) || number < (options.min ?? 1) || number > 2147483647) {
    throw validationError(`${label} deve ser um número inteiro válido.`);
  }
  return number;
}

function uniqueIntegerList(value, label, maxItems = 200) {
  if (!Array.isArray(value)) throw validationError(`${label} deve ser uma lista.`);
  if (value.length > maxItems) throw validationError(`${label} aceita no máximo ${maxItems} itens.`);
  return [...new Set(value.map((item) => integerValue(item, label)))];
}

function normalizeMappings(value) {
  if (!Array.isArray(value)) throw validationError('Mapeamentos deve ser uma lista.');
  if (value.length > 200) throw validationError('Mapeamentos aceita no máximo 200 itens.');
  const seen = new Set();
  return value.map((item) => {
    const systemId = integerValue(item.systemId, 'Sistema');
    const externalId = String(item.externalId ?? '').trim();
    if (!externalId) throw validationError('O identificador externo do mapeamento é obrigatório.');
    if (externalId.length > 50) throw validationError('O identificador externo deve ter no máximo 50 caracteres.');
    const key = `${systemId}\u0000${externalId.toLocaleLowerCase('pt-BR')}`;
    if (seen.has(key)) throw validationError('Há mapeamentos duplicados no formulário.');
    seen.add(key);
    return { systemId, externalId };
  });
}

function normalizeAsset(payload, idOverride = null) {
  const name = String(payload.name ?? '').trim();
  if (!name) throw validationError('Nome é obrigatório.');
  if (name.length > 50) throw validationError('Nome deve ter no máximo 50 caracteres.');
  return {
    id: idOverride === null ? null : integerValue(idOverride, 'Ativo'),
    uheId: integerValue(payload.uheId, 'UHE'),
    name,
    standardAssetId: integerValue(payload.standardAssetId, 'Ativo padronizado', { nullable: true }),
    typeId: integerValue(payload.typeId, 'Tipo de ativo', { nullable: true }),
    parentIds: uniqueIntegerList(payload.parentIds ?? [], 'Pais'),
    mappings: normalizeMappings(payload.mappings ?? [])
  };
}

function mapAssetRow(row) {
  return { ...row, hasChildren: Boolean(row.hasChildren) };
}

/** Catálogos pequenos e estáveis usados no formulário de ativos. */
async function listAssetCatalogs() {
  const pool = await getPool();
  const result = await pool.request().query(`
    SELECT UP_COD AS id, NOME AS name, SIGLA AS acronym, ATIVO AS active
    FROM dbo.ENG_UHES WHERE ATIVO = 1
    ORDER BY ORDEM, NOME;

    SELECT A.ATIVO_ID AS id, A.NOME AS name, A.DESCRICAO AS description,
      AT.TIPO_ATIVO_ID AS typeId
    FROM dbo.ENG_ATIVOS AS A
    LEFT JOIN dbo.ENG_ATIVO_TIPOS AS AT ON AT.ATIVO_ID = A.ATIVO_ID
    ORDER BY A.NOME, A.ATIVO_ID, AT.TIPO_ATIVO_ID;

    SELECT TIPO_ATIVO_ID AS id, NOME AS name, HIERARCHY_LEVEL AS hierarchyLevel
    FROM dbo.ENG_TIPOS_ATIVOS
    ORDER BY HIERARCHY_LEVEL, NOME;

    SELECT SISTEMA_ID AS id, SISTEMA AS name, DESCRICAO AS description
    FROM dbo.ENG_SISTEMAS
    ORDER BY SISTEMA;
  `);

  const standardAssets = [];
  const byId = new Map();
  result.recordsets[1].forEach((row) => {
    let asset = byId.get(row.id);
    if (!asset) {
      asset = { id: row.id, name: row.name, description: row.description, typeIds: [] };
      byId.set(row.id, asset);
      standardAssets.push(asset);
    }
    if (row.typeId !== null) asset.typeIds.push(row.typeId);
  });

  return {
    uhes: result.recordsets[0].map((row) => ({ ...row, active: Boolean(row.active) })),
    standardAssets,
    types: result.recordsets[2],
    systems: result.recordsets[3]
  };
}

/** Lista somente um nível da árvore; parentId nulo retorna as raízes da UHE. */
async function listAssetTreeLevel(uheId, parentId = null) {
  const parsedUheId = integerValue(uheId, 'UHE');
  const parsedParentId = integerValue(parentId, 'Pai', { nullable: true });
  const pool = await getPool();
  const result = await pool.request()
    .input('uheId', sql.Int, parsedUheId)
    .input('parentId', sql.Int, parsedParentId)
    .query(`
      SELECT A.ATIVO_UHE_ID AS id, A.UHE_ID AS uheId, A.NOME AS name,
        A.ATIVO_ID AS standardAssetId, A.TIPO_ATIVO_ID AS typeId,
        T.NOME AS typeName, T.HIERARCHY_LEVEL AS hierarchyLevel,
        CAST(CASE WHEN EXISTS (
          SELECT 1 FROM dbo.ENG_ATIVOS_UHE_PAIS AS C
          WHERE C.ATIVO_UHE_PAI_ID = A.ATIVO_UHE_ID
        ) THEN 1 ELSE 0 END AS bit) AS hasChildren
      FROM dbo.ENG_ATIVOS_UHE AS A
      LEFT JOIN dbo.ENG_TIPOS_ATIVOS AS T ON T.TIPO_ATIVO_ID = A.TIPO_ATIVO_ID
      WHERE A.UHE_ID = @uheId
        AND (
          (@parentId IS NULL AND NOT EXISTS (
            SELECT 1 FROM dbo.ENG_ATIVOS_UHE_PAIS AS R
            WHERE R.ATIVO_UHE_ID = A.ATIVO_UHE_ID
          ))
          OR (@parentId IS NOT NULL AND EXISTS (
            SELECT 1 FROM dbo.ENG_ATIVOS_UHE_PAIS AS P
            WHERE P.ATIVO_UHE_PAI_ID = @parentId AND P.ATIVO_UHE_ID = A.ATIVO_UHE_ID
          ))
        )
      ORDER BY COALESCE(T.HIERARCHY_LEVEL, 2147483647), A.NOME, A.ATIVO_UHE_ID;
    `);
  return result.recordset.map(mapAssetRow);
}

async function getConfiguredAsset(id) {
  const parsedId = integerValue(id, 'Ativo');
  const pool = await getPool();
  const result = await pool.request().input('id', sql.Int, parsedId).query(`
    SELECT A.ATIVO_UHE_ID AS id, A.UHE_ID AS uheId, A.NOME AS name,
      A.ATIVO_ID AS standardAssetId, A.TIPO_ATIVO_ID AS typeId,
      S.NOME AS standardAssetName, T.NOME AS typeName, T.HIERARCHY_LEVEL AS hierarchyLevel
    FROM dbo.ENG_ATIVOS_UHE AS A
    LEFT JOIN dbo.ENG_ATIVOS AS S ON S.ATIVO_ID = A.ATIVO_ID
    LEFT JOIN dbo.ENG_TIPOS_ATIVOS AS T ON T.TIPO_ATIVO_ID = A.TIPO_ATIVO_ID
    WHERE A.ATIVO_UHE_ID = @id;

    SELECT P.ATIVO_UHE_PAI_ID AS id, A.NOME AS name
    FROM dbo.ENG_ATIVOS_UHE_PAIS AS P
    INNER JOIN dbo.ENG_ATIVOS_UHE AS A ON A.ATIVO_UHE_ID = P.ATIVO_UHE_PAI_ID
    WHERE P.ATIVO_UHE_ID = @id
    ORDER BY A.NOME;

    SELECT M.MAPPING_ID AS id, M.SISTEMA_ID AS systemId, S.SISTEMA AS systemName,
      M.EXTERNO_ID AS externalId
    FROM dbo.ENG_ATIVOS_UHE_Mapping AS M
    INNER JOIN dbo.ENG_SISTEMAS AS S ON S.SISTEMA_ID = M.SISTEMA_ID
    WHERE M.ATIVO_UHE_ID = @id
    ORDER BY S.SISTEMA, M.MAPPING_ID;
  `);
  if (!result.recordsets[0][0]) throw validationError('Ativo não encontrado.', 404);
  return { ...result.recordsets[0][0], parents: result.recordsets[1], mappings: result.recordsets[2] };
}

/** Busca paginada curta para adicionar múltiplos pais sem materializar a árvore inteira. */
async function searchAssetParentOptions({ uheId, search = '', excludeId = null }) {
  const parsedUheId = integerValue(uheId, 'UHE');
  const parsedExcludeId = integerValue(excludeId, 'Ativo', { nullable: true });
  const term = String(search || '').trim().slice(0, 50);
  const pool = await getPool();
  const result = await pool.request()
    .input('uheId', sql.Int, parsedUheId)
    .input('excludeId', sql.Int, parsedExcludeId)
    .input('term', sql.NVarChar(52), `%${term.replaceAll('[', '[[]').replaceAll('%', '[%]').replaceAll('_', '[_]')}%`)
    .query(`
      SELECT TOP (40) A.ATIVO_UHE_ID AS id, A.NOME AS name,
        T.NOME AS typeName, T.HIERARCHY_LEVEL AS hierarchyLevel
      FROM dbo.ENG_ATIVOS_UHE AS A
      LEFT JOIN dbo.ENG_TIPOS_ATIVOS AS T ON T.TIPO_ATIVO_ID = A.TIPO_ATIVO_ID
      WHERE A.UHE_ID = @uheId AND (@excludeId IS NULL OR A.ATIVO_UHE_ID <> @excludeId)
        AND A.NOME LIKE @term
      ORDER BY A.NOME, A.ATIVO_UHE_ID;
    `);
  return result.recordset;
}

async function validateReferences(transaction, asset) {
  if ((asset.standardAssetId === null) !== (asset.typeId === null)) {
    throw validationError('Ativo padronizado e tipo devem ser informados em conjunto.');
  }
  const request = new sql.Request(transaction)
    .input('uheId', sql.Int, asset.uheId)
    .input('standardAssetId', sql.Int, asset.standardAssetId)
    .input('typeId', sql.Int, asset.typeId);
  const result = await request.query(`
    SELECT
      CASE WHEN EXISTS (SELECT 1 FROM dbo.ENG_UHES WHERE UP_COD = @uheId) THEN 1 ELSE 0 END AS validUhe,
      CASE WHEN @standardAssetId IS NULL OR EXISTS (
        SELECT 1 FROM dbo.ENG_ATIVO_TIPOS
        WHERE ATIVO_ID = @standardAssetId AND TIPO_ATIVO_ID = @typeId
      ) THEN 1 ELSE 0 END AS validClassification;
  `);
  if (!result.recordset[0].validUhe) throw validationError('A UHE informada não existe.');
  if (!result.recordset[0].validClassification) {
    throw validationError('O tipo selecionado não é permitido para esse ativo padronizado.');
  }
  if (asset.parentIds.includes(asset.id)) throw validationError('Um ativo não pode ser pai de si mesmo.');

  if (asset.parentIds.length) {
    const parents = await new sql.Request(transaction)
      .input('uheId', sql.Int, asset.uheId)
      .input('parentIds', sql.NVarChar(sql.MAX), JSON.stringify(asset.parentIds))
      .query(`
        SELECT ATIVO_UHE_ID AS id FROM dbo.ENG_ATIVOS_UHE
        WHERE UHE_ID = @uheId AND ATIVO_UHE_ID IN (SELECT CONVERT(int, value) FROM OPENJSON(@parentIds));
      `);
    if (parents.recordset.length !== asset.parentIds.length) {
      throw validationError('Todos os pais devem pertencer à mesma UHE do ativo.');
    }
  }

  if (asset.id && asset.parentIds.length) {
    const cycle = await new sql.Request(transaction)
      .input('id', sql.Int, asset.id)
      .input('parentIds', sql.NVarChar(sql.MAX), JSON.stringify(asset.parentIds))
      .query(`
        WITH Descendants AS (
          SELECT P.ATIVO_UHE_ID AS id
          FROM dbo.ENG_ATIVOS_UHE_PAIS AS P
          WHERE P.ATIVO_UHE_PAI_ID = @id
          UNION ALL
          SELECT P.ATIVO_UHE_ID
          FROM dbo.ENG_ATIVOS_UHE_PAIS AS P
          INNER JOIN Descendants AS D ON D.id = P.ATIVO_UHE_PAI_ID
        )
        SELECT TOP (1) id FROM Descendants
        WHERE id IN (SELECT CONVERT(int, value) FROM OPENJSON(@parentIds))
        OPTION (MAXRECURSION 32767);
      `);
    if (cycle.recordset.length) throw validationError('O vínculo criaria um ciclo na hierarquia de ativos.');
  }
}

async function replaceAssetRelations(transaction, asset) {
  await new sql.Request(transaction)
    .input('id', sql.Int, asset.id)
    .input('parentIds', sql.NVarChar(sql.MAX), JSON.stringify(asset.parentIds))
    .input('mappings', sql.NVarChar(sql.MAX), JSON.stringify(asset.mappings))
    .query(`
      DELETE FROM dbo.ENG_ATIVOS_UHE_PAIS WHERE ATIVO_UHE_ID = @id;
      DELETE FROM dbo.ENG_ATIVOS_UHE_Mapping WHERE ATIVO_UHE_ID = @id;

      INSERT INTO dbo.ENG_ATIVOS_UHE_PAIS (ATIVO_UHE_PAI_ID, ATIVO_UHE_ID)
      SELECT CONVERT(int, value), @id
      FROM OPENJSON(@parentIds);

      INSERT INTO dbo.ENG_ATIVOS_UHE_Mapping (ATIVO_UHE_ID, SISTEMA_ID, EXTERNO_ID)
      SELECT @id, M.systemId, M.externalId
      FROM OPENJSON(@mappings) WITH (
        systemId int '$.systemId',
        externalId nvarchar(50) '$.externalId'
      ) AS M;
    `);
}

async function createConfiguredAsset(payload) {
  const asset = normalizeAsset(payload);
  const pool = await getPool();
  const transaction = new sql.Transaction(pool);
  await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try {
    await validateReferences(transaction, asset);
    const next = await new sql.Request(transaction).query(`
      SELECT ISNULL(MAX(ATIVO_UHE_ID), 0) + 1 AS id
      FROM dbo.ENG_ATIVOS_UHE WITH (UPDLOCK, HOLDLOCK);
    `);
    asset.id = next.recordset[0].id;
    await new sql.Request(transaction)
      .input('id', sql.Int, asset.id)
      .input('uheId', sql.Int, asset.uheId)
      .input('name', sql.NVarChar(50), asset.name)
      .input('standardAssetId', sql.Int, asset.standardAssetId)
      .input('typeId', sql.Int, asset.typeId)
      .query(`
        INSERT INTO dbo.ENG_ATIVOS_UHE (ATIVO_UHE_ID, UHE_ID, NOME, ATIVO_ID, TIPO_ATIVO_ID)
        VALUES (@id, @uheId, @name, @standardAssetId, @typeId);
      `);
    await replaceAssetRelations(transaction, asset);
    await transaction.commit();
    return getConfiguredAsset(asset.id);
  } catch (error) {
    await transaction.rollback().catch(() => {});
    throw error;
  }
}

async function updateConfiguredAsset(id, payload) {
  const asset = normalizeAsset(payload, id);
  const pool = await getPool();
  const transaction = new sql.Transaction(pool);
  await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try {
    const existing = await new sql.Request(transaction).input('id', sql.Int, asset.id)
      .query(`SELECT UHE_ID AS uheId FROM dbo.ENG_ATIVOS_UHE WITH (UPDLOCK, HOLDLOCK) WHERE ATIVO_UHE_ID = @id;`);
    if (!existing.recordset[0]) throw validationError('Ativo não encontrado.', 404);
    if (existing.recordset[0].uheId !== asset.uheId) {
      throw validationError('A UHE de um ativo existente não pode ser alterada.');
    }
    await validateReferences(transaction, asset);
    await new sql.Request(transaction)
      .input('id', sql.Int, asset.id)
      .input('name', sql.NVarChar(50), asset.name)
      .input('standardAssetId', sql.Int, asset.standardAssetId)
      .input('typeId', sql.Int, asset.typeId)
      .query(`
        UPDATE dbo.ENG_ATIVOS_UHE
        SET NOME = @name, ATIVO_ID = @standardAssetId, TIPO_ATIVO_ID = @typeId
        WHERE ATIVO_UHE_ID = @id;
      `);
    await replaceAssetRelations(transaction, asset);
    await transaction.commit();
    return getConfiguredAsset(asset.id);
  } catch (error) {
    await transaction.rollback().catch(() => {});
    throw error;
  }
}

module.exports = {
  listAssetCatalogs,
  listAssetTreeLevel,
  getConfiguredAsset,
  searchAssetParentOptions,
  createConfiguredAsset,
  updateConfiguredAsset
};
