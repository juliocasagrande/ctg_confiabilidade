const { getPool, sql } = require('../config/database');

/** Valida os filtros numéricos antes de vinculá-los à consulta SQL. */
function optionalInteger(value, field) {
  if (value == null || value === '') return null;
  if (!/^\d+$/.test(String(value)) || !Number.isSafeInteger(Number(value)) || Number(value) < 1 || Number(value) > 2147483647) {
    const error = new Error(`${field} inválido.`);
    error.statusCode = 400;
    throw error;
  }
  return Number(value);
}

/** Consulta riscos e seus catálogos sem eliminar registros com referências opcionais. */
async function listRisks(filters = {}) {
  const plant = optionalInteger(filters.plant, 'UHE');
  const year = optionalInteger(filters.year, 'Ano');
  const status = optionalInteger(filters.status, 'Status');
  const specialty = optionalInteger(filters.specialty, 'Especialidade');
  if (filters.report != null && !['true', 'false', ''].includes(filters.report)) {
    const error = new Error('Filtro de relatório inválido.');
    error.statusCode = 400;
    throw error;
  }
  const pool = await getPool();
  const catalogs = await pool.request().input('allowedPlants',sql.NVarChar(sql.MAX),filters.allowedPlantIds==null ? null : JSON.stringify(filters.allowedPlantIds)).query(`
    SELECT UP_COD AS id, NOME_CURTO AS name FROM dbo.ENG_UHES WHERE ATIVO=1
      AND (@allowedPlants IS NULL OR UP_COD IN (SELECT CONVERT(int,value) FROM OPENJSON(@allowedPlants))) ORDER BY ORDEM,NOME_CURTO;
    SELECT DISTINCT ANO_ABERTURA AS year FROM dbo.PERF_CONTROLE_RISCO WHERE ANO_ABERTURA IS NOT NULL
      AND (@allowedPlants IS NULL OR UHE_ID IN (SELECT CONVERT(int,value) FROM OPENJSON(@allowedPlants))) ORDER BY year DESC;
    SELECT ID AS id,NOME AS name FROM dbo.PERF_CONTROLE_RISCO_STATUS ORDER BY NOME;
    SELECT ID AS id,NOME AS name FROM dbo.PERF_CONTROLE_RISCO_ESPECIALIDADE ORDER BY NOME;
  `);
  const plants = catalogs.recordsets[0];
  const selectedPlant = plant ?? plants[0]?.id ?? null;
  if (plant && !plants.some(item => item.id === plant)) {
    const error = new Error('UHE não encontrada ou inativa.'); error.statusCode = 400; throw error;
  }
  const result = await pool.request().input('plant', sql.Int, selectedPlant).input('year', sql.Int, year)
    .input('status', sql.Int, status)
    .input('specialty', sql.Int, specialty)
    .input('report', sql.Bit, filters.report === 'true').query(`
    SELECT L.UHE_ID AS plantId,L.SISTEMA_ID AS systemId,
      CASE WHEN S.NOME IS NOT NULL AND S.NOME != '' THEN S.NOME ELSE AT1.NOME END AS systemName,
      L.ID AS locationId,L.NOME AS locationName,SB.ID AS subsystemId,
      CASE WHEN SB.NOME IS NOT NULL AND SB.NOME != '' THEN SB.NOME ELSE AT2.NOME END AS subsystemName
    FROM dbo.PERF_CONTROLE_RISCO_LOCALIZACAO L
    INNER JOIN dbo.PERF_CONTROLE_RISCO_SISTEMAS S ON S.ID=L.SISTEMA_ID
    INNER JOIN dbo.ENG_ATIVOS_UHE AT1 ON AT1.ATIVO_UHE_ID=L.ATIVO_UHE_ID
    INNER JOIN dbo.PERF_CONTROLE_RISCO_SUBSISTEMAS SB ON S.ID=SB.SISTEMA_ID
    INNER JOIN dbo.ENG_ATIVOS AT2 ON AT2.ATIVO_ID=SB.ATIVO_ID
    WHERE L.UHE_ID=@plant
    ORDER BY systemName,locationName,subsystemName;
    SELECT R.ID AS id,R.ID_RISCO AS code,R.ANO_ABERTURA AS year,R.EQUIPAMENTO AS equipment,
      R.LOCALIZACAO_ID AS locationId,R.SUBSISTEMA_ID AS subsystemId,L.SISTEMA_ID AS systemId,L.NOME AS location,
      S.NOME AS system,SS.NOME AS subsystem,E.NOME AS specialty,ST.NOME AS status,
      R.DESVIO AS deviation,R.RECOMENDACAO AS recommendation,P.NOME AS probability,
      C.NOME AS consequence,RI.NOME AS risk,RI.COR AS riskColor,R.EVIDENCIA_LINK AS evidence,A.NOME AS action,RE.NOME AS responsible,
      R.PRAZO_EXECUCAO AS deadline,R.RASTREAMENTO_ACAO AS tracking,R.COMENTARIOS AS comments,
      R.OBS_STATUS AS statusNotes,R.CRITICIDADE AS report,R.CRITICIDADE_SUBSISTEMA AS subsystemCriticality
    FROM dbo.PERF_CONTROLE_RISCO R
    LEFT JOIN dbo.PERF_CONTROLE_RISCO_LOCALIZACAO L ON L.ID=R.LOCALIZACAO_ID
    LEFT JOIN dbo.PERF_CONTROLE_RISCO_SISTEMAS S ON S.ID=L.SISTEMA_ID
    LEFT JOIN dbo.PERF_CONTROLE_RISCO_SUBSISTEMAS SS ON SS.ID=R.SUBSISTEMA_ID
    LEFT JOIN dbo.PERF_CONTROLE_RISCO_ESPECIALIDADE E ON E.ID=R.ESPECIALIDADE_ID
    LEFT JOIN dbo.PERF_CONTROLE_RISCO_STATUS ST ON ST.ID=R.STATUS_ID
    LEFT JOIN dbo.PERF_CONTROLE_RISCO_PROBABILIDADE P ON P.ID=R.PROBABILIDADE_ID
    LEFT JOIN dbo.PERF_CONTROLE_RISCO_CONSEQUENCIA C ON C.ID=R.CONSEQUENCIA_ID
    LEFT JOIN dbo.PERF_CONTROLE_RISCO_RISCOS RI ON RI.ID=R.RISCO_ID
    LEFT JOIN dbo.PERF_CONTROLE_RISCO_ACAO A ON A.ID=R.ACAO_ID
    LEFT JOIN dbo.PERF_CONTROLE_RISCO_RESPONSAVEIS RE ON RE.ID=R.RESPONSAVEL_ID
    WHERE R.UHE_ID=@plant AND (@year IS NULL OR R.ANO_ABERTURA=@year)
      AND (@report=0 OR R.CRITICIDADE=1)
      AND (@status IS NULL OR R.STATUS_ID=@status)
      AND (@specialty IS NULL OR R.ESPECIALIDADE_ID=@specialty)
    ORDER BY R.ANO_ABERTURA DESC,R.ID_RISCO,R.ID;
  `);
  return { plants, years: catalogs.recordsets[1].map(item => item.year), selectedPlant,
    statuses: catalogs.recordsets[2], specialties: catalogs.recordsets[3],
    locations: result.recordsets[0], items: result.recordsets[1] };
}
module.exports = { listRisks, optionalInteger };
