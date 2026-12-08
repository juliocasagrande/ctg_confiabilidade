/**
 * Regras ONS (RO-AO.BR.04 Rev. 47) para sugestão automática de Classificação e
 * expurgo padrão no modal de planejamento de paradas de UHEs.
 */

export const FALLBACK_ONS_CLASSIFICATIONS = Object.freeze([
  {
    codigo: 'GUM',
    nome: 'Responsabilidade da Usina / Gerador',
    grupo_ons: '7.1.3.1',
    impacta_taxas: true,
    expurgo_integral: false,
    destino_parametro: 'HDP / HDF',
    destino_expurgo: '',
    franquia_tipo: null,
    franquia_horas: null
  },
  {
    codigo: 'GAC',
    nome: 'Ativos de Conexão do Gerador',
    grupo_ons: '7.1.3.1',
    impacta_taxas: true,
    expurgo_integral: false,
    destino_parametro: 'HDP / HDF',
    destino_expurgo: '',
    franquia_tipo: null,
    franquia_horas: null
  },
  {
    codigo: 'GRH',
    nome: 'Perda de Carga + Restrição Hídrica',
    grupo_ons: '7.1.3.1',
    impacta_taxas: true,
    expurgo_integral: false,
    destino_parametro: 'HEDP / HEDF',
    destino_expurgo: '',
    franquia_tipo: null,
    franquia_horas: null
  },
  {
    codigo: 'GIS',
    nome: 'Determinação ONS/ANEEL, Aproveitamento ou Prev. Mexilhão',
    grupo_ons: '7.1.3.2',
    impacta_taxas: false,
    expurgo_integral: true,
    destino_parametro: 'HRD',
    destino_expurgo: 'HRD',
    franquia_tipo: null,
    franquia_horas: null
  },
  {
    codigo: 'GIM',
    nome: 'Modernização, Reforma ou Melhoria (SIN)',
    grupo_ons: '7.1.3.2',
    impacta_taxas: false,
    expurgo_integral: false,
    destino_parametro: 'HRD (exced. HDP)',
    destino_expurgo: 'HRD',
    franquia_tipo: 'POR_UG',
    franquia_horas: 8760
  },
  {
    codigo: 'GMT',
    nome: 'Limpeza Mexilhão Dourado / Plantas Aquáticas',
    grupo_ons: '7.1.3.2',
    impacta_taxas: false,
    expurgo_integral: false,
    destino_parametro: 'HRD (exced. HDP)',
    destino_expurgo: 'HRD',
    franquia_tipo: 'POR_USINA_UG',
    franquia_horas: 360
  },
  {
    codigo: 'GIC',
    nome: 'Início de Operação Comercial (UG Nova)',
    grupo_ons: '7.1.3.2',
    impacta_taxas: false,
    expurgo_integral: false,
    destino_parametro: 'HRD (exced. HDP)',
    destino_expurgo: 'HRD',
    franquia_tipo: 'POR_UG',
    franquia_horas: 960
  },
  {
    codigo: 'GRE',
    nome: 'Hidráulica – Energética (Redução de Queda Útil)',
    grupo_ons: '7.1.3.3',
    impacta_taxas: false,
    expurgo_integral: true,
    destino_parametro: 'HDCE',
    destino_expurgo: 'HDCE',
    franquia_tipo: null,
    franquia_horas: null
  },
  {
    codigo: 'GHN',
    nome: 'Hidráulica – Navegação, Irrigação e Cheias',
    grupo_ons: '7.1.3.3',
    impacta_taxas: false,
    expurgo_integral: true,
    destino_parametro: 'HDCE',
    destino_expurgo: 'HDCE',
    franquia_tipo: null,
    franquia_horas: null
  },
  {
    codigo: 'GRB',
    nome: 'Elétrica – Rede Básica / Distribuição',
    grupo_ons: '7.1.3.3',
    impacta_taxas: false,
    expurgo_integral: true,
    destino_parametro: 'HDCE',
    destino_expurgo: 'HDCE',
    franquia_tipo: null,
    franquia_horas: null
  }
]);

const CLASSIFICATION_ALIASES = Object.freeze({
  GMP: 'GIS'
});

/** Mapeamento ONS padrão: código do Tipo de manutenção -> Classificador ONS. */
const TYPE_TO_DEFAULT_CLASSIFICATION = Object.freeze({
  BS: 'GIS',      // Ensaios de autorrestabelecimento (Black Start) — 7.1.3.2 expurgo integral (HRD)
  MOD: 'GIM',     // Modernização, Reforma ou Melhoria (SIN) — 7.1.3.2 franquia 8.760 h/UG
  CORR: 'GUM',    // Manutenção Corretiva Imediata — 7.1.3.1 responsabilidade do gerador
  CPROG: 'GUM',   // Manutenção Corretiva Programada — 7.1.3.1 responsabilidade do gerador
  CSEG: 'GUM',    // Liberação como Condição de Segurança — 7.1.3.1 (CSEG explícito em GUM)
  HDF: 'GUM',     // Horas de Desligamento Forçado — 7.1.3.1 responsabilidade do gerador
  MPAIE: 'GUM',   // Manutenção Preventiva Aperiódica, Inspeção e Ensaios — 7.1.3.1
  MPP0: 'GUM',    // Manutenção Preventiva Programada 0 — 7.1.3.1
  MPP1: 'GUM',    // Manutenção Preventiva Programada 1 — 7.1.3.1
  MPP2: 'GUM',    // Manutenção Preventiva Programada 2 — 7.1.3.1
  PRED: 'GUM'     // Ensaios Preditivos — 7.1.3.1 testes de interesse do agente
});

/** Normaliza códigos de tipo de manutenção removendo espaços/pontuação (ex.: "C. PROG" -> "CPROG"). */
export function normalizeTypeKey(typeCode) {
  return String(typeCode || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]/g, '')
    .toUpperCase();
}

/** Normaliza a sigla do classificador ONS e resolve aliases legados (GMP -> GIS). */
export function normalizeOnsClassificationCode(code) {
  const clean = String(code || '').trim().toUpperCase();
  if (!clean) return 'GUM';
  return CLASSIFICATION_ALIASES[clean] || clean;
}

/** Retorna o classificador ONS padrão para o código de Tipo de manutenção informado. */
export function defaultClassificationForTypeCode(typeCode) {
  const key = normalizeTypeKey(typeCode);
  return TYPE_TO_DEFAULT_CLASSIFICATION[key] || 'GUM';
}

/** Busca os metadados ONS de um classificador no catálogo informado (ou fallback). */
export function resolveClassificationMeta(code, catalog = FALLBACK_ONS_CLASSIFICATIONS) {
  const list = Array.isArray(catalog) && catalog.length ? catalog : FALLBACK_ONS_CLASSIFICATIONS;
  const normalized = normalizeOnsClassificationCode(code);
  return list.find((item) => String(item.codigo || '').toUpperCase() === normalized) || null;
}

/**
 * Calcula as horas expurgadas padrão para o classificador ONS dado o total do período:
 * - Expurgo integral (GIS, GRE, GHN, GRB): 100% do período.
 * - Expurgo com franquia (GIM 8.760 h, GMT 360 h, GIC 960 h): até o limite da franquia.
 * - Considerada nas taxas (GUM, GAC, GRH): 0 h.
 */
export function computeDefaultExpurgoHours(code, totalHours, catalog = FALLBACK_ONS_CLASSIFICATIONS) {
  const total = Number(totalHours);
  if (!Number.isFinite(total) || total <= 0) return 0;
  const meta = resolveClassificationMeta(code, catalog);
  if (!meta || meta.impacta_taxas) return 0;
  if (meta.expurgo_integral) return total;
  const franchise = Number(meta.franquia_horas);
  if (Number.isFinite(franchise) && franchise > 0) {
    return Math.min(total, franchise);
  }
  return 0;
}

/** Retorna texto curto e tom visual para a badge translúcida da classificação ONS. */
export function classificationBadgeInfo(code, catalog = FALLBACK_ONS_CLASSIFICATIONS) {
  const clean = String(code || '').trim().toUpperCase();
  if (!clean) return { label: '', tone: 'neutral' };
  const meta = resolveClassificationMeta(clean, catalog);
  if (!meta) return { label: clean, tone: 'neutral' };
  if (meta.expurgo_integral) {
    return { label: `${meta.codigo} · Expurgo`, tone: 'expurgo' };
  }
  if (!meta.impacta_taxas && Number(meta.franquia_horas) > 0) {
    return { label: `${meta.codigo} · Franquia`, tone: 'franquia' };
  }
  return { label: `${meta.codigo} · Taxas`, tone: 'taxa' };
}
