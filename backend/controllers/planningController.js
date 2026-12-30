const { assertPermission, assertRecord, allowedPlants } = require('../services/authorizationService');
const { listPlannings, createPlanning, updatePlanning, changePlanningState } = require('../repositories/planningRepository');
const { getPlanningCascade } = require('../repositories/planningCascadeRepository');
const { getFidSimulatorData } = require('../repositories/fidOnsDataRepository');
const { getMppConfiguration, previewMppSchedule, applyMppScheduleToPlanning } = require('../repositories/mppSchedulerRepository');

const { readJsonBody, withResponseSignal } = require('./dashboardRequest');

async function handlePlanningRequest(request, response, url, sendJson, access, application, moduleCode = 'MANUTENCAO_CRONOGRAMA') {
  if (url.pathname === '/api/planning/horimetro') {
    if (request.method !== 'GET') {
      sendJson(response, 405, { error: 'A consulta do Horímetro UGs aceita apenas GET.' });
      return true;
    }
    const data = await getFidSimulatorData({
      allowedPlantIds: allowedPlants(access, application, 'VISUALIZAR', moduleCode),
      includeSager: false,
      includeFinancial: false
    });
    const { mes_base, sql_aviso, usinas, ugs, horas, mensal, projecao_faixas,
      manutencoes_mensal, manutencoes_eventos, classificacoes_ons } = data;
    sendJson(response, 200, {
      mes_base, sql_aviso, usinas, ugs, horas, mensal, projecao_faixas,
      manutencoes_mensal, manutencoes_eventos, classificacoes_ons
    });
    return true;
  }

  if (url.pathname === '/api/planning/cascade') {
    if (request.method !== 'GET') {
      sendJson(response, 405, { error: 'O gráfico de cascata aceita apenas GET.' });
      return true;
    }
    const data = await withResponseSignal(response, (signal) => getPlanningCascade({
      signal,
      allowedPlantIds: allowedPlants(access, application, 'VISUALIZAR', moduleCode),
      plantIds: url.searchParams.getAll('plant'),
      year: url.searchParams.get('year'),
      endYear: url.searchParams.get('endYear')
    }));
    if (data) sendJson(response, 200, data);
    return true;
  }

  const planningStateMatch = url.pathname.match(/^\/api\/planning\/(\d+)\/state$/);
  const planningMatch = url.pathname.match(/^\/api\/planning(?:\/(\d+))?$/);
  if (planningStateMatch) {
    if (request.method !== 'POST') {
      sendJson(response, 405, { error: 'A alteração de estado aceita apenas POST.' });
      return true;
    }
    await assertRecord(access, application, 'EDITAR', 'planning', planningStateMatch[1], moduleCode);
    const item = await changePlanningState(planningStateMatch[1], await readJsonBody(request), allowedPlants(access, application, 'EDITAR', moduleCode));
    sendJson(response, 201, { item });
    return true;
  }
  if (planningMatch) {
    if (request.method === 'GET' && !planningMatch[1]) {
      const data = await withResponseSignal(response, (signal) => listPlannings({
        signal,
        allowedPlantIds: allowedPlants(access, application, 'VISUALIZAR', moduleCode),
        plantIds: url.searchParams.getAll('plant'),
        unitIds: url.searchParams.getAll('unit'),
        typeIds: url.searchParams.getAll('type'),
        year: url.searchParams.get('year'),
        endYear: url.searchParams.get('endYear')
      }));
      if (data) sendJson(response, 200, data);
      return true;
    }
    if (request.method === 'POST' && !planningMatch[1]) {
      const payload = await readJsonBody(request);
      await assertRecord(access, application, 'EDITAR', 'unit', payload.unitId, moduleCode);
      const item = await createPlanning(payload, allowedPlants(access, application, 'EDITAR', moduleCode));
      sendJson(response, 201, { item });
      return true;
    }
    if (request.method === 'PUT' && planningMatch[1]) {
      const payload = await readJsonBody(request);
      await Promise.all([
        assertRecord(access, application, 'EDITAR', 'planning', planningMatch[1], moduleCode),
        assertRecord(access, application, 'EDITAR', 'unit', payload.unitId, moduleCode)
      ]);
      const item = await updatePlanning(planningMatch[1], payload, allowedPlants(access, application, 'EDITAR', moduleCode));
      sendJson(response, 200, { item });
      return true;
    }
    sendJson(response, 405, { error: 'Método não permitido para planejamentos.' });
    return true;
  }

  if (url.pathname === '/api/mpp-scheduler/context') {
    if (request.method !== 'GET') {
      sendJson(response, 405, { error: 'O contexto do recalculador MPP aceita apenas GET.' });
      return true;
    }
    const data = await getMppConfiguration({ allowedPlantIds: allowedPlants(access, application, 'VISUALIZAR', moduleCode) });
    sendJson(response, 200, data);
    return true;
  }

  if (url.pathname === '/api/mpp-scheduler/preview') {
    if (request.method !== 'POST') {
      sendJson(response, 405, { error: 'A prévia do recalculador MPP aceita apenas POST.' });
      return true;
    }
    const payload = await readJsonBody(request);
    const data = await previewMppSchedule(payload, allowedPlants(access, application, 'VISUALIZAR', moduleCode));
    sendJson(response, 200, data);
    return true;
  }

  if (url.pathname === '/api/mpp-scheduler/apply-planning') {
    if (request.method !== 'POST') {
      sendJson(response, 405, { error: 'A aplicação no planejamento aceita apenas POST.' });
      return true;
    }
    assertPermission(access, application, 'EDITAR', null, moduleCode);
    const payload = await readJsonBody(request);
    const result = await applyMppScheduleToPlanning(payload, request.auth, allowedPlants(access, application, 'EDITAR', moduleCode));
    sendJson(response, 201, result);
    return true;
  }
  return false;
}

module.exports = { handlePlanningRequest };
