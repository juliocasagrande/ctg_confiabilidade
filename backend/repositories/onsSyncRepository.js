const { getPool, sql } = require('../config/database');
const { resolveCtgOnsMeta } = require('../services/onsCatalog');
const { syncKpiProjectionsSafely } = require('../services/kpiProjectionService');

function extractUgNumber(unitName, onsName) {
  for (const raw of [unitName, onsName]) {
    const text = String(raw || '').trim();
    if (!text || /^UGA/i.test(text)) continue;
    const m = text.match(/UG[-\s_]*0*(\d+)$/i) || text.match(/^0*(\d+)$/);
    if (m) return Number(m[1]);
  }
  return null;
}

function round8(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Number(n.toFixed(8)) : null;
}

/**
 * Carrega o mapeamento oficial de chaves primárias/estrangeiras entre o catálogo ONS
 * (cod_ceg + numero_ug) e o SQL Server (ENG_UHES.UP_COD -> ENG_ATIVOS_UHE.ATIVO_UHE_ID -> ENG_UG_ONS_NAME.ATIVO_UHE_ID).
 */
async function loadSqlOnsMappings(requestOrPool) {
  const req = typeof requestOrPool.request === 'function' ? requestOrPool.request() : requestOrPool;
  const result = await req.query(`
    SELECT UP_COD AS id,
      LTRIM(RTRIM(SIGLA)) AS acronym,
      LTRIM(RTRIM(COALESCE(NOME_CURTO, NOME))) AS shortName,
      LTRIM(RTRIM(NOME)) AS name,
      LTRIM(RTRIM(COALESCE(ONS_NAME, ''))) AS onsName,
      ISNULL(NR_UGS_ONS, NR_UGS) AS nrUgsOns,
      ISNULL(POTENCIA_ONS, POTENCIA) AS potenciaOns
    FROM dbo.ENG_UHES
    WHERE ATIVO = 1;

    SELECT U.UP_COD AS uheId,
      LTRIM(RTRIM(U.SIGLA)) AS acronym,
      LTRIM(RTRIM(COALESCE(U.NOME_CURTO, U.NOME))) AS shortName,
      LTRIM(RTRIM(U.NOME)) AS name,
      LTRIM(RTRIM(COALESCE(U.ONS_NAME, ''))) AS uheOnsName,
      A.ATIVO_UHE_ID AS ativoUheId,
      LTRIM(RTRIM(A.NOME)) AS ugNome,
      LTRIM(RTRIM(O.ONS_NAME)) AS ugOnsName
    FROM dbo.ENG_UG_ONS_NAME AS O
    INNER JOIN dbo.ENG_ATIVOS_UHE AS A ON A.ATIVO_UHE_ID = O.ATIVO_UHE_ID
    INNER JOIN dbo.ENG_UHES AS U ON U.UP_COD = A.UHE_ID
    WHERE U.ATIVO = 1;
  `);

  const cegToUhe = new Map();
  for (const row of result.recordsets[0]) {
    const meta = resolveCtgOnsMeta({
      acronym: row.acronym,
      shortName: row.shortName,
      name: row.name,
      onsName: row.onsName
    });
    if (meta) {
      cegToUhe.set(meta.cod_ceg, {
        uheId: Number(row.id),
        acronym: row.acronym,
        shortName: row.shortName,
        nrUgsOns: Number(row.nrUgsOns) || meta.quantidade_ugs_escopo,
        potenciaOns: Number(row.potenciaOns) || 0,
        meta
      });
    }
  }

  // Mapa estrito (cod_ceg|numero_ug -> ATIVO_UHE_ID) apenas para UGs com FK válida em ENG_UG_ONS_NAME.
  const cegUgToAtivoId = new Map();
  for (const row of result.recordsets[1]) {
    const meta = resolveCtgOnsMeta({
      acronym: row.acronym,
      shortName: row.shortName,
      name: row.name,
      onsName: row.uheOnsName
    });
    if (!meta) continue;
    const ugNum = extractUgNumber(row.ugNome, row.ugOnsName);
    if (!Number.isInteger(ugNum) || ugNum < 1 || ugNum > meta.quantidade_ugs_escopo) continue;
    cegUgToAtivoId.set(`${meta.cod_ceg}|${ugNum}`, {
      uheId: Number(row.uheId),
      ativoUheId: Number(row.ativoUheId),
      ugOnsName: row.ugOnsName
    });
  }

  return { cegToUhe, cegUgToAtivoId };
}

/**
 * Calcula métricas mensais e acumuladas no ano (YTD) ponderadas por potência (padrão ONS)
 * para popular DISPONIBILIDADE / INDISPONIBILIDADE_* (em fração 0..1) em PERF_KPI_PARAMETROS.
 */
function buildMonthlyAndYtdMetrics(mensalRows) {
  const byCegYear = new Map();
  for (const m of (mensalRows || [])) {
    if (!m.mes_valido) continue;
    const [ano, mes] = String(m.mes).slice(0, 7).split('-').map(Number);
    const key = `${m.cod_ceg}|${ano}`;
    if (!byCegYear.has(key)) byCegYear.set(key, []);
    byCegYear.get(key).push({ ...m, ano, mes });
  }

  const result = new Map();
  for (const list of byCegYear.values()) {
    list.sort((a, b) => a.mes - b.mes);
    let nfYtd = 0;
    let dfYtd = 0;
    let npYtd = 0;
    let dpYtd = 0;
    for (const m of list) {
      const teifaMes = m.denominador_teifa > 0 ? m.numerador_teifa / m.denominador_teifa : 0;
      const teipMes = m.denominador_teip > 0 ? m.numerador_teip / m.denominador_teip : 0;
      const dispMes = (1 - teifaMes) * (1 - teipMes);

      nfYtd += m.numerador_teifa || 0;
      dfYtd += m.denominador_teifa || 0;
      npYtd += m.numerador_teip || 0;
      dpYtd += m.denominador_teip || 0;

      const teifaYtd = dfYtd > 0 ? nfYtd / dfYtd : 0;
      const teipYtd = dpYtd > 0 ? npYtd / dpYtd : 0;
      const dispYtd = (1 - teifaYtd) * (1 - teipYtd);

      result.set(`${m.cod_ceg}|${m.ano}|${m.mes}`, {
        disponibilidade: dispMes,
        disponibilidadeAno: dispYtd,
        indispProgramada: teipMes,
        indispProgramadaAno: teipYtd,
        indispForcada: teifaMes,
        indispForcadaAno: teifaYtd
      });
    }
  }
  return result;
}

/**
 * Sincroniza de forma transacional, validada e respeitando PKs/FKs todos os dados oficiais ONS/MME
 * dos Parquets para o SQL Server:
 *  1. dbo.PERF_ONS_PARAMETROS (PK: ATIVO_UHE_ID, MES, ANO; FK -> ENG_UG_ONS_NAME)
 *  2. dbo.PERF_ONS_TAXAS      (PK: UP_COD, ANO, MES;       FK -> ENG_UHES)
 *  3. dbo.PERF_PROJECOES_TAXAS (referências oficiais MME Portaria 709/2022: TEIF, IP, ID_REF)
 *  4. dbo.PERF_KPI_PARAMETROS (indicadores 60m + mensal + YTD ONS, SAGER e projeções alinhadas)
 */
async function syncOnsDataToSqlServer(dataset, { replaceParameters = false, forceWrite = false } = {}) {
  if (!forceWrite && String(process.env.ONS_SYNC_WRITE_SQL || 'false').toLowerCase() !== 'true') {
    return { skipped: true, updated: 0, reason: 'ONS_SYNC_WRITE_SQL desativado.' };
  }
  if (!dataset?.mes_base || !Array.isArray(dataset?.horas) || !Array.isArray(dataset?.acumulado)) {
    return { skipped: true, updated: 0, reason: 'Dataset ONS incompleto ou vazio.' };
  }

  const pool = await getPool();
  const transaction = new sql.Transaction(pool);
  await transaction.begin();

  try {
    const { cegToUhe, cegUgToAtivoId } = await loadSqlOnsMappings(new sql.Request(transaction));

    // 1. Validar e preparar linhas de PERF_ONS_PARAMETROS (apenas UGs válidas com FK em ENG_UG_ONS_NAME)
    const paramRows = [];
    let skippedInvalidParams = 0;
    let minParquetYear = 9999;

    for (const h of dataset.horas) {
      if (!h.valido) {
        skippedInvalidParams += 1;
        continue;
      }
      const ugMap = cegUgToAtivoId.get(`${h.cod_ceg}|${h.ug}`);
      if (!ugMap) {
        skippedInvalidParams += 1;
        continue;
      }
      const [ano, mes] = String(h.data).slice(0, 7).split('-').map(Number);
      const nums = [h.potencia_ug_mw, h.HDCE, h.HDF, h.HDP, h.HEDF, h.HEDP, h.HP, h.HRD, h.HS];
      if (!Number.isInteger(ano) || !Number.isInteger(mes) || mes < 1 || mes > 12
        || nums.some((v) => !Number.isFinite(Number(v)) || Number(v) < 0)
        || Number(h.potencia_ug_mw) <= 0 || Number(h.HP) <= 0) {
        skippedInvalidParams += 1;
        continue;
      }
      if (ano < minParquetYear) minParquetYear = ano;
      paramRows.push({
        ativoUheId: ugMap.ativoUheId,
        mes,
        ano,
        potencia: Number(h.potencia_ug_mw),
        hdce: Number(h.HDCE),
        hdf: Number(h.HDF),
        hdp: Number(h.HDP),
        hedf: Number(h.HEDF),
        hedp: Number(h.HEDP),
        hp: Number(h.HP),
        hrd: Number(h.HRD),
        hs: Number(h.HS)
      });
    }

    if (!paramRows.length) {
      throw new Error('Nenhum parâmetro mensal ONS válido mapeado para ENG_UG_ONS_NAME.');
    }

    const paramQuery = `
      DECLARE @Stg TABLE (
        ATIVO_UHE_ID int NOT NULL,
        MES int NOT NULL,
        ANO int NOT NULL,
        POTENCIA float NOT NULL,
        HDCE float NOT NULL,
        HDF float NOT NULL,
        HDP float NOT NULL,
        HEDF float NOT NULL,
        HEDP float NOT NULL,
        HP float NOT NULL,
        HRD float NOT NULL,
        HS float NOT NULL,
        PRIMARY KEY (ATIVO_UHE_ID, MES, ANO)
      );

      INSERT INTO @Stg (ATIVO_UHE_ID, MES, ANO, POTENCIA, HDCE, HDF, HDP, HEDF, HEDP, HP, HRD, HS)
      SELECT ativoUheId, mes, ano, potencia, hdce, hdf, hdp, hedf, hedp, hp, hrd, hs
      FROM OPENJSON(@rowsJson) WITH (
        ativoUheId int '$.ativoUheId',
        mes int '$.mes',
        ano int '$.ano',
        potencia float '$.potencia',
        hdce float '$.hdce',
        hdf float '$.hdf',
        hdp float '$.hdp',
        hedf float '$.hedf',
        hedp float '$.hedp',
        hp float '$.hp',
        hrd float '$.hrd',
        hs float '$.hs'
      );

      IF @replaceAll = 1
      BEGIN
        DECLARE @delAll int = (SELECT COUNT(*) FROM dbo.PERF_ONS_PARAMETROS);
        DELETE FROM dbo.PERF_ONS_PARAMETROS;
        INSERT INTO dbo.PERF_ONS_PARAMETROS
          (ATIVO_UHE_ID, MES, ANO, POTENCIA, HDCE, HDF, HDP, HEDF, HEDP, HP, HRD, HS)
        SELECT ATIVO_UHE_ID, MES, ANO, POTENCIA, HDCE, HDF, HDP, HEDF, HEDP, HP, HRD, HS
        FROM @Stg;
        SELECT @delAll AS deletedCount, @@ROWCOUNT AS insertedCount, 0 AS updatedCount;
      END
      ELSE
      BEGIN
        DELETE T
        FROM dbo.PERF_ONS_PARAMETROS AS T
        WHERE T.ANO >= @minYear
          AND NOT EXISTS (
            SELECT 1 FROM @Stg AS S
            WHERE S.ATIVO_UHE_ID = T.ATIVO_UHE_ID AND S.ANO = T.ANO AND S.MES = T.MES
          );
        DECLARE @deleted int = @@ROWCOUNT;

        UPDATE T
        SET T.POTENCIA = S.POTENCIA,
            T.HDCE = S.HDCE,
            T.HDF = S.HDF,
            T.HDP = S.HDP,
            T.HEDF = S.HEDF,
            T.HEDP = S.HEDP,
            T.HP = S.HP,
            T.HRD = S.HRD,
            T.HS = S.HS
        FROM dbo.PERF_ONS_PARAMETROS AS T
        INNER JOIN @Stg AS S
          ON S.ATIVO_UHE_ID = T.ATIVO_UHE_ID AND S.ANO = T.ANO AND S.MES = T.MES
        WHERE ABS(ISNULL(T.POTENCIA, -1) - S.POTENCIA) > 1e-9
           OR ABS(ISNULL(T.HDCE, -1) - S.HDCE) > 1e-9
           OR ABS(ISNULL(T.HDF, -1) - S.HDF) > 1e-9
           OR ABS(ISNULL(T.HDP, -1) - S.HDP) > 1e-9
           OR ABS(ISNULL(T.HEDF, -1) - S.HEDF) > 1e-9
           OR ABS(ISNULL(T.HEDP, -1) - S.HEDP) > 1e-9
           OR ABS(ISNULL(T.HP, -1) - S.HP) > 1e-9
           OR ABS(ISNULL(T.HRD, -1) - S.HRD) > 1e-9
           OR ABS(ISNULL(T.HS, -1) - S.HS) > 1e-9;
        DECLARE @updated int = @@ROWCOUNT;

        INSERT INTO dbo.PERF_ONS_PARAMETROS
          (ATIVO_UHE_ID, MES, ANO, POTENCIA, HDCE, HDF, HDP, HEDF, HEDP, HP, HRD, HS)
        SELECT S.ATIVO_UHE_ID, S.MES, S.ANO, S.POTENCIA, S.HDCE, S.HDF, S.HDP, S.HEDF, S.HEDP, S.HP, S.HRD, S.HS
        FROM @Stg AS S
        WHERE NOT EXISTS (
          SELECT 1 FROM dbo.PERF_ONS_PARAMETROS AS T
          WHERE T.ATIVO_UHE_ID = S.ATIVO_UHE_ID AND T.ANO = S.ANO AND T.MES = S.MES
        );
        DECLARE @inserted int = @@ROWCOUNT;

        SELECT @deleted AS deletedCount, @inserted AS insertedCount, @updated AS updatedCount;
      END
    `;

    const paramRes = await new sql.Request(transaction)
      .input('rowsJson', sql.NVarChar(sql.MAX), JSON.stringify(paramRows))
      .input('replaceAll', sql.Bit, replaceParameters ? 1 : 0)
      .input('minYear', sql.Int, minParquetYear)
      .query(paramQuery);
    const paramStats = paramRes.recordset[0] || {};

    // 2. Upsert das taxas oficiais publicadas do ONS em dbo.PERF_ONS_TAXAS (FK -> ENG_UHES)
    const taxRows = [];
    for (const t of (dataset.taxas_ons_ctg || [])) {
      const uhe = cegToUhe.get(t.cod_ceg);
      if (!uhe) continue;
      const [ano, mes] = String(t.mes).slice(0, 7).split('-').map(Number);
      if (!Number.isInteger(ano) || !Number.isInteger(mes)) continue;
      taxRows.push({
        upCod: uhe.uheId,
        ano,
        mes,
        cenario: 'Oficial',
        teifa: Number.isFinite(Number(t.teifa)) ? Number(t.teifa) : null,
        teifaVersao: Number.isFinite(Number(t.teifa_versao)) ? Number(t.teifa_versao) : 1,
        teip: Number.isFinite(Number(t.teip)) ? Number(t.teip) : null,
        teipVersao: Number.isFinite(Number(t.teip_versao)) ? Number(t.teip_versao) : 1
      });
    }

    let taxStats = { insertedCount: 0, updatedCount: 0 };
    if (taxRows.length) {
      const taxRes = await new sql.Request(transaction)
        .input('rowsJson', sql.NVarChar(sql.MAX), JSON.stringify(taxRows))
        .query(`
          DECLARE @Stg TABLE (
            UP_COD int NOT NULL,
            ANO int NOT NULL,
            MES int NOT NULL,
            CENARIO nvarchar(50) NOT NULL,
            TEIFA float NULL,
            TEIFA_VERSAO int NULL,
            TEIP float NULL,
            TEIP_VERSAO int NULL,
            PRIMARY KEY (UP_COD, ANO, MES)
          );

          INSERT INTO @Stg (UP_COD, ANO, MES, CENARIO, TEIFA, TEIFA_VERSAO, TEIP, TEIP_VERSAO)
          SELECT upCod, ano, mes, cenario, teifa, teifaVersao, teip, teipVersao
          FROM OPENJSON(@rowsJson) WITH (
            upCod int '$.upCod',
            ano int '$.ano',
            mes int '$.mes',
            cenario nvarchar(50) '$.cenario',
            teifa float '$.teifa',
            teifaVersao int '$.teifaVersao',
            teip float '$.teip',
            teipVersao int '$.teipVersao'
          );

          UPDATE T
          SET T.CENARIO = S.CENARIO,
              T.TEIFA = COALESCE(S.TEIFA, T.TEIFA),
              T.TEIFA_VERSAO = COALESCE(S.TEIFA_VERSAO, T.TEIFA_VERSAO),
              T.TEIP = COALESCE(S.TEIP, T.TEIP),
              T.TEIP_VERSAO = COALESCE(S.TEIP_VERSAO, T.TEIP_VERSAO)
          FROM dbo.PERF_ONS_TAXAS AS T
          INNER JOIN @Stg AS S
            ON S.UP_COD = T.UP_COD AND S.ANO = T.ANO AND S.MES = T.MES
          WHERE ABS(ISNULL(T.TEIFA, -1) - ISNULL(S.TEIFA, -1)) > 1e-9
             OR ABS(ISNULL(T.TEIP, -1) - ISNULL(S.TEIP, -1)) > 1e-9
             OR ISNULL(T.TEIFA_VERSAO, -1) <> ISNULL(S.TEIFA_VERSAO, -1)
             OR ISNULL(T.TEIP_VERSAO, -1) <> ISNULL(S.TEIP_VERSAO, -1);
          DECLARE @updated int = @@ROWCOUNT;

          INSERT INTO dbo.PERF_ONS_TAXAS
            (UP_COD, ANO, MES, CENARIO, TEIFA, TEIFA_VERSAO, TEIP, TEIP_VERSAO, TEIFA_OPER, TEIFA_OPER_VERSAO, TEIP_OPER, TEIP_OPER_VERSAO)
          SELECT S.UP_COD, S.ANO, S.MES, S.CENARIO, S.TEIFA, S.TEIFA_VERSAO, S.TEIP, S.TEIP_VERSAO, S.TEIFA, S.TEIFA_VERSAO, S.TEIP, S.TEIP_VERSAO
          FROM @Stg AS S
          WHERE NOT EXISTS (
            SELECT 1 FROM dbo.PERF_ONS_TAXAS AS T
            WHERE T.UP_COD = S.UP_COD AND T.ANO = S.ANO AND T.MES = S.MES
          );
          DECLARE @inserted int = @@ROWCOUNT;

          SELECT @inserted AS insertedCount, @updated AS updatedCount;
        `);
      taxStats = taxRes.recordset[0] || taxStats;
    }

    // 3. Alinhar referências oficiais MME Portaria 709/2022 em dbo.PERF_PROJECOES_TAXAS (ANO >= 2023)
    const refRows = [];
    for (const u of (dataset.usinas || [])) {
      const uhe = cegToUhe.get(u.cod_ceg);
      if (!uhe || !Number.isFinite(u.id_referencia)) continue;
      const startYear = u.inicio_vigencia ? Number(String(u.inicio_vigencia).slice(0, 4)) : 2023;
      refRows.push({
        uheId: uhe.uheId,
        startYear: Number.isInteger(startYear) ? startYear : 2023,
        teif: Number(u.teif_referencia),
        ip: Number(u.ip_referencia),
        idRef: Number(u.id_referencia)
      });
    }

    let projTaxUpdated = 0;
    if (refRows.length) {
      const refRes = await new sql.Request(transaction)
        .input('refJson', sql.NVarChar(sql.MAX), JSON.stringify(refRows))
        .query(`
          DECLARE @Ref TABLE (
            UHE_ID int NOT NULL PRIMARY KEY,
            START_YEAR int NOT NULL,
            TEIF float NOT NULL,
            IP float NOT NULL,
            ID_REF float NOT NULL
          );

          INSERT INTO @Ref (UHE_ID, START_YEAR, TEIF, IP, ID_REF)
          SELECT uheId, startYear, teif, ip, idRef
          FROM OPENJSON(@refJson) WITH (
            uheId int '$.uheId',
            startYear int '$.startYear',
            teif float '$.teif',
            ip float '$.ip',
            idRef float '$.idRef'
          );

          UPDATE T
          SET T.TEIF = R.TEIF,
              T.IP = R.IP,
              T.ID_REF = R.ID_REF
          FROM dbo.PERF_PROJECOES_TAXAS AS T
          INNER JOIN @Ref AS R ON R.UHE_ID = T.UHE_ID
          WHERE T.ANO >= R.START_YEAR
            AND (ABS(ISNULL(T.ID_REF, -1) - R.ID_REF) > 1e-9
              OR ABS(ISNULL(T.TEIF, -1) - R.TEIF) > 1e-9
              OR ABS(ISNULL(T.IP, -1) - R.IP) > 1e-9);
          SELECT @@ROWCOUNT AS affected;
        `);
      projTaxUpdated = Number(refRes.recordset[0]?.affected || 0);
    }

    // 4. Upsert + recálculo de dbo.PERF_KPI_PARAMETROS (mensal, YTD ponderado e 60m ONS)
    const monthlyYtdMap = buildMonthlyAndYtdMetrics(dataset.mensal);
    const kpiRows = [];

    for (const row of dataset.acumulado) {
      if (!row.janela_completa || row.id_verificado === null) continue;
      const uhe = cegToUhe.get(row.cod_ceg);
      if (!uhe) continue;
      const [ano, mes] = String(row.mes_fim_historico).slice(0, 7).split('-').map(Number);
      const my = monthlyYtdMap.get(`${row.cod_ceg}|${ano}|${mes}`);
      const idRef = Number.isFinite(row.id_referencia) ? row.id_referencia : null;
      const fidBruto = idRef && idRef > 0 ? row.id_verificado / idRef : null;
      const tempoFid1 = idRef !== null ? (row.id_verificado - idRef) * uhe.nrUgsOns * 60 : null;

      kpiRows.push({
        uheId: uhe.uheId,
        uhe: uhe.acronym,
        ano,
        mes,
        idRef,
        disp: my ? my.disponibilidade : null,
        dispAno: my ? my.disponibilidadeAno : null,
        indProg: my ? my.indispProgramada : null,
        indProgAno: my ? my.indispProgramadaAno : null,
        indForc: my ? my.indispForcada : null,
        indForcAno: my ? my.indispForcadaAno : null,
        teip: row.teip,
        teifa: row.teifa,
        idv: row.id_verificado,
        fid: fidBruto,
        tempoFid1,
        origem: 'ONS'
      });
    }

    const ytdFixRows = [];
    for (const [key, my] of monthlyYtdMap.entries()) {
      const [ceg, anoStr, mesStr] = key.split('|');
      const uhe = cegToUhe.get(ceg);
      if (!uhe) continue;
      ytdFixRows.push({
        uheId: uhe.uheId,
        ano: Number(anoStr),
        mes: Number(mesStr),
        disp: my.disponibilidade,
        dispAno: my.disponibilidadeAno,
        indProg: my.indispProgramada,
        indProgAno: my.indispProgramadaAno,
        indForc: my.indispForcada,
        indForcAno: my.indispForcadaAno
      });
    }

    let kpiStats = { insertedCount: 0, updatedCount: 0, ytdFixedCount: 0, alignedOtherCount: 0 };
    if (kpiRows.length) {
      const kpiRes = await new sql.Request(transaction)
        .input('kpiJson', sql.NVarChar(sql.MAX), JSON.stringify(kpiRows))
        .query(`
          DECLARE @Stg TABLE (
            UHE_ID int NOT NULL,
            UHE varchar(50) NOT NULL,
            ANO int NOT NULL,
            MES int NOT NULL,
            ID_REF float NULL,
            DISPONIBILIDADE float NULL,
            DISPONIBILIDADE_ANO float NULL,
            INDISPONIBILIDADE_PROGRAMADA float NULL,
            INDISPONIBILIDADE_PROGRAMADA_ANO float NULL,
            INDISPONIBILIDADE_FORCADA float NULL,
            INDISPONIBILIDADE_FORCADA_ANO float NULL,
            TEIP float NOT NULL,
            TEIFA float NOT NULL,
            IDv float NOT NULL,
            FID float NULL,
            TEMPO_FID_1 float NULL,
            ORIGEM varchar(50) NOT NULL,
            PRIMARY KEY (UHE_ID, ANO, MES)
          );

          INSERT INTO @Stg
          SELECT uheId, uhe, ano, mes, idRef, disp, dispAno, indProg, indProgAno, indForc, indForcAno,
                 teip, teifa, idv, fid, tempoFid1, origem
          FROM OPENJSON(@kpiJson) WITH (
            uheId int '$.uheId',
            uhe varchar(50) '$.uhe',
            ano int '$.ano',
            mes int '$.mes',
            idRef float '$.idRef',
            disp float '$.disp',
            dispAno float '$.dispAno',
            indProg float '$.indProg',
            indProgAno float '$.indProgAno',
            indForc float '$.indForc',
            indForcAno float '$.indForcAno',
            teip float '$.teip',
            teifa float '$.teifa',
            idv float '$.idv',
            fid float '$.fid',
            tempoFid1 float '$.tempoFid1',
            origem varchar(50) '$.origem'
          );

          UPDATE T
          SET T.UHE = S.UHE,
              T.ID_REF = COALESCE(S.ID_REF, T.ID_REF),
              T.DISPONIBILIDADE = COALESCE(S.DISPONIBILIDADE, T.DISPONIBILIDADE),
              T.DISPONIBILIDADE_ANO = COALESCE(S.DISPONIBILIDADE_ANO, T.DISPONIBILIDADE_ANO),
              T.INDISPONIBILIDADE_PROGRAMADA = COALESCE(S.INDISPONIBILIDADE_PROGRAMADA, T.INDISPONIBILIDADE_PROGRAMADA),
              T.INDISPONIBILIDADE_PROGRAMADA_ANO = COALESCE(S.INDISPONIBILIDADE_PROGRAMADA_ANO, T.INDISPONIBILIDADE_PROGRAMADA_ANO),
              T.INDISPONIBILIDADE_FORCADA = COALESCE(S.INDISPONIBILIDADE_FORCADA, T.INDISPONIBILIDADE_FORCADA),
              T.INDISPONIBILIDADE_FORCADA_ANO = COALESCE(S.INDISPONIBILIDADE_FORCADA_ANO, T.INDISPONIBILIDADE_FORCADA_ANO),
              T.TEIP = S.TEIP,
              T.TEIFA = S.TEIFA,
              T.IDv = S.IDv,
              T.FID = COALESCE(S.FID, T.FID),
              T.TEMPO_FID_1 = COALESCE(S.TEMPO_FID_1, T.TEMPO_FID_1),
              T.ORIGEM = S.ORIGEM
          FROM dbo.PERF_KPI_PARAMETROS AS T
          INNER JOIN @Stg AS S
            ON S.UHE_ID = T.UHE_ID AND S.ANO = T.ANO AND S.MES = T.MES
          WHERE ABS(ISNULL(T.TEIFA, -1) - S.TEIFA) > 1e-9
             OR ABS(ISNULL(T.TEIP, -1) - S.TEIP) > 1e-9
             OR ABS(ISNULL(T.IDv, -1) - S.IDv) > 1e-9
             OR ABS(ISNULL(T.ID_REF, -1) - ISNULL(S.ID_REF, -1)) > 1e-9
             OR ABS(ISNULL(T.FID, -1) - ISNULL(S.FID, -1)) > 1e-9
             OR ABS(ISNULL(T.DISPONIBILIDADE, -1) - ISNULL(S.DISPONIBILIDADE, -1)) > 1e-9
             OR ABS(ISNULL(T.DISPONIBILIDADE_ANO, -1) - ISNULL(S.DISPONIBILIDADE_ANO, -1)) > 1e-9
             OR ABS(ISNULL(T.INDISPONIBILIDADE_PROGRAMADA_ANO, -1) - ISNULL(S.INDISPONIBILIDADE_PROGRAMADA_ANO, -1)) > 1e-9
             OR ABS(ISNULL(T.INDISPONIBILIDADE_FORCADA_ANO, -1) - ISNULL(S.INDISPONIBILIDADE_FORCADA_ANO, -1)) > 1e-9
             OR ISNULL(T.ORIGEM, '') <> S.ORIGEM;
          DECLARE @updated int = @@ROWCOUNT;

          INSERT INTO dbo.PERF_KPI_PARAMETROS
            (UHE_ID, UHE, ANO, MES, ID_REF, DISPONIBILIDADE, DISPONIBILIDADE_ANO,
             INDISPONIBILIDADE_PROGRAMADA, INDISPONIBILIDADE_PROGRAMADA_ANO,
             INDISPONIBILIDADE_FORCADA, INDISPONIBILIDADE_FORCADA_ANO,
             TEIP, TEIFA, IDv, FID, TEMPO_FID_1, ORIGEM)
          SELECT S.UHE_ID, S.UHE, S.ANO, S.MES, S.ID_REF, S.DISPONIBILIDADE, S.DISPONIBILIDADE_ANO,
                 S.INDISPONIBILIDADE_PROGRAMADA, S.INDISPONIBILIDADE_PROGRAMADA_ANO,
                 S.INDISPONIBILIDADE_FORCADA, S.INDISPONIBILIDADE_FORCADA_ANO,
                 S.TEIP, S.TEIFA, S.IDv, S.FID, S.TEMPO_FID_1, S.ORIGEM
          FROM @Stg AS S
          WHERE NOT EXISTS (
            SELECT 1 FROM dbo.PERF_KPI_PARAMETROS AS T
            WHERE T.UHE_ID = S.UHE_ID AND T.ANO = S.ANO AND T.MES = S.MES
          );
          DECLARE @inserted int = @@ROWCOUNT;

          SELECT @inserted AS insertedCount, @updated AS updatedCount;
        `);
      kpiStats.insertedCount = Number(kpiRes.recordset[0]?.insertedCount || 0);
      kpiStats.updatedCount = Number(kpiRes.recordset[0]?.updatedCount || 0);
    }

    // Corrige métricas mensais/YTD em PERF_KPI_PARAMETROS para anos 2020..2024 também (onde há Parquets ONS)
    if (ytdFixRows.length) {
      const ytdRes = await new sql.Request(transaction)
        .input('ytdJson', sql.NVarChar(sql.MAX), JSON.stringify(ytdFixRows))
        .query(`
          DECLARE @Stg TABLE (
            UHE_ID int NOT NULL,
            ANO int NOT NULL,
            MES int NOT NULL,
            DISPONIBILIDADE float NOT NULL,
            DISPONIBILIDADE_ANO float NOT NULL,
            INDISPONIBILIDADE_PROGRAMADA float NOT NULL,
            INDISPONIBILIDADE_PROGRAMADA_ANO float NOT NULL,
            INDISPONIBILIDADE_FORCADA float NOT NULL,
            INDISPONIBILIDADE_FORCADA_ANO float NOT NULL,
            PRIMARY KEY (UHE_ID, ANO, MES)
          );

          INSERT INTO @Stg
          SELECT uheId, ano, mes, disp, dispAno, indProg, indProgAno, indForc, indForcAno
          FROM OPENJSON(@ytdJson) WITH (
            uheId int '$.uheId',
            ano int '$.ano',
            mes int '$.mes',
            disp float '$.disp',
            dispAno float '$.dispAno',
            indProg float '$.indProg',
            indProgAno float '$.indProgAno',
            indForc float '$.indForc',
            indForcAno float '$.indForcAno'
          );

          UPDATE T
          SET T.DISPONIBILIDADE = S.DISPONIBILIDADE,
              T.DISPONIBILIDADE_ANO = S.DISPONIBILIDADE_ANO,
              T.INDISPONIBILIDADE_PROGRAMADA = S.INDISPONIBILIDADE_PROGRAMADA,
              T.INDISPONIBILIDADE_PROGRAMADA_ANO = S.INDISPONIBILIDADE_PROGRAMADA_ANO,
              T.INDISPONIBILIDADE_FORCADA = S.INDISPONIBILIDADE_FORCADA,
              T.INDISPONIBILIDADE_FORCADA_ANO = S.INDISPONIBILIDADE_FORCADA_ANO
          FROM dbo.PERF_KPI_PARAMETROS AS T
          INNER JOIN @Stg AS S
            ON S.UHE_ID = T.UHE_ID AND S.ANO = T.ANO AND S.MES = T.MES
          WHERE T.ORIGEM = 'ONS'
            AND (ABS(ISNULL(T.DISPONIBILIDADE, -1) - S.DISPONIBILIDADE) > 1e-9
              OR ABS(ISNULL(T.DISPONIBILIDADE_ANO, -1) - S.DISPONIBILIDADE_ANO) > 1e-9
              OR ABS(ISNULL(T.INDISPONIBILIDADE_PROGRAMADA, -1) - S.INDISPONIBILIDADE_PROGRAMADA) > 1e-9
              OR ABS(ISNULL(T.INDISPONIBILIDADE_PROGRAMADA_ANO, -1) - S.INDISPONIBILIDADE_PROGRAMADA_ANO) > 1e-9
              OR ABS(ISNULL(T.INDISPONIBILIDADE_FORCADA, -1) - S.INDISPONIBILIDADE_FORCADA) > 1e-9
              OR ABS(ISNULL(T.INDISPONIBILIDADE_FORCADA_ANO, -1) - S.INDISPONIBILIDADE_FORCADA_ANO) > 1e-9);
          SELECT @@ROWCOUNT AS affected;
        `);
      kpiStats.ytdFixedCount = Number(ytdRes.recordset[0]?.affected || 0);
    }

    // 5. Alinha ID_REF oficial MME 709/2022, IDv = (1-TEIFA)*(1-TEIP) e FID = IDv/ID_REF
    //    em todos os registros >= 2023 (ONS históricos 2023-2024, SAGER e PROJ) + recalcula SAGER 60m e YTD ponderados por potência.
    if (refRows.length) {
      const [baseYear, baseMonth] = String(dataset.mes_base).slice(0, 7).split('-').map(Number);
      const baseSeq = baseYear * 12 + baseMonth;

      const alignRes = await new sql.Request(transaction)
        .input('refJson', sql.NVarChar(sql.MAX), JSON.stringify(refRows))
        .input('baseSeq', sql.Int, baseSeq)
        .input('baseYear', sql.Int, baseYear)
        .input('baseMonth', sql.Int, baseMonth)
        .query(`
          DECLARE @Ref TABLE (
            UHE_ID int NOT NULL PRIMARY KEY,
            START_YEAR int NOT NULL,
            TEIF float NOT NULL,
            IP float NOT NULL,
            ID_REF float NOT NULL
          );

          INSERT INTO @Ref (UHE_ID, START_YEAR, TEIF, IP, ID_REF)
          SELECT uheId, startYear, teif, ip, idRef
          FROM OPENJSON(@refJson) WITH (
            uheId int '$.uheId',
            startYear int '$.startYear',
            teif float '$.teif',
            ip float '$.ip',
            idRef float '$.idRef'
          );

          -- Materializa SagerMensal e Unificado uma única vez para evitar 5 reavaliações correlacionadas da view SAGER
          CREATE TABLE #Unificado (
            UHE_ID int NOT NULL,
            ANO int NOT NULL,
            MES int NOT NULL,
            MesSeq int NOT NULL,
            IS_SAGER bit NOT NULL,
            NUM_TEIFA float NULL,
            DEN_TEIFA float NULL,
            NUM_TEIP float NULL,
            DEN_TEIP float NULL,
            PRIMARY KEY CLUSTERED (UHE_ID, MesSeq, IS_SAGER)
          );

          INSERT INTO #Unificado (UHE_ID, ANO, MES, MesSeq, IS_SAGER, NUM_TEIFA, DEN_TEIFA, NUM_TEIP, DEN_TEIP)
          SELECT
            A.UHE_ID,
            P.ANO,
            P.MES,
            (P.ANO * 12 + P.MES) AS MesSeq,
            0 AS IS_SAGER,
            SUM(P.POTENCIA * (P.HDF + P.HEDF)) AS NUM_TEIFA,
            SUM(P.POTENCIA * (P.HDF + P.HEDF + P.HS + P.HDCE + P.HRD)) AS DEN_TEIFA,
            SUM(P.POTENCIA * (P.HDP + P.HEDP)) AS NUM_TEIP,
            SUM(P.POTENCIA * P.HP) AS DEN_TEIP
          FROM dbo.PERF_ONS_PARAMETROS AS P
          INNER JOIN dbo.ENG_ATIVOS_UHE AS A ON A.ATIVO_UHE_ID = P.ATIVO_UHE_ID
          GROUP BY A.UHE_ID, P.ANO, P.MES;

          INSERT INTO #Unificado (UHE_ID, ANO, MES, MesSeq, IS_SAGER, NUM_TEIFA, DEN_TEIFA, NUM_TEIP, DEN_TEIP)
          SELECT
            U.UP_COD AS UHE_ID,
            S.ANO,
            S.MES,
            (S.ANO * 12 + S.MES) AS MesSeq,
            1 AS IS_SAGER,
            SUM(COALESCE(G.POTENCIA, S.POTENCIA, 0) * (S.HDF_M + S.HEDF_M)) AS NUM_TEIFA,
            SUM(COALESCE(G.POTENCIA, S.POTENCIA, 0) * (S.HDF_M + S.HEDF_M + S.HS_M + S.HDCE_M + S.HRD_M)) AS DEN_TEIFA,
            SUM(COALESCE(G.POTENCIA, S.POTENCIA, 0) * (S.HDP_M + S.HEDP_M)) AS NUM_TEIP,
            SUM(COALESCE(G.POTENCIA, S.POTENCIA, 0) * S.HP_M) AS DEN_TEIP
          FROM (
            SELECT
              UG_ID,
              ANO,
              MES,
              MAX(ISNULL(POTENCIA, 0)) AS POTENCIA,
              MAX(ISNULL(HP, 0)) AS HP_M,
              SUM(ISNULL(HDF, 0)) AS HDF_M,
              SUM(ISNULL(HEDF, 0)) AS HEDF_M,
              SUM(ISNULL(HDP, 0)) AS HDP_M,
              SUM(ISNULL(HEDP, 0)) AS HEDP_M,
              SUM(ISNULL(HS, 0)) AS HS_M,
              SUM(ISNULL(HRD, 0)) AS HRD_M,
              SUM(ISNULL(HDCE, 0)) AS HDCE_M
            FROM dbo.vPERF_ONS_SAGER_PARAMETROS
            WHERE (ANO > @baseYear OR (ANO = @baseYear AND MES > @baseMonth))
            GROUP BY UG_ID, ANO, MES
          ) AS S
          INNER JOIN dbo.ENG_ATIVOS_UHE AS A ON A.ATIVO_UHE_ID = S.UG_ID
          INNER JOIN dbo.ENG_UHES AS U ON U.UP_COD = A.UHE_ID AND U.ATIVO = 1
          INNER JOIN dbo.ENG_UGS AS G ON G.UG_COD = A.ATIVO_UHE_ID
          INNER JOIN dbo.ENG_UG_ONS_NAME AS O ON O.ATIVO_UHE_ID = A.ATIVO_UHE_ID
          GROUP BY U.UP_COD, S.ANO, S.MES;

          ;WITH SagerCalc AS (
            SELECT
              SM.UHE_ID,
              SM.ANO,
              SM.MES,
              CASE WHEN SM.DEN_TEIFA > 0 THEN SM.NUM_TEIFA / SM.DEN_TEIFA ELSE 0 END AS TEIFA_MES,
              CASE WHEN SM.DEN_TEIP > 0 THEN SM.NUM_TEIP / SM.DEN_TEIP ELSE 0 END AS TEIP_MES,
              (SELECT SUM(U2.NUM_TEIFA) / NULLIF(SUM(U2.DEN_TEIFA), 0)
               FROM #Unificado U2
               WHERE U2.UHE_ID = SM.UHE_ID AND U2.ANO = SM.ANO AND U2.MES <= SM.MES) AS TEIFA_YTD,
              (SELECT SUM(U2.NUM_TEIP) / NULLIF(SUM(U2.DEN_TEIP), 0)
               FROM #Unificado U2
               WHERE U2.UHE_ID = SM.UHE_ID AND U2.ANO = SM.ANO AND U2.MES <= SM.MES) AS TEIP_YTD,
              (SELECT SUM(U2.NUM_TEIFA) / NULLIF(SUM(U2.DEN_TEIFA), 0)
               FROM #Unificado U2
               WHERE U2.UHE_ID = SM.UHE_ID AND U2.MesSeq BETWEEN SM.MesSeq - 59 AND SM.MesSeq) AS TEIFA_60M,
              (SELECT SUM(U2.NUM_TEIP) / NULLIF(SUM(U2.DEN_TEIP), 0)
               FROM #Unificado U2
               WHERE U2.UHE_ID = SM.UHE_ID AND U2.MesSeq BETWEEN SM.MesSeq - 59 AND SM.MesSeq) AS TEIP_60M,
              (SELECT COUNT(*)
               FROM #Unificado U2
               WHERE U2.UHE_ID = SM.UHE_ID AND U2.MesSeq BETWEEN SM.MesSeq - 59 AND SM.MesSeq) AS MESES_60M
            FROM #Unificado AS SM
            WHERE SM.IS_SAGER = 1
          )
          UPDATE T
          SET T.TEIFA = CASE WHEN SC.MESES_60M = 60 AND SC.TEIFA_60M IS NOT NULL THEN SC.TEIFA_60M ELSE T.TEIFA END,
              T.TEIP = CASE WHEN SC.MESES_60M = 60 AND SC.TEIP_60M IS NOT NULL THEN SC.TEIP_60M ELSE T.TEIP END,
              T.DISPONIBILIDADE = (1.0 - ISNULL(SC.TEIFA_MES, 0)) * (1.0 - ISNULL(SC.TEIP_MES, 0)),
              T.INDISPONIBILIDADE_PROGRAMADA = ISNULL(SC.TEIP_MES, 0),
              T.INDISPONIBILIDADE_FORCADA = ISNULL(SC.TEIFA_MES, 0),
              T.DISPONIBILIDADE_ANO = (1.0 - ISNULL(SC.TEIFA_YTD, 0)) * (1.0 - ISNULL(SC.TEIP_YTD, 0)),
              T.INDISPONIBILIDADE_PROGRAMADA_ANO = ISNULL(SC.TEIP_YTD, 0),
              T.INDISPONIBILIDADE_FORCADA_ANO = ISNULL(SC.TEIFA_YTD, 0)
          FROM dbo.PERF_KPI_PARAMETROS AS T
          INNER JOIN SagerCalc AS SC
            ON SC.UHE_ID = T.UHE_ID AND SC.ANO = T.ANO AND SC.MES = T.MES
          WHERE T.ORIGEM = 'SAGER'
            AND (T.ANO > @baseYear OR (T.ANO = @baseYear AND T.MES > @baseMonth))
            AND (ABS(ISNULL(T.DISPONIBILIDADE_ANO, -1) - ((1.0 - ISNULL(SC.TEIFA_YTD, 0)) * (1.0 - ISNULL(SC.TEIP_YTD, 0)))) > 1e-9
              OR (SC.MESES_60M = 60 AND SC.TEIFA_60M IS NOT NULL AND ABS(ISNULL(T.TEIFA, -1) - SC.TEIFA_60M) > 1e-9)
              OR (SC.MESES_60M = 60 AND SC.TEIP_60M IS NOT NULL AND ABS(ISNULL(T.TEIP, -1) - SC.TEIP_60M) > 1e-9));

          DROP TABLE #Unificado;

          -- Alinha ID_REF (Portaria MME 709/2022), IDv = (1-TEIFA)*(1-TEIP) e FID = IDv/ID_REF em todos os registros >= vigência
          UPDATE T
          SET T.ID_REF = R.ID_REF,
              T.IDv = CASE
                WHEN T.TEIFA IS NOT NULL AND T.TEIP IS NOT NULL
                THEN (1.0 - T.TEIFA) * (1.0 - T.TEIP)
                ELSE T.IDv
              END,
              T.FID = CASE
                WHEN T.TEIFA IS NOT NULL AND T.TEIP IS NOT NULL AND R.ID_REF > 0
                THEN ((1.0 - T.TEIFA) * (1.0 - T.TEIP)) / R.ID_REF
                WHEN T.IDv IS NOT NULL AND R.ID_REF > 0
                THEN T.IDv / R.ID_REF
                ELSE T.FID
              END,
              T.TEMPO_FID_1 = CASE
                WHEN T.TEIFA IS NOT NULL AND T.TEIP IS NOT NULL
                THEN (((1.0 - T.TEIFA) * (1.0 - T.TEIP)) - R.ID_REF) * ISNULL(U.NR_UGS_ONS, U.NR_UGS) * 60.0
                ELSE T.TEMPO_FID_1
              END
          FROM dbo.PERF_KPI_PARAMETROS AS T
          INNER JOIN @Ref AS R ON R.UHE_ID = T.UHE_ID
          INNER JOIN dbo.ENG_UHES AS U ON U.UP_COD = T.UHE_ID
          WHERE T.ANO >= R.START_YEAR
            AND (ABS(ISNULL(T.ID_REF, -1) - R.ID_REF) > 1e-9
              OR (T.TEIFA IS NOT NULL AND T.TEIP IS NOT NULL AND ABS(ISNULL(T.IDv, -1) - ((1.0 - T.TEIFA) * (1.0 - T.TEIP))) > 1e-9)
              OR (T.TEIFA IS NOT NULL AND T.TEIP IS NOT NULL AND R.ID_REF > 0 AND ABS(ISNULL(T.FID, -1) - (((1.0 - T.TEIFA) * (1.0 - T.TEIP)) / R.ID_REF)) > 1e-9));
          SELECT @@ROWCOUNT AS affected;
        `);
      kpiStats.alignedOtherCount = Number(alignRes.recordset[0]?.affected || 0);
    }

    await transaction.commit();
    require('../services/readCache').clearAllCaches();
    const projSync = await syncKpiProjectionsSafely();
    if (!projSync) throw new Error('Dados ONS gravados, mas houve falha ao recalcular as projeções. Execute novamente a sincronização.');

    return {
      skipped: false,
      replaceParameters: Boolean(replaceParameters),
      mappedPlants: cegToUhe.size,
      mappedUnits: cegUgToAtivoId.size,
      skippedInvalidParams,
      parametros: {
        totalValid: paramRows.length,
        inserted: Number(paramStats?.insertedCount || 0),
        updated: Number(paramStats?.updatedCount || 0),
        deleted: Number(paramStats?.deletedCount || 0)
      },
      taxas: {
        totalValid: taxRows.length,
        inserted: Number(taxStats?.insertedCount || 0),
        updated: Number(taxStats?.updatedCount || 0)
      },
      projecoesTaxasUpdated: projTaxUpdated,
      kpiParametros: {
        inserted: kpiStats.insertedCount,
        updated: kpiStats.updatedCount,
        ytdFixed: kpiStats.ytdFixedCount,
        alignedOther: kpiStats.alignedOtherCount,
        projUpdated: Number(projSync?.updated || 0),
        projInserted: Number(projSync?.inserted || 0)
      },
      updated: Number(paramStats?.insertedCount || 0)
        + Number(paramStats?.updatedCount || 0)
        + kpiStats.insertedCount
        + kpiStats.updatedCount
        + kpiStats.alignedOtherCount
        + Number(projSync?.updated || 0)
        + Number(projSync?.inserted || 0)
    };
  } catch (error) {
    await transaction.rollback().catch(() => {});
    throw error;
  }
}

/**
 * Consulta o resumo atual das tabelas ONS/KPI/SAGER no SQL Server para exibição nas Configurações.
 */
async function getSqlOnsSyncSummary() {
  try {
    const pool = await getPool();
    const res = await pool.request().query(`
      SELECT
        COUNT(*) AS totalRows,
        COUNT(DISTINCT ATIVO_UHE_ID) AS totalUgs,
        MIN(ANO * 100 + MES) AS minYm,
        MAX(ANO * 100 + MES) AS maxYm
      FROM dbo.PERF_ONS_PARAMETROS;

      SELECT
        COUNT(*) AS totalRows,
        COUNT(DISTINCT UP_COD) AS totalPlants,
        MIN(ANO * 100 + MES) AS minYm,
        MAX(ANO * 100 + MES) AS maxYm
      FROM dbo.PERF_ONS_TAXAS;

      SELECT
        COUNT(*) AS totalRows,
        COUNT(DISTINCT UHE_ID) AS totalPlants,
        MIN(ANO * 100 + MES) AS minYm,
        MAX(ANO * 100 + MES) AS maxYm
      FROM dbo.PERF_KPI_PARAMETROS
      WHERE ORIGEM = 'ONS';

      SELECT
        MAX(TERMINO) AS maxTermino,
        SUM(CASE WHEN LTRIM(RTRIM(ORIGEM)) = 'GIM' THEN ISNULL(HRD, 0) ELSE 0 END) AS gimHrd,
        SUM(CASE WHEN LTRIM(RTRIM(ORIGEM)) = 'GIS' THEN ISNULL(HRD, 0) ELSE 0 END) AS gisHrd,
        SUM(CASE WHEN LTRIM(RTRIM(ORIGEM)) = 'GMT' THEN ISNULL(HRD, 0) ELSE 0 END) AS gmtHrd
      FROM dbo.PERF_ONS_SAGER_PARAMETROS;
    `);
    const fmtYm = (n) => {
      if (!n) return null;
      const y = Math.floor(Number(n) / 100);
      const m = Number(n) % 100;
      return `${y}-${String(m).padStart(2, '0')}`;
    };
    const p = res.recordsets[0][0] || {};
    const t = res.recordsets[1][0] || {};
    const k = res.recordsets[2][0] || {};
    const s = res.recordsets[3][0] || {};
    return {
      connected: true,
      parametros: {
        totalRows: Number(p.totalRows || 0),
        totalUgs: Number(p.totalUgs || 0),
        minMes: fmtYm(p.minYm),
        maxMes: fmtYm(p.maxYm)
      },
      taxas: {
        totalRows: Number(t.totalRows || 0),
        totalPlants: Number(t.totalPlants || 0),
        minMes: fmtYm(t.minYm),
        maxMes: fmtYm(t.maxYm)
      },
      kpiOns: {
        totalRows: Number(k.totalRows || 0),
        totalPlants: Number(k.totalPlants || 0),
        minMes: fmtYm(k.minYm),
        maxMes: fmtYm(k.maxYm)
      },
      sagerFranquias: {
        maxData: s.maxTermino ? new Date(s.maxTermino).toISOString().slice(0, 10) : null,
        gimHrd: round8(s.gimHrd || 0),
        gisHrd: round8(s.gisHrd || 0),
        gmtHrd: round8(s.gmtHrd || 0)
      }
    };
  } catch (error) {
    return { connected: false, error: error.message };
  }
}

/**
 * Carrega o consumo oficial realizado de franquias/expurgos GIM, GMT e GIS por UG/UHE
 * diretamente da base ONS SAGER no SQL Server (dbo.PERF_ONS_SAGER_PARAMETROS).
 */
async function loadSagerFranchiseConsumption({ allowedPlantIds = null, plantId = null } = {}) {
  const { sagerFranchiseCache } = require('../services/readCache');
  const cacheKey = `${plantId ?? 'all'}:${allowedPlantIds == null ? 'all' : [...allowedPlantIds].sort((a, b) => a - b).join(',')}`;
  const load = async () => {
    const pool = await getPool();
    const res = await pool.request()
      .input('allowedPlants', sql.NVarChar(sql.MAX), allowedPlantIds == null ? null : JSON.stringify(allowedPlantIds))
      .input('plantId', sql.Int, plantId ?? null)
      .query(`
        SELECT
          U.UP_COD AS uheId,
          LTRIM(RTRIM(U.SIGLA)) AS sigla,
          LTRIM(RTRIM(COALESCE(U.NOME_CURTO, U.NOME))) AS shortName,
          LTRIM(RTRIM(U.NOME)) AS fullName,
          LTRIM(RTRIM(COALESCE(U.POLO_NOME, ''))) AS polo,
          A.ATIVO_UHE_ID AS ugId,
          LTRIM(RTRIM(A.NOME)) AS ugNome,
          LTRIM(RTRIM(COALESCE(O.ONS_NAME, ''))) AS ugOnsName,
          UPPER(LTRIM(RTRIM(S.ORIGEM))) AS classificador,
          COUNT(*) AS qtdEventos,
          MIN(YEAR(S.INICIO)) AS anoMin,
          MAX(YEAR(S.TERMINO)) AS anoMax,
          MAX(S.TERMINO) AS ultimaData,
          SUM(ISNULL(S.HRD, 0)) AS horasHrd,
          SUM(ISNULL(S.HDP, 0)) AS horasHdp,
          SUM(DATEDIFF(SECOND, S.INICIO, S.TERMINO) / 3600.0) AS horasBrutas
        FROM dbo.PERF_ONS_SAGER_PARAMETROS AS S
        INNER JOIN dbo.ENG_ATIVOS_UHE AS A ON A.ATIVO_UHE_ID = S.ATIVO_UHE_ID
        INNER JOIN dbo.ENG_UHES AS U ON U.UP_COD = A.UHE_ID AND U.ATIVO = 1
        LEFT JOIN dbo.ENG_UG_ONS_NAME AS O ON O.ATIVO_UHE_ID = A.ATIVO_UHE_ID
        WHERE S.ORIGEM IN ('GIM', 'GMT', 'GIS')
          AND S.HRD > 0
          AND (@plantId IS NULL OR U.UP_COD = @plantId)
          AND (@allowedPlants IS NULL OR U.UP_COD IN (SELECT CONVERT(int, value) FROM OPENJSON(@allowedPlants)))
        GROUP BY
          U.UP_COD, U.ORDEM, U.SIGLA, U.NOME_CURTO, U.NOME, U.POLO_NOME,
          A.ATIVO_UHE_ID, A.NOME, O.ONS_NAME, UPPER(LTRIM(RTRIM(S.ORIGEM)))
        ORDER BY UPPER(LTRIM(RTRIM(S.ORIGEM))), U.ORDEM, A.NOME;

        SELECT MAX(TERMINO) AS cutoffDate FROM dbo.PERF_ONS_SAGER_PARAMETROS;
      `);

    const cutoffDate = res.recordsets[1][0]?.cutoffDate
      ? new Date(res.recordsets[1][0].cutoffDate).toISOString().slice(0, 10)
      : null;

    const items = [];
    for (const row of res.recordsets[0]) {
      const meta = resolveCtgOnsMeta({
        acronym: row.sigla,
        shortName: row.shortName,
        name: row.fullName
      });
      const numeroUg = extractUgNumber(row.ugNome, row.ugOnsName);
      items.push({
        classificador: row.classificador,
        uhe_id: Number(row.uheId),
        ug_id: Number(row.ugId),
        cod_ceg: meta?.cod_ceg || null,
        usina: meta?.usina || row.shortName,
        polo: meta?.polo || row.polo,
        numero_ug: numeroUg,
        qtd_eventos: Number(row.qtdEventos || 0),
        ano_min: Number(row.anoMin) || null,
        ano_max: Number(row.anoMax) || null,
        ultima_data: row.ultimaData ? new Date(row.ultimaData).toISOString().slice(0, 10) : null,
        horas_hrd: Number(row.horasHrd || 0),
        horas_hdp: Number(row.horasHdp || 0),
        horas_brutas: Number(row.horasBrutas || 0)
      });
    }

    return { cutoffDate, items };
  };
  return sagerFranchiseCache ? sagerFranchiseCache.get(cacheKey, load) : load();
}

module.exports = {
  syncOnsDataToSqlServer,
  syncKpisToSqlServer: syncOnsDataToSqlServer,
  getSqlOnsSyncSummary,
  loadSagerFranchiseConsumption
};
