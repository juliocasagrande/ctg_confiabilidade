/**
 * Motor Financeiro Determinístico Único e Auditável — AjI (SSOT SQL Server)
 *
 * Única implementação das regras regulatórias de AjI (Contrato 01/2016, Portaria MME 256/2015,
 * REN 1.033/2022 e REN 1.100/2024), restrita exclusivamente às UHEs Ilha Solteira e Jupiá,
 * com projeção do GAG pelo IPCA histórico até o final da concessão (2047).
 *
 * Importável diretamente pelo backend Node.js, pelos workers, pelas telas do navegador e pelos testes.
 */

export const CALC_VERSION = '4.0.0-aji';

export const STATUS_CODE = Object.freeze({
  OK: 'OK',
  MISSING: 'MISSING',
  NA: 'NA',
  PENDENTE: 'PENDENTE',
  PROJETADO: 'PROJETADO'
});

export const AJI_ILS_CEG = 'UHE.PH.SP.001120-7.01';
export const AJI_JUP_CEG = 'UHE.PH.SP.001282-3.01';

export const AJI_ELIGIBLE_CEGS = new Set([
  AJI_ILS_CEG, // Ilha Solteira
  AJI_JUP_CEG  // Jupiá
]);

export const AJI_CONCESSION_END_YEAR = 2047;

export const DEFAULT_TEIF_REF_AJI = 0.02533;
export const DEFAULT_IP_REF_AJI = 0.08091;
export const DEFAULT_ID_REF_AJI = (1 - DEFAULT_TEIF_REF_AJI) * (1 - DEFAULT_IP_REF_AJI); // 0.8958094503

/**
 * Média geométrica anual do IPCA histórico dos ciclos 2019/20–2026/27 (5,0487% a.a.),
 * usada para projetar o GAG até o final da concessão (2047) quando não há valor homologado/Fcst.
 */
export const DEFAULT_HISTORICAL_IPCA_RATE = 0.050487;

const PROJECTED_STATUSES = new Set(['PROJETADO_FCST', 'PROJETADO_IPCA', 'PROJETADO']);
const HISTORICAL_IPCA_STATUSES = new Set([
  'HOMOLOGADO_CARENCIA', 'HISTORICO_CORP', 'HOMOLOGADO', 'HOMOLOGADO_CORP'
]);

/**
 * Série de referência histórica (2019/20–2026/27) e Fcst (2027/28–2031/32) de GAG/AjI
 * para Ilha Solteira e Jupiá. Utilizada como fallback determinístico apenas caso o banco
 * ainda não possua registros carregados em dbo.fin_aji_ciclos.
 */
export const AJI_REFERENCE_BASE_CYCLES = Object.freeze([
  { cod_ceg: AJI_ILS_CEG, ciclo_inicio: '2019-07-01', ciclo_fim: '2020-06-30', corte_idv: '2018-12-31', teif_ref_aji: DEFAULT_TEIF_REF_AJI, ip_ref_aji: DEFAULT_IP_REF_AJI, gag_brl_ano: 316424737.53, aji_referencia_brl: 0, fator_aji_esperado: 0, ipca_tabela_ref: 0.03366, status: 'HOMOLOGADO_CARENCIA', fonte_gag_aji: 'FCST_CTG', ato_versao: 'Ciclo 2019/20 (carência)', versao: 1, is_ativo: true },
  { cod_ceg: AJI_JUP_CEG, ciclo_inicio: '2019-07-01', ciclo_fim: '2020-06-30', corte_idv: '2018-12-31', teif_ref_aji: DEFAULT_TEIF_REF_AJI, ip_ref_aji: DEFAULT_IP_REF_AJI, gag_brl_ano: 136741897.38, aji_referencia_brl: 0, fator_aji_esperado: 0, ipca_tabela_ref: 0.03366, status: 'HOMOLOGADO_CARENCIA', fonte_gag_aji: 'FCST_CTG', ato_versao: 'Ciclo 2019/20 (carência)', versao: 1, is_ativo: true },
  { cod_ceg: AJI_ILS_CEG, ciclo_inicio: '2020-07-01', ciclo_fim: '2021-06-30', corte_idv: '2019-12-31', teif_ref_aji: DEFAULT_TEIF_REF_AJI, ip_ref_aji: DEFAULT_IP_REF_AJI, gag_brl_ano: 323172233.64, aji_referencia_brl: 13734819.93, fator_aji_esperado: 0.0425, ipca_tabela_ref: 0.02132, status: 'HISTORICO_CORP', fonte_gag_aji: 'FCST_CTG', ato_versao: 'Ciclo 2020/21 (série CTG)', versao: 1, is_ativo: true },
  { cod_ceg: AJI_JUP_CEG, ciclo_inicio: '2020-07-01', ciclo_fim: '2021-06-30', corte_idv: '2019-12-31', teif_ref_aji: DEFAULT_TEIF_REF_AJI, ip_ref_aji: DEFAULT_IP_REF_AJI, gag_brl_ano: 139657805.37, aji_referencia_brl: 2709361.42, fator_aji_esperado: 0.0194, ipca_tabela_ref: 0.02132, status: 'HISTORICO_CORP', fonte_gag_aji: 'FCST_CTG', ato_versao: 'Ciclo 2020/21 (série CTG)', versao: 1, is_ativo: true },
  { cod_ceg: AJI_ILS_CEG, ciclo_inicio: '2021-07-01', ciclo_fim: '2022-06-30', corte_idv: '2020-12-31', teif_ref_aji: DEFAULT_TEIF_REF_AJI, ip_ref_aji: DEFAULT_IP_REF_AJI, gag_brl_ano: 350147653.86, aji_referencia_brl: 16737057.85, fator_aji_esperado: 0.0478, ipca_tabela_ref: 0.08347, status: 'HISTORICO_CORP', fonte_gag_aji: 'FCST_CTG', ato_versao: 'Ciclo 2021/22 (série CTG)', versao: 1, is_ativo: true },
  { cod_ceg: AJI_JUP_CEG, ciclo_inicio: '2021-07-01', ciclo_fim: '2022-06-30', corte_idv: '2020-12-31', teif_ref_aji: DEFAULT_TEIF_REF_AJI, ip_ref_aji: DEFAULT_IP_REF_AJI, gag_brl_ano: 151315143.45, aji_referencia_brl: 2784198.64, fator_aji_esperado: 0.0184, ipca_tabela_ref: 0.08347, status: 'HISTORICO_CORP', fonte_gag_aji: 'FCST_CTG', ato_versao: 'Ciclo 2021/22 (série CTG)', versao: 1, is_ativo: true },
  { cod_ceg: AJI_ILS_CEG, ciclo_inicio: '2022-07-01', ciclo_fim: '2023-06-30', corte_idv: '2021-12-31', teif_ref_aji: DEFAULT_TEIF_REF_AJI, ip_ref_aji: DEFAULT_IP_REF_AJI, gag_brl_ano: 391769248.97, aji_referencia_brl: 22644262.59, fator_aji_esperado: 0.0578, ipca_tabela_ref: 0.11887, status: 'HISTORICO_CORP', fonte_gag_aji: 'FCST_CTG', ato_versao: 'Ciclo 2022/23 (série CTG)', versao: 1, is_ativo: true },
  { cod_ceg: AJI_JUP_CEG, ciclo_inicio: '2022-07-01', ciclo_fim: '2023-06-30', corte_idv: '2021-12-31', teif_ref_aji: DEFAULT_TEIF_REF_AJI, ip_ref_aji: DEFAULT_IP_REF_AJI, gag_brl_ano: 169301777.28, aji_referencia_brl: 2658037.9, fator_aji_esperado: 0.0157, ipca_tabela_ref: 0.11887, status: 'HISTORICO_CORP', fonte_gag_aji: 'FCST_CTG', ato_versao: 'Ciclo 2022/23 (série CTG)', versao: 1, is_ativo: true },
  { cod_ceg: AJI_ILS_CEG, ciclo_inicio: '2023-07-01', ciclo_fim: '2024-06-30', corte_idv: '2022-12-31', teif_ref_aji: DEFAULT_TEIF_REF_AJI, ip_ref_aji: DEFAULT_IP_REF_AJI, gag_brl_ano: 404154930.75, aji_referencia_brl: 24653450.78, fator_aji_esperado: 0.061, ipca_tabela_ref: 0.03161, status: 'HISTORICO_CORP', fonte_gag_aji: 'FCST_CTG', ato_versao: 'Ciclo 2023/24 (série CTG)', versao: 1, is_ativo: true },
  { cod_ceg: AJI_JUP_CEG, ciclo_inicio: '2023-07-01', ciclo_fim: '2024-06-30', corte_idv: '2022-12-31', teif_ref_aji: DEFAULT_TEIF_REF_AJI, ip_ref_aji: DEFAULT_IP_REF_AJI, gag_brl_ano: 174654208.44, aji_referencia_brl: 6724187.02, fator_aji_esperado: 0.0385, ipca_tabela_ref: 0.03161, status: 'HISTORICO_CORP', fonte_gag_aji: 'FCST_CTG', ato_versao: 'Ciclo 2023/24 (série CTG)', versao: 1, is_ativo: true },
  { cod_ceg: AJI_ILS_CEG, ciclo_inicio: '2024-07-01', ciclo_fim: '2025-06-30', corte_idv: '2023-12-31', teif_ref_aji: DEFAULT_TEIF_REF_AJI, ip_ref_aji: DEFAULT_IP_REF_AJI, gag_brl_ano: 421241224.53, aji_referencia_brl: 24811108.12, fator_aji_esperado: 0.0589, ipca_tabela_ref: 0.04116, status: 'HISTORICO_CORP', fonte_gag_aji: 'FCST_CTG', ato_versao: 'Ciclo 2024/25 (série CTG)', versao: 1, is_ativo: true },
  { cod_ceg: AJI_JUP_CEG, ciclo_inicio: '2024-07-01', ciclo_fim: '2025-06-30', corte_idv: '2023-12-31', teif_ref_aji: DEFAULT_TEIF_REF_AJI, ip_ref_aji: DEFAULT_IP_REF_AJI, gag_brl_ano: 182037993.44, aji_referencia_brl: 5916234.79, fator_aji_esperado: 0.0325, ipca_tabela_ref: 0.04116, status: 'HISTORICO_CORP', fonte_gag_aji: 'FCST_CTG', ato_versao: 'Ciclo 2024/25 (série CTG)', versao: 1, is_ativo: true },
  { cod_ceg: AJI_ILS_CEG, ciclo_inicio: '2025-07-01', ciclo_fim: '2026-06-30', corte_idv: '2024-12-31', teif_ref_aji: DEFAULT_TEIF_REF_AJI, ip_ref_aji: DEFAULT_IP_REF_AJI, gag_brl_ano: 443783044.0, aji_referencia_brl: 25428768.42, fator_aji_esperado: 0.0573, ipca_tabela_ref: 0.03348, status: 'HOMOLOGADO', fonte_gag_aji: 'REH3506', ato_versao: 'REH 3.506/2025', versao: 1, is_ativo: true },
  { cod_ceg: AJI_JUP_CEG, ciclo_inicio: '2025-07-01', ciclo_fim: '2026-06-30', corte_idv: '2024-12-31', teif_ref_aji: DEFAULT_TEIF_REF_AJI, ip_ref_aji: DEFAULT_IP_REF_AJI, gag_brl_ano: 191779365.72, aji_referencia_brl: 4525993.03, fator_aji_esperado: 0.0236, ipca_tabela_ref: 0.03348, status: 'HOMOLOGADO', fonte_gag_aji: 'REH3506', ato_versao: 'REH 3.506/2025', versao: 1, is_ativo: true },
  { cod_ceg: AJI_ILS_CEG, ciclo_inicio: '2026-07-01', ciclo_fim: '2027-06-30', corte_idv: '2025-12-31', teif_ref_aji: DEFAULT_TEIF_REF_AJI, ip_ref_aji: DEFAULT_IP_REF_AJI, gag_brl_ano: 453967355.49, aji_referencia_brl: 29255897.3, fator_aji_esperado: 0.063, ipca_tabela_ref: 0.04389, status: 'HOMOLOGADO_CORP', fonte_gag_aji: 'DSP2744', ato_versao: 'Despacho 2.744/2026 (série CTG)', versao: 1, is_ativo: true },
  { cod_ceg: AJI_JUP_CEG, ciclo_inicio: '2026-07-01', ciclo_fim: '2027-06-30', corte_idv: '2025-12-31', teif_ref_aji: DEFAULT_TEIF_REF_AJI, ip_ref_aji: DEFAULT_IP_REF_AJI, gag_brl_ano: 200679978.84, aji_referencia_brl: 6782983.28, fator_aji_esperado: 0.0338, ipca_tabela_ref: 0.04389, status: 'HOMOLOGADO_CORP', fonte_gag_aji: 'DSP2744', ato_versao: 'Despacho 2.744/2026 (série CTG)', versao: 1, is_ativo: true },
  { cod_ceg: AJI_ILS_CEG, ciclo_inicio: '2027-07-01', ciclo_fim: '2028-06-30', corte_idv: '2026-12-31', teif_ref_aji: DEFAULT_TEIF_REF_AJI, ip_ref_aji: DEFAULT_IP_REF_AJI, gag_brl_ano: 480853638.07, aji_referencia_brl: 28851218.28, fator_aji_esperado: 0.06, ipca_tabela_ref: 0.03548, status: 'PROJETADO_FCST', fonte_gag_aji: 'FCST_CTG', ato_versao: 'Fcst 1&11 (Projeção 2027/28)', versao: 1, is_ativo: true },
  { cod_ceg: AJI_JUP_CEG, ciclo_inicio: '2027-07-01', ciclo_fim: '2028-06-30', corte_idv: '2026-12-31', teif_ref_aji: DEFAULT_TEIF_REF_AJI, ip_ref_aji: DEFAULT_IP_REF_AJI, gag_brl_ano: 207799299.59, aji_referencia_brl: 7252195.56, fator_aji_esperado: 0.0349, ipca_tabela_ref: 0.03548, status: 'PROJETADO_FCST', fonte_gag_aji: 'FCST_CTG', ato_versao: 'Fcst 1&11 (Projeção 2027/28)', versao: 1, is_ativo: true },
  { cod_ceg: AJI_ILS_CEG, ciclo_inicio: '2028-07-01', ciclo_fim: '2029-06-30', corte_idv: '2027-12-31', teif_ref_aji: DEFAULT_TEIF_REF_AJI, ip_ref_aji: DEFAULT_IP_REF_AJI, gag_brl_ano: 498956299.82, aji_referencia_brl: 27991448.42, fator_aji_esperado: 0.0561, ipca_tabela_ref: 0.03765, status: 'PROJETADO_FCST', fonte_gag_aji: 'FCST_CTG', ato_versao: 'Fcst 1&11 (Projeção 2028/29)', versao: 1, is_ativo: true },
  { cod_ceg: AJI_JUP_CEG, ciclo_inicio: '2028-07-01', ciclo_fim: '2029-06-30', corte_idv: '2027-12-31', teif_ref_aji: DEFAULT_TEIF_REF_AJI, ip_ref_aji: DEFAULT_IP_REF_AJI, gag_brl_ano: 215622304.63, aji_referencia_brl: 5800239.99, fator_aji_esperado: 0.0269, ipca_tabela_ref: 0.03765, status: 'PROJETADO_FCST', fonte_gag_aji: 'FCST_CTG', ato_versao: 'Fcst 1&11 (Projeção 2028/29)', versao: 1, is_ativo: true },
  { cod_ceg: AJI_ILS_CEG, ciclo_inicio: '2029-07-01', ciclo_fim: '2030-06-30', corte_idv: '2028-12-31', teif_ref_aji: DEFAULT_TEIF_REF_AJI, ip_ref_aji: DEFAULT_IP_REF_AJI, gag_brl_ano: 517734744.54, aji_referencia_brl: 30960537.72, fator_aji_esperado: 0.0598, ipca_tabela_ref: 0.03764, status: 'PROJETADO_FCST', fonte_gag_aji: 'FCST_CTG', ato_versao: 'Fcst 1&11 (Projeção 2029/30)', versao: 1, is_ativo: true },
  { cod_ceg: AJI_JUP_CEG, ciclo_inicio: '2029-07-01', ciclo_fim: '2030-06-30', corte_idv: '2028-12-31', teif_ref_aji: DEFAULT_TEIF_REF_AJI, ip_ref_aji: DEFAULT_IP_REF_AJI, gag_brl_ano: 223737347.03, aji_referencia_brl: 6421261.86, fator_aji_esperado: 0.0287, ipca_tabela_ref: 0.03764, status: 'PROJETADO_FCST', fonte_gag_aji: 'FCST_CTG', ato_versao: 'Fcst 1&11 (Projeção 2029/30)', versao: 1, is_ativo: true },
  { cod_ceg: AJI_ILS_CEG, ciclo_inicio: '2030-07-01', ciclo_fim: '2031-06-30', corte_idv: '2029-12-31', teif_ref_aji: DEFAULT_TEIF_REF_AJI, ip_ref_aji: DEFAULT_IP_REF_AJI, gag_brl_ano: 536634787.39, aji_referencia_brl: 34559280.31, fator_aji_esperado: 0.0644, ipca_tabela_ref: 0.03651, status: 'PROJETADO_FCST', fonte_gag_aji: 'FCST_CTG', ato_versao: 'Fcst 1&11 (Projeção 2030/31)', versao: 1, is_ativo: true },
  { cod_ceg: AJI_JUP_CEG, ciclo_inicio: '2030-07-01', ciclo_fim: '2031-06-30', corte_idv: '2029-12-31', teif_ref_aji: DEFAULT_TEIF_REF_AJI, ip_ref_aji: DEFAULT_IP_REF_AJI, gag_brl_ano: 231904937.65, aji_referencia_brl: 9438530.96, fator_aji_esperado: 0.0407, ipca_tabela_ref: 0.03651, status: 'PROJETADO_FCST', fonte_gag_aji: 'FCST_CTG', ato_versao: 'Fcst 1&11 (Projeção 2030/31)', versao: 1, is_ativo: true },
  { cod_ceg: AJI_ILS_CEG, ciclo_inicio: '2031-07-01', ciclo_fim: '2032-06-30', corte_idv: '2030-12-31', teif_ref_aji: DEFAULT_TEIF_REF_AJI, ip_ref_aji: DEFAULT_IP_REF_AJI, gag_brl_ano: 556224781.27, aji_referencia_brl: 36210233.26, fator_aji_esperado: 0.0651, ipca_tabela_ref: 0.03651, status: 'PROJETADO_FCST', fonte_gag_aji: 'FCST_CTG', ato_versao: 'Fcst 1&11 (Projeção 2031/32)', versao: 1, is_ativo: true },
  { cod_ceg: AJI_JUP_CEG, ciclo_inicio: '2031-07-01', ciclo_fim: '2032-06-30', corte_idv: '2030-12-31', teif_ref_aji: DEFAULT_TEIF_REF_AJI, ip_ref_aji: DEFAULT_IP_REF_AJI, gag_brl_ano: 240370688.32, aji_referencia_brl: 10432087.87, fator_aji_esperado: 0.0434, ipca_tabela_ref: 0.03651, status: 'PROJETADO_FCST', fonte_gag_aji: 'FCST_CTG', ato_versao: 'Fcst 1&11 (Projeção 2031/32)', versao: 1, is_ativo: true }
]);

/**
 * Arredondamento half-away-from-zero resistente a ruído binário IEEE-754.
 */
export function roundDecimal(value, decimals = 2) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return null;
  const num = Number(value);
  if (num === 0) return 0;
  const factor = 10 ** decimals;
  const sign = num < 0 ? -1 : 1;
  const rounded = Math.round((Math.abs(num) * factor) + 1e-11) / factor;
  const result = sign * rounded;
  return Object.is(result, -0) ? 0 : result;
}

export function roundBrl(value) {
  return roundDecimal(value, 2);
}

export function roundFactor(value, precision = 4) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return null;
  if (precision === 'FULL' || precision === null) return Number(value);
  const digits = Number(precision);
  if (!Number.isInteger(digits) || digits < 0 || digits > 12) {
    throw new Error(`fator_precisao inválido: ${precision}. Use 4, 6 ou 'FULL'.`);
  }
  return roundDecimal(Number(value), digits);
}

/**
 * Converte mês/data de corte do IDv (dezembro do ano Y) no ciclo tarifário correspondente:
 * dez/Y -> 01/07/(Y+1) a 30/06/(Y+2) (rótulo "(Y+1)/(Y+2)").
 */
export function tariffCycleFromCutoff(cutoffDateOrMonth) {
  const match = String(cutoffDateOrMonth || '').trim().match(/^(\d{4})-(\d{2})/);
  if (!match) return null;
  const cutoffYear = Number(match[1]);
  const cutoffMonth = Number(match[2]);
  if (cutoffMonth !== 12) return null;
  const startYear = cutoffYear + 1;
  const endYear = cutoffYear + 2;
  return {
    ciclo_label: `${startYear}/${String(endYear).slice(-2)}`,
    ciclo_inicio: `${startYear}-07-01`,
    ciclo_fim: `${endYear}-06-30`,
    corte_idv: `${cutoffYear}-12-31`,
    corte_mes: `${cutoffYear}-12`
  };
}

/**
 * Converte ciclo_inicio (YYYY-07-01) em rótulo de ciclo ("YYYY/YY").
 */
export function formatCycleLabel(cicloInicio) {
  const match = String(cicloInicio || '').trim().match(/^(\d{4})-(\d{2})/);
  if (!match) return String(cicloInicio || '');
  const startYear = Number(match[1]);
  return `${startYear}/${String(startYear + 1).slice(-2)}`;
}

/**
 * Elegibilidade regulatória estrita ao AjI por CEG (exclusivo Ilha Solteira e Jupiá).
 */
export function isAjiEligible(plant = {}) {
  const ceg = typeof plant === 'string' ? plant.trim() : String(plant?.cod_ceg || '').trim();
  if (!AJI_ELIGIBLE_CEGS.has(ceg)) return false;
  if (typeof plant === 'object' && plant !== null) {
    if (plant.aplica_aji === false || plant.aplica_aji === 0 || String(plant.aplica_aji || '').toUpperCase() === 'NAO') {
      return false;
    }
  }
  return true;
}

/**
 * Calcula ID_ref_AjI a partir de teif_ref_aji e ip_ref_aji (Portaria MME nº 256/2015).
 */
export function calculateIdRefAji(teifRefAji = DEFAULT_TEIF_REF_AJI, ipRefAji = DEFAULT_IP_REF_AJI) {
  const teif = Number(teifRefAji);
  const ip = Number(ipRefAji);
  if (!Number.isFinite(teif) || !Number.isFinite(ip)) return null;
  return (1 - teif) * (1 - ip);
}

/**
 * Calcula a média geométrica anual do IPCA histórico a partir dos ciclos históricos/homologados
 * cadastrados (deduplicados por ciclo_inicio). Caso ausente, usa DEFAULT_HISTORICAL_IPCA_RATE.
 */
export function computeHistoricalIpcaRate(ajiCycles = []) {
  const byCycle = new Map();
  for (const row of ajiCycles || []) {
    if (!row || row.is_ativo === false || row.is_ativo === 0) continue;
    const status = String(row.status || '').toUpperCase();
    if (!HISTORICAL_IPCA_STATUSES.has(status)) continue;
    const ipca = Number(row.ipca_tabela_ref);
    if (!Number.isFinite(ipca) || ipca <= -1) continue;
    const key = String(row.ciclo_inicio || '').slice(0, 10);
    if (key && !byCycle.has(key)) byCycle.set(key, ipca);
  }
  const rates = [...byCycle.values()];
  if (!rates.length) return DEFAULT_HISTORICAL_IPCA_RATE;
  const product = rates.reduce((acc, r) => acc * (1 + r), 1);
  return roundDecimal(Math.pow(product, 1 / rates.length) - 1, 6);
}

/**
 * Garante a série completa de ciclos AjI de Ilha Solteira e Jupiá até o final da concessão (2047),
 * projetando quaisquer ciclos futuros ausentes a partir do último ciclo conhecido via IPCA histórico.
 */
export function ensureAjiCyclesToConcessionEnd(
  ajiCycles = [],
  { endCycleStartYear = AJI_CONCESSION_END_YEAR, codCeg = null, useFallbackSeed = true } = {}
) {
  const targetCegs = codCeg
    ? (AJI_ELIGIBLE_CEGS.has(codCeg) ? [codCeg] : [])
    : [...AJI_ELIGIBLE_CEGS];
  if (!targetCegs.length) return [];

  const activeInput = (Array.isArray(ajiCycles) ? ajiCycles : [])
    .filter((row) => row && AJI_ELIGIBLE_CEGS.has(row.cod_ceg) && row.is_ativo !== false && row.is_ativo !== 0);

  const source = activeInput.length
    ? activeInput
    : (useFallbackSeed ? AJI_REFERENCE_BASE_CYCLES.map((row) => ({ ...row })) : []);

  if (!source.length) return [];

  const ipcaRate = computeHistoricalIpcaRate(source);
  const ipcaPctLabel = (ipcaRate * 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const output = [];

  for (const ceg of targetCegs) {
    const plantRows = source
      .filter((row) => row.cod_ceg === ceg)
      .slice()
      .sort((a, b) => String(a.ciclo_inicio).localeCompare(String(b.ciclo_inicio)));
    if (!plantRows.length) continue;

    const byStartYear = new Map();
    for (const row of plantRows) {
      const yr = Number(String(row.ciclo_inicio || '').slice(0, 4));
      if (Number.isInteger(yr)) byStartYear.set(yr, row);
      output.push(row);
    }

    const lastRow = plantRows.at(-1);
    const lastYear = Number(String(lastRow.ciclo_inicio || '').slice(0, 4));
    let prevGag = Number(lastRow.gag_brl_ano);
    if (!Number.isInteger(lastYear) || !Number.isFinite(prevGag) || prevGag <= 0) continue;

    for (let y = lastYear + 1; y <= endCycleStartYear; y++) {
      if (byStartYear.has(y)) {
        prevGag = Number(byStartYear.get(y).gag_brl_ano);
        continue;
      }
      prevGag = roundBrl(prevGag * (1 + ipcaRate));
      const label = `${y}/${String(y + 1).slice(-2)}`;
      const projected = {
        cod_ceg: ceg,
        ciclo_inicio: `${y}-07-01`,
        ciclo_fim: `${y + 1}-06-30`,
        corte_idv: `${y - 1}-12-31`,
        teif_ref_aji: lastRow.teif_ref_aji ?? DEFAULT_TEIF_REF_AJI,
        ip_ref_aji: lastRow.ip_ref_aji ?? DEFAULT_IP_REF_AJI,
        gag_brl_ano: prevGag,
        aji_referencia_brl: null,
        fator_aji_esperado: null,
        ipca_tabela_ref: ipcaRate,
        status: 'PROJETADO_IPCA',
        fonte_gag_aji: 'IPCA_HIST',
        fonte_ref: lastRow.fonte_ref || 'PORT256',
        ato_versao: `Projeção IPCA histórico (${ipcaPctLabel}% a.a.) · ${label}`,
        versao: 1,
        is_ativo: true
      };
      byStartYear.set(y, projected);
      output.push(projected);
    }
  }

  return output.sort((a, b) => (
    String(a.cod_ceg).localeCompare(String(b.cod_ceg))
    || String(a.ciclo_inicio).localeCompare(String(b.ciclo_inicio))
  ));
}

/**
 * Localiza o ciclo de AjI para um mês de corte (YYYY-12).
 * Quando projectIfMissing = true (padrão), projeta dinamicamente via IPCA histórico até 2047.
 */
export function findAjiCycleForCutoff(
  ajiCycles = [],
  codCeg,
  cutoffMonthOrDate,
  { projectIfMissing = true, endCycleStartYear = AJI_CONCESSION_END_YEAR } = {}
) {
  if (!AJI_ELIGIBLE_CEGS.has(codCeg)) return null;
  const mapped = tariffCycleFromCutoff(cutoffMonthOrDate);
  if (!mapped) return null;

  const exact = (ajiCycles || []).find((row) => (
    row.cod_ceg === codCeg
    && String(row.ciclo_inicio || '').slice(0, 10) === mapped.ciclo_inicio
    && row.is_ativo !== false
    && row.is_ativo !== 0
  ));
  if (exact) return exact;

  if (!projectIfMissing) return null;
  const targetStartYear = Number(mapped.ciclo_inicio.slice(0, 4));
  if (targetStartYear > endCycleStartYear) return null;

  const completed = ensureAjiCyclesToConcessionEnd(ajiCycles, {
    endCycleStartYear: Math.max(endCycleStartYear, targetStartYear),
    codCeg,
    useFallbackSeed: Array.isArray(ajiCycles) && ajiCycles.length === 0
  });
  return completed.find((row) => (
    row.cod_ceg === codCeg
    && String(row.ciclo_inicio || '').slice(0, 10) === mapped.ciclo_inicio
  )) || null;
}

/**
 * Retorna o ciclo tarifário vigente/atualizado de AjI (GAG atualizado) para uma usina em uma data de referência.
 */
export function getUpdatedAjiCycle(ajiCycles = [], codCeg, referenceDate = new Date()) {
  if (!AJI_ELIGIBLE_CEGS.has(codCeg)) return null;
  const completed = ensureAjiCyclesToConcessionEnd(ajiCycles, {
    endCycleStartYear: AJI_CONCESSION_END_YEAR,
    codCeg,
    useFallbackSeed: true
  });
  if (!completed.length) return null;

  const refIso = referenceDate instanceof Date
    ? referenceDate.toISOString().slice(0, 10)
    : String(referenceDate || new Date().toISOString().slice(0, 10)).slice(0, 10);

  const active = completed.find((row) => (
    String(row.ciclo_inicio).slice(0, 10) <= refIso
    && String(row.ciclo_fim).slice(0, 10) >= refIso
  ));
  if (active) {
    return {
      ...active,
      ciclo_label: formatCycleLabel(active.ciclo_inicio)
    };
  }

  const pastOrCurrent = completed.filter((row) => String(row.ciclo_inicio).slice(0, 10) <= refIso);
  const chosen = pastOrCurrent.length ? pastOrCurrent.at(-1) : completed[0];
  return {
    ...chosen,
    ciclo_label: formatCycleLabel(chosen.ciclo_inicio)
  };
}

/**
 * Calcula o impacto financeiro no AjI pela diferença dos índices × valor do GAG atualizado.
 * Exclusivo para Ilha Solteira e Jupiá (retorna null para demais usinas).
 */
export function calculateAjiIndexDeltaImpact({
  cod_ceg,
  delta_id,
  gag_brl_ano,
  fator_precisao = 'FULL'
} = {}) {
  if (!isAjiEligible({ cod_ceg })) return null;
  const deltaNum = Number(delta_id);
  const gagNum = Number(gag_brl_ano);
  if (!Number.isFinite(deltaNum) || !Number.isFinite(gagNum)) return null;
  const fator = roundFactor(deltaNum, fator_precisao);
  return roundBrl(fator * gagNum);
}

/**
 * Calcula o AjI de uma usina para um ciclo tarifário específico.
 * - Exclusivo para Ilha Solteira e Jupiá.
 * - Fórmula: ROUND(IDv − ID_ref_AjI, fator_precisao) × GAG_ciclo.
 * - Sem teto (+2,5%) e sem piso (−10%) (REN 1.033/2022 + REN 1.100/2024).
 */
export function calculateAjiCycle({
  cod_ceg,
  aplica_aji = true,
  idv,
  ciclo = null,
  corte_mes = null,
  fator_precisao = 4
} = {}) {
  const eligible = isAjiEligible({ cod_ceg, aplica_aji });
  const mappedCycle = corte_mes ? tariffCycleFromCutoff(corte_mes) : null;
  const ciclo_label = ciclo?.ciclo_inicio
    ? formatCycleLabel(ciclo.ciclo_inicio)
    : (mappedCycle?.ciclo_label || null);

  if (!eligible) {
    return {
      cod_ceg: cod_ceg || null,
      ciclo_label,
      ciclo_inicio: ciclo?.ciclo_inicio || mappedCycle?.ciclo_inicio || null,
      ciclo_fim: ciclo?.ciclo_fim || mappedCycle?.ciclo_fim || null,
      corte_idv: ciclo?.corte_idv || mappedCycle?.corte_idv || null,
      elegivel: false,
      codigo: STATUS_CODE.NA,
      status: STATUS_CODE.NA,
      flag_projetado: false,
      teif_ref_aji: null,
      ip_ref_aji: null,
      id_ref_aji: null,
      idv: idv != null && Number.isFinite(Number(idv)) ? Number(idv) : null,
      fator_precisao,
      fator_aji_bruto: null,
      fator_aji: null,
      gag_brl_ano: null,
      aji_brl: null,
      aji_mi: null,
      motivo: 'Usina não elegível ao AjI (apenas Ilha Solteira e Jupiá).'
    };
  }

  const teifRefAji = ciclo?.teif_ref_aji != null ? Number(ciclo.teif_ref_aji) : DEFAULT_TEIF_REF_AJI;
  const ipRefAji = ciclo?.ip_ref_aji != null ? Number(ciclo.ip_ref_aji) : DEFAULT_IP_REF_AJI;
  const idRefAji = calculateIdRefAji(teifRefAji, ipRefAji);
  const status = String(ciclo?.status || STATUS_CODE.PENDENTE).toUpperCase();
  const flagProjetado = PROJECTED_STATUSES.has(status);

  if (!ciclo || ciclo.gag_brl_ano === null || ciclo.gag_brl_ano === undefined || !Number.isFinite(Number(ciclo.gag_brl_ano))) {
    return {
      cod_ceg,
      ciclo_label,
      ciclo_inicio: ciclo?.ciclo_inicio || mappedCycle?.ciclo_inicio || null,
      ciclo_fim: ciclo?.ciclo_fim || mappedCycle?.ciclo_fim || null,
      corte_idv: ciclo?.corte_idv || mappedCycle?.corte_idv || null,
      elegivel: true,
      codigo: STATUS_CODE.PENDENTE,
      status: STATUS_CODE.PENDENTE,
      flag_projetado: false,
      teif_ref_aji: teifRefAji,
      ip_ref_aji: ipRefAji,
      id_ref_aji: idRefAji,
      idv: idv != null && Number.isFinite(Number(idv)) ? Number(idv) : null,
      fator_precisao,
      fator_aji_bruto: null,
      fator_aji: null,
      gag_brl_ano: null,
      aji_brl: null,
      aji_mi: null,
      fonte_gag_aji: ciclo?.fonte_gag_aji || null,
      ato_versao: ciclo?.ato_versao || null,
      motivo: 'GAG anual não cadastrado no banco para este ciclo tarifário.'
    };
  }

  const gagBrl = Number(ciclo.gag_brl_ano);

  if (status === 'HOMOLOGADO_CARENCIA') {
    return {
      cod_ceg,
      ciclo_label,
      ciclo_inicio: ciclo.ciclo_inicio,
      ciclo_fim: ciclo.ciclo_fim,
      corte_idv: ciclo.corte_idv,
      elegivel: true,
      codigo: STATUS_CODE.OK,
      status,
      flag_projetado: false,
      teif_ref_aji: teifRefAji,
      ip_ref_aji: ipRefAji,
      id_ref_aji: idRefAji,
      idv: idv != null && Number.isFinite(Number(idv)) ? Number(idv) : null,
      fator_precisao,
      fator_aji_bruto: 0,
      fator_aji: 0,
      gag_brl_ano: gagBrl,
      aji_brl: 0,
      aji_mi: 0,
      fonte_gag_aji: ciclo.fonte_gag_aji || null,
      ato_versao: ciclo.ato_versao || null,
      versao_ciclo: ciclo.versao ?? 1,
      motivo: 'Ciclo em período de carência (AjI = R$ 0,00).'
    };
  }

  if (idv === null || idv === undefined || !Number.isFinite(Number(idv))) {
    return {
      cod_ceg,
      ciclo_label,
      ciclo_inicio: ciclo.ciclo_inicio,
      ciclo_fim: ciclo.ciclo_fim,
      corte_idv: ciclo.corte_idv,
      elegivel: true,
      codigo: STATUS_CODE.MISSING,
      status,
      flag_projetado: flagProjetado,
      teif_ref_aji: teifRefAji,
      ip_ref_aji: ipRefAji,
      id_ref_aji: idRefAji,
      idv: null,
      fator_precisao,
      fator_aji_bruto: null,
      fator_aji: null,
      gag_brl_ano: gagBrl,
      aji_brl: null,
      aji_mi: null,
      fonte_gag_aji: ciclo.fonte_gag_aji || null,
      ato_versao: ciclo.ato_versao || null,
      versao_ciclo: ciclo.versao ?? 1,
      motivo: 'IDv do mês de corte não informado.'
    };
  }

  const idvNum = Number(idv);
  const fatorBruto = idvNum - idRefAji;
  const fator = roundFactor(fatorBruto, fator_precisao);
  const ajiBrl = roundBrl(gagBrl * fator);

  return {
    cod_ceg,
    ciclo_label,
    ciclo_inicio: ciclo.ciclo_inicio,
    ciclo_fim: ciclo.ciclo_fim,
    corte_idv: ciclo.corte_idv,
    elegivel: true,
    codigo: STATUS_CODE.OK,
    status,
    flag_projetado: flagProjetado,
    teif_ref_aji: teifRefAji,
    ip_ref_aji: ipRefAji,
    id_ref_aji: idRefAji,
    idv: idvNum,
    fator_precisao,
    fator_aji_bruto: fatorBruto,
    fator_aji: fator,
    gag_brl_ano: gagBrl,
    ipca_tabela_ref: ciclo.ipca_tabela_ref != null ? Number(ciclo.ipca_tabela_ref) : null,
    aji_brl: ajiBrl,
    aji_mi: ajiBrl / 1e6,
    fonte_gag_aji: ciclo.fonte_gag_aji || null,
    ato_versao: ciclo.ato_versao || null,
    versao_ciclo: ciclo.versao ?? 1,
    motivo: status === 'PROJETADO_IPCA'
      ? 'Calculado com GAG projetado pelo IPCA histórico até o fim da concessão.'
      : (flagProjetado ? 'Calculado com GAG projetado (PROJETADO_FCST).' : null)
  };
}

/**
 * Agrega totais de AjI somando os valores já arredondados em centavos por usina/ciclo.
 */
export function aggregateAjiTotals(items = []) {
  let totalCentavos = 0;
  let validCount = 0;
  let hasProjected = false;
  let hasIpcaProjected = false;
  let hasPending = false;

  for (const item of items) {
    if (!item) continue;
    if (item.flag_projetado) hasProjected = true;
    if (item.status === 'PROJETADO_IPCA') hasIpcaProjected = true;
    if (item.codigo === STATUS_CODE.PENDENTE) hasPending = true;
    if (item.aji_brl !== null && item.aji_brl !== undefined && Number.isFinite(Number(item.aji_brl))) {
      totalCentavos += Math.round(roundBrl(item.aji_brl) * 100);
      validCount++;
    }
  }

  const totalBrl = validCount > 0 ? totalCentavos / 100 : null;
  return {
    total_aji_brl: totalBrl,
    total_aji_mi: totalBrl != null ? totalBrl / 1e6 : null,
    count: validCount,
    flag_projetado: hasProjected,
    has_ipca_projetado: hasIpcaProjected,
    has_pendente: hasPending
  };
}

/**
 * Calcula a união de intervalos de parada [inicioMs, fimMs] por UG e rateia por competência (YYYY-MM),
 * evitando dupla contagem em falhas sobrepostas ou que atravessem viradas de mês/ano.
 */
export function unionOutageHoursByMonth(events = []) {
  const byUg = new Map();
  for (const ev of events) {
    if (!ev) continue;
    const ugKey = String(ev.ug ?? ev.ug_id ?? ev.ug_str ?? 'ALL').trim();
    const startMs = Date.parse(ev.inicio || ev.data_inicio || ev.started || '');
    const endMs = Date.parse(ev.termino || ev.data_fim || ev.finished || '');
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) continue;
    if (!byUg.has(ugKey)) byUg.set(ugKey, []);
    byUg.get(ugKey).push([startMs, endMs]);
  }

  const hoursByMonth = new Map();
  for (const intervals of byUg.values()) {
    intervals.sort((a, b) => a[0] - b[0]);
    const merged = [];
    for (const [start, end] of intervals) {
      if (!merged.length || start > merged.at(-1)[1]) {
        merged.push([start, end]);
      } else {
        merged.at(-1)[1] = Math.max(merged.at(-1)[1], end);
      }
    }

    for (const [start, end] of merged) {
      let cursor = start;
      while (cursor < end) {
        const d = new Date(cursor);
        const year = d.getUTCFullYear();
        const month = d.getUTCMonth();
        const nextMonthMs = Date.UTC(year, month + 1, 1, 0, 0, 0, 0);
        const sliceEnd = Math.min(end, nextMonthMs);
        const hours = (sliceEnd - cursor) / 3_600_000;
        const ym = `${year}-${String(month + 1).padStart(2, '0')}`;
        hoursByMonth.set(ym, (hoursByMonth.get(ym) || 0) + hours);
        cursor = sliceEnd;
      }
    }
  }

  return hoursByMonth;
}

/**
 * Avaliação contrafactual de falhas (Banco de Falhas / Análise de Falhas) — EXCLUSIVA para AjI
 * (Ilha Solteira e Jupiá). Calcula: (IDv_com − IDv_sem) × GAG atualizado.
 */
export function evaluateOutageCounterfactual({
  plant,
  events = [],
  monthlySeries = [],
  ajiCycles = [],
  referenceDate = new Date(),
  fator_precisao = 'FULL',
  data_revision = 'RUNTIME',
  execution_id = null
} = {}) {
  const codCeg = plant?.cod_ceg || null;
  const eligibleAji = isAjiEligible(plant);
  const outageHours = unionOutageHoursByMonth(events);
  const affectedMonths = [...outageHours.keys()].sort();
  const totalUnionHours = roundDecimal([...outageHours.values()].reduce((s, h) => s + h, 0), 4);

  if (!eligibleAji) {
    return {
      execution_id,
      calc_version: CALC_VERSION,
      data_revision,
      fator_precisao,
      cod_ceg: codCeg,
      elegivel_aji: false,
      eventos_count: events.length,
      horas_uniao_total: totalUnionHours,
      meses_afetados: affectedMonths,
      gag_atualizado_brl: null,
      ciclo_gag_atualizado: null,
      delta_id_atual: null,
      aji_impactos: [],
      aji_delta_total_brl: null,
      motivo: 'Cálculo financeiro disponível apenas para o AjI (Ilha Solteira e Jupiá).'
    };
  }

  const updatedCycle = getUpdatedAjiCycle(ajiCycles, codCeg, referenceDate);
  const gagAtualizado = updatedCycle?.gag_brl_ano ?? null;

  if (!monthlySeries.length) {
    return {
      execution_id,
      calc_version: CALC_VERSION,
      data_revision,
      fator_precisao,
      cod_ceg: codCeg,
      elegivel_aji: true,
      eventos_count: events.length,
      horas_uniao_total: totalUnionHours,
      meses_afetados: affectedMonths,
      gag_atualizado_brl: gagAtualizado,
      ciclo_gag_atualizado: updatedCycle?.ciclo_label || null,
      delta_id_atual: 0,
      aji_impactos: [],
      aji_delta_total_brl: 0
    };
  }

  // Ordena série mensal (hp, planned, forced) para recalcular janela móvel de 60 meses COM vs. SEM falhas.
  const ordered = monthlySeries.slice().sort((a, b) => a.mes.localeCompare(b.mes));
  const idvCom = new Map();
  const idvSem = new Map();

  for (let i = 0; i < ordered.length; i++) {
    const startIdx = Math.max(0, i - 59);
    let hp = 0;
    let planned = 0;
    let forcedCom = 0;
    let forcedSem = 0;
    for (let j = startIdx; j <= i; j++) {
      const row = ordered[j];
      const deltaH = outageHours.get(row.mes) || 0;
      const rowHp = Number(row.hp || 0);
      const rowPlanned = Number(row.planned || 0);
      const rowForced = Number(row.forced || 0);
      hp += rowHp;
      planned += rowPlanned;
      forcedCom += rowForced;
      forcedSem += Math.max(0, rowForced - deltaH);
    }
    const teip = hp > 0 ? planned / hp : 0;
    const avail = Math.max(0, hp - planned);
    const teifaCom = avail > 0 ? forcedCom / avail : 0;
    const teifaSem = avail > 0 ? forcedSem / avail : 0;
    idvCom.set(ordered[i].mes, (1 - teip) * (1 - teifaCom));
    idvSem.set(ordered[i].mes, (1 - teip) * (1 - teifaSem));
  }

  const lastMonth = ordered.at(-1).mes;
  const deltaIdAtual = (idvCom.get(lastMonth) ?? 0) - (idvSem.get(lastMonth) ?? 0);

  // Impacto em todos os cortes de dezembro afetados pela janela móvel usando (IDv_com - IDv_sem) x GAG atualizado
  const ajiImpactos = [];
  let ajiDeltaCentavos = 0;

  for (const row of ordered) {
    if (!row.mes.endsWith('-12')) continue;
    const com = idvCom.get(row.mes);
    const sem = idvSem.get(row.mes);
    const deltaId = com - sem;
    if (Math.abs(deltaId) < 1e-12 && !outageHours.has(row.mes)) continue;
    const mapped = tariffCycleFromCutoff(row.mes);
    const ciclo = findAjiCycleForCutoff(ajiCycles, codCeg, row.mes);
    const gagUsed = gagAtualizado ?? ciclo?.gag_brl_ano ?? null;
    const deltaBrl = calculateAjiIndexDeltaImpact({
      cod_ceg: codCeg,
      delta_id: deltaId,
      gag_brl_ano: gagUsed,
      fator_precisao
    });
    if (deltaBrl != null) ajiDeltaCentavos += Math.round(deltaBrl * 100);
    ajiImpactos.push({
      corte_mes: row.mes,
      ciclo_label: mapped?.ciclo_label || null,
      status: ciclo?.status || updatedCycle?.status || STATUS_CODE.OK,
      flag_projetado: Boolean(ciclo && PROJECTED_STATUSES.has(String(ciclo.status || '').toUpperCase())),
      idv_com: com,
      idv_sem: sem,
      delta_id: deltaId,
      gag_brl_ano: gagUsed,
      delta_aji_brl: deltaBrl
    });
  }

  // Caso os eventos ainda não tenham atingido um corte de dezembro na série mensal, calcula o impacto direto pelo delta de ID mais recente x GAG atualizado.
  const directDeltaBrl = ajiImpactos.length
    ? ajiDeltaCentavos / 100
    : calculateAjiIndexDeltaImpact({
      cod_ceg: codCeg,
      delta_id: deltaIdAtual,
      gag_brl_ano: gagAtualizado,
      fator_precisao
    });

  return {
    execution_id,
    calc_version: CALC_VERSION,
    data_revision,
    fator_precisao,
    cod_ceg: codCeg,
    elegivel_aji: true,
    eventos_count: events.length,
    horas_uniao_total: totalUnionHours,
    meses_afetados: affectedMonths,
    gag_atualizado_brl: gagAtualizado,
    ciclo_gag_atualizado: updatedCycle?.ciclo_label || null,
    delta_id_atual: deltaIdAtual,
    aji_impactos: ajiImpactos,
    aji_delta_total_brl: directDeltaBrl ?? 0
  };
}
