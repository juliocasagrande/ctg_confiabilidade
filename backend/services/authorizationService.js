const { listUserPermissions, getRecordPlant } = require('../repositories/authorizationRepository');
const PAGE_APPLICATIONS = Object.freeze({
  '/ug-status.html':'PLANEJAMENTO',
  '/planning.html':'PLANEJAMENTO', '/availability.html':'PLANEJAMENTO',
  '/fid-simulator.html':'PLANEJAMENTO',
  '/fid-compare.html':'PLANEJAMENTO',
  '/fid-scenario-planning.html':'PLANEJAMENTO',
  '/fid-plan-simulator.html':'PLANEJAMENTO',
  '/forced-outages.html':'FORCED_OUTAGES', '/forecast.html':'KPIS',
  '/id-ref-projection.html':'KPIS',
  '/risks.html':'CONTROLE_RISCOS'
});
function forbidden() { return Object.assign(new Error('Você não possui permissão para esta operação nesta UHE.'), { statusCode:403 }); }
/** Carrega do banco a cada requisição protegida; ADMIN não depende de concessões RBAC. */
async function loadAuthorization(user) {
  if (!user) throw Object.assign(new Error('Sessão ausente ou expirada.'), { statusCode:401 });
  return { admin:Boolean(user.admin), permissions:user.admin ? [] : await listUserPermissions(user.id) };
}
function can(access, application, permission = 'VISUALIZAR', plantId = null, module = 'GERAL') {
  if (access?.admin) return true;
  if (permission !== 'VISUALIZAR') {
    // Qualquer ação operacional exige VISUALIZAR no mesmo módulo e UHE.
    return access?.permissions?.some(row => row.application===application && row.permission===permission &&
      (module==null || row.module===module) && (plantId==null || String(row.plantId)===String(plantId)) &&
      can(access,application,'VISUALIZAR',row.plantId,row.module)) || false;
  }
  return Boolean(access?.permissions?.some(row => row.application===application && row.permission==='VISUALIZAR' &&
    (module==null || row.module===module) && (plantId==null || String(row.plantId)===String(plantId))));
}
function assertPermission(access, application, permission='VISUALIZAR', plantId=null, module='GERAL') {
  if (!can(access,application,permission,plantId,module)) throw forbidden();
}
function allowedPlants(access, application, permission='VISUALIZAR', module='GERAL') {
  if (access.admin) return null;
  return [...new Set(access.permissions.filter(row => row.application===application && (module==null || row.module===module) && can(access,application,permission,row.plantId,row.module)).map(row => Number(row.plantId)))];
}
async function assertRecord(access, application, permission, kind, id) {
  const plant = await getRecordPlant(kind,id);
  assertPermission(access,application,permission,plant);
  return plant;
}
async function authorizePage(user, pathname) {
  const path = pathname.toLowerCase();
  if (user.admin) return;
  if (path==='/settings.html') throw forbidden();
  const application = PAGE_APPLICATIONS[path];
  if (application) assertPermission(await loadAuthorization(user),application);
}
module.exports = { loadAuthorization, can, allowedPlants, assertPermission, assertRecord, authorizePage, PAGE_APPLICATIONS };
