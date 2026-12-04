/**
 * Serviço de recálculo automático das projeções mensais e janela móvel de 60 meses
 * em dbo.PERF_KPI_PARAMETROS (ORIGEM = 'PROJ').
 *
 * Combina automaticamente:
 *  - Histórico oficial realizado ONS (dbo.PERF_ONS_PARAMETROS)
 *  - Realizado recente SAGER (dbo.vPERF_ONS_SAGER_PARAMETROS)
 *  - Manutenções ativas do planejamento (dbo.vPLAN_MANUTENCAO_UGS, excluindo 'Cancelado'
 *    e contabilizando Planejado, Programado, Reprogramado e Executado com regras de expurgo
 *    ONS RO-AO.BR.04 Rev. 47 via onsMaintenanceEngine.js)
 *  - Taxas de indisponibilidade forçada projetadas e ID_REF (dbo.PERF_PROJECOES_TAXAS)
 */

const { getPool, sql } = require('../config/database');
const { resolveCtgOnsMeta } = require('./onsCatalog');
const { normalizarEventoSql, agregarManutencoesMensal } = require('./onsMaintenanceEngine');
const { clearAllCaches } = require('./readCache');

let pendingChain = Promise.resolve();

function extractUnitNumber(unitName) {
  const text = String(unitName || '').trim();
  if (/^UGA/i.test(text)) return null;
  const match = text.match(/^UG[-\s]*0*(\d+)$/i) || text.match(/^0*(\d+)$/);
  return match ? Number(match[1]) : null;
}

function monthHours(ano, mes) {
  return new Date(Date.UTC(ano, mes, 0)).getUTCDate() * 24;
}

function toSeq(ano, mes) {
  return ano * 12 + mes;
}

function fromSeq(seq) {
  const ano = Math.floor((seq - 1) / 12);
  const mes = ((seq - 1) % 12) + 1;
  return { ano, mes };
}

function ymKey(ano, mes) {
  return `${ano}-${String(mes).padStart(2, '0')}`;
}

/**
 * Recalcula e persiste em dbo.PERF_KPI_PARAMETROS todos os meses projetados (ORIGEM = 'PROJ')
 * para as UHEs informadas (ou todas as UHEs ONS ativas quando plantIds for null).
 */
async function executeRecalculateKpiProjections({ plantIds = null } = {}) {
  const cleanPlantIds = Array.isArray(plantIds)
    ? [...new Set(plantIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))]
    : null;
  if (Array.isArray(plantIds) && !cleanPlantIds.length) {
    return { plantsProcessed: 0, updated: 0, inserted: 0 };
  }

  const pool = await getPool();
  const allowedJson = cleanPlantIds ? JSON.stringify(cleanPlantIds) : null;
  const minOnsYear = new Date().getFullYear() - 6;

  // 1. Carrega UHEs/UGs ONS, limites realizados, taxas projetadas, histórico ONS e manutenções ativas
  const metaResult = await pool.request()
    .input('plantIds', sql.NVarChar(sql.MAX), allowedJson)
    .input('minOnsYear', sql.Int, minOnsYear)
    .query(`
      -- RS0: UHEs e UGs no escopo ONS
      SELECT U.UP_COD AS uheId,
        LTRIM(RTRIM(COALESCE(U.SIGLA, U.NOME_CURTO, U.NOME))) AS sigla,
        LTRIM(RTRIM(COALESCE(U.NOME_CURTO, U.NOME))) AS shortName,
        LTRIM(RTRIM(COALESCE(U.NOME, U.NOME_CURTO))) AS fullName,
        ISNULL(U.NR_UGS_ONS, U.NR_UGS) AS nrUgsOns,
        A.ATIVO_UHE_ID AS ugId,
        LTRIM(RTRIM(A.NOME)) AS ugName,
        CAST(ISNULL(G.POTENCIA, 0) AS float) AS powerMw
      FROM dbo.ENG_UHES AS U
      INNER JOIN dbo.ENG_ATIVOS_UHE AS A ON A.UHE_ID = U.UP_COD
      INNER JOIN dbo.ENG_UGS AS G ON G.UG_COD = A.ATIVO_UHE_ID
      INNER JOIN dbo.ENG_UG_ONS_NAME AS O ON O.ATIVO_UHE_ID = A.ATIVO_UHE_ID
      WHERE U.ATIVO = 1
        AND (@plantIds IS NULL OR U.UP_COD IN (SELECT CONVERT(int, value) FROM OPENJSON(@plantIds)))
      ORDER BY U.UP_COD, A.NOME;

      -- RS1: Limites atuais de ONS / SAGER / PROJ em PERF_KPI_PARAMETROS
      SELECT UHE_ID AS uheId,
        MAX(CASE WHEN ORIGEM = 'ONS' THEN ANO * 12 + MES END) AS lastOnsSeq,
        MAX(CASE WHEN ORIGEM = 'SAGER' THEN ANO * 12 + MES END) AS lastSagerSeq,
        MAX(CASE WHEN ORIGEM = 'PROJ' THEN ANO * 12 + MES END) AS maxProjSeq
      FROM dbo.PERF_KPI_PARAMETROS
      WHERE (@plantIds IS NULL OR UHE_ID IN (SELECT CONVERT(int, value) FROM OPENJSON(@plantIds)))
      GROUP BY UHE_ID;

      -- RS2: Histórico realizado ONS (ponderado por potência)
      SELECT A.UHE_ID AS uheId, P.ANO AS ano, P.MES AS mes,
        SUM(CAST(ISNULL(P.POTENCIA, 0) AS float) * (ISNULL(P.HDF, 0) + ISNULL(P.HEDF, 0))) AS numTeifa,
        SUM(CAST(ISNULL(P.POTENCIA, 0) AS float) * (ISNULL(P.HDF, 0) + ISNULL(P.HEDF, 0) + ISNULL(P.HS, 0) + ISNULL(P.HDCE, 0) + ISNULL(P.HRD, 0))) AS denTeifa,
        SUM(CAST(ISNULL(P.POTENCIA, 0) AS float) * (ISNULL(P.HDP, 0) + ISNULL(P.HEDP, 0))) AS numTeip,
        SUM(CAST(ISNULL(P.POTENCIA, 0) AS float) * ISNULL(P.HP, 0)) AS denTeip
      FROM dbo.PERF_ONS_PARAMETROS AS P
      INNER JOIN dbo.ENG_ATIVOS_UHE AS A ON A.ATIVO_UHE_ID = P.ATIVO_UHE_ID
      WHERE P.ANO >= @minOnsYear
        AND (@plantIds IS NULL OR A.UHE_ID IN (SELECT CONVERT(int, value) FROM OPENJSON(@plantIds)))
      GROUP BY A.UHE_ID, P.ANO, P.MES;

      -- RS3: Taxas projetadas e referências oficiais
      SELECT UHE_ID AS uheId, ANO AS ano, MES AS mes,
        CAST(TEIFA AS float) AS teifa,
        CAST(ID_REF AS float) AS idRef,
        CAST(HDF_AJUST AS float) AS hdfAjust
      FROM dbo.PERF_PROJECOES_TAXAS
      WHERE ANO >= @minOnsYear
        AND (@plantIds IS NULL OR UHE_ID IN (SELECT CONVERT(int, value) FROM OPENJSON(@plantIds)))
      ORDER BY UHE_ID, ANO, MES;

      -- RS4: Manutenções ativas no plano (excluindo Cancelado)
      SELECT P.PLAN_ID, P.POLO, P.UHE_ID, P.UHE, P.UG_ID, P.UG,
        P.[UG PRINCIPAL] AS ugPrincipal,
        P.POTENCIA, P.CLASSIFICACAO, P.RETORNO_DIARIO, P.TIPO_ID, P.TIPO,
        P.DESCRICAO, P.DESCRICAO_COMPLETA, P.STATUS, P.OBSERVACAO,
        P.MES, P.ANO, P.INICIO, P.TERMINO, P.DURACAO_DIAS,
        P.EXPURGO_HORAS, P.INDISP_HORAS, P.PLANO, P.BASELINE
      FROM dbo.vPLAN_MANUTENCAO_UGS AS P
      WHERE P.PLANO = 'Sim'
        AND UPPER(LTRIM(RTRIM(ISNULL(P.STATUS, '')))) NOT LIKE 'CANCELAD%'
        AND (@plantIds IS NULL OR P.UHE_ID IN (SELECT CONVERT(int, value) FROM OPENJSON(@plantIds)))
      ORDER BY P.INICIO, P.UHE, P.UG, P.PLAN_ID;
    `);

  // Agrupa catálogo de UHEs e suas UGs ONS
  const plants = new Map();
  for (const row of metaResult.recordsets[0]) {
    const uheId = Number(row.uheId);
    if (!plants.has(uheId)) {
      const onsMeta = resolveCtgOnsMeta({
        acronym: row.sigla,
        shortName: row.shortName,
        name: row.fullName
      });
      plants.set(uheId, {
        uheId,
        sigla: row.sigla,
        nrUgsOns: Math.max(1, Number(row.nrUgsOns) || 1),
        fallbackIdRef: onsMeta?.id_referencia ?? null,
        ugs: []
      });
    }
    const numeroUg = extractUnitNumber(row.ugName);
    if (numeroUg !== null) {
      plants.get(uheId).ugs.push({
        ugId: Number(row.ugId),
        ugName: row.ugName,
        numeroUg,
        powerMw: Math.max(0, Number(row.powerMw) || 0)
      });
    }
  }
  if (!plants.size) {
    return { plantsProcessed: 0, updated: 0, inserted: 0 };
  }

  // Limites ONS / SAGER / PROJ por UHE
  const boundsByPlant = new Map();
  let minSagerYear = new Date().getFullYear();
  let minSagerMonth = 1;
  let hasSagerBound = false;
  for (const row of metaResult.recordsets[1]) {
    const uheId = Number(row.uheId);
    const lastOnsSeq = row.lastOnsSeq != null ? Number(row.lastOnsSeq) : null;
    const lastSagerSeq = row.lastSagerSeq != null ? Number(row.lastSagerSeq) : null;
    const maxProjSeq = row.maxProjSeq != null ? Number(row.maxProjSeq) : null;
    boundsByPlant.set(uheId, { lastOnsSeq, lastSagerSeq, maxProjSeq });
    if (lastOnsSeq != null) {
      const next = fromSeq(lastOnsSeq + 1);
      if (!hasSagerBound || toSeq(next.ano, next.mes) < toSeq(minSagerYear, minSagerMonth)) {
        minSagerYear = next.ano;
        minSagerMonth = next.mes;
        hasSagerBound = true;
      }
    }
  }

  // Consulta SAGER apenas para os meses posteriores ao último ONS
  const sagerResult = await pool.request()
    .input('plantIds', sql.NVarChar(sql.MAX), allowedJson)
    .input('minYear', sql.Int, minSagerYear)
    .input('minMonth', sql.Int, minSagerMonth)
    .query(`
      SELECT
        U.UP_COD AS uheId,
        S.ANO AS ano,
        S.MES AS mes,
        SUM(COALESCE(G.POTENCIA, S.POTENCIA, 0) * (S.HDF_M + S.HEDF_M)) AS numTeifa,
        SUM(COALESCE(G.POTENCIA, S.POTENCIA, 0) * (S.HDF_M + S.HEDF_M + S.HS_M + S.HDCE_M + S.HRD_M)) AS denTeifa,
        SUM(COALESCE(G.POTENCIA, S.POTENCIA, 0) * (S.HDP_M + S.HEDP_M)) AS numTeip,
        SUM(COALESCE(G.POTENCIA, S.POTENCIA, 0) * S.HP_M) AS denTeip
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
        WHERE (ANO > @minYear OR (ANO = @minYear AND MES >= @minMonth))
        GROUP BY UG_ID, ANO, MES
      ) AS S
      INNER JOIN dbo.ENG_ATIVOS_UHE AS A ON A.ATIVO_UHE_ID = S.UG_ID
      INNER JOIN dbo.ENG_UHES AS U ON U.UP_COD = A.UHE_ID AND U.ATIVO = 1
      INNER JOIN dbo.ENG_UGS AS G ON G.UG_COD = A.ATIVO_UHE_ID
      INNER JOIN dbo.ENG_UG_ONS_NAME AS O ON O.ATIVO_UHE_ID = A.ATIVO_UHE_ID
      WHERE (@plantIds IS NULL OR U.UP_COD IN (SELECT CONVERT(int, value) FROM OPENJSON(@plantIds)))
      GROUP BY U.UP_COD, S.ANO, S.MES;
    `);

  // Indexa ONS, SAGER e Taxas por UHE/mês
  const onsByPlantSeq = new Map();
  for (const row of metaResult.recordsets[2]) {
    const uheId = Number(row.uheId);
    const seq = toSeq(Number(row.ano), Number(row.mes));
    if (!onsByPlantSeq.has(uheId)) onsByPlantSeq.set(uheId, new Map());
    onsByPlantSeq.get(uheId).set(seq, {
      ano: Number(row.ano),
      mes: Number(row.mes),
      numTeifa: Number(row.numTeifa) || 0,
      denTeifa: Number(row.denTeifa) || 0,
      numTeip: Number(row.numTeip) || 0,
      denTeip: Number(row.denTeip) || 0
    });
  }

  const sagerByPlantSeq = new Map();
  for (const row of sagerResult.recordset) {
    const uheId = Number(row.uheId);
    const seq = toSeq(Number(row.ano), Number(row.mes));
    if (!sagerByPlantSeq.has(uheId)) sagerByPlantSeq.set(uheId, new Map());
    sagerByPlantSeq.get(uheId).set(seq, {
      ano: Number(row.ano),
      mes: Number(row.mes),
      numTeifa: Number(row.numTeifa) || 0,
      denTeifa: Number(row.denTeifa) || 0,
      numTeip: Number(row.numTeip) || 0,
      denTeip: Number(row.denTeip) || 0
    });
  }

  const txByPlantSeq = new Map();
  const maxTxSeqByPlant = new Map();
  for (const row of metaResult.recordsets[3]) {
    const uheId = Number(row.uheId);
    const seq = toSeq(Number(row.ano), Number(row.mes));
    if (!txByPlantSeq.has(uheId)) txByPlantSeq.set(uheId, new Map());
    txByPlantSeq.get(uheId).set(seq, {
      teifa: row.teifa != null ? Number(row.teifa) : null,
      idRef: row.idRef != null ? Number(row.idRef) : null,
      hdfAjust: row.hdfAjust != null ? Number(row.hdfAjust) : null
    });
    const prevMax = maxTxSeqByPlant.get(uheId) || 0;
    if (seq > prevMax) maxTxSeqByPlant.set(uheId, seq);
  }

  // Normaliza e agrega manutenções ativas com motor regulatório ONS (exclui Cancelado)
  const normalizedEvents = metaResult.recordsets[4]
    .map((row) => normalizarEventoSql(row))
    .filter((ev) => ev && ev.ativa_no_plano && ev.no_escopo_ons);
  const monthlyMaint = agregarManutencoesMensal(normalizedEvents);
  const maintByKey = new Map();
  for (const row of monthlyMaint) {
    const ym = String(row.mes || '').slice(0, 7);
    if (!row.uhe_id || !row.ug || !ym) continue;
    maintByKey.set(`${row.uhe_id}|${row.ug}|${ym}`, {
      hdp: Math.max(0, Number(row.hdp_programado) || 0),
      hedp: Math.max(0, Number(row.hedp_programado) || 0),
      hdf: Math.max(0, Number(row.hdf_forcado) || 0),
      hedf: Math.max(0, Number(row.hedf_forcado) || 0),
      hrd: Math.max(0, Number(row.hrd_expurgado) || 0),
      hdce: Math.max(0, Number(row.hdce_expurgado) || 0)
    });
  }

  // 2. Constrói série unificada (ONS -> SAGER -> PROJ) e calcula métricas mensais, YTD e janela 60m
  const projRows = [];

  for (const [uheId, plant] of plants.entries()) {
    if (!plant.ugs.length) continue;
    const bounds = boundsByPlant.get(uheId) || {};
    const onsMap = onsByPlantSeq.get(uheId) || new Map();
    const sagerMap = sagerByPlantSeq.get(uheId) || new Map();
    const txMap = txByPlantSeq.get(uheId) || new Map();

    let lastOnsSeq = bounds.lastOnsSeq ?? null;
    if (lastOnsSeq === null && onsMap.size) {
      lastOnsSeq = Math.max(...onsMap.keys());
    }
    const lastSagerSeq = bounds.lastSagerSeq ?? null;
    const lastRealizedSeq = Math.max(lastOnsSeq || 0, lastSagerSeq || 0);
    const targetEndSeq = bounds.maxProjSeq || maxTxSeqByPlant.get(uheId) || 0;
    if (!lastRealizedSeq || targetEndSeq <= lastRealizedSeq) continue;

    // Série mensal unificada indexada por seq
    const series = new Map();
    for (const [seq, rec] of onsMap.entries()) {
      if (lastOnsSeq === null || seq <= lastOnsSeq) {
        series.set(seq, rec);
      }
    }
    if (lastSagerSeq && lastSagerSeq > (lastOnsSeq || 0)) {
      for (let seq = (lastOnsSeq || 0) + 1; seq <= lastSagerSeq; seq += 1) {
        if (sagerMap.has(seq)) {
          series.set(seq, sagerMap.get(seq));
        }
      }
    }

    const nrUgsOns = plant.nrUgsOns;
    const teifaMin = 48.0 / (8760.0 * nrUgsOns);
    let lastValidIdRef = plant.fallbackIdRef;

    for (let seq = lastRealizedSeq + 1; seq <= targetEndSeq; seq += 1) {
      const { ano, mes } = fromSeq(seq);
      const hp = monthHours(ano, mes);
      const ym = ymKey(ano, mes);
      const tx = txMap.get(seq) || null;
      const teifaProj = Math.max(teifaMin, Number(tx?.teifa) || 0);
      const hdfAjustTotal = tx?.hdfAjust != null && Number.isFinite(tx.hdfAjust) ? tx.hdfAjust : null;
      const idRef = (tx?.idRef != null && tx.idRef > 0) ? tx.idRef : lastValidIdRef;
      if (idRef && idRef > 0) lastValidIdRef = idRef;

      let numTeifa = 0;
      let denTeifa = 0;
      let numTeip = 0;
      let denTeip = 0;

      for (const ug of plant.ugs) {
        const slot = maintByKey.get(`${uheId}|${ug.numeroUg}|${ym}`);
        const hdce = slot ? Math.min(hp, slot.hdce) : 0;
        const hrd = slot ? Math.min(Math.max(0, hp - hdce), slot.hrd) : 0;
        const hdp = slot ? Math.min(Math.max(0, hp - hdce - hrd), slot.hdp) : 0;
        const hedp = slot ? Math.min(Math.max(0, hp - hdce - hrd - hdp), slot.hedp) : 0;
        const blocked = hdp + hedp + hrd + hdce;

        let hdfRaw;
        if (slot && (slot.hdf > 0 || slot.hedf > 0)) {
          hdfRaw = slot.hdf;
        } else if (hdfAjustTotal !== null) {
          hdfRaw = Math.max(0, hdfAjustTotal / nrUgsOns);
        } else {
          hdfRaw = blocked >= hp - 1e-6 ? 0 : teifaProj * hp;
        }
        const hdf = Math.min(Math.max(0, hp - blocked), hdfRaw);
        const hedf = slot ? Math.min(Math.max(0, hp - blocked - hdf), slot.hedf) : 0;
        const hs = Math.max(0, hp - blocked - hdf - hedf);
        const p = ug.powerMw > 0 ? ug.powerMw : 1;

        numTeifa += p * (hdf + hedf);
        denTeifa += p * (hdf + hedf + hs + hdce + hrd);
        numTeip += p * (hdp + hedp);
        denTeip += p * hp;
      }

      series.set(seq, { ano, mes, numTeifa, denTeifa, numTeip, denTeip });

      const teifaMes = denTeifa > 0 ? numTeifa / denTeifa : 0;
      const teipMes = denTeip > 0 ? numTeip / denTeip : 0;
      const dispMes = (1 - teifaMes) * (1 - teipMes);

      // YTD no ano corrente (meses 1..mes)
      let nfYtd = 0;
      let dfYtd = 0;
      let npYtd = 0;
      let dpYtd = 0;
      const janSeq = toSeq(ano, 1);
      for (let s = janSeq; s <= seq; s += 1) {
        const m = series.get(s);
        if (!m) continue;
        nfYtd += m.numTeifa;
        dfYtd += m.denTeifa;
        npYtd += m.numTeip;
        dpYtd += m.denTeip;
      }
      const teifaYtd = dfYtd > 0 ? nfYtd / dfYtd : 0;
      const teipYtd = dpYtd > 0 ? npYtd / dpYtd : 0;
      const dispYtd = (1 - teifaYtd) * (1 - teipYtd);

      // Janela móvel de 60 meses (seq - 59 .. seq)
      let nf60 = 0;
      let df60 = 0;
      let np60 = 0;
      let dp60 = 0;
      let validMonths = 0;
      for (let s = seq - 59; s <= seq; s += 1) {
        const m = series.get(s);
        if (!m) continue;
        validMonths += 1;
        nf60 += m.numTeifa;
        df60 += m.denTeifa;
        np60 += m.numTeip;
        dp60 += m.denTeip;
      }
      if (validMonths < 60 || df60 <= 0 || dp60 <= 0) continue;

      const teifa60 = nf60 / df60;
      const teip60 = np60 / dp60;
      const idv = (1 - teifa60) * (1 - teip60);
      const fid = idRef && idRef > 0 ? idv / idRef : null;
      const tempoFid1 = idRef && idRef > 0 ? (idv - idRef) * nrUgsOns * 60.0 : null;

      projRows.push({
        uheId,
        uhe: plant.sigla,
        ano,
        mes,
        idRef: idRef || null,
        disp: dispMes,
        dispAno: dispYtd,
        indProg: teipMes,
        indProgAno: teipYtd,
        indForc: teifaMes,
        indForcAno: teifaYtd,
        teip: teip60,
        teifa: teifa60,
        idv,
        fid,
        tempoFid1
      });
    }
  }

  if (!projRows.length) {
    clearAllCaches();
    return { plantsProcessed: plants.size, updated: 0, inserted: 0 };
  }

  // 3. Upsert transacional em dbo.PERF_KPI_PARAMETROS somente para ORIGEM = 'PROJ'
  const transaction = new sql.Transaction(pool);
  await transaction.begin(sql.ISOLATION_LEVEL.READ_COMMITTED);
  try {
    const res = await new sql.Request(transaction)
      .input('rowsJson', sql.NVarChar(sql.MAX), JSON.stringify(projRows))
      .query(`
        DECLARE @Stg TABLE (
          UHE_ID int NOT NULL,
          UHE varchar(50) NOT NULL,
          ANO int NOT NULL,
          MES int NOT NULL,
          ID_REF float NULL,
          DISPONIBILIDADE float NOT NULL,
          DISPONIBILIDADE_ANO float NOT NULL,
          INDISPONIBILIDADE_PROGRAMADA float NOT NULL,
          INDISPONIBILIDADE_PROGRAMADA_ANO float NOT NULL,
          INDISPONIBILIDADE_FORCADA float NOT NULL,
          INDISPONIBILIDADE_FORCADA_ANO float NOT NULL,
          TEIP float NOT NULL,
          TEIFA float NOT NULL,
          IDv float NOT NULL,
          FID float NULL,
          TEMPO_FID_1 float NULL,
          PRIMARY KEY (UHE_ID, ANO, MES)
        );

        INSERT INTO @Stg
        SELECT uheId, uhe, ano, mes, idRef, disp, dispAno, indProg, indProgAno,
               indForc, indForcAno, teip, teifa, idv, fid, tempoFid1
        FROM OPENJSON(@rowsJson) WITH (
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
          tempoFid1 float '$.tempoFid1'
        );

        UPDATE T
        SET T.UHE = S.UHE,
            T.ID_REF = COALESCE(S.ID_REF, T.ID_REF),
            T.DISPONIBILIDADE = S.DISPONIBILIDADE,
            T.DISPONIBILIDADE_ANO = S.DISPONIBILIDADE_ANO,
            T.INDISPONIBILIDADE_PROGRAMADA = S.INDISPONIBILIDADE_PROGRAMADA,
            T.INDISPONIBILIDADE_PROGRAMADA_ANO = S.INDISPONIBILIDADE_PROGRAMADA_ANO,
            T.INDISPONIBILIDADE_FORCADA = S.INDISPONIBILIDADE_FORCADA,
            T.INDISPONIBILIDADE_FORCADA_ANO = S.INDISPONIBILIDADE_FORCADA_ANO,
            T.TEIP = S.TEIP,
            T.TEIFA = S.TEIFA,
            T.IDv = S.IDv,
            T.FID = COALESCE(S.FID, T.FID),
            T.TEMPO_FID_1 = COALESCE(S.TEMPO_FID_1, T.TEMPO_FID_1)
        FROM dbo.PERF_KPI_PARAMETROS AS T
        INNER JOIN @Stg AS S
          ON S.UHE_ID = T.UHE_ID AND S.ANO = T.ANO AND S.MES = T.MES
        WHERE T.ORIGEM = 'PROJ'
          AND (ABS(ISNULL(T.TEIP, -1) - S.TEIP) > 1e-9
            OR ABS(ISNULL(T.TEIFA, -1) - S.TEIFA) > 1e-9
            OR ABS(ISNULL(T.IDv, -1) - S.IDv) > 1e-9
            OR ABS(ISNULL(T.FID, -1) - ISNULL(S.FID, -1)) > 1e-9
            OR ABS(ISNULL(T.DISPONIBILIDADE, -1) - S.DISPONIBILIDADE) > 1e-9
            OR ABS(ISNULL(T.DISPONIBILIDADE_ANO, -1) - S.DISPONIBILIDADE_ANO) > 1e-9
            OR ABS(ISNULL(T.INDISPONIBILIDADE_PROGRAMADA, -1) - S.INDISPONIBILIDADE_PROGRAMADA) > 1e-9
            OR ABS(ISNULL(T.INDISPONIBILIDADE_PROGRAMADA_ANO, -1) - S.INDISPONIBILIDADE_PROGRAMADA_ANO) > 1e-9
            OR ABS(ISNULL(T.INDISPONIBILIDADE_FORCADA, -1) - S.INDISPONIBILIDADE_FORCADA) > 1e-9
            OR ABS(ISNULL(T.INDISPONIBILIDADE_FORCADA_ANO, -1) - S.INDISPONIBILIDADE_FORCADA_ANO) > 1e-9
            OR ABS(ISNULL(T.ID_REF, -1) - ISNULL(S.ID_REF, -1)) > 1e-9);
        DECLARE @updated int = @@ROWCOUNT;

        INSERT INTO dbo.PERF_KPI_PARAMETROS
          (UHE_ID, UHE, ANO, MES, ID_REF, DISPONIBILIDADE, DISPONIBILIDADE_ANO,
           INDISPONIBILIDADE_PROGRAMADA, INDISPONIBILIDADE_PROGRAMADA_ANO,
           INDISPONIBILIDADE_FORCADA, INDISPONIBILIDADE_FORCADA_ANO,
           TEIP, TEIFA, IDv, FID, TEMPO_FID_1, ORIGEM)
        SELECT S.UHE_ID, S.UHE, S.ANO, S.MES, S.ID_REF, S.DISPONIBILIDADE, S.DISPONIBILIDADE_ANO,
               S.INDISPONIBILIDADE_PROGRAMADA, S.INDISPONIBILIDADE_PROGRAMADA_ANO,
               S.INDISPONIBILIDADE_FORCADA, S.INDISPONIBILIDADE_FORCADA_ANO,
               S.TEIP, S.TEIFA, S.IDv, S.FID, S.TEMPO_FID_1, 'PROJ'
        FROM @Stg AS S
        WHERE NOT EXISTS (
          SELECT 1 FROM dbo.PERF_KPI_PARAMETROS AS T
          WHERE T.UHE_ID = S.UHE_ID AND T.ANO = S.ANO AND T.MES = S.MES
        );
        DECLARE @inserted int = @@ROWCOUNT;

        SELECT @updated AS updatedCount, @inserted AS insertedCount;
      `);

    await transaction.commit();
    clearAllCaches();
    return {
      plantsProcessed: plants.size,
      totalComputed: projRows.length,
      updated: Number(res.recordset[0]?.updatedCount || 0),
      inserted: Number(res.recordset[0]?.insertedCount || 0)
    };
  } catch (error) {
    await transaction.rollback().catch(() => {});
    throw error;
  }
}

/**
 * Serializa chamadas concorrentes de recálculo para evitar deadlocks em PERF_KPI_PARAMETROS.
 */
function recalculateKpiProjections(options = {}) {
  const run = () => executeRecalculateKpiProjections(options);
  const next = pendingChain.then(run, run);
  pendingChain = next.catch(() => {});
  return next;
}

/**
 * Resolve o(s) UHE_ID(s) a partir de unitIds ou planIds e recalcula as projeções sem derrubar
 * a operação principal já confirmada no banco em caso de falha transitória.
 */
async function syncKpiProjectionsSafely({ plantIds = null, unitIds = null, planIds = null } = {}) {
  try {
    let targetPlantIds = Array.isArray(plantIds)
      ? [...new Set(plantIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))]
      : null;

    const cleanUnitIds = Array.isArray(unitIds)
      ? [...new Set(unitIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))]
      : [];
    const cleanPlanIds = Array.isArray(planIds)
      ? [...new Set(planIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))]
      : [];

    if ((cleanUnitIds.length || cleanPlanIds.length) && (targetPlantIds === null || !targetPlantIds.length)) {
      const pool = await getPool();
      const lookup = await pool.request()
        .input('unitIds', sql.NVarChar(sql.MAX), cleanUnitIds.length ? JSON.stringify(cleanUnitIds) : null)
        .input('planIds', sql.NVarChar(sql.MAX), cleanPlanIds.length ? JSON.stringify(cleanPlanIds) : null)
        .query(`
          SELECT DISTINCT UHE_ID AS plantId
          FROM dbo.ENG_ATIVOS_UHE
          WHERE @unitIds IS NOT NULL AND ATIVO_UHE_ID IN (SELECT CONVERT(int, value) FROM OPENJSON(@unitIds))
          UNION
          SELECT DISTINCT A.UHE_ID AS plantId
          FROM dbo.PLAN_MANUTENCAO AS P
          INNER JOIN dbo.ENG_ATIVOS_UHE AS A ON A.ATIVO_UHE_ID = P.ATIVO_UHE_ID
          WHERE @planIds IS NOT NULL AND P.PLAN_ID IN (SELECT CONVERT(int, value) FROM OPENJSON(@planIds));
        `);
      const resolved = lookup.recordset.map((r) => Number(r.plantId)).filter((n) => Number.isInteger(n) && n > 0);
      targetPlantIds = [...new Set([...(targetPlantIds || []), ...resolved])];
    }

    return await recalculateKpiProjections({ plantIds: targetPlantIds });
  } catch (error) {
    console.error('[kpiProjectionService] Falha ao recalcular projeções em PERF_KPI_PARAMETROS:', error.message);
    return null;
  }
}

module.exports = {
  recalculateKpiProjections,
  syncKpiProjectionsSafely
};
