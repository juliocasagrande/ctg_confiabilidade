'use strict';

/**
 * Controller somente leitura para inspeção e geração de prévia SAGER na página Indicadores.
 *
 * Rotas:
 *  - POST /api/forecast/sager/inspect
 *  - POST /api/forecast/sager/preview
 *
 * Garantias:
 * - Exige autenticação + KPIS/VISUALIZAR + concessão explícita SAGER_IMPORTAR (sem bypass de ADMIN).
 * - Filtra estritamente para as UHEs autorizadas no servidor (nunca revela plantas não autorizadas).
 * - Nunca persiste XLSX, eventos ou snapshots em banco, disco ou cache compartilhado.
 * - Responde sempre com Cache-Control: no-store.
 */

const crypto = require('node:crypto');
const { loadSagerAuthorization, assertExplicitPermission, SAGER_PERMISSION } = require('../services/authorizationService');
const { parseSagerWorkbookBuffer, SAGER_LIMITS } = require('../services/sagerParserService');
const { storeInspection, getInspection } = require('../services/sagerInspectionCache');
const { validateCutoff, reconstructUnitTimeline } = require('../services/sagerTimelineService');
const { classifyObservedIntervals, SAGER_CLASSIFICATION_VERSION } = require('../services/sagerClassificationService');
const { projectUnitFuture, ADAPTIVE_MODEL_VERSION, DEFAULT_ADAPTIVE_CONFIG } = require('../services/sagerProjectionService');
const { loadOfficialSagerContext, buildPlannedIntervalsForUnit } = require('../repositories/sagerPreviewRepository');
const { readJsonBody } = require('./dashboardRequest');

const MAX_SAGER_JSON_BODY_BYTES = 8 * 1024 * 1024; // ~5 MiB XLSX em base64 + metadados
const ALLOWED_MODELS = new Set([ADAPTIVE_MODEL_VERSION, 'adaptive']);

function decodeFilePayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw Object.assign(new Error('Payload inválido.'), { statusCode: 400 });
  }
  const fileBase64 = payload.fileBase64;
  if (typeof fileBase64 !== 'string' || !fileBase64.trim()) {
    throw Object.assign(new Error('Envie o arquivo XLSX do SAGER em fileBase64.'), { statusCode: 400 });
  }
  const cleanBase64 = fileBase64.replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/=]+$/.test(cleanBase64)) {
    throw Object.assign(new Error('Conteúdo base64 do arquivo XLSX inválido.'), { statusCode: 400 });
  }
  const approxBytes = Math.floor((cleanBase64.length * 3) / 4);
  if (approxBytes > SAGER_LIMITS.compressedBytes) {
    throw Object.assign(new Error('O arquivo XLSX excede o limite de 5 MiB.'), { statusCode: 413 });
  }
  const buffer = Buffer.from(cleanBase64, 'base64');
  if (buffer.length > SAGER_LIMITS.compressedBytes) {
    throw Object.assign(new Error('O arquivo XLSX excede o limite de 5 MiB.'), { statusCode: 413 });
  }
  const fileName = typeof payload.fileName === 'string'
    ? payload.fileName.replace(/[^\w.\-\s()]/g, '_').slice(0, 180)
    : 'sager.xlsx';
  return { buffer, fileName };
}

function buildPermissionScopeHash(userId, allowedPlantIds) {
  const sorted = [...allowedPlantIds].sort((a, b) => a - b).join(',');
  return crypto.createHash('sha256').update(`${userId}|${sorted}`).digest('hex').slice(0, 24);
}

function buildScopeKey(userId) {
  return crypto.createHash('sha256').update(`sager-scope:${userId}`).digest('hex').slice(0, 24);
}

/**
 * Agrupa eventos autorizados por UHE/UG sem revelar dados de plantas fora do escopo do usuário.
 */
function filterAndGroupAuthorizedEvents(parsed, officialCtx) {
  const usinaByCeg = new Map(officialCtx.usinas.map((u) => [u.cod_ceg, u]));
  const authorizedEvents = [];
  let outOfScopeCount = 0;

  for (const ev of parsed.events) {
    if (!ev.cod_ceg || !usinaByCeg.has(ev.cod_ceg)) {
      outOfScopeCount += 1;
      continue;
    }
    authorizedEvents.push(ev);
  }

  const eventsByPlantUnit = new Map();
  let latestAuthorizedMs = -Infinity;
  let latestAuthorizedIso = null;
  const authorizedStatusDist = {};

  for (const ev of authorizedEvents) {
    const key = `${ev.cod_ceg}|${ev.unitNumber}`;
    let list = eventsByPlantUnit.get(key);
    if (!list) {
      list = [];
      eventsByPlantUnit.set(key, list);
    }
    list.push(ev);
    if (ev.startedAtMs > latestAuthorizedMs) {
      latestAuthorizedMs = ev.startedAtMs;
      latestAuthorizedIso = ev.startedAtIso;
    }
    const st = ev.status || 'VAZIO';
    authorizedStatusDist[st] = (authorizedStatusDist[st] || 0) + 1;
  }

  return {
    usinaByCeg,
    authorizedEvents,
    eventsByPlantUnit,
    outOfScopeCount,
    latestAuthorizedMs: Number.isFinite(latestAuthorizedMs) ? latestAuthorizedMs : null,
    latestAuthorizedIso,
    authorizedStatusDist
  };
}

/** Calcula avaliação completa por UHE/UG para /inspect e /preview. */
function evaluateAuthorizedPreview(parsed, officialCtx, cutoffIso, { allowIncompletePreview = true } = {}) {
  const bounds = validateCutoff(parsed.competence, cutoffIso);
  const grouped = filterAndGroupAuthorizedEvents(parsed, officialCtx);
  const unitHours = [];
  const mensal = [];
  const coveredPlants = [];
  const blockedPlants = [];
  const warnings = [];

  if (grouped.outOfScopeCount > 0) {
    warnings.push({
      code: 'OUT_OF_SCOPE_EVENTS_OMITTED',
      message: 'Eventos de usinas fora do seu escopo autorizado foram omitidos da prévia.'
    });
  }

  for (const usina of officialCtx.usinas) {
    const codCeg = usina.cod_ceg;
    const expectedUgs = officialCtx.ugsByCeg.get(codCeg) || [];
    if (!expectedUgs.length) continue;

    // Verifica se algum evento desta UHE existe no arquivo
    const presentUgs = expectedUgs.filter((g) => grouped.eventsByPlantUnit.has(`${codCeg}|${g.ug}`));
    if (!presentUgs.length) continue;

    const isHomologated = Boolean(
      officialCtx.homologatedMonthsByCeg.get(codCeg)?.has(parsed.competence)
      || (officialCtx.mes_base && parsed.competence <= officialCtx.mes_base)
    );
    if (isHomologated) {
      blockedPlants.push({
        cod_ceg: codCeg,
        plantId: usina.plantId,
        sigla: usina.sigla,
        usina: usina.usina,
        reason: `Competência ${parsed.competence} já está fechada/homologada na base oficial ONS (base ${officialCtx.mes_base}).`,
        issues: [{ code: 'COMPETENCE_ALREADY_HOMOLOGATED', message: `Competência ${parsed.competence} já homologada.` }]
      });
      continue;
    }

    const missingUgs = expectedUgs.filter((g) => !grouped.eventsByPlantUnit.has(`${codCeg}|${g.ug}`));
    if (missingUgs.length) {
      blockedPlants.push({
        cod_ceg: codCeg,
        plantId: usina.plantId,
        sigla: usina.sigla,
        usina: usina.usina,
        reason: `Cobertura incompleta: faltam ${missingUgs.length} de ${expectedUgs.length} UGs (${missingUgs.map((g) => g.unitName).join(', ')}).`,
        issues: [{
          code: 'INCOMPLETE_PLANT_COVERAGE',
          message: `UHE ${usina.usina} sem cobertura completa de UGs no arquivo SAGER.`
        }]
      });
      continue;
    }

    const plantUnitResults = [];
    const plantBlockingIssues = [];
    const plantWarnings = [];

    for (const ugMeta of expectedUgs) {
      const unitEvents = grouped.eventsByPlantUnit.get(`${codCeg}|${ugMeta.ug}`) || [];
      const timeline = reconstructUnitTimeline(unitEvents, bounds);
      const classification = classifyObservedIntervals(timeline.intervals, ugMeta.potencia_ug_mw);

      const unitIssues = [...timeline.issues, ...classification.pendingIssues];
      if (!classification.conservation.valid && !unitIssues.length) {
        unitIssues.push({ code: 'CONSERVATION_ERROR', message: classification.conservation.reason });
      }

      if (unitIssues.length) {
        for (const issue of unitIssues) {
          plantBlockingIssues.push({
            unitName: ugMeta.unitName,
            ug: ugMeta.ug,
            ...issue
          });
        }
        continue;
      }

      const plannedForUnit = buildPlannedIntervalsForUnit(officialCtx.plannedEvents, codCeg, ugMeta.ug, bounds);
      const projection = projectUnitFuture({
        classifiedIntervals: classification.classifiedIntervals,
        observedHours: classification.hours,
        bounds,
        nominalMW: ugMeta.potencia_ug_mw,
        plannedEvents: plannedForUnit,
        method: 'adaptive',
        config: DEFAULT_ADAPTIVE_CONFIG
      });

      if (!projection.conservation.valid) {
        plantBlockingIssues.push({
          unitName: ugMeta.unitName,
          ug: ugMeta.ug,
          code: 'PROJECTION_CONSERVATION_ERROR',
          message: projection.conservation.reason
        });
        continue;
      }

      const combinedWarnings = [...timeline.warnings, ...classification.warnings, ...projection.warnings];
      for (const w of combinedWarnings) {
        plantWarnings.push({ unitName: ugMeta.unitName, ug: ugMeta.ug, ...w });
      }

      plantUnitResults.push({
        cod_ceg: codCeg,
        plantId: usina.plantId,
        sigla: usina.sigla,
        usina: usina.usina,
        unitId: ugMeta.unitId,
        ug: ugMeta.ug,
        unitName: ugMeta.unitName,
        potencia_ug_mw: ugMeta.potencia_ug_mw,
        latestEventIso: timeline.latestEventIso,
        gapAfterLastEventHours: Number((timeline.gapAfterLastEventHours ?? 0).toFixed(4)),
        observed: projection.observed,
        projected: projection.projected,
        total: projection.total,
        rulesApplied: classification.rulesApplied,
        profileQuality: projection.profileQuality,
        warnings: combinedWarnings
      });
    }

    if (plantBlockingIssues.length) {
      blockedPlants.push({
        cod_ceg: codCeg,
        plantId: usina.plantId,
        sigla: usina.sigla,
        usina: usina.usina,
        reason: `${plantBlockingIssues.length} pendência(s) de validação/homologação impedem aplicar a prévia nesta UHE.`,
        issues: plantBlockingIssues
      });
      continue;
    }

    // Agrega numeradores/denominadores mensais ONS exatamente conforme fid-engine / RO-AO.BR.04
    let nf = 0;
    let df = 0;
    let np = 0;
    let dp = 0;
    for (const u of plantUnitResults) {
      const p = u.potencia_ug_mw;
      const t = u.total;
      nf += p * (t.HDF + t.HEDF);
      df += p * (t.HDF + t.HEDF + t.HS + t.HDCE + t.HRD);
      np += p * (t.HDP + t.HEDP);
      dp += p * t.HP;
      unitHours.push(u);
    }

    mensal.push({
      cod_ceg: codCeg,
      plantId: usina.plantId,
      sigla: usina.sigla,
      mes: parsed.competence,
      mes_valido: df > 0 && dp > 0,
      numerador_teifa: nf,
      denominador_teifa: df,
      numerador_teip: np,
      denominador_teip: dp,
      source: 'SAGER_PREVIEW'
    });

    coveredPlants.push({
      cod_ceg: codCeg,
      plantId: usina.plantId,
      sigla: usina.sigla,
      usina: usina.usina,
      unitCount: plantUnitResults.length,
      warningsCount: plantWarnings.length
    });
    if (plantWarnings.length) {
      warnings.push({
        code: 'PLANT_WARNINGS',
        cod_ceg: codCeg,
        sigla: usina.sigla,
        message: `${usina.usina}: ${plantWarnings.length} aviso(s) de auditoria na projeção.`
      });
    }
  }

  const totalAuthorizedPlants = officialCtx.usinas.length;
  const partial = coveredPlants.length < totalAuthorizedPlants || blockedPlants.length > 0;

  if (!allowIncompletePreview && blockedPlants.length > 0 && coveredPlants.length === 0) {
    throw Object.assign(
      new Error('Nenhuma UHE pôde ser aplicada devido a pendências de homologação ou validação.'),
      { statusCode: 422, code: 'SAGER_ALL_PLANTS_BLOCKED', details: { blockedPlants } }
    );
  }

  return {
    bounds,
    grouped,
    unitHours,
    mensal,
    coveredPlants,
    blockedPlants,
    warnings,
    coverage: {
      plantCount: coveredPlants.length,
      authorizedPlantCount: totalAuthorizedPlants,
      unitCount: unitHours.length,
      blockedPlantCount: blockedPlants.length,
      partial
    }
  };
}

async function handleSagerPreviewRequest(request, response, url, sendJson) {
  const isInspect = url.pathname === '/api/forecast/sager/inspect';
  const isPreview = url.pathname === '/api/forecast/sager/preview';
  if (!isInspect && !isPreview) return false;

  if (request.method !== 'POST') {
    sendJson(response, 405, { error: 'Este endpoint aceita apenas requisições POST.' });
    return true;
  }

  // Revalida autorização no servidor ANTES de ler/processar qualquer byte do arquivo (sem bypass de ADMIN)
  const access = await loadSagerAuthorization(request.auth);
  assertExplicitPermission(
    access,
    SAGER_PERMISSION.application,
    SAGER_PERMISSION.permission,
    null,
    SAGER_PERMISSION.module
  );

  const allowedPlantIds = access.sagerPlantIds;
  if (!allowedPlantIds.length) {
    throw Object.assign(new Error('Você não possui permissão para importar prévia SAGER em nenhuma UHE.'), { statusCode: 403 });
  }

  const payload = await readJsonBody(request, MAX_SAGER_JSON_BODY_BYTES);
  // Valida modelo solicitado (fixo em adaptive-v1 nesta entrega)
  if (payload.modelVersion && !ALLOWED_MODELS.has(String(payload.modelVersion))) {
    sendJson(response, 400, { error: `Modelo de previsão não suportado: ${String(payload.modelVersion).slice(0, 40)}.` });
    return true;
  }

  const permissionScopeHash = buildPermissionScopeHash(request.auth.id, allowedPlantIds);
  const scopeKey = buildScopeKey(request.auth.id);
  let parsed;
  if (isPreview && payload.inspectionId !== undefined) {
    parsed = getInspection(payload.inspectionId, permissionScopeHash);
    if (!parsed) {
      sendJson(response, 410, {
        error: 'A inspeção SAGER expirou. Valide novamente o arquivo para continuar.'
      });
      return true;
    }
  } else {
    const { buffer, fileName } = decodeFilePayload(payload);
    parsed = await parseSagerWorkbookBuffer(buffer, { fileName });
  }
  const officialCtx = await loadOfficialSagerContext(allowedPlantIds);

  if (isInspect) {
    const grouped = filterAndGroupAuthorizedEvents(parsed, officialCtx);
    const defaultCutoffIso = grouped.latestAuthorizedIso || parsed.latestEventIso;
    const evaluation = defaultCutoffIso
      ? evaluateAuthorizedPreview(parsed, officialCtx, defaultCutoffIso, { allowIncompletePreview: true })
      : null;

    const plantsSummary = officialCtx.usinas.map((u) => {
      const expectedUgs = officialCtx.ugsByCeg.get(u.cod_ceg) || [];
      const presentUgs = expectedUgs.filter((g) => grouped.eventsByPlantUnit.has(`${u.cod_ceg}|${g.ug}`));
      const blocked = evaluation?.blockedPlants.find((b) => b.cod_ceg === u.cod_ceg) || null;
      const covered = evaluation?.coveredPlants.find((c) => c.cod_ceg === u.cod_ceg) || null;
      return {
        cod_ceg: u.cod_ceg,
        plantId: u.plantId,
        sigla: u.sigla,
        usina: u.usina,
        expectedUnits: expectedUgs.length,
        presentUnits: presentUgs.length,
        status: covered ? 'ready' : blocked ? 'blocked' : 'absent',
        blockedReason: blocked?.reason || null,
        issues: blocked?.issues || []
      };
    });

    const inspectionId = payload.reuseInspection === true ? storeInspection(permissionScopeHash, parsed) : null;
    sendJson(response, 200, {
      inspect: true,
      ...(inspectionId ? { inspectionId } : {}),
      modelVersion: ADAPTIVE_MODEL_VERSION,
      matrixVersion: SAGER_CLASSIFICATION_VERSION,
      month: parsed.competence,
      officialBaseMonth: officialCtx.mes_base,
      officialBaseVersion: officialCtx.officialBaseVersion,
      source: parsed.source,
      validEventCount: grouped.authorizedEvents.length,
      excludedCount: parsed.excludedCount,
      latestEventIso: grouped.latestAuthorizedIso,
      statusDistribution: grouped.authorizedStatusDist,
      parseErrorsCount: parsed.errors.length,
      plants: plantsSummary,
      coverage: evaluation?.coverage || {
        plantCount: 0,
        authorizedPlantCount: officialCtx.usinas.length,
        unitCount: 0,
        blockedPlantCount: 0,
        partial: true
      },
      warnings: evaluation?.warnings || [],
      scopeKey,
      permissionScopeHash
    });
    return true;
  }

  // POST /api/forecast/sager/preview
  if (payload.cutoffConfirmed !== true) {
    sendJson(response, 400, {
      error: 'Confirme explicitamente a data/hora de corte de cobertura antes de aplicar a prévia SAGER.'
    });
    return true;
  }
  if (!payload.cutoff || typeof payload.cutoff !== 'string') {
    sendJson(response, 400, { error: 'Informe a data/hora de corte no formato AAAA-MM-DDTHH:mm.' });
    return true;
  }

  const evaluation = evaluateAuthorizedPreview(parsed, officialCtx, payload.cutoff, {
    allowIncompletePreview: payload.allowPartial !== false
  });

  if (!evaluation.unitHours.length) {
    sendJson(response, 422, {
      error: 'Nenhuma UHE autorizada pôde ser aplicada devido a pendências de validação/homologação ou competência já fechada.',
      month: parsed.competence,
      blockedPlants: evaluation.blockedPlants,
      warnings: evaluation.warnings
    });
    return true;
  }

  const nowIso = new Date().toISOString();
  const expiresAtIso = new Date(Date.now() + 24 * 3600 * 1000).toISOString();

  sendJson(response, 200, {
    preview: true,
    schemaVersion: 1,
    modelVersion: ADAPTIVE_MODEL_VERSION,
    matrixVersion: SAGER_CLASSIFICATION_VERSION,
    scopeKey,
    permissionScopeHash,
    officialBaseMonth: officialCtx.mes_base,
    officialBaseVersion: officialCtx.officialBaseVersion,
    month: parsed.competence,
    cutoff: evaluation.bounds.cutoffIso,
    monthEndExclusive: evaluation.bounds.monthEndExclusiveIso,
    createdAt: nowIso,
    expiresAt: expiresAtIso,
    source: parsed.source,
    coverage: evaluation.coverage,
    coveredPlants: evaluation.coveredPlants,
    blockedPlants: evaluation.blockedPlants,
    unitHours: evaluation.unitHours,
    mensal: evaluation.mensal,
    warnings: evaluation.warnings,
    modelParameters: {
      bucketHours: DEFAULT_ADAPTIVE_CONFIG.bucketHours,
      minSlotExposureHours: DEFAULT_ADAPTIVE_CONFIG.minSlotExposureHours,
      minSlotDistinctDays: DEFAULT_ADAPTIVE_CONFIG.minSlotDistinctDays,
      minGlobalExposureHours: DEFAULT_ADAPTIVE_CONFIG.minGlobalExposureHours,
      windows: DEFAULT_ADAPTIVE_CONFIG.windows
    }
  });
  return true;
}

module.exports = {
  handleSagerPreviewRequest,
  evaluateAuthorizedPreview,
  decodeFilePayload,
  buildPermissionScopeHash
};
