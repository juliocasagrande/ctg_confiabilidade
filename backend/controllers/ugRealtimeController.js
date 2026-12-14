const { assertRecord } = require('../services/authorizationService');
const { adjustUnitHours } = require('../services/ugRealtimeService');

const { readJsonBody } = require('./dashboardRequest');

const FATOR_UG_APP = 'ENGENHARIA';
const FATOR_UG_MODULE = 'FATOR_UTILIZACAO_UGS';

async function handleUgRealtimeRequest(request, response, url, sendJson, access) {
  const ugHoursMatch = url.pathname.match(/^\/api\/ug-realtime\/units\/(\d+)\/hours$/);
  if (ugHoursMatch) {
    if (request.method !== 'PUT') {
      sendJson(response, 405, { error: 'O ajuste manual de horas aceita apenas PUT.' });
      return true;
    }
    const unitId = Number(ugHoursMatch[1]);
    await assertRecord(access, FATOR_UG_APP, 'EDITAR_HORAS', 'unit', unitId, FATOR_UG_MODULE);
    const payload = await readJsonBody(request);
    const result = await adjustUnitHours(unitId, payload, request.auth);
    sendJson(response, 200, result);
    return true;
  }
  return false;
}

module.exports = { handleUgRealtimeRequest, FATOR_UG_APP, FATOR_UG_MODULE };
