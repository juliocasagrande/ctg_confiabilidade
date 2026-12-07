/**
 * Catálogo regulatório ONS/MME e metadados oficiais das 12 UHEs CTG Brasil
 * e das 5 faixas de potência unitária do SIN (Revisão Quinquenal 2028).
 *
 * Fonte da verdade: disponibilidade_ctg (scripts/sql/01_fontes.sql,
 * scripts/app/manutencoes.py, scripts/app/projecao_sin.py).
 */

const CTG_USINAS_ONS = Object.freeze([
  { cod_ceg: 'UHE.PH.SP.000647-5.01', sigla: 'CN1', usina: 'Canoas I', polo: 'Polo Chavantes', faixa: 1, quantidade_ugs_escopo: 3, aliases: ['CANOAS I', 'CANOAS 1', 'UHE CANOAS I'] },
  { cod_ceg: 'UHE.PH.SP.027092-0.01', sigla: 'CN2', usina: 'Canoas II', polo: 'Polo Chavantes', faixa: 1, quantidade_ugs_escopo: 3, aliases: ['CANOAS II', 'CANOAS 2', 'UHE CANOAS II'] },
  { cod_ceg: 'UHE.PH.SP.000657-2.01', sigla: 'CPV', usina: 'Capivara', polo: 'Polo Capivara', faixa: 3, quantidade_ugs_escopo: 4, aliases: ['CAPIVARA', 'UHE CAPIVARA'] },
  { cod_ceg: 'UHE.PH.SP.000764-1.01', sigla: 'CHV', usina: 'Chavantes', polo: 'Polo Chavantes', faixa: 3, quantidade_ugs_escopo: 4, aliases: ['CHAVANTES', 'UHE CHAVANTES'] },
  { cod_ceg: 'UHE.PH.SC.030415-8.01', sigla: 'GAR', usina: 'Garibaldi', polo: 'Polo Capivara', faixa: 3, quantidade_ugs_escopo: 3, aliases: ['GARIBALDI', 'UHE GARIBALDI'] },
  { cod_ceg: 'UHE.PH.SP.001120-7.01', sigla: 'ILS', usina: 'Ilha Solteira', polo: 'Polo Ilha Solteira', faixa: 3, quantidade_ugs_escopo: 20, aliases: ['ILHA SOLTEIRA', 'UHE ILHA SOLTEIRA'] },
  { cod_ceg: 'UHE.PH.SP.001282-3.01', sigla: 'JUP', usina: 'Jupia', polo: 'Polo Jupiá', faixa: 3, quantidade_ugs_escopo: 14, aliases: ['JUPIA', 'JUPIÁ', 'UHE JUPIA', 'UHE JUPIÁ'] },
  { cod_ceg: 'UHE.PH.SP.001285-8.01', sigla: 'JUR', usina: 'Jurumirim', polo: 'Polo Chavantes', faixa: 2, quantidade_ugs_escopo: 2, aliases: ['JURUMIRIM', 'UHE JURUMIRIM'] },
  { cod_ceg: 'UHE.PH.SP.002555-0.01', sigla: 'ROS', usina: 'Rosana', polo: 'Polo Capivara', faixa: 3, quantidade_ugs_escopo: 4, aliases: ['ROSANA', 'UHE ROSANA'] },
  { cod_ceg: 'UHE.PH.GO.028758-0.01', sigla: 'STO', usina: 'Salto', polo: 'Polo Jupiá', faixa: 2, quantidade_ugs_escopo: 2, aliases: ['SALTO', 'UHE SALTO'] },
  { cod_ceg: 'UHE.PH.SP.002648-4.01', sigla: 'SAG', usina: 'Salto Grande', polo: 'Polo Chavantes', faixa: 1, quantidade_ugs_escopo: 4, aliases: ['SALTO GRANDE', 'SALTO GRANDE SP', 'UHE SALTO GRANDE'] },
  { cod_ceg: 'UHE.PH.SP.002821-5.01', sigla: 'TAQ', usina: 'Taquarucu', polo: 'Polo Capivara', faixa: 3, quantidade_ugs_escopo: 5, aliases: ['TAQUARUCU', 'TAQUARUÇU', 'UHE TAQUARUCU', 'UHE TAQUARUÇU'] }
]);

const CTG_BY_CEG = new Map(CTG_USINAS_ONS.map((u) => [u.cod_ceg, u]));
const CTG_BY_SIGLA = new Map(CTG_USINAS_ONS.map((u) => [u.sigla, u]));

/** Ressalva auditada de Ilha Solteira em maio/2021 (13 UGs com saldo nos dados oficiais ONS). */
const RESSALVAS_FECHAMENTO_ONS = Object.freeze([
  [5, 0.00000000, 14.73333333, 638.86666667],
  [6, 0.00000000, 0.00000000, 496.81666667],
  [7, 13.16666667, 11.68333333, 397.13333333],
  [8, 0.00000000, 92.61666667, 0.00000000],
  [9, 0.00000000, 0.00000000, 0.00000000],
  [10, 0.00000000, 128.28333333, 140.98333333],
  [14, 0.00000000, 0.00000000, 427.45000000],
  [15, 0.00000000, 2.15000000, 613.53333333],
  [16, 0.00000000, 26.33333333, 674.31666667],
  [17, 0.00000000, 0.00000000, 281.61666667],
  [18, 0.00000000, 0.00000000, 328.28333333],
  [19, 39.21666667, 19.00000000, 321.61666667],
  [20, 0.00000000, 28.61666667, 336.68333333]
].map(([numero_ug, hdf, hdp, hs]) => Object.freeze({
  cod_ceg: 'UHE.PH.SP.001120-7.01',
  mes: '2021-05-01',
  numero_ug,
  versao: 1.0,
  hp: 744.0,
  hdf,
  hdp,
  hs,
  fonte_url: 'https://ons-aws-prod-opendata.s3.amazonaws.com/dataset/taxa_teif_teip_parametro/TAXA_TEIF_TEIP_PARAM_2021.parquet',
  motivo: 'Parâmetros originais ONS com saldo de horas; taxas conciliadas em 17 janelas, sem imputação de horas.'
})));

const RESSALVA_MAP = new Map(RESSALVAS_FECHAMENTO_ONS.map((r) => [`${r.cod_ceg}|${r.mes}|${r.numero_ug}`, r]));

/** Faixas oficiais de potência unitária (MW/UG) e valores publicados em 2022 (MME/EPE/ONS/ANEEL). */
const FAIXAS_META = Object.freeze({
  1: { faixa: 1, faixa_label: '≤ 29 MW', teto_mw: 29, id_ref_2022_pct: 94.584, teif_ref_2022_pct: 1.684, ip_ref_2022_pct: 3.796 },
  2: { faixa: 2, faixa_label: '29–59 MW', teto_mw: 59, id_ref_2022_pct: 94.582, teif_ref_2022_pct: 1.844, ip_ref_2022_pct: 3.641 },
  3: { faixa: 3, faixa_label: '59–199 MW', teto_mw: 199, id_ref_2022_pct: 94.761, teif_ref_2022_pct: 1.591, ip_ref_2022_pct: 3.707 },
  4: { faixa: 4, faixa_label: '199–499 MW', teto_mw: 499, id_ref_2022_pct: 93.934, teif_ref_2022_pct: 2.681, ip_ref_2022_pct: 3.478 },
  5: { faixa: 5, faixa_label: '499–1300 MW', teto_mw: 1300, id_ref_2022_pct: 95.545, teif_ref_2022_pct: 2.107, ip_ref_2022_pct: 2.399 }
});

/** Reconstituição histórica da Revisão 2022 (Jan/2016–Dez/2020, Anexo I do Relatório Revisão 4). */
const VALIDACAO_2022_ANEXO_I = Object.freeze([
  { faixa: 1, faixa_label: '≤ 29 MW', teto_mw: 29, ugs_publ: 58, ugs_base: 56, teif_publ_pct: 1.684, teif_calc_pct: 1.7012142857142858, ip_publ_pct: 3.796, ip_calc_pct: 3.825339285714286, id_publ_pct: 94.584, id_calc_pct: 94.53852364697704, delta_id_pp: -0.04547635302296271, resultado: 'DIVERGÊNCIA' },
  { faixa: 2, faixa_label: '29–59 MW', teto_mw: 59, ugs_publ: 117, ugs_base: 117, teif_publ_pct: 1.844, teif_calc_pct: 1.843717948717949, ip_publ_pct: 3.641, ip_calc_pct: 3.6412564102564104, id_publ_pct: 94.582, id_calc_pct: 94.58216013902037, delta_id_pp: 0.00016013902038025662, resultado: 'REPRODUZ' },
  { faixa: 3, faixa_label: '59–199 MW', teto_mw: 199, ugs_publ: 239, ugs_base: 239, teif_publ_pct: 1.591, teif_calc_pct: 1.5908033472803347, ip_publ_pct: 3.707, ip_calc_pct: 3.7066234309623427, id_publ_pct: 94.761, id_calc_pct: 94.76153831136816, delta_id_pp: 0.0005383113681602936, resultado: 'REPRODUZ' },
  { faixa: 4, faixa_label: '199–499 MW', teto_mw: 499, ugs_publ: 94, ugs_base: 94, teif_publ_pct: 2.681, teif_calc_pct: 2.681287234042553, ip_publ_pct: 3.478, ip_calc_pct: 3.4775531914893616, id_publ_pct: 93.934, id_calc_pct: 93.93440276424853, delta_id_pp: 0.0004027642485340266, resultado: 'REPRODUZ' },
  { faixa: 5, faixa_label: '499–1300 MW', teto_mw: 1300, ugs_publ: 26, ugs_base: 26, teif_publ_pct: 2.107, teif_calc_pct: 2.1074615384615383, ip_publ_pct: 2.399, ip_calc_pct: 2.399, id_publ_pct: 95.545, id_calc_pct: 95.54409646384616, delta_id_pp: -0.0009035361538423103, resultado: 'REPRODUZ' }
]);

const UGS_AUXILIARES_LIMITE_MW = Object.freeze({
  'UHE.PH.SC.030415-8.01': 10.0,
  'UHE.PH.AP.026792-9.01': 10.0,
  'UHE.PH.PA.002889-4.01': 50.0
});

const CEG_HENRY_BORDEN = 'UHE.PH.SP.001084-7.01';
const CEG_ITAIPU = 'UHE.PH.PR.001161-4.01';
const CEG_BELO_MONTE = 'UHE.PH.PA.030354-2.01';

const URL_REFERENCIA_MME = 'https://www.gov.br/mme/pt-br/acesso-a-informacao/legislacao/portarias/2022/portaria-n-709-gm-mme-2022.pdf/@@download/file';

function normalizeKey(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
}

const RESOLVE_META_CACHE = new Map();

/** Resolve o cadastro ONS de uma UHE a partir de sigla, nome curto, nome ONS ou CEG. */
function resolveCtgOnsMeta({ cod_ceg, sigla, acronym, shortName, name, onsName } = {}) {
  const ceg = String(cod_ceg || '').trim();
  if (ceg && CTG_BY_CEG.has(ceg)) return CTG_BY_CEG.get(ceg);
  const cacheKey = `${ceg}|${sigla || ''}|${acronym || ''}|${shortName || ''}|${name || ''}|${onsName || ''}`;
  if (RESOLVE_META_CACHE.has(cacheKey)) return RESOLVE_META_CACHE.get(cacheKey);
  let resolved = null;
  const sig = normalizeKey(sigla || acronym);
  if (sig && CTG_BY_SIGLA.has(sig)) {
    resolved = CTG_BY_SIGLA.get(sig);
  } else {
    const candidates = [shortName, name, onsName].map(normalizeKey).filter(Boolean);
    for (const item of CTG_USINAS_ONS) {
      if (candidates.some((cand) => item.aliases.includes(cand) || normalizeKey(item.usina) === cand)) {
        resolved = item;
        break;
      }
    }
  }
  if (RESOLVE_META_CACHE.size < 500) RESOLVE_META_CACHE.set(cacheKey, resolved);
  return resolved;
}

module.exports = {
  CTG_USINAS_ONS,
  CTG_BY_CEG,
  CTG_BY_SIGLA,
  RESSALVAS_FECHAMENTO_ONS,
  RESSALVA_MAP,
  FAIXAS_META,
  VALIDACAO_2022_ANEXO_I,
  UGS_AUXILIARES_LIMITE_MW,
  CEG_HENRY_BORDEN,
  CEG_ITAIPU,
  CEG_BELO_MONTE,
  URL_REFERENCIA_MME,
  normalizeKey,
  resolveCtgOnsMeta
};
