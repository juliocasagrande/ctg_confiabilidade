const { getPool, sql } = require('../config/database');
const { resolveCtgOnsMeta } = require('../services/onsCatalog');
const { syncKpiProjectionsSafely } = require('../services/kpiProjectionService');
const {
  DEFAULT_MPP_PARAMS,
  VALID_MPP_TYPES,
  toIsoDate,
  resolveEffectiveMppParams,
  resolveEffectiveFactorMeta,
  resolveEffectiveFactor,
  calculateFleetMppSchedule
} = require('../services/mppSchedulerEngine');

function extractUnitNumber(unitName) {
  const text = String(unitName || '').trim();
  if (/^UGA/i.test(text)) return null;
  const match = text.match(/^UG[-\s]*0*(\d+)$/i) || text.match(/^0*(\d+)$/);
  return match ? Number(match[1]) : null;
}

function asPositiveInt(value, field, max = 2147483647) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > max) {
    throw Object.assign(new Error(`${field} inválido.`), { statusCode: 400 });
  }
  return n;
}

function asOptionalPositiveFloat(value, field, max = 500000) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0 || n > max) {
    throw Object.assign(new Error(`${field} inválido (deve ser maior que 0 e até ${max}).`), { statusCode: 400 });
  }
  return Number(n.toFixed(2));
}

function asOptionalPositiveInt(value, field, max = 365) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > max) {
    throw Object.assign(new Error(`${field} inválido (inteiro entre 1 e ${max}).`), { statusCode: 400 });
  }
  return n;
}

function asFactor(value, field = 'Fator de utilização') {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0.05 || n > 1) {
    throw Object.assign(new Error(`${field} deve estar entre 5% (0,05) e 100% (1,00).`), { statusCode: 400 });
  }
  return Number(n.toFixed(4));
}

function getActorId(authUser) {
  const id = Number(authUser?.id);
  return Number.isInteger(id) && id > 0 ? id : null;
}

/**
 * Carrega toda a configuração MPP (padrões globais, customizações por UHE, fatores por UG e últimas manutenções).
 */
async function getMppConfiguration({ allowedPlantIds = null } = {}) {
  const pool = await getPool();
  const allowedJson = allowedPlantIds == null ? null : JSON.stringify(allowedPlantIds);

  const result = await pool.request()
    .input('allowedPlants', sql.NVarChar(sql.MAX), allowedJson)
    .query(`
      SELECT
        U.UP_COD AS plantId,
        U.ORDEM AS plantOrder,
        LTRIM(RTRIM(COALESCE(U.PREFIXO, 'UHE'))) AS plantPrefix,
        LTRIM(RTRIM(COALESCE(U.NOME_CURTO, U.NOME))) AS plantName,
        LTRIM(RTRIM(COALESCE(U.NOME, U.NOME_CURTO))) AS plantFullName,
        LTRIM(RTRIM(COALESCE(U.SIGLA, ''))) AS plantAcronym,
        LTRIM(RTRIM(COALESCE(U.POLO_NOME, ''))) AS complexName,
        U.FIM_CONCESSAO AS concessionEnd,
        CU.MPP0_INTERVALO_H,
        CU.MPP0_DURACAO_DIAS,
        CU.MPP1_INTERVALO_H,
        CU.MPP1_DURACAO_DIAS,
        CU.MPP2_INTERVALO_H,
        CU.MPP2_DURACAO_DIAS,
        CU.ALTERADO_EM AS configUpdatedAt
      FROM dbo.ENG_UHES AS U
      LEFT JOIN dbo.PLAN_MPP_CONFIG_UHE AS CU ON CU.UHE_ID = U.UP_COD
      WHERE U.ATIVO = 1
        AND (@allowedPlants IS NULL OR U.UP_COD IN (SELECT CONVERT(int, value) FROM OPENJSON(@allowedPlants)))
      ORDER BY U.ORDEM, U.NOME_CURTO;

      SELECT
        U.UP_COD AS plantId,
        LTRIM(RTRIM(COALESCE(U.PREFIXO, 'UHE'))) AS plantPrefix,
        LTRIM(RTRIM(COALESCE(U.POLO_NOME, ''))) AS complexName,
        LTRIM(RTRIM(COALESCE(U.NOME_CURTO, U.NOME))) AS plantName,
        LTRIM(RTRIM(COALESCE(U.SIGLA, ''))) AS plantAcronym,
        A.ATIVO_UHE_ID AS unitId,
        LTRIM(RTRIM(A.NOME)) AS unitName,
        CAST(ISNULL(G.POTENCIA, 0) AS float) AS powerMw,
        CAST(COALESCE(H.HORIMETRO_ATUAL, G.CHT_ATUAL) AS float) AS horimetroAtual,
        H.ULT_TIPO AS ultimoTipo,
        H.ULTIMA_MANUTENCAO AS ultimaManutencao,
        CAST(H.HORAS_DESDE_ULTIMA_MPP AS float) AS horasDesdeUltimaMpp,
        CAST(H.HORIMETRO_DESDE_ULTIMA_MPP AS float) AS horimetroDesdeUltimaMpp,
        H.MPP0_TERMINO AS mpp0Termino,
        H.MPP1_TERMINO AS mpp1Termino,
        H.MPP2_TERMINO AS mpp2Termino,
        H.MOD_TERMINO AS modTermino,
        CAST(H.HORIMETRO_DESDE_ULTIMA_MPP0 AS float) AS horimetroDesdeMpp0,
        CAST(H.HORIMETRO_DESDE_ULTIMA_MPP1 AS float) AS horimetroDesdeMpp1,
        CAST(H.HORIMETRO_DESDE_ULTIMA_MPP2 AS float) AS horimetroDesdeMpp2,
        CAST(H.HORIMETRO_DESDE_ULTIMA_MOD AS float) AS horimetroDesdeMod,
        H.EXPECTATIVA_PROXIMA_MPP0 AS expectativaProximaMpp0,
        H.EXPECTATIVA_PROXIMA_MPP1 AS expectativaProximaMpp1,
        H.EXPECTATIVA_PROXIMA_MPP2 AS expectativaProximaMpp2,
        H.PROX_MPP0 AS proxMpp0,
        H.PROX_MPP1 AS proxMpp1,
        H.PROX_MPP2 AS proxMpp2,
        H.PROX_MOD AS proxMod,
        H.FATOR_UTILIZACAO AS fatorHorimetro,
        CAST(ISNULL(CG.FATOR_UTILIZACAO, 1.0000) AS float) AS fatorUtilizacao,
        ISNULL(CG.MODO_CALCULO, 'MANUAL') AS modoCalculo,
        CG.PI_TAG AS piTag,
        CAST(CG.FATOR_PI AS float) AS fatorPi,
        CG.PI_ATUALIZADO_EM AS piUpdatedAt,
        CG.PI_BASELINE_JSON AS piBaselineJson,
        CASE WHEN CG.UG_ID IS NOT NULL THEN 1 ELSE 0 END AS hasConfiguredFactor,
        CONVERT(varchar(33), CG.ALTERADO_EM, 126) AS factorVersion,
        CG.ALTERADO_EM AS factorUpdatedAt
      FROM dbo.ENG_UHES AS U
      INNER JOIN dbo.ENG_ATIVOS_UHE AS A ON A.UHE_ID = U.UP_COD
      INNER JOIN dbo.ENG_UGS AS G ON G.UG_COD = A.ATIVO_UHE_ID
      LEFT JOIN dbo.vPLAN_HORIMETROS AS H ON H.UG_ID = A.ATIVO_UHE_ID
      LEFT JOIN dbo.PLAN_MPP_CONFIG_UG AS CG ON CG.UG_ID = A.ATIVO_UHE_ID
      WHERE U.ATIVO = 1
        AND (@allowedPlants IS NULL OR U.UP_COD IN (SELECT CONVERT(int, value) FROM OPENJSON(@allowedPlants)))
      ORDER BY U.ORDEM, U.NOME_CURTO, A.NOME;

      SELECT TIPO_ID AS id, UPPER(LTRIM(RTRIM(TIPO))) AS code,
        LTRIM(RTRIM(COALESCE(TIPO_DESCRICAO, TIPO))) AS name
      FROM dbo.PLAN_MANUTENCAO_TIPOS
      WHERE UPPER(LTRIM(RTRIM(TIPO))) IN ('MPP0', 'MPP1', 'MPP2')
      ORDER BY TIPO_ID;
    `);

  const plantsById = new Map();
  const plants = result.recordsets[0].map((row) => {
    const plantId = Number(row.plantId);
    const onsMeta = resolveCtgOnsMeta({
      acronym: row.plantAcronym,
      shortName: row.plantName,
      name: row.plantFullName
    });
    const custom = {
      mpp0IntervaloH: row.MPP0_INTERVALO_H != null ? Number(row.MPP0_INTERVALO_H) : null,
      mpp0DuracaoDias: row.MPP0_DURACAO_DIAS != null ? Number(row.MPP0_DURACAO_DIAS) : null,
      mpp1IntervaloH: row.MPP1_INTERVALO_H != null ? Number(row.MPP1_INTERVALO_H) : null,
      mpp1DuracaoDias: row.MPP1_DURACAO_DIAS != null ? Number(row.MPP1_DURACAO_DIAS) : null,
      mpp2IntervaloH: row.MPP2_INTERVALO_H != null ? Number(row.MPP2_INTERVALO_H) : null,
      mpp2DuracaoDias: row.MPP2_DURACAO_DIAS != null ? Number(row.MPP2_DURACAO_DIAS) : null
    };
    const hasCustomConfig = Object.values(custom).some((v) => v !== null);
    const entry = {
      plantId,
      plantPrefix: row.plantPrefix || 'UHE',
      plantName: row.plantName,
      plantFullName: row.plantFullName,
      plantAcronym: row.plantAcronym,
      complexName: row.complexName,
      concessionEnd: row.concessionEnd != null && Number.isFinite(Number(row.concessionEnd)) ? Number(row.concessionEnd) : null,
      codCeg: onsMeta ? onsMeta.cod_ceg : null,
      hasCustomConfig,
      customConfig: custom,
      effectiveParams: resolveEffectiveMppParams(custom),
      configUpdatedAt: row.configUpdatedAt ? new Date(row.configUpdatedAt).toISOString() : null,
      units: []
    };
    plantsById.set(plantId, entry);
    return entry;
  });

  const units = result.recordsets[1].map((row) => {
    const plantId = Number(row.plantId);
    const plant = plantsById.get(plantId);
    const fatorHorimetro = row.fatorHorimetro != null && Number(row.fatorHorimetro) > 0 && Number(row.fatorHorimetro) <= 1.2
      ? Number(Math.min(1, Number(row.fatorHorimetro)).toFixed(4))
      : null;
    const fatorUtilizacao = Number(row.fatorUtilizacao) || 1;
    const rawModo = String(row.modoCalculo || 'MANUAL').toUpperCase();
    const modoCalculo = ['MANUAL', 'AUTO', 'PI'].includes(rawModo) ? rawModo : 'MANUAL';
    const fatorPi = row.fatorPi != null && Number(row.fatorPi) > 0 && Number(row.fatorPi) <= 1
      ? Number(Number(row.fatorPi).toFixed(4))
      : null;
    const piTag = row.piTag ? String(row.piTag).trim() : null;
    const piUpdatedAt = row.piUpdatedAt ? new Date(row.piUpdatedAt).toISOString() : null;
    const factorMeta = resolveEffectiveFactorMeta({
      fatorUtilizacao,
      modoCalculo,
      fatorHorimetro,
      fatorPi,
      piTag,
      piUpdatedAt
    });
    const toOptionalFloat = (v) => (v != null && Number.isFinite(Number(v)) ? Number(Number(v).toFixed(2)) : null);
    let piBaseline = null;
    if (row.piBaselineJson) {
      try { piBaseline = JSON.parse(row.piBaselineJson); }
      catch { piBaseline = { invalid: true }; }
    }
    const item = {
      plantId,
      plantPrefix: row.plantPrefix || plant?.plantPrefix || 'UHE',
      complexName: row.complexName || plant?.complexName || '',
      plantName: row.plantName,
      plantAcronym: row.plantAcronym,
      codCeg: plant?.codCeg || null,
      unitId: Number(row.unitId),
      unitName: row.unitName,
      numeroUg: extractUnitNumber(row.unitName),
      powerMw: Number(row.powerMw) || 0,
      horimetroAtual: toOptionalFloat(row.horimetroAtual),
      ultimoTipo: row.ultimoTipo ? String(row.ultimoTipo).trim() : null,
      ultimaManutencao: toIsoDate(row.ultimaManutencao),
      horasDesdeUltimaMpp: toOptionalFloat(row.horasDesdeUltimaMpp),
      horimetroDesdeUltimaMpp: toOptionalFloat(row.horimetroDesdeUltimaMpp),
      mpp0Termino: toIsoDate(row.mpp0Termino),
      mpp1Termino: toIsoDate(row.mpp1Termino),
      mpp2Termino: toIsoDate(row.mpp2Termino),
      modTermino: toIsoDate(row.modTermino),
      horimetroDesdeMpp0: toOptionalFloat(row.horimetroDesdeMpp0),
      horimetroDesdeMpp1: toOptionalFloat(row.horimetroDesdeMpp1),
      horimetroDesdeMpp2: toOptionalFloat(row.horimetroDesdeMpp2),
      horimetroDesdeMod: toOptionalFloat(row.horimetroDesdeMod),
      expectativaProximaMpp0: toIsoDate(row.expectativaProximaMpp0),
      expectativaProximaMpp1: toIsoDate(row.expectativaProximaMpp1),
      expectativaProximaMpp2: toIsoDate(row.expectativaProximaMpp2),
      proxMpp0: toIsoDate(row.proxMpp0),
      proxMpp1: toIsoDate(row.proxMpp1),
      proxMpp2: toIsoDate(row.proxMpp2),
      proxMod: toIsoDate(row.proxMod),
      fatorHorimetro,
      fatorUtilizacao,
      modoCalculo,
      piTag,
      fatorPi,
      piUpdatedAt,
      factorVersion: row.factorVersion,
      piBaseline,
      hasConfiguredFactor: Boolean(row.hasConfiguredFactor),
      fatorEfetivo: factorMeta.factor,
      fatorOrigem: factorMeta.source,
      factorUpdatedAt: row.factorUpdatedAt ? new Date(row.factorUpdatedAt).toISOString() : null
    };
    if (plant) plant.units.push(item);
    return item;
  });

  const typeIdMap = {};
  const mppTypes = result.recordsets[2].map((row) => {
    typeIdMap[row.code] = Number(row.id);
    return { id: Number(row.id), code: row.code, name: row.name };
  });

  return {
    defaults: DEFAULT_MPP_PARAMS,
    mppTypes,
    typeIdMap,
    plants,
    units
  };
}

/** Salva personalização de intervalos/durações para uma UHE específica. */
async function saveMppUheConfig(uheIdValue, payload = {}, authUser = null) {
  const uheId = asPositiveInt(uheIdValue, 'UHE');
  const mpp0IntervaloH = asOptionalPositiveFloat(payload.mpp0IntervaloH, 'Intervalo MPP0 (h)');
  const mpp0DuracaoDias = asOptionalPositiveInt(payload.mpp0DuracaoDias, 'Duração MPP0 (dias)');
  const mpp1IntervaloH = asOptionalPositiveFloat(payload.mpp1IntervaloH, 'Intervalo MPP1 (h)');
  const mpp1DuracaoDias = asOptionalPositiveInt(payload.mpp1DuracaoDias, 'Duração MPP1 (dias)');
  const mpp2IntervaloH = asOptionalPositiveFloat(payload.mpp2IntervaloH, 'Intervalo MPP2 (h)');
  const mpp2DuracaoDias = asOptionalPositiveInt(payload.mpp2DuracaoDias, 'Duração MPP2 (dias)');
  const actorId = getActorId(authUser);

  const pool = await getPool();
  const exists = await pool.request()
    .input('uheId', sql.Int, uheId)
    .query('SELECT UP_COD FROM dbo.ENG_UHES WHERE UP_COD = @uheId;');
  if (!exists.recordset.length) {
    throw Object.assign(new Error('UHE não encontrada.'), { statusCode: 404 });
  }

  const allNull = [mpp0IntervaloH, mpp0DuracaoDias, mpp1IntervaloH, mpp1DuracaoDias, mpp2IntervaloH, mpp2DuracaoDias]
    .every((v) => v === null);

  if (allNull) {
    await pool.request()
      .input('uheId', sql.Int, uheId)
      .query('DELETE FROM dbo.PLAN_MPP_CONFIG_UHE WHERE UHE_ID = @uheId;');
    return { uheId, reset: true };
  }

  await pool.request()
    .input('uheId', sql.Int, uheId)
    .input('m0i', sql.Float, mpp0IntervaloH)
    .input('m0d', sql.Int, mpp0DuracaoDias)
    .input('m1i', sql.Float, mpp1IntervaloH)
    .input('m1d', sql.Int, mpp1DuracaoDias)
    .input('m2i', sql.Float, mpp2IntervaloH)
    .input('m2d', sql.Int, mpp2DuracaoDias)
    .input('actorId', sql.BigInt, actorId)
    .query(`
      MERGE dbo.PLAN_MPP_CONFIG_UHE WITH (HOLDLOCK) AS T
      USING (SELECT @uheId AS UHE_ID) AS S ON T.UHE_ID = S.UHE_ID
      WHEN MATCHED THEN
        UPDATE SET
          MPP0_INTERVALO_H = @m0i,
          MPP0_DURACAO_DIAS = @m0d,
          MPP1_INTERVALO_H = @m1i,
          MPP1_DURACAO_DIAS = @m1d,
          MPP2_INTERVALO_H = @m2i,
          MPP2_DURACAO_DIAS = @m2d,
          ALTERADO_POR = @actorId,
          ALTERADO_EM = SYSUTCDATETIME()
      WHEN NOT MATCHED THEN
        INSERT (UHE_ID, MPP0_INTERVALO_H, MPP0_DURACAO_DIAS, MPP1_INTERVALO_H, MPP1_DURACAO_DIAS, MPP2_INTERVALO_H, MPP2_DURACAO_DIAS, ALTERADO_POR)
        VALUES (@uheId, @m0i, @m0d, @m1i, @m1d, @m2i, @m2d, @actorId);
    `);

  return { uheId, saved: true };
}

/** Remove personalização da UHE (restaura padrão global). */
async function resetMppUheConfig(uheIdValue) {
  const uheId = asPositiveInt(uheIdValue, 'UHE');
  const pool = await getPool();
  await pool.request()
    .input('uheId', sql.Int, uheId)
    .query('DELETE FROM dbo.PLAN_MPP_CONFIG_UHE WHERE UHE_ID = @uheId;');
  return { uheId, reset: true };
}

/** Salva fator de utilização, modo (MANUAL / AUTO / PI) e tag PI para uma ou várias UGs. */
async function saveMppUgFactors(items = [], authUser = null) {
  if (!Array.isArray(items) || !items.length) {
    throw Object.assign(new Error('Informe ao menos uma UG para salvar o fator de utilização.'), { statusCode: 400 });
  }
  if (items.length > 300) {
    throw Object.assign(new Error('Limite máximo de 300 UGs por atualização.'), { statusCode: 400 });
  }
  const actorId = getActorId(authUser);
  const normalized = items.map((item, idx) => {
    const unitId = asPositiveInt(item.unitId ?? item.ugId, `UG #${idx + 1}`);
    const fator = asFactor(item.fatorUtilizacao, `Fator de utilização da UG #${idx + 1}`);
    const modo = String(item.modoCalculo || 'MANUAL').trim().toUpperCase();
    if (!['MANUAL', 'AUTO', 'PI'].includes(modo)) {
      throw Object.assign(new Error(`Modo de cálculo inválido na UG #${idx + 1}.`), { statusCode: 400 });
    }
    const rawPiTag = item.piTag !== undefined ? String(item.piTag ?? '').trim() : undefined;
    if (rawPiTag !== undefined && rawPiTag.length > 200) {
      throw Object.assign(new Error(`Tag PI da UG #${idx + 1} excede 200 caracteres.`), { statusCode: 400 });
    }
    const piTagProvided = rawPiTag !== undefined;
    const piTag = rawPiTag ? rawPiTag : null;

    // O fator PI é calculado exclusivamente pelo coletor; a tela configura apenas a base manual.
    if (item.fatorPi !== undefined) throw Object.assign(new Error('O fator PI não pode ser informado manualmente.'), { statusCode: 400 });
    const hasFatorPi = false;
    const fatorPi = (item.fatorPi === null || item.fatorPi === undefined || item.fatorPi === '')
      ? null
      : asFactor(item.fatorPi, `Fator PI da UG #${idx + 1}`);
    return { unitId, fator, modo, piTagProvided, piTag, hasFatorPi, fatorPi };
  });

  const pool = await getPool();
  const transaction = new sql.Transaction(pool);
  await transaction.begin();
  try {
    await new sql.Request(transaction)
      .input('itemsJson', sql.NVarChar(sql.MAX), JSON.stringify(normalized))
      .input('actorId', sql.BigInt, actorId)
      .query(`
        MERGE dbo.PLAN_MPP_CONFIG_UG WITH (HOLDLOCK) AS T
        USING (
          SELECT
            unitId AS UG_ID,
            fator AS FATOR_UTILIZACAO,
            modo AS MODO_CALCULO,
            piTagProvided,
            piTag AS PI_TAG,
            hasFatorPi,
            fatorPi AS FATOR_PI
          FROM OPENJSON(@itemsJson) WITH (
            unitId int '$.unitId',
            fator decimal(6, 4) '$.fator',
            modo varchar(10) '$.modo',
            piTagProvided bit '$.piTagProvided',
            piTag nvarchar(200) '$.piTag',
            hasFatorPi bit '$.hasFatorPi',
            fatorPi decimal(6, 4) '$.fatorPi'
          )
        ) AS S ON T.UG_ID = S.UG_ID
        WHEN MATCHED THEN
          UPDATE SET
            FATOR_UTILIZACAO = S.FATOR_UTILIZACAO,
            MODO_CALCULO = S.MODO_CALCULO,
            PI_TAG = CASE WHEN S.piTagProvided = 1 THEN S.PI_TAG ELSE T.PI_TAG END,
            PI_BASELINE_JSON = CASE
              WHEN T.MODO_CALCULO <> S.MODO_CALCULO OR T.FATOR_UTILIZACAO <> S.FATOR_UTILIZACAO
                OR (S.piTagProvided = 1 AND ISNULL(T.PI_TAG, '') <> ISNULL(S.PI_TAG, ''))
                OR S.MODO_CALCULO <> 'PI' THEN NULL ELSE T.PI_BASELINE_JSON END,
            FATOR_PI = CASE
              WHEN T.MODO_CALCULO <> S.MODO_CALCULO OR T.FATOR_UTILIZACAO <> S.FATOR_UTILIZACAO
                OR (S.piTagProvided = 1 AND ISNULL(T.PI_TAG, '') <> ISNULL(S.PI_TAG, ''))
                OR S.MODO_CALCULO <> 'PI' THEN NULL ELSE T.FATOR_PI END,
            PI_ATUALIZADO_EM = CASE
              WHEN T.MODO_CALCULO <> S.MODO_CALCULO OR T.FATOR_UTILIZACAO <> S.FATOR_UTILIZACAO
                OR (S.piTagProvided = 1 AND ISNULL(T.PI_TAG, '') <> ISNULL(S.PI_TAG, ''))
                OR S.MODO_CALCULO <> 'PI' THEN NULL
              WHEN S.hasFatorPi = 1 AND S.FATOR_PI IS NOT NULL THEN SYSUTCDATETIME()
              WHEN S.hasFatorPi = 1 AND S.FATOR_PI IS NULL THEN NULL
              ELSE T.PI_ATUALIZADO_EM
            END,
            ALTERADO_POR = @actorId,
            ALTERADO_EM = SYSUTCDATETIME()
        WHEN NOT MATCHED THEN
          INSERT (UG_ID, FATOR_UTILIZACAO, MODO_CALCULO, PI_TAG, FATOR_PI, PI_ATUALIZADO_EM, ALTERADO_POR)
          VALUES (
            S.UG_ID,
            S.FATOR_UTILIZACAO,
            S.MODO_CALCULO,
            CASE WHEN S.piTagProvided = 1 THEN S.PI_TAG ELSE NULL END,
            CASE WHEN S.hasFatorPi = 1 THEN S.FATOR_PI ELSE NULL END,
            CASE WHEN S.hasFatorPi = 1 AND S.FATOR_PI IS NOT NULL THEN SYSUTCDATETIME() ELSE NULL END,
            @actorId
          );
      `);
    await transaction.commit();
    return { updated: normalized.length };
  } catch (error) {
    await transaction.rollback().catch(() => {});
    throw error;
  }
}

/**
 * Calcula a prévia do cronograma automático de MPPs e identifica conflitos com MPPs já existentes na janela.
 */
async function previewMppSchedule(payload = {}, allowedPlantIds = null) {
  const windowStart = toIsoDate(payload.windowStart);
  const windowEnd = toIsoDate(payload.windowEnd);
  if (!windowStart || !windowEnd || windowEnd < windowStart) {
    throw Object.assign(new Error('Informe uma data de início e término válida para a reprogramação.'), { statusCode: 400 });
  }
  const spanYears = Number(windowEnd.slice(0, 4)) - Number(windowStart.slice(0, 4));
  if (spanYears > 30) {
    throw Object.assign(new Error('A janela de reprogramação não pode exceder 30 anos.'), { statusCode: 400 });
  }
  if (Array.isArray(payload.plantIds) && payload.plantIds.length > 500) {
    throw Object.assign(new Error('Limite máximo de 500 UHEs por seleção.'), { statusCode: 400 });
  }
  if (Array.isArray(payload.unitIds) && payload.unitIds.length > 500) {
    throw Object.assign(new Error('Limite máximo de 500 UGs por seleção.'), { statusCode: 400 });
  }

  const tipos = (Array.isArray(payload.tipos) && payload.tipos.length ? payload.tipos : VALID_MPP_TYPES)
    .map((t) => String(t || '').trim().toUpperCase())
    .filter((t) => VALID_MPP_TYPES.includes(t));
  if (!tipos.length) {
    throw Object.assign(new Error('Selecione ao menos um tipo (MPP0, MPP1 ou MPP2).'), { statusCode: 400 });
  }

  const overrideFactor = (payload.overrideFactor !== null && payload.overrideFactor !== undefined && payload.overrideFactor !== '')
    ? asFactor(payload.overrideFactor, 'Fator de utilização temporário')
    : null;

  const config = await getMppConfiguration({ allowedPlantIds });

  const plantFilter = Array.isArray(payload.plantIds) && payload.plantIds.length
    ? new Set(payload.plantIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))
    : null;
  const unitFilter = Array.isArray(payload.unitIds) && payload.unitIds.length
    ? new Set(payload.unitIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))
    : null;

  const selectedUnits = config.units.filter((u) => {
    if (plantFilter && !plantFilter.has(u.plantId)) return false;
    if (unitFilter && !unitFilter.has(u.unitId)) return false;
    return true;
  });

  if (!selectedUnits.length) {
    throw Object.assign(new Error('Nenhuma unidade geradora selecionada ou autorizada para o cálculo.'), { statusCode: 400 });
  }

  const uheConfigsByPlantId = new Map(config.plants.map((p) => [p.plantId, p.customConfig]));
  const events = calculateFleetMppSchedule(selectedUnits, {
    windowStart,
    windowEnd,
    tipos,
    uheConfigsByPlantId,
    overrideFactor,
    typeIdMap: config.typeIdMap
  });

  // Consulta MPPs oficiais não-terminais já programadas na mesma janela para estas UGs e tipos
  const unitIds = [...new Set(selectedUnits.map((u) => u.unitId))];
  const pool = await getPool();
  const conflictResult = await pool.request()
    .input('unitIds', sql.NVarChar(sql.MAX), JSON.stringify(unitIds))
    .input('tipos', sql.NVarChar(sql.MAX), JSON.stringify(tipos))
    .input('winStart', sql.Date, windowStart)
    .input('winEnd', sql.Date, windowEnd)
    .query(`
      SELECT
        P.PLAN_ID AS id,
        P.UHE_ID AS plantId,
        LTRIM(RTRIM(P.UHE)) AS plantName,
        P.UG_ID AS unitId,
        LTRIM(RTRIM(P.UG)) AS unitName,
        UPPER(LTRIM(RTRIM(P.TIPO))) AS tipo,
        LTRIM(RTRIM(P.STATUS)) AS status,
        P.INICIO AS startDate,
        P.TERMINO AS endDate,
        CASE WHEN AO.PLAN_ID IS NOT NULL THEN 1 ELSE 0 END AS isAutoGenerated
      FROM dbo.vPLAN_MANUTENCAO_UGS AS P
      LEFT JOIN dbo.PLAN_MPP_AUTO_ORIGEM AS AO ON AO.PLAN_ID = P.PLAN_ID
      WHERE P.PLANO = 'Sim'
        AND UPPER(LTRIM(RTRIM(P.STATUS))) NOT IN ('EXECUTADO', 'CANCELADO')
        AND P.UG_ID IN (SELECT CONVERT(int, value) FROM OPENJSON(@unitIds))
        AND UPPER(LTRIM(RTRIM(P.TIPO))) IN ('MPP0', 'MPP1', 'MPP2')
        AND UPPER(LTRIM(RTRIM(P.TIPO))) IN (SELECT CONVERT(nvarchar(20), value) FROM OPENJSON(@tipos))
        AND P.INICIO < DATEADD(DAY, 1, @winEnd)
        AND P.TERMINO >= @winStart
      ORDER BY P.UHE, P.UG, P.INICIO;
    `);

  const existingConflicts = conflictResult.recordset.map((r) => ({
    id: Number(r.id),
    plantId: Number(r.plantId),
    plantName: r.plantName,
    unitId: Number(r.unitId),
    unitName: r.unitName,
    tipo: r.tipo,
    status: r.status,
    start: toIsoDate(r.startDate),
    end: toIsoDate(r.endDate),
    isAutoGenerated: Boolean(r.isAutoGenerated)
  }));

  return {
    windowStart,
    windowEnd,
    tipos,
    selectedUnitsCount: selectedUnits.length,
    events,
    existingConflicts,
    existingConflictsCount: existingConflicts.length
  };
}

/**
 * Grava as MPPs calculadas no planejamento oficial (PLAN_MANUTENCAO + PLAN_MANUTENCAO_PERIODO + PLAN_MPP_AUTO_ORIGEM).
 * Suporta mode = 'replace' (cancela MPPs futuras existentes das mesmas UGs/tipos na janela) ou 'keep' (mantém existentes),
 * além de ajustes individuais em MPPs existentes (`existingUpdates`, `existingCancelIds`, `existingKeepIds`).
 */
async function applyMppScheduleToPlanning(payload = {}, authUser = null, allowedPlantIds = null) {
  const windowStart = toIsoDate(payload.windowStart);
  const windowEnd = toIsoDate(payload.windowEnd);
  if (!windowStart || !windowEnd || windowEnd < windowStart) {
    throw Object.assign(new Error('Janela de reprogramação inválida.'), { statusCode: 400 });
  }
  const mode = String(payload.mode || 'replace').toLowerCase();
  if (!['replace', 'keep'].includes(mode)) {
    throw Object.assign(new Error('Modo inválido (use replace ou keep).'), { statusCode: 400 });
  }
  const rawEvents = Array.isArray(payload.events) ? payload.events : [];
  if (rawEvents.length > 500) {
    throw Object.assign(new Error('Limite máximo de 500 eventos por execução.'), { statusCode: 400 });
  }

  const rawExistingUpdates = Array.isArray(payload.existingUpdates) ? payload.existingUpdates : [];
  if (rawExistingUpdates.length > 500) {
    throw Object.assign(new Error('Limite máximo de 500 reagendamentos por execução.'), { statusCode: 400 });
  }
  const normalizedUpdatesMap = new Map();
  rawExistingUpdates.forEach((u, idx) => {
    const planId = asPositiveInt(u?.id ?? u?.planId, `Reagendamento #${idx + 1}`);
    const startIso = toIsoDate(u?.start);
    const endIso = toIsoDate(u?.end);
    if (!startIso || !endIso || endIso < startIso) {
      throw Object.assign(new Error(`Datas inválidas no reagendamento #${idx + 1}.`), { statusCode: 400 });
    }
    normalizedUpdatesMap.set(planId, {
      planId,
      startIso: `${startIso}T00:00:00.000`,
      endIso: `${endIso}T00:00:00.000`
    });
  });
  const normalizedUpdates = [...normalizedUpdatesMap.values()];

  const rawCancelIds = Array.isArray(payload.existingCancelIds) ? payload.existingCancelIds : [];
  const rawKeepIds = Array.isArray(payload.existingKeepIds) ? payload.existingKeepIds : [];
  if (rawCancelIds.length > 500 || rawKeepIds.length > 500) {
    throw Object.assign(new Error('Limite máximo de 500 MPPs existentes por execução.'), { statusCode: 400 });
  }
  const explicitCancelIds = [...new Set(
    rawCancelIds.map((id, idx) => asPositiveInt(id, `Cancelamento #${idx + 1}`))
  )].filter((id) => !normalizedUpdatesMap.has(id));
  const explicitKeepIds = [...new Set([
    ...rawKeepIds.map((id, idx) => asPositiveInt(id, `Manutenção mantida #${idx + 1}`)),
    ...normalizedUpdates.map((u) => u.planId)
  ])];

  if (!rawEvents.length && !normalizedUpdates.length && !explicitCancelIds.length) {
    throw Object.assign(new Error('Nenhuma alteração ou evento MPP selecionado para gravar no planejamento.'), { statusCode: 400 });
  }

  const tipos = (Array.isArray(payload.tipos) && payload.tipos.length
    ? payload.tipos
    : [...new Set(rawEvents.map((e) => e.tipo))]
  ).map((t) => String(t || '').trim().toUpperCase()).filter((t) => VALID_MPP_TYPES.includes(t));

  const actorId = getActorId(authUser);
  const actorLabel = authUser?.name || authUser?.email || 'usuário';

  const normalized = rawEvents.map((ev, idx) => {
    const unitId = asPositiveInt(ev.unitId, `UG do item #${idx + 1}`);
    const tipo = String(ev.tipo || '').trim().toUpperCase();
    if (!VALID_MPP_TYPES.includes(tipo)) {
      throw Object.assign(new Error(`Tipo MPP inválido no item #${idx + 1}.`), { statusCode: 400 });
    }
    const startIso = toIsoDate(ev.start);
    const endIso = toIsoDate(ev.end);
    if (!startIso || !endIso || endIso < startIso) {
      throw Object.assign(new Error(`Datas inválidas no item #${idx + 1}.`), { statusCode: 400 });
    }
    const fator = ev.fatorUtilizacao != null ? asFactor(ev.fatorUtilizacao, `Fator do item #${idx + 1}`) : 1;
    return {
      unitId,
      tipo,
      startIso,
      endIso,
      startDate: new Date(`${startIso}T00:00:00.000Z`),
      endDate: new Date(`${endIso}T00:00:00.000Z`),
      fator,
      ultimaManutencao: toIsoDate(ev.ultimaManutencaoBase),
      atrasada: Boolean(ev.atrasada),
      dataVencimentoOriginal: toIsoDate(ev.dataVencimentoOriginal)
    };
  });

  if (Array.isArray(payload.unitIds) && payload.unitIds.length > 500) {
    throw Object.assign(new Error('Limite máximo de 500 UGs por execução.'), { statusCode: 400 });
  }
  const targetUnitIds = [...new Set([
    ...normalized.map((e) => e.unitId),
    ...(Array.isArray(payload.unitIds) ? payload.unitIds.map(Number).filter((n) => Number.isInteger(n) && n > 0 && n <= 2147483647) : [])
  ])];
  const touchedPlanIds = [...new Set([
    ...normalizedUpdates.map((u) => u.planId),
    ...explicitCancelIds
  ])];

  const pool = await getPool();
  const transaction = new sql.Transaction(pool);
  await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);

  try {
    // Valida existência real das UGs e escopo RBAC de escrita em uma única consulta
    if (targetUnitIds.length) {
      const scopeCheck = await new sql.Request(transaction)
        .input('unitIds', sql.NVarChar(sql.MAX), JSON.stringify(targetUnitIds))
        .input('allowedPlants', sql.NVarChar(sql.MAX), allowedPlantIds === null ? null : JSON.stringify(allowedPlantIds))
        .query(`
          SELECT
            COUNT(DISTINCT A.ATIVO_UHE_ID) AS foundCount,
            SUM(CASE WHEN @allowedPlants IS NOT NULL AND AP.uheId IS NULL THEN 1 ELSE 0 END) AS disallowedCount
          FROM dbo.ENG_ATIVOS_UHE AS A WITH (HOLDLOCK)
          INNER JOIN dbo.ENG_UGS AS G ON G.UG_COD = A.ATIVO_UHE_ID
          LEFT JOIN (
            SELECT DISTINCT CONVERT(int, value) AS uheId
            FROM OPENJSON(@allowedPlants)
          ) AS AP ON AP.uheId = A.UHE_ID
          WHERE A.ATIVO_UHE_ID IN (SELECT CONVERT(int, value) FROM OPENJSON(@unitIds));
        `);
      const foundCount = Number(scopeCheck.recordset[0]?.foundCount || 0);
      const disallowedCount = Number(scopeCheck.recordset[0]?.disallowedCount || 0);
      if (disallowedCount > 0) {
        throw Object.assign(new Error('Você não possui permissão de edição em uma ou mais UHEs selecionadas.'), { statusCode: 403 });
      }
      if (foundCount !== targetUnitIds.length) {
        throw Object.assign(new Error('Uma ou mais UGs selecionadas não existem no cadastro oficial.'), { statusCode: 400 });
      }
    }

    // Valida existência e escopo RBAC dos planejamentos existentes alterados/cancelados individualmente
    if (touchedPlanIds.length) {
      const planScopeCheck = await new sql.Request(transaction)
        .input('planIds', sql.NVarChar(sql.MAX), JSON.stringify(touchedPlanIds))
        .input('allowedPlants', sql.NVarChar(sql.MAX), allowedPlantIds === null ? null : JSON.stringify(allowedPlantIds))
        .input('unitIds', sql.NVarChar(sql.MAX), targetUnitIds.length ? JSON.stringify(targetUnitIds) : null)
        .input('tipos', sql.NVarChar(sql.MAX), JSON.stringify(tipos))
        .input('winStart', sql.Date, windowStart)
        .input('winEnd', sql.Date, windowEnd)
        .query(`
          SELECT
            COUNT(DISTINCT M.PLAN_ID) AS foundCount,
            SUM(CASE WHEN @allowedPlants IS NOT NULL AND AP.uheId IS NULL THEN 1 ELSE 0 END) AS disallowedCount,
            COUNT(DISTINCT P.PLAN_ID) AS eligibleCount
          FROM dbo.PLAN_MANUTENCAO AS M WITH (HOLDLOCK)
          INNER JOIN dbo.ENG_ATIVOS_UHE AS A ON A.ATIVO_UHE_ID = M.ATIVO_UHE_ID
          LEFT JOIN dbo.vPLAN_MANUTENCAO_UGS AS P WITH (HOLDLOCK)
            ON P.PLAN_ID = M.PLAN_ID
            AND P.PLANO = 'Sim'
            AND UPPER(LTRIM(RTRIM(P.STATUS))) NOT IN ('EXECUTADO', 'CANCELADO')
            AND (@unitIds IS NULL OR P.UG_ID IN (SELECT CONVERT(int, value) FROM OPENJSON(@unitIds)))
            AND UPPER(LTRIM(RTRIM(P.TIPO))) IN (SELECT CONVERT(nvarchar(20), value) FROM OPENJSON(@tipos))
            AND P.INICIO < DATEADD(DAY, 1, @winEnd)
            AND P.TERMINO >= @winStart
          LEFT JOIN (
            SELECT DISTINCT CONVERT(int, value) AS uheId
            FROM OPENJSON(@allowedPlants)
          ) AS AP ON AP.uheId = A.UHE_ID
          WHERE M.PLAN_ID IN (SELECT CONVERT(int, value) FROM OPENJSON(@planIds));
        `);
      const foundPlans = Number(planScopeCheck.recordset[0]?.foundCount || 0);
      const disallowedPlans = Number(planScopeCheck.recordset[0]?.disallowedCount || 0);
      if (disallowedPlans > 0) {
        throw Object.assign(new Error('Você não possui permissão de edição em um ou mais planejamentos selecionados.'), { statusCode: 403 });
      }
      if (foundPlans !== touchedPlanIds.length) {
        throw Object.assign(new Error('Um ou mais planejamentos existentes não foram encontrados.'), { statusCode: 400 });
      }
      if (Number(planScopeCheck.recordset[0]?.eligibleCount || 0) !== touchedPlanIds.length) {
        throw Object.assign(new Error('Uma ou mais MPPs existentes não estão elegíveis na janela e na seleção informadas.'), { statusCode: 409 });
      }
    }

    // Carrega estados e IDs dos tipos MPP0/MPP1/MPP2
    const metaResult = await new sql.Request(transaction).query(`
      SELECT
        (SELECT TOP (1) ESTADO_ID FROM dbo.PLAN_MANUTENCAO_ESTADOS WHERE UPPER(LTRIM(RTRIM(ESTADO_NOME))) = N'PLANEJADO') AS plannedStateId,
        (SELECT TOP (1) ESTADO_ID FROM dbo.PLAN_MANUTENCAO_ESTADOS WHERE UPPER(LTRIM(RTRIM(ESTADO_NOME))) = N'REPROGRAMADO') AS reprogrammedStateId,
        (SELECT TOP (1) ESTADO_ID FROM dbo.PLAN_MANUTENCAO_ESTADOS WHERE UPPER(LTRIM(RTRIM(ESTADO_NOME))) = N'CANCELADO') AS canceledStateId;
      SELECT TIPO_ID AS id, UPPER(LTRIM(RTRIM(TIPO))) AS code, LTRIM(RTRIM(COALESCE(TIPO_DESCRICAO, TIPO))) AS name
      FROM dbo.PLAN_MANUTENCAO_TIPOS
      WHERE UPPER(LTRIM(RTRIM(TIPO))) IN ('MPP0', 'MPP1', 'MPP2');
    `);
    const plannedStateId = Number(metaResult.recordsets[0][0]?.plannedStateId);
    const reprogrammedStateId = Number(metaResult.recordsets[0][0]?.reprogrammedStateId) || plannedStateId;
    const canceledStateId = Number(metaResult.recordsets[0][0]?.canceledStateId);
    if (!plannedStateId) {
      throw new Error('O estado Planejado não está cadastrado em PLAN_MANUTENCAO_ESTADOS.');
    }
    const typeMap = new Map(metaResult.recordsets[1].map((r) => [r.code, { id: Number(r.id), name: r.name }]));

    let replacedIds = [];
    const shouldRunBulkReplace = mode === 'replace' && tipos.length && targetUnitIds.length;
    if (shouldRunBulkReplace || explicitCancelIds.length) {
      if (!canceledStateId) {
        throw new Error('O estado Cancelado não está cadastrado em PLAN_MANUTENCAO_ESTADOS.');
      }
      const replaceRes = await new sql.Request(transaction)
        .input('bulkReplace', sql.Bit, shouldRunBulkReplace ? 1 : 0)
        .input('unitIds', sql.NVarChar(sql.MAX), JSON.stringify(targetUnitIds))
        .input('tipos', sql.NVarChar(sql.MAX), JSON.stringify(tipos))
        .input('keepIds', sql.NVarChar(sql.MAX), JSON.stringify(explicitKeepIds))
        .input('cancelIds', sql.NVarChar(sql.MAX), JSON.stringify(explicitCancelIds))
        .input('winStart', sql.Date, windowStart)
        .input('winEnd', sql.Date, windowEnd)
        .input('stateId', sql.Int, canceledStateId)
        .input('obs', sql.NVarChar(sql.MAX), `Cancelado/substituído via recálculo de MPP (${actorLabel}).`)
        .query(`
          DECLARE @ToReplace TABLE (
            planId int NOT NULL PRIMARY KEY,
            startDate datetime NOT NULL,
            endDate datetime NOT NULL
          );
          INSERT INTO @ToReplace (planId, startDate, endDate)
          SELECT P.PLAN_ID, P.INICIO, P.TERMINO
          FROM dbo.vPLAN_MANUTENCAO_UGS AS P
          WHERE P.PLANO = 'Sim'
            AND UPPER(LTRIM(RTRIM(P.STATUS))) NOT IN ('EXECUTADO', 'CANCELADO')
            AND (
              (
                @bulkReplace = 1
                AND P.UG_ID IN (SELECT CONVERT(int, value) FROM OPENJSON(@unitIds))
                AND UPPER(LTRIM(RTRIM(P.TIPO))) IN ('MPP0', 'MPP1', 'MPP2')
                AND UPPER(LTRIM(RTRIM(P.TIPO))) IN (SELECT CONVERT(nvarchar(20), value) FROM OPENJSON(@tipos))
                AND P.INICIO < DATEADD(DAY, 1, @winEnd)
                AND P.TERMINO >= @winStart
                AND P.PLAN_ID NOT IN (SELECT CONVERT(int, value) FROM OPENJSON(@keepIds))
              )
              OR P.PLAN_ID IN (SELECT CONVERT(int, value) FROM OPENJSON(@cancelIds))
            );

          INSERT INTO dbo.PLAN_MANUTENCAO_PERIODO (PLAN_ID, INICIO, TERMINO, ESTADO_ID, DIAS, OBSERVACAO, IDX)
          SELECT
            R.planId,
            R.startDate,
            R.endDate,
            @stateId,
            DATEDIFF(DAY, R.startDate, R.endDate) + 1,
            @obs,
            ISNULL(M.maxIdx, 0) + 1
          FROM @ToReplace AS R
          LEFT JOIN (
            SELECT PLAN_ID, MAX(IDX) AS maxIdx
            FROM dbo.PLAN_MANUTENCAO_PERIODO WITH (UPDLOCK, HOLDLOCK)
            WHERE PLAN_ID IN (SELECT planId FROM @ToReplace)
            GROUP BY PLAN_ID
          ) AS M ON M.PLAN_ID = R.planId;

          SELECT planId FROM @ToReplace ORDER BY planId;
        `);
      replacedIds = replaceRes.recordset.map((r) => Number(r.planId));
    }

    let updatedIds = [];
    if (normalizedUpdates.length) {
      const updateRes = await new sql.Request(transaction)
        .input('updatesJson', sql.NVarChar(sql.MAX), JSON.stringify(normalizedUpdates))
        .input('stateId', sql.Int, reprogrammedStateId)
        .input('obs', sql.NVarChar(sql.MAX), `Reprogramado via Gantt no recálculo de MPP (${actorLabel}).`)
        .query(`
          DECLARE @ToUpdate TABLE (
            planId int NOT NULL PRIMARY KEY,
            startDate datetime NOT NULL,
            endDate datetime NOT NULL
          );
          INSERT INTO @ToUpdate (planId, startDate, endDate)
          SELECT
            U.planId,
            CONVERT(datetime, U.startIso, 126),
            CONVERT(datetime, U.endIso, 126)
          FROM OPENJSON(@updatesJson) WITH (
            planId int '$.planId',
            startIso varchar(30) '$.startIso',
            endIso varchar(30) '$.endIso'
          ) AS U;

          INSERT INTO dbo.PLAN_MANUTENCAO_PERIODO (PLAN_ID, INICIO, TERMINO, ESTADO_ID, DIAS, OBSERVACAO, IDX)
          SELECT
            U.planId,
            U.startDate,
            U.endDate,
            @stateId,
            DATEDIFF(DAY, U.startDate, U.endDate) + 1,
            @obs,
            ISNULL(M.maxIdx, 0) + 1
          FROM @ToUpdate AS U
          LEFT JOIN (
            SELECT PLAN_ID, MAX(IDX) AS maxIdx
            FROM dbo.PLAN_MANUTENCAO_PERIODO WITH (UPDLOCK, HOLDLOCK)
            WHERE PLAN_ID IN (SELECT planId FROM @ToUpdate)
            GROUP BY PLAN_ID
          ) AS M ON M.PLAN_ID = U.planId;

          SELECT planId FROM @ToUpdate ORDER BY planId;
        `);
      updatedIds = updateRes.recordset.map((r) => Number(r.planId));
    }

    const batchRows = normalized.map((item, idx) => {
      const typeInfo = typeMap.get(item.tipo);
      if (!typeInfo) {
        throw Object.assign(new Error(`Tipo ${item.tipo} não cadastrado em PLAN_MANUTENCAO_TIPOS.`), { statusCode: 400 });
      }
      const fatorPct = Math.round(item.fator * 100);
      const obsParts = [
        `Programada automaticamente (${item.tipo}) por ${actorLabel}`,
        item.tipo === 'MPP0' ? 'Intervalo fixo 2,5 anos' : `Fator de utilização: ${fatorPct}%`
      ];
      if (item.ultimaManutencao) obsParts.push(`Base última manut.: ${item.ultimaManutencao}`);
      if (item.atrasada && item.dataVencimentoOriginal) {
        obsParts.push(`Vencimento original: ${item.dataVencimentoOriginal}`);
      }
      return {
        seq: idx + 1,
        unitId: item.unitId,
        typeId: typeInfo.id,
        desc: item.tipo,
        fullDesc: `${typeInfo.name} — Recálculo automático`,
        legend: item.tipo,
        startIso: `${item.startIso}T00:00:00.000`,
        endIso: `${item.endIso}T00:00:00.000`,
        obs: obsParts.join(' · '),
        fator: item.fator,
        ultima: item.ultimaManutencao || null
      };
    });

    let createdIds = [];
    if (batchRows.length) {
      const insertRes = await new sql.Request(transaction)
        .input('eventsJson', sql.NVarChar(sql.MAX), JSON.stringify(batchRows))
        .input('stateId', sql.Int, plannedStateId)
        .input('winStart', sql.Date, windowStart)
        .input('winEnd', sql.Date, windowEnd)
        .input('actorId', sql.BigInt, actorId)
        .query(`
          DECLARE @basePlanId int;
          SELECT @basePlanId = ISNULL(MAX(PLAN_ID), 0) FROM dbo.PLAN_MANUTENCAO WITH (UPDLOCK, HOLDLOCK);

          DECLARE @Batch TABLE (
            planId int NOT NULL PRIMARY KEY,
            unitId int NOT NULL,
            typeId int NOT NULL,
            [desc] nvarchar(150) NOT NULL,
            fullDesc nvarchar(max) NOT NULL,
            legend nvarchar(150) NOT NULL,
            startDate datetime NOT NULL,
            endDate datetime NOT NULL,
            obs nvarchar(max) NOT NULL,
            fator decimal(6, 4) NOT NULL,
            ultima date NULL
          );

          INSERT INTO @Batch (planId, unitId, typeId, [desc], fullDesc, legend, startDate, endDate, obs, fator, ultima)
          SELECT
            @basePlanId + E.seq,
            E.unitId, E.typeId, E.[desc], E.fullDesc, E.legend,
            CONVERT(datetime, E.startIso, 126),
            CONVERT(datetime, E.endIso, 126),
            E.obs, E.fator, E.ultima
          FROM OPENJSON(@eventsJson) WITH (
            seq int '$.seq',
            unitId int '$.unitId',
            typeId int '$.typeId',
            [desc] nvarchar(150) '$.desc',
            fullDesc nvarchar(max) '$.fullDesc',
            legend nvarchar(150) '$.legend',
            startIso varchar(30) '$.startIso',
            endIso varchar(30) '$.endIso',
            obs nvarchar(max) '$.obs',
            fator decimal(6, 4) '$.fator',
            ultima date '$.ultima'
          ) AS E;

          INSERT INTO dbo.PLAN_MANUTENCAO
            (PLAN_ID, ATIVO_UHE_ID, DESCRICAO, CLASSIFICACAO, PRINCIPAL, TIPO_ID,
             EXPURGO_HORAS, RETORNO_DIARIO, BASELINE, GANTT, PLANO, LEGENDA_GRAFICO,
             DESCRICAO_COMPLETA, ATIVO)
          SELECT
            planId, unitId, [desc], N'GUM', 1, typeId,
            0, 0, 0, 1, 1, legend, fullDesc, 1
          FROM @Batch;

          INSERT INTO dbo.PLAN_MANUTENCAO_PERIODO (PLAN_ID, INICIO, TERMINO, ESTADO_ID, DIAS, OBSERVACAO, IDX)
          SELECT planId, startDate, endDate, @stateId, DATEDIFF(DAY, startDate, endDate) + 1, obs, 1
          FROM @Batch;

          INSERT INTO dbo.PLAN_MPP_AUTO_ORIGEM
            (PLAN_ID, ORIGEM, FATOR_UTILIZACAO, ULTIMA_MANUTENCAO, JANELA_INICIO, JANELA_FIM, GERADO_POR)
          SELECT planId, 'AUTO_MPP', fator, ultima, @winStart, @winEnd, @actorId
          FROM @Batch;

          SELECT planId FROM @Batch ORDER BY planId;
        `);

      createdIds = insertRes.recordset.map((r) => Number(r.planId));
    }

    await transaction.commit();
    await syncKpiProjectionsSafely({ planIds: [...createdIds, ...replacedIds, ...updatedIds] });
    return {
      mode,
      createdIds,
      replacedIds,
      updatedIds,
      createdCount: createdIds.length,
      replacedCount: replacedIds.length,
      updatedCount: updatedIds.length
    };
  } catch (error) {
    await transaction.rollback().catch(() => {});
    throw error;
  }
}

module.exports = {
  getMppConfiguration,
  saveMppUheConfig,
  resetMppUheConfig,
  saveMppUgFactors,
  previewMppSchedule,
  applyMppScheduleToPlanning
};
