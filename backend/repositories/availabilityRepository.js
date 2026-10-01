const { getPool, sql } = require('../config/database');

/** Converte filtros opcionais em inteiros positivos; valores inválidos geram HTTP 400. */
function parseFilter(value, name, max = 2147483647) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  if (!/^\d+$/.test(String(value)) || !Number.isInteger(number) || number < 1 || number > max) {
    const error = new Error(`Filtro ${name} inválido.`);
    error.statusCode = 400;
    throw error;
  }
  return number;
}

/**
 * Consulta a disponibilidade anual na view vPERF_DISPONIBILIDADE_UGS.
 * @param {Object} filters Filtros opcionais da consulta.
 * @param {string|number|null} [filters.year] Ano entre 1 e 9998; ausente inclui todos.
 * @param {string|number|null} [filters.plant] UHE_ID; ausente inclui todas as UHEs.
 * @param {boolean} [filters.byUnit=false] Detalha por UG somente com UHE selecionada.
 * @returns {Promise<Object>} Registros, catálogos de anos/UHEs e modo plants ou units.
 * TotalHorasAno e o denominador usam NR_UGS no consolidado e uma unidade por UG.
 * Ordena por ORDEM e omite IDs, NR_UGS e ORDEM dos registros exibidos.
 */
async function listAvailability(filters = {}) {
  const year = parseFilter(filters.year, 'ano', 9998);
  const plant = parseFilter(filters.plant, 'UHE');
  const byUnit = plant !== null && filters.byUnit === true;
  const pool = await getPool();
  const months = ['JAN', 'FEV', 'MAR', 'ABR', 'MAI', 'JUN', 'JUL', 'AGO', 'SET', 'OUT', 'NOV', 'DEZ'];
  const result = await pool.request()
    .input('year', sql.Int, year)
    .input('plant', sql.Int, plant)
    .query(`
      SELECT D.UHE, D.ANO, ${!byUnit ? '' : 'D.UG,'}
        ${months.map((month) => `SUM(D.[${month}]) AS [${month}]`).join(', ')},
        DATEDIFF(HOUR, DATEFROMPARTS(D.ANO, 1, 1), DATEFROMPARTS(D.ANO + 1, 1, 1)) * ${byUnit ? '1' : 'D.NR_UGS'} AS TotalHorasAno,
        SUM(D.INDISP_HORAS) AS INDISPONIBILIDADE,
        (1 - SUM(D.INDISP_HORAS) / NULLIF(1.0 *
          DATEDIFF(HOUR, DATEFROMPARTS(D.ANO, 1, 1), DATEFROMPARTS(D.ANO + 1, 1, 1)) *
          ${!byUnit ? 'D.NR_UGS' : '1'}, 0)) * 100 AS DISPONIBILIDADE
      FROM dbo.vPERF_DISPONIBILIDADE_UGS D
      WHERE (@year IS NULL OR D.ANO = @year)
        AND (@plant IS NULL OR D.UHE_ID = @plant)
      GROUP BY D.UHE_ID, D.UHE, D.NR_UGS, D.ORDEM, D.ANO ${!byUnit ? '' : ', D.UG_ID, D.UG'}
      ORDER BY D.ORDEM, D.UHE, D.ANO DESC ${!byUnit ? '' : ', D.UG, D.UG_ID'};

      SELECT DISTINCT ANO FROM dbo.vPERF_DISPONIBILIDADE_UGS ORDER BY ANO DESC;
      SELECT DISTINCT UHE_ID AS id, UHE AS name, ORDEM
      FROM dbo.vPERF_DISPONIBILIDADE_UGS ORDER BY ORDEM, UHE;
    `);
  return {
    items: result.recordsets[0],
    years: result.recordsets[1].map((row) => row.ANO),
    plants: result.recordsets[2].map(({ id, name }) => ({ id, name })),
    mode: byUnit ? 'units' : 'plants'
  };
}

module.exports = { listAvailability };
