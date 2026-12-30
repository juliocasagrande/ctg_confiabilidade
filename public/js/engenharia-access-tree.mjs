/**
 * Estrutura hierárquica da aplicação ENGENHARIA espelhando os menus e submenus da sidebar.
 * Compartilhada entre "Usuário e Acessos" (individual) e "Grupos de usuários" (Perfis).
 */

export const ENGENHARIA_SIDEBAR_SECTIONS = Object.freeze([
  {
    key: 'disponibilidade-fid',
    label: 'Disponibilidade & FID',
    icon: 'panels-top-left',
    groups: [
      {
        key: 'manutencao',
        label: 'Manutenção',
        icon: 'wrench',
        moduleCodes: [
          'MANUTENCAO_CRONOGRAMA',
          'MANUTENCAO_INDICADORES',
          'MANUTENCAO_BACKLOG',
          'MANUTENCAO_HORIMETRO_UGS',
        ],
      },
      {
        key: 'analise-eventos',
        label: 'Análise de Eventos',
        icon: 'clock-alert',
        moduleCodes: [
          'ANALISE_PARADAS',
          'ANALISE_FALHAS',
          'BANCO_FALHAS',
        ],
      },
      {
        key: 'desempenho',
        label: 'Desempenho',
        icon: 'orbit',
        moduleCodes: [
          'DESEMPENHO_DISPONIBILIDADE',
          'PREVIA_SAGER',
          'DESEMPENHO_PROJECAO_AJI',
        ],
      },
      {
        key: 'simulador-id',
        label: 'Simulador ID',
        icon: 'trending-up',
        moduleCodes: [
          'SIMULADOR_FID',
          'SIMULADOR_COMPARADOR',
          'SIMULADOR_PLANEJAMENTO',
          'SIMULADOR_ESTOCASTICA',
          'SIMULADOR_OTIMIZADOR',
        ],
      },
    ],
  },
  {
    key: 'engenharia',
    label: 'Engenharia',
    icon: 'cpu',
    moduleCodes: [
      'FATOR_UTILIZACAO_UGS',
      'CONTROLE_RISCOS',
      'LAKEHOUSE',
    ],
  },
]);

const normalizeName = (value) =>
  String(value ?? '')
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLocaleLowerCase('pt-BR')
    .trim();

const NAME_TO_CODE = Object.freeze({
  'cronograma': 'MANUTENCAO_CRONOGRAMA',
  'indicadores': 'MANUTENCAO_INDICADORES',
  'backlog': 'MANUTENCAO_BACKLOG',
  'horimetro ugs': 'MANUTENCAO_HORIMETRO_UGS',
  'analise de paradas': 'ANALISE_PARADAS',
  'analise de falhas': 'ANALISE_FALHAS',
  'banco de falhas': 'BANCO_FALHAS',
  'disponibilidade': 'DESEMPENHO_DISPONIBILIDADE',
  'previa sager': 'PREVIA_SAGER',
  'projecao de aji': 'DESEMPENHO_PROJECAO_AJI',
  'simulador id': 'SIMULADOR_FID',
  'simulador fid': 'SIMULADOR_FID',
  'comparador cenarios': 'SIMULADOR_COMPARADOR',
  'planejamento': 'SIMULADOR_PLANEJAMENTO',
  'analise estocastica': 'SIMULADOR_ESTOCASTICA',
  'otimizador manut': 'SIMULADOR_OTIMIZADOR',
  'fator utilizacao ugs': 'FATOR_UTILIZACAO_UGS',
  'controle de riscos': 'CONTROLE_RISCOS',
  'lakehouse': 'LAKEHOUSE',
});

export function isEngenhariaApp(app) {
  if (!app) return false;
  return String(app.code || '').toUpperCase() === 'ENGENHARIA' || normalizeName(app.name) === 'engenharia';
}

export function resolveEngenhariaModuleCode(mod) {
  if (!mod) return '';
  if (mod.code) return String(mod.code).toUpperCase();
  return NAME_TO_CODE[normalizeName(mod.name)] || '';
}

/**
 * Organiza os módulos da aplicação ENGENHARIA na árvore de seções e submenus da sidebar.
 * Módulos extras cadastrados no banco fora do mapeamento fixo são exibidos em "Outros módulos".
 */
export function buildEngenhariaTree(appModules) {
  const byCode = new Map();
  for (const mod of appModules || []) {
    const code = resolveEngenhariaModuleCode(mod);
    if (code && !byCode.has(code)) byCode.set(code, mod);
  }
  const usedIds = new Set();
  const pick = (codes) =>
    codes
      .map((code) => byCode.get(code))
      .filter((mod) => {
        if (!mod) return false;
        usedIds.add(String(mod.id));
        return true;
      });

  const sections = [];
  for (const section of ENGENHARIA_SIDEBAR_SECTIONS) {
    const groups = (section.groups || [])
      .map((group) => ({
        key: group.key,
        label: group.label,
        icon: group.icon,
        modules: pick(group.moduleCodes || []),
      }))
      .filter((group) => group.modules.length > 0);
    const directModules = pick(section.moduleCodes || []);
    if (groups.length || directModules.length) {
      sections.push({
        key: section.key,
        label: section.label,
        icon: section.icon,
        groups,
        modules: directModules,
      });
    }
  }

  const remaining = (appModules || []).filter((mod) => !usedIds.has(String(mod.id)));
  if (remaining.length) {
    sections.push({
      key: 'outros',
      label: 'Outros módulos',
      icon: 'combine',
      groups: [],
      modules: remaining,
    });
  }
  return sections;
}

/** Retorna aviso contextual exibido no painel direito ao selecionar uma página de Engenharia. */
export function getEngenhariaModuleNotice(moduleCode) {
  switch (String(moduleCode || '').toUpperCase()) {
    case 'LAKEHOUSE':
      return 'O Lakehouse é restrito à conta de Júlio Lima Casagrande.';
    case 'PREVIA_SAGER':
      return 'Acesso individual e desabilitado por padrão, inclusive para administradores. Habilita o botão SAGER na página Disponibilidade somente nas UHEs em que o usuário também possua visualização em Disponibilidade.';
    default:
      return 'Acesso por delegação manual. Se nenhum perfil estiver marcado para o usuário ou seus grupos, a página não aparece na sidebar.';
  }
}
