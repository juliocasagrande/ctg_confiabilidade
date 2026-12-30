const { assertPermission, assertRecord, allowedPlants } = require('../services/authorizationService');
const { getRiskForm, saveRisk } = require('../repositories/riskEditRepository');
const { getForcedOutageForm, saveForcedOutage } = require('../repositories/forcedOutageEditRepository');

const { readJsonBody } = require('./dashboardRequest');

async function handleRiskRequest(request, response, url, sendJson, access, application, moduleCode = 'CONTROLE_RISCOS') {
  if (url.pathname === '/api/risks/form') {
    if (request.method === 'GET') {
      const id = url.searchParams.get('id');
      if (id) await assertRecord(access, application, 'EDITAR', 'risk', id, moduleCode);
      else assertPermission(access, application, 'EDITAR', null, moduleCode);
      const data = await getRiskForm(id);
      if (data.item) assertPermission(access, application, 'EDITAR', data.item.UHE_ID, moduleCode);
      const editable = allowedPlants(access, application, 'EDITAR', moduleCode);
      if (editable) {
        data.catalogs.UHE_ID = data.catalogs.UHE_ID.filter(row => editable.includes(Number(row.ID)));
        data.catalogs.LOCALIZACAO_ID = data.catalogs.LOCALIZACAO_ID.filter(row => editable.includes(Number(row.UHE_ID)));
        const systems = new Set(data.catalogs.LOCALIZACAO_ID.map(row => row.SISTEMA_ID));
        data.catalogs.SISTEMA_ID = data.catalogs.SISTEMA_ID.filter(row=>systems.has(row.ID));
        data.catalogs.SUBSISTEMA_ID = data.catalogs.SUBSISTEMA_ID.filter(row=>systems.has(row.SISTEMA_ID));
      }
      sendJson(response,200,data);
    }
    else sendJson(response,405,{ error:'Método não permitido.' });
    return true;
  }
  const riskMatch = url.pathname.match(/^\/api\/risks(?:\/(\d+))?$/);
  if (riskMatch && request.method !== 'GET') {
    if ((request.method === 'POST' && !riskMatch[1]) || (request.method === 'PUT' && riskMatch[1])) {
      if (riskMatch[1]) await assertRecord(access, application, 'EDITAR', 'risk', riskMatch[1], moduleCode);
      const payload = await readJsonBody(request);
      assertPermission(access, application, 'EDITAR', payload.UHE_ID, moduleCode);
      if (!payload.UHE_ID) throw Object.assign(new Error('Informe a UHE.'),{statusCode:400});
      sendJson(response,request.method === 'POST' ? 201 : 200,await saveRisk(riskMatch[1],payload,request.auth,allowedPlants(access, application, 'EDITAR', moduleCode)));
    } else sendJson(response,405,{ error:'Método não permitido.' });
    return true;
  }
  const outageEditMatch = url.pathname.match(/^\/api\/forced-outages\/(\d+)$/);
  if (outageEditMatch) {
    await assertRecord(access, application, 'EDITAR', 'outage', outageEditMatch[1], moduleCode);
    if (request.method === 'GET') {
      const data = await getForcedOutageForm(outageEditMatch[1]);
      assertPermission(access, application, 'EDITAR', data.item.plantId, moduleCode);
      sendJson(response, 200, data);
    }
    else if (request.method === 'PUT') sendJson(response, 200, { item: await saveForcedOutage(outageEditMatch[1], await readJsonBody(request), allowedPlants(access, application, 'EDITAR', moduleCode)) });
    else sendJson(response, 405, { error: 'A edição de paradas aceita GET e PUT.' });
    return true;
  }
  return false;
}

module.exports = { handleRiskRequest };
