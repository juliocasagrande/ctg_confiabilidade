import crypto from 'crypto';
import fs from 'fs';
import { pgPool } from '../db/postgres';
import { readPiPointsSeed } from './pi-points-seed';

const STANDARDIZER_META_KEY = 'catalog_standardizer_fingerprint';

/**
 * DataOps: impressão digital do seed + código do padronizador. Se nada mudou desde a última
 * execução, o boot não reaplica DDL/upserts de ~4.4k tags (que exigem locks exclusivos e
 * sobrescreviam edições feitas pelos usuários no catálogo a cada restart do backend).
 */
function computeStandardizerFingerprint(seed: string): string {
  const hash = crypto.createHash('sha256');
  hash.update(seed);
  try {
    hash.update(fs.readFileSync(__filename));
  } catch {
    // Sem acesso ao arquivo compilado: usa apenas o seed
  }
  return hash.digest('hex');
}

type EquipmentType = 'GENERATOR' | 'TURBINE' | 'PANEL' | 'TRANSFORMER' | 'BEARING' | 'OTHER';

interface EnterpriseDef {
  id: string;
  name: string;
  parentId: string | null;
}

interface PlantDef {
  enterpriseId: string;
  name: string;
  location: string;
  unitMw: number;
}

const ENTERPRISES: EnterpriseDef[] = [
  { id: 'CTG_BR', name: 'CTG Brasil', parentId: null },
  { id: 'CTG_HYDRO', name: 'Geração Hidrelétrica (UHEs & PCHs)', parentId: 'CTG_BR' },
  { id: 'CTG_HYDROLOGY', name: 'Hidrologia & Operação Corporativa', parentId: 'CTG_BR' },
  { id: 'CTG_IT_INFRA', name: 'Infraestrutura PI, Rede & Diagnóstico', parentId: 'CTG_BR' },
];

const PLANTS: Record<string, PlantDef> = {
  CHV: { enterpriseId: 'CTG_HYDRO', name: 'UHE Chavantes (CHV)', location: 'Chavantes/SP', unitMw: 103.5 },
  CN1: { enterpriseId: 'CTG_HYDRO', name: 'UHE Canoas I (CN1)', location: 'Cândido Mota/SP', unitMw: 27.5 },
  CN2: { enterpriseId: 'CTG_HYDRO', name: 'UHE Canoas II (CN2)', location: 'Palmital/SP', unitMw: 24.0 },
  CPV: { enterpriseId: 'CTG_HYDRO', name: 'UHE Capivara (CPV)', location: 'Taciba/SP', unitMw: 152.5 },
  GAR: { enterpriseId: 'CTG_HYDRO', name: 'UHE & PCH Garibaldi (GAR)', location: 'Abdon Batista/SC', unitMw: 63.0 },
  ILS: { enterpriseId: 'CTG_HYDRO', name: 'UHE Ilha Solteira (ILS)', location: 'Ilha Solteira/SP', unitMw: 172.2 },
  JUP: { enterpriseId: 'CTG_HYDRO', name: 'UHE Eng. Souza Dias — Jupiá (JUP)', location: 'Castilho/SP', unitMw: 110.8 },
  JUR: { enterpriseId: 'CTG_HYDRO', name: 'UHE Jurumirim (JUR)', location: 'Cerqueira César/SP', unitMw: 49.0 },
  PLM: { enterpriseId: 'CTG_HYDRO', name: 'PCH Palmeiras (PLM)', location: 'São Joaquim da Barra/SP', unitMw: 8.25 },
  RET: { enterpriseId: 'CTG_HYDRO', name: 'PCH Retiro (RET)', location: 'São Joaquim da Barra/SP', unitMw: 8.0 },
  ROS: { enterpriseId: 'CTG_HYDRO', name: 'UHE Rosana (ROS)', location: 'Rosana/SP', unitMw: 88.25 },
  SAG: { enterpriseId: 'CTG_HYDRO', name: 'UHE Salto Grande (SAG)', location: 'Salto Grande/SP', unitMw: 18.3 },
  STO: { enterpriseId: 'CTG_HYDRO', name: 'UHE Salto (STO)', location: 'Rio Verde/GO', unitMw: 58.0 },
  TAQ: { enterpriseId: 'CTG_HYDRO', name: 'UHE Taquaruçu (TAQ)', location: 'Sandovalina/SP', unitMw: 105.0 },
  BACIAS: { enterpriseId: 'CTG_HYDROLOGY', name: 'Rede Telemétrica de Sub-Bacias', location: 'Bacias Paranapanema & Paraná', unitMw: 0 },
  CORP_OP: { enterpriseId: 'CTG_HYDROLOGY', name: 'Operação Corporativa (SISOP)', location: 'Centro de Operação da Geração (COG)', unitMw: 0 },
  NET_MON: { enterpriseId: 'CTG_IT_INFRA', name: 'Monitoramento de Rede (ICMP/Ping)', location: 'WAN / Telecom Operacional', unitMw: 0 },
  PI_CORE: { enterpriseId: 'CTG_IT_INFRA', name: 'Servidores PI System & Interfaces SCADA', location: 'Datacenter / Coletoras Edge', unitMw: 0 },
};

const HYDRO_CODES = new Set([
  'CHV', 'CN1', 'CN2', 'CPV', 'GAR', 'ILS', 'JUP', 'JUR', 'PLM', 'RET', 'ROS', 'SAG', 'STO', 'TAQ',
]);

const SUBBASIN_GROUPS: [number, number, string, string][] = [
  [1, 15, 'BACIAS_ALTO_PARANAPANEMA', 'Sub-Bacias 01 a 15 — Alto Paranapanema'],
  [16, 30, 'BACIAS_MEDIO_PARANAPANEMA', 'Sub-Bacias 16 a 30 — Médio Paranapanema'],
  [31, 45, 'BACIAS_BAIXO_PARANAPANEMA', 'Sub-Bacias 31 a 45 — Baixo Paranapanema & Tibagi'],
  [46, 99, 'BACIAS_PARANA_CANOAS', 'Sub-Bacias 46 a 63 — Bacia Paraná & Canoas'],
];

const DIGITAL_TRANSLATIONS: Record<string, [string, string]> = {
  'SPC_TRANS/OPEN/CLOSE': ['ABERTO', 'FECHADO'],
  'SPC_OPEN/CLOSE': ['ABERTO', 'FECHADO'],
  'SPC_DISC/CONN': ['DESCONECTADO', 'CONECTADO'],
  'SPC_ACT/INACT': ['NORMAL', 'ATUADO'],
  'SPC_NORM/ALARM': ['NORMAL', 'ALARME'],
  'SPC_OFF/ON': ['DESLIGADO', 'LIGADO'],
  'SPC_LOC/REM': ['LOCAL', 'REMOTO'],
  'SPC_MAN/AUT': ['MANUAL', 'AUTOMÁTICO'],
  'SPC_EST_GER': ['PARADO', 'EM OPERAÇÃO'],
  'SPC_MODO_OP': ['GERADOR', 'SÍNCRONO'],
  'SPC_IN/ABOVE/BELOW': ['DENTRO DA FAIXA', 'FORA DA FAIXA'],
  'RealTime Quality': ['FALHA COMUNICAÇÃO', 'ONLINE'],
};

interface ClassificationResult {
  plantId: string;
  unitId: string;
  unitName: string;
  unitMw: number;
  eqId: string;
  eqName: string;
  eqType: EquipmentType;
}

function classifyTag(
  tagId: string,
  rawName: string,
  instr: string,
  pointSource: string
): ClassificationResult {
  const name = (rawName || tagId).trim();
  const up = name.toUpperCase();
  const psLow = (pointSource || '').trim().toLowerCase();

  // 1. Excluded / test / internal
  if (
    up.startsWith('DESATIVADA_') ||
    up.startsWith('EXCLUIR_') ||
    up.startsWith('TEST_') ||
    ['SINUSOID', 'SINUSOIDU', 'CDT158', 'CDM158'].includes(up) ||
    psLow === 'r'
  ) {
    return {
      plantId: 'PI_CORE',
      unitId: 'PI_EXCLUDED_UNIT',
      unitName: 'Pontos Internos, Testes & Desativados (FinOps)',
      unitMw: 0,
      eqId: 'PI_EXCLUDED_TAGS',
      eqName: 'Tags Desativadas / Simulador Interno PI',
      eqType: 'OTHER',
    };
  }

  // 2. Network Ping
  if (up.startsWith('PING_')) {
    let plantCode = 'GERAL';
    const parts = up.split('_');
    for (const p of parts.slice(1)) {
      const m = p.match(/^([A-Z]{3})/);
      if (m && HYDRO_CODES.has(m[1])) {
        plantCode = m[1];
        break;
      }
      if (p.includes('CNI')) {
        plantCode = 'CN1';
        break;
      }
      if (p.includes('CNII')) {
        plantCode = 'CN2';
        break;
      }
    }
    return {
      plantId: 'NET_MON',
      unitId: 'NET_ICMP',
      unitName: 'Monitoramento de Latência & Disponibilidade (ICMP)',
      unitMw: 0,
      eqId: `NET_PING_${plantCode}`,
      eqName: `Links e Roteadores — ${plantCode}`,
      eqType: 'PANEL',
    };
  }

  // 3. Sub-basins
  if (up.startsWith('SB_')) {
    const m = up.match(/^SB_(\d+)/);
    const sbNum = m ? parseInt(m[1], 10) : 1;
    let eqId = 'BACIAS_GERAL';
    let eqName = 'Sub-Bacias Gerais';
    for (const [lo, hi, eid, ename] of SUBBASIN_GROUPS) {
      if (sbNum >= lo && sbNum <= hi) {
        eqId = eid;
        eqName = ename;
        break;
      }
    }
    return {
      plantId: 'BACIAS',
      unitId: 'BACIAS_PLU',
      unitName: 'Monitoramento Pluviométrico por Sub-Bacia',
      unitMw: 0,
      eqId,
      eqName,
      eqType: 'OTHER',
    };
  }

  // 4. Corporate SISOP
  if (up.includes('SISOP') || up.startsWith('CORPORATIVO')) {
    return {
      plantId: 'CORP_OP',
      unitId: 'CORP_SISOP',
      unitName: 'Integração & Planejamento Energético (SISOP)',
      unitMw: 0,
      eqId: 'SISOP_RDBMS',
      eqName: 'Consultas Corporativas RDBMS (SISOP)',
      eqType: 'OTHER',
    };
  }

  // 5. PI Server / Interfaces diagnostics
  if (
    up.startsWith('PI-SERVER') ||
    up.startsWith('PISERVER') ||
    up.startsWith('SY:') ||
    up.startsWith('MON_') ||
    up.includes('_RIO_OVERFLOW') ||
    up.includes('WATCHDOG')
  ) {
    let eqId = 'PI_SYS_DIAG';
    let eqName = 'Diagnóstico de Interfaces & Coletores SCADA';
    if (up.startsWith('PI-SERVER') || up.startsWith('PISERVER')) {
      eqId = 'PI_SYS_PERF';
      eqName = 'Performance de Servidores PI (CPU / RAM / Disco)';
    } else if (up.startsWith('SY:')) {
      eqId = 'PI_SYS_ARCHIVE';
      eqName = 'Subsistema de Arquivos & Backup PI (piarchss)';
    }
    return {
      plantId: 'PI_CORE',
      unitId: 'PI_INFRA',
      unitName: 'Infraestrutura PI System & Telecontrole',
      unitMw: 0,
      eqId,
      eqName,
      eqType: 'PANEL',
    };
  }

  // 6. Hydro Plants
  let plantCode: string | null = null;
  const mPrefix = up.match(/^([A-Z]{2,3})[._]/);
  if (mPrefix && HYDRO_CODES.has(mPrefix[1])) {
    plantCode = mPrefix[1];
  } else if (up.startsWith('GP_GAR') || up.startsWith('GAR')) {
    plantCode = 'GAR';
  }

  if (plantCode && HYDRO_CODES.has(plantCode)) {
    const unitNominalMw = PLANTS[plantCode]?.unitMw ?? 50.0;
    const isPchGar = up.startsWith('GP_GAR');

    // 7A. Generation Unit (UG01..UG20)
    const mUg = up.match(/(?:_|\b)UG-?0?(\d{1,2})(?:_|\b)/);
    if (mUg) {
      const ugNum = parseInt(mUg[1], 10);
      const ugCode = `UG${String(ugNum).padStart(2, '0')}`;
      const uId = isPchGar ? `${plantCode}_PCH_${ugCode}` : `${plantCode}_${ugCode}`;
      const uName = isPchGar
        ? `PCH Garibaldi — Unidade Geradora ${String(ugNum).padStart(2, '0')}`
        : `Unidade Geradora ${String(ugNum).padStart(2, '0')} (${ugCode})`;

      if (
        ['MANCAL', 'MANCAIS', '_ME_', '_MG_', '_MT_', '_MC_', '_MGE_', '_MGI_', 'ESCORA', 'GUIA'].some((k) =>
          up.includes(k)
        )
      ) {
        return {
          plantId: plantCode,
          unitId: uId,
          unitName: uName,
          unitMw: unitNominalMw,
          eqId: `${uId}_MANC`,
          eqName: '3. Mancais & Lubrificação (ME / MG / MT / MC)',
          eqType: 'BEARING',
        };
      }
      if (
        ['ENROL', 'ESTATOR', 'NUCLEO', 'SAPATA', 'FREIO', 'ROTOR', 'EXCIT', ' AR ', '_AR_'].some((k) =>
          up.includes(k)
        )
      ) {
        return {
          plantId: plantCode,
          unitId: uId,
          unitName: uName,
          unitMw: unitNominalMw,
          eqId: `${uId}_GER`,
          eqName: '2. Gerador Síncrono (Estator, Núcleo & Freios)',
          eqType: 'GENERATOR',
        };
      }
      if (
        ['_RV_', '_RT_', 'REGULADOR', 'DISTRIBUIDOR', 'TURBINA', 'SANGRIA', 'VELOCIDADE'].some((k) =>
          up.includes(k)
        ) ||
        instr.toUpperCase().includes('RV ANALO')
      ) {
        return {
          plantId: plantCode,
          unitId: uId,
          unitName: uName,
          unitMw: unitNominalMw,
          eqId: `${uId}_REG`,
          eqName: '4. Turbina, Regulador de Velocidade (RV) & Tensão (RT)',
          eqType: 'TURBINE',
        };
      }
      if (
        ['DJ', '52', '89', '57', 'SECCIONADORA', 'DISJUNTOR', '_TR', 'TRAFO', 'BUCHA', 'OLEO'].some((k) =>
          up.includes(k)
        )
      ) {
        return {
          plantId: plantCode,
          unitId: uId,
          unitName: uName,
          unitMw: unitNominalMw,
          eqId: `${uId}_DISJ`,
          eqName: '6. Disjuntores, Seccionadoras & Trafo Elevador',
          eqType: 'TRANSFORMER',
        };
      }
      if (
        ['86', 'PROTECAO', 'BLOQUEIO', 'TRIP', 'ALARME', 'STATUS', 'ESTADO', 'MODO', 'SINCRON', 'OSCILOGRAFIA'].some(
          (k) => up.includes(k)
        )
      ) {
        return {
          plantId: plantCode,
          unitId: uId,
          unitName: uName,
          unitMw: unitNominalMw,
          eqId: `${uId}_PROT`,
          eqName: '5. Proteção, Controle & Modos de Operação',
          eqType: 'PANEL',
        };
      }
      return {
        plantId: plantCode,
        unitId: uId,
        unitName: uName,
        unitMw: unitNominalMw,
        eqId: `${uId}_VAL`,
        eqName: '1. Grandezas Elétricas & Operação (MW, kV, A, Hz)',
        eqType: 'GENERATOR',
      };
    }

    // 7B. Hydrology, Reservoir & Spillway
    if (
      [
        'HIDRO', 'VERTEDOURO', 'VERTDOURO', '.HM', '.HJ', '.QAFL', '.QDEF',
        '.PVU', '.PVESP', '.TM.', '.SM.', 'VOLUME', 'MONTANTE', 'JUSANTE',
        'AFLUENTE', 'DEFLUENTE', 'TURBINADA', 'VERTIDA', '_CS',
      ].some((k) => up.includes(k))
    ) {
      const uId = `${plantCode}_HIDRO`;
      const uName = 'Hidrologia, Reservatório & Vertedouro';
      if (['VERTEDOURO', 'VERTDOURO', '_CS', 'COMPORTA', 'VS 1', 'VS 2', 'VS_1', 'VS_2'].some((k) => up.includes(k))) {
        return {
          plantId: plantCode,
          unitId: uId,
          unitName: uName,
          unitMw: 0,
          eqId: `${plantCode}_HIDRO_VERT`,
          eqName: 'Vertedouro & Comportas (CS)',
          eqType: 'OTHER',
        };
      }
      if (['.TM.', '.SM.', '.PLU', '.FLV'].some((k) => up.includes(k))) {
        return {
          plantId: plantCode,
          unitId: uId,
          unitName: uName,
          unitMw: 0,
          eqId: `${plantCode}_HIDRO_TELEM`,
          eqName: 'Estações Telemétricas & Pluviometria (TM / SM)',
          eqType: 'OTHER',
        };
      }
      return {
        plantId: plantCode,
        unitId: uId,
        unitName: uName,
        unitMw: 0,
        eqId: `${plantCode}_HIDRO_RES`,
        eqName: 'Reservatório — Níveis, Cotas & Vazões',
        eqType: 'OTHER',
      };
    }

    // 7C. Substation & Switchyard (kV / LT / TR / Barra / Bay / SAUX)
    const mKv = up.match(/(?:_|\b)(\d+(?:[.,]\d+)?)\s*KV(?:_|\b)/);
    if (mKv || ['_LT_', '_LT ', 'SUBESTACAO', '_SE_', 'BARRA', '_TR-', '_TR_'].some((k) => up.includes(k))) {
      const uId = `${plantCode}_SE`;
      const uName = 'Subestação & Pátio de Manobra';
      const kvStr = mKv ? mKv[1].replace('.', ',') + ' kV' : 'AT/MT';
      const kvClean = mKv ? mKv[1].replace('.', '_').replace(',', '_') : 'AT';

      const mLt = up.match(/KV_LT[ _-]([A-Z0-9 -]+?)_/);
      if (mLt) {
        const ltName = mLt[1].trim();
        const ltClean = ltName.replace(/[^A-Z0-9]/g, '_').replace(/^_+|_+$/g, '');
        return {
          plantId: plantCode,
          unitId: uId,
          unitName: uName,
          unitMw: 0,
          eqId: `${plantCode}_SE_LT_${ltClean}`,
          eqName: `Linha de Transmissão — LT ${ltName} (${kvStr})`,
          eqType: 'TRANSFORMER',
        };
      }

      const mTr = up.match(/(?:KV_|_)(TR-?\d+|TF-?\d+|TRAFO[ _-]?\d*)/);
      if (mTr) {
        const trName = mTr[1].trim();
        const trClean = trName.replace(/[^A-Z0-9]/g, '');
        return {
          plantId: plantCode,
          unitId: uId,
          unitName: uName,
          unitMw: 0,
          eqId: `${plantCode}_SE_${trClean}`,
          eqName: `Transformador Interligador — ${trName} (${kvStr})`,
          eqType: 'TRANSFORMER',
        };
      }

      if (['DP-', 'SANGRIA', 'SAUX', 'SERV', 'AUXILIAR', 'QGBT', 'RETIFICADOR'].some((k) => up.includes(k))) {
        return {
          plantId: plantCode,
          unitId: uId,
          unitName: uName,
          unitMw: 0,
          eqId: `${plantCode}_SE_SAUX`,
          eqName: `Serviços Auxiliares CA/CC & Sangria (${kvStr})`,
          eqType: 'PANEL',
        };
      }

      if (['BARRA', 'PARALELO', '52BP', '89B', 'SE '].some((k) => up.includes(k))) {
        return {
          plantId: plantCode,
          unitId: uId,
          unitName: uName,
          unitMw: 0,
          eqId: `${plantCode}_SE_BAR_${kvClean}`,
          eqName: `Barramentos & Bay Paralelo (${kvStr})`,
          eqType: 'TRANSFORMER',
        };
      }

      return {
        plantId: plantCode,
        unitId: uId,
        unitName: uName,
        unitMw: 0,
        eqId: `${plantCode}_SE_PATIO_${kvClean}`,
        eqName: `Medições Gerais de Subestação (${kvStr})`,
        eqType: 'TRANSFORMER',
      };
    }

    // 7D. Plant Consolidated Generation & Performance
    const uId = `${plantCode}_USINA`;
    const uName = 'Usina & Geração Consolidada';
    if (['CALC', 'RENDIMENTO', 'PRODUTIBILIDADE', 'QUEDA', 'CONSUMO', 'FOLGA'].some((k) => up.includes(k))) {
      return {
        plantId: plantCode,
        unitId: uId,
        unitName: uName,
        unitMw: 0,
        eqId: `${plantCode}_USINA_PERF`,
        eqName: 'Eficiência Energética, Queda & Consumo Interno',
        eqType: 'OTHER',
      };
    }
    return {
      plantId: plantCode,
      unitId: uId,
      unitName: uName,
      unitMw: 0,
      eqId: `${plantCode}_USINA_GER`,
      eqName: 'Geração Consolidada & Despacho (MW / MWh)',
      eqType: 'GENERATOR',
    };
  }

  return {
    plantId: 'PI_CORE',
    unitId: 'PI_INFRA',
    unitName: 'Infraestrutura PI System & Telecontrole',
    unitMw: 0,
    eqId: 'PI_SYS_DIAG',
    eqName: 'Diagnóstico de Interfaces & Coletores SCADA',
    eqType: 'PANEL',
  };
}

function computeEngineeringLimits(
  rawName: string,
  eu: string,
  tagType: string,
  plantId: string,
  unitMw: number
): [number | null, number | null, number | null, number | null] {
  if (tagType === 'DIGITAL') {
    return [null, null, null, null];
  }
  const up = rawName.toUpperCase();
  const euUp = (eu || '').trim().toUpperCase();

  // 1. Frequency (Hz)
  if (euUp === 'HZ' || up.includes('FREQUENCIA') || up.includes('FREQ')) {
    return [59.8, 60.2, 59.9, 60.1];
  }

  // 2. Voltage (kV / V)
  if (euUp === 'KV') {
    const mKv = up.match(/(?:_|\b)(\d+(?:[.,]\d+)?)\s*KV/);
    let nomKv = 13.8;
    if (mKv) {
      const parsed = parseFloat(mKv[1].replace(',', '.'));
      if (!Number.isNaN(parsed)) nomKv = parsed;
    }
    if (up.includes('FASE') && nomKv >= 69) {
      nomKv = nomKv / Math.sqrt(3);
    }
    const lo = Number((nomKv * 0.93).toFixed(2));
    const hi = Number((nomKv * 1.06).toFixed(2));
    const alLo = Number((nomKv * 0.95).toFixed(2));
    const alHi = Number((nomKv * 1.04).toFixed(2));
    return [lo, hi, alLo, alHi];
  }

  if (euUp === 'V') {
    if (up.includes('CC') || up.includes('BAT') || up.includes('125')) {
      return [115.0, 135.0, 118.0, 132.0];
    }
    return [205.0, 235.0, 210.0, 230.0];
  }

  // 3. Temperature (°C / C)
  if (['C', '°C', 'ºC', 'GRAUS'].includes(euUp) || up.includes('TEMP')) {
    if (['ENROL', 'ESTATOR', 'NUCLEO', 'SAPATA'].some((k) => up.includes(k))) {
      return [52.0, 96.0, 40.0, 88.0];
    }
    if (['MANCAL', 'OLEO', 'ESCORA', 'GUIA', '_ME_', '_MG_', '_MT_', '_MC_'].some((k) => up.includes(k))) {
      return [42.0, 74.0, 35.0, 68.0];
    }
    if (['AMBIENTE', 'EXTERNA', 'AR'].some((k) => up.includes(k))) {
      return [18.0, 42.0, 12.0, 38.0];
    }
    return [40.0, 85.0, 30.0, 78.0];
  }

  // 4. Wind speed (m/s)
  if (euUp === 'M/S' || up.includes('VENTO')) {
    return [3.5, 19.5, 2.5, 17.5];
  }

  // 5. Reservoir levels / Head (m / msl)
  if (['M', 'MSL'].includes(euUp) || ['.HM', '.HJ', 'MONTANTE', 'JUSANTE', 'NIVEL', 'QUEDA', 'POSICAO'].some((k) => up.includes(k))) {
    if (up.includes('QUEDA')) {
      return [18.0, 75.0, 15.0, 72.0];
    }
    if (['POSICAO', 'VERTEDOURO', 'VERTDOURO', 'CS'].some((k) => up.includes(k))) {
      return [0.0, 12.0, 0.0, 10.5];
    }
    const baseElevMap: Record<string, number> = {
      CHV: 472.5, CN1: 350.5, CN2: 365.5, CPV: 333.5, GAR: 704.0,
      ILS: 327.5, JUP: 279.5, JUR: 566.5, PLM: 515.0, RET: 485.0,
      ROS: 257.5, SAG: 384.0, STO: 460.0, TAQ: 283.5,
    };
    let baseElev = baseElevMap[plantId] ?? 350.0;
    if (up.includes('JUSANTE') || up.includes('.HJ')) {
      baseElev -= 28.0;
    }
    return [
      Number((baseElev - 2.5).toFixed(2)),
      Number((baseElev + 2.5).toFixed(2)),
      Number((baseElev - 1.8).toFixed(2)),
      Number((baseElev + 1.8).toFixed(2)),
    ];
  }

  // 6. Active Power (MW / kW)
  if (euUp === 'MW' || up.includes('POTENCIA ATIVA') || up.includes('GERACAO INST')) {
    if (up.includes('TOTAL') || up.includes('USINA')) {
      const cap = Math.max(unitMw * 4.0, 60.0);
      return [Number((cap * 0.25).toFixed(1)), Number((cap * 0.98).toFixed(1)), Number((cap * 0.15).toFixed(1)), Number((cap * 0.95).toFixed(1))];
    }
    if (plantId === 'SDP' && up.includes('AEG')) {
      return [0.5, 4.2, 0.2, 4.0];
    }
    const nom = unitMw > 0 ? unitMw : 85.0;
    return [Number((nom * 0.2).toFixed(1)), Number((nom * 1.02).toFixed(1)), Number((nom * 0.1).toFixed(1)), Number((nom * 0.96).toFixed(1))];
  }

  if (euUp === 'KW') {
    if (plantId === 'SDP' && up.includes('AEG')) {
      return [300.0, 4200.0, 150.0, 4000.0];
    }
    return [80.0, 2500.0, 50.0, 2200.0];
  }

  // 7. Reactive Power (MVAr / kVAr)
  if (['MVAR', 'KVAR'].includes(euUp) || up.includes('REATIVA')) {
    const cap = unitMw > 0 ? unitMw * 0.45 : 35.0;
    return [Number((-cap * 0.5).toFixed(1)), Number(cap.toFixed(1)), Number((-cap * 0.4).toFixed(1)), Number((cap * 0.9).toFixed(1))];
  }

  // 8. Apparent Power (MVA / kVA)
  if (['MVA', 'KVA'].includes(euUp) || up.includes('APARENTE')) {
    const nom = unitMw > 0 ? unitMw * 1.1 : 95.0;
    return [Number((nom * 0.2).toFixed(1)), Number((nom * 1.05).toFixed(1)), Number((nom * 0.15).toFixed(1)), Number((nom * 0.98).toFixed(1))];
  }

  // 9. Current (A / kA)
  if (euUp === 'A') {
    if (up.includes('13.8') || up.includes('13,8') || up.includes('UG')) {
      return [450.0, 4800.0, 300.0, 4400.0];
    }
    return [80.0, 1400.0, 50.0, 1250.0];
  }
  if (euUp === 'KA') {
    return [0.5, 6.5, 0.3, 5.8];
  }

  // 10. Water Flow (m3/s / m³/s)
  if (['M3/S', 'M³/S'].includes(euUp) || ['VAZAO', 'VZ_', 'QAFL', 'QDEF'].some((k) => up.includes(k))) {
    if (up.includes('VERTIDA')) {
      return [0.0, 450.0, 0.0, 380.0];
    }
    if (['ILS', 'JUP', 'CPV', 'TAQ', 'ROS'].includes(plantId)) {
      return [250.0, 3800.0, 350.0, 3400.0];
    }
    return [40.0, 850.0, 60.0, 750.0];
  }

  // 11. Rainfall (mm)
  if (euUp === 'MM' || up.includes('PLU') || up.startsWith('SB_')) {
    return [0.0, 65.0, 0.0, 48.0];
  }

  // 12. Percentage (%)
  if (euUp === '%' || ['PVU', 'PVESP', 'VOLUME UTIL', 'RENDIMENTO', 'ABERT', 'DISTRIB'].some((k) => up.includes(k))) {
    if (up.includes('RENDIMENTO')) {
      return [82.0, 96.5, 86.0, 95.5];
    }
    return [10.0, 100.0, 18.0, 96.0];
  }

  // 13. Energy (MWh)
  if (euUp === 'MWH') {
    if (up.includes('ANO')) return [50000.0, 950000.0, 60000.0, 900000.0];
    if (up.includes('MES')) return [5000.0, 120000.0, 8000.0, 110000.0];
    return [150.0, 12000.0, 200.0, 11000.0];
  }

  // 14. Power Factor (Abs)
  if (euUp === 'ABS') {
    return [0.85, 1.0, 0.88, 0.99];
  }

  // 15. Ping Latency (ms)
  if (euUp === 'MS' || up.startsWith('PING_')) {
    return [1.0, 75.0, 1.0, 50.0];
  }

  // 16. Pressure (Bar)
  if (euUp === 'BAR') {
    return [4.0, 65.0, 6.0, 58.0];
  }

  // 17. Hours (h)
  if (euUp === 'H' || up.includes('HORIMETRO')) {
    return [500.0, 45000.0, 500.0, 44000.0];
  }

  return [0.0, 100.0, 10.0, 90.0];
}

function translateDigitalLabels(rawZero: string | null, rawOne: string | null): [string, string] {
  const z = (rawZero || '').trim();
  const o = (rawOne || '').trim();
  const prefix = z.split(':')[0]?.trim() || '';
  if (DIGITAL_TRANSLATIONS[prefix]) {
    return DIGITAL_TRANSLATIONS[prefix];
  }
  if (!z.includes(':') && z && o) {
    return [z, o];
  }
  return ['ABERTO / INATIVO', 'FECHADO / ATIVO'];
}

function cleanDescription(rawDesc: string | null, rawName: string): string {
  const base = (rawDesc || rawName).trim();
  const parts = base.split('|').map((s) => s.trim());
  const mainName = parts[0] || rawName;
  const instrPart = parts.find((p) => p.startsWith('Instr:'));
  if (instrPart) {
    const rawInstr = instrPart.replace(/^Instr:\s*/, '').trim();
    const segs = rawInstr
      .split('/')
      .map((s) => s.trim())
      .filter((s) => s && !['Network', 'Substations'].includes(s));
    if (segs.length >= 2) {
      return `${segs.join(' › ')} (${mainName})`.slice(0, 250);
    }
  }
  return base.slice(0, 250);
}

function computeInitialValue(tagId: string, tagType: string, lower: number | null, upper: number | null): number {
  const hashHex = crypto.createHash('md5').update(tagId).digest('hex').slice(0, 8);
  const h = parseInt(hashHex, 16);
  if (tagType === 'DIGITAL') {
    return h % 100 < 88 ? 1.0 : 0.0;
  }
  const lo = lower ?? 0.0;
  const hi = upper ?? 100.0;
  const mid = (lo + hi) / 2.0;
  const span = (hi - lo) * 0.25;
  const offset = ((h % 2000) / 1000.0 - 1.0) * span;
  return Number(Math.max(lo, Math.min(hi, mid + offset)).toFixed(4));
}

const FULLY_HEALTHY_PLANTS = new Set(['CN1', 'CN2', 'GAR', 'PLM', 'RET', 'SAG', 'STO']);

export function computeDeterministicPointHealth(
  tagId: string,
  plantId: string,
  eqId: string,
  enabled: boolean,
  scan: boolean
): { qualityCode: number; ageMinutes: number } {
  if (FULLY_HEALTHY_PLANTS.has(plantId)) {
    return { qualityCode: 192, ageMinutes: 0 };
  }

  const tagHash = parseInt(crypto.createHash('md5').update(tagId).digest('hex').slice(0, 8), 16);
  if (!enabled) {
    return {
      qualityCode: !scan ? 0 : 68,
      ageMinutes: 120 + (tagHash % 1440),
    };
  }

  const eqHash = parseInt(crypto.createHash('md5').update(eqId).digest('hex').slice(0, 8), 16);
  if (eqHash % 4 !== 0) {
    return { qualityCode: 192, ageMinutes: 0 };
  }

  const mod = tagHash % 14;
  if (mod === 0) {
    return { qualityCode: 0, ageMinutes: 25 + (tagHash % 180) }; // BAD
  }
  if (mod === 5) {
    return { qualityCode: 68, ageMinutes: 45 + (tagHash % 240) }; // STALE
  }
  if (mod === 9) {
    return { qualityCode: 64, ageMinutes: 15 + (tagHash % 90) }; // NOT GOOD / UNCERTAIN
  }
  return { qualityCode: 192, ageMinutes: 0 };
}

export async function standardizeCatalogAndSimulator(): Promise<{
  enterprises: number;
  plants: number;
  units: number;
  equipments: number;
  tagsUpdated: number;
  skipped?: boolean;
}> {
  // CATALOG_STANDARDIZE_ON_BOOT: 'auto' (padrão, só reaplica se seed/código mudou),
  // 'always' (comportamento legado) ou 'never' (não toca no catálogo no boot).
  const bootMode = (process.env.CATALOG_STANDARDIZE_ON_BOOT || 'auto').toLowerCase();
  if (bootMode === 'never') {
    return { enterprises: 0, plants: 0, units: 0, equipments: 0, tagsUpdated: 0, skipped: true };
  }

  await pgPool.query(`
    CREATE TABLE IF NOT EXISTS app_metadata (
      meta_key VARCHAR(80) PRIMARY KEY,
      meta_value TEXT NOT NULL,
      updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );
  `);
  const seedRows = readPiPointsSeed();
  const serializedSeed = JSON.stringify(seedRows);
  const fingerprint = computeStandardizerFingerprint(serializedSeed);
  const [metaRes, tagCountRes] = await Promise.all([
    pgPool.query('SELECT meta_value FROM app_metadata WHERE meta_key = $1', [STANDARDIZER_META_KEY]),
    pgPool.query('SELECT COUNT(*)::int AS cnt FROM tag_catalog'),
  ]);
  // Os dois hashes são do padronizador anterior com LF e CRLF.
  const previousFingerprint = metaRes.rows[0]?.meta_value;
  const sameLegacySeed = ['5831e8503193068a6aa8cb0e218eeb4836b1801a985faa2573972428b5c4e30e',
    'ab576ac8e7df9ceab3ad3627c69fbeb6e655e73c9139e4228035be0312e00a91'].includes(previousFingerprint)
    && crypto.createHash('sha256').update(serializedSeed).digest('hex') ===
      'ae3fffb9458f05464dc4afbe7b806dbff48364c66c5af9a51aa1e89e6f6c8fa0';
  const catalogUpToDate =
    bootMode !== 'always' &&
    (previousFingerprint === fingerprint || sameLegacySeed) &&
    Number(tagCountRes.rows[0]?.cnt ?? 0) > 0;

  const client = await pgPool.connect();
  try {
    await client.query('BEGIN');

    if (!catalogUpToDate) {
    // 0. Ensure schema compatibility for pre-existing PostgreSQL volumes
    await client.query(`
      ALTER TABLE enterprise ALTER COLUMN name TYPE VARCHAR(160);
      ALTER TABLE plant ALTER COLUMN name TYPE VARCHAR(160);
      ALTER TABLE generation_unit ALTER COLUMN name TYPE VARCHAR(160);
      ALTER TABLE equipment ALTER COLUMN name TYPE VARCHAR(160);
      ALTER TABLE tag_catalog ALTER COLUMN tag_id TYPE VARCHAR(140);
      ALTER TABLE tag_catalog ALTER COLUMN deadband_value TYPE DOUBLE PRECISION;
      ALTER TABLE tag_catalog ALTER COLUMN lower_limit TYPE DOUBLE PRECISION;
      ALTER TABLE tag_catalog ALTER COLUMN upper_limit TYPE DOUBLE PRECISION;
      ALTER TABLE tag_catalog ALTER COLUMN alarm_low TYPE DOUBLE PRECISION;
      ALTER TABLE tag_catalog ALTER COLUMN alarm_high TYPE DOUBLE PRECISION;
      ALTER TABLE telemetry_latest ALTER COLUMN tag_id TYPE VARCHAR(140);
      ALTER TABLE tag_config_audit ALTER COLUMN tag_id TYPE VARCHAR(140);
      ALTER TABLE tag_catalog ADD COLUMN IF NOT EXISTS aggregation_mode VARCHAR(20) NOT NULL DEFAULT 'AVG';
      ALTER TABLE tag_catalog ADD COLUMN IF NOT EXISTS finops_tier VARCHAR(30) NOT NULL DEFAULT 'TIER_2_OPERATIONAL';
      ALTER TABLE tag_catalog ADD COLUMN IF NOT EXISTS ingestion_policy VARCHAR(30) NOT NULL DEFAULT 'POLL_OPERATIONAL';
      ALTER TABLE tag_catalog ADD COLUMN IF NOT EXISTS pi_pointsource VARCHAR(50);
      ALTER TABLE tag_catalog ADD COLUMN IF NOT EXISTS pi_pointtype VARCHAR(20);
      ALTER TABLE tag_catalog ADD COLUMN IF NOT EXISTS pi_compdev DOUBLE PRECISION;
      ALTER TABLE tag_catalog ADD COLUMN IF NOT EXISTS pi_excdev DOUBLE PRECISION;
      ALTER TABLE tag_catalog ALTER COLUMN pi_compdev TYPE DOUBLE PRECISION;
      ALTER TABLE tag_catalog ALTER COLUMN pi_excdev TYPE DOUBLE PRECISION;
      ALTER TABLE tag_catalog ADD COLUMN IF NOT EXISTS pi_excmax_sec INTEGER;
      ALTER TABLE tag_catalog ADD COLUMN IF NOT EXISTS pi_compressing BOOLEAN DEFAULT true;
      ALTER TABLE tag_catalog ADD COLUMN IF NOT EXISTS pi_archiving BOOLEAN DEFAULT true;
      ALTER TABLE tag_catalog ADD COLUMN IF NOT EXISTS pi_scan BOOLEAN DEFAULT true;
      ALTER TABLE tag_catalog ADD COLUMN IF NOT EXISTS estimated_monthly_events BIGINT DEFAULT 0;
      ALTER TABLE tag_catalog ADD COLUMN IF NOT EXISTS exclusion_reason TEXT;
    `);

    // Remove legacy JUPIA.* tags and all Wind Generation (CTG_WIND / SDP) points & assets
    await client.query(`
      DELETE FROM telemetry_latest
      WHERE tag_id LIKE 'JUPIA.%' OR tag_id LIKE 'SDP%' OR tag_id LIKE '%_SDP_%' OR tag_id LIKE '%_SDP';
      DELETE FROM tag_config_audit
      WHERE tag_id LIKE 'JUPIA.%' OR tag_id LIKE 'SDP%' OR tag_id LIKE '%_SDP_%' OR tag_id LIKE '%_SDP';
      DELETE FROM tag_catalog
      WHERE tag_id LIKE 'JUPIA.%' OR tag_id LIKE 'SDP%' OR tag_id LIKE '%_SDP_%' OR tag_id LIKE '%_SDP';
      DELETE FROM equipment
      WHERE unit_id LIKE 'SDP%' OR equipment_id LIKE 'SDP%' OR equipment_id LIKE '%_SDP%';
      DELETE FROM generation_unit
      WHERE plant_id = 'SDP' OR unit_id LIKE 'SDP%';
      DELETE FROM plant
      WHERE plant_id = 'SDP' OR enterprise_id = 'CTG_WIND';
      DELETE FROM enterprise
      WHERE enterprise_id = 'CTG_WIND';
    `);
    }

    const unitsMap = new Map<string, { plantId: string; name: string; mw: number }>();
    const eqsMap = new Map<string, { unitId: string; name: string; eqType: EquipmentType }>();

    interface TagSeedRecord {
      tagId: string;
      eqId: string;
      sourceSystem: string;
      sourceNodeId: string;
      desc: string;
      tagType: string;
      eu: string;
      enabled: boolean;
      samplingMs: number;
      publishingMs: number;
      deadband: number;
      lo: number | null;
      hi: number | null;
      alLo: number | null;
      alHi: number | null;
      zeroLbl: string;
      oneLbl: string;
      finopsTier: string;
      ingestionPolicy: string;
      ps: string;
      ptype: string;
      compdev: number;
      excdev: number;
      excmax: number;
      compressing: boolean;
      archiving: boolean;
      scan: boolean;
      estMonthly: number;
      exclusionReason: string | null;
      initVal: number;
      qualityCode: number;
      ageMinutes: number;
    }

    const records: TagSeedRecord[] = [];
    const SECONDS_PER_MONTH = 30 * 24 * 3600;

    for (const cols of seedRows) {
      // 0:tag_id | 1:raw_short | 2:eu | 3:dset | 4:ps | 5:ptype | 6:compdev | 7:excdev | 8:excmax | 9:arch | 10:comp | 11:scan | 12:instr
      const tagId = (cols[0] || '').trim();
      if (!tagId) continue;

      const rawName = (cols[1] || '').trim() || tagId;
      const eu = (cols[2] || '').trim();
      const dset = (cols[3] || '').trim();
      const ps = (cols[4] || 'R').trim();
      const ptype = (cols[5] || 'Float32').trim();
      const compdev = Number.isFinite(parseFloat(cols[6])) ? parseFloat(cols[6]) : 0.2;
      const excdev = Number.isFinite(parseFloat(cols[7])) ? parseFloat(cols[7]) : 0.1;
      const excmax = Number.isFinite(parseInt(cols[8], 10)) ? parseInt(cols[8], 10) : 600;
      const archiving = (cols[9] || '1').trim() !== '0';
      const compressing = (cols[10] || '1').trim() !== '0';
      const scan = (cols[11] || '1').trim() !== '0';
      const instr = (cols[12] || '').trim() || rawName;

      const isDigital = ptype.toLowerCase().includes('digital') || dset.length > 0;
      const tagType = isDigital ? 'DIGITAL' : 'ANALOG';

      const cls = classifyTag(tagId, rawName, instr, ps);
      unitsMap.set(cls.unitId, { plantId: cls.plantId, name: cls.unitName, mw: cls.unitMw });
      eqsMap.set(cls.eqId, { unitId: cls.unitId, name: cls.eqName, eqType: cls.eqType });

      const [lo, hi, alLo, alHi] = computeEngineeringLimits(rawName, eu, tagType, cls.plantId, cls.unitMw);
      const [zeroLbl, oneLbl] = translateDigitalLabels(dset || null, dset || null);
      const rawDescFormatted = instr && instr !== rawName ? `${rawName} | Instr: ${instr}` : rawName;
      const desc = cleanDescription(rawDescFormatted, rawName);

      const isFullyHealthyPlant = FULLY_HEALTHY_PLANTS.has(cls.plantId);
      const isInternalUuidOrCampaign =
        ps.includes('InternalUse') || /^[0-9A-F]{8}-[0-9A-F]{4}-/i.test(tagId);
      const isExcluded =
        !isFullyHealthyPlant &&
        (cls.unitId === 'PI_EXCLUDED_UNIT' || !archiving || !scan || isInternalUuidOrCampaign);
      const enabled = !isExcluded;

      const upCombined = `${tagId} ${rawName}`.toUpperCase();
      const euUp = eu.toUpperCase();
      const isInfraDiag =
        tagId.toUpperCase().startsWith('PING_') ||
        ps === 'J' ||
        ps === '#' ||
        ps === 'Lab' ||
        upCombined.includes('WATCHDOG') ||
        cls.plantId === 'NET_MON' ||
        cls.plantId === 'PI_CORE';
      const isHydrologyOrTotalizer =
        cls.plantId === 'BACIAS' ||
        cls.plantId === 'CORP_OP' ||
        ps === 'i' ||
        ps === 'L' ||
        upCombined.includes('.TM.') ||
        upCombined.includes('.SM.') ||
        upCombined.includes('BACIA') ||
        upCombined.includes('PLU') ||
        upCombined.includes('COTA') ||
        upCombined.includes('QAFL') ||
        upCombined.includes('QDEF') ||
        upCombined.includes('QINC') ||
        upCombined.includes('QVERT') ||
        upCombined.includes('QTURB') ||
        upCombined.includes('MONTANTE') ||
        upCombined.includes('JUSANTE') ||
        upCombined.includes('QUEDA') ||
        upCombined.includes('PRODUTIBILIDADE') ||
        upCombined.includes('.HJ') ||
        upCombined.includes('.HM') ||
        upCombined.includes('GER.DIA') ||
        upCombined.includes('PVCLEAR') ||
        upCombined.includes('PVESP') ||
        upCombined.includes('PVU') ||
        upCombined.includes('HORIMETRO') ||
        euUp === 'MWH' ||
        upCombined.includes('ENERGIA');

      const isCriticalProtection =
        isDigital &&
        (upCombined.includes('PROTECAO') ||
          upCombined.includes('RELE') ||
          upCombined.includes('86') ||
          upCombined.includes('TRIP') ||
          upCombined.includes('ALARM') ||
          upCombined.includes('FALHA') ||
          upCombined.includes('DEFEITO') ||
          upCombined.includes('EMERG') ||
          upCombined.includes('BLOQUEIO'));

      const isCriticalBreaker =
        isDigital &&
        !upCombined.includes('_SC_') &&
        !upCombined.includes('SC ') &&
        (upCombined.includes('_DJ_') ||
          upCombined.includes('DJ ') ||
          /(?:^|[^0-9])52(?:[^0-9]|$)|1752/.test(upCombined));

      const isCriticalSeq = upCombined.includes('STATUS_SEQ_');
      const isSwitchingOrActuator =
        isCriticalSeq ||
        (isDigital &&
          (upCombined.includes('_SC_') ||
            upCombined.includes('SC ') ||
            upCombined.includes('89') ||
            upCombined.includes('29') ||
            upCombined.includes('FREIO') ||
            upCombined.includes('COMPORTA') ||
            upCombined.includes('VALV') ||
            upCombined.includes('BOMBA') ||
            upCombined.includes('EXCIT')));

      const isKeyAnalog30s =
        euUp === 'MW' ||
        euUp === 'HZ' ||
        euUp === 'RPM' ||
        upCombined.includes('POTENCIA_ATIVA') ||
        upCombined.includes('ROTACAO');

      let finopsTier = 'TIER_3_LOW_FREQ';
      let ingestionPolicy = 'DEADBAND_HYBRID';
      let samplingMs = 60000;
      let exclusionReason: string | null = null;

      if (isExcluded) {
        finopsTier = 'TIER_4_EXCLUDED';
        ingestionPolicy = 'DO_NOT_INGEST';
        samplingMs = 60000;
        exclusionReason = !archiving
          ? 'Archiving=0 no PI System'
          : !scan
            ? 'Scan=0 (Coleta desativada na interface)'
            : 'Tag interna, teste ou desativada';
      } else if (isInfraDiag) {
        finopsTier = 'TIER_4_DIAGNOSTIC';
        ingestionPolicy = 'LOW_FREQ_POLL';
        samplingMs = 60000;
      } else if (isHydrologyOrTotalizer) {
        finopsTier = 'TIER_3_BATCH';
        ingestionPolicy = 'LOW_FREQ_POLL';
        samplingMs = 300000;
      } else if (isCriticalProtection || isCriticalBreaker) {
        finopsTier = 'TIER_1_CRITICAL_EVENT';
        ingestionPolicy = 'CHANGE_ON_VALUE';
        samplingMs = 5000;
      } else if (isSwitchingOrActuator) {
        finopsTier = 'TIER_2_SWITCHING';
        ingestionPolicy = 'CHANGE_ON_VALUE';
        samplingMs = 10000;
      } else if (isDigital) {
        finopsTier = 'TIER_3_LOW_FREQ';
        ingestionPolicy = 'CHANGE_ON_VALUE';
        samplingMs = 30000;
      } else if (isKeyAnalog30s) {
        finopsTier = 'TIER_2_OPERATIONAL';
        ingestionPolicy = 'DEADBAND_HYBRID';
        samplingMs = 30000;
      }

      const deadband = isDigital ? 0 : Number(Math.max(compdev, excdev, 0.01).toFixed(4));
      const estMonthly = !enabled
        ? 0
        : isDigital || isCriticalSeq
          ? finopsTier === 'TIER_1_CRITICAL_EVENT'
            ? 1800
            : finopsTier === 'TIER_2_SWITCHING'
              ? 1200
              : 900
          : Math.round((SECONDS_PER_MONTH / (samplingMs / 1000)) * (compressing ? 0.35 : 0.7));

      const initVal = computeInitialValue(tagId, tagType, lo, hi);
      const isMdmSource =
        cls.plantId === 'BACIAS' ||
        cls.plantId === 'CORP_OP' ||
        eu.toUpperCase() === 'MWH' ||
        rawName.toUpperCase().includes('HORIMETRO') ||
        rawName.toUpperCase().includes('.TM.') ||
        rawName.toUpperCase().includes('.SM.');

      const sourceSystem = isMdmSource ? 'MDM' : 'PI_WEB_API';
      const sourceNodeId = isMdmSource ? `mdm://medicao/${rawName}` : `//PISERVER/${rawName}`;
      const { qualityCode, ageMinutes } = computeDeterministicPointHealth(
        tagId,
        cls.plantId,
        cls.eqId,
        enabled,
        scan
      );

      records.push({
        tagId,
        eqId: cls.eqId,
        sourceSystem,
        sourceNodeId,
        desc,
        tagType,
        eu: isDigital ? 'STATE' : eu,
        enabled,
        samplingMs,
        publishingMs: samplingMs,
        deadband,
        lo,
        hi,
        alLo,
        alHi,
        zeroLbl,
        oneLbl,
        finopsTier,
        ingestionPolicy,
        ps,
        ptype,
        compdev,
        excdev,
        excmax,
        compressing,
        archiving: isFullyHealthyPlant ? true : archiving,
        scan: isFullyHealthyPlant ? true : scan,
        estMonthly,
        exclusionReason,
        initVal,
        qualityCode,
        ageMinutes,
      });
    }

    const chunkSize = 1000;

    if (!catalogUpToDate) {
    // 1. Upsert Enterprises (lote único via UNNEST, evita N roundtrips)
    await client.query(
      `INSERT INTO enterprise (enterprise_id, name, parent_enterprise_id)
       SELECT * FROM UNNEST($1::varchar[], $2::varchar[], $3::varchar[])
       ON CONFLICT (enterprise_id) DO UPDATE
       SET name = EXCLUDED.name, parent_enterprise_id = EXCLUDED.parent_enterprise_id`,
      [ENTERPRISES.map((e) => e.id), ENTERPRISES.map((e) => e.name), ENTERPRISES.map((e) => e.parentId)]
    );

    // 2. Upsert Plants
    const plantEntries = Object.entries(PLANTS);
    await client.query(
      `INSERT INTO plant (plant_id, enterprise_id, name, location)
       SELECT * FROM UNNEST($1::varchar[], $2::varchar[], $3::varchar[], $4::varchar[])
       ON CONFLICT (plant_id) DO UPDATE
       SET enterprise_id = EXCLUDED.enterprise_id, name = EXCLUDED.name, location = EXCLUDED.location`,
      [
        plantEntries.map(([id]) => id),
        plantEntries.map(([, p]) => p.enterpriseId),
        plantEntries.map(([, p]) => p.name),
        plantEntries.map(([, p]) => p.location),
      ]
    );

    // 3. Upsert Generation Units & Functional Areas
    const unitEntries = [...unitsMap.entries()];
    await client.query(
      `INSERT INTO generation_unit (unit_id, plant_id, name, nominal_power_mw)
       SELECT * FROM UNNEST($1::varchar[], $2::varchar[], $3::varchar[], $4::numeric[])
       ON CONFLICT (unit_id) DO UPDATE
       SET plant_id = EXCLUDED.plant_id, name = EXCLUDED.name, nominal_power_mw = EXCLUDED.nominal_power_mw`,
      [
        unitEntries.map(([id]) => id),
        unitEntries.map(([, u]) => u.plantId),
        unitEntries.map(([, u]) => u.name),
        unitEntries.map(([, u]) => u.mw),
      ]
    );

    // 4. Upsert Standardized Equipments
    const eqEntries = [...eqsMap.entries()];
    await client.query(
      `INSERT INTO equipment (equipment_id, unit_id, name, equipment_type, parent_equipment_id)
       SELECT u.equipment_id, u.unit_id, u.name, u.equipment_type, NULL
       FROM UNNEST($1::varchar[], $2::varchar[], $3::varchar[], $4::varchar[])
         AS u(equipment_id, unit_id, name, equipment_type)
       ON CONFLICT (equipment_id) DO UPDATE
       SET unit_id = EXCLUDED.unit_id, name = EXCLUDED.name, equipment_type = EXCLUDED.equipment_type, parent_equipment_id = NULL`,
      [
        eqEntries.map(([id]) => id),
        eqEntries.map(([, eq]) => eq.unitId),
        eqEntries.map(([, eq]) => eq.name),
        eqEntries.map(([, eq]) => eq.eqType),
      ]
    );

    // 5. Batch Upsert all 4,420 PI points into tag_catalog in chunks of 1,000
    for (let i = 0; i < records.length; i += chunkSize) {
      const chunk = records.slice(i, i + chunkSize);
      await client.query(
        `INSERT INTO tag_catalog (
           tag_id,
           equipment_id,
           source_system,
           source_node_id,
           description,
           tag_type,
           engineering_unit,
           enabled,
           sampling_interval_ms,
           publishing_interval_ms,
           deadband_value,
           lower_limit,
           upper_limit,
           alarm_low,
           alarm_high,
           digital_zero_label,
           digital_one_label,
           finops_tier,
           ingestion_policy,
           pi_pointsource,
           pi_pointtype,
           pi_compdev,
           pi_excdev,
           pi_excmax_sec,
           pi_compressing,
           pi_archiving,
           pi_scan,
           estimated_monthly_events,
           exclusion_reason
         )
         SELECT * FROM UNNEST(
           $1::varchar[],
           $2::varchar[],
           $3::varchar[],
           $4::varchar[],
           $5::text[],
           $6::varchar[],
           $7::varchar[],
           $8::boolean[],
           $9::int[],
           $10::int[],
           $11::double precision[],
           $12::double precision[],
           $13::double precision[],
           $14::double precision[],
           $15::double precision[],
           $16::varchar[],
           $17::varchar[],
           $18::varchar[],
           $19::varchar[],
           $20::varchar[],
           $21::varchar[],
           $22::double precision[],
           $23::double precision[],
           $24::int[],
           $25::boolean[],
           $26::boolean[],
           $27::boolean[],
           $28::bigint[],
           $29::text[]
         )
         ON CONFLICT (tag_id) DO UPDATE SET
           equipment_id = EXCLUDED.equipment_id,
           source_system = EXCLUDED.source_system,
           source_node_id = EXCLUDED.source_node_id,
           description = EXCLUDED.description,
           tag_type = EXCLUDED.tag_type,
           engineering_unit = EXCLUDED.engineering_unit,
           enabled = EXCLUDED.enabled,
           sampling_interval_ms = EXCLUDED.sampling_interval_ms,
           publishing_interval_ms = EXCLUDED.publishing_interval_ms,
           deadband_value = EXCLUDED.deadband_value,
           lower_limit = EXCLUDED.lower_limit,
           upper_limit = EXCLUDED.upper_limit,
           alarm_low = EXCLUDED.alarm_low,
           alarm_high = EXCLUDED.alarm_high,
           digital_zero_label = EXCLUDED.digital_zero_label,
           digital_one_label = EXCLUDED.digital_one_label,
           finops_tier = EXCLUDED.finops_tier,
           ingestion_policy = EXCLUDED.ingestion_policy,
           pi_pointsource = EXCLUDED.pi_pointsource,
           pi_pointtype = EXCLUDED.pi_pointtype,
           pi_compdev = EXCLUDED.pi_compdev,
           pi_excdev = EXCLUDED.pi_excdev,
           pi_excmax_sec = EXCLUDED.pi_excmax_sec,
           pi_compressing = EXCLUDED.pi_compressing,
           pi_archiving = EXCLUDED.pi_archiving,
           pi_scan = EXCLUDED.pi_scan,
           estimated_monthly_events = EXCLUDED.estimated_monthly_events,
           exclusion_reason = EXCLUDED.exclusion_reason`,
        [
          chunk.map((x) => x.tagId),
          chunk.map((x) => x.eqId),
          chunk.map((x) => x.sourceSystem),
          chunk.map((x) => x.sourceNodeId),
          chunk.map((x) => x.desc),
          chunk.map((x) => x.tagType),
          chunk.map((x) => x.eu),
          chunk.map((x) => x.enabled),
          chunk.map((x) => x.samplingMs),
          chunk.map((x) => x.publishingMs),
          chunk.map((x) => x.deadband),
          chunk.map((x) => x.lo),
          chunk.map((x) => x.hi),
          chunk.map((x) => x.alLo),
          chunk.map((x) => x.alHi),
          chunk.map((x) => x.zeroLbl),
          chunk.map((x) => x.oneLbl),
          chunk.map((x) => x.finopsTier),
          chunk.map((x) => x.ingestionPolicy),
          chunk.map((x) => x.ps),
          chunk.map((x) => x.ptype),
          chunk.map((x) => x.compdev),
          chunk.map((x) => x.excdev),
          chunk.map((x) => x.excmax),
          chunk.map((x) => x.compressing),
          chunk.map((x) => x.archiving),
          chunk.map((x) => x.scan),
          chunk.map((x) => x.estMonthly),
          chunk.map((x) => x.exclusionReason),
        ]
      );
    }
    }

    // 6. Seed telemetry_latest for all tags with deterministic health quality and timestamps
    //    (sempre executado: mantém o cenário de saúde dos pontos coerente após restarts)
    for (let i = 0; i < records.length; i += chunkSize) {
      const chunk = records.slice(i, i + chunkSize);
      await client.query(
        `INSERT INTO telemetry_latest (tag_id, event_time_utc, value, quality_code, updated_at)
         SELECT
           u.tag_id,
           CURRENT_TIMESTAMP - (u.age_minutes * INTERVAL '1 minute'),
           u.init_val,
           u.quality_code,
           CURRENT_TIMESTAMP
         FROM UNNEST(
           $1::varchar[],
           $2::double precision[],
           $3::int[],
           $4::int[]
         ) AS u(tag_id, init_val, quality_code, age_minutes)
         WHERE EXISTS (SELECT 1 FROM tag_catalog t WHERE t.tag_id = u.tag_id)
         ON CONFLICT (tag_id) DO UPDATE
         SET
           quality_code = EXCLUDED.quality_code,
           event_time_utc = CASE
             WHEN EXCLUDED.quality_code <> 192 THEN EXCLUDED.event_time_utc
             WHEN telemetry_latest.updated_at < CURRENT_TIMESTAMP - INTERVAL '10 minutes' THEN EXCLUDED.event_time_utc
             ELSE telemetry_latest.event_time_utc
           END,
           value = CASE
             WHEN telemetry_latest.value IS NULL OR telemetry_latest.updated_at < CURRENT_TIMESTAMP - INTERVAL '10 minutes'
             THEN EXCLUDED.value
             ELSE telemetry_latest.value
           END`,
        [
          chunk.map((x) => x.tagId),
          chunk.map((x) => x.initVal),
          chunk.map((x) => x.qualityCode),
          chunk.map((x) => x.ageMinutes),
        ]
      );
    }

    // 7. Clean up orphan equipments, units, plants, and enterprises
    if (!catalogUpToDate) {
      await client.query(
        'DELETE FROM equipment WHERE NOT EXISTS (SELECT 1 FROM tag_catalog t WHERE t.equipment_id = equipment.equipment_id)'
      );
      await client.query(
        'DELETE FROM generation_unit WHERE NOT EXISTS (SELECT 1 FROM equipment e WHERE e.unit_id = generation_unit.unit_id)'
      );
      await client.query(
        'DELETE FROM plant WHERE NOT EXISTS (SELECT 1 FROM generation_unit u WHERE u.plant_id = plant.plant_id)'
      );
      await client.query(
        `INSERT INTO app_metadata (meta_key, meta_value, updated_at)
         VALUES ($1, $2, CURRENT_TIMESTAMP)
         ON CONFLICT (meta_key) DO UPDATE SET meta_value = EXCLUDED.meta_value, updated_at = CURRENT_TIMESTAMP`,
        [STANDARDIZER_META_KEY, fingerprint]
      );
    }

    await client.query('COMMIT');
    return {
      enterprises: ENTERPRISES.length,
      plants: Object.keys(PLANTS).length,
      units: unitsMap.size,
      equipments: eqsMap.size,
      tagsUpdated: catalogUpToDate ? 0 : records.length,
      skipped: catalogUpToDate,
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
