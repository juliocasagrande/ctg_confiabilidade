const { getPool } = require('../config/database');

/**
 * Lista as UHEs ativas e suas unidades geradoras cadastradas.
 * O subselect restringe ENG_ATIVOS_UHE aos ativos que realmente existem em ENG_UGS.
 */
async function listUgFilterCatalog() {
  const pool = await getPool();
  const result = await pool.request().query(`
    SELECT
      U.UP_COD AS plantId,
      U.ORDEM AS plantOrder,
      U.PREFIXO AS plantPrefix,
      U.NOME AS plantName,
      U.NOME_CURTO AS plantShortName,
      U.SIGLA AS plantAcronym,
      UG.unitId,
      UG.unitName,
      UG.power
    FROM dbo.ENG_UHES AS U
    LEFT JOIN
    (
      SELECT
        A.UHE_ID AS plantId,
        A.ATIVO_UHE_ID AS unitId,
        A.NOME AS unitName,
        G.POTENCIA AS power
      FROM dbo.ENG_ATIVOS_UHE AS A
      INNER JOIN dbo.ENG_UGS AS G ON G.UG_COD = A.ATIVO_UHE_ID
    ) AS UG ON UG.plantId = U.UP_COD
    WHERE U.ATIVO = 1
    ORDER BY
      CASE WHEN U.ORDEM IS NULL THEN 1 ELSE 0 END,
      U.ORDEM,
      U.NOME,
      UG.unitName,
      UG.unitId
  `);

  const plantsById = new Map();
  result.recordset.forEach((row) => {
    const id = Number(row.plantId);
    if (!plantsById.has(id)) {
      const prefix = String(row.plantPrefix || 'UHE').trim().toUpperCase();
      const shortName = String(row.plantShortName || row.plantName || row.plantAcronym || id).trim();
      plantsById.set(id, {
        id,
        name: String(row.plantName || shortName).trim(),
        shortName,
        acronym: String(row.plantAcronym || '').trim(),
        prefix,
        label: `${prefix} ${shortName}`,
        units: []
      });
    }

    if (row.unitId !== null && row.unitId !== undefined) {
      const unitId = Number(row.unitId);
      const unitName = String(row.unitName || `UG ${unitId}`).trim();
      plantsById.get(id).units.push({
        id: unitId,
        name: unitName,
        label: unitName,
        power: row.power === null || row.power === undefined ? null : Number(row.power)
      });
    }
  });

  return { plants: [...plantsById.values()] };
}

module.exports = { listUgFilterCatalog };
