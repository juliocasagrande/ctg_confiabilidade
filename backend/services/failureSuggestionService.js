/**
 * Motor determinístico de sugestão automática para classificação de falhas
 * em `PERF_DESLIG_FORCADO`, combinando comentários do SAGER, origem regulatória
 * e notas SAP (H1/H2) próximas da ocorrência.
 */

function norm(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s/.-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const SYSTEM_RULES = [
  {
    matchCatalog: ['turbina hidraulica', 'turbina'],
    keywords: [
      'plantas aquaticas', 'macrofita', 'mexilhao', 'limpeza de grade', 'grade', 'grades',
      'turbina', 'rotor turbina', 'pa do rotor', 'palheta', 'distribuidor', 'caixa espiral',
      'tubo de succao', 'vedacao do eixo', 'selo mecanico', 'anel de desgaste'
    ],
    label: 'Turbina Hidráulica / Grades'
  },
  {
    matchCatalog: ['rtvx', 'regulador de velocidade digital'],
    keywords: ['rtvx', 'regulador de velocidade digital', 'rv digital', 'governador digital', 'clp rv', 'ihm rv'],
    label: 'RTVX / Regulador de Velocidade Digital'
  },
  {
    matchCatalog: ['regulador de velocidade hidraulico', 'regulador de velocidade'],
    keywords: [
      'regulador de velocidade', 'servomotor', 'oleo regulador', 'bomba de oleo rv',
      'valvula proporcional', 'valvula distribuidora', 'pressao de oleo rv', 'acumulador de pressao'
    ],
    label: 'Regulador de Velocidade Hidráulico/Mecânico'
  },
  {
    matchCatalog: ['regulador de tensao', 'excitacao'],
    keywords: [
      'regulador de tensao', 'excitacao', 'excitatriz', 'avr', 'escova', 'escovas',
      'anel coletor', 'tiristor', 'ponte retificadora', 'campo', 'disjuntor de campo'
    ],
    label: 'Regulador de Tensão / Excitação'
  },
  {
    matchCatalog: ['sistema de mancais', 'mancal'],
    keywords: [
      'mancal', 'mancais', 'escora', 'mancal guia', 'mancal combinado', 'sapata',
      'temperatura mancal', 'lubrificacao mancal', 'trocador de calor mancal', 'oleo mancal'
    ],
    label: 'Sistema de Mancais'
  },
  {
    matchCatalog: ['sistema de protecao', 'protecao'],
    keywords: [
      'protecao', 'rele', 'relé', 'trip', 'atuacao 86', 'funcao 86', 'funcao 87', '87g', '87t',
      '51', '50', '40', '46', '59', '27', '81', 'sobrecorrente', 'diferencial', 'bloqueio 86'
    ],
    label: 'Sistema de Proteção'
  },
  {
    matchCatalog: ['gerador'],
    keywords: [
      'gerador', 'estator', 'enrolamento estator', 'barra estator', 'rotor gerador',
      'polo', 'trocador ar agua', 'resfriamento gerador', 'fogo gerador', 'co2 gerador'
    ],
    label: 'Gerador'
  },
  {
    matchCatalog: ['transformador elevador', 'transformador'],
    keywords: [
      'transformador', 'trafo', 'bucha', 'buchholz', 'comutador', 'oleo isolante',
      'radiador trafo', 'ventilacao trafo', 'para raio', 'para-raio'
    ],
    label: 'Transformador Elevador'
  },
  {
    matchCatalog: ['disjuntor'],
    keywords: ['disjuntor', 'sf6', 'mecanismo disjuntor', 'bobina abertura', 'bobina fechamento', 'seccionadora'],
    label: 'Disjuntor'
  },
  {
    matchCatalog: ['servico auxiliar'],
    keywords: ['servico auxiliar', 'servicos auxiliares', 'retificador', 'bateria', 'banco de baterias', 'qca', 'qcc', 'cc ', '125vcc', '220vca'],
    label: 'Serviço Auxiliar CA/CC'
  },
  {
    matchCatalog: ['automacao painel', 'automacao'],
    keywords: ['automacao', 'clp', 'plc', 'scada', 'sage', 'comunicacao', 'rede', 'ihm', 'painel ucp', 'ucp', 'rtu'],
    label: 'Automação Painel'
  },
  {
    matchCatalog: ['sistema de vedacao e drenagem', 'vedacao', 'drenagem'],
    keywords: ['drenagem', 'esgotamento', 'poco drenagem', 'bomba drenagem', 'inundacao', 'vazamento agua', 'vedacao tampa'],
    label: 'Sistema de Vedação e Drenagem'
  },
  {
    matchCatalog: ['aducao e succao', 'tomada d agua', 'comporta'],
    keywords: ['comporta', 'tomada d agua', 'tomada dagua', 'conduto forcado', 'aducao', 'succao', 'stop log'],
    label: 'Adução e Sucção'
  },
  {
    matchCatalog: ['instrumentacao'],
    keywords: ['sensor', 'transmissor', 'pressostato', 'fluxostato', 'termopar', 'pt100', 'rtd', 'chave nivel', 'sinal falso'],
    label: 'Instrumentação'
  }
];

const ORIGIN_HINTS = {
  GMT: {
    systemTerms: ['turbina hidraulica'],
    equipTerms: ['grades', 'grade'],
    modeTerms: ['obstrucao', 'plantas aquaticas', 'mexilhao'],
    causeTerms: ['plantas aquaticas', 'mexilhao']
  },
  GRB: {
    systemTerms: ['rede basica', 'outros'],
    causeTerms: ['externo', 'sistema eletrico', 'rede basica']
  }
};

const STOPWORDS = new Set([
  'para', 'pelo', 'pela', 'pelos', 'pelas', 'como', 'mais', 'menos', 'entre', 'sobre',
  'apos', 'antes', 'durante', 'sem', 'com', 'por', 'das', 'dos', 'uma', 'uns', 'umas',
  'evento', 'novo', 'incluido', 'parada', 'unidade', 'geradora', 'usina', 'hora', 'horas',
  'data', 'sistema', 'falha', 'defeito', 'equipamento', 'outros', 'manutencao', 'operacao',
  'condicao', 'teste', 'verificacao', 'inspecao', 'limpeza', 'troca', 'ajuste', 'aberto', 'fechado'
]);

function findBestCatalogMatch(catalog, terms, corpus) {
  const valid = (catalog || []).filter((item) => {
    const n = norm(item.name);
    return n && !n.includes('informacao nao disponivel');
  });

  // 1. Direct term hints
  if (terms?.length) {
    for (const term of terms) {
      const nt = norm(term);
      const exact = valid.find((item) => norm(item.name) === nt);
      if (exact) return { item: exact, score: 10 };
      const partial = valid.find((item) => norm(item.name).includes(nt) || nt.includes(norm(item.name)));
      if (partial) return { item: partial, score: 8 };
    }
  }

  // 2. Token overlap with corpus
  if (!corpus) return null;
  let best = null;
  for (const item of valid) {
    const n = norm(item.name);
    if (n.length >= 5 && corpus.includes(n)) {
      const score = 6 + Math.min(4, n.length / 6);
      if (!best || score > best.score) best = { item, score };
      continue;
    }
    const tokens = n.split(/[\s/.-]+/).filter((t) => t.length >= 4 && !STOPWORDS.has(t));
    if (!tokens.length) continue;
    let hits = 0;
    for (const t of tokens) {
      if (corpus.includes(t)) hits += 1;
    }
    const minHits = tokens.length >= 2 ? 2 : 1;
    if (hits >= minHits) {
      const score = (hits / tokens.length) * 5 + hits * 0.6;
      if (score >= 3.2 && (!best || score > best.score)) {
        best = { item, score };
      }
    }
  }
  return best;
}

/**
 * Gera uma sugestão estruturada de classificação a partir dos textos disponíveis.
 */
function suggestFailureClassification({ sagerComments = '', occurrence = '', origin = '', sapNotes = [], catalogs = {} }) {
  const sapText = (sapNotes || []).map((n) => `${n.description || ''} ${n.object || ''}`).join(' ');
  const corpus = norm(`${sagerComments} ${occurrence} ${sapText}`);
  const originCode = String(origin || '').trim().toUpperCase();
  const reasons = [];

  let systemMatch = null;
  let equipMatch = null;
  let modeMatch = null;
  let causeMatch = null;

  // 1. Regras por origem regulatória (ex.: GMT = Mexilhão Dourado / Plantas Aquáticas)
  const originHint = ORIGIN_HINTS[originCode];
  if (originHint) {
    systemMatch = findBestCatalogMatch(catalogs.systems, originHint.systemTerms, null);
    equipMatch = findBestCatalogMatch(catalogs.equipment, originHint.equipTerms, null);
    modeMatch = findBestCatalogMatch(catalogs.failureModes, originHint.modeTerms, null);
    causeMatch = findBestCatalogMatch(catalogs.causes, originHint.causeTerms, null);
    if (systemMatch || causeMatch) {
      reasons.push(`Origem SAGER "${originCode}"`);
    }
  }

  // 2. Regras por palavras-chave nos comentários SAGER + notas SAP
  if (!systemMatch && corpus) {
    let bestRule = null;
    for (const rule of SYSTEM_RULES) {
      const matched = rule.keywords.filter((kw) => corpus.includes(norm(kw)));
      if (matched.length > 0 && (!bestRule || matched.length > bestRule.matched.length)) {
        bestRule = { rule, matched };
      }
    }
    if (bestRule) {
      const found = findBestCatalogMatch(catalogs.systems, bestRule.rule.matchCatalog, null);
      if (found) {
        systemMatch = found;
        reasons.push(`Termos detectados: ${bestRule.matched.slice(0, 3).join(', ')}`);
      }
    }
  }

  // 3. Matching direto por tokens nos catálogos do banco
  if (!systemMatch) systemMatch = findBestCatalogMatch(catalogs.systems, null, corpus);
  if (!equipMatch) equipMatch = findBestCatalogMatch(catalogs.equipment, null, corpus);
  if (!modeMatch) modeMatch = findBestCatalogMatch(catalogs.failureModes, null, corpus);
  if (!causeMatch) causeMatch = findBestCatalogMatch(catalogs.causes, null, corpus);

  if (!reasons.length && (systemMatch || equipMatch || modeMatch || causeMatch)) {
    reasons.push('Correspondência textual com comentários SAGER / notas SAP');
  }

  const hitsCount = [systemMatch, equipMatch, modeMatch, causeMatch].filter(Boolean).length;
  if (hitsCount === 0) {
    return null;
  }

  const maxScore = Math.max(
    systemMatch?.score || 0,
    equipMatch?.score || 0,
    modeMatch?.score || 0,
    causeMatch?.score || 0
  );
  const confidence = maxScore >= 8 || hitsCount >= 3 ? 'alta' : maxScore >= 5 || hitsCount >= 2 ? 'média' : 'baixa';

  return {
    systemId: systemMatch?.item?.id ?? null,
    systemName: systemMatch?.item?.name ?? null,
    equipmentId: equipMatch?.item?.id ?? null,
    equipmentName: equipMatch?.item?.name ?? null,
    failureModeId: modeMatch?.item?.id ?? null,
    failureModeName: modeMatch?.item?.name ?? null,
    rootCauseTypeId: causeMatch?.item?.id ?? null,
    rootCauseTypeName: causeMatch?.item?.name ?? null,
    confidence,
    reasons
  };
}

module.exports = { suggestFailureClassification };
