'use strict';

const { getPool, sql } = require('../config/database');
const { clearFidCaches } = require('../services/readCache');
const {
  AJI_ELIGIBLE_CEGS,
  VALID_AJI_STATUS
} = require('../services/fidFinancialImportService');

let finEngineCache = null;
async function getFinEngine() {
  if (finEngineCache) return finEngineCache;
  try {
    const loaded = require('../../public/js/fid-financial-engine.mjs');
    if (loaded && typeof loaded.ensureAjiCyclesToConcessionEnd === 'function') {
      finEngineCache = loaded;
      return finEngineCache;
    }
  } catch {
    // Fallback para ambientes sem require(esm)
  }
  finEngineCache = await import('../../public/js/fid-financial-engine.mjs');
  return finEngineCache;
}

function badRequest(message) {
  return Object.assign(new Error(message), { statusCode: 400 });
}

function isoDateOnly(value) {
  if (!value) return null;
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString().slice(0, 10);
  const match = String(value).trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : null;
}

function isoTimestamp(value) {
  if (!value) return null;
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
  return String(value);
}

async function recordAuditDiffs(requestFactory, { tabela, registroChave, before = {}, after = {}, fields = [], motivoAto = null, usuario }) {
  for (const field of fields) {
    const prev = before?.[field] ?? null;
    const next = after?.[field] ?? null;
    const prevStr = prev === null ? null : String(prev);
    const nextStr = next === null ? null : String(next);
    if (prevStr === nextStr) continue;
    await requestFactory()
      .input('tabela', sql.VarChar(80), tabela)
      .input('registro_chave', sql.NVarChar(240), registroChave)
      .input('campo', sql.VarChar(80), field)
      .input('valor_anterior', sql.NVarChar(sql.MAX), prevStr)
      .input('valor_novo', sql.NVarChar(sql.MAX), nextStr)
      .input('motivo_ato', sql.NVarChar(500), motivoAto)
      .input('usuario', sql.NVarChar(120), usuario || 'SYSTEM')
      .query(`
        INSERT INTO dbo.fin_auditoria_alteracoes (
          tabela, registro_chave, campo, valor_anterior, valor_novo, motivo_ato, usuario
        ) VALUES (
          @tabela, @registro_chave, @campo, @valor_anterior, @valor_novo, @motivo_ato, @usuario
        );
      `);
  }
}

async function hasFinancialTables(pool) {
  const res = await pool.request().query(`
    SELECT OBJECT_ID(N'dbo.fin_aji_ciclos', N'U') AS aji_id;
  `);
  return Boolean(res.recordset?.[0]?.aji_id);
}

function normalizeAjiCycleRow(row) {
  return {
    id: row.id != null ? Number(row.id) : null,
    cod_ceg: row.cod_ceg,
    ciclo_inicio: isoDateOnly(row.ciclo_inicio),
    ciclo_fim: isoDateOnly(row.ciclo_fim),
    corte_idv: isoDateOnly(row.corte_idv),
    teif_ref_aji: Number(row.teif_ref_aji),
    ip_ref_aji: Number(row.ip_ref_aji),
    gag_brl_ano: Number(row.gag_brl_ano),
    aji_referencia_brl: row.aji_referencia_brl != null ? Number(row.aji_referencia_brl) : null,
    fator_aji_esperado: row.fator_aji_esperado != null ? Number(row.fator_aji_esperado) : null,
    ipca_tabela_ref: row.ipca_tabela_ref != null ? Number(row.ipca_tabela_ref) : null,
    status: row.status,
    fonte_gag_aji: row.fonte_gag_aji || null,
    fonte_ref: row.fonte_ref || null,
    ato_versao: row.ato_versao || null,
    observacao: row.observacao || null,
    versao: Number(row.versao || 1),
    is_ativo: Boolean(row.is_ativo),
    updated_by: row.updated_by || null,
    updated_at: isoTimestamp(row.updated_at)
  };
}

/**
 * Carrega o snapshot financeiro exclusivo de AjI (Ilha Solteira e Jupiá) do SQL Server,
 * garantindo a projeção até o final da concessão (2047) com base no IPCA histórico.
 */
async function getFinancialSnapshot({
  pool = null,
  visibleCegs = null
} = {}) {
  const finEngine = await getFinEngine();
  const cegSet = visibleCegs ? new Set(visibleCegs) : null;
  const db = pool || await getPool();
  const migrated = await hasFinancialTables(db);

  if (!migrated) {
    const projectedFallback = finEngine.ensureAjiCyclesToConcessionEnd([], {
      endCycleStartYear: finEngine.AJI_CONCESSION_END_YEAR,
      useFallbackSeed: true
    }).filter((row) => !cegSet || cegSet.has(row.cod_ceg));
    return {
      migrated: false,
      data_revision: 'REF_IPCA',
      fim_concessao_ano: finEngine.AJI_CONCESSION_END_YEAR,
      ipca_historico_anual: finEngine.computeHistoricalIpcaRate(projectedFallback),
      aji_ciclos: projectedFallback
    };
  }

  const result = await db.request().query(`
    SELECT *
    FROM dbo.fin_aji_ciclos
    WHERE is_ativo = 1
    ORDER BY cod_ceg, ciclo_inicio ASC;

    SELECT MAX(updated_at) AS max_updated_at
    FROM dbo.fin_aji_ciclos;
  `);

  const rawCycles = (result.recordsets[0] || []).map(normalizeAjiCycleRow);
  const completedCycles = finEngine.ensureAjiCyclesToConcessionEnd(rawCycles, {
    endCycleStartYear: finEngine.AJI_CONCESSION_END_YEAR,
    useFallbackSeed: rawCycles.length === 0
  });
  const aji_ciclos = completedCycles.filter((row) => !cegSet || cegSet.has(row.cod_ceg));

  const maxTs = result.recordsets[1]?.[0]?.max_updated_at;
  const data_revision = maxTs ? `SQL:${isoTimestamp(maxTs)}` : 'SQL:EMPTY';

  return {
    migrated: true,
    data_revision,
    fim_concessao_ano: finEngine.AJI_CONCESSION_END_YEAR,
    ipca_historico_anual: finEngine.computeHistoricalIpcaRate(completedCycles),
    aji_ciclos
  };
}

/**
 * Cria ou promove um ciclo tarifário de AjI (ex.: PROJETADO_FCST -> HOMOLOGADO),
 * versionando (versao + 1, is_ativo = 1 na nova e 0 na anterior), gravando trilha em
 * fin_auditoria_alteracoes e invalidando imediatamente os caches do Simulador FID.
 */
async function upsertOrPromoteAjiCiclo(payload, { pool = null, actor = 'API', motivo = null } = {}) {
  const cod_ceg = String(payload?.cod_ceg || '').trim();
  const ciclo_inicio = isoDateOnly(payload?.ciclo_inicio);
  if (!cod_ceg || !ciclo_inicio) throw badRequest('cod_ceg e ciclo_inicio são obrigatórios.');
  if (!AJI_ELIGIBLE_CEGS.has(cod_ceg)) {
    throw badRequest(`CEG ${cod_ceg} não é elegível ao AjI (apenas Ilha Solteira e Jupiá).`);
  }
  const status = String(payload?.status || '').trim().toUpperCase();
  if (!VALID_AJI_STATUS.has(status)) {
    throw badRequest(`Status de ciclo AjI inválido: ${status}.`);
  }
  if (status === 'HOMOLOGADO') {
    const atoEvidencia = String(payload?.ato_versao || '').trim();
    const fonteEvidencia = String(payload?.fonte_gag_aji || '').trim().toUpperCase();
    const isGenericCorp = !fonteEvidencia || fonteEvidencia === 'FCST_CTG' || fonteEvidencia === 'IPCA_HIST' || /s[eé]rie\s+ctg|fcst|ipca/i.test(atoEvidencia);
    if (!atoEvidencia || isGenericCorp) {
      throw badRequest(
        'Promoção para HOMOLOGADO exige evidência oficial identificável (ato_versao e fonte_gag_aji oficiais da ANEEL, ex.: NT 131/2026-STR/ANEEL ou REH).'
      );
    }
  }
  const gag = Number(payload?.gag_brl_ano);
  if (!Number.isFinite(gag) || gag < 0) {
    throw badRequest('gag_brl_ano deve ser numérico >= 0.');
  }

  const db = pool || await getPool();
  const transaction = db.transaction();
  let rolledBack = false;
  transaction.on('rollback', () => { rolledBack = true; });
  await transaction.begin();

  try {
    const prevRes = await transaction.request()
      .input('cod_ceg', sql.VarChar(40), cod_ceg)
      .input('ciclo_inicio', sql.Date, ciclo_inicio)
      .query(`
        SELECT TOP 1 *
        FROM dbo.fin_aji_ciclos
        WHERE cod_ceg = @cod_ceg AND ciclo_inicio = @ciclo_inicio
        ORDER BY versao DESC;
      `);
    const prev = prevRes.recordset?.[0] ? normalizeAjiCycleRow(prevRes.recordset[0]) : null;
    const nextVersion = prev ? prev.versao + 1 : 1;

    if (prev) {
      await transaction.request()
        .input('cod_ceg', sql.VarChar(40), cod_ceg)
        .input('ciclo_inicio', sql.Date, ciclo_inicio)
        .query(`
          UPDATE dbo.fin_aji_ciclos
          SET is_ativo = 0
          WHERE cod_ceg = @cod_ceg AND ciclo_inicio = @ciclo_inicio AND is_ativo = 1;
        `);
    }

    const startYear = Number(ciclo_inicio.slice(0, 4));
    const next = {
      cod_ceg,
      ciclo_inicio,
      ciclo_fim: isoDateOnly(payload.ciclo_fim || prev?.ciclo_fim || `${startYear + 1}-06-30`),
      corte_idv: isoDateOnly(payload.corte_idv || prev?.corte_idv || `${startYear - 1}-12-31`),
      teif_ref_aji: Number(payload.teif_ref_aji ?? prev?.teif_ref_aji ?? 0.02533),
      ip_ref_aji: Number(payload.ip_ref_aji ?? prev?.ip_ref_aji ?? 0.08091),
      gag_brl_ano: gag,
      aji_referencia_brl: payload.aji_referencia_brl !== undefined ? payload.aji_referencia_brl : (prev?.aji_referencia_brl ?? null),
      fator_aji_esperado: payload.fator_aji_esperado !== undefined ? payload.fator_aji_esperado : (prev?.fator_aji_esperado ?? null),
      ipca_tabela_ref: payload.ipca_tabela_ref !== undefined ? payload.ipca_tabela_ref : (prev?.ipca_tabela_ref ?? null),
      status,
      fonte_gag_aji: payload.fonte_gag_aji ?? prev?.fonte_gag_aji ?? null,
      fonte_ref: payload.fonte_ref ?? prev?.fonte_ref ?? 'PORT256',
      ato_versao: payload.ato_versao ?? prev?.ato_versao ?? null,
      observacao: payload.observacao !== undefined ? payload.observacao : (prev?.observacao ?? null),
      versao: nextVersion
    };

    const insertRes = await transaction.request()
      .input('cod_ceg', sql.VarChar(40), next.cod_ceg)
      .input('ciclo_inicio', sql.Date, next.ciclo_inicio)
      .input('ciclo_fim', sql.Date, next.ciclo_fim)
      .input('corte_idv', sql.Date, next.corte_idv)
      .input('teif_ref_aji', sql.Decimal(10, 7), next.teif_ref_aji)
      .input('ip_ref_aji', sql.Decimal(10, 7), next.ip_ref_aji)
      .input('gag_brl_ano', sql.Decimal(18, 2), next.gag_brl_ano)
      .input('aji_referencia_brl', sql.Decimal(18, 2), next.aji_referencia_brl)
      .input('fator_aji_esperado', sql.Decimal(10, 6), next.fator_aji_esperado)
      .input('ipca_tabela_ref', sql.Decimal(10, 6), next.ipca_tabela_ref)
      .input('status', sql.VarChar(40), next.status)
      .input('fonte_gag_aji', sql.VarChar(40), next.fonte_gag_aji)
      .input('fonte_ref', sql.VarChar(40), next.fonte_ref)
      .input('ato_versao', sql.NVarChar(200), next.ato_versao)
      .input('observacao', sql.NVarChar(1000), next.observacao)
      .input('versao', sql.Int, next.versao)
      .input('motivo', sql.NVarChar(500), motivo || payload.motivo_alteracao || next.ato_versao || null)
      .input('updated_by', sql.NVarChar(120), actor)
      .query(`
        INSERT INTO dbo.fin_aji_ciclos (
          cod_ceg, ciclo_inicio, ciclo_fim, corte_idv, teif_ref_aji, ip_ref_aji,
          gag_brl_ano, aji_referencia_brl, fator_aji_esperado, ipca_tabela_ref,
          status, fonte_gag_aji, fonte_ref, ato_versao, observacao, versao,
          is_ativo, motivo_alteracao, updated_by
        )
        OUTPUT INSERTED.*
        VALUES (
          @cod_ceg, @ciclo_inicio, @ciclo_fim, @corte_idv, @teif_ref_aji, @ip_ref_aji,
          @gag_brl_ano, @aji_referencia_brl, @fator_aji_esperado, @ipca_tabela_ref,
          @status, @fonte_gag_aji, @fonte_ref, @ato_versao, @observacao, @versao,
          1, @motivo, @updated_by
        );
      `);

    await recordAuditDiffs(() => transaction.request(), {
      tabela: 'fin_aji_ciclos',
      registroChave: `${cod_ceg}|${ciclo_inicio}|v${nextVersion}`,
      before: prev || {},
      after: next,
      fields: [
        'gag_brl_ano', 'aji_referencia_brl', 'fator_aji_esperado', 'ipca_tabela_ref',
        'status', 'fonte_gag_aji', 'ato_versao', 'teif_ref_aji', 'ip_ref_aji', 'observacao'
      ],
      motivoAto: motivo || payload.motivo_alteracao || next.ato_versao || null,
      usuario: actor
    });

    await transaction.commit();
    clearFidCaches();
    return normalizeAjiCycleRow(insertRes.recordset[0]);
  } catch (error) {
    if (!rolledBack) await transaction.rollback().catch(() => {});
    throw error;
  }
}

async function listAuditoriaAlteracoes({ pool = null, tabela = null, limit = 100 } = {}) {
  const db = pool || await getPool();
  const top = Math.max(1, Math.min(500, Number(limit) || 100));
  const res = await db.request()
    .input('tabela', sql.VarChar(80), tabela || null)
    .input('top', sql.Int, top)
    .query(`
      SELECT TOP (@top) id, tabela, registro_chave, campo, valor_anterior, valor_novo, motivo_ato, usuario, created_at
      FROM dbo.fin_auditoria_alteracoes
      WHERE (@tabela IS NULL OR tabela = @tabela)
      ORDER BY created_at DESC, id DESC;
    `);
  return (res.recordset || []).map((row) => ({
    ...row,
    id: Number(row.id),
    created_at: isoTimestamp(row.created_at)
  }));
}

module.exports = {
  getFinancialSnapshot,
  upsertOrPromoteAjiCiclo,
  listAuditoriaAlteracoes,
  hasFinancialTables
};
