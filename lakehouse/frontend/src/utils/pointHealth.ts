import { AggregationMode, TagCatalogItem, TelemetryPoint } from '../types/industrial';

export type PointHealthCategory = 'GOOD' | 'BAD' | 'STALE' | 'NOT_GOOD';

export const AGGREGATION_MODE_OPTIONS: {
  value: AggregationMode;
  label: string;
  shortLabel: string;
  description: string;
}[] = [
  {
    value: 'AVG',
    label: 'Média (Padrão)',
    shortLabel: 'Média',
    description: 'Média aritmética das amostras válidas no intervalo',
  },
  {
    value: 'MAX',
    label: 'Máxima (MAX)',
    shortLabel: 'Máxima',
    description: 'Valor máximo registrado no intervalo de agregação',
  },
  {
    value: 'MIN',
    label: 'Mínima (MIN)',
    shortLabel: 'Mínima',
    description: 'Valor mínimo registrado no intervalo de agregação',
  },
  {
    value: 'SUM',
    label: 'Soma / Totalização (SUM)',
    shortLabel: 'Soma',
    description: 'Soma acumulada das amostras válidas no intervalo',
  },
  {
    value: 'STDDEV',
    label: 'Desvio Padrão (STDDEV)',
    shortLabel: 'Desvio Padrão',
    description: 'Dispersão estatística (desvio padrão) das amostras no intervalo',
  },
  {
    value: 'LAST',
    label: 'Último Valor (LAST)',
    shortLabel: 'Último',
    description: 'Última leitura válida registrada na janela de agregação',
  },
  {
    value: 'RAW',
    label: 'Bruto / Sem Agregação (RAW)',
    shortLabel: 'Bruto',
    description: 'Exibe todas as amostras brutas sem agrupamento temporal',
  },
];

export const AGGREGATION_MODE_LABELS: Record<AggregationMode, string> = {
  AVG: 'Média',
  MAX: 'Máxima',
  MIN: 'Mínima',
  SUM: 'Soma',
  STDDEV: 'Desv. Padrão',
  LAST: 'Último Valor',
  RAW: 'Bruto (Raw)',
};

export function getOriginPlatform(tag: Pick<TagCatalogItem, 'tag_id' | 'source_system'>): 'PI System' | 'MDM' {
  if (
    tag.source_system === 'MDM' ||
    tag.tag_id.includes('.BACIAS.') ||
    tag.tag_id.includes('.CORP_OP.') ||
    tag.tag_id.includes('.TM.') ||
    tag.tag_id.includes('.SM.') ||
    tag.tag_id.includes('MWH') ||
    tag.tag_id.includes('HORIMETRO')
  ) {
    return 'MDM';
  }
  return 'PI System';
}

export function getTagHealthStatus(tag: TagCatalogItem): {
  status: PointHealthCategory;
  statusLabel: string;
  qualityCode: number;
  ageMinutes: number;
  isDefective: boolean;
} {
  const qCode =
    tag.quality_code !== null && tag.quality_code !== undefined
      ? Number(tag.quality_code)
      : 192;

  const lastTsMs = tag.latest_timestamp ? new Date(tag.latest_timestamp).getTime() : Date.now();
  const ageMinutes = Math.max(0, Math.round((Date.now() - lastTsMs) / 60000));
  const expectedStaleThresholdMin = Math.max(
    15,
    Math.round(((tag.sampling_interval_ms || 1000) * 10) / 60000)
  );

  if (!tag.enabled || Number(tag.pi_scan ?? 1) === 0 || qCode === 0) {
    return {
      status: 'BAD',
      statusLabel: 'Bad (Falha / Off-Scan)',
      qualityCode: qCode === 192 ? 0 : qCode,
      ageMinutes,
      isDefective: true,
    };
  }

  if (qCode === 68 || ageMinutes > expectedStaleThresholdMin) {
    return {
      status: 'STALE',
      statusLabel: 'Stale (Congelado)',
      qualityCode: qCode === 192 ? 68 : qCode,
      ageMinutes,
      isDefective: true,
    };
  }

  if (qCode !== 192 || tag.latest_value === null || tag.latest_value === undefined) {
    return {
      status: 'NOT_GOOD',
      statusLabel: 'Not Good (Incerto)',
      qualityCode: qCode === 192 ? 64 : qCode,
      ageMinutes,
      isDefective: true,
    };
  }

  return {
    status: 'GOOD',
    statusLabel: 'Good (Saudável)',
    qualityCode: 192,
    ageMinutes,
    isDefective: false,
  };
}

export function isTagDefective(tag: TagCatalogItem): boolean {
  return getTagHealthStatus(tag).isDefective;
}

export function computeAggregatedValue(
  values: number[],
  mode: AggregationMode = 'AVG'
): number | null {
  if (!values.length) return null;
  switch (mode) {
    case 'MAX':
      return Math.max(...values);
    case 'MIN':
      return Math.min(...values);
    case 'SUM':
      return Number(values.reduce((acc, v) => acc + v, 0).toFixed(4));
    case 'LAST':
      return values[values.length - 1];
    case 'STDDEV': {
      const mean = values.reduce((acc, v) => acc + v, 0) / values.length;
      const variance = values.reduce((acc, v) => acc + Math.pow(v - mean, 2), 0) / values.length;
      return Number(Math.sqrt(variance).toFixed(4));
    }
    case 'RAW':
    case 'AVG':
    default: {
      const avg = values.reduce((acc, v) => acc + v, 0) / values.length;
      return Number(avg.toFixed(4));
    }
  }
}

/**
 * Agrega uma série temporal respeitando lacunas (valor null ou quality_code !== 192).
 * Amostras com qualidade ruim ou nulas NÃO são interpoladas e mantêm a lacuna no bucket.
 */
export function aggregateSeries(
  points: TelemetryPoint[],
  mode: AggregationMode = 'AVG',
  bucketSize = 3
): TelemetryPoint[] {
  if (!points.length) return [];
  if (mode === 'RAW' || bucketSize <= 1 || points.length <= 12) {
    return points.map((pt) => {
      const isBadQuality = pt.quality_code !== undefined && pt.quality_code !== 192;
      const isMissing = pt.value === null || pt.value === undefined || Number.isNaN(Number(pt.value));
      return {
        event_time_utc: pt.event_time_utc,
        value: isBadQuality || isMissing ? null : Number(pt.value),
        quality_code: pt.quality_code ?? (isMissing ? 0 : 192),
      };
    });
  }

  const result: TelemetryPoint[] = [];
  for (let i = 0; i < points.length; i += bucketSize) {
    const slice = points.slice(i, i + bucketSize);
    if (!slice.length) continue;

    // Se houver ponto com qualidade ruim ou dado ausente na janela, preserva a lacuna para não mascarar falha
    const badOrMissingPoint = slice.find(
      (p) =>
        p.value === null ||
        p.value === undefined ||
        Number.isNaN(Number(p.value)) ||
        (p.quality_code !== undefined && p.quality_code !== 192)
    );

    if (badOrMissingPoint) {
      result.push({
        event_time_utc: badOrMissingPoint.event_time_utc,
        value: null,
        quality_code:
          badOrMissingPoint.quality_code !== undefined && badOrMissingPoint.quality_code !== 192
            ? badOrMissingPoint.quality_code
            : 0,
      });
      continue;
    }

    const validNums = slice.map((p) => Number(p.value));
    const aggVal = computeAggregatedValue(validNums, mode);
    const midPoint = slice[Math.floor(slice.length / 2)];
    result.push({
      event_time_utc: midPoint.event_time_utc,
      value: aggVal,
      quality_code: 192,
    });
  }

  return result;
}

const PT_ACCENT_MAP: Record<string, string> = {
  POTENCIA: 'Potência',
  TENSAO: 'Tensão',
  FREQUENCIA: 'Frequência',
  PRESSAO: 'Pressão',
  POSICAO: 'Posição',
  VAZAO: 'Vazão',
  NIVEL: 'Nível',
  ROTACAO: 'Rotação',
  PROTECAO: 'Proteção',
  REGULACAO: 'Regulação',
  EXCITACAO: 'Excitação',
  OSCILACAO: 'Oscilação',
  OLEO: 'Óleo',
  AGUA: 'Água',
  ELETRICA: 'Elétrica',
  ELETRICO: 'Elétrico',
  HIDRAULICA: 'Hidráulica',
  HIDRAULICO: 'Hidráulico',
  TERMICA: 'Térmica',
  TERMICO: 'Térmico',
  MECANICA: 'Mecânica',
  MECANICO: 'Mecânico',
  ESTATICO: 'Estático',
  ESTATICA: 'Estática',
  AUTOMATICO: 'Automático',
  AUTOMATICA: 'Automática',
  EMERGENCIA: 'Emergência',
  SEQUENCIA: 'Sequência',
  HORARIO: 'Horário',
  HORARIA: 'Horária',
  DIARIO: 'Diário',
  DIARIA: 'Diária',
  MAXIMO: 'Máximo',
  MAXIMA: 'Máxima',
  MINIMO: 'Mínimo',
  MINIMA: 'Mínima',
  MEDIO: 'Médio',
  MEDIA: 'Média',
  UTIL: 'Útil',
  RELE: 'Relé',
  VALVULA: 'Válvula',
  SAIDA: 'Saída',
  ENTRADA: 'Entrada',
  CONDICAO: 'Condição',
  OPERACAO: 'Operação',
  MANUTENCAO: 'Manutenção',
  COMUNICACAO: 'Comunicação',
  INDICE: 'Índice',
  NUMERO: 'Número',
  GENERICO: 'Genérico',
  AFLUENTE: 'Afluente',
  DEFLUENTE: 'Defluente',
  VERTIMENTO: 'Vertimento',
};

const LOWER_PREPOSITIONS = new Set(['de', 'da', 'do', 'das', 'dos', 'e', 'em', 'a', 'o', 'com', 'sem', 'por', 'para', 'no', 'na']);

const PRESERVED_ACRONYMS: Record<string, string> = {
  KV: 'kV',
  MW: 'MW',
  MVAR: 'MVAr',
  MWH: 'MWh',
  HZ: 'Hz',
  RPM: 'RPM',
  UAC: 'UAC',
  MCE: 'MCE',
  MCC: 'MCC',
  RV: 'RV',
  SC: 'SC',
  DJ: 'DJ',
  UPS: 'UPS',
  GPS: 'GPS',
  SNTP: 'SNTP',
  PLC: 'PLC',
  IED: 'IED',
  CC: 'CC',
  CA: 'CA',
  GTW: 'GTW',
  MDM: 'MDM',
  PI: 'PI',
};

function formatPointWord(word: string, isFirst: boolean): string {
  if (!word) return word;
  // Separa pontuação/hífens compostos (ex: RV-LIMITADOR -> RV-Limitador)
  if (word.includes('-') && !/^\d+-\d+$/.test(word)) {
    return word
      .split('-')
      .map((part, idx) => formatPointWord(part, isFirst && idx === 0))
      .join('-');
  }
  const upper = word.toUpperCase();
  if (PRESERVED_ACRONYMS[upper]) return PRESERVED_ACRONYMS[upper];
  if (PT_ACCENT_MAP[upper]) return PT_ACCENT_MAP[upper];
  // Códigos alfanuméricos curtos com dígitos (ex: UG1, TR1, CS7, H0000, 86-3)
  if (/\d/.test(word) && /^[A-Za-z0-9.-]+$/.test(word)) {
    return word.toUpperCase();
  }
  const lower = word.toLowerCase();
  if (!isFirst && LOWER_PREPOSITIONS.has(lower)) return lower;
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

/**
 * Extrai apenas o nome amigável do ponto (último nível da árvore ISA-95),
 * removendo o caminho hierárquico ("JUP › 13.8 kV › UG1 › ...") e o código da tag entre parênteses.
 */
export function formatTreePointName(tag: Pick<TagCatalogItem, 'tag_id' | 'description'>): string {
  const raw = (tag.description || tag.tag_id || '').trim();
  if (!raw) return tag.tag_id;

  // 1. Remove sufixo redundante "(TAG_ID)" gerado pelo padronizador
  let candidate = raw.replace(/\s*\([^)]*\)\s*$/, '').trim();

  // 2. Se houver caminho hierárquico com "›", pega apenas o último segmento
  if (candidate.includes('›')) {
    const segs = candidate.split('›').map((s) => s.trim()).filter(Boolean);
    if (segs.length > 0) {
      candidate = segs[segs.length - 1];
    }
  } else if (candidate.includes('|')) {
    // Formato "NOME | Instr: A/B/NOME"
    const parts = candidate.split('|').map((s) => s.trim());
    const instr = parts.find((p) => p.startsWith('Instr:'));
    if (instr) {
      const segs = instr.replace(/^Instr:\s*/, '').split('/').map((s) => s.trim()).filter(Boolean);
      candidate = segs[segs.length - 1] || parts[0];
    } else {
      candidate = parts[0];
    }
  }

  // 3. Se ainda for um código concatenado com "_" (ex: TAQ_VOLUME UTIL_H0000 ou JUP_13.8 kV_UG1_POTENCIA ATIVA)
  if (!candidate.includes('›') && /^[A-Z0-9]{2,8}_/.test(candidate)) {
    const parts = candidate.split('_').map((s) => s.trim()).filter(Boolean);
    if (parts.length > 1) {
      const last = parts[parts.length - 1];
      // Se o último segmento for apenas um sufixo de hora/código curto (ex: H0000), usa o anterior + sufixo
      candidate = /^H\d{4}$/i.test(last) && parts.length >= 2 ? `${parts[parts.length - 2]} ${last}` : last;
    }
  }

  // 4. Formata em Title Case com acentuação PT-BR
  const words = candidate.replace(/\s+/g, ' ').trim().split(' ');
  const formatted = words.map((w, idx) => formatPointWord(w, idx === 0)).join(' ').trim();
  return formatted || tag.tag_id;
}
