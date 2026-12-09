import { SupervisoryTab } from '../types/industrial';

export interface LakehouseSubpageMeta {
  tab: SupervisoryTab;
  path: string;
  label: string;
  shortLabel: string;
  eyebrow: string;
  title: string;
  subtitle: string;
  requiresDataModule?: boolean;
  standaloneAdminOnly?: boolean;
}

export const LAKEHOUSE_SUBPAGES: Record<SupervisoryTab, LakehouseSubpageMeta> = {
  SUPERVISION: {
    tab: 'SUPERVISION',
    path: '/lakehouse.html',
    label: 'Supervisão em Tempo Real',
    shortLabel: 'Supervisão',
    eyebrow: 'ENGENHARIA · INDUSTRIAL DATA LAKEHOUSE · ISA-95',
    title: 'Supervisório Lakehouse',
    subtitle: 'Monitoramento em tempo real da frota, árvore de ativos ISA-95 e tendências',
  },
  POINT_HEALTH: {
    tab: 'POINT_HEALTH',
    path: '/lakehouse-health.html',
    label: 'Saúde PI & MDM',
    shortLabel: 'Saúde PI & MDM',
    eyebrow: 'LAKEHOUSE · QUALIDADE DE TELEMETRIA PI & MDM',
    title: 'Saúde dos Pontos (PI & MDM)',
    subtitle: 'Diagnóstico de qualidade OPC/PI, pontos congelados (Stale) e indisponibilidade',
  },
  STATIC_ANALYSIS: {
    tab: 'STATIC_ANALYSIS',
    path: '/lakehouse-analysis.html',
    label: 'Análise Estática & Relatórios',
    shortLabel: 'Análise Estática',
    eyebrow: 'LAKEHOUSE · HISTÓRICO PARQUET / DUCKDB & RELATÓRIOS A4',
    title: 'Análise Estática & Relatórios',
    subtitle: 'Comparação histórica multi-tag, estatísticas operacionais e emissão de relatórios',
  },
  LAKEHOUSE: {
    tab: 'LAKEHOUSE',
    path: '/lakehouse-data.html',
    label: 'Lakehouse & Dados',
    shortLabel: 'Lakehouse & Dados',
    eyebrow: 'LAKEHOUSE · ENGENHARIA DE DADOS, FINOPS & MLOPS',
    title: 'Lakehouse & Engenharia de Dados',
    subtitle: 'Camadas Medallion (Bronze/Silver/Gold), FinOps, MLOps, Dagster, SQL Studio e Catálogo',
    requiresDataModule: true,
  },
  API_READ: {
    tab: 'API_READ',
    path: '/lakehouse-api.html',
    label: 'API de leitura',
    shortLabel: 'API de leitura',
    eyebrow: 'LAKEHOUSE · INTEGRAÇÕES',
    title: 'API de leitura do Lakehouse',
    subtitle: 'Chaves, consultas e limites de uso',
    requiresDataModule: true,
  },
  USERS: {
    tab: 'USERS',
    path: '/lakehouse-users.html',
    label: 'Usuários (Local)',
    shortLabel: 'Usuários',
    eyebrow: 'LAKEHOUSE · ADMINISTRAÇÃO STANDALONE',
    title: 'Usuários Locais',
    subtitle: 'Gerenciamento de acessos no modo standalone',
    standaloneAdminOnly: true,
  },
};

export function resolveTabFromPathname(pathname: string): SupervisoryTab {
  const normalized = (pathname || '').toLowerCase().replace(/\/+$/, '');
  if (normalized.endsWith('/lakehouse-health.html') || normalized.endsWith('/point-health')) {
    return 'POINT_HEALTH';
  }
  if (normalized.endsWith('/lakehouse-analysis.html') || normalized.endsWith('/static-analysis')) {
    return 'STATIC_ANALYSIS';
  }
  if (normalized.endsWith('/lakehouse-data.html') || normalized.endsWith('/data-platform')) {
    return 'LAKEHOUSE';
  }
  if (normalized.endsWith('/lakehouse-api.html')) return 'API_READ';
  if (normalized.endsWith('/lakehouse-users.html') || normalized.endsWith('/users')) {
    return 'USERS';
  }
  return 'SUPERVISION';
}

export function getSubpagePath(tab: SupervisoryTab, isHostedInCtg: boolean): string {
  const meta = LAKEHOUSE_SUBPAGES[tab];
  if (isHostedInCtg) return meta.path;
  const hashMap: Record<SupervisoryTab, string> = {
    SUPERVISION: '#supervision',
    POINT_HEALTH: '#point-health',
    STATIC_ANALYSIS: '#static-analysis',
    LAKEHOUSE: '#data-platform',
    API_READ: '#api-read',
    USERS: '#users',
  };
  return hashMap[tab];
}

export function resolveInitialTab(isHostedInCtg: boolean): SupervisoryTab {
  const fromPath = resolveTabFromPathname(window.location.pathname);
  if (fromPath !== 'SUPERVISION') return fromPath;
  if (!isHostedInCtg) {
    const h = window.location.hash.toLowerCase();
    if (h === '#point-health') return 'POINT_HEALTH';
    if (h === '#static-analysis') return 'STATIC_ANALYSIS';
    if (h === '#data-platform') return 'LAKEHOUSE';
    if (h === '#users') return 'USERS';
  }
  return 'SUPERVISION';
}
