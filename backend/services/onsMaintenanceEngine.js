/**
 * Motor oficial de classificadores ONS (RO-AO.BR.04 Rev. 47), avaliação de expurgos,
 * rateio cronológico dia-a-dia de manutenções programadas e auditoria de franquias (GIM / GMT).
 *
 * Portado de disponibilidade_ctg/scripts/app/manutencoes.py e adaptado para consumir
 * diretamente as consultas SQL Server (dbo.vPLAN_MANUTENCAO_UGS / PLAN_MANUTENCAO*).
 */

const { resolveCtgOnsMeta, CTG_BY_CEG } = require('./onsCatalog');
const { normalizePartialSchedule } = require('./partialSchedule');

const CLASSIFICADORES_ONS = Object.freeze([
  {
    codigo: 'GUM',
    nome: 'Responsabilidade da Usina / Gerador',
    grupo_ons: '7.1.3.1',
    grupo_label: '7.1.3.1 · Considerada (impacta TEIFa/TEIP)',
    impacta_taxas: true,
    expurgo_integral: false,
    destino_parametro: 'HDP / HDF',
    destino_expurgo: '',
    franquia_tipo: null,
    franquia_horas: null,
    aplica_uhe: true,
    descricao: 'Indisponibilidades de responsabilidade do empreendimento de geração: turbina, gerador, transformador elevador, tomada d\'água, serviços auxiliares, proteção/controle, desligamento para intervenção em outra UG (CSEG), piracema/erosão e testes de interesse do agente.',
    regra_excedente: 'Recebe todos os excedentes de franquia de GIM, GMT e GIC.'
  },
  {
    codigo: 'GAC',
    nome: 'Ativos de Conexão do Gerador',
    grupo_ons: '7.1.3.1',
    grupo_label: '7.1.3.1 · Considerada (impacta TEIFa/TEIP)',
    impacta_taxas: true,
    expurgo_integral: false,
    destino_parametro: 'HDP / HDF',
    destino_expurgo: '',
    franquia_tipo: null,
    franquia_horas: null,
    aplica_uhe: true,
    descricao: 'Restrição elétrica imposta por ativos de conexão de propriedade do empreendimento de geração.',
    regra_excedente: 'Impacta integralmente TEIFa e TEIP.'
  },
  {
    codigo: 'GRH',
    nome: 'Perda de Carga + Restrição Hídrica',
    grupo_ons: '7.1.3.1',
    grupo_label: '7.1.3.1 · Considerada (impacta TEIFa/TEIP)',
    impacta_taxas: true,
    expurgo_integral: false,
    destino_parametro: 'HEDP / HEDF',
    destino_expurgo: '',
    franquia_tipo: null,
    franquia_horas: null,
    aplica_uhe: true,
    descricao: 'UG em operação com restrições decorrentes de perda de carga hidráulica concomitantemente com restrição hídrica por queda útil (Despacho ANEEL nº 3.630/2019).',
    regra_excedente: 'Impacta TEIFa/TEIP como restrição parcial equivalente.'
  },
  {
    codigo: 'GCB',
    nome: 'Falta de Combustível (Taxas + Penalidade)',
    grupo_ons: '7.1.3.1',
    grupo_label: '7.1.3.1 · Considerada (impacta TEIFa/TEIP)',
    impacta_taxas: true,
    expurgo_integral: false,
    destino_parametro: 'HDP / HDF',
    destino_expurgo: '',
    franquia_tipo: null,
    franquia_horas: null,
    aplica_uhe: false,
    descricao: 'Restrições em termelétricas associadas ao fornecimento de combustível consideradas nas taxas e na penalidade.',
    regra_excedente: 'Aplicável apenas a UTEs.'
  },
  {
    codigo: 'GCC',
    nome: 'Falta de Combustível (Taxas, s/ Penalidade)',
    grupo_ons: '7.1.3.1',
    grupo_label: '7.1.3.1 · Considerada (impacta TEIFa/TEIP)',
    impacta_taxas: true,
    expurgo_integral: false,
    destino_parametro: 'HDP / HDF',
    destino_expurgo: '',
    franquia_tipo: null,
    franquia_horas: null,
    aplica_uhe: false,
    descricao: 'Restrições em termelétricas por combustível consideradas nas taxas, mas desconsideradas na penalidade por falta de combustível.',
    regra_excedente: 'Aplicável apenas a UTEs.'
  },
  {
    codigo: 'GIS',
    nome: 'Determinação ONS/ANEEL, Aproveitamento ou Prev. Mexilhão',
    grupo_ons: '7.1.3.2',
    grupo_label: '7.1.3.2 · Expurgada (entra em HRD)',
    impacta_taxas: false,
    expurgo_integral: true,
    destino_parametro: 'HRD',
    destino_expurgo: 'HRD',
    franquia_tipo: null,
    franquia_horas: null,
    aplica_uhe: true,
    descricao: 'Indisponibilidade de responsabilidade do gerador desconsiderada nas taxas: instalação de SMF/sistemas por determinação do ONS/CCEE/ANEEL, ensaios de autorrestabelecimento (Black Start), desligamentos em aproveitamento a intervenções na transmissão/distribuição e medidas preventivas contra mexilhão dourado e plantas aquáticas (antiga sigla GMP).',
    regra_excedente: 'Expurgo integral (100%) quando enquadrada e aprovada pelo ONS; entra em HRD.'
  },
  {
    codigo: 'GIM',
    nome: 'Modernização, Reforma ou Melhoria (SIN)',
    grupo_ons: '7.1.3.2',
    grupo_label: '7.1.3.2 · Expurgada até franquia (HRD -> GUM)',
    impacta_taxas: false,
    expurgo_integral: false,
    destino_parametro: 'HRD (exced. HDP)',
    destino_expurgo: 'HRD',
    franquia_tipo: 'POR_UG',
    franquia_horas: 8760.0,
    aplica_uhe: true,
    descricao: 'Intervenções de modernização, reforma ou melhoria com ganhos operativos ao SIN, após 120 meses (10 anos) de operação comercial. Consumo cronológico contínuo (item 5.2.4, sem fracionamento interno).',
    regra_excedente: 'Franquia de 12 meses (~8.760 h) por UG durante a outorga/renovação; excedente vira GUM (HDP).'
  },
  {
    codigo: 'GMT',
    nome: 'Limpeza Mexilhão Dourado / Plantas Aquáticas',
    grupo_ons: '7.1.3.2',
    grupo_label: '7.1.3.2 · Expurgada até franquia (HRD -> GUM)',
    impacta_taxas: false,
    expurgo_integral: false,
    destino_parametro: 'HRD (exced. HDP)',
    destino_expurgo: 'HRD',
    franquia_tipo: 'POR_USINA_UG',
    franquia_horas: 360.0,
    aplica_uhe: true,
    descricao: 'Indisponibilidades em UHEs para limpeza e remoção de mexilhão dourado e/ou plantas aquáticas (sem eliminação definitiva do problema).',
    regra_excedente: 'Franquia acumulada na usina equivalente a 360 h por UG (360 × N_UGs); excedente vira GUM (HDP).'
  },
  {
    codigo: 'GIC',
    nome: 'Início de Operação Comercial (UG Nova)',
    grupo_ons: '7.1.3.2',
    grupo_label: '7.1.3.2 · Expurgada até franquia (HRD -> GUM)',
    impacta_taxas: false,
    expurgo_integral: false,
    destino_parametro: 'HRD (exced. HDP)',
    destino_expurgo: 'HRD',
    franquia_tipo: 'POR_UG',
    franquia_horas: 960.0,
    aplica_uhe: true,
    descricao: 'Ocorrências ou intervenções relativas ao início de operação comercial de unidade geradora nova.',
    regra_excedente: 'Franquia de 960 h nos primeiros 24 meses de operação comercial; excedente vira GUM.'
  },
  {
    codigo: 'GCI',
    nome: 'Falta de Combustível c/ Substituição (GSUB)',
    grupo_ons: '7.1.3.2',
    grupo_label: '7.1.3.2 · Expurgada (entra em HDCE)',
    impacta_taxas: false,
    expurgo_integral: true,
    destino_parametro: 'HDCE',
    destino_expurgo: 'HDCE',
    franquia_tipo: null,
    franquia_horas: null,
    aplica_uhe: false,
    descricao: 'Restrição de combustível em UTE despachada por ordem de mérito com substituição plena por outra usina (GSUB).',
    regra_excedente: 'Aplicável apenas a UTEs; entra em HDCE.'
  },
  {
    codigo: 'GRE',
    nome: 'Hidráulica – Energética (Redução de Queda Útil)',
    grupo_ons: '7.1.3.3',
    grupo_label: '7.1.3.3 · Externa / Expurgada (entra em HDCE)',
    impacta_taxas: false,
    expurgo_integral: true,
    destino_parametro: 'HDCE',
    destino_expurgo: 'HDCE',
    franquia_tipo: null,
    franquia_horas: null,
    aplica_uhe: true,
    descricao: 'Restrição de potência por redução de queda útil (níveis de montante/jusante) ou UG desligada por insuficiência de queda útil (DCO-RFO-GRE-0), registrada por unidade geradora.',
    regra_excedente: '100% expurgada (causa externa hidráulica-energética); não penaliza TEIFa nem TEIP.'
  },
  {
    codigo: 'GHN',
    nome: 'Hidráulica – Navegação, Irrigação e Cheias',
    grupo_ons: '7.1.3.3',
    grupo_label: '7.1.3.3 · Externa / Expurgada (entra em HDCE)',
    impacta_taxas: false,
    expurgo_integral: true,
    destino_parametro: 'HDCE',
    destino_expurgo: 'HDCE',
    franquia_tipo: null,
    franquia_horas: null,
    aplica_uhe: true,
    descricao: 'Restrição devido à navegação, turismo, irrigação/captações, controle de cheias e inundações, vazamento de poluentes por terceiros ou captura/salvamento de animais.',
    regra_excedente: '100% expurgada (causa externa); entra em HDCE.'
  },
  {
    codigo: 'GRB',
    nome: 'Elétrica – Rede Básica / Distribuição',
    grupo_ons: '7.1.3.3',
    grupo_label: '7.1.3.3 · Externa / Expurgada (entra em HDCE)',
    impacta_taxas: false,
    expurgo_integral: true,
    destino_parametro: 'HDCE',
    destino_expurgo: 'HDCE',
    franquia_tipo: null,
    franquia_horas: null,
    aplica_uhe: true,
    descricao: 'Restrição elétrica imposta pela Rede Básica, sistema de distribuição ou outras causas externas ao gerador.',
    regra_excedente: '100% expurgada (causa externa); entra em HDCE.'
  }
]);

const MAPA_CLASSIFICADORES_ONS = new Map(CLASSIFICADORES_ONS.map((c) => [c.codigo, c]));
const ALIASES_CLASSIFICADOR = Object.freeze({ GMP: 'GIS' });
const CLASSIFICADORES_EXPURGO_INTEGRAL = new Set(CLASSIFICADORES_ONS.filter((c) => c.expurgo_integral).map((c) => c.codigo));
const CLASSIFICADORES_DESTINO_HDCE = new Set(CLASSIFICADORES_ONS.filter((c) => c.destino_expurgo === 'HDCE').map((c) => c.codigo));
const CLASSIFICADORES_CONSIDERADOS = new Set(CLASSIFICADORES_ONS.filter((c) => c.impacta_taxas).map((c) => c.codigo));

const LIMITE_FRANQUIA_GIM_HORAS = 8760.0;
const TOLERANCIA_BISSEXTO_HORAS = 24.0;
const LIMITE_FRANQUIA_GMT_HORAS_UG = 360.0;

function roundN(value, digits = 4) {
  const factor = 10 ** digits;
  return Math.round((Number(value) + Number.EPSILON) * factor) / factor;
}

function classificarOrigemOns(codigo) {
  const sigla = String(codigo || '').trim().toUpperCase();
  const oficial = ALIASES_CLASSIFICADOR[sigla] || sigla;
  const info = MAPA_CLASSIFICADORES_ONS.get(oficial);
  if (info) return info;
  return {
    codigo: sigla || 'SEM_CLASS',
    nome: 'Não classificado (tratado como GUM por conservadorismo)',
    grupo_ons: 'NAO_CLASSIFICADA',
    grupo_label: 'Não classificado (conservador → HDP)',
    impacta_taxas: true,
    expurgo_integral: false,
    destino_parametro: 'HDP',
    destino_expurgo: '',
    franquia_tipo: null,
    franquia_horas: null,
    aplica_uhe: true,
    descricao: 'Evento sem classificador ONS preenchido; tratado como indisponibilidade programada (HDP).',
    regra_excedente: 'Recomenda-se preencher o classificador oficial ONS.'
  };
}

function destinoExpurgoPorClassificador(codigo) {
  const sigla = String(codigo || '').trim().toUpperCase();
  const oficial = ALIASES_CLASSIFICADOR[sigla] || sigla;
  return CLASSIFICADORES_DESTINO_HDCE.has(oficial) ? 'HDCE' : 'HRD';
}

function avaliarExpurgoEvento(classificador, horasBrutas, expurgoInformado, ativaBase = true) {
  const sigla = String(classificador || '').trim().toUpperCase();
  const oficial = ALIASES_CLASSIFICADOR[sigla] || sigla;
  const info = classificarOrigemOns(oficial);
  const bruto = Number(horasBrutas) || 0;

  if (!ativaBase || bruto <= 0) {
    return {
      expurgo_horas: 0,
      indisponibilidade_horas: 0,
      expurgo_origem: 'INATIVO',
      grupo_ons: info.grupo_ons,
      destino_expurgo: '',
      destino_ons: 'INATIVO'
    };
  }

  const expInf = Math.max(0, Number(expurgoInformado) || 0);
  let expEfetivo = 0;
  let origem = 'NENHUM';

  if (expInf > 0) {
    expEfetivo = Math.min(bruto, expInf);
    origem = CLASSIFICADORES_CONSIDERADOS.has(oficial) || !oficial ? 'PLANILHA_MISTA' : 'PLANILHA';
  } else if (CLASSIFICADORES_EXPURGO_INTEGRAL.has(oficial)) {
    expEfetivo = bruto;
    origem = 'CLASSIFICADOR_ONS';
  }

  let indisp = Math.max(0, bruto - expEfetivo);
  if (indisp < 1e-6) indisp = 0;
  const destExp = expEfetivo > 0 ? destinoExpurgoPorClassificador(oficial) : '';
  const destOns = expEfetivo <= 1e-6
    ? 'HDP'
    : indisp <= 1e-6
      ? destExp
      : `${destExp} + HDP`;

  return {
    expurgo_horas: roundN(expEfetivo, 6),
    indisponibilidade_horas: roundN(indisp, 6),
    expurgo_origem: origem,
    grupo_ons: info.grupo_ons,
    destino_expurgo: destExp,
    destino_ons: destOns
  };
}

function parseIsoDate(value) {
  if (!value) return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    return value.toISOString().slice(0, 10);
  }
  const match = String(value).trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : null;
}

/**
 * Faz o parse de data/hora em UTC preservando precisão de hora/minuto/segundo
 * quando presente no valor vindo do SQL Server ou de strings ISO.
 */
function parseIsoDateTime(value) {
  if (!value) return null;
  if (value instanceof Date) {
    const ms = value.getTime();
    if (Number.isNaN(ms)) return null;
    const iso = value.toISOString();
    const hasNonMidnight = (ms % 86400000) !== 0;
    return { dateStr: iso.slice(0, 10), isoTs: iso, ms, hasNonMidnight };
  }
  const text = String(value).trim();
  const match = text.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T\s](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(?:Z)?)?/);
  if (!match) return null;
  const [, y, m, d, hh, mm, ss, msStr] = match;
  const dateStr = `${y}-${m}-${d}`;
  const hasTimePart = hh !== undefined && mm !== undefined;
  const hour = hasTimePart ? Number(hh) : 0;
  const min = hasTimePart ? Number(mm) : 0;
  const sec = ss !== undefined ? Number(ss) : 0;
  const msec = msStr !== undefined ? Number(msStr.padEnd(3, '0')) : 0;
  const ms = Date.UTC(Number(y), Number(m) - 1, Number(d), hour, min, sec, msec);
  if (Number.isNaN(ms)) return null;
  const hasNonMidnight = hasTimePart && (hour !== 0 || min !== 0 || sec !== 0 || msec !== 0);
  return { dateStr, isoTs: new Date(ms).toISOString(), ms, hasNonMidnight };
}

/**
 * Gera fatias diárias [{ diaIso, startH, endH, hours }] respeitando os horários exatos
 * [INICIO, TERMINO) quando presentes; caso contrário, mantém o rateio por dias inclusivos.
 */
function buildEventDaySlices(ev, brutoEv) {
  const iniInfo = parseIsoDateTime(ev.data_inicio_ts || ev.data_inicio);
  const fimInfo = parseIsoDateTime(ev.data_fim_ts || ev.data_fim);
  if (!iniInfo || !fimInfo) return [];

  const hasExactTime = (iniInfo.hasNonMidnight || fimInfo.hasNonMidnight) && fimInfo.ms > iniInfo.ms;
  if (hasExactTime) {
    const exactTotalHours = (fimInfo.ms - iniInfo.ms) / 3600000;
    const ratio = exactTotalHours > 0 && Math.abs(brutoEv - exactTotalHours) > 1e-4
      ? Math.min(1, brutoEv / exactTotalHours)
      : 1;
    const slices = [];
    let dayStart = Date.UTC(
      Number(iniInfo.dateStr.slice(0, 4)),
      Number(iniInfo.dateStr.slice(5, 7)) - 1,
      Number(iniInfo.dateStr.slice(8, 10))
    );
    while (dayStart < fimInfo.ms) {
      const dayEnd = dayStart + 86400000;
      const s = Math.max(iniInfo.ms, dayStart);
      const e = Math.min(fimInfo.ms, dayEnd);
      if (e > s) {
        const rawHours = (e - s) / 3600000;
        const hours = Math.min(24.0, rawHours * ratio);
        const startH = (s - dayStart) / 3600000;
        const endH = Math.min(24.0, startH + hours);
        if (endH - startH > 1e-9) {
          slices.push({
            diaIso: new Date(dayStart).toISOString().slice(0, 10),
            startH,
            endH,
            hours: endH - startH
          });
        }
      }
      dayStart = dayEnd;
    }
    return slices;
  }

  const dIni = Date.parse(`${iniInfo.dateStr}T00:00:00Z`);
  const dFim = Date.parse(`${fimInfo.dateStr}T00:00:00Z`);
  let dur = Math.round((dFim - dIni) / 86400000) + 1;
  if (dur <= 0) return [];

  // No SQL Server, duracoes fracionarias (ex.: 1,5 dia ou 41,875 dias) podem ter TERMINO
  // truncado para floor(INICIO + DIAS - 1). Expande para ceil(brutoEv / 24) dias para nao
  // perder horas pelo teto de 24 h/dia, preservando paridade com a planilha plurianual.
  const minDiasNecessarios = Math.ceil(brutoEv / 24.0 - 1e-9);
  if (minDiasNecessarios > dur) {
    dur = minDiasNecessarios;
  }

  const taxaDia = Math.min(24.0, brutoEv / dur);
  const slices = new Array(dur);
  for (let i = 0; i < dur; i += 1) {
    const dt = new Date(dIni + i * 86400000);
    slices[i] = {
      diaIso: dt.toISOString().slice(0, 10),
      startH: 0,
      endH: taxaDia,
      hours: taxaDia
    };
  }
  return slices;
}

/**
 * Resolve intervalos [startH, endH, prio] em um dia [0, 24h] com precedência
 * HDCE (3) > HRD (2) > HDP (1), preservando eventos adjacentes sem perda de horas.
 */
function resolveDayPriorityIntervals(intervals, onHours) {
  if (!intervals || !intervals.length) {
    return { hdceD: 0, hrdD: 0, hdpD: 0, expD: 0, bloqD: 0 };
  }
  if (intervals.length === 1) {
    const [s, e, prio, event] = intervals[0];
    const len = Math.max(0, Math.min(24.0, e) - Math.max(0, s));
    const hdceD = prio === 3 ? len : 0;
    const hrdD = prio === 2 ? len : 0;
    const hdpD = prio === 1 ? len : 0;
    if (len > 0) onHours?.(event, prio, len);
    return { hdceD, hrdD, hdpD, expD: hdceD + hrdD, bloqD: len };
  }

  const pts = [];
  for (let i = 0; i < intervals.length; i += 1) {
    const s = Math.max(0, Math.min(24.0, intervals[i][0]));
    const e = Math.max(0, Math.min(24.0, intervals[i][1]));
    if (e - s > 1e-9) {
      pts.push(s, e);
    }
  }
  if (pts.length < 2) {
    return { hdceD: 0, hrdD: 0, hdpD: 0, expD: 0, bloqD: 0 };
  }
  pts.sort((a, b) => a - b);

  let hdceD = 0;
  let hrdD = 0;
  let hdpD = 0;
  for (let i = 0; i < pts.length - 1; i += 1) {
    const a = pts[i];
    const b = pts[i + 1];
    const len = b - a;
    if (len <= 1e-9) continue;
    const mid = (a + b) * 0.5;
    let bestPrio = 0;
    let winner;
    for (let j = 0; j < intervals.length; j += 1) {
      const iv = intervals[j];
      if (iv[0] <= mid && iv[1] >= mid && iv[2] > bestPrio) {
        bestPrio = iv[2];
        winner = iv[3];
        if (bestPrio === 3) break;
      }
    }
    if (bestPrio === 3) hdceD += len;
    else if (bestPrio === 2) hrdD += len;
    else if (bestPrio === 1) hdpD += len;
    if (bestPrio) onHours?.(winner, bestPrio, len);
  }
  const expD = hdceD + hrdD;
  return { hdceD, hrdD, hdpD, expD, bloqD: expD + hdpD };
}

function isYes(value) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  return ['sim', 's', 'true', '1', 'yes'].includes(String(value || '').trim().toLowerCase());
}

function extractUgNumber(ugLabel) {
  const text = String(ugLabel || '').trim();
  if (/^UGA/i.test(text)) return null;
  const match = text.match(/^UG[-\s]*0*(\d+)$/i) || text.match(/^0*(\d+)$/);
  return match ? Number(match[1]) : null;
}

/** Normaliza uma linha vinda de dbo.vPLAN_MANUTENCAO_UGS para o formato ONS. */
function normalizarEventoSql(row) {
  const meta = resolveCtgOnsMeta({
    sigla: row.UHE_SIGLA || row.SIGLA || row.UHE,
    shortName: row.UHE,
    name: row.UHE
  });
  const inicioInfo = parseIsoDateTime(row.INICIO);
  const fimInfo = parseIsoDateTime(row.TERMINO);
  const dataInicio = inicioInfo ? inicioInfo.dateStr : null;
  const dataFim = fimInfo ? fimInfo.dateStr : null;
  const hasExactTime = Boolean(inicioInfo && fimInfo && (inicioInfo.hasNonMidnight || fimInfo.hasNonMidnight) && fimInfo.ms > inicioInfo.ms);
  const dataInicioTs = hasExactTime ? inicioInfo.isoTs : null;
  const dataFimTs = hasExactTime ? fimInfo.isoTs : null;
  const statusRaw = String(row.STATUS || '').trim();
  const cancelado = /^cancelad/i.test(statusRaw);
  const entraPlano = row.PLANO === undefined ? true : isYes(row.PLANO);
  const retornoDiario = isYes(row.RETORNO_DIARIO);
  const ugStr = String(row.UG || '').trim();
  const ugPrincipalRaw = row['UG PRINCIPAL'] ?? row.ugPrincipal ?? row.UG_PRINCIPAL ?? row.PRINCIPAL;
  const ugPrincipal = ugPrincipalRaw === undefined || ugPrincipalRaw === null || ugPrincipalRaw === ''
    ? !/^UGA/i.test(ugStr)
    : isYes(ugPrincipalRaw);
  const numeroUg = ugPrincipal
    ? (row.NUMERO_UG != null ? Number(row.NUMERO_UG) : extractUgNumber(ugStr))
    : null;

  const hasExplicitDuration = row.DURACAO_DIAS !== null && row.DURACAO_DIAS !== undefined && row.DURACAO_DIAS !== '';
  let duracaoDias = hasExplicitDuration ? Number(row.DURACAO_DIAS) : NaN;
  if (!Number.isFinite(duracaoDias) || duracaoDias < 0) {
    if (hasExactTime) {
      duracaoDias = (fimInfo.ms - inicioInfo.ms) / 86400000;
    } else if (dataInicio && dataFim) {
      const d1 = Date.parse(`${dataInicio}T00:00:00Z`);
      const d2 = Date.parse(`${dataFim}T00:00:00Z`);
      duracaoDias = d2 >= d1 ? Math.round((d2 - d1) / 86400000) + 1 : 0;
    } else {
      duracaoDias = 0;
    }
  }

  const ativaBase = !cancelado && ugPrincipal && entraPlano && duracaoDias > 0 && Boolean(dataInicio && dataFim);
  const taxaDia = retornoDiario ? 12.0 : 24.0;
  const horasBrutas = ativaBase ? roundN(duracaoDias * taxaDia, 6) : 0;
  const classificador = String(row.CLASSIFICACAO || '').trim().toUpperCase();
  const expurgoInformado = Math.max(0, Number(row.EXPURGO_HORAS) || 0);
  const regra = avaliarExpurgoEvento(classificador, horasBrutas, expurgoInformado, ativaBase);

  const noEscopoOns = Boolean(meta && ugPrincipal && numeroUg !== null && numeroUg >= 1 && numeroUg <= meta.quantidade_ugs_escopo);
  const ativaNoPlano = ativaBase && numeroUg !== null && horasBrutas > 0;
  const ativaParaCalculo = ativaNoPlano && regra.indisponibilidade_horas > 0;
  const tipoManut = String(row.TIPO || 'OUTROS').trim().toUpperCase() || 'OUTROS';
  const campoImpacto = ['HDF', 'HEDP', 'HEDF'].includes(tipoManut) ? tipoManut : 'HDP';
  const destinoOns = campoImpacto === 'HDP'
    ? regra.destino_ons
    : (!ativaBase || horasBrutas <= 0)
      ? 'INATIVO'
      : regra.expurgo_horas <= 1e-6
        ? campoImpacto
        : regra.indisponibilidade_horas <= 1e-6
          ? regra.destino_expurgo
          : `${regra.destino_expurgo} + ${campoImpacto}`;
  const descricaoCompleta = String(row.DESCRICAO_COMPLETA || row.DESCRICAO || '').trim();

  return {
    id_evento: Number(row.PLAN_ID ?? row.id ?? 0),
    uhe_id: Number(row.UHE_ID ?? row.plantId ?? 0),
    ug_id: Number(row.UG_ID ?? row.unitId ?? 0),
    polo: String(row.POLO || row.POLO_NOME || meta?.polo || '').trim(),
    sigla_uhe: String(row.UHE_SIGLA || meta?.sigla || row.UHE || '').trim().toUpperCase(),
    cod_ceg: meta?.cod_ceg || null,
    usina: meta?.usina || String(row.UHE || '').trim(),
    ug_principal: ugPrincipal,
    no_escopo_ons: noEscopoOns,
    ug_str: ugStr || (numeroUg != null ? `UG${String(numeroUg).padStart(2, '0')}` : ''),
    numero_ug: numeroUg,
    descricao_breve: String(row.DESCRICAO || descricaoCompleta.slice(0, 48)).trim(),
    descricao_completa: descricaoCompleta,
    classificador,
    grupo_ons: regra.grupo_ons,
    destino_expurgo: regra.destino_expurgo,
    destino_ons: destinoOns,
    campo_impacto: campoImpacto,
    tipo_manut: tipoManut,
    legenda_grafico: String(row.LEGENDA_GRAFICO ?? row.legend ?? '').trim(),
    horas_brutas: horasBrutas,
    expurgo_planilha_horas: roundN(expurgoInformado, 6),
    expurgo_horas: regra.expurgo_horas,
    expurgo_origem: regra.expurgo_origem,
    retorno_diario: retornoDiario,
    partial_schedule: normalizePartialSchedule(row.JORNADA_PARCIAL_JSON),
    baseline: isYes(row.BASELINE),
    entra_plano: entraPlano,
    status: cancelado ? 'Cancelado' : 'Ativo',
    estagio: statusRaw || 'Planejado',
    data_inicio: dataInicio,
    data_fim: dataFim,
    data_inicio_ts: dataInicioTs,
    data_fim_ts: dataFimTs,
    ano_inicio: dataInicio ? Number(dataInicio.slice(0, 4)) : null,
    mes_inicio: dataInicio ? Number(dataInicio.slice(5, 7)) : null,
    duracao_dias: duracaoDias,
    indisponibilidade_horas: regra.indisponibilidade_horas,
    ativa_no_plano: ativaNoPlano,
    ativa_para_calculo: ativaParaCalculo,
    observacao: String(row.OBSERVACAO || '').trim()
  };
}

/**
 * Rateia eventos dia-a-dia por UG/mês com consumo cronológico de expurgo (Item 5.2.4)
 * e precedência em sobreposições (Item 5.2.7: HDCE > HRD > HDP, teto 24h/dia).
 * onHours recebe apenas as horas aceitas, com o evento responsável por cada parcela.
 */
function agregarManutencoesMensal(eventos, { onHours } = {}) {
  const dayIntervals = new Map();
  const extraPorMes = new Map();
  const mesEventos = new Map();

  for (const ev of (eventos || [])) {
    const ativaPlano = ev.ativa_no_plano !== undefined ? Boolean(ev.ativa_no_plano) : Boolean(ev.ativa_para_calculo);
    if (!ativaPlano) continue;

    const indispEv = Math.max(0, Number(ev.indisponibilidade_horas) || 0);
    const expEv = Math.max(0, Number(ev.expurgo_horas) || 0);
    const brutoRaw = ev.horas_brutas !== undefined && ev.horas_brutas !== null
      ? Number(ev.horas_brutas)
      : indispEv + expEv;
    const brutoEv = Math.max(0, brutoRaw);
    if (brutoEv <= 0) continue;

    const slices = buildEventDaySlices(ev, brutoEv);
    if (!slices.length) continue;

    let expRestante = Math.min(brutoEv, expEv);
    const destExp = ev.destino_expurgo || destinoExpurgoPorClassificador(ev.classificador);
    const expPrio = destExp === 'HDCE' ? 3 : 2;
    const tipoUp = String(ev.campo_impacto || ev.tipo_manut || '').trim().toUpperCase();
    const campoImpacto = ['HDF', 'HEDP', 'HEDF'].includes(tipoUp) ? tipoUp : 'HDP';
    const plantKey = ev.cod_ceg || `UHE:${ev.uhe_id || ev.usina}`;
    const mesesVistos = new Set();

    for (let i = 0; i < slices.length; i += 1) {
      const { diaIso, startH, hours } = slices[i];
      const mesIso = `${diaIso.slice(0, 7)}-01`;
      const expD = Math.min(hours, expRestante);
      const indD = Math.max(0, hours - expD);
      expRestante = Math.max(0, expRestante - expD);
      const chaveMes = `${plantKey}|${ev.usina}|${ev.numero_ug}|${mesIso}`;

      if (campoImpacto === 'HDP') {
        const chaveDia = `${plantKey}|${ev.usina}|${ev.numero_ug}|${diaIso}`;
        let list = dayIntervals.get(chaveDia);
        if (!list) {
          list = [];
          dayIntervals.set(chaveDia, list);
        }
        if (expD > 1e-9) {
          list.push([startH, startH + expD, expPrio, ev]);
        }
        if (indD > 1e-9) {
          list.push([startH + expD, startH + expD + indD, 1, ev]);
        }
      } else {
        let exSlot = extraPorMes.get(chaveMes);
        if (!exSlot) {
          exSlot = {
            cod_ceg: plantKey.startsWith('UHE:') ? null : plantKey,
            usina: ev.usina,
            ug: Number(ev.numero_ug),
            mes: mesIso,
            hdf: 0,
            hedf: 0,
            hedp: 0,
            hrd: 0,
            hdce: 0,
            bruto: 0,
            expurgo: 0,
            diasSet: new Set(),
            hoursByField: onHours ? new Map() : null
          };
          extraPorMes.set(chaveMes, exSlot);
        }
        const recordHours = (field, hours) => {
          exSlot[field] += hours;
          if (!exSlot.hoursByField) return;
          if (!exSlot.hoursByField.has(field)) exSlot.hoursByField.set(field, new Map());
          const byEvent = exSlot.hoursByField.get(field);
          byEvent.set(ev, (byEvent.get(ev) || 0) + hours);
        };
        if (indD > 0) recordHours(campoImpacto.toLowerCase(), indD);
        if (expD > 0) {
          recordHours(destExp === 'HDCE' ? 'hdce' : 'hrd', expD);
          exSlot.expurgo += expD;
        }
        exSlot.bruto += expD + indD;
        if (expD + indD > 1e-6) exSlot.diasSet.add(diaIso);
      }

      if (!mesesVistos.has(mesIso)) {
        mesesVistos.add(mesIso);
        if (!mesEventos.has(chaveMes)) mesEventos.set(chaveMes, []);
        mesEventos.get(chaveMes).push(ev);
      }
    }
  }

  const agregado = new Map();
  for (const [chaveDia, intervals] of dayIntervals.entries()) {
    const [plantKey, usina, ugStr, diaIso] = chaveDia.split('|');
    const mesIso = `${diaIso.slice(0, 7)}-01`;
    const dayHours = onHours
      ? (event, priority, hours) => onHours(event, mesIso, ['hdp', 'hrd', 'hdce'][priority - 1], hours)
      : undefined;
    const { hdceD, hrdD, hdpD, expD, bloqD } = resolveDayPriorityIntervals(intervals, dayHours);

    const chaveMes = `${plantKey}|${usina}|${ugStr}|${mesIso}`;
    if (!agregado.has(chaveMes)) {
      agregado.set(chaveMes, {
        cod_ceg: plantKey.startsWith('UHE:') ? null : plantKey,
        usina,
        ug: Number(ugStr),
        mes: mesIso,
        bruto: 0,
        hdp: 0,
        hdf: 0,
        hedp: 0,
        hedf: 0,
        hrd: 0,
        hdce: 0,
        expurgo: 0,
        dias: 0,
        dias_hdp: 0
      });
    }
    const slot = agregado.get(chaveMes);
    slot.bruto += bloqD;
    slot.hdp += hdpD;
    slot.hrd += hrdD;
    slot.hdce += hdceD;
    slot.expurgo += expD;
    if (bloqD > 1e-6) slot.dias += 1;
    if (hdpD > 1e-6) slot.dias_hdp += 1;
  }

  for (const [chaveMes, ex] of extraPorMes.entries()) {
    if (!agregado.has(chaveMes)) {
      agregado.set(chaveMes, {
        cod_ceg: ex.cod_ceg,
        usina: ex.usina,
        ug: ex.ug,
        mes: ex.mes,
        bruto: 0,
        hdp: 0,
        hdf: 0,
        hedp: 0,
        hedf: 0,
        hrd: 0,
        hdce: 0,
        expurgo: 0,
        dias: 0,
        dias_hdp: 0
      });
    }
    const slot = agregado.get(chaveMes);
    const [yStr, mStr] = ex.mes.slice(0, 7).split('-');
    const daysInMonth = new Date(Date.UTC(Number(yStr), Number(mStr), 0)).getUTCDate();
    const hp = daysInMonth * 24;
    let totalUsed = slot.hdp + slot.hdf + slot.hedp + slot.hedf + slot.hrd + slot.hdce;
    const addField = (field, rawAdd, isExp = false) => {
      const add = Math.min(Math.max(0, rawAdd), Math.max(0, hp - totalUsed));
      if (add <= 0) return;
      slot[field] += add;
      totalUsed += add;
      slot.bruto += add;
      if (isExp) slot.expurgo += add;
      let remaining = add;
      for (const [event, hours] of ex.hoursByField?.get(field) || []) {
        const accepted = Math.min(hours, remaining);
        if (accepted <= 0) break;
        onHours(event, ex.mes, field, accepted);
        remaining -= accepted;
      }
    };
    addField('hdce', ex.hdce, true);
    addField('hrd', ex.hrd, true);
    addField('hdf', ex.hdf, false);
    addField('hedf', ex.hedf, false);
    addField('hedp', ex.hedp, false);
    if (ex.diasSet.size > 0) {
      slot.dias = Math.min(daysInMonth, slot.dias + ex.diasSet.size);
    }
  }

  const linhas = [];
  for (const [chaveMes, vals] of [...agregado.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const evs = mesEventos.get(chaveMes) || [];
    const tipos = [...new Set(evs.map((e) => e.tipo_manut).filter(Boolean))].sort();
    const classifs = [...new Set(evs.map((e) => e.classificador || 'SEM_CLASS'))].sort();
    const resumoSet = [...new Set(evs.map((e) => {
      const tipo = e.tipo_manut || 'MANUT';
      const cls = e.classificador ? ` [${e.classificador}]` : '';
      return `${tipo}${cls}: ${e.descricao_breve || ''}`;
    }))];
    linhas.push({
      cod_ceg: vals.cod_ceg,
      uhe_id: evs[0]?.uhe_id ?? null,
      polo: evs[0]?.polo || '',
      usina: vals.usina,
      ug: vals.ug,
      mes: vals.mes,
      horas_brutas: roundN(vals.bruto, 6),
      hdp_programado: roundN(vals.hdp, 6),
      hdf_forcado: roundN(vals.hdf || 0, 6),
      hedp_programado: roundN(vals.hedp || 0, 6),
      hedf_forcado: roundN(vals.hedf || 0, 6),
      hrd_expurgado: roundN(vals.hrd, 6),
      hdce_expurgado: roundN(vals.hdce, 6),
      dias_parados: vals.dias,
      dias_hdp: vals.dias_hdp,
      horas_expurgadas: roundN(vals.expurgo, 6),
      qtd_eventos: evs.length,
      tipos_manut: tipos.join(', '),
      classificadores: classifs.join(', '),
      tem_mod: evs.some((e) => e.tipo_manut === 'MOD'),
      tem_mpp: evs.some((e) => String(e.tipo_manut || '').startsWith('MPP')),
      eventos_resumo: resumoSet.join(' | ').slice(0, 260)
    });
  }
  return linhas;
}

/**
 * Audita consumo acumulado das franquias regulatórias ONS (GIM 8.760h/UG, GMT 360h×UGs)
 * e registra também o expurgo integral GIS (sem limite, 100% expurgável).
 *
 * Quando `sagerData` ({ cutoffDate, items } de dbo.PERF_ONS_SAGER_PARAMETROS) é fornecido,
 * utiliza os dados oficiais realizados do SAGER como fonte de verdade e soma apenas eventos
 * futuros planejados (data_inicio > cutoffDate e estágio diferente de Executado), evitando
 * dupla contagem.
 */
function calcularAuditoriaFranquias(eventos, sagerData = null) {
  const gimPorUg = new Map();
  const gmtPorUsina = new Map();
  const gisPorUg = new Map();
  const hasSager = Boolean(sagerData && Array.isArray(sagerData.items));
  const cutoffDate = hasSager ? (sagerData.cutoffDate || null) : null;

  const ensureSlot = (map, chave, base) => {
    if (!map.has(chave)) {
      map.set(chave, {
        ...base,
        qtd: 0,
        qtd_sager: 0,
        qtd_plano: 0,
        bruto: 0,
        realizado_sager: 0,
        planejado: 0,
        expurgo: 0,
        hdp: 0,
        anos: new Set()
      });
    }
    return map.get(chave);
  };

  // 1. Realizado oficial ONS SAGER (fonte de verdade histórica)
  if (hasSager) {
    for (const row of sagerData.items) {
      const cls = String(row.classificador || '').trim().toUpperCase();
      const hrd = Number(row.horas_hrd) || 0;
      if (hrd <= 0) continue;
      if (cls === 'GIM') {
        const chave = `${row.cod_ceg || row.uhe_id}|${row.usina}|${row.numero_ug}`;
        const s = ensureSlot(gimPorUg, chave, {
          cod_ceg: row.cod_ceg, usina: row.usina, uhe_id: row.uhe_id, polo: row.polo, numero_ug: row.numero_ug
        });
        s.qtd += Number(row.qtd_eventos) || 0;
        s.qtd_sager += Number(row.qtd_eventos) || 0;
        s.bruto += Number(row.horas_brutas) || hrd;
        s.realizado_sager += hrd;
        s.expurgo += hrd;
        s.hdp += Number(row.horas_hdp) || 0;
        if (row.ano_min) s.anos.add(row.ano_min);
        if (row.ano_max) s.anos.add(row.ano_max);
      } else if (cls === 'GMT') {
        const chave = `${row.cod_ceg || row.uhe_id}|${row.usina}`;
        const s = ensureSlot(gmtPorUsina, chave, {
          cod_ceg: row.cod_ceg, usina: row.usina, uhe_id: row.uhe_id, polo: row.polo
        });
        s.qtd += Number(row.qtd_eventos) || 0;
        s.qtd_sager += Number(row.qtd_eventos) || 0;
        s.bruto += Number(row.horas_brutas) || hrd;
        s.realizado_sager += hrd;
        s.expurgo += hrd;
        s.hdp += Number(row.horas_hdp) || 0;
        if (row.ano_min) s.anos.add(row.ano_min);
        if (row.ano_max) s.anos.add(row.ano_max);
      } else if (cls === 'GIS') {
        const chave = `${row.cod_ceg || row.uhe_id}|${row.usina}|${row.numero_ug}`;
        const s = ensureSlot(gisPorUg, chave, {
          cod_ceg: row.cod_ceg, usina: row.usina, uhe_id: row.uhe_id, polo: row.polo, numero_ug: row.numero_ug
        });
        s.qtd += Number(row.qtd_eventos) || 0;
        s.qtd_sager += Number(row.qtd_eventos) || 0;
        s.bruto += Number(row.horas_brutas) || hrd;
        s.realizado_sager += hrd;
        s.expurgo += hrd;
        s.hdp += Number(row.horas_hdp) || 0;
        if (row.ano_min) s.anos.add(row.ano_min);
        if (row.ano_max) s.anos.add(row.ano_max);
      }
    }
  }

  // 2. Planejamento futuro (quando SAGER está presente, considera apenas eventos futuros não executados)
  for (const ev of (eventos || [])) {
    if (!ev.ativa_no_plano) continue;
    if (hasSager) {
      const estagio = String(ev.estagio || '').trim().toLowerCase();
      if (estagio === 'executado') continue;
      if (cutoffDate && ev.data_fim && String(ev.data_fim).slice(0, 10) <= cutoffDate) continue;
    }
    const rawCls = String(ev.classificador || '').trim().toUpperCase();
    const cls = ALIASES_CLASSIFICADOR[rawCls] || rawCls;
    if (cls === 'GIM') {
      const chave = `${ev.cod_ceg || ev.uhe_id}|${ev.usina}|${ev.numero_ug}`;
      const s = ensureSlot(gimPorUg, chave, {
        cod_ceg: ev.cod_ceg, usina: ev.usina, uhe_id: ev.uhe_id, polo: ev.polo, numero_ug: ev.numero_ug
      });
      s.qtd += 1;
      s.qtd_plano += 1;
      s.bruto += Number(ev.horas_brutas) || 0;
      s.planejado += Number(ev.expurgo_horas) || 0;
      s.expurgo += Number(ev.expurgo_horas) || 0;
      s.hdp += Number(ev.indisponibilidade_horas) || 0;
      if (ev.ano_inicio) s.anos.add(ev.ano_inicio);
    } else if (cls === 'GMT') {
      const chave = `${ev.cod_ceg || ev.uhe_id}|${ev.usina}`;
      const s = ensureSlot(gmtPorUsina, chave, {
        cod_ceg: ev.cod_ceg, usina: ev.usina, uhe_id: ev.uhe_id, polo: ev.polo
      });
      s.qtd += 1;
      s.qtd_plano += 1;
      s.bruto += Number(ev.horas_brutas) || 0;
      s.planejado += Number(ev.expurgo_horas) || 0;
      s.expurgo += Number(ev.expurgo_horas) || 0;
      s.hdp += Number(ev.indisponibilidade_horas) || 0;
      if (ev.ano_inicio) s.anos.add(ev.ano_inicio);
    } else if (cls === 'GIS' && hasSager) {
      const chave = `${ev.cod_ceg || ev.uhe_id}|${ev.usina}|${ev.numero_ug}`;
      const s = ensureSlot(gisPorUg, chave, {
        cod_ceg: ev.cod_ceg, usina: ev.usina, uhe_id: ev.uhe_id, polo: ev.polo, numero_ug: ev.numero_ug
      });
      s.qtd += 1;
      s.qtd_plano += 1;
      s.bruto += Number(ev.horas_brutas) || 0;
      s.planejado += Number(ev.expurgo_horas) || 0;
      s.expurgo += Number(ev.expurgo_horas) || 0;
      s.hdp += Number(ev.indisponibilidade_horas) || 0;
      if (ev.ano_inicio) s.anos.add(ev.ano_inicio);
    }
  }

  const formatPeriodo = (anosSet) => {
    const anosOrd = [...anosSet].filter(Boolean).sort((a, b) => a - b);
    return anosOrd.length > 1 ? `${anosOrd[0]}–${anosOrd[anosOrd.length - 1]}` : (anosOrd[0] ? String(anosOrd[0]) : '—');
  };
  const resolveFonte = (s) => {
    if (s.realizado_sager > 0 && s.planejado > 0) return 'SAGER + Plano';
    if (s.realizado_sager > 0) return 'SAGER (ONS)';
    return 'Planejamento';
  };

  const linhas = [];
  for (const s of gimPorUg.values()) {
    const limite = LIMITE_FRANQUIA_GIM_HORAS;
    const saldo = limite - s.expurgo;
    const usoPct = limite > 0 ? (100 * s.expurgo) / limite : 0;
    const status = s.expurgo > limite + TOLERANCIA_BISSEXTO_HORAS
      ? 'EXCEDIDO'
      : usoPct >= 85 ? 'NO_LIMITE' : 'OK';
    linhas.push({
      classificador: 'GIM',
      escopo: 'Por UG (12 meses / outorga)',
      cod_ceg: s.cod_ceg,
      uhe_id: s.uhe_id,
      polo: s.polo,
      usina: s.usina,
      numero_ug: s.numero_ug,
      qtd_eventos: s.qtd,
      periodo_anos: formatPeriodo(s.anos),
      horas_brutas: roundN(s.bruto, 2),
      horas_realizadas_sager: roundN(s.realizado_sager, 2),
      horas_planejadas: roundN(s.planejado, 2),
      horas_expurgo_declarado: roundN(s.expurgo, 2),
      horas_hdp_excedente: roundN(s.hdp, 2),
      limite_franquia_horas: limite,
      saldo_franquia_horas: roundN(saldo, 2),
      uso_franquia_pct: roundN(usoPct, 2),
      fonte: resolveFonte(s),
      status
    });
  }

  for (const s of gmtPorUsina.values()) {
    const qtdUgs = CTG_BY_CEG.get(s.cod_ceg)?.quantidade_ugs_escopo || 1;
    const limite = LIMITE_FRANQUIA_GMT_HORAS_UG * qtdUgs;
    const saldo = limite - s.expurgo;
    const usoPct = limite > 0 ? (100 * s.expurgo) / limite : 0;
    const status = s.expurgo > limite ? 'EXCEDIDO' : usoPct >= 85 ? 'NO_LIMITE' : 'OK';
    linhas.push({
      classificador: 'GMT',
      escopo: `Por Usina (360 h × ${qtdUgs} UGs)`,
      cod_ceg: s.cod_ceg,
      uhe_id: s.uhe_id,
      polo: s.polo,
      usina: s.usina,
      numero_ug: null,
      qtd_eventos: s.qtd,
      periodo_anos: formatPeriodo(s.anos),
      horas_brutas: roundN(s.bruto, 2),
      horas_realizadas_sager: roundN(s.realizado_sager, 2),
      horas_planejadas: roundN(s.planejado, 2),
      horas_expurgo_declarado: roundN(s.expurgo, 2),
      horas_hdp_excedente: roundN(s.hdp, 2),
      limite_franquia_horas: limite,
      saldo_franquia_horas: roundN(saldo, 2),
      uso_franquia_pct: roundN(usoPct, 2),
      fonte: resolveFonte(s),
      status
    });
  }

  for (const s of gisPorUg.values()) {
    linhas.push({
      classificador: 'GIS',
      escopo: 'Expurgo integral 100% (sem teto)',
      cod_ceg: s.cod_ceg,
      uhe_id: s.uhe_id,
      polo: s.polo,
      usina: s.usina,
      numero_ug: s.numero_ug,
      qtd_eventos: s.qtd,
      periodo_anos: formatPeriodo(s.anos),
      horas_brutas: roundN(s.bruto, 2),
      horas_realizadas_sager: roundN(s.realizado_sager, 2),
      horas_planejadas: roundN(s.planejado, 2),
      horas_expurgo_declarado: roundN(s.expurgo, 2),
      horas_hdp_excedente: roundN(s.hdp, 2),
      limite_franquia_horas: null,
      saldo_franquia_horas: null,
      uso_franquia_pct: null,
      fonte: resolveFonte(s),
      status: 'SEM_LIMITE'
    });
  }

  const orderRank = { EXCEDIDO: 0, NO_LIMITE: 1, OK: 2, SEM_LIMITE: 3 };
  linhas.sort((a, b) =>
    (orderRank[a.status] - orderRank[b.status])
    || ((b.uso_franquia_pct ?? -1) - (a.uso_franquia_pct ?? -1))
    || String(a.usina).localeCompare(String(b.usina), 'pt-BR')
    || ((a.numero_ug || 0) - (b.numero_ug || 0))
  );
  return linhas;
}

module.exports = {
  CLASSIFICADORES_ONS,
  MAPA_CLASSIFICADORES_ONS,
  ALIASES_CLASSIFICADOR,
  LIMITE_FRANQUIA_GIM_HORAS,
  LIMITE_FRANQUIA_GMT_HORAS_UG,
  classificarOrigemOns,
  destinoExpurgoPorClassificador,
  avaliarExpurgoEvento,
  normalizarEventoSql,
  agregarManutencoesMensal,
  calcularAuditoriaFranquias
};
