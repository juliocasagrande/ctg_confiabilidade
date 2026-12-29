const authorizationRepository = require('../repositories/authorizationRepository');
const LAKEHOUSE_OWNER_ID = '1806'; // Júlio Lima Casagrande, identificado pelo cadastro do SSO.
const SAGER_PERMISSION = Object.freeze({
  application: 'ENGENHARIA',
  module: 'PREVIA_SAGER',
  permission: 'SAGER_IMPORTAR',
  requiredViewApplication: 'KPIS',
  requiredViewModule: 'GERAL'
});
const PAGE_APPLICATIONS = Object.freeze({
  '/ug-status.html': { application: 'ENGENHARIA', module: 'FATOR_UTILIZACAO_UGS' },
  '/planning.html': 'PLANEJAMENTO',
  '/maintenance-indicators.html': 'PLANEJAMENTO',
  '/maintenance-backlog.html': 'PLANEJAMENTO',
  '/fid-plan-simulator.html': 'PLANEJAMENTO',
  '/availability.html': 'PLANEJAMENTO',
  '/fid-simulator.html': { application: 'ENGENHARIA', module: 'SIMULADOR_FID' },
  '/fid-compare.html': { application: 'ENGENHARIA', module: 'SIMULADOR_FID' },
  '/fid-scenario-planning.html': { application: 'ENGENHARIA', module: 'SIMULADOR_FID' },
  '/fid-stochastic.html': { application: 'ENGENHARIA', module: 'SIMULADOR_FID' },
  '/fid-calendar-optimizer.html': { application: 'ENGENHARIA', module: 'SIMULADOR_FID' },
  '/failure-bank.html': { application: 'ENGENHARIA', module: 'BANCO_FALHAS' },
  '/failure-analysis.html': { application: 'ENGENHARIA', module: 'ANALISE_FALHAS' },
  '/forecast.html': 'KPIS',
  '/aji-projection.html': 'KPIS',
  '/id-ref-projection.html': 'KPIS',
  '/risks.html': 'CONTROLE_RISCOS',
  '/lakehouse.html': { application: 'ENGENHARIA', module: 'LAKEHOUSE', permission: 'VISUALIZAR' },
  '/lakehouse/index.html': { application: 'ENGENHARIA', module: 'LAKEHOUSE', permission: 'VISUALIZAR' },
  '/lakehouse-analysis.html': { application: 'ENGENHARIA', module: 'LAKEHOUSE', permission: 'VISUALIZAR' },
  '/lakehouse-health.html': { application: 'ENGENHARIA', module: 'LAKEHOUSE', permission: 'SAUDE_PI_MDM' },
  '/lakehouse-api.html': { application: 'ENGENHARIA', module: 'LAKEHOUSE', permission: 'LAKEHOUSE_DADOS' },
  '/lakehouse-data.html': { application: 'ENGENHARIA', module: 'LAKEHOUSE', permission: 'LAKEHOUSE_DADOS' }
});
function forbidden() { return Object.assign(new Error('Você não possui permissão para esta operação nesta UHE.'), { statusCode: 403 }); }
/** Carrega do banco a cada requisição protegida; ADMIN não depende de concessões RBAC. */
async function loadAuthorization(user) {
  if (!user) throw Object.assign(new Error('Sessão ausente ou expirada.'), { statusCode: 401 });
  return {
    admin: Boolean(user.admin),
    lakehouseOwner: String(user.id) === LAKEHOUSE_OWNER_ID,
    permissions: user.admin ? [] : await authorizationRepository.listUserPermissions(user.id)
  };
}
function isLakehouseModule(application, module) {
  return application === 'ENGENHARIA' && module === 'LAKEHOUSE';
}
function can(access, application, permission = 'VISUALIZAR', plantId = null, module = 'GERAL') {
  if (isLakehouseModule(application, module) && !access?.lakehouseOwner) return false;
  if (access?.admin) return true;
  if (permission !== 'VISUALIZAR') {
    // Qualquer ação operacional exige VISUALIZAR no mesmo módulo e UHE.
    return access?.permissions?.some(row => row.application === application && row.permission === permission &&
      (module == null || row.module === module) && (plantId == null || String(row.plantId) === String(plantId)) &&
      can(access, application, 'VISUALIZAR', row.plantId, row.module)) || false;
  }
  return Boolean(access?.permissions?.some(row => row.application === application && row.permission === 'VISUALIZAR' &&
    (module == null || row.module === module) && (plantId == null || String(row.plantId) === String(plantId)) &&
    (!isLakehouseModule(row.application, row.module) || access.lakehouseOwner)));
}
function assertPermission(access, application, permission = 'VISUALIZAR', plantId = null, module = 'GERAL') {
  if (!can(access, application, permission, plantId, module)) throw forbidden();
}
/** Verifica concessão explícita sem bypass de ADMIN; exige VISUALIZAR na mesma UHE (em KPIS para SAGER). */
function canExplicit(access, application, permission, plantId = null, module = 'GERAL') {
  if (!access) return false;
  const rows = Array.isArray(access.explicitPermissions)
    ? access.explicitPermissions
    : (Array.isArray(access.permissions) ? access.permissions : []);
  const viewApp = (application === SAGER_PERMISSION.application && permission === SAGER_PERMISSION.permission)
    ? SAGER_PERMISSION.requiredViewApplication
    : application;
  const viewMod = (application === SAGER_PERMISSION.application && permission === SAGER_PERMISSION.permission)
    ? SAGER_PERMISSION.requiredViewModule
    : module;
  return rows.some(row => row.application === application && row.permission === permission &&
    (module == null || row.module === module) && (plantId == null || String(row.plantId) === String(plantId)) &&
    can(access, viewApp, 'VISUALIZAR', row.plantId, viewMod));
}
/** Retorna as UHEs com concessão explícita (sem bypass de ADMIN), sempre como array numérico. */
function allowedExplicitPlants(access, application, permission, module = 'GERAL') {
  if (!access) return [];
  const rows = Array.isArray(access.explicitPermissions)
    ? access.explicitPermissions
    : (Array.isArray(access.permissions) ? access.permissions : []);
  const viewApp = (application === SAGER_PERMISSION.application && permission === SAGER_PERMISSION.permission)
    ? SAGER_PERMISSION.requiredViewApplication
    : application;
  const viewMod = (application === SAGER_PERMISSION.application && permission === SAGER_PERMISSION.permission)
    ? SAGER_PERMISSION.requiredViewModule
    : module;
  return [...new Set(
    rows
      .filter(row => row.application === application && row.permission === permission &&
        (module == null || row.module === module) &&
        can(access, viewApp, 'VISUALIZAR', row.plantId, viewMod))
      .map(row => Number(row.plantId))
      .filter(Number.isFinite)
  )].sort((a, b) => a - b);
}
function assertExplicitPermission(access, application, permission, plantId = null, module = 'GERAL') {
  if (!canExplicit(access, application, permission, plantId, module)) throw forbidden();
}
/** Carrega permissões efetivas incluindo concessões explícitas SAGER mesmo para ADMIN. */
async function loadSagerAuthorization(user) {
  if (!user) throw Object.assign(new Error('Sessão ausente ou expirada.'), { statusCode: 401 });
  const explicitPermissions = await authorizationRepository.listUserPermissions(user.id);
  const access = {
    admin: Boolean(user.admin),
    lakehouseOwner: String(user.id) === LAKEHOUSE_OWNER_ID,
    permissions: user.admin ? [] : explicitPermissions,
    explicitPermissions
  };
  const sagerPlantIds = allowedExplicitPlants(
    access,
    SAGER_PERMISSION.application,
    SAGER_PERMISSION.permission,
    SAGER_PERMISSION.module
  );
  return { ...access, sagerPlantIds };
}
function allowedPlants(access, application, permission = 'VISUALIZAR', module = 'GERAL') {
  if (isLakehouseModule(application, module) && !access.lakehouseOwner) return [];
  if (access.admin) return null;
  return [...new Set(access.permissions.filter(row => row.application === application && (module == null || row.module === module) && can(access, application, permission, row.plantId, row.module)).map(row => Number(row.plantId)))];
}
async function assertRecord(access, application, permission, kind, id, module = 'GERAL') {
  const plant = await authorizationRepository.getRecordPlant(kind, id);
  assertPermission(access, application, permission, plant, module);
  return plant;
}
function isOwnerUser(user) {
  return String(user?.id ?? '') === LAKEHOUSE_OWNER_ID;
}
function withForcedOutageAccess(access) {
  const permissions = access.permissions.filter(row => (
    (row.application === 'FORCED_OUTAGES' && row.module === 'GERAL') ||
    (row.application === 'ENGENHARIA' && row.module === 'ANALISE_FALHAS')
  ) && ['VISUALIZAR', 'EDITAR'].includes(row.permission) && can(access, row.application, row.permission, row.plantId, row.module));
  return { ...access, permissions: permissions.map(row => ({ ...row, application: 'ENGENHARIA', module: 'ANALISE_FALHAS' })) };
}
async function authorizePage(user, pathname) {
  const path = pathname.toLowerCase();
  const rule = PAGE_APPLICATIONS[path];
  if (rule?.ownerOnly) {
    if (!isOwnerUser(user)) throw forbidden();
    return;
  }
  if (user.admin && !isLakehouseModule(rule?.application, rule?.module)) return;
  if (path === '/settings.html') throw forbidden();
  if (!rule) return;
  const access = await loadAuthorization(user);
  if (path === '/failure-analysis.html' && can(access, 'FORCED_OUTAGES')) return;
  if (path === '/aji-projection.html' && can(access, 'ENGENHARIA', 'VISUALIZAR', null, 'SIMULADOR_FID')) return;
  if (typeof rule === 'string') {
    assertPermission(access, rule);
    return;
  }
  assertPermission(access, rule.application, rule.permission || 'VISUALIZAR', null, rule.module ?? 'GERAL');
}
module.exports = {
  loadAuthorization,
  loadSagerAuthorization,
  can,
  canExplicit,
  allowedPlants,
  allowedExplicitPlants,
  assertPermission,
  assertExplicitPermission,
  assertRecord,
  authorizePage,
  isOwnerUser,
  PAGE_APPLICATIONS,
  SAGER_PERMISSION,
  withForcedOutageAccess
};
